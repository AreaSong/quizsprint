/**
 * 主机底层指标采集原语（零外部依赖）：
 * - macOS / Linux 可用内存读取（排除可回收页缓存）；
 * - Linux `/proc/net/dev` 整机非环回网卡入站/出站字节采样；
 * - 宿主机磁盘余量（`fs.statfsSync`）与 QuizSprint 主库 / WAL / 附件 / 备份分项体积（30 秒缓存）；
 * - 极轻量固定长度环形 HTTP 延迟与状态码统计器（实时 P50/P95、4xx/5xx 比例、inFlight 并发数）。
 */
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

let darwinAvailBytes = null;
let darwinMemReading = false;

const parseDarwinVmStatBytes = (stdout) => {
  const text = String(stdout || "");
  if (!text) return null;
  const pageMatch = text.match(/page size of (\d+) bytes/i);
  const pageSize = pageMatch ? Number(pageMatch[1]) : 16384;
  const readPages = (label) => {
    const m = text.match(new RegExp(`${label}:\\s+(\\d+)\\.`, "i"));
    return m ? Number(m[1]) : 0;
  };
  const availPages = readPages("Pages free")
    + readPages("Pages inactive")
    + readPages("Pages speculative")
    + readPages("Pages purgeable");
  return availPages > 0 && pageSize > 0 ? availPages * pageSize : null;
};

const refreshDarwinAvailMemAsync = () => {
  if (process.platform !== "darwin" || darwinMemReading) return;
  darwinMemReading = true;
  execFile("vm_stat", [], { timeout: 1500 }, (err, stdout) => {
    darwinMemReading = false;
    if (err || !stdout) return;
    const bytes = parseDarwinVmStatBytes(stdout);
    if (bytes) darwinAvailBytes = bytes;
  });
};

/** 读取排除系统可回收缓存后的真实可用内存字节数 */
export const readAvailableMemBytes = () => {
  if (process.platform === "linux") {
    try {
      const text = fs.readFileSync("/proc/meminfo", "utf8");
      const m = text.match(/^MemAvailable:\s+(\d+)\s+kB/m);
      if (m) return Number(m[1]) * 1024;
    } catch {}
  } else if (process.platform === "darwin") {
    if (darwinAvailBytes === null) {
      try {
        const bytes = parseDarwinVmStatBytes(execFileSync("vm_stat", [], { timeout: 1000, encoding: "utf8" }));
        if (bytes) darwinAvailBytes = bytes;
      } catch {}
    } else {
      refreshDarwinAvailMemAsync();
    }
    if (Number.isFinite(darwinAvailBytes) && darwinAvailBytes > 0) return darwinAvailBytes;
  }
  return Math.max(0, os.freemem());
};

/** Linux 环境下读取 `/proc/net/dev` 全机非环回网卡收发累计字节（含同机其他服务流量） */
export const readLinuxHostNetBytes = () => {
  if (process.platform !== "linux") return null;
  try {
    const lines = fs.readFileSync("/proc/net/dev", "utf8").split("\n").slice(2);
    let rxBytes = 0;
    let txBytes = 0;
    let found = false;
    for (const line of lines) {
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      const iface = line.slice(0, idx).trim();
      if (!iface || iface === "lo" || iface.startsWith("veth")) continue;
      const cols = line.slice(idx + 1).trim().split(/\s+/);
      if (cols.length < 9) continue;
      const rx = Number(cols[0]);
      const tx = Number(cols[8]);
      if (Number.isFinite(rx) && Number.isFinite(tx)) {
        rxBytes += rx;
        txBytes += tx;
        found = true;
      }
    }
    return found ? { rxBytes, txBytes } : null;
  } catch {
    return null;
  }
};

const safeFileSize = (p) => {
  try { return fs.statSync(p).size || 0; } catch { return 0; }
};

const sumDirSize = (dirPath, depth = 0) => {
  let bytes = 0;
  let files = 0;
  if (depth > 3) return { bytes, files };
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dirPath, ent.name);
      if (ent.isFile()) {
        bytes += safeFileSize(full);
        files += 1;
      } else if (ent.isDirectory()) {
        const sub = sumDirSize(full, depth + 1);
        bytes += sub.bytes;
        files += sub.files;
      }
    }
  } catch {}
  return { bytes, files };
};

const storageCache = new Map();
const STORAGE_CACHE_MS = 30_000;

