import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { buildOrgPathInfo, loadOrgGraph, resolveOrgAssignment } from "./org-store.mjs";
import { getSecurityPolicy, recordSecurityEvent } from "../services/security-policy.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";
import { computeHardwareHashes } from "../services/device-intel.mjs";
import { attachDeviceProfilesToRows } from "./device-profile-store.mjs";

const TOUCH_THROTTLE_MS = 60 * 1000;
const touchCache = new Map();
const ALLOWED_ACTIVITY_MODES = new Set(["practice", "recite", "exam", "search", "manage", "browse"]);
export const clearSessionTouchCache = () => { touchCache.clear(); };

/** 清理已过期/已吊销会话、过期自动封禁规则、过期 IP 地理缓存与孤儿设备记录 */
export const cleanupSecurityTables = (db) => {
  const nowIso = shanghaiNowIso();
  const nowMs = Date.now();
  let removedSessions = 0;
  let removedRules = 0;
  let removedGeo = 0;
  try {
    removedSessions = Number(db.prepare(`
      DELETE FROM user_sessions
      WHERE revoked = 1 OR expires_at <= ?
         OR (user_id != '__admin_password__' AND user_id NOT IN (SELECT id FROM users))
    `).run(nowIso).changes || 0);
    removedRules = Number(db.prepare("DELETE FROM ip_rules WHERE expires_at != '' AND expires_at <= ?").run(nowIso).changes || 0);
    removedGeo = Number(db.prepare("DELETE FROM ip_geo_cache WHERE expires_at > 0 AND expires_at <= ?").run(nowMs).changes || 0);
    db.prepare("DELETE FROM user_trusted_devices WHERE user_id NOT IN (SELECT id FROM users)").run();
  } catch { /* ignore */ }
  return { removedSessions, removedRules, removedGeo };
};

const safeJson = (raw, fb = {}) => {
  try { return JSON.parse(raw || ""); } catch { return fb; }
};

/** 创建在线会话并按策略执行同号最大并发数限制 */
export const createUserSession = (dataDir, {
  user, ip = "", netType = "", location = "", telemetry = {}, ttlMs = 7 * 24 * 60 * 60 * 1000
} = {}) => {
  const db = getDb(dataDir);
  const policy = getSecurityPolicy(dataDir).sessions;
  const sid = `ses_${crypto.randomUUID().slice(0, 12)}`;
  const now = shanghaiNowIso();
  const expiresAt = formatShanghaiIso(new Date(Date.now() + ttlMs));
  db.prepare(`
    INSERT INTO user_sessions (
      id, user_id, username, nickname, role, device_id, device_type, device_model,
      os_detail, browser_detail, device_summary, ip, net_type, location, client_meta_json,
      created_at, last_seen_at, expires_at, revoked
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
  `).run(
    sid, String(user.id || ""), String(user.username || ""), String(user.nickname || ""),
    String(user.role || user.userRole || "student"),
    String(telemetry.deviceId || ""), String(telemetry.deviceType || ""), String(telemetry.deviceModel || ""),
    String(telemetry.osDetail || ""), String(telemetry.browserDetail || ""), String(telemetry.deviceSummary || ""),
    String(ip || ""), String(netType || ""), String(location || ""),
    JSON.stringify(telemetry.clientMeta || {}), now, now, expiresAt
  );

  const maxConc = Number(policy.maxConcurrentPerUser || 0);
  if (maxConc > 0 && user.id) {
    const others = db.prepare(`
      SELECT id FROM user_sessions
      WHERE user_id = ? AND id != ? AND revoked = 0 AND expires_at > ?
      ORDER BY created_at DESC, rowid DESC
    `).all(String(user.id), sid, now);
    const keepOthers = Math.max(0, maxConc - 1);
    if (others.length > keepOthers) {
      const stmt = db.prepare("UPDATE user_sessions SET revoked = 1 WHERE id = ?");
      for (const r of others.slice(keepOthers)) stmt.run(r.id);
    }
  }
  return { sessionId: sid, expiresAt };
};

