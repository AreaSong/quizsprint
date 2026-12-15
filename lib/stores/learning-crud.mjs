import { getDb, withTx } from "../core/db.mjs";
import { sanitizeId } from "../core/fs-utils.mjs";
import { expandOrgSubtreeSet } from "../services/org-auth.mjs";
import { computeProgressCounts } from "./org-schema.mjs";
import { formatShanghaiDate, shanghaiNowIso } from "../core/shanghai-time.mjs";

const clampInt = (v, min, max, fallback) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const parseDailyGoal = (raw) => {
  let obj = {};
  try { obj = typeof raw === "string" ? JSON.parse(raw || "{}") : (raw || {}); } catch { obj = {}; }
  return {
    enabled: Boolean(obj.enabled),
    questions: clampInt(obj.questions, 1, 500, 30),
    minutes: clampInt(obj.minutes, 1, 600, 30)
  };
};

/** 读取用户的学习目标与排行排除状态 */
export const getUserLearningSettings = (dataDir, userId) => {
  if (!userId) return { dailyGoal: parseDailyGoal({}), excludeFromRanking: false };
  const db = getDb(dataDir);
  const row = db.prepare("SELECT daily_goal_json, exclude_from_ranking FROM users WHERE id = ?").get(String(userId));
  if (!row) return { dailyGoal: parseDailyGoal({}), excludeFromRanking: false };
  return {
    dailyGoal: parseDailyGoal(row.daily_goal_json),
    excludeFromRanking: Boolean(row.exclude_from_ranking)
  };
};

/** 更新个人每日学习目标 */
export const saveUserDailyGoal = (dataDir, userId, payload = {}) => {
  const db = getDb(dataDir);
  const goal = {
    enabled: payload.enabled !== false,
    questions: clampInt(payload.questions, 1, 500, 30),
    minutes: clampInt(payload.minutes, 1, 600, 30)
  };
  const res = db.prepare("UPDATE users SET daily_goal_json = ? WHERE id = ?").run(JSON.stringify(goal), String(userId || ""));
  if (!res.changes) return { error: "账号不存在" };
  return { ok: true, dailyGoal: goal };
};

/** 管理员设置指定账号是否从公开排行榜排除 */
export const setUserRankingExcluded = (dataDir, userId, excluded) => {
  const db = getDb(dataDir);
  const flag = excluded ? 1 : 0;
  const res = db.prepare("UPDATE users SET exclude_from_ranking = ? WHERE id = ?").run(flag, String(userId || ""));
  if (!res.changes) return { error: "账号不存在" };
  return { ok: true, excludeFromRanking: Boolean(flag) };
};

/** 个人清空今日或全部每日学习统计（不影响题库笔记、收藏与错题本） */
export const resetUserDailyStats = (dataDir, userId, { scope = "all" } = {}) => {
  const db = getDb(dataDir);
  const cleanScope = scope === "today" ? "today" : "all";
  if (cleanScope === "today") {
    const today = formatShanghaiDate(new Date());
    db.prepare("DELETE FROM user_daily_stats WHERE user_id = ? AND stat_date = ?").run(String(userId), today);
  } else {
    db.prepare("DELETE FROM user_daily_stats WHERE user_id = ?").run(String(userId));
  }
  return { ok: true, scope: cleanScope };
};

/** 重置单门题库的练习进度（可选保留笔记、收藏或投入学时） */
export const resetUserBankProgress = (dataDir, userId, bankId, opts = {}) => {
  const db = getDb(dataDir);
  const safeBankId = sanitizeId(bankId);
  const row = db.prepare("SELECT data_json, study_seconds, last_studied_at FROM user_progress WHERE user_id = ? AND bank_id = ?").get(String(userId), safeBankId);
  if (!row) return { ok: true, bankData: { records: {}, wrongIds: [], wrongStreaks: {}, favoriteIds: [], masteredIds: [], notes: {}, lastIndex: 0 } };

  let data = {};
  try { data = JSON.parse(row.data_json || "{}"); } catch { data = {}; }
  const keepNotes = opts.keepNotes !== false;
  const keepFavorites = opts.keepFavorites !== false;
  const resetStudyTime = Boolean(opts.resetStudyTime);
  const curStudySec = Math.max(Number(row.study_seconds || 0), Number(data.studySeconds || 0));
  const curLastAt = String(row.last_studied_at || data.lastStudiedAt || "");

  const next = {
    records: {},
    wrongIds: [],
    wrongStreaks: {},
    masteredIds: [],
    lastIndex: 0,
    favoriteIds: keepFavorites && Array.isArray(data.favoriteIds) ? data.favoriteIds : [],
    notes: keepNotes && data.notes && typeof data.notes === "object" ? data.notes : {}
  };
  const nextStudySec = resetStudyTime ? 0 : curStudySec;
  const nextLastAt = resetStudyTime ? "" : curLastAt;

  const cnt = computeProgressCounts(next);
  db.prepare("UPDATE user_progress SET data_json = ?, study_seconds = ?, last_studied_at = ?, mastered_count = ?, wrong_count = ?, notes_count = ?, counts_synced = 1, updated_at = ? WHERE user_id = ? AND bank_id = ?")
    .run(JSON.stringify(next), nextStudySec, nextLastAt, cnt.masteredCount, cnt.wrongCount, cnt.notesCount, shanghaiNowIso(), String(userId), safeBankId);
  return { ok: true, bankData: { ...next, ...(resetStudyTime ? {} : { studySeconds: nextStudySec, lastStudiedAt: nextLastAt }) } };
};

