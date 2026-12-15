/** 未建档设备自动去重、一键批量复制 AI 研判模板与整段粘贴批量建档工作台 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { renderCheckChipHtml } from "../../ui/controls.js";
import { computePhysicalDisplayLocal, formatBatteryText, formatTouchText } from "./device-profile-helpers.js";

const BATCH_SCHEMA = "quizsprint-device-profiles-batch/v1";

const writeClipboardText = async (text) => {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fallback */ }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
};

/** 判断是否为脚本/无头客户端或完全缺乏硬件参数的低信号记录（默认不进入批量研判勾选） */
export const isLowSignalHardware = (l = {}) => {
  if (l.deviceType === "bot" || l.isBot) return true;
  const m = l.clientMeta || {};
  const hasHw = Boolean(m.screen || m.gpu || m.webgpu || Number(m.cores || 0) > 0 || Number(m.memory || 0) > 0 || m.model);
  return !hasHw;
};

/** 从登录轨迹或在线会话中提取未建档记录并按精确硬件签名（或设备ID）去重聚合 */
export const dedupeUnprofiledLogs = (logs = [], { includeLowSignal = false } = {}) => {
  const map = new Map();
  for (const l of logs) {
    if (l.deviceProfile || !l.deviceId) continue;
    const lowSignal = isLowSignalHardware(l);
    if (!includeLowSignal && lowSignal) continue;
    const key = l.hardwareHash || l.deviceId;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, {
        key,
        sample: l,
        deviceId: l.deviceId,
        hardwareHash: l.hardwareHash || "",
        isLowSignal: lowSignal,
        logCount: 1,
        deviceIds: new Set([l.deviceId])
      });
    } else {
      prev.logCount += 1;
      prev.deviceIds.add(l.deviceId);
      if (prev.isLowSignal && !lowSignal) {
        prev.isLowSignal = false;
        prev.sample = l;
      }
    }
  }
  return [...map.values()].map((g) => ({
    ...g,
    deviceCount: g.deviceIds.size
  })).sort((a, b) => (Number(a.isLowSignal) - Number(b.isLowSignal)) || (b.logCount - a.logCount));
};

const summarizeOneLineHw = (item = {}) => {
  const m = item.clientMeta || {};
  const d = item.hardwareDecoded || {};
  const disp = computePhysicalDisplayLocal(m.screen, m.dpr);
  const phys = d.physicalScreen || disp.physical;
  return [
    [item.deviceModel, item.osDetail, item.browserDetail].filter(Boolean).join(" · "),
    phys ? `${phys}${d.aspectRatio || disp.ratio ? `(${d.aspectRatio || disp.ratio})` : ""}` : (m.screen || ""),
    m.refreshHz ? `${m.refreshHz}Hz` : "",
    m.cores ? `${m.cores}核` : "",
    m.memory ? `${m.memory}GB` : "",
    d.gpuPciId ? `PCI:${d.gpuPciId}` : (d.gpuLabel || "")
  ].filter(Boolean).join(" · ") || "基础特征有限";
};

