/** 终端硬件特征解码、双级指纹签名（精确复用/近似提示）、风控异常检测与 AI 研判模板工具 */
import crypto from "node:crypto";
import { callChatMessages } from "./ai.mjs";
import {
  buildDeviceIdentifyPromptFromSnapshot,
  DEVICE_PROFILE_BATCH_SCHEMA,
  DEVICE_PROFILE_SCHEMA
} from "./device-prompt.mjs";

export { buildDeviceIdentifyPromptFromSnapshot, DEVICE_PROFILE_BATCH_SCHEMA, DEVICE_PROFILE_SCHEMA };

const KNOWN_RATIOS = [
  [16, 9, "16:9"], [16, 10, "16:10"], [3, 2, "3:2"], [4, 3, "4:3"],
  [21, 9, "21:9"], [32, 9, "32:9"], [19.5, 9, "19.5:9"], [20, 9, "20:9"],
  [19, 9, "19:9"], [18, 9, "18:9"], [5, 4, "5:4"], [1, 1, "1:1"]
];

const INTEL_PCI_MAP = [
  [/^9A[0-9A-F]{2}$/, "Intel 11代酷睿核显 (Tiger Lake Iris Xe / UHD)"],
  [/^46(A|B|C|2|8)[0-9A-F]$/, "Intel 12代酷睿核显 (Alder Lake Iris Xe / UHD)"],
  [/^A7(A|B|2|8)[0-9A-F]$/, "Intel 13/14代酷睿移动核显 (Raptor Lake-P/H Iris Xe)"],
  [/^7D(5|4|6)[0-9A-F]$/, "Intel 酷睿 Ultra 1代核显 (Meteor Lake Arc)"],
  [/^64A0$/, "Intel 酷睿 Ultra 2代核显 (Lunar Lake Arc)"],
  [/^(3E|9B)[0-9A-F]{2}$/, "Intel 8-10代酷睿核显 (UHD Graphics)"]
];

const VIRTUAL_GPU_RE = /SwiftShader|llvmpipe|Software Rasterizer|Basic Render Driver|VMware|VirtualBox|Parallels|QEMU|Chromium\s+EGL/i;

const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));

export const computePhysicalDisplay = (screen = "", dpr = 1) => {
  const m = String(screen || "").match(/^(\d{2,5})x(\d{2,5})$/i);
  if (!m) return { logical: "", dpr: 0, scalePct: 0, physical: "", ratio: "" };
  const lw = Number(m[1]);
  const lh = Number(m[2]);
  const scale = Number(dpr) > 0 ? Math.round(Number(dpr) * 10000) / 10000 : 1;
  const pw = Math.round(lw * scale);
  const ph = Math.round(lh * scale);
  const hi = Math.max(pw, ph);
  const lo = Math.min(pw, ph);
  let ratio = "";
  if (lo > 0) {
    const val = hi / lo;
    const hit = KNOWN_RATIOS.find(([rw, rh]) => Math.abs(val - rw / rh) <= 0.035);
    if (hit) {
      ratio = pw >= ph ? hit[2] : hit[2].split(":").reverse().join(":");
    } else {
      const g = gcd(pw, ph);
      const rw = Math.round(pw / g);
      const rh = Math.round(ph / g);
      ratio = rw <= 40 && rh <= 40 ? `${rw}:${rh}` : `${val.toFixed(2)}:1`;
    }
  }
  return {
    logical: `${lw}×${lh}`,
    dpr: scale,
    scalePct: Math.round(scale * 100),
    physical: `${pw}×${ph}`,
    ratio
  };
};

