/**
 * 前端静默错误与真实用户体验性能（RUM）遥测服务。
 * - 默认全局聚合 + 支持按个人账号/设备锁定诊断，并自动对比全站基线输出卡顿归因；
 * - 内存环形缓冲（零高并发写库压力）+ 低频精简快照（每 5 分钟及优雅退出落 kv_store 防重启清零）；
 * - 严格脱敏，所有时间统一采用东八区（UTC+08:00）。
 */
import { getDb } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { diagnoseUserVsGlobal } from "./client-rum-diagnose.mjs";
import { inspectClientTelemetry } from "./device-telemetry.mjs";

const SNAPSHOT_KV_KEY = "client_rum_snapshot_v1";
const MAX_NAV_SAMPLES = 360;
const MAX_API_SAMPLES = 600;
const MAX_ROUTE_SAMPLES = 360;
const MAX_LONGTASK_SAMPLES = 260;
const MAX_ERROR_BUCKETS = 120;
const MAX_STACK_LEN = 360;

const navSamples = [];
const apiSamples = [];
const routeSamples = [];
const longTaskSamples = [];
const errorBuckets = new Map();
const offlineByUser = new Map();
let totalErrorEvents = 0;
let totalOfflineEvents = 0;
let totalBeacons = 0;
let startedAt = shanghaiNowIso();
let lastUpdatedAt = startedAt;
let dirty = false;

const cleanText = (v, maxLen = 160) => String(v ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
const stripUrlQuery = (raw = "") => { const s = cleanText(raw, 240); return s ? s.replace(/[?#].*$/, "").replace(/https?:\/\/[^/]+/i, "") : ""; };
const clampMs = (v, max = 120000) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.min(max, Math.round(n)) : null; };

const normalizeApiPath = (raw = "") => {
  const base = stripUrlQuery(raw);
  if (!base.startsWith("/api/")) return "";
  return base
    .replace(/\/[a-f0-9]{16,}/gi, "/:id")
    .replace(/\/(?:bank|exam|q|u|org|sub|msg|fb|inv|sess|key|todo|dev)_[a-zA-Z0-9_-]+/g, "/:id")
    .replace(/\/\d{3,}/g, "/:id")
    .slice(0, 96);
};

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] : 0);

const summarizeNumbers = (arr = []) => {
  const vals = arr.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (!vals.length) return { count: 0, avg: 0, p50: 0, p95: 0, max: 0 };
  const sum = vals.reduce((acc, n) => acc + n, 0);
  return { count: vals.length, avg: Math.round(sum / vals.length), p50: percentile(vals, 50), p95: percentile(vals, 95), max: vals[vals.length - 1] };
};

const pushRing = (list, item, max) => {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
};

const recordErrors = (errors = [], ctx = {}) => {
  if (!Array.isArray(errors)) return 0;
  let accepted = 0;
  const userTag = ctx.username || "访客";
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
      prev.lastUser = userTag;
      prev.lastDeviceId = ctx.deviceId || prev.lastDeviceId || "";
      if (!prev.userCounts || Object.getPrototypeOf(prev.userCounts) !== null) {
        prev.userCounts = Object.assign(Object.create(null), prev.userCounts || {});
      }
      prev.userCounts[userTag] = (Number(prev.userCounts[userTag]) || 0) + 1;
      if (ctx.deviceId) {
        if (!prev.deviceIds) prev.deviceIds = [];
        if (!prev.deviceIds.includes(ctx.deviceId) && prev.deviceIds.length < 20) prev.deviceIds.push(ctx.deviceId);
      }
      if (stack && !prev.stack) prev.stack = stack;
    } else {
      if (errorBuckets.size >= MAX_ERROR_BUCKETS) {
        const oldestKey = errorBuckets.keys().next().value;
        if (oldestKey) errorBuckets.delete(oldestKey);
      }
      const userCounts = Object.create(null);
      userCounts[userTag] = 1;
      errorBuckets.set(key, {
        key, kind, message, route, source, line, col, stack,
        count: 1, firstSeen: now, lastSeen: now,
        lastBrowser: ctx.browser, lastOs: ctx.os, lastUser: userTag, lastDeviceId: ctx.deviceId || "",
        userCounts, deviceIds: ctx.deviceId ? [ctx.deviceId] : []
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
    ts: shanghaiNowIso(), route: cleanText(perf.route, 60) || "/", ttfb, fcp, lcp, domReady, loadMs,
    net: cleanText(perf.net, 24) || ctx.net || "", browser: ctx.browser, os: ctx.os, deviceType: ctx.deviceType,
    userId: ctx.userId, username: ctx.username, nickname: ctx.nickname, deviceId: ctx.deviceId,
    cores: ctx.cores, memory: ctx.memory, rtt: ctx.rtt, downlink: ctx.downlink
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
      ts: shanghaiNowIso(), path, ms, status, ok: status >= 200 && status < 400, net: ctx.net || "",
      userId: ctx.userId, username: ctx.username, nickname: ctx.nickname, deviceId: ctx.deviceId,
      browser: ctx.browser, os: ctx.os
    }, MAX_API_SAMPLES);
    accepted += 1;
  }
  return accepted;
};

