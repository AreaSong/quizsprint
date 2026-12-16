import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { createStaticFileHandler } from "../lib/core/static-server.mjs";
import { filterChangelogForRole } from "../lib/core/version.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { handleLegacyRoutes } from "../lib/routes/legacy-routes.mjs";
import { listAuditLogs, recordAuditLog } from "../lib/services/audit.mjs";
import { buildBoundDeviceCookie, buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { enforceLayeredApiKey } from "../lib/services/api-key-guard.mjs";
import { inspectClientTelemetry } from "../lib/services/device-telemetry.mjs";
import { enforceActiveExamLock, saveExamSecurityMeta } from "../lib/services/exam-security.mjs";
import { getRemoteTodoConfigPublic, saveRemoteTodoConfig } from "../lib/services/remote-dev-proxy.mjs";
import { handleUserLoginWithSecurity } from "../lib/services/security-guard.mjs";
import { saveSecurityPolicy } from "../lib/services/security-policy.mjs";
import { recordStudyTime } from "../lib/services/stats-detail.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createOrgUnit, setOrgManagers } from "../lib/stores/org-store.mjs";
import { createScopedApiKey } from "../lib/stores/scoped-key-store.mjs";
import { createUserSession, recordSessionActivity } from "../lib/stores/session-store.mjs";
import { saveSiteConfig } from "../lib/stores/site-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { gradeInteractiveLab } from "../public/js/labs/lab-grader.js";

const makeRes = () => {
  const res = {
    status: 0, headers: {}, body: "", headersSent: false,
    writeHead(s, h = {}) { this.status = s; this.headers = h; this.headersSent = true; },
    write(chunk) { this.body += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk || ""); return true; },
    end(b = "") { if (b) this.body += Buffer.isBuffer(b) ? b.toString("utf8") : String(b || ""); },
    on() {}, once() {}, emit() {}, removeListener() {}
  };
  return res;
};

const sendJson = (res, status, data, extra = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...extra });
  res.end(JSON.stringify(data));
};

const makeCaller = (ctx) => async (method, urlPath, body = null, { cookie = "", headers = {}, admin = false } = {}) => {
  const req = {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(admin ? { "x-api-key": ctx.userStore.getApiKey() } : {}),
      ...headers
    },
    socket: { remoteAddress: "127.0.0.1" }
  };
  const res = makeRes();
  const url = new URL(urlPath, "http://127.0.0.1:8787");
  if (!enforceLayeredApiKey(req, res, { dataDir: ctx.dataDir, userStore: ctx.userStore, pathname: url.pathname, method, sendJson })) {
    return { status: res.status, headers: res.headers, payload: JSON.parse(res.body || "{}") };
  }
  if (!enforceActiveExamLock(ctx.dataDir, req, res, url.pathname, { userStore: ctx.userStore, sendJson })) {
    return { status: res.status, headers: res.headers, payload: JSON.parse(res.body || "{}") };
  }
  const readBody = async () => body || {};
  const handledLegacy = await handleLegacyRoutes(req, res, url, {
    store: ctx.store, userStore: ctx.userStore, readBody, sendJson,
    sendDownload: () => {}, requireGuestAllowed: () => true, template: ""
  });
  if (!handledLegacy) {
    await handleApiRoutes(req, res, url, {
      ...ctx, readBody, readRawBody: async () => Buffer.from(JSON.stringify(body || {})),
      sendJson, requireAdmin: () => true, requireGuestAllowed: () => true,
      audit: () => {}, checkLoginRate: () => ({ allowed: true })
    });
  }
  return { status: res.status, headers: res.headers, payload: res.body ? JSON.parse(res.body) : {} };
};

