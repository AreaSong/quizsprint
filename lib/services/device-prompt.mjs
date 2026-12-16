/** 脱敏终端硬件研判提示词构建（动态证据权重、外设/历史数据兼容、v1 标准 JSON 输出） */
export const DEVICE_PROFILE_SCHEMA = "quizsprint-device-profile/v1";
export const DEVICE_PROFILE_BATCH_SCHEMA = "quizsprint-device-profiles-batch/v1";

const fmtYesNo = (v, yes = "支持", no = "不支持") => (v === null || v === undefined ? "未采集" : (v ? yes : no));

const fmtTriBool = (v, yes = "支持", no = "未检测到") => (v === null || v === undefined ? "未采集" : (v ? yes : no));

const fmtExtendedDisplay = (v) => {
  if (v === null || v === undefined) return "未采集";
  return v ? "检测到扩展多屏" : "未检测到";
};

const fmtTouchText = (touchPoints) => {
  if (touchPoints === null || touchPoints === undefined) return "未采集（历史记录）";
  return touchPoints > 0 ? `当前报告 ${touchPoints} 点触控` : "当前报告触控点数为 0";
};

const fmtBatteryText = (bat) => {
  if (!bat || typeof bat !== "object") return "未采集 / 浏览器未暴露";
  if (bat.desktopLike) {
    return `恒定满电充电中 (${bat.level}% · 疑似台式机/长期插电，亦可能是 UPS 或模拟电池)`;
  }
  return `${bat.charging ? "充电中" : "电池供电"} · 电量 ${bat.level}%`;
};

const fmtDisplayLine = (s) => {
  const logical = s.display?.logical || "未采集";
  const dpr = s.display?.dpr ? `DPR ${s.display.dpr}（系统缩放与页面缩放未独立验证）` : "DPR 未采集";
  const physical = s.display?.physical || "未采集";
  const ratio = s.display?.ratio || "-";
  return `- 屏幕分辨率：逻辑 ${logical} @ ${dpr} → 推算当前显示像素 ${physical}（比例 ${ratio}）`;
};

const fmtCaptureMeta = (s) => {
  const t = s.capturedAt ? String(s.capturedAt).replace("T", " ").slice(0, 19) : "未记录";
  const ver = Number(s.metaVer || 0) >= 2 ? `v${s.metaVer}（高精度 DPR）` : "v1/历史版（DPR 可能存在 1 位小数舍入）";
  return `${t} / 采集器 ${ver}`;
};

