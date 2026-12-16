/** 未建档设备自动去重、一键批量复制 AI 研判模板与整段粘贴批量建档工作台 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { renderCheckChipHtml, renderCheckboxHtml } from "../../ui/controls.js";
import { createModalBackdrop } from "../../ui/dialog.js";
import { buildBatchAiIdentifyPrompt, computePhysicalDisplayLocal } from "./device-profile-prompts.js";

export { buildBatchAiIdentifyPrompt };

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

const VALID_CONF_RE = /^(高|中|低|high|medium|mid|low|确定|确信|弱|仅供参考)/i;
const PLACEHOLDER_MODEL_RE = /^(?:具体机型|最可能的具体机型|候选机型\d*|设备名称|\.\.\.|…|TBD|TODO|N\/A)$/i;

/** 实时容错预览与完整性校验批量粘贴的 AI 回复（核验数量、重复 ID、缺失 ID、非本批 ID 与枚举合法性） */
export const previewParsedBatchAiText = (rawText = "", expectedDeviceIds = []) => {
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
  if (!parsed) return { error: "未识别到合法 JSON 代码块，请确认粘贴了 AI 回复末尾完整闭合的 JSON（检查是否被截断）" };
  const rawList = Array.isArray(parsed)
    ? parsed
    : (Array.isArray(parsed.items) ? parsed.items : (Array.isArray(parsed.profiles) ? parsed.profiles : (Array.isArray(parsed.devices) ? parsed.devices : [parsed])));
  const items = [];
  const seen = new Set();
  const duplicateIds = [];
  let invalidCount = 0;
  let placeholderCount = 0;
  let badConfCount = 0;
  for (const x of rawList) {
    const devId = x && typeof x === "object" ? String(x.deviceId || "").trim() : "";
    const model = x && typeof x === "object" ? String(x.primaryModel || x.model || "").trim() : "";
    if (!devId || !model) { invalidCount += 1; continue; }
    if (PLACEHOLDER_MODEL_RE.test(model) || /最可能的具体机型|具体机型或通用设备名称/.test(model)) {
      placeholderCount += 1;
      continue;
    }
    if (seen.has(devId)) { duplicateIds.push(devId); continue; }
    seen.add(devId);
    const conf = String(x.confidence || "中").trim();
    if (!VALID_CONF_RE.test(conf)) badConfCount += 1;
    items.push({
      deviceId: devId,
      primaryModel: model,
      confidence: conf,
      candidatesCount: Array.isArray(x.candidates) ? x.candidates.length : 0
    });
  }
  if (!items.length) return { error: "JSON 中未找到同时包含 deviceId 与 primaryModel 的有效设备项" };
  const expected = [...new Set((Array.isArray(expectedDeviceIds) ? expectedDeviceIds : []).map((x) => String(x || "").trim()).filter(Boolean))];
  const expectedSet = new Set(expected);
  const missingIds = expected.filter((id) => !seen.has(id));
  const unexpectedIds = expected.length ? items.map((it) => it.deviceId).filter((id) => !expectedSet.has(id)) : [];
  return {
    items,
    totalRaw: rawList.length,
    expectedCount: expected.length,
    invalidCount,
    placeholderCount,
    badConfCount,
    duplicateIds: [...new Set(duplicateIds)],
    missingIds,
    unexpectedIds
  };
};

