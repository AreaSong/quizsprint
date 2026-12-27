import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDb } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";

const ALLOWED_KINDS = new Set(["feedback", "suggestion", "content", "bug", "diagnostics", "docs"]);
const ALLOWED_STATUS = new Set(["unread", "read", "resolved"]);
const MAX_DIAG_BYTES = 120 * 1024;
const MAX_KEEP_ROWS = 300;
const MAX_FEEDBACK_IMAGES = 3;
const MAX_FEEDBACK_IMAGE_BYTES = 2 * 1024 * 1024;
export const SAFE_FEEDBACK_ASSET_NAME = /^fb_[a-f0-9]{12}\.(png|jpg|webp|gif)$/;
const FEEDBACK_ASSET_RE = SAFE_FEEDBACK_ASSET_NAME;
const MIME_BY_EXT = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

const detectImageExt = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return "";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.subarray(0, 4).toString("ascii") === "GIF8") return "gif";
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  return "";
};

export const getFeedbackAssetsDir = (dataDir) => path.join(dataDir, "feedback-assets");
const getAssetsDir = getFeedbackAssetsDir;

export const saveFeedbackImage = (dataDir, dataUrl) => {
  const m = String(dataUrl || "").match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return { error: "仅支持 PNG / JPG / WebP / GIF 格式图片" };
  const buf = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
  if (!buf.length || buf.length > MAX_FEEDBACK_IMAGE_BYTES) return { error: "单张截图不能超过 2 MB" };
  const ext = detectImageExt(buf);
  if (!ext) return { error: "图片文件头校验未通过，请重新截图或更换图片" };
  const dir = getAssetsDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = `fb_${crypto.randomBytes(6).toString("hex")}.${ext}`;
  fs.writeFileSync(path.join(dir, file), buf);
  return { ok: true, file, url: `/api/feedback/assets/${file}` };
};

export const readFeedbackAsset = (dataDir, file) => {
  const name = String(file || "").trim();
  const m = name.match(FEEDBACK_ASSET_RE);
  if (!m) return null;
  const full = path.join(getAssetsDir(dataDir), name);
  if (!fs.existsSync(full)) return null;
  return { buf: fs.readFileSync(full), mime: MIME_BY_EXT[m[1]] || "application/octet-stream" };
};

const sanitizeFeedbackImages = (raw) => {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const clean = String(item || "").trim().replace(/^\/api\/feedback\/assets\//, "");
    if (FEEDBACK_ASSET_RE.test(clean) && !out.includes(clean)) out.push(clean);
    if (out.length >= MAX_FEEDBACK_IMAGES) break;
  }
  return out;
};

const parseImagesJson = (raw) => {
  try { return sanitizeFeedbackImages(JSON.parse(raw || "[]")).map((f) => `/api/feedback/assets/${f}`); }
  catch { return []; }
};

const removeFeedbackAssets = (dataDir, rows = []) => {
  const dir = getAssetsDir(dataDir);
  for (const r of rows) {
    let files = [];
    try { files = sanitizeFeedbackImages(JSON.parse(r?.images_json || "[]")); } catch { files = []; }
    for (const f of files) {
      try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
    }
  }
};

const ensuredFeedbackDbs = new WeakSet();

