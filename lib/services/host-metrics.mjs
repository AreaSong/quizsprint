/**
 * 主机实时负载采样器与本机极限压测容量基准单源头服务。
 *
 * 职责：
 * - 每 2 秒极轻量采集整机 CPU（拆分 QuizSprint 单核与同机其他服务）、整机/进程内存与 V8 堆、
 *   1m/5m/15m 负载均值、双向网络吞吐（Linux 含整机网卡 RX/TX）、事件循环延迟、HTTP 实时 P50/P95/错误率与并发连接数，
 *   保留最近 30 点（约 60 秒）趋势缓冲；
 * - 结合宿主机磁盘余量与 QuizSprint 存储分项占用（主库/WAL/附件/备份），将「业务并发容量」与「硬件负载」解耦呈现；
 * - 持久化管理员压测得到的本机三段容量基准与历史演进记录（最多 12 条）。
 */
import crypto from "node:crypto";
import os from "node:os";
import v8 from "node:v8";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { getClusterAggregatedMetrics, getConfiguredClusterWorkers, isClusterWorker, reportWorkerMetrics } from "../core/cluster-ipc.mjs";
import { getDb } from "../core/db.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";
import {
  createHttpHealthTracker,
  readAvailableMemBytes,
  readDiskAndStorageStats,
  readLinuxHostNetBytes,
  sanitizeBenchLogs,
  sanitizeBenchSteps,
  stripBaselineDetails
} from "./host-metrics-collectors.mjs";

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
  const perCore = [];
  for (const c of cpus) {
    const t = c.times || {};
    const cIdle = t.idle || 0;
    const cTotal = (t.user || 0) + (t.nice || 0) + (t.sys || 0) + cIdle + (t.irq || 0);
    idle += cIdle;
    total += cTotal;
    perCore.push({ idle: cIdle, total: cTotal });
  }
  return { idle, total, perCore, cores: cpus.length || 1, model: cpus[0]?.model || "" };
};

let samplerTimer = null;
let elMonitor = null;
let prevHostCpu = readCpuTotals();
let prevProcCpu = process.cpuUsage();
let prevHostNet = readLinuxHostNetBytes();
let prevSampleHr = process.hrtime.bigint();
let winReqCount = 0;
let winBytesOut = 0;
let winBytesIn = 0;
const httpTracker = createHttpHealthTracker(240, 60_000);
const trend = [];

let latestSample = {
  hostCpuPct: 0,
  procCpuPct: 0,
  otherCpuPct: 0,
  corePcts: [],
  hostMemPct: 0,
  hostMemUsedBytes: 0,
  hostMemTotalBytes: os.totalmem(),
  procRssBytes: process.memoryUsage().rss,
  procHeapUsedBytes: process.memoryUsage().heapUsed,
  procHeapTotalBytes: process.memoryUsage().heapTotal,
  procHeapLimitBytes: v8.getHeapStatistics().heap_size_limit,
  procHeapPct: 0,
  procMemSharePct: 0,
  eventLoopLagP95Ms: 0,
  eventLoopLagMeanMs: 0,
  rps: 0,
  egressMbps: 0,
  ingressMbps: 0,
  netSource: "process",
  loadAvg1m: 0,
  loadAvg5m: 0,
  loadAvg15m: 0,
  httpP50Ms: 0,
  httpP95Ms: 0,
  httpErrPct: 0,
  httpErr4xxPct: 0,
  httpErr5xxPct: 0,
  httpInFlight: 0,
  httpWindowCount: 0,
  ts: ""
};

/** 请求进入时登记当前并发处理中数量 */
export const beginHttpRequest = () => {
  httpTracker.begin();
};

/** 在 HTTP 响应完成时记录出/入站字节、状态码与耗时（兼容旧单参数 bytesOut 调用） */
export const recordHttpTraffic = (input = 0) => {
  winReqCount += 1;
  if (typeof input === "number") {
    if (Number.isFinite(input) && input > 0) winBytesOut += input;
    httpTracker.record({ status: 200, ms: 0, finish: false });
    return;
  }
  if (!input || typeof input !== "object") return;
  const bOut = Number(input.bytesOut);
  const bIn = Number(input.bytesIn);
  if (Number.isFinite(bOut) && bOut > 0) winBytesOut += bOut;
  if (Number.isFinite(bIn) && bIn > 0) winBytesIn += bIn;
  httpTracker.record({ status: input.status, ms: input.ms, finish: Boolean(input.finish) });
};