export const isSessionActive = (dataDir, sessionId, userId = "") => {
  if (!sessionId) return true;
  try {
    const row = getDb(dataDir).prepare("SELECT user_id, revoked, expires_at FROM user_sessions WHERE id = ?").get(String(sessionId));
    if (!row || row.revoked) return false;
    if (userId && row.user_id !== String(userId)) return false;
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return false;
    return true;
  } catch {
    return false;
  }
};

export const touchSession = (dataDir, sessionId, ip = "") => {
  if (!sessionId) return;
  const nowMs = Date.now();
  const prev = touchCache.get(sessionId) || 0;
  if (nowMs - prev < TOUCH_THROTTLE_MS) return;
  touchCache.set(sessionId, nowMs);
  if (touchCache.size > 3000) touchCache.clear();
  try {
    getDb(dataDir).prepare("UPDATE user_sessions SET last_seen_at = ?, ip = CASE WHEN ? != '' THEN ? ELSE ip END WHERE id = ? AND revoked = 0")
      .run(shanghaiNowIso(), ip, ip, String(sessionId));
  } catch { /* ignore */ }
};

export const recordSessionActivity = (dataDir, sessionId, { mode = "browse", label = "", deltaSeconds = 0, ip = "", enforceWallClock = process.env.NODE_ENV !== "test" } = {}) => {
  if (!sessionId) return { ok: false };
  const safeMode = ALLOWED_ACTIVITY_MODES.has(mode) ? mode : "browse";
  let delta = Math.max(0, Math.min(120, Math.trunc(Number(deltaSeconds || 0))));
  const cleanLabel = String(label || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 40);
  try {
    const db = getDb(dataDir);
    const row = db.prepare("SELECT created_at, active_seconds, activity_stats_json FROM user_sessions WHERE id = ? AND revoked = 0").get(String(sessionId));
    if (!row) return { ok: false };
    const createdMs = Date.parse(row.created_at || "");
    const curActive = Math.max(0, Number(row.active_seconds || 0));
    if (enforceWallClock && Number.isFinite(createdMs) && delta > 0) {
      const maxActive = Math.max(120, Math.floor((Date.now() - createdMs) / 1000) + 120);
      delta = Math.max(0, Math.min(delta, maxActive - curActive));
    }
    const stats = safeJson(row.activity_stats_json, {});
    if (delta > 0) stats[safeMode] = Math.max(0, Number(stats[safeMode] || 0)) + delta;
    const nextActive = curActive + delta;
    db.prepare(`
      UPDATE user_sessions
      SET last_seen_at = ?, active_seconds = ?, last_activity = ?, last_activity_label = ?,
          activity_stats_json = ?, ip = CASE WHEN ? != '' THEN ? ELSE ip END
      WHERE id = ? AND revoked = 0
    `).run(shanghaiNowIso(), nextActive, safeMode, cleanLabel, JSON.stringify(stats), ip, ip, String(sessionId));
    touchCache.set(sessionId, Date.now());
    return { ok: true, activeSeconds: nextActive, activityStats: stats };
  } catch {
    return { ok: false };
  }
};

const mergeClientMetaPatch = (prev = {}, next = {}) => {
  const merged = { ...prev };
  let changed = false;
  for (const [k, v] of Object.entries(next || {})) {
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
    const cur = merged[k];
    const curEmpty = cur === undefined || cur === null || cur === "" || cur === 0 || (Array.isArray(cur) && !cur.length);
    if (curEmpty) {
      merged[k] = v;
      changed = true;
    }
  }
  return { merged, changed };
};

