/**
 * 网页一键极限压测「实时可视化看板」渲染器：
 * - 4 步阶段步进条 + 完成后三段精准结论条（绝对流畅 / 轻微卡顿 / 绝对红线）；
 * - 实时爬坡柱状图（按并发人数升序排列，二分精测点自然嵌入形成单调曲线，支持点击切换 登录/刷题/开考）；
 * - 全量档位可纵向滚动数据表（固定表头，标注二分精测节点）+ 折叠式原始终端日志。
 */
import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

const PHASES = [
  { idx: 1, key: "init", label: "底盘" },
  { idx: 2, key: "login", label: "登录" },
  { idx: 3, key: "practice", label: "刷题" },
  { idx: 4, key: "exam", label: "开考" }
];

const PHASE_NAMES = { login: "登录", practice: "刷题", exam: "开考" };
const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`);

const renderStepperHtml = (bench) => {
  const curIdx = bench.status === "done" ? 5 : Number(bench.phaseIdx || 1);
  return `
    <div class="sys-bviz-steps" aria-label="压测阶段进度">
      ${PHASES.map((p) => {
        const cls = curIdx > p.idx ? "is-done" : (curIdx === p.idx && bench.running ? "is-now" : "");
        return `<span class="sys-bviz-step ${cls}"><i>${curIdx > p.idx ? "✓" : p.idx}</i>${p.label}</span>`;
      }).join("")}
    </div>
  `;
};

const renderThreeBandSummaryHtml = (res) => {
  if (!res) return "";
  const cards = [
    { name: "日常刷题", s: res.maxPracticeUsers, w: res.breakPracticeUsers, c: res.crashPracticeUsers },
    { name: "集中开考", s: res.maxExamBurst, w: res.breakExamBurst, c: res.crashExamBurst },
    { name: "集中登录", s: res.maxLoginBurst, w: res.breakLoginBurst, c: res.crashLoginBurst }
  ];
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
  if (!steps.length) return "";
  const presentPhases = ["login", "practice", "exam"].filter((p) => steps.some((s) => s.phase === p));
  const activePhase = presentPhases.includes(selectedPhase) ? selectedPhase : steps[steps.length - 1].phase;
  // 按并发人数升序排列，二分精测出的中间点自动嵌入形成直观的单调拐点曲线
  const sorted = steps
    .filter((s) => s.phase === activePhase)
    .sort((a, b) => a.users - b.users);
  const maxP95 = Math.max(500, ...sorted.map((s) => Number(s.p95 || 0)));

  return `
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
          const tip = `${s.users}人${s.refine ? ` (${s.refine})` : ""} · P95 ${fmtMs(s.p95)} · 错误 ${s.errPct}% · 单核 ${s.procCpu}% · 整机CPU ${s.hostCpu}% · Lag ${fmtMs(s.lagMs)}`;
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
};

const renderStepsTableHtml = (steps = []) => {
  if (!steps.length) return "";
  const rows = [...steps].reverse();
  return `
    <div class="sys-bviz-tbl-wrap" title="共 ${rows.length} 档实测记录，可上下滚动查看全部">
      <table class="sys-bviz-tbl">
        <thead>
          <tr><th>阶段</th><th>并发</th><th>状态</th><th>P95</th><th>错误</th><th>单核 / 整机</th><th>Lag</th></tr>
        </thead>
        <tbody>
          ${rows.map((s) => {
            const tagCls = s.verdict === "crash" ? "qs-tag--bad" : (s.verdict === "warn" ? "qs-tag--warn" : "qs-tag--ok");
            return `
              <tr>
                <td>${PHASE_NAMES[s.phase] || s.phase}${s.refine ? ' <em class="sys-bviz-ref">精测</em>' : ""}</td>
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
  const logs = Array.isArray(bench.logs) ? bench.logs.slice(-60) : [];
  const latest = steps.length ? steps[steps.length - 1] : null;
  const logBody = logs.length ? `<pre class="sys-bench-log" id="sys-bench-log">${escapeHtml(logs.join("\n"))}</pre>` : "";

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
            <div><span>单核 / 整机</span><strong>${latest.procCpu}% / ${latest.hostCpu}%</strong></div>
          </div>
        ` : ""}
        ${renderRampBarsHtml(steps, selectedPhase)}
        ${renderStepsTableHtml(steps)}
      ` : (bench.running ? '<div class="muted-text" style="margin-top:6px;font-size:0.72rem;">正在构建隔离库与模拟考生账号池，首档完成后将自动绘出实时爬坡曲线与二分精测轨迹…</div>' : "")}

      ${logBody ? `<details class="sys-bench-fold" ${bench.status === "failed" ? "open" : ""}><summary>查看原始终端日志（${logs.length} 行）</summary>${logBody}</details>` : ""}
    </div>
  `;
};
