import crypto from "node:crypto";
import { getBoundDeviceIdFromRequest } from "./auth.mjs";
import { computeHardwareHashes, detectHardwareAnomalies } from "./device-intel.mjs";

const unquote = (v = "") => String(v || "").trim().replace(/^"|"$/g, "");

const safeJsonParse = (raw) => {
  if (!raw || typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const cleanStrList = (arr, maxItems = 6, maxLen = 24) => (
  Array.isArray(arr)
    ? arr.map((x) => String(x || "").trim().slice(0, maxLen)).filter(Boolean).slice(0, maxItems)
    : []
);

const cleanBattery = (b) => {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const level = Math.max(0, Math.min(100, Math.round(Number(b.level || 0))));
  return { charging: Boolean(b.charging), level, desktopLike: Boolean(b.desktopLike) };
};

/** 从 X-Client-Meta 请求头读取前端主动上报的非侵入式标准设备画像 */
export const parseClientMetaHeader = (req) => {
  const raw = String(req?.headers?.["x-client-meta"] || "").trim();
  if (!raw || raw.length > 6144) return {};
  let jsonStr = raw;
  if (!raw.startsWith("{")) {
    try { jsonStr = Buffer.from(raw, "base64").toString("utf8"); } catch { return {}; }
  }
  const m = safeJsonParse(jsonStr);
  const dprNum = Number(m.dpr || 0);
  const vpScaleNum = Number(m.vpScale || 0);
  const quotaNum = Number(m.storageQuotaGb || 0);
  const tzOff = m.tzOffset;
  return {
    metaVer: Math.min(99, Math.max(0, Math.trunc(Number(m.metaVer || 0)))),
    deviceId: String(m.deviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24),
    platform: String(m.platform || "").slice(0, 32),
    platformVersion: String(m.platformVersion || "").slice(0, 24),
    model: String(m.model || "").slice(0, 48),
    arch: String(m.arch || "").slice(0, 16),
    bitness: String(m.bitness || "").slice(0, 8),
    wow64: typeof m.wow64 === "boolean" ? m.wow64 : null,
    formFactors: cleanStrList(m.formFactors, 4, 20),
    mobile: typeof m.mobile === "boolean" ? m.mobile : null,
    browserFull: String(m.browserFull || "").slice(0, 48),
    screen: String(m.screen || "").slice(0, 24),
    availScreen: String(m.availScreen || "").slice(0, 24),
    viewport: String(m.viewport || "").slice(0, 24),
    outerWindow: String(m.outerWindow || "").slice(0, 24),
    winPos: String(m.winPos || "").replace(/[^0-9,-]/g, "").slice(0, 24),
    vpScale: vpScaleNum > 0 && vpScaleNum <= 10 ? Math.round(vpScaleNum * 1000) / 1000 : 0,
    dpr: dprNum > 0 && dprNum <= 10 ? Math.round(dprNum * 10000) / 10000 : 0,
    colorDepth: Math.min(64, Math.max(0, Math.trunc(Number(m.colorDepth || 0)))),
    isExtended: typeof m.isExtended === "boolean" ? m.isExtended : null,
    orientation: String(m.orientation || "").slice(0, 24),
    refreshHz: Math.min(480, Math.max(0, Math.trunc(Number(m.refreshHz || 0)))),
    colorGamut: String(m.colorGamut || "").slice(0, 12),
    hdr: typeof m.hdr === "boolean" ? m.hdr : null,
    pointer: String(m.pointer || "").slice(0, 12),
    anyPointer: String(m.anyPointer || "").slice(0, 16),
    hover: String(m.hover || "").slice(0, 12),
    anyHover: String(m.anyHover || "").slice(0, 12),
    displayMode: String(m.displayMode || "").slice(0, 16),
    prefersContrast: String(m.prefersContrast || "").slice(0, 12),
    reducedMotion: Boolean(m.reducedMotion),
    colorScheme: String(m.colorScheme || "").slice(0, 12),
    cores: Math.min(256, Math.max(0, Math.trunc(Number(m.cores || 0)))),
    memory: Math.min(512, Math.max(0, Number(m.memory || 0))),
    jsHeapLimitMb: Math.min(65536, Math.max(0, Math.trunc(Number(m.jsHeapLimitMb || 0)))),
    touchPoints: typeof m.touchPoints === "number" ? Math.min(32, Math.max(0, Math.trunc(m.touchPoints))) : null,
    gpu: String(m.gpu || "").slice(0, 280),
    gpuAlt: String(m.gpuAlt || "").slice(0, 240),
    gpuVendor: String(m.gpuVendor || "").slice(0, 64),
    gpuMaxTex: Math.min(65536, Math.max(0, Math.trunc(Number(m.gpuMaxTex || 0)))),
    gpuMaxRb: Math.min(65536, Math.max(0, Math.trunc(Number(m.gpuMaxRb || 0)))),
    gpuMaxVp: String(m.gpuMaxVp || "").slice(0, 24),
    gpuTexUnits: Math.min(1024, Math.max(0, Math.trunc(Number(m.gpuTexUnits || 0)))),
    gpuGlsl: String(m.gpuGlsl || "").slice(0, 48),
    webgl2: typeof m.webgl2 === "boolean" ? m.webgl2 : null,
    webgpu: String(m.webgpu || "").slice(0, 120),
    audioChannels: Math.min(32, Math.max(0, Math.trunc(Number(m.audioChannels || 0)))),
    audioSampleRate: Math.min(384000, Math.max(0, Math.trunc(Number(m.audioSampleRate || 0)))),
    codecs: cleanStrList(m.codecs, 8, 16),
    battery: cleanBattery(m.battery),
    storageQuotaGb: quotaNum > 0 && quotaNum <= 100000 ? Math.round(quotaNum * 10) / 10 : 0,
    incognitoHint: Boolean(m.incognitoHint),
    osFonts: cleanStrList(m.osFonts, 8, 28),
    voiceFamily: String(m.voiceFamily || "").slice(0, 40),
    hostApp: String(m.hostApp || "").slice(0, 24),
    pdfViewer: typeof m.pdfViewer === "boolean" ? m.pdfViewer : null,
    netType: String(m.netType || "").slice(0, 20),
    downlink: Number.isFinite(Number(m.downlink)) && Number(m.downlink) > 0 ? Math.min(10000, Math.round(Number(m.downlink) * 10) / 10) : 0,
    rtt: Number.isFinite(Number(m.rtt)) && Number(m.rtt) > 0 ? Math.min(60000, Math.trunc(Number(m.rtt))) : 0,
    saveData: Boolean(m.saveData),
    timezone: String(m.timezone || "").slice(0, 48),
    intlLocale: String(m.intlLocale || "").slice(0, 24),
    calendar: String(m.calendar || "").slice(0, 16),
    tzOffset: typeof tzOff === "number" && Number.isFinite(tzOff) ? Math.max(-840, Math.min(840, Math.trunc(tzOff))) : null,
    lang: String(m.lang || "").slice(0, 24),
    languages: cleanStrList(m.languages, 4, 24),
    navPlatform: String(m.navPlatform || "").slice(0, 32),
    webdriver: typeof m.webdriver === "boolean" ? m.webdriver : null
  };
};

const detectBrowser = (ua, meta) => {
  if (/HeadlessChrome|PhantomJS|Playwright|Puppeteer|Selenium/i.test(ua)) return { name: "无头浏览器", bot: true };
  if (/curl|wget|node|python|okhttp|axios|postman|insomnia|Tampermonkey/i.test(ua)) return { name: "脚本/接口", bot: true };
  if (/MicroMessenger/i.test(ua)) {
    const v = ua.match(/MicroMessenger\/([\d.]+)/i)?.[1]?.split(".")[0] || "";
    return { name: v ? `微信内置 ${v}` : "微信内置", bot: false };
  }
  if (/DingTalk/i.test(ua)) return { name: "钉钉内置", bot: false };
  if (/QQ\/([\d.]+)/i.test(ua) && !/MQQBrowser/i.test(ua)) return { name: "QQ 内置", bot: false };
  if (/Quark\/([\d.]+)/i.test(ua)) return { name: `夸克 ${ua.match(/Quark\/(\d+)/i)?.[1] || ""}`.trim(), bot: false };
  if (/UCBrowser\/([\d.]+)/i.test(ua)) return { name: `UC ${ua.match(/UCBrowser\/(\d+)/i)?.[1] || ""}`.trim(), bot: false };
  if (/MQQBrowser/i.test(ua)) return { name: "QQ 浏览器", bot: false };
  if (/EdgA?\/(\d+)/i.test(ua)) return { name: `Edge ${ua.match(/EdgA?\/(\d+)/i)[1]}`, bot: false };
  if (/OPR\/(\d+)/i.test(ua)) return { name: `Opera ${ua.match(/OPR\/(\d+)/i)[1]}`, bot: false };
  if (/Firefox\/(\d+)/i.test(ua)) return { name: `Firefox ${ua.match(/Firefox\/(\d+)/i)[1]}`, bot: false };
  if (/CriOS\/(\d+)/i.test(ua)) return { name: `Chrome ${ua.match(/CriOS\/(\d+)/i)[1]}`, bot: false };
  if (/Chrome\/(\d+)/i.test(ua)) return { name: `Chrome ${ua.match(/Chrome\/(\d+)/i)[1]}`, bot: false };
  if (/Version\/([\d.]+).*Safari/i.test(ua)) return { name: `Safari ${ua.match(/Version\/(\d+)/i)[1]}`, bot: false };
  if (/Safari/i.test(ua)) return { name: "Safari", bot: false };
  if (meta.browserFull) return { name: meta.browserFull, bot: false };
  return { name: "浏览器", bot: false };
};

const detectOsAndModel = (ua, headers, meta) => {
  const chPlatform = unquote(headers["sec-ch-ua-platform"]) || meta.platform;
  const chPlatVer = unquote(headers["sec-ch-ua-platform-version"]) || meta.platformVersion;
  const chModel = unquote(headers["sec-ch-ua-model"]) || meta.model;
  const chArch = unquote(headers["sec-ch-ua-arch"]) || meta.arch;
  const chMobile = headers["sec-ch-ua-mobile"] === "?1" || meta.mobile === true;

  let osDetail = "其他系统";
  let deviceType = "pc";
  let deviceModel = "";

  if (/HarmonyOS/i.test(ua)) {
    const v = ua.match(/HarmonyOS\s*([\d.]+)/i)?.[1] || "";
    osDetail = v ? `HarmonyOS ${v}` : "HarmonyOS";
    deviceType = /Pad|Tablet/i.test(ua) ? "tablet" : "mobile";
  } else if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && (meta.touchPoints || 0) > 1)) {
    const v = (ua.match(/OS\s+(\d+[_\d]*)/i)?.[1] || "").replace(/_/g, ".");
    osDetail = v ? `iPadOS ${v}` : "iPadOS";
    deviceType = "tablet";
    deviceModel = "iPad";
  } else if (/iPhone|iPod/i.test(ua)) {
    const v = (ua.match(/OS\s+(\d+[_\d]*)/i)?.[1] || "").replace(/_/g, ".");
    osDetail = v ? `iOS ${v}` : "iOS";
    deviceType = "mobile";
    deviceModel = /iPod/i.test(ua) ? "iPod" : "iPhone";
  } else if (/Android/i.test(ua) || /^Android$/i.test(chPlatform)) {
    const v = chPlatVer ? chPlatVer.split(".")[0] : (ua.match(/Android\s*([\d.]+)/i)?.[1] || "");
    osDetail = v ? `Android ${v}` : "Android";
    deviceType = (/Mobile/i.test(ua) || chMobile) && !/Pad|Tablet/i.test(ua) ? "mobile" : "tablet";
    const uaModel = ua.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build\/|[;)])/i)?.[1]?.trim() || "";
    const picked = chModel || (uaModel && uaModel !== "K" ? uaModel : "");
    deviceModel = picked.slice(0, 40) || (deviceType === "tablet" ? "Android 平板" : "Android 手机");
  } else if (/Windows NT/i.test(ua) || /^Windows$/i.test(chPlatform)) {
    const major = Number((chPlatVer || "").split(".")[0] || 0);
    if (major >= 13) osDetail = "Windows 11";
    else if (major >= 1) osDetail = "Windows 10";
    else if (/Windows NT 10\.0/i.test(ua)) osDetail = "Windows 10/11";
    else if (/Windows NT 6\.3/i.test(ua)) osDetail = "Windows 8.1";
    else if (/Windows NT 6\.1/i.test(ua)) osDetail = "Windows 7";
    else osDetail = "Windows";
    deviceType = "pc";
    deviceModel = chArch ? `PC (${chArch})` : "Windows PC";
  } else if (/Mac OS X|Macintosh/i.test(ua) || /^macOS$/i.test(chPlatform)) {
    const v = chPlatVer || (ua.match(/Mac OS X\s+([\d_]+)/i)?.[1] || "").replace(/_/g, ".");
    osDetail = v ? `macOS ${v.split(".").slice(0, 2).join(".")}` : "macOS";
    deviceType = "pc";
    deviceModel = /Apple M/i.test(meta.gpu) ? "Mac (Apple Silicon)" : "Mac";
  } else if (/Linux/i.test(ua) || /^Linux$/i.test(chPlatform)) {
    osDetail = "Linux";
    deviceType = "pc";
    deviceModel = chArch ? `Linux (${chArch})` : "Linux";
  }

  if (chModel && !deviceModel) deviceModel = chModel.slice(0, 40);
  if (chArch && !osDetail.includes(chArch) && deviceType === "pc") {
    osDetail = `${osDetail} (${chArch})`;
  }
  return { osDetail, deviceType, deviceModel };
};

