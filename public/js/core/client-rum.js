/**
 * 全站前端静默错误与真实用户体验性能（RUM）采集器。
 * - 零弹窗、零控制台警告、零业务阻塞；
 * - 仅采集去敏路由、错误摘要、页面核心性能分位（TTFB/FCP/LCP）与 API 耗时；
 * - 自动过滤查询参数与令牌，严格限流并在页面隐藏/定时窗口批量上报。
 */

const BEACON_URL = "/api/telemetry/beacon";
const MAX_ERRORS_QUEUE = 10;
const MAX_APIS_QUEUE = 16;
const MAX_BEACONS_PER_MIN = 8;

let initialized = false;
let navSent = false;
let lcpMs = null;
let offlineDelta = 0;
let beaconWindowStart = 0;
let beaconWindowCount = 0;

const errorQueue = [];
const apiQueue = [];
const seenErrorKeys = new Set();

const currentRouteTag = () => {
  try {
    const hash = String(location.hash || "").replace(/^#\/?/, "").split("?")[0];
    return (hash || location.pathname || "/").slice(0, 60);
  } catch {
    return "/";
  }
};

const stripSourceUrl = (raw = "") => String(raw || "").replace(/[?#].*$/, "").replace(/^https?:\/\/[^/]+/i, "").slice(0, 180);

const readNetType = () => {
  try {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    return String(conn?.effectiveType || conn?.type || "").slice(0, 20);
  } catch {
    return "";
  }
};

const readNavPerf = () => {
  try {
    const nav = performance.getEntriesByType?.("navigation")?.[0];
    if (!nav) return null;
    const paints = performance.getEntriesByType?.("paint") || [];
    const fcpEntry = paints.find((p) => p.name === "first-contentful-paint");
    const ttfb = nav.responseStart > 0 ? Math.round(nav.responseStart - nav.requestStart) : null;
    const domReady = nav.domContentLoadedEventEnd > 0 ? Math.round(nav.domContentLoadedEventEnd - nav.startTime) : null;
    const loadMs = nav.loadEventEnd > 0 ? Math.round(nav.loadEventEnd - nav.startTime) : null;
    const fcp = fcpEntry ? Math.round(fcpEntry.startTime) : null;
    const lcp = lcpMs !== null ? Math.round(lcpMs) : null;
    if (ttfb === null && fcp === null && lcp === null && domReady === null) return null;
    return { route: currentRouteTag(), ttfb, fcp, lcp, domReady, loadMs, net: readNetType() };
  } catch {
    return null;
  }
};

const allowSendNow = () => {
  const now = Date.now();
  if (now - beaconWindowStart > 60_000) {
    beaconWindowStart = now;
    beaconWindowCount = 0;
  }
  if (beaconWindowCount >= MAX_BEACONS_PER_MIN) return false;
  beaconWindowCount += 1;
  return true;
};

const sendPayload = (payload, preferBeacon = false) => {
  try {
    const text = JSON.stringify(payload);
    if (preferBeacon && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([text], { type: "application/json" });
      if (navigator.sendBeacon(BEACON_URL, blob)) return;
    }
    if (typeof fetch === "function") {
      fetch(BEACON_URL, {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: text
      }).catch(() => {});
    }
  } catch {}
};

const flushTelemetry = ({ includePerf = false, preferBeacon = false } = {}) => {
  const perf = (includePerf && !navSent) ? readNavPerf() : null;
  if (!perf && !errorQueue.length && !apiQueue.length && !offlineDelta) return;
  if (!allowSendNow()) return;
  if (perf) navSent = true;
  const payload = {
    net: readNetType(),
    ...(perf ? { perf } : {}),
    ...(errorQueue.length ? { errors: errorQueue.splice(0, MAX_ERRORS_QUEUE) } : {}),
    ...(apiQueue.length ? { apis: apiQueue.splice(0, MAX_APIS_QUEUE) } : {}),
    ...(offlineDelta > 0 ? { offlineCount: offlineDelta } : {})
  };
  offlineDelta = 0;
  sendPayload(payload, preferBeacon);
};

const enqueueError = (entry) => {
  if (!entry?.message) return;
  const key = `${entry.kind}|${entry.route}|${entry.source}|${entry.line}|${entry.message.slice(0, 80)}`;
  if (seenErrorKeys.has(key)) return;
  if (seenErrorKeys.size > 80) seenErrorKeys.clear();
  seenErrorKeys.add(key);
  if (errorQueue.length >= MAX_ERRORS_QUEUE) errorQueue.shift();
  errorQueue.push(entry);
};

/** 供底层 http.js 调用：记录接口耗时与错误码采样（自动跳过遥测自身与异常中止） */
export const recordApiTimingSample = ({ url = "", status = 0, ms = 0 } = {}) => {
  if (!initialized || typeof window === "undefined") return;
  const path = stripSourceUrl(url);
  if (!path.startsWith("/api/") || path === BEACON_URL) return;
  const cleanMs = Math.max(0, Math.min(60000, Math.round(Number(ms) || 0)));
  const cleanStatus = Math.max(0, Math.min(599, Math.round(Number(status) || 0)));
  // 常规快请求做轻采样，慢请求（>=300ms）或错误请求全量保留
  if (cleanStatus >= 200 && cleanStatus < 400 && cleanMs < 300 && apiQueue.length >= 6) return;
  if (apiQueue.length >= MAX_APIS_QUEUE) apiQueue.shift();
  apiQueue.push({ path, status: cleanStatus, ms: cleanMs });
};

const observeLcp = () => {
  try {
    if (typeof PerformanceObserver !== "function") return;
    const supported = PerformanceObserver.supportedEntryTypes || [];
    if (!supported.includes("largest-contentful-paint")) return;
    const po = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last && Number.isFinite(last.startTime)) lcpMs = last.startTime;
    });
    po.observe({ type: "largest-contentful-paint", buffered: true });
  } catch {}
};

