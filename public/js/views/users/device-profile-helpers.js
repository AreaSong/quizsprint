/** 设备硬件特征前端解码、脱敏 AI 研判模板生成与登录轨迹展开档案渲染 */
import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

export const DEVICE_PROFILE_SCHEMA = "quizsprint-device-profile/v1";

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
  const anomalies = Array.isArray(d.anomalies) && d.anomalies.length ? d.anomalies.join("、") : "无";

  return [
    "你是一位精通电脑、手机、平板硬件规格与浏览器指纹分析的专家。请根据以下脱敏后的浏览器终端硬件特征，联网或结合硬件规格库综合分析：",
    "1. 给出最可能的主推断机型，以及**全部符合条件的候选机型列表**（如不同年份款/相近尺寸/同模具型号），并写明各候选机型的关键差异与无法进一步区分的原因；",
    "2. 若存在虚拟化、软件渲染、自动化工具或 UA 伪造矛盾，请明确指出；",
    "3. 请先用简洁中文给出分析结论，并在回复**最后**严格按下方 JSON 模板输出一个 ```json``` 代码块（字段名不可更改，便于系统一键导入建档）。",
    "",
    "【终端脱敏硬件特征】",
    `- 设备指纹 ID：${item.deviceId || "未知"}`,
    `- 硬件签名：${item.hardwareHash || d.hardwareHash || "未生成"}`,
    `- 系统与浏览器：${[item.osDetail, item.browserDetail].filter(Boolean).join(" · ") || item.device || "未知"}`,
    `- Client Hints：platform=${m.platform || "-"} / ver=${m.platformVersion || "-"} / arch=${m.arch || "-"} ${m.bitness ? `${m.bitness}bit` : ""} / model=${m.model || "-"} / formFactors=${formFactors}`,
    `- 屏幕分辨率：逻辑 ${disp.logical || "未采集"} @${disp.dpr || "-"}x（缩放 ${scalePct || "-"}%）→ 推算物理像素 ${phys || "未采集"}（比例 ${ratio || "-"}）`,
    `- 可用显示区：${m.availScreen || "未采集"} / 色深 ${m.colorDepth ? `${m.colorDepth}bit` : "未采集"} / 外接多屏：${fmtYesNo(m.isExtended, "是", "否")}`,
    `- 屏幕素质：刷新率 ${m.refreshHz ? `${m.refreshHz}Hz` : "未采集"} / 色域 ${m.colorGamut || "未采集"} / HDR：${m.hdr ? "支持" : "未检测到"}`,
    `- 触控与输入：触控点数 ${touchText} / pointer=${m.pointer || "-"} / any-pointer=${m.anyPointer || "-"} / hover=${m.hover || "-"}`,
    `- CPU 与内存：${m.cores ? `${m.cores} 逻辑线程` : "未采集"} / 浏览器报告内存 ${m.memory ? `${m.memory}GB（注：浏览器常封顶 8/16GB）` : "未采集"}`,
    `- WebGL GPU：${m.gpu || "未采集"}${d.gpuPciId ? `（PCI ID: ${d.gpuPciId}）` : ""}${d.gpuLabel ? ` / 初步解码：${d.gpuLabel}` : ""}`,
    `- WebGPU / 图形能力：${m.webgpu || "未采集"} / WebGL2=${fmtYesNo(m.webgl2)} / MaxTexture=${m.gpuMaxTex || "未采集"}`,
    `- 编解码与音频：硬解能力 ${codecs} / 音频最大通道 ${m.audioChannels || "未采集"}`,
    `- 电池与电源形态：${formatBatteryText(m.battery)}`,
    `- 时区与语言：${m.timezone || "未采集"} / ${langs}`,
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

/** 渲染列表行/在线会话中显示的已建档机型小徽标（含记录时间悬停提示） */
export const renderProfileBadgeHtml = (item = {}, { showTime = false } = {}) => {
  const p = item.deviceProfile;
  if (!p?.primaryModel) return "";
  const isReuse = p.matchType === "exact_hardware";
  const recStr = formatShanghaiDateTime(p.recordedAt) || p.recordedAt || "-";
  const updStr = formatShanghaiDateTime(p.updatedAt) || p.updatedAt || recStr;
  const candsCnt = Array.isArray(p.candidates) ? p.candidates.length : 0;
  const tip = [
    `${isReuse ? "同硬件复用档案" : "本机已建档"}：${p.primaryModel}`,
    `置信度：${p.confidence || "中"}${candsCnt > 1 ? `（共 ${candsCnt} 个候选机型）` : ""}`,
    `首次记录：${recStr}${updStr !== recStr ? ` / 更新：${updStr}` : ""}`,
    `来源：${p.sourceLabel || p.source || "AI 导入"}${isReuse && p.matchedFromDeviceId ? ` (源设备 ${p.matchedFromDeviceId})` : ""}`
  ].join("\n");
  const prefix = isReuse ? "复用 · " : "";
  const shortTime = showTime && recStr !== "-" ? `<span class="dp-badge-time"> · ${escapeHtml(recStr.slice(5, 16))}</span>` : "";
  return `<span class="dp-badge ${isReuse ? "dp-badge--reuse" : ""}" title="${escapeHtml(tip)}">${escapeHtml(prefix + p.primaryModel)}${shortTime}</span>`;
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

/** 供在线会话、多端弹窗与用户安全画像复用的终端设备摘要渲染（含已建档机型徽标与记录时间） */
export const formatDetailedDeviceHtml = (item) => {
  const titleParts = [item.deviceModel, item.osDetail, item.browserDetail].filter(Boolean);
  const main = titleParts.length ? titleParts.join(" · ") : (item.device || "-");
  const m = item.clientMeta || {};
  const d = item.hardwareDecoded || {};
  const gpu = formatGpuShort(m.gpu);
  const badgeHtml = renderProfileBadgeHtml(item, { showTime: true });
  const extras = [
    item.deviceId ? `ID:${item.deviceId}` : "",
    d.physicalScreen ? `${d.physicalScreen}${d.aspectRatio ? `(${d.aspectRatio})` : ""}` : (m.screen ? `${m.screen}${m.dpr ? `@${m.dpr}x` : ""}` : ""),
    m.refreshHz ? `${m.refreshHz}Hz` : "",
    typeof m.touchPoints === "number" && m.touchPoints > 0 ? "触屏" : "",
    m.netType ? m.netType.toUpperCase() : "",
    gpu
  ].filter(Boolean);
  return `
    <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
      <span>${escapeHtml(main)}</span>
      ${badgeHtml}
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
    : "-";
  const dispExtra = [
    m.refreshHz ? `${m.refreshHz}Hz` : "",
    m.colorGamut ? m.colorGamut.toUpperCase() : "",
    m.hdr ? "HDR" : "",
    m.availScreen ? `可用 ${m.availScreen}` : "",
    m.isExtended === true ? "外接多屏" : ""
  ].filter(Boolean).join(" · ");
  const hwText = [
    m.cores ? `${m.cores}核` : "",
    m.memory ? `${m.memory}GB` : "",
    m.arch ? `${m.arch}${m.bitness ? `/${m.bitness}bit` : ""}` : "",
    formatTouchText(m),
    m.netType ? m.netType.toUpperCase() : "",
    m.timezone || ""
  ].filter(Boolean).join(" · ") || "-";
  const gpuText = [
    m.gpu || "-",
    d.gpuLabel ? `[${d.gpuLabel}]` : "",
    m.webgpu ? `WebGPU: ${m.webgpu}` : ""
  ].filter(Boolean).join(" ");
  const capText = [
    Array.isArray(m.codecs) && m.codecs.length ? `硬解: ${m.codecs.join("/")}` : "",
    m.audioChannels ? `${m.audioChannels}声道` : "",
    m.battery ? `电源: ${formatBatteryText(m.battery)}` : "",
    m.gpuMaxTex ? `MaxTex ${m.gpuMaxTex}` : ""
  ].filter(Boolean).join(" · ") || "历史记录未采集扩展硬件能力";
  const proxyText = Array.isArray(m.proxyChain) && m.proxyChain.length ? m.proxyChain.join(" → ") : "直连 / 无反代链";
  const chText = [m.platform, m.platformVersion, m.model, Array.isArray(m.formFactors) ? m.formFactors.join(",") : ""].filter(Boolean).join(" / ");

  return `
    <div class="ll-detail-grid">
      <div><span class="muted-text">设备指纹 / 签名：</span><code>${escapeHtml(l.deviceId || "未采集")}</code>${l.hardwareHash ? ` <span class="muted-text">·</span> <code>${escapeHtml(l.hardwareHash)}</code>` : ""}</div>
      <div><span class="muted-text">屏幕 / 物理推算：</span>${escapeHtml(screenText)}${dispExtra ? ` <span class="muted-text">(${escapeHtml(dispExtra)})</span>` : ""}</div>
      <div><span class="muted-text">硬件与触控：</span>${escapeHtml(hwText)}</div>
      <div><span class="muted-text">电源 / 编解码：</span>${escapeHtml(capText)}</div>
      <div class="ll-detail-wide"><span class="muted-text">图形 / GPU：</span>${escapeHtml(gpuText)}</div>
      <div><span class="muted-text">代理转发链：</span><code>${escapeHtml(proxyText)}</code></div>
      <div><span class="muted-text">Client Hints：</span>${escapeHtml(chText || "-")}</div>
      ${l.reason ? `<div class="ll-detail-wide"><span class="muted-text">状态说明：</span>${escapeHtml(l.reason)}</div>` : ""}
      <div class="ll-detail-wide"><span class="muted-text">原始 UA：</span><code style="word-break:break-all;">${escapeHtml(l.userAgent || "-")}</code></div>
    </div>
  `;
};

const renderProfileCardHtml = (l) => {
  const p = l.deviceProfile;
  if (p?.primaryModel) {
    const isReuse = p.matchType === "exact_hardware";
    const recTime = formatShanghaiDateTime(p.recordedAt) || p.recordedAt || "-";
    const updTime = formatShanghaiDateTime(p.updatedAt) || p.updatedAt || recTime;
    const specs = p.specs || {};
    const cands = Array.isArray(p.candidates) ? p.candidates : [];
    const confTone = p.confidence === "高" ? "qs-tag--ok" : (p.confidence === "低" ? "qs-tag--warn" : "");
    return `
      <div class="dp-profile-card">
        <div class="dp-profile-head">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <span class="dp-profile-title">${escapeHtml(p.primaryModel)}</span>
            ${p.brand ? `<span class="qs-tag">${escapeHtml(p.brand)}</span>` : ""}
            ${p.category ? `<span class="qs-tag">${escapeHtml(p.category)}</span>` : ""}
            <span class="qs-tag ${confTone}">置信度：${escapeHtml(p.confidence || "中")}</span>
            <span class="qs-tag">${escapeHtml(isReuse ? `同硬件复用 (源自 ${p.matchedFromDeviceId})` : (p.sourceLabel || "已建档"))}</span>
          </div>
          <div class="row-gap" style="gap:6px;">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-import" data-lid="${escapeHtml(l.id)}">${isReuse ? "单独覆写研判" : "更新/编辑档案"}</button>
            ${!isReuse ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-dp-delete" data-devid="${escapeHtml(p.deviceId)}">删除档案</button>` : ""}
          </div>
        </div>
        <div class="dp-profile-meta">
          <span>首次记录时间：<strong>${escapeHtml(recTime)}</strong></span>
          ${updTime !== recTime ? `<span>· 最近更新：${escapeHtml(updTime)}</span>` : ""}
          ${p.recordedBy ? `<span>· 记录人：${escapeHtml(p.recordedBy)}</span>` : ""}
        </div>
        ${(specs.cpu || specs.gpu || specs.display || specs.memory) ? `
          <div class="dp-specs-grid">
            ${specs.cpu ? `<div><span class="muted-text">推断 CPU：</span>${escapeHtml(specs.cpu)}</div>` : ""}
            ${specs.gpu ? `<div><span class="muted-text">推断 GPU：</span>${escapeHtml(specs.gpu)}</div>` : ""}
            ${specs.display ? `<div><span class="muted-text">屏幕解读：</span>${escapeHtml(specs.display)}</div>` : ""}
            ${specs.memory ? `<div><span class="muted-text">内存解读：</span>${escapeHtml(specs.memory)}</div>` : ""}
          </div>
        ` : ""}
        ${p.summary ? `<div style="margin-top:6px;font-size:0.78rem;line-height:1.5;">${escapeHtml(p.summary)}</div>` : ""}
        ${p.riskNote ? `<div class="muted-text" style="margin-top:4px;font-size:0.76rem;">风控备注：${escapeHtml(p.riskNote)}</div>` : ""}
        ${cands.length ? `
          <div class="dp-cand-list">
            <div class="muted-text" style="font-size:0.74rem;font-weight:600;">全部候选机型与差异参考 (${cands.length})</div>
            ${cands.map((c) => `
              <div class="dp-cand-item">
                <span class="qs-tag ${c.match === "高" ? "qs-tag--ok" : (c.match === "低" ? "qs-tag--warn" : "")}">${escapeHtml(c.match || "中")}</span>
                <strong>${escapeHtml(c.model || "")}</strong>
                ${c.note ? `<span class="muted-text">— ${escapeHtml(c.note)}</span>` : ""}
              </div>
            `).join("")}
          </div>
        ` : ""}
      </div>
    `;
  }
  const sim = l.similarProfile;
  const simHtml = sim?.primaryModel
    ? `<div class="dp-similar-banner">发现近似硬件参考：<strong>${escapeHtml(sim.primaryModel)}</strong>（记录于 ${escapeHtml(formatShanghaiDateTime(sim.recordedAt) || sim.recordedAt || "-")}，源设备 <code>${escapeHtml(sim.deviceId)}</code>）。因 GPU、刷新率或触控等核心特征与本机不完全一致（如不同年份款/配置版本），系统未自动套用，建议单独复制模板给 AI 研判。</div>`
    : "";
  return `
    ${simHtml}
    <div class="dp-empty-guide">
      <span>该设备尚未建档机型（可复制脱敏硬件模板发给外部 AI 后整段粘贴导入，或直接站内 AI 研判）。</span>
      <div class="row-gap" style="gap:6px;">
        <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dp-copy" data-lid="${escapeHtml(l.id)}">复制 AI 研判模板</button>
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-dp-import" data-lid="${escapeHtml(l.id)}">粘贴导入机型</button>
      </div>
    </div>
  `;
};

/** 渲染登录轨迹展开行（深度硬件解码 + 机型档案卡 + 操作栏） */
export const renderEnhancedLogExpandRowHtml = (l) => `
  <tr class="ll-detail-row" data-detail-for="${escapeHtml(l.id)}">
    <td colspan="6">
      <div class="ll-detail-box">
        ${renderHardwareDetailHtml(l)}
        ${renderProfileCardHtml(l)}
        <div class="row-gap" style="gap:6px;margin-top:8px;justify-content:flex-end;flex-wrap:wrap;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-copy" data-lid="${escapeHtml(l.id)}">复制 AI 模板</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-import" data-lid="${escapeHtml(l.id)}">粘贴导入机型</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-ai" data-lid="${escapeHtml(l.id)}">站内 AI 研判</button>
          ${l.username ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ll-pick" data-q="${escapeHtml(l.username)}">仅看此账号</button>` : ""}
          ${l.ip && l.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ll-pick" data-q="${escapeHtml(l.ip)}">仅看此 IP</button>` : ""}
          ${l.ip && l.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ll-ban" data-ip="${escapeHtml(l.ip)}">封禁此 IP</button>` : ""}
        </div>
      </div>
    </td>
  </tr>
`;
