import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AiError, extractJsonBlock } from "../lib/services/ai.mjs";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { createBackupBuffer, getDb } from "../lib/core/db.mjs";
import { restoreDatabaseFromBuffer } from "../lib/services/db-restore.mjs";
import { parsePdfBase64 } from "../lib/services/doc-import.mjs";
import { clearServerErrors, createRequestId, listServerErrors, recordServerError } from "../lib/core/error-tracker.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { handleLegacyRoutes } from "../lib/routes/legacy-routes.mjs";
import { handleSiteRoutes } from "../lib/routes/site-routes.mjs";
import { getStatsDetail, recordStudyTime } from "../lib/services/stats-detail.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { parseExamText } from "../public/exam-parse.js";
import { sanitizeDiagnosticText, sanitizeDiagnosticUrl } from "../public/js/features/shell/diagnostics.js";
import { renderRichMarkdown } from "../public/js/ui/markdown.js";

const makeRouteCaller = ({ store, userStore, examStore, dataDir }) =>
  async (method, urlPath, body = {}, opts = {}) => {
    let result = null;
    const headers = { ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.headers || {}) };
    const ctx = {
      store,
      userStore,
      examStore,
      dataDir,
      uploadsDir: dataDir,
      readBody: async () => body,
      readRawBody: async () => opts.rawBuffer || Buffer.alloc(0),
      sendJson: (_r, status, payload, extraHeaders = {}) => { result = { status, payload, headers: extraHeaders }; },
      requireAdmin: () => {
        if (opts.admin !== false) return true;
        result = { status: 401, payload: { code: 401, msg: "需要管理员权限" }, headers: {} };
        return false;
      }
    };
    const u = new URL(`http://127.0.0.1:8787${urlPath}`);
    const req = { method, headers };
    const res = {
      writeHead: (status, hdrs) => { result = { status, headers: hdrs, payload: null }; },
      end: (buf) => { if (result) result.raw = buf; }
    };
    const handled = await handleApiRoutes(req, res, u, ctx);
    if (!handled) await handleSiteRoutes(req, res, u, ctx);
    return result;
  };

