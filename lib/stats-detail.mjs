import { getUserFromRequest, isAdminRequest } from "./auth.mjs";
import { getDb, withTx } from "./db.mjs";
import { sanitizeId } from "./fs-utils.mjs";
import { getUserLearningSettings, handleLearningCrudRoutes } from "./learning-crud.mjs";
import { expandOrgSubtreeSet, getActorContext } from "./org-auth.mjs";
import { buildOrgPathInfo, listOrgsTree, loadOrgGraph } from "./org-store.mjs";
import { formatShanghaiDate, formatShanghaiIso, shanghaiNowIso, shanghaiRecentDates } from "./shanghai-time.mjs";
import { getSiteConfig } from "./site-store.mjs";
import { getPublicCollectorBadge } from "./user-eggs.mjs";

const MODE_COL = {
  practice: "practice_seconds",
  recite: "recite_seconds",
  exam: "exam_seconds",
  search: "search_seconds"
};

const TYPE_ORDER = ["0", "1", "5", "3", "2", "4", "6", "7", "8", "9"];
const TYPE_NAMES = {
  "0": "单选题", "1": "多选题", "2": "填空题", "3": "判断题", "4": "简答题",
  "5": "不定项选择", "6": "编程实操题", "7": "排序题", "8": "配对题", "9": "交互实验题"
};
const RANK_STEMS = "甲乙丙丁戊己庚辛壬癸";
const RANK_BRANCHES = "子丑寅卯辰巳午未申酉戌亥";
const anonRankName = (i) => (i < 10 ? `${RANK_STEMS[i]}同学` : (i < 22 ? `${RANK_BRANCHES[i - 10]}同学` : `${i + 1}号同学`));

const parseDayUtcMs = (ymd) => {
  const m = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
};

const isDayActive = (st) => Number(st?.answered || 0) > 0 || Number(st?.seconds || 0) >= 30;

const computeStreaks = (dailyStats) => {
  const recent = shanghaiRecentDates(2);
  const today = recent[1];
  const yesterday = recent[0];
  const activeDates = Object.entries(dailyStats)
    .filter(([, st]) => isDayActive(st))
    .map(([d]) => d)
    .sort();
  if (!activeDates.length) return { currentStreakDays: 0, bestStreakDays: 0 };

  let best = 1;
  let run = 1;
  for (let i = 1; i < activeDates.length; i += 1) {
    const diff = parseDayUtcMs(activeDates[i]) - parseDayUtcMs(activeDates[i - 1]);
    run = diff === 86_400_000 ? run + 1 : 1;
    if (run > best) best = run;
  }

  let cur = 0;
  let probe = isDayActive(dailyStats[today]) ? today : (isDayActive(dailyStats[yesterday]) ? yesterday : "");
  while (probe && isDayActive(dailyStats[probe])) {
    cur += 1;
    probe = formatShanghaiDate(new Date(parseDayUtcMs(probe) - 86_400_000));
  }
  return { currentStreakDays: cur, bestStreakDays: best };
};

const sumRange = (rows) => rows.reduce((acc, r) => ({
  answered: acc.answered + Number(r.answered || 0),
  correct: acc.correct + Number(r.correct || 0),
  seconds: acc.seconds + Number(r.seconds || 0),
  practiceSeconds: acc.practiceSeconds + Number(r.practiceSeconds || 0),
  reciteSeconds: acc.reciteSeconds + Number(r.reciteSeconds || 0),
  examSeconds: acc.examSeconds + Number(r.examSeconds || 0),
  searchSeconds: acc.searchSeconds + Number(r.searchSeconds || 0),
  sessions: acc.sessions + Number(r.sessions || 0)
}), {
  answered: 0, correct: 0, seconds: 0,
  practiceSeconds: 0, reciteSeconds: 0, examSeconds: 0, searchSeconds: 0, sessions: 0
});

