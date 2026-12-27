import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import zlib from "node:zlib";
import { reloadAuthSecret } from "./auth.mjs";
import { reloadAutoBackupScheduler } from "./auto-backup.mjs";
import { broadcastClusterEvent } from "../core/cluster-ipc.mjs";
import { collectReferencedUploads, createBackupBuffer, getDatabaseStats, getDb, withTx } from "../core/db.mjs";
import { recordServerError } from "../core/error-tracker.mjs";
import { ensureFeedbackTable, getFeedbackAssetsDir, SAFE_FEEDBACK_ASSET_NAME } from "../stores/feedback-store.mjs";
import { initOrgSchema } from "../stores/org-schema.mjs";
import { clearSecurityGuardRuntimeCache } from "./security-guard.mjs";
import { clearBruteForceRuntimeCache } from "./security-policy.mjs";
import { cleanupSecurityTables, clearSessionTouchCache } from "../stores/session-store.mjs";
import { migrateStoredTimesToShanghai, shanghaiNowIso } from "../core/shanghai-time.mjs";
import { APP_VERSION, DB_SCHEMA_VERSION } from "../core/version.mjs";
import { getTodoAssetsDir, SAFE_TODO_ASSET_NAME } from "../stores/todo-assets.mjs";
import {
  hasRestoreAttachmentJournal, publishRestoreAttachments, recoverRestoreAttachments, SAFE_UPLOAD_NAME, stageRestoreAttachments
} from "./restore-attachments.mjs";

export const MAX_RESTORE_BYTES = 64 * 1024 * 1024;
const MAX_BUNDLE_CONTENT_BYTES = 160 * 1024 * 1024;
const recoveryRequired = new Set();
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
  "user_feedback",
  "user_messages",
  "user_message_blocks"
];
const RESTORE_KV_KEYS = [
  "registration_policy",
  "security_policy",
  "wrong_stats_manual_reset",
  "site_config",
  "content_updates",
  "auto_backup_config",
  "user_seen_updates",
  "project_todo_override",
  "todo_prefs_v1",
  "todo_roadmap_votes_v1",
  "todo_github_links_v1"
];

const collectSafeDirFiles = (dirPath, nameRe) => {
  const list = [];
  if (!dirPath || !fs.existsSync(dirPath)) return list;
  for (const name of fs.readdirSync(dirPath)) {
    if (!nameRe.test(name)) continue;
    const full = path.join(dirPath, name);
    if (fs.lstatSync(full).isFile()) {
      list.push({ name, base64: fs.readFileSync(full).toString("base64") });
    }
  }
  return list;
};

/** 打包 SQLite 原子快照、uploads/ 题库图片、data/todo-assets/ 与 data/feedback-assets/ 为单个 gzip 压缩包 (.qsbak) */
export const createFullBackupBundleBuffer = (dataDir, uploadsDir = "") => {
  const dbBase64 = createBackupBuffer(dataDir).toString("base64");
  const uploads = collectSafeDirFiles(uploadsDir, SAFE_UPLOAD_NAME);
  const todoAssets = collectSafeDirFiles(getTodoAssetsDir(dataDir), SAFE_TODO_ASSET_NAME);
  const feedbackAssets = collectSafeDirFiles(getFeedbackAssetsDir(dataDir), SAFE_FEEDBACK_ASSET_NAME);
  if (uploadsDir && !uploads.length && [...collectReferencedUploads(getDb(dataDir))].some((name) => SAFE_UPLOAD_NAME.test(name))) {
    throw Object.assign(new Error("题库引用了附件，但附件目录无可备份的图片"), { code: "BACKUP_UPLOADS_MISSING" });
  }
  const bundle = {
    format: "quizsprint-backup-v1",
    appVersion: APP_VERSION,
    schemaVersion: DB_SCHEMA_VERSION,
    createdAt: shanghaiNowIso(),
    dbBase64,
    uploads,
    todoAssets,
    feedbackAssets
  };
  const content = Buffer.from(JSON.stringify(bundle), "utf8");
  const compressed = content.length <= MAX_BUNDLE_CONTENT_BYTES ? zlib.gzipSync(content, { level: 6 }) : null;
  if (!compressed || compressed.length > MAX_RESTORE_BYTES) {
    throw Object.assign(new Error("全量备份包超过恢复大小上限"), { code: "BACKUP_TOO_LARGE" });
  }
  return compressed;
};

