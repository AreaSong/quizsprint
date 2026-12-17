/**
 * 网页端「一键极限压测」单实例后台调度器。
 *
 * 职责：
 * - 在独立隔离临时目录拉起 scripts/load-test.mjs 子进程，严禁并发重入与污染生产库；
 * - 实时缓冲输出日志并解析阶段进度（准备底盘 -> 集中登录 -> 日常刷题 -> 集中开考交卷）；
 * - 压测完成后自动解析单行基准 JSON 并回写 saveCapacityBaseline，实时刷新后台仪表盘满刻度。
 */
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { readAvailableMemBytes } from "./host-metrics-collectors.mjs";
import { getHostMetricsSnapshot, saveCapacityBaseline } from "./host-metrics.mjs";

const MAX_LOG_LINES = 160;
const HARD_TIMEOUT_MS = 900_000;
const ULTRA_TIMEOUT_MS = 1_800_000;
const WATCHDOG_MS = 1500;

let activeChild = null;
let hardTimer = null;
let watchdogTimer = null;

const readLocalMemPct = () => {
  const total = os.totalmem() || 1;
  const avail = readAvailableMemBytes();
  return Math.round(((total - avail) / total) * 1000) / 10;
};

const clearTimers = () => {
  if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
  if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
};

const state = {
  running: false,
  status: "idle", // idle | running | done | stopped | failed
  stage: "待命",
  phaseIdx: 0, // 0 idle, 1 init, 2 login, 3 practice, 4 exam, 5 mixed, 6 done
  progressPct: 0,
  label: "",
  bandwidth: 5,
  quick: true,
  precision: "quick", // quick | deep | ultra
  suite: "full", // full | mixed
  reservePct: 5, // 最低强制保留 5% 宿主机安全冗余
  multiCore: true,
  startedAt: "",
  finishedAt: "",
  steps: [],
  logs: [],
  result: null,
  error: ""
};

const numFrom = (text, re) => {
  const m = text.match(re);
  return m ? Number(m[1]) : 0;
};

/** 解析压测每档实测日志为结构化可视化数据点 */
export const parseBenchStepLine = (line = "") => {
  const text = String(line || "").trim();
  const head = text.match(/^(登录|在线|考生|综合)\s+(\d+)\s*人/);
  if (!head) return null;
  const phase = head[1] === "登录" ? "login" : (head[1] === "在线" ? "practice" : (head[1] === "综合" ? "mixed" : "exam"));
  const p95 = phase === "exam"
    ? Math.max(numFrom(text, /开考P95\s+([\d.]+)ms/), numFrom(text, /草稿P95\s+([\d.]+)ms/), numFrom(text, /交卷P95\s+([\d.]+)ms/))
    : numFrom(text, /P95\s+([\d.]+)ms/);
  const label = text.includes("绝对红线") || text.includes("崩盘死线") ? "绝对红线"
    : (text.includes("轻微卡顿") || text.includes("拥堵承压") ? "轻微卡顿" : (text.includes("卡死拐点") ? "绝对红线" : "PASS"));
  const refine = text.includes("[稳态复核]") ? "稳态复核"
    : (text.includes("[复核红线]") ? "红线复核"
      : (text.includes("[精测流畅]") ? "流畅精测" : (text.includes("[精测红线]") ? "红线精测" : "")));
  return {
    phase,
    users: Number(head[2]) || 0,
    rps: numFrom(text, /RPS\s+([\d.]+)/),
    errPct: numFrom(text, /错误\s+([\d.]+)%/),
    p95,
    hostCpu: numFrom(text, /整机CPU\s+([\d.]+)%/),
    procCpu: numFrom(text, /(?:集群CPU|Node单核|单核)\s+([\d.]+)%/),
    memPct: numFrom(text, /内存\s+([\d.]+)%/),
    lagMs: numFrom(text, /Lag\s+([\d.]+)ms/),
    verdict: label === "PASS" ? "pass" : (label === "轻微卡顿" ? "warn" : "crash"),
    label,
    refine
  };
};

