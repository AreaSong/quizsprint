/** 设备硬件特征前端解码、脱敏 AI 研判模板生成与登录轨迹展开档案渲染 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openFormDialog } from "../../ui/dialog.js";

export const DEVICE_PROFILE_SCHEMA = "quizsprint-device-profile/v1";

const NET_LABELS = {
  public: ["公网", "is-public"],
  private: ["局域网私网", "is-private"],
  loopback: ["本机回环", "is-loopback"],
  cgnat: ["运营商内网", "is-cgnat"],
  link_local: ["链路本地", "is-private"],
  reserved: ["保留地址", ""]
};

const inferNetFallback = (ip = "") => {
  const s = String(ip || "").trim();
  if (!s) return { netType: "", ipVersion: "" };
  const ipVersion = s.includes(":") ? "IPv6" : (/^\d{1,3}(\.\d{1,3}){3}$/.test(s) ? "IPv4" : "");
  if (s === "127.0.0.1" || s === "::1" || s.startsWith("127.")) return { netType: "loopback", ipVersion };
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|fc|fd)/i.test(s)) return { netType: "private", ipVersion };
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(s)) return { netType: "cgnat", ipVersion };
  return { netType: "", ipVersion };
};

export const renderNetPillHtml = (netType = "", ipVersion = "", ip = "") => {
  const fb = (!netType || !ipVersion) ? inferNetFallback(ip) : {};
  const nt = netType || fb.netType || "";
  const iv = ipVersion || fb.ipVersion || "";
  const [label, cls] = NET_LABELS[nt] || [nt ? nt : "未知", ""];
  const ver = iv && iv !== "unknown" ? `${iv} · ` : "";
  return `<span class="net-pill ${cls}">${escapeHtml(`${ver}${label}`)}</span>`;
};

export const renderRiskPillsHtml = (flags = []) =>
  (Array.isArray(flags) ? flags : []).map((f) => `<span class="risk-pill">${escapeHtml(f)}</span>`).join(" ");

export const quickBanIpDialog = async (ip, onDone) => {
  const form = await openFormDialog({
    title: `封禁 IP：${ip}`,
    submitText: "确认封禁",
    fields: [
      { name: "cidr", label: "IP 或 CIDR 网段", value: ip, required: true },
      { name: "durationMinutes", label: "封禁时长（分钟，0 表示永久封禁）", type: "number", value: "60" },
      { name: "reason", label: "封禁原因（可选）", value: "异常访问/手动封禁", placeholder: "如：异常爆破、共享账号" }
    ]
  });
  if (!form) return;
  try {
    await apiRequest("/api/admin/ip-rules", {
      method: "POST",
      body: JSON.stringify({
        ruleType: "blacklist",
        cidr: form.cidr.trim(),
        durationMinutes: Number(form.durationMinutes || 0),
        reason: form.reason.trim()
      })
    });
    showToast(`已封禁 ${form.cidr.trim()}`, "ok");
    await onDone?.();
  } catch (err) {
    showToast(err.message, "bad");
  }
};

const KNOWN_RATIOS = [
  [16, 9, "16:9"], [16, 10, "16:10"], [3, 2, "3:2"], [4, 3, "4:3"],
  [21, 9, "21:9"], [32, 9, "32:9"], [19.5, 9, "19.5:9"], [20, 9, "20:9"],
  [19, 9, "19:9"], [18, 9, "18:9"]
];

export const computePhysicalDisplayLocal = (screen = "", dpr = 1) => {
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
    ratio = hit ? (pw >= ph ? hit[2] : hit[2].split(":").reverse().join(":")) : `${val.toFixed(2)}:1`;
  }
  return { logical: `${lw}×${lh}`, dpr: scale, scalePct: Math.round(scale * 100), physical: `${pw}×${ph}`, ratio };
};

const fmtYesNo = (v, yes = "支持", no = "不支持") => (v === null || v === undefined ? "未采集" : (v ? yes : no));

export const formatBatteryText = (bat) => {
  if (!bat || typeof bat !== "object") return "未采集";
  if (bat.desktopLike) return `恒定满电充电 (${bat.level}% · 疑似台式机/常插电)`;
  return `${bat.charging ? "充电中" : "电池供电"} · ${bat.level}%`;
};

export const formatTouchText = (m = {}) => {
  if (typeof m.touchPoints !== "number") return "未采集（历史记录）";
  const base = m.touchPoints > 0 ? `${m.touchPoints}点触控` : "非触控(0)";
  const ptr = m.anyPointer ? ` / ${m.anyPointer}` : (m.pointer ? ` / ${m.pointer}` : "");
  return `${base}${ptr}`;
};

/** 生成与后端完全一致的脱敏硬件 AI 研判提示词（可直接粘贴发给 ChatGPT / Gemini / Claude） */
export const buildClientAiIdentifyPrompt = (item = {}) => {
  const m = item.clientMeta || {};
  const d = item.hardwareDecoded || {};
  const disp = computePhysicalDisplayLocal(m.screen, m.dpr);
  const phys = d.physicalScreen || disp.physical;
  const ratio = d.aspectRatio || disp.ratio;
  const scalePct = d.scalePct || disp.scalePct;
  const touchText = typeof m.touchPoints === "number"
    ? (m.touchPoints > 0 ? `${m.touchPoints} 点触控（支持触控屏）` : "0（不支持触控屏）")
    : "未采集（历史记录）";
  const langs = Array.isArray(m.languages) && m.languages.length ? m.languages.join(", ") : (m.lang || "未采集");
  const codecs = Array.isArray(m.codecs) && m.codecs.length ? m.codecs.join(", ") : "未采集";
  const formFactors = Array.isArray(m.formFactors) && m.formFactors.length ? m.formFactors.join(", ") : "-";
  const osFonts = Array.isArray(m.osFonts) && m.osFonts.length ? m.osFonts.join(", ") : "未采集";
  const anomalies = Array.isArray(d.anomalies) && d.anomalies.length ? d.anomalies.join("、") : "无";

  return [
    "你是一位精通电脑、手机、平板硬件规格与浏览器指纹分析的专家。请根据以下脱敏后的浏览器终端硬件特征，联网或结合硬件规格库综合分析：",
    "1. 给出最可能的主推断机型，以及**全部符合条件的候选机型列表**（如不同年份款/相近尺寸/同模具型号），每条候选说明控制在 1 句核心差异内；若缺少 GPU 与物理分辨率导致无法细分具体型号，请诚实将 confidence 设为“低”并用简洁形态命名（如 iPad），不要编造年份；",
    "2. specs.cpu / gpu / display / memory 请保持**精炼短参数**（各 12~30 字，直接写硬件名不要反复加“候选/推断”前缀），summary 与 riskNote 简洁明确；",
    "3. 请在回复**最后**严格按下方 JSON 模板输出一个 ```json``` 代码块（字段名不可更改，便于系统一键导入建档）。",
    "",
    "【终端脱敏硬件特征】",
    `- 设备指纹 ID：${item.deviceId || "未知"}`,
    `- 硬件签名：${item.hardwareHash || d.hardwareHash || "未生成"}`,
    `- 系统与浏览器：${[item.osDetail, item.browserDetail].filter(Boolean).join(" · ") || item.device || "未知"}`,
    `- Client Hints：platform=${m.platform || "-"} / ver=${m.platformVersion || "-"} / arch=${m.arch || "-"} ${m.bitness ? `${m.bitness}bit` : ""} / model=${m.model || "-"} / formFactors=${formFactors}`,
    `- 屏幕分辨率：逻辑 ${disp.logical || "未采集"} @${disp.dpr || "-"}x（缩放 ${scalePct || "-"}%）→ 推算物理像素 ${phys || "未采集"}（比例 ${ratio || "-"}）`,
    `- 窗口与多屏：可用区 ${m.availScreen || "-"} / 视口 ${m.viewport || "-"} / 窗口 ${m.outerWindow || "-"} / 坐标 ${m.winPos || "-"} / 色深 ${m.colorDepth ? `${m.colorDepth}bit` : "-"} / 外接多屏：${fmtYesNo(m.isExtended, "是", "否")}`,
    `- 屏幕素质：刷新率 ${m.refreshHz ? `${m.refreshHz}Hz` : "未采集"} / 色域 ${m.colorGamut || "未采集"} / HDR：${m.hdr ? "支持" : "未检测到"}${m.displayMode ? ` / 模式 ${m.displayMode}` : ""}`,
    `- 触控与输入：触控点数 ${touchText} / pointer=${m.pointer || "-"} / any-pointer=${m.anyPointer || "-"} / hover=${m.hover || "-"}`,
    `- CPU、内存与存储：${m.cores ? `${m.cores} 逻辑线程` : "未采集"} / 报告内存 ${m.memory ? `${m.memory}GB` : "未采集"}${m.jsHeapLimitMb ? ` / JS堆上限 ${m.jsHeapLimitMb}MB` : ""}${m.storageQuotaGb ? ` / 存储配额 ${m.storageQuotaGb}GB${m.incognitoHint ? "(疑似无痕)" : ""}` : ""}`,
    `- WebGL GPU：${m.gpu || "未采集"}${d.gpuPciId ? `（PCI ID: ${d.gpuPciId}）` : ""}${d.gpuLabel ? ` / 初步解码：${d.gpuLabel}` : ""}`,
    `- WebGPU 与图形上限：${m.webgpu || "未采集"} / WebGL2=${fmtYesNo(m.webgl2)} / MaxTex=${m.gpuMaxTex || "-"} / MaxRB=${m.gpuMaxRb || "-"} / MaxVP=${m.gpuMaxVp || "-"} / TexUnits=${m.gpuTexUnits || "-"}`,
    `- 编解码与音频：硬解能力 ${codecs} / 音频 ${m.audioChannels || "-"}声道 ${m.audioSampleRate ? `${m.audioSampleRate}Hz` : ""}`,
    `- 系统默认字体与语音家族：OS字体 ${osFonts} / 系统语音 ${m.voiceFamily || "未采集"}${m.hostApp ? ` / 宿主 ${m.hostApp}` : ""}`,
    `- 电池与电源形态：${formatBatteryText(m.battery)}`,
    `- 时区、语言与 HTTP 特征：${m.timezone || "未采集"} / ${langs}${m.httpVersion ? ` / HTTP/${m.httpVersion}` : ""}${m.acceptEncoding ? ` / Enc=${m.acceptEncoding}` : ""}${m.secFetch ? ` / Fetch=${m.secFetch}` : ""}`,
    `- 自动化/异常检测：webdriver=${m.webdriver ? "true" : "false"} / 系统标记：${anomalies}`,
    `- 原始 UA：${item.userAgent || "未采集"}`,
    "",
    "【请严格在回复末尾输出以下 JSON 代码块（仅输出合法 JSON，勿加注释）】",
    "```json",
    JSON.stringify({
      schema: DEVICE_PROFILE_SCHEMA,
      deviceId: item.deviceId || "",
      primaryModel: "最可能的具体机型名称（如 华为 MateBook 14s 2023）",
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
  ].join("\n");
};

/** 容错预览解析用户粘贴的 AI 回复（便于保存前实时确认） */
export const previewParsedAiText = (rawText = "") => {
  const s = String(rawText || "").trim();
  if (!s) return null;
  const fenced = [...s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1].trim()).filter(Boolean);
  let obj = null;
  for (let i = fenced.length - 1; i >= 0; i -= 1) {
    try {
      const p = JSON.parse(fenced[i]);
      if (p && typeof p === "object" && !Array.isArray(p)) { obj = p; break; }
    } catch { /* ignore */ }
  }
  if (!obj) {
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { obj = JSON.parse(s.slice(start, end + 1)); } catch { /* ignore */ }
    }
  }
  if (!obj || typeof obj !== "object") return { error: "未检测到合法 JSON 代码块，请粘贴 AI 回复末尾的 JSON 模板" };
  const primaryModel = String(obj.primaryModel || obj.model || "").trim();
  if (!primaryModel) return { error: "JSON 缺少 primaryModel（主推断机型）字段" };
  return {
    data: {
      primaryModel,
      brand: String(obj.brand || "").trim(),
      category: String(obj.category || "").trim(),
      confidence: String(obj.confidence || "中").trim(),
      candidates: Array.isArray(obj.candidates) ? obj.candidates : [],
      specs: obj.specs && typeof obj.specs === "object" ? obj.specs : {},
      riskNote: String(obj.riskNote || "").trim(),
      summary: String(obj.summary || "").trim()
    }
  };
};