const renderBatchValidationHtml = (parsed) => {
  const issues = [];
  if (parsed.missingIds.length) issues.push(`缺失 ${parsed.missingIds.length} 台：${parsed.missingIds.slice(0, 6).join("、")}${parsed.missingIds.length > 6 ? " 等" : ""}`);
  if (parsed.unexpectedIds.length) issues.push(`非本批勾选 ID (${parsed.unexpectedIds.length})：${parsed.unexpectedIds.slice(0, 6).join("、")}`);
  if (parsed.duplicateIds.length) issues.push(`重复 deviceId (${parsed.duplicateIds.length})：${parsed.duplicateIds.join("、")}`);
  if (parsed.placeholderCount) issues.push(`${parsed.placeholderCount} 条疑似模板占位符（入库将被拦截）`);
  if (parsed.invalidCount) issues.push(`${parsed.invalidCount} 条缺必填字段`);
  if (parsed.badConfCount) issues.push(`${parsed.badConfCount} 条置信度非标准枚举（入库将归一化为“中”）`);
  if (!issues.length && parsed.expectedCount > 0) {
    return `<div style="color:var(--ok,#16a34a);font-weight:600;margin-bottom:5px;">校验通过：已齐备 ${parsed.items.length}/${parsed.expectedCount} 组，无遗漏、无重复、ID 完全匹配</div>`;
  }
  const head = `<div style="font-weight:600;margin-bottom:4px;">已识别 ${parsed.items.length} 组待入库${parsed.expectedCount ? `（本批预期 ${parsed.expectedCount} 组）` : ""}：</div>`;
  if (!issues.length) return head;
  return `${head}<div style="color:var(--warn,#d97706);font-size:0.75rem;margin-bottom:6px;">核验提醒：${escapeHtml(issues.join("；"))}</div>`;
};

