import crypto from "node:crypto";
import { withTx } from "../core/db.mjs";
import { attachOrgMetaToUsers, getDescendantOrgIds, loadOrgGraph, resolveOrgAssignment, resolveOrgByPathOrName } from "./org-store.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";

const NAME_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5]{2,24}$/;
const RESERVED_USERNAMES = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf"]);
export const isValidUsername = (name) => NAME_RE.test(name) && !RESERVED_USERNAMES.has(name);
const PREFIX_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5]{0,16}$/;
const MAX_SEQ_RAW_LEN = 32;
const splitSeqToken = (raw) => {
  const s = String(raw ?? "").trim();
  if (!s || s.length > MAX_SEQ_RAW_LEN) return null;
  let i = s.length;
  while (i > 0 && s.charCodeAt(i - 1) >= 48 && s.charCodeAt(i - 1) <= 57) i -= 1;
  if (i === s.length) return null;
  return [s.slice(0, i), s.slice(i)];
};
const PASS_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";

export const genRandomPassword = (len = 6) => {
  const bytes = crypto.randomBytes(len);
  return [...bytes].map((b) => PASS_CHARS[b % PASS_CHARS.length]).join("");
};

const formatSeqNum = (num, padWidth) =>
  (padWidth > 0 ? String(num).padStart(padWidth, "0") : String(num));

const parseSeqRange = (prefix, startRaw, endRaw) => {
  const sParts = splitSeqToken(startRaw);
  const eParts = splitSeqToken(endRaw);
  if (!sParts || !eParts) {
    return { error: "起止学号/编号需在 32 字符以内且以连续数字结尾（如 20240715B0101 或 100）" };
  }
  const [startHead, startDigits] = sParts;
  const [endHead, endDigits] = eParts;
  if (startHead !== endHead) {
    return { error: "起止学号/编号的前缀部分不一致，请保持前面字符相同、仅末尾数字递增" };
  }
  const start = BigInt(startDigits);
  const end = BigInt(endDigits);
  if (start > end) return { error: "起始学号/编号不能大于结束学号/编号" };
  if (end - start + 1n > 300n) return { error: "单次最多批量生成 300 个账号" };

  const padWidth = startDigits.length > 1 && startDigits.startsWith("0") ? startDigits.length : 0;
  const effectivePrefix = `${prefix}${startHead}`;
  const firstUser = `${effectivePrefix}${formatSeqNum(start, padWidth)}`;
  const lastUser = `${effectivePrefix}${formatSeqNum(end, padWidth)}`;
  if (!NAME_RE.test(firstUser) || !NAME_RE.test(lastUser)) {
    return { error: "生成的用户名需为 2-24 位中英文、数字或下划线" };
  }
  return { effectivePrefix, start, end, padWidth, firstUser, lastUser };
};

const validateBatchInput = (payload = {}) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const prefix = String(p.prefix ?? "").trim();
  if (!PREFIX_RE.test(prefix)) return { error: "用户名前缀仅支持 0-16 位中英文、数字或下划线" };
  const range = parseSeqRange(prefix, p.startNum, p.endNum);
  if (range.error) return { error: range.error };

  const passwordMode = ["fixed", "random", "same"].includes(p.passwordMode) ? p.passwordMode : "fixed";
  const fixedPassword = String(p.fixedPassword ?? "");
  if (passwordMode === "fixed" && fixedPassword.length < 4) {
    return { error: "统一初始密码至少 4 位" };
  }
  if (passwordMode === "same" && (range.firstUser.length < 4 || range.lastUser.length < 4)) {
    return { error: "密码与用户名相同时，用户名需至少 4 位；如 100-199 请选择统一密码或随机密码" };
  }

  return {
    ...range,
    nicknamePrefix: String(p.nicknamePrefix ?? "").trim().slice(0, 16),
    groupName: String(p.groupName ?? "").trim().slice(0, 32),
    orgId: p.orgId !== undefined ? String(p.orgId || "").trim() : undefined,
    passwordMode,
    fixedPassword,
    role: p.role === "admin" ? "admin" : "student",
    mustChangePassword: p.mustChangePassword !== false
  };
};

