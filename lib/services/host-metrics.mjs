/**
 * 主机实时负载采样器与本机极限压测容量基准单源头服务。
 *
 * 职责：
 * - 每 2 秒极轻量采集一次整机 CPU（含同机其他服务）、QuizSprint 进程单核 CPU、整机/进程内存、
 *   Node 事件循环延迟（P95/Mean）以及实时 HTTP RPS 与出网 Mbps，保留最近 30 点（约 60 秒）趋势缓冲；
 * - 持久化管理员压测得到的本机容量极限基准与历史演进记录（最多 12 条，便于每增删服务后对比容量变化）。
 */
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { getDb } from "../core/db.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";

const KV_KEY = "host_capacity_baseline";
const HISTORY_POINTS = 30;
const MAX_BASELINE_HISTORY = 12;
const SAMPLE_MS = 2000;

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const clampNum = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

const readCpuTotals = () => {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    const t = c.times || {};
    idle += t.idle || 0;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
  }
  return { idle, total, cores: cpus.length || 1, model: cpus[0]?.model || "" };
};

let samplerTimer = null;
let elMonitor = null;
let prevHostCpu = readCpuTotals();
let prevProcCpu = process.cpuUsage();
let prevSampleHr = process.hrtime.bigint();
let winReqCount = 0;
let winBytesOut = 0;
const trend = [];
let latestSample = {
  hostCpuPct: 0,
  procCpuPct: 0,
  otherCpuPct: 0,
  hostMemPct: 0,
  hostMemUsedBytes: 0,
  hostMemTotalBytes: os.totalmem(),
  procRssBytes: process.memoryUsage().rss,
  procHeapUsedBytes: process.memoryUsage().heapUsed,
  procMemSharePct: 0,
  eventLoopLagP95Ms: 0,
  eventLoopLagMeanMs: 0,
  rps: 0,
  egressMbps: 0,
  loadAvg1m: 0,
  ts: ""
};

/** 在 HTTP 响应 finish 阶段极轻记录吞吐与出网字节数（零分配） */
export const recordHttpTraffic = (bytesOut = 0) => {
  winReqCount += 1;
  const b = Number(bytesOut);
  if (Number.isFinite(b) && b > 0) winBytesOut += b;
};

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
  // 贴近 macOS 活动监视器可用内存口径：free + inactive + speculative + purgeable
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