const recordRouteTimings = (items = [], ctx = {}) => {
  if (!Array.isArray(items)) return 0;
  let accepted = 0;
  for (const raw of items.slice(0, 15)) {
    if (!raw || typeof raw !== "object") continue;
    const route = cleanText(raw.route, 60);
    const ms = clampMs(raw.ms, 30000);
    if (!route || ms === null) continue;
    pushRing(routeSamples, {
      ts: shanghaiNowIso(), route, ms,
      userId: ctx.userId, username: ctx.username, nickname: ctx.nickname, deviceId: ctx.deviceId
    }, MAX_ROUTE_SAMPLES);
    accepted += 1;
  }
  return accepted;
};

const recordLongTasks = (items = [], ctx = {}) => {
  if (!Array.isArray(items)) return 0;
  let accepted = 0;
  for (const raw of items.slice(0, 12)) {
    if (!raw || typeof raw !== "object") continue;
    const ms = clampMs(raw.ms, 30000);
    if (ms === null || ms < 50) continue;
    pushRing(longTaskSamples, {
      ts: shanghaiNowIso(), route: cleanText(raw.route, 60) || "/", ms,
      userId: ctx.userId, username: ctx.username, nickname: ctx.nickname, deviceId: ctx.deviceId
    }, MAX_LONGTASK_SAMPLES);
    accepted += 1;
  }
  return accepted;
};

