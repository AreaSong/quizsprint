/**
 * 安全中心「前端与性能监控」超管专属面板：
 * 展示首屏性能分位（TTFB/FCP/LCP）、SPA 路由切换与主线程长任务、接口耗时与网络层失败、
 * 前端静默异常聚合（0 异常紧凑健康条 / 分类筛选 / 一键复制给 AI 修复 / 完整堆栈弹窗）与服务端异常联动。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { attachSearchSuggest } from "../../ui/search-suggest.js";
import { formatClientNetGrade } from "./device-profile-helpers.js";
import { createTelemetrySuggestLoader } from "./security-search-helpers.js";
import { buildPersonalDiagnosisAiPrompt, renderActiveUsersTableHtml, renderPersonalDiagnosisCardHtml } from "./telemetry-diagnosis-ui.js";

const fmtMs = (ms) => { const n = Number(ms); return (!Number.isFinite(n) || n <= 0) ? "-" : (n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`); };
const vitalTone = (ms, goodMax, warnMax) => { const n = Number(ms); return (!Number.isFinite(n) || n <= 0) ? "" : (n <= goodMax ? "is-ok" : (n <= warnMax ? "is-warn" : "is-bad")); };

const KIND_LABELS = {
  js: ["JS 异常", "qs-tag--bad"],
  promise: ["异步未捕获", "qs-tag--warn"],
  resource: ["资源加载失败", "qs-tag--accent"]
};

const copyTextSafe = async (text, okMsg = "已复制到剪贴板") => {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      showToast(okMsg, "ok");
      return true;
    }
  } catch { /* fallback */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0;pointer-events:none;";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    showToast(ok ? okMsg : "复制失败，请手动复制", ok ? "ok" : "bad");
    return ok;
  } catch {
    showToast("复制失败，请手动复制", "bad");
    return false;
  }
};

const buildSingleErrorAiPrompt = (err) => {
  const kindName = KIND_LABELS[err.kind]?.[0] || "运行异常";
  const loc = err.source ? `${err.source}${err.line ? `:${err.line}${err.col ? `:${err.col}` : ""}` : ""}` : "（未捕获文件行号）";
  return [
    "请帮我排查并修复 QuizSprint 前端监控捕获到的这条线上报错：",
    "",
    `- 异常类型：${kindName} (${err.kind || "js"})`,
    `- 报错摘要：${err.message || "-"}`,
    `- 触发页面路由：#${err.route || "/"}`,
    `- 来源位置：${loc}`,
    `- 终端环境：${err.lastBrowser || "-"} · ${err.lastOs || "-"}`,
    `- 触发统计：累计 ${err.count || 1} 次（首次 ${formatShanghaiDateTime(err.firstSeen)} / 最近 ${formatShanghaiDateTime(err.lastSeen)}）`,
    ...(err.stack ? ["", "堆栈信息：", "```text", err.stack, "```"] : []),
    "",
    "要求：请定位具体源码文件与根因，给出最小改动的修复方案并说明如何验证（若是失效图片/静态资源引用，请说明对应数据或清理路径）。"
  ].join("\n");
};

const buildAllErrorsAiPrompt = (errors = []) => {
  const items = errors.slice(0, 15).map((e, i) => {
    const kindName = KIND_LABELS[e.kind]?.[0] || "运行异常";
    const loc = e.source ? `${e.source}${e.line ? `:${e.line}` : ""}` : "无行号";
    return [
      `### ${i + 1}. [${kindName}] ${e.message}`,
      `- 路由：#${e.route || "/"} ｜ 来源：${loc} ｜ 次数：${e.count || 1} ｜ 终端：${e.lastBrowser || "-"} · ${e.lastOs || "-"} ｜ 最近：${formatShanghaiDateTime(e.lastSeen)}`,
      ...(e.stack ? ["```text", e.stack, "```"] : [])
    ].join("\n");
  });
  return [
    `请帮我逐条排查并修复 QuizSprint 前端静默监控汇总的 ${errors.length} 类报错（已自动去重脱敏）：`,
    "",
    ...items,
    "",
    "要求：请按优先级列出每条报错的根因、对应文件位置与修复方案。"
  ].join("\n");
};

