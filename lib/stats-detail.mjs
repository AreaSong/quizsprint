import { getUserFromRequest, isAdminRequest } from "./auth.mjs";
import { getDb, withTx } from "./db.mjs";
import { sanitizeId } from "./fs-utils.mjs";
import { formatShanghaiDate, shanghaiNowIso, shanghaiRecentDates } from "./shanghai-time.mjs";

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
    const prevMs = parseDayUtcMs(probe) - 86_400_000;
    probe = new Date(prevMs).toISOString().slice(0, 10);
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
  const now = shanghaiNowIso(nowDate);
  const rawBankId = String(payload.bankId || "").trim();
  const safeBankId = rawBankId ? sanitizeId(rawBankId) : "";

  withTx(db, () => {
    db.prepare(`
      INSERT INTO user_daily_stats (user_id, stat_date, answered, correct, seconds, ${modeCol}, active_sessions)
      VALUES (?, ?, 0, 0, ?, ?, ?)
      ON CONFLICT(user_id, stat_date) DO UPDATE SET
        seconds = seconds + excluded.seconds,
        ${modeCol} = ${modeCol} + excluded.${modeCol},
        active_sessions = active_sessions + excluded.active_sessions
    `).run(userId, today, sec, sec, sessInc);

    if (safeBankId && sec > 0 && db.prepare("SELECT 1 FROM banks WHERE id = ?").get(safeBankId)) {
      const row = db.prepare("SELECT data_json FROM user_progress WHERE user_id = ? AND bank_id = ?").get(userId, safeBankId);
      let data = {};
      try { data = row ? JSON.parse(row.data_json || "{}") : {}; } catch { data = {}; }
      data.studySeconds = Number(data.studySeconds || 0) + sec;
      data.lastStudiedAt = now;
      db.prepare(`
        INSERT INTO user_progress (user_id, bank_id, data_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, bank_id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at
      `).run(userId, safeBankId, JSON.stringify(data), now);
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

/** 跨题库汇总登录用户的错题本、收藏夹与笔记条目 */
export const getUserLearningItems = (dataDir, userStore, userId) => {
  const db = getDb(dataDir);
  const prog = userStore.loadProgress(userId);
  const bankRows = loadBankRows(db);
  const bankMap = new Map(bankRows.map((b) => [b.id, b]));
  const qMapByBank = new Map();
  for (const q of db.prepare("SELECT id, bank_id, title, type, chapter FROM questions").all()) {
    if (!qMapByBank.has(q.bank_id)) qMapByBank.set(q.bank_id, new Map());
    qMapByBank.get(q.bank_id).set(q.id, q);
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
        title: locked ? "（加密题库题目，进入题库验证密码后查看）" : q.title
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
    const records = bState?.records || {};
    const wrongSet = new Set(bState?.wrongIds || []);
    const masteredSet = new Set(bState?.masteredIds || []);
    const notesCount = Object.values(bState?.notes || {}).filter((v) => String(v || "").trim()).length;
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

const buildClassOverview = (db) => {
  const totalUsers = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE disabled = 0").get().cnt;
  const dates14 = shanghaiRecentDates(14);
  const dates30 = shanghaiRecentDates(30);
  const start7 = shanghaiRecentDates(7)[0];
  const start30 = dates30[0];
  const activeUsers7d = db.prepare("SELECT COUNT(DISTINCT user_id) AS cnt FROM user_daily_stats WHERE stat_date >= ? AND (answered > 0 OR seconds >= 30)").get(start7).cnt;
  const activeUsers30d = db.prepare("SELECT COUNT(DISTINCT user_id) AS cnt FROM user_daily_stats WHERE stat_date >= ? AND (answered > 0 OR seconds >= 30)").get(start30).cnt;
  const agg30 = db.prepare("SELECT COALESCE(SUM(answered), 0) AS ans, COALESCE(SUM(seconds), 0) AS sec FROM user_daily_stats WHERE stat_date >= ?").get(start30);
  const dailyRows = db.prepare(`
    SELECT stat_date, COALESCE(SUM(answered), 0) AS answered, COALESCE(SUM(correct), 0) AS correct,
           COALESCE(SUM(seconds), 0) AS seconds, COUNT(DISTINCT CASE WHEN answered > 0 OR seconds >= 30 THEN user_id END) AS active_users
    FROM user_daily_stats WHERE stat_date >= ? GROUP BY stat_date
  `).all(dates14[0]);
  const rowMap = new Map(dailyRows.map((r) => [r.stat_date, r]));
  const dailyClassTrend = dates14.map((date) => {
    const r = rowMap.get(date);
    return { date, answered: Number(r?.answered || 0), correct: Number(r?.correct || 0), seconds: Number(r?.seconds || 0), activeUsers: Number(r?.active_users || 0) };
  });

  const bankRows = loadBankRows(db).filter((b) => !b.password);
  const qCounts = new Map(db.prepare("SELECT bank_id, COUNT(*) AS cnt FROM questions GROUP BY bank_id").all().map((r) => [r.bank_id, Number(r.cnt || 0)]));
  const progByBank = new Map();
  for (const r of db.prepare("SELECT bank_id, data_json FROM user_progress").all()) {
    let d = {};
    try { d = JSON.parse(r.data_json || "{}"); } catch { continue; }
    const recs = Object.values(d.records || {});
    if (!recs.length && !d.studySeconds) continue;
    const agg = progByBank.get(r.bank_id) || { learners: 0, sumDone: 0, sumCorrect: 0, sumSec: 0 };
    agg.learners += 1;
    agg.sumDone += recs.length;
    agg.sumCorrect += recs.filter((x) => x.correct).length;
    agg.sumSec += Number(d.studySeconds || 0);
    progByBank.set(r.bank_id, agg);
  }
  const bankOverview = bankRows.map((b) => {
    const totalQ = qCounts.get(b.id) || 0;
    const agg = progByBank.get(b.id) || { learners: 0, sumDone: 0, sumCorrect: 0, sumSec: 0 };
    return {
      bankId: b.id, bankName: b.name, subjectName: b.subject_name, totalQuestions: totalQ,
      learners: agg.learners,
      avgCompletionRate: agg.learners && totalQ ? Math.min(100, Math.round((agg.sumDone / (agg.learners * totalQ)) * 100)) : 0,
      avgAccuracy: agg.sumDone ? Math.round((agg.sumCorrect / agg.sumDone) * 100) : 0,
      totalStudySeconds: agg.sumSec
    };
  });
  return { totalUsers, activeUsers7d, activeUsers30d, totalAnswered30d: Number(agg30.ans || 0), totalStudySeconds30d: Number(agg30.sec || 0), dailyClassTrend, bankOverview };
};

/** 聚合个人多维学情详情（时长、热力图、科目/章节、题型、考试走势及管理员全班学情） */
export const getStatsDetail = (dataDir, userStore, userId = "", { isAdmin = false } = {}) => {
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

  return {
    heatmapDays, timeSummary, bankMastery, typeMastery, examTrend,
    ...(isAdmin ? { classOverview: buildClassOverview(db) } : {})
  };
};

/** 挂载多维学习统计、学习时长与跨题库个人学习资产路由 */
export const handleStatsDetailRoutes = async (req, res, url, ctx) => {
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
    const isAdmin = isAdminRequest(req, userStore.getApiKey(), userStore);
    return sendJson(res, 200, { code: 200, ...getStatsDetail(dataDir, userStore, user?.id || "", { isAdmin }) }), true;
  }
  return false;
};
