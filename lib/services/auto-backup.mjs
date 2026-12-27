import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createBackupBuffer, getDb } from "../core/db.mjs";
import { recordServerError } from "../core/error-tracker.mjs";
import { createFullBackupBundleBuffer, MAX_RESTORE_BYTES } from "./db-restore.mjs";
import { formatShanghaiIso, formatShanghaiStamp, shanghaiNowIso } from "../core/shanghai-time.mjs";

const BACKUP_CONFIG_KEY = "auto_backup_config";
const BACKUP_STATUS_KEY = "auto_backup_status";
const BACKUP_NAME_RE = /^(auto|manual)-[a-zA-Z0-9_-]+\.(qsbak|db)$/;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FORBIDDEN_SYS_DIRS = [
  "/bin", "/sbin", "/usr", "/etc", "/private/etc", "/lib", "/lib64", "/boot", "/dev", "/proc", "/sys", "/run", "/System",
  path.join(REPO_ROOT, "public"), path.join(REPO_ROOT, "lib"), path.join(REPO_ROOT, "deploy"),
  path.join(REPO_ROOT, "docs"), path.join(REPO_ROOT, ".git"), path.join(REPO_ROOT, "scripts")
];
const DEFAULT_BACKUP_CONFIG = {
  enabled: true,
  intervalHours: 24,
  keepCount: 7,
  backupDir: "",
  format: "full"
};
const schedulers = new Map();

