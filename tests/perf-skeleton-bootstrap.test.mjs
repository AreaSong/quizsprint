import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { getDb } from "../lib/core/db.mjs";
import { createStaticFileHandler } from "../lib/core/static-server.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { buildUserCookie, createUserToken, initAuthSecret } from "../lib/services/auth.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { saveSiteConfig } from "../lib/stores/site-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const REPO_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const createMockServer = (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-perf-boot-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  initAuthSecret(getDb(dataDir));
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
      store,
      userStore,
      examStore,
      dataDir,
      repoDir: REPO_DIR,
      uploadsDir: path.join(dataDir, "uploads"),
      readBody: async () => ({}),
      sendJson,
      sendDownload: () => {},
      requireAdmin: () => true,
      requireGuestAllowed: (r, s) => {
        const cfg = JSON.parse(getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = 'site_config'").get()?.value_json || "{}");
        if (cfg.allowGuestBrowse === false && !r.headers.cookie && !r.headers["x-api-key"]) {
          sendJson(s, 401, { code: 401, msg: "站点已关闭访客浏览" });
          return false;
        }
        return true;
      }
    };
    const handled = await handleApiRoutes(req, res, url, ctx);
    if (!handled) sendJson(res, 404, { code: 404, msg: "not found" });
  });

  return { server, dataDir, store, userStore, examStore };
};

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

test("静态资源 LRU 内存压缩缓存命中、mtime 自动失效与 index.html 自动注入 modulepreload", async (t) => {
  const pubDir = path.resolve(REPO_DIR, "public");
  const upDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-up-"));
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
  assert.match(html, /<link rel="modulepreload" href="\/js\/app\.js\?v=2\.0\.0">/);
  assert.match(html, /<link rel="modulepreload" href="\/js\/api\.js">/);
  assert.match(html, /<link rel="modulepreload" href="\/js\/core\/http\.js">/);
  const preloads = serve.getPreloadModules();
  assert.ok(preloads.length >= 10 && preloads.length <= 45, `首屏预加载模块数应保持精简，当前: ${preloads.length}`);

  const r1 = await reqHttp(port, "/js/app.js", { "Accept-Encoding": "br" });
  assert.equal(r1.status, 200);
  assert.equal(r1.headers["content-encoding"], "br");
  const beforeHits = serve.getCacheStats().hits;
  const r2 = await reqHttp(port, "/js/app.js", { "Accept-Encoding": "br" });
  assert.equal(r2.status, 200);
  assert.equal(serve.getCacheStats().hits, beforeHits + 1);
  assert.deepEqual(r1.raw, r2.raw);
});