export const decodeGpuHardware = (gpu = "", webgpu = "") => {
  const raw = String(gpu || "").trim();
  const wg = String(webgpu || "").trim();
  const combined = `${raw} ${wg}`.trim();
  const isVirtual = Boolean(combined && VIRTUAL_GPU_RE.test(combined));
  const pciMatch = raw.match(/0x0*([0-9a-f]{4})\b/i) || wg.match(/0x0*([0-9a-f]{4})\b/i);
  const pciId = pciMatch ? pciMatch[1].toUpperCase() : "";

  let vendor = "";
  let label = "";
  if (/Intel/i.test(combined)) {
    vendor = "Intel";
    const hit = pciId ? INTEL_PCI_MAP.find(([re]) => re.test(pciId)) : null;
    label = hit ? hit[1] : (raw.match(/Intel\(R\)\s+[^,()]+/i)?.[0] || "Intel 核显/显卡");
  } else if (/NVIDIA|GeForce|RTX|GTX|Quadro/i.test(combined)) {
    vendor = "NVIDIA";
    label = raw.match(/(?:NVIDIA\s+)?(?:GeForce\s+)?(?:RTX|GTX|MX|Quadro)\s*[A-Z0-9\s]+/i)?.[0]?.trim() || "NVIDIA 独显";
  } else if (/AMD|Radeon/i.test(combined)) {
    vendor = "AMD";
    label = raw.match(/AMD\s+Radeon[^,()]+|Radeon[^,()]+/i)?.[0]?.trim() || "AMD Radeon 显卡";
  } else if (/Apple\s+M\d/i.test(combined)) {
    vendor = "Apple";
    label = combined.match(/Apple\s+M\d+(?:\s+(?:Pro|Max|Ultra))?/i)?.[0] || "Apple Silicon";
  } else if (/Apple\s+GPU/i.test(combined)) {
    vendor = "Apple";
    label = "Apple 移动 GPU (iOS/iPadOS)";
  } else if (/Adreno/i.test(combined)) {
    vendor = "Qualcomm";
    label = combined.match(/Adreno\s*\(TM\)\s*\d+\w*|Adreno\s*\d+\w*/i)?.[0] || "高通 Adreno GPU";
  } else if (/Immortalis|Mali/i.test(combined)) {
    vendor = "ARM";
    label = combined.match(/(?:Immortalis|Mali)-[A-Z0-9]+/i)?.[0] || "ARM Mali GPU";
  }
  if (isVirtual) label = label ? `${label} (软件渲染/虚拟化)` : "软件渲染/虚拟化 GPU";
  return { vendor, pciId, label, isVirtual };
};

const normalizePlatformGroup = (item) => {
  const os = String(item.osDetail || item.clientMeta?.platform || item.ua || item.userAgent || "");
  if (/HarmonyOS/i.test(os)) return "harmonyos";
  if (/iPadOS|iPad/i.test(os)) return "ipados";
  if (/iOS|iPhone|iPod/i.test(os)) return "ios";
  if (/Android/i.test(os)) return "android";
  if (/Windows/i.test(os)) return "windows";
  if (/macOS|Mac OS|Macintosh/i.test(os)) return "macos";
  if (/Linux/i.test(os)) return "linux";
  return "other";
};