/** 采集宿主机磁盘空间占比与 QuizSprint 主库 / WAL / 附件 / 备份分项占用（30s 缓存防高频扫盘） */
export const readDiskAndStorageStats = (dataDir, force = false) => {
  const dir = path.resolve(dataDir || process.cwd());
  const now = Date.now();
  const cached = storageCache.get(dir);
  if (!force && cached && now - cached.at < STORAGE_CACHE_MS) return cached.data;

  let diskTotalBytes = 0;
  let diskFreeBytes = 0;
  let diskUsedBytes = 0;
  let diskUsedPct = 0;
  try {
    const statPath = fs.existsSync(dir) ? dir : process.cwd();
    const st = fs.statfsSync(statPath);
    const bsize = Number(st.bsize || 4096);
    diskTotalBytes = Math.max(0, Number(st.blocks || 0) * bsize);
    diskFreeBytes = Math.max(0, Number(st.bavail ?? st.bfree ?? 0) * bsize);
    diskUsedBytes = Math.max(0, diskTotalBytes - diskFreeBytes);
    diskUsedPct = diskTotalBytes > 0 ? round1((diskUsedBytes / diskTotalBytes) * 100) : 0;
  } catch {}

  const dbBytes = safeFileSize(path.join(dir, "question-bank.db"));
  const walBytes = safeFileSize(path.join(dir, "question-bank.db-wal"))
    + safeFileSize(path.join(dir, "question-bank.db-shm"));
  const uploads = sumDirSize(path.join(dir, "uploads"));
  const backups = sumDirSize(path.join(dir, "backups"));

  const data = {
    diskTotalBytes,
    diskUsedBytes,
    diskFreeBytes,
    diskUsedPct,
    dbBytes,
    walBytes,
    uploadsBytes: uploads.bytes,
    uploadsCount: uploads.files,
    backupsBytes: backups.bytes,
    backupsCount: backups.files,
    appTotalBytes: dbBytes + walBytes + uploads.bytes + backups.bytes
  };
  storageCache.set(dir, { at: now, data });
  return data;
};

/** 轻量固定环形 HTTP 延迟与错误率窗口统计器（近 60 秒 / 最近 240 请求） */
export const createHttpHealthTracker = (maxSamples = 240, windowMs = 60_000) => {
  const ring = [];
  let inFlight = 0;

  const begin = () => { inFlight += 1; };
  const record = ({ status = 200, ms = 0, finish = false } = {}) => {
    if (finish && inFlight > 0) inFlight -= 1;
    ring.push({ at: Date.now(), status: Number(status) || 200, ms: Math.max(0, Number(ms) || 0) });
    if (ring.length > maxSamples) ring.shift();
  };

  const snapshot = () => {
    const cutoff = Date.now() - windowMs;
    const recent = ring.filter((r) => r.at >= cutoff);
    const total = recent.length;
    if (!total) {
      return { inFlight, windowCount: 0, p50Ms: 0, p95Ms: 0, err4xx: 0, err5xx: 0, err4xxPct: 0, err5xxPct: 0, errPct: 0 };
    }
    const msList = recent.map((r) => r.ms).sort((a, b) => a - b);
    let err4xx = 0;
    let err5xx = 0;
    for (const r of recent) {
      if (r.status >= 500) err5xx += 1;
      else if (r.status >= 400) err4xx += 1;
    }
    const pct = (p) => round1(msList[Math.min(msList.length - 1, Math.max(0, Math.ceil((p / 100) * msList.length) - 1))]);
    return {
      inFlight,
      windowCount: total,
      p50Ms: pct(50),
      p95Ms: pct(95),
      err4xx,
      err5xx,
      err4xxPct: round1((err4xx / total) * 100),
      err5xxPct: round1((err5xx / total) * 100),
      errPct: round1(((err4xx + err5xx) / total) * 100)
    };
  };

  return { begin, record, snapshot };
};

const VALID_PHASES = new Set(["login", "practice", "exam", "mixed"]);
const VALID_VERDICTS = new Set(["pass", "warn", "crash"]);

/** 规范化压测逐档结构化指标（限制最多 100 档，防止历史基准膨胀） */
export const sanitizeBenchSteps = (rawSteps) => {
  if (!Array.isArray(rawSteps)) return [];
  const out = [];
  for (const s of rawSteps.slice(-100)) {
    if (!s || typeof s !== "object") continue;
    const phase = VALID_PHASES.has(s.phase) ? s.phase : "practice";
    const verdict = VALID_VERDICTS.has(s.verdict) ? s.verdict : "pass";
    out.push({
      phase,
      users: Math.max(0, Math.round(Number(s.users) || 0)),
      rps: round1(s.rps),
      errPct: round1(s.errPct),
      p95: round1(s.p95),
      hostCpu: round1(s.hostCpu),
      procCpu: round1(s.procCpu),
      memPct: round1(s.memPct),
      lagMs: round1(s.lagMs),
      verdict,
      label: String(s.label || "").trim().slice(0, 16) || (verdict === "crash" ? "绝对红线" : (verdict === "warn" ? "轻微卡顿" : "PASS")),
      refine: String(s.refine || "").trim().slice(0, 16)
    });
  }
  return out;
};

/** 规范化压测终端日志（限制最多 120 行、单行 260 字） */
export const sanitizeBenchLogs = (rawLogs) => {
  if (!Array.isArray(rawLogs)) return [];
  return rawLogs
    .slice(-120)
    .map((line) => String(line || "").replace(/\r/g, "").slice(0, 260))
    .filter(Boolean);
};

/** 为 3 秒高频轮询剥离大体积 steps/logs，仅保留轻量摘要标记 */
export const stripBaselineDetails = (entry) => {
  if (!entry) return null;
  const { steps, logs, ...rest } = entry;
  const stepCount = Array.isArray(steps) ? steps.length : Number(rest.stepCount || 0);
  const logCount = Array.isArray(logs) ? logs.length : Number(rest.logCount || 0);
  return { ...rest, stepCount, logCount, hasDetails: stepCount > 0 || logCount > 0 };
};