test("安全加固回归1：考场活跃锁、开考前不泄题、DFD脱敏、空令牌拦截与切屏超限锁草稿", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-sec-hard1-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    const { bank } = store.createBank({ name: "保密考场源库" });
    store.upsertQuestion(bank.id, { id: "q_mcq", title: "1+1=?", type: "0", options: ["A. 1", "B. 2"], answers: ["B. 2"] });
    store.upsertQuestion(bank.id, {
      id: "q_dfd", title: "DFD查错", type: "9",
      options: [JSON.stringify({ kind: "dfd", challengeId: "order_dfd" })], answers: ["{}"]
    });
    const { exam } = examStore.createExam({
      title: "严谨期末考", bankId: bank.id, durationMinutes: 30, maxTabSwitches: 1,
      selectedQuestionIds: ["q_mcq", "q_dfd"]
    }, store.loadBankQuestions(bank.id));
    saveExamSecurityMeta(tmpDir, exam.id, { deviceMode: "single_kick" });

    const { user: stu } = userStore.register({ username: "stu_hard", password: "Pass123", nickname: "考生A" });
    const stuCookie = buildUserCookie(createUserToken(stu)).split(";")[0];

    // 1. 开考前 GET /api/exams/:id 绝不下发题目快照，且隐藏 bankId
    const preGet = await call("GET", `/api/exams/${exam.id}`, null, { cookie: stuCookie });
    assert.equal(preGet.status, 200);
    assert.equal(preGet.payload.exam.questionsSnapshot.length, 0);
    assert.equal(preGet.payload.exam.questionCount, 2);
    assert.equal(preGet.payload.exam.bankId, "");

    // 2. 开考 POST /start 下发脱敏试题，且 DFD 预置 challengeId 已内联剥离 faults
    const started = await call("POST", `/api/exams/${exam.id}/start`, { studentName: "考生A" }, { cookie: stuCookie });
    assert.equal(started.status, 200);
    assert.equal(started.payload.questionsSnapshot.length, 2);
    const dfdQ = started.payload.questionsSnapshot.find((q) => q.id === "q_dfd");
    const dfdSpec = JSON.parse(dfdQ.options[0]);
    assert.equal(dfdSpec.challengeId, undefined);
    assert.equal(dfdSpec.challenge?.faults, undefined);
    assert.ok(dfdSpec.challenge?.faultCount > 0);

    // 3. 考试未交卷前，题库、搜题、旧版油猴、进度/历史答卷与 AI 接口全部 403 拦截
    assert.equal((await call("GET", "/api/banks", null, { cookie: stuCookie })).status, 403);
    assert.equal((await call("GET", "/api/search?q=1", null, { cookie: stuCookie })).status, 403);
    assert.equal((await call("GET", "/api/user/progress", null, { cookie: stuCookie })).status, 403);
    assert.equal((await call("GET", "/api/user/submissions", null, { cookie: stuCookie })).status, 403);
    assert.equal((await call("POST", "/api/ai/solve", {}, { cookie: stuCookie })).status, 403);
    assert.equal((await call("GET", "/questions", null, { cookie: stuCookie })).status, 403);
    assert.equal(preGet.payload.exam.hasBank, true);

    // 4. single_kick 模式省略 clientToken 或带非字母字符 sessionId 均被拦截（防 sanitizeId 不一致绕过）
    const sid = started.payload.session.id;
    const tok = started.payload.session.clientToken;
    const noTokDraft = await call("PUT", `/api/exams/${exam.id}/draft`, { sessionId: sid, answers: { q_mcq: ["B. 2"] } }, { cookie: stuCookie });
    assert.equal(noTokDraft.status, 409);
    const dirtySidDraft = await call("PUT", `/api/exams/${exam.id}/draft`, { sessionId: `${sid}!@#`, answers: { q_mcq: ["B. 2"] } }, { cookie: stuCookie });
    assert.equal(dirtySidDraft.status, 409);

    // 5. 先保存错误草稿，再切屏超限，随后交卷企图塞入正确新答案 → 强制按冻结草稿判 0 分
    await call("PUT", `/api/exams/${exam.id}/draft`, { sessionId: sid, clientToken: tok, answers: { q_mcq: ["A. 1"] }, tabSwitches: 0 }, { cookie: stuCookie });
    const overTab = await call("PUT", `/api/exams/${exam.id}/draft`, { sessionId: sid, clientToken: tok, answers: { q_mcq: ["B. 2"] }, tabSwitches: 2 }, { cookie: stuCookie });
    assert.equal(overTab.payload.tabLimitExceeded, true);
    const sub = await call("POST", `/api/exams/${exam.id}/submit`, {
      studentName: "考生A", sessionId: sid, clientToken: tok, answers: { q_mcq: ["B. 2"] }, tabSwitches: 2
    }, { cookie: stuCookie });
    assert.equal(sub.status, 200);
    const mcqDetail = sub.payload.submission.details.find((d) => d.questionId === "q_mcq");
    assert.equal(mcqDetail.correct, false);

    // 6. 交卷后活跃考场锁自动解除，可恢复访问题库
    assert.equal((await call("GET", "/api/banks", null, { cookie: stuCookie })).status, 200);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("安全加固回归2：跨组织补考IDOR、API Key权限放大/吊销、本地跨站写、刷榜防伪、设备Cookie与CSP", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-sec-hard2-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    const orgA = createOrgUnit(tmpDir, { name: "计算机学院", type: "college" }).unit;
    const orgB = createOrgUnit(tmpDir, { name: "外国语学院", type: "college" }).unit;
    const { user: mgrA } = userStore.register({ username: "mgr_a", password: "Pass123", orgId: orgA.id });
    const { user: stuA } = userStore.register({ username: "stu_a", password: "Pass123", orgId: orgA.id });
    const { user: stuB } = userStore.register({ username: "stu_b", password: "Pass123", orgId: orgB.id });
    setOrgManagers(tmpDir, orgA.id, [mgrA.id]);
    const mgrCookie = buildUserCookie(createUserToken(mgrA)).split(";")[0];

    const { bank } = store.createBank({ name: "测试库" });
    store.upsertQuestion(bank.id, { id: "real_q1", title: "真题1", type: "0", options: ["A", "B"], answers: ["A"] });
    const { exam } = examStore.createExam({
      title: "计院测验", bankId: bank.id, targetOrgIds: [orgA.id], createdBy: mgrA.id, selectedQuestionIds: ["real_q1"]
    }, store.loadBankQuestions(bank.id));

    // 1. 分级管理员跨组织给 stuB 发补考被 403 拦截
    const crossRetake = await call("POST", `/api/exams/${exam.id}/users/${stuB.id}/grant-retake`, { count: 1 }, { cookie: mgrCookie });
    assert.equal(crossRetake.status, 403);

    // 2. 仅有 users:write 的分级 API Key 禁止批量删号与改组织管理员/策略
    const orgKey = createScopedApiKey(tmpDir, {
      name: "仅写不删", tier: "org", scopes: ["users:read", "users:write"], scopeOrgIds: [orgA.id]
    }, { isSuperAdmin: false, isOrgManager: true, user: mgrA, manageableSet: new Set([orgA.id]) }).rawKey;
    assert.equal((await call("POST", "/api/admin/users/batch-action", { ids: [stuA.id], action: "delete" }, { headers: { "x-api-key": orgKey } })).status, 403);
    assert.equal((await call("PUT", `/api/admin/orgs/${orgA.id}/managers`, { userIds: [stuA.id] }, { headers: { "x-api-key": orgKey } })).status, 403);
    assert.equal((await call("PUT", `/api/admin/orgs/${orgA.id}/policy`, { allowAi: false }, { headers: { "x-api-key": orgKey } })).status, 403);

    // 3. 关闭全局 allowUserApiKeys 后已有 L3 PAT 立即失效；改密也同步吊销归属 Key
    saveSiteConfig(tmpDir, { allowUserApiKeys: true });
    const patKey = createScopedApiKey(tmpDir, { name: "个人PAT", tier: "user", scopes: ["self:read"] }, { isSuperAdmin: false, isOrgManager: false, user: stuA }).rawKey;
    assert.equal((await call("GET", "/api/user/me", null, { headers: { "x-api-key": patKey } })).status, 200);
    saveSiteConfig(tmpDir, { allowUserApiKeys: false });
    assert.equal((await call("GET", "/api/user/me", null, { headers: { "x-api-key": patKey } })).status, 403);
    saveSiteConfig(tmpDir, { allowUserApiKeys: true });
    userStore.changePassword(stuA.id, { oldPassword: "Pass123", newPassword: "NewPass456" });
    assert.equal((await call("GET", "/api/user/me", null, { headers: { "x-api-key": patKey } })).status, 401);

    // 4. 本地旧版写入接口携带跨源 Origin 被 401 拒绝
    const xOriginImp = await call("POST", "/questions/import", {
      bankId: bank.id, questions: [{ title: "跨站注入", type: "0", options: ["A"], answers: ["A"] }]
    }, { headers: { origin: "https://evil.example", host: "127.0.0.1:8787" } });
    assert.equal(xOriginImp.status, 401);

    // 5. 刷榜与原型键防伪：不存在题库不写入、虚假题号被过滤、原型键 toString 不报错、错题单号每日去重
    const fakeProg = userStore.saveBankProgress(stuA.id, "non_exist_bank", { masteredIds: ["fake1"] }, { answered: 10, correct: 10, mode: "toString" });
    assert.equal(fakeProg.banks.non_exist_bank, undefined);
    const realProg = userStore.saveBankProgress(stuA.id, bank.id, { masteredIds: ["real_q1", "fake_q999"] }, { answered: 1, correct: 0, questionId: "real_q1", mode: "toString" });
    assert.deepEqual(realProg.banks[bank.id].masteredIds, ["real_q1"]);
    userStore.saveBankProgress(stuA.id, bank.id, { wrongIds: ["real_q1"] }, { answered: 1, correct: 0, questionId: "real_q1" });
    const wrongCnt = getDb(tmpDir).prepare("SELECT wrong_count FROM question_wrong_stats WHERE bank_id = ? AND question_id = ?").get(bank.id, "real_q1").wrong_count;
    assert.equal(wrongCnt, 1);

    // 6. 墙钟钳制：recordStudyTime & recordSessionActivity 连续秒级刷时长被封顶
    recordStudyTime(tmpDir, userStore, stuA.id, { bankId: bank.id, mode: "toString", seconds: 100 }, { enforceWallClock: true });
    const r2 = recordStudyTime(tmpDir, userStore, stuA.id, { bankId: bank.id, mode: "practice", seconds: 300 }, { enforceWallClock: true });
    assert.ok(r2.seconds <= 6);
    const { sessionId } = createUserSession(tmpDir, { user: stuA, ip: "127.0.0.1", telemetry: { deviceId: "DEV-AAA111" }, ttlMs: 3600_000 });
    recordSessionActivity(tmpDir, sessionId, { mode: "practice", deltaSeconds: 120, enforceWallClock: true });
    const act2 = recordSessionActivity(tmpDir, sessionId, { mode: "practice", deltaSeconds: 120, enforceWallClock: true });
    assert.ok(act2.activeSeconds <= 125);

    // 7. 服务端 HttpOnly 签名设备 Cookie 优先级高于前端伪造 X-Client-Meta
    const devCookie = buildBoundDeviceCookie("DEV-REAL99", false).split(";")[0];
    const fakeMeta = Buffer.from(JSON.stringify({ deviceId: "DEV-SPOOF0" })).toString("base64");
    const tel = inspectClientTelemetry({ headers: { cookie: devCookie, "x-client-meta": fakeMeta, "user-agent": "Chrome/131" } });
    assert.equal(tel.deviceId, "DEV-REAL99");

    // 8. 静态 index.html 返回严格 script-src 'self' CSP（无 unsafe-inline），HTTPS 下附带 HSTS；/uploads 拒绝非图片后缀
    const serve = createStaticFileHandler({ publicDir: path.resolve("public"), uploadsDir, appVersion: "2.0.0", sendJson });
    const htmlRes = makeRes();
    serve(path.resolve("public"), "index.html", { headers: { "x-forwarded-proto": "https" }, socket: { remoteAddress: "127.0.0.1" } }, htmlRes);
    assert.equal(htmlRes.status, 200);
    const csp = String(htmlRes.headers["Content-Security-Policy"] || "");
    assert.ok(csp.includes("script-src 'self';"));
    assert.ok(String(htmlRes.headers["Strict-Transport-Security"] || "").includes("max-age="));
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(uploadsDir, "evil.html"), "<script>alert(1)</script>");
    const nonImgRes = makeRes();
    serve(uploadsDir, "evil.html", { headers: {}, socket: { remoteAddress: "127.0.0.1" } }, nonImgRes, { isUpload: true });
    assert.equal(nonImgRes.status, 403);
    fs.writeFileSync(path.join(uploadsDir, "seed-avatar.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const svgRes = Object.assign(new PassThrough(), {
      status: 0, headers: {}, headersSent: false,
      writeHead(s, h = {}) { this.status = s; this.headers = h; this.headersSent = true; }
    });
    const svgDone = new Promise((resolve) => svgRes.once("finish", resolve));
    serve(uploadsDir, "seed-avatar.svg", { headers: {}, socket: { remoteAddress: "127.0.0.1" } }, svgRes, { isUpload: true });
    await svgDone;
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers["Content-Security-Policy"], "default-src 'none'; sandbox");

    // 9. 第三轮复核回归：首登服务端设备 Cookie 与设备锁一致且阻断伪造、DFD 原型键判分封堵、远程代理换 URL 清旧密钥、非数组进度防 500、更新日志严格隔离
    saveSecurityPolicy(tmpDir, { bruteForce: { enabled: false }, sessions: { deviceLockEnabled: true, maxTrustedDevices: 1 } });
    const { user: lockStu } = userStore.register({ username: "lock_stu", password: "Pass123" });
    const fakeHeaderMeta = Buffer.from(JSON.stringify({ deviceId: "DEV-SPOOF1" })).toString("base64");
    const login1Res = makeRes();
    await handleUserLoginWithSecurity(tmpDir, { headers: { "x-client-meta": fakeHeaderMeta, "user-agent": "Chrome/131" }, socket: { remoteAddress: "127.0.0.1" } }, login1Res, { username: "lock_stu", password: "Pass123" }, { userStore, sendJson });
    assert.equal(login1Res.status, 200);
    const setCookies = Array.isArray(login1Res.headers["Set-Cookie"]) ? login1Res.headers["Set-Cookie"] : [login1Res.headers["Set-Cookie"]];
    const issuedDevCookie = setCookies.find((c) => String(c).startsWith("qs_dev_bind="))?.split(";")[0] || "";
    assert.ok(issuedDevCookie.startsWith("qs_dev_bind="));
    const login2Res = makeRes();
    await handleUserLoginWithSecurity(tmpDir, { headers: { cookie: issuedDevCookie, "user-agent": "Chrome/131" }, socket: { remoteAddress: "127.0.0.1" } }, login2Res, { username: "lock_stu", password: "Pass123" }, { userStore, sendJson });
    assert.equal(login2Res.status, 200);
    const spoofRes = makeRes();
    await handleUserLoginWithSecurity(tmpDir, { headers: { "x-client-meta": fakeHeaderMeta, "user-agent": "Chrome/131" }, socket: { remoteAddress: "127.0.0.1" } }, spoofRes, { username: "lock_stu", password: "Pass123" }, { userStore, sendJson });
    assert.equal(spoofRes.status, 403);

    const dfdGrade = gradeInteractiveLab({ kind: "dfd", challengeId: "order_audit" }, { foundIds: ["toString", "valueOf", "constructor"] });
    assert.equal(dfdGrade.correct, false);
    assert.equal(dfdGrade.score, 0);

    saveRemoteTodoConfig(tmpDir, { mode: "public", url: "https://a.example.com", apiKey: "ak_dev_secret1" });
    const changed = saveRemoteTodoConfig(tmpDir, { mode: "public", url: "https://b.example.com" });
    assert.ok(changed.error);
    saveRemoteTodoConfig(tmpDir, { mode: "local", url: "https://b.example.com" });
    assert.equal(getRemoteTodoConfigPublic(tmpDir).hasApiKey, false);

    const badShape = userStore.saveBankProgress(stuA.id, bank.id, { wrongIds: "not-an-array", records: "bad" });
    assert.deepEqual(badShape.banks[bank.id].wrongIds, []);
    assert.deepEqual(badShape.banks[bank.id].records, {});

    const rawChangelog = fs.readFileSync(path.resolve("CHANGELOG.md"), "utf8");
    const publicChangelog = filterChangelogForRole(rawChangelog, { isAdmin: false });
    assert.ok(!publicChangelog.includes("48×48"));
    assert.ok(!publicChangelog.includes("安全态势条"));
    assert.ok(!publicChangelog.includes("组织级权限策略引擎"));

    // 10. 审计日志可读化：删除前自动快照考试/题库名称与详情 + 存量裸 ID 实时反查补全
    const auditEvents = [];
    const callWithAudit = async (method, urlPath, body = null) => {
      const req = {
        method, url: urlPath, headers: { host: "127.0.0.1:8787" }, socket: { remoteAddress: "127.0.0.1" }
      };
      const res = makeRes();
      const parsedUrl = new URL(urlPath, "http://127.0.0.1:8787");
      await handleApiRoutes(req, res, parsedUrl, {
        store, userStore, examStore, dataDir: tmpDir, uploadsDir,
        requireAdmin: () => true, requireGuestAllowed: () => true,
        readBody: async () => body ?? {}, readRawBody: async () => Buffer.from(JSON.stringify(body ?? {})),
        sendJson, sendDownload: () => {},
        audit: (action, target, detail) => {
          auditEvents.push({ action, target, detail });
          recordAuditLog(tmpDir, { actor: "admin", action, target, detail, ip: "127.0.0.1" });
        }
      });
      return { status: res.status };
    };
    const delEx = await callWithAudit("DELETE", `/api/exams/${exam.id}`);
    assert.equal(delEx.status, 200);
    const delExAud = auditEvents.find((e) => e.action === "exam.delete");
    assert.ok(delExAud.target.includes("计院测验"));
    assert.ok(delExAud.detail.includes("原含 1 题"));

    recordAuditLog(tmpDir, { actor: "admin", action: "user.role", target: stuA.id, detail: "变更为 student" });
    recordAuditLog(tmpDir, { actor: "admin", action: "site.feature_policy", target: "global", detail: JSON.stringify({ allowUserAi: false, allowUser2fa: true }) });
    const enrichedLogs = listAuditLogs(tmpDir, 20);
    const roleLog = enrichedLogs.find((l) => l.action === "user.role");
    assert.ok(roleLog.target.includes("stu_a"));
    const polLog = enrichedLogs.find((l) => l.action === "site.feature_policy");
    assert.ok(polLog.detail.includes("AI助教:关") && polLog.detail.includes("自助2FA:开"));
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