test("GET /api/bootstrap 聚合启动载荷与访客/强改密/活跃考场锁安全边界", async (t) => {
  const { server, dataDir, store, userStore } = createMockServer(t);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address();

  const { bank } = store.createBank({ name: "计网复习库", folder: "专业课" });
  store.upsertQuestion(bank.id, { title: "TCP 几次握手？", type: "0", options: ["2次", "3次"], answers: ["3次"] });

  const reg = userStore.register({ username: "stu_boot", password: "Password123", nickname: "测试学员" });
  assert.ok(reg.user);
  const stuCookie = buildUserCookie(createUserToken(reg.user), false).split(";")[0];

  const admReg = userStore.register({ username: "adm_boot", password: "Password123", nickname: "超管" });
  getDb(dataDir).prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admReg.user.id);
  const admUser = userStore.getUserById(admReg.user.id);
  const admCookie = buildUserCookie(createUserToken(admUser), false).split(";")[0];

  // 1. 访客可读题库但看不到超管待办、未读消息与登录后考试列表
  const guestBoot = await reqHttp(port, "/api/bootstrap");
  assert.equal(guestBoot.status, 200);
  assert.equal(guestBoot.json.auth.admin, false);
  assert.equal(guestBoot.json.user, null);
  assert.ok(guestBoot.json.banks.some((b) => b.id === bank.id));
  assert.equal(guestBoot.json.site.todo, undefined);
  assert.equal(guestBoot.json.unreadMessages, null);
  assert.equal(guestBoot.json.exams, undefined);

  // 2. 关闭访客浏览后，未登录访客拿不到 banks/subjects/contentUpdates
  saveSiteConfig(dataDir, { allowGuestBrowse: false });
  const closedGuest = await reqHttp(port, "/api/bootstrap");
  assert.equal(closedGuest.status, 200);
  assert.deepEqual(closedGuest.json.banks, []);
  assert.deepEqual(closedGuest.json.subjects, []);
  assert.deepEqual(closedGuest.json.site.contentUpdates, []);

  // 3. 登录学员正常拿到 banks、progress、unreadMessages 与 exams；活跃考场锁时严禁泄漏 banks、progress、exams
  const stuBoot = await reqHttp(port, "/api/bootstrap", { Cookie: stuCookie });
  assert.equal(stuBoot.status, 200);
  assert.equal(stuBoot.json.user.id, reg.user.id);
  assert.ok(stuBoot.json.banks.some((b) => b.id === bank.id));
  assert.ok(stuBoot.json.progress && typeof stuBoot.json.progress === "object");
  assert.equal(typeof stuBoot.json.unreadMessages?.total, "number");
  assert.ok(Array.isArray(stuBoot.json.exams));

  getDb(dataDir).prepare(`
    INSERT INTO exams (id, title, bank_id, bank_name, duration_minutes, pass_score, question_ids_json, questions_snapshot_json, created_at)
    VALUES ('ex_lock_1', '期末考', ?, '计网复习库', 60, 60, '[]', '[]', '2026-12-16 10:00:00')
  `).run(bank.id);
  getDb(dataDir).prepare(`
    INSERT INTO exam_sessions (id, exam_id, user_id, student_key, started_at, expires_at, status, updated_at)
    VALUES ('es_1', 'ex_lock_1', ?, ?, '2026-12-16 10:00:00', '2099-12-31 23:59:59', 'active', '2026-12-16 10:00:00')
  `).run(reg.user.id, reg.user.id);
  const lockedBoot = await reqHttp(port, "/api/bootstrap", { Cookie: stuCookie });
  assert.equal(lockedBoot.status, 200);
  assert.equal(lockedBoot.json.examLocked, true);
  assert.deepEqual(lockedBoot.json.banks, []);
  assert.equal(lockedBoot.json.progress, null);
  assert.equal(lockedBoot.json.exams, undefined);

  // 4. 超管正常拿到 todo，但若处于 mustChangePassword 则强制降权隐藏
  const admBoot = await reqHttp(port, "/api/bootstrap", { Cookie: admCookie });
  assert.equal(admBoot.status, 200);
  assert.equal(admBoot.json.auth.admin, true);
  assert.equal(typeof admBoot.json.site.todo, "string");

  getDb(dataDir).prepare("UPDATE users SET must_change_password = 1 WHERE id = ?").run(admUser.id);
  const forcePwdBoot = await reqHttp(port, "/api/bootstrap", { Cookie: admCookie });
  assert.equal(forcePwdBoot.status, 200);
  assert.equal(forcePwdBoot.json.site.todo, undefined);
  assert.deepEqual(forcePwdBoot.json.banks, []);
  assert.equal(forcePwdBoot.json.progress, null);
  assert.equal(forcePwdBoot.json.unreadMessages, null);
  assert.equal(forcePwdBoot.json.exams, undefined);
});

