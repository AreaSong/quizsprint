import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUserCookie, createUserToken, getUserSessionIdFromRequest, initAuthSecret } from "../lib/services/auth.mjs";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { createFullBackupBundleBuffer, restoreDatabaseFromBuffer } from "../lib/services/db-restore.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { createFeedback, listUserFeedback, updateFeedback } from "../lib/stores/feedback-store.mjs";
import { handleLegacyRoutes } from "../lib/routes/legacy-routes.mjs";
import { createOrgUnit, deleteOrgUnit, setOrgManagers } from "../lib/stores/org-store.mjs";
import { createScopedApiKey, listScopedApiKeys } from "../lib/stores/scoped-key-store.mjs";
import { createInviteCode, createUserSession, listInviteCodes } from "../lib/stores/session-store.mjs";
import { formatShanghaiIso } from "../lib/core/shanghai-time.mjs";
import { importUserProgressBundle } from "../lib/stores/site-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { filterChangelogForRole, readChangelogPreview } from "../lib/core/version.mjs";
import { buildSolutionPayload } from "../public/js/labs/lab-grader.js";

const makeCaller = ({ store, userStore, examStore, dataDir, uploadsDir }) => async (method, rawUrl, body = null, opts = {}) => {
  const url = new URL(`http://127.0.0.1:8787${rawUrl}`);
  const headers = { host: "127.0.0.1:8787", ...(opts.headers || {}) };
  if (opts.cookie) headers.cookie = opts.cookie;
  const req = { method, url: rawUrl, headers, socket: { remoteAddress: opts.remoteAddress || "127.0.0.1" } };
  let status = 200;
  let payload = null;
  let resHeaders = {};
  const res = {
    writeHead(s, h = {}) { status = s; resHeaders = h; },
    end(raw) { try { payload = JSON.parse(String(raw || "{}")); } catch { payload = String(raw || ""); } }
  };
  const sendJson = (r, s, p, h = {}) => { status = s; payload = p; resHeaders = h; };
  const ctx = {
    store, userStore, examStore, dataDir, uploadsDir, repoDir: process.cwd(),
    readBody: async () => body || {},
    sendJson,
    sendDownload: (_r, _fn, p) => { status = 200; payload = p; },
    requireAdmin: () => (opts.admin ? true : (sendJson(res, 401, { code: 401, msg: "unauth" }), false)),
    requireGuestAllowed: () => true,
    audit: () => {}
  };
  if (await handleLegacyRoutes(req, res, url, { ...ctx, template: {} })) return { status, payload, headers: resHeaders };
  const handled = await handleApiRoutes(req, res, url, ctx);
  assert.equal(handled, true, `Route not handled: ${method} ${rawUrl}`);
  return { status, payload, headers: resHeaders };
};