export const ensureFeedbackTable = (db) => {
  if (ensuredFeedbackDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_feedback (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'feedback',
      status TEXT NOT NULL DEFAULT 'unread',
      user_id TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      nickname TEXT NOT NULL DEFAULT '',
      org_path TEXT NOT NULL DEFAULT '',
      guest_name TEXT NOT NULL DEFAULT '',
      route TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      diagnostic_json TEXT NOT NULL DEFAULT '',
      diag_error_count INTEGER NOT NULL DEFAULT 0,
      diag_event_count INTEGER NOT NULL DEFAULT 0,
      diag_req_ids TEXT NOT NULL DEFAULT '',
      admin_note TEXT NOT NULL DEFAULT '',
      admin_reply TEXT NOT NULL DEFAULT '',
      replied_at TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_feedback_created
      ON user_feedback(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_user_feedback_status_created
      ON user_feedback(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_user_feedback_kind_created
      ON user_feedback(kind, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_user_feedback_user_created
      ON user_feedback(user_id, created_at DESC);
  `);
  const cols = new Set(db.prepare("PRAGMA table_info(user_feedback)").all().map((c) => c.name));
  if (!cols.has("admin_reply")) db.exec("ALTER TABLE user_feedback ADD COLUMN admin_reply TEXT NOT NULL DEFAULT ''");
  if (!cols.has("replied_at")) db.exec("ALTER TABLE user_feedback ADD COLUMN replied_at TEXT NOT NULL DEFAULT ''");
  if (!cols.has("images_json")) db.exec("ALTER TABLE user_feedback ADD COLUMN images_json TEXT NOT NULL DEFAULT '[]'");
  ensuredFeedbackDbs.add(db);
};

const serializeDiagnosticReport = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { json: "", errorCount: 0, eventCount: 0, reqIds: "" };
  }
  const events = Array.isArray(raw.events) ? raw.events.slice(-240) : [];
  const summary = raw.summary && typeof raw.summary === "object" ? raw.summary : {};
  const reqIdsArr = Array.isArray(summary.recentRequestIds)
    ? summary.recentRequestIds.map((x) => String(x || "").trim()).filter(Boolean).slice(-10)
    : [];
  const compact = {
    schema: String(raw.schema || "quizsprint-diagnostics-v1").slice(0, 48),
    exportedAt: String(raw.exportedAt || shanghaiNowIso()).slice(0, 40),
    mode: String(raw.mode || "snapshot").slice(0, 24),
    ...(Number(raw.durationSec) > 0 ? { durationSec: Math.min(300, Math.trunc(Number(raw.durationSec))) } : {}),
    userNote: String(raw.userNote || "").trim().slice(0, 600),
    app: raw.app && typeof raw.app === "object" ? raw.app : {},
    client: raw.client && typeof raw.client === "object" ? raw.client : {},
    summary: {
      totalEvents: Number(summary.totalEvents ?? events.length) || events.length,
      errorEvents: Number(summary.errorEvents ?? 0) || 0,
      recentRequestIds: reqIdsArr
    },
    events
  };
  let json = JSON.stringify(compact);
  if (Buffer.byteLength(json, "utf8") > MAX_DIAG_BYTES) {
    compact.events = events.slice(-60);
    json = JSON.stringify(compact);
    if (Buffer.byteLength(json, "utf8") > MAX_DIAG_BYTES) {
      compact.events = [];
      json = JSON.stringify(compact);
    }
  }
  return {
    json,
    errorCount: Math.max(0, Math.trunc(Number(compact.summary.errorEvents) || 0)),
    eventCount: Math.max(0, Math.trunc(Number(compact.summary.totalEvents) || events.length)),
    reqIds: reqIdsArr.join(",")
  };
};

const mapRow = (row, { includeDiagnostic = false } = {}) => {
  if (!row) return null;
  let diagnosticReport = null;
  if (includeDiagnostic && row.diagnostic_json) {
    try { diagnosticReport = JSON.parse(row.diagnostic_json); } catch { diagnosticReport = null; }
  }
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    userId: row.user_id,
    username: row.username,
    nickname: row.nickname,
    orgPath: row.org_path,
    guestName: row.guest_name,
    route: row.route,
    content: row.content,
    images: parseImagesJson(row.images_json),
    hasDiagnostics: Boolean(row.diagnostic_json),
    diagErrorCount: Number(row.diag_error_count || 0),
    diagEventCount: Number(row.diag_event_count || 0),
    diagReqIds: row.diag_req_ids ? row.diag_req_ids.split(",").filter(Boolean) : [],
    adminNote: row.admin_note,
    adminReply: row.admin_reply || "",
    repliedAt: row.replied_at || "",
    ip: row.ip,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(includeDiagnostic ? { diagnosticReport } : {})
  };
};

const trimOldFeedback = (db, dataDir) => {
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM user_feedback").get();
  if (Number(row?.cnt || 0) <= MAX_KEEP_ROWS) return;
  const victims = db.prepare(`
    SELECT images_json FROM user_feedback
    WHERE id NOT IN (SELECT id FROM user_feedback ORDER BY created_at DESC LIMIT ?)
  `).all(MAX_KEEP_ROWS);
  removeFeedbackAssets(dataDir, victims);
  db.prepare(`
    DELETE FROM user_feedback
    WHERE id NOT IN (
      SELECT id FROM user_feedback ORDER BY created_at DESC LIMIT ?
    )
  `).run(MAX_KEEP_ROWS);
};

/** 写入一条用户反馈或问题诊断上报记录 */
export const createFeedback = (dataDir, payload = {}) => {
  const p = payload && typeof payload === "object" ? payload : {};
  const kind = ALLOWED_KINDS.has(p.kind) ? p.kind : "feedback";
  const diag = serializeDiagnosticReport(p.diagnosticReport);
  const images = sanitizeFeedbackImages(p.images);
  let content = String(p.content || "").trim().slice(0, 2000);
  if (kind === "diagnostics" && !content) {
    content = diag.json
      ? `用户一键上报了问题诊断包（异常/失败 ${diag.errorCount} 条，共缓冲 ${diag.eventCount} 条）`
      : "";
  }
  if (!content) return { error: "请填写留言或问题描述内容" };
  if (kind === "diagnostics" && !diag.json) return { error: "诊断数据包格式无效" };

  const db = getDb(dataDir);
  ensureFeedbackTable(db);
  const now = shanghaiNowIso();
  const id = `fb_${crypto.randomUUID().slice(0, 10)}`;
  db.prepare(`
    INSERT INTO user_feedback (
      id, kind, status, user_id, username, nickname, org_path, guest_name,
      route, content, images_json, diagnostic_json, diag_error_count, diag_event_count,
      diag_req_ids, admin_note, ip, created_at, updated_at
    ) VALUES (?, ?, 'unread', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
  `).run(
    id,
    kind,
    String(p.userId || "").trim().slice(0, 64),
    String(p.username || "").trim().slice(0, 48),
    String(p.nickname || "").trim().slice(0, 48),
    String(p.orgPath || "").trim().slice(0, 120),
    String(p.guestName || "").trim().slice(0, 32),
    String(p.route || "").trim().slice(0, 120),
    content,
    JSON.stringify(images),
    diag.json,
    diag.errorCount,
    diag.eventCount,
    diag.reqIds,
    String(p.ip || "").trim().slice(0, 64),
    now,
    now
  );
  trimOldFeedback(db, dataDir);
  return { ok: true, item: mapRow(db.prepare("SELECT * FROM user_feedback WHERE id = ?").get(id)) };
};

export const countUnreadFeedback = (dataDir) => {
  const db = getDb(dataDir);
  ensureFeedbackTable(db);
  return Number(db.prepare("SELECT COUNT(*) AS cnt FROM user_feedback WHERE status = 'unread'").get()?.cnt || 0);
};

export const listFeedback = (dataDir, { status = "", kind = "", q = "", limit = 80 } = {}) => {
  const db = getDb(dataDir);
  ensureFeedbackTable(db);
  const where = [];
  const params = [];
  if (ALLOWED_STATUS.has(status)) { where.push("status = ?"); params.push(status); }
  if (kind === "messages") { where.push("kind != 'diagnostics'"); }
  else if (ALLOWED_KINDS.has(kind)) { where.push("kind = ?"); params.push(kind); }
  const kw = String(q || "").trim();
  if (kw) {
    where.push("(content LIKE ? OR username LIKE ? OR nickname LIKE ? OR guest_name LIKE ? OR diag_req_ids LIKE ? OR admin_note LIKE ?)");
    const like = `%${kw}%`;
    params.push(like, like, like, like, like, like);
  }
  const lim = Math.max(1, Math.min(200, Number(limit) || 80));
  const sql = `SELECT * FROM user_feedback ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...params, lim);
  return {
    items: rows.map((r) => mapRow(r)),
    unreadCount: countUnreadFeedback(dataDir)
  };
};

/** 查询登录学员本人提交的反馈记录与管理员公开回复（严禁返回 adminNote 与 ip） */
export const listUserFeedback = (dataDir, userId, limit = 30) => {
  const uid = String(userId || "").trim();
  if (!uid) return [];
  const db = getDb(dataDir);
  ensureFeedbackTable(db);
  const lim = Math.max(1, Math.min(100, Number(limit) || 30));
  const rows = db.prepare("SELECT * FROM user_feedback WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").all(uid, lim);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    content: r.content,
    images: parseImagesJson(r.images_json),
    hasDiagnostics: Boolean(r.diagnostic_json),
    adminReply: r.admin_reply || "",
    repliedAt: r.replied_at || "",
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }));
};

export const getFeedbackById = (dataDir, id) => {
  const db = getDb(dataDir);
  ensureFeedbackTable(db);
  const row = db.prepare("SELECT * FROM user_feedback WHERE id = ?").get(String(id || "").trim());
  return mapRow(row, { includeDiagnostic: true });
};

export const updateFeedback = (dataDir, id, patch = {}) => {
  const db = getDb(dataDir);
  ensureFeedbackTable(db);
  const key = String(id || "").trim();
  const cur = db.prepare("SELECT * FROM user_feedback WHERE id = ?").get(key);
  if (!cur) return { error: "反馈记录不存在" };
  const p = patch && typeof patch === "object" ? patch : {};
  const status = ALLOWED_STATUS.has(p.status) ? p.status : cur.status;
  const adminNote = p.adminNote !== undefined ? String(p.adminNote || "").trim().slice(0, 500) : cur.admin_note;
  const adminReply = p.adminReply !== undefined ? String(p.adminReply || "").trim().slice(0, 1000) : String(cur.admin_reply || "");
  const now = shanghaiNowIso();
  const repliedAt = p.adminReply !== undefined && adminReply !== String(cur.admin_reply || "")
    ? (adminReply ? now : "")
    : String(cur.replied_at || "");
  db.prepare("UPDATE user_feedback SET status = ?, admin_note = ?, admin_reply = ?, replied_at = ?, updated_at = ? WHERE id = ?")
    .run(status, adminNote, adminReply, repliedAt, now, key);
  return {
    ok: true,
    item: mapRow(db.prepare("SELECT * FROM user_feedback WHERE id = ?").get(key), { includeDiagnostic: true }),
    unreadCount: countUnreadFeedback(dataDir)
  };
};

export const deleteFeedback = (dataDir, id) => {
  const db = getDb(dataDir);
  ensureFeedbackTable(db);
  const key = String(id || "").trim();
  const cur = db.prepare("SELECT images_json FROM user_feedback WHERE id = ?").get(key);
  const res = db.prepare("DELETE FROM user_feedback WHERE id = ?").run(key);
  if (!res.changes) return { error: "反馈记录不存在" };
  if (cur) removeFeedbackAssets(dataDir, [cur]);
  return { ok: true, unreadCount: countUnreadFeedback(dataDir) };
};

export const clearFeedback = (dataDir, scope = "resolved") => {
  const db = getDb(dataDir);
  ensureFeedbackTable(db);
  const victims = scope === "all"
    ? db.prepare("SELECT images_json FROM user_feedback").all()
    : db.prepare("SELECT images_json FROM user_feedback WHERE status = 'resolved'").all();
  const res = scope === "all"
    ? db.prepare("DELETE FROM user_feedback").run()
    : db.prepare("DELETE FROM user_feedback WHERE status = 'resolved'").run();
  removeFeedbackAssets(dataDir, victims);
  return { ok: true, removed: Number(res.changes || 0), unreadCount: countUnreadFeedback(dataDir) };
};