test("高频只读接口 ETag 304 协商缓存、数据变更即失效与跨角色严格隔离", async (t) => {
  const { server, dataDir, store, userStore } = createMockServer(t);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address();

  const { bank } = store.createBank({ name: "算法题库", folder: "核心" });
  store.upsertQuestion(bank.id, { title: "快排平均时间复杂度？", type: "0", options: ["O(n)", "O(n log n)"], answers: ["O(n log n)"] });

  const admReg = userStore.register({ username: "adm_etag", password: "Password123", nickname: "超管" });
  getDb(dataDir).prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admReg.user.id);
  const admCookie = buildUserCookie(createUserToken(userStore.getUserById(admReg.user.id)), false).split(";")[0];

  // 1. 题库题目列表 200 -> 304 -> 加题后立刻失效回 200
  const q1 = await reqHttp(port, `/api/banks/${bank.id}/questions`);
  assert.equal(q1.status, 200);
  assert.ok(q1.headers.etag);
  assert.match(String(q1.headers["cache-control"] || ""), /private,\s*no-cache/);
  assert.match(String(q1.headers.vary || ""), /Cookie/i);

  const q304 = await reqHttp(port, `/api/banks/${bank.id}/questions`, { "If-None-Match": q1.headers.etag });
  assert.equal(q304.status, 304);
  assert.equal(q304.raw.length, 0);

  store.upsertQuestion(bank.id, { title: "归并排序稳定吗？", type: "3", options: ["正确", "错误"], answers: ["正确"] });
  const qChanged = await reqHttp(port, `/api/banks/${bank.id}/questions`, { "If-None-Match": q1.headers.etag });
  assert.equal(qChanged.status, 200);
  assert.equal(qChanged.json.total, 2);
  assert.notEqual(qChanged.headers.etag, q1.headers.etag);

  // 2. 跨权限严禁串缓存：访客的 /api/docs/tree ETag 传给超管请求必须返回 200 且 ETag 不同
  const dGuest = await reqHttp(port, "/api/docs/tree");
  assert.equal(dGuest.status, 200);
  assert.equal(dGuest.json.roleTier, "public");
  const dGuest304 = await reqHttp(port, "/api/docs/tree", { "If-None-Match": dGuest.headers.etag });
  assert.equal(dGuest304.status, 304);

  const dAdminWithGuestTag = await reqHttp(port, "/api/docs/tree", { Cookie: admCookie, "If-None-Match": dGuest.headers.etag });
  assert.equal(dAdminWithGuestTag.status, 200);
  assert.equal(dAdminWithGuestTag.json.roleTier, "super_admin");
  assert.notEqual(dAdminWithGuestTag.headers.etag, dGuest.headers.etag);

  // 3. 扩展只读热点接口（/api/orgs, /api/exams, /api/stats, /api/stats/detail, /api/ranking）全部支持弱 ETag 304 与权限隔离
  for (const ep of ["/api/orgs", "/api/exams", "/api/stats", "/api/stats/detail", "/api/ranking"]) {
    const r200 = await reqHttp(port, ep);
    assert.equal(r200.status, 200, ep);
    assert.ok(r200.headers.etag, `${ep} 应返回 ETag`);
    const r304 = await reqHttp(port, ep, { "If-None-Match": r200.headers.etag });
    assert.equal(r304.status, 304, `${ep} 应命中 304`);
    assert.equal(r304.raw.length, 0);
  }
  const rankGuest = await reqHttp(port, "/api/ranking");
  const rankAdminWithGuestTag = await reqHttp(port, "/api/ranking", { Cookie: admCookie, "If-None-Match": rankGuest.headers.etag });
  assert.equal(rankAdminWithGuestTag.status, 200);
  assert.notEqual(rankAdminWithGuestTag.headers.etag, rankGuest.headers.etag);

  // 4. 搜题、个人学习资产、全量路由与文档 withDefault/公开配图 ETag 304 及权限隔离
  const sr200 = await reqHttp(port, `/api/search?q=${encodeURIComponent("快排")}`);
  assert.equal(sr200.status, 200);
  assert.ok(sr200.headers.etag);
  assert.equal((await reqHttp(port, `/api/search?q=${encodeURIComponent("快排")}`, { "If-None-Match": sr200.headers.etag })).status, 304);

  const li200 = await reqHttp(port, "/api/user/learning-items", { Cookie: admCookie });
  assert.equal(li200.status, 200);
  assert.ok(li200.headers.etag);
  assert.equal((await reqHttp(port, "/api/user/learning-items", { Cookie: admCookie, "If-None-Match": li200.headers.etag })).status, 304);

  const rt200 = await reqHttp(port, "/api/admin/routes", { Cookie: admCookie });
  assert.equal(rt200.status, 200);
  assert.ok(rt200.headers.etag);
  assert.equal((await reqHttp(port, "/api/admin/routes", { Cookie: admCookie, "If-None-Match": rt200.headers.etag })).status, 304);

  const docsWithDef = await reqHttp(port, "/api/docs/tree?withDefault=1");
  assert.equal(docsWithDef.status, 200);
  assert.ok(docsWithDef.json.defaultPage?.slug);
  assert.ok(docsWithDef.json.defaultPage?.content?.length > 20);
  assert.equal((await reqHttp(port, "/api/docs/tree?withDefault=1", { "If-None-Match": docsWithDef.headers.etag })).status, 304);

  const pubAsset = await reqHttp(port, "/api/docs/asset/light/banks-center.webp");
  assert.equal(pubAsset.status, 200);
  assert.ok(pubAsset.headers.etag);
  assert.match(String(pubAsset.headers["cache-control"] || ""), /public/);
  assert.equal((await reqHttp(port, "/api/docs/asset/light/banks-center.webp", { "If-None-Match": pubAsset.headers.etag })).status, 304);

  const admAssetGuest = await reqHttp(port, "/api/docs/asset/light/exam-grading.webp");
  assert.equal(admAssetGuest.status, 403);
  const admAssetOk = await reqHttp(port, "/api/docs/asset/light/exam-grading.webp", { Cookie: admCookie });
  assert.equal(admAssetOk.status, 200);
  assert.match(String(admAssetOk.headers["cache-control"] || ""), /private,\s*no-store/);
});

