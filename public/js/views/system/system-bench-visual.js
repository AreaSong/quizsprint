/**
 * 网页一键极限压测「实时可视化看板」与「历史压测详情弹窗」单源头渲染器：
 * - 4 步阶段步进条 + 三段精准结论卡（绝对流畅 / 轻微卡顿 / 绝对红线）；
 * - 实时/历史爬坡柱状图（按并发人数升序排列，支持点击切换 登录/刷题/开考）；
 * - 全量档位可纵向滚动数据表（固定表头，支持按所选阶段筛选或查看全部）+ 折叠式原始终端日志；
 * - 历史记录点击「详情」直接弹出同款交互式完整报告弹窗（托管至 dialog.js createModalBackdrop）。
 */
import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { createModalBackdrop, enhanceModalBackdrop, renderModalShellHtml } from "../../ui/dialog.js";

const FULL_PHASES = [
  { idx: 1, key: "init", label: "底盘" },
  { idx: 2, key: "login", label: "登录" },
  { idx: 3, key: "practice", label: "刷题" },
  { idx: 4, key: "exam", label: "开考" },
  { idx: 5, key: "mixed", label: "综合" }
];
const MIXED_PHASES = [
  { idx: 1, key: "init", label: "底盘" },
  { idx: 5, key: "mixed", label: "综合混合" }
];

