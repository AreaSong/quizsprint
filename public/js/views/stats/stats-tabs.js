import { escapeHtml, TYPE_LABELS } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { toSummaryPlainText } from "../manage/search-helpers.js";

const shortType = (t) => (TYPE_LABELS[t] || "其他").replace("选择题", "").replace("交互实验题", "实验题");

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

const renderMasteryModeSwitchHtml = (mode = "banks") => `
  <div class="stats-micro-tabs" role="tablist" aria-label="掌握分析维度">
    <button type="button" class="stats-micro-btn js-goto-stab ${mode === "banks" ? "is-active" : ""}" data-target="banks">按科目与章节</button>
    <button type="button" class="stats-micro-btn js-goto-stab ${mode === "types" ? "is-active" : ""}" data-target="types">按题型</button>
  </div>
`;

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
      <div class="row-gap" style="gap:12px;flex-wrap:wrap;">
        ${renderMasteryModeSwitchHtml("banks")}
        <div class="mastery-summary">
          <span>共 <strong>${filtered.length}</strong> 个题库</span>
          <span>已刷 <strong>${sumDone}/${sumTotal}</strong> 题 (${sumCov}%)</span>
          <span>待巩固错题 <strong style="color:${sumWrong ? "var(--bad)" : "inherit"};">${sumWrong}</strong></span>
          <span>已斩题 <strong>${sumMastered}</strong></span>
          ${sumSec > 0 ? `<span>累计投入 <strong>${formatDur(sumSec)}</strong></span>` : ""}
        </div>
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

const OBJECTIVE_TYPES = new Set(["0", "1", "2", "3", "5"]);

const renderTypeCleanRowHtml = (t) => {
  const isWeak = t.done > 0 && t.accuracy < 70;
  const barW = !t.done ? 0 : (t.accuracy > 0 ? t.accuracy : 6);
  const barCls = !t.done ? "" : (t.accuracy === 0 ? "bad" : fillColorClass(t.accuracy));
  const accColor = !t.done ? "var(--muted)" : (isWeak ? "var(--bad)" : (t.accuracy >= 80 ? "var(--ok)" : "var(--ink)"));
  return `
    <button type="button" class="type-clean-row ${t.done ? "" : "is-idle"} ${isWeak ? "is-weak" : ""} js-stat-type" data-type="${escapeHtml(t.type)}" title="点击开始「${escapeHtml(t.label)}」专项练习">
      <div class="type-clean-top">
        <span class="type-clean-name">${escapeHtml(t.label)}</span>
        <span class="type-clean-nums">
          <span class="muted-text">已做 ${t.done}/${t.total}${t.wrongCount ? ` · 错 ${t.wrongCount}` : ""}</span>
          <strong style="color:${accColor};min-width:36px;text-align:right;">${t.done ? `${t.accuracy}%` : "未刷"}</strong>
        </span>
      </div>
      <div class="progress-track is-thin"><div class="progress-fill ${barCls}" style="width:${barW}%;"></div></div>
    </button>
  `;
};