/** 记录用户分场景有效学习时长与题库投入时间 */
export const recordStudyTime = (dataDir, userStore, userId, payload = {}) => {
  if (!userId || !userStore.getUserById(userId)) return { error: "未登录用户" };
  const sec = Math.min(300, Math.max(0, Math.trunc(Number(payload.seconds) || 0)));
  const sessInc = payload.newSession ? 1 : 0;
  if (sec === 0 && sessInc === 0) return { ok: true, seconds: 0 };

  const db = getDb(dataDir);
  const modeCol = MODE_COL[payload.mode] || "practice_seconds";
  const nowDate = new Date();
  const today = formatShanghaiDate(nowDate);
  const now = formatShanghaiIso(nowDate);
  const rawBankId = String(payload.bankId || "").trim();
  const safeBankId = rawBankId ? sanitizeId(rawBankId) : "";

  withTx(db, () => {
    const curDay = db.prepare("SELECT seconds FROM user_daily_stats WHERE user_id = ? AND stat_date = ?").get(userId, today);
    const remainDay = Math.max(0, 86400 - Number(curDay?.seconds || 0));
    const cappedSec = Math.min(sec, remainDay);
    db.prepare(`
      INSERT INTO user_daily_stats (user_id, stat_date, answered, correct, seconds, ${modeCol}, active_sessions)
      VALUES (?, ?, 0, 0, ?, ?, ?)
      ON CONFLICT(user_id, stat_date) DO UPDATE SET
        seconds = seconds + excluded.seconds,
        ${modeCol} = ${modeCol} + excluded.${modeCol},
        active_sessions = active_sessions + excluded.active_sessions
    `).run(userId, today, cappedSec, cappedSec, sessInc);

    if (safeBankId && cappedSec > 0 && db.prepare("SELECT 1 FROM banks WHERE id = ?").get(safeBankId)) {
      db.prepare(`
        INSERT INTO user_progress (user_id, bank_id, data_json, study_seconds, last_studied_at, updated_at)
        VALUES (?, ?, '{}', ?, ?, ?)
        ON CONFLICT(user_id, bank_id) DO UPDATE SET
          study_seconds = study_seconds + excluded.study_seconds,
          last_studied_at = excluded.last_studied_at,
          updated_at = excluded.updated_at
      `).run(userId, safeBankId, cappedSec, now, now);
    }
  });
  return { ok: true, seconds: sec };
};

const loadBankRows = (db) => db.prepare(`
  SELECT b.id, b.name, b.password, b.folder, b.subject_id,
         COALESCE(NULLIF(s.name, ''), NULLIF(b.folder, ''), '未分组') AS subject_name
  FROM banks b
  LEFT JOIN subjects s ON s.id = b.subject_id
  ORDER BY s.sort_order ASC, b.created_at ASC
`).all();

const parseJsonArr = (raw) => {
  try { const a = JSON.parse(raw || "[]"); return Array.isArray(a) ? a : []; } catch { return []; }
};

