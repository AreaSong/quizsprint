/**
 * 安全中心「前端与性能监控」超管专属面板：
 * 展示首屏性能分位（TTFB/FCP/LCP）、SPA 路由切换与主线程长任务、接口耗时与网络层失败、
 * 前端静默异常聚合（含分类筛选与完整堆栈弹窗）及可选 15 秒自动刷新。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";

const fmtMs = (ms) => {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "-";
  return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`;
};

const vitalTone = (ms, goodMax, warnMax) => {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n <= goodMax) return "is-ok";
  if (n <= warnMax) return "is-warn";
  return "is-bad";
};

const KIND_LABELS = {
  js: ["JS 异常", "qs-tag--bad"],
  promise: ["异步未捕获", "qs-tag--warn"],
  resource: ["资源加载失败", "qs-tag--accent"]
};

const openErrorDetailModal = (err) => {
  const [kLabel, kCls] = KIND_LABELS[err.kind] || ["运行异常", "qs-tag--bad"];
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  const close = () => modal.remove();
  modal._closeModal = close;
  modal.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:680px;">
      <div class="modal-head">
        <h3><span class="qs-tag ${kCls}" style="margin-right:6px;">${escapeHtml(kLabel)}</span>前端静默异常详情</h3>
        <button type="button" class="btn ghost tiny" data-modal-close>关闭</button>
      </div>
      <div class="modal-body stack-form">
        <div><strong>异常摘要</strong><div class="dp-preview-box" style="margin-top:4px;word-break:break-word;">${escapeHtml(err.message)}</div></div>
        <div class="row-gap" style="flex-wrap:wrap;gap:8px;font-size:0.8rem;">
          <span class="qs-tag">页面路由：${escapeHtml(err.route || "/")}</span>
          <span class="qs-tag">累计触发：${err.count} 次</span>
          <span class="qs-tag">终端：${escapeHtml(`${err.lastBrowser || "-"} · ${err.lastOs || "-"}`)}</span>
          <span class="qs-tag">首次：${escapeHtml(formatShanghaiDateTime(err.firstSeen))}</span>
          <span class="qs-tag">最近：${escapeHtml(formatShanghaiDateTime(err.lastSeen))}</span>
        </div>
        ${err.source ? `<div class="muted-text" style="font-size:0.78rem;">来源文件：<code>${escapeHtml(`${err.source}${err.line ? `:${err.line}${err.col ? `:${err.col}` : ""}` : ""}`)}</code></div>` : ""}
        <div><strong>堆栈片段（已自动脱敏去参）</strong><pre class="dp-preview-box mono" style="margin-top:4px;white-space:pre-wrap;word-break:break-all;">${escapeHtml(err.stack || "浏览器未提供堆栈信息（可能是静态资源失败或跨域脚本异常）")}</pre></div>
      </div>
    </div>`;
  modal.addEventListener("click", (e) => { if (e.target === modal || e.target.closest("[data-modal-close]")) close(); });
  document.body.appendChild(modal);
};

const renderKpiCardsHtml = (ov) => {
  const v = ov.vitals || {};
  const s = ov.summary || {};
  const cards = [
    { label: "首字节响应 (TTFB)", main: fmtMs(v.ttfb?.p50), sub: `P95 ${fmtMs(v.ttfb?.p95)} · ${v.ttfb?.count || 0} 采样`, tone: vitalTone(v.ttfb?.p50, 200, 600) },
    { label: "首次内容绘制 (FCP)", main: fmtMs(v.fcp?.p50), sub: `P95 ${fmtMs(v.fcp?.p95)} · DOM ${fmtMs(v.domReady?.p50)}`, tone: vitalTone(v.fcp?.p50, 1200, 2500) },
    { label: "最大内容绘制 (LCP)", main: fmtMs(v.lcp?.p50), sub: `P95 ${fmtMs(v.lcp?.p95)} · 完整 ${fmtMs(v.loadMs?.p50)}`, tone: vitalTone(v.lcp?.p50, 2000, 3800) },
    { label: "页面切换与长任务", main: fmtMs(v.routeSwitch?.p50), sub: `P95 ${fmtMs(v.routeSwitch?.p95)} · 卡顿长任务 ${s.longTaskCount || 0} 次`, tone: (s.longTaskCount || 0) >= 10 ? "is-warn" : "is-ok" },
    { label: "接口耗时与错误率", main: fmtMs(v.api?.p50), sub: `P95 ${fmtMs(v.api?.p95)} · 错误率 ${s.apiErrorRate ?? 0}% (网络层失败 ${s.networkFailCount || 0})`, tone: s.apiErrorRate >= 5 ? "is-bad" : (s.apiErrorRate > 0 ? "is-warn" : "is-ok") },
    { label: "前端静默异常", main: `${s.totalErrorEvents || 0} 次`, sub: `${s.errorBuckets || 0} 类异常聚合 · 断网 ${s.totalOfflineEvents || 0} 次`, tone: (s.totalErrorEvents || 0) > 0 ? "is-warn" : "is-ok" }
  ];
  return `<div class="tm-kpi-grid">${cards.map((c) => `
    <div class="tm-kpi-card ${c.tone}">
      <div class="tm-kpi-label">${escapeHtml(c.label)}</div>
      <div class="tm-kpi-val">${escapeHtml(c.main)}</div>
      <div class="tm-kpi-sub">${escapeHtml(c.sub)}</div>
    </div>`).join("")}</div>`;
};

const renderErrorsSectionHtml = (allErrors = [], kindFilter = "") => {
  const counts = { all: allErrors.length, js: 0, promise: 0, resource: 0 };
  for (const e of allErrors) if (counts[e.kind] !== undefined) counts[e.kind] += 1;
  const list = kindFilter ? allErrors.filter((e) => e.kind === kindFilter) : allErrors;
  const chips = [
    ["", `全部 ${counts.all}`],
    ["js", `JS 异常 ${counts.js}`],
    ["promise", `异步未捕获 ${counts.promise}`],
    ["resource", `资源失败 ${counts.resource}`]
  ].map(([val, lbl]) => `<button type="button" class="ll-stat-btn js-tm-err-kind ${kindFilter === val ? "is-active" : ""}" data-kind="${val}">${lbl}</button>`).join("");

  if (!list.length) {
    return `<div class="tm-section"><div class="tm-sec-head"><strong>前端静默异常聚合</strong><div class="row-gap" style="gap:6px;">${chips}</div></div>${renderEmptyStateHtml({ icon: "check", title: allErrors.length ? "该分类下暂无异常" : "暂无前端异常记录", desc: "未捕获 JS 报错、Promise 异常与静态资源加载失败均会自动去敏聚合在此（重启自动保留快照）。" })}</div>`;
  }
  const rows = list.map((e, idx) => {
    const [kLabel, kCls] = KIND_LABELS[e.kind] || ["运行异常", "qs-tag--bad"];
    const loc = e.source ? `${e.source}${e.line ? `:${e.line}` : ""}` : "内联 / 异步栈";
    return `<tr class="js-tm-err-row" data-idx="${idx}" style="cursor:pointer;" title="点击查看完整异常堆栈">
      <td><span class="qs-tag ${kCls}">${escapeHtml(kLabel)}</span></td>
      <td><div class="tm-err-msg">${escapeHtml(e.message)}</div><div class="tm-err-sub">${escapeHtml(loc)}${e.stack ? ` · ${escapeHtml(e.stack.slice(0, 96))}` : ""}</div></td>
      <td class="mono">${escapeHtml(e.route || "/")}</td>
      <td>${escapeHtml(`${e.lastBrowser || "-"} · ${e.lastOs || "-"}`)}</td>
      <td class="mono"><strong>${e.count}</strong></td>
      <td class="mono">${escapeHtml(formatShanghaiDateTime(e.lastSeen))}</td>
    </tr>`;
  }).join("");
  return `<div class="tm-section">
    <div class="tm-sec-head"><strong>前端静默异常聚合（点行看完整堆栈）</strong><div class="row-gap" style="gap:6px;">${chips}</div></div>
    <div class="table-wrap"><table class="qs-table tm-table">
      <thead><tr><th style="width:105px;">类型</th><th>异常摘要与定位</th><th style="width:105px;">页面路由</th><th style="width:155px;">最近终端</th><th style="width:66px;">次数</th><th style="width:152px;">最近发生</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
};

const renderSlowApisHtml = (apis = []) => {
  if (!apis.length) return `<div class="tm-section"><div class="tm-sec-head"><strong>接口耗时与错误排行</strong><span class="muted-text">暂无接口采样</span></div></div>`;
  const rows = apis.map((a) => `<tr>
    <td class="mono">${escapeHtml(a.path)}</td>
    <td class="mono">${a.count}</td>
    <td class="mono ${a.failCount ? "tm-bad-text" : ""}">${a.failCount}${a.netFailCount ? ` (断网${a.netFailCount})` : ""}</td>
    <td class="mono">${fmtMs(a.avgMs)}</td>
    <td class="mono ${a.p95Ms >= 800 ? "tm-warn-text" : ""}"><strong>${fmtMs(a.p95Ms)}</strong></td>
  </tr>`).join("");
  return `<div class="tm-section">
    <div class="tm-sec-head"><strong>接口耗时与错误排行（Top ${apis.length}）</strong><span class="muted-text">含网络层断连失败</span></div>
    <div class="table-wrap"><table class="qs-table tm-table">
      <thead><tr><th>归一化接口路径</th><th style="width:68px;">采样</th><th style="width:94px;">错误数</th><th style="width:76px;">均值</th><th style="width:76px;">P95</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
};

const renderSlowRoutesHtml = (routes = []) => {
  if (!routes.length) return `<div class="tm-section"><div class="tm-sec-head"><strong>SPA 页面切换与主线程卡顿</strong><span class="muted-text">暂无路由切换或长任务采样</span></div></div>`;
  const rows = routes.map((r) => `<tr>
    <td class="mono">#${escapeHtml(r.route)}</td>
    <td class="mono">${r.switches}</td>
    <td class="mono">${fmtMs(r.p50Ms)}</td>
    <td class="mono ${r.p95Ms >= 400 ? "tm-warn-text" : ""}"><strong>${fmtMs(r.p95Ms)}</strong></td>
    <td class="mono ${r.longTaskCount ? "tm-warn-text" : ""}">${r.longTaskCount}${r.longTaskMaxMs ? ` (峰值 ${fmtMs(r.longTaskMaxMs)})` : ""}</td>
  </tr>`).join("");
  return `<div class="tm-section">
    <div class="tm-sec-head"><strong>SPA 页面切换与主线程卡顿（≥150ms）</strong><span class="muted-text">定位大题库或复杂视图渲染瓶颈</span></div>
    <div class="table-wrap"><table class="qs-table tm-table">
      <thead><tr><th>页面路由</th><th style="width:68px;">切换次</th><th style="width:76px;">P50</th><th style="width:76px;">P95</th><th style="width:136px;">长任务卡顿</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
};

const renderEnvBreakdownHtml = (envs = []) => {
  if (!envs.length) return "";
  const rows = envs.map((g) => `<tr>
    <td>${escapeHtml(g.browser)} · ${escapeHtml(g.os)}</td>
    <td><span class="qs-tag">${escapeHtml(g.net)}</span></td>
    <td class="mono">${g.samples}</td>
    <td class="mono">${fmtMs(g.ttfbP50)}</td>
    <td class="mono">${fmtMs(g.lcpP50)}</td>
    <td class="mono ${g.lcpP95 >= 3500 ? "tm-warn-text" : ""}">${fmtMs(g.lcpP95)}</td>
  </tr>`).join("");
  return `<div class="tm-section">
    <div class="tm-sec-head"><strong>终端与网络体验分布</strong><span class="muted-text">定位特定浏览器或弱网加载瓶颈</span></div>
    <div class="table-wrap"><table class="qs-table tm-table">
      <thead><tr><th>浏览器与系统</th><th style="width:90px;">网络制式</th><th style="width:78px;">采样数</th><th style="width:92px;">TTFB P50</th><th style="width:92px;">LCP P50</th><th style="width:92px;">LCP P95</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
};

export const mountTelemetryMonitorPanel = (host, { signal } = {}) => {
  if (!host) return;
  host.innerHTML = `
    <div class="tm-toolbar">
      <span class="muted-text tm-toolbar-hint" id="tm-meta-hint">正在加载前端静默遥测指标...</span>
      <div class="tm-toolbar-actions">
        <label class="tm-switch-chip" title="每 15 秒自动静默刷新遥测看板">
          <span class="qs-toggle">
            <input id="tm-auto-poll" type="checkbox" class="qs-toggle-input">
            <span class="qs-toggle-track"></span>
          </span>
          <span>15秒自动刷新</span>
        </label>
        <button id="tm-refresh-btn" type="button" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
        <button id="tm-clear-btn" type="button" class="qs-btn qs-btn--danger qs-btn--sm">清空缓冲</button>
      </div>
    </div>
    <div id="tm-body"><p class="muted-text">加载中...</p></div>
  `;

  const bodyEl = host.querySelector("#tm-body");
  const hintEl = host.querySelector("#tm-meta-hint");
  const autoPollEl = host.querySelector("#tm-auto-poll");
  let lastOverview = null;
  let kindFilter = "";
  let pollTimer = null;

  const stopPoll = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
  signal?.addEventListener("abort", stopPoll, { once: true });

  const renderLocal = () => {
    if (!lastOverview) return;
    const ov = lastOverview;
    const s = ov.summary || {};
    if (hintEl) {
      hintEl.textContent = `统计起自 ${formatShanghaiDateTime(ov.startedAt)} · 累计信标 ${s.beacons || 0} 次（低频快照持久化，零个人敏感信息）`;
    }
    bodyEl.innerHTML = `
      ${renderKpiCardsHtml(ov)}
      ${renderErrorsSectionHtml(ov.errors || [], kindFilter)}
      <div class="tm-split-grid">
        ${renderSlowApisHtml(ov.slowApis)}
        ${renderSlowRoutesHtml(ov.slowRoutes)}
      </div>
      ${renderEnvBreakdownHtml(ov.envBreakdown)}
    `;
  };

  const load = async () => {
    try {
      const res = await apiRequest("/api/admin/telemetry/overview", { fresh: true, signal });
      if (signal?.aborted) return;
      lastOverview = res.overview || {};
      renderLocal();
    } catch (err) {
      if (signal?.aborted || err?.name === "AbortError") return;
      bodyEl.innerHTML = `<p class="muted-text">加载遥测数据失败：${escapeHtml(err.message)}</p>`;
    }
  };

  bodyEl.addEventListener("click", (e) => {
    const kindBtn = e.target.closest(".js-tm-err-kind");
    if (kindBtn) {
      kindFilter = kindBtn.dataset.kind || "";
      renderLocal();
      return;
    }
    const row = e.target.closest(".js-tm-err-row");
    if (row && lastOverview) {
      const all = lastOverview.errors || [];
      const list = kindFilter ? all.filter((x) => x.kind === kindFilter) : all;
      const err = list[Number(row.dataset.idx)];
      if (err) openErrorDetailModal(err);
    }
  }, { signal });

  autoPollEl?.addEventListener("change", () => {
    stopPoll();
    if (autoPollEl.checked) pollTimer = setInterval(load, 15_000);
  }, { signal });

  host.querySelector("#tm-refresh-btn")?.addEventListener("click", load, { signal });
  host.querySelector("#tm-clear-btn")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "清空前端遥测缓冲",
      message: "确认清空服务端当前的静默异常聚合、页面性能采样、慢接口统计及持久化快照吗？不影响登录轨迹或业务数据。",
      confirmText: "确认清空",
      danger: true
    });
    if (!ok || signal?.aborted) return;
    try {
      await apiRequest("/api/admin/telemetry/overview", { method: "DELETE" });
      showToast("已清空前端遥测缓冲", "ok");
      load();
    } catch (err) {
      showToast(err.message || "清空失败", "bad");
    }
  }, { signal });

  load();
};