const buildServerErrorAiPrompt = (r) => [
  "请帮我排查并修复 QuizSprint 服务端捕获的以下 500 级异常：",
  "",
  `- 错误编号 (X-Request-Id)：${r.requestId || "-"}`,
  `- 请求接口：${r.method || ""} ${r.pathname || ""} (HTTP ${r.status || 500})`,
  `- 发生时间：${formatShanghaiDateTime(r.at || r.ts || "")}`,
  `- 错误信息：${r.message || "服务内部错误"}`,
  ...(r.stack ? ["", "服务端堆栈：", "```text", String(r.stack).slice(0, 1400), "```"] : []),
  "",
  "要求：请定位根因文件与触发条件，给出根治修复代码与回归测试要点。"
].join("\n");

const buildHealthBriefMarkdown = (ov) => {
  const v = ov.vitals || {};
  const s = ov.summary || {};
  const lines = [
    `# QuizSprint 前端与性能健康简报`,
    `- 统计窗口：${formatShanghaiDateTime(ov.startedAt)} ~ ${formatShanghaiDateTime(ov.updatedAt)}（累计信标 ${s.beacons || 0} 次）`,
    `- 核心加载分位：TTFB P50 ${fmtMs(v.ttfb?.p50)} / P95 ${fmtMs(v.ttfb?.p95)}；FCP P50 ${fmtMs(v.fcp?.p50)}；LCP P50 ${fmtMs(v.lcp?.p50)} / P95 ${fmtMs(v.lcp?.p95)}`,
    `- 路由与卡顿：SPA 切换 P50 ${fmtMs(v.routeSwitch?.p50)} / P95 ${fmtMs(v.routeSwitch?.p95)}；长任务(>=150ms) ${s.longTaskCount || 0} 次`,
    `- 接口与网络：API P50 ${fmtMs(v.api?.p50)} / P95 ${fmtMs(v.api?.p95)}；错误率 ${s.apiErrorRate ?? 0}%（网络层失败 ${s.networkFailCount || 0}，断网 ${s.totalOfflineEvents || 0} 次）`,
    `- 前端异常：${s.totalErrorEvents || 0} 次（${s.errorBuckets || 0} 类聚合）`
  ];
  if ((ov.slowApis || []).length) {
    lines.push("", "## 慢接口 Top 5");
    for (const a of ov.slowApis.slice(0, 5)) {
      lines.push(`- ${a.path}：采样 ${a.count}，错误 ${a.failCount}（断网 ${a.netFailCount || 0}），均值 ${fmtMs(a.avgMs)}，P95 ${fmtMs(a.p95Ms)}`);
    }
  }
  if ((ov.errors || []).length) {
    lines.push("", "## 前端异常 Top 5");
    for (const e of ov.errors.slice(0, 5)) {
      lines.push(`- [${e.kind}] (${e.count}次 @ #${e.route}) ${e.message}${e.source ? ` [${e.source}:${e.line}]` : ""}`);
    }
  }
  return lines.join("\n");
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
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-err-copy-ai">复制给 AI 修复</button>
          <button type="button" class="btn ghost tiny" data-modal-close>关闭</button>
        </div>
      </div>
      <div class="modal-body stack-form">
        <div><strong>异常摘要</strong><div class="dp-preview-box" style="margin-top:4px;word-break:break-word;">${escapeHtml(err.message)}</div></div>
        <div class="row-gap" style="flex-wrap:wrap;gap:8px;font-size:0.8rem;">
          <span class="qs-tag">页面路由：#${escapeHtml(err.route || "/")}</span>
          <span class="qs-tag">累计触发：${err.count} 次</span>
          <span class="qs-tag">终端：${escapeHtml(`${err.lastBrowser || "-"} · ${err.lastOs || "-"}`)}</span>
          <span class="qs-tag">首次：${escapeHtml(formatShanghaiDateTime(err.firstSeen))}</span>
          <span class="qs-tag">最近：${escapeHtml(formatShanghaiDateTime(err.lastSeen))}</span>
        </div>
        ${err.source ? `<div class="muted-text" style="font-size:0.78rem;">来源文件：<code>${escapeHtml(`${err.source}${err.line ? `:${err.line}${err.col ? `:${err.col}` : ""}` : ""}`)}</code></div>` : ""}
        <div><strong>堆栈片段（已自动脱敏去参）</strong><pre class="dp-preview-box mono" style="margin-top:4px;white-space:pre-wrap;word-break:break-all;">${escapeHtml(err.stack || "浏览器未提供堆栈信息（可能是静态资源失败或跨域脚本异常）")}</pre></div>
      </div>
    </div>`;
  modal.addEventListener("click", (e) => {
    if (e.target.closest(".js-err-copy-ai")) {
      copyTextSafe(buildSingleErrorAiPrompt(err), "已复制 AI 修复提示词，可直接发给 AI");
      return;
    }
    if (e.target === modal || e.target.closest("[data-modal-close]")) close();
  });
  document.body.appendChild(modal);
};

const openServerErrorsQuickModal = async (signal) => {
  let rows = [];
  try {
    const res = await apiRequest("/api/admin/server-errors?limit=40", { fresh: true, signal });
    rows = res.errors || [];
  } catch (err) {
    if (!signal?.aborted) showToast(err.message || "读取服务端异常失败", "bad");
    return;
  }
  if (signal?.aborted) return;
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  const close = () => modal.remove();
  modal._closeModal = close;
  const bodyHtml = rows.length ? rows.map((r, idx) => `
    <div class="dp-preview-box" style="margin-bottom:8px;">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <div><code class="tm-bad-text">${escapeHtml(r.requestId || "-")}</code> <strong>${escapeHtml(r.method || "")} ${escapeHtml(r.pathname || "")}</strong> <span class="qs-tag qs-tag--bad">${r.status || 500}</span></div>
        <div class="row-gap" style="gap:6px;">
          <span class="muted-text mono" style="font-size:0.74rem;">${escapeHtml(formatShanghaiDateTime(r.at || r.ts || ""))}</span>
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-srv-copy-ai" data-idx="${idx}">复制给 AI</button>
        </div>
      </div>
      <div style="margin-top:4px;font-weight:600;">${escapeHtml(r.message || "服务内部错误")}</div>
      ${r.stack ? `<pre class="mono muted-text" style="margin:4px 0 0;font-size:0.72rem;white-space:pre-wrap;word-break:break-all;">${escapeHtml(String(r.stack).slice(0, 600))}</pre>` : ""}
    </div>`).join("") : `<div class="tm-health-ok-bar">✓ 服务端当前内存异常缓冲为空，暂无 500 级错误堆栈。</div>`;
  modal.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:760px;">
      <div class="modal-head">
        <h3>服务端最近异常堆栈（X-Request-Id · 共 ${rows.length} 条）</h3>
        <button type="button" class="btn ghost tiny" data-modal-close>关闭</button>
      </div>
      <div class="modal-body" style="max-height:70vh;overflow:auto;">${bodyHtml}</div>
    </div>`;
  modal.addEventListener("click", (e) => {
    const cBtn = e.target.closest(".js-srv-copy-ai");
    if (cBtn) {
      const row = rows[Number(cBtn.dataset.idx)];
      if (row) copyTextSafe(buildServerErrorAiPrompt(row), "已复制服务端报错 AI 修复提示词");
      return;
    }
    if (e.target === modal || e.target.closest("[data-modal-close]")) close();
  });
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
  if (!allErrors.length) {
    return `<div class="tm-health-ok-bar"><span><strong>✓ 前端运行健康</strong> · 当前周期内无未捕获 JS 报错、Promise 异常或静态资源加载失败（重启自动保留快照）</span><span class="qs-tag qs-tag--ok">0 异常</span></div>`;
  }
  const counts = { all: allErrors.length, js: 0, promise: 0, resource: 0 };
  for (const e of allErrors) if (counts[e.kind] !== undefined) counts[e.kind] += 1;
  const list = kindFilter ? allErrors.filter((e) => e.kind === kindFilter) : allErrors;
  const chips = [
    ["", `全部 ${counts.all}`],
    ["js", `JS 异常 ${counts.js}`],
    ["promise", `异步未捕获 ${counts.promise}`],
    ["resource", `资源失败 ${counts.resource}`]
  ].map(([val, lbl]) => `<button type="button" class="ll-stat-btn js-tm-err-kind ${kindFilter === val ? "is-active" : ""}" data-kind="${val}">${lbl}</button>`).join("");

  const rows = list.length ? list.map((e, idx) => {
    const [kLabel, kCls] = KIND_LABELS[e.kind] || ["运行异常", "qs-tag--bad"];
    const loc = e.source ? `${e.source}${e.line ? `:${e.line}` : ""}` : "内联 / 异步栈";
    return `<tr class="js-tm-err-row" data-idx="${idx}" style="cursor:pointer;" title="点击查看完整异常堆栈">
      <td><span class="qs-tag ${kCls}">${escapeHtml(kLabel)}</span></td>
      <td><div class="tm-err-msg">${escapeHtml(e.message)}</div><div class="tm-err-sub">${escapeHtml(loc)}${e.stack ? ` · ${escapeHtml(e.stack.slice(0, 96))}` : ""}</div></td>
      <td class="mono">${escapeHtml(e.route || "/")}</td>
      <td>${escapeHtml(`${e.lastBrowser || "-"} · ${e.lastOs || "-"}`)}</td>
      <td class="mono"><strong>${e.count}</strong></td>
      <td class="mono">${escapeHtml(formatShanghaiDateTime(e.lastSeen))}</td>
      <td><button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-tm-err-copy-ai" data-idx="${idx}" title="复制完整报错上下文与修复提示词给 AI">复制给 AI</button></td>
    </tr>`;
  }).join("") : `<tr><td colspan="7" class="muted-text" style="text-align:center;padding:14px;">该分类下暂无异常记录</td></tr>`;

  return `<div class="tm-section">
    <div class="tm-sec-head">
      <strong>前端静默异常聚合（点行看完整堆栈）</strong>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        ${chips}
        ${list.length ? `<button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-tm-err-copy-all" title="打包当前列表全部报错为 AI 修复提示词">全部复制给 AI</button>` : ""}
      </div>
    </div>
    <div class="table-wrap"><table class="qs-table tm-table">
      <thead><tr><th style="width:102px;">类型</th><th>异常摘要与定位</th><th style="width:96px;">页面路由</th><th style="width:155px;">最近终端</th><th style="width:58px;">次数</th><th style="width:148px;">最近发生</th><th style="width:92px;">操作</th></tr></thead>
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
    <td><span class="qs-tag" title="浏览器等效网速分档（桌面端 Wi-Fi/宽带按规范最高封顶为 4G+）">${escapeHtml(formatClientNetGrade(g.net))}</span></td>
    <td class="mono">${g.samples}</td>
    <td class="mono">${fmtMs(g.ttfbP50)}</td>
    <td class="mono">${fmtMs(g.lcpP50)}</td>
    <td class="mono ${g.lcpP95 >= 3500 ? "tm-warn-text" : ""}">${fmtMs(g.lcpP95)}</td>
  </tr>`).join("");
  return `<div class="tm-section">
    <div class="tm-sec-head"><strong>终端与网络体验分布</strong><span class="muted-text">定位特定浏览器或弱网加载瓶颈</span></div>
    <div class="table-wrap"><table class="qs-table tm-table">
      <thead><tr><th>浏览器与系统</th><th style="width:142px;" title="浏览器等效速度分档，非物理网卡类型">网络档位</th><th style="width:78px;">采样数</th><th style="width:92px;">TTFB P50</th><th style="width:92px;">LCP P50</th><th style="width:92px;">LCP P95</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </div>`;
};

export const mountTelemetryMonitorPanel = (host, { signal } = {}) => {
  if (!host) return;
  host.innerHTML = `
    <div class="tm-toolbar">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        <form id="tm-scope-form" class="row-gap" style="gap:5px;">
          <input id="tm-scope-input" type="search" placeholder="锁定用户账号或设备ID对比…" style="width:230px;height:30px;font-size:0.78rem;">
          <button type="submit" class="qs-btn qs-btn--secondary qs-btn--sm">个人定位</button>
          <button type="button" id="tm-scope-reset" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>返回全局</button>
        </form>
        <span class="muted-text tm-toolbar-hint" id="tm-meta-hint">正在加载前端静默遥测指标...</span>
      </div>
      <div class="tm-toolbar-actions">
        <label class="tm-switch-chip" title="每 15 秒自动静默刷新遥测看板">
          <span class="qs-toggle">
            <input id="tm-auto-poll" type="checkbox" class="qs-toggle-input">
            <span class="qs-toggle-track"></span>
          </span>
          <span>15秒自动刷新</span>
        </label>
        <button id="tm-copy-brief-btn" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" title="复制脱敏性能与异常简报（可发给 AI 诊断）">复制简报</button>
        <button id="tm-srv-err-btn" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" title="联动查看服务端最近 500 级异常堆栈">服务端异常</button>
        <button id="tm-refresh-btn" type="button" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
        <button id="tm-clear-btn" type="button" class="qs-btn qs-btn--danger qs-btn--sm">清空缓冲</button>
      </div>
    </div>
    <div id="tm-body" class="view-scroll tm-body-scroll"><p class="muted-text">加载中...</p></div>
  `;

  const bodyEl = host.querySelector("#tm-body");
  const hintEl = host.querySelector("#tm-meta-hint");
  const autoPollEl = host.querySelector("#tm-auto-poll");
  const scopeInput = host.querySelector("#tm-scope-input");
  const scopeResetBtn = host.querySelector("#tm-scope-reset");
  let lastOverview = null;
  let cachedActiveUsers = [];
  let kindFilter = "";
  let lockedTarget = "";
  let pollTimer = null;

  const stopPoll = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
  signal?.addEventListener("abort", stopPoll, { once: true });

  const renderLocal = () => {
    if (!lastOverview) return;
    const ov = lastOverview;
    const s = ov.summary || {};
    const isPersonal = ov.scope?.mode === "user";
    if (scopeResetBtn) scopeResetBtn.hidden = !isPersonal;
    if (hintEl) {
      hintEl.textContent = isPersonal
        ? `已锁定「${ov.scope.user || ov.scope.deviceId}」对比全站基线 · 命中 ${s.beacons || 0} 次采样`
        : `全局视角 · 统计起自 ${formatShanghaiDateTime(ov.startedAt)} · 累计信标 ${s.beacons || 0} 次`;
    }
    bodyEl.innerHTML = `
      ${isPersonal ? renderPersonalDiagnosisCardHtml(ov) : ""}
      ${renderKpiCardsHtml(ov)}
      ${renderErrorsSectionHtml(ov.errors || [], kindFilter)}
      <div class="tm-split-grid">
        ${renderSlowApisHtml(ov.slowApis)}
        ${renderSlowRoutesHtml(ov.slowRoutes)}
      </div>
      ${isPersonal ? "" : renderActiveUsersTableHtml(ov.activeUsers || [])}
      ${renderEnvBreakdownHtml(ov.envBreakdown)}
    `;
  };

  let loadSeq = 0;
  const load = async () => {
    const seq = ++loadSeq;
    try {
      const q = lockedTarget
        ? (/^DEV-/i.test(lockedTarget) ? `?deviceId=${encodeURIComponent(lockedTarget)}` : `?user=${encodeURIComponent(lockedTarget)}`)
        : "";
      const res = await apiRequest(`/api/admin/telemetry/overview${q}`, { fresh: true, signal });
      if (signal?.aborted || seq !== loadSeq) return;
      lastOverview = res.overview || {};
      if (Array.isArray(lastOverview.activeUsers) && lastOverview.activeUsers.length) cachedActiveUsers = lastOverview.activeUsers;
      renderLocal();
    } catch (err) {
      if (signal?.aborted || seq !== loadSeq || err?.name === "AbortError") return;
      bodyEl.innerHTML = `<p class="muted-text">加载遥测数据失败：${escapeHtml(err.message)}</p>`;
    }
  };

  const scopeSuggest = attachSearchSuggest(scopeInput, {
    getItems: createTelemetrySuggestLoader(() => cachedActiveUsers, signal),
    onSelect: (it) => lockOnTarget(it.value),
    onClear: () => { if (lockedTarget) lockOnTarget(""); },
    emptyTitle: "活跃账号与终端 · 点选直接锁定对比",
    defaultHint: "回车锁定",
    signal
  });
  const lockOnTarget = (val = "") => {
    lockedTarget = String(val || "").trim();
    if (scopeInput) { scopeInput.value = lockedTarget; scopeSuggest?.syncClear(); }
    kindFilter = "";
    load();
  };

  host.querySelector("#tm-scope-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    lockOnTarget(scopeInput?.value || "");
  }, { signal });
  scopeResetBtn?.addEventListener("click", () => lockOnTarget(""), { signal });

  bodyEl.addEventListener("click", (e) => {
    const pickUser = e.target.closest(".js-tm-pick-user");
    if (pickUser) { lockOnTarget(pickUser.dataset.user || ""); return; }
    if (e.target.closest(".js-tm-clear-scope")) { lockOnTarget(""); return; }
    if (e.target.closest(".js-tm-copy-diag") && lastOverview) {
      copyTextSafe(buildPersonalDiagnosisAiPrompt(lastOverview), "已复制个人卡顿对比诊断给 AI");
      return;
    }
    const kindBtn = e.target.closest(".js-tm-err-kind");
    if (kindBtn) { kindFilter = kindBtn.dataset.kind || ""; renderLocal(); return; }
    const copyAllBtn = e.target.closest(".js-tm-err-copy-all");
    if (copyAllBtn && lastOverview) {
      const all = lastOverview.errors || [];
      const list = kindFilter ? all.filter((x) => x.kind === kindFilter) : all;
      if (list.length) copyTextSafe(buildAllErrorsAiPrompt(list), `已复制 ${list.length} 类报错 AI 修复提示词`);
      return;
    }
    const copyRowBtn = e.target.closest(".js-tm-err-copy-ai");
    if (copyRowBtn && lastOverview) {
      e.stopPropagation();
      const all = lastOverview.errors || [];
      const list = kindFilter ? all.filter((x) => x.kind === kindFilter) : all;
      const err = list[Number(copyRowBtn.dataset.idx)];
      if (err) copyTextSafe(buildSingleErrorAiPrompt(err), "已复制 AI 修复提示词，可直接发给 AI");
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

  host.querySelector("#tm-copy-brief-btn")?.addEventListener("click", () => {
    if (!lastOverview) return;
    copyTextSafe(buildHealthBriefMarkdown(lastOverview), "已复制脱敏前端性能健康简报");
  }, { signal });

  host.querySelector("#tm-srv-err-btn")?.addEventListener("click", () => openServerErrorsQuickModal(signal), { signal });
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
