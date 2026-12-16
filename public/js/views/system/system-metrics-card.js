import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { createModalBackdrop } from "../../ui/dialog.js";

const GAUGE_R = 34;
const GAUGE_C = 2 * Math.PI * GAUGE_R;

export const toneForPct = (pct) => {
  const n = Number(pct || 0);
  if (n >= 80) return "bad";
  if (n >= 55) return "warn";
  return "ok";
};

const fmtGb = (bytes) => `${(Number(bytes || 0) / (1024 ** 3)).toFixed(2)} GB`;
const fmtMb = (bytes) => `${Math.round(Number(bytes || 0) / (1024 ** 2))} MB`;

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
        <span class="sys-gauge-sub">${escapeHtml(sub1)}</span>
        <span class="sys-gauge-sub muted-text">${escapeHtml(sub2)}</span>
      </div>
    </div>
  `;
};

/** 渲染最近 60 秒整机 CPU 与内存迷你双折线图（纯 SVG） */
export const renderMetricsSparklineHtml = (trend = []) => {
  const list = Array.isArray(trend) && trend.length >= 2 ? trend : [{ hostCpuPct: 0, hostMemPct: 0 }, { hostCpuPct: 0, hostMemPct: 0 }];
  const w = 320;
  const h = 42;
  const toPoints = (key) => list.map((p, i) => {
    const x = ((i / Math.max(1, list.length - 1)) * (w - 4) + 2).toFixed(1);
    const y = (h - 4 - (Math.max(0, Math.min(100, Number(p[key] || 0))) / 100) * (h - 8)).toFixed(1);
    return `${x},${y}`;
  }).join(" ");
  return `
    <svg class="sys-spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <polyline class="sys-spark-line is-mem" points="${toPoints("hostMemPct")}"></polyline>
      <polyline class="sys-spark-line is-cpu" points="${toPoints("hostCpuPct")}"></polyline>
    </svg>
  `;
};

const buildMetricsInnerHtml = (m) => {
  if (!m || !m.current) return '<div class="muted-text" style="font-size:0.8rem;">正在采集主机实时指标…</div>';
  const cur = m.current;
  const occ = m.occupancy || {};
  const g = m.gauges || {};
  const host = m.host || {};
  const base = m.baseline?.current || null;
  const pCeil = base?.crashPracticeUsers > base?.maxPracticeUsers ? ` / 崩盘 ${base.crashPracticeUsers}` : (base?.breakPracticeUsers > base?.maxPracticeUsers ? ` / 拥堵 ${base.breakPracticeUsers}` : "");
  const eCeil = base?.crashExamBurst > base?.maxExamBurst ? ` / 崩盘 ${base.crashExamBurst}` : (base?.breakExamBurst > base?.maxExamBurst ? ` / 拥堵 ${base.breakExamBurst}` : "");
  const capSub1 = base?.maxPracticeUsers
    ? `在线 ${occ.activeUsers || 0} · 流畅 ${base.maxPracticeUsers}${pCeil} 人`
    : `当前在线 ${occ.activeUsers || 0} 人（未压测校准）`;
  const capSub2 = base?.maxExamBurst
    ? `考场 ${occ.activeExams || 0} · 流畅 ${base.maxExamBurst}${eCeil} 人`
    : `考场进行中 ${occ.activeExams || 0} 人 · ${occ.activeSessions || 0} 会话`;

  const levelLbl = g.level === "bad" ? "高负载警戒" : (g.level === "warn" ? "中等负载" : "余量充裕");
  const levelCls = g.level === "bad" ? "qs-tag--bad" : (g.level === "warn" ? "qs-tag--warn" : "qs-tag--ok");

  return `
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <div>
        <h3 style="margin:0;font-size:0.95rem;">主机实时负载与容量占用仪表盘</h3>
        <span class="muted-text" style="font-size:0.76rem;">
          ${escapeHtml(`${host.cores || 1} 核 · ${fmtGb(host.totalMemBytes)} · 1m 负载 ${cur.loadAvg1m ?? 0}`)}${base ? ` · 满刻度基准「${escapeHtml(base.label)}」` : " · 点击左下角「一键开始极限压测」自动校准本机满刻度"}
        </span>
      </div>
      <span class="qs-tag ${levelCls}">${levelLbl} · 综合水位 ${Math.round(g.overallPct || 0)}%</span>
    </div>

    <div class="sys-gauge-grid">
      ${renderRingGaugeHtml({
        title: "综合容量水位",
        pct: g.overallPct,
        mainText: `${Math.round(g.overallPct || 0)}%`,
        sub1: capSub1,
        sub2: capSub2,
        tone: g.level
      })}
      ${renderRingGaugeHtml({
        title: "整机 CPU 占用",
        pct: Math.max(cur.hostCpuPct, cur.procCpuPct),
        mainText: `${Math.round(cur.hostCpuPct || 0)}%`,
        sub1: `QuizSprint 单核 ${cur.procCpuPct}%`,
        sub2: `同机其他服务约 ${cur.otherCpuPct}%`
      })}
      ${renderRingGaugeHtml({
        title: "整机内存占用",
        pct: cur.hostMemPct,
        mainText: `${Math.round(cur.hostMemPct || 0)}%`,
        sub1: `${fmtGb(cur.hostMemUsedBytes)} / ${fmtGb(cur.hostMemTotalBytes)}`,
        sub2: `QuizSprint RSS ${fmtMb(cur.procRssBytes)}（${cur.procMemSharePct}%）`
      })}
      ${renderRingGaugeHtml({
        title: "实时带宽与响应",
        pct: g.bandwidthPct,
        mainText: `${cur.egressMbps}M`,
        sub1: `出口上限 ${g.bandwidthLimitMbps || 5} Mbps（${Math.round(g.bandwidthPct || 0)}%）`,
        sub2: `${cur.rps} req/s · 事件循环 ${cur.eventLoopLagP95Ms} ms`
      })}
    </div>

    <div class="sys-spark-bar" style="margin-bottom:0;">
      <div class="sys-spark-legend">
        <span><i class="sys-spark-dot is-cpu"></i>整机 CPU</span>
        <span><i class="sys-spark-dot is-mem"></i>整机内存</span>
        <span class="muted-text">采样 ${escapeHtml(cur.ts || "-")} · 每 3 秒静默更新</span>
      </div>
      ${renderMetricsSparklineHtml(m.trend)}
    </div>
  `;
};

/** 渲染主机实时负载与容量占用仪表盘外层固定壳 */
export const buildHostMetricsCardHtml = (metrics = null) => `
  <section class="panel sys-card sys-metrics-card" id="sys-metrics-card">
    <div id="sys-metrics-body">${buildMetricsInnerHtml(metrics)}</div>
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
            <label style="flex:1;min-width:130px;"><span>日常刷题极限人数</span><input id="cap-prac" type="number" min="10" max="100000" value="${escapeHtml(c.maxPracticeUsers || 300)}" required></label>
            <label style="flex:1;min-width:130px;"><span>集中开考极限人数</span><input id="cap-exam" type="number" min="5" max="50000" value="${escapeHtml(c.maxExamBurst || 100)}" required></label>
            <label style="flex:1;min-width:130px;"><span>集中登录峰值人数</span><input id="cap-login" type="number" min="5" max="50000" value="${escapeHtml(c.maxLoginBurst || 80)}"></label>
          </div>
          <label><span>首个瓶颈说明（可选）</span><input id="cap-bn" maxlength="80" value="${escapeHtml(c.bottleneck || "")}" placeholder="例如：出口带宽 5Mbps / Node 单核 CPU"></label>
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
      extraMeta = { peakRps: obj.peakRps, peakMbps: obj.peakMbps, hostSummary: obj.hostSummary, measuredAt: obj.measuredAt };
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

/** 绑定主机实时仪表盘 3 秒静默局部轮询，返回手动刷新函数供压测完成后立即同步 */
export const bindHostMetricsCard = (container, { onMetricsChanged, signal } = {}) => {
  const card = container.querySelector("#sys-metrics-card");
  if (!card) return { refreshNow: async () => {} };

  const refreshNow = async (force = false) => {
    if (signal?.aborted || !card.isConnected) return null;
    if (!force && document.hidden) return null;
    try {
      const res = await apiRequest("/api/admin/system/metrics", { fresh: true, silent: true, signal });
      if (!signal?.aborted && card.isConnected) {
        onMetricsChanged?.(res);
        const body = card.querySelector("#sys-metrics-body");
        if (body) body.innerHTML = buildMetricsInnerHtml(res);
      }
      return res;
    } catch { return null; }
  };

  const timer = setInterval(() => { void refreshNow(false); }, 3000);
  signal?.addEventListener("abort", () => clearInterval(timer), { once: true });
  return { refreshNow };
};
