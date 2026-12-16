import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { getDb } from "../lib/core/db.mjs";
import { buildAuthEtagScope } from "../lib/core/http-etag.mjs";
import { createStaticFileHandler } from "../lib/core/static-server.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { buildUserCookie, createUserToken, getUserFromRequest, initAuthSecret, isAdminRequest } from "../lib/services/auth.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { ensureFeedbackTable } from "../lib/stores/feedback-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { listProjectUpdates } from "../public/js/features/shell/project-updates.js";

const REPO_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const reqHttp = (port, p, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port, path: p, headers }, (res) => {
    const chunks = [];
    res.on("data", (c) => chunks.push(c));
    res.on("end", () => {
      const raw = Buffer.concat(chunks);
      let json = null;
      try { json = raw.length ? JSON.parse(raw.toString("utf8")) : null; } catch {}
      resolve({ status: res.statusCode, headers: res.headers, raw, json });
    });
  }).on("error", reject);
});

const createMockApiServer = (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-perf-deep-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const db = getDb(dataDir);
  initAuthSecret(db);
  ensureFeedbackTable(db);
  const store = createStore(dataDir);
  const userStore = createUserStore(dataDir);
  const examStore = createExamStore(dataDir);

  const sendJson = (res, status, payload, extra = {}) => {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(body.length), ...extra });
    res.end(body);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    res._qsAcceptEncoding = req.headers["accept-encoding"] || "";
    const ctx = {
      store, userStore, examStore, dataDir, repoDir: REPO_DIR,
      uploadsDir: path.join(dataDir, "uploads"),
      readBody: async () => ({}),
      sendJson,
      sendDownload: () => {},
      requireAdmin: () => true,
      requireGuestAllowed: () => true
    };
    const handled = await handleApiRoutes(req, res, url, ctx);
    if (!handled) sendJson(res, 404, { code: 404, msg: "not found" });
  });
  return { server, dataDir, db, store, userStore, examStore };
};

