/**
 * 账号找回 / 2FA 重置协助申请持久化存储（防账号枚举 + 后台真实档案并排核验）。
 */
import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { formatShanghaiDateTime } from "../core/shanghai-time.mjs";
import { getLatestLoginByUserMap } from "../services/login-log.mjs";

const ALLOWED_KINDS = new Set(["reset_password", "reset_2fa"]);
const ALLOWED_STATUS = new Set(["pending", "resolved", "rejected"]);
const RK_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ensuredDbs = new WeakSet();

const ensureTable = (db) => {
  if (ensuredDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_recovery_requests (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'reset_password',
      contact_info TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      matched_user_id TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      admin_note TEXT NOT NULL DEFAULT '',
      handled_by TEXT NOT NULL DEFAULT '',
      evidence_json TEXT NOT NULL DEFAULT '{}',
      score INTEGER NOT NULL DEFAULT 0,
      score_checks_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rec_req_status ON account_recovery_requests(status, created_at DESC);
  `);
  const cols = new Set(db.prepare("PRAGMA table_info(account_recovery_requests)").all().map((c) => c.name));
  if (!cols.has("handled_by")) db.exec("ALTER TABLE account_recovery_requests ADD COLUMN handled_by TEXT NOT NULL DEFAULT ''");
  if (!cols.has("evidence_json")) db.exec("ALTER TABLE account_recovery_requests ADD COLUMN evidence_json TEXT NOT NULL DEFAULT '{}'");
  if (!cols.has("score")) db.exec("ALTER TABLE account_recovery_requests ADD COLUMN score INTEGER NOT NULL DEFAULT 0");
  if (!cols.has("score_checks_json")) db.exec("ALTER TABLE account_recovery_requests ADD COLUMN score_checks_json TEXT NOT NULL DEFAULT '[]'");
  const uCols = new Set(db.prepare("PRAGMA table_info(users)").all().map((c) => c.name));
  if (!uCols.has("recovery_key_hash")) db.exec("ALTER TABLE users ADD COLUMN recovery_key_hash TEXT NOT NULL DEFAULT ''");
  if (!uCols.has("recovery_key_updated_at")) db.exec("ALTER TABLE users ADD COLUMN recovery_key_updated_at TEXT NOT NULL DEFAULT ''");
  ensuredDbs.add(db);
};

const normalizeRecoveryKey = (raw) => String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const hashRecoveryKey = (norm, salt) => crypto.createHash("sha256").update(`${salt}:${norm}`).digest("hex");

/** 查询当前账号是否已配置离线恢复密钥 */
export const getUserRecoveryKeyInfo = (dataDir, userId) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const row = db.prepare("SELECT recovery_key_hash, recovery_key_updated_at FROM users WHERE id = ?").get(String(userId || ""));
  return {
    hasRecoveryKey: Boolean(row?.recovery_key_hash),
    updatedAt: String(row?.recovery_key_updated_at || "")
  };
};

/** 生成或重置离线账号恢复密钥（QSRK-XXXX-XXXX-XXXX，仅存加盐 SHA-256 哈希，明文仅下发一次） */
export const generateUserRecoveryKey = (dataDir, userId) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const row = db.prepare("SELECT id FROM users WHERE id = ?").get(String(userId || ""));
  if (!row) return { error: "账号不存在" };
  const bytes = crypto.randomBytes(12);
  let body = "";
  for (let i = 0; i < 12; i++) body += RK_ALPHABET[bytes[i] % RK_ALPHABET.length];
  const recoveryKey = `QSRK-${body.slice(0, 4)}-${body.slice(4, 8)}-${body.slice(8, 12)}`;
  const norm = normalizeRecoveryKey(recoveryKey);
  const salt = crypto.randomBytes(8).toString("hex");
  const stored = `${salt}:${hashRecoveryKey(norm, salt)}`;
  const now = formatShanghaiDateTime(new Date());
  db.prepare("UPDATE users SET recovery_key_hash = ?, recovery_key_updated_at = ? WHERE id = ?").run(stored, now, row.id);
  return { ok: true, recoveryKey, updatedAt: now };
};

/** 校验并一次性消费离线账号恢复密钥（校验通过立即作废旧密钥，防重放） */
export const verifyAndConsumeRecoveryKey = (dataDir, username, rawKey) => {
  const cleanUser = String(username || "").trim();
  const norm = normalizeRecoveryKey(rawKey);
  if (!cleanUser || norm.length < 12) return { ok: false };
  const db = getDb(dataDir);
  ensureTable(db);
  const row = db.prepare("SELECT id, username, nickname, role, disabled, recovery_key_hash FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1").get(cleanUser);
  if (!row || row.disabled || !row.recovery_key_hash || !row.recovery_key_hash.includes(":")) return { ok: false };
  const [salt, expected] = row.recovery_key_hash.split(":");
  const actual = hashRecoveryKey(norm, salt);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
    return { ok: false };
  }
  db.prepare("UPDATE users SET recovery_key_hash = '', recovery_key_updated_at = '' WHERE id = ?").run(row.id);
  return { ok: true, user: { id: row.id, username: row.username, nickname: row.nickname || "", role: row.role || "student" } };
};

/** 找回流程第 1 步预检：仅返回匿名能力布尔值（绝不暴露昵称/学号/班级/IP），不存在直接拦截防刷库 */
export const lookupAccountRecoveryOptions = (dataDir, username) => {
  const cleanUser = String(username || "").trim().slice(0, 48);
  if (!cleanUser) return { error: "请输入需要找回的用户名" };
  const db = getDb(dataDir);
  ensureTable(db);
  const row = db.prepare("SELECT id, username, disabled, totp_enabled, recovery_key_hash FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1").get(cleanUser);
  if (!row) return { exists: false };
  if (row.disabled) return { exists: true, disabled: true };
  let hasPasskey = false;
  let hasOAuth = false;
  try { hasPasskey = Boolean(db.prepare("SELECT 1 FROM user_passkeys WHERE user_id = ? LIMIT 1").get(row.id)); } catch {}
  try { hasOAuth = Boolean(db.prepare("SELECT 1 FROM user_oauth_identities WHERE user_id = ? LIMIT 1").get(row.id)); } catch {}
  return {
    exists: true,
    disabled: false,
    username: row.username,
    hasRecoveryKey: Boolean(row.recovery_key_hash),
    totpEnabled: Boolean(row.totp_enabled),
    hasPasskey,
    hasOAuth
  };
};

/** 公开提交找回申请：仅允许真实存在且未冻结账号入库（彻底防止假账号 DDoS 刷爆后台队列） */
export const createRecoveryRequest = (dataDir, { username = "", kind = "reset_password", contact = "", contactInfo = "", note = "", ip = "", evidence = {}, score = 0, scoreChecks = [] } = {}) => {
  const cleanUser = String(username || "").trim().slice(0, 48);
  const cleanContact = String(contact || contactInfo || "").trim().slice(0, 120);
  const cleanNote = String(note || "").trim().slice(0, 500);
  const cleanEv = evidence && typeof evidence === "object" ? evidence : {};
  const hasAnyEv = Boolean(cleanNote.length >= 2 || cleanEv.nickname || cleanEv.studentNo || cleanEv.groupName || cleanEv.recentBank || cleanEv.studyKeyword);
  if (!cleanUser) return { error: "请填写需要找回的用户名" };
  if (!hasAnyEv) return { error: "请至少填写一项身份或学习核验信息（如昵称、学号、班级、刷过的题库或说明）" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanContact)) {
    return { error: "请填写有效的电子邮箱，用于接收管理员审核结果" };
  }
  const safeKind = ALLOWED_KINDS.has(kind) ? kind : "reset_password";
  const db = getDb(dataDir);
  ensureTable(db);
  const matched = db.prepare("SELECT id, username, disabled FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1").get(cleanUser);
  if (!matched) return { error: "未找到该账号，请检查用户名是否拼写正确" };
  if (matched.disabled) return { error: "该账号已被管理员冻结，请联系管理员处理" };
  const now = formatShanghaiDateTime(new Date());
  const evJson = JSON.stringify(cleanEv).slice(0, 1200);
  const checksJson = JSON.stringify(Array.isArray(scoreChecks) ? scoreChecks : []).slice(0, 2000);
  const safeScore = Math.max(0, Math.min(100, Math.trunc(Number(score) || 0)));
  const existing = db.prepare(
    "SELECT id FROM account_recovery_requests WHERE LOWER(username) = LOWER(?) AND kind = ? AND status = 'pending' LIMIT 1"
  ).get(cleanUser, safeKind);
  if (existing) {
    db.prepare(`
      UPDATE account_recovery_requests
      SET contact_info = ?, note = ?, matched_user_id = ?, ip = ?, evidence_json = ?, score = ?, score_checks_json = ?, updated_at = ?
      WHERE id = ?
    `).run(cleanContact, cleanNote, matched.id, String(ip || "").slice(0, 64), evJson, safeScore, checksJson, now, existing.id);
    return { ok: true, id: existing.id, deduplicated: true };
  }
  const id = `rec_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare(`
    INSERT INTO account_recovery_requests
      (id, username, kind, contact_info, note, status, matched_user_id, ip, evidence_json, score, score_checks_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)
  `).run(id, matched.username, safeKind, cleanContact, cleanNote, matched.id, String(ip || "").slice(0, 64), evJson, safeScore, checksJson, now, now);
  return { ok: true, id };
};

/** 超管查看找回申请队列（自动并排附带目标账号真实档案与最近登录轨迹，防止社会工程冒充） */
export const listRecoveryRequests = (dataDir, { status = "all", limit = 100 } = {}) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
  const rows = ALLOWED_STATUS.has(status)
    ? db.prepare("SELECT * FROM account_recovery_requests WHERE status = ? ORDER BY created_at DESC LIMIT ?").all(status, safeLimit)
    : db.prepare("SELECT * FROM account_recovery_requests ORDER BY created_at DESC LIMIT ?").all(safeLimit);
  const counts = db.prepare("SELECT status, COUNT(*) AS cnt FROM account_recovery_requests GROUP BY status").all();
  const summary = { total: 0, pending: 0, resolved: 0, rejected: 0 };
  for (const c of counts) {
    const n = Number(c.cnt || 0);
    summary.total += n;
    if (c.status in summary) summary[c.status] = n;
  }
  const lastMap = getLatestLoginByUserMap(dataDir);
  const userStmt = db.prepare("SELECT id, username, nickname, role, student_no, group_name, totp_enabled, disabled FROM users WHERE id = ?");
  const items = rows.map((r) => {
    const u = r.matched_user_id ? userStmt.get(r.matched_user_id) : null;
    const last = u ? lastMap[u.id] || null : null;
    return {
      id: r.id,
      username: r.username,
      kind: r.kind,
      contact: r.contact_info,
      note: r.note,
      status: r.status,
      ip: r.ip,
      adminNote: r.admin_note,
      handledBy: r.handled_by || "",
      score: Number(r.score || 0),
      evidence: (() => { try { return JSON.parse(r.evidence_json || "{}"); } catch { return {}; } })(),
      scoreChecks: (() => { try { return JSON.parse(r.score_checks_json || "[]"); } catch { return []; } })(),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      matchedUser: u ? {
        id: u.id,
        username: u.username,
        nickname: u.nickname || "",
        role: u.role || "student",
        studentNo: u.student_no || "",
        groupName: u.group_name || "",
        totpEnabled: Boolean(u.totp_enabled),
        disabled: Boolean(u.disabled),
        lastLogin: last ? { ip: last.ip || "", location: last.location || "", device: last.deviceModel || last.device || "", createdAt: last.createdAt || "" } : null
      } : null
    };
  });
  return { items, summary };
};

export const updateRecoveryRequestStatus = (dataDir, id, { status = "resolved", adminNote = "", handledBy = "" } = {}) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const row = db.prepare("SELECT id, username FROM account_recovery_requests WHERE id = ?").get(String(id || ""));
  if (!row) return { error: "找回申请记录不存在" };
  const safeStatus = ALLOWED_STATUS.has(status) ? status : "resolved";
  const cleanNote = String(adminNote || "").trim().slice(0, 300);
  const cleanHandler = String(handledBy || "").trim().slice(0, 64);
  const now = formatShanghaiDateTime(new Date());
  db.prepare("UPDATE account_recovery_requests SET status = ?, admin_note = ?, handled_by = ?, updated_at = ? WHERE id = ?")
    .run(safeStatus, cleanNote, cleanHandler, now, row.id);
  return { ok: true, request: { id: row.id, username: row.username, status: safeStatus, adminNote: cleanNote, handledBy: cleanHandler, updatedAt: now } };
};

export const countPendingRecoveryRequests = (dataDir) => {
  const db = getDb(dataDir);
  ensureTable(db);
  return Number(db.prepare("SELECT COUNT(*) AS c FROM account_recovery_requests WHERE status = 'pending'").get()?.c || 0);
};
