import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { enrichAuditLogItems } from "./audit-formatter.mjs";

const MAX_AUDIT_ROWS = 1000;
let writeCounter = 0;

/** 写入高危/系统操作审计日志并保持库表体积有界 */
export const recordAuditLog = (dataDir, { actor = "system", actorRole = "admin", action, target = "", detail = "", ip = "" }) => {
  if (!action) return;
  try {
    const db = getDb(dataDir);
    db.prepare(`
      INSERT INTO audit_logs (id, actor, actor_role, action, target, detail, ip, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `aud_${crypto.randomUUID().slice(0, 8)}`,
      String(actor || "system").slice(0, 64),
      String(actorRole || "admin").slice(0, 24),
      String(action).slice(0, 64),
      String(target || "").slice(0, 120),
      String(detail || "").slice(0, 240),
      String(ip || "").slice(0, 64),
      shanghaiNowIso()
    );
    writeCounter += 1;
    if (writeCounter % 25 === 0) {
      db.prepare(`
        DELETE FROM audit_logs WHERE id NOT IN (
          SELECT id FROM audit_logs ORDER BY created_at DESC LIMIT ?
        )
      `).run(MAX_AUDIT_ROWS);
    }
  } catch { /* 审计失败不阻断主流程 */ }
};

export const listAuditLogs = (dataDir, optsOrLimit = 60) => {
  const db = getDb(dataDir);
  const opts = typeof optsOrLimit === "object" && optsOrLimit !== null ? optsOrLimit : { limit: optsOrLimit };
  const safeLimit = Math.min(300, Math.max(1, Number(opts.limit || 60)));
  const kw = String(opts.keyword || "").trim().toLowerCase();
  const action = String(opts.action || "").trim();
  const where = [];
  const params = [];
  if (action) {
    where.push("action LIKE ?");
    params.push(`${action}%`);
  }
  if (kw) {
    where.push("(LOWER(actor) LIKE ? OR LOWER(action) LIKE ? OR LOWER(target) LIKE ? OR LOWER(detail) LIKE ? OR LOWER(ip) LIKE ?)");
    const like = `%${kw}%`;
    params.push(like, like, like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db.prepare(`
    SELECT id, actor, actor_role AS actorRole, action, target, detail, ip, created_at AS createdAt
    FROM audit_logs ${whereSql} ORDER BY created_at DESC LIMIT ?
  `).all(...params, safeLimit);
  return enrichAuditLogItems(db, rows);
};
