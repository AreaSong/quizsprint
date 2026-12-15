/**
 * 安全中心「前端与性能监控」超管专属面板：
 * 展示页面核心性能分位（TTFB / FCP / LCP / API 耗时）、前端静默异常聚合、慢接口排行与终端网络体验分布。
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

const renderKpiCardsHtml = (ov) => {
  const v = ov.vitals || {};
  const s = ov.summary || {};
  const cards = [
    { label: "首字节响应 (TTFB)", main: fmtMs(v.ttfb?.p50), sub: `P95 ${fmtMs(v.ttfb?.p95)} · ${v.ttfb?.count || 0} 采样`, tone: vitalTone(v.ttfb?.p50, 200, 600) },
    { label: "首次内容绘制 (FCP)", main: fmtMs(v.fcp?.p50), sub: `P95 ${fmtMs(v.fcp?.p95)} · DOM ${fmtMs(v.domReady?.p50)}`, tone: vitalTone(v.fcp?.p50, 1200, 2500) },
    { label: "最大内容绘制 (LCP)", main: fmtMs(v.lcp?.p50), sub: `P95 ${fmtMs(v.lcp?.p95)} · 完整 ${fmtMs(v.loadMs?.p50)}`, tone: vitalTone(v.lcp?.p50, 2000, 3800) },
    { label: "接口耗时与错误率", main: fmtMs(v.api?.p50), sub: `P95 ${fmtMs(v.api?.p95)} · 错误率 ${s.apiErrorRate ?? 0}% (${s.apiFailCount || 0}/${s.apiSamples || 0})`, tone: s.apiErrorRate >= 5 ? "is-bad" : (s.apiErrorRate > 0 ? "is-warn" : "is-ok") },
    { label: "前端静默异常", main: `${s.totalErrorEvents || 0} 次`, sub: `${s.errorBuckets || 0} 类异常聚合 · 断网 ${s.totalOfflineEvents || 0} 次`, tone: (s.totalErrorEvents || 0) > 0 ? "is-warn" : "is-ok" }
  ];
  return `<div class="tm-kpi-grid">${cards.map((c) => `
    <div class="tm-kpi-card ${c.tone}">
      <div class="tm-kpi-label">${escapeHtml(c.label)}</div>
      <div class="tm-kpi-val">${escapeHtml(c.main)}</div>
      <div class="tm-kpi-sub">${escapeHtml(c.sub)}</div>
    </div>`).join("")}</div>`;
};

const renderErrorsSectionHtml = (errors = []) => {
  if (!errors.length) {
    return `<div class="tm-section"><div class="tm-sec-head"><strong>前端静默异常聚合（JS / Promise / 静态资源）</strong><span class="muted-text">当前运行周期内暂无前端异常</span></div>${renderEmptyStateHtml({ icon: "check", title: "暂无前端异常记录", desc: "所有未捕获 JS 报错、Promise 异常与静态资源加载失败都会自动去敏去重并汇总在此。" })}</div>`;
  }
  const rows = errors.map((e) => {
    const [kLabel, kCls] = KIND_LABELS[e.kind] || ["运行异常", "qs-tag--bad"];
    const loc = e.source ? `${e.source}${e.line ? `:${e.line}` : ""}` : "内联 / 异步栈";
    return `<tr>
      <td><span class="qs-tag ${kCls}">${escapeHtml(kLabel)}</span></td>
      <td><div class="tm-err-msg" title="${escapeHtml(e.stack || e.message)}">${escapeHtml(e.message)}</div><div class="tm-err-sub">${escapeHtml(loc)}${e.stack ? ` · ${escapeHtml(e.stack.slice(0, 110))}` : ""}</div></td>
      <td class="mono">${escapeHtml(e.route || "/")}</td>
      <td>${escapeHtml(`${e.lastBrowser || "-"} · ${e.lastOs || "-"}`)}</td>
      <td class="mono"><strong>${e.count}</strong></td>
      <td class="mono">${escapeHtml(formatShanghaiDateTime(e.lastSeen))}</td>
    </tr>`;
  }).join("");
  return `<div class="tm-section">
    <div class="tm-sec-head"><strong>前端静默异常聚合（${errors.length} 类）</strong><span class="muted-text">自动剔除查询参数与 Token，仅存服务端内存环形缓冲</span></div>
    <div class="table-wrap"><table class="qs-table tm-table">
      <thead><tr><th style="width:105px;">类型</th><th>异常摘要与定位</th><th style="width:110px;">页面路由</th><th style="width:160px;">最近终端</th><th style="width:68px;">次数</th><th style="width:152px;">最近发生</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
};

const renderSlowApisHtml = (apis = []) => {
  if (!apis.length) return `<div class="tm-section"><div class="tm-sec-head"><strong>接口耗时与错误排行</strong><span class="muted-text">暂无接口耗时采样</span></div></div>`;
  const rows = apis.map((a) => `<tr>
    <td class="mono">${escapeHtml(a.path)}</td>
    <td class="mono">${a.count}</td>
    <td class="mono ${a.failCount ? "tm-bad-text" : ""}">${a.failCount}</td>
    <td class="mono">${fmtMs(a.avgMs)}</td>
    <td class="mono ${a.p95Ms >= 800 ? "tm-warn-text" : ""}"><strong>${fmtMs(a.p95Ms)}</strong></td>
    <td class="mono">${fmtMs(a.maxMs)}</td>
  </tr>`).join("");
  return `<div class="tm-section">
    <div class="tm-sec-head"><strong>接口耗时与错误排行（Top ${apis.length}）</strong><span class="muted-text">按 P95 耗时降序，已自动归一化 ID 路径参数</span></div>
    <div class="table-wrap"><table class="qs-table tm-table">
      <thead><tr><th>归一化接口路径</th><th style="width:76px;">采样数</th><th style="width:76px;">错误数</th><th style="width:88px;">均值</th><th style="width:88px;">P95</th><th style="width:88px;">峰值</th></tr></thead>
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
    <div class="tm-sec-head"><strong>终端与网络体验分布</strong><span class="muted-text">定位特定浏览器或弱网环境加载瓶颈</span></div>
    <div class="table-wrap"><table class="qs-table tm-table">
      <thead><tr><th>浏览器与系统</th><th style="width:90px;">网络制式</th><th style="width:78px;">采样数</th><th style="width:92px;">TTFB P50</th><th style="width:92px;">LCP P50</th><th style="width:92px;">LCP P95</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
};

export const mountTelemetryMonitorPanel = (host, { signal } = {}) => {
  if (!host) return;
  host.innerHTML = `
    <div class="qs-bar qs-bar--compact" style="margin-bottom:10px;">
      <div class="qs-bar__group">
        <span class="muted-text" id="tm-meta-hint">正在加载前端静默遥测指标...</span>
      </div>
      <div class="qs-bar__group">
        <button id="tm-refresh-btn" type="button" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
        <button id="tm-clear-btn" type="button" class="qs-btn qs-btn--danger qs-btn--sm">清空缓冲</button>
      </div>
    </div>
    <div id="tm-body"><p class="muted-text">加载中...</p></div>
  `;

  const bodyEl = host.querySelector("#tm-body");
  const hintEl = host.querySelector("#tm-meta-hint");

  const load = async () => {
    try {
      const res = await apiRequest("/api/admin/telemetry/overview", { fresh: true, signal });
      if (signal?.aborted) return;
      const ov = res.overview || {};
      const s = ov.summary || {};
      if (hintEl) {
        hintEl.textContent = `统计起自 ${formatShanghaiDateTime(ov.startedAt)} · 累计信标 ${s.beacons || 0} 次（仅内存缓冲，零个人敏感信息）`;
      }
      bodyEl.innerHTML = `
        ${renderKpiCardsHtml(ov)}
        ${renderErrorsSectionHtml(ov.errors)}
        <div class="tm-split-grid">
          ${renderSlowApisHtml(ov.slowApis)}
          ${renderEnvBreakdownHtml(ov.envBreakdown)}
        </div>
      `;
    } catch (err) {
      if (signal?.aborted || err?.name === "AbortError") return;
      bodyEl.innerHTML = `<p class="muted-text">加载遥测数据失败：${escapeHtml(err.message)}</p>`;
    }
  };

  host.querySelector("#tm-refresh-btn")?.addEventListener("click", load, { signal });
  host.querySelector("#tm-clear-btn")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "清空前端遥测缓冲",
      message: "确认清空服务端内存中当前的静默异常聚合、页面性能采样与慢接口统计吗？此操作仅清理内存缓冲，不影响登录轨迹或业务数据。",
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
