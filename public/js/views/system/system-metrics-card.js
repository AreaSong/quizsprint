import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { createModalBackdrop } from "../../ui/dialog.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { bindLiveAreaChartHover, CHART_SERIES, renderLiveAreaChartHtml } from "./system-metrics-chart.js";

export const toneForPct = (pct) => {
  const n = Number(pct || 0);
  if (n >= 80) return "bad";
  if (n >= 55) return "warn";
  return "ok";
};

const fmtGb = (bytes) => `${(Number(bytes || 0) / (1024 ** 3)).toFixed(1)}G`;
const fmtSize = (bytes) => {
  const b = Number(bytes || 0);
  if (b >= 1024 ** 3) return `${(b / (1024 ** 3)).toFixed(2)}G`;
  if (b >= 1024 ** 2) return `${(b / (1024 ** 2)).toFixed(1)}M`;
  if (b >= 1024) return `${Math.round(b / 1024)}K`;
  return `${Math.round(b)}B`;
};

const fmtUptime = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}天${h}时`;
  if (h > 0) return `${h}时${m}分`;
  return `${m}分`;
};

/** 兼容导出：供单测与外部直接渲染趋势折线 SVG */
export const renderMetricsSparklineHtml = (trend = [], mode = "sys") => renderLiveAreaChartHtml(trend, mode);

const renderCompactKpiHtml = ({ title, value, unit = "", pct = 0, tone, sub1, sub2 }) => {
  const safePct = Math.max(0, Math.min(100, Number(pct || 0)));
  const t = tone || toneForPct(safePct);
  return `
    <div class="sys-kpi-cell is-${t}">
      <div class="sys-kpi-top">
        <span class="sys-kpi-name"><i class="sys-kpi-dot"></i>${escapeHtml(title)}</span>
        <strong class="sys-kpi-num">${escapeHtml(value)}${unit ? `<small>${escapeHtml(unit)}</small>` : ""}</strong>
      </div>
      <div class="sys-kpi-bar"><span style="width:${safePct}%;"></span></div>
      <div class="sys-kpi-sub" title="${escapeHtml(`${sub1} · ${sub2}`)}">
        <span>${escapeHtml(sub1)}</span>
        <span>${escapeHtml(sub2)}</span>
      </div>
    </div>
  `;
};

const renderCoreBarsHtml = (corePcts = [], cores = 1) => {
  const list = Array.isArray(corePcts) && corePcts.length ? corePcts : Array.from({ length: Math.min(cores, 16) }, () => 0);
  const shown = list.slice(0, 24);
  return `
    <div class="sys-core-bars" aria-label="各 CPU 核心实时占用">
      ${shown.map((pct, i) => {
        const safe = Math.max(4, Math.min(100, Number(pct || 0)));
        const cls = pct >= 85 ? "is-bad" : (pct >= 60 ? "is-warn" : "is-ok");
        return `<span class="sys-core-col" title="核心 #${i + 1}：${pct}%"><i class="${cls}" style="height:${safe}%;"></i></span>`;
      }).join("")}
    </div>
  `;
};

const buildMetricsInnerHtml = (m, trendMode = "sys") => {
  if (!m || !m.current) return '<div class="muted-text" style="font-size:0.78rem;">正在采集主机实时指标…</div>';
  const cur = m.current;
  const occ = m.occupancy || {};
  const g = m.gauges || {};
  const host = m.host || {};
  const st = m.storage || {};
  const base = m.baseline?.current || null;

  const bizPct = Number(g.businessPct || 0);
  const hwPct = Number(g.hardwarePct ?? g.overallPct ?? 0);
  const levelLbl = g.level === "bad" ? "高负载" : (g.level === "warn" ? "中负载" : "充裕");
  const levelCls = g.level === "bad" ? "qs-tag--bad" : (g.level === "warn" ? "qs-tag--warn" : "qs-tag--ok");
  const netScope = cur.netSource === "host" ? "整机" : "本服务";
  const httpVal = cur.httpP95Ms >= 1000 ? `${(cur.httpP95Ms / 1000).toFixed(1)}` : `${Math.round(cur.httpP95Ms || 0)}`;
  const httpUnit = cur.httpP95Ms >= 1000 ? "s" : "ms";
  const loadRatio = host.cores ? Math.round(((cur.loadAvg1m || 0) / host.cores) * 100) : 0;
  const cfg = CHART_SERIES[trendMode] || CHART_SERIES.sys;
  const latestPt = Array.isArray(m.trend) && m.trend.length ? m.trend[m.trend.length - 1] : cur;

  return `
    <div class="sys-cockpit-head">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;min-width:0;">
        <h3 style="margin:0;font-size:0.9rem;">主机监控驾驶舱</h3>
        <span class="sys-live-pill"><i></i>LIVE 3s</span>
        ${(host.clusterWorkers || 1) > 1 ? `<span class="qs-tag qs-tag--ok">${host.clusterWorkers} 核集群并行</span>` : ""}
        <span class="muted-text" style="font-size:0.73rem;">
          ${escapeHtml(`${host.cores || 1}C · ${fmtGb(host.totalMemBytes)} · 运行 ${fmtUptime(host.uptimeSeconds)}`)}${base ? ` · 基准「${escapeHtml(base.label)}」` : ""}
        </span>
      </div>
      <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
        <span class="qs-tag qs-tag--ok">业务 ${Math.round(bizPct)}%</span>
        <span class="qs-tag ${levelCls}">${levelLbl} ${Math.round(hwPct)}%</span>
        ${g.diskWarn ? `<span class="qs-tag qs-tag--bad" title="静态磁盘占比独立提示，不计入实时算力负载">磁盘 ${Math.round(g.diskPct || 0)}%</span>` : ""}
      </div>
    </div>

    <div class="sys-kpi-strip">
      ${renderCompactKpiHtml({
        title: "业务容量",
        value: base ? `${Math.round(bizPct)}` : `${occ.activeUsers || 0}`,
        unit: base ? "%" : "人",
        pct: bizPct,
        tone: toneForPct(bizPct),
        sub1: base ? `在线 ${occ.activeUsers || 0}/${base.maxPracticeUsers}` : `在线 ${occ.activeUsers || 0} 人`,
        sub2: base?.maxExamBurst ? `考场 ${occ.activeExams || 0}/${base.maxExamBurst}` : `${occ.activeSessions || 0} 会话`
      })}
      ${renderCompactKpiHtml({
        title: "整机 CPU",
        value: `${Math.round(cur.hostCpuPct || 0)}`,
        unit: "%",
        pct: cur.hostCpuPct,
        sub1: (host.clusterWorkers || 1) > 1 ? `集群 ${cur.procCpuPct}%` : `单核 ${cur.procCpuPct}%`,
        sub2: `其他 ${cur.otherCpuPct}%`
      })}
      ${renderCompactKpiHtml({
        title: "整机内存",
        value: `${Math.round(cur.hostMemPct || 0)}`,
        unit: "%",
        pct: cur.hostMemPct,
        sub1: `${fmtGb(cur.hostMemUsedBytes)}/${fmtGb(cur.hostMemTotalBytes)}`,
        sub2: `RSS ${fmtSize(cur.procRssBytes)}`
      })}
      ${renderCompactKpiHtml({
        title: "磁盘空间",
        value: `${Math.round(st.diskUsedPct || 0)}`,
        unit: "%",
        pct: st.diskUsedPct || 0,
        sub1: `余 ${fmtGb(st.diskFreeBytes)}/${fmtGb(st.diskTotalBytes)}`,
        sub2: `应用 ${fmtSize(st.appTotalBytes)}`
      })}
      ${renderCompactKpiHtml({
        title: `网络 (${netScope})`,
        value: `${cur.egressMbps}`,
        unit: "M",
        pct: g.bandwidthPct,
        sub1: `入 ${cur.ingressMbps ?? 0}M · 限 ${g.bandwidthLimitMbps || 5}M`,
        sub2: `${cur.rps} r/s`
      })}
      ${renderCompactKpiHtml({
        title: "HTTP P95",
        value: httpVal,
        unit: httpUnit,
        pct: g.httpStressPct || 0,
        sub1: `P50 ${cur.httpP50Ms ?? 0}ms · Lag ${cur.eventLoopLagP95Ms}ms`,
        sub2: `5xx ${cur.httpErr5xxPct ?? 0}% · 并发 ${cur.httpInFlight ?? 0}`
      })}
    </div>

    <div class="sys-cockpit-body">
      <div class="sys-chart-panel">
        <div class="sys-chart-head">
          <div class="sys-spark-legend">
            <span><i class="sys-spark-dot is-cpu"></i>${escapeHtml(cfg.primary.label)} <strong>${latestPt?.[cfg.primary.key] ?? 0}${escapeHtml(cfg.primary.unit)}</strong></span>
            <span><i class="sys-spark-dot is-mem"></i>${escapeHtml(cfg.secondary.label)} <strong>${latestPt?.[cfg.secondary.key] ?? 0}${escapeHtml(cfg.secondary.unit)}</strong></span>
            <span class="muted-text">${escapeHtml(cur.ts || "-")}</span>
          </div>
          ${renderSegmentedHtml({
            id: "sys-spark-mode-seg",
            dataAttr: "tmode",
            ariaLabel: "趋势图维度",
            activeValue: trendMode,
            items: [
              { value: "sys", label: "CPU/内存" },
              { value: "http", label: "RPS/P95" },
              { value: "net", label: "出/入站" }
            ]
          })}
        </div>
        ${renderLiveAreaChartHtml(m.trend, trendMode)}
      </div>

      <div class="sys-detail-panel">
        <div class="sys-detail-row">
          <span class="sys-detail-k">分核 CPU (${host.cores || 1}C)</span>
          ${renderCoreBarsHtml(cur.corePcts, host.cores || 1)}
        </div>
        <div class="sys-detail-grid">
          <div class="sys-kv"><span>Load (1/5/15m)</span><strong>${cur.loadAvg1m ?? 0} / ${cur.loadAvg5m ?? 0} / ${cur.loadAvg15m ?? 0} <em>(${loadRatio}%)</em></strong></div>
          <div class="sys-kv"><span>V8 堆 / 上限</span><strong>${fmtSize(cur.procHeapUsedBytes)} / ${fmtSize(cur.procHeapLimitBytes || cur.procHeapTotalBytes)} <em>(${cur.procHeapPct ?? 0}%)</em></strong></div>
          <div class="sys-kv"><span>数据与日志</span><strong>库 ${fmtSize(st.dbBytes)} · WAL ${fmtSize(st.walBytes)}</strong></div>
          <div class="sys-kv"><span>附件与备份</span><strong>附件 ${st.uploadsCount || 0} (${fmtSize(st.uploadsBytes)}) · 备份 ${st.backupsCount || 0} (${fmtSize(st.backupsBytes)})</strong></div>
          <div class="sys-kv"><span>近 60s 请求</span><strong>${cur.httpWindowCount || 0} 次 · 4xx ${cur.httpErr4xxPct ?? 0}%</strong></div>
          <div class="sys-kv"><span>压测极值基准</span><strong>${base ? `${base.peakRps || "-"} RPS · 崩盘 ${base.crashPracticeUsers || base.maxPracticeUsers}人` : "未压测"}</strong></div>
        </div>
      </div>
    </div>
  `;
};

/** 渲染主机实时监控驾驶舱外层固定壳 */
export const buildHostMetricsCardHtml = (metrics = null) => `
  <section class="panel sys-card sys-metrics-card" id="sys-metrics-card">
    <div id="sys-metrics-body">${buildMetricsInnerHtml(metrics, "sys")}</div>
  </section>