/** 跨题库汇总登录用户的错题本、收藏夹与笔记条目（仅按需批量查询涉及的题目） */
export const getUserLearningItems = (dataDir, userStore, userId) => {
  const db = getDb(dataDir);
  const prog = userStore.loadProgress(userId);
  const bankRows = loadBankRows(db);
  const bankMap = new Map(bankRows.map((b) => [b.id, b]));
  const neededQids = new Set();
  for (const bState of Object.values(prog.banks || {})) {
    for (const qid of Array.isArray(bState.wrongIds) ? bState.wrongIds : []) neededQids.add(String(qid));
    for (const qid of Array.isArray(bState.favoriteIds) ? bState.favoriteIds : []) neededQids.add(String(qid));
    for (const [qid, txt] of Object.entries(bState.notes || {})) {
      if (String(txt || "").trim()) neededQids.add(String(qid));
    }
  }
  const qMapByBank = new Map();
  const qidArr = [...neededQids];
  for (let i = 0; i < qidArr.length; i += 400) {
    const chunk = qidArr.slice(i, i + 400);
    const placeholders = chunk.map(() => "?").join(",");
    for (const q of db.prepare(`SELECT id, bank_id, title, type, chapter, options_json, answers_json, analysis, images_json, answer_images_json FROM questions WHERE id IN (${placeholders})`).all(...chunk)) {
      if (!qMapByBank.has(q.bank_id)) qMapByBank.set(q.bank_id, new Map());
      qMapByBank.get(q.bank_id).set(q.id, q);
    }
  }

  const wrongItems = [];
  const favoriteItems = [];
  const noteItems = [];
  const banksMeta = [];

  for (const [bankId, bState] of Object.entries(prog.banks || {})) {
    const bank = bankMap.get(bankId);
    const qMap = qMapByBank.get(bankId);
    if (!bank || !qMap) continue;
    const locked = Boolean(bank.password);
    const wrongIds = Array.isArray(bState.wrongIds) ? bState.wrongIds : [];
    const favIds = Array.isArray(bState.favoriteIds) ? bState.favoriteIds : [];
    const streaks = bState.wrongStreaks || {};
    const notes = bState.notes || {};
    const noteEntries = Object.entries(notes).filter(([, txt]) => String(txt || "").trim());
    if (wrongIds.length || favIds.length || noteEntries.length) {
      banksMeta.push({ id: bank.id, name: bank.name, subjectName: bank.subject_name });
    }
    const buildBase = (qid) => {
      const q = qMap.get(qid);
      if (!q) return null;
      return {
        questionId: q.id, bankId: bank.id, bankName: bank.name, subjectName: bank.subject_name,
        type: q.type, chapter: q.chapter || "", locked,
        title: locked ? "（加密题库题目，进入题库验证密码后查看）" : q.title,
        ...(locked ? {} : {
          options: parseJsonArr(q.options_json),
          answers: parseJsonArr(q.answers_json),
          analysis: String(q.analysis || ""),
          images: parseJsonArr(q.images_json),
          answerImages: parseJsonArr(q.answer_images_json)
        })
      };
    };
    for (const qid of wrongIds) {
      const base = buildBase(qid);
      if (base) wrongItems.push({ ...base, streak: Number(streaks[qid] || 0) });
    }
    for (const qid of favIds) {
      const base = buildBase(qid);
      if (base) favoriteItems.push(base);
    }
    for (const [qid, text] of noteEntries) {
      const base = buildBase(qid);
      if (base) noteItems.push({ ...base, note: String(text || "").trim() });
    }
  }
  return {
    wrongItems, favoriteItems, noteItems, banksMeta,
    counts: { wrong: wrongItems.length, favorite: favoriteItems.length, notes: noteItems.length }
  };
};

const buildBankAndTypeStats = (db, progBanks) => {
  const bankRows = loadBankRows(db);
  const qRows = db.prepare("SELECT id, bank_id, type, chapter FROM questions").all();
  const qByBank = new Map();
  for (const q of qRows) {
    if (!qByBank.has(q.bank_id)) qByBank.set(q.bank_id, []);
    qByBank.get(q.bank_id).push(q);
  }
  const typeAgg = Object.fromEntries(TYPE_ORDER.map((t) => [t, { type: t, label: TYPE_NAMES[t], total: 0, done: 0, correct: 0, wrongCount: 0 }]));
  const bankMastery = [];

  for (const b of bankRows) {
    const bState = progBanks[b.id];
    if (b.password && !bState) continue;
    const qs = qByBank.get(b.id) || [];
    const validQids = new Set(qs.map((q) => String(q.id)));
    const records = bState?.records || {};
    const wrongSet = new Set((bState?.wrongIds || []).filter((id) => validQids.has(String(id))));
    const masteredSet = new Set((bState?.masteredIds || []).filter((id) => validQids.has(String(id))));
    const notesCount = Object.entries(bState?.notes || {}).filter(([id, v]) => validQids.has(String(id)) && String(v || "").trim()).length;
    const chapMap = new Map();
    let done = 0;
    let correct = 0;

    for (const q of qs) {
      const rec = records[q.id];
      const ch = String(q.chapter || "").trim() || "未分章节";
      const curCh = chapMap.get(ch) || { chapter: ch, total: 0, done: 0, correct: 0, wrongCount: 0 };
      curCh.total += 1;
      const tStat = typeAgg[q.type];
      if (tStat) tStat.total += 1;
      if (rec) {
        done += 1;
        curCh.done += 1;
        if (rec.correct) { correct += 1; curCh.correct += 1; }
        if (tStat) { tStat.done += 1; if (rec.correct) tStat.correct += 1; }
      }
      if (wrongSet.has(q.id)) {
        curCh.wrongCount += 1;
        if (tStat) tStat.wrongCount += 1;
      }
      chapMap.set(ch, curCh);
    }

    const chapters = [...chapMap.values()].map((c) => ({
      ...c,
      accuracy: c.done ? Math.round((c.correct / c.done) * 100) : null
    }));
    const practicedChs = chapters.filter((c) => c.done > 0);
    const weakestChapter = practicedChs.length
      ? practicedChs.reduce((min, c) => ((c.accuracy ?? 101) < (min.accuracy ?? 101) ? c : min), practicedChs[0])
      : null;

    bankMastery.push({
      bankId: b.id, bankName: b.name, subjectName: b.subject_name, locked: Boolean(b.password),
      total: qs.length, done, correct,
      accuracy: done ? Math.round((correct / done) * 100) : 0,
      coverage: qs.length ? Math.round((done / qs.length) * 100) : 0,
      masteredCount: masteredSet.size, wrongCount: wrongSet.size, notesCount,
      studySeconds: Number(bState?.studySeconds || 0),
      lastStudiedAt: String(bState?.lastStudiedAt || ""),
      weakestChapter, chapters
    });
  }

  const typeMastery = TYPE_ORDER
    .map((t) => typeAgg[t])
    .filter((t) => t.total > 0 || t.done > 0)
    .map((t) => ({ ...t, accuracy: t.done ? Math.round((t.correct / t.done) * 100) : 0, coverage: t.total ? Math.round((t.done / t.total) * 100) : 0 }));
  return { bankMastery, typeMastery };
};