const sampleOnce = () => {
  const nowHr = process.hrtime.bigint();
  const elapsedSec = Math.max(0.05, Number(nowHr - prevSampleHr) / 1e9);
  prevSampleHr = nowHr;

  const curHost = readCpuTotals();
  const dTotal = Math.max(1, curHost.total - prevHostCpu.total);
  const dIdle = Math.max(0, curHost.idle - prevHostCpu.idle);
  const hostCpuPct = clampNum(((dTotal - dIdle) / dTotal) * 100, 0, 100, 0);
  const corePcts = curHost.perCore.map((c, idx) => {
    const prev = prevHostCpu.perCore?.[idx];
    if (!prev) return 0;
    const dt = Math.max(1, c.total - prev.total);
    const di = Math.max(0, c.idle - prev.idle);
    return Math.round(clampNum(((dt - di) / dt) * 100, 0, 100, 0));
  });
  prevHostCpu = curHost;

  const curProc = process.cpuUsage();
  const dProcUs = Math.max(0, (curProc.user - prevProcCpu.user) + (curProc.system - prevProcCpu.system));
  prevProcCpu = curProc;
  const procCpuPct = clampNum((dProcUs / (elapsedSec * 1e6)) * 100, 0, 100, 0);
  const procHostEquivPct = procCpuPct / Math.max(1, curHost.cores);
  const otherCpuPct = clampNum(hostCpuPct - procHostEquivPct, 0, 100, 0);

  const mem = process.memoryUsage();
  const totalMem = Math.max(1, os.totalmem());
  const freeMem = Math.min(totalMem, Math.max(0, readAvailableMemBytes()));
  const usedMem = Math.max(0, totalMem - freeMem);
  const hostMemPct = clampNum((usedMem / totalMem) * 100, 0, 100, 0);
  const procMemSharePct = clampNum((mem.rss / totalMem) * 100, 0, 100, 0);
  const heapLimit = Math.max(1, v8.getHeapStatistics().heap_size_limit || mem.heapTotal || 1);
  const procHeapPct = clampNum((mem.heapUsed / heapLimit) * 100, 0, 100, 0);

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
  let egressMbps = (winBytesOut * 8) / (elapsedSec * 1_000_000);
  let ingressMbps = (winBytesIn * 8) / (elapsedSec * 1_000_000);
  let netSource = "process";
  const curNet = readLinuxHostNetBytes();
  if (curNet && prevHostNet) {
    const dTx = Math.max(0, curNet.txBytes - prevHostNet.txBytes);
    const dRx = Math.max(0, curNet.rxBytes - prevHostNet.rxBytes);
    egressMbps = (dTx * 8) / (elapsedSec * 1_000_000);
    ingressMbps = (dRx * 8) / (elapsedSec * 1_000_000);
    netSource = "host";
  }
  prevHostNet = curNet;
  winReqCount = 0;
  winBytesOut = 0;
  winBytesIn = 0;

  const loads = os.loadavg?.() || [0, 0, 0];
  const httpSnap = httpTracker.snapshot();
  const iso = shanghaiNowIso();
  latestSample = {
    hostCpuPct: round1(hostCpuPct),
    procCpuPct: round1(procCpuPct),
    otherCpuPct: round1(otherCpuPct),
    corePcts,
    hostMemPct: round1(hostMemPct),
    hostMemUsedBytes: usedMem,
    hostMemTotalBytes: totalMem,
    procRssBytes: mem.rss,
    procHeapUsedBytes: mem.heapUsed,
    procHeapTotalBytes: mem.heapTotal,
    procHeapLimitBytes: heapLimit,
    procHeapPct: round1(procHeapPct),
    procMemSharePct: round1(procMemSharePct),
    eventLoopLagP95Ms: round1(lagP95),
    eventLoopLagMeanMs: round1(lagMean),
    rps: round1(rps),
    egressMbps: round2(egressMbps),
    ingressMbps: round2(ingressMbps),
    netSource,
    loadAvg1m: round2(loads[0] || 0),
    loadAvg5m: round2(loads[1] || 0),
    loadAvg15m: round2(loads[2] || 0),
    httpP50Ms: httpSnap.p50Ms,
    httpP95Ms: httpSnap.p95Ms,
    httpErrPct: httpSnap.errPct,
    httpErr4xxPct: httpSnap.err4xxPct,
    httpErr5xxPct: httpSnap.err5xxPct,
    httpInFlight: httpSnap.inFlight,
    httpWindowCount: httpSnap.windowCount,
    ts: iso.slice(11, 19)
  };
  if (isClusterWorker()) reportWorkerMetrics(latestSample);
  const agg = isClusterWorker() ? getClusterAggregatedMetrics() : null;
  const effectiveRps = agg ? agg.totalRps : latestSample.rps;
  const effectiveEgress = agg && netSource !== "host" ? agg.totalEgressMbps : latestSample.egressMbps;
  const effectiveIngress = agg && netSource !== "host" ? agg.totalIngressMbps : latestSample.ingressMbps;
  const effectiveP95 = agg ? agg.maxHttpP95Ms : latestSample.httpP95Ms;
  trend.push({
    ts: latestSample.ts,
    hostCpuPct: latestSample.hostCpuPct,
    procCpuPct: agg ? agg.totalProcCpuPct : latestSample.procCpuPct,
    hostMemPct: latestSample.hostMemPct,
    lagMs: agg ? agg.maxLagP95Ms : latestSample.eventLoopLagP95Ms,
    rps: effectiveRps,
    egressMbps: effectiveEgress,
    ingressMbps: effectiveIngress,
    httpP95Ms: effectiveP95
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
  precision: ["quick", "deep", "ultra"].includes(raw.precision) ? raw.precision : (fallback.precision || "deep"),
  suite: raw.suite === "mixed" ? "mixed" : (fallback.suite || "full"),
  reservePct: Math.round(clampNum(raw.reservePct, 5, 30, fallback.reservePct || 5)),
  maxPracticeUsers: Math.round(clampNum(raw.maxPracticeUsers, 0, 500000, fallback.maxPracticeUsers || 0)),
  breakPracticeUsers: Math.round(clampNum(raw.breakPracticeUsers, 0, 500000, fallback.breakPracticeUsers || 0)),
  crashPracticeUsers: Math.round(clampNum(raw.crashPracticeUsers, 0, 500000, fallback.crashPracticeUsers || 0)),
  maxExamBurst: Math.round(clampNum(raw.maxExamBurst, 0, 100000, fallback.maxExamBurst || 0)),
  breakExamBurst: Math.round(clampNum(raw.breakExamBurst, 0, 100000, fallback.breakExamBurst || 0)),
  crashExamBurst: Math.round(clampNum(raw.crashExamBurst, 0, 100000, fallback.crashExamBurst || 0)),
  maxLoginBurst: Math.round(clampNum(raw.maxLoginBurst, 0, 100000, fallback.maxLoginBurst || 0)),
  breakLoginBurst: Math.round(clampNum(raw.breakLoginBurst, 0, 100000, fallback.breakLoginBurst || 0)),
  crashLoginBurst: Math.round(clampNum(raw.crashLoginBurst, 0, 100000, fallback.crashLoginBurst || 0)),
  maxMixedUsers: Math.round(clampNum(raw.maxMixedUsers, 0, 500000, fallback.maxMixedUsers || 0)),
  breakMixedUsers: Math.round(clampNum(raw.breakMixedUsers, 0, 500000, fallback.breakMixedUsers || 0)),
  crashMixedUsers: Math.round(clampNum(raw.crashMixedUsers, 0, 500000, fallback.crashMixedUsers || 0)),
  bandwidthMbps: round1(clampNum(raw.bandwidthMbps, 1, 10000, fallback.bandwidthMbps || 5)),
  peakRps: round1(clampNum(raw.peakRps, 0, 500000, fallback.peakRps || 0)),
  peakMbps: round2(clampNum(raw.peakMbps, 0, 10000, fallback.peakMbps || 0)),
  peakProcCpu: round1(clampNum(raw.peakProcCpu, 0, 1000, fallback.peakProcCpu || 0)),
  peakHostCpu: round1(clampNum(raw.peakHostCpu, 0, 1000, fallback.peakHostCpu || 0)),
  peakLagMs: round1(clampNum(raw.peakLagMs, 0, 100000, fallback.peakLagMs || 0)),
  bottleneck: String(raw.bottleneck || fallback.bottleneck || "").trim().slice(0, 140),
  hostSummary: String(raw.hostSummary || fallback.hostSummary || `${os.cpus()?.length || 1}C · ${(os.totalmem() / (1024 ** 3)).toFixed(1)}G`).trim().slice(0, 80),
  measuredAt: String(raw.measuredAt || fallback.measuredAt || shanghaiNowIso()).trim().slice(0, 40),
  steps: sanitizeBenchSteps(raw.steps ?? fallback.steps),
  logs: sanitizeBenchLogs(raw.logs ?? fallback.logs)
});

const readRawCapacityBaseline = (dataDir) => {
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

const toPublicBaseline = (raw) => ({
  current: stripBaselineDetails(raw.current),
  history: (raw.history || []).map((x) => stripBaselineDetails(x))
});

/** 读取已校准的本机压测容量基准与历史对比记录（默认剥离逐档详情以减轻 3 秒轮询体积） */
export const getCapacityBaseline = (dataDir, { includeDetails = false } = {}) => {
  const raw = readRawCapacityBaseline(dataDir);
  return includeDetails ? raw : toPublicBaseline(raw);
};

/** 按 ID 按需读取某条历史压测记录的完整可视化详情（含逐档曲线 steps 与日志） */
export const getCapacityHistoryDetail = (dataDir, id) => {
  const targetId = String(id || "").trim();
  const raw = readRawCapacityBaseline(dataDir);
  const found = raw.history.find((x) => x.id === targetId) || (raw.current?.id === targetId ? raw.current : null);
  if (!found) return { error: "未找到对应压测记录" };
  return { ok: true, item: { ...found, stepCount: found.steps.length, logCount: found.logs.length, hasDetails: found.steps.length > 0 || found.logs.length > 0 } };
};

/** 保存新的压测容量基准，并自动追加到历史演进列表便于多服务横向对比 */
export const saveCapacityBaseline = (dataDir, input = {}) => {
  const prev = readRawCapacityBaseline(dataDir);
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
  return { ok: true, baseline: toPublicBaseline(next) };
};

/** 将指定历史压测记录切换为当前生效满刻度基准 */
export const selectCapacityHistoryItem = (dataDir, id) => {
  const targetId = String(id || "").trim();
  const prev = readRawCapacityBaseline(dataDir);
  const found = prev.history.find((x) => x.id === targetId);
  if (!found) return { error: "未找到对应压测记录" };
  const next = { current: found, history: prev.history };
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(KV_KEY, JSON.stringify(next));
  return { ok: true, baseline: toPublicBaseline(next) };
};

/** 删除单条历史压测记录（若删的是当前生效项则自动回退到上一条） */
export const deleteCapacityHistoryItem = (dataDir, id) => {
  const targetId = String(id || "").trim();
  const prev = readRawCapacityBaseline(dataDir);
  const history = prev.history.filter((x) => x.id !== targetId);
  if (history.length === prev.history.length) return { error: "未找到对应压测记录" };
  const current = prev.current?.id === targetId ? (history[0] || null) : prev.current;
  const next = { current, history };
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(KV_KEY, JSON.stringify(next));
  return { ok: true, baseline: toPublicBaseline(next) };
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

/** 计算主机综合负载与容量占用快照（业务容量与硬件水位解耦） */
export const getHostMetricsSnapshot = (dataDir) => {
  if (!trend.length) sampleOnce();
  const occupancy = readLiveOccupancy(dataDir);
  const baseline = getCapacityBaseline(dataDir);
  const storage = readDiskAndStorageStats(dataDir);
  const cur = baseline.current;
  const bwLimit = cur?.bandwidthMbps || 5;
  const userCapPct = cur?.maxPracticeUsers ? round1(Math.min(100, (occupancy.activeUsers / cur.maxPracticeUsers) * 100)) : null;
  const examCapPct = cur?.maxExamBurst ? round1(Math.min(100, (occupancy.activeExams / cur.maxExamBurst) * 100)) : null;
  const businessPct = round1(Math.max(userCapPct || 0, examCapPct || 0));
  const httpHealth = httpTracker.snapshot();
  const agg = isClusterWorker() ? getClusterAggregatedMetrics() : null;
  const workerCount = isClusterWorker() ? (agg?.workerCount || getConfiguredClusterWorkers()) : 1;
  const effProcCpu = agg ? agg.totalProcCpuPct : latestSample.procCpuPct;
  const effMaxWorkerCpu = agg ? agg.maxWorkerCpuPct : latestSample.procCpuPct;
  const effRps = agg ? agg.totalRps : latestSample.rps;
  const effEgress = agg && latestSample.netSource !== "host" ? agg.totalEgressMbps : latestSample.egressMbps;
  const effIngress = agg && latestSample.netSource !== "host" ? agg.totalIngressMbps : latestSample.ingressMbps;
  const effRss = agg ? agg.totalRssBytes : latestSample.procRssBytes;
  const effHeapUsed = agg ? agg.totalHeapUsedBytes : latestSample.procHeapUsedBytes;
  const effHeapTotal = agg ? agg.totalHeapTotalBytes : latestSample.procHeapTotalBytes;
  const effLagP95 = agg ? agg.maxLagP95Ms : latestSample.eventLoopLagP95Ms;
  const effHttpP50 = agg ? agg.maxHttpP50Ms : httpHealth.p50Ms;
  const effHttpP95 = agg ? agg.maxHttpP95Ms : httpHealth.p95Ms;
  const effErr4xx = agg ? agg.httpErr4xxPct : httpHealth.err4xxPct;
  const effErr5xx = agg ? agg.httpErr5xxPct : httpHealth.err5xxPct;
  const effErrPct = agg ? agg.httpErrPct : httpHealth.errPct;
  const effInFlight = Math.max(0, (agg ? agg.totalInFlight : httpHealth.inFlight) - 1);
  const effWinCount = agg ? agg.totalWindowCount : httpHealth.windowCount;
  const bwPct = round1(Math.min(100, (effEgress / Math.max(0.5, bwLimit)) * 100));
  const lagPct = round1(Math.min(100, (effLagP95 / 250) * 100));
  const httpStressPct = round1(Math.min(100, Math.max((effHttpP95 / 800) * 100, effErr5xx * 15, lagPct)));

  // 实时算力/负载水位（排除静态磁盘空间，多核集群下取整机 CPU 与最热单 Worker 饱和度）
  const hardwarePct = round1(Math.max(
    latestSample.hostCpuPct,
    effMaxWorkerCpu,
    latestSample.hostMemPct,
    bwPct,
    httpStressPct
  ));
  const overallPct = round1(Math.max(hardwarePct, businessPct));
  const level = overallPct >= 85 ? "bad" : (overallPct >= 65 ? "warn" : "ok");
  const cpuInfo = os.cpus() || [];
  const cores = cpuInfo.length || 1;
  const effOtherCpu = clampNum(latestSample.hostCpuPct - (effProcCpu / cores), 0, 100, 0);
  return {
    host: {
      platform: os.platform(),
      arch: os.arch(),
      cores,
      cpuModel: String(cpuInfo[0]?.model || "").trim(),
      totalMemBytes: os.totalmem(),
      uptimeSeconds: Math.floor(os.uptime()),
      clusterWorkers: workerCount
    },
    current: {
      ...latestSample,
      procCpuPct: round1(effProcCpu),
      maxWorkerCpuPct: round1(effMaxWorkerCpu),
      otherCpuPct: round1(effOtherCpu),
      procRssBytes: effRss,
      procHeapUsedBytes: effHeapUsed,
      procHeapTotalBytes: effHeapTotal,
      eventLoopLagP95Ms: effLagP95,
      rps: effRps,
      egressMbps: effEgress,
      ingressMbps: effIngress,
      httpP50Ms: effHttpP50,
      httpP95Ms: effHttpP95,
      httpErrPct: effErrPct,
      httpErr4xxPct: effErr4xx,
      httpErr5xxPct: effErr5xx,
      httpInFlight: effInFlight,
      httpWindowCount: effWinCount
    },
    storage,
    occupancy,
    gauges: {
      overallPct,
      hardwarePct,
      businessPct,
      diskPct: storage.diskUsedPct,
      diskWarn: storage.diskUsedPct >= 85,
      level,
      userCapPct,
      examCapPct,
      bandwidthPct: bwPct,
      bandwidthLimitMbps: bwLimit,
      httpStressPct
    },
    baseline,
    trend: [...trend]
  };
};
