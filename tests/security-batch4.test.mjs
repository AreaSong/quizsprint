import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { handle as handleSecurityRoutes } from "../lib/routes/security-routes.mjs";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { getAutoBackupFile, listAutoBackups, runAutoBackup } from "../lib/services/auto-backup.mjs";
import { readBoundedBuffer } from "../lib/services/outbound-http.mjs";
import { getSecurityPostureSummary } from "../lib/services/security-ops.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const mkTmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test("Batch4 出站预算: readBoundedBuffer 超限立即中止流并返回 body_too_large", async () => {
  let cancelled = false;
  let pulled = 0;
  const fakeStream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(4096));
    },
    cancel() {
      cancelled = true;
    }
  });
  const fakeRes = { headers: new Headers(), body: fakeStream };
  await assert.rejects(
    () => readBoundedBuffer(fakeRes, 8192),
    (err) => err?.code === "body_too_large"
  );
  assert.equal(cancelled, true);
  assert.ok(pulled <= 4);
});

test("Batch4 ReDoS: 批量建号对超长异常编号快速拒绝，无回溯阻塞", () => {
  const dir = mkTmp("qs-sec-b4-redos-");
  try {
    const userStore = createUserStore(dir);
    const evil = `${"a".repeat(20000)}1`;
    const t0 = Date.now();
    const out = userStore.batchCreateUsers({ prefix: "s", startNum: evil, endNum: evil });
    assert.match(String(out.error || ""), /32 字符以内/);
    assert.ok(Date.now() - t0 < 200);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch4 邀请码审计脱敏与 2FA 活跃管理员统计", async () => {
  const dir = mkTmp("qs-sec-b4-audit-");
  try {
    const userStore = createUserStore(dir);
    const { user: adm } = userStore.register({ username: "adm_b4", password: "Password123", role: "admin" });
    const admCookie = buildUserCookie(createUserToken(adm)).split(";")[0];
    const audits = [];
    let createdId = "";
    const req = { method: "POST", headers: { cookie: admCookie }, socket: { remoteAddress: "127.0.0.1" } };
    await handleSecurityRoutes(req, {}, new URL("http://127.0.0.1/api/admin/invites"), {
      dataDir: dir,
      userStore,
      readBody: async () => ({ code: "SECRETINVITE2026", maxUses: 5 }),
      audit: (action, target) => audits.push({ action, target }),
      sendJson: (_r, _s, p) => { createdId = p?.invite?.id || ""; }
    });
    assert.ok(createdId);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].target.includes("SECRETINVITE2026"), false, "审计日志不得包含完整邀请码明文");
    assert.ok(audits[0].target.includes("SE***26"));

    // 冻结已开启 2FA 的管理员不应计入安全基线达标
    const db = getDb(dir);
    db.prepare("UPDATE users SET totp_enabled = 1, disabled = 1 WHERE id = ?").run(adm.id);
    const overview = getSecurityPostureSummary(dir);
    const item2fa = overview.baseline.items.find((x) => x.id === "admin_2fa");
    assert.equal(item2fa?.ok, false, "已冻结的 2FA 管理员不应计入有效 2FA 保护");
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch4 备份快照: getAutoBackupFile 拒绝符号链接并返回 canHotRestore 标记", () => {
  const dir = mkTmp("qs-sec-b4-bak-");
  const uploadsDir = path.join(dir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const res = runAutoBackup(dir, uploadsDir, { force: true });
    assert.equal(res.skipped, false);
    const realFound = getAutoBackupFile(dir, res.name);
    assert.ok(realFound);
    assert.equal(realFound.canHotRestore, true);

    const linkName = "manual-20261218-120000.qsbak";
    fs.symlinkSync(path.join(res.resolvedDir, res.name), path.join(res.resolvedDir, linkName));
    assert.equal(getAutoBackupFile(dir, linkName), null, "备份目录中的符号链接必须被拒绝");
    const brokenLink = "manual-20261218-120001.qsbak";
    fs.symlinkSync(path.join(res.resolvedDir, "non-existent.qsbak"), path.join(res.resolvedDir, brokenLink));
    const listed = listAutoBackups(dir, res.resolvedDir);
    assert.equal(listed.some((b) => b.name === linkName || b.name === brokenLink), false, "listAutoBackups 应跳过符号链接及悬空链接");
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