const PROMPT_RULES = [
  "你是一位精通电脑、手机、平板、硬件规格数据库与浏览器指纹分析的专家。请根据以下脱敏后的浏览器终端硬件特征，联网或结合可靠硬件规格库进行综合分析。",
  "",
  "## 一、识别原则",
  "1. 区分浏览器实际观测值、硬件规格推断值与整机型号推断值，不得将浏览器报告的参数直接等同于设备原厂硬件配置。",
  "2. 按设备类型动态调整证据权重：优先依据明确型号码、WebGL 渲染器/PCI ID、CPU 架构与系统平台做核心匹配；Windows/Linux 的显示参数通常为弱证据；Android/iPhone/iPad 的屏幕分辨率、DPR 与 GPU/SoC 组合具较高型号筛选价值，但不得仅凭分辨率锁定单一机型。",
  "3. 必须考虑以下非原厂配置及检测偏差：",
  "   - 外接显示器、合盖仅用外接单屏、屏幕更换、非原生分辨率、页面/系统缩放及刷新率采样误差；",
  "   - 外接显卡（eGPU）、混合显卡/独显直连、GPU 直通、软件渲染、远程桌面及云计算环境；",
  "   - 内存升级、CPU 核心禁用、线程限制、虚拟机资源分配及浏览器隐私保护；",
  "   - UA 修改、浏览器指纹伪装、设备模拟及自动化工具。",
  "4. 屏幕分辨率、刷新率、色域、触控、内存等可变参数不得作为排除整机型号的唯一依据。扩展多屏状态未检测到不代表没有外接显示器，formFactors=Desktop 不代表一定是台式机，webdriver=false 不代表一定不存在自动化。",
  "5. 按正常使用场景优先推断；没有明确证据时，不得将外接显卡、虚拟化或指纹伪造认定为事实，也不得过度放大低概率情况。",
  "",
  "## 二、机型匹配与置信度规则",
  "1. 给出证据支持下最可能的设备型号、品牌与设备形态，并尽量列出可核实的合理候选机型（优先原厂配置吻合机型，其次列出核心硬件吻合、需用外接屏或升级解释差异的机型）。",
  "2. 不得虚构机型、年份或不存在的 CPU/GPU 组合；每条候选说明控制在 1 句话内（指出吻合依据与关键差异）；通用 Windows 硬件不得为凑候选数量罗列缺乏区分依据的品牌型号，没有可靠候选时 candidates 设为空数组。",
  "3. confidence 表示【整机型号识别置信度】而非单项 GPU 置信度：",
  "   - 高：存在明确型号标识，或多项相对独立且具高区分度的证据可靠锁定具体机型；",
  "   - 中：核心硬件高度吻合且候选范围较小，但仍存在年份/配置/同模具差异；",
  "   - 低：仅能确定设备形态、硬件系列或存在大量相似机型，无法可靠锁定品牌及具体型号。",
  "4. 证据不足时使用简洁通用名称（如“iPad”“Windows 笔记本”“RTX 4060 游戏笔记本”），品牌不明确填“未知”，不要强行绑定型号或年份。",
  "",
  "## 三、输出要求",
  "1. 先用简洁中文给出识别结论、候选机型及关键不确定因素。",
  "2. specs.cpu / gpu / display / memory 保持精炼短参数（各约 12~30 字，直接写硬件名，勿加无意义推断前缀）：gpu 写当前检测到的图形渲染器（不默认内置），display 写当前观测显示模式（不默认内置/原生），memory 写浏览器报告容量档位及必要说明。",
  "3. riskNote 简洁说明真实异常、矛盾及必要的外设/虚拟化可能性，区分“已发现异常”与“无法排除”；summary 用一句话概括设备画像及进一步识别所缺关键证据。",
  "4. 在回复【最后】严格输出下方 JSON 代码块（字段名、类型与 schema 不可更改，勿加注释、省略号或尾随逗号，便于系统一键导入建档）。",
  "",
  "## 四、数据兼容与证据校验规则",
  "1. 考虑历史数据精度丢失、DPR 1 位小数舍入（如 1.3 可能来自 1.25、1.8 可能来自 1.75）、页面缩放及推算误差；非标准推算分辨率应优先检查合理舍入误差，不得直接判为特殊屏幕或异常设备，也不得擅自覆盖原始观测值。",
  "2. 结合浏览器版本、内置 WebView 与采集时间/版本解释 API 特征（如旧版 Chromium 内存档位封顶 8GB，Chrome 147+ 桌面端支持 2/4/8/16/32GB，实际物理内存仍可能高于报告档位）；未采集、不支持、空值与明确检测为否必须严格区别处理。",
  "3. WebGL、PCI ID 与 WebGPU 可能来自同一图形适配器，不得视为多项完全独立的证据；单一渲染器不代表整机全部已安装 GPU（混合显卡可能存在未激活的核显或独显）。",
  "4. 硬件特征签名相同不代表同一台物理设备，签名不同也不代表不同物理设备；外接显示器、外接显卡、硬件升级属于正常使用场景，不应直接归类为安全风险，仅在存在明确异常证据时才标注风险。"
];