const normalizeGpuSignature = (gpu = "", webgpu = "") => {
  const info = decodeGpuHardware(gpu, webgpu);
  if (info.vendor && info.pciId) return `${info.vendor.toLowerCase()}:${info.pciId}`;
  const clean = String(gpu || webgpu || "")
    .toLowerCase()
    .replace(/direct3d\d+.*$/i, "")
    .replace(/vs_\d+_\d+.*$/i, "")
    .replace(/angle\s*\(/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return clean;
};

const shortHash = (prefix, raw) =>
  `${prefix}-${crypto.createHash("sha256").update(raw).digest("hex").slice(0, 12).toUpperCase()}`;

const GENERIC_MODEL_RE = /^(?:iphone|ipad|ipod|android|windows|mac|macos|linux|pc|macstudio|android手机|android平板|未知设备|脚本客户端|pc\([^)]+\)|windowspc)$/i;

/** 生成两级硬件签名：精确硬件签名（高辨识度自动复用）+ 近似硬件签名（仅提示参考，防跨代误判） */
export const computeHardwareHashes = (item = {}) => {
  const m = item.clientMeta || item;
  const disp = computePhysicalDisplay(m.screen, m.dpr);
  const gpuSig = normalizeGpuSignature(m.gpu, m.webgpu);
  const cores = Number(m.cores || 0);
  const memory = Number(m.memory || 0);
  const plat = normalizePlatformGroup(item);
  const mobileModel = String(m.model || (item.deviceType === "mobile" || item.deviceType === "tablet" ? item.deviceModel : "") || "")
    .trim().toLowerCase().replace(/\s+/g, "");
  const hasSpecificModel = Boolean(mobileModel && !GENERIC_MODEL_RE.test(mobileModel));
  const hasHighDistinctiveness = Boolean(gpuSig || hasSpecificModel || (disp.physical && cores > 0 && memory > 0));

  let hardwareHash = "";
  if (hasHighDistinctiveness) {
    const touchBucket = typeof m.touchPoints === "number" ? (m.touchPoints > 0 ? `t${m.touchPoints}` : "t0") : "tu";
    const refreshBucket = Number(m.refreshHz || 0) > 0 ? `r${Number(m.refreshHz)}` : "ru";
    const arch = String(m.arch || "").toLowerCase();
    const exactRaw = [plat, arch, disp.physical, gpuSig, cores, memory, touchBucket, refreshBucket, mobileModel].join("|");
    hardwareHash = shortHash("HW", exactRaw);
  }

  const hasSimilarSignal = Boolean(disp.physical && (cores > 0 || memory > 0 || gpuSig || plat === "ios" || plat === "ipados"));
  const similarRaw = [plat, String(item.deviceType || ""), disp.physical, cores, memory].join("|");
  const similarHash = hasSimilarSignal ? shortHash("SIM", similarRaw) : "";
  return { hardwareHash, similarHash };
};

/** 交叉检验硬件、系统默认字体、语音包与 UA 一致性，输出风控异常标签 */
export const detectHardwareAnomalies = (telemetry = {}) => {
  const m = telemetry.clientMeta || {};
  const ua = String(telemetry.ua || telemetry.userAgent || "");
  const flags = [];
  if (m.webdriver === true) flags.push("自动化浏览器");
  const gpuInfo = decodeGpuHardware(m.gpu, m.webgpu);
  if (gpuInfo.isVirtual) flags.push("虚拟机/软件渲染");

  const isAppleMobileUa = /iPhone|iPad|iPod/i.test(ua);
  const isAppleAnyUa = /iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(ua);
  const isWinUa = /Windows NT/i.test(ua);
  const navPlat = String(m.navPlatform || "");
  const gpuVendor = gpuInfo.vendor;
  const fonts = Array.isArray(m.osFonts) ? m.osFonts : [];
  const voice = String(m.voiceFamily || "");

  const conflictApple = isAppleMobileUa && (["Intel", "NVIDIA", "AMD"].includes(gpuVendor) || /^Win/i.test(navPlat));
  const conflictWin = isWinUa && gpuVendor === "Apple";
  const conflictMobile = /Mobile|Android/i.test(ua) && !/iPad|Tablet/i.test(ua)
    && m.anyPointer === "fine" && m.touchPoints === 0 && /^(\d+)x/.test(String(m.screen || ""))
    && Number(String(m.screen).split("x")[0]) >= 1280;
  const conflictWinFont = isWinUa && fonts.includes("PingFang SC") && !fonts.includes("Segoe UI") && !fonts.includes("Microsoft YaHei");
  const conflictAppleFont = isAppleAnyUa && fonts.includes("Segoe UI") && !fonts.includes("PingFang SC");
  const conflictWinVoice = isWinUa && /\bApple\b/.test(voice) && !/\bWindows\b/.test(voice);
  const conflictAppleVoice = isAppleAnyUa && /\bWindows\b/.test(voice) && !/\bApple\b/.test(voice);

  if (conflictApple || conflictWin || conflictMobile || conflictWinFont || conflictAppleFont || conflictWinVoice || conflictAppleVoice) {
    flags.push("终端指纹矛盾");
  }
  return [...new Set(flags)];
};

/** 生成脱敏纯硬件特征快照（不含账号、姓名、IP、代理链） */
export const buildHardwareSnapshot = (item = {}) => {
  const m = item.clientMeta || {};
  const disp = computePhysicalDisplay(m.screen, m.dpr);
  const gpuInfo = decodeGpuHardware(m.gpu, m.webgpu);
  const hashes = computeHardwareHashes(item);
  return {
    deviceId: String(item.deviceId || ""),
    capturedAt: String(item.createdAt || item.lastSeenAt || item.capturedAt || ""),
    metaVer: Number(m.metaVer || 0),
    deviceType: String(item.deviceType || ""),
    deviceModel: String(item.deviceModel || ""),
    osDetail: String(item.osDetail || ""),
    browserDetail: String(item.browserDetail || ""),
    userAgent: String(item.userAgent || item.ua || ""),
    hardwareHash: hashes.hardwareHash,
    similarHash: hashes.similarHash,
    display: disp,
    availScreen: String(m.availScreen || ""),
    viewport: String(m.viewport || ""),
    outerWindow: String(m.outerWindow || ""),
    winPos: String(m.winPos || ""),
    vpScale: Number(m.vpScale || 0),
    displayMode: String(m.displayMode || ""),
    colorDepth: Number(m.colorDepth || 0),
    isExtended: typeof m.isExtended === "boolean" ? m.isExtended : null,
    refreshHz: Number(m.refreshHz || 0),
    colorGamut: String(m.colorGamut || ""),
    hdr: typeof m.hdr === "boolean" ? m.hdr : null,
    touchPoints: typeof m.touchPoints === "number" ? m.touchPoints : null,
    pointer: String(m.pointer || ""),
    anyPointer: String(m.anyPointer || ""),
    hover: String(m.hover || ""),
    cores: Number(m.cores || 0),
    memory: Number(m.memory || 0),
    jsHeapLimitMb: Number(m.jsHeapLimitMb || 0),
    storageQuotaGb: Number(m.storageQuotaGb || 0),
    incognitoHint: Boolean(m.incognitoHint),
    platform: String(m.platform || ""),
    platformVersion: String(m.platformVersion || ""),
    arch: String(m.arch || ""),
    bitness: String(m.bitness || ""),
    formFactors: Array.isArray(m.formFactors) ? m.formFactors : [],
    modelHint: String(m.model || ""),
    gpuRaw: String(m.gpu || ""),
    gpuAlt: String(m.gpuAlt || ""),
    gpuVendor: String(m.gpuVendor || gpuInfo.vendor || ""),
    gpuDecoded: gpuInfo.label,
    gpuPciId: gpuInfo.pciId,
    gpuMaxTex: Number(m.gpuMaxTex || 0),
    gpuMaxRb: Number(m.gpuMaxRb || 0),
    gpuMaxVp: String(m.gpuMaxVp || ""),
    gpuTexUnits: Number(m.gpuTexUnits || 0),
    gpuGlsl: String(m.gpuGlsl || ""),
    webgl2: typeof m.webgl2 === "boolean" ? m.webgl2 : null,
    webgpu: String(m.webgpu || ""),
    audioChannels: Number(m.audioChannels || 0),
    audioSampleRate: Number(m.audioSampleRate || 0),
    codecs: Array.isArray(m.codecs) ? m.codecs : [],
    battery: m.battery && typeof m.battery === "object" ? m.battery : null,
    osFonts: Array.isArray(m.osFonts) ? m.osFonts : [],
    voiceFamily: String(m.voiceFamily || ""),
    hostApp: String(m.hostApp || ""),
    acceptLang: String(m.acceptLang || ""),
    acceptEncoding: String(m.acceptEncoding || ""),
    secFetch: String(m.secFetch || ""),
    httpVersion: String(m.httpVersion || ""),
    timezone: String(m.timezone || ""),
    languages: Array.isArray(m.languages) ? m.languages : (m.lang ? [m.lang] : []),
    webdriver: typeof m.webdriver === "boolean" ? m.webdriver : null,
    anomalies: detectHardwareAnomalies(item)
  };
};

const isNormalizedSnapshot = (item) => Boolean(item && typeof item === "object" && !item.clientMeta && item.display && typeof item.display === "object");

/** 生成可直接发送给 ChatGPT / Gemini / 站内 AI 的脱敏硬件研判提示词模板 */
export const buildDeviceIdentifyPrompt = (item = {}) => {
  const snap = isNormalizedSnapshot(item) ? item : buildHardwareSnapshot(item);
  return buildDeviceIdentifyPromptFromSnapshot(snap);
};

const extractJsonAny = (rawText) => {
  const s = String(rawText || "").trim();
  if (!s) return null;
  const fenced = [...s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1].trim()).filter(Boolean);
  for (let i = fenced.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(fenced[i]);
      if (parsed && typeof parsed === "object") return parsed;
    } catch { /* try next */ }
  }
  const firstArr = s.indexOf("[");
  const lastArr = s.lastIndexOf("]");
  const firstObj = s.indexOf("{");
  const lastObj = s.lastIndexOf("}");
  const candidates = [];
  if (firstObj >= 0 && lastObj > firstObj) candidates.push(s.slice(firstObj, lastObj + 1));
  if (firstArr >= 0 && lastArr > firstArr) candidates.push(s.slice(firstArr, lastArr + 1));
  candidates.sort((a, b) => b.length - a.length);
  for (const seg of candidates) {
    try {
      const parsed = JSON.parse(seg);
      if (parsed && typeof parsed === "object") return parsed;
    } catch { /* ignore */ }
  }
  return null;
};