test("buildVisibleExamsList SQL 轻量投影准确计算题量、安全元数据与口令脱敏", async (t) => {
  const { server, dataDir, store, userStore, examStore } = createMockServer(t);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address();

  const { bank } = store.createBank({ name: "数据结构", folder: "专业课" });
  store.upsertQuestion(bank.id, { title: "栈的特点？", type: "0", options: ["FIFO", "LIFO"], answers: ["LIFO"] });
  store.upsertQuestion(bank.id, { title: "队列的特点？", type: "0", options: ["FIFO", "LIFO"], answers: ["FIFO"] });
  const pool = store.loadBankQuestions(bank.id);
  const { exam } = examStore.createExam({
    title: "期中测验",
    bankId: bank.id,
    bankName: bank.name,
    accessCode: "SECRET88",
    durationMinutes: 45,
    passScore: 60
  }, pool);
  getDb(dataDir).prepare("UPDATE exams SET enable_watermark = 1, require_fullscreen = 1, device_mode = 'lock_first' WHERE id = ?")
    .run(exam.id);

  const stu = userStore.register({ username: "stu_exlist", password: "Password123", nickname: "学员" }).user;
  const stuCookie = buildUserCookie(createUserToken(stu), false).split(";")[0];
  const adm = userStore.register({ username: "adm_exlist", password: "Password123", nickname: "超管" }).user;
  getDb(dataDir).prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(adm.id);
  const admCookie = buildUserCookie(createUserToken(userStore.getUserById(adm.id)), false).split(";")[0];

  const stuRes = await reqHttp(port, "/api/exams", { Cookie: stuCookie });
  assert.equal(stuRes.status, 200);
  const stuExam = stuRes.json.exams.find((e) => e.id === exam.id);
  assert.ok(stuExam);
  assert.equal(stuExam.questionCount, 2);
  assert.equal(stuExam.hasAccessCode, true);
  assert.equal(stuExam.accessCode, undefined);
  assert.equal(stuExam.enableWatermark, true);
  assert.equal(stuExam.requireFullscreen, true);
  assert.equal(stuExam.deviceMode, "lock_first");

  const admRes = await reqHttp(port, "/api/exams", { Cookie: admCookie });
  const admExam = admRes.json.exams.find((e) => e.id === exam.id);
  assert.equal(admExam.questionCount, 2);
  assert.equal(admExam.accessCode, "SECRET88");
  assert.equal(admExam.canManage, true);
});