export const getClassRankingSummary = (dbOrDir, scopeOrgIds = null) => {
  const db = typeof dbOrDir === "string" ? getDb(dbOrDir) : dbOrDir;
  const ids = Array.isArray(scopeOrgIds) ? scopeOrgIds.filter(Boolean) : null;
  const scopeWhere = ids ? (ids.length ? `AND org_id IN (${ids.map(() => "?").join(",")})` : "AND 1=0") : "";
  const uScopeWhere = ids ? (ids.length ? `AND u.org_id IN (${ids.map(() => "?").join(",")})` : "AND 1=0") : "";
  const scopeParams = ids?.length ? ids : [];
  const totalUsers = db.prepare(`SELECT COUNT(*) AS cnt FROM users WHERE COALESCE(disabled, 0) = 0 ${scopeWhere}`).get(...scopeParams).cnt;
  const start7 = shanghaiRecentDates(7)[0];
  const activeWeek = db.prepare(`SELECT COUNT(DISTINCT s.user_id) AS cnt FROM user_daily_stats s JOIN users u ON u.id = s.user_id WHERE s.stat_date >= ? AND (s.answered > 0 OR s.seconds >= 30) AND COALESCE(u.disabled, 0) = 0 ${uScopeWhere}`).get(start7, ...scopeParams).cnt;
  const agg = db.prepare(`SELECT COALESCE(SUM(s.answered), 0) AS ans, COALESCE(SUM(s.seconds), 0) AS sec FROM user_daily_stats s JOIN users u ON u.id = s.user_id WHERE COALESCE(u.disabled, 0) = 0 ${uScopeWhere}`).get(...scopeParams);
  const excludedUsers = db.prepare(`SELECT id, nickname, username FROM users WHERE COALESCE(disabled, 0) = 0 AND COALESCE(exclude_from_ranking, 0) = 1 ${scopeWhere}`)
    .all(...scopeParams).map((r) => ({ id: r.id, nickname: r.nickname || r.username }));
  const groups = db.prepare(`SELECT DISTINCT group_name FROM users WHERE COALESCE(disabled, 0) = 0 AND group_name != '' ${scopeWhere} ORDER BY group_name ASC`).all(...scopeParams).map((r) => r.group_name);
  return { totalUsers, activeWeek, totalAnswered: Number(agg.ans || 0), totalSeconds: Number(agg.sec || 0), excludedUsers, groups };
};

