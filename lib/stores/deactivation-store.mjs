/**
 * 账号注销冷静期（7 天）与注销后重注册冷却（30 天）持久化台账。
 *
 * 合规与防刷闭环：
 * - 用户申请注销后进入 7 天冷静期（pending），立即吊销会话并从公开榜隐藏；
 * - 冷静期内任意方式重新登录自动撤销注销（cancelled）并完整保留全部数据；
 * - 冷静期满自动物理级联清除全部业务数据并归档最小化注销台账（completed），锁定原用户名 30 天重注册冷却；
 * - 超管可在后台「组织与学员 → 注销台账」全程追溯（含已完成注销记录）并按需提前放行冷却期。
 */
import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { formatShanghaiDateTime } from "../core/shanghai-time.mjs";
import { revokeOtherUserSessions } from "./session-store.mjs";

export const DEACTIVATION_COOLING_DAYS = 7;
export const DEACTIVATION_COOLDOWN_DAYS = 30;
const POLICY_KV_KEY = "account_deactivation_policy";

const clampInt = (v, min, max, fallback) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** 读取注销冷静期与重注册冷却期策略（默认 7 天冷静期 / 30 天冷却期） */
export const getDeactivationPolicy = (dataDir) => {
  const db = getDb(dataDir);
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(POLICY_KV_KEY);
  if (!row?.value_json) return { coolingDays: DEACTIVATION_COOLING_DAYS, cooldownDays: DEACTIVATION_COOLDOWN_DAYS };
  try {
    const p = JSON.parse(row.value_json);
    return {
      coolingDays: clampInt(p.coolingDays, 0, 90, DEACTIVATION_COOLING_DAYS),
      cooldownDays: clampInt(p.cooldownDays, 0, 365, DEACTIVATION_COOLDOWN_DAYS)
    };
  } catch {
    return { coolingDays: DEACTIVATION_COOLING_DAYS, cooldownDays: DEACTIVATION_COOLDOWN_DAYS };
  }
};

/** 保存注销冷静期（0~90 天）与重注册冷却期（0~365 天）策略 */
export const setDeactivationPolicy = (dataDir, { coolingDays, cooldownDays } = {}) => {
  const cur = getDeactivationPolicy(dataDir);
  const next = {
    coolingDays: coolingDays === undefined ? cur.coolingDays : clampInt(coolingDays, 0, 90, cur.coolingDays),
    cooldownDays: cooldownDays === undefined ? cur.cooldownDays : clampInt(cooldownDays, 0, 365, cur.cooldownDays)
  };
  const db = getDb(dataDir);
  db.prepare(
    "INSERT INTO kv_store (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json"
  ).run(POLICY_KV_KEY, JSON.stringify(next));
  return next;
};

const ensureTable = (db) => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_deactivations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      nickname TEXT NOT NULL DEFAULT '',
      group_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      requested_at TEXT NOT NULL,
      scheduled_at TEXT NOT NULL,
      completed_at TEXT NOT NULL DEFAULT '',
      cancelled_at TEXT NOT NULL DEFAULT '',
      cooldown_until TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_deact_user_status ON account_deactivations(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_deact_uname_status ON account_deactivations(username, status);
    CREATE INDEX IF NOT EXISTS idx_deact_status_sched ON account_deactivations(status, scheduled_at);
  `);
};

const addDaysShanghai = (baseMs, days) => formatShanghaiDateTime(new Date(baseMs + Math.max(0, Number(days || 0)) * 86400_000));

const toRecord = (r) => ({
  id: r.id,
  userId: r.user_id,
  username: r.username,
  nickname: r.nickname || "",
  groupName: r.group_name || "",
  status: r.status || "pending",
  requestedAt: r.requested_at || "",
  scheduledAt: r.scheduled_at || "",
  completedAt: r.completed_at || "",
  cancelledAt: r.cancelled_at || "",
  cooldownUntil: r.cooldown_until || "",
  ip: r.ip || "",
  note: r.note || ""
});

export const countActiveSuperAdmins = (dataDir) => {
  const db = getDb(dataDir);
  return Number(db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND COALESCE(disabled, 0) = 0").get()?.cnt || 0);
};

/** 申请账号注销：写入冷静期台账并立即吊销全部在线会话（coolingDays=0 时立即到期） */
export const requestAccountDeactivation = (dataDir, user, { ip = "", coolingDays } = {}) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const policy = getDeactivationPolicy(dataDir);
  const effCooling = coolingDays === undefined ? policy.coolingDays : clampInt(coolingDays, 0, 90, policy.coolingDays);
  const nowMs = Date.now();
  const requestedAt = formatShanghaiDateTime(new Date(nowMs));
  const scheduledAt = addDaysShanghai(nowMs, effCooling);
  const existing = db.prepare("SELECT id FROM account_deactivations WHERE user_id = ? AND status = 'pending' LIMIT 1").get(user.id);
  const id = existing?.id || `deact_${crypto.randomBytes(6).toString("hex")}`;
  if (existing) {
    db.prepare(
      "UPDATE account_deactivations SET requested_at = ?, scheduled_at = ?, ip = ?, nickname = ?, group_name = ? WHERE id = ?"
    ).run(requestedAt, scheduledAt, String(ip || ""), String(user.nickname || ""), String(user.groupName || user.group_name || ""), id);
  } else {
    db.prepare(`
      INSERT INTO account_deactivations
        (id, user_id, username, nickname, group_name, status, requested_at, scheduled_at, ip)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(id, user.id, String(user.username || ""), String(user.nickname || ""), String(user.groupName || user.group_name || ""), requestedAt, scheduledAt, String(ip || ""));
  }
  revokeOtherUserSessions(dataDir, user.id, "");
  return { id, requestedAt, scheduledAt, coolingDays: effCooling, cooldownDays: policy.cooldownDays };
};

