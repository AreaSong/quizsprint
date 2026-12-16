import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { closeAllDbs } from "../lib/core/db.mjs";
import { createStaticFileHandler } from "../lib/core/static-server.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { isAdminRequest } from "../lib/services/auth.mjs";
import { buildBootstrapPayload } from "../lib/services/bootstrap.mjs";
import { enforceRequestSecurity } from "../lib/services/security-guard.mjs";
import { clearBruteForceRuntimeCache, getSecurityPolicy } from "../lib/services/security-policy.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import {
  formatMaintenanceElapsed,
  formatMaintenanceEta,
  isMaintenanceBlocked
} from "../public/js/features/shell/service-status-overlay.js";
import { resolveServiceMode } from "../public/js/views/system/system-service-card.js";

const createMockRes = () => {
  const chunks = [];
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  const res = new Writable({
    write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); }
  });
  res.statusCode = 0;
  res.headers = {};
  res.headersSent = false;
  res.writeHead = (code, headers = {}) => {
    res.statusCode = code;
    res.headers = { ...headers };
    res.headersSent = true;
  };
  res.on("finish", () => resolveDone());
  res.done = done;
  res.text = () => Buffer.concat(chunks).toString("utf8");
  return res;
};

const invokeApi = async ({ method, urlPath, headers = {}, body = null, env }) => {
  let outStatus = 0;
  let outPayload = null;
  const req = { method, url: urlPath, headers, socket: { remoteAddress: "127.0.0.1" } };
  const res = {};
  const sendJson = (_r, status, payload) => { outStatus = status; outPayload = payload; };
  const url = new URL(urlPath, "http://127.0.0.1");
  const okGuard = enforceRequestSecurity(env.dir, req, res, url, { userStore: env.userStore, sendJson });
  if (!okGuard) return { status: outStatus, payload: outPayload };
  const handled = await handleApiRoutes(req, res, url, {
    dataDir: env.dir,
    repoDir: process.cwd(),
    uploadsDir: path.join(env.dir, "uploads"),
    store: env.store,
    userStore: env.userStore,
    sendJson,
    readBody: async () => body,
    requireAdmin: (r, s) => {
      if (isAdminRequest(r, env.userStore.getApiKey(), env.userStore)) return true;
      sendJson(s, 401, { code: 401, msg: "需要管理员登录或有效 API Key" });
      return false;
    },
    requireGuestBrowse: () => true,
    audit: (action, target, detail) => {
      env.auditEvents.push({ action, target, detail });
    }
  });
  assert.equal(handled, true);
  return { status: outStatus, payload: outPayload };
};

