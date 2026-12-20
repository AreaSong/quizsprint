/**
 * 刷题进度写入安全守卫：
 * 1) 校验题库与真实题号归属（防止伪造虚构 ID 刷高掌握数/笔记数）；
 * 2) 严格钳制单日答题量、学时与笔记体量；
 * 3) 防单账号重复刷题污染全站高频错题统计；
 * 4) 避免原型链属性键（toString/constructor）注入动态 SQL 列名。
 */

const PROGRESS_MODE_COLS = Object.freeze({
  recite: "recite_seconds",
  exam: "exam_seconds",
  search: "search_seconds",
  practice: "practice_seconds"
});

const MAX_DAILY_ANSWERED = 5000;
const MAX_DAILY_SECONDS = 86400;
const MAX_NOTE_LEN = 2000;
const wrongVoteGuard = new Map();
const progressStudyClock = new Map();

/** 服务端墙钟限速：防止连续毫秒级提交刷爆学时 */
export const clampStudySecondsByWallClock = (scopeKey, sec, { enforceWallClock = process.env.NODE_ENV !== "test" } = {}) => {
  const cleanSec = Math.max(0, Math.trunc(Number(sec) || 0));
  if (!enforceWallClock || cleanSec <= 0) return cleanSec;
  const nowMs = Date.now();
  const prevMs = progressStudyClock.get(scopeKey);
  progressStudyClock.set(scopeKey, nowMs);
  if (progressStudyClock.size > 5000) progressStudyClock.clear();
  if (!prevMs) return cleanSec;
  const elapsedSec = Math.max(0, Math.floor((nowMs - prevMs) / 1000) + 5);
  return Math.min(cleanSec, elapsedSec);
};

export const resolveProgressModeCol = (mode) => (
  Object.hasOwn(PROGRESS_MODE_COLS, mode) ? PROGRESS_MODE_COLS[mode] : "practice_seconds"
);

/** 检查题库与题号真实性并净化客户端提交的 bankData */
export const sanitizeBankProgressPayload = (db, safeBankId, bankData) => {
  const safeData = bankData && typeof bankData === "object" ? { ...bankData } : {};
  delete safeData.studySeconds;
  delete safeData.lastStudiedAt;
  if (!safeBankId) return { bankExists: false, validQids: null, safeData };

  const bankExists = Boolean(db.prepare("SELECT 1 FROM banks WHERE id = ?").get(safeBankId));
  if (!bankExists) return { bankExists: false, validQids: null, safeData };

  const qRows = db.prepare("SELECT id FROM questions WHERE bank_id = ?").all(safeBankId);
  const validQids = new Set(qRows.map((r) => String(r.id)));

  for (const key of ["masteredIds", "wrongIds", "favoriteIds", "fuzzyIds"]) {
    if (key in safeData) {
      safeData[key] = Array.isArray(safeData[key])
        ? [...new Set(safeData[key].map(String).filter((id) => validQids.has(id)))]
        : [];
    }
  }
  for (const mapKey of ["records", "srs", "wrongStreaks"]) {
    if (mapKey in safeData) {
      const cleanMap = {};
      if (safeData[mapKey] && typeof safeData[mapKey] === "object" && !Array.isArray(safeData[mapKey])) {
        for (const [qid, val] of Object.entries(safeData[mapKey])) {
          if (validQids.has(String(qid))) cleanMap[String(qid)] = val;
        }
      }
      safeData[mapKey] = cleanMap;
    }
  }
  if ("notes" in safeData) {
    const cleanNotes = {};
    if (safeData.notes && typeof safeData.notes === "object" && !Array.isArray(safeData.notes)) {
      for (const [qid, text] of Object.entries(safeData.notes)) {
        if (!validQids.has(String(qid))) continue;
        const s = String(text ?? "").trim().slice(0, MAX_NOTE_LEN);
        if (s) cleanNotes[String(qid)] = s;
      }
    }
    safeData.notes = cleanNotes;
  }
  if ("questionTags" in safeData) {
    const cleanTags = {};
    if (safeData.questionTags && typeof safeData.questionTags === "object" && !Array.isArray(safeData.questionTags)) {
      for (const [qid, rawList] of Object.entries(safeData.questionTags)) {
        if (!validQids.has(String(qid)) || !Array.isArray(rawList)) continue;
        const list = [...new Set(rawList.map((t) => String(t || "").trim().slice(0, 16)).filter(Boolean))].slice(0, 8);
        if (list.length) cleanTags[String(qid)] = list;
      }
    }
    safeData.questionTags = cleanTags;
  }
  if ("mockHistory" in safeData) {
    const cleanNum = (v, max = 100000) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n * 100) / 100)) : 0;
    };
    safeData.mockHistory = Array.isArray(safeData.mockHistory)
      ? safeData.mockHistory.slice(0, 20).map((h) => ({
          at: String(h?.at || "").trim().slice(0, 32),
          score: cleanNum(h?.score),
          totalScore: cleanNum(h?.totalScore),
          passScore: cleanNum(h?.passScore),
          correctCount: Math.trunc(cleanNum(h?.correctCount, 10000)),
          totalCount: Math.trunc(cleanNum(h?.totalCount, 10000)),
          durationSec: Math.trunc(cleanNum(h?.durationSec, 86400)),
          wrongIds: Array.isArray(h?.wrongIds)
            ? [...new Set(h.wrongIds.map(String).filter((id) => validQids.has(id)))].slice(0, 500)
            : []
        }))
      : [];
  }
  return { bankExists: true, validQids, safeData };
};

/** 钳制每日答题与学时增量（防止突破 24 小时/日及无上限刷榜） */
export const capDailyProgressDelta = (db, userId, today, { ans = 0, cor = 0, sec = 0 } = {}) => {
  const cur = db.prepare("SELECT answered, seconds FROM user_daily_stats WHERE user_id = ? AND stat_date = ?").get(userId, today);
  const remainAns = Math.max(0, MAX_DAILY_ANSWERED - Number(cur?.answered || 0));
  const remainSec = Math.max(0, MAX_DAILY_SECONDS - Number(cur?.seconds || 0));
  const cappedAns = Math.min(ans, remainAns);
  const cappedCor = Math.min(cor, cappedAns);
  const cappedSec = Math.min(sec, remainSec);
  return { ans: cappedAns, cor: cappedCor, sec: cappedSec };
};

/** 每位学员每日每题最多计入 1 次全站高频错题票数，防止 F12 单账号连刷污染全站错题榜 */
export const allowGlobalWrongVote = (userId, bankId, questionId, today) => {
  const key = `${userId}|${bankId}|${questionId}|${today}`;
  if (wrongVoteGuard.has(key)) return false;
  if (wrongVoteGuard.size > 15_000) wrongVoteGuard.clear();
  wrongVoteGuard.set(key, 1);
  return true;
};