/** 登录后异步探测就绪回填：仅允许会话创建后 120 秒内补齐一次硬件画像，防止事后伪造污染历史登录轨迹 */
export const enrichSessionClientMeta = (dataDir, sessionId, telemetry) => {
  if (!sessionId || !telemetry?.clientMeta) return { updated: false };
  try {
    const db = getDb(dataDir);
    const row = db.prepare("SELECT created_at, device_type, device_model, os_detail, client_meta_json FROM user_sessions WHERE id = ? AND revoked = 0").get(String(sessionId));
    if (!row) return { updated: false };
    const createdMs = Date.parse(row.created_at || "");
    if (Number.isFinite(createdMs) && Date.now() - createdMs > 120_000) return { updated: false };
    const prevMeta = safeJson(row.client_meta_json, {});
    const { merged, changed } = mergeClientMetaPatch(prevMeta, telemetry.clientMeta);
    if (!changed) return { updated: false };
    const hashes = computeHardwareHashes({
      deviceType: row.device_type || telemetry.deviceType,
      deviceModel: row.device_model || telemetry.deviceModel,
      osDetail: row.os_detail || telemetry.osDetail,
      userAgent: telemetry.ua || "",
      clientMeta: merged
    });
    if (hashes.hardwareHash) merged.hardwareHash = hashes.hardwareHash;
    if (hashes.similarHash) merged.similarHash = hashes.similarHash;
    const json = JSON.stringify(merged);
    db.prepare("UPDATE user_sessions SET client_meta_json = ? WHERE id = ?").run(json, String(sessionId));

    const logRow = db.prepare("SELECT id, client_meta_json, risk_flags_json FROM login_logs WHERE session_id = ? ORDER BY created_at DESC LIMIT 1").get(String(sessionId));
    if (logRow) {
      const logPrev = safeJson(logRow.client_meta_json, {});
      const logMerged = { ...logPrev, ...merged, ...(logPrev.proxyChain ? { proxyChain: logPrev.proxyChain } : {}) };
      const oldFlags = safeJson(logRow.risk_flags_json, []);
      const nextFlags = [...new Set([...oldFlags, ...(telemetry.hardwareAnomalies || [])])];
      db.prepare("UPDATE login_logs SET client_meta_json = ?, risk_flags_json = ? WHERE id = ?")
        .run(JSON.stringify(logMerged), JSON.stringify(nextFlags), logRow.id);
    }
    return { updated: true, hardwareHash: merged.hardwareHash || "" };
  } catch {
    return { updated: false };
  }
};

export const getSessionDeviceId = (dataDir, sessionId) => {
  if (!dataDir || !sessionId) return "";
  try {
    const row = getDb(dataDir).prepare("SELECT device_id FROM user_sessions WHERE id = ? AND revoked = 0").get(String(sessionId));
    return String(row?.device_id || "").trim();
  } catch {
    return "";
  }
};

export const listActiveSessions = (dataDir, { userId = "", limit = 200 } = {}) => {
  const db = getDb(dataDir);
  const now = shanghaiNowIso();
  const nowMs = Date.now();
  const clauses = ["revoked = 0", "expires_at > ?"];
  const params = [now];
  if (userId) { clauses.push("user_id = ?"); params.push(String(userId)); }
  const sessions = db.prepare(`
    SELECT * FROM user_sessions WHERE ${clauses.join(" AND ")} ORDER BY last_seen_at DESC LIMIT ?
  `).all(...params, Math.min(300, Math.max(1, Number(limit || 200)))).map((r) => {
    const createdMs = Date.parse(r.created_at || "");
    const seenMs = Date.parse(r.last_seen_at || r.created_at || "");
    const aliveSeconds = Number.isFinite(createdMs) ? Math.max(0, Math.floor((nowMs - createdMs) / 1000)) : 0;
    const idleSeconds = Number.isFinite(seenMs) ? Math.max(0, Math.floor((nowMs - seenMs) / 1000)) : 0;
    const activeSeconds = Math.min(aliveSeconds, Math.max(0, Number(r.active_seconds || 0)));
    const activeRatio = aliveSeconds > 0 ? Math.min(100, Math.round((activeSeconds / aliveSeconds) * 100)) : 0;
    return {
      id: r.id, userId: r.user_id, username: r.username, nickname: r.nickname, role: r.role,
      deviceId: r.device_id, deviceType: r.device_type, deviceModel: r.device_model,
      osDetail: r.os_detail, browserDetail: r.browser_detail, deviceSummary: r.device_summary,
      ip: r.ip, netType: r.net_type, location: r.location,
      clientMeta: safeJson(r.client_meta_json, {}),
      createdAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: r.expires_at,
      aliveSeconds, idleSeconds, activeSeconds, activeRatio,
      lastActivity: String(r.last_activity || ""),
      lastActivityLabel: String(r.last_activity_label || ""),
      activityStats: safeJson(r.activity_stats_json, {})
    };
  });
  return attachDeviceProfilesToRows(dataDir, sessions);
};

