/** 前端非侵入式终端画像采集（Client Hints + 标准零弹窗硬件特征）与防外泄动态水印 */
import { sessionGet, sessionSet, storageGet, storageSet } from "./storage.js";
import { shanghaiToday } from "./shanghai-time.js";

let blindWmBuilder = null;
let blindWmPromise = null;
const loadBlindWatermark = () => {
  if (blindWmBuilder) return Promise.resolve(blindWmBuilder);
  if (!blindWmPromise) {
    blindWmPromise = import("./blind-watermark.js")
      .then((m) => {
        blindWmBuilder = m.buildBlindWatermarkTileDataUrl;
        return blindWmBuilder;
      })
      .catch((err) => { blindWmPromise = null; throw err; });
  }
  return blindWmPromise;
};
import {
  collectSyncHardwareSnapshot,
  probeAudioInfoOnGesture,
  probeBatterySummary,
  probeHeavySyncFeatures,
  probeHighEntropyUaCh,
  probeMediaCodecs,
  probeRefreshRate,
  probeStorageQuota,
  probeVoiceFamily,
  probeWebGpuInfo
} from "./client-hardware.js";

const DEV_ID_KEY = "qs_client_device_id";
const HW_SESSION_CACHE_KEY = "qs_client_hw_cache_v2";
const HW_CACHE_TTL_MS = 30 * 60 * 1000;
let cachedMeta = null;
let cachedHeader = "";
let wmObserver = null;
let wmStyleTimer = null;
let wmCurrentKey = "";

const loadCachedStaticHw = () => {
  try {
    const raw = sessionGet(HW_SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.data || (Date.now() - Number(parsed.ts || 0)) > HW_CACHE_TTL_MS) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
};

const saveCachedStaticHw = (meta) => {
  if (!meta) return;
  try {
    const keys = [
      "metaVer", "platform", "platformVersion", "model", "arch", "bitness", "wow64", "formFactors", "mobile", "browserFull",
      "gpu", "gpuAlt", "gpuVendor", "gpuMaxTex", "gpuMaxRb", "gpuMaxVp", "gpuTexUnits", "gpuGlsl", "webgl2",
      "webgpu", "refreshHz", "audioChannels", "audioSampleRate", "codecs", "battery",
      "storageQuotaGb", "incognitoHint", "osFonts", "voiceFamily"
    ];
    const data = {};
    for (const k of keys) if (meta[k] !== undefined) data[k] = meta[k];
    sessionSet(HW_SESSION_CACHE_KEY, JSON.stringify({ ts: Date.now(), data }));
  } catch {}
};

const scheduleIdle = (fn) => {
  if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(() => fn(), { timeout: 1200 });
    return;
  }
  setTimeout(fn, 450);
};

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

const refreshHeader = () => {
  if (!cachedMeta) return;
  cachedHeader = encodeMetaHeader(cachedMeta);
};

