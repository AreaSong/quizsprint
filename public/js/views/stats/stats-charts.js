import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime, shanghaiDayOfWeek } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";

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

const fillColorClass = (pct) => (pct >= 80 ? "ok" : (pct >= 60 ? "" : (pct > 0 ? "bad" : "")));

export const renderDailyGoalBarHtml = (dailyGoal = {}, todayBucket = {}, { canClearStats = false } = {}) => {
  const ans = Number(todayBucket.answered || 0);
  const mins = Math.floor(Number(todayBucket.seconds || 0) / 60);
  const clearBtn = canClearStats ? '<button type="button" id="stats-reset-daily" class="qs-btn qs-btn--ghost qs-btn--sm">清空学情</button>' : "";
  if (!dailyGoal?.enabled) {
    return `
      <div class="row-gap" style="gap:6px;">
        <button type="button" id="stats-edit-goal" class="qs-btn qs-btn--ghost qs-btn--sm">${iconSvg("plus", 13)}<span>设定每日目标</span></button>
        ${clearBtn}
      </div>
    `;
  }
  const qTarget = Math.max(1, Number(dailyGoal.questions || 30));
  const mTarget = Math.max(1, Number(dailyGoal.minutes || 30));
  const doneAll = ans >= qTarget && mins >= mTarget;
  return `
    <div class="row-gap" style="gap:6px;">
      <button type="button" id="stats-edit-goal" class="qs-btn ${doneAll ? "qs-btn--soft" : "qs-btn--ghost"} qs-btn--sm" title="点击调整每日学习目标">
        <span>今日目标 ${ans}/${qTarget} 题 · ${mins}/${mTarget} 分${doneAll ? " ✓" : ""}</span>
      </button>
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
    <div class="stats-aside-block">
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
    <div class="stats-aside-block">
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
    .slice(0, 4);
  const practicedTypes = typeMastery.filter((t) => t.done > 0).sort((a, b) => a.accuracy - b.accuracy);
  const weakestType = practicedTypes[0] || null;
  return `
    <div class="stats-aside-block">
      <div class="stats-block-head">
        <span class="stats-block-title">题库与薄弱速览</span>
        <button type="button" class="stats-link-btn js-goto-stab" data-target="banks">全部科目 →</button>
      </div>
      ${practicedBanks.length ? `
        <div class="stats-mini-bars">
          ${practicedBanks.map((b) => `
            <button type="button" class="stats-bank-mini is-clickable js-goto-bank" data-bank="${escapeHtml(b.bankId)}" title="点击查看「${escapeHtml(b.bankName)}」章节明细">
              <div class="stats-mini-meta">
                <span class="stats-bank-name">${escapeHtml(b.bankName)}</span>
                <span style="flex:none;">
                  <strong style="color:${b.accuracy < 60 ? "var(--bad)" : (b.accuracy >= 80 ? "var(--ok)" : "var(--ink)")};">${b.accuracy}%</strong>
                  <span class="muted-text">· ${b.done}/${b.total}</span>
                </span>
              </div>
              <div class="progress-track is-thin"><div class="progress-fill ${fillColorClass(b.accuracy)}" style="width:${b.coverage}%;"></div></div>
            </button>
          `).join("")}
        </div>
      ` : '<div class="muted-text" style="font-size:0.7813rem;padding:4px 0;">开始刷题后，这里会展示各题库掌握度与薄弱章节。</div>'}
      ${weakestType ? `
        <div class="stats-weak-chip">
          <span>薄弱题型：<strong>${escapeHtml(weakestType.label)}</strong>（${weakestType.accuracy}% · 错 ${weakestType.wrongCount}）</span>
          <button type="button" class="stats-link-btn js-stat-type" data-type="${escapeHtml(weakestType.type)}">去练 →</button>
        </div>
      ` : ""}
    </div>
  `;
};

export const renderRecentExamsOverviewHtml = (examTrend = []) => {
  if (!examTrend.length) return "";
  const recent = [...examTrend].reverse().slice(0, 3);
  return `
    <div class="stats-aside-block">
      <div class="stats-block-head">
        <span class="stats-block-title">最近考试速览</span>
        <button type="button" class="stats-link-btn js-goto-stab" data-target="exams">全部 ${examTrend.length} 场 →</button>
      </div>
      <div class="stats-recent-exams">
        ${recent.map((e) => {
          const dt = (formatShanghaiDateTime(e.submittedAt) || String(e.submittedAt || "")).slice(5, 16).replace("T", " ");
          return `
            <button type="button" class="stats-exam-mini js-stat-exam-detail" data-sid="${escapeHtml(e.submissionId)}" title="点击查看答卷明细">
              <span class="stats-exam-mini-main">
                <strong class="stats-bank-name">${escapeHtml(e.title)}</strong>
                <span class="muted-text" style="font-size:0.71rem;">${escapeHtml(dt)} · 对 ${e.correctCount}/${e.totalCount} 题</span>
              </span>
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
    <div class="stats-chart-block">
      <div class="stats-block-head" style="margin-bottom:10px;">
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
                ? `<div class="hm-cell ${levelClass(d)}" data-hm-tip="${escapeHtml(formatDaySummary(d))}" title="${escapeHtml(formatDaySummary(d))}"></div>`
                : '<div class="hm-cell is-pad"></div>')).join("")}
            </div>
          </div>
        </div>
      </div>
      <div id="hm-day-tip" class="muted-text" style="font-size:0.75rem;margin-top:8px;font-variant-numeric:tabular-nums;">悬停或点击方格查看当日刷题量与学习时长</div>
    </div>
  `;
};

export const renderDualTrendSvgHtml = (days, rangeDays, activeIdx, metric = "answered") => {
  const slice = days.slice(-rangeDays);
  if (!slice.length) return '<p class="muted-text">暂无趋势数据</p>';
  const W = 960;
  const H = 156;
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

  const linePts = metric === "seconds" ? [] : slice.map((d, i) => {
    const ans = Number(d.answered || 0);
    const rate = ans ? Math.round((Number(d.correct || 0) / ans) * 100) : null;
    return rate === null ? null : { i, x: xAt(i), y: yAcc(rate), rate };
  }).filter(Boolean);
  const poly = linePts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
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
        return `<rect class="dual-bar js-dual-col ${v ? "has-val" : ""} ${isAct ? "is-active" : ""}" data-idx="${i}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3"><title>${escapeHtml(formatDaySummary(d))}</title></rect>`;
      }).join("")}
      ${linePts.length > 1 ? `<polyline fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${poly}" />` : ""}
      ${linePts.map((p) => `<circle class="dual-dot js-dual-col ${p.i === activeIdx ? "is-active" : ""}" data-idx="${p.i}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.i === activeIdx ? 4.2 : 2.8}" />`).join("")}
      ${xLabels.map((idx) => `<text x="${xAt(idx).toFixed(1)}" y="${H - 4}" text-anchor="middle" font-size="10.5" fill="var(--muted)">${escapeHtml(slice[idx]?.date?.slice(5) || "")}</text>`).join("")}
    </svg>
  `;
};

export const renderBankMasteryTabHtml = (bankMastery = [], expandedBankIds = new Set()) => {
  if (!bankMastery.length) {
    return renderEmptyStateHtml({
      icon: "book",
      title: "暂无题库掌握数据",
      desc: "登录后开始刷题，这里会自动汇总每门科目与章节的掌握情况。"
    });
  }
  return `
    <div class="mastery-list">
      ${bankMastery.map((b) => {
        const isOpen = expandedBankIds.has(b.bankId);
        const cls = fillColorClass(b.accuracy);
        const weak = b.weakestChapter;
        return `
          <div class="mastery-card">
            <div class="mastery-head">
              <div style="flex:1;min-width:220px;">
                <div class="row-gap" style="gap:6px;">
                  <strong>${escapeHtml(b.bankName)}</strong>
                  <span class="qs-tag">${escapeHtml(b.subjectName)}</span>
                  ${b.studySeconds > 0 ? `<span class="qs-tag">投入 ${formatDuration(b.studySeconds)}</span>` : ""}
                  ${weak && weak.accuracy !== null && weak.accuracy < 75 ? `<span class="qs-tag qs-tag--bad">薄弱：${escapeHtml(weak.chapter)} (${weak.accuracy}%)</span>` : ""}
                </div>
                <div class="muted-text" style="font-size:0.7813rem;margin-top:4px;font-variant-numeric:tabular-nums;">
                  已刷 ${b.done}/${b.total} 题 (${b.coverage}%) · 正确率 ${b.accuracy}% · 斩题 ${b.masteredCount} · 错题 ${b.wrongCount} · 笔记 ${b.notesCount}
                </div>
                <div class="progress-track" style="margin-top:7px;"><div class="progress-fill ${cls}" style="width:${b.coverage}%;"></div></div>
              </div>
              <div class="row-gap" style="gap:6px;">
                ${b.wrongCount > 0 ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-stat-practice" data-bank="${escapeHtml(b.bankId)}" data-mode="wrong">刷错题 (${b.wrongCount})</button>` : ""}
                <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-stat-practice" data-bank="${escapeHtml(b.bankId)}" data-mode="order">继续刷题</button>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-toggle-chapters" data-bank="${escapeHtml(b.bankId)}">${isOpen ? "收起章节 ▴" : `章节 (${b.chapters.length}) ▾`}</button>
                <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-stat-reset-bank" data-bank="${escapeHtml(b.bankId)}" data-name="${escapeHtml(b.bankName)}">重置</button>
              </div>
            </div>
            ${isOpen ? `
              <div class="chapter-table">
                ${[...b.chapters].sort((x, y) => (x.accuracy ?? 999) - (y.accuracy ?? 999)).map((c) => {
                  const isWeak = c.accuracy !== null && c.accuracy < 70;
                  const pct = c.total ? Math.round((c.done / c.total) * 100) : 0;
                  return `
                    <div class="chapter-row ${isWeak ? "is-weak" : ""}">
                      <div><strong>${escapeHtml(c.chapter)}</strong> <span class="muted-text">(${c.done}/${c.total} 题${c.wrongCount ? ` · 错 ${c.wrongCount}` : ""})</span></div>
                      <div class="chapter-bar-cell"><div class="progress-track"><div class="progress-fill ${fillColorClass(c.accuracy ?? 0)}" style="width:${pct}%;"></div></div></div>
                      <div style="font-variant-numeric:tabular-nums;font-weight:600;color:${isWeak ? "var(--bad)" : "var(--ink)"};">${c.accuracy === null ? "未作答" : `${c.accuracy}%`}</div>
                      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-stat-chapter" data-bank="${escapeHtml(b.bankId)}" data-chapter="${escapeHtml(c.chapter)}">练这章</button>
                    </div>
                  `;
                }).join("")}
              </div>
            ` : ""}
          </div>
        `;
      }).join("")}
    </div>
  `;
};

export const renderTypeMasteryHtml = (typeMastery = []) => {
  if (!typeMastery.length) return '<p class="muted-text" style="margin:0;">暂无题型分布数据</p>';
  const practiced = typeMastery.filter((t) => t.done > 0);
  const weakest = practiced.length ? practiced.reduce((m, t) => (t.accuracy < m.accuracy ? t : m), practiced[0]) : null;
  return `
    ${weakest && weakest.accuracy < 80 ? `<div class="stats-weak-tip">薄弱题型提醒：<strong>${escapeHtml(weakest.label)}</strong> 当前正确率 <strong>${weakest.accuracy}%</strong>（已做 ${weakest.done} 题，待巩固错题 ${weakest.wrongCount} 道）</div>` : ""}
    <div class="type-mastery-list">
      ${typeMastery.map((t) => `
        <div class="stats-type-row">
          <div class="row-gap" style="justify-content:space-between;">
            <span class="row-gap" style="gap:8px;">
              <span class="type-pill" data-qtype="${escapeHtml(t.type)}">${escapeHtml(t.label)}</span>
              <span class="muted-text" style="font-size:0.7813rem;font-variant-numeric:tabular-nums;">已做 ${t.done}/${t.total} 题 · 错题 ${t.wrongCount}</span>
            </span>
            <span class="row-gap" style="gap:8px;">
              <strong style="font-variant-numeric:tabular-nums;color:${t.done && t.accuracy < 60 ? "var(--bad)" : "var(--ink)"};">${t.done ? `${t.accuracy}%` : "未刷"}</strong>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-stat-type" data-type="${escapeHtml(t.type)}">专项练习</button>
            </span>
          </div>
          <div class="progress-track"><div class="progress-fill ${fillColorClass(t.accuracy)}" style="width:${t.done ? t.accuracy : 0}%;"></div></div>
        </div>
      `).join("")}
    </div>
  `;
};

export const renderExamTrendTabHtml = (examTrend = [], user = null) => {
  if (!user) {
    return renderEmptyStateHtml({ icon: "lock", title: "登录后查看考试成绩走势", desc: "系统将自动记录你的历次在线考试得分、用时与及格率。" });
  }
  if (!examTrend.length) {
    return renderEmptyStateHtml({ icon: "clock", title: "暂无正式考试记录", desc: "前往「在线考试」完成一场测验后，这里会生成成绩趋势曲线。" });
  }
  const avg = Math.round((examTrend.reduce((s, e) => s + e.score, 0) / examTrend.length) * 10) / 10;
  const max = Math.max(...examTrend.map((e) => e.score));
  const passRate = Math.round((examTrend.filter((e) => e.passed).length / examTrend.length) * 100);
  const W = 820;
  const H = 165;
  const padL = 34;
  const padR = 20;
  const padT = 18;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const rateOf = (e) => (Number(e.totalScore || 100) > 0 ? Math.round((Number(e.score || 0) / Number(e.totalScore || 100)) * 100) : 0);
  const xAt = (i) => (examTrend.length === 1 ? padL + plotW / 2 : padL + (i / (examTrend.length - 1)) * plotW);
  const yAt = (pct) => padT + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;
  const pts = examTrend.map((e, i) => `${xAt(i).toFixed(1)},${yAt(rateOf(e)).toFixed(1)}`).join(" ");
  const lastExam = examTrend[examTrend.length - 1];
  const passPct = Number(lastExam.totalScore || 100) > 0 ? Math.round((Number(lastExam.passScore || 60) / Number(lastExam.totalScore || 100)) * 100) : 60;
  const passY = yAt(passPct);

  return `
    <div class="stats-stack">
      <section class="stats-section is-first">
        <div class="stats-section-head">
          <div>
            <h3 class="stats-section-title">历次考试得分率走势</h3>
            <span class="muted-text" style="font-size:0.7813rem;">共 ${examTrend.length} 场 · 平均 ${avg} 分 · 最高 ${max} 分 · 及格率 ${passRate}%（按百分比归一化对比）</span>
          </div>
          <button type="button" id="stats-open-subs-modal" class="qs-btn qs-btn--secondary qs-btn--sm">打开详细成绩单</button>
        </div>
        <svg class="line-chart-svg" viewBox="0 0 ${W} ${H}">
          ${[0, 50, 100].map((v) => `<line x1="${padL}" y1="${yAt(v)}" x2="${W - padR}" y2="${yAt(v)}" stroke="var(--line)" /><text x="4" y="${yAt(v) + 4}" font-size="10" fill="var(--muted)">${v}%</text>`).join("")}
          <line x1="${padL}" y1="${passY}" x2="${W - padR}" y2="${passY}" stroke="var(--warn)" stroke-dasharray="4 3" />
          <text x="${W - padR - 4}" y="${passY - 5}" text-anchor="end" font-size="10" fill="var(--warn)">及格线 ${passPct}%</text>
          ${examTrend.length > 1 ? `<polyline fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />` : ""}
          ${examTrend.map((e, i) => {
            const cx = xAt(i);
            const pct = rateOf(e);
            const cy = yAt(pct);
            return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4" fill="${e.passed ? "var(--accent)" : "var(--bad)"}" stroke="var(--surface)" stroke-width="1.8" /><text x="${cx.toFixed(1)}" y="${(cy - 7).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="var(--ink)">${e.score}/${e.totalScore}</text><text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="10" fill="var(--muted)">#${i + 1}</text>`;
          }).join("")}
        </svg>
      </section>
      <section class="stats-section">
        <div class="stats-section-head"><h3 class="stats-section-title">考试档案明细</h3></div>
        <div class="stats-flat-list">
          ${[...examTrend].reverse().map((e) => `
            <div class="stats-flat-row">
              <div style="flex:1;min-width:220px;">
                <div class="row-gap" style="gap:6px;">
                  <strong>${escapeHtml(e.title)}</strong>
                  <span class="qs-tag ${e.passed ? "qs-tag--ok" : "qs-tag--bad"}">${e.score} / ${e.totalScore} 分 (${e.passed ? "及格" : "不及格"})</span>
                  ${e.manualGraded ? "" : '<span class="qs-tag qs-tag--warn">待人工核分</span>'}
                </div>
                <div class="muted-text" style="font-size:0.7813rem;margin-top:4px;font-variant-numeric:tabular-nums;">
                  答对 ${e.correctCount}/${e.totalCount} 题 (${e.accuracy}%) · 用时 ${formatDuration(e.usedSeconds)} · 切屏 ${e.tabSwitches} 次 · ${escapeHtml(formatShanghaiDateTime(e.submittedAt).slice(0, 16) || String(e.submittedAt || "").slice(0, 16).replace("T", " "))}
                </div>
              </div>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-stat-exam-detail" data-sid="${escapeHtml(e.submissionId)}">查看答卷明细</button>
            </div>
          `).join("")}
        </div>
      </section>
    </div>
  `;
};
