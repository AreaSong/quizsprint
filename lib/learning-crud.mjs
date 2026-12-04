import { getUserFromRequest, isAdminRequest } from "./auth.mjs";
import { getDb, withTx } from "./db.mjs";
import { sanitizeId } from "./fs-utils.mjs";
import { canManageTargetUser, expandOrgSubtreeSet, getActorContext } from "./org-auth.mjs";
import { computeProgressCounts } from "./org-schema.mjs";
import { formatShanghaiDate, shanghaiNowIso } from "./shanghai-time.mjs";
import { getSiteConfig } from "./site-store.mjs";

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
  if (!["wrong", "favorite", "notes"].includes(tab)) return { error: "不支持的操作分类" };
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

/** 挂载学习目标、统计重置、单库进度重置、跨库批量清理及排行榜排除路由 */
export const handleLearningCrudRoutes = async (req, res, url, ctx) => {
  const { method, pathname } = { method: req.method || "GET", pathname: url.pathname };
  const { dataDir, userStore, readBody, sendJson, requireAdmin } = ctx;

  if (method === "GET" && pathname === "/api/user/learning-settings") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    return sendJson(res, 200, { code: 200, ...getUserLearningSettings(dataDir, user.id) }), true;
  }
  if (method === "PUT" && pathname === "/api/user/daily-goal") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const out = saveUserDailyGoal(dataDir, user.id, await readBody(req));
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "DELETE" && pathname === "/api/user/daily-stats") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const isAdmin = isAdminRequest(req, userStore.getApiKey(), userStore);
    if (!isAdmin && !getSiteConfig(dataDir).allowUserClearStats) {
      return sendJson(res, 403, { code: 403, msg: "管理员已关闭学员自行清空学情功能" }), true;
    }
    return sendJson(res, 200, { code: 200, ...resetUserDailyStats(dataDir, user.id, { scope: url.searchParams.get("scope") || "all" }) }), true;
  }
  const resetBankMatch = pathname.match(/^\/api\/user\/banks\/([^/]+)\/reset$/);
  if (resetBankMatch && method === "POST") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const body = await readBody(req);
    const isAdmin = isAdminRequest(req, userStore.getApiKey(), userStore);
    const allowStudyTimeReset = isAdmin || Boolean(getSiteConfig(dataDir).allowUserClearStats);
    const opts = { ...body, resetStudyTime: allowStudyTimeReset ? Boolean(body?.resetStudyTime) : false };
    return sendJson(res, 200, { code: 200, ...resetUserBankProgress(dataDir, user.id, decodeURIComponent(resetBankMatch[1]), opts) }), true;
  }
  if (method === "POST" && pathname === "/api/user/learning-items/batch") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const out = batchMutateLearningItems(dataDir, userStore, user.id, await readBody(req));
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  const rankExMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/ranking-exclude$/);
  if (rankExMatch && method === "PUT") {
    const actor = getActorContext(req, userStore, dataDir);
    if (!actor.canAccessAdmin) return sendJson(res, 401, { code: 401, msg: "需要管理员登录" }), true;
    const targetId = decodeURIComponent(rankExMatch[1]);
    const db = getDb(dataDir);
    const targetRow = db.prepare("SELECT id, role, org_id FROM users WHERE id = ?").get(targetId);
    if (!targetRow) return sendJson(res, 404, { code: 404, msg: "账号不存在" }), true;
    if (!canManageTargetUser(actor, targetRow, db)) {
      return sendJson(res, 403, { code: 403, msg: "无权管理该组织范围之外的学员排行榜状态" }), true;
    }
    const body = await readBody(req);
    const out = setUserRankingExcluded(dataDir, targetId, Boolean(body?.excluded));
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  return false;
};