export const initClientRum = () => {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  observeLcp();

  window.addEventListener("error", (event) => {
    try {
      const target = event?.target;
      if (target && target !== window && target.tagName) {
        const tag = String(target.tagName).toLowerCase();
        const src = stripSourceUrl(target.src || target.href || "");
        if (!src || src.startsWith("data:")) return;
        enqueueError({
          kind: "resource",
          message: `资源加载失败 <${tag}> ${src}`,
          route: currentRouteTag(),
          source: src,
          line: 0,
          col: 0,
          stack: ""
        });
        return;
      }
      const msg = String(event?.message || event?.error?.message || "").trim();
      if (!msg || msg === "Script error.") return;
      enqueueError({
        kind: "js",
        message: msg.slice(0, 220),
        route: currentRouteTag(),
        source: stripSourceUrl(event?.filename || ""),
        line: Number(event?.lineno || 0),
        col: Number(event?.colno || 0),
        stack: String(event?.error?.stack || "").split("\n").slice(0, 4).join(" | ").slice(0, 320)
      });
    } catch {}
  }, true);

  window.addEventListener("unhandledrejection", (event) => {
    try {
      const reason = event?.reason;
      if (reason?.name === "AbortError") return;
      const msg = String(reason?.message || reason || "Unhandled Promise Rejection").trim();
      if (!msg) return;
      enqueueError({
        kind: "promise",
        message: msg.slice(0, 220),
        route: currentRouteTag(),
        source: "",
        line: 0,
        col: 0,
        stack: String(reason?.stack || "").split("\n").slice(0, 4).join(" | ").slice(0, 320)
      });
    } catch {}
  });

  window.addEventListener("offline", () => { offlineDelta += 1; });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushTelemetry({ includePerf: !navSent, preferBeacon: true });
    }
  });
  window.addEventListener("pagehide", () => {
    flushTelemetry({ includePerf: !navSent, preferBeacon: true });
  });

  setTimeout(() => flushTelemetry({ includePerf: true }), 4200);
  setInterval(() => flushTelemetry({ includePerf: false }), 30_000);
};