/** 聚合个人多维学情详情（时长、热力图、科目/章节、题型、考试走势与每日目标） */
export const getStatsDetail = (dataDir, userStore, userId = "") => {
  const db = getDb(dataDir);
  const prog = userId ? userStore.loadProgress(userId) : { banks: {}, dailyStats: {} };
  const heatmapDates = shanghaiRecentDates(180);
  const emptyDay = { answered: 0, correct: 0, seconds: 0, practiceSeconds: 0, reciteSeconds: 0, examSeconds: 0, searchSeconds: 0, sessions: 0 };
  const heatmapDays = heatmapDates.map((date) => ({ date, ...emptyDay, ...(prog.dailyStats[date] || {}) }));
  const allRows = Object.values(prog.dailyStats || {});
  const allTime = sumRange(allRows);
  const month = sumRange(heatmapDays.slice(-30));
  const week = sumRange(heatmapDays.slice(-7));
  const today = sumRange(heatmapDays.slice(-1));
  const { currentStreakDays, bestStreakDays } = computeStreaks(prog.dailyStats || {});
  const studySecForAvg = allTime.practiceSeconds + allTime.examSeconds || allTime.seconds;

  const timeSummary = {
    today, week, month, allTime,
    currentStreakDays, bestStreakDays,
    activeDays30: heatmapDays.slice(-30).filter((d) => isDayActive(d)).length,
    avgSecPerQuestion: allTime.answered ? Math.round(studySecForAvg / allTime.answered) : 0,
    avgSessionSeconds: allTime.sessions ? Math.round(allTime.seconds / allTime.sessions) : 0
  };

  const { bankMastery, typeMastery } = buildBankAndTypeStats(db, prog.banks || {});
  const examRows = userId ? db.prepare(`
    SELECT s.id AS submission_id, s.exam_id, e.title, s.score, e.total_score, e.pass_score,
           s.passed, s.correct_count, s.total_count, s.used_seconds, s.tab_switches, s.manual_graded, s.submitted_at
    FROM exam_submissions s
    JOIN exams e ON e.id = s.exam_id
    WHERE s.user_id = ?
    ORDER BY s.submitted_at ASC
  `).all(userId) : [];

  const examTrend = examRows.map((r) => ({
    submissionId: r.submission_id, examId: r.exam_id, title: r.title,
    score: Number(r.score || 0), totalScore: Number(r.total_score || 100), passScore: Number(r.pass_score || 60),
    passed: Boolean(r.passed), correctCount: Number(r.correct_count || 0), totalCount: Number(r.total_count || 0),
    usedSeconds: Number(r.used_seconds || 0), tabSwitches: Number(r.tab_switches || 0),
    manualGraded: Boolean(r.manual_graded), submittedAt: r.submitted_at,
    accuracy: r.total_count ? Math.round((Number(r.correct_count || 0) / Number(r.total_count || 1)) * 100) : 0
  }));

  const { dailyGoal } = getUserLearningSettings(dataDir, userId);
  return {
    heatmapDays, timeSummary, bankMastery, typeMastery, examTrend, dailyGoal,
    allowUserClearStats: Boolean(getSiteConfig(dataDir).allowUserClearStats)
  };
};

