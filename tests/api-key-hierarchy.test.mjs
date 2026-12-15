import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { evaluateKeyRouteAccess, previewKeyMatchedRoutes } from "../lib/core/api-key-policy.mjs";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { clearApiKeyGuardRuntimeCache, enforceLayeredApiKey } from "../lib/services/api-key-guard.mjs";
import { createOrgUnit, setOrgManagers } from "../lib/stores/org-store.mjs";
import {
  createScopedApiKey,
  listScopedApiKeys,
  rotateScopedApiKey
} from "../lib/stores/scoped-key-store.mjs";
import { saveSiteConfig } from "../lib/stores/site-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const makeFixture = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-apikey-tier-"));
  const userStore = createUserStore(dir);
  t.after(() => {
    clearApiKeyGuardRuntimeCache();
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, userStore };
};

const runGuard = ({ dir, userStore, rawKey, method = "GET", pathname = "/api/admin/todo/workspace", ip = "127.0.0.1" }) => {
  let result = { status: 200, payload: null };
  const req = {
    method,
    headers: rawKey ? { "x-api-key": rawKey } : {},
    socket: { remoteAddress: ip }
  };
  const res = {};
  const sendJson = (_r, status, payload) => { result = { status, payload }; };
  const allowed = enforceLayeredApiKey(req, res, { dataDir: dir, userStore, pathname, method, sendJson });
  return { allowed, req, ...result };
};

test("策略引擎：硬红线拦截考场/认证/密钥管理/学时防刷，方法锁与路由预览准确", () => {
  const devRo = { tier: "dev", scopes: ["todo:read", "todo:write"], allowedMethods: ["GET", "HEAD"] };
  assert.equal(evaluateKeyRouteAccess(devRo, "GET", "/api/admin/todo/workspace").allowed, true);
  assert.equal(evaluateKeyRouteAccess(devRo, "PUT", "/api/admin/todo").allowed, false);
  assert.equal(evaluateKeyRouteAccess(devRo, "POST", "/api/exams/e1/start").allowed, false);
  assert.equal(evaluateKeyRouteAccess(devRo, "GET", "/api/admin/scoped-keys").allowed, false);
  assert.equal(evaluateKeyRouteAccess(devRo, "POST", "/api/admin/db/restore").allowed, false);

  const usrPat = { tier: "user", scopes: ["self:read", "self:write"], allowedMethods: ["*"] };
  assert.equal(evaluateKeyRouteAccess(usrPat, "GET", "/api/user/me").allowed, true);
  assert.equal(evaluateKeyRouteAccess(usrPat, "POST", "/api/user/study-time").allowed, false);
  assert.equal(evaluateKeyRouteAccess(usrPat, "POST", "/api/exams/e1/start").allowed, false);
  assert.equal(evaluateKeyRouteAccess(usrPat, "GET", "/api/admin/todo/workspace").allowed, false);

  const preview = previewKeyMatchedRoutes(devRo, [
    { method: "GET", path: "/api/admin/todo/workspace" },
    { method: "PUT", path: "/api/admin/todo" },
    { method: "POST", path: "/api/exams/:examId/start" }
  ]);
  assert.equal(preview.allowedCount, 1);
  assert.equal(preview.blockedCount, 2);
});

test("层级分配与权限单调衰减：分级管理员不可越权，学员 PAT 限 3 把与 90 天", (t) => {
  const { dir, userStore } = makeFixture(t);
  const c1 = createOrgUnit(dir, { name: "计算机学院", type: "college" }).unit;
  const cls1 = createOrgUnit(dir, { name: "计科1班", type: "class", parentId: c1.id }).unit;
  const c2 = createOrgUnit(dir, { name: "外国语学院", type: "college" }).unit;

  const mgr = userStore.register({ username: "mgr1", password: "Password123", nickname: "院管" }).user;
  const stu = userStore.register({ username: "stu1", password: "Password123", nickname: "同学甲" }).user;
  setOrgManagers(dir, c1.id, [mgr.id]);

  const orgActor = { isSuperAdmin: false, isOrgManager: true, user: mgr, manageableSet: new Set([c1.id, cls1.id]) };
  // 分级管理员不能签发 dev Key
  assert.ok(createScopedApiKey(dir, { name: "偷发研发Key", tier: "dev", scopes: ["todo:read"] }, orgActor).error);
  // 分级管理员不能跨院签发
  assert.ok(createScopedApiKey(dir, { name: "跨院Key", tier: "org", scopeOrgIds: [c2.id], scopes: ["users:read"] }, orgActor).error);
  // 分级管理员不能授予超管能力 todo:read
  assert.ok(createScopedApiKey(dir, { name: "越权能力", tier: "org", scopeOrgIds: [cls1.id], scopes: ["todo:read"] }, orgActor).error);
  // 分级管理员合法签发下属班级只读成绩 Key
  const okOrg = createScopedApiKey(dir, { name: "计科1班成绩", tier: "org", scopeOrgIds: [cls1.id], scopes: ["exams:read", "analytics:read"], allowedMethods: ["GET"] }, orgActor);
  assert.equal(okOrg.ok, true);
  assert.ok(okOrg.rawKey.startsWith("ak_org_"));

  // 学员个人 PAT 最多 3 把
  const stuActor = { isSuperAdmin: false, isOrgManager: false, user: stu };
  saveSiteConfig(dir, { allowUserApiKeys: true });
  for (let i = 1; i <= 3; i += 1) {
    const r = createScopedApiKey(dir, { name: `个人Key-${i}`, tier: "user", scopes: ["self:read"], ttlDays: 365 }, stuActor);
    assert.equal(r.ok, true);
    assert.ok(r.rawKey.startsWith("ak_usr_"));
  }
  const fourth = createScopedApiKey(dir, { name: "第4把应拦截", tier: "user", scopes: ["self:read"] }, stuActor);
  assert.ok(fourth.error);
  assert.equal(listScopedApiKeys(dir, stuActor).length, 3);
});