export const revokeSession = (dataDir, sessionId, { ownerUserId = "" } = {}) => {
  const db = getDb(dataDir);
  const row = db.prepare("SELECT id, user_id FROM user_sessions WHERE id = ?").get(String(sessionId || ""));
  if (!row) return { error: "会话不存在" };
  if (ownerUserId && row.user_id !== String(ownerUserId)) return { error: "无权操作他人会话" };
  db.prepare("UPDATE user_sessions SET revoked = 1 WHERE id = ?").run(row.id);
  return { ok: true };
};

export const revokeOtherUserSessions = (dataDir, userId, keepSessionId = "") => {
  const res = getDb(dataDir).prepare("UPDATE user_sessions SET revoked = 1 WHERE user_id = ? AND id != ? AND revoked = 0")
    .run(String(userId || ""), String(keepSessionId || ""));
  return { ok: true, revoked: Number(res.changes || 0) };
};

/** 强制下线指定账号（递增 token_version + 吊销其全部活跃会话） */
export const kickUserSessions = (dataDir, userId) => {
  const db = getDb(dataDir);
  const row = db.prepare("SELECT id, username FROM users WHERE id = ?").get(String(userId || ""));
  if (!row) return { error: "账号不存在" };
  db.prepare("UPDATE users SET token_version = token_version + 1 WHERE id = ?").run(row.id);
  const res = db.prepare("UPDATE user_sessions SET revoked = 1 WHERE user_id = ? AND revoked = 0").run(row.id);
  return { ok: true, username: row.username, revokedSessions: Number(res.changes || 0) };
};

/** 全员应急下线（吊销所有在线会话并递增所有账号 token_version，支持保留多个本机会话 ID） */
export const revokeAllSessions = (dataDir, { exceptUserId = "", exceptSessionId = "", exceptSessionIds = [] } = {}) => {
  const db = getDb(dataDir);
  const keepIds = [...new Set([exceptSessionId, ...(Array.isArray(exceptSessionIds) ? exceptSessionIds : [])].filter(Boolean))];
  const res = keepIds.length
    ? db.prepare(`UPDATE user_sessions SET revoked = 1 WHERE revoked = 0 AND id NOT IN (${keepIds.map(() => "?").join(",")})`).run(...keepIds)
    : db.prepare("UPDATE user_sessions SET revoked = 1 WHERE revoked = 0").run();
  if (exceptUserId) {
    db.prepare("UPDATE users SET token_version = token_version + 1 WHERE id != ?").run(String(exceptUserId));
  } else {
    db.prepare("UPDATE users SET token_version = token_version + 1").run();
  }
  return { ok: true, revokedSessions: Number(res.changes || 0) };
};

