import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUserCookie, createUserToken, getUserFromRequest, isAdminRequest } from "../lib/services/auth.mjs";
import { closeAllDbs } from "../lib/core/db.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { handleLegacyRoutes } from "../lib/routes/legacy-routes.mjs";
import { getSiteConfig } from "../lib/stores/site-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const makeCaller = ({ store, userStore, examStore, dataDir, uploadsDir }) =>
  async (method, urlPath, body = {}, opts = {}) => {
    let result = null;
    const headers = { ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.headers || {}) };
    const req = { method, headers, socket: { remoteAddress: opts.remoteAddress || "127.0.0.1" } };
    const sendJson = (_r, status, payload, extraHeaders = {}) => { result = { status, payload, headers: extraHeaders }; };
    const sendDownload = (_r, filename, payload) => { result = { status: 200, filename, payload, headers: {} }; };
    const ctx = {
      store, userStore, examStore, dataDir, uploadsDir,
      repoDir: process.cwd(), template: {},
      readBody: async () => body, sendJson, sendDownload,
      requireGuestAllowed: () => {
        if (getSiteConfig(dataDir).allowGuestBrowse !== false) return true;
        if (getUserFromRequest(req, userStore) || (opts.admin === true && isAdminRequest(req, userStore.getApiKey(), userStore))) return true;
        sendJson({}, 401, { code: 401, msg: "站点已关闭访客浏览" });
        return false;
      },
      requireAdmin: () => {
        if (opts.admin === true || isAdminRequest(req, userStore.getApiKey(), userStore)) return true;
        sendJson({}, 401, { code: 401, msg: "需要管理员权限" });
        return false;
      }
    };
    const u = new URL(`http://127.0.0.1:8787${urlPath}`);
    if (await handleLegacyRoutes(req, {}, u, ctx)) return result;
    await handleApiRoutes(req, {}, u, ctx);
    return result;
  };

const pcHeaders = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36",
  "x-client-meta": JSON.stringify({ deviceId: "dev_pc_001", platform: "Windows", mobile: false })
};
const phoneHeaders = {
  "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
  "x-client-meta": JSON.stringify({ deviceId: "dev_phone_002", platform: "iOS", mobile: true })
};

const setupExamFixture = async (deviceMode, extraExam = {}) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-exam-lease-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  const store = createStore(tmpDir);
  const userStore = createUserStore(tmpDir);
  const examStore = createExamStore(tmpDir);
  const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

  const { bank } = store.createBank({ name: "租约测试题库" });
  store.upsertQuestion(bank.id, { type: "0", title: "1+1=?", options: ["A. 1", "B. 2"], answers: ["B. 2"] });
  const qid = store.loadBankQuestions(bank.id)[0].id;
  const { user } = userStore.register({ username: "leasestu", password: "Password123", nickname: "租约考生" });
  const stuCookie = buildUserCookie(createUserToken(user), false).split(";")[0];
  const { user: otherUser } = userStore.register({ username: "otherstu", password: "Password123", nickname: "旁观考生" });
  const otherCookie = buildUserCookie(createUserToken(otherUser), false).split(";")[0];

  const created = await call("POST", "/api/exams", {
    title: `测试考试-${deviceMode}`,
    bankId: bank.id,
    durationMinutes: 30,
    passScore: 1,
    selectedQuestionIds: [qid],
    questionScores: { [qid]: 2 },
    deviceMode,
    ...extraExam
  }, { admin: true });
  assert.equal(created.status, 200);
  return { tmpDir, call, stuCookie, otherCookie, examId: created.payload.exam.id, qid };
};