/** 列表紧凑展示时自动剥离括号内冗长配置细项（如 "(M4 Pro 12核CPU / ...)"），悬停/弹窗看完整名 */
const shortenModelLabel = (model = "") => {
  const full = String(model || "").trim();
  if (!full) return "";
  const stripped = full.replace(/\s*[（(][^）)]*[）)]\s*$/g, "").trim();
  const base = stripped.length >= 4 ? stripped : full;
  return base.length > 26 ? `${base.slice(0, 25)}…` : base;
};

/** 渲染列表行/在线会话中显示的已建档机型小徽标（按置信度分色，去掉冗长“复用·”字样，悬停触发 60ms 悬浮卡） */
export const renderProfileBadgeHtml = (item = {}, { showTime = false, clickable = false, compact = false } = {}) => {
  const p = item.deviceProfile;
  if (!p?.primaryModel) return "";
  const isReuse = p.matchType === "exact_hardware";
  const recStr = formatShanghaiDateTime(p.recordedAt) || p.recordedAt || "-";
  const isLow = p.confidence === "低" || /^(?:未知|暂定|无法)/.test(p.primaryModel);
  const confCls = isLow ? "dp-badge--low" : (p.confidence === "高" ? "dp-badge--high" : "dp-badge--mid");
  const displayName = compact ? shortenModelLabel(p.primaryModel) : p.primaryModel;
  const reuseSym = isReuse ? '<span class="dp-badge-sym" aria-hidden="true">≈</span>' : "";
  const shortTime = showTime && recStr !== "-" ? `<span class="dp-badge-time"> · ${escapeHtml(recStr.slice(5, 16))}</span>` : "";
  const inner = `${reuseSym}<span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(displayName)}</span>${shortTime}`;
  const tipKey = item.id || item.deviceId || p.deviceId || "";
  const cls = `dp-badge ${confCls}${isReuse ? " dp-badge--reuse" : ""}${compact ? " dp-badge--compact" : ""}${clickable ? " dp-badge-btn js-dp-view" : ""} js-dp-tip-trigger`;
  if (clickable && tipKey) {
    return `<button type="button" class="${cls}" data-lid="${escapeHtml(item.id || "")}" data-dp-tip-key="${escapeHtml(tipKey)}" aria-label="${escapeHtml(p.primaryModel)}">${inner}</button>`;
  }
  return `<span class="${cls}" data-dp-tip-key="${escapeHtml(tipKey)}" tabindex="0">${inner}</span>`;
};

