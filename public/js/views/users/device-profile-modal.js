/** 设备机型 AI 模板复制、粘贴导入/编辑弹窗、站内 AI 一键研判与机型库管理弹窗 */
import { apiRequest, escapeHtml, getLocalAiConfig, showToast } from "../../api.js";
import { formatShanghaiDateTime, shanghaiNowParts } from "../../core/shanghai-time.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { attachSearchSuggest } from "../../ui/search-suggest.js";
import { buildClientAiIdentifyPrompt, previewParsedAiText } from "./device-profile-helpers.js";
import { openDeviceProfileReportModal, syncProfileSignatureForRecord } from "./device-profile-report-modal.js";
import { buildDeviceProfileSuggestItems } from "./security-search-helpers.js";
export { syncProfileSignatureForRecord };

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

/** 一键复制脱敏硬件 AI 研判提示词模板 */
export const copyAiPromptForRecord = async (item) => {
  const prompt = buildClientAiIdentifyPrompt(item);
  const ok = await writeClipboardText(prompt);
  if (ok) {
    showToast("已复制脱敏 AI 研判模板，发给外部 AI 后将回复粘贴回「粘贴导入机型」即可", "ok");
  } else {
    showToast("浏览器禁止自动复制，请打开导入弹窗手动复制模板", "bad");
  }
  return ok;
};

/** 调用站内本地配置的 AI 一键研判并自动建档 */
export const runBuiltinAiIdentify = async (item, { onSaved } = {}) => {
  const cfg = getLocalAiConfig();
  if (!cfg?.apiKey) {
    showToast("当前浏览器尚未配置站内 AI API Key，可先点「复制 AI 模板」发给外部 AI 后粘贴导入", "warn");
    return null;
  }
  showToast("正在调用站内 AI 研判设备机型，请稍候...");
  try {
    const res = await apiRequest("/api/admin/device-profiles/identify", {
      method: "POST",
      body: JSON.stringify({
        deviceId: item.deviceId || "",
        logId: item.id || "",
        autoSave: true,
        aiConfig: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model }
      })
    });
    showToast(res.msg || "AI 研判建档成功", "ok");
    await onSaved?.(res.profile);
    return res.profile;
  } catch (err) {
    showToast(err.message || "站内 AI 研判失败", "bad");
    return null;
  }
};

const renderPreviewSummaryHtml = (rawText) => {
  if (!String(rawText || "").trim()) {
    return '<div class="muted-text">粘贴外部 AI 的完整回复（含末尾 JSON 代码块）后，将自动实时解析预览主推断机型与全部候选机型。</div>';
  }
  const parsed = previewParsedAiText(rawText);
  if (!parsed || parsed.error) {
    return `<div style="color:var(--bad,#dc2626);">${escapeHtml(parsed?.error || "解析失败")}</div>`;
  }
  const d = parsed.data;
  const cands = (d.candidates || []).slice(0, 6);
  return `
    <div class="row-gap" style="gap:6px;flex-wrap:wrap;margin-bottom:4px;">
      <strong>${escapeHtml(d.primaryModel)}</strong>
      ${d.brand ? `<span class="qs-tag">${escapeHtml(d.brand)}</span>` : ""}
      ${d.category ? `<span class="qs-tag">${escapeHtml(d.category)}</span>` : ""}
      <span class="qs-tag qs-tag--ok">置信度：${escapeHtml(d.confidence || "中")}</span>
    </div>
    ${d.summary ? `<div>${escapeHtml(d.summary)}</div>` : ""}
    ${cands.length ? `<div class="muted-text" style="margin-top:4px;">候选机型 (${cands.length})：${escapeHtml(cands.map((c) => c.model || c).join(" / "))}</div>` : ""}
  `;
};

const buildManualCandidatesText = (cands = []) =>
  (Array.isArray(cands) ? cands : [])
    .map((c) => [c.model || "", c.match || "中", c.note || ""].filter(Boolean).join(" | "))
    .join("\n");