`;

/** 打开手动校准 / 粘贴压测 JSON 基准弹窗 */
export const openCalibrateModal = ({ current, signal, onSaved }) => {
  const { backdrop, close } = createModalBackdrop({ className: "sys-cap-modal", signal });
  const c = current || {};
  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:520px;">
      <div class="modal-head">
        <h3>手动校准 / 导入压测基准</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
      </div>
      <form id="sys-cap-form">
        <div class="modal-body stack-form" style="gap:10px;">
          <label>
            <span>粘贴 CLI 压测输出的 JSON（可选，粘贴后自动填表）</span>
            <textarea id="cap-json" rows="2" placeholder='粘贴 npm run bench 末尾输出的 JSON 基准'></textarea>
          </label>
          <div class="row-gap" style="flex-wrap:wrap;">
            <label style="flex:1.2;min-width:160px;"><span>本次备注标签</span><input id="cap-label" required maxlength="60" value="${escapeHtml(c.label || "当前主机极限压测")}" placeholder="如：初始单服务 / 新增博客后"></label>
            <label style="flex:0.8;min-width:120px;"><span>出口带宽上限 (Mbps)</span><input id="cap-bw" type="number" min="1" max="10000" step="0.5" value="${escapeHtml(c.bandwidthMbps || 5)}" required></label>
          </div>
          <div class="row-gap" style="flex-wrap:wrap;">
            <label style="flex:1;min-width:130px;"><span>日常刷题流畅上限</span><input id="cap-prac" type="number" min="10" max="500000" value="${escapeHtml(c.maxPracticeUsers || 300)}" required></label>
            <label style="flex:1;min-width:130px;"><span>集中开考流畅上限</span><input id="cap-exam" type="number" min="5" max="100000" value="${escapeHtml(c.maxExamBurst || 100)}" required></label>
            <label style="flex:1;min-width:130px;"><span>集中登录流畅上限</span><input id="cap-login" type="number" min="5" max="100000" value="${escapeHtml(c.maxLoginBurst || 80)}"></label>
          </div>
          <label><span>瓶颈 / 崩盘归因说明（可选）</span><input id="cap-bn" maxlength="140" value="${escapeHtml(c.bottleneck || "")}" placeholder="例如：单核 CPU 打满 / 5Mbps 出口带宽"></label>
        </div>
        <div class="modal-foot">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>取消</button>
          <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm" id="cap-submit">保存并设为满刻度</button>
        </div>
      </form>
    </div>
  `;
  const form = backdrop.querySelector("#sys-cap-form");
  const jsonInput = backdrop.querySelector("#cap-json");
  let extraMeta = {};
  jsonInput?.addEventListener("input", () => {
    const raw = jsonInput.value.trim();
    if (!raw.startsWith("{")) return;
    try {
      const obj = JSON.parse(raw);
      if (obj.label) form.querySelector("#cap-label").value = obj.label;
      if (obj.bandwidthMbps) form.querySelector("#cap-bw").value = obj.bandwidthMbps;
      if (obj.maxPracticeUsers) form.querySelector("#cap-prac").value = obj.maxPracticeUsers;
      if (obj.maxExamBurst) form.querySelector("#cap-exam").value = obj.maxExamBurst;
      if (obj.maxLoginBurst) form.querySelector("#cap-login").value = obj.maxLoginBurst;
      if (obj.bottleneck) form.querySelector("#cap-bn").value = obj.bottleneck;
      extraMeta = {
        multiCore: Boolean(obj.multiCore),
        breakPracticeUsers: obj.breakPracticeUsers,
        crashPracticeUsers: obj.crashPracticeUsers,
        breakExamBurst: obj.breakExamBurst,
        crashExamBurst: obj.crashExamBurst,
        breakLoginBurst: obj.breakLoginBurst,
        crashLoginBurst: obj.crashLoginBurst,
        peakRps: obj.peakRps,
        peakMbps: obj.peakMbps,
        peakProcCpu: obj.peakProcCpu,
        peakHostCpu: obj.peakHostCpu,
        peakLagMs: obj.peakLagMs,
        hostSummary: obj.hostSummary,
        measuredAt: obj.measuredAt
      };
      showToast("已解析压测 JSON 并自动填充", "ok");
    } catch {}
  }, { signal });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("#cap-submit");
    if (btn) btn.disabled = true;
    try {
      const res = await apiRequest("/api/admin/system/capacity-baseline", {
        method: "PUT",
        body: JSON.stringify({
          ...extraMeta,
          label: form.querySelector("#cap-label").value.trim(),
          bandwidthMbps: Number(form.querySelector("#cap-bw").value || 5),
          maxPracticeUsers: Number(form.querySelector("#cap-prac").value || 0),
          maxExamBurst: Number(form.querySelector("#cap-exam").value || 0),
          maxLoginBurst: Number(form.querySelector("#cap-login").value || 0),
          bottleneck: form.querySelector("#cap-bn").value.trim()
        }),
        signal
      });
      if (signal?.aborted) return;
      showToast(res.msg || "压测基准已保存", "ok");
      close();
      onSaved?.();
    } catch (err) {
      if (!signal?.aborted) showToast(err.message, "bad");
      if (btn) btn.disabled = false;
    }
  }, { signal });
};