const extractRefererOrigin = (raw = "") => {
  try { return raw ? new URL(String(raw)).origin.slice(0, 80) : ""; }
  catch { return ""; }
};

const compactClientMeta = (meta, headers, req) => {
  const secFetch = [headers["sec-fetch-site"], headers["sec-fetch-mode"], headers["sec-fetch-dest"]].filter(Boolean).join("/").slice(0, 48);
  const out = {
    metaVer: meta.metaVer || 0,
    screen: meta.screen || "",
    availScreen: meta.availScreen || "",
    viewport: meta.viewport || "",
    outerWindow: meta.outerWindow || "",
    winPos: meta.winPos || "",
    vpScale: meta.vpScale && meta.vpScale !== 1 ? meta.vpScale : 0,
    dpr: meta.dpr || Number(headers["dpr"] || 0) || 0,
    colorDepth: meta.colorDepth || 0,
    isExtended: meta.isExtended,
    orientation: meta.orientation || "",
    refreshHz: meta.refreshHz || 0,
    colorGamut: meta.colorGamut || "",
    hdr: meta.hdr,
    pointer: meta.pointer || "",
    anyPointer: meta.anyPointer || "",
    hover: meta.hover || "",
    anyHover: meta.anyHover || "",
    displayMode: meta.displayMode && meta.displayMode !== "browser" ? meta.displayMode : "",
    prefersContrast: meta.prefersContrast || "",
    reducedMotion: Boolean(meta.reducedMotion),
    colorScheme: meta.colorScheme || unquote(headers["sec-ch-prefers-color-scheme"]) || "",
    cores: meta.cores || 0,
    memory: meta.memory || Number(headers["device-memory"] || 0) || 0,
    jsHeapLimitMb: meta.jsHeapLimitMb || 0,
    touchPoints: meta.touchPoints,
    platform: unquote(headers["sec-ch-ua-platform"]) || meta.platform || "",
    platformVersion: unquote(headers["sec-ch-ua-platform-version"]) || meta.platformVersion || "",
    model: unquote(headers["sec-ch-ua-model"]) || meta.model || "",
    arch: unquote(headers["sec-ch-ua-arch"]) || meta.arch || "",
    bitness: unquote(headers["sec-ch-ua-bitness"]) || meta.bitness || "",
    wow64: meta.wow64,
    formFactors: meta.formFactors || [],
    browserFull: meta.browserFull || "",
    gpu: meta.gpu || "",
    gpuAlt: meta.gpuAlt || "",
    gpuVendor: meta.gpuVendor || "",
    gpuMaxTex: meta.gpuMaxTex || 0,
    gpuMaxRb: meta.gpuMaxRb || 0,
    gpuMaxVp: meta.gpuMaxVp || "",
    gpuTexUnits: meta.gpuTexUnits || 0,
    gpuGlsl: meta.gpuGlsl || "",
    webgl2: meta.webgl2,
    webgpu: meta.webgpu || "",
    audioChannels: meta.audioChannels || 0,
    audioSampleRate: meta.audioSampleRate || 0,
    codecs: meta.codecs || [],
    battery: meta.battery || null,
    storageQuotaGb: meta.storageQuotaGb || 0,
    incognitoHint: Boolean(meta.incognitoHint),
    osFonts: meta.osFonts || [],
    voiceFamily: meta.voiceFamily || "",
    hostApp: meta.hostApp || "",
    pdfViewer: meta.pdfViewer,
    netType: meta.netType || unquote(headers["ect"]) || "",
    downlink: meta.downlink || Number(headers["downlink"] || 0) || 0,
    rtt: meta.rtt || Number(headers["rtt"] || 0) || 0,
    saveData: Boolean(meta.saveData),
    timezone: meta.timezone || "",
    intlLocale: meta.intlLocale || "",
    calendar: meta.calendar && meta.calendar !== "gregory" ? meta.calendar : "",
    tzOffset: meta.tzOffset,
    lang: meta.lang || "",
    languages: meta.languages || [],
    navPlatform: meta.navPlatform || "",
    webdriver: meta.webdriver,
    httpVersion: String(req?.httpVersion || "").slice(0, 8),
    acceptLang: String(headers["accept-language"] || "").slice(0, 80),
    acceptEncoding: String(headers["accept-encoding"] || "").slice(0, 64),
    secFetch,
    refererHost: extractRefererOrigin(headers["referer"] || headers["origin"] || "")
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => (
    v !== "" && v !== null && v !== undefined && v !== false && v !== 0 && !(Array.isArray(v) && v.length === 0)
  )));
};

