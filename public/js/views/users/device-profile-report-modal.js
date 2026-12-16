/** 独立「完整设备机型研判报告」弹窗（避免大段 AI 分析撑爆登录轨迹表格） */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderDisclosureHtml } from "../../ui/controls.js";
import { createModalBackdrop } from "../../ui/dialog.js";
import { attachHoverCard } from "../../ui/hover-card.js";
import { computePhysicalDisplayLocal, formatBatteryText, formatTouchText } from "./device-profile-helpers.js";

const renderSpecsGridHtml = (specs = {}) => {
  const entries = [
    ["处理器 (CPU)", specs.cpu],
    ["当前图形核心 (GPU)", specs.gpu],
    ["当前显示模式", specs.display],
    ["内存容量解读", specs.memory]
  ].filter(([, val]) => String(val || "").trim());
  if (!entries.length) return "";
  return `
    <div class="dp-spec-cards">
      ${entries.map(([label, val]) => `
        <div class="dp-spec-card">
          <div class="dp-spec-label">${escapeHtml(label)}</div>
          <div class="dp-spec-val">${escapeHtml(val)}</div>
        </div>
      `).join("")}
    </div>
  `;
};

const renderCandidatesHtml = (cands = []) => {
  if (!Array.isArray(cands) || !cands.length) return "";
  return `
    <div>
      <div class="muted-text" style="font-size:0.78rem;font-weight:600;margin-bottom:6px;">全部候选机型与差异参考 (${cands.length})</div>
      <div class="dp-cand-card-list">
        ${cands.map((c) => {
          const tone = c.match === "高" ? "qs-tag--ok" : (c.match === "低" ? "qs-tag--warn" : "");
          return `
            <div class="dp-cand-card">
              <div class="dp-cand-head">
                <span class="qs-tag ${tone}">${escapeHtml(c.match || "中")}</span>
                <strong>${escapeHtml(c.model || "")}</strong>
              </div>
              ${c.note ? `<div class="dp-cand-note">${escapeHtml(c.note)}</div>` : ""}
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `;
};

const renderRawHwDetailsHtml = (item = {}) => {
  const m = item.clientMeta || {};
  const d = item.hardwareDecoded || {};
  const disp = computePhysicalDisplayLocal(m.screen, m.dpr);
  const phys = d.physicalScreen || disp.physical;
  const rows = [
    ["设备指纹 / 签名", [item.deviceId, item.hardwareHash || d.hardwareHash].filter(Boolean).join(" · ")],
    ["系统与浏览器", [item.deviceModel, item.osDetail, item.browserDetail].filter(Boolean).join(" · ")],
    ["物理显示", phys ? `${m.screen} @${m.dpr || 1}x → ${phys}${d.aspectRatio || disp.ratio ? ` (${d.aspectRatio || disp.ratio})` : ""}` : (m.screen || "")],
    ["刷新率 / 色域 / 触控", [m.refreshHz ? `${m.refreshHz}Hz` : "", m.colorGamut ? m.colorGamut.toUpperCase() : "", m.hdr ? "HDR" : "", formatTouchText(m)].filter(Boolean).join(" · ")],
    ["窗口与多屏", [m.viewport ? `视口 ${m.viewport}` : "", m.outerWindow ? `窗口 ${m.outerWindow}` : "", m.winPos ? `坐标 ${m.winPos}` : "", m.isExtended === true ? "外接多屏" : ""].filter(Boolean).join(" · ")],
    ["核数 / 内存 / 存储", [m.cores ? `${m.cores}核` : "", m.memory ? `${m.memory}GB` : "", m.jsHeapLimitMb ? `JS堆 ${m.jsHeapLimitMb}MB` : "", m.storageQuotaGb ? `配额 ${m.storageQuotaGb}GB${m.incognitoHint ? "(疑似无痕)" : ""}` : "", m.battery ? formatBatteryText(m.battery) : ""].filter(Boolean).join(" · ")],
    ["WebGL / WebGPU", [m.gpu, m.gpuMaxTex ? `Tex:${m.gpuMaxTex}/RB:${m.gpuMaxRb || "-"}/TU:${m.gpuTexUnits || "-"}` : "", m.webgpu ? `WebGPU: ${m.webgpu}` : ""].filter(Boolean).join(" / ")],
    ["音频 / 字体 / 语音 / HTTP", [m.audioSampleRate ? `${m.audioChannels || "-"}ch/${m.audioSampleRate}Hz` : "", Array.isArray(m.osFonts) && m.osFonts.length ? `OS字体:${m.osFonts.join(",")}` : "", m.voiceFamily ? `语音:${m.voiceFamily}` : "", m.httpVersion ? `HTTP/${m.httpVersion}` : "", m.secFetch || ""].filter(Boolean).join(" · ")]
  ].filter(([, v]) => v);
  if (!rows.length) return "";
  return renderDisclosureHtml({
    summary: "查看原始硬件采样指纹",
    attrs: { style: "border:1px solid var(--line);border-radius:8px;padding:8px 10px;background:var(--surface-soft);" },
    bodyClass: "ll-detail-grid",
    bodyHtml: rows.map(([k, v]) => `<div style="font-size:0.76rem;"><span class="muted-text">${escapeHtml(k)}：</span>${escapeHtml(v)}</div>`).join("")
  });
};

const renderHistoryDisclosureHtml = (history = []) => {
  if (!Array.isArray(history) || !history.length) return "";
  return renderDisclosureHtml({
    summary: `查看识别与修正历史 (${history.length})`,
    attrs: { style: "border:1px solid var(--line);border-radius:8px;padding:8px 10px;background:var(--surface-soft);" },
    bodyHtml: `
      <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">
        ${history.map((h) => `
          <div style="font-size:0.75rem;padding:6px 8px;border-radius:6px;border:1px solid var(--line);background:var(--surface);">
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <strong>${escapeHtml(h.primaryModel || "未知")}</strong>
              <span class="qs-tag">${escapeHtml(h.confidence || "中")}</span>
              ${h.verified ? '<span class="qs-tag qs-tag--ok">人工已确认</span>' : ""}
              ${h.promptVersion ? `<span class="qs-tag">Prompt ${escapeHtml(h.promptVersion)}</span>` : ""}
              <span class="muted-text">${escapeHtml(formatShanghaiDateTime(h.at) || h.at || "-")}${h.by ? ` · ${escapeHtml(h.by)}` : ""}</span>
            </div>
            ${h.summary ? `<div class="muted-text" style="margin-top:3px;">${escapeHtml(h.summary)}</div>` : ""}
          </div>
        `).join("")}
      </div>
    `
  });
};

/** 打开独立结构化的设备研判报告弹窗 */
export const openDeviceProfileReportModal = (item, { onCopy, onEdit, onDelete, onSyncSignature, onToggleVerify } = {}) => {
  const p = item?.deviceProfile;
  if (!p?.primaryModel) return;
  const isReuse = p.matchType === "exact_hardware";
  const canSyncSig = Boolean(!isReuse && p.needsSignatureSync && onSyncSignature);
  const canVerify = Boolean(!isReuse && onToggleVerify);
  const recTime = formatShanghaiDateTime(p.recordedAt) || p.recordedAt || "-";
  const updTime = formatShanghaiDateTime(p.updatedAt) || p.updatedAt || recTime;
  const confTone = p.confidence === "高" ? "qs-tag--ok" : (p.confidence === "低" ? "qs-tag--warn" : "");

  const ac = new AbortController();
  const { backdrop: modal, close } = createModalBackdrop({
    html: `
    <div class="modal-card modal-shell dp-modal-card" role="dialog" aria-modal="true" aria-label="设备机型研判报告">
      <div class="modal-head">
        <div>
          <h3 style="margin:0;font-size:1rem;">设备机型研判报告 · <code>${escapeHtml(item.deviceId || p.deviceId || "")}</code></h3>
          <div class="muted-text" style="font-size:0.76rem;margin-top:2px;">
            首次记录：<strong>${escapeHtml(recTime)}</strong>${updTime !== recTime ? ` · 最近更新：${escapeHtml(updTime)}` : ""}${p.recordedBy ? ` · 记录人：${escapeHtml(p.recordedBy)}` : ""}
          </div>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpr-close" data-modal-close>关闭</button>
      </div>
      <div class="modal-body dp-modal-body">
        <div class="dp-report-hero">
          <div class="dp-report-model">${escapeHtml(p.primaryModel)}</div>
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            ${p.brand ? `<span class="qs-tag">${escapeHtml(p.brand)}</span>` : ""}
            ${p.category ? `<span class="qs-tag">${escapeHtml(p.category)}</span>` : ""}
            <span class="qs-tag ${confTone}">置信度：${escapeHtml(p.confidence || "中")}</span>
            ${p.verified ? `<span class="qs-tag qs-tag--ok" title="已人工确认锁定，批量/站内 AI 不会自动覆盖">人工已确认${p.verifiedBy ? ` · ${escapeHtml(p.verifiedBy)}` : ""}</span>` : ""}
            ${p.promptVersion ? `<span class="qs-tag">Prompt ${escapeHtml(p.promptVersion)}</span>` : ""}
            <span class="qs-tag">${escapeHtml(isReuse ? `同硬件精确复用 · 源自 ${p.matchedFromDeviceId}` : (p.sourceLabel || "已建档"))}</span>
          </div>
        </div>
        ${canSyncSig ? `
          <div class="dp-similar-line" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:0;">
            <span>检测到本机最新登录携带更完整的硬件指纹签名（<code>${escapeHtml(p.latestHardwareHash || "")}</code>），同步后同款新机可自动精确复用（保留首次记录时间）。</span>
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dpr-sync">同步最新硬件签名</button>
          </div>
        ` : ""}
        ${renderSpecsGridHtml(p.specs)}
        ${p.summary ? `<div class="dp-note-block"><strong>综合结论：</strong>${escapeHtml(p.summary)}</div>` : ""}
        ${p.riskNote ? `<div class="dp-note-block"><span class="muted-text" style="font-weight:600;">风控与一致性说明：</span>${escapeHtml(p.riskNote)}</div>` : ""}
        ${renderCandidatesHtml(p.candidates)}
        ${renderHistoryDisclosureHtml(p.history)}
        ${renderRawHwDetailsHtml(item)}
      </div>
      <div class="modal-foot">
        <div class="row-gap" style="justify-content:space-between;gap:8px;width:100%;flex-wrap:wrap;">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dpr-copy">复制 AI 研判模板</button>
            ${canVerify ? `<button type="button" class="qs-btn ${p.verified ? "qs-btn--ghost" : "qs-btn--secondary"} qs-btn--sm js-dpr-verify" title="${p.verified ? "解除人工确认锁定，允许后续 AI 覆写" : "标记为人工已确认，防止后续批量/站内 AI 自动覆盖"}">${p.verified ? "解除确认锁定" : "人工确认锁定"}</button>` : ""}
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dpr-edit">${isReuse ? "单独覆写研判" : "更新 / 编辑档案"}</button>
            ${!isReuse ? '<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-dpr-del">删除档案</button>' : ""}
          </div>
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-dpr-close">完成</button>
        </div>
      </div>
    </div>
  `,
    onClose: () => ac.abort()
  });

  modal.addEventListener("click", async (e) => {
    if (e.target.closest(".js-dpr-close")) return close();
    if (e.target.closest(".js-dpr-copy")) { await onCopy?.(item); return; }
    if (e.target.closest(".js-dpr-sync")) {
      const ok = await onSyncSignature?.(item);
      if (ok) close();
      return;
    }
    if (e.target.closest(".js-dpr-verify")) {
      const ok = await onToggleVerify?.(p.deviceId, !p.verified);
      if (ok) close();
      return;
    }
    if (e.target.closest(".js-dpr-edit")) { close(); onEdit?.(item); return; }
    if (e.target.closest(".js-dpr-del")) {
      const ok = await onDelete?.(p.deviceId);
      if (ok) close();
    }
  }, { signal: ac.signal });
};

const shortSpecChip = (raw = "", maxLen = 22) => {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^(?:候选|推断|可能为?|大约|约|疑似|实际)\s*/g, "")
    .split(/[，。,；;\n]/)[0]
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
};

const renderHoverProfileCardHtml = (item) => {
  const p = item?.deviceProfile;
  if (!p?.primaryModel) return "";
  const isReuse = p.matchType === "exact_hardware";
  const recStr = formatShanghaiDateTime(p.recordedAt) || p.recordedAt || "-";
  const candsCnt = Array.isArray(p.candidates) ? p.candidates.length : 0;
  const confTone = p.confidence === "高" ? "qs-tag--ok" : (p.confidence === "低" ? "qs-tag--warn" : "");
  const sp = p.specs || {};
  const d = item.hardwareDecoded || {};
  const chips = [
    shortSpecChip(sp.cpu, 20),
    d.physicalScreen ? `${d.physicalScreen}${item.clientMeta?.refreshHz ? ` ${item.clientMeta.refreshHz}Hz` : ""}` : shortSpecChip(sp.memory, 18)
  ].filter(Boolean).slice(0, 2);
  const srcShort = isReuse ? `复用自 ${p.matchedFromDeviceId}` : (p.sourceLabel || "外部 AI 导入");
  return `
    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;padding-bottom:7px;border-bottom:1px solid var(--line);">
      <strong style="font-size:0.82rem;line-height:1.35;color:var(--ink);word-break:break-word;">${escapeHtml(p.primaryModel)}</strong>
      <span class="qs-tag ${confTone}" style="font-size:0.68rem;flex-shrink:0;">${escapeHtml(p.confidence || "中")}</span>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px;">
      <div style="padding:7px 9px;border-radius:8px;background:var(--surface-2,var(--surface-soft));border:1px solid var(--line);min-width:0;">
        <div class="muted-text" style="font-size:0.68rem;margin-bottom:2px;">品牌与来源</div>
        <div style="font-size:0.79rem;font-weight:700;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml([p.brand, p.category].filter(Boolean).join(" · ") || "已建档终端")}</div>
        <div class="muted-text" style="font-size:0.68rem;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(srcShort)}</div>
      </div>
      <div style="padding:7px 9px;border-radius:8px;background:var(--surface-2,var(--surface-soft));border:1px solid var(--line);min-width:0;">
        <div class="muted-text" style="font-size:0.68rem;margin-bottom:2px;">研判候选</div>
        <div style="font-size:0.79rem;font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums;">${candsCnt > 1 ? `共 ${candsCnt} 款` : (candsCnt === 1 ? "1 款候选" : "未锁定候选")}</div>
        <div style="font-size:0.68rem;margin-top:2px;color:var(--accent);white-space:nowrap;">点击徽标看完整报告</div>
      </div>
    </div>
    ${chips.length ? `
      <div style="display:flex;gap:5px;margin-top:7px;overflow:hidden;">
        ${chips.map((c) => `<span style="font-size:0.69rem;padding:2px 7px;border-radius:999px;background:var(--surface-2,var(--surface-soft));border:1px solid var(--line);color:var(--ink-2,var(--ink));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(c)}</span>`).join("")}
      </div>
    ` : ""}
    <div style="margin-top:8px;padding-top:7px;border-top:1px dashed var(--line);display:flex;flex-direction:column;gap:2px;font-size:0.71rem;font-variant-numeric:tabular-nums;">
      <div style="display:flex;justify-content:space-between;gap:10px;"><span class="muted-text">首次记录</span><span style="color:var(--ink-2,var(--ink));">${escapeHtml(recStr)}</span></div>
      <div style="display:flex;justify-content:space-between;gap:10px;"><span class="muted-text">设备指纹</span><code style="font-size:0.7rem;">${escapeHtml(item.deviceId || p.deviceId || "-")}</code></div>
    </div>
  `;
};

/** 挂载与「在线会话活跃度」同款的 60ms 极速悬浮机型预览卡（紧凑扁平防遮挡） */
export const attachDeviceProfileHoverCard = (container, resolveItemByKey, { signal } = {}) =>
  attachHoverCard(container, {
    selector: ".js-dp-tip-trigger",
    width: 336,
    signal,
    renderHtml: (el) => {
      const item = resolveItemByKey(el.dataset.dpTipKey || "");
      return item?.deviceProfile ? renderHoverProfileCardHtml(item) : "";
    }
  });

/** 切换设备机型档案的人工确认锁定状态（人工确认后免被批量/站内 AI 自动覆盖） */
export const toggleProfileVerifiedForRecord = async (deviceId, nextVerified, { onChanged, signal } = {}) => {
  if (!deviceId) return false;
  try {
    const res = await apiRequest(`/api/admin/device-profiles/${encodeURIComponent(deviceId)}/verify`, {
      method: "PUT",
      body: JSON.stringify({ verified: Boolean(nextVerified) }),
      signal
    });
    if (!signal?.aborted) {
      showToast(res.msg || (nextVerified ? "已人工确认并锁定机型" : "已解除人工确认锁定"), "ok");
      await onChanged?.();
    }
    return true;
  } catch (err) {
    if (!signal?.aborted) showToast(err.message || "更新确认状态失败", "bad");
    return false;
  }
};

/** 将已有设备档案平滑同步至最新完整硬件签名（保留首次记录时间与研判结论） */
export const syncProfileSignatureForRecord = async (item, { onChanged, signal } = {}) => {
  if (!item?.deviceId) return false;
  try {
    const res = await apiRequest("/api/admin/device-profiles/sync-signature", {
      method: "POST",
      body: JSON.stringify({
        deviceId: item.deviceId,
        logId: String(item.id || "").startsWith("log_") ? item.id : "",
        sessionId: String(item.id || "").startsWith("ses_") ? item.id : ""
      }),
      signal
    });
    if (!signal?.aborted) {
      showToast(res.msg || "已同步最新硬件签名", "ok");
      await onChanged?.();
    }
    return true;
  } catch (err) {
    if (!signal?.aborted) showToast(err.message || "同步硬件签名失败", "bad");
    return false;
  }
};