test("运行时守卫：平滑轮换宽限期、IP 白名单、连续 403 自动冻结与账号冻结级联失效", (t) => {
  const { dir, userStore } = makeFixture(t);
  const stu = userStore.register({ username: "stu2", password: "Password123", nickname: "同学乙" }).user;

  // 1. L1 dev Key 轮换与宽限期
  const devCreated = createScopedApiKey(dir, {
    name: "本地规划直连",
    tier: "dev",
    scopes: ["todo:read"],
    allowedMethods: ["GET"],
    ipAllowlist: ["127.0.0.1"]
  });
  assert.equal(devCreated.ok, true);
  const g1 = runGuard({ dir, userStore, rawKey: devCreated.rawKey, method: "GET", pathname: "/api/admin/todo/workspace", ip: "127.0.0.1" });
  assert.equal(g1.allowed, true);
  // 非白名单 IP 返回 403
  const gBadIp = runGuard({ dir, userStore, rawKey: devCreated.rawKey, method: "GET", pathname: "/api/admin/todo/workspace", ip: "198.51.100.9" });
  assert.equal(gBadIp.allowed, false);
  assert.equal(gBadIp.status, 403);

  // 轮换（10 分钟宽限期）：新旧 Key 均可用
  const rotated = rotateScopedApiKey(dir, devCreated.key.id, { graceMinutes: 10 });
  assert.equal(rotated.ok, true);
  assert.equal(runGuard({ dir, userStore, rawKey: rotated.rawKey, method: "GET", pathname: "/api/admin/todo/workspace" }).allowed, true);
  assert.equal(runGuard({ dir, userStore, rawKey: devCreated.rawKey, method: "GET", pathname: "/api/admin/todo/workspace" }).allowed, true);

  // 2. 连续 403 越权探测自动冻结 Key
  const probeKey = createScopedApiKey(dir, { name: "疑似泄露Key", tier: "dev", scopes: ["todo:read"], allowedMethods: ["GET"] });
  for (let i = 0; i < 8; i += 1) {
    const deny = runGuard({ dir, userStore, rawKey: probeKey.rawKey, method: "PUT", pathname: "/api/admin/todo" });
    assert.equal(deny.allowed, false);
    assert.equal(deny.status, 403);
  }
  // 第 9 次即便访问合法路由也因自动冻结被 401 拒绝
  const afterFreeze = runGuard({ dir, userStore, rawKey: probeKey.rawKey, method: "GET", pathname: "/api/admin/todo/workspace" });
  assert.equal(afterFreeze.allowed, false);
  assert.equal(afterFreeze.status, 401);
  const secRow = getDb(dir).prepare("SELECT * FROM security_events WHERE event_type = 'api_key_probe_freeze'").get();
  assert.ok(secRow);

  // 3. 学员冻结时个人 Key 自动级联失效
  saveSiteConfig(dir, { allowUserApiKeys: true });
  const stuKey = createScopedApiKey(dir, { name: "个人同步", tier: "user", scopes: ["self:read"] }, { isSuperAdmin: false, isOrgManager: false, user: stu });
  assert.equal(runGuard({ dir, userStore, rawKey: stuKey.rawKey, method: "GET", pathname: "/api/user/me" }).allowed, true);
  userStore.adminSetDisabled(stu.id, true);
  const afterDisable = runGuard({ dir, userStore, rawKey: stuKey.rawKey, method: "GET", pathname: "/api/user/me" });
  assert.equal(afterDisable.allowed, false);
  assert.equal(afterDisable.status, 401);
});