/** 检查或绑定账号受信任设备（设备锁） */
export const verifyOrBindTrustedDevice = (dataDir, { user, telemetry, ip = "", location = "" } = {}) => {
  const policy = getSecurityPolicy(dataDir).sessions;
  const deviceId = String(telemetry?.deviceId || "").trim();
  if (!user?.id || !deviceId) return { allowed: true };
  const db = getDb(dataDir);
  const now = shanghaiNowIso();
  const label = String(telemetry.deviceSummary || telemetry.deviceModel || "未知设备").slice(0, 96);
  const existing = db.prepare("SELECT id, trusted FROM user_trusted_devices WHERE user_id = ? AND device_id = ?").get(user.id, deviceId);
  if (existing) {
    if (!existing.trusted && policy.deviceLockEnabled && user.role !== "admin") {
      return { allowed: false, reason: "该设备已被管理员取消信任，请联系管理员解绑" };
    }
    db.prepare("UPDATE user_trusted_devices SET label = ?, device_type = ?, os_detail = ?, last_ip = ?, last_seen_at = ? WHERE id = ?")
      .run(label, telemetry.deviceType || "", telemetry.osDetail || "", ip, now, existing.id);
    return { allowed: true, known: true };
  }
  const boundCount = Number(db.prepare("SELECT COUNT(*) AS cnt FROM user_trusted_devices WHERE user_id = ? AND trusted = 1").get(user.id)?.cnt || 0);
  if (policy.deviceLockEnabled && user.role !== "admin" && boundCount >= policy.maxTrustedDevices) {
    recordSecurityEvent(dataDir, {
      eventType: "device_blocked", severity: "warn", ip, location, username: user.username,
      deviceId, device: label, path: "/api/user/login",
      detail: `设备锁拦截：账号已绑定 ${boundCount}/${policy.maxTrustedDevices} 台受信任设备`
    });
    return {
      allowed: false,
      reason: `该账号已开启常用设备保护（上限 ${policy.maxTrustedDevices} 台），当前设备未授权，请联系管理员处理`
    };
  }
  db.prepare(`
    INSERT INTO user_trusted_devices (id, user_id, device_id, label, device_type, os_detail, last_ip, trusted, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(`tdv_${crypto.randomUUID().slice(0, 8)}`, user.id, deviceId, label, telemetry.deviceType || "", telemetry.osDetail || "", ip, now, now);
  return { allowed: true, boundNew: true };
};

export const listTrustedDevices = (dataDir, userId) => getDb(dataDir)
  .prepare("SELECT * FROM user_trusted_devices WHERE user_id = ? ORDER BY last_seen_at DESC")
  .all(String(userId || ""))
  .map((r) => ({
    id: r.id, userId: r.user_id, deviceId: r.device_id, label: r.label,
    deviceType: r.device_type, osDetail: r.os_detail, lastIp: r.last_ip,
    trusted: Boolean(r.trusted), createdAt: r.created_at, lastSeenAt: r.last_seen_at
  }));

export const removeTrustedDevice = (dataDir, userId, deviceRowId) => {
  const res = getDb(dataDir).prepare("DELETE FROM user_trusted_devices WHERE id = ? AND user_id = ?").run(String(deviceRowId || ""), String(userId || ""));
  return res.changes ? { ok: true } : { error: "设备记录不存在" };
};

/** 多邀请码管理（支持绑定组织/班级、次数上限、有效期） */
export const listInviteCodes = (dataDir) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  return db
    .prepare("SELECT * FROM invite_codes ORDER BY created_at DESC")
    .all()
    .map((r) => {
      const expMs = r.expires_at ? Date.parse(r.expires_at) : 0;
      const expired = Boolean(expMs && Number.isFinite(expMs) && expMs <= Date.now());
      const exhausted = Number(r.max_uses || 0) > 0 && Number(r.used_count || 0) >= Number(r.max_uses || 0);
      const orgId = String(r.org_id || "");
      const info = buildOrgPathInfo(graph, orgId);
      const grantRole = r.grant_role === "org_manager" ? "org_manager" : "member";
      const requireApproval = grantRole === "org_manager" ? true : Boolean(r.require_approval);
      let subjectIds = [];
      try { subjectIds = JSON.parse(r.subject_ids_json || "[]"); } catch { subjectIds = []; }
      return {
        id: r.id, code: r.code, groupName: info ? info.name : r.group_name, orgId,
        orgPath: info?.pathLabel || "", grantRole, requireApproval,
        subjectIds: Array.isArray(subjectIds) ? subjectIds : [], createdBy: String(r.created_by || ""),
        maxUses: Number(r.max_uses || 0),
        usedCount: Number(r.used_count || 0), expiresAt: r.expires_at || "", note: r.note || "",
        enabled: Boolean(r.enabled), expired, exhausted, createdAt: r.created_at
      };
    });
};

export const createInviteCode = (dataDir, { code = "", groupName = "", orgId, grantRole = "member", requireApproval = false, subjectIds = [], createdBy = "", maxUses = 0, expiresAt = "", note = "" } = {}) => {
  const cleanCode = String(code || "").trim() || `QS${crypto.randomBytes(12).toString("hex").toUpperCase()}`;
  if (cleanCode.length < 3 || cleanCode.length > 32) return { error: "邀请码长度需为 3-32 位" };
  const db = getDb(dataDir);
  if (db.prepare("SELECT id FROM invite_codes WHERE LOWER(code) = LOWER(?)").get(cleanCode)) {
    return { error: "该邀请码已存在" };
  }
  const orgRes = resolveOrgAssignment(db, { orgId, groupName });
  if (orgRes.error) return orgRes;
  const safeRole = grantRole === "org_manager" ? "org_manager" : "member";
  if (safeRole === "org_manager" && !orgRes.orgId) {
    return { error: "管理权限邀请码必须绑定目标组织/学院/班级节点" };
  }
  // 安全红线：任何可派生管理权限的邀请码强制要求管理员审批后生效，防止邀请码泄露导致越权
  const safeApproval = safeRole === "org_manager" ? 1 : (requireApproval ? 1 : 0);
  const safeSubjects = Array.isArray(subjectIds) ? subjectIds.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 50) : [];
  const rawExp = String(expiresAt || "").trim().slice(0, 40);
  let normalizedExp = "";
  if (rawExp) {
    const expTs = Date.parse(rawExp);
    if (!Number.isFinite(expTs)) return { error: "邀请码过期时间格式无效" };
    normalizedExp = formatShanghaiIso(new Date(expTs));
  }
  const id = `inv_${crypto.randomUUID().slice(0, 8)}`;
  const now = shanghaiNowIso();
  db.prepare(`
    INSERT INTO invite_codes (id, code, group_name, org_id, grant_role, require_approval, subject_ids_json, created_by, max_uses, used_count, expires_at, note, enabled, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1, ?)
  `).run(
    id, cleanCode, orgRes.groupName, orgRes.orgId, safeRole, safeApproval, JSON.stringify(safeSubjects), String(createdBy || ""),
    Math.max(0, Math.trunc(Number(maxUses || 0))), normalizedExp,
    String(note || "").trim().slice(0, 100), now
  );
  return { ok: true, invite: listInviteCodes(dataDir).find((x) => x.id === id) };
};

export const toggleInviteCode = (dataDir, id, enabled) => {
  const res = getDb(dataDir).prepare("UPDATE invite_codes SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, String(id || ""));
  return res.changes ? { ok: true } : { error: "邀请码不存在" };
};

export const deleteInviteCode = (dataDir, id) => {
  const res = getDb(dataDir).prepare("DELETE FROM invite_codes WHERE id = ?").run(String(id || ""));
  return res.changes ? { ok: true } : { error: "邀请码不存在" };
};

/** 仅校验多邀请码有效性（不提前扣减次数，待注册真正成功后调用 consumeInviteCode） */
export const verifyInviteCodeOnly = (dataDir, rawCode = "", legacyVerifyFn = null) => {
  const code = String(rawCode || "").trim();
  const db = getDb(dataDir);
  if (code) {
    const row = db.prepare("SELECT * FROM invite_codes WHERE LOWER(code) = LOWER(?)").get(code);
    if (row) {
      if (!row.enabled) return { error: "该邀请码已被停用" };
      if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return { error: "该邀请码已过期" };
      if (Number(row.max_uses || 0) > 0 && Number(row.used_count || 0) >= Number(row.max_uses || 0)) {
        return { error: "该邀请码已达到使用次数上限" };
      }
      let subjectIds = [];
      try { subjectIds = JSON.parse(row.subject_ids_json || "[]"); } catch { subjectIds = []; }
      return {
        ok: true,
        groupName: String(row.group_name || ""),
        orgId: String(row.org_id || ""),
        inviteId: row.id,
        grantRole: row.grant_role === "org_manager" ? "org_manager" : "member",
        requireApproval: row.grant_role === "org_manager" ? true : Boolean(row.require_approval),
        subjectIds: Array.isArray(subjectIds) ? subjectIds : [],
        createdBy: String(row.created_by || "")
      };
    }
  }
  if (typeof legacyVerifyFn === "function") {
    const legacy = legacyVerifyFn(code);
    if (legacy.error) return legacy;
    return { ok: true, groupName: "", orgId: "", inviteId: "" };
  }
  return { error: "邀请码无效，请向管理员获取正确邀请码" };
};

/** 原子扣减多邀请码使用次数（带启用、有效期与上限条件，防并发超发） */
export const consumeInviteCode = (dataDir, inviteId = "") => {
  if (!inviteId) return true;
  const now = shanghaiNowIso();
  const res = getDb(dataDir).prepare(`
    UPDATE invite_codes
    SET used_count = used_count + 1
    WHERE id = ? AND enabled = 1
      AND (max_uses <= 0 OR used_count < max_uses)
      AND (expires_at = '' OR expires_at > ?)
  `).run(String(inviteId), now);
  return res.changes > 0;
};