const formatGpuShort = (raw = "") => {
  const s = String(raw || "").trim();
  if (!s) return "";
  const metal = s.match(/ANGLE Metal Renderer:\s*([^,)]+)/i);
  if (metal) return metal[1].trim().slice(0, 32);
  const cleaned = s
    .replace(/^ANGLE\s*\([^,]+,\s*/i, "")
    .replace(/\s*\(0x[0-9a-f]+\)/gi, "")
    .replace(/\s*Direct3D\d+.*$/i, "")
    .replace(/\)$/, "")
    .trim();
  return (cleaned || s).slice(0, 32);
};

const PHY_NET_LABELS = {
  wifi: "Wi-Fi",
  ethernet: "有线宽带",
  cellular: "移动流量",
  bluetooth: "蓝牙共享",
  wimax: "无线宽带"
};

const ECT_NET_LABELS = {
  "4g": "高速网络 (4G+)",
  "3g": "中速/高延迟 (3G档)",
  "2g": "弱网 (2G档)",
  "slow-2g": "极弱网 (2G档)"
};

/** 将浏览器 Network Information API 返回的等效速度分档（最高封顶 4g）转译为直观中文标签 */
export const formatClientNetGrade = (raw = "") => {
  const s = String(raw || "").trim().toLowerCase();
  if (!s || s === "unknown" || s === "未知") return "未知";
  if (s.includes(":")) {
    const [phy, ect] = s.split(":");
    const pLabel = PHY_NET_LABELS[phy] || phy;
    const eShort = ect === "4g" ? "高速" : (ect === "3g" ? "高延迟" : (ect ? "弱网" : ""));
    return eShort ? `${pLabel} · ${eShort}` : pLabel;
  }
  if (PHY_NET_LABELS[s]) return PHY_NET_LABELS[s];
  if (ECT_NET_LABELS[s]) return ECT_NET_LABELS[s];
  return s.toUpperCase();
};