const pushLog = (line) => {
  const clean = String(line || "").replace(/\r/g, "").trimEnd();
  if (!clean) return;
  if (/ExperimentalWarning: SQLite|Use `node --trace-warnings/i.test(clean)) return;
  state.logs.push(clean);
  if (state.logs.length > MAX_LOG_LINES) state.logs.shift();
};

/** 从压测标准输出行中提取当前阶段、百分比、档位结构化指标与最终基准 JSON */
export const parseBenchProgressLine = (line = "") => {
  const text = String(line || "").trim();
  if (!text) return null;
  if (text.startsWith("[1/")) return { stage: "准备隔离压测底盘", phaseIdx: 1, progressPct: 10 };
  if (text.includes("环节 B0")) return { stage: "集中登录密码尖峰 (B0)", phaseIdx: 2, progressPct: 22 };
  if (text.includes("环节 A")) return { stage: "日常并发刷题压测 (A)", phaseIdx: 3, progressPct: 42 };
  if (text.includes("环节 B")) return { stage: "集中开考与交卷写尖峰 (B)", phaseIdx: 4, progressPct: 62 };
  if (text.includes("环节 C")) return { stage: "综合混合并发压测 (C)", phaseIdx: 5, progressPct: state.suite === "mixed" ? 24 : 80 };
  if (text.includes("极限探顶压测总结") || text.includes("极限压测容量体检总结")) return { stage: "汇总极限探顶报告", phaseIdx: 6, progressPct: 96 };
  const step = parseBenchStepLine(text);
  if (step) return { step };
  if (text.startsWith("{") && text.endsWith("}") && text.includes("maxPracticeUsers")) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.maxPracticeUsers === "number") return { baselineJson: parsed };
    } catch {}
  }
  return null;
};

/** 获取当前网页压测任务的实时状态快照 */
export const getWebBenchmarkState = () => ({
  running: state.running,
  status: state.status,
  stage: state.stage,
  phaseIdx: state.phaseIdx,
  progressPct: state.progressPct,
  label: state.label,
  bandwidth: state.bandwidth,
  quick: state.quick,
  precision: state.precision,
  suite: state.suite,
  reservePct: state.reservePct,
  multiCore: state.multiCore,
  startedAt: state.startedAt,
  finishedAt: state.finishedAt,
  steps: [...state.steps],
  logs: [...state.logs],
  result: state.result,
  error: state.error
});

/** 停止正在运行的压测子进程 */
export const stopWebBenchmark = () => {
  clearTimers();
  if (!activeChild) return { ok: true, stopped: false };
  const child = activeChild;
  activeChild = null;
  state.running = false;
  state.status = "stopped";
  state.stage = "已手动终止";
  state.finishedAt = shanghaiNowIso();
  pushLog("[系统] 管理员已手动停止本次压测任务");
  try { child.kill("SIGTERM"); } catch {}
  setTimeout(() => { try { if (child.exitCode === null) child.kill("SIGKILL"); } catch {} }, 2000).unref?.();
  return { ok: true, stopped: true, state: getWebBenchmarkState() };
};

/** 启动一次隔离极限压测任务（单实例互斥，强制保留 >=5% 宿主机安全冗余并带独立看门狗防卡死） */
export const startWebBenchmark = ({ dataDir, repoDir, label = "", bandwidth = 5, quick = true, precision = "", suite = "full", reservePct = 5, multiCore = true } = {}) => {
  if (state.running || activeChild) {
    return { error: "当前已有正在运行的压测任务，请等待完成或先点击停止" };
  }
  const cleanReserve = Math.max(5, Math.min(30, Math.round(Number(reservePct) || 5)));
  const maxSafePct = 100 - cleanReserve;
  const curMemPct = readLocalMemPct();
  if (curMemPct >= maxSafePct) {
    return { error: `宿主机当前内存占用已达 ${curMemPct}%（触及 ${cleanReserve}% 安全冗余上限 ${maxSafePct}%），为防主机卡死已拒绝启动压测` };
  }
  const useMulti = multiCore !== false;
  const cleanPrecision = ["quick", "deep", "ultra"].includes(precision) ? precision : (quick === false ? "deep" : "quick");
  const cleanSuite = suite === "mixed" ? "mixed" : "full";
  const useQuick = cleanPrecision === "quick";
  const precText = cleanPrecision === "ultra" ? "极致精测" : (cleanPrecision === "deep" ? "深度精测" : "精准探顶");
  const cleanLabel = String(label || "").trim().slice(0, 60) || `${useMulti ? "多核集群" : "单核基准"}${cleanSuite === "mixed" ? "综合" : ""}${precText}`;
  const cleanBw = Math.max(1, Math.min(10000, Number(bandwidth) || 5));
  const scriptPath = path.resolve(repoDir || process.cwd(), "scripts", "load-test.mjs");
  const timeoutMs = cleanPrecision === "ultra" ? ULTRA_TIMEOUT_MS : HARD_TIMEOUT_MS;

  const args = [
    scriptPath,
    "--label", cleanLabel,
    "--bandwidth", String(cleanBw),
    "--precision", cleanPrecision,
    "--suite", cleanSuite,
    "--reserve-pct", String(cleanReserve),
    useMulti ? "--multi-core" : "--single-core"
  ];

  state.running = true;
  state.status = "running";
  state.stage = useMulti ? "正在启动多核集群隔离压测实例…" : "正在启动单核隔离压测实例…";
  state.phaseIdx = 1;
  state.progressPct = 5;
  state.label = cleanLabel;
  state.bandwidth = cleanBw;
  state.quick = useQuick;
  state.precision = cleanPrecision;
  state.suite = cleanSuite;
  state.reservePct = cleanReserve;
  state.multiCore = useMulti;
  state.startedAt = shanghaiNowIso();
  state.finishedAt = "";
  state.steps = [];
  state.logs = [];
  state.result = null;
  state.error = "";

  let capturedBaseline = null;
  let outBuf = "";
  let errBuf = "";

  const handleChunk = (chunk, isErr = false) => {
    const str = String(chunk || "");
    if (isErr) errBuf += str;
    else outBuf += str;
    const raw = isErr ? errBuf : outBuf;
    const parts = raw.split("\n");
    const tail = parts.pop() || "";
    if (isErr) errBuf = tail;
    else outBuf = tail;
    for (const line of parts) {
      pushLog(line);
      const parsed = parseBenchProgressLine(line);
      if (parsed?.stage) {
        state.stage = parsed.stage;
        if (parsed.phaseIdx) state.phaseIdx = Math.max(state.phaseIdx, parsed.phaseIdx);
        state.progressPct = Math.max(state.progressPct, parsed.progressPct);
      }
      if (parsed?.step) {
        state.steps.push(parsed.step);
        if (state.steps.length > 160) state.steps.shift();
        const cap = state.suite === "mixed" ? 94 : (state.phaseIdx === 2 ? 36 : (state.phaseIdx === 3 ? 56 : (state.phaseIdx === 4 ? 76 : 94)));
        state.progressPct = Math.min(cap, state.progressPct + 1.5);
      }
      if (parsed?.baselineJson) capturedBaseline = parsed.baselineJson;
    }
  };

  const child = spawn(process.execPath, args, {
    cwd: repoDir || process.cwd(),
    env: { ...process.env, TZ: "Asia/Shanghai" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  activeChild = child;

  child.stdout?.on("data", (d) => handleChunk(d, false));
  child.stderr?.on("data", (d) => handleChunk(d, true));

  let memHighStreak = 0;
  let lockupStreak = 0;
  watchdogTimer = setInterval(() => {
    if (activeChild !== child) return;
    const memPct = readLocalMemPct();
    const snap = getHostMetricsSnapshot(dataDir);
    const cpuPct = Number(snap?.current?.hostCpuPct || 0);
    if (memPct >= maxSafePct) memHighStreak += 1;
    else memHighStreak = 0;
    // 仅在内存逼近耗尽（防 Swap 颠簸死机）或整机持续满载卡死 30s 以上才强杀；正常单档 CPU 触及上限交由压测引擎自动降档收敛
    if (cpuPct >= 99 && memPct >= Math.max(85, maxSafePct - 8)) lockupStreak += 1;
    else lockupStreak = 0;
    const tripReason = (memPct >= Math.min(98, maxSafePct + 2) || memHighStreak >= 2)
      ? `宿主机内存已达 ${memPct}%（突破 ${cleanReserve}% 安全冗余上限 ${maxSafePct}%）`
      : (lockupStreak >= 20 ? `宿主机 CPU(${cpuPct}%) 与内存(${memPct}%) 持续高危锁死超 30 秒` : "");
    if (!tripReason) return;
    clearTimers();
    activeChild = null;
    state.running = false;
    state.status = "stopped";
    state.stage = `已触发 ${cleanReserve}% 宿主机安全冗余保护`;
    state.error = `${tripReason}，主进程看门狗已自动紧急中止压测，线上服务未受影响`;
    state.finishedAt = shanghaiNowIso();
    pushLog(`[安全熔断] ${state.error}`);
    try { child.kill("SIGTERM"); } catch {}
    setTimeout(() => { try { if (child.exitCode === null) child.kill("SIGKILL"); } catch {} }, 1800).unref?.();
  }, WATCHDOG_MS);
  watchdogTimer.unref?.();

  hardTimer = setTimeout(() => {
    if (activeChild !== child) return;
    clearTimers();
    const sec = Math.round(timeoutMs / 1000);
    pushLog(`[系统] 压测超过 ${sec} 秒保护上限，已自动中止`);
    state.error = `压测运行超时（超过 ${sec} 秒），已自动终止`;
    state.status = "failed";
    state.running = false;
    state.finishedAt = shanghaiNowIso();
    activeChild = null;
    try { child.kill("SIGTERM"); } catch {}
  }, timeoutMs);
  hardTimer.unref?.();

  child.on("close", (code) => {
    clearTimers();
    if (outBuf) handleChunk("\n", false);
    if (errBuf) handleChunk("\n", true);
    if (activeChild !== child) return;
    activeChild = null;
    state.running = false;
    state.finishedAt = shanghaiNowIso();
    if (code === 0 && capturedBaseline) {
      const saved = saveCapacityBaseline(dataDir, {
        ...capturedBaseline,
        steps: [...state.steps],
        logs: [...state.logs]
      });
      state.status = "done";
      state.phaseIdx = 6;
      state.stage = "压测完成，已自动更新满刻度基准";
      state.progressPct = 100;
      state.result = saved?.baseline?.current || capturedBaseline;
    } else if (state.status !== "stopped") {
      state.status = "failed";
      state.stage = "压测异常结束";
      state.error = state.error || `压测子进程退出（退出码 ${code}）`;
    }
  });

  child.on("error", (err) => {
    clearTimers();
    if (activeChild !== child) return;
    activeChild = null;
    state.running = false;
    state.status = "failed";
    state.stage = "压测启动失败";
    state.error = err?.message || "无法启动压测进程";
    state.finishedAt = shanghaiNowIso();
  });

  return { ok: true, state: getWebBenchmarkState() };
};
