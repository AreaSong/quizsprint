/**
 * 前端静默错误与真实用户体验性能（RUM）内存环形缓冲遥测服务。
 * 设计约束：
 * - 纯内存环形缓冲（零数据库写入开销，重启自动清零），绝不记录密码/Token/正文或个人身份。
 * - 所有时间统一采用东八区（UTC+08:00）。
 */
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { inspectClientTelemetry } from "./device-telemetry.mjs";

const MAX_NAV_SAMPLES = 320;
const MAX_API_SAMPLES = 500;
const MAX_ERROR_BUCKETS = 120;
const MAX_STACK_LEN = 360;

const navSamples = [];
const apiSamples = [];
const errorBuckets = new Map();
let totalErrorEvents = 0;
let totalOfflineEvents = 0;
let totalBeacons = 0;
let startedAt = shanghaiNowIso();

const cleanText = (v, maxLen = 160) => String(v ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);

const stripUrlQuery = (raw = "") => {
  const s = cleanText(raw, 240);
  if (!s) return "";
  return s.replace(/[?#].*$/, "").replace(/https?:\/\/[^/]+/i, "");
};

const clampMs = (v, max = 120000) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(max, Math.round(n));
};

const normalizeApiPath = (raw = "") => {
  const base = stripUrlQuery(raw);
  if (!base.startsWith("/api/")) return "";
  return base
    .replace(/\/[a-f0-9]{16,}/gi, "/:id")
    .replace(/\/(?:bank|exam|q|u|org|sub|msg|fb|inv|sess|key|todo|dev)_[a-zA-Z0-9_-]+/g, "/:id")
    .replace(/\/\d{3,}/g, "/:id")
    .slice(0, 96);
};

const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
};

const summarizeNumbers = (arr = []) => {
  const vals = arr.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (!vals.length) return { count: 0, avg: 0, p50: 0, p95: 0, max: 0 };
  const sum = vals.reduce((acc, n) => acc + n, 0);
  return {
    count: vals.length,
    avg: Math.round(sum / vals.length),
    p50: percentile(vals, 50),
    p95: percentile(vals, 95),
    max: vals[vals.length - 1]
  };
};

const pushRing = (list, item, max) => {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
};

const recordErrors = (errors = [], ctx = {}) => {
  if (!Array.isArray(errors)) return 0;
  let accepted = 0;
  for (const raw of errors.slice(0, 12)) {
    if (!raw || typeof raw !== "object") continue;
    const kind = ["js", "promise", "resource"].includes(raw.kind) ? raw.kind : "js";
    const message = cleanText(raw.message, 220);
    if (!message) continue;
    const route = cleanText(raw.route, 60) || "/";
    const source = stripUrlQuery(raw.source || "");
    const line = Number.isFinite(Number(raw.line)) ? Math.max(0, Math.min(999999, Math.round(Number(raw.line)))) : 0;
    const col = Number.isFinite(Number(raw.col)) ? Math.max(0, Math.min(999999, Math.round(Number(raw.col)))) : 0;
    const stack = cleanText(raw.stack, MAX_STACK_LEN);
    const key = `${kind}|${route}|${source}|${line}|${message.slice(0, 100)}`;
    const now = shanghaiNowIso();
    const prev = errorBuckets.get(key);
    if (prev) {
      prev.count += 1;
      prev.lastSeen = now;
      prev.lastBrowser = ctx.browser;
      prev.lastOs = ctx.os;
      if (stack && !prev.stack) prev.stack = stack;
    } else {
      if (errorBuckets.size >= MAX_ERROR_BUCKETS) {
        const oldestKey = errorBuckets.keys().next().value;
        if (oldestKey) errorBuckets.delete(oldestKey);
      }
      errorBuckets.set(key, {
        key,
        kind,
        message,
        route,
        source,
        line,
        col,
        stack,
        count: 1,
        firstSeen: now,
        lastSeen: now,
        lastBrowser: ctx.browser,
        lastOs: ctx.os
      });
    }
    totalErrorEvents += 1;
    accepted += 1;
  }
  return accepted;
};

const recordNavPerf = (perf, ctx) => {
  if (!perf || typeof perf !== "object") return false;
  const ttfb = clampMs(perf.ttfb);
  const fcp = clampMs(perf.fcp);
  const lcp = clampMs(perf.lcp);
  const domReady = clampMs(perf.domReady);
  const loadMs = clampMs(perf.loadMs);
  if (ttfb === null && fcp === null && lcp === null && domReady === null && loadMs === null) return false;
  pushRing(navSamples, {
    ts: shanghaiNowIso(),
    route: cleanText(perf.route, 60) || "/",
    ttfb,
    fcp,
    lcp,
    domReady,
    loadMs,
    net: cleanText(perf.net, 24) || ctx.net || "",
    browser: ctx.browser,
    os: ctx.os,
    deviceType: ctx.deviceType
  }, MAX_NAV_SAMPLES);
  return true;
};