/** 基于已归一化的硬件快照生成脱敏 AI 研判提示词（单源头供站内 AI 与后端接口复用） */
export const buildDeviceIdentifyPromptFromSnapshot = (s = {}) => {
  const lines = [
    ...PROMPT_RULES,
    "",
    "【终端脱敏硬件特征】",
    `- 设备指纹 ID：${s.deviceId || "未知"}`,
    `- 采集时间与版本：${fmtCaptureMeta(s)}`,
    `- 浏览器硬件特征签名：${s.hardwareHash || "未生成"}`,
    `- 系统与浏览器：${[s.osDetail, s.browserDetail].filter(Boolean).join(" · ") || "未知"}`,
    `- Client Hints：platform=${s.platform || "-"} / ver=${s.platformVersion || "-"} / arch=${s.arch || "-"} ${s.bitness ? `${s.bitness}bit` : ""} / model=${s.modelHint || "-"} / formFactors=${(s.formFactors || []).join(",") || "-"}`,
    fmtDisplayLine(s),
    `- 窗口与多屏：可用区 ${s.availScreen || "-"} / 视口 ${s.viewport || "-"} / 窗口 ${s.outerWindow || "-"} / 坐标 ${s.winPos || "-"} / 色深 ${s.colorDepth ? `${s.colorDepth}bit` : "-"} / 扩展多屏状态：${fmtExtendedDisplay(s.isExtended)}`,
    `- 屏幕素质：估算刷新率 ${s.refreshHz ? `${s.refreshHz}Hz` : "未采集"} / 色域 ${s.colorGamut || "未采集"} / HDR：${fmtTriBool(s.hdr, "支持", "未检测到")}${s.displayMode ? ` / 模式 ${s.displayMode}` : ""}`,
    `- 触控与输入：${fmtTouchText(s.touchPoints)} / pointer=${s.pointer || "-"} / any-pointer=${s.anyPointer || "-"} / hover=${s.hover || "-"}`,
    `- CPU、内存与存储：${s.cores ? `${s.cores} 逻辑线程` : "未采集"} / 浏览器报告内存档位 ${s.memory ? `${s.memory}GB` : "未采集"}${s.jsHeapLimitMb ? ` / JS堆上限 ${s.jsHeapLimitMb}MB` : ""}${s.storageQuotaGb ? ` / 存储配额 ${s.storageQuotaGb}GB${s.incognitoHint ? "(疑似无痕模式)" : ""}` : ""}`,
    `- WebGL 当前渲染器：${s.gpuRaw || "未采集"}${s.gpuPciId ? `（PCI ID: ${s.gpuPciId}）` : ""}${s.gpuDecoded ? ` / 初步解码：${s.gpuDecoded}` : ""}${s.gpuAlt ? ` / 异构电源偏好渲染器：${s.gpuAlt}` : ""}`,
    `- WebGPU 与图形上限：${s.webgpu || "未采集"} / WebGL2=${fmtYesNo(s.webgl2)} / MaxTex=${s.gpuMaxTex || "-"} / MaxRB=${s.gpuMaxRb || "-"} / MaxVP=${s.gpuMaxVp || "-"} / TexUnits=${s.gpuTexUnits || "-"}`,
    `- 编解码与音频：浏览器报告的硬件解码能力 ${(s.codecs || []).join(", ") || "未采集"} / 音频 ${s.audioChannels || "-"}声道 ${s.audioSampleRate ? `${s.audioSampleRate}Hz` : ""}`,
    `- 系统默认字体与语音家族：OS字体 ${(s.osFonts || []).join(", ") || "未采集"} / 系统语音 ${s.voiceFamily || "未采集"}${s.hostApp ? ` / 宿主 ${s.hostApp}` : ""}`,
    `- 电池与电源形态：${fmtBatteryText(s.battery)}`,
    `- 时区、语言与 HTTP 特征：${s.timezone || "未采集"} / ${(s.languages || []).join(", ") || "未采集"}${s.httpVersion ? ` / HTTP/${s.httpVersion}` : ""}${s.acceptEncoding ? ` / Enc=${s.acceptEncoding}` : ""}${s.secFetch ? ` / Fetch=${s.secFetch}` : ""}`,
    `- 自动化/异常检测：webdriver=${s.webdriver === null || s.webdriver === undefined ? "未采集" : (s.webdriver ? "true" : "false")} / 系统标记：${(s.anomalies || []).join("、") || "无"}`,
    `- 原始 UA：${s.userAgent || "未采集"}`,
    "",
    "【请严格在回复末尾输出以下 JSON 代码块（仅输出合法 JSON，勿加注释）】",
    "```json",
    JSON.stringify({
      schema: DEVICE_PROFILE_SCHEMA,
      deviceId: s.deviceId || "",
      primaryModel: "具体机型或通用设备名称（如 华为 MateBook 14s 2023 或 RTX 4060 游戏笔记本）",
      brand: "品牌名或未知（如 华为 / 苹果 / 联想 / 未知）",
      category: "笔记本电脑 / 台式机 / 手机 / 平板 / 虚拟机 / 其他",
      confidence: "高 或 中 或 低（表示整机型号置信度）",
      candidates: [
        { model: "候选机型1", match: "高 或 中 或 低", note: "核心硬件吻合依据及关键差异（1句话）" }
      ],
      specs: {
        cpu: "CPU 型号、系列或线程数（12~30字）",
        gpu: "当前检测到的 GPU 型号与代际（12~30字）",
        display: "当前观测显示分辨率、比例、估算刷新率、色域及触控",
        memory: "浏览器报告内存档位及必要说明"
      },
      riskNote: "已发现异常、矛盾及非原厂/外设/虚拟化可能性（区分已发现与无法排除）",
      summary: "一句话总结设备画像及进一步识别所缺关键证据"
    }, null, 2),
    "```"
  ];
  return lines.join("\n");
};
