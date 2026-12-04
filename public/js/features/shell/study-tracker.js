import { recordStudyTime } from "../../api.js";

const IDLE_CUTOFF_MS = 60_000;
const FLUSH_INTERVAL_SEC = 30;

/**
 * 在刷题、背题、考试或搜题页面追踪有效学习时长（页面可见且 60 秒内有交互才计时，防止挂机虚高）。
 */
export const startStudyTracker = ({ container, isAlive, getMode, getBankId }) => {
  let active = true;
  let lastActivityAt = Date.now();
  let pendingSeconds = 0;
  let sessionSent = false;

  const touch = () => { lastActivityAt = Date.now(); };
  const flush = (keepalive = false) => {
    if (pendingSeconds <= 0) return;
    const seconds = Math.min(300, pendingSeconds);
    pendingSeconds = 0;
    const newSession = !sessionSent;
    sessionSent = true;
    recordStudyTime({
      mode: getMode?.() || "practice",
      bankId: getBankId?.() || "",
      seconds,
      newSession
    }, { keepalive });
  };

  const onVis = () => { if (document.hidden) flush(true); else touch(); };
  const onPageHide = () => flush(true);
  const events = ["pointerdown", "keydown", "input", "touchstart", "scroll"];

  const stop = () => {
    if (!active) return;
    active = false;
    clearInterval(timer);
    events.forEach((ev) => window.removeEventListener(ev, touch, true));
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("pagehide", onPageHide);
    flush(true);
  };

  const timer = setInterval(() => {
    if (!active) return;
    if ((container && !document.body.contains(container)) || (isAlive && !isAlive())) return stop();
    if (document.visibilityState === "visible" && Date.now() - lastActivityAt <= IDLE_CUTOFF_MS) {
      pendingSeconds += 1;
      if (pendingSeconds >= FLUSH_INTERVAL_SEC) flush(false);
    }
  }, 1000);

  events.forEach((ev) => window.addEventListener(ev, touch, { passive: true, capture: true }));
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onPageHide);

  return { flush, stop };
};
