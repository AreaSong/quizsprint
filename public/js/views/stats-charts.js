import { escapeHtml } from "../api.js";
import { iconSvg } from "../icons.js";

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
  const dur = Number(d.seconds || 0) ? ` · 学习 ${formatDuration(d.seconds)}` : "";
  return `${d.date} · 刷 ${ans} 题 · 对 ${cor} 题 · 正确率 ${rate}%${dur}`;
};

const fillColorClass = (pct) => (pct >= 80 ? "ok" : (pct >= 60 ? "" : (pct > 0 ? "bad" : "")));

export const renderTimeBreakdownCardHtml = (timeSummary, rangeKey = "month") => {
  const bucket = timeSummary?.[rangeKey] || timeSummary?.month || {};
  const total = Number(bucket.seconds || 0);
  const parts = [
    ["刷题时长", Number(bucket.practiceSeconds || 0), "#2b5ce6"],
    ["背题专注", Number(bucket.reciteSeconds || 0), "#16a34a"],
    ["考试作答", Number(bucket.examSeconds || 0), "#d97706"],
    ["搜题查阅", Number(bucket.searchSeconds || 0), "#7c3aed"]
  ];
  const sumParts = parts.reduce((s, p) => s + p[1], 0) || total || 1;
  return `
    <section class="panel">
      <div class="row-gap" style="justify-content:space-between;">
        <div>
          <h3 style="margin:0;font-size:1rem;">有效学习时长分布</h3>
          <span class="muted-text">仅在页面可见且持续交互时计时，自动过滤挂机</span>
        </div>
        <div class="seg-row cols-3" style="width:auto;min-width:210px;">
          ${[["today", "今日"], ["week", "近7天"], ["month", "近30天"]].map(([k, lbl]) => `
            <button type="button" class="theme-seg-btn ${rangeKey === k ? "active" : ""} js-time-bucket" data-bucket="${k}">${lbl}</button>
          `).join("")}
        </div>
      </div>
      <div class="time-split-bar">
        ${total > 0
          ? parts.filter((p) => p[1] > 0).map(([lbl, v, col]) => `<div class="time-split-seg" style="width:${Math.max(2, Math.round((v / sumParts) * 100))}%;background:${col};" title="${lbl}：${formatDuration(v)}"></div>`).join("")
          : '<div class="time-split-seg" style="width:100%;background:var(--surface-soft);"></div>'}
      </div>
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <div class="time-legend">
          ${parts.map(([lbl, v, col]) => `
            <span class="time-legend-item"><span class="time-dot" style="background:${col};"></span>${lbl} <strong>${formatDuration(v)}</strong></span>
          `).join("")}
        </div>
        <div class="muted-text" style="font-size:0.7813rem;font-variant-numeric:tabular-nums;">
          累计 ${bucket.sessions || 0} 次学习 · 单题均耗 ${timeSummary?.avgSecPerQuestion || 0} 秒 · 单次均长 ${formatDuration(timeSummary?.avgSessionSeconds || 0)}
        </div>
      </div>
    </section>
  `;
};

export const renderHeatmapCardHtml = (heatmapDays = []) => {
  if (!heatmapDays.length) return "";
  const firstDow = new Date(`${heatmapDays[0].date}T00:00:00+08:00`).getDay();
  const padCount = (firstDow + 6) % 7;
  const cells = [...Array(padCount).fill(null), ...heatmapDays];
  const scoreOf = (d) => Number(d?.answered || 0) * 40 + Number(d?.seconds || 0);
  const maxScore = Math.max(120, ...heatmapDays.map(scoreOf));
  const levelClass = (d) => {
    const sc = scoreOf(d);
    if (!sc) return "";
    const r = sc / maxScore;
    return r >= 0.7 ? "l4" : (r >= 0.4 ? "l3" : (r >= 0.15 ? "l2" : "l1"));
  };
  return `
    <section class="panel">
      <div class="row-gap" style="justify-content:space-between;margin-bottom:10px;">
        <div>
          <h3 style="margin:0;font-size:1rem;">近 180 天学习热力图</h3>
          <span id="hm-day-tip" class="muted-text" style="font-size:0.7813rem;">悬停或点击方格查看当日刷题量与学习时长</span>
        </div>
        <div class="hm-legend">
          <span>少</span><span class="hm-cell"></span><span class="hm-cell l1"></span><span class="hm-cell l2"></span><span class="hm-cell l3"></span><span class="hm-cell l4"></span><span>多</span>
        </div>
      </div>
      <div class="heatmap-wrap">
        <div class="heatmap-grid">
          ${cells.map((d) => (d
            ? `<div class="hm-cell ${levelClass(d)}" data-hm-tip="${escapeHtml(formatDaySummary(d))}" title="${escapeHtml(formatDaySummary(d))}"></div>`
            : '<div style="width:11px;height:11px;"></div>')).join("")}
        </div>
      </div>
    </section>
  `;
};

