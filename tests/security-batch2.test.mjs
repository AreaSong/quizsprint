import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { formatShanghaiIso } from "../lib/core/shanghai-time.mjs";
import { handle as handleExamRoutes } from "../lib/routes/exam-routes.mjs";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { saveExamDraft, startExamSession } from "../lib/services/exam-analytics.mjs";
import { attachSubmissionsSecurityInfo, recordExamSessionClient, recordExamSubmissionClient } from "../lib/services/exam-security.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const mkTmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const callExamRoute = async (method, urlPath, { headers = {}, body = null, ctx }) => {
  let status = 0;
  let payload = null;
  const req = { method, headers, socket: { remoteAddress: "198.51.100.20" } };
  if (ctx.apiKey) req._qsApiKey = ctx.apiKey;
  const res = {
    getHeader: () => undefined,
    setHeader: () => {},
    writeHead: (s) => { status = s; },
    end: () => {}
  };
  await handleExamRoutes(req, res, new URL(`http://127.0.0.1${urlPath}`), {
    ...ctx,
    readBody: async () => body || {},
    sendJson: (_res, s, p) => { status = s; payload = p; }
  });
  return { status, payload };
};

test("Batch2 P1-05 & P2-17: 开考前脱敏试题标识、支持 X-Exam-Code 请求头且无 users:pii 时裁剪交卷画像", async () => {
  const dir = mkTmp("qs-sec-b2-meta-");
  try {
    const store = createStore(dir);
    const userStore = createUserStore(dir);
    const examStore = createExamStore(dir);
    const { bank } = store.createBank({ name: "机密原题库" });
    store.importQuestions(bank.id, [
      { title: "题目一", type: "0", options: ["A", "B"], answers: ["A"] },
      { title: "题目二", type: "0", options: ["A", "B"], answers: ["B"] }
    ]);
    const { exam } = examStore.createExam({
      title: "保密期末考",
      bankId: bank.id,
      accessCode: "EXAM-2026",
      durationMinutes: 30,
      passScore: 1,
      typeConfig: { "0": { count: 2, score: 5 } }
    }, store.loadBankQuestions(bank.id));

    const { user: stu } = userStore.register({ username: "stu_b2", password: "Password123" });
    const { user: adm } = userStore.register({ username: "adm_b2", password: "Password123", role: "admin" });
    const stuCookie = buildUserCookie(createUserToken(stu)).split(";")[0];
    const admCookie = buildUserCookie(createUserToken(adm)).split(";")[0];

    const stuRes = await callExamRoute("GET", `/api/exams/${exam.id}`, {
      headers: { cookie: stuCookie, "x-exam-code": "EXAM-2026" },
      ctx: { dataDir: dir, store, userStore, examStore, requireLoggedIn: () => true }
    });
    assert.equal(stuRes.status, 200);
    assert.equal(stuRes.payload.exam.questionIds, undefined);
    assert.equal(stuRes.payload.exam.questionScores, undefined);
    assert.equal(stuRes.payload.exam.bankName, undefined);
    assert.equal(stuRes.payload.exam.bankId, "");
    assert.deepEqual(stuRes.payload.exam.questionsSnapshot, []);

    const listRes = await callExamRoute("GET", "/api/exams", {
      headers: { cookie: stuCookie },
      ctx: { dataDir: dir, store, userStore, examStore, requireLoggedIn: () => true }
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.payload.exams[0].bankName, undefined, "考生可见的考试列表不得泄露 bankName");

    // 创建一条带 IP/设备画像的交卷，校验无 users:pii 权限的 Key 无法拿到敏感画像
    const startOut = startExamSession(getDb(dir), exam, { userId: stu.id, studentName: stu.username });
    const subOut = examStore.submitExam(exam.id, {
      userId: stu.id, studentName: stu.username, sessionId: startOut.session.id,
      answers: { [exam.questionsSnapshot[0].id]: ["A"], [exam.questionsSnapshot[1].id]: ["B"] },
      requireSession: true
    });
    assert.ok(subOut.submission?.id);
    recordExamSubmissionClient(dir, {
      submissionId: subOut.submission.id,
      examId: exam.id,
      sessionId: startOut.session.id,
      userId: stu.id,
      studentName: stu.username,
      req: { headers: { "user-agent": "Mozilla/5.0" }, socket: { remoteAddress: "198.51.100.88" } },
      submission: { ...subOut.submission, totalScore: exam.totalScore }
    });

    const keySubsRes = await callExamRoute("GET", `/api/exams/${exam.id}/submissions`, {
      headers: { cookie: admCookie },
      ctx: {
        dataDir: dir, store, userStore, examStore,
        apiKey: { id: "k_ro", tier: "org", scopes: ["exams:read"] }
      }
    });
    assert.equal(keySubsRes.status, 200);
    assert.equal(keySubsRes.payload.submissions[0].submitIp, undefined);
    assert.equal(keySubsRes.payload.submissions[0].deviceId, undefined);
    assert.ok(Array.isArray(keySubsRes.payload.submissions[0].riskFlags));

    const fullSubs = attachSubmissionsSecurityInfo(dir, exam.id, examStore.getSubmissions(exam.id), { includePii: true });
    assert.equal(fullSubs[0].submitIp, "198.51.100.88");
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Batch2 P1-06 & P1-07: 超时消耗限考次数、宽限期冻结草稿且租约原子校验拦截旧终端写入", () => {
  const dir = mkTmp("qs-sec-b2-lease-");
  try {
    const store = createStore(dir);
    const userStore = createUserStore(dir);
    const examStore = createExamStore(dir);
    const { bank } = store.createBank({ name: "租约与宽限期题库" });
    store.importQuestions(bank.id, [{ title: "1+1=?", type: "0", options: ["1", "2"], answers: ["2"] }]);
    const qid = store.loadBankQuestions(bank.id)[0].id;
    const { exam } = examStore.createExam({
      title: "单次限考防作弊",
      bankId: bank.id,
      durationMinutes: 10,
      maxAttempts: 1,
      passScore: 1,
      typeConfig: { "0": { count: 1, score: 10 } }
    }, store.loadBankQuestions(bank.id));

    const { user: stu } = userStore.register({ username: "stu_lease", password: "Password123" });
    const db = getDb(dir);

    // 1. 开考并签发租约，再由新端接管，旧端写入草稿与交卷均应被原子拦截
    const s1 = startExamSession(db, exam, { userId: stu.id, studentName: stu.username });
    const l1 = recordExamSessionClient(dir, s1.session.id, { headers: { "user-agent": "DevA" }, socket: { remoteAddress: "198.51.100.1" } }, { examId: exam.id, resumed: false });
    const l2 = recordExamSessionClient(dir, s1.session.id, { headers: { "user-agent": "DevB" }, socket: { remoteAddress: "198.51.100.2" } }, { examId: exam.id, resumed: true });
    assert.notEqual(l1.clientToken, l2.clientToken);

    const staleDraft = saveExamDraft(db, exam.id, s1.session.id, { userId: stu.id, clientToken: l1.clientToken, answers: { [qid]: ["2"] } });
    assert.ok(staleDraft.error);
    assert.equal(staleDraft.kickedOut, true);

    const okDraft = saveExamDraft(db, exam.id, s1.session.id, { userId: stu.id, clientToken: l2.clientToken, answers: { [qid]: ["1"] } });
    assert.equal(okDraft.ok, true);

    const staleSubmit = examStore.submitExam(exam.id, {
      userId: stu.id, studentName: stu.username, sessionId: s1.session.id, clientToken: l1.clientToken,
      answers: { [qid]: ["2"] }, requireSession: true
    });
    assert.ok(staleSubmit.error);
    assert.equal(staleSubmit.kickedOut, true);

    // 2. 进入 60 秒宽限期（expires_at 为 15 秒前）：草稿冻结不可改答案，交卷强制按冻结草稿 ["1"] 判 0 分
    const graceExp = formatShanghaiIso(new Date(Date.now() - 15_000));
    db.prepare("UPDATE exam_sessions SET expires_at = ? WHERE id = ?").run(graceExp, s1.session.id);

    const graceDraft = saveExamDraft(db, exam.id, s1.session.id, { userId: stu.id, clientToken: l2.clientToken, answers: { [qid]: ["2"] } });
    assert.equal(graceDraft.ok, true);
    assert.equal(graceDraft.graceFrozen, true);

    const graceSubmit = examStore.submitExam(exam.id, {
      userId: stu.id, studentName: stu.username, sessionId: s1.session.id, clientToken: l2.clientToken,
      answers: { [qid]: ["2"] }, requireSession: true
    });
    assert.equal(graceSubmit.submission.score, 0, "宽限期交卷应使用冻结的过期前草稿而非新答案");

    // 3. 单次限考会话若已超时（即便仍为未结算 active 状态），也应计入已用次数阻止多考 1 次
    const { user: stuExp } = userStore.register({ username: "stu_exp", password: "Password123" });
    const sExp = startExamSession(db, exam, { userId: stuExp.id, studentName: stuExp.username });
    db.prepare("UPDATE exam_sessions SET expires_at = ? WHERE id = ?").run("2020-01-01T00:00:00+08:00", sExp.session.id);
    const eligAfterExp = examStore.checkExamEligibility(exam, stuExp.id, stuExp.username);
    assert.ok(eligAfterExp.error, "单次限考超时未结算 active 会话也应计入限考次数");

    // 4. multi 多端模式下旧终端保存草稿不得被 SQL client_token 误踢
    db.prepare("UPDATE exams SET device_mode = 'multi' WHERE id = ?").run(exam.id);
    const { user: stuMulti } = userStore.register({ username: "stu_multi", password: "Password123" });
    const sm = startExamSession(db, exam, { userId: stuMulti.id, studentName: stuMulti.username });
    const ml1 = recordExamSessionClient(dir, sm.session.id, { headers: { "user-agent": "MultiA" }, socket: { remoteAddress: "198.51.100.3" } }, { examId: exam.id, resumed: false });
    recordExamSessionClient(dir, sm.session.id, { headers: { "user-agent": "MultiB" }, socket: { remoteAddress: "198.51.100.4" } }, { examId: exam.id, resumed: true });
    const multiDraft = saveExamDraft(db, exam.id, sm.session.id, { userId: stuMulti.id, clientToken: ml1.clientToken, answers: { [qid]: ["2"] } });
    assert.equal(multiDraft.ok, true, "multi 模式下旧端保存草稿不应被误踢");
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
