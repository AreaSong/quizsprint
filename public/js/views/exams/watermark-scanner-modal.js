import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { decodeBlindWatermarkFromRgba } from "../../core/blind-watermark.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderCheckChipHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";

const renderTraceResultHtml = (decoded, trace, lookupErr = "") => {
  if (!decoded) {
    return `<div class="wm-scan-empty muted-text"><span>点击「选择截图」或直接按 <strong>Ctrl / Cmd + V</strong> 粘贴考场或管理后台截图（哪怕仅截取 100×100 像素的纯空白区域即可自动解码）</span></div>`;
  }
  if (!decoded.ok) {
    return `
      <div class="wm-scan-card is-warn">
        <div class="wm-scan-head">
          <span class="qs-tag qs-tag--warn">未自动解出数字暗水印</span>
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-wm-go-visual">切换高通显影预览</button>
        </div>
        <p class="muted-text" style="margin:6px 0 0;font-size:0.8125rem;line-height:1.55;">${escapeHtml(decoded.reason || "未识别到有效微格数字水印")}</p>
      </div>
    `;
  }
  const traceCode = `WM-${decoded.traceId.toUpperCase()}`;
  const isAdminTrace = Boolean(trace && String(trace.examId || "").startsWith("admin:"));
  const rows = trace ? (isAdminTrace ? [
    ["溯源编号", `<code>${escapeHtml(traceCode)}</code>`],
    ["操作账号 / 身份", `<strong>${escapeHtml(trace.studentName || trace.nickname || trace.username || "管理员")}</strong>${trace.username ? ` <span class="muted-text">(@${escapeHtml(trace.username)}${trace.studentNo ? ` · ${escapeHtml(trace.studentNo)}` : ""})</span>` : ""}`],
    ["所属组织", escapeHtml(trace.orgLabel || "全站超管")],
    ["访问后台页面", `<strong>${escapeHtml(trace.examTitle || trace.examId)}</strong> <span class="muted-text">(#${escapeHtml(String(trace.examId || "").slice(6))})</span>`],
    ["主机与浏览器", escapeHtml(trace.deviceSummary || "未知终端")],
    ["设备指纹 ID", `<code>${escapeHtml(trace.deviceId || "—")}</code>`],
    ["网络 IP / 归属地", `${escapeHtml(trace.ip || "—")}${trace.ipLocation ? ` <span class="muted-text">（${escapeHtml(trace.ipLocation)}）</span>` : ""}`],
    ["精确存证时间", `${escapeHtml(formatShanghaiDateTime(trace.createdAt) || trace.createdAt || decoded.timeText)} <span class="muted-text">（水印分钟戳 ${escapeHtml(decoded.timeText)}）</span>`]
  ] : [
    ["溯源编号", `<code>${escapeHtml(traceCode)}</code>`],
    ["考生姓名 / 账号", `<strong>${escapeHtml(trace.studentName || trace.nickname || trace.username || "未知")}</strong>${trace.username ? ` <span class="muted-text">(@${escapeHtml(trace.username)}${trace.studentNo && trace.studentNo !== trace.username ? ` · ${escapeHtml(trace.studentNo)}` : ""})</span>` : ""}`],
    ["所属组织 / 班级", escapeHtml(trace.orgLabel || "未分配组织")],
    ["考试场次", escapeHtml(trace.examTitle || trace.examId || "未知考场")],
    ["主机与浏览器", escapeHtml(trace.deviceSummary || "未知终端")],
    ["设备指纹 ID", `<code>${escapeHtml(trace.deviceId || "—")}</code>`],
    ["网络 IP / 归属地", `${escapeHtml(trace.ip || "—")}${trace.ipLocation ? ` <span class="muted-text">（${escapeHtml(trace.ipLocation)}）</span>` : ""}`],
    ["入场存证时间", `${escapeHtml(formatShanghaiDateTime(trace.createdAt) || trace.createdAt || decoded.timeText)} <span class="muted-text">（水印分钟戳 ${escapeHtml(decoded.timeText)}）</span>`]
  ]) : [
    ["溯源编号", `<code>${escapeHtml(traceCode)}</code>`],
    ["点阵内嵌时间", `${escapeHtml(decoded.timeText)}（东八区）`],
    ["后台档案匹配", `<span class="muted-text">${escapeHtml(lookupErr || "当前环境无对应后台记录（离线解码仍有效）")}</span>`]
  ];

  return `
    <div class="wm-scan-card is-ok">
      <div class="wm-scan-head">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <span class="qs-tag qs-tag--ok">数字暗水印解码成功</span>
          ${isAdminTrace ? '<span class="qs-tag qs-tag--warn">管理后台溯源</span>' : ""}
          <span class="qs-tag">CRC-16 校验通过</span>
          <span class="qs-tag">置信度 ${decoded.confidence}%</span>
          <span class="qs-tag">周期 ${decoded.periodPx}px</span>
          ${decoded.correctedBits > 0 ? `<span class="qs-tag">自动纠错 ${decoded.correctedBits} 位</span>` : ""}
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-wm-copy-report">${iconSvg("copy", 13)}<span>复制取证信息</span></button>
      </div>
      <dl class="wm-trace-grid">
        ${rows.map(([k, v]) => `<div class="wm-trace-row"><dt>${k}</dt><dd>${v}</dd></div>`).join("")}
      </dl>
    </div>
  `;
};