test("theme-boot.js 版本化 immutable 缓存、app-bundle.css 严格版本校验与 0ms 骨架注入", async (t) => {
  const pubDir = path.resolve(REPO_DIR, "public");
  const upDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-up-deep-"));
  t.after(() => fs.rmSync(upDir, { recursive: true, force: true }));

  const serve = createStaticFileHandler({
    publicDir: pubDir,
    uploadsDir: upDir,
    appVersion: "2.0.0",
    sendJson: (res, code, data) => { res.writeHead(code); res.end(JSON.stringify(data)); }
  });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    if (!serve(pubDir, rel, req, res)) { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const { port } = srv.address();

  const htmlRes = await reqHttp(port, "/", { "Accept-Encoding": "br" });
  assert.equal(htmlRes.status, 200);
  const html = zlib.brotliDecompressSync(htmlRes.raw).toString("utf8");

  // 1. theme-boot.js 注入精确哈希版本，命中即返回 immutable，旧版或无版本返回 no-cache
  const bootMatch = html.match(/src="(\/theme-boot\.js\?v=2\.0\.0-[a-f0-9-]+)"/);
  assert.ok(bootMatch, "index.html 应为 theme-boot.js 注入内容哈希版本参数");
  const bootImm = await reqHttp(port, bootMatch[1]);
  assert.equal(bootImm.status, 200);
  assert.match(String(bootImm.headers["cache-control"] || ""), /immutable/);
  const bootStale = await reqHttp(port, "/theme-boot.js?v=stale-0");
  assert.equal(bootStale.headers["cache-control"], "no-cache");

  // 2. app-bundle.css 仅当精确匹配当前内容哈希时返回 immutable，错误 ?v=old 返回 no-cache
  const cssMatch = html.match(/href="(\/css\/app-bundle\.css\?v=2\.0\.0-[a-f0-9]+)"/);
  assert.ok(cssMatch);
  const cssImm = await reqHttp(port, cssMatch[1]);
  assert.equal(cssImm.status, 200);
  assert.match(String(cssImm.headers["cache-control"] || ""), /immutable/);
  const cssStale = await reqHttp(port, "/css/app-bundle.css?v=old-version");
  assert.equal(cssStale.status, 200);
  assert.equal(cssStale.headers["cache-control"], "no-cache");

  // 3. theme-boot.js 包含 0ms 首帧预挂载骨架钩子（早于 ES Module 下载）
  const bootCode = fs.readFileSync(path.join(pubDir, "theme-boot.js"), "utf8");
  assert.match(bootCode, /data-qs-boot-sk/);
  assert.match(bootCode, /MutationObserver/);
});

test("首屏 /api/bootstrap 精简日志瘦身 >90% 且未读更新 ID 一致，/api/site/changelog 按需完整加载与角色隔离", async (t) => {
  const { server, dataDir, userStore } = createMockApiServer(t);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address();

  const stu = userStore.register({ username: "stu_cl", password: "Password123", nickname: "学员" }).user;
  const stuCookie = buildUserCookie(createUserToken(stu), false).split(";")[0];
  const adm = userStore.register({ username: "adm_cl", password: "Password123", nickname: "超管" }).user;
  getDb(dataDir).prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(adm.id);
  const admCookie = buildUserCookie(createUserToken(userStore.getUserById(adm.id)), false).split(";")[0];

  const bootAdm = await reqHttp(port, "/api/bootstrap", { Cookie: admCookie });
  assert.equal(bootAdm.status, 200);
  assert.equal(bootAdm.json.site.changelogTruncated, true);
  assert.equal(bootAdm.json.site.changelogAdminMarkers, undefined);
  assert.ok(bootAdm.raw.length < 30 * 1024, `超管首屏 bootstrap 载荷应大幅瘦身，当前 ${bootAdm.raw.length} B`);

  const clAdm = await reqHttp(port, "/api/site/changelog", { Cookie: admCookie });
  assert.equal(clAdm.status, 200);
  assert.ok(clAdm.headers.etag);
  assert.ok(clAdm.json.changelog.length > bootAdm.json.site.changelog.length * 4);
  assert.ok(Array.isArray(clAdm.json.changelogAdminMarkers) && clAdm.json.changelogAdminMarkers.length > 0);
  assert.equal((await reqHttp(port, "/api/site/changelog", { Cookie: admCookie, "If-None-Match": clAdm.headers.etag })).status, 304);

  // 未读项目更新条目 ID 在精简摘要与完整日志间 100% 匹配
  const bootIds = listProjectUpdates(bootAdm.json.site.changelog).map((x) => x.id);
  const fullIds = listProjectUpdates(clAdm.json.changelog).slice(0, bootIds.length).map((x) => x.id);
  assert.ok(bootIds.length > 0);
  assert.deepEqual(bootIds, fullIds);

  // 学员不能复用到超管的 ETag 且不返回 changelogAdminMarkers
  const clStu = await reqHttp(port, "/api/site/changelog", { Cookie: stuCookie, "If-None-Match": clAdm.headers.etag });
  assert.equal(clStu.status, 200);
  assert.equal(clStu.json.changelogAdminMarkers, undefined);
  assert.notEqual(clStu.headers.etag, clAdm.headers.etag);
});

test("新增 ETag 304 接口覆盖与 apiKeyId 隔离、请求级鉴权缓存生效", async (t) => {
  const { server, dataDir, userStore } = createMockApiServer(t);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address();

  const adm = userStore.register({ username: "adm_et2", password: "Password123", nickname: "超管" }).user;
  getDb(dataDir).prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(adm.id);
  const admUser = userStore.getUserById(adm.id);
  const admCookie = buildUserCookie(createUserToken(admUser), false).split(";")[0];

  const endpoints = [
    "/api/user/submissions",
    "/api/admin/users?paged=1&page=1",
    "/api/admin/orgs",
    "/api/admin/audit-logs",
    "/api/admin/login-logs",
    "/api/user/feedback",
    "/api/admin/feedback",
    "/api/messages",
    "/api/messages/conversations",
    "/api/admin/todo/workspace",
    "/api/roadmap",
    "/api/admin/device-profiles"
  ];
  for (const ep of endpoints) {
    const r200 = await reqHttp(port, ep, { Cookie: admCookie });
    assert.equal(r200.status, 200, ep);
    assert.ok(r200.headers.etag, `${ep} 应返回 ETag`);
    const r304 = await reqHttp(port, ep, { Cookie: admCookie, "If-None-Match": r200.headers.etag });
    assert.equal(r304.status, 304, `${ep} 应命中 304`);
    assert.equal(r304.raw.length, 0);
  }

  // buildAuthEtagScope 区分 apiKeyId，防止匿名访客与 L1 Key 碰撞
  assert.notEqual(
    buildAuthEtagScope({ apiKeyId: "ak_dev_1", extra: "site:0" }),
    buildAuthEtagScope({ apiKeyId: "", extra: "site:0" })
  );

  // 请求级鉴权缓存：同一 req 重复调用只查库一次，修改 Cookie 后自动失效
  let lookupCount = 0;
  const spyStore = {
    getUserById: (id) => { lookupCount += 1; return userStore.getUserById(id); }
  };
  const mockReq = { headers: { cookie: admCookie } };
  assert.equal(getUserFromRequest(mockReq, spyStore)?.id, adm.id);
  assert.equal(isAdminRequest(mockReq, "", spyStore), true);
  assert.equal(getUserFromRequest(mockReq, spyStore)?.id, adm.id);
  assert.equal(lookupCount, 1);
  mockReq.headers.cookie = "";
  assert.equal(getUserFromRequest(mockReq, spyStore), null);
});

test("新增 10 项数据库复合索引全部被查询计划命中且消除临时排序", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-idx-deep-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = getDb(dir);
  ensureFeedbackTable(db);

  const checks = [
    ["SELECT location, created_at FROM login_logs WHERE user_id = ? AND status = 'success' ORDER BY created_at DESC LIMIT 1", ["u1"], /idx_login_logs_user_status_time/],
    ["SELECT * FROM user_feedback ORDER BY created_at DESC LIMIT 50", [], /idx_user_feedback_created/],
    ["SELECT * FROM device_profiles ORDER BY updated_at DESC LIMIT 200", [], /idx_dev_profiles_updated/],
    ["SELECT * FROM invite_codes WHERE LOWER(code) = LOWER(?)", ["abc"], /idx_invite_codes_lower/],
    ["SELECT id, title FROM exams ORDER BY created_at DESC", [], /idx_exams_created/],
    ["SELECT bank_id, question_id FROM question_wrong_stats WHERE wrong_count > 0 ORDER BY wrong_count DESC, updated_at DESC LIMIT 20", [], /idx_wrong_stats_rank_updated/],
    ["SELECT bank_id FROM question_wrong_stats WHERE question_id = ?", ["q1"], /idx_wrong_stats_qid/],
    ["SELECT * FROM api_key_audit_logs WHERE owner_user_id = ? AND key_tier = 'org' ORDER BY created_at DESC LIMIT 50", ["u1"], /idx_api_key_audit_owner_tier_time/],
    ["SELECT * FROM users WHERE org_id = ? ORDER BY created_at DESC LIMIT 30", ["o1"], /idx_users_org_created/],
    ["SELECT id FROM org_units WHERE name = ?", ["1班"], /idx_org_units_name/]
  ];
  for (const [sql, params, expectedRe] of checks) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => r.detail).join(" | ");
    assert.match(plan, expectedRe, `SQL 未命中预期索引: ${sql} -> ${plan}`);
    assert.doesNotMatch(plan, /USE TEMP B-TREE/, `SQL 仍触发临时排序: ${sql} -> ${plan}`);
  }
  const sesPlan = db.prepare("EXPLAIN QUERY PLAN SELECT id FROM user_sessions WHERE expires_at <= ?").all("2026-01-01").map((r) => r.detail).join(" | ");
  assert.match(sesPlan, /idx_user_sessions_expires/);
});

test("逐页专属骨架屏支持列表/网格形态、侧栏折叠与专属学习/个人中心结构", async () => {
  const { renderRouteSkeletonHtml } = await import("../public/js/ui/skeleton.js");
  assert.match(renderRouteSkeletonHtml("banks", { viewMode: "list" }), /qs-sk-list-row/);
  assert.match(renderRouteSkeletonHtml("banks", { viewMode: "grid" }), /qs-sk-banks-grid/);
  assert.doesNotMatch(renderRouteSkeletonHtml("practice", { asideCollapsed: true }), /qs-sk-practice-layout/);
  assert.match(renderRouteSkeletonHtml("exams", { viewMode: "list" }), /qs-sk-list-row/);
  assert.match(renderRouteSkeletonHtml("exams", { viewMode: "grid" }), /qs-sk-cards-grid/);
  assert.match(renderRouteSkeletonHtml("learning"), /qs-sk-list-row/);
  assert.doesNotMatch(renderRouteSkeletonHtml("account"), /qs-sk-kpi-4/);
});
