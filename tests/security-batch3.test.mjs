import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { previewKeyMatchedRoutes } from "../lib/core/api-key-policy.mjs";
import { handle as handleAdminCrud } from "../lib/routes/admin-crud-routes.mjs";
import { listAllMountedRoutes } from "../lib/routes/index.mjs";
import { buildUserCookie, createUserToken, getUserFromRequest, initAuthSecret, reloadAuthSecret, rotateAuthSecret } from "../lib/services/auth.mjs";
import { clearBruteForceRuntimeCache, unlockUserAccount } from "../lib/services/security-policy.mjs";
import { enforceRequestSecurity } from "../lib/services/security-guard.mjs";
import { createScopedApiKey, listScopedApiKeys } from "../lib/stores/scoped-key-store.mjs";
import { consumeInviteCode, createInviteCode } from "../lib/stores/session-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const mkTmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test("Batch3 P1-02 & P2-11: 签名密钥轮换跨连接重载同步，人工解锁基线持久化跨 worker 可见", () => {
  const dir = mkTmp("qs-sec-b3-cluster-");
  const prevSecret = process.env.AUTH_SECRET;
  delete process.env.AUTH_SECRET;
  try {
    const db = getDb(dir);
    const userStore = createUserStore(dir);
    initAuthSecret(db);
    const { user } = userStore.register({ username: "cluster_u", password: "Password123" });
    const oldToken = createUserToken(user);
    assert.ok(getUserFromRequest({ headers: { cookie: `as_qb_user=${oldToken}` } }, userStore));

    assert.equal(rotateAuthSecret(db).ok, true);
    assert.equal(reloadAuthSecret(db), true);
    assert.equal(getUserFromRequest({ headers: { cookie: `as_qb_user=${oldToken}` } }, userStore), null);
    const newToken = createUserToken(user);
    assert.equal(getUserFromRequest({ headers: { cookie: `as_qb_user=${newToken}` } }, userStore)?.id, user.id);

    assert.equal(unlockUserAccount(dir, user.id).ok, true);
    clearBruteForceRuntimeCache();
    const persisted = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get("bf_reset:u:cluster_u");
    assert.ok(persisted?.value_json, "人工解锁重置时间应持久化到 kv_store 供其他 worker 读取");
  } finally {
    if (prevSecret !== undefined) process.env.AUTH_SECRET = prevSecret;
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch3 P2-04 & P2-06: 个人资料 hideLeaderboard 严格布尔校验且单人冻结同步吊销研发 Key", async () => {
  const dir = mkTmp("qs-sec-b3-user-");
  try {
    const userStore = createUserStore(dir);
    const { user: stu } = userStore.register({ username: "bool_stu", password: "Password123" });
    const { user: adm } = userStore.register({ username: "key_adm", password: "Password123", role: "admin" });
    const { user: adm2 } = userStore.register({ username: "key_adm2", password: "Password123", role: "admin" });

    let status = 0;
    const stuCookie = buildUserCookie(createUserToken(stu)).split(";")[0];
    await handleAdminCrud(
      { method: "PUT", headers: { cookie: stuCookie }, socket: { remoteAddress: "127.0.0.1" } },
      {},
      new URL("http://127.0.0.1/api/user/profile"),
      {
        dataDir: dir,
        userStore,
        readBody: async () => ({ hideLeaderboard: "1" }),
        sendJson: (_r, s) => { status = s; }
      }
    );
    assert.equal(status, 400, "非布尔 hideLeaderboard 应被 400 拒绝");

    const keyRes = createScopedApiKey(dir, {
      name: "研发测试Key",
      tier: "dev",
      scopes: ["todo:read"]
    }, { isSuperAdmin: true, user: adm });
    assert.equal(keyRes.ok, true);

    const freezeRes = userStore.adminSetDisabled(adm.id, true, adm2.id);
    assert.equal(freezeRes.ok, true);
    const keysAfter = listScopedApiKeys(dir, { isSuperAdmin: true, user: adm2 });
    const targetKey = keysAfter.find((k) => k.id === keyRes.key.id);
    assert.equal(targetKey?.enabled, false, "单人冻结账号时应同步停用其名下研发 Key");
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch3 P2-02 & P2-03: 默认邀请码具备高熵且 consumeInviteCode 原子扣减防超发", () => {
  const dir = mkTmp("qs-sec-b3-inv-");
  try {
    const inv = createInviteCode(dir, { maxUses: 1 });
    assert.equal(inv.ok, true);
    assert.ok(inv.invite.code.length >= 24, "默认邀请码应使用至少 12 字节高熵随机值");
    assert.equal(consumeInviteCode(dir, inv.invite.id), true);
    assert.equal(consumeInviteCode(dir, inv.invite.id), false, "用尽次数后第二次原子扣减必须失败");

    const invSpaceExp = createInviteCode(dir, { maxUses: 1, expiresAt: "2099-12-31 23:59:00" });
    assert.equal(invSpaceExp.ok, true);
    assert.match(invSpaceExp.invite.expiresAt, /T.*\+08:00$/);
    assert.equal(consumeInviteCode(dir, invSpaceExp.invite.id), true);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch3 报告1 P3-01 & P3-02: 全量路由目录准确标注能力守卫且 Key 预览排除超管/禁 Key 路由", () => {
  const routes = listAllMountedRoutes();
  const capRoutes = routes.filter((r) => Boolean(r.capability));
  assert.ok(capRoutes.length >= 9);
  for (const r of capRoutes) {
    assert.equal(r.auth, `超管或 ${r.capability}`);
  }

  const preview = previewKeyMatchedRoutes({
    tier: "dev",
    scopes: ["todo:read"],
    allowedMethods: ["GET"]
  }, routes);
  const paths = preview.routes.map((r) => `${r.method} ${r.path}`);
  assert.equal(paths.includes("GET /api/admin/todo/remote-config"), false);
  assert.equal(paths.includes("GET /api/admin/todo/github"), false);
  assert.equal(paths.includes("GET /api/admin/todo/workspace"), true);
});

test("Batch3 P2-08 CSRF: 带 Cookie 伪造认证头必被 403 拦截，带有效分层 API Key 放行", () => {
  const dir = mkTmp("qs-sec-b3-csrf-");
  try {
    const userStore = createUserStore(dir);
    const { user: adm } = userStore.register({ username: "csrf_adm", password: "Password123", role: "admin" });
    const admCookie = buildUserCookie(createUserToken(adm)).split(";")[0];
    const keyRes = createScopedApiKey(dir, { name: "跨源Key", tier: "dev", scopes: ["todo:write"] }, { isSuperAdmin: true, user: adm });
    assert.equal(keyRes.ok, true);

    const url = new URL("http://127.0.0.1:8787/api/admin/todo/item");
    let fakeStatus = 0;
    const fakeAllowed = enforceRequestSecurity(
      dir,
      { method: "POST", headers: { host: "127.0.0.1:8787", origin: "https://evil.example", cookie: admCookie, "x-api-key": "ak_dev_forged_invalid" }, socket: { remoteAddress: "127.0.0.1" } },
      {},
      url,
      { userStore, sendJson: (_r, s) => { fakeStatus = s; } }
    );
    assert.equal(fakeAllowed, false);
    assert.equal(fakeStatus, 403);

    let validStatus = 0;
    const validAllowed = enforceRequestSecurity(
      dir,
      { method: "POST", headers: { host: "127.0.0.1:8787", origin: "https://client.example", cookie: admCookie, "x-api-key": keyRes.rawKey }, socket: { remoteAddress: "127.0.0.1" } },
      {},
      url,
      { userStore, sendJson: (_r, s) => { validStatus = s; } }
    );
    assert.equal(validAllowed, true);
    assert.equal(validStatus, 0);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