const formatDeviceBlockForBatch = (g, idx) => {
  const l = g.sample;
  const m = l.clientMeta || {};
  const d = l.hardwareDecoded || {};
  const disp = computePhysicalDisplayLocal(m.screen, m.dpr);
  const phys = d.physicalScreen || disp.physical;
  const ratio = d.aspectRatio || disp.ratio;
  const lines = [
    `### 设备 ${idx + 1}：deviceId=${l.deviceId}（覆盖 ${g.logCount} 条记录 / ${g.deviceCount} 个ID）`,
    `- 系统与浏览器：${[l.osDetail, l.browserDetail].filter(Boolean).join(" · ") || l.device || "未知"} | CH: platform=${m.platform || "-"} ver=${m.platformVersion || "-"} arch=${m.arch || "-"} model=${m.model || "-"}`,
    `- 屏幕与窗口：逻辑 ${disp.logical || "-"} @${disp.dpr || "-"}x → 物理 ${phys || "-"} (${ratio || "-"}) | 刷新率 ${m.refreshHz ? `${m.refreshHz}Hz` : "未采"} | 色域 ${m.colorGamut || "-"} | HDR=${m.hdr ? "是" : "-"} | 触控 ${formatTouchText(m)} | 视口 ${m.viewport || "-"} 坐标 ${m.winPos || "-"} 外接屏=${m.isExtended === true ? "是" : (m.isExtended === false ? "否" : "-")}`,
    `- 硬件与存储：${m.cores || "-"}核 / 报告${m.memory || "-"}GB${m.jsHeapLimitMb ? ` / JS堆${m.jsHeapLimitMb}MB` : ""}${m.storageQuotaGb ? ` / 配额${m.storageQuotaGb}GB${m.incognitoHint ? "(疑似无痕)" : ""}` : ""} | GPU: ${m.gpu || "未采"}${d.gpuPciId ? ` (PCI:${d.gpuPciId})` : ""}${m.gpuMaxTex ? ` [Tex:${m.gpuMaxTex}/RB:${m.gpuMaxRb || "-"}/TU:${m.gpuTexUnits || "-"}]` : ""}${m.webgpu ? ` | WebGPU: ${m.webgpu}` : ""}`,
    `- 音视频与防伪：硬解 ${(m.codecs || []).join(",") || "-"} | 音频 ${m.audioChannels || "-"}ch/${m.audioSampleRate ? `${m.audioSampleRate}Hz` : "-"} | 电源 ${m.battery ? formatBatteryText(m.battery) : "-"} | OS字体 ${(m.osFonts || []).join(",") || "-"} | 语音 ${m.voiceFamily || "-"} | HTTP ${m.httpVersion || "-"} ${m.secFetch || ""}`,
    `- 原始 UA：${l.userAgent || "-"}`
  ];
  return lines.join("\n");
};

/** 生成脱敏的批量多设备 AI 研判提示词（要求精炼字段 + 全部候选机型 + 标准 JSON 数组） */
export const buildBatchAiIdentifyPrompt = (groups = []) => [
  `你是一位精通电脑、手机、平板硬件规格与浏览器指纹分析的专家。下面共有 ${groups.length} 台脱敏后的未建档终端硬件特征，请逐一联网或结合规格库分析：`,
  "1. 为每台设备给出最可能的主推断机型，以及**全部符合条件的候选机型与 1 句核心差异**（如同模具不同年份款/显卡/刷新率差异）；若缺少 GPU 与物理分辨率导致无法细分型号，请诚实将 confidence 设为“低”并用简洁形态命名（如 iPad），不要编造年份；",
  "2. specs.cpu / gpu / display / memory 请保持**精炼短参数**（每项 12~30 字，直接写硬件名不要反复加“候选/推断”前缀），summary 与 riskNote 简洁明确；",
  "3. 务必保留每台设备对应的原始 `deviceId`，并在回复**最后**严格按下方 JSON 模板输出一个 ```json``` 代码块，便于系统一次性批量建档。",
  "",
  ...groups.map((g, i) => formatDeviceBlockForBatch(g, i)),
  "",
  "【请严格在回复末尾输出以下批量 JSON 代码块（仅输出合法 JSON，勿加注释）】",
  "```json",
  JSON.stringify({
    schema: BATCH_SCHEMA,
    items: [
      {
        deviceId: groups[0]?.deviceId || "DEV-XXXXXX",
        primaryModel: "最可能的具体机型名称",
        brand: "品牌名",
        category: "笔记本电脑 / 台式机 / 手机 / 平板 / 虚拟机",
        confidence: "高 或 中 或 低",
        candidates: [
          { model: "候选机型1", match: "高", note: "一句话核心吻合点" },
          { model: "候选机型2", match: "中", note: "一句话主要差异（年份/显卡/刷新率/触控）" }
        ],
        specs: {
          cpu: "精炼 CPU 型号/系列（15~35字）",
          gpu: "精炼 GPU 型号与代际（15~35字）",
          display: "物理分辨率 · 比例 · 刷新率 · 触控（15~35字）",
          memory: "内存容量解读（15~25字）"
        },
        riskNote: "是否存在虚拟机、自动化或 UA 矛盾（简洁说明）",
        summary: "一句话总结设备画像与区分缺口"
      }
    ]
  }, null, 2),
  "```"
].join("\n");