export const renderDeviceGovBadgeHtml = (gov) => {
  if (!gov || (!gov.trustLevel && !gov.adminNote)) return "";
  const lvl = gov.trustLevel || "";
  const baseLabel = gov.trustLabel || (gov.adminNote ? "备注" : "");
  const text = gov.adminNote ? (baseLabel && baseLabel !== "备注" ? `${baseLabel} · ${gov.adminNote}` : gov.adminNote) : baseLabel;
  const cls = lvl ? `dp-gov-badge--${lvl}` : "";
  const title = lvl === "shared_lab"
    ? "公共机房/公用终端：自动免除同设备多号误报"
    : (lvl === "high_risk" ? "高危重点关注设备：登录将标红并推送安全告警" : (gov.adminNote || baseLabel));
  return `<span class="dp-gov-badge ${cls}" title="${escapeHtml(title)}">${escapeHtml(text.slice(0, 22))}</span>`;
};

/** 供在线会话、多端弹窗与用户安全画像复用的终端设备摘要渲染（含已建档机型徽标与治理标签） */
export const formatDetailedDeviceHtml = (item) => {
  const titleParts = [item.deviceModel, item.osDetail, item.browserDetail].filter(Boolean);
  const main = titleParts.length ? titleParts.join(" · ") : (item.device || "-");
  const m = item.clientMeta || {};
  const d = item.hardwareDecoded || {};
  const gpu = formatGpuShort(m.gpu);
  const badgeHtml = renderProfileBadgeHtml(item, { showTime: true, clickable: true, compact: true });
  const govHtml = renderDeviceGovBadgeHtml(item.deviceGovernance);
  const extras = [
    item.deviceId ? `ID:${item.deviceId}` : "",
    d.physicalScreen ? `${d.physicalScreen}${d.aspectRatio ? `(${d.aspectRatio})` : ""}` : (m.screen ? `${m.screen}${m.dpr ? `@${m.dpr}x` : ""}` : ""),
    m.refreshHz ? `${m.refreshHz}Hz` : "",
    typeof m.touchPoints === "number" && m.touchPoints > 0 ? "触屏" : "",
    m.netType ? formatClientNetGrade(m.netType) : "",
    gpu
  ].filter(Boolean);
  return `
    <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
      <span>${escapeHtml(main)}</span>
      ${badgeHtml}
      ${govHtml}
    </div>
    ${extras.length ? `<div class="dev-meta-line">${escapeHtml(extras.join(" · "))}</div>` : ""}
  `;
};

