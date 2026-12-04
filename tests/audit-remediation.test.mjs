import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { getRateLimitTier, resolveCorsHeaders } from "../lib/core/http-guard.mjs";
import { handleCoreRoutes } from "../lib/routes/core-routes.mjs";
import { runAutoBackup } from "../lib/services/auto-backup.mjs";
import { startExamSession } from "../lib/services/exam-analytics.mjs";
import { clearSecurityGuardRuntimeCache, enforceRequestSecurity } from "../lib/services/security-guard.mjs";
import { isSafeWebhookUrl, sendTestWebhook } from "../lib/services/security-policy.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

test("安全修复回归：CSRF 拦截 Origin:null、未信任 X-Forwarded-Host 伪造与跨站 Sec-Fetch-Site/Referer", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-csrf-fix-"));
  const prevTrust = process.env.TRUST_PROXY;
  delete process.env.TRUST_PROXY;
  clearSecurityGuardRuntimeCache();
  try {
    const userStore = createUserStore(tmpDir);
    const callGuard = (headers, pathname = "/api/user/profile", method = "POST") => {
      let resp = null;
      const req = { method, headers: { host: "127.0.0.1:8787", ...headers }, socket: { remoteAddress: "127.0.0.1" } };
      const ok = enforceRequestSecurity(tmpDir, req, {}, new URL(`http://127.0.0.1:8787${pathname}`), {
        userStore,
        sendJson: (_r, status, payload) => { resp = { status, payload }; }
      });
      return { ok, resp };
    };

    const nullOrigin = callGuard({ origin: "null" });
    assert.equal(nullOrigin.ok, false);
    assert.equal(nullOrigin.resp?.status, 403);

    const spoofHost = callGuard({ origin: "https://evil.example", "x-forwarded-host": "evil.example" });
    assert.equal(spoofHost.ok, false);
    assert.equal(spoofHost.resp?.status, 403);

    const crossSiteFetch = callGuard({ "sec-fetch-site": "cross-site" });
    assert.equal(crossSiteFetch.ok, false);
    assert.equal(crossSiteFetch.resp?.status, 403);

    const crossReferer = callGuard({ referer: "https://attacker.test/phish" });
    assert.equal(crossReferer.ok, false);
    assert.equal(crossReferer.resp?.status, 403);

    const sameOrigin = callGuard({ origin: "http://127.0.0.1:8787" });
    assert.equal(sameOrigin.ok, true);

    const apiKeyCall = callGuard({ origin: "null", "x-api-key": userStore.getApiKey() });
    assert.equal(apiKeyCall.ok, true);
  } finally {
    if (prevTrust === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrust;
    clearSecurityGuardRuntimeCache();
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("安全修复回归：Webhook SSRF 拦截环回/私网/IPv6 映射地址，仅放行公网 http(s)", async () => {
  for (const blocked of [
    "http://127.0.0.1:8080/hook",
    "http://localhost:9000/hook",
    "http://10.0.0.1/hook",
    "http://192.168.1.1/hook",
    "http://172.16.0.10/hook",
    "http://[::1]/hook",
    "http://[::ffff:169.254.169.254]/latest",
    "http://metadata.google.internal/computeMetadata",
    "file:///etc/passwd"
  ]) {
    assert.equal(isSafeWebhookUrl(blocked), false, `应拦截受限 Webhook 地址: ${blocked}`);
    const res = await sendTestWebhook(blocked);
    assert.ok(res.error, `sendTestWebhook 应拒绝: ${blocked}`);
  }
  assert.equal(isSafeWebhookUrl("https://hooks.example.com/notify"), true);
  const okRes = await sendTestWebhook("https://hooks.example.com/notify");
  assert.equal(okRes.ok, true);
});

test("安全与韧性回归：题库 JSON 导出先鉴权、头像限流、CORS Vary、过期考场复考与原子自动备份", async () => {
  assert.equal(getRateLimitTier("POST", "/api/user/avatar"), "heavy");

  const prevCors = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = "https://quiz.example.com";
  try {
    const cors = resolveCorsHeaders({}, "/api/banks");
    assert.equal(cors["Access-Control-Allow-Origin"], "https://quiz.example.com");
    assert.equal(cors.Vary, "Origin");
  } finally {
    if (prevCors === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = prevCors;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-resilience-fix-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const createdBank = store.createBank({ name: "加密测试库", password: "secret" }).bank;
    store.importQuestions(createdBank.id, [
      { id: "q1", type: "0", title: "测试题", options: ["A", "B"], answers: ["A"] }
    ]);

    // 未登录访问加密题库导出与不存在题库导出，均应先返 401，防止枚举
    for (const targetId of [createdBank.id, "nonexistent-bank-id"]) {
      let resp = null;
      await handleCoreRoutes(
        { method: "GET", headers: {}, socket: { remoteAddress: "127.0.0.1" } },
        {},
        new URL(`http://127.0.0.1:8787/api/banks/${targetId}/export`),
        {
          store,
          userStore,
          dataDir: tmpDir,
          sendJson: (_r, status, payload) => { resp = { status, payload }; },
          sendDownload: () => { resp = { status: 200 }; },
          requireGuestAllowed: () => true
        }
      );
      assert.equal(resp?.status, 401, `未登录访问 /api/banks/${targetId}/export 应先返 401`);
    }

    // 多次限考场景：历史超期 active 会话应自动标 expired 并颁发新会话，不卡死复考
    const exam = examStore.createExam({
      title: "多次限考测试",
      bankId: createdBank.id,
      durationMinutes: 10,
      maxAttempts: 2
    }, store.loadBankQuestions(createdBank.id)).exam;
    const db = getDb(tmpDir);
    const first = startExamSession(db, exam, { userId: "u_retake", studentName: "复考学员" });
    assert.equal(first.resumed, false);
    db.prepare("UPDATE exam_sessions SET expires_at = ? WHERE id = ?").run("2020-01-01T00:00:00+08:00", first.session.id);

    const second = startExamSession(db, exam, { userId: "u_retake", studentName: "复考学员" });
    assert.equal(second.resumed, false);
    assert.notEqual(second.session.id, first.session.id);
    const oldRow = db.prepare("SELECT status FROM exam_sessions WHERE id = ?").get(first.session.id);
    assert.equal(oldRow.status, "expired");

    // 自动备份原子写入：目录中不残留 .tmp 文件
    const backupRes = runAutoBackup(tmpDir, uploadsDir, { force: true });
    assert.equal(backupRes.skipped, false);
    const entries = fs.readdirSync(backupRes.resolvedDir);
    assert.equal(entries.some((f) => f.endsWith(".tmp")), false);
    assert.equal(entries.includes(backupRes.name), true);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