const normalizeConfidence = (val) => {
  const s = String(val || "").trim().toLowerCase();
  if (/^(高|high|确定|确信)/.test(s)) return "高";
  if (/^(低|low|弱|仅供参考)/.test(s)) return "低";
  return "中";
};

const normalizeSingleProfileObject = (obj) => {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { error: "模板条目格式无效" };
  }
  const primaryModel = String(obj.primaryModel || obj.model || obj.deviceModel || "").trim().slice(0, 120);
  if (!primaryModel) return { error: "模板缺少 primaryModel（主推断机型）字段" };
  const rawCands = Array.isArray(obj.candidates) ? obj.candidates : [];
  const candidates = rawCands.slice(0, 12).map((c) => {
    if (typeof c === "string") return { model: c.trim().slice(0, 120), match: "中", note: "" };
    return {
      model: String(c?.model || c?.name || "").trim().slice(0, 120),
      match: normalizeConfidence(c?.match || c?.confidence || "中"),
      note: String(c?.note || c?.reason || c?.diff || "").trim().slice(0, 400)
    };
  }).filter((c) => c.model);
  const sp = obj.specs && typeof obj.specs === "object" ? obj.specs : {};
  const hwHashRaw = String(obj.hardwareHash || "").trim().toUpperCase();
  const simHashRaw = String(obj.similarHash || "").trim().toUpperCase();
  return {
    data: {
      schema: DEVICE_PROFILE_SCHEMA,
      deviceId: String(obj.deviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24),
      hardwareHash: /^HW-[A-F0-9]{8,24}$/.test(hwHashRaw) ? hwHashRaw : "",
      similarHash: /^SIM-[A-F0-9]{8,24}$/.test(simHashRaw) ? simHashRaw : "",
      primaryModel,
      brand: String(obj.brand || "").trim().slice(0, 48),
      category: String(obj.category || "").trim().slice(0, 32),
      confidence: normalizeConfidence(obj.confidence),
      candidates,
      specs: {
        cpu: String(sp.cpu || "").trim().slice(0, 320),
        gpu: String(sp.gpu || "").trim().slice(0, 320),
        display: String(sp.display || "").trim().slice(0, 360),
        memory: String(sp.memory || "").trim().slice(0, 240)
      },
      riskNote: String(obj.riskNote || "").trim().slice(0, 1000),
      summary: String(obj.summary || "").trim().slice(0, 1000)
    }
  };
};