const renderHardwareDetailHtml = (l) => {
  const m = l.clientMeta || {};
  const d = l.hardwareDecoded || {};
  const disp = computePhysicalDisplayLocal(m.screen, m.dpr);
  const phys = d.physicalScreen || disp.physical;
  const ratio = d.aspectRatio || disp.ratio;
  const screenText = m.screen
    ? `${m.screen}${m.dpr ? ` @${m.dpr}x` : ""}${phys ? ` → ${phys}${ratio ? ` (${ratio})` : ""}` : ""}`
    : "";
  const dispExtra = [
    m.refreshHz ? `${m.refreshHz}Hz` : "",
    m.colorGamut ? m.colorGamut.toUpperCase() : "",
    m.hdr ? "HDR" : "",
    m.viewport ? `视口 ${m.viewport}` : "",
    m.winPos ? `坐标 ${m.winPos}` : "",
    m.isExtended === true ? "外接多屏" : ""
  ].filter(Boolean).join(" · ");
  const hwText = [
    m.cores ? `${m.cores}核` : "",
    m.memory ? `${m.memory}GB` : "",
    m.jsHeapLimitMb ? `JS堆 ${m.jsHeapLimitMb}MB` : "",
    m.storageQuotaGb ? `配额 ${m.storageQuotaGb}GB${m.incognitoHint ? "(疑似无痕)" : ""}` : "",
    typeof m.touchPoints === "number" ? formatTouchText(m) : "",
    m.battery ? formatBatteryText(m.battery) : "",
    m.timezone || ""
  ].filter(Boolean).join(" · ");
  const gpuText = [
    m.gpu || "",
    d.gpuLabel ? `[${d.gpuLabel}]` : "",
    m.webgpu ? `WebGPU: ${m.webgpu}` : "",
    m.gpuMaxTex ? `Tex:${m.gpuMaxTex}${m.gpuMaxRb ? `/RB:${m.gpuMaxRb}` : ""}${m.gpuTexUnits ? `/TU:${m.gpuTexUnits}` : ""}` : ""
  ].filter(Boolean).join(" ");
  const envCapText = [
    Array.isArray(m.codecs) && m.codecs.length ? `硬解 ${m.codecs.join("/")}` : "",
    m.audioChannels || m.audioSampleRate ? `音频 ${m.audioChannels || "-"}ch/${m.audioSampleRate ? `${m.audioSampleRate}Hz` : "-"}` : "",
    Array.isArray(m.osFonts) && m.osFonts.length ? `OS字体 ${m.osFonts.join(",")}` : "",
    m.voiceFamily ? `语音 ${m.voiceFamily}` : "",
    m.httpVersion || m.secFetch ? [m.httpVersion ? `HTTP/${m.httpVersion}` : "", m.secFetch].filter(Boolean).join(" · ") : ""
  ].filter(Boolean).join(" · ");
  const proxyText = Array.isArray(m.proxyChain) && m.proxyChain.length ? m.proxyChain.join(" → ") : "直连 / 无反代链";
  const chText = [m.platform, m.platformVersion, m.arch, m.model].filter(Boolean).join(" / ");

  const ipHtml = l.ip && l.ip !== "unknown"
    ? `<button type="button" class="ll-pick-link js-ll-pick" data-q="${escapeHtml(l.ip)}" title="点击筛选此 IP 登录记录"><code>${escapeHtml(l.ip)}</code></button>${l.location ? ` <span class="muted-text">· ${escapeHtml(l.location)}</span>` : ""}`
    : '<span class="muted-text">未知 IP</span>';
  const devIdHtml = l.deviceId
    ? `<button type="button" class="ll-pick-link js-ll-pick" data-q="${escapeHtml(l.deviceId)}" title="点击反查该设备指纹登录过的所有账号"><code>${escapeHtml(l.deviceId)}</code></button>`
    : '<span class="muted-text">未采集</span>';
  const hwHashHtml = l.hardwareHash
    ? ` <span class="muted-text">·</span> <button type="button" class="ll-pick-link js-ll-pick" data-q="${escapeHtml(l.hardwareHash)}" title="点击筛选全站同硬件签名记录"><code>${escapeHtml(l.hardwareHash)}</code></button>`
    : "";

  const cells = [
    `<div><span class="muted-text">IP 与归属：</span>${ipHtml}</div>`,
    `<div><span class="muted-text">代理转发链：</span><code>${escapeHtml(proxyText)}</code></div>`,
    `<div><span class="muted-text">设备指纹：</span>${devIdHtml}${hwHashHtml}</div>`
  ];
  if (screenText) cells.push(`<div><span class="muted-text">屏幕与窗口：</span>${escapeHtml(screenText)}${dispExtra ? ` <span class="muted-text">(${escapeHtml(dispExtra)})</span>` : ""}</div>`);
  if (hwText) cells.push(`<div><span class="muted-text">硬件与存储：</span>${escapeHtml(hwText)}</div>`);
  if (chText) cells.push(`<div><span class="muted-text">Client Hints：</span>${escapeHtml(chText)}</div>`);
  if (gpuText) cells.push(`<div class="ll-detail-wide"><span class="muted-text">图形 / GPU：</span>${escapeHtml(gpuText)}</div>`);
  if (envCapText) cells.push(`<div class="ll-detail-wide"><span class="muted-text">音频 / 字体 / HTTP：</span>${escapeHtml(envCapText)}</div>`);
  if (l.reason) cells.push(`<div class="ll-detail-wide"><span class="muted-text">状态说明：</span>${escapeHtml(l.reason)}</div>`);
  if (l.userAgent) cells.push(`<div class="ll-detail-wide"><span class="muted-text">原始 UA：</span><code style="word-break:break-all;">${escapeHtml(l.userAgent)}</code></div>`);

  return `<div class="ll-detail-grid">${cells.join("")}</div>`;
};