export const renderDualTrendSvgHtml = (days, rangeDays, activeIdx) => {
  const slice = days.slice(-rangeDays);
  if (!slice.length) return '<p class="muted-text">暂无趋势数据</p>';
  const W = 560;
  const H = 160;
  const padL = 26;
  const padR = 28;
  const padT = 14;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxAns = Math.max(4, ...slice.map((d) => Number(d.answered || 0)));
  const step = plotW / slice.length;
  const barW = Math.max(4, Math.min(20, step * 0.56));
  const xAt = (i) => padL + i * step + step / 2;
  const yAcc = (rate) => padT + plotH - (Math.max(0, Math.min(100, rate)) / 100) * plotH;

  const linePts = slice.map((d, i) => {
    const ans = Number(d.answered || 0);
    const rate = ans ? Math.round((Number(d.correct || 0) / ans) * 100) : null;
    return rate === null ? null : { i, x: xAt(i), y: yAcc(rate), rate };
  }).filter(Boolean);
  const poly = linePts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const xLabels = [0, Math.floor(slice.length / 2), slice.length - 1];

  return `
    <svg class="dual-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="每日刷题量与正确率双轴图">
      ${[0, 50, 100].map((pct) => {
        const y = yAcc(pct);
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--line)" stroke-dasharray="3 3" /><text x="${W - padR + 4}" y="${y + 3}" font-size="9" fill="var(--muted)">${pct}%</text>`;
      }).join("")}
      <text x="2" y="${padT + 4}" font-size="9" fill="var(--muted)">${maxAns}题</text>
      <text x="2" y="${padT + plotH}" font-size="9" fill="var(--muted)">0</text>
      ${slice.map((d, i) => {
        const ans = Number(d.answered || 0);
        const h = ans ? Math.max(3, (ans / maxAns) * plotH) : 2;
        const x = xAt(i) - barW / 2;
        const y = padT + plotH - h;
        const isAct = i === activeIdx;
        return `<rect class="js-dual-col" data-idx="${i}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${ans ? (isAct ? "var(--accent)" : "color-mix(in srgb, var(--accent) 55%, var(--surface))") : "var(--surface-soft)"}" style="cursor:pointer;"><title>${escapeHtml(formatDaySummary(d))}</title></rect>`;
      }).join("")}
      ${linePts.length > 1 ? `<polyline fill="none" stroke="#16a34a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${poly}" />` : ""}
      ${linePts.map((p) => `<circle class="js-dual-col" data-idx="${p.i}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.i === activeIdx ? 4.2 : 2.8}" fill="#16a34a" stroke="var(--surface)" stroke-width="1.5" style="cursor:pointer;" />`).join("")}
      ${xLabels.map((idx) => `<text x="${xAt(idx).toFixed(1)}" y="${H - 4}" text-anchor="middle" font-size="9" fill="var(--muted)">${escapeHtml(slice[idx]?.date?.slice(5) || "")}</text>`).join("")}
    </svg>
  `;
};

export const renderBankMasteryTabHtml = (bankMastery = [], expandedBankIds = new Set()) => {
  if (!bankMastery.length) {
    return `<div class="panel empty-state"><div class="empty-state-icon">${iconSvg("book", 20)}</div><strong>暂无题库掌握数据</strong><p class="muted-text" style="margin:0;">登录后开始刷题，这里会自动汇总每门科目与章节的掌握情况。</p></div>`;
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
                  <span class="tag-pill">${escapeHtml(b.subjectName)}</span>
                  ${b.studySeconds > 0 ? `<span class="badge">投入 ${formatDuration(b.studySeconds)}</span>` : ""}
                  ${weak && weak.accuracy !== null && weak.accuracy < 75 ? `<span class="badge bad">薄弱：${escapeHtml(weak.chapter)} (${weak.accuracy}%)</span>` : ""}
                </div>
                <div class="muted-text" style="font-size:0.7813rem;margin-top:4px;font-variant-numeric:tabular-nums;">
                  已刷 ${b.done}/${b.total} 题 (${b.coverage}%) · 正确率 ${b.accuracy}% · 斩题 ${b.masteredCount} · 错题 ${b.wrongCount} · 笔记 ${b.notesCount}
                </div>
                <div class="progress-track" style="margin-top:6px;"><div class="progress-fill ${cls}" style="width:${b.coverage}%;"></div></div>
              </div>
              <div class="row-gap" style="gap:6px;">
                ${b.wrongCount > 0 ? `<button type="button" class="btn ghost tiny js-stat-practice" data-bank="${escapeHtml(b.bankId)}" data-mode="wrong">刷错题 (${b.wrongCount})</button>` : ""}
                <button type="button" class="btn primary tiny js-stat-practice" data-bank="${escapeHtml(b.bankId)}" data-mode="order">继续刷题</button>
                <button type="button" class="btn ghost tiny js-toggle-chapters" data-bank="${escapeHtml(b.bankId)}">${isOpen ? "收起章节 ▴" : `章节 (${b.chapters.length}) ▾`}</button>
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
                      <button type="button" class="btn ghost tiny js-stat-chapter" data-bank="${escapeHtml(b.bankId)}" data-chapter="${escapeHtml(c.chapter)}">练这章</button>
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
    ${weakest && weakest.accuracy < 80 ? `<div class="answer-box" style="margin-top:0;margin-bottom:12px;border-color:color-mix(in srgb, var(--bad) 35%, transparent);">薄弱题型提醒：<strong>${escapeHtml(weakest.label)}</strong> 当前正确率仅 <strong>${weakest.accuracy}%</strong>（已做 ${weakest.done} 题，待巩固错题 ${weakest.wrongCount} 道）</div>` : ""}
    <div class="rank-list">
      ${typeMastery.map((t) => `
        <div class="rank-row">
          <div class="row-gap" style="justify-content:space-between;">
            <span class="row-gap" style="gap:6px;">
              <span class="type-pill" data-qtype="${escapeHtml(t.type)}">${escapeHtml(t.label)}</span>
              <span class="muted-text" style="font-size:0.7813rem;font-variant-numeric:tabular-nums;">已做 ${t.done}/${t.total} 题 · 错题 ${t.wrongCount}</span>
            </span>
            <span class="row-gap" style="gap:8px;">
              <strong style="font-variant-numeric:tabular-nums;color:${t.done && t.accuracy < 60 ? "var(--bad)" : "var(--ink)"};">${t.done ? `${t.accuracy}%` : "未刷"}</strong>
              <button type="button" class="btn ghost tiny js-stat-type" data-type="${escapeHtml(t.type)}">专项练习</button>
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
    return `<div class="panel empty-state"><strong>登录后查看考试成绩走势</strong><p class="muted-text" style="margin:0;">系统将自动记录你的历次在线考试得分、用时与及格率。</p></div>`;
  }
  if (!examTrend.length) {
    return `<div class="panel empty-state"><div class="empty-state-icon">${iconSvg("clock", 20)}</div><strong>暂无正式考试记录</strong><p class="muted-text" style="margin:0;">前往「在线考试」完成一场测验后，这里会生成成绩趋势曲线。</p></div>`;
  }
  const avg = Math.round((examTrend.reduce((s, e) => s + e.score, 0) / examTrend.length) * 10) / 10;
  const max = Math.max(...examTrend.map((e) => e.score));
  const passRate = Math.round((examTrend.filter((e) => e.passed).length / examTrend.length) * 100);
  const W = 580;
  const H = 180;
  const padL = 32;
  const padR = 20;
  const padT = 18;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxScale = Math.max(100, ...examTrend.map((e) => e.totalScore || 100));
  const xAt = (i) => (examTrend.length === 1 ? padL + plotW / 2 : padL + (i / (examTrend.length - 1)) * plotW);
  const yAt = (v) => padT + plotH - (Math.max(0, Math.min(maxScale, v)) / maxScale) * plotH;
  const pts = examTrend.map((e, i) => `${xAt(i).toFixed(1)},${yAt(e.score).toFixed(1)}`).join(" ");
  const passY = yAt(examTrend[examTrend.length - 1].passScore || 60);

  return `
    <div style="display:flex;flex-direction:column;gap:14px;">
      <section class="panel">
        <div class="row-gap" style="justify-content:space-between;margin-bottom:8px;">
          <div>
            <h3 style="margin:0;font-size:1rem;">历次考试成绩走势</h3>
            <span class="muted-text">共 ${examTrend.length} 场 · 平均 ${avg} 分 · 最高 ${max} 分 · 及格率 ${passRate}%</span>
          </div>
          <button type="button" id="stats-open-subs-modal" class="btn ghost tiny">打开详细成绩单</button>
        </div>
        <svg class="line-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          ${[0, 50, 100].map((v) => `<line x1="${padL}" y1="${yAt(v)}" x2="${W - padR}" y2="${yAt(v)}" stroke="var(--line)" /><text x="4" y="${yAt(v) + 3}" font-size="9" fill="var(--muted)">${v}</text>`).join("")}
          <line x1="${padL}" y1="${passY}" x2="${W - padR}" y2="${passY}" stroke="#d97706" stroke-dasharray="4 3" />
          <text x="${W - padR - 4}" y="${passY - 4}" text-anchor="end" font-size="9" fill="#d97706">及格线</text>
          ${examTrend.length > 1 ? `<polyline fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />` : ""}
          ${examTrend.map((e, i) => {
            const cx = xAt(i);
            const cy = yAt(e.score);
            return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="${e.passed ? "var(--accent)" : "var(--bad)"}" stroke="var(--surface)" stroke-width="2" /><text x="${cx.toFixed(1)}" y="${(cy - 8).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="var(--ink)">${e.score}</text><text x="${cx.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="9" fill="var(--muted)">#${i + 1}</text>`;
          }).join("")}
        </svg>
      </section>
      <section class="panel">
        <h3 style="margin:0 0 10px;font-size:1rem;">考试档案明细</h3>
        <div class="search-list">
          ${[...examTrend].reverse().map((e) => `
            <div class="hot-row">
              <div>
                <div class="row-gap" style="gap:6px;">
                  <strong>${escapeHtml(e.title)}</strong>
                  <span class="badge ${e.passed ? "ok" : "bad"}">${e.score} / ${e.totalScore} 分 (${e.passed ? "及格" : "不及格"})</span>
                  ${e.manualGraded ? "" : '<span class="badge warn">待人工核分</span>'}
                </div>
                <div class="muted-text" style="font-size:0.7813rem;margin-top:4px;font-variant-numeric:tabular-nums;">
                  答对 ${e.correctCount}/${e.totalCount} 题 (${e.accuracy}%) · 用时 ${formatDuration(e.usedSeconds)} · 切屏 ${e.tabSwitches} 次 · ${escapeHtml(String(e.submittedAt || "").slice(0, 16).replace("T", " "))}
                </div>
              </div>
            </div>
          `).join("")}
        </div>
      </section>
    </div>
  `;
};

export const renderClassOverviewTabHtml = (ov) => {
  if (!ov) return '<div class="panel"><p class="muted-text">仅管理员可查看全班学情统计。</p></div>';
  return `
    <div style="display:flex;flex-direction:column;gap:14px;">
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-head"><span class="muted-text">注册学员</span></div><div class="kpi-val">${ov.totalUsers} <span class="muted-text" style="font-size:0.8125rem;">人</span></div><div class="kpi-sub">近 7 天活跃 ${ov.activeUsers7d} 人 · 30 天 ${ov.activeUsers30d} 人</div></div>
        <div class="kpi-card"><div class="kpi-head"><span class="muted-text">近30天全班刷题</span></div><div class="kpi-val">${ov.totalAnswered30d} <span class="muted-text" style="font-size:0.8125rem;">题</span></div><div class="kpi-sub">累计有效投入 ${formatDuration(ov.totalStudySeconds30d)}</div></div>
      </div>
      <section class="panel">
        <h3 style="margin:0 0 10px;font-size:1rem;">近 14 天全班每日练习汇总</h3>
        <div class="search-list">
          ${[...ov.dailyClassTrend].reverse().map((d) => {
            const rate = d.answered ? Math.round((d.correct / d.answered) * 100) : 0;
            return `<div class="chapter-row"><div><strong>${escapeHtml(d.date)}</strong></div><div>活跃 ${d.activeUsers} 人</div><div style="font-variant-numeric:tabular-nums;">${d.answered} 题 (${rate}%)</div><div class="muted-text">${formatDuration(d.seconds)}</div></div>`;
          }).join("")}
        </div>
      </section>
      <section class="panel">
        <h3 style="margin:0 0 10px;font-size:1rem;">公开题库全班掌握概况</h3>
        <div class="mastery-list">
          ${ov.bankOverview.map((b) => `
            <div class="mastery-card">
              <div class="mastery-head">
                <div><strong>${escapeHtml(b.bankName)}</strong> <span class="tag-pill">${escapeHtml(b.subjectName)}</span> <span class="muted-text" style="font-size:0.7813rem;">共 ${b.totalQuestions} 题 · ${b.learners} 人参与 · 总学时 ${formatDuration(b.totalStudySeconds)}</span></div>
                <div style="font-variant-numeric:tabular-nums;font-size:0.8125rem;">平均覆盖 <strong>${b.avgCompletionRate}%</strong> · 平均正确率 <strong>${b.avgAccuracy}%</strong></div>
              </div>
              <div class="progress-track" style="margin-top:8px;"><div class="progress-fill ${fillColorClass(b.avgAccuracy)}" style="width:${b.avgCompletionRate}%;"></div></div>
            </div>
          `).join("")}
        </div>
      </section>
    </div>
  `;
};
