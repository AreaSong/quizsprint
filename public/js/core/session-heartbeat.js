import { apiRequest, getCloudUser } from "../api.js";
import { storageGet } from "./storage.js";

/**
 * 在线会话精细活跃度心跳：
 * - 按不同学习场景采用差异化静默阈值（背题/考试允许 180s 专注读题，刷题 60s 无操作判空闲，搜题/浏览 90s）；
 * - 仅在页面可见、已登录且处于有效活跃窗口内每 30 秒静默上报一次场景与活跃时长增量。
 */
const HEARTBEAT_MS = 30_000;
const SCENE_IDLE_LIMIT_MS = {
  recite: 180_000,
  exam: 180_000,
  practice: 60_000,
  search: 90_000,
  manage: 90_000,
  browse: 90_000
};

let started = false;
let lastInteractAt = Date.now();
let lastSentAt = Date.now();
let timer = null;

const detectCurrentScene = () => {
  const hash = String(location.hash || "#banks").split("?")[0].toLowerCase();
  if (hash === "#practice") {
    const isRecite = Boolean(
      document.querySelector(".recite-mode, [data-recite-active='1'], #practice-recite-toggle.is-active, #recite-mode-btn.is-active")
      || storageGet("qs_recite_mode") === "1"
    );
    return isRecite
      ? { mode: "recite", label: "背题中" }
      : { mode: "practice", label: "刷题中" };
  }
  if (hash === "#exams") {
    const inRunner = Boolean(document.querySelector("#er-top-submit, .er-immersive-shell, .exam-runner, #exam-submit-btn"));
    return inRunner
      ? { mode: "exam", label: "正式考试中" }
      : { mode: "browse", label: "查看考试" };
  }
  if (hash === "#search") return { mode: "search", label: "搜题中" };
  if (["#manage", "#users", "#orgs", "#security", "#system", "#todo"].includes(hash)) {
    return { mode: "manage", label: "后台管理" };
  }
  if (hash === "#learning") return { mode: "practice", label: "学习复习" };
  if (hash === "#messages") return { mode: "browse", label: "站内消息" };
  return { mode: "browse", label: "浏览题库" };
};

const flushHeartbeat = async () => {
  if (document.hidden || !getCloudUser()) {
    lastSentAt = Date.now();
    return;
  }
  const now = Date.now();
  const scene = detectCurrentScene();
  const idleLimit = SCENE_IDLE_LIMIT_MS[scene.mode] || 90_000;
  const idleMs = now - lastInteractAt;
  const elapsedSec = Math.max(0, Math.min(60, Math.round((now - lastSentAt) / 1000)));
  lastSentAt = now;
  const deltaSeconds = idleMs <= idleLimit ? elapsedSec : 0;
  if (deltaSeconds <= 0) return;
  try {
    await apiRequest("/api/user/session-heartbeat", {
      method: "POST",
      silent: true,
      body: JSON.stringify({ mode: scene.mode, label: scene.label, deltaSeconds })
    });
  } catch { /* ignore */ }
};

const syncTelemetryOnce = async () => {
  if (document.hidden || !getCloudUser()) return;
  const scene = detectCurrentScene();
  try {
    await apiRequest("/api/user/session-heartbeat", {
      method: "POST",
      silent: true,
      body: JSON.stringify({ mode: scene.mode, label: scene.label, deltaSeconds: 0 })
    });
  } catch { /* ignore */ }
};

export const startSessionHeartbeat = () => {
  if (started) return;
  started = true;
  const markActive = () => { lastInteractAt = Date.now(); };
  for (const evt of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    window.addEventListener(evt, markActive, { passive: true });
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      lastInteractAt = Date.now();
      lastSentAt = Date.now();
    }
  });
  window.addEventListener("qs-telemetry-ready", () => { setTimeout(syncTelemetryOnce, 250); });
  window.addEventListener("qs-api-credentials-changed", () => { setTimeout(syncTelemetryOnce, 1000); });
  setTimeout(syncTelemetryOnce, 1500);
  timer = setInterval(flushHeartbeat, HEARTBEAT_MS);
};

export const stopSessionHeartbeat = () => {
  if (timer) { clearInterval(timer); timer = null; }
  started = false;
};
