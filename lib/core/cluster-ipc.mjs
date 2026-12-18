/**
 * 多核集群（node:cluster）主从进程轻量 IPC 协调底座：
 * - Worker -> Primary：每 2 秒上报进程级吞吐/内存/单核 CPU/HTTP 延迟，Primary 汇总全集群总值后广播回各 Worker；
 * - Worker <-> Primary：将网页一键压测（GET/start/stop）与优雅重启 RPC 统一路由到 Primary 单例执行，避免多进程脑裂。
 */
import crypto from "node:crypto";
import { getWebBenchmarkState, startWebBenchmark, stopWebBenchmark } from "../services/bench-runner.mjs";

const RPC_TIMEOUT_MS = 5000;
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export const isClusterWorker = () =>
  process.env.QS_CLUSTER_WORKER === "1" && typeof process.send === "function";

export const getConfiguredClusterWorkers = () =>
  Math.max(1, Number(process.env.QS_CLUSTER_WORKERS || 1) || 1);

// ---------- Worker 侧状态与客户端 ----------
let latestClusterSummary = null;
const pendingRpcs = new Map();
const eventListeners = new Map();
let workerIpcBound = false;

const ensureWorkerIpcBound = () => {
  if (workerIpcBound || !isClusterWorker()) return;
  workerIpcBound = true;
  process.on("message", (msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "qs:cluster_metrics" && msg.summary) {
      latestClusterSummary = msg.summary;
    } else if (msg.type === "qs:cluster_broadcast" && msg.event) {
      const fns = eventListeners.get(String(msg.event));
      if (fns) for (const fn of fns) { try { fn(msg.payload); } catch {} }
    } else if (msg.type === "qs:bench_rpc_res" && msg.reqId && pendingRpcs.has(msg.reqId)) {
      const entry = pendingRpcs.get(msg.reqId);
      pendingRpcs.delete(msg.reqId);
      clearTimeout(entry.timer);
      entry.resolve(msg.result);
    }
  });
};

/** Worker 订阅主进程广播的集群同步事件（如密钥轮换、安全缓存失效） */
export const onClusterEvent = (event, handler) => {
  if (!event || typeof handler !== "function") return;
  ensureWorkerIpcBound();
  const key = String(event);
  if (!eventListeners.has(key)) eventListeners.set(key, new Set());
  eventListeners.get(key).add(handler);
};

/** Worker 广播同步事件给同集群其他全部 Worker */
export const broadcastClusterEvent = (event, payload = null) => {
  if (!isClusterWorker() || !event) return false;
  ensureWorkerIpcBound();
  try { process.send({ type: "qs:cluster_broadcast", event: String(event), payload }); return true; } catch { return false; }
};

/** Worker 上报本进程实时采样到 Primary */
export const reportWorkerMetrics = (sample) => {
  if (!isClusterWorker() || !sample) return;
  ensureWorkerIpcBound();
  try { process.send({ type: "qs:worker_metrics", pid: process.pid, sample }); } catch {}
};

/** Worker 读取 Primary 广播的全集群汇总指标快照 */
export const getClusterAggregatedMetrics = () => {
  ensureWorkerIpcBound();
  return latestClusterSummary;
};

/** Worker 将压测查询/启停 RPC 转发至 Primary 单例执行 */
export const callPrimaryBench = (action, payload = {}) => {
  if (!isClusterWorker()) return null;
  ensureWorkerIpcBound();
  return new Promise((resolve, reject) => {
    const reqId = crypto.randomBytes(6).toString("hex");
    const timer = setTimeout(() => {
      pendingRpcs.delete(reqId);
      reject(new Error("主进程压测调度响应超时"));
    }, RPC_TIMEOUT_MS);
    timer.unref?.();
    pendingRpcs.set(reqId, { resolve, timer });
    try {
      process.send({ type: "qs:bench_rpc", reqId, action, payload });
    } catch (err) {
      pendingRpcs.delete(reqId);
      clearTimeout(timer);
      reject(err);
    }
  });
};

/** Worker 请求 Primary 执行集群重启 */
export const requestClusterRestart = () => {
  if (!isClusterWorker()) return false;
  try { process.send({ type: "qs:cluster_restart" }); return true; } catch { return false; }
};