export const initClientTelemetry = () => {
  if (typeof window === "undefined" || cachedMeta) return;
  const light = collectSyncHardwareSnapshot({ includeHeavy: false });
  const warm = loadCachedStaticHw();
  cachedMeta = { deviceId: getOrCreateDeviceId(), ...light, ...(warm || {}) };
  refreshHeader();

  // 会话缓存命中时（F5 刷新），无需重新拉起 WebGL/WebGPU/字体/解码器，零阻塞直接完成
  if (warm) {
    if (!cachedMeta.audioChannels && !cachedMeta.audioSampleRate) {
      probeAudioInfoOnGesture().then((audio) => {
        if (!audio || !cachedMeta) return;
        if (audio.audioChannels || audio.audioSampleRate) {
          cachedMeta.audioChannels = audio.audioChannels;
          cachedMeta.audioSampleRate = audio.audioSampleRate;
          refreshHeader();
          saveCachedStaticHw(cachedMeta);
          window.dispatchEvent(new Event("qs-telemetry-ready"));
        }
      }).catch(() => {});
    }
    return;
  }

  // 首次进站：等首屏渲染空闲后再执行重型 GPU/字体/异步探针，并缓存至 sessionStorage
  scheduleIdle(() => {
    if (!cachedMeta) return;
    Object.assign(cachedMeta, probeHeavySyncFeatures());
    refreshHeader();
    const tasks = [
      probeHighEntropyUaCh().then((hi) => {
        if (!hi || !cachedMeta) return;
        if (hi.platform) cachedMeta.platform = hi.platform;
        if (hi.platformVersion) cachedMeta.platformVersion = hi.platformVersion;
        if (hi.model) cachedMeta.model = hi.model;
        if (hi.arch) cachedMeta.arch = hi.arch;
        if (hi.bitness) cachedMeta.bitness = hi.bitness;
        if (typeof hi.wow64 === "boolean") cachedMeta.wow64 = hi.wow64;
        if (hi.formFactors?.length) cachedMeta.formFactors = hi.formFactors;
        if (typeof hi.mobile === "boolean") cachedMeta.mobile = hi.mobile;
        if (hi.browserFull) cachedMeta.browserFull = hi.browserFull;
        refreshHeader();
      }),
      probeRefreshRate().then((hz) => {
        if (hz > 0 && cachedMeta) { cachedMeta.refreshHz = hz; refreshHeader(); }
      }),
      probeWebGpuInfo().then((info) => {
        if (info && cachedMeta) { cachedMeta.webgpu = info; refreshHeader(); }
      }),
      probeBatterySummary().then((bat) => {
        if (bat && cachedMeta) { cachedMeta.battery = bat; refreshHeader(); }
      }),
      probeMediaCodecs().then((codecs) => {
        if (codecs?.length && cachedMeta) { cachedMeta.codecs = codecs; refreshHeader(); }
      }),
      probeStorageQuota().then((st) => {
        if (st && cachedMeta) {
          cachedMeta.storageQuotaGb = st.storageQuotaGb;
          cachedMeta.incognitoHint = st.incognitoHint;
          refreshHeader();
        }
      }),
      probeVoiceFamily().then((vf) => {
        if (vf && cachedMeta) { cachedMeta.voiceFamily = vf; refreshHeader(); }
      })
    ];
    Promise.allSettled(tasks).then(() => {
      saveCachedStaticHw(cachedMeta);
      window.dispatchEvent(new Event("qs-telemetry-ready"));
    });
  });

  probeAudioInfoOnGesture().then((audio) => {
    if (!audio || !cachedMeta) return;
    if (audio.audioChannels || audio.audioSampleRate) {
      cachedMeta.audioChannels = audio.audioChannels;
      cachedMeta.audioSampleRate = audio.audioSampleRate;
      refreshHeader();
      saveCachedStaticHw(cachedMeta);
      window.dispatchEvent(new Event("qs-telemetry-ready"));
    }
  }).catch(() => {});
};

export const getClientMetaHeaderValue = () => {
  if (typeof window === "undefined") return "";
  if (!cachedMeta) initClientTelemetry();
  return cachedHeader;
};

const removeWatermark = () => {
  wmCurrentKey = "";
  if (wmObserver) { wmObserver.disconnect(); wmObserver = null; }
  if (wmStyleTimer) { clearInterval(wmStyleTimer); wmStyleTimer = null; }
  document.getElementById("qs-watermark-layer")?.remove();
  document.getElementById("qs-blind-watermark-layer")?.remove();
};

