/** 浏览器零弹窗、非侵入式标准硬件与环境特征全量采集（仅公开标准 API，不触发任何权限弹窗） */

export const CLIENT_META_VERSION = 2;
const STANDARD_REFRESH_RATES = [60, 75, 90, 100, 120, 144, 165, 180, 240, 300, 360];
const OS_DEFAULT_FONTS = [
  "Segoe UI",
  "Microsoft YaHei",
  "PingFang SC",
  "Apple Color Emoji",
  "Ubuntu",
  "Noto Sans CJK SC"
];

const safeMediaMatch = (query) => {
  try { return Boolean(window.matchMedia?.(query)?.matches); }
  catch { return false; }
};

const readRendererForPowerPref = (powerPreference) => {
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2", { powerPreference }) || c.getContext("webgl", { powerPreference });
    if (!gl) return "";
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const raw = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "";
    gl.getExtension("WEBGL_lose_context")?.loseContext?.();
    return raw.replace(/\s+/g, " ").trim().slice(0, 240);
  } catch {
    return "";
  }
};

const readWebGlInfo = () => {
  const empty = { gpu: "", gpuAlt: "", gpuVendor: "", gpuMaxTex: 0, gpuMaxRb: 0, gpuMaxVp: "", gpuTexUnits: 0, gpuGlsl: "", webgl2: false };
  try {
    const canvas = document.createElement("canvas");
    const gl2 = canvas.getContext("webgl2");
    const gl = gl2 || canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (!gl) return empty;
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const rawRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "";
    const rawVendor = dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || "") : "";
    const maxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0);
    const maxRb = Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 0);
    const vpDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    const maxVp = vpDims && vpDims.length >= 2 ? `${vpDims[0]}x${vpDims[1]}` : "";
    const texUnits = Number(gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) || 0);
    const glsl = String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION) || "").replace(/\s+/g, " ").trim().slice(0, 48);
    const gpu = rawRenderer.replace(/\s+/g, " ").trim().slice(0, 280);
    const gpuVendor = rawVendor.replace(/\s+/g, " ").trim().slice(0, 64);
    gl.getExtension("WEBGL_lose_context")?.loseContext?.();
    let gpuAlt = "";
    if (gpu) {
      for (const pref of ["high-performance", "low-power"]) {
        const alt = readRendererForPowerPref(pref);
        if (alt && alt !== gpu) { gpuAlt = `${pref}:${alt}`.slice(0, 240); break; }
      }
    }
    return { gpu, gpuAlt, gpuVendor, gpuMaxTex: maxTex, gpuMaxRb: maxRb, gpuMaxVp: maxVp, gpuTexUnits: texUnits, gpuGlsl: glsl, webgl2: Boolean(gl2) };
  } catch {
    return empty;
  }
};