test("全栈闭环回归：考场防作弊会话/超时/切屏/实验脱敏与加密旧路由", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-closure-exam-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    const { bank } = store.createBank({ name: "加密实验库", password: "secret" });
    const dfdSpec = JSON.stringify({
      kind: "dfd",
      mode: "challenge",
      challenge: {
        id: "c_custom", name: "自定义DFD", desc: "排错",
        nodes: [{ id: "n1", type: "process", label: "P1", x: 100, y: 100 }],
        edges: [],
        faults: { n1: "黑洞加工" }
      }
    });
    store.importQuestions(bank.id, [{ id: "q_dfd", title: "DFD 排错", type: "9", options: [dfdSpec], answers: ["n1"] }]);

    // 加密题库旧版 /questions 与 /export 禁止仅凭本机回环绕过密码
    const legQ = await call("GET", `/questions?bankId=${bank.id}`);
    assert.equal(legQ.status, 403);
    const legExp = await call("GET", `/export?bankId=${bank.id}`);
    assert.equal(legExp.status, 401);

    const qs = store.loadBankQuestions(bank.id);
    const sanitized = examStore.sanitizeQuestionsForExam(qs);
    const sanSpec = JSON.parse(sanitized[0].options[0]);
    assert.equal(sanSpec.examSafe, true);
    assert.equal("faults" in sanSpec.challenge, false);
    assert.equal(sanSpec.challenge.faultCount, 1);
    assert.deepEqual(buildSolutionPayload(sanSpec), {});

    const { exam } = examStore.createExam({
      title: "防作弊考场", bankId: bank.id, durationMinutes: 10, maxTabSwitches: 1, selectedQuestionIds: ["q_dfd"]
    }, qs);
    const { user: stu } = userStore.register({ username: "stu_exam", password: "pass1234", nickname: "考生甲" });
    const stuCookie = buildUserCookie(createUserToken(stu)).split(";")[0];

    // 未开考直接交卷被拒
    const noSess = await call("POST", `/api/exams/${exam.id}/submit`, { studentName: "考生甲", answers: {} }, { cookie: stuCookie });
    assert.equal(noSess.status, 400);

    // 正常开考 → 切屏超限写草稿触发 tabLimitExceeded
    const started = await call("POST", `/api/exams/${exam.id}/start`, { studentName: "考生甲" }, { cookie: stuCookie });
    assert.equal(started.status, 200);
    const sid = started.payload.session.id;
    const tok = started.payload.session.clientToken;
    const overTab = await call("PUT", `/api/exams/${exam.id}/draft`, { sessionId: sid, clientToken: tok, answers: { q_dfd: ["{}"] }, tabSwitches: 2 }, { cookie: stuCookie });
    assert.equal(overTab.status, 200);
    assert.equal(overTab.payload.tabLimitExceeded, true);

    // 模拟会话超时 5 分钟后尝试交卷 → 被服务端拒绝
    const pastIso = formatShanghaiIso(new Date(Date.now() - 5 * 60_000));
    getDb(tmpDir).prepare("UPDATE exam_sessions SET expires_at = ? WHERE id = ?").run(pastIso, sid);
    const lateSub = await call("POST", `/api/exams/${exam.id}/submit`, { studentName: "考生甲", sessionId: sid, clientToken: tok, answers: {} }, { cookie: stuCookie });
    assert.equal(lateSub.status, 400);

    // 清空考试记录同步清空 exam_sessions
    const clr = examStore.clearSubmissions(exam.id);
    assert.equal(clr.ok, true);
    assert.equal(getDb(tmpDir).prepare("SELECT COUNT(*) AS c FROM exam_sessions WHERE exam_id = ?").get(exam.id).c, 0);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("全栈闭环回归：组织/题目级联清理、排行榜越权、刷榜上限、反馈回复、热恢复补表与日志隔离", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-closure-data-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });
    const db = getDb(tmpDir);

    // 1. 分级管理员同级排行榜越权拦截 + 删除组织停用邀请码与清理 scoped_api_keys
    const col = createOrgUnit(tmpDir, { name: "信工院", level: "college" }).unit;
    const { user: m1 } = userStore.register({ username: "mgr_a", password: "pass1234", orgId: col.id });
    const { user: m2 } = userStore.register({ username: "mgr_b", password: "pass1234", orgId: col.id });
    setOrgManagers(tmpDir, col.id, [m1.id, m2.id]);
    const m1Cookie = buildUserCookie(createUserToken(m1)).split(";")[0];
    const peerEx = await call("PUT", `/api/admin/users/${m2.id}/ranking-exclude`, { excluded: true }, { cookie: m1Cookie });
    assert.equal(peerEx.status, 403);

    const inv = createInviteCode(tmpDir, { code: "ORG99", orgId: col.id, groupName: col.name });
    const sk = createScopedApiKey(tmpDir, { name: "信工脚本", scopeOrgIds: [col.id] });
    assert.ok(inv.ok && sk.ok);
    const delOrg = deleteOrgUnit(tmpDir, col.id);
    assert.equal(delOrg.ok, true);
    const invAfter = listInviteCodes(tmpDir).find((x) => x.code === "ORG99");
    assert.equal(invAfter.enabled, false);
    const skAfter = listScopedApiKeys(tmpDir).find((x) => x.id === sk.key.id);
    assert.equal(skAfter.enabled, false);
    assert.deepEqual(skAfter.scopeOrgIds, []);

    // 2. 删除题目级联清理 user_progress 孤儿 ID & 进度导入上限防刷榜
    const { bank } = store.createBank({ name: "级联库" });
    store.importQuestions(bank.id, [
      { id: "q1", title: "题一", type: "0", options: ["A", "B"], answers: ["A"] },
      { id: "q2", title: "题二", type: "0", options: ["A", "B"], answers: ["B"] }
    ]);
    const { user: stu } = userStore.register({ username: "stu_prog", password: "pass1234" });
    userStore.saveBankProgress(stu.id, bank.id, { wrongIds: ["q1", "q2"], masteredIds: ["q1"], notes: { q1: "记一", q2: "记二" }, records: { q1: { correct: false }, q2: { correct: false } } }, null);
    store.deleteQuestion(bank.id, "q1");
    const progAfter = userStore.loadProgress(stu.id).banks[bank.id];
    assert.deepEqual(progAfter.wrongIds, ["q2"]);
    assert.deepEqual(progAfter.masteredIds, []);
    assert.equal("q1" in progAfter.notes, false);

    const impRes = importUserProgressBundle(tmpDir, userStore, stu, {
      banks: { ghost_bank: { wrongIds: ["x"] } },
      dailyStats: { "2026-01-01": { answered: 999999, correct: 999999, seconds: 999999 }, "2099-12-31": { answered: 100, seconds: 100 } }
    });
    assert.equal(impRes.importedBanks, 0);
    const dayRow = db.prepare("SELECT answered, seconds FROM user_daily_stats WHERE user_id = ? AND stat_date = '2026-01-01'").get(stu.id);
    assert.equal(dayRow.answered, 5000);
    assert.equal(dayRow.seconds, 86400);
    assert.equal(db.prepare("SELECT 1 FROM user_daily_stats WHERE user_id = ? AND stat_date = '2099-12-31'").get(stu.id), undefined);

    // 3. 意见反馈回复闭环（学员可读 adminReply，不可读 adminNote 与 ip）+ 热恢复补全 user_feedback 与 scoped_api_keys
    const fb = createFeedback(tmpDir, { kind: "suggestion", content: "希望增加错题导出", userId: stu.id, username: stu.username, ip: "198.51.100.8" });
    updateFeedback(tmpDir, fb.item.id, { status: "resolved", adminNote: "内部排障记录", adminReply: "已上线支持！" });
    const myFb = listUserFeedback(tmpDir, stu.id);
    assert.equal(myFb.length, 1);
    assert.equal(myFb[0].adminReply, "已上线支持！");
    assert.equal("adminNote" in myFb[0], false);
    assert.equal("ip" in myFb[0], false);

    const bakBuf = createFullBackupBundleBuffer(tmpDir, uploadsDir);
    db.prepare("DELETE FROM user_feedback").run();
    db.prepare("DELETE FROM scoped_api_keys").run();
    const rest = restoreDatabaseFromBuffer(tmpDir, bakBuf, uploadsDir);
    assert.equal(rest.ok, true);
    assert.equal(listUserFeedback(tmpDir, stu.id).length, 1);
    assert.equal(listScopedApiKeys(tmpDir).length, 1);

    // 4. CHANGELOG 角色隔离与 4 空格多级子项过滤
    const pubLog = readChangelogPreview(process.cwd(), { isAdmin: false });
    assert.equal(pubLog.includes("分级 API Key"), false);
    assert.equal(pubLog.includes("npm run e2e"), false);
    const filtered = filterChangelogForRole("- 公开项\n  - [仅管理] 管理项\n    - 三级内部细节\n  - 公开子项", { isAdmin: false });
    assert.equal(filtered.includes("三级内部细节"), false);
    assert.equal(filtered.includes("公开子项"), true);

    // 5. kick-all 同时开启 keepSelf + rotateSecret 时保留原 sid 并重签有效新 Cookie
    initAuthSecret(db);
    const { user: superAdm } = userStore.register({ username: "rot_adm", password: "Admin123", role: "admin" });
    const admSes = createUserSession(tmpDir, { user: superAdm, req: { headers: {}, socket: { remoteAddress: "127.0.0.1" } } });
    const oldAdmCookie = buildUserCookie(createUserToken(superAdm, { sessionId: admSes.sessionId })).split(";")[0];
    const kickRes = await call("POST", "/api/admin/security/kick-all", { keepSelf: true, rotateSecret: true }, { admin: true, cookie: oldAdmCookie });
    assert.equal(kickRes.status, 200);
    const setCookieRaw = kickRes.headers["Set-Cookie"];
    const nextCookie = (Array.isArray(setCookieRaw) ? setCookieRaw[0] : String(setCookieRaw || "")).split(";")[0];
    assert.ok(nextCookie.startsWith("as_qb_user="));
    assert.equal(getUserSessionIdFromRequest({ headers: { cookie: nextCookie } }), admSes.sessionId);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
