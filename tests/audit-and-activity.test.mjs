import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs } from "../lib/core/db.mjs";
import { clearApiKeyGuardRuntimeCache, enforceLayeredApiKey } from "../lib/services/api-key-guard.mjs";
import { listApiKeyAuditLogs } from "../lib/stores/api-key-audit.mjs";
import { createOrgUnit, setOrgManagers } from "../lib/stores/org-store.mjs";
import { createScopedApiKey } from "../lib/stores/scoped-key-store.mjs";
import { createUserSession, listActiveSessions, recordSessionActivity } from "../lib/stores/session-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const makeEnv = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-audit-act-"));
  const userStore = createUserStore(dir);
  clearApiKeyGuardRuntimeCache();
  t.after(() => {
    clearApiKeyGuardRuntimeCache();
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, userStore };
};

test("#17 API Key 调用审计日志：L0 根密钥、分层 Key 放行与 403 拦截及分级管理员隔离", (t) => {
  const { dir, userStore } = makeEnv(t);
  const c1 = createOrgUnit(dir, { name: "计科院", type: "college" }).unit;
  const mgr1 = userStore.register({ username: "ak_mgr1", password: "Password123", nickname: "张老师", orgId: c1.id }).user;
  setOrgManagers(dir, c1.id, [mgr1.id]);
  const rootKey = userStore.getApiKey();

  const devRes = createScopedApiKey(dir, { name: "本地研发Key", tier: "dev", scopes: ["todo:read"] }, { isSuperAdmin: true, user: { username: "admin" } });
  const orgRes = createScopedApiKey(dir, { name: "计科教务Key", tier: "org", scopes: ["users:read"], scopeOrgIds: [c1.id] }, { isSuperAdmin: false, isOrgManager: true, user: mgr1, manageableSet: new Set([c1.id]) });

  const sendJson = (_res, code, body) => ({ code, body });

  // 1. L0 根密钥调用自动记录
  const okRoot = enforceLayeredApiKey({ headers: { "x-api-key": rootKey }, socket: { remoteAddress: "127.0.0.1" } }, {}, { dataDir: dir, userStore, pathname: "/api/banks", method: "GET", sendJson });
  assert.equal(okRoot, true);

  // 2. L1 研发 Key 放行 + 越权 403 均记录
  const okDev = enforceLayeredApiKey({ headers: { "x-api-key": devRes.rawKey }, socket: { remoteAddress: "127.0.0.1" } }, {}, { dataDir: dir, userStore, pathname: "/api/admin/todo", method: "GET", sendJson });
  assert.equal(okDev, true);
  const denyDev = enforceLayeredApiKey({ headers: { "x-api-key": devRes.rawKey }, socket: { remoteAddress: "127.0.0.1" } }, {}, { dataDir: dir, userStore, pathname: "/api/admin/users", method: "GET", sendJson });
  assert.equal(denyDev, false);

  // 3. L2 组织 Key 调用
  const okOrg = enforceLayeredApiKey({ headers: { "x-api-key": orgRes.rawKey }, socket: { remoteAddress: "127.0.0.1" } }, {}, { dataDir: dir, userStore, pathname: "/api/admin/users", method: "GET", sendJson });
  assert.equal(okOrg, true);

  // 超管可查全量日志（含 L0/L1/L2 与 403 拦截）
  const allLogs = listApiKeyAuditLogs(dir, { actor: { isSuperAdmin: true } });
  assert.equal(allLogs.length, 4);
  assert.ok(allLogs.some((l) => l.keyTier === "root" && l.path === "/api/banks"));
  assert.ok(allLogs.some((l) => l.keyTier === "dev" && l.statusCode === 403 && l.detail));
  assert.ok(allLogs.some((l) => l.keyTier === "org" && l.keyId === orgRes.key.id));

  // 仅看拦截
  const deniedOnly = listApiKeyAuditLogs(dir, { onlyDenied: true, actor: { isSuperAdmin: true } });
  assert.equal(deniedOnly.length, 1);
  assert.equal(deniedOnly[0].statusCode, 403);

  // 分级管理员仅能看到自己签发的 org Key 日志，看不到 L0/L1
  const mgrLogs = listApiKeyAuditLogs(dir, { actor: { isSuperAdmin: false, user: mgr1 } });
  assert.equal(mgrLogs.length, 1);
  assert.equal(mgrLogs[0].keyId, orgRes.key.id);
});

test("#16 在线会话活跃度细化：记录刷题/背题场景时长、防刷上限与存活/活跃统计", (t) => {
  const { dir, userStore } = makeEnv(t);
  const stu = userStore.register({ username: "act_stu", password: "Password123", nickname: "刷题同学" }).user;
  const { sessionId } = createUserSession(dir, { user: stu, ip: "10.0.0.5" });

  // 上报 30s 刷题 + 60s 背题 + 超限 999s（应被限制为 120s）
  recordSessionActivity(dir, sessionId, { mode: "practice", label: "刷题中", deltaSeconds: 30, ip: "10.0.0.5" });
  recordSessionActivity(dir, sessionId, { mode: "recite", label: "背题中", deltaSeconds: 60, ip: "10.0.0.5" });
  const capped = recordSessionActivity(dir, sessionId, { mode: "recite", label: "背题中", deltaSeconds: 999, ip: "10.0.0.5" });
  assert.equal(capped.ok, true);
  assert.equal(capped.activeSeconds, 210);
  assert.equal(capped.activityStats.practice, 30);
  assert.equal(capped.activityStats.recite, 180);

  const list = listActiveSessions(dir, { userId: stu.id });
  assert.equal(list.length, 1);
  assert.equal(list[0].lastActivity, "recite");
  assert.equal(list[0].lastActivityLabel, "背题中");
  assert.equal(list[0].activityStats.practice, 30);
  assert.equal(list[0].activityStats.recite, 180);
  assert.ok(typeof list[0].aliveSeconds === "number");
  assert.ok(typeof list[0].activeRatio === "number");
});