// ---------- Primary 侧汇总与 RPC 路由 ----------
const aggregateWorkerSamples = (map) => {
  const now = Date.now();
  const alive = [];
  for (const [id, entry] of map.entries()) {
    if (now - entry.at > 8000) map.delete(id);
    else alive.push(entry.sample);
  }
  if (!alive.length) return null;
  const totalWin = alive.reduce((s, x) => s + (x.httpWindowCount || 0), 0);
  const weightSum = (key) => (totalWin > 0
    ? alive.reduce((s, x) => s + (x[key] || 0) * (x.httpWindowCount || 0), 0) / totalWin
    : 0);
  return {
    workerCount: alive.length,
    totalProcCpuPct: round1(alive.reduce((s, x) => s + (x.procCpuPct || 0), 0)),
    maxWorkerCpuPct: round1(Math.max(...alive.map((x) => x.procCpuPct || 0))),
    totalRssBytes: alive.reduce((s, x) => s + (x.procRssBytes || 0), 0),
    totalHeapUsedBytes: alive.reduce((s, x) => s + (x.procHeapUsedBytes || 0), 0),
    totalHeapTotalBytes: alive.reduce((s, x) => s + (x.procHeapTotalBytes || 0), 0),
    heapLimitBytes: alive[0]?.procHeapLimitBytes || 0,
    totalRps: round1(alive.reduce((s, x) => s + (x.rps || 0), 0)),
    totalEgressMbps: round2(alive.reduce((s, x) => s + (x.egressMbps || 0), 0)),
    totalIngressMbps: round2(alive.reduce((s, x) => s + (x.ingressMbps || 0), 0)),
    maxLagP95Ms: round1(Math.max(...alive.map((x) => x.eventLoopLagP95Ms || 0))),
    maxLagMeanMs: round1(Math.max(...alive.map((x) => x.eventLoopLagMeanMs || 0))),
    maxHttpP50Ms: round1(Math.max(...alive.map((x) => x.httpP50Ms || 0))),
    maxHttpP95Ms: round1(Math.max(...alive.map((x) => x.httpP95Ms || 0))),
    httpErrPct: round1(weightSum("httpErrPct")),
    httpErr4xxPct: round1(weightSum("httpErr4xxPct")),
    httpErr5xxPct: round1(weightSum("httpErr5xxPct")),
    totalInFlight: alive.reduce((s, x) => s + (x.httpInFlight || 0), 0),
    totalWindowCount: totalWin
  };
};

/** 在 Primary 进程挂载 IPC 协调器，汇总全部 Worker 指标并托管单例压测与重启 */
export const attachPrimaryClusterIpc = (clusterMod, { dataDir, repoDir, onRestart } = {}) => {
  const workerSamples = new Map();
  const broadcastSummary = () => {
    const summary = aggregateWorkerSamples(workerSamples);
    if (!summary) return;
    for (const w of Object.values(clusterMod.workers || {})) {
      if (w?.isConnected?.()) {
        try { w.send({ type: "qs:cluster_metrics", summary }); } catch {}
      }
    }
  };
  const timer = setInterval(broadcastSummary, 2000);
  timer.unref?.();

  const bindWorker = (worker) => {
    worker.on("exit", () => { workerSamples.delete(worker.id); });
    worker.on("message", (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "qs:worker_metrics" && msg.sample) {
        workerSamples.set(worker.id, { at: Date.now(), sample: msg.sample });
      } else if (msg.type === "qs:cluster_broadcast" && msg.event) {
        for (const w of Object.values(clusterMod.workers || {})) {
          if (w && w.id !== worker.id && w.isConnected?.()) {
            try { w.send({ type: "qs:cluster_broadcast", event: msg.event, payload: msg.payload }); } catch {}
          }
        }
      } else if (msg.type === "qs:bench_rpc" && msg.reqId) {
        let result;
        if (msg.action === "state") result = { bench: getWebBenchmarkState() };
        else if (msg.action === "start") result = startWebBenchmark({ ...msg.payload, dataDir, repoDir });
        else if (msg.action === "stop") result = stopWebBenchmark();
        else result = { error: "未知压测指令" };
        try { worker.send({ type: "qs:bench_rpc_res", reqId: msg.reqId, result }); } catch {}
      } else if (msg.type === "qs:cluster_restart") {
        onRestart?.();
      }
    });
  };

  return {
    bindWorker,
    stop: () => clearInterval(timer)
  };
};