export const recordClientTelemetryBeacon = (payload = {}, meta = {}) => {
  if (!payload || typeof payload !== "object") return { accepted: 0 };
  const uaInfo = inspectClientTelemetry(meta.req || { headers: { "user-agent": String(meta.userAgent || "") } });
  const cm = uaInfo.clientMeta || {};
  const u = meta.user || null;
  const isAuthed = Boolean(u || meta.isAdmin);
  const username = cleanText(u?.username || (meta.isAdmin ? "admin" : ""), 64);
  const safeDeviceId = isAuthed
    ? cleanText(meta.boundDeviceId || uaInfo.deviceId || payload.deviceId || "", 24)
    : "";
  const ctx = {
    browser: uaInfo.browserDetail || "未知浏览器",
    os: uaInfo.osDetail || "未知系统",
    deviceType: uaInfo.deviceType || "未知终端",
    deviceId: safeDeviceId,
    userId: cleanText(u?.id || "", 48),
    username,
    nickname: cleanText(u?.nickname || "", 64),
    cores: Number(cm.cores || 0),
    memory: Number(cm.memory || 0),
    rtt: Number(cm.rtt || 0),
    downlink: Number(cm.downlink || 0),
    net: cleanText(payload.net || meta.net || cm.netType || "", 24)
  };
  totalBeacons += 1;
  let accepted = 0;
  if (recordNavPerf(payload.perf, ctx)) accepted += 1;
  const errsIn = Array.isArray(payload.errors) ? (isAuthed ? payload.errors : payload.errors.slice(0, 3)) : [];
  const apisIn = Array.isArray(payload.apis) ? (isAuthed ? payload.apis : payload.apis.slice(0, 8)) : [];
  const routesIn = Array.isArray(payload.routes) ? (isAuthed ? payload.routes : payload.routes.slice(0, 4)) : [];
  const tasksIn = Array.isArray(payload.longTasks) ? (isAuthed ? payload.longTasks : payload.longTasks.slice(0, 4)) : [];
  accepted += recordErrors(errsIn, ctx);
  accepted += recordApiTimings(apisIn, ctx);
  accepted += recordRouteTimings(routesIn, ctx);
  accepted += recordLongTasks(tasksIn, ctx);
  const offlineDelta = Math.max(0, Math.min(isAuthed ? 50 : 5, Math.round(Number(payload.offlineCount) || 0)));
  if (offlineDelta > 0) {
    totalOfflineEvents += offlineDelta;
    const uKey = username || "访客";
    offlineByUser.set(uKey, (offlineByUser.get(uKey) || 0) + offlineDelta);
    if (offlineByUser.size > 300) offlineByUser.delete(offlineByUser.keys().next().value);
    accepted += offlineDelta;
  }
  if (accepted > 0) { dirty = true; lastUpdatedAt = shanghaiNowIso(); }
  return { accepted };
};

const computeOverviewSlice = ({ navs, apis, routes, tasks, errs, offlineCount, beaconsCount }) => {
  const ttfb = summarizeNumbers(navs.map((s) => s.ttfb));
  const fcp = summarizeNumbers(navs.map((s) => s.fcp));
  const lcp = summarizeNumbers(navs.map((s) => s.lcp));
  const domReady = summarizeNumbers(navs.map((s) => s.domReady));
  const loadMs = summarizeNumbers(navs.map((s) => s.loadMs));
  const apiMs = summarizeNumbers(apis.map((s) => s.ms));
  const routeSwitch = summarizeNumbers(routes.map((s) => s.ms));
  const longTask = summarizeNumbers(tasks.map((s) => s.ms));

  const apiFailCount = apis.filter((s) => !s.ok).length;
  const networkFailCount = apis.filter((s) => s.status === 0).length;
  const apiErrorRate = apis.length ? Math.round((apiFailCount / apis.length) * 1000) / 10 : 0;

  const apiByPath = new Map();
  for (const s of apis) {
    const g = apiByPath.get(s.path) || { path: s.path, count: 0, failCount: 0, netFailCount: 0, values: [] };
    g.count += 1;
    if (!s.ok) g.failCount += 1;
    if (s.status === 0) g.netFailCount += 1;
    g.values.push(s.ms);
    apiByPath.set(s.path, g);
  }
  const slowApis = [...apiByPath.values()].map((g) => {
    const st = summarizeNumbers(g.values);
    return { path: g.path, count: g.count, failCount: g.failCount, netFailCount: g.netFailCount, avgMs: st.avg, p95Ms: st.p95, maxMs: st.max };
  }).sort((a, b) => b.p95Ms - a.p95Ms || b.failCount - a.failCount).slice(0, 15);

  const byRoute = new Map();
  const touchR = (r) => { const k = r || "/"; if (!byRoute.has(k)) byRoute.set(k, { route: k, switches: [], longTasks: [] }); return byRoute.get(k); };
  for (const s of routes) touchR(s.route).switches.push(s.ms);
  for (const t of tasks) touchR(t.route).longTasks.push(t.ms);
  const slowRoutes = [...byRoute.values()].map((g) => {
    const sw = summarizeNumbers(g.switches);
    const lt = summarizeNumbers(g.longTasks);
    return { route: g.route, switches: sw.count, p50Ms: sw.p50, p95Ms: sw.p95, longTaskCount: lt.count, longTaskMaxMs: lt.max };
  }).sort((a, b) => (b.longTaskCount - a.longTaskCount) || (b.p95Ms - a.p95Ms) || (b.switches - a.switches)).slice(0, 12);

  const envMap = new Map();
  for (const s of navs) {
    const label = `${s.browser} · ${s.os}${s.net ? ` (${s.net})` : ""}`;
    const g = envMap.get(label) || { label, browser: s.browser, os: s.os, net: s.net, count: 0, ttfb: [], lcp: [] };
    g.count += 1;
    if (s.ttfb !== null) g.ttfb.push(s.ttfb);
    if (s.lcp !== null) g.lcp.push(s.lcp);
    envMap.set(label, g);
  }
  const envBreakdown = [...envMap.values()].map((g) => ({
    label: g.label, browser: g.browser, os: g.os, net: g.net || "未知", samples: g.count,
    ttfbP50: summarizeNumbers(g.ttfb).p50, lcpP50: summarizeNumbers(g.lcp).p50, lcpP95: summarizeNumbers(g.lcp).p95
  })).sort((a, b) => b.samples - a.samples || b.lcpP95 - a.lcpP95).slice(0, 12);

  const totalErrs = errs.reduce((acc, e) => acc + Number(e.count || 0), 0);

  return {
    startedAt,
    updatedAt: lastUpdatedAt,
    summary: {
      beacons: beaconsCount,
      navSamples: navs.length,
      apiSamples: apis.length,
      apiFailCount,
      networkFailCount,
      apiErrorRate,
      routeSamples: routes.length,
      longTaskCount: tasks.length,
      errorBuckets: errs.length,
      totalErrorEvents: totalErrs,
      totalOfflineEvents: offlineCount
    },
    vitals: { ttfb, fcp, lcp, domReady, loadMs, api: apiMs, routeSwitch, longTask },
    errors: errs.sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)) || b.count - a.count).slice(0, 80),
    slowApis,
    slowRoutes,
    envBreakdown
  };
};