export const DEVICE_TYPE_LABELS = {
  pc: "桌面端",
  mobile: "手机",
  tablet: "平板",
  bot: "脚本/自动化"
};

/** 综合 UA、Client Hints 与前端画像生成完整终端特征 */
export const inspectClientTelemetry = (req) => {
  const headers = req?.headers || {};
  const ua = String(headers["user-agent"] || "").slice(0, 320);
  const meta = parseClientMetaHeader(req);
  const br = detectBrowser(ua, meta);
  const { osDetail, deviceType: rawType, deviceModel } = detectOsAndModel(ua, headers, meta);
  const deviceType = br.bot ? "bot" : rawType;
  const fallbackId = `DEV-${crypto.createHash("sha256").update(`${ua}|${meta.screen}|${meta.gpu}|${meta.timezone}`).digest("hex").slice(0, 6).toUpperCase()}`;
  const boundDeviceId = getBoundDeviceIdFromRequest(req);
  const deviceId = boundDeviceId || meta.deviceId || fallbackId;
  const modelPart = deviceModel && !["Windows PC", "Mac", "Linux"].includes(deviceModel) ? `${deviceModel} · ` : "";
  const deviceSummary = `${modelPart}${osDetail} · ${br.name}`.slice(0, 96);

  const clientMeta = compactClientMeta(meta, headers, req);
  if (typeof meta.touchPoints === "number") clientMeta.touchPoints = meta.touchPoints;
  if (typeof meta.isExtended === "boolean") clientMeta.isExtended = meta.isExtended;
  if (typeof meta.webgl2 === "boolean") clientMeta.webgl2 = meta.webgl2;
  if (typeof meta.hdr === "boolean") clientMeta.hdr = meta.hdr;
  if (typeof meta.webdriver === "boolean") clientMeta.webdriver = meta.webdriver;
  if (typeof meta.tzOffset === "number") clientMeta.tzOffset = meta.tzOffset;
  const result = {
    ua,
    deviceId,
    deviceType,
    deviceTypeLabel: DEVICE_TYPE_LABELS[deviceType] || "其他",
    deviceModel: deviceModel || (br.bot ? "脚本客户端" : "未知设备"),
    osDetail,
    browserDetail: br.name,
    isBot: br.bot || Boolean(meta.webdriver),
    deviceSummary,
    clientMeta
  };
  const { hardwareHash, similarHash } = computeHardwareHashes(result);
  if (hardwareHash) result.clientMeta.hardwareHash = hardwareHash;
  if (similarHash) result.clientMeta.similarHash = similarHash;
  result.hardwareHash = hardwareHash;
  result.similarHash = similarHash;
  result.hardwareAnomalies = detectHardwareAnomalies(result);
  return result;
};

/** 检查终端设备是否符合指定准入规则 */
export const checkDevicePolicy = (telemetry, { blockBots = false, allowedDeviceTypes = [] } = {}) => {
  if (blockBots && telemetry.isBot) {
    return { allowed: false, reason: "系统已禁止脚本、爬虫或无头浏览器访问" };
  }
  const allow = Array.isArray(allowedDeviceTypes) ? allowedDeviceTypes.filter(Boolean) : [];
  if (allow.length && !allow.includes(telemetry.deviceType)) {
    const names = allow.map((k) => DEVICE_TYPE_LABELS[k] || k).join(" / ");
    return { allowed: false, reason: `当前仅允许使用 ${names} 访问（检测到：${telemetry.deviceTypeLabel}）` };
  }
  return { allowed: true };
};
