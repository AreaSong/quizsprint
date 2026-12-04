/** 前端非侵入式终端画像采集（Client Hints + 常规环境特征）与防外泄动态水印 */
import { storageGet, storageSet } from "./core/storage.js";
import { shanghaiToday } from "./shanghai-time.js";

const DEV_ID_KEY = "qs_client_device_id";
let cachedMeta = null;
let cachedHeader = "";
let wmObserver = null;
let wmCurrentKey = "";

const getOrCreateDeviceId = () => {
  try {
    const existing = storageGet(DEV_ID_KEY);
    if (existing && /^DEV-[A-Z0-9]{6,10}$/.test(existing)) return existing;
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase().slice(0, 6);
    const id = `DEV-${hex}`;
    storageSet(DEV_ID_KEY, id);
    return id;
  } catch {
    return "";
  }
};

const readGpuRenderer = () => {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (!gl) return "";
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    if (!dbg) return "";
    return String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "")
      .replace(/^ANGLE\s*\(([^)]+)\)$/i, "$1")
      .slice(0, 72);
  } catch {
    return "";
  }
};

const encodeMetaHeader = (meta) => {
  try {
    const json = JSON.stringify(meta);
    const bytes = new TextEncoder().encode(json);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  } catch {
    return "";
  }
};

const buildBaseMeta = () => {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } })();
  return {
    deviceId: getOrCreateDeviceId(),
    platform: navigator.userAgentData?.platform || "",
    platformVersion: "",
    model: "",
    arch: "",
    mobile: typeof navigator.userAgentData?.mobile === "boolean" ? navigator.userAgentData.mobile : null,
    browserFull: "",
    screen: `${window.screen?.width || 0}x${window.screen?.height || 0}`,
    dpr: Math.round((window.devicePixelRatio || 1) * 10) / 10,
    cores: Number(navigator.hardwareConcurrency || 0),
    memory: Number(navigator.deviceMemory || 0),
    touchPoints: Number(navigator.maxTouchPoints || 0),
    gpu: readGpuRenderer(),
    netType: String(conn?.type && conn.type !== "unknown" ? conn.type : (conn?.effectiveType || "")),
    timezone: tz,
    lang: String(navigator.language || "")
  };
};

export const initClientTelemetry = () => {
  if (typeof window === "undefined" || cachedMeta) return;
  cachedMeta = buildBaseMeta();
  cachedHeader = encodeMetaHeader(cachedMeta);
  if (typeof navigator.userAgentData?.getHighEntropyValues === "function") {
    navigator.userAgentData.getHighEntropyValues([
      "platform", "platformVersion", "model", "architecture", "fullVersionList", "mobile"
    ]).then((hi) => {
      if (!hi || !cachedMeta) return;
      cachedMeta.platform = hi.platform || cachedMeta.platform;
      cachedMeta.platformVersion = hi.platformVersion || "";
      cachedMeta.model = hi.model || "";
      cachedMeta.arch = hi.architecture || "";
      if (typeof hi.mobile === "boolean") cachedMeta.mobile = hi.mobile;
      const brands = Array.isArray(hi.fullVersionList) ? hi.fullVersionList : [];
      const real = brands.find((b) => b?.brand && !/Not.?A.?Brand|Chromium/i.test(b.brand)) || brands[0];
      if (real?.brand) cachedMeta.browserFull = `${real.brand} ${String(real.version || "").split(".")[0]}`.trim();
      cachedHeader = encodeMetaHeader(cachedMeta);
    }).catch(() => {});
  }
};

export const getClientMetaHeaderValue = () => {
  if (typeof window === "undefined") return "";
  if (!cachedMeta) initClientTelemetry();
  return cachedHeader;
};

const removeWatermark = () => {
  wmCurrentKey = "";
  if (wmObserver) { wmObserver.disconnect(); wmObserver = null; }
  document.getElementById("qs-watermark-layer")?.remove();
};

const buildWatermarkSvgUrl = (line1, line2) => {
  const esc = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="190"><g transform="rotate(-24 160 95)" fill="currentColor" font-family="system-ui,-apple-system,sans-serif" text-anchor="middle"><text x="160" y="88" font-size="13" font-weight="600" fill="#64748b">${esc(line1)}</text><text x="160" y="108" font-size="11" fill="#64748b">${esc(line2)}</text></g></svg>`;
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
};

const mountWatermarkNode = (bgUrl) => {
  let el = document.getElementById("qs-watermark-layer");
  if (!el) {
    el = document.createElement("div");
    el.id = "qs-watermark-layer";
    el.className = "qs-watermark-layer";
    el.setAttribute("aria-hidden", "true");
    document.body.appendChild(el);
  }
  el.style.backgroundImage = bgUrl;
};

/** 按后台水印配置与当前路由动态渲染防截屏/防外泄水印（含节点防删守护） */
export const syncSecurityWatermark = ({ siteInfo, user, route = "", forceExamWatermark = false } = {}) => {
  if (typeof document === "undefined") return;
  const pub = siteInfo?.securityPublic || {};
  const wm = pub.watermark || {};
  const sceneKey = route === "exams" ? "exam" : route;
  const active = Boolean(forceExamWatermark || (wm.enabled && Array.isArray(wm.scenes) && wm.scenes.includes(sceneKey)));
  if (!active) { removeWatermark(); return; }

  const who = user ? `${user.nickname || user.username} (${user.username})` : "未登录访客";
  const ip = pub.clientIp || "";
  const nowStr = shanghaiToday();
  const line1 = `${who}${wm.customText ? ` · ${wm.customText}` : ""}`;
  const line2 = `${ip || "QuizSprint"} · ${getOrCreateDeviceId() || ""} · ${nowStr}`;
  const key = `${line1}|${line2}`;
  if (wmCurrentKey === key && document.getElementById("qs-watermark-layer")) return;
  wmCurrentKey = key;
  const bgUrl = buildWatermarkSvgUrl(line1, line2);
  mountWatermarkNode(bgUrl);

  if (wmObserver) wmObserver.disconnect();
  wmObserver = new MutationObserver(() => {
    if (wmCurrentKey && !document.getElementById("qs-watermark-layer")) {
      mountWatermarkNode(bgUrl);
    }
  });
  wmObserver.observe(document.body, { childList: true });
};