const readDisplayAndWindow = () => {
  const sw = Number(window.screen?.width || 0);
  const sh = Number(window.screen?.height || 0);
  const aw = Number(window.screen?.availWidth || 0);
  const ah = Number(window.screen?.availHeight || 0);
  const iw = Number(window.innerWidth || 0);
  const ih = Number(window.innerHeight || 0);
  const ow = Number(window.outerWidth || 0);
  const oh = Number(window.outerHeight || 0);
  const sx = Number.isFinite(Number(window.screenX)) ? Math.trunc(Number(window.screenX)) : null;
  const sy = Number.isFinite(Number(window.screenY)) ? Math.trunc(Number(window.screenY)) : null;
  const colorGamut = safeMediaMatch("(color-gamut: rec2020)")
    ? "rec2020"
    : (safeMediaMatch("(color-gamut: p3)") ? "p3" : (safeMediaMatch("(color-gamut: srgb)") ? "srgb" : ""));
  const hasFine = safeMediaMatch("(any-pointer: fine)");
  const hasCoarse = safeMediaMatch("(any-pointer: coarse)");
  const pointer = safeMediaMatch("(pointer: fine)") ? "fine" : (safeMediaMatch("(pointer: coarse)") ? "coarse" : "none");
  const anyPointer = hasFine && hasCoarse ? "fine+coarse" : (hasFine ? "fine" : (hasCoarse ? "coarse" : "none"));
  const displayMode = safeMediaMatch("(display-mode: standalone)")
    ? "standalone"
    : (safeMediaMatch("(display-mode: fullscreen)") ? "fullscreen" : (safeMediaMatch("(display-mode: minimal-ui)") ? "minimal-ui" : "browser"));
  const prefersContrast = safeMediaMatch("(prefers-contrast: more)")
    ? "more"
    : (safeMediaMatch("(prefers-contrast: less)") ? "less" : "");
  const vpScale = Number(window.visualViewport?.scale || 0);
  return {
    screen: sw && sh ? `${sw}x${sh}` : "",
    availScreen: aw && ah ? `${aw}x${ah}` : "",
    viewport: iw && ih ? `${iw}x${ih}` : "",
    outerWindow: ow && oh ? `${ow}x${oh}` : "",
    winPos: sx !== null && sy !== null ? `${sx},${sy}` : "",
    vpScale: vpScale > 0 ? Math.round(vpScale * 1000) / 1000 : 1,
    dpr: Math.round((Number(window.devicePixelRatio || 1)) * 10000) / 10000,
    colorDepth: Number(window.screen?.colorDepth || 0),
    isExtended: typeof window.screen?.isExtended === "boolean" ? window.screen.isExtended : null,
    orientation: String(window.screen?.orientation?.type || "").slice(0, 24),
    colorGamut,
    hdr: safeMediaMatch("(dynamic-range: high)"),
    pointer,
    anyPointer,
    hover: safeMediaMatch("(hover: hover)") ? "hover" : "none",
    anyHover: safeMediaMatch("(any-hover: hover)") ? "hover" : "none",
    displayMode,
    prefersContrast,
    reducedMotion: safeMediaMatch("(prefers-reduced-motion: reduce)"),
    colorScheme: safeMediaMatch("(prefers-color-scheme: dark)") ? "dark" : "light"
  };
};

/** 等用户首次任意点击/按键后再静默读取音频声道与采样率并立即释放，彻底消除 F12 控制台 AudioContext 黄色提醒 */
export const probeAudioInfoOnGesture = () => new Promise((resolve) => {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (typeof Ctx !== "function") return resolve({ audioChannels: 0, audioSampleRate: 0 });
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    for (const evt of ["pointerdown", "keydown", "touchstart"]) {
      window.removeEventListener(evt, run, true);
    }
    try {
      const ctx = new Ctx();
      const ch = Number(ctx.destination?.maxChannelCount || 0);
      const sr = Number(ctx.sampleRate || 0);
      ctx.close?.().catch?.(() => {});
      resolve({
        audioChannels: Number.isFinite(ch) && ch > 0 ? Math.min(32, Math.trunc(ch)) : 0,
        audioSampleRate: Number.isFinite(sr) && sr > 0 ? Math.min(384000, Math.trunc(sr)) : 0
      });
    } catch {
      resolve({ audioChannels: 0, audioSampleRate: 0 });
    }
  };
  if (navigator.userActivation?.hasBeenActive) return run();
  for (const evt of ["pointerdown", "keydown", "touchstart"]) {
    window.addEventListener(evt, run, { capture: true, passive: true, once: true });
  }
});

/** 仅检测 6 个主流操作系统内置默认字体（不枚举用户私装字体，零弹窗），用于识别真实系统与防 UA 伪造 */
const probeOsDefaultFonts = () => {
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return [];
    const sample = "mmmmmmmmmmlli中文测试12345";
    const bases = ["monospace", "sans-serif", "serif"];
    const baseWidths = Object.fromEntries(bases.map((b) => {
      ctx.font = `48px ${b}`;
      return [b, ctx.measureText(sample).width];
    }));
    return OS_DEFAULT_FONTS.filter((font) => bases.some((b) => {
      ctx.font = `48px "${font}", ${b}`;
      return Math.abs(ctx.measureText(sample).width - baseWidths[b]) > 0.5;
    }));
  } catch {
    return [];
  }
};

