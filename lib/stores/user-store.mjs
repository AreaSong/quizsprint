import crypto from "node:crypto";
import { getDb, withTx } from "../core/db.mjs";
import { sanitizeId } from "../core/fs-utils.mjs";
import { getClientIp } from "../core/http-guard.mjs";
import { computeProgressCounts } from "./org-schema.mjs";
import { attachOrgMetaToUsers, resolveOrgAssignment } from "./org-store.mjs";
import { isSessionActive, touchSession } from "./session-store.mjs";
import { revokeApiKeysForOwner } from "./scoped-key-store.mjs";
import { allowGlobalWrongVote, capDailyProgressDelta, clampStudySecondsByWallClock, resolveProgressModeCol, sanitizeBankProgressPayload } from "./progress-guard.mjs";
import { formatShanghaiDate, formatShanghaiIso, shanghaiNowIso, shanghaiRecentDates } from "../core/shanghai-time.mjs";
import { adminBatchOperateUsers, batchCreateUsers as runBatchCreateUsers, batchCreateUsersFromRoster, isValidUsername, pruneUserSeenUpdates } from "./user-batch.mjs";
import { hashPassword, hashPasswordAsync } from "../services/auth.mjs";
import { getUserEggsInDb, readUserExtras, sanitizeUserPreferences, syncUserEggsInDb } from "./user-eggs.mjs";
import { archiveDeletedNotes, clearUserTrash } from "./trash-store.mjs";

const ALLOWED_REG_MODES = new Set(["open", "invite", "closed"]);
const RANK_STEMS = "甲乙丙丁戊己庚辛壬癸";
const RANK_BRANCHES = "子丑寅卯辰巳午未申酉戌亥";
const anonRankName = (i) => (i < 10 ? `${RANK_STEMS[i]}同学` : (i < 22 ? `${RANK_BRANCHES[i - 10]}同学` : `${i + 1}号同学`));
const buildAuthUser = (row) => ({
  id: row.id, username: row.username, nickname: row.nickname, groupName: String(row.group_name || ""),
  orgId: String(row.org_id || ""), role: row.role || "student", studentNo: String(row.student_no || ""),
  tokenVersion: Number(row.token_version || 1), mustChangePassword: Boolean(row.must_change_password),
  hasPassword: row.has_password === undefined ? true : Boolean(row.has_password),
  hideLeaderboard: Boolean(row.hide_leaderboard), avatar: String(row.avatar || "")
});