const buildActiveUsersBreakdown = (globalOv) => {
  const map = new Map();
  const touch = (uname, info = {}) => {
    const key = uname || "访客";
    if (!map.has(key)) {
      map.set(key, {
        username: key, nickname: info.nickname || "", userId: info.userId || "",
        deviceId: info.deviceId || "", browser: info.browser || "", os: info.os || "", net: info.net || "",
        lcpVals: [], ttfbVals: [], apiVals: [], longTasks: 0, errors: 0, apiFails: 0, lastAt: info.ts || ""
      });
    }
    const g = map.get(key);
    if (info.nickname && !g.nickname) g.nickname = info.nickname;
    if (info.deviceId) g.deviceId = info.deviceId;
    if (info.browser) g.browser = info.browser;
    if (info.os) g.os = info.os;
    if (info.net) g.net = info.net;
    if (info.ts && String(info.ts) > String(g.lastAt)) g.lastAt = info.ts;
    return g;
  };
  for (const s of navSamples) {
    const g = touch(s.username, s);
    if (s.lcp !== null) g.lcpVals.push(s.lcp);
    if (s.ttfb !== null) g.ttfbVals.push(s.ttfb);
  }
  for (const s of apiSamples) {
    const g = touch(s.username, s);
    g.apiVals.push(s.ms);
    if (!s.ok) g.apiFails += 1;
  }
  for (const t of longTaskSamples) touch(t.username, t).longTasks += 1;
  for (const e of errorBuckets.values()) {
    const uc = e.userCounts || { [e.lastUser || "访客"]: e.count };
    for (const [u, cnt] of Object.entries(uc)) touch(u, { ts: e.lastSeen, browser: e.lastBrowser, os: e.lastOs }).errors += Number(cnt || 0);
  }
  const gLcp = globalOv.vitals?.lcp?.p50 || 0;
  const gApi = globalOv.vitals?.api?.p50 || 0;
  return [...map.values()].map((g) => {
    const lcpP50 = summarizeNumbers(g.lcpVals).p50;
    const ttfbP50 = summarizeNumbers(g.ttfbVals).p50;
    const apiP50 = summarizeNumbers(g.apiVals).p50;
    const isSlow = Boolean(
      (lcpP50 >= 2000 && gLcp > 0 && lcpP50 >= gLcp * 1.4)
      || (apiP50 >= 250 && gApi > 0 && apiP50 >= gApi * 1.5)
      || g.longTasks >= 3 || g.errors > 0
    );
    return {
      username: g.username, nickname: g.nickname, userId: g.userId, deviceId: g.deviceId,
      browser: g.browser || "-", os: g.os || "-", net: g.net || "",
      samples: g.lcpVals.length + g.apiVals.length,
      ttfbP50, lcpP50, apiP50, longTasks: g.longTasks, errors: g.errors, apiFails: g.apiFails,
      isSlow, lastAt: g.lastAt
    };
  }).sort((a, b) => (Number(b.isSlow) - Number(a.isSlow)) || (b.errors - a.errors) || (b.lcpP50 - a.lcpP50) || (b.samples - a.samples)).slice(0, 30);
};

