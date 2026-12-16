/**
 * 网页一键极限压测「实时可视化看板」渲染器：
 * - 4 步阶段步进条（准备底盘 -> 集中登录 -> 并发刷题 -> 开考交卷）；
 * - 当前最新档位 4 格实时遥测条；
 * - 实时爬坡柱状/折线图（按每档并发人数实时生长，绿 PASS / 黄 拥堵 / 红 崩盘）；
 * - 对齐清晰的档位结构化数据表 + 折叠式原始终端日志。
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

const renderRampBarsHtml = (steps = []) => {
  if (!steps.length) return "";
  const activePhase = steps[steps.length - 1].phase;
  const list = steps.filter((s) => s.phase === activePhase).slice(-10);
  const maxP95 = Math.max(500, ...list.map((s) => Number(s.p95 || 0)));
  return `
    <div class="sys-bviz-chart">
      <div class="sys-bviz-chart-head">
        <span>当前阶段爬坡曲线：<strong>${PHASE_NAMES[activePhase] || activePhase}</strong>（按 P95 延迟高度 · 颜色示状态）</span>
        <span class="muted-text">绿 PASS · 黄 拥堵 · 红 崩盘</span>
      </div>
      <div class="sys-bviz-bars">
        ${list.map((s) => {
          const h = Math.max(10, Math.min(100, Math.round((Number(s.p95 || 0) / maxP95) * 100)));
          const tip = `${s.users}人 · P95 ${fmtMs(s.p95)} · 错误 ${s.errPct}% · 单核 ${s.procCpu}% · 整机CPU ${s.hostCpu}% · Lag ${fmtMs(s.lagMs)}`;
          return `
            <div class="sys-bviz-bar-col is-${s.verdict}" title="${escapeHtml(tip)}">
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
  const rows = [...steps].reverse().slice(0, 8);
  return `
    <div class="sys-bviz-tbl-wrap">
      <table class="sys-bviz-tbl">
        <thead>
          <tr><th>阶段</th><th>并发</th><th>状态</th><th>P95</th><th>错误</th><th>单核 / 整机</th><th>Lag</th></tr>
        </thead>
        <tbody>
          ${rows.map((s) => {
            const tagCls = s.verdict === "crash" ? "qs-tag--bad" : (s.verdict === "warn" ? "qs-tag--warn" : "qs-tag--ok");
            return `
              <tr>
                <td>${PHASE_NAMES[s.phase] || s.phase}</td>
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

/** 渲染压测实时可视化看板（阶段条 + 实时指标 + 爬坡图 + 结构化档位表 + 折叠日志） */
export const buildBenchVisualHtml = (bench) => {
  if (!bench || (bench.status === "idle" && !bench.logs?.length && !bench.steps?.length)) return "";
  const pct = Math.max(0, Math.min(100, Number(bench.progressPct || 0)));
  const steps = Array.isArray(bench.steps) ? bench.steps : [];
  const logs = Array.isArray(bench.logs) ? bench.logs.slice(-40) : [];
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

      ${latest ? `
        <div class="sys-bviz-now">
          <div><span>当前并发</span><strong>${latest.users} 人</strong></div>
          <div><span>P95 延迟</span><strong class="${latest.p95 >= 1000 ? "is-warn-txt" : ""}">${escapeHtml(fmtMs(latest.p95))}</strong></div>
          <div><span>错误率</span><strong class="${latest.errPct >= 10 ? "is-bad-txt" : ""}">${latest.errPct}%</strong></div>
          <div><span>单核 / 整机</span><strong>${latest.procCpu}% / ${latest.hostCpu}%</strong></div>
        </div>
        ${renderRampBarsHtml(steps)}
        ${renderStepsTableHtml(steps)}
      ` : (bench.running ? '<div class="muted-text" style="margin-top:6px;font-size:0.72rem;">正在构建临时隔离库与模拟考生账号池，首档实测完成后将自动绘出爬坡图表…</div>' : "")}

      ${logBody ? `<details class="sys-bench-fold" ${bench.status === "failed" ? "open" : ""}><summary>查看原始终端日志（${logs.length} 行）</summary>${logBody}</details>` : ""}
    </div>
  `;
};
