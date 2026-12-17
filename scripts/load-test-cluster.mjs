/**
 * 多核满载压测集群驱动与多线程并行发压器（worker_threads）。
 *
 * 职责：
 * - 主线程模式：拉起多实例隔离 QuizSprint 集群（复制同一初始化库到各临时目录，共享相同凭据但零写锁冲突），
 *   并按需启动多个 worker_threads 并行发压，确保发压端与服务端协同将整机多核 CPU 压到近 100% 满载；
 * - Worker 模式：接收切片任务，执行本地 HTTP 压测并回传原始样本供主线程统一聚合分位数。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fetch as undiciFetch } from "undici";
import {
  createHttpPool,
  runExamBurstStep,
  runLoginBurstStep,
  runMixedStep,
  runPracticeStep,
  summarizeStats
} from "./load-test-runner.mjs";

const getFreePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => {
    const port = srv.address().port;
    srv.close(() => resolve(port));
  });
  srv.on("error", reject);
});

const spawnOneServer = async (dataDir, port, { multiCore = false, workers = 1 } = {}) => {
  const entry = multiCore ? "cluster.mjs" : "server.mjs";
  const child = spawn(process.execPath, [entry], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      TRUST_PROXY: "1",
      AUTO_UPDATE_CHECK_MINUTES: "0",
      WORKERS: multiCore ? String(workers) : "1",
      TZ: "Asia/Shanghai"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let ready = false;
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await undiciFetch(`http://127.0.0.1:${port}/health?probe=1`);
      if (r.ok) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!ready) {
    try { child.kill("SIGKILL"); } catch {}
    throw new Error(`隔离压测服务启动超时 (port ${port})`);
  }
  return child;
};

/** 启动与生产一致的隔离压测服务（多核模式直接拉起单端口 node:cluster 多核集群，单核模式拉起单进程 server.mjs） */
export const spawnIsolatedCluster = async (seedDir, { multiCore = true, workers = 4 } = {}) => {
  const port = await getFreePort();
  const child = await spawnOneServer(seedDir, port, { multiCore, workers });
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    dataDirs: [seedDir],
    children: [child],
    baseUrls: [baseUrl],
    cleanup: () => {
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => { try { if (child.exitCode === null) child.kill("SIGKILL"); } catch {} }, 1500).unref?.();
    }
  };
};

const runWorkerSlice = (payload) => new Promise((resolve, reject) => {
  const worker = new Worker(new URL("./load-test-cluster.mjs", import.meta.url), { workerData: payload });
  let settled = false;
  worker.on("message", (msg) => { settled = true; resolve(msg); });
  worker.on("error", (err) => { if (!settled) { settled = true; reject(err); } });
  worker.on("exit", (code) => {
    if (!settled) { settled = true; reject(new Error(`发压工作线程异常退出 (${code})`)); }
  });
});

/** 多线程并行执行登录/刷题/开考压测并汇总全局分位数（workerCount <= 1 时直跑主线程） */
export const runDistributedStep = async ({
  mode,
  baseUrls,
  users,
  count,
  durationSec,
  bankIds,
  examIds,
  workerCount = 1,
  dispatcher
}) => {
  const workers = Math.max(1, Math.min(workerCount, count));
  if (workers <= 1) {
    if (mode === "login") return runLoginBurstStep({ baseUrl: baseUrls, users, count, dispatcher });
    if (mode === "practice") return runPracticeStep({ baseUrl: baseUrls, users, count, durationSec, bankIds, dispatcher });
    if (mode === "mixed") return runMixedStep({ baseUrl: baseUrls, users, count, durationSec, bankIds, examIds, dispatcher });
    return runExamBurstStep({ baseUrl: baseUrls, users, count, examId: examIds, dispatcher });
  }

  const slices = [];
  let offset = 0;
  for (let w = 0; w < workers; w += 1) {
    const share = Math.floor(count / workers) + (w < (count % workers) ? 1 : 0);
    if (share <= 0) continue;
    slices.push({
      mode,
      baseUrls,
      users: mode === "exam" ? users.slice(offset, offset + share) : users,
      count: share,
      idxOffset: offset,
      durationSec,
      bankIds,
      examIds
    });
    offset += share;
  }

  const t0 = performance.now();
  const results = await Promise.all(slices.map((s) => runWorkerSlice(s)));
  const elapsedSec = (performance.now() - t0) / 1000;

  if (mode === "exam") {
    const startSamples = results.flatMap((r) => r.startSamples || []);
    const draftSamples = results.flatMap((r) => r.draftSamples || []);
    const submitSamples = results.flatMap((r) => r.submitSamples || []);
    const startSec = Math.max(...results.map((r) => r.startSec || 0.1), 0.1);
    const draftSec = Math.max(...results.map((r) => r.draftSec || 0.1), 0.1);
    const submitSec = Math.max(...results.map((r) => r.submitSec || 0.1), 0.1);
    return {
      count,
      start: summarizeStats(startSamples, startSec),
      draft: summarizeStats(draftSamples, draftSec),
      submit: summarizeStats(submitSamples, submitSec)
    };
  }
  const allSamples = results.flatMap((r) => r.samples || []);
  return { count, elapsedSec: Math.round(elapsedSec * 100) / 100, ...summarizeStats(allSamples, elapsedSec) };
};

if (!isMainThread && parentPort && workerData) {
  (async () => {
    const d = workerData;
    const pool = createHttpPool(1024);
    try {
      if (d.mode === "login") {
        const res = await runLoginBurstStep({
          baseUrl: d.baseUrls, users: d.users, count: d.count, idxOffset: d.idxOffset, dispatcher: pool, returnRaw: true
        });
        parentPort.postMessage({ samples: res.rawSamples });
      } else if (d.mode === "practice") {
        const res = await runPracticeStep({
          baseUrl: d.baseUrls, users: d.users, count: d.count, idxOffset: d.idxOffset,
          durationSec: d.durationSec, bankIds: d.bankIds, dispatcher: pool, returnRaw: true
        });
        parentPort.postMessage({ samples: res.rawSamples });
      } else if (d.mode === "mixed") {
        const res = await runMixedStep({
          baseUrl: d.baseUrls, users: d.users, count: d.count, idxOffset: d.idxOffset,
          durationSec: d.durationSec, bankIds: d.bankIds, examIds: d.examIds, dispatcher: pool, returnRaw: true
        });
        parentPort.postMessage({ samples: res.rawSamples });
      } else {
        const res = await runExamBurstStep({
          baseUrl: d.baseUrls, users: d.users, count: d.count, idxOffset: d.idxOffset,
          examId: d.examIds, dispatcher: pool, returnRaw: true
        });
        parentPort.postMessage(res);
      }
    } finally {
      await pool.close().catch(() => {});
    }
  })().catch((err) => {
    console.error("worker error:", err);
    process.exit(1);
  });
}
