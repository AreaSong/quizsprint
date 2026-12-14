/** 浏览器零弹窗、非侵入式标准硬件与环境特征采集（仅公开标准 API，不触发权限申请） */

const STANDARD_REFRESH_RATES = [60, 75, 90, 100, 120, 144, 165, 180, 240, 300, 360];

const safeMediaMatch = (query) => {
  try { return Boolean(window.matchMedia?.(query)?.matches); }
  catch { return false; }
};

const readWebGlInfo = () => {
  try {
    const canvas = document.createElement("canvas");
    const gl2 = canvas.getContext("webgl2");
    const gl = gl2 || canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (!gl) return { gpu: "", gpuVendor: "", gpuMaxTex: 0, webgl2: false };
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const rawRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "";
    const rawVendor = dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || "") : "";
    const maxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0);
    const gpu = rawRenderer.replace(/\s+/g, " ").trim().slice(0, 160);
    const gpuVendor = rawVendor.replace(/\s+/g, " ").trim().slice(0, 64);
    gl.getExtension("WEBGL_lose_context")?.loseContext?.();
    return { gpu, gpuVendor, gpuMaxTex: maxTex, webgl2: Boolean(gl2) };
  } catch {
    return { gpu: "", gpuVendor: "", gpuMaxTex: 0, webgl2: false };
  }
};

const readDisplayAndInput = () => {
  const sw = Number(window.screen?.width || 0);
  const sh = Number(window.screen?.height || 0);
  const aw = Number(window.screen?.availWidth || 0);
  const ah = Number(window.screen?.availHeight || 0);
  const colorGamut = safeMediaMatch("(color-gamut: rec2020)")
    ? "rec2020"
    : (safeMediaMatch("(color-gamut: p3)") ? "p3" : (safeMediaMatch("(color-gamut: srgb)") ? "srgb" : ""));
  const hasFine = safeMediaMatch("(any-pointer: fine)");
  const hasCoarse = safeMediaMatch("(any-pointer: coarse)");
  const pointer = safeMediaMatch("(pointer: fine)")
    ? "fine"
    : (safeMediaMatch("(pointer: coarse)") ? "coarse" : "none");
  const anyPointer = hasFine && hasCoarse ? "fine+coarse" : (hasFine ? "fine" : (hasCoarse ? "coarse" : "none"));
  return {
    screen: sw && sh ? `${sw}x${sh}` : "",
    availScreen: aw && ah ? `${aw}x${ah}` : "",
    dpr: Math.round((Number(window.devicePixelRatio || 1)) * 100) / 100,
    colorDepth: Number(window.screen?.colorDepth || 0),
    isExtended: typeof window.screen?.isExtended === "boolean" ? window.screen.isExtended : null,
    orientation: String(window.screen?.orientation?.type || "").slice(0, 24),
    colorGamut,
    hdr: safeMediaMatch("(dynamic-range: high)"),
    pointer,
    anyPointer,
    hover: safeMediaMatch("(hover: hover)") ? "hover" : "none",
    colorScheme: safeMediaMatch("(prefers-color-scheme: dark)") ? "dark" : "light"
  };
};

const readAudioChannels = () => {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (typeof Ctx !== "function") return 0;
    const ctx = new Ctx();
    const ch = Number(ctx.destination?.maxChannelCount || 0);
    ctx.close?.().catch?.(() => {});
    return Number.isFinite(ch) && ch > 0 ? Math.min(32, Math.trunc(ch)) : 0;
  } catch {
    return 0;
  }
};

export const collectSyncHardwareSnapshot = () => {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } })();
  const langs = Array.isArray(navigator.languages)
    ? navigator.languages.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 4)
    : [];
  const gl = readWebGlInfo();
  const disp = readDisplayAndInput();
  return {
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
    touchPoints: Number(navigator.maxTouchPoints || 0),
    ...gl,
    webgpu: "",
    refreshHz: 0,
    audioChannels: readAudioChannels(),
    codecs: [],
    battery: null,
    netType: String(conn?.type && conn.type !== "unknown" ? conn.type : (conn?.effectiveType || "")),
    downlink: Number.isFinite(Number(conn?.downlink)) ? Math.round(Number(conn.downlink) * 10) / 10 : 0,
    rtt: Number.isFinite(Number(conn?.rtt)) ? Math.trunc(Number(conn.rtt)) : 0,
    timezone: tz,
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

/** 通过 10 帧轻量 requestAnimationFrame 估算屏幕刷新率（仅页面可见时运行，约 100ms） */
export const probeRefreshRate = () => new Promise((resolve) => {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return resolve(0);
  if (document.visibilityState && document.visibilityState !== "visible") return resolve(0);
  const deltas = [];
  let prev = 0;
  let frames = 0;
  const maxFrames = 11;
  const step = (ts) => {
    if (document.visibilityState && document.visibilityState !== "visible") return resolve(0);
    if (prev > 0) {
      const dt = ts - prev;
      if (dt > 1.5 && dt < 50) deltas.push(dt);
    }
    prev = ts;
    frames += 1;
    if (frames >= maxFrames) {
      if (deltas.length < 4) return resolve(0);
      deltas.sort((a, b) => a - b);
      const mid = deltas[Math.floor(deltas.length / 2)];
      return resolve(snapRefreshRate(1000 / mid));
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
    const parts = [info.vendor, info.architecture, info.device, info.description]
      .map((s) => String(s || "").trim())
      .filter(Boolean);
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
      ["vp9", 'video/webm; codecs="vp09.00.10.08"']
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