export const getClientTelemetryOverview = ({ user = "", deviceId = "" } = {}) => {
  const allErrors = [...errorBuckets.values()];
  const globalOv = computeOverviewSlice({
    navs: navSamples, apis: apiSamples, routes: routeSamples, tasks: longTaskSamples,
    errs: allErrors, offlineCount: totalOfflineEvents, beaconsCount: totalBeacons
  });
  const activeUsers = buildActiveUsersBreakdown(globalOv);
  const cleanUser = cleanText(user, 64);
  const cleanDev = cleanText(deviceId, 24);
  if (!cleanUser && !cleanDev) {
    return { ...globalOv, scope: { mode: "global" }, activeUsers };
  }

  const uLow = cleanUser.toLowerCase();
  const matchSample = (s) => {
    if (cleanDev && String(s.deviceId || "") === cleanDev) return true;
    if (!cleanUser) return false;
    const un = String(s.username || "访客").toLowerCase();
    const nn = String(s.nickname || "").toLowerCase();
    return un === uLow || String(s.userId || "") === cleanUser || (nn && nn === uLow);
  };
  const uNavs = navSamples.filter(matchSample);
  const uApis = apiSamples.filter(matchSample);
  const uRoutes = routeSamples.filter(matchSample);
  const uTasks = longTaskSamples.filter(matchSample);
  const uErrs = [];
  for (const e of allErrors) {
    let hitCnt = 0;
    if (cleanDev && Array.isArray(e.deviceIds) && e.deviceIds.includes(cleanDev)) hitCnt = e.count;
    else if (cleanUser) {
      const uc = e.userCounts || {};
      for (const [k, v] of Object.entries(uc)) if (k.toLowerCase() === uLow) hitCnt += Number(v || 0);
    }
    if (hitCnt > 0) uErrs.push({ ...e, count: hitCnt });
  }
  const uOffline = cleanUser ? Number(offlineByUser.get(cleanUser) || 0) : 0;
  const userOv = computeOverviewSlice({
    navs: uNavs, apis: uApis, routes: uRoutes, tasks: uTasks, errs: uErrs,
    offlineCount: uOffline, beaconsCount: uNavs.length + uApis.length
  });
  const diagnosis = diagnoseUserVsGlobal({
    target: cleanUser || cleanDev, userOv, globalOv, userNavs: uNavs, userApis: uApis
  });

  return {
    ...userOv,
    scope: { mode: "user", user: cleanUser, deviceId: cleanDev },
    activeUsers,
    globalBaseline: { summary: globalOv.summary, vitals: globalOv.vitals },
    diagnosis
  };
};