/** 容错解析外部 AI 或站内 AI 返回的单条设备机型研判模板 */
export const parseAiDeviceProfilePayload = (input) => {
  const raw = typeof input === "string" ? extractJsonAny(input) : input;
  if (!raw || typeof raw !== "object") {
    return { error: "未能从粘贴内容中识别到有效的 JSON 模板，请确认包含 AI 输出的 JSON 代码块" };
  }
  const obj = Array.isArray(raw)
    ? raw[0]
    : (Array.isArray(raw.items) ? raw.items[0] : raw);
  return normalizeSingleProfileObject(obj);
};

/** 容错解析外部 AI 返回的批量多设备研判模板（兼容数组、{items:[...]} 或单个对象） */
export const parseAiDeviceProfilesBatchPayload = (input) => {
  const raw = typeof input === "string" ? extractJsonAny(input) : input;
  if (!raw || typeof raw !== "object") {
    return { error: "未能从粘贴内容中识别到有效的批量 JSON 模板，请确认包含 AI 输出的 JSON 代码块" };
  }
  const list = Array.isArray(raw)
    ? raw
    : (Array.isArray(raw.items) ? raw.items : (Array.isArray(raw.profiles) ? raw.profiles : (Array.isArray(raw.devices) ? raw.devices : [raw])));
  if (!list.length) return { error: "批量模板中没有任何设备条目" };
  const items = [];
  const errors = [];
  const seenIds = new Set();
  const duplicateDeviceIds = [];
  for (let i = 0; i < Math.min(list.length, 100); i += 1) {
    const res = normalizeSingleProfileObject(list[i]);
    if (res.error) errors.push(`第 ${i + 1} 项：${res.error}`);
    else if (!res.data.deviceId) errors.push(`第 ${i + 1} 项 (${res.data.primaryModel})：缺少 deviceId`);
    else if (seenIds.has(res.data.deviceId)) {
      duplicateDeviceIds.push(res.data.deviceId);
      errors.push(`第 ${i + 1} 项 (${res.data.deviceId})：重复的 deviceId，已跳过重复条目`);
    } else {
      seenIds.add(res.data.deviceId);
      items.push(res.data);
    }
  }
  if (!items.length) return { error: errors[0] || "未解析到包含有效 deviceId 与 primaryModel 的设备条目" };
  return { items, errors, duplicateDeviceIds: [...new Set(duplicateDeviceIds)] };
};

/** 复用系统内置 OpenAI 兼容配置进行站内一键 AI 设备研判 */
export const identifyDeviceWithAi = async (cfg, item) => {
  const prompt = buildDeviceIdentifyPrompt(item);
  const raw = await callChatMessages(cfg, [
    { role: "system", content: "你是硬件规格与浏览器终端画像分析专家。请区分浏览器观测值与设备原厂配置，考虑外接显示器/显卡与采样偏差，并严格在回复末尾输出合法的 JSON 代码块。" },
    { role: "user", content: prompt }
  ], { timeoutMs: 90000 });
  const parsed = parseAiDeviceProfilePayload(raw);
  if (parsed.error) return { error: `${parsed.error}（AI 原始回复已返回，可复制微调）`, raw };
  return { profile: parsed.data, raw };
};