const recordApiTimings = (items = [], ctx = {}) => {
  if (!Array.isArray(items)) return 0;
  let accepted = 0;
  for (const raw of items.slice(0, 20)) {
    if (!raw || typeof raw !== "object") continue;
    const path = normalizeApiPath(raw.path);
    const ms = clampMs(raw.ms, 60000);
    if (!path || ms === null) continue;
    const status = Math.max(0, Math.min(599, Math.round(Number(raw.status) || 0)));
    pushRing(apiSamples, {
      ts: shanghaiNowIso(),
      path,
      ms,
      status,
      ok: status >= 200 && status < 400,
      net: ctx.net || ""
    }, MAX_API_SAMPLES);
    accepted += 1;
  }
  return accepted;
};

export const recordClientTelemetryBeacon = (payload = {}, meta = {}) => {
  if (!payload || typeof payload !== "object") return { accepted: 0 };
  const uaInfo = inspectClientTelemetry({ headers: { "user-agent": String(meta.userAgent || "") } });
  const ctx = {
    browser: uaInfo.browser || "未知浏览器",
    os: uaInfo.os || "未知系统",
    deviceType: uaInfo.deviceType || "未知终端",
    net: cleanText(payload.net || meta.net || "", 24)
  };
  totalBeacons += 1;
  let accepted = 0;
  if (recordNavPerf(payload.perf, ctx)) accepted += 1;
  accepted += recordErrors(payload.errors, ctx);
  accepted += recordApiTimings(payload.apis, ctx);
  const offlineDelta = Math.max(0, Math.min(50, Math.round(Number(payload.offlineCount) || 0)));
  if (offlineDelta > 0) {
    totalOfflineEvents += offlineDelta;
    accepted += offlineDelta;
  }
  return { accepted };
};

export const getClientTelemetryOverview = () => {
  const ttfb = summarizeNumbers(navSamples.map((s) => s.ttfb));
  const fcp = summarizeNumbers(navSamples.map((s) => s.fcp));
  const lcp = summarizeNumbers(navSamples.map((s) => s.lcp));
  const domReady = summarizeNumbers(navSamples.map((s) => s.domReady));
  const loadMs = summarizeNumbers(navSamples.map((s) => s.loadMs));

  const apiMs = summarizeNumbers(apiSamples.map((s) => s.ms));
  const apiFailCount = apiSamples.filter((s) => !s.ok).length;
  const apiErrorRate = apiSamples.length ? Math.round((apiFailCount / apiSamples.length) * 1000) / 10 : 0;

  const apiByPath = new Map();
  for (const s of apiSamples) {
    const g = apiByPath.get(s.path) || { path: s.path, count: 0, failCount: 0, values: [] };
    g.count += 1;
    if (!s.ok) g.failCount += 1;
    g.values.push(s.ms);
    apiByPath.set(s.path, g);
  }
  const slowApis = [...apiByPath.values()]
    .map((g) => {
      const st = summarizeNumbers(g.values);
      return { path: g.path, count: g.count, failCount: g.failCount, avgMs: st.avg, p95Ms: st.p95, maxMs: st.max };
    })
    .sort((a, b) => b.p95Ms - a.p95Ms || b.count - a.count)
    .slice(0, 15);

  const envMap = new Map();
  for (const s of navSamples) {
    const label = `${s.browser} · ${s.os}${s.net ? ` (${s.net})` : ""}`;
    const g = envMap.get(label) || { label, browser: s.browser, os: s.os, net: s.net, count: 0, ttfb: [], lcp: [] };
    g.count += 1;
    if (s.ttfb !== null) g.ttfb.push(s.ttfb);
    if (s.lcp !== null) g.lcp.push(s.lcp);
    envMap.set(label, g);
  }
  const envBreakdown = [...envMap.values()]
    .map((g) => ({
      label: g.label,
      browser: g.browser,
      os: g.os,
      net: g.net || "未知",
      samples: g.count,
      ttfbP50: summarizeNumbers(g.ttfb).p50,
      lcpP50: summarizeNumbers(g.lcp).p50,
      lcpP95: summarizeNumbers(g.lcp).p95
    }))
    .sort((a, b) => b.samples - a.samples || b.lcpP95 - a.lcpP95)
    .slice(0, 12);

  const errors = [...errorBuckets.values()]
    .sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)) || b.count - a.count)
    .slice(0, 60);

  return {
    startedAt,
    updatedAt: shanghaiNowIso(),
    summary: {
      beacons: totalBeacons,
      navSamples: navSamples.length,
      apiSamples: apiSamples.length,
      apiFailCount,
      apiErrorRate,
      errorBuckets: errorBuckets.size,
      totalErrorEvents,
      totalOfflineEvents
    },
    vitals: { ttfb, fcp, lcp, domReady, loadMs, api: apiMs },
    errors,
    slowApis,
    envBreakdown
  };
};

export const clearClientTelemetry = () => {
  navSamples.length = 0;
  apiSamples.length = 0;
  errorBuckets.clear();
  totalErrorEvents = 0;
  totalOfflineEvents = 0;
  totalBeacons = 0;
  startedAt = shanghaiNowIso();
};
