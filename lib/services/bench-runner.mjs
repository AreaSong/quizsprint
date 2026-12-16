/**
 * 网页端「一键极限压测」单实例后台调度器。
 *
 * 职责：
 * - 在独立隔离临时目录拉起 scripts/load-test.mjs 子进程，严禁并发重入与污染生产库；
 * - 实时缓冲输出日志并解析阶段进度（准备底盘 -> 集中登录 -> 日常刷题 -> 集中开考交卷）；
 * - 压测完成后自动解析单行基准 JSON 并回写 saveCapacityBaseline，实时刷新后台仪表盘满刻度。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { saveCapacityBaseline } from "./host-metrics.mjs";

const MAX_LOG_LINES = 80;
const HARD_TIMEOUT_MS = 480_000;

let activeChild = null;
let hardTimer = null;

const state = {
  running: false,
  status: "idle", // idle | running | done | stopped | failed
  stage: "待命",
  progressPct: 0,
  label: "",
  bandwidth: 5,
  quick: true,
  multiCore: false,
  startedAt: "",
  finishedAt: "",
  logs: [],
  result: null,
  error: ""
};

const pushLog = (line) => {
  const clean = String(line || "").replace(/\r/g, "").trimEnd();
  if (!clean) return;
  if (/ExperimentalWarning: SQLite|Use `node --trace-warnings/i.test(clean)) return;
  state.logs.push(clean);
  if (state.logs.length > MAX_LOG_LINES) state.logs.shift();
};

/** 从压测标准输出行中提取当前阶段、百分比与最终基准 JSON */
export const parseBenchProgressLine = (line = "") => {
  const text = String(line || "").trim();
  if (!text) return null;
  if (text.startsWith("[1/4]")) return { stage: "准备隔离压测底盘", progressPct: 12 };
  if (text.startsWith("[2/4]")) return { stage: "测试集中登录峰值 (B0)", progressPct: 30 };
  if (text.startsWith("[3/4]")) return { stage: "探顶日常并发刷题极限 (A)", progressPct: 55 };
  if (text.startsWith("[4/4]")) return { stage: "探顶集中开考与交卷写尖峰 (B)", progressPct: 82 };
  if (text.includes("极限探顶压测总结") || text.includes("极限压测容量体检总结")) return { stage: "汇总极限探顶报告", progressPct: 96 };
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
  progressPct: state.progressPct,
  label: state.label,
  bandwidth: state.bandwidth,
  quick: state.quick,
  multiCore: state.multiCore,
  startedAt: state.startedAt,
  finishedAt: state.finishedAt,
  logs: [...state.logs],
  result: state.result,
  error: state.error
});

/** 停止正在运行的压测子进程 */
export const stopWebBenchmark = () => {
  if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
  if (!activeChild) return { ok: true, stopped: false };
  const child = activeChild;
  activeChild = null;
  state.running = false;
  state.status = "stopped";
  state.stage = "已手动终止";
  state.finishedAt = shanghaiNowIso();
  pushLog("[系统] 管理员已手动停止本次压测任务");
  try { child.kill("SIGTERM"); } catch {}
  return { ok: true, stopped: true, state: getWebBenchmarkState() };
};

/** 启动一次隔离极限压测任务（单实例互斥，支持常规真崩盘与多核满载集群，结束后自动回写容量基准） */
export const startWebBenchmark = ({ dataDir, repoDir, label = "", bandwidth = 5, quick = true, multiCore = false } = {}) => {
  if (state.running || activeChild) {
    return { error: "当前已有正在运行的压测任务，请等待完成或先点击停止" };
  }
  const cleanLabel = String(label || "").trim().slice(0, 60) || (multiCore ? "多核满载极限压测" : "本机真崩盘压测");
  const cleanBw = Math.max(1, Math.min(10000, Number(bandwidth) || 5));
  const useQuick = quick !== false;
  const useMulti = Boolean(multiCore);
  const scriptPath = path.resolve(repoDir || process.cwd(), "scripts", "load-test.mjs");

  const args = [
    scriptPath,
    "--label", cleanLabel,
    "--bandwidth", String(cleanBw),
    ...(useQuick ? ["--quick"] : []),
    ...(useMulti ? ["--multi-core"] : [])
  ];

  state.running = true;
  state.status = "running";
  state.stage = useMulti ? "正在启动多核满载压测集群…" : "正在启动隔离压测实例…";
  state.progressPct = 5;
  state.label = cleanLabel;
  state.bandwidth = cleanBw;
  state.quick = useQuick;
  state.multiCore = useMulti;
  state.startedAt = shanghaiNowIso();
  state.finishedAt = "";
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
        state.progressPct = Math.max(state.progressPct, parsed.progressPct);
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

  hardTimer = setTimeout(() => {
    if (activeChild !== child) return;
    pushLog("[系统] 压测超过 480 秒保护上限，已自动中止");
    state.error = "压测运行超时（超过 480 秒），已自动终止";
    state.status = "failed";
    state.running = false;
    state.finishedAt = shanghaiNowIso();
    activeChild = null;
    try { child.kill("SIGTERM"); } catch {}
  }, HARD_TIMEOUT_MS);
  hardTimer.unref?.();

  child.on("close", (code) => {
    if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
    if (outBuf) handleChunk("\n", false);
    if (errBuf) handleChunk("\n", true);
    if (activeChild !== child) return;
    activeChild = null;
    state.running = false;
    state.finishedAt = shanghaiNowIso();
    if (code === 0 && capturedBaseline) {
      const saved = saveCapacityBaseline(dataDir, capturedBaseline);
      state.status = "done";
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
    if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; }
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