const parseManualCandidatesText = (raw = "") =>
  String(raw || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 8).map((line) => {
    const parts = line.split("|").map((s) => s.trim());
    return { model: parts[0] || "", match: parts[1] || "中", note: parts.slice(2).join(" | ") };
  }).filter((c) => c.model);

/** 打开「粘贴 AI 研判结果 / 手动编辑建档」弹窗 */
export const openImportProfileModal = (item, { onSaved, initialMode = "paste" } = {}) => {
  const existing = item.deviceProfile && item.deviceProfile.matchType !== "exact_hardware" ? item.deviceProfile : null;
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  let tab = initialMode === "manual" ? "manual" : "paste";

  const renderInner = () => `
    <div class="modal-card modal-shell dp-modal-card" role="dialog" aria-modal="true" aria-label="设备机型研判建档">
      <div class="modal-head">
        <div>
          <h3 style="margin:0;font-size:1rem;">设备机型建档 · <code>${escapeHtml(item.deviceId || "未知设备")}</code></h3>
          <div class="muted-text" style="font-size:0.76rem;margin-top:2px;">
            ${existing?.recordedAt ? `首次记录：${escapeHtml(formatShanghaiDateTime(existing.recordedAt) || existing.recordedAt)} · 更新将保留首次记录时间` : "建档后自动记录时间戳，并在同款精确硬件登录时自动复用显示"}
          </div>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-close" data-modal-close>关闭</button>
      </div>
      <div class="modal-body dp-modal-body">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div class="qs-seg">
            <button type="button" class="qs-seg-btn ${tab === "paste" ? "is-active" : ""} js-dp-tab" data-tab="paste">粘贴 AI 模板导入</button>
            <button type="button" class="qs-seg-btn ${tab === "manual" ? "is-active" : ""} js-dp-tab" data-tab="manual">手动编辑字段</button>
          </div>
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dp-copy-tpl">复制 AI 研判模板</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-run-ai">站内 AI 一键研判</button>
          </div>
        </div>
        <div class="js-dp-paste-pane" ${tab !== "paste" ? "hidden" : ""}>
          <label class="muted-text" style="display:block;font-size:0.78rem;margin-bottom:5px;">直接整段粘贴 ChatGPT / Gemini / Claude 的完整回复（自动提取末尾 JSON 代码块）：</label>
          <textarea class="dp-textarea js-dp-raw" placeholder='在此粘贴 AI 回复内容（包含 {"schema":"quizsprint-device-profile/v1", ...}）'></textarea>
          <div class="dp-preview-box js-dp-preview" style="margin-top:8px;">${renderPreviewSummaryHtml("")}</div>
        </div>
        <div class="js-dp-manual-pane" ${tab !== "manual" ? "hidden" : ""}>
          <div class="ll-detail-grid" style="gap:10px;">
            <label style="display:flex;flex-direction:column;gap:4px;font-size:0.8rem;">
              <span class="muted-text">主推断机型（必填）</span>
              <input type="text" class="js-dp-f-model" value="${escapeHtml(existing?.primaryModel || "")}" placeholder="如：华为 MateBook 14s 2023">
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;font-size:0.8rem;">
              <span class="muted-text">品牌</span>
              <input type="text" class="js-dp-f-brand" value="${escapeHtml(existing?.brand || "")}" placeholder="如：华为 / 苹果 / 联想">
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;font-size:0.8rem;">
              <span class="muted-text">设备形态</span>
              <input type="text" class="js-dp-f-cat" value="${escapeHtml(existing?.category || "")}" placeholder="笔记本电脑 / 台式机 / 手机 / 平板">
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;font-size:0.8rem;">
              <span class="muted-text">置信度</span>
              <select class="js-dp-f-conf">
                ${["高", "中", "低"].map((c) => `<option value="${c}" ${(existing?.confidence || "中") === c ? "selected" : ""}>${c}</option>`).join("")}
              </select>
            </label>
            <label class="ll-detail-wide" style="display:flex;flex-direction:column;gap:4px;font-size:0.8rem;">
              <span class="muted-text">候选机型列表（每行一条，格式：机型名称 | 匹配度 | 差异说明）</span>
              <textarea class="dp-textarea js-dp-f-cands" style="min-height:90px;" placeholder="华为 MateBook 14s 2023 | 高 | 120Hz 触控&#10;华为 MateBook 16s 2023 | 中 | 60Hz 触控">${escapeHtml(buildManualCandidatesText(existing?.candidates))}</textarea>
            </label>
            <label class="ll-detail-wide" style="display:flex;flex-direction:column;gap:4px;font-size:0.8rem;">
              <span class="muted-text">综合摘要</span>
              <input type="text" class="js-dp-f-summary" value="${escapeHtml(existing?.summary || "")}" placeholder="一句话总结设备画像与区分点">
            </label>
            <label class="ll-detail-wide" style="display:flex;flex-direction:column;gap:4px;font-size:0.8rem;">
              <span class="muted-text">风控/异常备注</span>
              <input type="text" class="js-dp-f-risk" value="${escapeHtml(existing?.riskNote || "")}" placeholder="如：无虚拟化或 UA 伪造痕迹">
            </label>
          </div>
        </div>
      </div>
      <div class="modal-foot">
        <div class="row-gap" style="justify-content:flex-end;gap:8px;width:100%;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-close">取消</button>
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-dp-save">确认保存建档</button>
        </div>
      </div>
    </div>
  `;

  modal.innerHTML = renderInner();
  document.body.appendChild(modal);

  const ac = new AbortController();
  const close = () => { ac.abort(); modal.remove(); };
  modal._closeModal = close;
  const rawEl = modal.querySelector(".js-dp-raw");
  const prevEl = modal.querySelector(".js-dp-preview");

  modal.addEventListener("click", async (e) => {
    if (e.target === modal || e.target.closest(".js-dp-close")) return close();
    const tabBtn = e.target.closest(".js-dp-tab");
    if (tabBtn) {
      tab = tabBtn.dataset.tab;
      modal.querySelectorAll(".js-dp-tab").forEach((b) => b.classList.toggle("is-active", b.dataset.tab === tab));
      modal.querySelector(".js-dp-paste-pane").hidden = tab !== "paste";
      modal.querySelector(".js-dp-manual-pane").hidden = tab !== "manual";
      return;
    }
    if (e.target.closest(".js-dp-copy-tpl")) {
      await copyAiPromptForRecord(item);
      return;
    }
    if (e.target.closest(".js-dp-run-ai")) {
      const saved = await runBuiltinAiIdentify(item, { onSaved });
      if (saved) close();
      return;
    }
    if (e.target.closest(".js-dp-save")) {
      const saveBtn = e.target.closest(".js-dp-save");
      saveBtn.disabled = true;
      try {
        if (tab === "paste") {
          const rawText = rawEl.value.trim();
          if (!rawText) { showToast("请先粘贴 AI 返回的研判内容", "bad"); return; }
          const res = await apiRequest("/api/admin/device-profiles/import", {
            method: "POST",
            body: JSON.stringify({
              deviceId: item.deviceId || "",
              logId: item.id || "",
              hardwareHash: item.hardwareHash || "",
              similarHash: item.similarHash || "",
              source: "ai_paste",
              rawText
            })
          });
          showToast(res.msg || "机型档案已保存", "ok");
          await onSaved?.(res.profile);
          close();
          return;
        }
        const primaryModel = modal.querySelector(".js-dp-f-model").value.trim();
        if (!primaryModel) { showToast("请填写主推断机型名称", "bad"); return; }
        const res = await apiRequest("/api/admin/device-profiles/import", {
          method: "POST",
          body: JSON.stringify({
            deviceId: item.deviceId || "",
            logId: item.id || "",
            hardwareHash: item.hardwareHash || "",
            similarHash: item.similarHash || "",
            source: "manual",
            profile: {
              deviceId: item.deviceId || "",
              primaryModel,
              brand: modal.querySelector(".js-dp-f-brand").value.trim(),
              category: modal.querySelector(".js-dp-f-cat").value.trim(),
              confidence: modal.querySelector(".js-dp-f-conf").value,
              candidates: parseManualCandidatesText(modal.querySelector(".js-dp-f-cands").value),
              specs: existing?.specs || {},
              summary: modal.querySelector(".js-dp-f-summary").value.trim(),
              riskNote: modal.querySelector(".js-dp-f-risk").value.trim()
            }
          })
        });
        showToast(res.msg || "机型档案已更新", "ok");
        await onSaved?.(res.profile);
        close();
      } catch (err) {
        showToast(err.message || "保存失败", "bad");
      } finally {
        saveBtn.disabled = false;
      }
    }
  }, { signal: ac.signal });

  rawEl?.addEventListener("input", () => {
    prevEl.innerHTML = renderPreviewSummaryHtml(rawEl.value);
  }, { signal: ac.signal });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  }, { signal: ac.signal });
};