const clampNum = (val, min, max, fallback) => {
  const n = Number(val);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const resolveRealExisting = (targetPath) => {
  let cur = path.resolve(targetPath);
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  try {
    return tail.length ? path.join(fs.realpathSync(cur), ...tail) : fs.realpathSync(cur);
  } catch {
    return path.resolve(targetPath);
  }
};

const isForbiddenPath = (resolved, dataDir = "") => {
  const norm = resolveRealExisting(resolved);
  const realRepo = resolveRealExisting(REPO_ROOT);
  if (norm === path.parse(norm).root || norm === realRepo) return true;
  const repoForbidden = ["public", "lib", "deploy", "docs", ".git", "scripts"].map((sub) => resolveRealExisting(path.join(realRepo, sub)));
  const extraDirs = dataDir
    ? [resolveRealExisting(path.join(dataDir, "uploads")), resolveRealExisting(path.join(dataDir, "todo-assets")), resolveRealExisting(path.join(dataDir, "feedback-assets"))]
    : [];
  return [...FORBIDDEN_SYS_DIRS, ...repoForbidden, ...extraDirs].some((dir) => norm === dir || norm.startsWith(`${dir}${path.sep}`));
};

export const resolveBackupDir = (dataDir, backupDir = "") => {
  const base = path.resolve(dataDir);
  const custom = String(backupDir || "").trim();
  return custom ? path.resolve(base, custom) : path.join(base, "backups");
};

const normalizeBackupConfig = (raw = {}) => ({
  enabled: raw.enabled !== false,
  intervalHours: clampNum(raw.intervalHours, 1, 720, DEFAULT_BACKUP_CONFIG.intervalHours),
  keepCount: Math.trunc(clampNum(raw.keepCount, 1, 90, DEFAULT_BACKUP_CONFIG.keepCount)),
  backupDir: String(raw.backupDir ?? "").trim(),
  format: raw.format === "db" ? "db" : "full"
});

/** 读取自动备份配置与实际生效的服务器存储目录 */
export const getAutoBackupConfig = (dataDir) => {
  const db = getDb(dataDir);
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(BACKUP_CONFIG_KEY);
  let parsed = {};
  if (row) {
    try { parsed = JSON.parse(row.value_json || "{}"); } catch { parsed = {}; }
  }
  const config = normalizeBackupConfig(parsed);
  return { config, resolvedDir: resolveBackupDir(dataDir, config.backupDir) };
};

export const getAutoBackupStatus = (dataDir) => {
  const row = getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = ?").get(BACKUP_STATUS_KEY);
  try { return JSON.parse(row?.value_json || "{}") || {}; }
  catch { return {}; }
};

const reportBackupResult = (dataDir, error) => {
  const at = shanghaiNowIso();
  const errorCode = String(error?.code || "BACKUP_FAILED").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
  if (error) {
    console.error(`[backup] ${at} 备份失败 (${errorCode})`);
    recordServerError({ method: "JOB", pathname: "/api/admin/backups/run", error: new Error(`自动备份失败 (${errorCode})`) });
  }
  try {
    const previous = getAutoBackupStatus(dataDir);
    const status = error
      ? { ...previous, lastFailedAt: at, errorCode, consecutiveFailures: Number(previous.consecutiveFailures || 0) + 1 }
      : { ...previous, lastSucceededAt: at, errorCode: "", consecutiveFailures: 0 };
    getDb(dataDir).prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES (?, ?)")
      .run(BACKUP_STATUS_KEY, JSON.stringify(status));
  } catch (statusError) {
    console.error(`[backup] ${at} 无法保存备份状态 (${statusError.code || "STATUS_WRITE_FAILED"})`);
  }
};

/** 校验并持久化自动备份策略与服务器存储目录 */
export const saveAutoBackupConfig = (dataDir, input = {}) => {
  const cleanDir = String(input.backupDir ?? "").trim();
  if (cleanDir.includes("\0") || cleanDir.length > 260) {
    return { error: "备份存储路径格式无效" };
  }
  const resolvedDir = resolveBackupDir(dataDir, cleanDir);
  if (isForbiddenPath(resolvedDir, dataDir)) {
    return { error: `禁止将备份写入受保护或系统目录：${resolvedDir}` };
  }
  try {
    fs.mkdirSync(resolvedDir, { recursive: true });
    fs.accessSync(resolvedDir, fs.constants.W_OK);
  } catch (err) {
    return { error: `备份路径不可写（${resolvedDir}）：${err instanceof Error ? err.message : "权限不足"}` };
  }
  const cur = getAutoBackupConfig(dataDir).config;
  const config = normalizeBackupConfig({
    enabled: input.enabled ?? cur.enabled,
    intervalHours: input.intervalHours ?? cur.intervalHours,
    keepCount: input.keepCount ?? cur.keepCount,
    backupDir: cleanDir,
    format: input.format ?? cur.format
  });
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(BACKUP_CONFIG_KEY, JSON.stringify(config));
  return { config, resolvedDir };
};

/** 列举本地自动滚动备份（按修改时间倒序，跳过符号链接与非普通文件） */
export const listAutoBackups = (dataDir, customDir = "") => {
  const dir = customDir || getAutoBackupConfig(dataDir).resolvedDir;
  if (!fs.existsSync(dir)) return [];
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    if (!BACKUP_NAME_RE.test(name)) continue;
    try {
      const st = fs.lstatSync(path.join(dir, name));
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const source = name.startsWith("manual-") ? "manual" : "auto";
      items.push({ name, source, sizeBytes: st.size, canHotRestore: st.size <= MAX_RESTORE_BYTES, createdAt: formatShanghaiIso(st.mtime), mtimeMs: st.mtimeMs });
    } catch { /* 忽略悬空或不可读条目 */ }
  }
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs).map(({ mtimeMs, ...rest }) => rest);
};

export const getAutoBackupFile = (dataDir, filename) => {
  const name = path.basename(String(filename || ""));
  if (!BACKUP_NAME_RE.test(name)) return null;
  const dir = getAutoBackupConfig(dataDir).resolvedDir;
  if (isForbiddenPath(dir, dataDir)) return null;
  const full = path.join(dir, name);
  try {
    const lst = fs.lstatSync(full);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    const realDir = fs.realpathSync(dir);
    const realFull = fs.realpathSync(full);
    if (!realFull.startsWith(`${realDir}${path.sep}`)) return null;
    return { name, full, sizeBytes: lst.size, canHotRestore: lst.size <= MAX_RESTORE_BYTES };
  } catch {
    return null;
  }
};

/** 删除指定名称的自动备份文件 */
export const deleteAutoBackupFile = (dataDir, filename) => {
  const found = getAutoBackupFile(dataDir, filename);
  if (!found) return { error: "备份文件不存在" };
  fs.unlinkSync(found.full);
  return { ok: true, name: found.name, backups: listAutoBackups(dataDir) };
};

