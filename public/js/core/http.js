/**
 * 全站底层 HTTP 请求、SWR 分级内存缓存、顶栏加载条与轻量反馈原语。
 */
import { getClientMetaHeaderValue } from "./client-telemetry.js";
import { recordApiTimingSample } from "./client-rum.js";
import { sessionGet, sessionSet } from "./storage.js";
import { animateOutAndRemove } from "../ui/motion.js";

export const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

export const showToast = (msg, kind = "") => {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${kind}`.trim();
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => animateOutAndRemove(el, { leavingClass: "toast-out", timeoutMs: 180 }), 2400);
};

const getCacheRules = [
  [/^\/api\/banks\/[^/]+\/questions$/, 45000, 600000],
  [/^\/api\/banks$/, 30000, 300000],
  [/^\/api\/subjects$/, 60000, 300000],
  [/^\/api\/orgs$/, 60000, 300000],
  [/^\/api\/exams$/, 30000, 300000],
  [/^\/api\/stats(\?.*)?$/, 20000, 180000],
  [/^\/api\/stats\/detail$/, 20000, 180000],
  [/^\/api\/ranking(\?.*)?$/, 20000, 180000],
  [/^\/api\/user\/learning-items$/, 20000, 180000],
  [/^\/api\/user\/submissions$/, 30000, 300000],
  [/^\/api\/site\/info$/, 20000, 180000],
  [/^\/api\/site\/changelog$/, 60000, 300000],
  [/^\/api\/docs\/tree(\?.*)?$/, 60000, 300000],
  [/^\/api\/docs\/page(\?.*)?$/, 60000, 300000],
  [/^\/api\/admin\/(users|registration|backups|system\/status|db\/stats|routes)$/, 20000, 180000],
  [/^\/api\/admin\/audit-logs(\?.*)?$/, 20000, 180000],
  [/^\/api\/admin\/login-logs(\?.*)?$/, 15000, 120000],
  [/^\/api\/admin\/security\/posture$/, 15000, 120000]
];
const apiGetCache = new Map();
const inflightGets = new Map();
const AUTH_WRITE_PATH = /^(?:\/api\/(?:auth|user)\/(?:login|logout|register|password)|\/api\/setup|\/api\/admin\/security\/kick-all)$/;
const AUTH_SCOPE_KEY = "as_qb_api_session_identity";
const authChannel = typeof window !== "undefined" && typeof window.BroadcastChannel === "function"
  ? new window.BroadcastChannel("quizsprint-auth-session") : null;
let sessionController = new AbortController();
let sessionIdentity = "";
let cacheEpoch = 0;
let fgLoadingCount = 0;
let loadShowTimer = null;
let loadDoneTimer = null;

const createAbortError = () => {
  try {
    if (typeof DOMException === "function") return new DOMException("The operation was aborted.", "AbortError");
  } catch {}
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
};

/** 兼容旧版移动端/平板浏览器（缺少 AbortSignal.prototype.throwIfAborted）的中止校验 */
export const throwIfAborted = (signal) => {
  if (!signal?.aborted) return;
  if (typeof signal.throwIfAborted === "function") {
    signal.throwIfAborted();
    return;
  }
  throw signal.reason !== undefined ? signal.reason : createAbortError();
};

const cloneJsonData = (val) => {
  try { return typeof structuredClone === "function" ? structuredClone(val) : JSON.parse(JSON.stringify(val)); }
  catch { return val; }
};

const matchCacheRule = (url) => getCacheRules.find(([re]) => re.test(url)) || null;

export const clearApiCache = (prefix = "") => {
  cacheEpoch += 1;
  for (const entries of [apiGetCache, inflightGets]) {
    if (!prefix) entries.clear();
    else for (const key of entries.keys()) {
      if (key.startsWith(prefix)) entries.delete(key);
    }
  }
};

/** 预热指定只读 GET 接口的 SWR 内存缓存（由首屏聚合接口 /api/bootstrap 注入，避免重复拉取） */
export const primeApiCache = (url, data, bankPassword = "") => {
  if (!matchCacheRule(url) || data === undefined) return;
  const cacheKey = `${url}\0${bankPassword || ""}`;
  apiGetCache.set(cacheKey, { data: cloneJsonData(data), ts: Date.now() });
};

/** 同步读取未过新鲜期的 SWR 内存缓存（用于首屏零 CLS 同步初始化，不阻断过期后后台刷新） */
export const peekApiCache = (url, bankPassword = "") => {
  const rule = matchCacheRule(url);
  if (!rule) return null;
  const entry = apiGetCache.get(`${url}\0${bankPassword || ""}`);
  if (!entry || Date.now() - entry.ts > rule[1]) return null;
  return cloneJsonData(entry.data);
};

const resetApiSession = (invalidateCredentials = true) => {
  sessionController.abort();
  sessionController = new AbortController();
  clearApiCache();
  if (invalidateCredentials && typeof window !== "undefined") window.dispatchEvent(new Event("qs-api-credentials-changed"));
};

authChannel?.addEventListener("message", (event) => {
  if (event.data !== "credentials-changed") return;
  sessionIdentity = "";
  resetApiSession();
  window.dispatchEvent(new Event("qs-auth-session-changed"));
});

export const setApiSessionIdentity = (identity) => {
  if (identity === sessionIdentity) return false;
  sessionIdentity = identity;
  resetApiSession(sessionGet(AUTH_SCOPE_KEY) !== identity);
  sessionSet(AUTH_SCOPE_KEY, identity);
  return true;
};

export const getApiSessionSignal = () => sessionController.signal;

const invalidateCacheOnWrite = (url) => {
  const pathOnly = String(url || "").split("?")[0];
  if (AUTH_WRITE_PATH.test(pathOnly)) {
    resetApiSession();
    authChannel?.postMessage("credentials-changed");
    return;
  }
  if (pathOnly.startsWith("/api/ai/")) return;
  if (pathOnly === "/api/user/progress" || pathOnly === "/api/user/study-time") {
    clearApiCache("/api/stats");
    clearApiCache("/api/ranking");
    clearApiCache("/api/user/learning-items");
    return;
  }
  clearApiCache();
};

const syncLoadBar = (delta) => {
  const bar = typeof document !== "undefined" ? document.getElementById("top-load-bar") : null;
  fgLoadingCount = Math.max(0, fgLoadingCount + delta);
  if (!bar) return;
  if (fgLoadingCount > 0) {
    clearTimeout(loadDoneTimer);
    if (!bar.classList.contains("is-loading") && !loadShowTimer) {
      loadShowTimer = setTimeout(() => {
        loadShowTimer = null;
        if (fgLoadingCount > 0) { bar.classList.remove("is-done"); bar.classList.add("is-loading"); }
      }, 90);
    }
    return;
  }
  clearTimeout(loadShowTimer);
  loadShowTimer = null;
  if (bar.classList.contains("is-loading")) {
    bar.classList.remove("is-loading");
    bar.classList.add("is-done");
    loadDoneTimer = setTimeout(() => bar.classList.remove("is-done"), 260);
  }
};

const rawFetchJson = async (url, fetchOpts, silent) => {
  if (!silent) syncLoadBar(1);
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  try {
    const body = fetchOpts.body && typeof fetchOpts.body === "object"
      && !(fetchOpts.body instanceof FormData) && !(fetchOpts.body instanceof Blob)
      && !(fetchOpts.body instanceof URLSearchParams) && !(fetchOpts.body instanceof ArrayBuffer)
      ? JSON.stringify(fetchOpts.body)
      : fetchOpts.body;
    const clientMeta = getClientMetaHeaderValue();
    const headers = new Headers(fetchOpts.headers);
    if (!headers.has("Content-Type") && !(body instanceof FormData) && !(body instanceof Blob) && !(body instanceof URLSearchParams)) {
      headers.set("Content-Type", "application/json");
    }
    if (clientMeta && !headers.has("X-Client-Meta")) headers.set("X-Client-Meta", clientMeta);
    let res;
    try {
      res = await fetch(url, {
        credentials: "same-origin",
        ...fetchOpts,
        headers,
        ...(body !== undefined ? { body } : {})
      });
    } catch (fetchErr) {
      if (fetchErr?.name !== "AbortError") {
        const failMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt;
        recordApiTimingSample({ url, status: 0, ms: failMs });
      }
      throw fetchErr;
    }
    const elapsedMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt;
    recordApiTimingSample({ url, status: res.status, ms: elapsedMs });
    const data = await res.json().catch(() => ({}));
    throwIfAborted(fetchOpts.signal);
    if (!res.ok) {
      const err = new Error(data.msg || `请求失败 (${res.status})`);
      err.status = res.status;
      err.data = data;
      if (typeof window !== "undefined" && (res.status === 502 || res.status === 503 || res.status === 504)) {
        if (!silent || data.maintenance) {
          window.dispatchEvent(new CustomEvent("qs:service-unavailable", { detail: { status: res.status, data, url } }));
        }
      }
      throw err;
    }
    return data;
  } finally {
    if (!silent) syncLoadBar(-1);
  }
};

const startCachedGet = (url, cacheKey, fetchOpts, silent) => {
  const pending = rawFetchJson(url, fetchOpts, silent).then((data) => {
    if (inflightGets.get(cacheKey) === pending) apiGetCache.set(cacheKey, { data, ts: Date.now() });
    return data;
  }).finally(() => {
    if (inflightGets.get(cacheKey) === pending) inflightGets.delete(cacheKey);
  });
  inflightGets.set(cacheKey, pending);
  return pending;
};

const raceWithAbort = (promise, signal) => {
  if (!signal) return promise;
  if (signal.aborted) {
    try { throwIfAborted(signal); } catch (err) { return Promise.reject(err); }
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      try { throwIfAborted(signal); } catch (err) { reject(err); }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => { signal.removeEventListener("abort", onAbort); resolve(val); },
      (err) => { signal.removeEventListener("abort", onAbort); reject(err); }
    );
  });
};

export const apiRequest = async (url, options = {}) => {
  const { fresh = false, silent = false, ...fetchOpts } = options;
  const method = String(fetchOpts.method || "GET").toUpperCase();
  const callerSignal = fetchOpts.signal;
  throwIfAborted(callerSignal);
  const headers = new Headers(fetchOpts.headers);
  const rule = method === "GET" && !headers.has("authorization") && !headers.has("x-api-key")
    && (!fetchOpts.credentials || fetchOpts.credentials === "same-origin") ? matchCacheRule(url) : null;
  const cacheKey = rule ? `${url}\0${headers.get("x-bank-password") || ""}` : "";
  const sessionSignal = sessionController.signal;

  if (rule) {
    const sharedOpts = { ...fetchOpts, signal: sessionSignal };
    if (!fresh) {
      const entry = apiGetCache.get(cacheKey);
      if (entry) {
        const age = Date.now() - entry.ts;
        if (age <= rule[1]) return cloneJsonData(entry.data);
        if (age <= rule[2]) {
          if (!inflightGets.has(cacheKey)) {
            void startCachedGet(url, cacheKey, sharedOpts, true).catch(() => {});
          }
          return cloneJsonData(entry.data);
        }
      }
    }
    const existing = inflightGets.get(cacheKey);
    if (existing || !callerSignal) {
      const pending = existing || startCachedGet(url, cacheKey, sharedOpts, silent);
      const data = await raceWithAbort(pending, callerSignal);
      throwIfAborted(callerSignal);
      throwIfAborted(sessionSignal);
      return cloneJsonData(data);
    }
    // 携带视图 signal 且无共享在途请求时，绑定组合 signal 以支持真实网络取消，成功返回且缓存未失效时仍回填 SWR 缓存
    const reqEpoch = cacheEpoch;
    const combinedSignal = typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function"
      ? AbortSignal.any([callerSignal, sessionSignal]) : callerSignal;
    const data = await rawFetchJson(url, { ...fetchOpts, signal: combinedSignal }, silent);
    throwIfAborted(callerSignal);
    throwIfAborted(sessionSignal);
    if (reqEpoch === cacheEpoch) apiGetCache.set(cacheKey, { data, ts: Date.now() });
    return cloneJsonData(data);
  }

  if (method === "GET") {
    fetchOpts.signal = callerSignal && typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function"
      ? AbortSignal.any([callerSignal, sessionSignal]) : (callerSignal || sessionSignal);
  }

  const out = await rawFetchJson(url, fetchOpts, silent);
  if (method === "GET") throwIfAborted(sessionSignal);
  else invalidateCacheOnWrite(url);
  return out;
};