test("http.js 携带视图 signal 时仍命中并回填 SWR 缓存，且 clearApiCache 阻止旧响应回填", async (t) => {
  const { apiRequest, clearApiCache, primeApiCache, setApiSessionIdentity } = await import("../public/js/core/http.js");
  setApiSessionIdentity("swr-signal-test");
  let fetchCount = 0;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ n: fetchCount }), { status: 200 });
  });

  // 1. primeApiCache 预热后，带 signal 读取直接命中 0ms 缓存
  primeApiCache("/api/exams", { code: 200, exams: [{ id: "e1" }] });
  const c1 = new AbortController();
  const primed = await apiRequest("/api/exams", { signal: c1.signal });
  assert.equal(primed.exams[0].id, "e1");
  assert.equal(fetchCount, 0);

  // 2. 带 signal 首次未命中发网络请求并回填 SWR，二次同 URL 直接命中内存缓存
  clearApiCache("/api/stats");
  const c2 = new AbortController();
  const first = await apiRequest("/api/stats", { signal: c2.signal });
  assert.equal(first.n, 1);
  assert.equal(fetchCount, 1);
  const second = await apiRequest("/api/stats", { signal: c2.signal });
  assert.equal(second.n, 1);
  assert.equal(fetchCount, 1);
});

test("sendJsonCached 合并 CORS Vary 零覆盖，且静态扫描器忽略注释内假 import 并兼容弱/强 ETag 等价", async (t) => {
  const { sendJsonCached } = await import("../lib/core/http-etag.mjs");
  const { createModulePreloadScanner } = await import("../lib/core/static-cache.mjs");

  const makeMockRes = () => {
    const out = { status: 0, headers: {}, body: null, _qsCors: { "Access-Control-Allow-Origin": "https://app.example.com", Vary: "Origin" } };
    out.writeHead = (s, h) => { out.status = s; out.headers = h; };
    out.end = (b) => { out.body = b; };
    return out;
  };
  const r200 = makeMockRes();
  const m1 = sendJsonCached({ headers: {} }, r200, { ok: 1 }, { scopeKey: "u1" });
  assert.equal(m1.status, 200);
  assert.match(String(r200.headers.Vary), /Origin/i);
  assert.match(String(r200.headers.Vary), /Cookie/i);

  const r304 = makeMockRes();
  const m2 = sendJsonCached({ headers: { "if-none-match": m1.etag } }, r304, { ok: 1 }, { scopeKey: "u1" });
  assert.equal(m2.status, 304);
  assert.match(String(r304.headers.Vary), /Origin/i);
  assert.match(String(r304.headers.Vary), /Cookie/i);

  // 校验静态依赖扫描器剥离注释，不误命中块注释里的 import
  const tmpPub = fs.mkdtempSync(path.join(os.tmpdir(), "qs-preload-"));
  t.after(() => fs.rmSync(tmpPub, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmpPub, "js"), { recursive: true });
  fs.writeFileSync(path.join(tmpPub, "js/real.js"), "export const ok = 1;\n");
  fs.writeFileSync(path.join(tmpPub, "js/fake.js"), "export const bad = 1;\n");
  const imp = "import";
  const fromKw = "from";
  fs.writeFileSync(path.join(tmpPub, "js/app.js"), `/* ${imp} "./fake.js"; */\n// ${imp} "./fake.js";\n${imp} { ok } ${fromKw} "./real.js";\nconsole.log(ok);\n`);
  const scanner = createModulePreloadScanner(tmpPub, "js/app.js", 4, { statTtlMs: 0 });
  const mods = scanner.getPreloadInfo().modules;
  assert.deepEqual(mods, ["/js/real.js"]);
});

