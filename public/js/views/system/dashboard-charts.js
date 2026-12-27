/**
 * 管理总览轻量纯 SVG 可视化图表（零第三方依赖、深浅主题自适应）。
 */
import { escapeHtml } from "../../api.js";

const MIX_TONES = ["var(--accent)", "var(--ok)", "#f59e0b", "#8b5cf6", "#ec4899", "var(--muted)"];

/** 近 7 天平台活跃趋势（登录人次 + 刷题量） */
export const buildTrendChartCardHtml = (trend7d = []) => {
  const list = Array.isArray(trend7d) && trend7d.length ? trend7d : [];
  const totalLogins = list.reduce((s, r) => s + Number(r.logins || 0), 0);
  const totalAns = list.reduce((s, r) => s + Number(r.answered || 0), 0);
  const maxL = Math.max(1, ...list.map((r) => Number(r.logins || 0)));
  const maxA = Math.max(1, ...list.map((r) => Number(r.answered || 0)));
  const W = 440;
  const H = 128;
  const padX = 24;
  const padTop = 14;
  const padBot = 24;
  const innerW = W - padX * 2;
  const innerH = H - padTop - padBot;
  const stepX = list.length > 1 ? innerW / (list.length - 1) : 0;

  const pt = (i, val, max) => [
    +(padX + i * stepX).toFixed(1),
    +(padTop + innerH - (Number(val || 0) / max) * innerH).toFixed(1)
  ];
  const loginPts = list.map((r, i) => pt(i, r.logins, maxL));
  const ansPts = list.map((r, i) => pt(i, r.answered, maxA));
  const poly = (pts) => pts.map((p) => `${p[0]},${p[1]}`).join(" ");
  const area = (pts) => (pts.length ? `M${pts[0][0]},${padTop + innerH} L${pts.map((p) => `${p[0]},${p[1]}`).join(" L")} L${pts[pts.length - 1][0]},${padTop + innerH} Z` : "");

  return `
    <div class="dash-card">
      <div class="dash-card-head">
        <h3>近 7 天平台活跃趋势</h3>
        <div class="dash-legend">
          <span><i style="background:var(--accent)"></i>登录 ${totalLogins} 次</span>
          <span><i style="background:var(--ok)"></i>刷题 ${totalAns} 题</span>
        </div>
      </div>
      <div class="dash-chart-wrap">
        <svg viewBox="0 0 ${W} ${H}" class="dash-svg-chart" role="img" aria-label="近 7 天平台登录与刷题趋势图">
          <defs>
            <linearGradient id="dash-grad-login" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.26"/>
              <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.01"/>
            </linearGradient>
          </defs>
          ${[0, 0.5, 1].map((r) => {
            const y = +(padTop + innerH * r).toFixed(1);
            return `<line x1="${padX}" y1="${y}" x2="${W - padX}" y2="${y}" stroke="var(--line)" stroke-dasharray="3 3" stroke-opacity="0.55"/>`;
          }).join("")}
          ${loginPts.length ? `<path d="${area(loginPts)}" fill="url(#dash-grad-login)"/>` : ""}
          ${ansPts.length ? `<polyline points="${poly(ansPts)}" fill="none" stroke="var(--ok)" stroke-width="1.8" stroke-dasharray="4 3" stroke-linecap="round" stroke-linejoin="round"/>` : ""}
          ${loginPts.length ? `<polyline points="${poly(loginPts)}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` : ""}
          ${loginPts.map((p, i) => `
            <circle cx="${p[0]}" cy="${p[1]}" r="3" fill="var(--accent)"/>
            <text x="${p[0]}" y="${H - 6}" text-anchor="middle" class="dash-svg-lbl">${escapeHtml(list[i].label)}</text>
          `).join("")}
        </svg>
      </div>
    </div>
  `;
};

/** 题库资产题型结构分布图 */
export const buildQuestionMixCardHtml = (questionMix = [], totalQuestions = 0) => {
  const list = Array.isArray(questionMix) ? questionMix : [];
  const total = Math.max(1, Number(totalQuestions || list.reduce((s, r) => s + r.count, 0)));
  return `
    <div class="dash-card">
      <div class="dash-card-head">
        <h3>题库题型结构分布</h3>
        <span class="dash-card-sub">共 ${totalQuestions} 题</span>
      </div>
      ${list.length ? `
        <div class="dash-mix-bar" role="img" aria-label="题库题型占比分布">
          ${list.map((r, i) => {
            const pct = Math.max(2, Math.round((r.count / total) * 100));
            return `<span style="width:${pct}%;background:${MIX_TONES[i % MIX_TONES.length]}" title="${escapeHtml(r.label)} ${r.count} 题 (${pct}%)"></span>`;
          }).join("")}
        </div>
        <div class="dash-mix-list">
          ${list.slice(0, 6).map((r, i) => {
            const pct = ((r.count / total) * 100).toFixed(1).replace(/\.0$/, "");
            return `
              <div class="dash-mix-item">
                <span class="dash-mix-name"><i style="background:${MIX_TONES[i % MIX_TONES.length]}"></i>${escapeHtml(r.label)}</span>
                <span class="dash-mix-val"><strong>${r.count}</strong> <em>${pct}%</em></span>
              </div>
            `;
          }).join("")}
        </div>
      ` : '<p class="muted-text" style="margin:18px 0;text-align:center;font-size:0.8rem;">暂无试题数据</p>'}
    </div>
  `;
};