test("防漏题：sanitizeQuestionsForExam 彻底移除 answerImages 与 answers", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-v13-exam-"));
  try {
    const examStore = createExamStore(tmpDir);
    const cleaned = examStore.sanitizeQuestionsForExam([{
      id: "q1",
      title: "看图作答",
      type: "4",
      options: [],
      answers: ["机密参考答案"],
      answerImages: ["/uploads/secret-ans.png"],
      analysis: "详细解析"
    }]);
    assert.equal(cleaned.length, 1);
    assert.equal("answers" in cleaned[0], false);
    assert.equal("answerImages" in cleaned[0], false);
    assert.equal("analysis" in cleaned[0], false);
    assert.equal(cleaned[0].title, "看图作答");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("学习时长独立列防覆盖：saveBankProgress 保留 recordStudyTime 累计秒数", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-v13-study-"));
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const { bank } = store.createBank({ name: "高数" });
    const reg = userStore.register({ username: "stu_time", password: "Password1", nickname: "小李", groupName: "计科1班" });
    const uid = reg.user.id;

    recordStudyTime(tmpDir, userStore, uid, { bankId: bank.id, mode: "practice", seconds: 240 });
    recordStudyTime(tmpDir, userStore, uid, { bankId: bank.id, mode: "practice", seconds: 80 });
    userStore.saveBankProgress(uid, bank.id, { records: { q1: { selected: ["A"], correct: true } }, wrongIds: [] }, { answered: 500, correct: 500 });
    const prog = userStore.loadProgress(uid);
    assert.equal(prog.banks[bank.id].studySeconds, 320);

    const stats = getStatsDetail(tmpDir, userStore, uid);
    assert.ok(stats.timeSummary.today.answered > 0 && stats.timeSummary.today.answered <= 200, "单次上报 dailyDelta.answered 应受上限约束");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("服务端考试会话、班级限考、按题阅卷、考题分析、Excel 导出与错题回流", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-v13-sess-"));
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const callRoute = makeRouteCaller({ store, userStore, examStore, dataDir: tmpDir });

    const { bank } = store.createBank({ name: "软件工程" });
    store.upsertQuestion(bank.id, { title: "1+1=?", type: "0", options: ["1", "2"], answers: ["2"], analysis: "基础加法" });
    store.upsertQuestion(bank.id, { title: "简述高内聚低耦合", type: "4", options: [], answers: ["模块内部紧密关联，模块间依赖尽量弱"], analysis: "设计原则" });
    const [q1, q2] = store.loadBankQuestions(bank.id);

    const u1 = userStore.register({ username: "class1_a", password: "Password1", nickname: "张三", groupName: "软工1班" }).user;
    const u2 = userStore.register({ username: "class2_b", password: "Password1", nickname: "李四", groupName: "软工2班" }).user;
    const cookie1 = buildUserCookie(createUserToken(u1));
    const cookie2 = buildUserCookie(createUserToken(u2));

    const { exam } = examStore.createExam({
      title: "软工随堂测",
      bankId: bank.id,
      bankName: bank.name,
      typeConfig: { "0": { count: 1, score: 40 }, "4": { count: 1, score: 60 } },
      durationMinutes: 30,
      maxAttempts: 1,
      targetGroups: ["软工1班"]
    }, store.loadBankQuestions(bank.id));

    // 非指定班级被拒绝入考
    const denied = await callRoute("GET", `/api/exams/${exam.id}`, {}, { cookie: cookie2, admin: false });
    assert.equal(denied.status, 403);

    // 指定班级正常启动服务端会话并保存草稿
    const started = await callRoute("POST", `/api/exams/${exam.id}/start`, { studentName: "张三", studentNo: "202401" }, { cookie: cookie1, admin: false });
    assert.equal(started.status, 200);
    const sid = started.payload.session?.id;
    const tok = started.payload.session?.clientToken;
    assert.ok(sid);

    const drafted = await callRoute("PUT", `/api/exams/${exam.id}/draft`, {
      sessionId: sid,
      clientToken: tok,
      answers: { [q1.id]: ["1"], [q2.id]: ["模块尽量独立"] },
      tabSwitches: 2
    }, { cookie: cookie1, admin: false });
    assert.equal(drafted.status, 200);

    // 跨用户会话劫持与越权写入草稿/交卷均应被拦截
    const hijackDraft = await callRoute("PUT", `/api/exams/${exam.id}/draft`, {
      sessionId: sid, answers: { [q1.id]: ["2"] }
    }, { cookie: cookie2, admin: false });
    assert.equal(hijackDraft.status, 400);

    const hijackSubmit = await callRoute("POST", `/api/exams/${exam.id}/submit`, {
      sessionId: sid, studentName: "李四", answers: { [q1.id]: ["2"] }
    }, { cookie: cookie2, admin: false });
    assert.equal(hijackSubmit.status, 400);

    // 交卷（故意答错客观题 q1，方便测试错题回流）
    const subRes = await callRoute("POST", `/api/exams/${exam.id}/submit`, {
      sessionId: sid,
      clientToken: tok,
      studentName: "张三",
      studentNo: "202401",
      answers: { [q1.id]: ["1"], [q2.id]: ["模块尽量独立"] },
      tabSwitches: 1
    }, { cookie: cookie1, admin: false });
    assert.equal(subRes.status, 200);
    const sub = subRes.payload.submission;
    assert.equal(sub.score, 0);
    assert.equal(sub.tabSwitches, 2, "切屏次数应取服务端草稿与提交的较大值");
    assert.equal(sub.manualGraded, false);

    // 超过 maxAttempts 第二次提交被拒绝
    const dupSub = await callRoute("POST", `/api/exams/${exam.id}/submit`, {
      studentName: "张三", studentNo: "202401", answers: { [q1.id]: ["2"] }
    }, { cookie: cookie1, admin: false });
    assert.equal(dupSub.status, 400);

    // 按题批量阅卷 + 评语
    const gradeRes = await callRoute("POST", `/api/exams/${exam.id}/grade-question`, {
      questionId: q2.id,
      grades: [{ submissionId: sub.id, score: 55, comment: "要点基本完整" }]
    });
    assert.equal(gradeRes.status, 200);
    assert.equal(gradeRes.payload.updatedCount, 1);

    const subsAfter = examStore.getSubmissions(exam.id);
    assert.equal(subsAfter[0].score, 55);
    assert.equal(subsAfter[0].manualGraded, true);
    assert.equal(subsAfter[0].details.find((d) => d.questionId === q2.id).comment, "要点基本完整");

    // 考题统计分析 & Excel 成绩矩阵导出
    const ana = await callRoute("GET", `/api/exams/${exam.id}/analytics`);
    assert.equal(ana.status, 200);
    assert.equal(ana.payload.summary.totalSubs, 1);
    assert.equal(ana.payload.questionStats.length, 2);

    const xlsxRes = await callRoute("GET", `/api/exams/${exam.id}/export.xlsx`);
    assert.equal(xlsxRes.status, 200);
    assert.ok(Buffer.isBuffer(xlsxRes.raw) && xlsxRes.raw.length > 100);

    // 考后错题一键回流到用户个人错题本（答错的 q1 与未满分的 q2 共 2 题），并校验越权他人回流被拒绝
    const denySync = await callRoute("POST", `/api/user/submissions/${sub.id}/sync-wrong`, {}, { cookie: cookie2, admin: false });
    assert.equal(denySync.status, 400);
    const syncRes = await callRoute("POST", `/api/user/submissions/${sub.id}/sync-wrong`, {}, { cookie: cookie1, admin: false });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.payload.added, 2);
    const prog = userStore.loadProgress(u1.id);
    assert.ok((prog.banks[bank.id]?.wrongIds || []).includes(q1.id));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("题库查重预览、跨库移动/复制、智能去重与加密合库密码继承", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-v13-store-"));
  try {
    const store = createStore(tmpDir);
    const b1 = store.createBank({ name: "源加密库", password: "vault" }).bank;
    const b2 = store.createBank({ name: "目标库" }).bank;

    store.upsertQuestion(b1.id, { title: "TCP 三次握手顺序？", type: "0", options: ["SYN", "FIN"], answers: ["SYN"] });
    // 模拟历史合库/导入遗留的同题干重复题（第二条含完整解析与章节）
    getDb(tmpDir).prepare(`
      INSERT INTO questions (id, bank_id, no, title, norm_title, type, options_json, answers_json, analysis, chapter, difficulty, images_json, answer_images_json, updated_at)
      VALUES ('dup_better', ?, '', 'TCP三次握手顺序?', 'tcp三次握手顺序', '0', '["SYN","FIN"]', '["SYN"]', '带有更完整解析', '传输层', '中等', '[]', '[]', '2026-12-03T10:00:00+08:00')
    `).run(b1.id);

    // 导前查重预检
    const prev = store.previewImport(b1.id, [
      { title: "TCP 三次握手顺序？", type: "0", options: ["SYN", "FIN"], answers: ["SYN"] },
      { title: "UDP 是否可靠？", type: "3", options: ["正确", "错误"], answers: ["错误"] }
    ], true);
    assert.equal(prev.summary.skip, 1);
    assert.equal(prev.summary.create, 1);

    // 智能去重 Dry-Run 与真实去重（保留带解析的那一道）
    const dry = store.deduplicateBank(b1.id, { dryRun: true });
    assert.equal(dry.removableCount, 1);
    const real = store.deduplicateBank(b1.id, { dryRun: false });
    assert.equal(real.removed, 1);
    const left = store.loadBankQuestions(b1.id);
    assert.equal(left.length, 1);
    assert.equal(left[0].analysis, "带有更完整解析");

    // 跨库复制与分页查询
    const copied = store.batchUpdateOrDelete(b1.id, { action: "copy", ids: [left[0].id], targetBankId: b2.id });
    assert.equal(copied.affected, 1);
    const page = store.queryBankQuestionsPage(b2.id, { page: 1, pageSize: 10 });
    assert.equal(page.total, 1);
    assert.equal(page.questions[0].title, left[0].title);

    // 合并包含加密源库的题库时自动继承访问密码
    const merged = store.mergeBanks({ targetName: "合并安全库", sourceIds: [b1.id, b2.id] });
    assert.equal(Boolean(store.getBank(merged.bank.id).password), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("花名册批量开号与管理员批量改班/随机重置密码/冻结解封", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-v13-roster-"));
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const callRoute = makeRouteCaller({ store, userStore, examStore, dataDir: tmpDir });

    const rosterRes = await callRoute("POST", "/api/admin/users/roster", {
      groupName: "网安2401",
      passwordMode: "random",
      entries: [
        { username: "20249001", nickname: "王五" },
        { username: "20249002", nickname: "赵六", groupName: "网安2402" },
        { username: "a", nickname: "非法过短" }
      ]
    });
    assert.equal(rosterRes.status, 200);
    assert.equal(rosterRes.payload.createdCount, 2);
    assert.equal(rosterRes.payload.invalidCount, 1);
    assert.equal(rosterRes.payload.accounts[0].groupName, "网安2401");
    assert.equal(rosterRes.payload.accounts[1].groupName, "网安2402");

    const ids = rosterRes.payload.accounts.map((a) => a.id);
    const batchRes = await callRoute("POST", "/api/admin/users/batch-action", {
      ids, action: "reset_password", passwordMode: "random"
    });
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.payload.affected, 2);
    assert.equal(batchRes.payload.accounts.length, 2);

    const groupsRes = await callRoute("GET", "/api/admin/user-groups");
    assert.equal(groupsRes.status, 200);
    assert.ok(groupsRes.payload.groups.includes("网安2401"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("旧版油猴兼容路由支持 GET /banks、定向 bankId 归档与 6~9 题型", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-v13-legacy-"));
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const b1 = store.createBank({ name: "默认库" }).bank;
    const b2 = store.createBank({ name: "定向计算机网络库" }).bank;
    const callLegacy = async (method, urlPath, body = {}) => {
      let result = null;
      await handleLegacyRoutes({ method, headers: { "x-api-key": userStore.getApiKey() } }, {}, new URL(`http://127.0.0.1:8787${urlPath}`), {
        store,
        userStore,
        readBody: async () => body,
        sendJson: (_r, status, payload) => { result = { status, payload }; },
        requireAdmin: () => true
      });
      return result;
    };

    const banksRes = await callLegacy("GET", "/banks");
    assert.equal(banksRes.status, 200);
    assert.ok(banksRes.payload.banks.some((b) => b.id === b2.id));

    const writeRes = await callLegacy("POST", "/questions", {
      bankId: b2.id,
      title: "OSI 七层由低到高排序",
      type: "6",
      options: ["物理层", "数据链路层", "网络层"],
      answers: ["物理层", "数据链路层", "网络层"]
    });
    assert.equal(writeRes.status, 200);
    assert.equal(store.loadBankQuestions(b2.id).length, 1);
    assert.equal(store.loadBankQuestions(b2.id)[0].type, "6");
    assert.equal(store.loadBankQuestions(b1.id).length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("二进制流恢复数据库、AiError 状态码、公式渲染与 6~9 题型文本解析", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-v13-misc-"));
  try {
    const store = createStore(tmpDir);
    store.createBank({ name: "恢复前题库" });
    const backupBuf = createBackupBuffer(tmpDir);
    const restored = restoreDatabaseFromBuffer(tmpDir, backupBuf, tmpDir);
    assert.equal(restored.ok, true);

    // AiError & extractJsonBlock
    const aiErr = new AiError("API Key 无效", 401);
    assert.equal(aiErr.statusCode, 401);
    const parsedJson = extractJsonBlock("```json\n[{\"title\":\"示例\",}]\n```");
    assert.equal(parsedJson[0].title, "示例");

    // PDF 容错
    assert.throws(() => parsePdfBase64("not-a-pdf"), /PDF/);

    // Markdown 公式与代码块复制按钮
    const html = renderRichMarkdown("已知 $x^2 + \\frac{1}{2} = \\alpha$：\n\n```js\nconsole.log(1);\n```");
    assert.ok(html.includes("math-inline"));
    assert.ok(html.includes("α"));
    assert.ok(html.includes("js-copy-code"));

    // exam-parse.js 支持 6/7/8/9 题型
    const qs = parseExamText("排序题\n1. 按执行顺序排列\n答案：编译|链接|运行\n\n配对题\n2. 协议与默认端口配对\n答案：HTTP=>80|HTTPS=>443");
    assert.equal(qs.length, 2);
    assert.equal(qs[0].type, "7");
    assert.equal(qs[1].type, "8");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("诊断日志隐私脱敏、服务端 X-Request-Id 异常缓冲与管理员查询权限隔离", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-v13-diag-"));
  try {
    clearServerErrors();
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const callRoute = makeRouteCaller({ store, userStore, examStore, dataDir: tmpDir });

    // 前端脱敏校验
    const cleanText = sanitizeDiagnosticText("Authorization: Bearer secret_abc123 key=sk-live99887766 password=mySecret");
    assert.equal(cleanText.includes("secret_abc123"), false);
    assert.equal(cleanText.includes("sk-live99887766"), false);
    assert.equal(cleanText.includes("mySecret"), false);
    const cleanUrl = sanitizeDiagnosticUrl("/api/exams/ex_1?code=8899&page=2&token=xyz");
    assert.equal(cleanUrl.includes("8899"), false);
    assert.equal(cleanUrl.includes("xyz"), false);
    assert.ok(cleanUrl.includes("page=2"));

    // 服务端错误缓冲脱敏与按编号查询
    const rid = createRequestId();
    assert.ok(rid.startsWith("req_"));
    recordServerError({
      requestId: rid,
      method: "POST",
      pathname: "/api/ai/chat",
      status: 502,
      error: new Error("Upstream failed with sk-abcd12345678")
    });
    const matched = listServerErrors({ requestId: rid });
    assert.equal(matched.length, 1);
    assert.equal(matched[0].message.includes("sk-abcd12345678"), false);
    assert.ok(matched[0].message.includes("[REDACTED]"));

    // 仅管理员可查/清空服务端异常缓冲
    const guestDenied = await callRoute("GET", `/api/admin/server-errors?requestId=${rid}`, {}, { admin: false });
    assert.equal(guestDenied.status, 401);
    const adminOk = await callRoute("GET", `/api/admin/server-errors?requestId=${rid}`, {}, { admin: true });
    assert.equal(adminOk.status, 200);
    assert.equal(adminOk.payload.errors.length, 1);
    assert.equal(adminOk.payload.errors[0].requestId, rid);

    const cleared = await callRoute("DELETE", "/api/admin/server-errors", {}, { admin: true });
    assert.equal(cleared.status, 200);
    assert.equal(listServerErrors().length, 0);
  } finally {
    clearServerErrors();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