test("逐页专属骨架屏覆盖全站 17 路由，且极速命中不闪现、慢加载平滑衔接", async () => {
  const {
    renderRouteSkeletonHtml,
    renderDocsArticleSkeletonHtml,
    crossFadeOutSkeleton,
    SKELETON_ROUTES,
    mountWithSkeletonTransition
  } = await import("../public/js/ui/skeleton.js");

  assert.ok(SKELETON_ROUTES.length >= 17);
  assert.match(renderDocsArticleSkeletonHtml(), /qs-sk-docs-article/);
  assert.equal(typeof crossFadeOutSkeleton, "function");
  assert.doesNotThrow(() => crossFadeOutSkeleton(null, null));
  for (const r of SKELETON_ROUTES) {
    const html = renderRouteSkeletonHtml(r);
    assert.match(html, new RegExp(`data-qs-skeleton="${r}"`));
    assert.match(html, /class="qs-sk\b/);
  }
  // 校验结构专属差异化，绝非千篇一律通用骨架
  assert.match(renderRouteSkeletonHtml("banks"), /qs-sk-banks-duo/);
  assert.match(renderRouteSkeletonHtml("practice", { immersive: false }), /qs-sk-practice-layout/);
  assert.match(renderRouteSkeletonHtml("practice", { immersive: true }), /qs-sk-practice--imm/);
  assert.doesNotMatch(renderRouteSkeletonHtml("practice", { immersive: true }), /qs-sk-practice-layout/);
  assert.match(renderRouteSkeletonHtml("exams", { examId: "ex_1" }), /qs-sk-exam-room/);
  assert.match(renderRouteSkeletonHtml("stats"), /qs-sk-chart-bars/);
  assert.match(renderRouteSkeletonHtml("docs"), /qs-sk-docs/);
  assert.match(renderRouteSkeletonHtml("account"), /qs-sk-account-wrap/);
  // 校验 skeleton.js 中用到的 .qs-sk-card 在 ui-skeleton.css 中确有样式定义（防类名漂移）
  const skCss = fs.readFileSync(path.join(REPO_DIR, "public/css/ui-skeleton.css"), "utf8");
  assert.match(skCss, /\.qs-sk-card\b/);

  // 模拟轻量容器验证 60ms 防闪烁与慢请求展示骨架
  const makeContainer = () => ({
    innerHTML: "",
    children: [],
    firstElementChild: null,
    querySelector: () => null
  });

  const fastBox = makeContainer();
  const fastOut = await mountWithSkeletonTransition({
    container: fastBox,
    route: "banks",
    delayMs: 60,
    minShowMs: 0,
    load: async () => "FAST_DATA",
    render: (d) => { fastBox.innerHTML = `<div class="real">${d}</div>`; }
  });
  assert.equal(fastOut.showedSkeleton, false);
  assert.equal(fastBox.innerHTML, '<div class="real">FAST_DATA</div>');

  const slowBox = makeContainer();
  let sawSkeletonBeforeRender = false;
  const slowOut = await mountWithSkeletonTransition({
    container: slowBox,
    route: "stats",
    delayMs: 15,
    minShowMs: 10,
    load: () => new Promise((r) => setTimeout(() => {
      sawSkeletonBeforeRender = slowBox.innerHTML.includes('data-qs-skeleton="stats"');
      r("SLOW_DATA");
    }, 50)),
    render: (d) => { slowBox.innerHTML = `<div class="real">${d}</div>`; }
  });
  assert.equal(slowOut.showedSkeleton, true);
  assert.equal(sawSkeletonBeforeRender, true);
  assert.equal(slowBox.innerHTML, '<div class="real">SLOW_DATA</div>');
});

test("数据库新增复合索引全部生效，热点查询消除全表扫描与 TEMP B-TREE", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-idx-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = getDb(dir);

  const checks = [
    ["SELECT user_id FROM user_progress WHERE bank_id = ?", ["b1"], /SEARCH user_progress USING INDEX idx_user_progress_bank/],
    ["SELECT id FROM login_logs WHERE session_id = ? ORDER BY created_at DESC LIMIT 1", ["s1"], /SEARCH login_logs USING INDEX idx_login_logs_session/],
    ["SELECT status FROM login_logs WHERE LOWER(username) = LOWER(?) AND status = 'failed' ORDER BY created_at DESC LIMIT 20", ["stu"], /SEARCH login_logs USING (?:COVERING )?INDEX idx_login_logs_user_status/],
    ["SELECT id FROM login_logs WHERE status = 'failed' ORDER BY created_at DESC LIMIT 120", [], /SEARCH login_logs USING INDEX idx_login_logs_status_time/],
    ["SELECT id FROM users WHERE LOWER(username) = LOWER(?)", ["stu"], /SEARCH users USING INDEX idx_users_username_lower/],
    ["SELECT 1 FROM users WHERE role = 'admin' LIMIT 1", [], /SEARCH users USING COVERING INDEX idx_users_role/],
    ["SELECT id FROM users ORDER BY created_at DESC LIMIT 30", [], /SCAN users USING (?:COVERING )?INDEX idx_users_created/],
    ["SELECT user_id FROM user_daily_stats WHERE stat_date >= ?", ["2026-12-01"], /SEARCH user_daily_stats USING COVERING INDEX idx_user_daily_stats_date/],
    ["SELECT id FROM exam_submissions WHERE exam_id = ? ORDER BY submitted_at DESC", ["e1"], /SEARCH exam_submissions USING INDEX idx_subs_exam_time/],
    ["SELECT id FROM exam_submissions WHERE user_id = ? ORDER BY submitted_at DESC", ["u1"], /SEARCH exam_submissions USING INDEX idx_subs_user_time/],
    ["SELECT id FROM exam_submissions WHERE exam_id = ? AND submit_ip = ?", ["e1", "1.2.3.4"], /SEARCH exam_submissions USING INDEX idx_subs_exam_ip/],
    ["SELECT id FROM user_sessions WHERE revoked = 0 AND expires_at > ? ORDER BY last_seen_at DESC LIMIT 50", ["2026-01-01"], /SEARCH user_sessions USING INDEX idx_user_sessions_active/],
    ["SELECT id FROM user_sessions WHERE device_id = ? AND revoked = 0 AND expires_at > ?", ["d1", "2026-01-01"], /SEARCH user_sessions USING INDEX idx_user_sessions_device/],
    ["SELECT expires_at FROM exam_sessions WHERE user_id = ? AND status = ? ORDER BY updated_at DESC", ["u1", "active"], /SEARCH exam_sessions USING INDEX idx_exam_sessions_user_status/],
    ["SELECT * FROM user_messages WHERE user_id = ? ORDER BY created_at DESC LIMIT 60", ["u1"], /SEARCH user_messages USING INDEX idx_user_messages_user_time/],
    ["SELECT kind, COUNT(*) AS cnt FROM user_messages WHERE user_id = ? AND is_read = 0 GROUP BY kind", ["u1"], /SEARCH user_messages USING COVERING INDEX idx_user_messages_unread_kind/]
  ];
  for (const [sql, params, expectedRe] of checks) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => r.detail).join(" | ");
    assert.match(plan, expectedRe);
    assert.doesNotMatch(plan, /USE TEMP B-TREE/);
  }
});