/** 优先读取 Linux MemAvailable 与 macOS vm_stat 可用页（排除可回收缓存），避免空闲主机误报 99% */
const readAvailableMemBytes = () => {
  if (process.platform === "linux") {
    try {
      const text = fs.readFileSync("/proc/meminfo", "utf8");
      const m = text.match(/^MemAvailable:\s+(\d+)\s+kB/m);
      if (m) return Number(m[1]) * 1024;
    } catch {}
  } else if (process.platform === "darwin") {
    if (darwinAvailBytes === null) {
      // 仅进程首帧同步读取一次，防止启动后首 2 秒内误报 98% 内存告警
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

const sampleOnce = () => {
  const nowHr = process.hrtime.bigint();
  const elapsedSec = Math.max(0.05, Number(nowHr - prevSampleHr) / 1e9);
  prevSampleHr = nowHr;

  const curHost = readCpuTotals();
  const dTotal = Math.max(1, curHost.total - prevHostCpu.total);
  const dIdle = Math.max(0, curHost.idle - prevHostCpu.idle);
  const hostCpuPct = clampNum(((dTotal - dIdle) / dTotal) * 100, 0, 100, 0);
  prevHostCpu = curHost;

  const curProc = process.cpuUsage();
  const dProcUs = Math.max(0, (curProc.user - prevProcCpu.user) + (curProc.system - prevProcCpu.system));
  prevProcCpu = curProc;
  // 单进程 Node.js 主线程 100% = 打满 1 颗核心，最能反映事件循环饱和度
  const procCpuPct = clampNum((dProcUs / (elapsedSec * 1e6)) * 100, 0, 100, 0);
  const procHostEquivPct = procCpuPct / Math.max(1, curHost.cores);
  const otherCpuPct = clampNum(hostCpuPct - procHostEquivPct, 0, 100, 0);

  const mem = process.memoryUsage();
  const totalMem = Math.max(1, os.totalmem());
  const freeMem = Math.min(totalMem, Math.max(0, readAvailableMemBytes()));
  const usedMem = Math.max(0, totalMem - freeMem);
  const hostMemPct = clampNum((usedMem / totalMem) * 100, 0, 100, 0);
  const procMemSharePct = clampNum((mem.rss / totalMem) * 100, 0, 100, 0);

  let lagP95 = 0;
  let lagMean = 0;
  if (elMonitor) {
    const p95Ns = Number(elMonitor.percentile(95));
    const meanNs = Number(elMonitor.mean);
    if (Number.isFinite(p95Ns) && p95Ns >= 0) lagP95 = p95Ns / 1e6;
    if (Number.isFinite(meanNs) && meanNs >= 0) lagMean = meanNs / 1e6;
    elMonitor.reset();
  }

  const rps = winReqCount / elapsedSec;
  const egressMbps = (winBytesOut * 8) / (elapsedSec * 1_000_000);
  winReqCount = 0;
  winBytesOut = 0;

  const iso = shanghaiNowIso();
  latestSample = {
    hostCpuPct: round1(hostCpuPct),
    procCpuPct: round1(procCpuPct),
    otherCpuPct: round1(otherCpuPct),
    hostMemPct: round1(hostMemPct),
    hostMemUsedBytes: usedMem,
    hostMemTotalBytes: totalMem,
    procRssBytes: mem.rss,
    procHeapUsedBytes: mem.heapUsed,
    procMemSharePct: round1(procMemSharePct),
    eventLoopLagP95Ms: round1(lagP95),
    eventLoopLagMeanMs: round1(lagMean),
    rps: round1(rps),
    egressMbps: round2(egressMbps),
    loadAvg1m: round2((os.loadavg?.()[0]) || 0),
    ts: iso.slice(11, 19)
  };
  trend.push({
    ts: latestSample.ts,
    hostCpuPct: latestSample.hostCpuPct,
    procCpuPct: latestSample.procCpuPct,
    hostMemPct: latestSample.hostMemPct,
    lagMs: latestSample.eventLoopLagP95Ms,
    rps: latestSample.rps,
    egressMbps: latestSample.egressMbps
  });
  if (trend.length > HISTORY_POINTS) trend.shift();
};

/** 启动后台常驻主机指标采样器，返回停止函数供优雅退出清理 */
export const startHostMetricsSampler = () => {
  if (samplerTimer) return () => {};
  try {
    elMonitor = monitorEventLoopDelay({ resolution: 20 });
    elMonitor.enable();
  } catch {
    elMonitor = null;
  }
  sampleOnce();
  samplerTimer = setInterval(sampleOnce, SAMPLE_MS);
  samplerTimer.unref?.();
  return () => {
    if (samplerTimer) { clearInterval(samplerTimer); samplerTimer = null; }
    try { elMonitor?.disable(); } catch {}
    elMonitor = null;
  };
};

export const normalizeBaselineEntry = (raw = {}, fallback = {}) => ({
  id: String(raw.id || fallback.id || `cap_${crypto.randomBytes(4).toString("hex")}`).slice(0, 32),
  label: String(raw.label || fallback.label || "本机压测基准").trim().slice(0, 60) || "本机压测基准",
  multiCore: Boolean(raw.multiCore ?? fallback.multiCore ?? false),
  maxPracticeUsers: Math.round(clampNum(raw.maxPracticeUsers, 10, 500000, fallback.maxPracticeUsers || 0)),
  breakPracticeUsers: Math.round(clampNum(raw.breakPracticeUsers, 0, 500000, fallback.breakPracticeUsers || 0)),
  crashPracticeUsers: Math.round(clampNum(raw.crashPracticeUsers, 0, 500000, fallback.crashPracticeUsers || 0)),
  maxExamBurst: Math.round(clampNum(raw.maxExamBurst, 5, 100000, fallback.maxExamBurst || 0)),
  breakExamBurst: Math.round(clampNum(raw.breakExamBurst, 0, 100000, fallback.breakExamBurst || 0)),
  crashExamBurst: Math.round(clampNum(raw.crashExamBurst, 0, 100000, fallback.crashExamBurst || 0)),
  maxLoginBurst: Math.round(clampNum(raw.maxLoginBurst, 5, 100000, fallback.maxLoginBurst || 0)),
  breakLoginBurst: Math.round(clampNum(raw.breakLoginBurst, 0, 100000, fallback.breakLoginBurst || 0)),
  crashLoginBurst: Math.round(clampNum(raw.crashLoginBurst, 0, 100000, fallback.crashLoginBurst || 0)),
  bandwidthMbps: round1(clampNum(raw.bandwidthMbps, 1, 10000, fallback.bandwidthMbps || 5)),
  peakRps: round1(clampNum(raw.peakRps, 0, 500000, fallback.peakRps || 0)),
  peakMbps: round2(clampNum(raw.peakMbps, 0, 10000, fallback.peakMbps || 0)),
  peakProcCpu: round1(clampNum(raw.peakProcCpu, 0, 1000, fallback.peakProcCpu || 0)),
  peakHostCpu: round1(clampNum(raw.peakHostCpu, 0, 1000, fallback.peakHostCpu || 0)),
  peakLagMs: round1(clampNum(raw.peakLagMs, 0, 100000, fallback.peakLagMs || 0)),
  bottleneck: String(raw.bottleneck || fallback.bottleneck || "").trim().slice(0, 140),
  hostSummary: String(raw.hostSummary || fallback.hostSummary || `${os.cpus()?.length || 1}C · ${(os.totalmem() / (1024 ** 3)).toFixed(1)}G`).trim().slice(0, 80),
  measuredAt: String(raw.measuredAt || fallback.measuredAt || shanghaiNowIso()).trim().slice(0, 40)
});

/** 读取已校准的本机压测容量基准与历史对比记录 */
export const getCapacityBaseline = (dataDir) => {
  try {
    const row = getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = ?").get(KV_KEY);
    if (!row) return { current: null, history: [] };
    const parsed = JSON.parse(row.value_json || "{}");
    const current = parsed.current ? normalizeBaselineEntry(parsed.current) : null;
    const history = Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_BASELINE_HISTORY).map((x) => normalizeBaselineEntry(x)) : [];
    return { current, history };
  } catch {
    return { current: null, history: [] };
  }
};

/** 保存新的压测容量基准，并自动追加到历史演进列表便于多服务横向对比 */
export const saveCapacityBaseline = (dataDir, input = {}) => {
  const prev = getCapacityBaseline(dataDir);
  const maxPracticeUsers = Math.round(clampNum(input.maxPracticeUsers, 0, 500000, 0));
  const maxExamBurst = Math.round(clampNum(input.maxExamBurst, 0, 100000, 0));
  if (maxPracticeUsers < 10 && maxExamBurst < 5) {
    return { error: "请至少填写有效的日常刷题上限（>=10）或集中开考上限（>=5）" };
  }
  const entry = normalizeBaselineEntry({
    ...input,
    id: `cap_${crypto.randomBytes(4).toString("hex")}`,
    measuredAt: input.measuredAt || shanghaiNowIso()
  });
  const history = input.recordHistory === false
    ? prev.history
    : [entry, ...prev.history.filter((x) => x.id !== entry.id)].slice(0, MAX_BASELINE_HISTORY);
  const next = { current: entry, history };
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(KV_KEY, JSON.stringify(next));
  return { ok: true, baseline: next };
};

/** 删除单条历史压测记录（若删的是当前生效项则自动回退到上一条） */
export const deleteCapacityHistoryItem = (dataDir, id) => {
  const targetId = String(id || "").trim();
  const prev = getCapacityBaseline(dataDir);
  const history = prev.history.filter((x) => x.id !== targetId);
  if (history.length === prev.history.length) return { error: "未找到对应压测记录" };
  const current = prev.current?.id === targetId ? (history[0] || null) : prev.current;
  const next = { current, history };
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(KV_KEY, JSON.stringify(next));
  return { ok: true, baseline: next };
};

const readLiveOccupancy = (dataDir) => {
  try {
    const db = getDb(dataDir);
    const nowIso = shanghaiNowIso();
    const activeSince = formatShanghaiIso(Date.now() - 3 * 60 * 1000);
    const ses = db.prepare(`
      SELECT COUNT(*) AS sessions, COUNT(DISTINCT user_id) AS users
      FROM user_sessions
      WHERE revoked = 0 AND last_seen_at >= ? AND expires_at > ?
    `).get(activeSince, nowIso) || {};
    const ex = db.prepare(`
      SELECT COUNT(*) AS activeExams
      FROM exam_sessions
      WHERE status = 'active' AND expires_at > ?
    `).get(nowIso) || {};
    return {
      activeUsers: Number(ses.users || 0),
      activeSessions: Number(ses.sessions || 0),
      activeExams: Number(ex.activeExams || 0)
    };
  } catch {
    return { activeUsers: 0, activeSessions: 0, activeExams: 0 };
  }
};

/** 计算主机综合负载与容量占用快照（供超管实时仪表盘轮询） */
export const getHostMetricsSnapshot = (dataDir) => {
  if (!trend.length) sampleOnce();
  const occupancy = readLiveOccupancy(dataDir);
  const baseline = getCapacityBaseline(dataDir);
  const cur = baseline.current;
  const bwLimit = cur?.bandwidthMbps || 5;
  const userCapPct = cur?.maxPracticeUsers ? round1(Math.min(100, (occupancy.activeUsers / cur.maxPracticeUsers) * 100)) : null;
  const examCapPct = cur?.maxExamBurst ? round1(Math.min(100, (occupancy.activeExams / cur.maxExamBurst) * 100)) : null;
  const bwPct = round1(Math.min(100, (latestSample.egressMbps / Math.max(0.5, bwLimit)) * 100));
  const lagPct = round1(Math.min(100, (latestSample.eventLoopLagP95Ms / 250) * 100));
  // 综合水位取各项压力最大值（整机CPU、进程单核CPU、整机内存、带宽与在线容量占比）
  const overallPct = round1(Math.max(
    latestSample.hostCpuPct,
    latestSample.procCpuPct,
    latestSample.hostMemPct,
    bwPct,
    lagPct,
    userCapPct || 0,
    examCapPct || 0
  ));
  const level = overallPct >= 80 ? "bad" : (overallPct >= 55 ? "warn" : "ok");
  const cpuInfo = os.cpus() || [];
  return {
    host: {
      platform: os.platform(),
      arch: os.arch(),
      cores: cpuInfo.length || 1,
      cpuModel: String(cpuInfo[0]?.model || "").trim(),
      totalMemBytes: os.totalmem(),
      uptimeSeconds: Math.floor(os.uptime())
    },
    current: latestSample,
    occupancy,
    gauges: {
      overallPct,
      level,
      userCapPct,
      examCapPct,
      bandwidthPct: bwPct,
      bandwidthLimitMbps: bwLimit
    },
    baseline,
    trend: [...trend]
  };
};
