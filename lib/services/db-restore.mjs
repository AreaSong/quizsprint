import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import zlib from "node:zlib";
import { reloadAutoBackupScheduler } from "./auto-backup.mjs";
import { createBackupBuffer, getDatabaseStats, getDb, withTx } from "../core/db.mjs";
import { ensureFeedbackTable } from "../stores/feedback-store.mjs";
import { initOrgSchema } from "../stores/org-schema.mjs";
import { clearSecurityGuardRuntimeCache } from "./security-guard.mjs";
import { clearBruteForceRuntimeCache } from "./security-policy.mjs";
import { cleanupSecurityTables, clearSessionTouchCache } from "../stores/session-store.mjs";
import { migrateStoredTimesToShanghai, shanghaiNowIso } from "../core/shanghai-time.mjs";
import { APP_VERSION, DB_SCHEMA_VERSION } from "../core/version.mjs";

const MAX_RESTORE_BYTES = 64 * 1024 * 1024;
const SAFE_UPLOAD_NAME = /^[a-zA-Z0-9._-]+\.(png|jpe?g|webp|gif)$/i;
const RESTORE_TABLES = [
  "subjects",
  "banks",
  "questions",
  "org_units",
  "users",
  "org_managers",
  "scoped_api_keys",
  "invite_codes",
  "ip_rules",
  "user_trusted_devices",
  "user_progress",
  "user_daily_stats",
  "exams",
  "exam_sessions",
  "exam_submissions",
  "question_wrong_stats",
  "user_feedback"
];
const RESTORE_KV_KEYS = [
  "registration_policy",
  "security_policy",
  "wrong_stats_manual_reset",
  "site_config",
  "content_updates",
  "auto_backup_config",
  "user_seen_updates"
];

/** 打包 SQLite 原子快照与 uploads/ 图片为单个 gzip 压缩包 (.qsbak) */
export const createFullBackupBundleBuffer = (dataDir, uploadsDir = "") => {
  const dbBase64 = createBackupBuffer(dataDir).toString("base64");
  const uploads = [];
  if (uploadsDir && fs.existsSync(uploadsDir)) {
    for (const name of fs.readdirSync(uploadsDir)) {
      if (!SAFE_UPLOAD_NAME.test(name)) continue;
      const full = path.join(uploadsDir, name);
      if (fs.statSync(full).isFile()) {
        uploads.push({ name, base64: fs.readFileSync(full).toString("base64") });
      }
    }
  }
  const bundle = {
    format: "quizsprint-backup-v1",
    appVersion: APP_VERSION,
    schemaVersion: DB_SCHEMA_VERSION,
    createdAt: shanghaiNowIso(),
    dbBase64,
    uploads
  };
  return zlib.gzipSync(Buffer.from(JSON.stringify(bundle), "utf8"), { level: 6 });
};

const decodeRestoreBuffer = (raw) => {
  if (!Buffer.isBuffer(raw) || raw.length < 128 || raw.length > MAX_RESTORE_BYTES) {
    return { error: "备份文件大小异常（最大支持 64MB 的 .qsbak 或 .db 文件）" };
  }
  if (raw[0] === 0x1f && raw[1] === 0x8b) {
    try {
      const jsonText = zlib.gunzipSync(raw, { maxOutputLength: 160 * 1024 * 1024 }).toString("utf8");
      const bundle = JSON.parse(jsonText);
      if (bundle?.format !== "quizsprint-backup-v1" || !bundle?.dbBase64) {
        return { error: "全量备份包格式无效" };
      }
      const sqliteBuf = Buffer.from(String(bundle.dbBase64), "base64");
      if (sqliteBuf.subarray(0, 16).toString("utf8") !== "SQLite format 3\0") {
        return { error: "全量备份包内的数据库已损坏" };
      }
      const uploads = Array.isArray(bundle.uploads) ? bundle.uploads : [];
      return { buf: sqliteBuf, uploads };
    } catch {
      return { error: "全量备份包解压或解析失败" };
    }
  }
  if (raw.length < 4096 || raw.subarray(0, 16).toString("utf8") !== "SQLite format 3\0") {
    return { error: "不是有效的 .qsbak 全量备份或 SQLite .db 数据库文件" };
  }
  return { buf: raw, uploads: null };
};

const validateBackupFile = (tmpPath) => {
  let probe = null;
  try {
    probe = new DatabaseSync(tmpPath);
    const check = probe.prepare("PRAGMA integrity_check;").get();
    const okText = String(Object.values(check || {})[0] || "").toLowerCase();
    if (okText !== "ok") return false;
    const tables = probe.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('banks', 'questions')").all();
    return tables.length === 2;
  } catch {
    return false;
  } finally {
    try { probe?.close(); } catch { /* ignore */ }
  }
};