export const persistClientTelemetrySnapshot = (dataDir, { force = false } = {}) => {
  if (!dataDir || (!dirty && !force)) return false;
  try {
    const snap = {
      v: 2, startedAt, totalErrorEvents, totalOfflineEvents, totalBeacons,
      navSamples: navSamples.slice(-180), apiSamples: apiSamples.slice(-260),
      routeSamples: routeSamples.slice(-180), longTaskSamples: longTaskSamples.slice(-120),
      errors: [...errorBuckets.values()].slice(-80),
      offlineByUser: Object.fromEntries([...offlineByUser.entries()].slice(-100))
    };
    getDb(dataDir).prepare(`
      INSERT INTO kv_store (key, value_json) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
    `).run(SNAPSHOT_KV_KEY, JSON.stringify(snap));
    dirty = false;
    return true;
  } catch { return false; }
};

export const hydrateClientTelemetry = (dataDir) => {
  if (!dataDir) return false;
  try {
    const row = getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = ?").get(SNAPSHOT_KV_KEY);
    if (!row?.value_json) return false;
    const snap = JSON.parse(row.value_json);
    if (!snap || typeof snap !== "object") return false;
    navSamples.splice(0, navSamples.length, ...(Array.isArray(snap.navSamples) ? snap.navSamples.slice(-MAX_NAV_SAMPLES) : []));
    apiSamples.splice(0, apiSamples.length, ...(Array.isArray(snap.apiSamples) ? snap.apiSamples.slice(-MAX_API_SAMPLES) : []));
    routeSamples.splice(0, routeSamples.length, ...(Array.isArray(snap.routeSamples) ? snap.routeSamples.slice(-MAX_ROUTE_SAMPLES) : []));
    longTaskSamples.splice(0, longTaskSamples.length, ...(Array.isArray(snap.longTaskSamples) ? snap.longTaskSamples.slice(-MAX_LONGTASK_SAMPLES) : []));
    errorBuckets.clear();
    for (const e of (Array.isArray(snap.errors) ? snap.errors.slice(-MAX_ERROR_BUCKETS) : [])) {
      if (e?.key && e?.message) errorBuckets.set(e.key, e);
    }
    offlineByUser.clear();
    if (snap.offlineByUser && typeof snap.offlineByUser === "object") {
      for (const [k, v] of Object.entries(snap.offlineByUser)) offlineByUser.set(k, Number(v || 0));
    }
    totalErrorEvents = Math.max(0, Number(snap.totalErrorEvents || 0));
    totalOfflineEvents = Math.max(0, Number(snap.totalOfflineEvents || 0));
    totalBeacons = Math.max(0, Number(snap.totalBeacons || 0));
    if (snap.startedAt) startedAt = String(snap.startedAt);
    lastUpdatedAt = shanghaiNowIso();
    dirty = false;
    return true;
  } catch { return false; }
};

export const startClientTelemetryPersistence = (dataDir, intervalMs = 5 * 60 * 1000) => {
  hydrateClientTelemetry(dataDir);
  const timer = setInterval(() => persistClientTelemetrySnapshot(dataDir), Math.max(30_000, intervalMs));
  timer.unref?.();
  return () => { clearInterval(timer); persistClientTelemetrySnapshot(dataDir, { force: true }); };
};

export const clearClientTelemetry = (dataDir = "") => {
  navSamples.length = 0;
  apiSamples.length = 0;
  routeSamples.length = 0;
  longTaskSamples.length = 0;
  errorBuckets.clear();
  offlineByUser.clear();
  totalErrorEvents = 0;
  totalOfflineEvents = 0;
  totalBeacons = 0;
  startedAt = shanghaiNowIso();
  lastUpdatedAt = startedAt;
  dirty = false;
  if (dataDir) {
    try { getDb(dataDir).prepare("DELETE FROM kv_store WHERE key = ?").run(SNAPSHOT_KV_KEY); } catch {}
  }
};
