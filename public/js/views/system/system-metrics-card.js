import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { createModalBackdrop } from "../../ui/dialog.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

const GAUGE_R = 34;
const GAUGE_C = 2 * Math.PI * GAUGE_R;

export const toneForPct = (pct) => {
  const n = Number(pct || 0);
  if (n >= 80) return "bad";
  if (n >= 55) return "warn";
  return "ok";
};

const fmtGb = (bytes) => `${(Number(bytes || 0) / (1024 ** 3)).toFixed(2)} GB`;
const fmtSize = (bytes) => {
  const b = Number(bytes || 0);
  if (b >= 1024 ** 3) return `${(b / (1024 ** 3)).toFixed(2)} GB`;
  if (b >= 1024 ** 2) return `${(b / (1024 ** 2)).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${Math.round(b)} B`;
};

const fmtUptime = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 时`;
  if (h > 0) return `${h} 时 ${m} 分`;
  return `${m} 分`;
};

const renderRingGaugeHtml = ({ title, pct, mainText, sub1, sub2, tone }) => {
  const safePct = Math.max(0, Math.min(100, Number(pct || 0)));
  const offset = (GAUGE_C * (1 - safePct / 100)).toFixed(2);
  const t = tone || toneForPct(safePct);
  return `
    <div class="sys-gauge-item is-${t}">
      <div class="sys-gauge-ring" aria-hidden="true">
        <svg viewBox="0 0 84 84" width="84" height="84">
          <circle class="sys-gauge-track" cx="42" cy="42" r="${GAUGE_R}"></circle>
          <circle class="sys-gauge-arc" cx="42" cy="42" r="${GAUGE_R}" stroke-dasharray="${GAUGE_C.toFixed(2)}" stroke-dashoffset="${offset}"></circle>
        </svg>
        <div class="sys-gauge-val">${escapeHtml(mainText || `${Math.round(safePct)}%`)}</div>
      </div>
      <div class="sys-gauge-meta">
        <strong class="sys-gauge-title">${escapeHtml(title)}</strong>
        <span class="sys-gauge-sub" title="${escapeHtml(sub1)}">${escapeHtml(sub1)}</span>
        <span class="sys-gauge-sub muted-text" title="${escapeHtml(sub2)}">${escapeHtml(sub2)}</span>
      </div>
    </div>
  `;
};

/** 渲染最近 60 秒迷你双折线图（纯 SVG，支持资源 CPU/内存 与 流量 RPS/P95 双模切换） */
export const renderMetricsSparklineHtml = (trend = [], mode = "sys") => {
  const list = Array.isArray(trend) && trend.length >= 2
    ? trend
    : [{ hostCpuPct: 0, hostMemPct: 0, rps: 0, httpP95Ms: 0 }, { hostCpuPct: 0, hostMemPct: 0, rps: 0, httpP95Ms: 0 }];
  const w = 320;
  const h = 42;
  const toPoints = (key, maxVal) => list.map((p, i) => {
    const x = ((i / Math.max(1, list.length - 1)) * (w - 4) + 2).toFixed(1);
    const ratio = Math.max(0, Math.min(1, Number(p[key] || 0) / Math.max(1, maxVal)));
    const y = (h - 4 - ratio * (h - 8)).toFixed(1);
    return `${x},${y}`;
  }).join(" ");

  if (mode === "http") {
    const maxRps = Math.max(10, ...list.map((p) => Number(p.rps || 0)));
    const maxP95 = Math.max(100, ...list.map((p) => Number(p.httpP95Ms || 0)));
    return `
      <svg class="sys-spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
        <polyline class="sys-spark-line is-mem" points="${toPoints("httpP95Ms", maxP95)}"></polyline>
        <polyline class="sys-spark-line is-cpu" points="${toPoints("rps", maxRps)}"></polyline>
      </svg>
    `;
  }
  return `
    <svg class="sys-spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <polyline class="sys-spark-line is-mem" points="${toPoints("hostMemPct", 100)}"></polyline>
      <polyline class="sys-spark-line is-cpu" points="${toPoints("hostCpuPct", 100)}"></polyline>
    </svg>
  `;
};

const buildMetricsInnerHtml = (m, trendMode = "sys") => {
  if (!m || !m.current) return '<div class="muted-text" style="font-size:0.8rem;">正在采集主机实时指标…</div>';
  const cur = m.current;
  const occ = m.occupancy || {};
  const g = m.gauges || {};
  const host = m.host || {};
  const st = m.storage || {};
  const base = m.baseline?.current || null;

  const pCeil = base?.crashPracticeUsers > base?.maxPracticeUsers ? ` / 崩盘 ${base.crashPracticeUsers}` : (base?.breakPracticeUsers > base?.maxPracticeUsers ? ` / 拥堵 ${base.breakPracticeUsers}` : "");
  const eCeil = base?.crashExamBurst > base?.maxExamBurst ? ` / 崩盘 ${base.crashExamBurst}` : (base?.breakExamBurst > base?.maxExamBurst ? ` / 拥堵 ${base.breakExamBurst}` : "");
  const capSub1 = base?.maxPracticeUsers
    ? `在线 ${occ.activeUsers || 0} · 流畅 ${base.maxPracticeUsers}${pCeil}`
    : `当前在线 ${occ.activeUsers || 0} 人（未压测校准）`;
  const capSub2 = base?.maxExamBurst
    ? `考场 ${occ.activeExams || 0} · 流畅 ${base.maxExamBurst}${eCeil}`
    : `考场进行中 ${occ.activeExams || 0} 人 · ${occ.activeSessions || 0} 会话`;

  const bizPct = Number(g.businessPct || 0);
  const hwPct = Number(g.hardwarePct ?? g.overallPct ?? 0);
  const levelLbl = g.level === "bad" ? "高负载警戒" : (g.level === "warn" ? "中等负载" : "余量充裕");
  const levelCls = g.level === "bad" ? "qs-tag--bad" : (g.level === "warn" ? "qs-tag--warn" : "qs-tag--ok");
  const netTag = cur.netSource === "host" ? "整机网卡" : "本服务";
  const httpMain = cur.httpP95Ms >= 1000 ? `${(cur.httpP95Ms / 1000).toFixed(1)}s` : `${Math.round(cur.httpP95Ms || 0)}ms`;
  const loadRatio = host.cores ? Math.round(((cur.loadAvg1m || 0) / host.cores) * 100) : 0;

  return `
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <div>
        <h3 style="margin:0;font-size:0.95rem;">主机实时负载与容量占用仪表盘</h3>
        <span class="muted-text" style="font-size:0.76rem;">
          ${escapeHtml(`${host.cores || 1} 核 · ${fmtGb(host.totalMemBytes)} · 运行 ${fmtUptime(host.uptimeSeconds)}`)}${base ? ` · 满刻度基准「${escapeHtml(base.label)}」` : " · 点击左下角「一键开始极限压测」自动校准满刻度"}
        </span>
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <span class="qs-tag qs-tag--ok">业务占用 ${Math.round(bizPct)}%</span>
        <span class="qs-tag ${levelCls}">${levelLbl} · 硬件水位 ${Math.round(hwPct)}%</span>
      </div>
    </div>

    <div class="sys-gauge-grid">
      ${renderRingGaugeHtml({
        title: "在线业务容量",
        pct: bizPct,
        mainText: base ? `${Math.round(bizPct)}%` : `${occ.activeUsers || 0}人`,
        sub1: capSub1,
        sub2: capSub2,
        tone: toneForPct(bizPct)
      })}
      ${renderRingGaugeHtml({
        title: "整机 CPU 占用",
        pct: Math.max(cur.hostCpuPct, cur.procCpuPct),
        mainText: `${Math.round(cur.hostCpuPct || 0)}%`,
        sub1: `QuizSprint 单核 ${cur.procCpuPct}% · 同机其他 ${cur.otherCpuPct}%`,
        sub2: `负载 ${cur.loadAvg1m ?? 0} / ${cur.loadAvg5m ?? 0} / ${cur.loadAvg15m ?? 0}（核比 ${loadRatio}%）`
      })}
      ${renderRingGaugeHtml({
        title: "整机内存占用",
        pct: cur.hostMemPct,
        mainText: `${Math.round(cur.hostMemPct || 0)}%`,
        sub1: `${fmtGb(cur.hostMemUsedBytes)} / ${fmtGb(cur.hostMemTotalBytes)}`,
        sub2: `RSS ${fmtSize(cur.procRssBytes)} · V8堆 ${fmtSize(cur.procHeapUsedBytes)} (${cur.procHeapPct ?? 0}%)`
      })}
      ${renderRingGaugeHtml({
        title: "磁盘与数据占用",
        pct: st.diskUsedPct || 0,
        mainText: `${Math.round(st.diskUsedPct || 0)}%`,
        sub1: `剩余 ${fmtGb(st.diskFreeBytes)} / 总 ${fmtGb(st.diskTotalBytes)}`,
        sub2: `主库 ${fmtSize(st.dbBytes)} · WAL ${fmtSize(st.walBytes)} · 附件 ${fmtSize(st.uploadsBytes)}`
      })}
      ${renderRingGaugeHtml({
        title: `双向网络流量（${netTag}）`,
        pct: g.bandwidthPct,
        mainText: `${cur.egressMbps}M`,
        sub1: `出站 ${cur.egressMbps}M / 入站 ${cur.ingressMbps ?? 0}M（限 ${g.bandwidthLimitMbps || 5}M）`,
        sub2: `实时吞吐 ${cur.rps} req/s · 出口占用 ${Math.round(g.bandwidthPct || 0)}%`
      })}
      ${renderRingGaugeHtml({
        title: "HTTP 响应与健康",
        pct: g.httpStressPct || 0,
        mainText: httpMain,
        sub1: `P50 ${cur.httpP50Ms ?? 0}ms · P95 ${cur.httpP95Ms ?? 0}ms · Lag ${cur.eventLoopLagP95Ms}ms`,
        sub2: `5xx ${cur.httpErr5xxPct ?? 0}% · 4xx ${cur.httpErr4xxPct ?? 0}% · 处理中 ${cur.httpInFlight ?? 0}`
      })}
    </div>

    <div class="sys-telemetry-strip">
      <span><strong>应用数据总计</strong> ${fmtSize(st.appTotalBytes)}（附件 ${st.uploadsCount || 0} 个 · 备份 ${st.backupsCount || 0} 份共 ${fmtSize(st.backupsBytes)}）</span>
      <span><strong>V8 堆内存</strong> ${fmtSize(cur.procHeapUsedBytes)} / ${fmtSize(cur.procHeapTotalBytes)}</span>
      <span><strong>近 60 秒请求</strong> ${cur.httpWindowCount || 0} 次（处理中 ${cur.httpInFlight || 0}）</span>
      ${base?.peakRps ? `<span><strong>压测峰值</strong> ${base.peakRps} RPS${base.peakHostCpu ? ` · 整机CPU ${base.peakHostCpu}%` : ""}</span>` : ""}
    </div>

    <div class="sys-spark-bar" style="margin-bottom:0;">
      <div class="sys-spark-legend">
        ${trendMode === "http"
          ? '<span><i class="sys-spark-dot is-cpu"></i>实时 RPS</span><span><i class="sys-spark-dot is-mem"></i>HTTP P95 延迟</span>'
          : '<span><i class="sys-spark-dot is-cpu"></i>整机 CPU</span><span><i class="sys-spark-dot is-mem"></i>整机内存</span>'}
        <span class="muted-text">采样 ${escapeHtml(cur.ts || "-")} · 每 3 秒静默更新</span>
      </div>
      <div class="row-gap" style="gap:10px;flex-wrap:wrap;">
        ${renderSegmentedHtml({
          id: "sys-spark-mode-seg",
          dataAttr: "tmode",
          ariaLabel: "趋势图维度",
          activeValue: trendMode,
          items: [
            { value: "sys", label: "CPU / 内存" },
            { value: "http", label: "RPS / P95" }
          ]
        })}
        ${renderMetricsSparklineHtml(m.trend, trendMode)}
      </div>
    </div>
  `;
};

/** 渲染主机实时负载与容量占用仪表盘外层固定壳 */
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

/** 绑定主机实时仪表盘 3 秒静默局部轮询与双模趋势切换 */
export const bindHostMetricsCard = (container, { initialMetrics = null, onMetricsChanged, signal } = {}) => {
  const card = container.querySelector("#sys-metrics-card");
  if (!card) return { refreshNow: async () => {} };
  let trendMode = "sys";
  let lastData = initialMetrics;

  const paint = (data) => {
    const body = card.querySelector("#sys-metrics-body");
    if (body && data) body.innerHTML = buildMetricsInnerHtml(data, trendMode);
  };

  card.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-tmode]");
    if (!btn) return;
    trendMode = btn.dataset.tmode === "http" ? "http" : "sys";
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