/** 汇总公开多维学习排行榜（支持总榜/近7天/今日与四级组织/班级筛选，仅反序列化上榜用户进度） */
export const buildPublicLeaderboard = (dataDir, userId = "", { revealAll = false, revealOrgSet = null, limit = 200, period = "all", groupName = "", orgId = "" } = {}) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const today = formatShanghaiDate(new Date());
  const startDate = period === "today" ? today : (period === "week" ? shanghaiRecentDates(7)[0] : "");
  const cleanGroup = String(groupName || "").trim();
  const cleanOrg = String(orgId || "").trim();
  const orgSubtree = cleanOrg ? [...expandOrgSubtreeSet(dataDir, [cleanOrg])] : [];
  const joinCond = startDate ? "AND s.stat_date >= ?" : "";
  const orgCond = cleanOrg ? (orgSubtree.length ? `AND u.org_id IN (${orgSubtree.map(() => "?").join(",")})` : "AND 1=0") : "";
  const groupCond = !cleanOrg && cleanGroup ? "AND u.group_name = ?" : "";
  const joinParams = [today, today, ...(startDate ? [startDate] : []), ...orgSubtree, ...(!cleanOrg && cleanGroup ? [cleanGroup] : []), Number(limit)];
  const rows = db.prepare(`
    SELECT u.id, u.nickname, u.username, u.role, u.group_name, u.org_id, u.hide_leaderboard, u.avatar, u.eggs_json, u.created_at,
           COALESCE(SUM(s.answered), 0) AS total_answered,
           COALESCE(SUM(s.correct), 0) AS total_correct,
           COALESCE(SUM(s.seconds), 0) AS total_seconds,
           COALESCE(SUM(s.practice_seconds), 0) AS practice_seconds,
           COALESCE(SUM(s.recite_seconds), 0) AS recite_seconds,
           COALESCE(SUM(s.exam_seconds), 0) AS exam_seconds,
           COALESCE(SUM(s.search_seconds), 0) AS search_seconds,
           COALESCE(SUM(s.active_sessions), 0) AS sessions,
           COUNT(DISTINCT CASE WHEN s.answered > 0 OR s.seconds >= 30 THEN s.stat_date END) AS active_days,
           COALESCE(SUM(CASE WHEN s.stat_date = ? THEN s.answered ELSE 0 END), 0) AS today_answered,
           COALESCE(SUM(CASE WHEN s.stat_date = ? THEN s.seconds ELSE 0 END), 0) AS today_seconds,
           MAX(CASE WHEN s.answered > 0 OR s.seconds >= 30 THEN s.stat_date ELSE '' END) AS last_active_date
    FROM users u
    LEFT JOIN user_daily_stats s ON s.user_id = u.id ${joinCond}
    WHERE COALESCE(u.disabled, 0) = 0 AND COALESCE(u.exclude_from_ranking, 0) = 0 ${orgCond} ${groupCond}
    GROUP BY u.id
    ORDER BY total_answered DESC, total_seconds DESC, u.created_at ASC
    LIMIT ?
  `).all(...joinParams);

  const progAgg = new Map();
  const topIds = rows.map((r) => r.id);
  if (topIds.length) {
    const ph = topIds.map(() => "?").join(",");
    for (const r of db.prepare(`SELECT user_id, COALESCE(SUM(mastered_count), 0) AS mc, COALESCE(SUM(notes_count), 0) AS nc FROM user_progress WHERE user_id IN (${ph}) GROUP BY user_id`).all(...topIds)) {
      progAgg.set(r.user_id, { masteredCount: Number(r.mc || 0), notesCount: Number(r.nc || 0) });
    }
  }

  const examWhere = startDate ? "WHERE user_id != '' AND substr(submitted_at, 1, 10) >= ?" : "WHERE user_id != ''";
  const examRows = db.prepare(`
    SELECT user_id, COUNT(*) AS exam_count, ROUND(AVG(score), 1) AS avg_score, MAX(score) AS best_score
    FROM exam_submissions ${examWhere} GROUP BY user_id
  `).all(...(startDate ? [startDate] : []));
  const examAgg = new Map();
  for (const r of examRows) {
    examAgg.set(r.user_id, {
      examCount: Number(r.exam_count || 0),
      avgExamScore: Number(r.avg_score || 0),
      bestExamScore: Number(r.best_score || 0)
    });
  }

  const orgMgrIds = revealOrgSet ? new Set(db.prepare("SELECT DISTINCT user_id FROM org_managers").all().map((x) => String(x.user_id))) : null;
  let anonIdx = 0;
  return rows.map((r) => {
    const totalAnswered = Number(r.total_answered || 0);
    const totalCorrect = Number(r.total_correct || 0);
    const hideLeaderboard = Boolean(r.hide_leaderboard);
    const canRevealRow = revealAll || Boolean(revealOrgSet && r.org_id && revealOrgSet.has(r.org_id));
    const masked = hideLeaderboard && !canRevealRow && String(r.id) !== String(userId || "");
    const p = progAgg.get(r.id) || { masteredCount: 0, notesCount: 0 };
    const ex = examAgg.get(r.id) || { examCount: 0, avgExamScore: 0, bestExamScore: 0 };
    const oInfo = buildOrgPathInfo(graph, r.org_id);
    return {
      id: r.id,
      nickname: masked ? anonRankName(anonIdx++) : (r.nickname || r.username),
      ...(masked ? {} : { username: r.username }),
      avatar: masked ? "" : String(r.avatar || ""),
      collectorBadge: masked ? null : getPublicCollectorBadge(r.eggs_json),
      groupName: masked ? "" : (oInfo ? oInfo.name : String(r.group_name || "")),
      orgId: masked ? "" : String(r.org_id || ""),
      orgPath: masked ? "" : (oInfo?.pathLabel || ""),
      ...(canRevealRow ? { hideLeaderboard } : {}),
      ...(revealOrgSet ? { canManageRow: Boolean(canRevealRow && r.role !== "admin" && String(r.id) !== String(userId || "") && !orgMgrIds?.has(String(r.id))) } : (revealAll ? { canManageRow: true } : {})),
      totalAnswered,
      totalCorrect,
      rate: totalAnswered ? Math.round((totalCorrect / totalAnswered) * 100) : 0,
      totalSeconds: Number(r.total_seconds || 0),
      practiceSeconds: Number(r.practice_seconds || 0),
      reciteSeconds: Number(r.recite_seconds || 0),
      examSeconds: Number(r.exam_seconds || 0),
      searchSeconds: Number(r.search_seconds || 0),
      sessions: Number(r.sessions || 0),
      activeDays: Number(r.active_days || 0),
      todayAnswered: Number(r.today_answered || 0),
      todaySeconds: Number(r.today_seconds || 0),
      lastActiveDate: String(r.last_active_date || ""),
      masteredCount: p.masteredCount,
      notesCount: p.notesCount,
      examCount: ex.examCount,
      avgExamScore: ex.avgExamScore,
      bestExamScore: ex.bestExamScore
    };
  });
};

