import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { ROUTE_CATALOG } from "../routes/route-catalog.mjs";

const MAX_API_KEY_LOGS = 2000;
let insertCounter = 0;

const matchRouteActionLabel = (method, pathname) => {
  const m = String(method || "GET").toUpperCase();
  const p = String(pathname || "");
  const exact = ROUTE_CATALOG[`${m} ${p}`];
  if (exact?.summary) return exact.summary;
  for (const [k, meta] of Object.entries(ROUTE_CATALOG)) {
    const sp = k.indexOf(" ");
    if (sp <= 0 || k.slice(0, sp) !== m) continue;
    const pat = k.slice(sp + 1);
    if (!pat.includes(":")) continue;
    const re = new RegExp(`^${pat.replace(/:[^/]+/g, "[^/]+")}$`);
    if (re.test(p)) return meta.summary || "";
  }
  return `${m} ${p}`;
};

/** 记录一条 API Key 调用审计日志（覆盖 L0 根密钥 / L1 研发 / L2 组织 / L3 学员 PAT） */
export const recordApiKeyAudit = (dataDir, {
  keyId = "",
  keyName = "",
  keyTier = "",
  keyPrefix = "",
  ownerUserId = "",
  actorIdentity = "",
  method = "GET",
  path = "",
  actionLabel = "",
  statusCode = 200,
  durationMs = 0,
  ip = "",
  detail = ""
} = {}) => {
  try {
    const db = getDb(dataDir);
    const id = `akl_${crypto.randomUUID().slice(0, 12)}`;
    const now = shanghaiNowIso();
    const label = String(actionLabel || "").trim() || matchRouteActionLabel(method, path);
    db.prepare(`
      INSERT INTO api_key_audit_logs (
        id, key_id, key_name, key_tier, key_prefix, owner_user_id, actor_identity,
        method, path, action_label, status_code, duration_ms, ip, detail, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      String(keyId || "").slice(0, 40),
      String(keyName || "").slice(0, 80),
      String(keyTier || "").slice(0, 20),
      String(keyPrefix || "").slice(0, 24),
      String(ownerUserId || "").slice(0, 40),
      String(actorIdentity || "").slice(0, 100),
      String(method || "GET").toUpperCase().slice(0, 10),
      String(path || "").slice(0, 160),
      label.slice(0, 120),
      Math.max(0, Math.trunc(Number(statusCode || 0))),
      Math.max(0, Math.trunc(Number(durationMs || 0))),
      String(ip || "").slice(0, 64),
      String(detail || "").slice(0, 240),
      now
    );
    insertCounter += 1;
    if (insertCounter % 50 === 0) {
      db.prepare(`
        DELETE FROM api_key_audit_logs
        WHERE id NOT IN (SELECT id FROM api_key_audit_logs ORDER BY created_at DESC, rowid DESC LIMIT ?)
      `).run(MAX_API_KEY_LOGS);
    }
    return id;
  } catch {
    return null;
  }
};

/** 查询 API Key 调用审计日志（超管可看全量，分级管理员仅看自己签发的组织密钥日志） */
export const listApiKeyAuditLogs = (dataDir, {
  keyId = "",
  tier = "",
  onlyDenied = false,
  keyword = "",
  limit = 100,
  actor = null
} = {}) => {
  const db = getDb(dataDir);
  const clauses = [];
  const params = [];
  if (actor && !actor.isSuperAdmin) {
    const uid = actor.user?.id || "__none__";
    clauses.push("owner_user_id = ? AND key_tier = 'org'");
    params.push(uid);
  }
  if (keyId) { clauses.push("key_id = ?"); params.push(String(keyId).trim()); }
  if (tier) { clauses.push("key_tier = ?"); params.push(String(tier).trim()); }
  if (onlyDenied) { clauses.push("status_code >= 400"); }
  if (keyword) {
    const like = `%${String(keyword).trim()}%`;
    clauses.push("(key_name LIKE ? OR actor_identity LIKE ? OR path LIKE ? OR action_label LIKE ? OR ip LIKE ? OR detail LIKE ?)");
    params.push(like, like, like, like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const lim = Math.max(1, Math.min(300, Number(limit || 100)));
  const rows = db.prepare(`
    SELECT * FROM api_key_audit_logs ${where}
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?
  `).all(...params, lim);
  return rows.map((r) => ({
    id: r.id,
    keyId: r.key_id,
    keyName: r.key_name,
    keyTier: r.key_tier,
    keyPrefix: r.key_prefix,
    ownerUserId: r.owner_user_id,
    actorIdentity: r.actor_identity,
    method: r.method,
    path: r.path,
    actionLabel: r.action_label,
    statusCode: Number(r.status_code || 0),
    durationMs: Number(r.duration_ms || 0),
    ip: r.ip,
    detail: r.detail,
    createdAt: r.created_at
  }));
};