const decodeRestoreBuffer = (raw) => {
  if (!Buffer.isBuffer(raw) || raw.length < 128 || raw.length > MAX_RESTORE_BYTES) {
    return { error: "备份文件大小异常（最大支持 64MB 的 .qsbak 或 .db 文件）" };
  }
  if (raw[0] === 0x1f && raw[1] === 0x8b) {
    try {
      const jsonText = zlib.gunzipSync(raw, { maxOutputLength: MAX_BUNDLE_CONTENT_BYTES }).toString("utf8");
      const bundle = JSON.parse(jsonText);
      if (bundle?.format !== "quizsprint-backup-v1" || !bundle?.dbBase64) {
        return { error: "全量备份包格式无效" };
      }
      const sqliteBuf = Buffer.from(String(bundle.dbBase64), "base64");
      if (sqliteBuf.subarray(0, 16).toString("utf8") !== "SQLite format 3\0") {
        return { error: "全量备份包内的数据库已损坏" };
      }
      const uploads = Array.isArray(bundle.uploads) ? bundle.uploads : [];
      const todoAssets = Array.isArray(bundle.todoAssets) ? bundle.todoAssets : [];
      const feedbackAssets = Array.isArray(bundle.feedbackAssets) ? bundle.feedbackAssets : [];
      return { buf: sqliteBuf, uploads, todoAssets, feedbackAssets };
    } catch {
      return { error: "全量备份包解压或解析失败" };
    }
  }
  if (raw.length < 4096 || raw.subarray(0, 16).toString("utf8") !== "SQLite format 3\0") {
    return { error: "不是有效的 .qsbak 全量备份或 SQLite .db 数据库文件" };
  }
  return { buf: raw, uploads: null, todoAssets: null, feedbackAssets: null };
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

export const isRestoreRecoveryRequired = (dataDir) => recoveryRequired.has(path.resolve(dataDir));

export const recoverInterruptedRestore = (dataDir) => {
  const key = path.resolve(dataDir);
  if (!hasRestoreAttachmentJournal(key)) return;
  const db = getDb(key);
  try {
    withTx(db, () => recoverRestoreAttachments(db, key));
    recoveryRequired.delete(key);
  } catch (error) {
    recoveryRequired.add(key);
    throw new Error("附件恢复日志无法清理，请检查存储后重启服务", { cause: error });
  }
};

const savePreRestoreSnapshot = (dataDir) => {
  const filename = path.join(dataDir, "question-bank.pre-restore.db");
  const temp = `${filename}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, createBackupBuffer(dataDir), { mode: 0o600, flush: true });
    fs.renameSync(temp, filename);
  } finally {
    fs.rmSync(temp, { force: true });
  }
};

const replaceBusinessData = (db) => {
  const tables = db.prepare("SELECT name FROM restore_src.sqlite_master WHERE type = 'table'").all();
  const srcTables = new Set(tables.map((r) => r.name));
  for (const table of RESTORE_TABLES) {
    db.exec(`DELETE FROM main.${table}`);
    if (!srcTables.has(table)) continue;
    const mainCols = new Set(db.prepare(`PRAGMA main.table_info(${table})`).all().map((c) => c.name));
    const common = db.prepare(`PRAGMA restore_src.table_info(${table})`).all().map((c) => c.name).filter((c) => mainCols.has(c));
    if (!common.length) continue;
    const colSql = common.map((c) => `"${c}"`).join(", ");
    db.exec(`INSERT INTO main.${table} (${colSql}) SELECT ${colSql} FROM restore_src.${table}`);
  }
  const keys = RESTORE_KV_KEYS.map((key) => `'${key}'`).join(", ");
  db.exec(`DELETE FROM main.kv_store WHERE key IN (${keys})`);
  if (srcTables.has("kv_store")) {
    db.exec(`INSERT INTO main.kv_store (key, value_json) SELECT key, value_json FROM restore_src.kv_store WHERE key IN (${keys})`);
  }
};

const restoreBusinessData = (db, { dataDir, filename, uploadsDir, uploads, todoAssets, feedbackAssets }) => {
  const synchronous = db.prepare("PRAGMA synchronous").get().synchronous;
  db.prepare("ATTACH DATABASE ? AS restore_src").run(filename);
  let completed = false;
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    // 附件日志清理依赖提交标记已持久化，恢复事务使用 FULL 同步。
    if (uploads?.length || todoAssets?.length || feedbackAssets?.length) db.exec("PRAGMA synchronous = FULL;");
    const restored = withTx(db, () => {
      const extraBuckets = [];
      if (todoAssets?.length) extraBuckets.push({ key: "todo_assets", dest: getTodoAssetsDir(dataDir), items: todoAssets, nameRe: SAFE_TODO_ASSET_NAME });
      if (feedbackAssets?.length) extraBuckets.push({ key: "feedback_assets", dest: getFeedbackAssetsDir(dataDir), items: feedbackAssets, nameRe: SAFE_FEEDBACK_ASSET_NAME });
      const manifest = stageRestoreAttachments(dataDir, uploadsDir, uploads, extraBuckets);
      replaceBusinessData(db);
      // 重启也应看到相同的会话吊销与历史时间迁移状态。
      db.prepare("UPDATE user_sessions SET revoked = 1 WHERE role != 'admin' AND revoked = 0").run();
      db.prepare("DELETE FROM kv_store WHERE key = 'shanghai_time_v1'").run();
      return publishRestoreAttachments(db, dataDir, manifest);
    });
    completed = true;
    return restored;
  } finally {
    try {
      db.exec(`PRAGMA synchronous = ${Number(synchronous)}; PRAGMA foreign_keys = ON;`);
      db.exec("DETACH DATABASE restore_src;");
    } catch (error) {
      recoveryRequired.add(dataDir);
      throw Object.assign(new Error("无法恢复数据库连接设置，请重启服务", { cause: error }), { committed: completed });
    }
  }
};

const finalizeRestore = (db, dataDir, uploadsDir) => {
  initOrgSchema(db, withTx);
  migrateStoredTimesToShanghai(db);
  cleanupSecurityTables(db);
  clearBruteForceRuntimeCache();
  clearSessionTouchCache();
  clearSecurityGuardRuntimeCache();
  reloadAuthSecret(db);
  broadcastClusterEvent("security_cache_invalidate");
  broadcastClusterEvent("auth_secret_rotated");
  try { reloadAutoBackupScheduler(dataDir, uploadsDir); } catch { /* ignore */ }
  try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignore */ }
};

export const restoreDatabaseFromBuffer = (dataDir, rawBuffer, uploadsDir = "") => {
  const decoded = decodeRestoreBuffer(rawBuffer);
  if (decoded.error) return decoded;
  const resolved = path.resolve(dataDir);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "quizsprint-restore-"));
  try {
    const filename = path.join(work, "restore.db");
    fs.writeFileSync(filename, decoded.buf, { mode: 0o600 });
    if (!validateBackupFile(filename)) return { error: "备份文件损坏或缺少题库核心表" };
    const db = getDb(resolved);
    recoverInterruptedRestore(resolved);
    ensureFeedbackTable(db);
    savePreRestoreSnapshot(resolved);
    let restored;
    try {
      restored = restoreBusinessData(db, {
        dataDir: resolved,
        filename,
        uploadsDir,
        uploads: decoded.uploads,
        todoAssets: decoded.todoAssets,
        feedbackAssets: decoded.feedbackAssets
      });
    } catch (error) {
      if (isRestoreRecoveryRequired(resolved)) {
        const state = error.committed ? "恢复已提交" : "恢复中断";
        throw new Error(`${state}，请检查存储后重启服务`, { cause: error });
      }
      recoverInterruptedRestore(resolved);
      console.warn("[restore] 备份恢复已回滚", error.code || error.name);
      return { error: "恢复失败，已保留原数据库与附件，请检查备份和存储后重试" };
    }
    recoverInterruptedRestore(resolved);
    try { finalizeRestore(db, resolved, uploadsDir); }
    catch (error) {
      recoveryRequired.add(resolved);
      recordServerError({ method: "JOB", pathname: "/api/admin/db/restore", error });
      throw new Error("备份已恢复，恢复后检查失败，请检查管理日志后重启服务", { cause: error });
    }
    return {
      ok: true,
      restoredUploads: Number(restored?.byKey?.uploads || 0),
      restoredTodoAssets: Number(restored?.byKey?.todo_assets || 0),
      stats: getDatabaseStats(resolved, uploadsDir)
    };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
};

export const restoreDatabaseFromBase64 = (dataDir, base64Data, uploadsDir = "") => {
  const clean = String(base64Data || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (!clean) return { error: "请先选择需要恢复的备份文件（.qsbak 或 .db）" };
  return restoreDatabaseFromBuffer(dataDir, Buffer.from(clean, "base64"), uploadsDir);
};