/** 挂载多维学习统计、学习时长、学情 CRUD 与排行榜路由 */
export const handleStatsDetailRoutes = async (req, res, url, ctx) => {
  if (await handleLearningCrudRoutes(req, res, url, ctx)) return true;
  const { method, pathname } = { method: req.method || "GET", pathname: url.pathname };
  const { dataDir, userStore, readBody, sendJson } = ctx;

  if (method === "POST" && pathname === "/api/user/study-time") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "未登录用户" }), true;
    const body = await readBody(req);
    const out = recordStudyTime(dataDir, userStore, user.id, body);
    if (out.error) return sendJson(res, 401, { code: 401, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "GET" && pathname === "/api/user/learning-items") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    return sendJson(res, 200, { code: 200, ...getUserLearningItems(dataDir, userStore, user.id) }), true;
  }
  if (method === "GET" && pathname === "/api/stats/detail") {
    if (ctx.requireGuestAllowed && !ctx.requireGuestAllowed(req, res)) return true;
    const user = getUserFromRequest(req, userStore);
    return sendJson(res, 200, { code: 200, ...getStatsDetail(dataDir, userStore, user?.id || "") }), true;
  }
  if (method === "GET" && pathname === "/api/ranking") {
    if (ctx.requireGuestAllowed && !ctx.requireGuestAllowed(req, res)) return true;
    const actor = getActorContext(req, userStore, dataDir);
    const rawPeriod = url.searchParams.get("period") || "all";
    const period = ["all", "week", "today"].includes(rawPeriod) ? rawPeriod : "all";
    const groupName = url.searchParams.get("group") || "";
    const orgId = url.searchParams.get("orgId") || "";
    const db = getDb(dataDir);
    const groups = db.prepare("SELECT DISTINCT group_name FROM users WHERE COALESCE(disabled, 0) = 0 AND group_name != '' ORDER BY group_name ASC").all().map((r) => r.group_name);
    const orgs = listOrgsTree(dataDir);
    return sendJson(res, 200, {
      code: 200, period, groupName, orgId, groups, orgs,
      leaderboard: buildPublicLeaderboard(dataDir, actor.user?.id || "", {
        revealAll: actor.isSuperAdmin,
        revealOrgSet: actor.isOrgManager ? actor.manageableSet : null,
        period, groupName, orgId
      }),
      ...(actor.canAccessAdmin ? { adminSummary: getClassRankingSummary(db, actor.isSuperAdmin ? null : actor.scope.manageableOrgIds) } : {})
    }), true;
  }
  return false;
};
