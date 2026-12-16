/**
 * 主机实时 60 秒交互式渐变面积波形图：
 * - 波形与面积填充置于 SVG（vector-effect="non-scaling-stroke" 零线条变形）；
 * - 纵轴刻度、横轴时间戳与末点指示全部使用原生 HTML 叠加，彻底消除宽屏文字被压扁拉伸；
 * - 支持 CPU/内存、RPS/P95、出/入站网速三模切换与鼠标悬停十字准星浮标。
 */
import { escapeHtml } from "../../api.js";

const W = 600;
const H = 100;

export const CHART_SERIES = {
  sys: {
    primary: { key: "hostCpuPct", label: "整机 CPU", unit: "%", cls: "is-cpu" },
    secondary: { key: "hostMemPct", label: "整机内存", unit: "%", cls: "is-mem" },
    fixedMax: 100,
    fmtTick: (v) => `${Math.round(v)}%`
  },
  http: {
    primary: { key: "rps", label: "实时吞吐", unit: " r/s", cls: "is-cpu" },
    secondary: { key: "httpP95Ms", label: "HTTP P95", unit: " ms", cls: "is-mem" },
    fixedMax: null,
    fmtTick: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)))
  },
  net: {
    primary: { key: "egressMbps", label: "出站 TX", unit: " M", cls: "is-cpu" },
    secondary: { key: "ingressMbps", label: "入站 RX", unit: " M", cls: "is-mem" },
    fixedMax: null,
    fmtTick: (v) => `${v >= 10 ? Math.round(v) : v.toFixed(1)}M`
  }
};

const normalizeList = (trend) => (Array.isArray(trend) && trend.length >= 2
  ? trend
  : [
      { ts: "--:--:--", hostCpuPct: 0, hostMemPct: 0, rps: 0, httpP95Ms: 0, egressMbps: 0, ingressMbps: 0 },
      { ts: "--:--:--", hostCpuPct: 0, hostMemPct: 0, rps: 0, httpP95Ms: 0, egressMbps: 0, ingressMbps: 0 }
    ]);

const computeScales = (list, cfg) => {
  if (cfg.fixedMax) return { max1: cfg.fixedMax, max2: cfg.fixedMax };
  if (cfg === CHART_SERIES.net) {
    const peak = Math.max(1, ...list.map((p) => Math.max(Number(p.egressMbps || 0), Number(p.ingressMbps || 0))));
    const ceil = peak <= 1 ? 1 : peak <= 5 ? 5 : Math.ceil(peak * 1.25);
    return { max1: ceil, max2: ceil };
  }
  const max1 = Math.max(10, Math.ceil(Math.max(...list.map((p) => Number(p[cfg.primary.key] || 0))) * 1.25));
  const max2 = Math.max(100, Math.ceil(Math.max(...list.map((p) => Number(p[cfg.secondary.key] || 0))) * 1.25));
  return { max1, max2 };
};

const buildCoords = (list, key, maxVal) => list.map((p, i) => {
  const x = (i / Math.max(1, list.length - 1)) * W;
  const ratio = Math.max(0, Math.min(1, Number(p[key] || 0) / Math.max(0.001, maxVal)));
  const y = 4 + (H - 8) * (1 - ratio);
  return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, pctTop: Math.round((y / H) * 1000) / 10 };
});

const coordsToPoints = (pts) => pts.map((p) => `${p.x},${p.y}`).join(" ");
const coordsToArea = (pts) => {
  if (!pts.length) return "";
  return `M 0,${H} L ${pts.map((p) => `${p.x},${p.y}`).join(" L ")} L ${W},${H} Z`;
};