const restoreUploadsFromBundle = (uploadsDir, uploads) => {
  if (!uploadsDir || !Array.isArray(uploads)) return 0;
  fs.mkdirSync(uploadsDir, { recursive: true });
  let restored = 0;
  for (const item of uploads) {
    const safeName = path.basename(String(item?.name || ""));
    if (!SAFE_UPLOAD_NAME.test(safeName) || !item?.base64) continue;
    fs.writeFileSync(path.join(uploadsDir, safeName), Buffer.from(String(item.base64), "base64"));
    restored += 1;
  }
  return restored;
};

/** 原子校验 .db 或 .qsbak Buffer 并在保留恢复前快照后热覆盖业务表与图片 */
export const restoreDatabaseFromBuffer = (dataDir, rawBuffer, uploadsDir = "") => {
  const decoded = decodeRestoreBuffer(rawBuffer);
  if (decoded.error) return decoded;
  const resolved = path.resolve(dataDir);
  const tmpPath = path.join(os.tmpdir(), `quizsprint-restore-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.db`);
  fs.writeFileSync(tmpPath, decoded.buf);
  if (!validateBackupFile(tmpPath)) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    return { error: "备份文件损坏或缺少题库核心表" };
  }

  const preTmp = path.join(resolved, `.question-bank.pre-restore.${process.pid}.tmp`);
  try {
    fs.writeFileSync(preTmp, createBackupBuffer(dataDir));
    fs.renameSync(preTmp, path.join(resolved, "question-bank.pre-restore.db"));
  } catch (err) {
    try { if (fs.existsSync(preTmp)) fs.unlinkSync(preTmp); } catch { /* ignore */ }
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
  // 先校验并还原附件（原子覆盖仅写有效图片），避免数据库覆盖后图片目录权限/磁盘异常造成半残状态
  let restoredUploads = 0;
  try {
    restoredUploads = restoreUploadsFromBundle(uploadsDir, decoded.uploads);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    return { error: `附件恢复失败，已中止数据库切换：${err?.message || "磁盘写入异常"}` };
  }
  const db = getDb(dataDir);
  ensureFeedbackTable(db);
  const kvKeyList = RESTORE_KV_KEYS.map((k) => `'${k}'`).join(", ");
  try {
    db.prepare("ATTACH DATABASE ? AS restore_src").run(tmpPath);
    db.exec("PRAGMA foreign_keys = OFF;");
    withTx(db, () => {
      const srcTblRows = db.prepare("SELECT name FROM restore_src.sqlite_master WHERE type = 'table'").all();
      const srcTables = new Set(srcTblRows.map((r) => r.name));
      for (const tbl of RESTORE_TABLES) {
        db.exec(`DELETE FROM main.${tbl}`);
        if (!srcTables.has(tbl)) continue;
        const mainCols = new Set(db.prepare(`PRAGMA main.table_info(${tbl})`).all().map((c) => c.name));
        const common = db.prepare(`PRAGMA restore_src.table_info(${tbl})`).all().map((c) => c.name).filter((c) => mainCols.has(c));
        if (!common.length) continue;
        const colSql = common.map((c) => `"${c}"`).join(", ");
        db.exec(`INSERT INTO main.${tbl} (${colSql}) SELECT ${colSql} FROM restore_src.${tbl}`);
      }
      db.exec(`DELETE FROM main.kv_store WHERE key IN (${kvKeyList})`);
      if (srcTables.has("kv_store")) {
        db.exec(`INSERT INTO main.kv_store (key, value_json) SELECT key, value_json FROM restore_src.kv_store WHERE key IN (${kvKeyList})`);
      }
    });
  } finally {
    try { db.exec("PRAGMA foreign_keys = ON;"); } catch { /* ignore */ }
    try { db.exec("DETACH DATABASE restore_src;"); } catch { /* ignore */ }
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
  }
  initOrgSchema(db, withTx);
  // 恢复后强制重跑东八区时间迁移（兼容早期 UTC 备份），并清理/吊销普通账号旧活跃会话防止回滚越权
  try { db.prepare("DELETE FROM kv_store WHERE key = 'shanghai_time_v1'").run(); } catch { /* ignore */ }
  try { migrateStoredTimesToShanghai(db); } catch { /* ignore */ }
  try { db.prepare("UPDATE user_sessions SET revoked = 1 WHERE role != 'admin' AND revoked = 0").run(); } catch { /* ignore */ }
  cleanupSecurityTables(db);
  clearBruteForceRuntimeCache();
  clearSessionTouchCache();
  clearSecurityGuardRuntimeCache();
  try { reloadAutoBackupScheduler(dataDir, uploadsDir); } catch { /* ignore */ }
  try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignore */ }
  return { ok: true, restoredUploads, stats: getDatabaseStats(dataDir, uploadsDir) };
};

export const restoreDatabaseFromBase64 = (dataDir, base64Data, uploadsDir = "") => {
  const clean = String(base64Data || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (!clean) return { error: "请先选择需要恢复的备份文件（.qsbak 或 .db）" };
  return restoreDatabaseFromBuffer(dataDir, Buffer.from(clean, "base64"), uploadsDir);
};