export const createUserStore = (dataDir) => {
  const db = getDb(dataDir);

  const prepareReg = ({ username, password, nickname = "", groupName = "", orgId, role = "student", mustChangePassword = false }) => {
    const cleanName = String(username || "").trim();
    if (!isValidUsername(cleanName)) return { error: "用户名格式无效或为系统保留名" };
    if (String(password || "").length < 4) return { error: "密码至少 4 位" };
    if (db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(cleanName)) return { error: "用户名已存在" };
    const orgRes = resolveOrgAssignment(db, { orgId, groupName });
    if (orgRes.error) return orgRes;
    const salt = crypto.randomBytes(16).toString("hex");
    const safeRole = role === "admin" ? "admin" : "student";
    const mustChange = Boolean(mustChangePassword);
    const user = { id: `u_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, username: cleanName, nickname: String(nickname || cleanName).trim(), groupName: orgRes.groupName, orgId: orgRes.orgId, role: safeRole, tokenVersion: 1, mustChangePassword: mustChange };
    return { user, salt, safeRole, mustChange, orgRes };
  };
  const commitReg = (prep, pwdHash) => {
    db.prepare("INSERT INTO users (id, username, nickname, group_name, org_id, role, salt, password_hash, must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(prep.user.id, prep.user.username, prep.user.nickname, prep.orgRes.groupName, prep.orgRes.orgId, prep.safeRole, prep.salt, pwdHash, prep.mustChange ? 1 : 0, shanghaiNowIso());
    return { user: prep.user };
  };
  const register = (opts) => { const p = prepareReg(opts); return p.error ? p : commitReg(p, hashPassword(opts.password, p.salt)); };
  const registerAsync = async (opts) => {
    const p = prepareReg(opts);
    if (p.error) return p;
    const pwdHash = await hashPasswordAsync(opts.password, p.salt);
    if (db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(p.user.username)) return { error: "用户名已存在" };
    return commitReg(p, pwdHash);
  };

  const checkHashAndRow = (row, hexHash) => {
    const expected = Buffer.from(row.password_hash, "hex");
    const actual = Buffer.from(hexHash, "hex");
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return { error: "账号或密码错误" };
    if (row.disabled) return { error: "该账号已被管理员冻结，请联系管理员解封" };
    return { user: buildAuthUser(row) };
  };
  const DUMMY_SALT = "00000000000000000000000000000000";
  const authenticate = ({ username, password }) => {
    const row = db.prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?)").get(String(username || "").trim());
    if (!row) { hashPassword(password || "", DUMMY_SALT); return { error: "账号或密码错误" }; }
    return checkHashAndRow(row, hashPassword(password || "", row.salt));
  };
  const authenticateAsync = async ({ username, password }) => {
    const row = db.prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?)").get(String(username || "").trim());
    if (!row) { await hashPasswordAsync(password || "", DUMMY_SALT); return { error: "账号或密码错误" }; }
    return checkHashAndRow(row, await hashPasswordAsync(password || "", row.salt));
  };

  const loadProgress = (userId) => {
    const progRows = db.prepare("SELECT bank_id, data_json, study_seconds, last_studied_at FROM user_progress WHERE user_id = ?").all(userId);
    const banks = {};
    for (const r of progRows) {
      const parsed = JSON.parse(r.data_json || "{}");
      const colSec = Math.max(0, Number(r.study_seconds || 0));
      const jsonSec = Math.max(0, Number(parsed.studySeconds || 0));
      parsed.studySeconds = Math.max(colSec, jsonSec);
      if (r.last_studied_at && String(r.last_studied_at) > String(parsed.lastStudiedAt || "")) {
        parsed.lastStudiedAt = String(r.last_studied_at);
      }
      banks[r.bank_id] = parsed;
    }
    const statRows = db.prepare("SELECT stat_date, answered, correct, seconds, practice_seconds, recite_seconds, exam_seconds, search_seconds, active_sessions FROM user_daily_stats WHERE user_id = ?").all(userId);
    const dailyStats = {};
    for (const s of statRows) {
      dailyStats[s.stat_date] = {
        answered: s.answered, correct: s.correct, seconds: s.seconds,
        practiceSeconds: Number(s.practice_seconds || 0),
        reciteSeconds: Number(s.recite_seconds || 0),
        examSeconds: Number(s.exam_seconds || 0),
        searchSeconds: Number(s.search_seconds || 0),
        sessions: Number(s.active_sessions || 0)
      };
    }
    return { banks, dailyStats };
  };

  const getUserById = (userId) => {
    const row = db.prepare("SELECT id, username, nickname, group_name, org_id, role, student_no, disabled, token_version, must_change_password, has_password, hide_leaderboard, avatar, preferences_json, eggs_json FROM users WHERE id = ?").get(String(userId || ""));
    if (!row || row.disabled) return null;
    return {
      id: row.id, username: row.username, nickname: row.nickname, groupName: String(row.group_name || ""),
      orgId: String(row.org_id || ""), userRole: row.role || "student", studentNo: String(row.student_no || ""),
      disabled: false, tokenVersion: Number(row.token_version || 1), mustChangePassword: Boolean(row.must_change_password),
      hasPassword: row.has_password === undefined ? true : Boolean(row.has_password),
      hideLeaderboard: Boolean(row.hide_leaderboard), avatar: String(row.avatar || ""), ...readUserExtras(row)
    };
  };

  const saveBankProgress = (userId, bankId, bankData, dailyDelta = null, { skipReload = false } = {}) => {
    if (!getUserById(userId)) return skipReload ? { ok: false } : { banks: {}, dailyStats: {} };
    const safeBankId = sanitizeId(bankId);
    const { bankExists, validQids, safeData } = sanitizeBankProgressPayload(db, safeBankId, bankData);
    if (!bankExists) return skipReload ? { ok: false } : loadProgress(userId);
    const nowDate = new Date(); const now = formatShanghaiIso(nowDate); const today = formatShanghaiDate(nowDate);
    const rawAns = dailyDelta ? Math.min(200, Math.max(0, Math.trunc(Number(dailyDelta.answered) || 0))) : 0;
    const rawCor = Math.min(rawAns, Math.max(0, Math.trunc(Number(dailyDelta?.correct) || 0)));
    const rawSec = dailyDelta ? clampStudySecondsByWallClock(`prog:${dataDir}|${userId}`, Math.min(300, Math.max(0, Math.trunc(Number(dailyDelta.seconds) || 0)))) : 0;
    const cnt = computeProgressCounts(safeData);
    if (!skipReload || safeData.notes) archiveDeletedNotes(dataDir, userId, safeBankId, safeData.notes);
    withTx(db, () => {
      db.prepare(`
        INSERT INTO user_progress (user_id, bank_id, data_json, mastered_count, wrong_count, notes_count, counts_synced, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(user_id, bank_id) DO UPDATE SET
          data_json = excluded.data_json, mastered_count = excluded.mastered_count,
          wrong_count = excluded.wrong_count, notes_count = excluded.notes_count, counts_synced = 1, updated_at = excluded.updated_at
      `).run(userId, safeBankId, JSON.stringify(safeData), cnt.masteredCount, cnt.wrongCount, cnt.notesCount, now);

      const { ans, cor, sec } = capDailyProgressDelta(db, userId, today, { ans: rawAns, cor: rawCor, sec: rawSec });
      if (ans > 0 || sec > 0) {
        const modeCol = resolveProgressModeCol(dailyDelta?.mode);
        db.prepare(`
          INSERT INTO user_daily_stats (user_id, stat_date, answered, correct, seconds, ${modeCol})
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, stat_date) DO UPDATE SET
            answered = answered + excluded.answered,
            correct = correct + excluded.correct,
            seconds = seconds + excluded.seconds,
            ${modeCol} = ${modeCol} + excluded.${modeCol}
        `).run(userId, today, ans, cor, sec, sec);
      }

      const qid = dailyDelta?.questionId ? String(dailyDelta.questionId) : "";
      if (qid && ans > 0 && (!validQids || validQids.has(qid)) && allowGlobalWrongVote(userId, safeBankId, qid, today)) {
        const wrongInc = cor > 0 ? 0 : 1;
        db.prepare(`
          INSERT INTO question_wrong_stats (bank_id, question_id, wrong_count, attempt_count, updated_at)
          VALUES (?, ?, ?, 1, ?)
          ON CONFLICT(bank_id, question_id) DO UPDATE SET
            wrong_count = wrong_count + excluded.wrong_count,
            attempt_count = attempt_count + 1,
            updated_at = excluded.updated_at
        `).run(safeBankId, qid, wrongInc, now);
      }
    });
    return skipReload ? { ok: true } : loadProgress(userId);
  };

  const getFallbackWrongQuestions = (limit) => {
    const progRows = db.prepare("SELECT bank_id, data_json FROM user_progress").all();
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
    const rows = db.prepare(`
      SELECT q.id AS question_id, q.bank_id, q.title, q.type, q.chapter, b.name AS bank_name
      FROM questions q
      JOIN banks b ON b.id = q.bank_id
      WHERE b.password = ''
    `).all();
    return rows
      .map((r) => ({
        questionId: r.question_id, bankId: r.bank_id, bankName: r.bank_name, title: r.title, type: r.type, chapter: r.chapter || "",
        wrongCount: counts.get(`${r.bank_id}\0${r.question_id}`) || 0, attemptCount: counts.get(`${r.bank_id}\0${r.question_id}`) || 0, wrongRate: 100
      }))
      .filter((item) => item.wrongCount > 0).sort((a, b) => b.wrongCount - a.wrongCount).slice(0, limit);
  };

  const getHotWrongQuestions = (limit = 20) => {
    const rows = db.prepare(`
      SELECT s.bank_id, s.question_id, s.wrong_count, s.attempt_count, q.title, q.type, q.chapter, b.name AS bank_name
      FROM question_wrong_stats s
      JOIN questions q ON q.id = s.question_id AND q.bank_id = s.bank_id
      JOIN banks b ON b.id = s.bank_id
      WHERE b.password = '' AND s.wrong_count > 0 ORDER BY s.wrong_count DESC, s.updated_at DESC LIMIT ?
    `).all(Number(limit));
    if (rows.length) {
      return rows.map((r) => {
        const attempts = Math.max(1, Number(r.attempt_count || 0)), wrongCount = Number(r.wrong_count || 0);
        return { questionId: r.question_id, bankId: r.bank_id, bankName: r.bank_name, title: r.title, type: r.type, chapter: r.chapter || "", wrongCount, attemptCount: attempts, wrongRate: Math.min(100, Math.round((wrongCount / attempts) * 100)) };
      });
    }
    if (db.prepare("SELECT 1 FROM kv_store WHERE key = 'wrong_stats_manual_reset'").get()) return [];
    return getFallbackWrongQuestions(limit);
  };

  const getStatsAndLeaderboard = (userId = "", { revealAll = false, skipLeaderboard = false } = {}) => {
    let leaderboard = [];
    if (!skipLeaderboard) {
      const leaderRows = db.prepare(`
        SELECT u.id, u.nickname, u.username, u.hide_leaderboard,
               COALESCE(SUM(s.answered), 0) AS total_answered,
               COALESCE(SUM(s.correct), 0) AS total_correct
        FROM users u LEFT JOIN user_daily_stats s ON s.user_id = u.id
        GROUP BY u.id ORDER BY total_answered DESC LIMIT 20
      `).all();
      let anonIdx = 0;
      leaderboard = leaderRows.map((r) => {
        const totalAnswered = Number(r.total_answered || 0);
        const totalCorrect = Number(r.total_correct || 0);
        const masked = Boolean(r.hide_leaderboard) && !revealAll && String(r.id) !== String(userId || "");
        return {
          id: r.id, nickname: masked ? anonRankName(anonIdx++) : (r.nickname || r.username),
          ...(revealAll ? { hideLeaderboard: Boolean(r.hide_leaderboard) } : {}),
          totalAnswered, totalCorrect, rate: totalAnswered ? Math.round((totalCorrect / totalAnswered) * 100) : 0
        };
      });
    }

    const recentDates = shanghaiRecentDates(30);
    const myStats = {};
    if (userId) {
      const statSql = "SELECT stat_date, answered, correct, seconds, practice_seconds, recite_seconds, exam_seconds, search_seconds, active_sessions FROM user_daily_stats WHERE user_id = ? AND stat_date >= ?";
      for (const r of db.prepare(statSql).all(String(userId), recentDates[0])) {
        myStats[r.stat_date] = { answered: Number(r.answered || 0), correct: Number(r.correct || 0), seconds: Number(r.seconds || 0), practiceSeconds: Number(r.practice_seconds || 0), reciteSeconds: Number(r.recite_seconds || 0), examSeconds: Number(r.exam_seconds || 0), searchSeconds: Number(r.search_seconds || 0), sessions: Number(r.active_sessions || 0) };
      }
    }
    const days = recentDates.map((date) => ({ date, ...(myStats[date] || { answered: 0, correct: 0, seconds: 0 }) }));
    return { days, leaderboard, hotWrongQuestions: getHotWrongQuestions(20) };
  };

  const getApiKey = () => {
    if (process.env.API_KEY) return process.env.API_KEY;
    const row = db.prepare("SELECT value_json FROM kv_store WHERE key = 'api_key'").get();
    if (row) return JSON.parse(row.value_json);
    const created = `ak_${crypto.randomBytes(18).toString("hex")}`;
    db.prepare("INSERT OR IGNORE INTO kv_store (key, value_json) VALUES ('api_key', ?)").run(JSON.stringify(created));
    return created;
  };

  const rotateApiKey = () => {
    if (process.env.API_KEY) return { error: "当前已通过环境变量 API_KEY 固定密钥，无法在线重置" };
    const next = `ak_${crypto.randomBytes(18).toString("hex")}`;
    db.prepare(`
      INSERT INTO kv_store (key, value_json) VALUES ('api_key', ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
    `).run(JSON.stringify(next));
    return next;
  };

  const changePassword = (userId, { oldPassword, newPassword }) => {
    const row = db.prepare("SELECT * FROM users WHERE id = ?").get(String(userId || ""));
    if (!row) return { error: "账号不存在" };
    const hasPwd = row.has_password === undefined ? true : Boolean(row.has_password);
    if (hasPwd) {
      const expected = Buffer.from(row.password_hash, "hex");
      const actual = Buffer.from(hashPassword(oldPassword || "", row.salt), "hex");
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        return { error: "原密码错误" };
      }
    }
    if (String(newPassword || "").length < 4) return { error: "新密码至少 4 位" };
    if (hasPwd && row.must_change_password && String(newPassword) === String(oldPassword)) {
      return { error: "新密码不能与初始密码相同，请设置新的个人密码" };
    }
    const salt = crypto.randomBytes(16).toString("hex");
    db.prepare("UPDATE users SET salt = ?, password_hash = ?, has_password = 1, must_change_password = 0, token_version = token_version + 1 WHERE id = ?")
      .run(salt, hashPassword(newPassword, salt), row.id);
    revokeApiKeysForOwner(dataDir, row.id);
    return { ok: true, user: getUserById(row.id) };
  };

  const listUsers = () => attachOrgMetaToUsers(
    db,
    db.prepare("SELECT id, username, nickname, group_name, org_id, role, disabled, must_change_password, locked_until, totp_enabled, created_at FROM users ORDER BY created_at DESC")
      .all().map((r) => ({ id: r.id, username: r.username, nickname: r.nickname, groupName: String(r.group_name || ""), orgId: String(r.org_id || ""), role: r.role || "student", disabled: Boolean(r.disabled), mustChangePassword: Boolean(r.must_change_password), lockedUntil: r.locked_until && Date.parse(r.locked_until) > Date.now() ? r.locked_until : "", totpEnabled: Boolean(r.totp_enabled), createdAt: r.created_at }))
  );

  const listUserGroups = () => db.prepare("SELECT DISTINCT group_name FROM users WHERE group_name != '' ORDER BY group_name ASC").all().map((r) => r.group_name);

  const adminResetPassword = (userId, newPassword, mustChangePassword = false) => {
    if (String(newPassword || "").length < 4) return { error: "新密码至少 4 位" };
    const salt = crypto.randomBytes(16).toString("hex");
    const uid = String(userId || "");
    const res = db.prepare("UPDATE users SET salt = ?, password_hash = ?, has_password = 1, must_change_password = ?, locked_until = '', token_version = token_version + 1 WHERE id = ?").run(salt, hashPassword(newPassword, salt), mustChangePassword ? 1 : 0, uid);
    if (res.changes) try { db.prepare("UPDATE user_sessions SET revoked = 1 WHERE user_id = ? AND revoked = 0").run(uid); db.prepare("UPDATE scoped_api_keys SET enabled = 0 WHERE owner_user_id = ?").run(uid); } catch { /* ignore */ }
    return res.changes ? { ok: true } : { error: "账号不存在" };
  };

  const adminUpdateRole = (userId, role) => {
    const safeRole = role === "admin" ? "admin" : (role === "student" ? "student" : "");
    if (!safeRole) return { error: "不支持的角色类型" };
    const row = db.prepare("SELECT id, role, disabled FROM users WHERE id = ?").get(String(userId || ""));
    if (!row) return { error: "账号不存在" };
    if (row.role === "admin" && safeRole !== "admin" && !row.disabled) {
      const adminCnt = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND disabled = 0").get().cnt;
      if (adminCnt <= 1) return { error: "系统至少需保留 1 个可用管理员账号" };
    }
    const demoted = row.role === "admin" && safeRole !== "admin";
    db.prepare(`UPDATE users SET role = ?${demoted ? ", token_version = token_version + 1" : ""} WHERE id = ?`).run(safeRole, row.id);
    if (demoted) try { db.prepare("UPDATE scoped_api_keys SET enabled = 0 WHERE owner_user_id = ? AND key_tier = 'dev'").run(row.id); } catch { /* ignore */ }
    return { ok: true, role: safeRole };
  };

  const adminSetDisabled = (userId, disabled, actorUserId = "") => {
    const row = db.prepare("SELECT id, role, disabled FROM users WHERE id = ?").get(String(userId || ""));
    if (!row) return { error: "账号不存在" };
    const nextDisabled = disabled ? 1 : 0;
    if (nextDisabled && actorUserId && row.id === actorUserId) return { error: "不能冻结当前正在登录的自己" };
    if (nextDisabled && row.role === "admin" && !row.disabled) {
      const adminCnt = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND disabled = 0").get().cnt;
      if (adminCnt <= 1) return { error: "系统至少需保留 1 个可用管理员账号" };
    }
    if (nextDisabled) {
      db.prepare("UPDATE users SET disabled = 1, token_version = token_version + 1 WHERE id = ?").run(row.id);
      try { db.prepare("UPDATE user_sessions SET revoked = 1 WHERE user_id = ? AND revoked = 0").run(row.id); db.prepare("UPDATE scoped_api_keys SET enabled = 0 WHERE owner_user_id = ?").run(row.id); } catch { /* ignore */ }
    } else {
      db.prepare("UPDATE users SET disabled = 0 WHERE id = ?").run(row.id);
    }
    return { ok: true, disabled: Boolean(nextDisabled) };
  };

  const adminDeleteUser = (userId, actorUserId = "") => {
    const row = db.prepare("SELECT id, role, disabled FROM users WHERE id = ?").get(String(userId || ""));
    if (!row) return { error: "账号不存在" };
    if (actorUserId && row.id === actorUserId) return { error: "不能删除当前正在登录的自己" };
    if (row.role === "admin" && !row.disabled) {
      const adminCnt = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND disabled = 0").get().cnt;
      if (adminCnt <= 1) return { error: "系统至少需保留 1 个可用管理员账号" };
    }
    withTx(db, () => {
      for (const tbl of ["users", "user_sessions", "user_trusted_devices", "user_passkeys", "user_oauth_identities", "auth_challenges", "user_subjects", "subject_managers", "exam_sessions"]) {
        db.prepare(`DELETE FROM ${tbl} WHERE ${tbl === "users" ? "id" : "user_id"} = ?`).run(row.id);
      }
      db.prepare("DELETE FROM scoped_api_keys WHERE owner_user_id = ?").run(row.id);
      db.prepare("DELETE FROM org_permission_requests WHERE target_user_id = ? OR requester_user_id = ?").run(row.id, row.id);
      pruneUserSeenUpdates(db, [row.id]);
    });
    clearUserTrash(dataDir, row.id);
    return { ok: true };
  };

  const getRegistrationPolicy = () => {
    const row = db.prepare("SELECT value_json FROM kv_store WHERE key = 'registration_policy'").get();
    if (row) {
      try {
        const parsed = JSON.parse(row.value_json || "{}");
        const mode = ALLOWED_REG_MODES.has(parsed.mode) ? parsed.mode : "open";
        return { mode, inviteCode: String(parsed.inviteCode || "").trim() };
      } catch {
        return { mode: "open", inviteCode: "" };
      }
    }
    const envMode = String(process.env.REGISTRATION_MODE || "").trim().toLowerCase();
    return {
      mode: ALLOWED_REG_MODES.has(envMode) ? envMode : "open",
      inviteCode: String(process.env.REGISTRATION_INVITE_CODE || "").trim()
    };
  };

  const setRegistrationPolicy = ({ mode, inviteCode } = {}) => {
    const nextMode = String(mode || "").trim().toLowerCase();
    if (!ALLOWED_REG_MODES.has(nextMode)) return { error: "不支持的注册模式" };
    const nextCode = String(inviteCode ?? "").trim();
    if (nextMode === "invite" && !nextCode) {
      const hasMulti = Boolean(db.prepare("SELECT 1 FROM invite_codes WHERE enabled = 1 LIMIT 1").get());
      if (!hasMulti) return { error: "邀请码模式下请填写全局邀请码，或先在「邀请码」面板创建有效邀请码" };
    }
    const saved = { mode: nextMode, inviteCode: nextCode };
    db.prepare(`
      INSERT INTO kv_store (key, value_json) VALUES ('registration_policy', ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
    `).run(JSON.stringify(saved));
    return saved;
  };

  const verifyRegistrationPolicy = (inviteCode = "") => {
    const policy = getRegistrationPolicy();
    if (policy.mode === "closed") {
      return { error: "当前已关闭自主注册，请联系管理员开通账号" };
    }
    if (policy.mode === "invite") {
      const expected = Buffer.from(policy.inviteCode || "", "utf8");
      const actual = Buffer.from(String(inviteCode || "").trim(), "utf8");
      if (!expected.length || expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        return { error: "邀请码无效，请向管理员获取正确邀请码" };
      }
    }
    return { ok: true };
  };

  const updateProfile = (userId, body = {}) => {
    const row = db.prepare("SELECT id, username, nickname, role, token_version, hide_leaderboard, avatar, preferences_json FROM users WHERE id = ?").get(String(userId || ""));
    if (!row) return { error: "账号不存在" };
    const hasNick = body.nickname !== undefined;
    const hasHide = body.hideLeaderboard !== undefined;
    const hasAvatar = body.avatar !== undefined;
    const hasPrefs = body.preferences !== undefined && body.preferences && typeof body.preferences === "object";
    if (!hasNick && !hasHide && !hasAvatar && !hasPrefs) return { error: "没有可更新的资料" };
    let nextNick = row.nickname;
    if (hasNick) {
      nextNick = String(body.nickname || "").trim();
      if (!nextNick || nextNick.length > 24) return { error: "昵称需为 1-24 个字符" };
    }
    let nextAvatar = String(row.avatar || "");
    if (hasAvatar) {
      nextAvatar = String(body.avatar || "").trim();
      if (nextAvatar && !/^\/uploads\/[a-zA-Z0-9._-]+$/.test(nextAvatar)) return { error: "头像路径格式无效" };
    }
    const nextHide = hasHide ? (body.hideLeaderboard === true ? 1 : 0) : Number(row.hide_leaderboard || 0);
    const nextPrefs = hasPrefs ? sanitizeUserPreferences(body.preferences, row.preferences_json) : sanitizeUserPreferences(row.preferences_json);
    db.prepare("UPDATE users SET nickname = ?, hide_leaderboard = ?, avatar = ?, preferences_json = ? WHERE id = ?")
      .run(nextNick, nextHide, nextAvatar, JSON.stringify(nextPrefs), row.id);
    return {
      user: {
        id: row.id, username: row.username, nickname: nextNick,
        role: row.role || "student", tokenVersion: Number(row.token_version || 1),
        hideLeaderboard: Boolean(nextHide), avatar: nextAvatar, preferences: nextPrefs
      }
    };
  };

  const getEggs = (userId) => getUserEggsInDb(db, userId);
  const syncEggs = (userId, patch) => syncUserEggsInDb(db, userId, patch);

  const adminUpdateUser = (userId, { nickname, username, groupName, orgId } = {}) => {
    const row = db.prepare("SELECT id, username, nickname, group_name, org_id, role, token_version FROM users WHERE id = ?").get(String(userId || ""));
    if (!row) return { error: "账号不存在" };
    const nextNick = nickname !== undefined ? String(nickname || "").trim() : row.nickname;
    if (!nextNick || nextNick.length > 24) return { error: "昵称需为 1-24 个字符" };
    const orgRes = (orgId !== undefined || groupName !== undefined)
      ? resolveOrgAssignment(db, { orgId, groupName })
      : { orgId: String(row.org_id || ""), groupName: String(row.group_name || "") };
    if (orgRes.error) return orgRes;
    let nextName = row.username;
    if (username !== undefined) {
      const cleanName = String(username || "").trim();
      if (!isValidUsername(cleanName)) return { error: "用户名格式无效或为系统保留名" };
      if (db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?").get(cleanName, row.id)) return { error: "用户名已存在" };
      nextName = cleanName;
    }
    db.prepare("UPDATE users SET username = ?, nickname = ?, group_name = ?, org_id = ? WHERE id = ?").run(nextName, nextNick, orgRes.groupName, orgRes.orgId, row.id);
    return { user: { id: row.id, username: nextName, nickname: nextNick, groupName: orgRes.groupName, orgId: orgRes.orgId, role: row.role || "student", tokenVersion: Number(row.token_version || 1) } };
  };

  const adminClearUserProgress = (userId) => {
    const row = db.prepare("SELECT id FROM users WHERE id = ?").get(String(userId || ""));
    if (!row) return { error: "账号不存在" };
    withTx(db, () => {
      db.prepare("DELETE FROM user_progress WHERE user_id = ?").run(row.id);
      db.prepare("DELETE FROM user_daily_stats WHERE user_id = ?").run(row.id);
    });
    return { ok: true };
  };

  const deleteWrongStats = ({ bankId = "", questionId = "" } = {}) => {
    const cleanBank = bankId ? sanitizeId(bankId) : "";
    const cleanQid = String(questionId || "").trim();
    const res = cleanBank && cleanQid
      ? db.prepare("DELETE FROM question_wrong_stats WHERE bank_id = ? AND question_id = ?").run(cleanBank, cleanQid)
      : (cleanBank ? db.prepare("DELETE FROM question_wrong_stats WHERE bank_id = ?").run(cleanBank)
        : (cleanQid ? db.prepare("DELETE FROM question_wrong_stats WHERE question_id = ?").run(cleanQid)
          : db.prepare("DELETE FROM question_wrong_stats").run()));
    if ((!cleanBank && !cleanQid) || !db.prepare("SELECT 1 FROM question_wrong_stats LIMIT 1").get()) {
      db.prepare("INSERT INTO kv_store (key, value_json) VALUES ('wrong_stats_manual_reset', 'true') ON CONFLICT(key) DO UPDATE SET value_json = 'true'").run();
    }
    return { ok: true, removed: Number(res.changes || 0) };
  };

  const batchCreateUsers = (opts) => runBatchCreateUsers(db, hashPassword, opts);
  const batchCreateRoster = (opts, allowedOrgSet = null) => batchCreateUsersFromRoster(db, hashPassword, opts, allowedOrgSet);
  const adminBatchUsers = (opts, actorUserId = "", allowedOrgSet = null, strictDescSet = null) => adminBatchOperateUsers(db, hashPassword, opts, actorUserId, allowedOrgSet, strictDescSet);

  const checkSessionActive = (sid, userId, req) => {
    if (!isSessionActive(dataDir, sid, userId)) return false;
    touchSession(dataDir, sid, req ? getClientIp(req) : "");
    return true;
  };

  return {
    register, registerAsync, batchCreateUsers, batchCreateRoster, adminBatchUsers, authenticate, authenticateAsync, getUserById, checkSessionActive,
    loadProgress, saveBankProgress, getStatsAndLeaderboard, getApiKey, rotateApiKey, changePassword, updateProfile, getEggs, syncEggs, listUsers,
    listUserGroups, adminResetPassword, adminUpdateUser, adminUpdateRole, adminSetDisabled, adminClearUserProgress, adminDeleteUser, deleteWrongStats,
    getRegistrationPolicy, setRegistrationPolicy, verifyRegistrationPolicy
  };
};