/** 打开「批量研判未建档设备」工作台弹窗：默认 10 组 → 去重勾选 → 一键复制批量模板 → 校验数量/ID 后批量建档 */
export const openBatchIdentifyModal = (allLogs = [], { onSaved } = {}) => {
  const allGroups = dedupeUnprofiledLogs(allLogs, { includeLowSignal: true });
  const realGroups = allGroups.filter((g) => !g.isLowSignal);
  const lowSignalCount = allGroups.length - realGroups.length;
  let showLowSignal = false;
  const visibleGroups = () => (showLowSignal ? allGroups : realGroups);
  const selectedKeys = new Set(realGroups.slice(0, 10).map((g) => g.key));
  let lastCopiedIds = [];
  const rawUnprofLogs = allLogs.filter((l) => !l.deviceProfile && l.deviceId).length;
  const getActiveExpectedIds = () => (
    lastCopiedIds.length
      ? lastCopiedIds
      : visibleGroups().filter((g) => selectedKeys.has(g.key)).map((g) => g.deviceId)
  );

  const renderGroupRowsHtml = () => {
    const list = visibleGroups();
    if (!list.length) {
      return '<div class="muted-text" style="padding:16px;text-align:center;">当前列表没有需要研判的真实未建档硬件！</div>';
    }
    return list.map((g) => `
      <label class="dp-batch-row">
        ${renderCheckboxHtml({ bare: true, size: "sm", inputClass: "js-dpb-chk", value: g.key, checked: selectedKeys.has(g.key), ariaLabel: `选择设备 ${g.deviceId}` })}
        <code style="flex-shrink:0;">${escapeHtml(g.deviceId)}</code>
        <span class="qs-tag" style="flex-shrink:0;">${g.logCount} 条</span>
        ${g.isLowSignal ? '<span class="qs-tag qs-tag--warn" style="flex-shrink:0;">脚本/无硬件</span>' : ""}
        <span class="muted-text" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(summarizeOneLineHw(g.sample))}">${escapeHtml(summarizeOneLineHw(g.sample))}</span>
      </label>
    `).join("");
  };

  const ac = new AbortController();
  const { backdrop: modal, close } = createModalBackdrop({
    onClose: () => ac.abort(),
    html: `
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
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-sel" data-mode="top5" title="适合深度联网核实">前 5 组</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-sel" data-mode="top10" title="推荐单批默认数量">前 10 组</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-sel" data-mode="top15" title="效率优先上限">前 15 组</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-sel" data-mode="all">全选</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-sel" data-mode="none">清空</button>
              <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dpb-copy">复制批量 AI 模板 (${selectedKeys.size} 组)</button>
            </div>
          </div>
          <div class="muted-text js-dpb-size-hint" style="font-size:0.74rem;margin-bottom:5px;" hidden></div>
          <div class="dp-batch-list js-dpb-list">${renderGroupRowsHtml()}</div>
        </div>
        <div>
          <div style="font-size:0.8rem;font-weight:600;margin-bottom:5px;">第 2 步：将外部 AI 的批量回复整段粘贴到此处，一次性建档</div>
          <textarea class="dp-textarea js-dpb-raw" placeholder='直接粘贴 AI 返回的完整文本（包含 {"schema":"quizsprint-device-profiles-batch/v1","items":[...]}）'></textarea>
          <div class="dp-preview-box js-dpb-preview" style="margin-top:8px;">
            <span class="muted-text">粘贴批量 AI 回复后，将在此自动校验数量、重复 ID、遗漏 ID 与字段合法性，确认无误后一键入库。</span>
          </div>
          <div class="dp-similar-line js-dpb-retry-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;" hidden></div>
        </div>
      </div>
      <div class="modal-foot">
        <div class="row-gap" style="justify-content:flex-end;gap:8px;width:100%;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpb-close">取消</button>
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-dpb-save">确认批量建档</button>
        </div>
      </div>
    </div>
  `
  });

  const listEl = modal.querySelector(".js-dpb-list");
  const copyBtn = modal.querySelector(".js-dpb-copy");
  const sizeHintEl = modal.querySelector(".js-dpb-size-hint");
  const rawEl = modal.querySelector(".js-dpb-raw");
  const prevEl = modal.querySelector(".js-dpb-preview");
  const retryBarEl = modal.querySelector(".js-dpb-retry-bar");
  const saveBtn = modal.querySelector(".js-dpb-save");
  let pendingRetryIds = [];

  const renderPreview = () => {
    const val = rawEl.value.trim();
    if (!val) {
      prevEl.innerHTML = '<span class="muted-text">粘贴批量 AI 回复后，将在此自动校验数量、重复 ID、遗漏 ID 与字段合法性，确认无误后一键入库。</span>';
      saveBtn.textContent = "确认批量建档";
      return;
    }
    const parsed = previewParsedBatchAiText(val, getActiveExpectedIds());
    if (!parsed || parsed.error) {
      prevEl.innerHTML = `<span style="color:var(--bad,#dc2626);">${escapeHtml(parsed?.error || "解析失败")}</span>`;
      saveBtn.textContent = "确认批量建档";
      return;
    }
    saveBtn.textContent = `确认批量建档 (${parsed.items.length} 组)`;
    prevEl.innerHTML = `
      ${renderBatchValidationHtml(parsed)}
      <div style="display:flex;flex-direction:column;gap:4px;max-height:140px;overflow-y:auto;">
        ${parsed.items.map((it) => {
          const confTone = it.confidence === "高" ? "qs-tag--ok" : (it.confidence === "低" ? "qs-tag--warn" : "");
          return `
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <code>${escapeHtml(it.deviceId)}</code>
            <strong>${escapeHtml(it.primaryModel)}</strong>
            <span class="qs-tag ${confTone}">${escapeHtml(it.confidence)}</span>
            ${it.candidatesCount > 1 ? `<span class="muted-text">${it.candidatesCount} 个候选</span>` : (it.candidatesCount === 0 ? '<span class="muted-text">无候选</span>' : "")}
          </div>`;
        }).join("")}
      </div>
    `;
  };

  const syncCopyLabel = () => {
    const cnt = selectedKeys.size;
    copyBtn.textContent = `复制批量 AI 模板 (${cnt} 组)`;
    copyBtn.disabled = cnt === 0;
    if (sizeHintEl) {
      if (cnt > 15) {
        sizeHintEl.hidden = false;
        sizeHintEl.style.color = "var(--warn,#d97706)";
        sizeHintEl.textContent = `当前已选 ${cnt} 组：单批超过 15 组容易出现后半段分析质量下降或 JSON 截断，建议按 5~10 组分批研判。`;
      } else {
        sizeHintEl.hidden = true;
      }
    }
    if (rawEl.value.trim()) renderPreview();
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
    lastCopiedIds = [];
    if (chk.checked) selectedKeys.add(chk.value);
    else selectedKeys.delete(chk.value);
    syncCopyLabel();
  }, { signal: ac.signal });

  modal.addEventListener("click", async (e) => {
    if (e.target.closest(".js-dpb-close")) return close();
    const selBtn = e.target.closest(".js-dpb-sel");
    if (selBtn) {
      const m = selBtn.dataset.mode;
      const curList = visibleGroups();
      selectedKeys.clear();
      lastCopiedIds = [];
      if (m === "all") curList.forEach((g) => selectedKeys.add(g.key));
      else if (m === "top5") curList.slice(0, 5).forEach((g) => selectedKeys.add(g.key));
      else if (m === "top10") curList.slice(0, 10).forEach((g) => selectedKeys.add(g.key));
      else if (m === "top15") curList.slice(0, 15).forEach((g) => selectedKeys.add(g.key));
      modal.querySelectorAll(".js-dpb-chk").forEach((el) => { el.checked = selectedKeys.has(el.value); });
      syncCopyLabel();
      return;
    }
    if (e.target.closest(".js-dpb-copy")) {
      const picked = visibleGroups().filter((g) => selectedKeys.has(g.key));
      if (!picked.length) return showToast("请先勾选至少 1 组硬件特征", "bad");
      lastCopiedIds = picked.map((g) => g.deviceId);
      const ok = await writeClipboardText(buildBatchAiIdentifyPrompt(picked));
      showToast(ok ? `已复制 ${picked.length} 组硬件特征的批量 AI 研判模板` : "复制失败，请检查浏览器剪贴板权限", ok ? "ok" : "bad");
      if (rawEl.value.trim()) renderPreview();
      return;
    }
    if (e.target.closest(".js-dpb-retry-copy")) {
      const missSet = new Set(pendingRetryIds);
      const retryGroups = allGroups.filter((g) => missSet.has(g.deviceId));
      if (!retryGroups.length) return showToast("未在当前列表找到待重试记录组", "bad");
      if (!showLowSignal && retryGroups.some((g) => g.isLowSignal)) {
        showLowSignal = true;
        const lowChk = modal.querySelector(".js-dpb-low");
        if (lowChk) lowChk.checked = true;
        listEl.innerHTML = renderGroupRowsHtml();
      }
      selectedKeys.clear();
      retryGroups.forEach((g) => selectedKeys.add(g.key));
      modal.querySelectorAll(".js-dpb-chk").forEach((el) => { el.checked = selectedKeys.has(el.value); });
      lastCopiedIds = retryGroups.map((g) => g.deviceId);
      rawEl.value = "";
      renderPreview();
      syncCopyLabel();
      const ok = await writeClipboardText(buildBatchAiIdentifyPrompt(retryGroups));
      showToast(ok ? `已仅勾选漏报的 ${retryGroups.length} 组并复制重试模板` : "复制失败，请检查浏览器剪贴板权限", ok ? "ok" : "bad");
      return;
    }
    if (e.target.closest(".js-dpb-save")) {
      const rawText = rawEl.value.trim();
      if (!rawText) return showToast("请先粘贴外部 AI 返回的批量研判结果", "bad");
      saveBtn.disabled = true;
      try {
        const res = await apiRequest("/api/admin/device-profiles/import-batch", {
          method: "POST",
          body: JSON.stringify({ rawText, source: "ai_paste", expectedDeviceIds: getActiveExpectedIds() })
        });
        const miss = Array.isArray(res.missingDeviceIds) ? res.missingDeviceIds : [];
        const hasWarn = Boolean(miss.length || res.unexpectedDeviceIds?.length || res.protectedDeviceIds?.length);
        showToast(res.msg || `已批量建档 ${res.savedCount} 台设备`, hasWarn ? "warn" : "ok");
        await onSaved?.(res);
        if (miss.length && retryBarEl) {
          pendingRetryIds = miss;
          retryBarEl.hidden = false;
          retryBarEl.innerHTML = `
            <span>已入库 ${res.savedCount} 组，仍有 <strong>${miss.length} 组漏报</strong>（<code>${escapeHtml(miss.slice(0, 5).join(" / "))}${miss.length > 5 ? " …" : ""}</code>），可一键仅重试漏报项：</span>
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dpb-retry-copy">仅勾选漏报 (${miss.length} 组) 并复制重试模板</button>
          `;
          rawEl.value = "";
          renderPreview();
          return;
        }
        close();
      } catch (err) {
        showToast(err.message || "批量建档失败", "bad");
      } finally {
        saveBtn.disabled = false;
      }
    }
  }, { signal: ac.signal });

  rawEl.addEventListener("input", renderPreview, { signal: ac.signal });

  syncCopyLabel();
};
