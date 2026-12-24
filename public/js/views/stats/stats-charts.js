import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime, shanghaiDayOfWeek } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
export { renderBankMasteryTabHtml, renderExamTrendTabHtml } from "./stats-tabs.js";

export const formatDuration = (sec) => {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (s < 60) return `${s} 秒`;
  const mins = Math.round(s / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hrs = Math.round((s / 3600) * 10) / 10;
  return `${hrs} 小时`;
};

export const formatDaySummary = (d) => {
  if (!d) return "暂无记录";
  const ans = Number(d.answered || 0);
  const cor = Number(d.correct || 0);
  const rate = ans ? Math.round((cor / ans) * 100) : 0;
  const dur = Number(d.seconds || 0) ? ` · 学时 ${formatDuration(d.seconds)}` : "";
  const parts = [
    d.practiceSeconds ? `刷题 ${formatDuration(d.practiceSeconds)}` : "",
    d.reciteSeconds ? `背题 ${formatDuration(d.reciteSeconds)}` : "",
    d.examSeconds ? `考试 ${formatDuration(d.examSeconds)}` : "",
    d.searchSeconds ? `搜题 ${formatDuration(d.searchSeconds)}` : ""
  ].filter(Boolean);
  return `${d.date} · 刷 ${ans} 题 · 对 ${cor} 题 (${rate}%)${dur}${parts.length ? ` [${parts.join(" / ")}]` : ""}`;
};

const fillColorClass = (pct, hasData = true) => (!hasData ? "" : (pct >= 80 ? "ok" : (pct >= 60 ? "" : "bad")));

export const renderDailyGoalBarHtml = (dailyGoal = {}, todayBucket = {}, { canClearStats = false } = {}) => {
  const clearBtn = canClearStats ? '<button type="button" id="stats-reset-daily" class="qs-btn qs-btn--danger-ghost qs-btn--sm">清空学情</button>' : "";
  return `
    <div class="row-gap" style="gap:6px;">
      <button type="button" id="stats-edit-goal" class="qs-btn qs-btn--ghost qs-btn--sm" title="调整每日刷题与学时目标">${iconSvg("sliders", 13)}<span>${dailyGoal?.enabled ? "设定目标" : "开启每日目标"}</span></button>
      ${clearBtn}
    </div>
  `;
};

export const renderGoalWidgetHtml = (dailyGoal = {}, todayBucket = {}) => {
  if (!dailyGoal?.enabled) return "";
  const ans = Number(todayBucket.answered || 0);
  const mins = Math.floor(Number(todayBucket.seconds || 0) / 60);
  const qTarget = Math.max(1, Number(dailyGoal.questions || 30));
  const mTarget = Math.max(1, Number(dailyGoal.minutes || 30));
  const qPct = Math.min(100, Math.round((ans / qTarget) * 100));
  const mPct = Math.min(100, Math.round((mins / mTarget) * 100));
  return `
    <div class="stats-bento-card stats-aside-block">
      <div class="stats-block-head">
        <span class="stats-block-title">今日目标达成</span>
        ${qPct >= 100 && mPct >= 100 ? '<span class="qs-tag qs-tag--ok">已达标</span>' : `<span class="muted-text" style="font-size:0.72rem;">刷题 ${qPct}% · 学时 ${mPct}%</span>`}
      </div>
      <div class="stats-mini-bars">
        <div class="stats-mini-row">
          <div class="stats-mini-meta"><span>刷题目标</span><strong>${ans} / ${qTarget} 题</strong></div>
          <div class="progress-track"><div class="progress-fill ${qPct >= 100 ? "ok" : ""}" style="width:${qPct}%;"></div></div>
        </div>
        <div class="stats-mini-row">
          <div class="stats-mini-meta"><span>有效学时</span><strong>${mins} / ${mTarget} 分钟</strong></div>
          <div class="progress-track"><div class="progress-fill ${mPct >= 100 ? "ok" : ""}" style="width:${mPct}%;"></div></div>
        </div>
      </div>
    </div>
  `;
};

const TIME_MODES = [
  ["practiceSeconds", "在线刷题", "var(--accent)"],
  ["reciteSeconds", "背题复习", "var(--ok)"],
  ["examSeconds", "在线考试", "var(--warn)"],
  ["searchSeconds", "搜题查阅", "#a78bfa"]
];

export const renderTimeBreakdownHtml = (timeSummary = {}, scope = "month") => {
  const bucket = timeSummary?.[scope] || {};
  const totalSec = Math.max(0, Number(bucket.seconds || 0));
  const modeSum = TIME_MODES.reduce((s, [k]) => s + Number(bucket[k] || 0), 0);
  const denom = Math.max(1, modeSum || totalSec);
  const scopes = [["today", "今日"], ["week", "7天"], ["month", "30天"], ["allTime", "累计"]];
  return `
    <div class="stats-bento-card stats-aside-block">
      <div class="stats-block-head">
        <span class="stats-block-title">学时场景分布</span>
        <div class="stats-micro-tabs" role="tablist" aria-label="学时周期">
          ${scopes.map(([k, lbl]) => `<button type="button" class="stats-micro-btn ${scope === k ? "is-active" : ""}" data-tscope="${k}">${lbl}</button>`).join("")}
        </div>
      </div>
      <div class="stats-mini-bars">
        ${TIME_MODES.map(([key, label, color]) => {
          const sec = Number(bucket[key] || 0);
          const pct = totalSec > 0 ? Math.round((sec / denom) * 100) : 0;
          return `
            <div class="stats-mini-row">
              <div class="stats-mini-meta">
                <span><i class="stats-dot" style="background:${color};"></i>${label}</span>
                <span><strong>${formatDuration(sec)}</strong> <em class="muted-text" style="font-style:normal;">${pct}%</em></span>
              </div>
              <div class="progress-track is-thin"><div class="progress-fill" style="width:${pct}%;background:${color};"></div></div>
            </div>
          `;
        }).join("")}
      </div>
      <div class="stats-aside-foot">
        <span>共 ${bucket.sessions || 0} 次学习</span>
        <span>单次均 ${formatDuration(timeSummary?.avgSessionSeconds || 0)}</span>
        <span>均题 ${formatDuration(timeSummary?.avgSecPerQuestion || 0)}</span>
      </div>
    </div>
  `;
};

export const renderWeaknessOverviewHtml = (bankMastery = [], typeMastery = []) => {
  const practicedBanks = [...bankMastery].filter((b) => b.done > 0 || b.wrongCount > 0)
    .sort((a, b) => a.accuracy - b.accuracy || b.wrongCount - a.wrongCount)
    .slice(0, 2);
  const practicedTypes = typeMastery.filter((t) => t.done > 0).sort((a, b) => a.accuracy - b.accuracy);
  const weakestType = practicedTypes[0] || null;
  return `
    <div class="stats-bento-card stats-aside-block">
      <div class="stats-block-head">
        <span class="stats-block-title">薄弱项速览</span>
        <div class="row-gap" style="gap:10px;">
          ${weakestType ? `<button type="button" class="stats-link-btn js-stat-type" data-type="${escapeHtml(weakestType.type)}" style="color:var(--bad);">薄弱题型：${escapeHtml(weakestType.label)} ${weakestType.accuracy}% →</button>` : ""}
          <button type="button" class="stats-link-btn js-goto-stab" data-target="banks">全部科目 →</button>
        </div>
      </div>
      ${practicedBanks.length ? `
        <div class="stats-weak-grid">
          ${practicedBanks.map((b) => `
            <button type="button" class="stats-bank-mini is-clickable js-goto-bank" data-bank="${escapeHtml(b.bankId)}" title="点击查看「${escapeHtml(b.bankName)}」章节明细">
              <div class="stats-mini-meta">
                <span class="stats-bank-name">${escapeHtml(b.bankName)}</span>
                <span style="flex:none;">
                  <strong style="color:${b.accuracy < 60 ? "var(--bad)" : (b.accuracy >= 80 ? "var(--ok)" : "var(--ink)")};">${b.accuracy}%</strong>
                  <span class="muted-text">· ${b.done}/${b.total}</span>
                </span>
              </div>
              <div class="progress-track is-thin"><div class="progress-fill ${fillColorClass(b.accuracy, b.done > 0)}" style="width:${b.coverage}%;"></div></div>
            </button>
          `).join("")}
        </div>
      ` : '<div class="muted-text" style="font-size:0.7813rem;padding:4px 0;">开始刷题后，这里会展示最薄弱的题库与题型。</div>'}
    </div>
  `;
};

export const renderRecentExamsOverviewHtml = (examTrend = []) => {
  if (!examTrend.length) return "";
  const recent = [...examTrend].reverse().slice(0, 2);
  return `
    <div class="stats-bento-card stats-aside-block">
      <div class="stats-block-head">
        <span class="stats-block-title">最近考试</span>
        <button type="button" class="stats-link-btn js-goto-stab" data-target="exams">全部 ${examTrend.length} 场 →</button>
      </div>
      <div class="stats-recent-exams">
        ${recent.map((e) => {
          const dt = (formatShanghaiDateTime(e.submittedAt) || String(e.submittedAt || "")).slice(5, 16).replace("T", " ");
          return `
            <button type="button" class="stats-exam-mini js-stat-exam-detail" data-sid="${escapeHtml(e.submissionId)}" title="点击查看答卷明细">
              <span class="stats-exam-mini-main">
                <strong class="stats-bank-name">${escapeHtml(e.title)}</strong>
              </span>
              <span class="muted-text" style="font-size:0.71rem;flex:none;">${escapeHtml(dt)}</span>
              <span class="qs-tag ${e.passed ? "qs-tag--ok" : "qs-tag--bad"}" style="flex:none;">${e.score}/${e.totalScore} 分</span>
            </button>
          `;
        }).join("")}
      </div>
    </div>
  `;
};

export const renderHeatmapCardHtml = (heatmapDays = [], timeSummary = {}) => {
  if (!heatmapDays.length) return "";
  const firstDow = shanghaiDayOfWeek(heatmapDays[0].date);
  const padCount = (firstDow + 6) % 7;
  const cells = [...Array(padCount).fill(null), ...heatmapDays];
  const numCols = Math.ceil(cells.length / 7);
  const scoreOf = (d) => Number(d?.answered || 0) * 40 + Number(d?.seconds || 0);
  const maxScore = Math.max(120, ...heatmapDays.map(scoreOf));
  const activeDays = heatmapDays.filter((d) => Number(d.answered || 0) > 0 || Number(d.seconds || 0) >= 30);
  const activeAvgSec = activeDays.length
    ? Math.round(activeDays.reduce((s, d) => s + Number(d.seconds || 0), 0) / activeDays.length)
    : 0;
  const monthLabels = [];
  let prevMonth = "";
  for (let col = 0; col < numCols; col++) {
    const colStart = cells.slice(col * 7, col * 7 + 7).find(Boolean);
    const ym = colStart?.date?.slice(0, 7) || "";
    const m = ym ? `${Number(ym.slice(5, 7))}月` : "";
    monthLabels.push(ym && ym !== prevMonth ? m : "");
    if (ym) prevMonth = ym;
  }
  if (monthLabels[0] && monthLabels[1]) monthLabels[0] = "";
  const levelClass = (d) => {
    const sc = scoreOf(d);
    if (!sc) return "";
    const r = sc / maxScore;
    return r >= 0.7 ? "l4" : (r >= 0.4 ? "l3" : (r >= 0.15 ? "l2" : "l1"));
  };
  return `
    <div class="stats-bento-card stats-hm-card">
      <div class="stats-block-head" style="margin-bottom:8px;">
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
          <span class="stats-block-title">近 180 天学习热力图</span>
          <span class="muted-text" style="font-size:0.75rem;font-variant-numeric:tabular-nums;">活跃 ${activeDays.length} 天 · 连续 ${timeSummary?.currentStreakDays || 0} 天 · 最长 ${timeSummary?.bestStreakDays || 0} 天${activeAvgSec ? ` · 活跃日均 ${formatDuration(activeAvgSec)}` : ""}</span>
        </div>
        <div class="hm-legend">
          <span>少</span><span class="hm-cell"></span><span class="hm-cell l1"></span><span class="hm-cell l2"></span><span class="hm-cell l3"></span><span class="hm-cell l4"></span><span>多</span>
        </div>
      </div>
      <div class="heatmap-wrap">
        <div class="heatmap-board" style="--hm-cols:${numCols};">
          <div class="hm-months">
            ${monthLabels.map((lbl) => `<span>${lbl}</span>`).join("")}
          </div>
          <div class="hm-body">
            <div class="hm-weekdays" aria-hidden="true">
              <span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span>日</span>
            </div>
            <div class="heatmap-grid">
              ${cells.map((d) => (d
                ? `<div class="hm-cell ${levelClass(d)}" data-hm-tip="${escapeHtml(formatDaySummary(d))}" aria-label="${escapeHtml(formatDaySummary(d))}"></div>`
                : '<div class="hm-cell is-pad"></div>')).join("")}
            </div>
          </div>
        </div>
      </div>
      <div id="hm-day-tip" class="muted-text" style="font-size:0.72rem;height:18px;line-height:18px;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;">${escapeHtml(formatDaySummary(heatmapDays[heatmapDays.length - 1]))}</div>
    </div>
  `;
};

export const renderDualTrendSvgHtml = (days, rangeDays, activeIdx, metric = "answered") => {
  const slice = days.slice(-rangeDays);
  if (!slice.length) return '<p class="muted-text">暂无趋势数据</p>';
  const W = 960;
  const H = 168;
  const padL = 34;
  const padR = metric === "seconds" ? 8 : 34;
  const padT = 10;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const valOf = (d) => (metric === "seconds" ? Math.round(Number(d.seconds || 0) / 60) : Number(d.answered || 0));
  const maxVal = Math.max(metric === "seconds" ? 10 : 4, ...slice.map(valOf));
  const step = plotW / slice.length;
  const barW = Math.max(6, Math.min(20, step * 0.48));
  const xAt = (i) => padL + i * step + step / 2;
  const yAcc = (rate) => padT + plotH - (Math.max(0, Math.min(100, rate)) / 100) * plotH;

  const linePts = [];
  let linePathD = "";
  let prevHasData = false;
  if (metric !== "seconds") {
    slice.forEach((d, i) => {
      const ans = Number(d.answered || 0);
      if (!ans) { prevHasData = false; return; }
      const rate = Math.round((Number(d.correct || 0) / ans) * 100);
      const pt = { i, x: xAt(i), y: yAcc(rate), rate };
      linePts.push(pt);
      linePathD += `${prevHasData ? " L" : " M"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
      prevHasData = true;
    });
  }
  const tickCount = Math.min(5, slice.length);
  const xLabels = [...new Set(Array.from({ length: tickCount }, (_, k) => Math.round((k * (slice.length - 1)) / Math.max(1, tickCount - 1))))];

  return `
    <svg class="dual-chart-svg" viewBox="0 0 ${W} ${H}" aria-label="每日学习趋势图">
      ${[0, 50, 100].map((pct) => {
        const y = yAcc(pct);
        const rightLbl = metric === "seconds" ? "" : `<text x="${W}" y="${y + 3}" text-anchor="end" font-size="10.5" fill="var(--muted)">${pct}%</text>`;
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--line)" stroke-dasharray="3 3" />${rightLbl}`;
      }).join("")}
      <text x="0" y="${padT + 4}" font-size="10.5" fill="var(--muted)">${maxVal}${metric === "seconds" ? "分" : "题"}</text>
      <text x="0" y="${padT + plotH / 2 + 3}" font-size="10.5" fill="var(--muted)">${Math.round(maxVal / 2)}</text>
      <text x="0" y="${padT + plotH}" font-size="10.5" fill="var(--muted)">0</text>
      ${slice.map((d, i) => {
        const v = valOf(d);
        const h = v ? Math.max(3, (v / maxVal) * plotH) : 1.5;
        const x = xAt(i) - barW / 2;
        const y = padT + plotH - h;
        const isAct = i === activeIdx;
        return `<rect class="dual-bar js-dual-col ${v ? "has-val" : ""} ${isAct ? "is-active" : ""}" data-idx="${i}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" aria-label="${escapeHtml(formatDaySummary(d))}"></rect>`;
      }).join("")}
      ${linePathD ? `<path fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="${linePathD.trim()}" />` : ""}
      ${linePts.map((p) => `<circle class="dual-dot js-dual-col ${p.i === activeIdx ? "is-active" : ""}" data-idx="${p.i}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.i === activeIdx ? 4.2 : 2.8}" />`).join("")}
      ${xLabels.map((idx) => `<text x="${xAt(idx).toFixed(1)}" y="${H - 4}" text-anchor="middle" font-size="10.5" fill="var(--muted)">${escapeHtml(slice[idx]?.date?.slice(5) || "")}</text>`).join("")}
    </svg>
  `;
};

const OBJECTIVE_TYPES = new Set(["0", "1", "2", "3", "5"]);

const typeToneOf = (done, acc) => {
  if (!done) return { cls: "", color: "var(--muted)" };
  if (acc < 60) return { cls: "bad", color: "var(--bad)" };
  if (acc < 80) return { cls: "warn", color: "var(--warn)" };
  return { cls: "ok", color: "var(--ok)" };
};

const sumTypeGroup = (list) => {
  const done = list.reduce((s, t) => s + Number(t.done || 0), 0);
  const total = list.reduce((s, t) => s + Number(t.total || 0), 0);
  const correct = list.reduce((s, t) => s + Number(t.correct || 0), 0);
  const acc = done ? Math.round((correct / done) * 100) : null;
  return { done, total, acc };
};

const renderTypeCleanRowHtml = (t) => {
  const tone = typeToneOf(t.done, t.accuracy);
  const barW = !t.done ? 0 : (t.accuracy > 0 ? t.accuracy : 5);
  return `
    <button type="button" class="type-clean-row ${t.done ? "" : "is-idle"} js-stat-type" data-type="${escapeHtml(t.type)}" data-bank="${escapeHtml(t.targetBankId || "")}" title="点击开始「${escapeHtml(t.label)}」专项练习">
      <div class="type-clean-top">
        <span class="type-clean-name">${escapeHtml(t.label)}</span>
        <span class="type-clean-nums">
          <span class="muted-text">已做 ${t.done}/${t.total}${t.wrongCount ? ` · 错 ${t.wrongCount}` : ""}</span>
          <strong style="color:${tone.color};min-width:38px;text-align:right;">${t.done ? `${t.accuracy}%` : "未刷"}</strong>
        </span>
      </div>
      <div class="progress-track is-thin"><div class="progress-fill ${tone.cls}" style="width:${barW}%;"></div></div>
    </button>
  `;
};

export const renderTypeMasteryHtml = (typeMastery = []) => {
  if (!typeMastery.length) {
    return renderEmptyStateHtml({
      icon: "book",
      title: "暂无已练题型数据",
      desc: "开始刷题后，这里会自动按题型汇总你在已练题库中的掌握度与薄弱项。"
    });
  }
  const objective = typeMastery.filter((t) => OBJECTIVE_TYPES.has(String(t.type)));
  const subjective = typeMastery.filter((t) => !OBJECTIVE_TYPES.has(String(t.type)));
  const objSum = sumTypeGroup(objective);
  const subSum = sumTypeGroup(subjective);
  const objTone = typeToneOf(objSum.done, objSum.acc ?? 0);
  const subTone = typeToneOf(subSum.done, subSum.acc ?? 0);
  const weakTypes = typeMastery.filter((t) => t.done > 0 && t.accuracy < 80).sort((a, b) => a.accuracy - b.accuracy || b.wrongCount - a.wrongCount).slice(0, 3);

  return `
    <div class="mastery-diag-grid">
      <div class="stats-bento-card mastery-diag-card">
        <div class="stats-block-head" style="margin-bottom:4px;">
          <span class="stats-block-title">题型结构对比</span>
          <span class="muted-text" style="font-size:0.72rem;">统计口径：已练题库</span>
        </div>
        <div class="stats-bars">
          <div class="stats-bar-item">
            <div class="stats-bar-top"><span>客观题型 <span class="muted-text" style="font-size:0.72rem;">(${objSum.done}/${objSum.total})</span></span><strong style="color:${objTone.color};">${objSum.acc === null ? "—" : `${objSum.acc}%`}</strong></div>
            <div class="progress-track is-thin"><div class="progress-fill ${objTone.cls}" style="width:${objSum.acc ?? 0}%;"></div></div>
          </div>
          <div class="stats-bar-item">
            <div class="stats-bar-top"><span>主观与交互 <span class="muted-text" style="font-size:0.72rem;">(${subSum.done}/${subSum.total})</span></span><strong style="color:${subTone.color};">${subSum.acc === null ? "—" : `${subSum.acc}%`}</strong></div>
            <div class="progress-track is-thin"><div class="progress-fill ${subTone.cls}" style="width:${subSum.acc ?? 0}%;"></div></div>
          </div>
        </div>
      </div>
      <div class="stats-bento-card mastery-diag-card">
        <div class="stats-block-head" style="margin-bottom:4px;">
          <span class="stats-block-title">待加强题型</span>
          <span class="muted-text" style="font-size:0.72rem;">${weakTypes.length ? "点击右侧直达专项练习" : "已练题型均达 80%+"}</span>
        </div>
        ${weakTypes.length ? `<div class="mastery-weak-list">${weakTypes.map((t) => {
          const tn = typeToneOf(t.done, t.accuracy);
          return `<div class="mastery-weak-row">
            <span class="mastery-weak-name"><strong>${escapeHtml(t.label)}</strong><span class="muted-text"> · 已做 ${t.done}/${t.total}</span></span>
            <span class="mastery-weak-stat">${t.wrongCount ? `错 ${t.wrongCount} · ` : ""}<strong style="color:${tn.color};">${t.accuracy}%</strong></span>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-stat-type" data-type="${escapeHtml(t.type)}" data-bank="${escapeHtml(t.targetBankId || "")}">去练</button>
          </div>`;
        }).join("")}</div>`
        : `<div class="muted-text" style="font-size:0.78rem;padding:8px 0;">已练题型正确率均在 80% 以上，可点击下方任意题型继续巩固。</div>`}
      </div>
    </div>
    <div class="types-2col">
      <div class="types-2col-pane">
        <div class="types-group-lbl">客观题型</div>
        <div class="type-clean-list">${objective.map(renderTypeCleanRowHtml).join("") || '<span class="muted-text" style="font-size:0.78rem;">暂无客观题型</span>'}</div>
      </div>
      <div class="types-2col-pane is-right">
        <div class="types-group-lbl">主观与交互题型</div>
        <div class="type-clean-list">${subjective.map(renderTypeCleanRowHtml).join("") || '<span class="muted-text" style="font-size:0.78rem;">暂无主观与交互题型</span>'}</div>
      </div>
    </div>
  `;
};