/** 渲染清晰无拉伸的实时渐变面积波形图 */
export const renderLiveAreaChartHtml = (trend = [], mode = "sys") => {
  const cfg = CHART_SERIES[mode] || CHART_SERIES.sys;
  const list = normalizeList(trend);
  const { max1, max2 } = computeScales(list, cfg);
  const p2 = buildCoords(list, cfg.secondary.key, max2);
  const p1 = buildCoords(list, cfg.primary.key, max1);
  const last1 = p1[p1.length - 1];
  const last2 = p2[p2.length - 1];
  const firstTs = list[0]?.ts || "";
  const midTs = list[Math.floor(list.length / 2)]?.ts || "";
  const lastTs = list[list.length - 1]?.ts || "";

  return `
    <div class="sys-chart-shell" data-chart-mode="${escapeHtml(mode)}">
      <div class="sys-chart-yaxis">
        <span>${escapeHtml(cfg.fmtTick(max1))}</span>
        <span>${escapeHtml(cfg.fmtTick(max1 / 2))}</span>
        <span>0</span>
      </div>
      <div class="sys-chart-stage">
        <div class="sys-chart-wrap">
          <svg class="sys-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="主机 60 秒实时趋势图">
            <defs>
              <linearGradient id="qs-grad-cpu" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.28"></stop>
                <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.01"></stop>
              </linearGradient>
              <linearGradient id="qs-grad-mem" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="var(--warn)" stop-opacity="0.16"></stop>
                <stop offset="100%" stop-color="var(--warn)" stop-opacity="0.01"></stop>
              </linearGradient>
            </defs>
            <line class="sys-chart-grid" x1="0" y1="4" x2="${W}" y2="4" vector-effect="non-scaling-stroke"></line>
            <line class="sys-chart-grid" x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" vector-effect="non-scaling-stroke"></line>
            <line class="sys-chart-grid" x1="0" y1="${H - 4}" x2="${W}" y2="${H - 4}" vector-effect="non-scaling-stroke"></line>
            <path class="sys-chart-area" d="${coordsToArea(p2)}" fill="url(#qs-grad-mem)"></path>
            <path class="sys-chart-area" d="${coordsToArea(p1)}" fill="url(#qs-grad-cpu)"></path>
            <polyline class="sys-spark-line is-mem" points="${coordsToPoints(p2)}" vector-effect="non-scaling-stroke"></polyline>
            <polyline class="sys-spark-line is-cpu" points="${coordsToPoints(p1)}" vector-effect="non-scaling-stroke"></polyline>
          </svg>
          <span class="sys-chart-enddot is-mem" style="top:${last2.pctTop}%;"></span>
          <span class="sys-chart-enddot is-cpu" style="top:${last1.pctTop}%;"></span>
          <div class="sys-chart-crosshair" hidden></div>
          <div class="sys-chart-tip" hidden></div>
        </div>
        <div class="sys-chart-xaxis">
          <span>${escapeHtml(firstTs)}</span>
          <span>${escapeHtml(midTs)}</span>
          <span>${escapeHtml(lastTs)}</span>
        </div>
      </div>
    </div>
  `;
};

/** 绑定波形图鼠标悬停十字准星与精确时间点数值浮标 */
export const bindLiveAreaChartHover = (card, { getTrend, getMode, signal } = {}) => {
  if (!card) return;
  const hide = () => {
    const line = card.querySelector(".sys-chart-crosshair");
    const tip = card.querySelector(".sys-chart-tip");
    if (line) line.hidden = true;
    if (tip) tip.hidden = true;
  };

  card.addEventListener("pointermove", (e) => {
    const wrap = e.target.closest(".sys-chart-wrap");
    if (!wrap) return;
    const line = wrap.querySelector(".sys-chart-crosshair");
    const tip = wrap.querySelector(".sys-chart-tip");
    if (!line || !tip) return;
    const list = normalizeList(getTrend?.());
    const cfg = CHART_SERIES[getMode?.()] || CHART_SERIES.sys;
    const rect = wrap.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (list.length - 1));
    const pt = list[Math.max(0, Math.min(list.length - 1, idx))];
    const pctLeft = (idx / Math.max(1, list.length - 1)) * 100;

    line.style.left = `${pctLeft}%`;
    line.hidden = false;

    const v1 = pt[cfg.primary.key] ?? 0;
    const v2 = pt[cfg.secondary.key] ?? 0;
    tip.innerHTML = `<span class="sys-chart-tip-ts">${escapeHtml(pt.ts || "-")}</span>`
      + `<span><i class="sys-spark-dot is-cpu"></i>${escapeHtml(cfg.primary.label)} <strong>${v1}${escapeHtml(cfg.primary.unit)}</strong></span>`
      + `<span><i class="sys-spark-dot is-mem"></i>${escapeHtml(cfg.secondary.label)} <strong>${v2}${escapeHtml(cfg.secondary.unit)}</strong></span>`;
    tip.hidden = false;
    tip.style.left = `${Math.max(16, Math.min(84, pctLeft))}%`;
  }, { signal });

  card.addEventListener("pointerleave", hide, { signal });
};