const renderHighPassCanvas = (canvas, residual, w, h, gain, invert) => {
  if (!canvas || !residual) return;
  canvas.width = w;
  canvas.height = h;
  const ctx2d = canvas.getContext("2d");
  const out = ctx2d.createImageData(w, h);
  const d = out.data;
  for (let i = 0; i < w * h; i += 1) {
    let v = Math.max(0, Math.min(255, Math.round(128 + residual[i] * gain)));
    if (invert) v = 255 - v;
    const i4 = i * 4;
    d[i4] = v; d[i4 + 1] = v; d[i4 + 2] = v; d[i4 + 3] = 255;
  }
  ctx2d.putImageData(out, 0, 0);
};

/** 管理员本地暗水印自动扫描溯源弹窗（原图不上传，纯本地解码 48px 微格点阵并匹配后台考场档案） */
export const openWatermarkRevealDialog = (modalEl = document.getElementById("site-modal")) => {
  if (!modalEl) return;
  delete modalEl.dataset.lockDismiss;
  modalEl.innerHTML = `
    <div class="modal-card" style="max-width:780px;">
      <div class="modal-head">
        <h3>${iconSvg("eye", 16)} 暗水印自动扫描溯源</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
      </div>
      <div class="stack-form" style="gap:10px;">
        <p class="muted-text" style="margin:0;font-size:0.8125rem;line-height:1.55;">
          在<strong>正式考场</strong>与<strong>管理后台全页面</strong>中，页面均已自动铺设肉眼不可见的 48px 微格数字隐写水印。选择或按 <code>Ctrl/Cmd+V</code> 粘贴任意截图（哪怕仅截一小块纯空白背景），本地即可自动解出<strong>操作账号、访问页面/考场、主机设备、IP 与精确存证时间</strong>（截图原图不上传服务器）。
        </p>
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div class="row-gap" style="gap:8px;">
            <label class="qs-btn qs-btn--primary qs-btn--sm" style="cursor:pointer;">
              <span>选择截图</span>
              <input id="wm-rev-file" type="file" accept="image/*" hidden>
            </label>
            <button type="button" id="wm-rev-save" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>导出显影图</button>
          </div>
          <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
            <div class="qs-seg" role="tablist">
              <button type="button" class="qs-seg-btn is-active" data-wm-tab="decode">自动解码溯源</button>
              <button type="button" class="qs-seg-btn" data-wm-tab="visual">高通显影预览</button>
            </div>
          </div>
        </div>
        <div id="wm-decode-panel">${renderTraceResultHtml(null, null)}</div>
        <div id="wm-visual-panel" hidden>
          <div class="row-gap" style="justify-content:flex-end;gap:12px;margin-bottom:8px;">
            <label class="row-gap" style="font-size:0.7813rem;color:var(--muted);">显影强度 <input id="wm-rev-gain" type="range" min="10" max="96" value="36" style="width:110px;"><strong id="wm-rev-gain-v" style="min-width:26px;">36x</strong></label>
            ${renderCheckChipHtml({ id: "wm-rev-inv", label: "反相", size: "sm", className: "sec-check-chip" })}
          </div>
          <div class="wm-reveal-stage"><canvas id="wm-rev-canvas" hidden></canvas><span id="wm-rev-empty" class="muted-text">请先粘贴或选择一张考场截图</span></div>
        </div>
      </div>
    </div>
  `;
  modalEl.hidden = false;

  let activeTab = "decode";
  let lastScan = null;
  let lastTrace = null;
  let imgW = 0;
  let imgH = 0;

  const decodePanel = modalEl.querySelector("#wm-decode-panel");
  const visualPanel = modalEl.querySelector("#wm-visual-panel");
  const canvas = modalEl.querySelector("#wm-rev-canvas");
  const gainEl = modalEl.querySelector("#wm-rev-gain");
  const gainValEl = modalEl.querySelector("#wm-rev-gain-v");
  const invEl = modalEl.querySelector("#wm-rev-inv");
  const emptyEl = modalEl.querySelector("#wm-rev-empty");
  const saveBtn = modalEl.querySelector("#wm-rev-save");

  const setTab = (tab) => {
    activeTab = tab === "visual" ? "visual" : "decode";
    modalEl.querySelectorAll("[data-wm-tab]").forEach((b) => b.classList.toggle("is-active", b.dataset.wmTab === activeTab));
    if (decodePanel) decodePanel.hidden = activeTab !== "decode";
    if (visualPanel) visualPanel.hidden = activeTab !== "visual";
    if (activeTab === "visual" && lastScan?.residual) {
      renderHighPassCanvas(canvas, lastScan.residual, imgW, imgH, Number(gainEl.value || 36), Boolean(invEl.checked));
    }
  };

  const scanImage = async (img) => {
    // 1:1 原生像素采样（不缩放插值以免破坏 Retina 2x 微格周期），超大整屏图取居中 1200×900 区域兼顾精度与速度
    imgW = Math.min(img.width, 1200);
    imgH = Math.min(img.height, 900);
    const sx = Math.max(0, Math.floor((img.width - imgW) / 2));
    const sy = Math.max(0, Math.floor((img.height - imgH) / 2));
    const tmp = document.createElement("canvas");
    tmp.width = imgW; tmp.height = imgH;
    const ctx2d = tmp.getContext("2d", { willReadFrequently: true });
    ctx2d.drawImage(img, sx, sy, imgW, imgH, 0, 0, imgW, imgH);
    const { data } = ctx2d.getImageData(0, 0, imgW, imgH);

    if (decodePanel) decodePanel.innerHTML = '<div class="wm-scan-empty muted-text">正在本地扫描微格数字暗水印...</div>';
    await new Promise((r) => setTimeout(r, 16));
    lastScan = decodeBlindWatermarkFromRgba(data, imgW, imgH);
    lastTrace = null;
    if (lastScan?.residual) {
      renderHighPassCanvas(canvas, lastScan.residual, imgW, imgH, Number(gainEl.value || 36), Boolean(invEl.checked));
      if (canvas) canvas.hidden = false;
      if (emptyEl) emptyEl.hidden = true;
      if (saveBtn) saveBtn.hidden = false;
    }

    let lookupErr = "";
    if (lastScan.ok && lastScan.traceId) {
      try {
        const res = await apiRequest(`/api/admin/watermark-traces/${encodeURIComponent(lastScan.traceId)}`, { fresh: true, silent: true });
        lastTrace = res?.trace || null;
      } catch (err) {
        lookupErr = err?.message || "未查询到对应考场档案";
      }
    }
    if (decodePanel) decodePanel.innerHTML = renderTraceResultHtml(lastScan, lastTrace, lookupErr);
    if (lastScan.ok) {
      setTab("decode");
      const isAdminTrace = Boolean(lastTrace && String(lastTrace.examId || "").startsWith("admin:"));
      const toastMsg = lastTrace
        ? (isAdminTrace ? `已溯源至管理后台「${lastTrace.studentName || lastTrace.username} · ${lastTrace.examTitle}」` : `已溯源至考生「${lastTrace.studentName || lastTrace.username}」`)
        : `已解出数字暗水印 WM-${lastScan.traceId.toUpperCase()}`;
      showToast(toastMsg, "ok");
    }
  };

  const loadBlob = (blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); scanImage(img); };
    img.onerror = () => { URL.revokeObjectURL(url); showToast("无法解析该图片", "bad"); };
    img.src = url;
  };

  const ac = new AbortController();
  const { signal } = ac;
  const close = () => { modalEl.hidden = true; ac.abort(); };
  document.addEventListener("paste", (e) => {
    if (modalEl.hidden) return;
    const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith("image/"));
    if (item) loadBlob(item.getAsFile());
  }, { signal });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !modalEl.hidden) close(); }, { signal });
  modalEl.addEventListener("click", (e) => {
    if (e.target === modalEl || e.target.closest("[data-modal-close]")) return close();
    const tabBtn = e.target.closest("[data-wm-tab]");
    if (tabBtn) return setTab(tabBtn.dataset.wmTab);
    if (e.target.closest(".js-wm-go-visual")) return setTab("visual");
    if (e.target.closest(".js-wm-copy-report") && lastScan?.ok) {
      const isAdminTrace = Boolean(lastTrace && String(lastTrace.examId || "").startsWith("admin:"));
      const lines = [
        `溯源编号：WM-${lastScan.traceId.toUpperCase()}`,
        lastTrace ? `${isAdminTrace ? "操作账号" : "考生"}：${lastTrace.studentName || ""} (@${lastTrace.username || ""}) ${lastTrace.orgLabel || ""}` : "",
        lastTrace ? `${isAdminTrace ? "访问页面" : "考试"}：${lastTrace.examTitle || ""}` : "",
        lastTrace ? `终端/主机：${lastTrace.deviceSummary || ""} | 设备指纹：${lastTrace.deviceId || ""}` : "",
        lastTrace ? `IP：${lastTrace.ip || ""} (${lastTrace.ipLocation || ""})` : "",
        `时间：${lastTrace ? (formatShanghaiDateTime(lastTrace.createdAt) || lastScan.timeText) : lastScan.timeText} | 置信度：${lastScan.confidence}%`
      ].filter(Boolean).join("\n");
      navigator.clipboard?.writeText(lines).then(() => showToast("已复制取证溯源报告", "ok")).catch(() => {});
    }
  }, { signal });
  modalEl.querySelector("#wm-rev-file")?.addEventListener("change", (e) => loadBlob(e.target.files?.[0]), { signal });
  saveBtn?.addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = lastScan?.ok ? `watermark-${lastScan.traceId}.png` : "watermark-reveal.png";
    a.click();
  }, { signal });
  gainEl?.addEventListener("input", () => {
    if (gainValEl) gainValEl.textContent = `${gainEl.value}x`;
    if (lastScan?.residual) renderHighPassCanvas(canvas, lastScan.residual, imgW, imgH, Number(gainEl.value || 36), Boolean(invEl.checked));
  }, { signal });
  invEl?.addEventListener("change", () => {
    if (lastScan?.residual) renderHighPassCanvas(canvas, lastScan.residual, imgW, imgH, Number(gainEl.value || 36), Boolean(invEl.checked));
  }, { signal });
};