const PHASE_NAMES = { login: "登录", practice: "刷题", exam: "开考", mixed: "综合" };
const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`);

const renderStepperHtml = (bench) => {
  const list = bench.suite === "mixed" ? MIXED_PHASES : FULL_PHASES;
  const curIdx = bench.status === "done" ? 6 : Number(bench.phaseIdx || 1);
  return `
    <div class="sys-bviz-steps" aria-label="压测阶段进度">
      ${list.map((p, i) => {
        const cls = curIdx > p.idx ? "is-done" : (curIdx === p.idx && bench.running ? "is-now" : "");
        return `<span class="sys-bviz-step ${cls}"><i>${curIdx > p.idx ? "✓" : (i + 1)}</i>${p.label}</span>`;
      }).join("")}
    </div>
  `;
};

const renderThreeBandSummaryHtml = (res) => {
  if (!res) return "";
  const cards = [
    ...(res.maxMixedUsers ? [{ name: "综合混合并发", s: res.maxMixedUsers, w: res.breakMixedUsers, c: res.crashMixedUsers }] : []),
    ...(res.suite !== "mixed" && res.maxPracticeUsers ? [{ name: "日常刷题", s: res.maxPracticeUsers, w: res.breakPracticeUsers, c: res.crashPracticeUsers }] : []),
    ...(res.suite !== "mixed" && res.maxExamBurst ? [{ name: "集中开考", s: res.maxExamBurst, w: res.breakExamBurst, c: res.crashExamBurst }] : []),
    ...(res.suite !== "mixed" && res.maxLoginBurst ? [{ name: "集中登录", s: res.maxLoginBurst, w: res.breakLoginBurst, c: res.crashLoginBurst }] : [])
  ];
  if (!cards.length) return "";
  return `
    <div class="sys-bviz-bands">
      ${cards.map((k) => `
        <div class="sys-bviz-band">
          <strong>${k.name}</strong>
          <div class="sys-bviz-band-row"><span class="is-ok-txt">绝对流畅 ≤${k.s}</span></div>
          <div class="sys-bviz-band-row"><span class="is-warn-txt">轻微卡顿 ${k.s}~${k.w || k.s}</span></div>
          <div class="sys-bviz-band-row"><span class="is-bad-txt">绝对红线 ≥${k.c || k.w || k.s}</span></div>
        </div>
      `).join("")}
    </div>
  `;
};

const renderRampBarsHtml = (steps = [], selectedPhase = "") => {
  if (!steps.length) return { html: "", activePhase: "" };
  const presentPhases = ["login", "practice", "exam", "mixed"].filter((p) => steps.some((s) => s.phase === p));
  const activePhase = presentPhases.includes(selectedPhase) ? selectedPhase : steps[steps.length - 1].phase;
  const sorted = steps
    .filter((s) => s.phase === activePhase)
    .sort((a, b) => a.users - b.users);
  const maxP95 = Math.max(500, ...sorted.map((s) => Number(s.p95 || 0)));

  const html = `
    <div class="sys-bviz-chart">
      <div class="sys-bviz-chart-head">
        <div class="row-gap" style="gap:4px;">
          <span>爬坡曲线：</span>
          ${presentPhases.map((p) => `<button type="button" class="sys-bviz-ptab ${p === activePhase ? "is-active" : ""}" data-bphase="${p}">${PHASE_NAMES[p]}</button>`).join("")}
        </div>
        <span class="muted-text">按并发升序 · 绿 绝对流畅 · 黄 轻微卡顿 · 红 绝对红线</span>
      </div>
      <div class="sys-bviz-bars">
        ${sorted.map((s) => {
          const h = Math.max(10, Math.min(100, Math.round((Number(s.p95 || 0) / maxP95) * 100)));
          const tip = `${s.users}人${s.refine ? ` (${s.refine})` : ""} · P95 ${fmtMs(s.p95)} · 错误 ${s.errPct}% · 服务CPU ${s.procCpu}% · 整机CPU ${s.hostCpu}% · Lag ${fmtMs(s.lagMs)}`;
          return `
            <div class="sys-bviz-bar-col is-${s.verdict}${s.refine ? " is-refine" : ""}" title="${escapeHtml(tip)}">
              <span class="sys-bviz-bar-val">${escapeHtml(fmtMs(s.p95))}</span>
              <div class="sys-bviz-bar-track"><i style="height:${h}%;"></i></div>
              <span class="sys-bviz-bar-x">${s.users >= 1000 ? `${(s.users / 1000).toFixed(1)}k` : s.users}</span>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `;
  return { html, activePhase };
};

const renderStepsTableHtml = (steps = [], { filterPhase = "" } = {}) => {
  if (!steps.length) return "";
  const list = filterPhase ? steps.filter((s) => s.phase === filterPhase) : steps;
  const rows = [...list].reverse();
  return `
    <div class="sys-bviz-tbl-wrap" title="共 ${rows.length} 档实测记录，可上下滚动查看全部">
      <table class="sys-bviz-tbl">
        <thead>
          <tr><th>阶段</th><th>并发</th><th>状态</th><th>P95</th><th>错误</th><th>服务CPU / 整机</th><th>Lag</th></tr>
        </thead>
        <tbody>
          ${rows.map((s) => {
            const tagCls = s.verdict === "crash" ? "qs-tag--bad" : (s.verdict === "warn" ? "qs-tag--warn" : "qs-tag--ok");
            return `
              <tr>
                <td>${PHASE_NAMES[s.phase] || s.phase}${s.refine ? ` <em class="sys-bviz-ref">${escapeHtml(s.refine)}</em>` : ""}</td>
                <td><strong>${s.users}</strong></td>
                <td><span class="qs-tag ${tagCls}">${escapeHtml(s.label)}</span></td>
                <td class="${s.p95 >= 1000 ? "is-warn-txt" : ""}">${escapeHtml(fmtMs(s.p95))}</td>
                <td class="${s.errPct >= 10 ? "is-bad-txt" : (s.errPct > 0 ? "is-warn-txt" : "")}">${s.errPct}%</td>
                <td>${s.procCpu}% / ${s.hostCpu}%</td>
                <td class="${s.lagMs >= 500 ? "is-warn-txt" : ""}">${escapeHtml(fmtMs(s.lagMs))}</td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    </div>
  `;
};

/** 渲染压测实时可视化看板（阶段条 + 三段结论 + 实时指标 + 可切换单调爬坡图 + 全量可滚动档位表） */
export const buildBenchVisualHtml = (bench, { selectedPhase = "" } = {}) => {
  if (!bench || (bench.status === "idle" && !bench.logs?.length && !bench.steps?.length)) return "";
  const pct = Math.max(0, Math.min(100, Number(bench.progressPct || 0)));
  const steps = Array.isArray(bench.steps) ? bench.steps : [];
  const logs = Array.isArray(bench.logs) ? bench.logs.slice(-80) : [];
  const latest = steps.length ? steps[steps.length - 1] : null;
  const logBody = logs.length ? `<pre class="sys-bench-log" id="sys-bench-log">${escapeHtml(logs.join("\n"))}</pre>` : "";
  const ramp = renderRampBarsHtml(steps, selectedPhase);

  return `
    <div class="sys-bench-live">
      <div class="row-gap" style="justify-content:space-between;font-size:0.75rem;margin-bottom:5px;gap:8px;flex-wrap:wrap;">
        <strong>${escapeHtml(bench.stage || "准备中")}</strong>
        <div class="row-gap" style="gap:8px;">
          ${renderStepperHtml(bench)}
          <span class="muted-text" style="font-variant-numeric:tabular-nums;">${bench.running ? `${pct}%` : (bench.finishedAt ? formatShanghaiDateTime(bench.finishedAt).slice(11) : "")}</span>
        </div>
      </div>
      <div class="progress-bar"><span style="width:${pct}%;"></span></div>
      ${bench.error ? `<div style="margin-top:6px;font-size:0.74rem;color:var(--bad);">${escapeHtml(bench.error)}</div>` : ""}

      ${bench.status === "done" && bench.result ? renderThreeBandSummaryHtml(bench.result) : ""}

      ${latest ? `
        ${bench.running ? `
          <div class="sys-bviz-now">
            <div><span>当前档位</span><strong>${latest.users} 人${latest.refine ? ` · ${escapeHtml(latest.refine)}` : ""}</strong></div>
            <div><span>P95 延迟</span><strong class="${latest.p95 >= 1000 ? "is-warn-txt" : ""}">${escapeHtml(fmtMs(latest.p95))}</strong></div>
            <div><span>错误率</span><strong class="${latest.errPct >= 10 ? "is-bad-txt" : ""}">${latest.errPct}%</strong></div>
            <div><span>服务CPU / 整机</span><strong>${latest.procCpu}% / ${latest.hostCpu}%</strong></div>
          </div>
        ` : ""}
        ${ramp.html}
        ${renderStepsTableHtml(steps)}
      ` : (bench.running ? '<div class="muted-text" style="margin-top:6px;font-size:0.72rem;">正在构建隔离库与模拟考生账号池，首档完成后将自动绘出实时爬坡曲线与二分精测轨迹…</div>' : "")}

      ${logBody ? `<details class="sys-bench-fold" ${bench.status === "failed" ? "open" : ""}><summary>查看原始终端日志（${logs.length} 行）</summary>${logBody}</details>` : ""}
    </div>
  `;
};

/** 弹窗打开某条历史压测记录的完整可视化详情报告（复用同款爬坡曲线与全量档位表） */
export const openBenchDetailModal = ({ item, signal } = {}) => {
  if (!item) return;
  const { backdrop } = createModalBackdrop({ className: "sys-bdet-modal", signal });
  const steps = Array.isArray(item.steps) ? item.steps : [];
  const logs = Array.isArray(item.logs) ? item.logs : [];
  let selectedPhase = steps.some((s) => s.phase === "mixed") ? "mixed" : (steps.some((s) => s.phase === "practice") ? "practice" : (steps[0]?.phase || ""));
  let filterByPhase = false;

  const renderBody = () => {
    const ramp = renderRampBarsHtml(steps, selectedPhase);
    const activePhase = ramp.activePhase;
    const peakBits = [
      item.peakRps ? `吞吐 ${item.peakRps} RPS` : "",
      item.peakHostCpu ? `整机CPU ${item.peakHostCpu}%` : "",
      item.peakProcCpu ? `服务CPU ${item.peakProcCpu}%` : "",
      item.peakLagMs ? `峰值Lag ${fmtMs(item.peakLagMs)}` : "",
      item.peakMbps ? `峰值出网 ${item.peakMbps}M` : ""
    ].filter(Boolean);

    return `
      <div class="sys-bdet-meta muted-text">
        <span>${escapeHtml(formatShanghaiDateTime(item.measuredAt) || item.measuredAt)}</span>
        ${item.hostSummary ? `<span>· ${escapeHtml(item.hostSummary)}</span>` : ""}
        <span>· 出口带宽 ${item.bandwidthMbps} Mbps</span>
        ${peakBits.length ? `<span>· ${escapeHtml(peakBits.join(" / "))}</span>` : ""}
      </div>
      ${renderThreeBandSummaryHtml(item)}
      ${item.bottleneck ? `<div class="sys-bdet-bn"><strong>红线归因：</strong>${escapeHtml(item.bottleneck)}</div>` : ""}
      ${steps.length ? `
        ${ramp.html}
        <div class="row-gap" style="justify-content:space-between;margin-top:8px;font-size:0.71rem;">
          <span class="muted-text">共记录 ${steps.length} 档实测数据（点击上方阶段标签可切换爬坡曲线）</span>
          <button type="button" class="sys-bviz-ptab ${filterByPhase ? "is-active" : ""}" data-bfilter="1">
            ${filterByPhase ? `仅看「${PHASE_NAMES[activePhase] || activePhase}」` : "表格显示全部阶段"}
          </button>
        </div>
        ${renderStepsTableHtml(steps, { filterPhase: filterByPhase ? activePhase : "" })}
      ` : '<div class="sys-bdet-empty muted-text">该历史记录为早期版本或手动校准写入，未包含逐档爬坡曲线明细；新发起的网页压测均会自动完整保存逐档曲线与日志。</div>'}
      ${logs.length ? `<details class="sys-bench-fold"><summary>查看该次原始终端日志（${logs.length} 行）</summary><pre class="sys-bench-log">${escapeHtml(logs.join("\n"))}</pre></details>` : ""}
    `;
  };

  const precTag = item.precision === "ultra" ? '<span class="qs-tag qs-tag--accent">极致 ±1.5%</span>'
    : (item.precision === "deep" ? '<span class="qs-tag">深度 ±4%</span>' : "");
  backdrop.innerHTML = renderModalShellHtml({
    title: item.label || "历史压测详情",
    badgesHtml: `${item.multiCore ? '<span class="qs-tag qs-tag--warn">多核集群</span>' : '<span class="qs-tag">单核</span>'}${precTag}${item.suite === "mixed" ? '<span class="qs-tag">仅综合混合</span>' : ""}${steps.length ? `<span class="qs-tag qs-tag--ok">${steps.length} 档曲线</span>` : ""}`,
    size: "xl",
    bodyHtml: `<div id="sys-bdet-body">${renderBody()}</div>`
  });
  enhanceModalBackdrop(backdrop);

  backdrop.addEventListener("click", (e) => {
    const pbtn = e.target.closest("button[data-bphase]");
    if (pbtn) {
      selectedPhase = pbtn.dataset.bphase || "";
      const body = backdrop.querySelector("#sys-bdet-body");
      if (body) body.innerHTML = renderBody();
      return;
    }
    const fbtn = e.target.closest("button[data-bfilter]");
    if (fbtn) {
      filterByPhase = !filterByPhase;
      const body = backdrop.querySelector("#sys-bdet-body");
      if (body) body.innerHTML = renderBody();
    }
  }, { signal });
};