/** 生成自动备份快照并按保留份数滚动裁剪 */
const writeAutoBackup = (dataDir, uploadsDir, opts) => {
  const { config, resolvedDir } = getAutoBackupConfig(dataDir);
  if (isForbiddenPath(resolvedDir, dataDir)) {
    return { error: "自动备份目录处于受保护路径，已拒绝写入" };
  }
  const force = Boolean(opts.force);
  if (!force && !config.enabled) {
    return { skipped: true, reason: "disabled", name: "", backups: listAutoBackups(dataDir, resolvedDir) };
  }
  const keepCount = Math.max(1, Math.min(90, Number(opts.keep || config.keepCount || 7)));
  const format = opts.format || config.format;
  const intervalMs = config.intervalHours * 3600 * 1000;
  fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });

  const existing = listAutoBackups(dataDir, resolvedDir);
  if (!force && existing.length && (Date.now() - Date.parse(existing[0].createdAt)) < Math.max(0, intervalMs - 15000)) {
    return { skipped: true, name: existing[0].name, backups: existing };
  }

  const stamp = formatShanghaiStamp(new Date());
  const ext = format === "db" ? "db" : "qsbak";
  const prefix = opts.source === "manual" ? "manual" : "auto";
  const filename = `${prefix}-${stamp}.${ext}`;
  const buf = ext === "db" ? createBackupBuffer(dataDir) : createFullBackupBundleBuffer(dataDir, uploadsDir);
  const targetPath = path.join(resolvedDir, filename);
  const tmpPath = path.join(resolvedDir, `.${filename}.${process.pid}.tmp`);
  // 同目录临时文件原子改名落盘，防止进程中断留下半截损坏备份
  try {
    fs.writeFileSync(tmpPath, buf, { mode: 0o600, flush: true });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }

  for (const old of listAutoBackups(dataDir, resolvedDir).slice(keepCount)) {
    try { fs.unlinkSync(path.join(resolvedDir, old.name)); } catch { /* ignore */ }
  }
  return { skipped: false, name: filename, sizeBytes: buf.length, format: ext, resolvedDir, backups: listAutoBackups(dataDir, resolvedDir) };
};

export const runAutoBackup = (dataDir, uploadsDir = "", opts = {}) => {
  try {
    const result = writeAutoBackup(dataDir, uploadsDir, opts);
    if (!result.skipped && !result.error) reportBackupResult(dataDir, null);
    return result;
  } catch (error) {
    reportBackupResult(dataDir, error);
    throw error;
  }
};

export const getAutoBackupOverview = (dataDir) => {
  const { config, resolvedDir } = getAutoBackupConfig(dataDir);
  const status = getAutoBackupStatus(dataDir);
  try { return { config, resolvedDir, status, backups: listAutoBackups(dataDir, resolvedDir) }; }
  catch { return { config, resolvedDir, status: { ...status, directoryUnavailable: true }, backups: [] }; }
};

const stopScheduler = (key) => {
  const prev = schedulers.get(key);
  if (!prev) return;
  clearTimeout(prev.initTimer);
  clearInterval(prev.loopTimer);
  schedulers.delete(key);
};

/** 按当前配置启动或热重载自动备份定时器 */
export const reloadAutoBackupScheduler = (dataDir, uploadsDir = "") => {
  const key = path.resolve(dataDir);
  stopScheduler(key);
  if (process.env.NODE_ENV === "test" || process.env.AUTO_BACKUP_DISABLED === "1") {
    return () => {};
  }
  const { config } = getAutoBackupConfig(dataDir);
  if (!config.enabled) return () => {};
  const tickMs = Math.max(60000, Math.min(config.intervalHours * 3600 * 1000, 3600 * 1000));
  const tick = () => {
    try { runAutoBackup(dataDir, uploadsDir); } catch { /* runAutoBackup 已记录事件，等待下次重试 */ }
  };
  const initTimer = setTimeout(tick, 15000);
  initTimer.unref?.();
  const loopTimer = setInterval(tick, tickMs);
  loopTimer.unref?.();
  schedulers.set(key, { initTimer, loopTimer });
  return () => stopScheduler(key);
};

export const startAutoBackupScheduler = reloadAutoBackupScheduler;