const detectHostApp = () => {
  const ua = String(navigator.userAgent || "");
  if (/wxwork/i.test(ua)) return "WeCom";
  if (/MicroMessenger/i.test(ua)) return "WeChat";
  if (/DingTalk/i.test(ua)) return "DingTalk";
  if (/Lark|Feishu/i.test(ua)) return "Feishu";
  if (/AlipayClient/i.test(ua)) return "Alipay";
  if (/aweme|BytedanceWebview/i.test(ua)) return "Douyin";
  if (/discover\/|XiaoHongShu/i.test(ua)) return "Xiaohongshu";
  if (/QQ\/[\d.]+/i.test(ua) && !/MQQBrowser/i.test(ua)) return "QQ";
  return "";
};

const readIntlDetails = () => {
  try {
    const opt = Intl.DateTimeFormat().resolvedOptions();
    return {
      timezone: String(opt.timeZone || ""),
      intlLocale: String(opt.locale || "").slice(0, 24),
      calendar: String(opt.calendar || "").slice(0, 16)
    };
  } catch {
    return { timezone: "", intlLocale: "", calendar: "" };
  }
};

/** 仅在浏览器空闲期执行的重型同步探针（WebGL2 GPU 上下文初始化 + 6 项系统内置字体测量），避免阻塞首屏渲染 */
export const probeHeavySyncFeatures = () => ({
  ...readWebGlInfo(),
  osFonts: probeOsDefaultFonts()
});

/** 超轻同步快照（<1ms）：仅读取纯内存属性，绝不创建 WebGL/Canvas 上下文，确保 F5 刷新零阻塞 */
export const collectSyncHardwareSnapshot = ({ includeHeavy = false } = {}) => {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const intl = readIntlDetails();
  const langs = Array.isArray(navigator.languages)
    ? navigator.languages.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 4)
    : [];
  const gl = includeHeavy
    ? readWebGlInfo()
    : { gpu: "", gpuAlt: "", gpuVendor: "", gpuMaxTex: 0, gpuMaxRb: 0, gpuMaxVp: "", gpuTexUnits: 0, gpuGlsl: "", webgl2: false };
  const disp = readDisplayAndWindow();
  const heapBytes = Number(window.performance?.memory?.jsHeapSizeLimit || 0);
  return {
    metaVer: CLIENT_META_VERSION,
    platform: navigator.userAgentData?.platform || "",
    platformVersion: "",
    model: "",
    arch: "",
    bitness: "",
    wow64: null,
    formFactors: [],
    mobile: typeof navigator.userAgentData?.mobile === "boolean" ? navigator.userAgentData.mobile : null,
    browserFull: "",
    ...disp,
    cores: Number(navigator.hardwareConcurrency || 0),
    memory: Number(navigator.deviceMemory || 0),
    jsHeapLimitMb: heapBytes > 0 ? Math.round(heapBytes / (1024 * 1024)) : 0,
    touchPoints: Number(navigator.maxTouchPoints || 0),
    ...gl,
    webgpu: "",
    refreshHz: 0,
    audioChannels: 0,
    audioSampleRate: 0,
    codecs: [],
    battery: null,
    storageQuotaGb: 0,
    incognitoHint: false,
    osFonts: includeHeavy ? probeOsDefaultFonts() : [],
    voiceFamily: "",
    hostApp: detectHostApp(),
    pdfViewer: typeof navigator.pdfViewerEnabled === "boolean" ? navigator.pdfViewerEnabled : null,
    netType: (() => {
      const phy = conn?.type && !["unknown", "none", "other"].includes(conn.type) ? String(conn.type).toLowerCase() : "";
      const ect = conn?.effectiveType ? String(conn.effectiveType).toLowerCase() : "";
      return phy && ect ? `${phy}:${ect}` : (phy || ect);
    })(),
    downlink: Number.isFinite(Number(conn?.downlink)) ? Math.round(Number(conn.downlink) * 10) / 10 : 0,
    rtt: Number.isFinite(Number(conn?.rtt)) ? Math.trunc(Number(conn.rtt)) : 0,
    saveData: Boolean(conn?.saveData),
    timezone: intl.timezone,
    intlLocale: intl.intlLocale,
    calendar: intl.calendar,
    tzOffset: new Date().getTimezoneOffset(),
    lang: String(navigator.language || ""),
    languages: langs,
    navPlatform: String(navigator.platform || "").slice(0, 32),
    webdriver: Boolean(navigator.webdriver)
  };
};

