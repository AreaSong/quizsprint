import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import {
  batchMutateLearningItems,
  getUserLearningSettings,
  resetUserBankProgress,
  resetUserDailyStats,
  saveUserDailyGoal,
  setUserRankingExcluded
} from "../lib/stores/learning-crud.mjs";
import { exportUserProgressBundle, importUserProgressBundle, saveSiteConfig } from "../lib/stores/site-store.mjs";
import { handleStatsDetailRoutes } from "../lib/routes/stats-routes.mjs";
import { buildPublicLeaderboard, getClassRankingSummary, getStatsDetail, getUserLearningItems, recordStudyTime } from "../lib/services/stats-detail.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { getBankPracticeState, setCloudSession } from "../public/js/core/progress-sync.js";
import { calcPracticeBarProgress } from "../public/js/views/practice/practice-toolbar.js";
import { renderRankingTableHtml } from "../public/js/views/stats/ranking-view.js";
import {
  formatDuration,
  renderBankMasteryTabHtml,
  renderDailyGoalBarHtml,
  renderDualTrendSvgHtml,
  renderExamTrendTabHtml,
  renderHeatmapCardHtml,
  renderTypeMasteryHtml
} from "../public/js/views/stats/stats-charts.js";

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

    // 个人学习目标读取与更新（已移除重复全班学情字段）
    assert.equal(detailUser.classOverview, undefined);
    assert.equal(detailUser.dailyGoal.enabled, false);
    const savedGoal = saveUserDailyGoal(tmpDir, user.id, { enabled: true, questions: 40, minutes: 25 });
    assert.equal(savedGoal.ok, true);
    assert.equal(getUserLearningSettings(tmpDir, user.id).dailyGoal.questions, 40);

    // 跨库学习资产汇总、明文题干附带与加密题库标题脱敏
    const learning = getUserLearningItems(tmpDir, userStore, user.id);
    assert.equal(learning.counts.wrong, 3);
    assert.equal(learning.counts.favorite, 1);
    assert.equal(learning.counts.notes, 2);
    const pubWrong = learning.wrongItems.find((w) => w.bankId === pubBank.id);
    assert.equal(pubWrong.locked, false);
    assert.ok(Array.isArray(pubWrong.options) && Array.isArray(pubWrong.answers));
    const maskedWrong = learning.wrongItems.find((w) => w.bankId === lockedBank.id);
    assert.equal(maskedWrong.locked, true);
    assert.ok(!maskedWrong.title.includes("加密题库真实题干"));
    assert.equal(maskedWrong.answers, undefined);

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

    // 公开多维排行榜与隐身昵称兼容检查
    const stu2 = userStore.register({ username: "stu2", password: "pwd123", nickname: "隐身学霸" }).user;
    userStore.updateProfile(stu2.id, { hideLeaderboard: true, avatar: "/uploads/img_hidden_stu2.png" });
    userStore.updateProfile(user.id, { avatar: "/uploads/img_user1_avatar.png" });
    assert.ok(userStore.updateProfile(user.id, { avatar: "https://evil.example/a.png" }).error);
    assert.equal(userStore.getUserById(user.id).avatar, "/uploads/img_user1_avatar.png");
    recordStudyTime(tmpDir, userStore, stu2.id, { mode: "practice", bankId: pubBank.id, seconds: 180, newSession: true });
    const boardAsUser1 = buildPublicLeaderboard(tmpDir, user.id, { revealAll: false });
    const hiddenEntry = boardAsUser1.find((x) => x.id === stu2.id);
    assert.equal(hiddenEntry.nickname, "甲同学");
    assert.equal(hiddenEntry.avatar, "");
    assert.equal(hiddenEntry.totalSeconds, 180);
    assert.equal(hiddenEntry.username, undefined);
    assert.equal(hiddenEntry.hideLeaderboard, undefined);
    const selfEntry = boardAsUser1.find((x) => x.id === user.id);
    assert.equal(selfEntry.nickname, "测试同学");
    assert.equal(selfEntry.username, "stu1");
    assert.equal(selfEntry.avatar, "/uploads/img_user1_avatar.png");
    assert.equal(selfEntry.totalSeconds, 615);
    assert.equal(selfEntry.activeDays, 1);
    assert.equal(selfEntry.masteredCount, 1);
    assert.equal(selfEntry.examCount, 1);
    assert.equal(selfEntry.avgExamScore, 100);
    const boardAsAdmin = buildPublicLeaderboard(tmpDir, "", { revealAll: true });
    assert.equal(boardAsAdmin.find((x) => x.id === stu2.id).nickname, "隐身学霸");

    const rkRes = mockRes();
    await handleStatsDetailRoutes({ method: "GET", headers: {} }, rkRes, new URL("http://localhost/api/ranking?period=today"), {
      dataDir: tmpDir, userStore, readBody: async () => ({}), sendJson, isAdminSession: () => false
    });
    assert.equal(rkRes.out.status, 200);
    const rkPayload = JSON.parse(rkRes.out.body);
    assert.equal(rkPayload.period, "today");
    assert.equal(rkPayload.leaderboard.find((x) => x.id === stu2.id).nickname, "甲同学");
    assert.equal(rkPayload.adminSummary, undefined);

    // 管理员屏蔽/恢复上榜 & 排行榜班级概览
    assert.equal(setUserRankingExcluded(tmpDir, stu2.id, true).excludeFromRanking, true);
    assert.equal(buildPublicLeaderboard(tmpDir, "", { revealAll: true }).some((x) => x.id === stu2.id), false);
    const clsSum = getClassRankingSummary(tmpDir);
    assert.equal(clsSum.totalUsers, 2);
    assert.equal(clsSum.excludedUsers.length, 1);
    assert.equal(setUserRankingExcluded(tmpDir, stu2.id, false).excludeFromRanking, false);
    assert.equal(buildPublicLeaderboard(tmpDir, "", { revealAll: true }).some((x) => x.id === stu2.id), true);

    // 学习进度导入保留分场景有效学时 + 跨库批量删除/单库重置/每日统计重置
    const exported = exportUserProgressBundle(userStore, user);
    userStore.adminClearUserProgress(user.id);
    importUserProgressBundle(tmpDir, userStore, user, exported);
    const restoredDetail = getStatsDetail(tmpDir, userStore, user.id);
    assert.equal(restoredDetail.timeSummary.today.practiceSeconds, 420);
    assert.equal(restoredDetail.timeSummary.today.reciteSeconds, 60);
    assert.equal(restoredDetail.timeSummary.today.examSeconds, 90);
    assert.equal(restoredDetail.timeSummary.today.searchSeconds, 45);

    const batchOut = batchMutateLearningItems(tmpDir, userStore, user.id, {
      tab: "wrong",
      items: [{ bankId: pubBank.id, questionId: q3.id }]
    });
    assert.equal(batchOut.ok, true);
    assert.equal(batchOut.removed, 1);

    const bankReset = resetUserBankProgress(tmpDir, user.id, pubBank.id, { keepNotes: true, keepFavorites: true, resetStudyTime: false });
    assert.equal(bankReset.ok, true);
    assert.deepEqual(bankReset.bankData.wrongIds, []);
    assert.equal(bankReset.bankData.notes[q3.id], "注意区分白盒和黑盒");
    assert.equal(bankReset.bankData.favoriteIds.length, 1);
    assert.equal(bankReset.bankData.studySeconds, 480);

    assert.equal(detailUser.allowUserClearStats, false);
    const denyClearRes = mockRes();
    await handleStatsDetailRoutes({ method: "DELETE", headers: { cookie } }, denyClearRes, new URL("http://localhost/api/user/daily-stats?scope=today"), {
      dataDir: tmpDir, userStore, readBody: async () => ({}), sendJson, requireAdmin: () => false
    });
    assert.equal(denyClearRes.out.status, 403);

    saveSiteConfig(tmpDir, { allowUserClearStats: true });
    assert.equal(getStatsDetail(tmpDir, userStore, user.id).allowUserClearStats, true);
    const allowClearRes = mockRes();
    await handleStatsDetailRoutes({ method: "DELETE", headers: { cookie } }, allowClearRes, new URL("http://localhost/api/user/daily-stats?scope=today"), {
      dataDir: tmpDir, userStore, readBody: async () => ({}), sendJson, requireAdmin: () => false
    });
    assert.equal(allowClearRes.out.status, 200);

    resetUserDailyStats(tmpDir, user.id, { scope: "today" });
    assert.equal(getStatsDetail(tmpDir, userStore, user.id).timeSummary.today.seconds, 0);

    // 前端图表纯模板渲染检查
    assert.equal(formatDuration(3600), "1 小时");
    assert.equal(renderDailyGoalBarHtml(savedGoal.dailyGoal, detailUser.timeSummary.today).includes("stats-reset-daily"), false);
    assert.ok(renderDailyGoalBarHtml(savedGoal.dailyGoal, detailUser.timeSummary.today, { canClearStats: true }).includes("stats-reset-daily"));
    assert.ok(renderHeatmapCardHtml(detailUser.heatmapDays).includes("180 天"));
    assert.ok(renderDualTrendSvgHtml(detailUser.heatmapDays.slice(-14), 14, 13).includes("<svg"));
    assert.ok(renderBankMasteryTabHtml(detailUser.bankMastery, new Set([pubBank.id])).includes("第3章 数据流图"));
    assert.ok(renderTypeMasteryHtml(detailUser.typeMastery).includes("单选题"));
    assert.ok(renderExamTrendTabHtml(detailUser.examTrend, user).includes("阶段测试一"));
    const rkHtml = renderRankingTableHtml({ rows: boardAsUser1, user, revealNames: false, sortBy: "seconds", canManage: true });
    assert.ok(rkHtml.includes("甲同学") && rkHtml.includes("测试同学") && rkHtml.includes("屏蔽上榜"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("先上报学时后首次刷题及历史残缺云端进度均不触发 records 缺失崩溃", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-study-init-"));
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const { bank } = store.createBank({ name: "考后首刷题库" });
    const { user } = userStore.register({ username: "fresh_exam_stu", password: "password123", nickname: "考后新学员" });

    // 仅先通过考试/学时心跳写入 user_progress（从未刷题保存 records）
    const st = recordStudyTime(tmpDir, userStore, user.id, { mode: "exam", bankId: bank.id, seconds: 45 });
    assert.equal(st.ok, true);
    const prog = userStore.loadProgress(user.id);
    assert.deepEqual(prog.banks[bank.id].records, {});
    assert.deepEqual(prog.banks[bank.id].wrongIds, []);

    // 模拟历史库中残留的残缺进度对象（无 records 等字段）
    setCloudSession(user, { banks: { [bank.id]: { studySeconds: 45, lastStudiedAt: "2026-12-07T12:00:00+08:00" } } });
    const state = getBankPracticeState(bank.id);
    assert.deepEqual(state.records, {});
    assert.deepEqual(state.wrongIds, []);
    assert.deepEqual(state.favoriteIds, []);
    assert.deepEqual(state.notes, {});

    const barProg = calcPracticeBarProgress([{ id: "q1" }, { id: "q2" }], 0, state.records);
    assert.deepEqual(barProg, { current: 0, total: 2, ok: 0, bad: 0 });
    assert.deepEqual(calcPracticeBarProgress([{ id: "q1" }], 0, undefined), { current: 0, total: 1, ok: 0, bad: 0 });
  } finally {
    setCloudSession(null, null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