const renderCompactProfileBarHtml = (l) => {
  const p = l.deviceProfile;
  if (p?.primaryModel) {
    const isReuse = p.matchType === "exact_hardware";
    const recTime = formatShanghaiDateTime(p.recordedAt) || p.recordedAt || "-";
    const candsCnt = Array.isArray(p.candidates) ? p.candidates.length : 0;
    const confTone = p.confidence === "高" ? "qs-tag--ok" : (p.confidence === "低" ? "qs-tag--warn" : "");
    return `
      <div class="dp-summary-bar">
        <div class="dp-summary-main">
          <span class="dp-summary-title">${escapeHtml(p.primaryModel)}</span>
          <span class="qs-tag ${confTone}">置信度 ${escapeHtml(p.confidence || "中")}</span>
          ${candsCnt > 1 ? `<span class="qs-tag">${candsCnt} 个候选</span>` : ""}
          <span class="qs-tag">${escapeHtml(isReuse ? `同硬件复用 (${p.matchedFromDeviceId})` : (p.sourceLabel || "已建档"))}</span>
          <span class="muted-text">记录于 ${escapeHtml(recTime)}</span>
        </div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-dp-view" data-lid="${escapeHtml(l.id)}">查看完整研判</button>
          ${!isReuse && p.needsSignatureSync ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dp-sync" data-lid="${escapeHtml(l.id)}" title="检测到本机最新登录携带更完整硬件签名，点击同步以便同款新设备自动复用">同步新签名</button>` : ""}
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dp-import" data-lid="${escapeHtml(l.id)}">${isReuse ? "单独覆写" : "更新"}</button>
          ${!isReuse ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-dp-delete" data-devid="${escapeHtml(p.deviceId)}">删除</button>` : ""}
        </div>
      </div>
    `;
  }
  const sim = l.similarProfile;
  const simHtml = sim?.primaryModel
    ? `<div class="dp-similar-line">近似硬件参考：<strong>${escapeHtml(sim.primaryModel)}</strong>（记录于 ${escapeHtml(formatShanghaiDateTime(sim.recordedAt) || sim.recordedAt || "-")}）— 显卡/刷新率等核心特征存在差异，未自动复用。</div>`
    : "";
  return `
    ${simHtml}
    <div class="dp-summary-bar is-empty">
      <div class="dp-summary-main muted-text">尚未建档机型（也可点顶部「批量研判」一次性导出全部未建档设备给 AI）</div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dp-copy" data-lid="${escapeHtml(l.id)}">复制 AI 模板</button>
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-dp-import" data-lid="${escapeHtml(l.id)}">粘贴导入</button>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-ai" data-lid="${escapeHtml(l.id)}">站内 AI</button>
      </div>
    </div>
  `;
};

/** 渲染登录轨迹极简展开行（硬件摘要 + 单行机型结论条 + 账号/IP 快捷操作，完整报告点进弹窗查看） */
export const renderEnhancedLogExpandRowHtml = (l) => `
  <tr class="ll-detail-row" data-detail-for="${escapeHtml(l.id)}">
    <td colspan="6">
      <div class="ll-detail-box">
        ${renderHardwareDetailHtml(l)}
        ${renderCompactProfileBarHtml(l)}
        <div class="row-gap" style="gap:6px;margin-top:8px;justify-content:flex-end;flex-wrap:wrap;">
          ${l.deviceId ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-srel-open" data-type="device" data-val="${escapeHtml(l.deviceId)}" title="2跳关系反查、设置公共机房/高危标签与一键处置">关联 / 治理</button>` : ""}
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-hw" data-lid="${escapeHtml(l.id)}">完整硬件明细</button>
          ${l.username ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ll-pick" data-q="${escapeHtml(l.username)}">仅看此账号</button>` : ""}
          ${l.ip && l.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ll-pick" data-q="${escapeHtml(l.ip)}">仅看此 IP</button>` : ""}
          ${l.ip && l.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ll-ban" data-ip="${escapeHtml(l.ip)}">封禁此 IP</button>` : ""}
        </div>
      </div>
    </td>
  </tr>
`;
