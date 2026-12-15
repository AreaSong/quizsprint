/** 考场静默深度行为遥测：累计离屏失焦时长、最长单次失焦、复制/粘贴次数与断网次数 */

export const createExamBehaviorTracker = ({ container, signal } = {}) => {
  let awayStartedAt = 0;
  let awayMs = 0;
  let maxAwayMs = 0;
  let copyCount = 0;
  let pasteCount = 0;
  let offlineCount = 0;
  const ac = new AbortController();
  const sig = signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, ac.signal]) : ac.signal;

  const markAwayStart = () => {
    if (!awayStartedAt) awayStartedAt = Date.now();
  };

  const markAwayEnd = () => {
    if (!awayStartedAt) return;
    const dur = Math.max(0, Date.now() - awayStartedAt);
    awayStartedAt = 0;
    if (dur >= 800) {
      awayMs += dur;
      if (dur > maxAwayMs) maxAwayMs = dur;
    }
  };

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) markAwayStart();
    else markAwayEnd();
  }, { signal: sig });

  window.addEventListener("blur", markAwayStart, { signal: sig });
  window.addEventListener("focus", markAwayEnd, { signal: sig });
  window.addEventListener("offline", () => { offlineCount += 1; }, { signal: sig });

  const host = container || document;
  host.addEventListener("copy", () => { copyCount += 1; }, { capture: true, signal: sig });
  host.addEventListener("paste", () => { pasteCount += 1; }, { capture: true, signal: sig });

  return {
    snapshot() {
      markAwayEnd();
      return {
        awaySeconds: Math.min(86400, Math.round(awayMs / 1000)),
        maxAwaySeconds: Math.min(86400, Math.round(maxAwayMs / 1000)),
        copyCount: Math.min(999, copyCount),
        pasteCount: Math.min(999, pasteCount),
        offlineCount: Math.min(999, offlineCount)
      };
    },
    destroy() {
      markAwayEnd();
      ac.abort();
    }
  };
};