/** 连续编号/学号批量创建用户账号（事务内执行，自动跳过重名账号） */
export const batchCreateUsers = (db, hashPassword, payload = {}) => {
  const parsed = validateBatchInput(payload);
  if (parsed.error) return { error: parsed.error };
  const { effectivePrefix, nicknamePrefix, start, end, padWidth, passwordMode, fixedPassword, role, mustChangePassword } = parsed;
  const orgRes = resolveOrgAssignment(db, { orgId: parsed.orgId, groupName: parsed.groupName });
  if (orgRes.error) return orgRes;
  const { orgId, groupName } = orgRes;
  const now = shanghaiNowIso();
  const accounts = [];
  const skipped = [];

  withTx(db, () => {
    const existing = new Set(db.prepare("SELECT LOWER(username) AS uname FROM users").all().map((r) => r.uname));
    const stmt = db.prepare(`
      INSERT INTO users (id, username, nickname, group_name, org_id, role, salt, password_hash, must_change_password, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (let i = start; i <= end; i += 1n) {
      const seq = formatSeqNum(i, padWidth);
      const username = `${effectivePrefix}${seq}`;
      if (existing.has(username.toLowerCase())) {
        skipped.push(username);
        continue;
      }
      const nickname = (nicknamePrefix ? `${nicknamePrefix}${seq}` : username).slice(0, 24);
      const password = passwordMode === "random" ? genRandomPassword(6) : (passwordMode === "same" ? username : fixedPassword);
      const salt = crypto.randomBytes(16).toString("hex");
      const id = `u_${crypto.randomUUID().slice(0, 8)}`;
      stmt.run(id, username, nickname, groupName, orgId, role, salt, hashPassword(password, salt), mustChangePassword ? 1 : 0, now);
      existing.add(username.toLowerCase());
      accounts.push({ id, username, nickname, groupName, orgId, password, role });
    }
  });
  return { ok: true, createdCount: accounts.length, skippedCount: skipped.length, accounts, skipped };
};

/** 按花名册清单（非连续学号/姓名/班级或四级路径）批量创建账号 */
export const batchCreateUsersFromRoster = (db, hashPassword, payload = {}, allowedOrgSet = null) => {
  const entries = Array.isArray(payload.entries) ? payload.entries : [];
  if (!entries.length) return { error: "花名册为空，请至少提供 1 条账号记录" };
  if (entries.length > 300) return { error: "单次花名册导入最多 300 人" };
  const passwordMode = ["fixed", "random", "same"].includes(payload.passwordMode) ? payload.passwordMode : "random";
  const fixedPassword = String(payload.fixedPassword ?? "");
  if (passwordMode === "fixed" && fixedPassword.length < 4) return { error: "统一初始密码至少 4 位" };
  const defaultOrg = payload.orgId
    ? resolveOrgAssignment(db, { orgId: payload.orgId })
    : resolveOrgByPathOrName(db, payload.groupName || "", { allowCreate: !allowedOrgSet, allowedOrgSet });
  if (defaultOrg.error) return defaultOrg;
  if (allowedOrgSet && defaultOrg.orgId && !allowedOrgSet.has(defaultOrg.orgId)) {
    return { error: "分级管理员只能向管辖组织内导入花名册" };
  }
  const role = (!allowedOrgSet && payload.role === "admin") ? "admin" : "student";
  const mustChangePassword = payload.mustChangePassword !== false;
  const now = shanghaiNowIso();
  const accounts = [];
  const skipped = [];
  const invalid = [];

  withTx(db, () => {
    const existing = new Set(db.prepare("SELECT LOWER(username) AS uname FROM users").all().map((r) => r.uname));
    const stmt = db.prepare(`
      INSERT INTO users (id, username, nickname, group_name, org_id, role, salt, password_hash, must_change_password, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of entries) {
      const username = String(item?.username || "").trim();
      if (!isValidUsername(username)) {
        invalid.push(username || "（空用户名）");
        continue;
      }
      if (existing.has(username.toLowerCase())) {
        skipped.push(username);
        continue;
      }
      const nickname = String(item?.nickname || username).trim().slice(0, 24) || username;
      let itemOrg = defaultOrg;
      if (item?.orgId) {
        itemOrg = resolveOrgAssignment(db, { orgId: item.orgId });
        if (!itemOrg.error && allowedOrgSet && !allowedOrgSet.has(itemOrg.orgId)) itemOrg = { error: "越权" };
      } else if (item?.groupName !== undefined && String(item.groupName).trim()) {
        itemOrg = resolveOrgByPathOrName(db, item.groupName, { allowCreate: !allowedOrgSet, allowedOrgSet });
      }
      if (itemOrg.error || (allowedOrgSet && (!itemOrg.orgId || !allowedOrgSet.has(itemOrg.orgId)))) { invalid.push(username); continue; }
      const { orgId, groupName } = itemOrg;
      const customPwd = String(item?.password || "").trim();
      const password = customPwd.length >= 4
        ? customPwd
        : (passwordMode === "same" && username.length >= 4 ? username : (passwordMode === "fixed" ? fixedPassword : genRandomPassword(6)));
      const salt = crypto.randomBytes(16).toString("hex");
      const id = `u_${crypto.randomUUID().slice(0, 8)}`;
      stmt.run(id, username, nickname, groupName, orgId, role, salt, hashPassword(password, salt), mustChangePassword ? 1 : 0, now);
      existing.add(username.toLowerCase());
      accounts.push({ id, username, nickname, groupName, orgId, password, role });
    }
  });
  return { ok: true, createdCount: accounts.length, skippedCount: skipped.length, invalidCount: invalid.length, accounts, skipped, invalid };
};

/** 清理被删除用户在 kv_store['user_seen_updates'] 中的残留记录 */
export const pruneUserSeenUpdates = (db, userIds = []) => {
  if (!userIds.length) return;
  const kv = db.prepare("SELECT value_json FROM kv_store WHERE key = 'user_seen_updates'").get();
  if (!kv) return;
  try {
    const map = JSON.parse(kv.value_json || "{}");
    let changed = false;
    for (const uid of userIds) {
      if (Object.prototype.hasOwnProperty.call(map, uid)) { delete map[uid]; changed = true; }
    }
    if (changed) db.prepare("UPDATE kv_store SET value_json = ? WHERE key = 'user_seen_updates'").run(JSON.stringify(map));
  } catch { /* ignore */ }
};

/** 管理员批量维护账号（改班级、强制改密、冻结/解封、批量重置密码、删除） */
export const adminBatchOperateUsers = (db, hashPassword, payload = {}, actorUserId = "", allowedOrgSet = null, strictDescSet = null) => {
  const ids = [...new Set((Array.isArray(payload.ids) ? payload.ids : []).map((x) => String(x || "").trim()).filter(Boolean))];
  if (!ids.length) return { error: "请先勾选需要操作的账号" };
  const action = String(payload.action || "").trim();
  const allowed = new Set(["set_group", "disable", "enable", "force_pwd", "reset_password", "delete"]);
  if (!allowed.has(action)) return { error: "不支持的批量账号操作" };
  const targetOrg = action === "set_group"
    ? resolveOrgAssignment(db, { orgId: payload.orgId, groupName: payload.groupName })
    : null;
  if (targetOrg?.error) return targetOrg;
  if (action === "set_group" && allowedOrgSet && (!targetOrg.orgId || !allowedOrgSet.has(targetOrg.orgId))) {
    return { error: "分级管理员只能将学员调入自己管辖的组织/班级" };
  }

  let affected = 0;
  const resetResults = [];
  const deletedIds = [];
  withTx(db, () => {
    const availAdmins = () => db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND disabled = 0").get().cnt;
    for (const id of ids) {
      const row = db.prepare("SELECT id, username, nickname, role, disabled, org_id, group_name FROM users WHERE id = ?").get(id);
      if (!row) continue;
      if (allowedOrgSet) {
        if (row.role === "admin" || !row.org_id || !allowedOrgSet.has(row.org_id)) continue;
        if (actorUserId && row.id === actorUserId) continue;
        const managed = db.prepare("SELECT org_id FROM org_managers WHERE user_id = ?").all(row.id);
        if (managed.some((m) => !(strictDescSet && strictDescSet.has(String(m.org_id || ""))))) continue;
      }
      if ((action === "disable" || action === "delete") && actorUserId && row.id === actorUserId) continue;
      if ((action === "disable" || action === "delete") && row.role === "admin" && !row.disabled && availAdmins() <= 1) continue;

      if (action === "set_group") {
        db.prepare("UPDATE users SET group_name = ?, org_id = ? WHERE id = ?").run(targetOrg.groupName, targetOrg.orgId, id);
        affected += 1;
      } else if (action === "disable") {
        db.prepare("UPDATE users SET disabled = 1, token_version = token_version + 1 WHERE id = ?").run(id);
        db.prepare("UPDATE user_sessions SET revoked = 1 WHERE user_id = ? AND revoked = 0").run(id);
        db.prepare("UPDATE scoped_api_keys SET enabled = 0 WHERE owner_user_id = ?").run(id);
        affected += 1;
      } else if (action === "enable") {
        db.prepare("UPDATE users SET disabled = 0 WHERE id = ?").run(id);
        affected += 1;
      } else if (action === "force_pwd") {
        db.prepare("UPDATE users SET must_change_password = 1 WHERE id = ?").run(id);
        affected += 1;
      } else if (action === "reset_password") {
        const pwd = payload.passwordMode === "fixed" && String(payload.password || "").length >= 4 ? String(payload.password) : genRandomPassword(6);
        const salt = crypto.randomBytes(16).toString("hex");
        const mustChange = payload.mustChangePassword === false ? 0 : 1;
        db.prepare("UPDATE users SET salt = ?, password_hash = ?, has_password = 1, must_change_password = ?, token_version = token_version + 1 WHERE id = ?")
          .run(salt, hashPassword(pwd, salt), mustChange, id);
        db.prepare("UPDATE user_sessions SET revoked = 1 WHERE user_id = ? AND revoked = 0").run(id);
        db.prepare("UPDATE scoped_api_keys SET enabled = 0 WHERE owner_user_id = ?").run(id);
        resetResults.push({ id: row.id, username: row.username, nickname: row.nickname, groupName: row.group_name || "", role: row.role || "student", password: pwd });
        affected += 1;
      } else if (action === "delete") {
        db.prepare("DELETE FROM users WHERE id = ?").run(id);
        db.prepare("DELETE FROM user_sessions WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM user_trusted_devices WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM user_passkeys WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM user_oauth_identities WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM auth_challenges WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM user_subjects WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM subject_managers WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM org_permission_requests WHERE target_user_id = ? OR requester_user_id = ?").run(id, id);
        db.prepare("DELETE FROM exam_sessions WHERE user_id = ?").run(id);
        db.prepare("DELETE FROM scoped_api_keys WHERE owner_user_id = ?").run(id);
        deletedIds.push(id);
        affected += 1;
      }
    }
    pruneUserSeenUpdates(db, deletedIds);
  });
  return { ok: true, action, affected, ...(resetResults.length ? { accounts: resetResults } : {}) };
};

/** 服务端分页与组织过滤查询账号列表（支持按 ID / 用户名 / 昵称 / 班级 / 第三方邮箱与用户名反查，及登录方式筛选） */
export const listUsersPaged = (db, { page = 1, pageSize = 30, role = "", orgId = "", keyword = "", authFilter = "", allowedOrgSet = null, lastMap = {} } = {}) => {
  const safeSize = Math.min(200, Math.max(1, Math.trunc(Number(pageSize || 30))));
  const safePage = Math.max(1, Math.trunc(Number(page || 1)));
  const conds = [];
  const params = [];
  if (allowedOrgSet) {
    const ids = [...allowedOrgSet];
    if (!ids.length) return { users: [], total: 0, page: 1, pageSize: safeSize, stats: { total: 0, adminCount: 0, studentCount: 0, disabledCount: 0 } };
    conds.push(`role != 'admin' AND org_id IN (${ids.map(() => "?").join(",")})`);
    params.push(...ids);
  }
  const baseWhere = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const stRow = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS adminCnt, SUM(CASE WHEN disabled = 1 THEN 1 ELSE 0 END) AS disCnt FROM users ${baseWhere}`).get(...params);
  const stats = {
    total: Number(stRow?.total || 0),
    adminCount: Number(stRow?.adminCnt || 0),
    studentCount: Number(stRow?.total || 0) - Number(stRow?.adminCnt || 0),
    disabledCount: Number(stRow?.disCnt || 0)
  };
  if (role === "admin" || role === "student") { conds.push("role = ?"); params.push(role); }
  if (orgId === "__NONE__") {
    conds.push("(org_id = '' AND group_name = '')");
  } else if (orgId) {
    const subIds = getDescendantOrgIds(loadOrgGraph(db), orgId, true);
    if (!subIds.length) conds.push("1 = 0");
    else { conds.push(`org_id IN (${subIds.map(() => "?").join(",")})`); params.push(...subIds); }
  }
  const kw = String(keyword || "").trim().toLowerCase();
  if (kw) {
    const like = `%${kw}%`;
    conds.push(`(LOWER(id) = ? OR LOWER(student_no) = ? OR LOWER(student_no) LIKE ? OR LOWER(username) LIKE ? OR LOWER(nickname) LIKE ? OR LOWER(group_name) LIKE ? OR EXISTS (
      SELECT 1 FROM user_oauth_identities oi
      WHERE oi.user_id = users.id AND (LOWER(oi.provider_uid) = ? OR LOWER(oi.provider_email) LIKE ? OR LOWER(oi.provider_username) LIKE ? OR LOWER(oi.provider_name) LIKE ?)
    ))`);
    params.push(kw, kw, like, like, like, like, kw, like, like, like);
  }
  const af = String(authFilter || "").trim().toLowerCase();
  if (af === "passkey") conds.push("EXISTS (SELECT 1 FROM user_passkeys pk WHERE pk.user_id = users.id)");
  else if (af === "oauth") conds.push("EXISTS (SELECT 1 FROM user_oauth_identities oi WHERE oi.user_id = users.id)");
  else if (af === "no_password") conds.push("COALESCE(has_password, 1) = 0");
  else if (["qq", "github", "microsoft", "oidc"].includes(af)) {
    conds.push("EXISTS (SELECT 1 FROM user_oauth_identities oi WHERE oi.user_id = users.id AND oi.provider = ?)");
    params.push(af);
  }
  const fullWhere = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM users ${fullWhere}`).get(...params)?.cnt || 0);
  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const finalPage = Math.min(safePage, totalPages);
  const rows = db.prepare(`
    SELECT id, username, nickname, group_name, org_id, role, student_no, disabled, must_change_password, COALESCE(has_password, 1) AS has_password, locked_until, totp_enabled, created_at
    FROM users ${fullWhere} ORDER BY created_at DESC LIMIT ? OFFSET ?
  `).all(...params, safeSize, (finalPage - 1) * safeSize).map((r) => ({
    id: r.id, username: r.username, nickname: r.nickname, groupName: String(r.group_name || ""),
    orgId: String(r.org_id || ""), role: r.role || "student", studentNo: String(r.student_no || ""), disabled: Boolean(r.disabled),
    mustChangePassword: Boolean(r.must_change_password), hasPassword: Boolean(r.has_password),
    lockedUntil: r.locked_until && Date.parse(r.locked_until) > Date.now() ? r.locked_until : "",
    totpEnabled: Boolean(r.totp_enabled), createdAt: r.created_at
  }));
  const pageIds = rows.map((r) => r.id);
  const pkMap = new Map();
  const oaMap = new Map();
  if (pageIds.length) {
    const ph = pageIds.map(() => "?").join(",");
    for (const r of db.prepare(`SELECT user_id, COUNT(*) AS cnt FROM user_passkeys WHERE user_id IN (${ph}) GROUP BY user_id`).all(...pageIds)) {
      pkMap.set(r.user_id, Number(r.cnt || 0));
    }
    for (const r of db.prepare(`SELECT user_id, provider FROM user_oauth_identities WHERE user_id IN (${ph}) ORDER BY created_at ASC`).all(...pageIds)) {
      if (!oaMap.has(r.user_id)) oaMap.set(r.user_id, []);
      oaMap.get(r.user_id).push(r.provider);
    }
  }
  const enriched = attachOrgMetaToUsers(db, rows).map((u) => ({
    ...u,
    authSummary: { hasPassword: u.hasPassword, passkeyCount: pkMap.get(u.id) || 0, oauthProviders: oaMap.get(u.id) || [] },
    lastLogin: lastMap[u.id] || null
  }));
  return { users: enriched, total, page: finalPage, pageSize: safeSize, totalPages, stats };
};