export const renderTypeMasteryHtml = (typeMastery = []) => {
  if (!typeMastery.length) {
    return `<div class="mastery-toolbar">${renderMasteryModeSwitchHtml("types")}</div><p class="muted-text" style="margin:12px 0 0;">暂无题型分布数据</p>`;
  }
  const practiced = typeMastery.filter((t) => t.done > 0);
  const weakest = practiced.length ? practiced.reduce((m, t) => (t.accuracy < m.accuracy ? t : m), practiced[0]) : null;
  const objective = typeMastery.filter((t) => OBJECTIVE_TYPES.has(String(t.type)));
  const subjective = typeMastery.filter((t) => !OBJECTIVE_TYPES.has(String(t.type)));
  return `
    <div class="mastery-toolbar">
      <div class="row-gap" style="gap:12px;flex-wrap:wrap;">
        ${renderMasteryModeSwitchHtml("types")}
        <div class="mastery-summary">
          <span>覆盖 <strong>${practiced.length}/${typeMastery.length}</strong> 种题型</span>
          ${weakest && weakest.accuracy < 80 ? `<span>当前薄弱 <strong style="color:var(--bad);">${escapeHtml(weakest.label)} (${weakest.accuracy}%)</strong></span>` : ""}
        </div>
      </div>
      <span class="muted-text" style="font-size:0.75rem;">点击任意题型直接发起专项练习</span>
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

export const renderHotWrongSectionHtml = (hotList, selectedBankId, isAdmin = false, isFirst = false, { hideHeader = false } = {}) => {
  const bankMap = new Map();
  hotList.forEach((it) => { if (!bankMap.has(it.bankId)) bankMap.set(it.bankId, it.bankName); });
  const visible = selectedBankId ? hotList.filter((i) => i.bankId === selectedBankId) : hotList;
  const body = !hotList.length
    ? renderEmptyStateHtml({ icon: "check", title: "暂无高频错题", desc: "同学们开始刷题后将自动汇总高错误率题目。" })
    : `<div class="stats-flat-list">
        ${visible.map((item, idx) => `
          <div class="hot-item">
            <span class="hot-rank ${idx < 3 ? "is-top" : ""}">${idx + 1}</span>
            <div class="hot-item-main">
              <div class="hot-item-title" title="${escapeHtml(toSummaryPlainText(item.title))}">${escapeHtml(toSummaryPlainText(item.title))}</div>
              <div class="hot-item-meta">
                <span>${escapeHtml(shortType(item.type))}</span>
                <span aria-hidden="true">·</span>
                <span>${escapeHtml(item.bankName)}</span>
              </div>
            </div>
            <div class="hot-item-right">
              <span class="hot-err-stat">错 ${item.wrongCount} 次 · ${item.wrongRate}%</span>
              <div class="hot-item-ops">
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-practice-hot" data-bank="${escapeHtml(item.bankId)}">练同库</button>
                ${isAdmin ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-del-hot" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">移除</button>` : ""}
              </div>
            </div>
          </div>
        `).join("")}
      </div>`;

  if (hideHeader) return body;

  return `
    <section class="stats-section ${isFirst ? "is-first" : ""}">
      <div class="stats-section-head">
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
          <h3 class="stats-section-title">全班高频易错题 Top ${hotList.length || 0}</h3>
          <span class="muted-text" style="font-size:0.75rem;">按答错频次排序</span>
        </div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <div id="stats-hot-org-filter"></div>
          ${hotList.length && bankMap.size > 1 ? `
            <select id="stats-hot-bank" class="learn-filter-select">
              <option value="">全部题库 (${hotList.length})</option>
              ${[...bankMap.entries()].map(([id, name]) => `<option value="${escapeHtml(id)}" ${id === selectedBankId ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}
            </select>
          ` : ""}
          ${isAdmin && hotList.length ? '<button type="button" id="stats-hot-clear" class="qs-btn qs-btn--danger-ghost qs-btn--sm">重置错题榜</button>' : ""}
          ${hotList.length ? `<button type="button" id="stats-hot-start" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("play", 13)}<span>专项攻克</span></button>` : ""}
        </div>
      </div>
      ${body}
    </section>
  `;
};

const formatExamPointTip = (e) => {
  if (!e) return "";
  const dt = (formatShanghaiDateTime(e.submittedAt) || String(e.submittedAt || "")).slice(0, 16).replace("T", " ");
  return `${e.title} · ${e.score}/${e.totalScore} 分 (${e.passed ? "及格" : "不及格"}) · 对 ${e.correctCount}/${e.totalCount} (${e.accuracy}%) · 用时 ${formatDur(e.usedSeconds)} · ${dt}`;
};

export const renderExamTrendTabHtml = (examTrend = [], user = null, { limit = "all", filter = "all", examTitle = "" } = {}) => {
  if (!user) {
    return renderEmptyStateHtml({ icon: "lock", title: "登录后查看考试成绩走势", desc: "系统将自动记录你的历次在线考试得分、用时与及格率。" });
  }
  if (!examTrend.length) {
    return renderEmptyStateHtml({ icon: "clock", title: "暂无正式考试记录", desc: "前往「在线考试」完成一场测验后，这里会生成成绩趋势曲线。" });
  }
  const distinctTitles = [...new Set(examTrend.map((e) => e.title).filter(Boolean))];
  const activeTitle = distinctTitles.includes(examTitle) ? examTitle : "";
  const scoped = activeTitle ? examTrend.filter((e) => e.title === activeTitle) : examTrend;
  const rateOf = (e) => (Number(e.totalScore || 100) > 0 ? Math.round((Number(e.score || 0) / Number(e.totalScore || 100)) * 100) : 0);
  const passCount = scoped.filter((e) => e.passed).length;
  const pendingCount = scoped.filter((e) => !e.manualGraded).length;
  const avg = Math.round((scoped.reduce((s, e) => s + e.score, 0) / scoped.length) * 10) / 10;
  const avgPct = Math.round(scoped.reduce((s, e) => s + rateOf(e), 0) / scoped.length);
  const max = Math.max(...scoped.map((e) => e.score));
  const min = Math.min(...scoped.map((e) => e.score));
  const passRate = Math.round((passCount / scoped.length) * 100);
  const avgSec = Math.round(scoped.reduce((s, e) => s + Number(e.usedSeconds || 0), 0) / scoped.length);

  const slice = limit === "10" && scoped.length > 10 ? scoped.slice(-10) : scoped;
  const offset = scoped.length - slice.length;
  const W = 1280;
  const H = 122;
  const padL = 34;
  const padR = 14;
  const padT = 16;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xAt = (i) => (slice.length === 1 ? padL + plotW / 2 : padL + (i / (slice.length - 1)) * plotW);
  const yAt = (pct) => padT + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;
  const pts = slice.map((e, i) => `${xAt(i).toFixed(1)},${yAt(rateOf(e)).toFixed(1)}`).join(" ");
  const areaPts = slice.length > 1
    ? `${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${pts} ${xAt(slice.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)}`
    : "";
  const lastExam = slice[slice.length - 1];
  const passPct = Number(lastExam.totalScore || 100) > 0 ? Math.round((Number(lastExam.passScore || 60) / Number(lastExam.totalScore || 100)) * 100) : 60;
  const passY = yAt(passPct);
  const maxIdx = slice.reduce((best, e, i) => (rateOf(e) > rateOf(slice[best]) ? i : best), 0);
  const showAllLabels = slice.length <= 8;

  const filteredRows = [...scoped].reverse().filter((e) => {
    if (filter === "passed") return e.passed;
    if (filter === "failed") return !e.passed;
    if (filter === "pending") return !e.manualGraded;
    return true;
  });
  const filterItems = [
    ["all", `全部 (${scoped.length})`],
    ["passed", `及格 (${passCount})`],
    ["failed", `不及格 (${scoped.length - passCount})`],
    ...(pendingCount ? [["pending", `待核分 (${pendingCount})`]] : [])
  ];

  return `
    <div class="stats-overview-layout">
      <div class="exam-top-grid">
        <div class="exam-kpi-2x2">
          <div class="exam-kpi-item">
            <span class="stats-kpi-lbl">参考场次</span>
            <div class="exam-kpi-val">${scoped.length}<small>场</small></div>
            <div class="stats-kpi-sub">及格 ${passCount} · 不及格 ${scoped.length - passCount}</div>
          </div>
          <div class="exam-kpi-item">
            <span class="stats-kpi-lbl">平均得分</span>
            <div class="exam-kpi-val is-accent">${avg}<small>分</small></div>
            <div class="stats-kpi-sub">得分率 ${avgPct}%</div>
          </div>
          <div class="exam-kpi-item">
            <span class="stats-kpi-lbl">最高得分</span>
            <div class="exam-kpi-val is-ok">${max}<small>分</small></div>
            <div class="stats-kpi-sub">最低 ${min} 分</div>
          </div>
          <div class="exam-kpi-item">
            <span class="stats-kpi-lbl">综合及格率</span>
            <div class="exam-kpi-val" style="color:${passRate >= 60 ? "var(--ok)" : "var(--bad)"};">${passRate}%</div>
            <div class="stats-kpi-sub">均时 ${formatDur(avgSec)}</div>
          </div>
        </div>

        <section class="exam-chart-pane">
          <div class="stats-block-head" style="margin-bottom:4px;">
            <div id="exam-chart-detail" class="chart-tip-row" style="margin-bottom:0;flex:1;min-width:0;">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(formatExamPointTip(lastExam))}</span>
            </div>
            ${scoped.length > 10 ? `
              <div class="stats-micro-tabs" role="tablist" aria-label="考试场次范围">
                <button type="button" class="stats-micro-btn js-exam-limit ${limit === "10" ? "is-active" : ""}" data-elimit="10">近 10 场</button>
                <button type="button" class="stats-micro-btn js-exam-limit ${limit !== "10" ? "is-active" : ""}" data-elimit="all">全部 ${scoped.length} 场</button>
              </div>
            ` : ""}
          </div>
          <svg class="line-chart-svg" viewBox="0 0 ${W} ${H}" aria-label="历次考试得分率走势">
            <defs>
              <linearGradient id="qs-exam-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.18" />
                <stop offset="100%" stop-color="var(--accent)" stop-opacity="0" />
              </linearGradient>
            </defs>
            ${[0, 50, 100].map((v) => `<line x1="${padL}" y1="${yAt(v)}" x2="${W - padR}" y2="${yAt(v)}" stroke="var(--line)" stroke-dasharray="3 3" /><text x="0" y="${yAt(v) + 3}" font-size="10.5" fill="var(--muted)">${v}%</text>`).join("")}
            <line x1="${padL}" y1="${passY}" x2="${W - padR}" y2="${passY}" stroke="var(--warn)" stroke-dasharray="4 3" />
            <text x="${W - padR}" y="${passY - 4}" text-anchor="end" font-size="10" fill="var(--warn)">及格线 ${passPct}%</text>
            ${areaPts ? `<polygon fill="url(#qs-exam-area)" points="${areaPts}" />` : ""}
            ${slice.length > 1 ? `<polyline fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />` : ""}
            ${slice.map((e, i) => {
              const cx = xAt(i);
              const cy = yAt(rateOf(e));
              const isLast = i === slice.length - 1;
              const showLbl = showAllLabels || isLast || i === maxIdx;
              const tip = formatExamPointTip(e);
              return `
                <g class="exam-dot-g js-exam-dot ${isLast ? "is-active" : ""}" data-sid="${escapeHtml(e.submissionId)}" data-tip="${escapeHtml(tip)}">
                  <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="transparent" />
                  <circle class="exam-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isLast ? 4.4 : 3.2}" fill="${e.passed ? "var(--accent)" : "var(--bad)"}" stroke="var(--surface)" stroke-width="1.6"><title>${escapeHtml(tip)}</title></circle>
                  ${showLbl ? `<text x="${cx.toFixed(1)}" y="${Math.max(10, cy - 7).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="var(--ink)">${e.score}/${e.totalScore}</text>` : ""}
                  <text x="${cx.toFixed(1)}" y="${H - 3}" text-anchor="middle" font-size="10" fill="var(--muted)">#${offset + i + 1}</text>
                </g>
              `;
            }).join("")}
          </svg>
        </section>
      </div>

      <section class="stats-section">
        <div class="stats-section-head">
          <div class="row-gap" style="gap:10px;flex-wrap:wrap;">
            <h3 class="stats-section-title">考试档案明细</h3>
            ${distinctTitles.length > 1 ? `
              <select id="stats-exam-title" class="learn-filter-select" aria-label="按试卷筛选">
                <option value="">全部试卷 (${distinctTitles.length})</option>
                ${distinctTitles.map((t) => `<option value="${escapeHtml(t)}" ${t === activeTitle ? "selected" : ""}>${escapeHtml(t)}</option>`).join("")}
              </select>
            ` : ""}
          </div>
          <div class="stats-micro-tabs" role="tablist" aria-label="考试状态筛选">
            ${filterItems.map(([k, lbl]) => `<button type="button" class="stats-micro-btn js-exam-filter ${filter === k ? "is-active" : ""}" data-efilter="${k}">${lbl}</button>`).join("")}
          </div>
        </div>
        ${filteredRows.length ? `
          <div class="qs-table-wrap">
            <table class="data-table exam-table mobile-card-table">
              <thead>
                <tr>
                  <th>考试名称</th>
                  <th style="width:120px;">成绩</th>
                  <th style="width:140px;">答对 / 正确率</th>
                  <th style="width:92px;">用时</th>
                  <th style="width:74px;">切屏</th>
                  <th style="width:148px;">交卷时间</th>
                  <th style="width:68px;text-align:right;">答卷</th>
                </tr>
              </thead>
              <tbody>
                ${filteredRows.map((e) => `
                  <tr class="exam-row js-stat-exam-detail" data-sid="${escapeHtml(e.submissionId)}" title="点击查看答卷明细">
                    <td data-label="考试名称">
                      <strong>${escapeHtml(e.title)}</strong>
                      ${e.manualGraded ? "" : '<span class="muted-text" style="font-size:0.72rem;margin-left:6px;">· 待核分</span>'}
                    </td>
                    <td data-label="成绩"><strong style="color:${e.passed ? "var(--ok)" : "var(--bad)"};">${e.score} / ${e.totalScore} 分</strong></td>
                    <td data-label="答对 / 正确率">${e.correctCount}/${e.totalCount} 题 <span class="muted-text">· ${e.accuracy}%</span></td>
                    <td data-label="用时">${formatDur(e.usedSeconds)}</td>
                    <td data-label="切屏" class="${e.tabSwitches > 0 ? "" : "muted-text"}">${e.tabSwitches} 次</td>
                    <td data-label="交卷时间" class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(e.submittedAt).slice(0, 16) || String(e.submittedAt || "").slice(0, 16).replace("T", " "))}</td>
                    <td data-label="答卷" style="text-align:right;"><span class="stats-link-btn">查看 →</span></td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        ` : '<div class="muted-text" style="font-size:0.8125rem;padding:12px 0;">当前筛选条件下暂无考试记录。</div>'}
      </section>
    </div>
  `;
};