const escSvg = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const buildWatermarkSvgUrl = (line1, line2, { fill = "#64748b", width = 320, height = 190, fontSize = 13, bold = false } = {}) => {
  const w2 = Math.round(width / 2);
  const h2 = Math.round(height / 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g transform="rotate(-24 ${w2} ${h2})" font-family="system-ui,-apple-system,sans-serif" text-anchor="middle"><text x="${w2}" y="${h2 - 6}" font-size="${fontSize}" font-weight="${bold ? 700 : 600}" fill="${fill}">${escSvg(line1)}</text><text x="${w2}" y="${h2 + 14}" font-size="${fontSize - 2}" font-weight="${bold ? 600 : 400}" fill="${fill}">${escSvg(line2)}</text></g></svg>`;
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
};

const ensureLayer = (id, className, bgUrl) => {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("div");
    el.id = id;
    el.setAttribute("aria-hidden", "true");
    document.body.appendChild(el);
  }
  el.className = className;
  el.hidden = false;
  el.removeAttribute("style");
  el.style.backgroundImage = bgUrl;
  return el;
};

const deriveFallbackTraceHex = (seed) => {
  let h1 = 0x811c9dc5;
  let h2 = 0x12345678;
  const str = String(seed || "quizsprint");
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x27d4eb2d);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(4, "0").slice(0, 4)}`.slice(0, 12);
};

const ADMIN_WM_ROUTES = {
  manage: "管理后台 · 试题管理",
  import: "管理后台 · 批量导题",
  users: "管理后台 · 组织与学员",
  security: "管理后台 · 安全中心",
  system: "管理后台 · 系统与维护"
};
let adminWmSeq = 0;
let lastAdminWmCache = { key: "", traceId: "", createdAt: "" };

/** 按后台配置与考场安全要求渲染双层防外泄水印（明示斜排水印 + 48px微格数字隐写暗水印，含防删防篡改守护） */
export const syncSecurityWatermark = ({
  siteInfo, user, route = "", forceExamWatermark = false, blindExamWatermark = false, examTag = "",
  watermarkTraceId = "", watermarkCreatedAt = ""
} = {}) => {
  if (typeof document === "undefined") return;
  const pub = siteInfo?.securityPublic || {};
  const wm = pub.watermark || {};
  const sceneKey = route === "exams" ? "exam" : (ADMIN_WM_ROUTES[route] ? "admin" : route);
  const showVisible = Boolean(forceExamWatermark || (wm.enabled && Array.isArray(wm.scenes) && wm.scenes.includes(sceneKey)));
  const showBlind = Boolean(blindExamWatermark);
  if (!showVisible && !showBlind) { removeWatermark(); return; }

  const who = user ? `${user.nickname || user.username} (${user.username})` : "未登录访客";
  const ip = pub.clientIp || "";
  const nowStr = shanghaiToday();
  const custom = wm.customText || (forceExamWatermark ? "严禁截屏 · 严禁外泄" : "");
  const line1 = `${who}${custom ? ` · ${custom}` : ""}`;
  const line2 = [examTag, ip || "QuizSprint", getOrCreateDeviceId(), nowStr].filter(Boolean).join(" · ");
  const traceHex = watermarkTraceId || deriveFallbackTraceHex(`${user?.id || who}|${getOrCreateDeviceId()}|${examTag}`);
  const traceTs = watermarkCreatedAt ? (Date.parse(watermarkCreatedAt) || Date.now()) : Date.now();
  const scheme = document.documentElement.dataset.colorScheme === "dark" ? "dark" : "light";
  const key = `${showVisible ? 1 : 0}|${showBlind ? 1 : 0}|${scheme}|${line1}|${line2}|${traceHex}`;
  const visOk = !showVisible || Boolean(document.getElementById("qs-watermark-layer"));
  const blindOk = !showBlind || Boolean(document.getElementById("qs-blind-watermark-layer"));
  if (wmCurrentKey === key && visOk && blindOk) return;
  wmCurrentKey = key;

  let curScheme = scheme;
  const visUrl = showVisible ? buildWatermarkSvgUrl(line1, line2, { fill: "#64748b", width: 340, height: 196, fontSize: 13 }) : "";
  let blindUrl = showBlind && blindWmBuilder ? blindWmBuilder(traceHex, traceTs, { scheme: curScheme }) : "";

  const applyLayers = () => {
    if (showVisible) ensureLayer("qs-watermark-layer", "qs-watermark-layer", visUrl);
    else document.getElementById("qs-watermark-layer")?.remove();
    if (showBlind && blindUrl) ensureLayer("qs-blind-watermark-layer", "qs-blind-watermark-layer", blindUrl);
    else document.getElementById("qs-blind-watermark-layer")?.remove();
  };

  if (showBlind && !blindWmBuilder) {
    void loadBlindWatermark().then((builder) => {
      if (wmCurrentKey !== key || !builder) return;
      blindUrl = builder(traceHex, traceTs, { scheme: curScheme });
      applyLayers();
      attachAttrWatch();
    }).catch(() => {});
  }

  if (wmObserver) wmObserver.disconnect();
  if (wmStyleTimer) { clearInterval(wmStyleTimer); wmStyleTimer = null; }
  applyLayers();
  const isCssTampered = (el) => {
    if (!el || !el.isConnected) return true;
    const cs = window.getComputedStyle?.(el);
    if (!cs) return false;
    const rect = el.getBoundingClientRect();
    return cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.01 || rect.width < 10 || rect.height < 10;
  };
  const repairLayer = (id, className, bgUrl, opacityVal) => {
    const el = ensureLayer(id, className, bgUrl);
    el.style.setProperty("display", "block", "important");
    el.style.setProperty("visibility", "visible", "important");
    el.style.setProperty("opacity", String(opacityVal), "important");
    el.style.setProperty("background-image", bgUrl, "important");
  };
  wmStyleTimer = setInterval(() => {
    if (!wmCurrentKey) return;
    let fixed = false;
    if (showVisible && isCssTampered(document.getElementById("qs-watermark-layer"))) {
      repairLayer("qs-watermark-layer", "qs-watermark-layer", visUrl, "0.11");
      fixed = true;
    }
    if (showBlind && blindUrl && isCssTampered(document.getElementById("qs-blind-watermark-layer"))) {
      repairLayer("qs-blind-watermark-layer", "qs-blind-watermark-layer", blindUrl, "1");
      fixed = true;
    }
    if (fixed) attachAttrWatch();
  }, 5000);
  let guarding = false;
  wmObserver = new MutationObserver(() => {
    if (guarding || !wmCurrentKey) return;
    guarding = true;
    try {
      const nextScheme = document.documentElement.dataset.colorScheme === "dark" ? "dark" : "light";
      const schemeChanged = showBlind && nextScheme !== curScheme;
      if (schemeChanged && blindWmBuilder) {
        curScheme = nextScheme;
        blindUrl = blindWmBuilder(traceHex, traceTs, { scheme: curScheme });
      }
      const visEl = document.getElementById("qs-watermark-layer");
      const blindEl = document.getElementById("qs-blind-watermark-layer");
      const needFix = schemeChanged
        || (showVisible && (!visEl || visEl.hidden || visEl.className !== "qs-watermark-layer" || !visEl.style.backgroundImage))
        || (showBlind && Boolean(blindUrl) && (!blindEl || blindEl.hidden || blindEl.className !== "qs-blind-watermark-layer" || !blindEl.style.backgroundImage));
      if (needFix) {
        applyLayers();
        attachAttrWatch();
      }
    } finally {
      guarding = false;
    }
  });
  const attachAttrWatch = () => {
    const opts = { attributes: true, attributeFilter: ["style", "class", "hidden"] };
    const v = document.getElementById("qs-watermark-layer");
    const b = document.getElementById("qs-blind-watermark-layer");
    if (v) wmObserver?.observe(v, opts);
    if (b) wmObserver?.observe(b, opts);
  };
  wmObserver.observe(document.body, { childList: true });
  if (showBlind) wmObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-color-scheme"] });
  attachAttrWatch();
};

/** 路由级水印同步：进入管理后台页面时强制启用与正式考场同级的隐形数字暗水印，并签发服务端精准溯源档案 */
export const syncRouteSecurityWatermark = ({ siteInfo, user, route = "", canAccessAdmin = false, issueAdminTrace = null } = {}) => {
  const seq = ++adminWmSeq;
  const pageLabel = ADMIN_WM_ROUTES[route];
  if (!canAccessAdmin || !pageLabel) {
    syncSecurityWatermark({ siteInfo, user, route });
    return;
  }
  const cacheKey = `${user?.id || "admin"}|${route}`;
  if (lastAdminWmCache.key === cacheKey && lastAdminWmCache.traceId) {
    syncSecurityWatermark({
      siteInfo, user, route, blindExamWatermark: true, examTag: pageLabel,
      watermarkTraceId: lastAdminWmCache.traceId, watermarkCreatedAt: lastAdminWmCache.createdAt
    });
    return;
  }
  syncSecurityWatermark({ siteInfo, user, route, blindExamWatermark: true, examTag: pageLabel });
  if (typeof issueAdminTrace !== "function") return;
  Promise.resolve(issueAdminTrace({ route, pageLabel })).then((res) => {
    if (seq !== adminWmSeq || !res?.traceId) return;
    lastAdminWmCache = { key: cacheKey, traceId: res.traceId, createdAt: res.createdAt || "" };
    syncSecurityWatermark({
      siteInfo, user, route, blindExamWatermark: true, examTag: pageLabel,
      watermarkTraceId: res.traceId, watermarkCreatedAt: res.createdAt || ""
    });
  }).catch(() => {});
};