/** 绑定主机实时驾驶舱 3 秒静默轮询、三模波形切换与悬停十字准星 */
export const bindHostMetricsCard = (container, { initialMetrics = null, onMetricsChanged, signal } = {}) => {
  const card = container.querySelector("#sys-metrics-card");
  if (!card) return { refreshNow: async () => {} };
  let trendMode = "sys";
  let lastData = initialMetrics;

  const paint = (data) => {
    const body = card.querySelector("#sys-metrics-body");
    if (body && data) body.innerHTML = buildMetricsInnerHtml(data, trendMode);
  };

  bindLiveAreaChartHover(card, { getTrend: () => lastData?.trend, getMode: () => trendMode, signal });

  card.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-tmode]");
    if (!btn) return;
    const next = btn.dataset.tmode;
    trendMode = CHART_SERIES[next] ? next : "sys";
    if (lastData) paint(lastData);
    else void refreshNow(true);
  }, { signal });

  const refreshNow = async (force = false) => {
    if (signal?.aborted || !card.isConnected) return null;
    if (!force && document.hidden) return null;
    try {
      const res = await apiRequest("/api/admin/system/metrics", { fresh: true, silent: true, signal });
      if (!signal?.aborted && card.isConnected) {
        lastData = res;
        onMetricsChanged?.(res);
        paint(res);
      }
      return res;
    } catch { return null; }
  };

  const timer = setInterval(() => { void refreshNow(false); }, 3000);
  signal?.addEventListener("abort", () => clearInterval(timer), { once: true });
  return { refreshNow };
};