/** 打开「设备机型库管理」弹窗，集中查阅所有已建档机型与记录时间 */
export const openDeviceProfileLibraryModal = async ({ onChanged, onPickDevice } = {}) => {
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.innerHTML = `
    <div class="modal-card modal-shell dp-modal-card" role="dialog" aria-modal="true" aria-label="设备机型库管理">
      <div class="modal-head">
        <div>
          <h3 style="margin:0;font-size:1rem;">已建档设备机型库</h3>
          <div class="muted-text" style="font-size:0.76rem;margin-top:2px;">同款精确硬件签名（含 GPU PCI ID、分辨率、核数、内存、触控、刷新率）登录时会自动复用展示</div>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpl-close" data-modal-close>关闭</button>
      </div>
      <div class="modal-body dp-modal-body">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <input type="search" class="js-dpl-q" placeholder="搜索机型、品牌、设备 ID、硬件签名…" style="flex:1;min-width:200px;height:32px;font-size:0.82rem;">
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dpl-export" title="导出完整机型知识库 JSON，便于跨实例迁移或备份">导出 JSON</button>
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dpl-import" title="导入之前导出的机型库或外部 AI 批量 JSON 文件">导入 JSON</button>
          <input type="file" class="js-dpl-file" accept=".json,application/json" hidden>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpl-refresh">刷新</button>
        </div>
        <div class="dp-lib-list js-dpl-list"><div class="muted-text">加载中...</div></div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const ac = new AbortController();
  const close = () => { ac.abort(); modal.remove(); };
  modal._closeModal = close;
  const listEl = modal.querySelector(".js-dpl-list");
  const qInput = modal.querySelector(".js-dpl-q");
  let profiles = [];
  let allProfilesCache = [];

  const loadList = async () => {
    try {
      const qVal = qInput.value.trim();
      const res = await apiRequest(`/api/admin/device-profiles?q=${encodeURIComponent(qVal)}&limit=300`, { fresh: true, signal: ac.signal });
      if (ac.signal.aborted) return;
      profiles = res.profiles || [];
      if (!qVal) allProfilesCache = profiles;
      if (!profiles.length) {
        listEl.innerHTML = '<div class="muted-text" style="padding:18px;text-align:center;">暂无已建档设备机型</div>';
        return;
      }
      listEl.innerHTML = profiles.map((p) => {
        const rec = formatShanghaiDateTime(p.recordedAt) || p.recordedAt || "-";
        const upd = formatShanghaiDateTime(p.updatedAt) || p.updatedAt || rec;
        const cands = Array.isArray(p.candidates) ? p.candidates : [];
        return `
          <div class="dp-lib-item">
            <div class="row-gap" style="justify-content:space-between;gap:6px;flex-wrap:wrap;">
              <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                <strong>${escapeHtml(p.primaryModel)}</strong>
                <code>${escapeHtml(p.deviceId)}</code>
                ${p.brand ? `<span class="qs-tag">${escapeHtml(p.brand)}</span>` : ""}
                <span class="qs-tag">${escapeHtml(p.confidence || "中")}</span>
                <span class="qs-tag">${escapeHtml(p.sourceLabel || p.source)}</span>
                <span class="qs-tag">命中 ${p.logHits || 0} 次</span>
              </div>
              <div class="row-gap" style="gap:4px;">
                <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dpl-report" data-devid="${escapeHtml(p.deviceId)}">报告</button>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpl-pick" data-devid="${escapeHtml(p.deviceId)}">查轨迹</button>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpl-edit" data-devid="${escapeHtml(p.deviceId)}">编辑</button>
                <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-dpl-del" data-devid="${escapeHtml(p.deviceId)}">删除</button>
              </div>
            </div>
            <div class="muted-text" style="font-size:0.75rem;">
              首次记录：<strong>${escapeHtml(rec)}</strong>${upd !== rec ? ` · 更新：${escapeHtml(upd)}` : ""}${p.hardwareHash ? ` · 硬件签名：<code>${escapeHtml(p.hardwareHash)}</code>` : ""}
            </div>
            ${cands.length > 1 ? `<div class="muted-text" style="font-size:0.75rem;">候选机型：${escapeHtml(cands.map((c) => c.model).filter(Boolean).join(" / "))}</div>` : ""}
            ${p.summary ? `<div style="font-size:0.78rem;">${escapeHtml(p.summary)}</div>` : ""}
          </div>
        `;
      }).join("");
    } catch (err) {
      if (!ac.signal.aborted) listEl.innerHTML = `<div class="muted-text">${escapeHtml(err.message)}</div>`;
    }
  };

  const fileInput = modal.querySelector(".js-dpl-file");

  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    try {
      const rawText = await file.text();
      const res = await apiRequest("/api/admin/device-profiles/import-batch", {
        method: "POST",
        body: JSON.stringify({ rawText, source: "ai_paste" }),
        signal: ac.signal
      });
      if (ac.signal.aborted) return;
      showToast(res.msg || `已导入 ${res.savedCount} 台设备机型`, "ok");
      await loadList();
      await onChanged?.();
    } catch (err) {
      if (!ac.signal.aborted) showToast(err.message || "导入 JSON 失败", "bad");
    }
  }, { signal: ac.signal });

  modal.addEventListener("click", async (e) => {
    if (e.target === modal || e.target.closest(".js-dpl-close")) return close();
    if (e.target.closest(".js-dpl-refresh")) return loadList();
    if (e.target.closest(".js-dpl-import")) { fileInput?.click(); return; }
    if (e.target.closest(".js-dpl-export")) {
      if (!profiles.length) return showToast("当前没有可导出的已建档机型", "bad");
      const { date, time } = shanghaiNowParts();
      const stamp = `${date}-${time.replace(/:/g, "")}`;
      const payload = {
        schema: "quizsprint-device-profiles-batch/v1",
        exportedAt: `${date} ${time}`,
        items: profiles.map((p) => ({
          deviceId: p.deviceId, hardwareHash: p.hardwareHash, similarHash: p.similarHash,
          primaryModel: p.primaryModel, brand: p.brand, category: p.category, confidence: p.confidence,
          candidates: p.candidates || [], specs: p.specs || {}, riskNote: p.riskNote || "", summary: p.summary || ""
        }))
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8;" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `quizsprint-device-profiles-${stamp}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      showToast(`已导出 ${profiles.length} 条设备机型知识库 JSON`, "ok");
      return;
    }
    const reportBtn = e.target.closest(".js-dpl-report");
    if (reportBtn) {
      const target = profiles.find((x) => x.deviceId === reportBtn.dataset.devid);
      if (!target) return;
      const syntheticItem = {
        deviceId: target.deviceId,
        hardwareHash: target.hardwareHash,
        similarHash: target.similarHash,
        deviceProfile: { ...target, matchType: "exact_device", matchedFromDeviceId: target.deviceId }
      };
      openDeviceProfileReportModal(syntheticItem, {
        onCopy: () => copyAiPromptForRecord(syntheticItem),
        onEdit: () => openImportProfileModal(syntheticItem, {
          initialMode: "manual",
          onSaved: async () => { await loadList(); await onChanged?.(); }
        }),
        onDelete: async (devId) => {
          const ok = await openConfirmDialog({ title: "删除机型档案", message: `确定删除设备 ${devId} 的机型档案吗？`, confirmText: "确认删除", danger: true });
          if (!ok || ac.signal.aborted) return false;
          await apiRequest(`/api/admin/device-profiles/${encodeURIComponent(devId)}`, { method: "DELETE", signal: ac.signal });
          showToast("已删除该设备机型档案", "ok");
          await loadList();
          await onChanged?.();
          return true;
        }
      });
      return;
    }
    const pickBtn = e.target.closest(".js-dpl-pick");
    if (pickBtn) {
      const devId = pickBtn.dataset.devid;
      close();
      onPickDevice?.(devId);
      return;
    }
    const editBtn = e.target.closest(".js-dpl-edit");
    if (editBtn) {
      const target = profiles.find((x) => x.deviceId === editBtn.dataset.devid);
      if (!target) return;
      openImportProfileModal(
        { deviceId: target.deviceId, hardwareHash: target.hardwareHash, similarHash: target.similarHash, deviceProfile: target },
        { initialMode: "manual", onSaved: async () => { await loadList(); await onChanged?.(); } }
      );
      return;
    }
    const delBtn = e.target.closest(".js-dpl-del");
    if (delBtn) {
      const devId = delBtn.dataset.devid;
      const ok = await openConfirmDialog({ title: "删除机型档案", message: `确定删除设备 ${devId} 的机型建档记录吗？`, confirmText: "确认删除", danger: true });
      if (!ok || ac.signal.aborted) return;
      try {
        await apiRequest(`/api/admin/device-profiles/${encodeURIComponent(devId)}`, { method: "DELETE", signal: ac.signal });
        showToast("已删除该设备机型档案", "ok");
        await loadList();
        await onChanged?.();
      } catch (err) { showToast(err.message, "bad"); }
    }
  }, { signal: ac.signal });

  let t = null;
  ac.signal.addEventListener("abort", () => clearTimeout(t), { once: true });
  attachSearchSuggest(qInput, {
    getItems: () => buildDeviceProfileSuggestItems(allProfilesCache.length ? allProfilesCache : profiles),
    onSelect: () => { clearTimeout(t); loadList(); },
    onClear: () => { clearTimeout(t); loadList(); },
    emptyTitle: "已建档设备机型库",
    defaultHint: "回车筛选",
    signal: ac.signal
  });
  qInput.addEventListener("input", () => { clearTimeout(t); t = setTimeout(loadList, 200); }, { signal: ac.signal });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); }, { signal: ac.signal });

  await loadList();
};

/** 一站式打开完整设备研判报告弹窗（供登录轨迹 / 在线会话 / 多端 / 账号画像共用） */
export const openProfileReportForRecord = (item, { onChanged, signal } = {}) => {
  if (!item?.deviceProfile) return;
  openDeviceProfileReportModal(item, {
    onCopy: () => copyAiPromptForRecord(item),
    onSyncSignature: () => syncProfileSignatureForRecord(item, { onChanged, signal }),
    onEdit: () => openImportProfileModal(item, { onSaved: () => onChanged?.() }),
    onDelete: async (devId) => {
      const ok = await openConfirmDialog({ title: "删除机型档案", message: `确定删除设备 ${devId} 的机型档案吗？`, confirmText: "确认删除", danger: true });
      if (!ok || signal?.aborted) return false;
      try {
        await apiRequest(`/api/admin/device-profiles/${encodeURIComponent(devId)}`, { method: "DELETE", signal });
        if (!signal?.aborted) { showToast("已删除该设备机型档案", "ok"); await onChanged?.(); }
        return true;
      } catch (err) {
        if (!signal?.aborted) showToast(err.message, "bad");
        return false;
      }
    }
  });
};