/** 跨题库批量移除错题、取消收藏或删除笔记 */
export const batchMutateLearningItems = (dataDir, userStore, userId, { tab = "", items = [] } = {}) => {
  if (!["wrong", "favorite", "notes", "review"].includes(tab)) return { error: "不支持的操作分类" };
  if (!Array.isArray(items) || !items.length) return { error: "请先选择要处理的条目" };

  const db = getDb(dataDir);
  const byBank = new Map();
  for (const it of items) {
    const bid = it?.bankId ? sanitizeId(it.bankId) : "";
    const qid = String(it?.questionId || "").trim();
    if (!bid || !qid) continue;
    if (!byBank.has(bid)) byBank.set(bid, new Set());
    byBank.get(bid).add(qid);
  }
  if (!byBank.size) return { error: "未提供有效题目" };

  let removed = 0;
  const now = shanghaiNowIso();
  withTx(db, () => {
    for (const [bid, qidSet] of byBank.entries()) {
      const row = db.prepare("SELECT data_json FROM user_progress WHERE user_id = ? AND bank_id = ?").get(String(userId), bid);
      if (!row) continue;
      let data = {};
      try { data = JSON.parse(row.data_json || "{}"); } catch { continue; }
      let changed = false;
      if (tab === "wrong" && Array.isArray(data.wrongIds)) {
        const before = data.wrongIds.length;
        data.wrongIds = data.wrongIds.filter((id) => !qidSet.has(String(id)));
        if (data.wrongStreaks) qidSet.forEach((id) => { delete data.wrongStreaks[id]; });
        removed += before - data.wrongIds.length;
        changed = before !== data.wrongIds.length;
      } else if (tab === "favorite" && Array.isArray(data.favoriteIds)) {
        const before = data.favoriteIds.length;
        data.favoriteIds = data.favoriteIds.filter((id) => !qidSet.has(String(id)));
        removed += before - data.favoriteIds.length;
        changed = before !== data.favoriteIds.length;
      } else if (tab === "review") {
        const realQids = new Set(db.prepare("SELECT id FROM questions WHERE bank_id = ?").all(bid).map((r) => String(r.id)));
        const masterSet = new Set((Array.isArray(data.masteredIds) ? data.masteredIds : []).filter((id) => realQids.has(String(id))));
        const fuzzyBefore = Array.isArray(data.fuzzyIds) ? data.fuzzyIds.length : 0;
        data.fuzzyIds = (Array.isArray(data.fuzzyIds) ? data.fuzzyIds : []).filter((id) => !qidSet.has(String(id)));
        for (const id of [...qidSet].slice(0, 200)) {
          if (!realQids.has(String(id))) continue;
          masterSet.add(id);
          if (data.srs && Object.prototype.hasOwnProperty.call(data.srs, id)) { delete data.srs[id]; changed = true; }
          removed += 1;
          changed = true;
        }
        if (fuzzyBefore !== data.fuzzyIds.length) changed = true;
        data.masteredIds = [...masterSet];
      } else if (tab === "notes" && data.notes && typeof data.notes === "object") {
        for (const id of qidSet) {
          if (Object.prototype.hasOwnProperty.call(data.notes, id)) {
            delete data.notes[id];
            removed += 1;
            changed = true;
          }
        }
      }
      if (changed) {
        const cnt = computeProgressCounts(data);
        db.prepare("UPDATE user_progress SET data_json = ?, mastered_count = ?, wrong_count = ?, notes_count = ?, counts_synced = 1, updated_at = ? WHERE user_id = ? AND bank_id = ?")
          .run(JSON.stringify(data), cnt.masteredCount, cnt.wrongCount, cnt.notesCount, now, String(userId), bid);
      }
    }
  });
  return { ok: true, removed, progress: userStore.loadProgress(userId) };
};

/** 按指定组织节点（学院/专业/年级/班级）聚合下属学员错题分布 */
export const getScopedHotWrongQuestions = (dataDir, { orgId = "", limit = 20 } = {}) => {
  const cleanOrg = String(orgId || "").trim();
  if (!cleanOrg) return null;
  const subIds = [...expandOrgSubtreeSet(dataDir, [cleanOrg])];
  if (!subIds.length) return [];
  const db = getDb(dataDir);
  const ph = subIds.map(() => "?").join(",");
  const progRows = db.prepare(`
    SELECT p.bank_id, p.data_json
    FROM user_progress p
    JOIN users u ON u.id = p.user_id
    WHERE COALESCE(u.disabled, 0) = 0 AND u.org_id IN (${ph})
  `).all(...subIds);
  const counts = new Map();
  for (const row of progRows) {
    let data = {};
    try { data = JSON.parse(row.data_json || "{}"); } catch { continue; }
    for (const qid of Array.isArray(data.wrongIds) ? data.wrongIds : []) {
      const key = `${row.bank_id}\0${qid}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  if (!counts.size) return [];
  const qRows = db.prepare(`
    SELECT q.id AS question_id, q.bank_id, q.title, q.type, q.chapter, b.name AS bank_name
    FROM questions q JOIN banks b ON b.id = q.bank_id WHERE b.password = ''
  `).all();
  return qRows
    .map((r) => {
      const wc = counts.get(`${r.bank_id}\0${r.question_id}`) || 0;
      return { questionId: r.question_id, bankId: r.bank_id, bankName: r.bank_name, title: r.title, type: r.type, chapter: r.chapter || "", wrongCount: wc, attemptCount: wc, wrongRate: 100 };
    })
    .filter((x) => x.wrongCount > 0)
    .sort((a, b) => b.wrongCount - a.wrongCount)
    .slice(0, Number(limit || 20));
};