const snapRefreshRate = (hz) => {
  if (!Number.isFinite(hz) || hz < 24 || hz > 480) return 0;
  for (const std of STANDARD_REFRESH_RATES) {
    if (Math.abs(hz - std) <= Math.max(4, std * 0.06)) return std;
  }
  return Math.round(hz);
};

/** 通过 18 帧轻量 requestAnimationFrame（丢弃前 2 帧热身与极端离群间隔）估算屏幕刷新率，降低偶发掉帧误判 */
export const probeRefreshRate = () => new Promise((resolve) => {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return resolve(0);
  if (document.visibilityState && document.visibilityState !== "visible") return resolve(0);
  const deltas = [];
  let prev = 0;
  let frames = 0;
  const step = (ts) => {
    if (document.visibilityState && document.visibilityState !== "visible") return resolve(0);
    if (prev > 0 && frames >= 2) {
      const dt = ts - prev;
      if (dt > 1.5 && dt < 50) deltas.push(dt);
    }
    prev = ts;
    frames += 1;
    if (frames >= 18) {
      if (deltas.length < 5) return resolve(0);
      deltas.sort((a, b) => a - b);
      const trimmed = deltas.length >= 8 ? deltas.slice(1, -1) : deltas;
      return resolve(snapRefreshRate(1000 / trimmed[Math.floor(trimmed.length / 2)]));
    }
    window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
});

export const probeHighEntropyUaCh = async () => {
  if (typeof navigator.userAgentData?.getHighEntropyValues !== "function") return null;
  try {
    const hi = await navigator.userAgentData.getHighEntropyValues([
      "platform", "platformVersion", "model", "architecture", "bitness", "wow64", "formFactors", "fullVersionList", "mobile"
    ]);
    if (!hi) return null;
    const brands = Array.isArray(hi.fullVersionList) ? hi.fullVersionList : [];
    const real = brands.find((b) => b?.brand && !/Not.?A.?Brand|Chromium/i.test(b.brand)) || brands[0];
    return {
      platform: hi.platform || "",
      platformVersion: hi.platformVersion || "",
      model: hi.model || "",
      arch: hi.architecture || "",
      bitness: hi.bitness || "",
      wow64: typeof hi.wow64 === "boolean" ? hi.wow64 : null,
      formFactors: Array.isArray(hi.formFactors) ? hi.formFactors.map(String).slice(0, 4) : [],
      mobile: typeof hi.mobile === "boolean" ? hi.mobile : null,
      browserFull: real?.brand ? `${real.brand} ${String(real.version || "").split(".")[0]}`.trim() : ""
    };
  } catch {
    return null;
  }
};

export const probeWebGpuInfo = async () => {
  try {
    if (typeof navigator.gpu?.requestAdapter !== "function") return "";
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return "";
    const info = adapter.info || (typeof adapter.requestAdapterInfo === "function" ? await adapter.requestAdapterInfo() : null);
    if (!info) return "";
    const parts = [info.vendor, info.architecture, info.device, info.description].map((s) => String(s || "").trim()).filter(Boolean);
    return [...new Set(parts)].join(" · ").slice(0, 120);
  } catch {
    return "";
  }
};

export const probeBatterySummary = async () => {
  try {
    if (typeof navigator.getBattery !== "function") return null;
    const b = await navigator.getBattery();
    if (!b) return null;
    const level = Math.max(0, Math.min(100, Math.round(Number(b.level || 0) * 100)));
    const charging = Boolean(b.charging);
    const desktopLike = Boolean(charging && level >= 99 && Number(b.chargingTime) === 0 && !Number.isFinite(Number(b.dischargingTime)));
    return { charging, level, desktopLike };
  } catch {
    return null;
  }
};

export const probeMediaCodecs = async () => {
  try {
    if (typeof navigator.mediaCapabilities?.decodingInfo !== "function") return [];
    const tests = [
      ["av1", 'video/mp4; codecs="av01.0.04M.08"'],
      ["hevc", 'video/mp4; codecs="hvc1.1.6.L93.B0"'],
      ["vp9", 'video/webm; codecs="vp09.00.10.08"'],
      ["h264", 'video/mp4; codecs="avc1.640028"']
    ];
    const results = await Promise.all(tests.map(async ([name, contentType]) => {
      try {
        const res = await navigator.mediaCapabilities.decodingInfo({
          type: "file",
          video: { contentType, width: 1920, height: 1080, bitrate: 4000000, framerate: 30 }
        });
        if (res?.supported && res?.powerEfficient) return `${name}-hw`;
        if (res?.supported) return name;
      } catch { /* ignore */ }
      return "";
    }));
    return results.filter(Boolean);
  } catch {
    return [];
  }
};

/** 零弹窗探测存储配额（辅助判断磁盘容量档位与 Chromium 无痕/隐私窗口） */
export const probeStorageQuota = async () => {
  try {
    if (typeof navigator.storage?.estimate !== "function") return null;
    const est = await navigator.storage.estimate();
    const quotaBytes = Number(est?.quota || 0);
    if (!Number.isFinite(quotaBytes) || quotaBytes <= 0) return null;
    const gb = Math.round((quotaBytes / (1024 ** 3)) * 10) / 10;
    const isChromium = Boolean(window.chrome || /Chrome|Edg\//i.test(navigator.userAgent || ""));
    const incognitoHint = Boolean(isChromium && gb > 0 && gb < 10);
    return { storageQuotaGb: gb, incognitoHint };
  } catch {
    return null;
  }
};

/** 按单条语音对象归类系统语音家族（避免将 Microsoft Florian 等 Edge 在线语音误匹配为 Apple 的 Flo） */
export const classifyVoiceFamily = (voices = []) => {
  if (!Array.isArray(voices) || !voices.length) return "";
  const fams = new Set();
  for (const v of voices) {
    const name = String(v?.name || "").trim();
    const uri = String(v?.voiceURI || "").trim();
    const combined = `${name} ${uri}`;
    if (/\bMicrosoft\b/i.test(combined)) { fams.add("Windows"); continue; }
    if (/\bGoogle\b|\bAndroid\b/i.test(combined)) { fams.add("Google"); continue; }
    if (/espeak|RHVoice|Speech Dispatcher/i.test(combined)) { fams.add("Linux"); continue; }
    if (/com\.apple\./i.test(uri) || /^(?:Tingting|Sinji|Meijia|Samantha|Eddy|Flo|Reed|Sandy|Shelley|Grandma|Grandpa|Rocko|Karen|Moira|Tessa|Rishi|Daniel)(?:\s|$|\()/i.test(name)) {
      fams.add("Apple");
    }
  }
  const ordered = ["Windows", "Apple", "Google", "Linux"].filter((f) => fams.has(f));
  return `${ordered.length ? ordered.join("/") : "Other"} (${voices.length})`;
};

/** 零弹窗归类系统内置离线语音家族（仅提取 OS 家族与数量，用于防 UA 伪造） */
export const probeVoiceFamily = () => new Promise((resolve) => {
  try {
    const synth = window.speechSynthesis;
    if (!synth || typeof synth.getVoices !== "function") return resolve("");
    const immediate = classifyVoiceFamily(synth.getVoices());
    if (immediate) return resolve(immediate);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(classifyVoiceFamily(synth.getVoices()));
    };
    synth.addEventListener?.("voiceschanged", finish, { once: true });
    setTimeout(finish, 400);
  } catch {
    resolve("");
  }
});