test("考场多端管控 single_kick：新端接管、防旧端污染草稿、夺回反踢、交卷后心跳通知与防跨用户探测", async () => {
  const { tmpDir, call, stuCookie, otherCookie, examId, qid } = await setupExamFixture("single_kick");
  try {
    const pcStart = await call("POST", `/api/exams/${examId}/start`, { studentName: "租约考生" }, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(pcStart.status, 200);
    const sid = pcStart.payload.session.id;
    const pcTok = pcStart.payload.session.clientToken;
    assert.ok(pcTok.startsWith("ek_"));

    const pcDraft = await call("PUT", `/api/exams/${examId}/draft`, {
      sessionId: sid, clientToken: pcTok, answers: { [qid]: ["B. 2"] }
    }, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(pcDraft.status, 200);

    // 心跳请求不得覆盖云端已保存草稿
    const hbKeep = await call("PUT", `/api/exams/${examId}/draft`, {
      sessionId: sid, clientToken: pcTok, heartbeat: true
    }, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(hbKeep.status, 200);

    // 跨用户伪造他人 sessionId 不得返回 409 泄露设备信息
    const probe = await call("PUT", `/api/exams/${examId}/draft`, {
      sessionId: sid, clientToken: "ek_fake000000", heartbeat: true
    }, { cookie: otherCookie, headers: phoneHeaders });
    assert.notEqual(probe.status, 409);
    assert.equal(Boolean(probe.payload?.kickedOut), false);

    const activeOnPhone = await call("GET", "/api/exams/active-session", {}, { cookie: stuCookie, headers: phoneHeaders });
    assert.equal(activeOnPhone.status, 200);
    assert.equal(activeOnPhone.payload.activeSession?.examId, examId);
    assert.equal(activeOnPhone.payload.activeSession?.allowed, true);

    const phoneStart = await call("POST", `/api/exams/${examId}/start`, { studentName: "租约考生" }, { cookie: stuCookie, headers: phoneHeaders });
    assert.equal(phoneStart.status, 200);
    assert.equal(phoneStart.payload.resumed, true);
    assert.equal(phoneStart.payload.session.takenOver, true);
    assert.deepEqual(phoneStart.payload.session.draftAnswers, { [qid]: ["B. 2"] });
    const phoneTok = phoneStart.payload.session.clientToken;
    assert.notEqual(phoneTok, pcTok);

    // 旧端心跳 & 写草稿 & 删掉 clientToken 均被 409 拦截，且不能污染云端草稿
    const pcHb = await call("PUT", `/api/exams/${examId}/draft`, {
      sessionId: sid, clientToken: pcTok, heartbeat: true
    }, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(pcHb.status, 409);
    assert.equal(pcHb.payload.kickedOut, true);
    assert.ok(pcHb.payload.activeDevice);

    const pcPollute = await call("PUT", `/api/exams/${examId}/draft`, {
      sessionId: sid, clientToken: pcTok, answers: { [qid]: ["A. 1"] }
    }, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(pcPollute.status, 409);

    const pcStripTok = await call("POST", `/api/exams/${examId}/submit`, {
      studentName: "租约考生", answers: { [qid]: ["A. 1"] }
    }, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(pcStripTok.status, 409);
    assert.equal(pcStripTok.payload.kickedOut, true);

    // PC 重新夺回租约，保留云端原草稿且反踢手机
    const pcReclaim = await call("POST", `/api/exams/${examId}/start`, { studentName: "租约考生" }, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(pcReclaim.status, 200);
    assert.deepEqual(pcReclaim.payload.session.draftAnswers, { [qid]: ["B. 2"] });
    const pcTok2 = pcReclaim.payload.session.clientToken;
    const phoneKicked = await call("PUT", `/api/exams/${examId}/draft`, {
      sessionId: sid, clientToken: phoneTok, heartbeat: true
    }, { cookie: stuCookie, headers: phoneHeaders });
    assert.equal(phoneKicked.status, 409);

    // PC 交卷后，手机心跳仍收到 409 submitted=true 明确终止提示
    const pcSubmit = await call("POST", `/api/exams/${examId}/submit`, {
      studentName: "租约考生", sessionId: sid, clientToken: pcTok2, answers: { [qid]: ["B. 2"] }
    }, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(pcSubmit.status, 200);
    assert.equal(pcSubmit.payload.submission.score, 2);

    const phoneAfterSubmit = await call("PUT", `/api/exams/${examId}/draft`, {
      sessionId: sid, clientToken: phoneTok, heartbeat: true
    }, { cookie: stuCookie, headers: phoneHeaders });
    assert.equal(phoneAfterSubmit.status, 409);
    assert.equal(phoneAfterSubmit.payload.kickedOut, true);
    assert.equal(phoneAfterSubmit.payload.submitted, true);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("考场多端管控 lock_first：跨设备拉题/开考/改草稿/交卷全链路拦截且复制考试保留策略", async () => {
  const { tmpDir, call, stuCookie, examId, qid } = await setupExamFixture("lock_first");
  try {
    const pcStart = await call("POST", `/api/exams/${examId}/start`, { studentName: "租约考生" }, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(pcStart.status, 200);
    const sid = pcStart.payload.session.id;

    const activePhone = await call("GET", "/api/exams/active-session", {}, { cookie: stuCookie, headers: phoneHeaders });
    assert.equal(activePhone.payload.activeSession?.allowed, false);
    assert.match(activePhone.payload.activeSession?.reason || "", /锁定首次开考设备/);

    const activePc = await call("GET", "/api/exams/active-session", {}, { cookie: stuCookie, headers: pcHeaders });
    assert.equal(activePc.payload.activeSession?.allowed, true);

    const phoneGetExam = await call("GET", `/api/exams/${examId}`, {}, { cookie: stuCookie, headers: phoneHeaders });
    assert.equal(phoneGetExam.status, 403);

    const phoneBlocked = await call("POST", `/api/exams/${examId}/start`, { studentName: "租约考生" }, { cookie: stuCookie, headers: phoneHeaders });
    assert.equal(phoneBlocked.status, 403);

    const phoneDraft = await call("PUT", `/api/exams/${examId}/draft`, {
      sessionId: sid, answers: { [qid]: ["A. 1"] }
    }, { cookie: stuCookie, headers: phoneHeaders });
    assert.equal(phoneDraft.status, 403);

    const phoneSubmit = await call("POST", `/api/exams/${examId}/submit`, {
      studentName: "租约考生", answers: { [qid]: ["A. 1"] }
    }, { cookie: stuCookie, headers: phoneHeaders });
    assert.equal(phoneSubmit.status, 403);

    // 复制考试应保留 deviceMode=lock_first
    const dup = await call("POST", `/api/exams/${examId}/duplicate`, {}, { admin: true });
    assert.equal(dup.status, 200);
    const listRes = await call("GET", "/api/exams", {}, { admin: true });
    const dupItem = listRes.payload.exams.find((e) => e.id === dup.payload.exam.id);
    assert.equal(dupItem?.deviceMode, "lock_first");
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("考场多端管控 multi 与 allowedDevices=pc：多端共存不互踢，PC 限制时手机登录不直跳", async () => {
  const f1 = await setupExamFixture("multi");
  try {
    const s1 = await f1.call("POST", `/api/exams/${f1.examId}/start`, { studentName: "租约考生" }, { cookie: f1.stuCookie, headers: pcHeaders });
    const s2 = await f1.call("POST", `/api/exams/${f1.examId}/start`, { studentName: "租约考生" }, { cookie: f1.stuCookie, headers: phoneHeaders });
    const d1 = await f1.call("PUT", `/api/exams/${f1.examId}/draft`, {
      sessionId: s1.payload.session.id, clientToken: s1.payload.session.clientToken, heartbeat: true
    }, { cookie: f1.stuCookie, headers: pcHeaders });
    const d2 = await f1.call("PUT", `/api/exams/${f1.examId}/draft`, {
      sessionId: s2.payload.session.id, clientToken: s2.payload.session.clientToken, heartbeat: true
    }, { cookie: f1.stuCookie, headers: phoneHeaders });
    assert.equal(d1.status, 200);
    assert.equal(d2.status, 200);
  } finally {
    closeAllDbs();
    fs.rmSync(f1.tmpDir, { recursive: true, force: true });
  }

  const f2 = await setupExamFixture("single_kick", { allowedDevices: ["pc"] });
  try {
    await f2.call("POST", `/api/exams/${f2.examId}/start`, { studentName: "租约考生" }, { cookie: f2.stuCookie, headers: pcHeaders });
    const activePhone = await f2.call("GET", "/api/exams/active-session", {}, { cookie: f2.stuCookie, headers: phoneHeaders });
    assert.equal(activePhone.payload.activeSession?.allowed, false);
  } finally {
    closeAllDbs();
    fs.rmSync(f2.tmpDir, { recursive: true, force: true });
  }
});
