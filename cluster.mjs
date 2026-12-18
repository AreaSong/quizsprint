/**
 * QuizSprint 原生多核集群启动器（node:cluster）。
 *
 * 职责：
 * - 根据宿主机核心数（或环境变量 WORKERS）自动拉起多进程 Worker 共享同一端口，彻底避免一核干活其余围观；
 * - 统一在 Primary 主进程完成首次数据库建表/秘钥初始化、随机管理密码分发以及定时备份/更新探测/压测单例调度；
 * - 汇总全集群实时指标通过 IPC 同步到监控驾驶舱，并在 Worker 异常退出时自动拉起替补进程与支持优雅重启。
 */
import "./lib/core/load-env.mjs";
import cluster from "node:cluster";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachPrimaryClusterIpc } from "./lib/core/cluster-ipc.mjs";
import { closeAllDbs, getDb } from "./lib/core/db.mjs";
import { APP_VERSION } from "./lib/core/version.mjs";
import { initAuthSecret } from "./lib/services/auth.mjs";
import { startAutoBackupScheduler } from "./lib/services/auto-backup.mjs";
import { stopWebBenchmark } from "./lib/services/bench-runner.mjs";
import { recoverInterruptedRestore } from "./lib/services/db-restore.mjs";
import { startRemoteTodoSyncScheduler } from "./lib/services/remote-dev-proxy.mjs";
import { startUpdateProbeScheduler } from "./lib/services/system-updater.mjs";
import { createExamStore } from "./lib/stores/exam-store.mjs";
import { ensureSetupToken, writeGeneratedAdminPasswordFile } from "./lib/stores/site-store.mjs";
import { createStore } from "./lib/stores/store.mjs";
import { createUserStore } from "./lib/stores/user-store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT) || 8787;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");

const resolveWorkerCount = () => {
  const raw = String(process.env.WORKERS || "auto").trim().toLowerCase();
  const cores = Math.max(1, os.cpus()?.length || 1);
  // 为宿主机强制保留至少 5% 内存冗余，且按单 Worker ~280MB 估算防止小内存多核主机 Swap 颠簸
  const totalMemMb = Math.floor((os.totalmem() || 0) / 1048576);
  const memBudgetWorkers = totalMemMb > 0 ? Math.max(1, Math.floor((totalMemMb * 0.95) / 280)) : cores;
  const autoCap = Math.max(1, Math.min(cores, 8, memBudgetWorkers));
  if (raw === "auto" || !raw) return autoCap;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(1, Math.min(16, Math.floor(n))) : autoCap;
};

const workerCount = resolveWorkerCount();

if (workerCount <= 1) {
  await import("./server.mjs");
} else if (cluster.isPrimary) {
  // 1. 主进程预先完成恢复检查、建表、持久化签名密钥与唯一管理口令分发，杜绝并发冷启动竞争
  const hadExplicitPwd = Boolean(process.env.ADMIN_PASSWORD);
  const sharedAdminPwd = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString("base64url");
  recoverInterruptedRestore(DATA_DIR, UPLOADS_DIR);
  initAuthSecret(getDb(DATA_DIR));
  createStore(DATA_DIR);
  createUserStore(DATA_DIR);
  createExamStore(DATA_DIR);
  const setupTokenPath = ensureSetupToken(DATA_DIR);
  const generatedPwdFile = hadExplicitPwd ? null : writeGeneratedAdminPasswordFile(DATA_DIR, sharedAdminPwd);
  closeAllDbs();

  const workerEnv = {
    ...process.env,
    ADMIN_PASSWORD: sharedAdminPwd,
    QS_ADMIN_PASSWORD_GENERATED: hadExplicitPwd ? "0" : "1",
    QS_CLUSTER_WORKER: "1",
    QS_CLUSTER_WORKERS: String(workerCount)
  };

  // 2. 全局定时单例仅驻留主进程，避免 N 个 Worker 重复备份与重复探测远端更新
  const stopAutoBackup = startAutoBackupScheduler(DATA_DIR, UPLOADS_DIR);
  const stopUpdateProbe = startUpdateProbeScheduler(__dirname);
  const stopRemoteTodoSync = startRemoteTodoSyncScheduler(DATA_DIR, __dirname);

  let shuttingDown = false;
  let onlinePrinted = false;
  let listeningCount = 0;

  const shutdownCluster = (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    ipc.stop();
    try { stopAutoBackup(); stopUpdateProbe(); stopRemoteTodoSync(); stopWebBenchmark(); closeAllDbs(); } catch {}
    for (const w of Object.values(cluster.workers || {})) {
      try { w.kill("SIGTERM"); } catch {}
    }
    setTimeout(() => process.exit(exitCode), 1800).unref?.();
    const checkDone = setInterval(() => {
      if (!Object.keys(cluster.workers || {}).length) {
        clearInterval(checkDone);
        process.exit(exitCode);
      }
    }, 100);
    checkDone.unref?.();
  };

  const ipc = attachPrimaryClusterIpc(cluster, {
    dataDir: DATA_DIR,
    repoDir: __dirname,
    onRestart: () => {
      console.log("[cluster] 收到管理员重启指令，正在滚动重启所有 Worker 进程...");
      for (const w of Object.values(cluster.workers || {})) {
        try { w.kill("SIGTERM"); } catch {}
      }
    }
  });

  cluster.setupPrimary({ exec: path.join(__dirname, "server.mjs") });

  const spawnWorker = () => {
    const w = cluster.fork(workerEnv);
    ipc.bindWorker(w);
    w.on("listening", () => {
      listeningCount += 1;
      if (!onlinePrinted && listeningCount >= workerCount) {
        onlinePrinted = true;
        console.log(`QuizSprint v${APP_VERSION} 多核集群已启动：http://${HOST}:${PORT}（${workerCount} 核并行 Worker · 线程池 ${process.env.UV_THREADPOOL_SIZE || 4}）`);
        console.log(`数据目录：${DATA_DIR}`);
        if (setupTokenPath) {
          console.log(`检测到空库待初始化，一次性部署凭据已写入受保护文件：${setupTokenPath}（0600 权限，完成初始化后自动销毁）`);
        }
        if (!hadExplicitPwd) {
          console.log(`未设置 ADMIN_PASSWORD，本次集群统一兜底管理密码已写入受保护文件：${generatedPwdFile}（0600 权限，禁止在日志中明文输出）`);
        } else {
          console.log("已启用环境变量 ADMIN_PASSWORD 管理鉴权");
        }
      }
    });
  };

  cluster.on("exit", (worker, code, signal) => {
    if (shuttingDown) return;
    console.warn(`[cluster] Worker #${worker.id} (pid ${worker.process.pid}) 已退出（code=${code}, signal=${signal || "none"}），500ms 后自动拉起替补进程`);
    setTimeout(() => { if (!shuttingDown) spawnWorker(); }, 500).unref?.();
  });

  for (let i = 0; i < workerCount; i += 1) spawnWorker();

  process.on("SIGINT", () => shutdownCluster(0));
  process.on("SIGTERM", () => shutdownCluster(0));
}
