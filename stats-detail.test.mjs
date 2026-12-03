import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUserCookie, createUserToken } from "./lib/auth.mjs";
import { createExamStore } from "./lib/exam-store.mjs";
import { getStatsDetail, getUserLearningItems, handleStatsDetailRoutes, recordStudyTime } from "./lib/stats-detail.mjs";
import { createStore } from "./lib/store.mjs";
import { createUserStore } from "./lib/user-store.mjs";
import {
  formatDuration,
  renderBankMasteryTabHtml,
  renderDualTrendSvgHtml,
  renderExamTrendTabHtml,
  renderHeatmapCardHtml,
  renderTimeBreakdownCardHtml,
  renderTypeMasteryHtml
} from "./public/js/views/stats-charts.js";

const mockRes = () => {
  const out = { status: 0, headers: {}, body: "" };
  return {
    out,
    writeHead(status, headers = {}) { out.status = status; out.headers = headers; },
    end(chunk = "") { out.body = String(chunk); }
  };
};

test("多场景学习时长记录、多维学情统计、跨库学习资产与权限边界正常", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-stats-detail-"));
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);

    const { bank: pubBank } = store.createBank({ name: "软件工程", folder: "专业课" });
    const { bank: lockedBank } = store.createBank({ name: "绝密冲刺", folder: "专业课", password: "secret" });
    store.upsertQuestion(pubBank.id, { title: "DFD 基础题", type: "0", options: ["A", "B"], answers: ["A"], chapter: "第3章 数据流图" });
    store.upsertQuestion(pubBank.id, { title: "多选易错题", type: "1", options: ["A", "B", "C"], answers: ["A", "B"], chapter: "第3章 数据流图" });
    store.upsertQuestion(pubBank.id, { title: "简答重点", type: "4", options: [], answers: ["核心原理"], chapter: "第5章 测试" });
    store.upsertQuestion(lockedBank.id, { title: "加密题库真实题干", type: "0", options: ["X", "Y"], answers: ["X"], chapter: "密章" });
    const [q1, q2, q3] = store.loadBankQuestions(pubBank.id);
    const [qLocked] = store.loadBankQuestions(lockedBank.id);

    const reg = userStore.register({ username: "stu1", password: "pwd123", nickname: "测试同学" });
    const user = reg.user;

    // 模拟作答进度 + 错题/收藏/笔记
    userStore.saveBankProgress(user.id, pubBank.id, {
      records: {
        [q1.id]: { selected: ["A"], correct: true },
        [q2.id]: { selected: ["A"], correct: false },
        [q3.id]: { selected: ["核心"], correct: false }
      },
      wrongIds: [q2.id, q3.id],
      wrongStreaks: { [q2.id]: 1 },
      favoriteIds: [q1.id],
      masteredIds: [q1.id],
      notes: { [q3.id]: "注意区分白盒和黑盒" }
    }, { answered: 3, correct: 1, questionId: q2.id });

    userStore.saveBankProgress(user.id, lockedBank.id, {
      records: { [qLocked.id]: { selected: ["Y"], correct: false } },
      wrongIds: [qLocked.id],
      wrongStreaks: {},
      favoriteIds: [],
      masteredIds: [],
      notes: { [qLocked.id]: "加密笔记" }
    }, { answered: 1, correct: 0, questionId: qLocked.id });

    // 分场景学习时长（含限幅 300s 测试）
    recordStudyTime(tmpDir, userStore, user.id, { mode: "practice", bankId: pubBank.id, seconds: 120, newSession: true });
    recordStudyTime(tmpDir, userStore, user.id, { mode: "recite", bankId: pubBank.id, seconds: 60, newSession: false });
    recordStudyTime(tmpDir, userStore, user.id, { mode: "exam", seconds: 90, newSession: true });
    recordStudyTime(tmpDir, userStore, user.id, { mode: "search", seconds: 45, newSession: false });
    recordStudyTime(tmpDir, userStore, user.id, { mode: "practice", bankId: pubBank.id, seconds: 9999, newSession: false });

    // 模拟一次考试提交
    const { exam } = examStore.createExam({
      title: "阶段测试一",
      bankId: pubBank.id,
      bankName: pubBank.name,
      durationMinutes: 30,
      passScore: 60,
      count: 2
    }, [q1, q2]);
    examStore.submitExam(exam.id, {
      userId: user.id,
      studentName: user.nickname,
      answers: { [q1.id]: ["A"], [q2.id]: ["A", "B"] },
      usedSeconds: 150
    });

    const detailUser = getStatsDetail(tmpDir, userStore, user.id, { isAdmin: false });
    assert.equal(detailUser.classOverview, undefined);
    assert.equal(detailUser.heatmapDays.length, 180);
    assert.equal(detailUser.timeSummary.today.practiceSeconds, 420); // 120 + 300(clamped)
    assert.equal(detailUser.timeSummary.today.reciteSeconds, 60);
    assert.equal(detailUser.timeSummary.today.examSeconds, 90);
    assert.equal(detailUser.timeSummary.today.searchSeconds, 45);
    assert.equal(detailUser.timeSummary.today.seconds, 615);
    assert.equal(detailUser.timeSummary.today.sessions, 2);
    assert.equal(detailUser.timeSummary.currentStreakDays, 1);
    assert.equal(detailUser.timeSummary.bestStreakDays, 1);

    const pubMastery = detailUser.bankMastery.find((b) => b.bankId === pubBank.id);
    assert.ok(pubMastery);
    assert.equal(pubMastery.done, 3);
    assert.equal(pubMastery.total, 3);
    assert.equal(pubMastery.studySeconds, 480); // 120 + 60 + 300
    assert.equal(pubMastery.weakestChapter.chapter, "第5章 测试");
    assert.equal(pubMastery.weakestChapter.accuracy, 0);
    assert.equal(detailUser.examTrend.length, 1);
    assert.equal(detailUser.examTrend[0].score, 100);

    const singleType = detailUser.typeMastery.find((t) => t.type === "0");
    assert.equal(singleType.done, 2);

    // 管理员可见全班学情
    const detailAdmin = getStatsDetail(tmpDir, userStore, user.id, { isAdmin: true });
    assert.ok(detailAdmin.classOverview);
    assert.equal(detailAdmin.classOverview.totalUsers, 1);
    assert.equal(detailAdmin.classOverview.activeUsers7d, 1);

    // 跨库学习资产汇总与加密题库标题脱敏
    const learning = getUserLearningItems(tmpDir, userStore, user.id);
    assert.equal(learning.counts.wrong, 3);
    assert.equal(learning.counts.favorite, 1);
    assert.equal(learning.counts.notes, 2);
    const maskedWrong = learning.wrongItems.find((w) => w.bankId === lockedBank.id);
    assert.equal(maskedWrong.locked, true);
    assert.ok(!maskedWrong.title.includes("加密题库真实题干"));

    // 路由鉴权校验
    const sendJson = (res, status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const r401 = mockRes();
    await handleStatsDetailRoutes({ method: "POST", headers: {} }, r401, new URL("http://localhost/api/user/study-time"), {
      dataDir: tmpDir, userStore, readBody: async () => ({}), sendJson
    });
    assert.equal(r401.out.status, 401);

    const cookie = buildUserCookie(createUserToken(user), false).split(";")[0];
    const r200 = mockRes();
    await handleStatsDetailRoutes({ method: "GET", headers: { cookie } }, r200, new URL("http://localhost/api/user/learning-items"), {
      dataDir: tmpDir, userStore, readBody: async () => ({}), sendJson
    });
    assert.equal(r200.out.status, 200);
    assert.equal(JSON.parse(r200.out.body).counts.notes, 2);

    // 前端图表纯模板渲染检查
    assert.equal(formatDuration(3600), "1 小时");
    assert.ok(renderTimeBreakdownCardHtml(detailUser.timeSummary, "today").includes("刷题时长"));
    assert.ok(renderHeatmapCardHtml(detailUser.heatmapDays).includes("180 天"));
    assert.ok(renderDualTrendSvgHtml(detailUser.heatmapDays.slice(-14), 14, 13).includes("<svg"));
    assert.ok(renderBankMasteryTabHtml(detailUser.bankMastery, new Set([pubBank.id])).includes("第3章 数据流图"));
    assert.ok(renderTypeMasteryHtml(detailUser.typeMastery).includes("单选题"));
    assert.ok(renderExamTrendTabHtml(detailUser.examTrend, user).includes("阶段测试一"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