/** 实时容错预览批量粘贴的 AI 回复 */
export const previewParsedBatchAiText = (rawText = "") => {
  const s = String(rawText || "").trim();
  if (!s) return null;
  const fenced = [...s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1].trim()).filter(Boolean);
  let parsed = null;
  for (let i = fenced.length - 1; i >= 0; i -= 1) {
    try {
      const p = JSON.parse(fenced[i]);
      if (p && typeof p === "object") { parsed = p; break; }
    } catch { /* next */ }
  }
  if (!parsed) {
    const segs = [];
    const fi = s.indexOf("{"); const li = s.lastIndexOf("}");
    const fa = s.indexOf("["); const la = s.lastIndexOf("]");
    if (fi >= 0 && li > fi) segs.push(s.slice(fi, li + 1));
    if (fa >= 0 && la > fa) segs.push(s.slice(fa, la + 1));
    segs.sort((a, b) => b.length - a.length);
    for (const seg of segs) {
      try { const p = JSON.parse(seg); if (p && typeof p === "object") { parsed = p; break; } } catch { /* ignore */ }
    }
  }
  if (!parsed) return { error: "未识别到合法 JSON 代码块，请确认粘贴了 AI 回复末尾的 JSON 模板" };
  const rawList = Array.isArray(parsed)
    ? parsed
    : (Array.isArray(parsed.items) ? parsed.items : (Array.isArray(parsed.profiles) ? parsed.profiles : (Array.isArray(parsed.devices) ? parsed.devices : [parsed])));
  const valid = rawList
    .filter((x) => x && typeof x === "object" && String(x.deviceId || "").trim() && String(x.primaryModel || x.model || "").trim())
    .map((x) => ({
      deviceId: String(x.deviceId).trim(),
      primaryModel: String(x.primaryModel || x.model).trim(),
      confidence: String(x.confidence || "中").trim(),
      candidatesCount: Array.isArray(x.candidates) ? x.candidates.length : 0
    }));
  if (!valid.length) return { error: "JSON 中未找到同时包含 deviceId 与 primaryModel 的有效设备项" };
  return { items: valid, totalRaw: rawList.length };
};

