import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { verifyProtectedSecret } from "../lib/core/http-guard.mjs";
import { handleAiExamRoutes } from "../lib/routes/ai-exam-routes.mjs";
import { ensureTrackedSession } from "../lib/services/security-guard.mjs";
import { beginUserTotpSetup, confirmUserTotpSetup, consumeUserTotpCode, generateTotpCode } from "../lib/services/totp.mjs";
import { sanitizeBankProgressPayload } from "../lib/stores/progress-guard.mjs";
import { completeInitialSetup, ensureSetupToken, getSetupTokenPath } from "../lib/stores/site-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { appendTodoEvent, ensureItemTimestamps, readAllTodoActivity } from "../lib/stores/todo-meta-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const mkTmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test("Batch1 P0-01: 首装初始化强制校验部署凭据并在成功后销毁 .setup-token", () => {
  const dir = mkTmp("qs-sec-b1-setup-");
  const prevSetup = process.env.SETUP_TOKEN;
  const prevAdminPwd = process.env.ADMIN_PASSWORD;
  delete process.env.SETUP_TOKEN;
  delete process.env.ADMIN_PASSWORD;
  try {
    const userStore = createUserStore(dir);
    const tokenPath = ensureSetupToken(dir);
    assert.ok(tokenPath && fs.existsSync(tokenPath));
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    assert.ok(token.length >= 32);

    const noCred = completeInitialSetup(dir, userStore, { username: "adm1", password: "Password123" });
    assert.equal(noCred.status, 403);

    const wrongCred = completeInitialSetup(dir, userStore, { username: "adm1", password: "Password123", setupToken: "wrong-token" });
    assert.equal(wrongCred.status, 403);

    const ok = completeInitialSetup(dir, userStore, { username: "adm1", password: "Password123", setupToken: token, siteName: "安全站" });
    assert.equal(ok.user.role, "admin");
    assert.equal(fs.existsSync(getSetupTokenPath(dir)), false);

    const twice = completeInitialSetup(dir, userStore, { username: "adm2", password: "Password123", setupToken: token });
    assert.equal(twice.status, 403);
  } finally {
    if (prevSetup !== undefined) process.env.SETUP_TOKEN = prevSetup;
    if (prevAdminPwd !== undefined) process.env.ADMIN_PASSWORD = prevAdminPwd;
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch1 P1-01: API Key 身份严禁进入 ensureTrackedSession 签发登录 Cookie", () => {
  const dir = mkTmp("qs-sec-b1-pat-");
  try {
    const userStore = createUserStore(dir);
    const { user } = userStore.register({ username: "pat_user", password: "Password123" });
    const req = {
      headers: { "user-agent": "UnitTest" },
      socket: { remoteAddress: "127.0.0.1" },
      _qsApiKey: { id: "key_1", tier: "user", scopes: ["self:read"] },
      _qsApiKeyUser: user
    };
    const tracked1 = ensureTrackedSession(dir, req, userStore);
    assert.equal(tracked1.sessionId, "");
    assert.equal(tracked1.setCookie, "");

    const tracked2 = ensureTrackedSession(dir, req, userStore, user);
    assert.equal(tracked2.sessionId, "");
    assert.equal(tracked2.setCookie, "");

    const sessionCnt = getDb(dir).prepare("SELECT COUNT(*) AS cnt FROM user_sessions WHERE user_id = ?").get(user.id).cnt;
    assert.equal(sessionCnt, 0);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch1 SSRF: 开启 ALLOW_LOCAL_AI=1 时普通登录用户仍禁止访问内网 AI", async () => {
  const dir = mkTmp("qs-sec-b1-ai-");
  const prevLocal = process.env.ALLOW_LOCAL_AI;
  process.env.ALLOW_LOCAL_AI = "1";
  try {
    const userStore = createUserStore(dir);
    const { user } = userStore.register({ username: "stu_ai", password: "Password123" });
    let capturedStatus = 0;
    let capturedPayload = null;
    const req = {
      method: "POST",
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
      _qsApiKeyUser: user
    };
    const res = {};
    const url = new URL("http://127.0.0.1/api/ai/models");
    const handled = await handleAiExamRoutes(req, res, url, {
      dataDir: dir,
      userStore,
      requireLoggedIn: () => true,
      readBody: async () => ({ aiConfig: { baseUrl: "http://127.0.0.1:11434/v1", apiKey: "sk-test", model: "qwen" } }),
      sendJson: (_res, status, payload) => { capturedStatus = status; capturedPayload = payload; }
    });
    assert.equal(handled, true);
    assert.equal(capturedStatus, 403);
    assert.match(String(capturedPayload?.msg || ""), /内网 AI/);
  } finally {
    if (prevLocal === undefined) delete process.env.ALLOW_LOCAL_AI;
    else process.env.ALLOW_LOCAL_AI = prevLocal;
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch1 原型污染: todo-meta-store 拒绝危险键且返回无原型字典", () => {
  const dir = mkTmp("qs-sec-b1-proto-");
  try {
    assert.equal(ensureItemTimestamps(dir, "__proto__", { status: "done" }), null);
    assert.equal(appendTodoEvent(dir, "constructor", { text: "hack" }), null);
    assert.equal(appendTodoEvent(dir, "prototype", { text: "hack" }), null);
    assert.equal(({}).updatedAt, undefined);
    assert.equal(({}).completedAt, undefined);
    const dict = readAllTodoActivity(dir);
    assert.equal(Object.getPrototypeOf(dict), null);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch1 HTML注入: sanitizeBankProgressPayload 严格按白名单净化 mockHistory", () => {
  const dir = mkTmp("qs-sec-b1-mock-");
  try {
    const store = createStore(dir);
    const { bank } = store.createBank({ name: "模拟考净化库" });
    store.importQuestions(bank.id, [{ title: "测试题", type: "0", options: ["A", "B"], answers: ["A"] }]);
    const qid = store.loadBankQuestions(bank.id)[0].id;
    const { safeData } = sanitizeBankProgressPayload(getDb(dir), bank.id, {
      mockHistory: [{
        at: "2026-12-18 12:00",
        score: "<img src=x onerror=alert(1)>",
        totalScore: "100",
        passScore: 60,
        correctCount: "<b>3</b>",
        totalCount: 5,
        wrongIds: [qid, "fake-qid"],
        extraInjected: "drop-me"
      }]
    });
    assert.equal(safeData.mockHistory.length, 1);
    assert.equal(safeData.mockHistory[0].score, 0);
    assert.equal(safeData.mockHistory[0].totalScore, 100);
    assert.equal(safeData.mockHistory[0].correctCount, 0);
    assert.deepEqual(safeData.mockHistory[0].wrongIds, [qid]);
    assert.equal("extraInjected" in safeData.mockHistory[0], false);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch1 TOTP: 同一时间步验证码仅可原子消费一次，防重放", () => {
  const dir = mkTmp("qs-sec-b1-totp-");
  try {
    const userStore = createUserStore(dir);
    const { user } = userStore.register({ username: "totp_u", password: "Password123" });
    const setup = beginUserTotpSetup(dir, user.id);
    const nowMs = Date.now();
    const stepPrevCode = generateTotpCode(setup.secret, { timeMs: nowMs - 30_000 });
    const stepCurrCode = generateTotpCode(setup.secret, { timeMs: nowMs });

    assert.equal(confirmUserTotpSetup(dir, user.id, stepPrevCode).ok, true);
    const replayPrev = consumeUserTotpCode(dir, user.id, stepPrevCode, { timeMs: nowMs });
    assert.equal(replayPrev.ok, false);
    assert.equal(replayPrev.reason, "replayed");

    const okCurr = consumeUserTotpCode(dir, user.id, stepCurrCode, { timeMs: nowMs });
    assert.equal(okCurr.ok, true);
    const replayCurr = consumeUserTotpCode(dir, user.id, stepCurrCode, { timeMs: nowMs });
    assert.equal(replayCurr.ok, false);
    assert.equal(replayCurr.reason, "replayed");
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch1 口令限流前置: 失败超限后即使提交正确口令仍被限流拦截", () => {
  const prevDisabled = process.env.RATE_LIMIT_DISABLED;
  delete process.env.RATE_LIMIT_DISABLED;
  try {
    const req = { socket: { remoteAddress: "198.51.100.77" }, headers: {} };
    const scope = "bank_pwd_unit";
    const resId = "bank_locked_1";
    for (let i = 0; i < 15; i += 1) {
      const r = verifyProtectedSecret(req, scope, resId, `wrong_${i}`, "RightSecret!");
      assert.equal(r.ok, false);
    }
    const afterBlocked = verifyProtectedSecret(req, scope, resId, "RightSecret!", "RightSecret!");
    assert.equal(afterBlocked.ok, false);
    assert.equal(afterBlocked.limited, true);
  } finally {
    if (prevDisabled !== undefined) process.env.RATE_LIMIT_DISABLED = prevDisabled;
  }
});
