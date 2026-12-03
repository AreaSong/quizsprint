import crypto from "node:crypto";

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

/** 从 X-Client-Meta 请求头读取前端主动上报的非侵入式设备画像 */
export const parseClientMetaHeader = (req) => {
  const raw = String(req?.headers?.["x-client-meta"] || "").trim();
  if (!raw || raw.length > 2048) return {};
  let jsonStr = raw;
  if (!raw.startsWith("{")) {
    try { jsonStr = Buffer.from(raw, "base64").toString("utf8"); } catch { return {}; }
  }
  const m = safeJsonParse(jsonStr);
  return {
    deviceId: String(m.deviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24),
    platform: String(m.platform || "").slice(0, 32),
    platformVersion: String(m.platformVersion || "").slice(0, 24),
    model: String(m.model || "").slice(0, 48),
    arch: String(m.arch || "").slice(0, 16),
    mobile: typeof m.mobile === "boolean" ? m.mobile : null,
    browserFull: String(m.browserFull || "").slice(0, 48),
    screen: String(m.screen || "").slice(0, 24),
    dpr: Number(m.dpr || 0) > 0 ? Math.round(Number(m.dpr) * 10) / 10 : 0,
    cores: Math.min(256, Math.max(0, Math.trunc(Number(m.cores || 0)))),
    memory: Math.min(512, Math.max(0, Number(m.memory || 0))),
    touchPoints: Math.min(32, Math.max(0, Math.trunc(Number(m.touchPoints || 0)))),
    gpu: String(m.gpu || "").slice(0, 80),
    netType: String(m.netType || "").slice(0, 20),
    timezone: String(m.timezone || "").slice(0, 48),
    lang: String(m.lang || "").slice(0, 24)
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
  } else if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && meta.touchPoints > 1)) {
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
  const deviceId = meta.deviceId || fallbackId;
  const modelPart = deviceModel && !["Windows PC", "Mac", "Linux"].includes(deviceModel) ? `${deviceModel} · ` : "";
  const deviceSummary = `${modelPart}${osDetail} · ${br.name}`.slice(0, 96);

  return {
    ua,
    deviceId,
    deviceType,
    deviceTypeLabel: DEVICE_TYPE_LABELS[deviceType] || "其他",
    deviceModel: deviceModel || (br.bot ? "脚本客户端" : "未知设备"),
    osDetail,
    browserDetail: br.name,
    isBot: br.bot,
    deviceSummary,
    clientMeta: {
      screen: meta.screen || "",
      dpr: meta.dpr || 0,
      cores: meta.cores || 0,
      memory: meta.memory || 0,
      gpu: meta.gpu || "",
      netType: meta.netType || "",
      timezone: meta.timezone || "",
      lang: meta.lang || ""
    }
  };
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