/** 打开「批量研判未建档设备」工作台弹窗：自动过滤脚本/空硬件 → 去重勾选 → 一键复制批量模板 → 整段粘贴一次性建档 */
export const openBatchIdentifyModal = (allLogs = [], { onSaved } = {}) => {
  const allGroups = dedupeUnprofiledLogs(allLogs, { includeLowSignal: true });
  const realGroups = allGroups.filter((g) => !g.isLowSignal);
  const lowSignalCount = allGroups.length - realGroups.length;
  let showLowSignal = false;
  const visibleGroups = () => (showLowSignal ? allGroups : realGroups);
  const selectedKeys = new Set(realGroups.slice(0, 15).map((g) => g.key));
  const rawUnprofLogs = allLogs.filter((l) => !l.deviceProfile && l.deviceId).length;

  const renderGroupRowsHtml = () => {
    const list = visibleGroups();
    if (!list.length) {
      return '<div class="muted-text" style="padding:16px;text-align:center;">当前列表没有需要研判的真实未建档硬件！</div>';
    }
    return list.map((g) => `
      <label class="dp-batch-row">
        <input type="checkbox" class="dp-chk js-dpb-chk" value="${escapeHtml(g.key)}" ${selectedKeys.has(g.key) ? "checked" : ""}>
        <code style="flex-shrink:0;">${escapeHtml(g.deviceId)}</code>
        <span class="qs-tag" style="flex-shrink:0;">${g.logCount} 条</span>
        ${g.isLowSignal ? '<span class="qs-tag qs-tag--warn" style="flex-shrink:0;">脚本/无硬件</span>' : ""}
        <span class="muted-text" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(summarizeOneLineHw(g.sample))}">${escapeHtml(summarizeOneLineHw(g.sample))}</span>
      </label>
    `).join("");
  };

  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.innerHTML = `
    <div class="modal-card modal-shell dp-modal-card" role="dialog" aria-modal="true" aria-label="批量研判未建档设备">
      <div class="modal-head">
        <div>
          <h3 style="margin:0;font-size:1rem;">批量研判未建档设备</h3>
          <div class="muted-text" style="font-size:0.76rem;margin-top:2px;">
            共 ${rawUnprofLogs} 条未建档记录 → 去重为 <strong>${realGroups.length} 台</strong>真实硬件${lowSignalCount ? `（已自动跳过 ${lowSignalCount} 台脚本/无硬件记录）` : ""}
          </div>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-close" data-modal-close>关闭</button>
      </div>
      <div class="modal-body dp-modal-body">
        <div>
          <div class="row-gap" style="justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
            <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
              <span style="font-size:0.8rem;font-weight:600;">第 1 步：勾选待分析硬件并复制批量模板</span>
              ${lowSignalCount ? renderCheckChipHtml({ inputClass: "js-dpb-low", label: `显示脚本/无硬件 (${lowSignalCount})`, size: "sm", className: "sec-check-chip" }) : ""}
            </div>
            <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-sel" data-mode="top15">选前 15 台</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-sel" data-mode="all">全选</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-sel" data-mode="none">清空</button>
              <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dpb-copy">复制批量 AI 模板 (${selectedKeys.size} 台)</button>
            </div>
          </div>
          <div class="dp-batch-list js-dpb-list">${renderGroupRowsHtml()}</div>
        </div>
        <div>
          <div style="font-size:0.8rem;font-weight:600;margin-bottom:5px;">第 2 步：将外部 AI 的批量回复整段粘贴到此处，一次性建档</div>
          <textarea class="dp-textarea js-dpb-raw" placeholder='直接粘贴 AI 返回的完整文本（包含 {"schema":"quizsprint-device-profiles-batch/v1","items":[...]}）'></textarea>
          <div class="dp-preview-box js-dpb-preview" style="margin-top:8px;">
            <span class="muted-text">粘贴批量 AI 回复后，将在此实时列出识别出的所有设备型号，确认无误后点右下角一键批量入库。</span>
          </div>
        </div>
      </div>
      <div class="modal-foot">
        <div class="row-gap" style="justify-content:flex-end;gap:8px;width:100%;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-close">取消</button>
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-dpb-save">确认批量建档</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const ac = new AbortController();
  const close = () => { ac.abort(); modal.remove(); };
  modal._closeModal = close;

  const listEl = modal.querySelector(".js-dpb-list");
  const copyBtn = modal.querySelector(".js-dpb-copy");
  const rawEl = modal.querySelector(".js-dpb-raw");
  const prevEl = modal.querySelector(".js-dpb-preview");
  const saveBtn = modal.querySelector(".js-dpb-save");

  const syncCopyLabel = () => {
    copyBtn.textContent = `复制批量 AI 模板 (${selectedKeys.size} 台)`;
    copyBtn.disabled = selectedKeys.size === 0;
  };

  modal.addEventListener("change", (e) => {
    const lowToggle = e.target.closest(".js-dpb-low");
    if (lowToggle) {
      showLowSignal = Boolean(lowToggle.checked);
      if (!showLowSignal) {
        for (const g of allGroups) if (g.isLowSignal) selectedKeys.delete(g.key);
      }
      listEl.innerHTML = renderGroupRowsHtml();
      syncCopyLabel();
      return;
    }
    const chk = e.target.closest(".js-dpb-chk");
    if (!chk) return;
    if (chk.checked) selectedKeys.add(chk.value);
    else selectedKeys.delete(chk.value);
    syncCopyLabel();
  }, { signal: ac.signal });

  modal.addEventListener("click", async (e) => {
    if (e.target === modal || e.target.closest(".js-dpb-close")) return close();
    const selBtn = e.target.closest(".js-dpb-sel");
    if (selBtn) {
      const m = selBtn.dataset.mode;
      const curList = visibleGroups();
      selectedKeys.clear();
      if (m === "all") curList.forEach((g) => selectedKeys.add(g.key));
      else if (m === "top15") curList.slice(0, 15).forEach((g) => selectedKeys.add(g.key));
      modal.querySelectorAll(".js-dpb-chk").forEach((el) => { el.checked = selectedKeys.has(el.value); });
      syncCopyLabel();
      return;
    }
    if (e.target.closest(".js-dpb-copy")) {
      const picked = visibleGroups().filter((g) => selectedKeys.has(g.key));
      if (!picked.length) return showToast("请先勾选至少 1 台设备", "bad");
      const ok = await writeClipboardText(buildBatchAiIdentifyPrompt(picked));
      showToast(ok ? `已复制 ${picked.length} 台未建档设备的批量 AI 研判模板` : "复制失败，请检查浏览器剪贴板权限", ok ? "ok" : "bad");
      return;
    }
    if (e.target.closest(".js-dpb-save")) {
      const rawText = rawEl.value.trim();
      if (!rawText) return showToast("请先粘贴外部 AI 返回的批量研判结果", "bad");
      saveBtn.disabled = true;
      try {
        const res = await apiRequest("/api/admin/device-profiles/import-batch", {
          method: "POST",
          body: JSON.stringify({ rawText, source: "ai_paste" })
        });
        showToast(res.msg || `已批量建档 ${res.savedCount} 台设备`, "ok");
        await onSaved?.(res);
        close();
      } catch (err) {
        showToast(err.message || "批量建档失败", "bad");
      } finally {
        saveBtn.disabled = false;
      }
    }
  }, { signal: ac.signal });

  rawEl.addEventListener("input", () => {
    const val = rawEl.value.trim();
    if (!val) {
      prevEl.innerHTML = '<span class="muted-text">粘贴批量 AI 回复后，将在此实时列出识别出的所有设备型号，确认无误后点右下角一键批量入库。</span>';
      saveBtn.textContent = "确认批量建档";
      return;
    }
    const parsed = previewParsedBatchAiText(val);
    if (!parsed || parsed.error) {
      prevEl.innerHTML = `<span style="color:var(--bad,#dc2626);">${escapeHtml(parsed?.error || "解析失败")}</span>`;
      saveBtn.textContent = "确认批量建档";
      return;
    }
    saveBtn.textContent = `确认批量建档 (${parsed.items.length} 台)`;
    prevEl.innerHTML = `
      <div style="font-weight:600;margin-bottom:5px;">已识别 ${parsed.items.length} 台设备待入库：</div>
      <div style="display:flex;flex-direction:column;gap:4px;max-height:140px;overflow-y:auto;">
        ${parsed.items.map((it) => `
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <code>${escapeHtml(it.deviceId)}</code>
            <strong>${escapeHtml(it.primaryModel)}</strong>
            <span class="qs-tag">${escapeHtml(it.confidence)}</span>
            ${it.candidatesCount > 1 ? `<span class="muted-text">${it.candidatesCount} 个候选</span>` : ""}
          </div>
        `).join("")}
      </div>
    `;
  }, { signal: ac.signal });

  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); }, { signal: ac.signal });
  syncCopyLabel();
};