test("服务可用性总闸：超管三态切换、权限隔离、503 维护元数据、health 探针与静态兜底页直出", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-svc-mode-"));
  const store = createStore(dir);
  const userStore = createUserStore(dir);
  const auditEvents = [];
  clearBruteForceRuntimeCache();
  t.after(() => {
    clearBruteForceRuntimeCache();
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const env = { dir, store, userStore, auditEvents };
  const adminKey = userStore.getApiKey();
  const stu = userStore.register({ username: "svc_stu", password: "Password123", nickname: "学员甲" }).user;
  assert.ok(stu?.id);

  // 1. 权限隔离：未登录调用 PUT /api/admin/service-mode 返回 401
  const unauth = await invokeApi({ method: "PUT", urlPath: "/api/admin/service-mode", body: { mode: "maintenance" }, env });
  assert.equal(unauth.status, 401);

  // 2. 参数校验：非法 mode 返回 400
  const badMode = await invokeApi({
    method: "PUT",
    urlPath: "/api/admin/service-mode",
    headers: { "x-api-key": adminKey },
    body: { mode: "shutdown" },
    env
  });
  assert.equal(badMode.status, 400);

  // 3. 超管开启停服维护（含主标题、说明、预计恢复时间）
  const enterMaint = await invokeApi({
    method: "PUT",
    urlPath: "/api/admin/service-mode",
    headers: { "x-api-key": adminKey },
    body: { mode: "maintenance", title: "版本升级停服维护", message: "正在更新核心服务，请稍候", eta: "2026-12-16 22:30" },
    env
  });
  assert.equal(enterMaint.status, 200);
  assert.equal(enterMaint.payload.maintenance.enabled, true);
  assert.equal(enterMaint.payload.maintenance.readonly, false);
  assert.equal(enterMaint.payload.maintenance.title, "版本升级停服维护");
  assert.equal(enterMaint.payload.maintenance.eta, "2026-12-16 22:30");
  assert.ok(enterMaint.payload.maintenance.startedAt.includes("+08:00"));
  assert.equal(auditEvents.at(-1)?.action, "service.mode_change");

  // 4. /health?probe=1 实时反映 maintenance=true，且普通访问业务接口返回带完整元数据的 503，超管正常放行
  const probeMaint = await invokeApi({ method: "GET", urlPath: "/health?probe=1", env });
  assert.equal(probeMaint.status, 200);
  assert.equal(probeMaint.payload.ok, true);
  assert.equal(probeMaint.payload.maintenance, true);
  assert.equal(probeMaint.payload.readonly, false);

  const guestBanks = await invokeApi({ method: "GET", urlPath: "/api/banks", env });
  assert.equal(guestBanks.status, 503);
  assert.equal(guestBanks.payload.maintenance, true);
  assert.equal(guestBanks.payload.title, "版本升级停服维护");
  assert.equal(guestBanks.payload.eta, "2026-12-16 22:30");

  const adminBanks = await invokeApi({ method: "GET", urlPath: "/api/banks", headers: { "x-api-key": adminKey }, env });
  assert.equal(adminBanks.status, 200);

  // 5. bootstrap 在维护态对非超管阻断业务数据但透出完整维护信息
  const bootGuest = buildBootstrapPayload({
    req: { headers: {}, socket: { remoteAddress: "127.0.0.1" } },
    store, userStore, dataDir: dir, repoDir: process.cwd()
  });
  assert.equal(bootGuest.payload.site.securityPublic.maintenance.enabled, true);
  assert.equal(bootGuest.payload.site.securityPublic.maintenance.title, "版本升级停服维护");
  assert.deepEqual(bootGuest.payload.banks, []);

  // 6. 切换为只读保护模式：普通读取放行、写入返回 503 readonly
  const enterRo = await invokeApi({
    method: "PUT",
    urlPath: "/api/admin/service-mode",
    headers: { "x-api-key": adminKey },
    body: { mode: "readonly" },
    env
  });
  assert.equal(enterRo.status, 200);
  assert.equal(enterRo.payload.maintenance.enabled, false);
  assert.equal(enterRo.payload.maintenance.readonly, true);
  assert.equal((await invokeApi({ method: "GET", urlPath: "/api/banks", env })).status, 200);
  const blockedWrite = await invokeApi({ method: "POST", urlPath: "/api/feedback", body: { content: "hi" }, env });
  assert.equal(blockedWrite.status, 503);
  assert.equal(blockedWrite.payload.readonly, true);

  // 7. 恢复正常运行：清空 startedAt，/health 恢复正常，策略持久化准确
  const backNormal = await invokeApi({
    method: "PUT",
    urlPath: "/api/admin/service-mode",
    headers: { "x-api-key": adminKey },
    body: { mode: "normal" },
    env
  });
  assert.equal(backNormal.status, 200);
  assert.equal(backNormal.payload.maintenance.enabled, false);
  assert.equal(backNormal.payload.maintenance.readonly, false);
  assert.equal(backNormal.payload.maintenance.startedAt, "");
  assert.equal(getSecurityPolicy(dir).maintenance.enabled, false);
  assert.equal((await invokeApi({ method: "GET", urlPath: "/health?probe=1", env })).payload.maintenance, false);

  // 8. 静态兜底页 /maintenance.html 零依赖直出，不被注入 SPA modulepreload/app-bundle.css
  const publicDir = path.resolve(process.cwd(), "public");
  const staticHandler = createStaticFileHandler({
    publicDir,
    uploadsDir: path.join(dir, "uploads"),
    appVersion: "2.0.0",
    sendJson: () => {}
  });
  const mRes = createMockRes();
  const served = staticHandler(publicDir, "maintenance.html", { url: "/maintenance.html?preview=1", headers: {} }, mRes);
  assert.equal(served, true);
  await mRes.done;
  assert.equal(mRes.statusCode, 200);
  assert.match(mRes.headers["Content-Security-Policy"] || "", /script-src 'self' 'unsafe-inline'/);
  const mHtml = mRes.text();
  assert.doesNotMatch(mHtml, /app-bundle\.css|modulepreload/);
  assert.match(mHtml, /\/health\?probe=1/);

  // 9. 停服维护态下首页 index.html 首帧直出 data-qs-maint="1" 且禁止缓存（防止刷新闪出业务骨架）
  const idxMaintRes = createMockRes();
  staticHandler(publicDir, "index.html", { url: "/", headers: {}, _qsMaintLock: true }, idxMaintRes);
  await idxMaintRes.done;
  assert.equal(idxMaintRes.statusCode, 200);
  assert.match(idxMaintRes.headers["Cache-Control"] || "", /no-store/);
  assert.match(idxMaintRes.text(), /<html\s+data-qs-maint="1"/);

  const idxNormalRes = createMockRes();
  staticHandler(publicDir, "index.html", { url: "/", headers: {}, _qsMaintLock: false }, idxNormalRes);
  await idxNormalRes.done;
  assert.doesNotMatch(idxNormalRes.text(), /data-qs-maint="1"/);
});

test("维护页纯工具函数：ETA 东八区格式化、已持续时长、阻断判定与模式映射", () => {
  assert.equal(formatMaintenanceEta("2026-12-16T22:15"), "2026-12-16 22:15");
  assert.equal(formatMaintenanceEta("2026-12-16T22:15:00+08:00"), "2026-12-16 22:15");
  assert.equal(formatMaintenanceEta("约 10 分钟后"), "约 10 分钟后");
  assert.equal(formatMaintenanceElapsed("2026-12-16T20:00:00+08:00", Date.parse("2026-12-16T20:25:00+08:00")), "已持续 25 分钟");
  assert.equal(formatMaintenanceElapsed("2026-12-16T20:00:00+08:00", Date.parse("2026-12-16T21:10:00+08:00")), "已持续 1 小时 10 分钟");
  assert.equal(isMaintenanceBlocked({ securityPublic: { maintenance: { enabled: true } } }, false), true);
  assert.equal(isMaintenanceBlocked({ securityPublic: { maintenance: { enabled: true } } }, true), false);
  assert.equal(resolveServiceMode({ enabled: true, readonly: false }), "maintenance");
  assert.equal(resolveServiceMode({ enabled: false, readonly: true }), "readonly");
  assert.equal(resolveServiceMode({ enabled: false, readonly: false }), "normal");
});