/** 冷静期内用户重新登录时自动撤销注销申请 */
export const cancelDeactivationOnLogin = (dataDir, userId) => {
  if (!userId) return { cancelled: false };
  const db = getDb(dataDir);
  ensureTable(db);
  const row = db.prepare("SELECT * FROM account_deactivations WHERE user_id = ? AND status = 'pending' LIMIT 1").get(String(userId));
  if (!row) return { cancelled: false };
  const nowStr = formatShanghaiDateTime(new Date());
  if (row.scheduled_at && row.scheduled_at <= nowStr) return { cancelled: false, expired: true };
  db.prepare(
    "UPDATE account_deactivations SET status = 'cancelled', cancelled_at = ?, note = '用户在冷静期内重新登录，系统自动撤销注销' WHERE id = ?"
  ).run(nowStr, row.id);
  return { cancelled: true, record: toRecord({ ...row, status: "cancelled", cancelled_at: nowStr }) };
};

/** 清理已到期的注销申请：物理级联删除业务数据并写入重注册冷却截止时间 */
export const purgeExpiredDeactivations = (dataDir, userStore, { cooldownDays, onPurged } = {}) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const policy = getDeactivationPolicy(dataDir);
  const effCooldown = cooldownDays === undefined ? policy.cooldownDays : clampInt(cooldownDays, 0, 365, policy.cooldownDays);
  const nowMs = Date.now();
  const nowStr = formatShanghaiDateTime(new Date(nowMs));
  const dueRows = db.prepare(
    "SELECT * FROM account_deactivations WHERE status = 'pending' AND scheduled_at <= ? ORDER BY scheduled_at ASC"
  ).all(nowStr);
  const purged = [];
  for (const row of dueRows) {
    const exists = db.prepare("SELECT id, role FROM users WHERE id = ?").get(row.user_id);
    if (exists) {
      const del = userStore.adminDeleteUser(row.user_id);
      if (del?.error) continue;
    }
    const cooldownUntil = effCooldown > 0 ? addDaysShanghai(nowMs, effCooldown) : "";
    db.prepare(
      "UPDATE account_deactivations SET status = 'completed', completed_at = ?, cooldown_until = ?, note = '冷静期满系统自动完成彻底注销' WHERE id = ?"
    ).run(nowStr, cooldownUntil, row.id);
    const rec = toRecord({ ...row, status: "completed", completed_at: nowStr, cooldown_until: cooldownUntil });
    purged.push(rec);
    try { onPurged?.(rec); } catch { /* ignore audit error */ }
  }
  return purged;
};

/** 校验目标用户名是否处于注销后的重注册冷却期 */
export const checkReregisterCooldown = (dataDir, username) => {
  const clean = String(username || "").trim();
  if (!clean) return { blocked: false };
  const db = getDb(dataDir);
  ensureTable(db);
  const nowStr = formatShanghaiDateTime(new Date());
  const row = db.prepare(`
    SELECT id, cooldown_until, completed_at
    FROM account_deactivations
    WHERE LOWER(username) = LOWER(?) AND status = 'completed' AND cooldown_until > ?
    ORDER BY cooldown_until DESC
    LIMIT 1
  `).get(clean, nowStr);
  if (!row) return { blocked: false };
  return { blocked: true, cooldownUntil: row.cooldown_until, completedAt: row.completed_at };
};

/** 返回所有处于冷静期（待注销）的 userId -> { requestedAt, scheduledAt } 映射 */
export const getPendingDeactivationMap = (dataDir) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const rows = db.prepare("SELECT user_id, requested_at, scheduled_at FROM account_deactivations WHERE status = 'pending'").all();
  const map = new Map();
  for (const r of rows) map.set(r.user_id, { requestedAt: r.requested_at, scheduledAt: r.scheduled_at });
  return map;
};

/** 后台注销台账列表（含冷静期、已撤销与已彻底注销记录） */
export const listAccountDeactivations = (dataDir, { status = "all", limit = 120 } = {}) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const safeLimit = Math.min(300, Math.max(1, Number(limit) || 120));
  const allowed = new Set(["pending", "cancelled", "completed"]);
  const rows = allowed.has(status)
    ? db.prepare("SELECT * FROM account_deactivations WHERE status = ? ORDER BY requested_at DESC LIMIT ?").all(status, safeLimit)
    : db.prepare("SELECT * FROM account_deactivations ORDER BY requested_at DESC LIMIT ?").all(safeLimit);
  const counts = db.prepare("SELECT status, COUNT(*) AS cnt FROM account_deactivations GROUP BY status").all();
  const summary = { total: 0, pending: 0, cancelled: 0, completed: 0 };
  for (const c of counts) {
    const n = Number(c.cnt || 0);
    summary.total += n;
    if (c.status in summary) summary[c.status] = n;
  }
  const policy = getDeactivationPolicy(dataDir);
  return { items: rows.map(toRecord), summary, coolingDays: policy.coolingDays, cooldownDays: policy.cooldownDays };
};

/** 超管提前解除指定注销记录的重注册冷却期 */
export const releaseDeactivationCooldown = (dataDir, id) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const row = db.prepare("SELECT * FROM account_deactivations WHERE id = ?").get(String(id || ""));
  if (!row) return { error: "注销台账记录不存在" };
  if (row.status !== "completed") return { error: "仅已完成注销的记录需要解除冷却期" };
  db.prepare("UPDATE account_deactivations SET cooldown_until = '', note = '管理员已手动提前解除重注册冷却' WHERE id = ?").run(row.id);
  return { ok: true, record: toRecord({ ...row, cooldown_until: "" }) };
};
