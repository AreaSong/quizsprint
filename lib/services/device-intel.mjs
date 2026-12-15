/** 终端硬件特征解码、双级指纹签名（精确复用/近似提示）、风控异常检测与 AI 研判模板工具 */
import crypto from "node:crypto";
import { callChatMessages } from "./ai.mjs";

export const DEVICE_PROFILE_SCHEMA = "quizsprint-device-profile/v1";
export const DEVICE_PROFILE_BATCH_SCHEMA = "quizsprint-device-profiles-batch/v1";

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
  const scale = Number(dpr) > 0 ? Math.round(Number(dpr) * 100) / 100 : 1;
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
    hdr: Boolean(m.hdr),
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
    webdriver: Boolean(m.webdriver),
    anomalies: detectHardwareAnomalies(item)
  };
};

const fmtYesNo = (v, yes = "支持", no = "不支持") => (v === null || v === undefined ? "未采集" : (v ? yes : no));

/** 生成可直接发送给 ChatGPT / Gemini / 站内 AI 的脱敏硬件研判提示词模板 */
export const buildDeviceIdentifyPrompt = (item = {}) => {
  const s = buildHardwareSnapshot(item);
  const batText = s.battery
    ? (s.battery.desktopLike ? `恒定满电充电中 (${s.battery.level}% · 高度疑似台式机/长期插电)` : `${s.battery.charging ? "充电中" : "电池供电"} · 电量 ${s.battery.level}%`)
    : "未采集 / 浏览器未暴露";
  const touchText = s.touchPoints === null ? "未采集（历史记录）" : (s.touchPoints > 0 ? `${s.touchPoints} 点触控（支持触控屏）` : "0（不支持触控屏）");
  const lines = [
    "你是一位精通电脑、手机、平板硬件规格与浏览器指纹分析的专家。请根据以下脱敏后的浏览器终端硬件特征，联网或结合硬件规格库综合分析：",
    "1. 给出最可能的主推断机型，以及**全部符合条件的候选机型列表**（如不同年份款/相近尺寸/同模具型号），每条候选说明控制在 1 句核心差异内；若缺少 GPU 与物理分辨率导致无法细分具体型号，请诚实将 confidence 设为“低”并用简洁形态命名（如 iPad），不要编造年份；",
    "2. specs.cpu / gpu / display / memory 请写**精炼短参数**（各 12~30 字，直接写硬件名不要反复加“候选/推断”前缀），summary 与 riskNote 简洁明确；",
    "3. 请在回复**最后**严格按下方 JSON 模板输出一个 ```json``` 代码块（字段名不可更改，便于系统一键导入建档）。",
    "",
    "【终端脱敏硬件特征】",
    `- 设备指纹 ID：${s.deviceId || "未知"}`,
    `- 硬件签名：${s.hardwareHash || "未生成"}`,
    `- 系统与浏览器：${[s.osDetail, s.browserDetail].filter(Boolean).join(" · ") || "未知"}`,
    `- Client Hints：platform=${s.platform || "-"} / ver=${s.platformVersion || "-"} / arch=${s.arch || "-"} ${s.bitness ? `${s.bitness}bit` : ""} / model=${s.modelHint || "-"} / formFactors=${s.formFactors.join(",") || "-"}`,
    `- 屏幕分辨率：逻辑 ${s.display.logical || "未采集"} @${s.display.dpr || "-"}x（缩放 ${s.display.scalePct || "-"}%）→ 推算物理像素 ${s.display.physical || "未采集"}（比例 ${s.display.ratio || "-"}）`,
    `- 窗口与多屏：可用区 ${s.availScreen || "-"} / 视口 ${s.viewport || "-"} / 窗口 ${s.outerWindow || "-"} / 坐标 ${s.winPos || "-"} / 色深 ${s.colorDepth ? `${s.colorDepth}bit` : "-"} / 外接多屏：${fmtYesNo(s.isExtended, "是", "否")}`,
    `- 屏幕素质：刷新率 ${s.refreshHz ? `${s.refreshHz}Hz` : "未采集"} / 色域 ${s.colorGamut || "未采集"} / HDR：${s.hdr ? "支持" : "未检测到"}${s.displayMode ? ` / 模式 ${s.displayMode}` : ""}`,
    `- 触控与输入：触控点数 ${touchText} / pointer=${s.pointer || "-"} / any-pointer=${s.anyPointer || "-"} / hover=${s.hover || "-"}`,
    `- CPU、内存与存储：${s.cores ? `${s.cores} 逻辑线程` : "未采集"} / 报告内存 ${s.memory ? `${s.memory}GB` : "未采集"}${s.jsHeapLimitMb ? ` / JS堆上限 ${s.jsHeapLimitMb}MB` : ""}${s.storageQuotaGb ? ` / 存储配额 ${s.storageQuotaGb}GB${s.incognitoHint ? "(疑似无痕模式)" : ""}` : ""}`,
    `- WebGL GPU：${s.gpuRaw || "未采集"}${s.gpuPciId ? `（PCI ID: ${s.gpuPciId}）` : ""}${s.gpuDecoded ? ` / 初步解码：${s.gpuDecoded}` : ""}`,
    `- WebGPU 与图形上限：${s.webgpu || "未采集"} / WebGL2=${fmtYesNo(s.webgl2)} / MaxTex=${s.gpuMaxTex || "-"} / MaxRB=${s.gpuMaxRb || "-"} / MaxVP=${s.gpuMaxVp || "-"} / TexUnits=${s.gpuTexUnits || "-"}`,
    `- 编解码与音频：硬解能力 ${s.codecs.join(", ") || "未采集"} / 音频 ${s.audioChannels || "-"}声道 ${s.audioSampleRate ? `${s.audioSampleRate}Hz` : ""}`,
    `- 系统默认字体与语音家族：OS字体 ${s.osFonts.join(", ") || "未采集"} / 系统语音 ${s.voiceFamily || "未采集"}${s.hostApp ? ` / 宿主 ${s.hostApp}` : ""}`,
    `- 电池与电源形态：${batText}`,
    `- 时区、语言与 HTTP 特征：${s.timezone || "未采集"} / ${s.languages.join(", ") || "未采集"}${s.httpVersion ? ` / HTTP/${s.httpVersion}` : ""}${s.acceptEncoding ? ` / Enc=${s.acceptEncoding}` : ""}${s.secFetch ? ` / Fetch=${s.secFetch}` : ""}`,
    `- 自动化/异常检测：webdriver=${s.webdriver ? "true" : "false"} / 系统标记：${s.anomalies.join("、") || "无"}`,
    `- 原始 UA：${s.userAgent || "未采集"}`,
    "",
    "【请严格在回复末尾输出以下 JSON 代码块（仅输出合法 JSON，勿加注释）】",
    "```json",
    JSON.stringify({
      schema: DEVICE_PROFILE_SCHEMA,
      deviceId: s.deviceId || "",
      primaryModel: "最可能的具体机型名称（若有多款高度相近可写主型号或系列，如 华为 MateBook 14s 2023）",
      brand: "品牌名（如 华为 / 苹果 / 联想 / 小米 / 未知）",
      category: "设备形态（笔记本电脑 / 台式机 / 手机 / 平板 / 虚拟机 / 其他）",
      confidence: "高 或 中 或 低",
      candidates: [
        { model: "候选机型1", match: "高", note: "吻合参数与关键区分特征" },
        { model: "候选机型2", match: "中", note: "与主候选的主要差异（如年份/刷新率/触控/显卡）" }
      ],
      specs: {
        cpu: "推断 CPU 型号或系列",
        gpu: "推断 GPU 型号与代际",
        display: "物理分辨率、比例、刷新率、色域与触控摘要",
        memory: "内存容量解读"
      },
      riskNote: "是否存在虚拟机、自动化脚本、云手机或 UA 伪造矛盾",
      summary: "一句话总结设备画像，以及若要进一步区分候选机型还缺什么特征"
    }, null, 2),
    "```"
  ];
  return lines.join("\n");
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
  for (let i = 0; i < Math.min(list.length, 60); i += 1) {
    const res = normalizeSingleProfileObject(list[i]);
    if (res.error) errors.push(`第 ${i + 1} 项：${res.error}`);
    else if (!res.data.deviceId) errors.push(`第 ${i + 1} 项 (${res.data.primaryModel})：缺少 deviceId`);
    else items.push(res.data);
  }
  if (!items.length) return { error: errors[0] || "未解析到包含有效 deviceId 与 primaryModel 的设备条目" };
  return { items, errors };
};

/** 复用系统内置 OpenAI 兼容配置进行站内一键 AI 设备研判 */
export const identifyDeviceWithAi = async (cfg, item) => {
  const prompt = buildDeviceIdentifyPrompt(item);
  const raw = await callChatMessages(cfg, [
    { role: "system", content: "你是硬件与浏览器终端画像分析专家。请严格遵循用户给定的 JSON 模板在回复末尾输出可机读的 JSON 代码块。" },
    { role: "user", content: prompt }
  ], { timeoutMs: 90000 });
  const parsed = parseAiDeviceProfilePayload(raw);
  if (parsed.error) return { error: `${parsed.error}（AI 原始回复已返回，可复制微调）`, raw };
  return { profile: parsed.data, raw };
};
