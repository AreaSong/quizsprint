import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";

const fillColorClass = (pct) => (pct >= 80 ? "ok" : (pct >= 60 ? "" : (pct > 0 ? "bad" : "")));

const formatDur = (sec) => {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (s < 60) return `${s} 秒`;
  const mins = Math.round(s / 60);
  if (mins < 60) return `${mins} 分钟`;
  return `${Math.round((s / 3600) * 10) / 10} 小时`;
};

const sortBanks = (list, sortBy) => [...list].sort((a, b) => {
  if (sortBy === "recent") return String(b.lastStudiedAt || "").localeCompare(String(a.lastStudiedAt || "")) || b.studySeconds - a.studySeconds;
  if (sortBy === "progress") return b.coverage - a.coverage || b.done - a.done;
  const aScore = a.done > 0 ? a.accuracy : 101;
  const bScore = b.done > 0 ? b.accuracy : 101;
  return aScore - bScore || b.wrongCount - a.wrongCount || b.done - a.done;
});

export const renderBankMasteryTabHtml = (bankMastery = [], expandedBankIds = new Set(), { sortBy = "weak", subjectFilter = "" } = {}) => {
  if (!bankMastery.length) {
    return renderEmptyStateHtml({
      icon: "book",
      title: "暂无题库掌握数据",
      desc: "登录后开始刷题，这里会自动汇总每门科目与章节的掌握情况。"
    });
  }
  const subjects = [...new Set(bankMastery.map((b) => b.subjectName).filter(Boolean))];
  const filtered = subjectFilter ? bankMastery.filter((b) => b.subjectName === subjectFilter) : bankMastery;
  const sorted = sortBanks(filtered, sortBy);
  const sumTotal = filtered.reduce((s, b) => s + Number(b.total || 0), 0);
  const sumDone = filtered.reduce((s, b) => s + Number(b.done || 0), 0);
  const sumWrong = filtered.reduce((s, b) => s + Number(b.wrongCount || 0), 0);
  const sumMastered = filtered.reduce((s, b) => s + Number(b.masteredCount || 0), 0);
  const sumSec = filtered.reduce((s, b) => s + Number(b.studySeconds || 0), 0);
  const sumCov = sumTotal ? Math.round((sumDone / sumTotal) * 100) : 0;
  const sorts = [["weak", "薄弱优先"], ["recent", "最近学习"], ["progress", "进度优先"]];

  return `
    <div class="mastery-toolbar">
      <div class="mastery-summary">
        <span>共 <strong>${filtered.length}</strong> 个题库</span>
        <span>已刷 <strong>${sumDone}/${sumTotal}</strong> 题 (${sumCov}%)</span>
        <span>待巩固错题 <strong style="color:${sumWrong ? "var(--bad)" : "inherit"};">${sumWrong}</strong></span>
        <span>已斩题 <strong>${sumMastered}</strong></span>
        ${sumSec > 0 ? `<span>累计投入 <strong>${formatDur(sumSec)}</strong></span>` : ""}
      </div>
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        ${subjects.length > 1 ? `
          <select id="stats-bank-subject" class="learn-filter-select" aria-label="按科目筛选">
            <option value="">全部科目 (${subjects.length})</option>
            ${subjects.map((sub) => `<option value="${escapeHtml(sub)}" ${sub === subjectFilter ? "selected" : ""}>${escapeHtml(sub)}</option>`).join("")}
          </select>
        ` : ""}
        <div class="stats-micro-tabs" role="tablist" aria-label="题库排序">
          ${sorts.map(([k, lbl]) => `<button type="button" class="stats-micro-btn js-bank-sort ${sortBy === k ? "is-active" : ""}" data-bsort="${k}">${lbl}</button>`).join("")}
        </div>
      </div>
    </div>
    <div class="mastery-list">
      ${sorted.map((b) => {
        const isOpen = expandedBankIds.has(b.bankId);
        const cls = fillColorClass(b.accuracy);
        const weak = b.weakestChapter;
        return `
          <div class="mastery-card">
            <div class="mastery-head">
              <button type="button" class="mastery-info js-toggle-chapters" data-bank="${escapeHtml(b.bankId)}" aria-expanded="${isOpen ? "true" : "false"}">
                <span class="mastery-chevron ${isOpen ? "is-open" : ""}">${iconSvg("chevronRight", 14)}</span>
                <div class="mastery-info-text">
                  <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                    <strong style="font-size:0.9375rem;color:var(--ink);">${escapeHtml(b.bankName)}</strong>
                    <span class="qs-tag">${escapeHtml(b.subjectName)}</span>
                    ${b.studySeconds > 0 ? `<span class="qs-tag">投入 ${formatDur(b.studySeconds)}</span>` : ""}
                    ${weak && weak.accuracy !== null && weak.accuracy < 75 ? `<span class="qs-tag qs-tag--bad">薄弱：${escapeHtml(weak.chapter)} (${weak.accuracy}%)</span>` : ""}
                  </div>
                  <div class="muted-text" style="font-size:0.75rem;margin-top:3px;font-variant-numeric:tabular-nums;">
                    ${b.chapters.length} 个章节 · 斩题 ${b.masteredCount} · 错题 ${b.wrongCount} · 笔记 ${b.notesCount}
                  </div>
                </div>
              </button>
              <div class="mastery-meter">
                <div class="stats-mini-meta">
                  <span class="muted-text">已刷 ${b.done}/${b.total} (${b.coverage}%)</span>
                  <strong style="color:${b.done && b.accuracy < 60 ? "var(--bad)" : (b.done && b.accuracy >= 80 ? "var(--ok)" : "var(--ink)")};">${b.done ? `正确率 ${b.accuracy}%` : "未开始"}</strong>
                </div>
                <div class="progress-track is-thin"><div class="progress-fill ${cls}" style="width:${b.coverage}%;"></div></div>
              </div>
              <div class="mastery-actions">
                ${b.wrongCount > 0 ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-stat-practice" data-bank="${escapeHtml(b.bankId)}" data-mode="wrong">刷错题 (${b.wrongCount})</button>` : ""}
                <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-stat-practice" data-bank="${escapeHtml(b.bankId)}" data-mode="order">继续刷题</button>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm mastery-toggle-btn js-toggle-chapters" data-bank="${escapeHtml(b.bankId)}">${isOpen ? "收起章节" : "展开章节"}</button>
                <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-stat-reset-bank" data-bank="${escapeHtml(b.bankId)}" data-name="${escapeHtml(b.bankName)}">重置</button>
              </div>
            </div>
            ${isOpen ? `
              <div class="chapter-grid">
                ${[...b.chapters].sort((x, y) => (x.accuracy ?? 999) - (y.accuracy ?? 999)).map((c) => {
                  const isWeak = c.accuracy !== null && c.accuracy < 70;
                  const pct = c.total ? Math.round((c.done / c.total) * 100) : 0;
                  const accColor = c.accuracy === null ? "var(--muted)" : (isWeak ? "var(--bad)" : (c.accuracy >= 80 ? "var(--ok)" : "var(--ink)"));
                  return `
                    <div class="chapter-card ${isWeak ? "is-weak" : ""}">
                      <div class="chapter-card-top">
                        <strong class="stats-bank-name" title="${escapeHtml(c.chapter)}">${escapeHtml(c.chapter)}</strong>
                        <span style="flex:none;font-variant-numeric:tabular-nums;font-weight:700;font-size:0.7813rem;color:${accColor};">${c.accuracy === null ? "未作答" : `${c.accuracy}%`}</span>
                      </div>
                      <div class="progress-track is-thin"><div class="progress-fill ${fillColorClass(c.accuracy ?? 0)}" style="width:${pct}%;"></div></div>
                      <div class="chapter-card-foot">
                        <span class="muted-text" style="font-size:0.75rem;font-variant-numeric:tabular-nums;">已刷 ${c.done}/${c.total} 题${c.wrongCount ? ` · 错 ${c.wrongCount}` : ""}</span>
                        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-stat-chapter" data-bank="${escapeHtml(b.bankId)}" data-chapter="${escapeHtml(c.chapter)}">练这章</button>
                      </div>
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
                  答对 ${e.correctCount}/${e.totalCount} 题 (${e.accuracy}%) · 用时 ${formatDur(e.usedSeconds)} · 切屏 ${e.tabSwitches} 次 · ${escapeHtml(formatShanghaiDateTime(e.submittedAt).slice(0, 16) || String(e.submittedAt || "").slice(0, 16).replace("T", " "))}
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
