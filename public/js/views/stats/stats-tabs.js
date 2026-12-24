import { escapeHtml, TYPE_LABELS } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { formatExamShortCode } from "../exams/exam-my-submissions.js";
import { toSummaryPlainText } from "../manage/search-helpers.js";

const shortType = (t) => (TYPE_LABELS[t] || "其他").replace("选择题", "").replace("交互实验题", "实验题");

const fillColorClass = (pct, hasData = true) => (!hasData ? "" : (pct >= 80 ? "ok" : (pct >= 60 ? "" : "bad")));

const formatDur = (sec) => {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (s < 60) return `${s} 秒`;
  const mins = Math.round(s / 60);
  if (mins < 60) return `${mins} 分钟`;
  return `${Math.round((s / 3600) * 10) / 10} 小时`;
};

const SORT_DEFAULT_DIR = { accuracy: "asc", wrong: "desc", progress: "desc", recent: "desc" };

const sortBanks = (list, sortBy, sortDir = "") => {
  const key = SORT_DEFAULT_DIR[sortBy] ? sortBy : "accuracy";
  const dir = sortDir === "asc" || sortDir === "desc" ? sortDir : SORT_DEFAULT_DIR[key];
  const mul = dir === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    if (key === "recent") {
      const cmp = String(a.lastStudiedAt || "").localeCompare(String(b.lastStudiedAt || ""));
      return (cmp || (a.studySeconds - b.studySeconds)) * mul;
    }
    if (key === "progress") return ((a.coverage - b.coverage) || (a.done - b.done)) * mul;
    if (key === "wrong") return ((a.wrongCount - b.wrongCount) || (a.done - b.done)) * mul;
    const aScore = a.done > 0 ? a.accuracy : 101;
    const bScore = b.done > 0 ? b.accuracy : 101;
    return ((aScore - bScore) || (b.wrongCount - a.wrongCount) || (b.done - a.done)) * mul;
  });
};

const bankTierOf = (b) => (!b.done ? "idle" : (b.accuracy < 60 ? "weak" : (b.accuracy < 80 ? "mid" : "ok")));

const renderMasteryDiagHtml = (bankMastery, tierFilter) => {
  const counts = { all: bankMastery.length, weak: 0, mid: 0, ok: 0 };
  let totalDone = 0, totalQ = 0, totalRight = 0, totalMastered = 0, totalWrong = 0, totalSec = 0;
  const weakChapters = [];
  bankMastery.forEach((b) => {
    const t = bankTierOf(b);
    if (counts[t] !== undefined) counts[t] += 1;
    totalDone += Number(b.done || 0);
    totalQ += Number(b.total || 0);
    totalRight += Math.round((Number(b.done || 0) * Number(b.accuracy || 0)) / 100);
    totalMastered += Number(b.masteredCount || 0);
    totalWrong += Number(b.wrongCount || 0);
    totalSec += Number(b.studySeconds || 0);
    (b.chapters || []).forEach((c) => {
      if (c.done > 0 && c.accuracy !== null && c.accuracy < 80) weakChapters.push({ bankId: b.bankId, bankName: b.bankName, ...c });
    });
  });
  weakChapters.sort((a, b) => a.accuracy - b.accuracy || b.wrongCount - a.wrongCount || b.done - a.done);
  const topWeak = [];
  const seenBanks = new Set();
  for (const c of weakChapters) { if (topWeak.length < 3 && !seenBanks.has(c.bankId)) { seenBanks.add(c.bankId); topWeak.push(c); } }
  for (const c of weakChapters) { if (topWeak.length < 3 && !topWeak.includes(c)) topWeak.push(c); }
  const avgAcc = totalDone ? Math.round((totalRight / totalDone) * 100) : null;
  const covPct = totalQ ? Math.round((totalDone / totalQ) * 100) : 0;
  const avgClr = avgAcc === null ? "var(--muted)" : (avgAcc < 60 ? "var(--bad)" : (avgAcc >= 80 ? "var(--ok)" : "var(--ink)"));
  const denom = Math.max(1, counts.weak + counts.mid + counts.ok);
  const tiers = [["all", "全部", counts.all, ""], ["weak", "薄弱 <60%", counts.weak, "is-bad"], ["mid", "巩固 60-79%", counts.mid, "is-warn"], ["ok", "熟练 ≥80%", counts.ok, "is-ok"]];

  return `
    <div class="mastery-diag-grid">
      <div class="stats-bento-card mastery-diag-card">
        <div class="stats-block-head" style="margin-bottom:0;">
          <span class="stats-block-title">掌握分布</span>
          <span class="muted-text" style="font-size:0.74rem;font-variant-numeric:tabular-nums;">已刷覆盖 ${covPct}% (${totalDone}/${totalQ})</span>
        </div>
        <div class="mastery-dist-hero">
          <div class="mastery-dist-score" style="color:${avgClr};">${avgAcc === null ? "—" : `${avgAcc}%`}<small>平均掌握率</small></div>
          <div class="mastery-dist-right">
            <div class="mastery-dist-bar" aria-label="题库掌握度分布">
              ${counts.weak ? `<span class="mastery-dist-seg is-bad" style="width:${(counts.weak / denom) * 100}%;" title="薄弱 ${counts.weak} 套"></span>` : ""}
              ${counts.mid ? `<span class="mastery-dist-seg is-warn" style="width:${(counts.mid / denom) * 100}%;" title="巩固中 ${counts.mid} 套"></span>` : ""}
              ${counts.ok ? `<span class="mastery-dist-seg is-ok" style="width:${(counts.ok / denom) * 100}%;" title="熟练 ${counts.ok} 套"></span>` : ""}
            </div>
            <div class="mastery-dist-meta">已斩 ${totalMastered} 题 · 待攻克错题 ${totalWrong}${totalSec > 0 ? ` · 投入 ${formatDur(totalSec)}` : ""}</div>
          </div>
        </div>
        <div class="mastery-tier-pills">
          ${tiers.map(([k, lbl, cnt, tone]) => `<button type="button" class="mastery-tier-pill ${tone} ${tierFilter === k ? "is-active" : ""} js-bank-tier" data-btier="${k}">${tone ? `<i class="mastery-tier-dot ${tone}"></i>` : ""}<span>${lbl}</span><strong>${cnt}</strong></button>`).join("")}
        </div>
      </div>
      <div class="stats-bento-card mastery-diag-card">
        <div class="stats-block-head" style="margin-bottom:4px;">
          <span class="stats-block-title">优先补弱章节</span>
          <span class="muted-text" style="font-size:0.72rem;">${weakChapters.length ? `共 ${weakChapters.length} 个薄弱章节 (<80%)` : "已练章节均达 80%+"}</span>
        </div>
        ${topWeak.length ? `<div class="mastery-weak-list">${topWeak.map((c) => `
          <div class="mastery-weak-row">
            <span class="mastery-weak-name" title="${escapeHtml(`${c.bankName} · ${c.chapter}`)}"><strong>${escapeHtml(c.chapter)}</strong><span class="muted-text"> · ${escapeHtml(c.bankName)}</span></span>
            <span class="mastery-weak-stat">${c.wrongCount ? `错 ${c.wrongCount} · ` : ""}<strong style="color:${c.accuracy < 60 ? "var(--bad)" : "var(--warn)"};">${c.accuracy}%</strong></span>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-stat-chapter" data-bank="${escapeHtml(c.bankId)}" data-chapter="${escapeHtml(c.chapter)}">补弱</button>
          </div>`).join("")}</div>`
        : `<div class="muted-text" style="font-size:0.78rem;padding:8px 0;">已作答章节整体掌握稳健，可继续推进未刷章节或切换「按题型」排查短板。</div>`}
      </div>
    </div>
  `;
};

export const renderBankMasteryTabHtml = (bankMastery = [], expandedBankIds = new Set(), { sortBy = "accuracy", sortDir = "asc", subjectFilter = "", tierFilter = "all" } = {}) => {
  if (!bankMastery.length) {
    return renderEmptyStateHtml({
      icon: "book",
      title: "暂无已练题库掌握数据",
      desc: "开始刷题后，这里会自动按科目与章节汇总你的掌握度与薄弱点。"
    });
  }
  const subjects = [...new Set(bankMastery.map((b) => b.subjectName).filter(Boolean))];
  const filtered = bankMastery.filter((b) => {
    if (subjectFilter && b.subjectName !== subjectFilter) return false;
    if (tierFilter !== "all" && bankTierOf(b) !== tierFilter) return false;
    return true;
  });
  const activeKey = SORT_DEFAULT_DIR[sortBy] ? sortBy : "accuracy";
  const activeDir = sortDir === "asc" || sortDir === "desc" ? sortDir : SORT_DEFAULT_DIR[activeKey];
  const sorted = sortBanks(filtered, activeKey, activeDir);
  const sorts = [["accuracy", "正确率"], ["wrong", "错题数"], ["progress", "进度"], ["recent", "最近学习"]];

  return `
    ${renderMasteryDiagHtml(bankMastery, tierFilter)}
    <div class="mastery-toolbar">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        ${subjects.length > 1 ? `
          <select id="stats-bank-subject" class="learn-filter-select" aria-label="按科目筛选">
            <option value="">全部科目</option>
            ${subjects.map((sub) => `<option value="${escapeHtml(sub)}" ${sub === subjectFilter ? "selected" : ""}>${escapeHtml(sub)}</option>`).join("")}
          </select>
        ` : ""}
        ${sorted.length !== bankMastery.length ? `<span class="muted-text" style="font-size:0.76rem;font-variant-numeric:tabular-nums;">已筛选 ${sorted.length}/${bankMastery.length} 套</span>` : ""}
      </div>
      <div class="stats-micro-tabs" role="tablist" aria-label="题库排序">
        ${sorts.map(([k, lbl]) => {
          const isOn = activeKey === k;
          const arr = isOn ? (activeDir === "asc" ? " ↑" : " ↓") : "";
          return `<button type="button" class="stats-micro-btn js-bank-sort ${isOn ? "is-active" : ""}" data-bsort="${k}" title="${isOn ? "再次点击切换升序/降序" : `按${lbl}排序`}">${lbl}${arr}</button>`;
        }).join("")}
      </div>
    </div>
    ${!sorted.length ? `<div class="muted-text" style="text-align:center;padding:28px 0;font-size:0.84rem;">当前筛选条件下暂无题库，可点击上方「全部」查看。</div>` : `
    <div class="mastery-list">
      ${sorted.map((b) => {
        const isOpen = expandedBankIds.has(b.bankId);
        const cls = fillColorClass(b.accuracy, b.done > 0);
        const accW = !b.done ? 0 : (b.accuracy > 0 ? b.accuracy : 4);
        const accColor = !b.done ? "var(--muted)" : (b.accuracy < 60 ? "var(--bad)" : (b.accuracy >= 80 ? "var(--ok)" : "var(--ink)"));
        const weak = [...(b.chapters || [])].filter((c) => c.done > 0 && c.accuracy !== null && c.accuracy < 75).sort((x, y) => x.accuracy - y.accuracy || y.wrongCount - x.wrongCount || y.done - x.done)[0] || null;
        return `
          <div class="mastery-card">
            <div class="mastery-head">
              <button type="button" class="mastery-info js-toggle-chapters" data-bank="${escapeHtml(b.bankId)}" aria-expanded="${isOpen ? "true" : "false"}">
                <span class="mastery-chevron ${isOpen ? "is-open" : ""}">${iconSvg("chevronRight", 14)}</span>
                <div class="mastery-info-text">
                  <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                    <strong style="font-size:0.9rem;color:var(--ink);">${escapeHtml(b.bankName)}</strong>
                    <span class="qs-tag">${escapeHtml(b.subjectName)}</span>
                    ${b.studySeconds > 0 ? `<span class="qs-tag">投入 ${formatDur(b.studySeconds)}</span>` : ""}
                    ${weak && weak.accuracy !== null && weak.accuracy < 75 ? `<span class="qs-tag qs-tag--bad">薄弱：${escapeHtml(weak.chapter)} (${weak.accuracy}%)</span>` : ""}
                  </div>
                  <div class="muted-text" style="font-size:0.74rem;margin-top:3px;font-variant-numeric:tabular-nums;">
                    ${b.chapters.length} 章 · 已刷 ${b.done}/${b.total} (${b.coverage}%) · 斩题 ${b.masteredCount} · 错题 ${b.wrongCount}${b.notesCount ? ` · 笔记 ${b.notesCount}` : ""}
                  </div>
                </div>
              </button>
              <div class="mastery-meter">
                <div class="mastery-acc-row">
                  <span class="muted-text" style="font-size:0.72rem;">掌握正确率</span>
                  <strong class="mastery-acc-val" style="color:${accColor};">${b.done ? `${b.accuracy}%` : "未作答"}</strong>
                </div>
                <div class="progress-track is-thin"><div class="progress-fill ${cls}" style="width:${accW}%;"></div></div>
              </div>
              <div class="mastery-actions">
                ${b.wrongCount > 0
                  ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-stat-practice" data-bank="${escapeHtml(b.bankId)}" data-mode="wrong">刷错题 (${b.wrongCount})</button>`
                  : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-stat-practice" data-bank="${escapeHtml(b.bankId)}" data-mode="order">去练习</button>`}
              </div>
            </div>
            ${isOpen ? `
              <div class="chapter-list">
                ${[...b.chapters].sort((x, y) => String(x.chapter || "").localeCompare(String(y.chapter || ""), "zh-Hans-CN", { numeric: true })).map((c) => {
                  const isWeak = c.accuracy !== null && c.accuracy < 70;
                  const isOk = c.accuracy !== null && c.accuracy >= 80;
                  const cAccW = c.accuracy === null ? 0 : (c.accuracy > 0 ? c.accuracy : 5);
                  const accClr = c.accuracy === null ? "var(--muted)" : (isWeak ? "var(--bad)" : (isOk ? "var(--ok)" : "var(--ink)"));
                  return `
                    <div class="chapter-row ${isWeak ? "is-weak" : ""}">
                      <span class="chapter-dot ${isWeak ? "is-bad" : (isOk ? "is-ok" : "")}"></span>
                      <span class="chapter-name" title="${escapeHtml(c.chapter)}">${escapeHtml(c.chapter)}</span>
                      <span class="chapter-meta">已刷 ${c.done}/${c.total}${c.wrongCount ? ` · 错 ${c.wrongCount}` : ""}</span>
                      <div class="chapter-bar progress-track is-thin"><div class="progress-fill ${fillColorClass(c.accuracy ?? 0, c.accuracy !== null)}" style="width:${cAccW}%;"></div></div>
                      <strong class="chapter-acc" style="color:${accClr};">${c.accuracy === null ? "未作答" : `${c.accuracy}%`}</strong>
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
    `}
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

export const renderExamTrendTabHtml = (examTrend = [], user = null, { limit = "all", filter = "all", examTitle = "", sortBy = "time", sortDir = "desc" } = {}) => {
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
  const H = 126;
  const padL = 54;
  const padR = 36;
  const padT = 18;
  const padB = 22;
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

  const filteredRows = scoped.filter((e) => {
    if (filter === "passed") return e.passed;
    if (filter === "failed") return !e.passed;
    if (filter === "pending") return !e.manualGraded;
    return true;
  }).sort((a, b) => {
    const mul = sortDir === "asc" ? 1 : -1;
    if (sortBy === "score") return (a.score - b.score || a.accuracy - b.accuracy) * mul;
    if (sortBy === "used") return (a.usedSeconds - b.usedSeconds) * mul;
    return String(a.submittedAt || "").localeCompare(String(b.submittedAt || "")) * mul;
  });
  const thSort = (key, lbl) => {
    const on = sortBy === key;
    const arr = on ? (sortDir === "asc" ? "↑" : "↓") : "↕";
    return `<button type="button" class="rk-th-btn js-exam-sort ${on ? "is-active" : ""}" data-esort="${key}" title="点击按${lbl}排序">${lbl}<span class="rk-sort-arr ${on ? "" : "is-idle"}">${arr}</span></button>`;
  };
  const filterItems = [
    ["all", `全部 (${scoped.length})`],
    ["passed", `及格 (${passCount})`],
    ["failed", `不及格 (${scoped.length - passCount})`],
    ...(pendingCount ? [["pending", `待阅卷 (${pendingCount})`]] : [])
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

        <section class="stats-bento-card exam-chart-pane">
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
            <text x="${W - padR}" y="${passY + 12}" text-anchor="end" font-size="10" fill="var(--warn)">及格线 ${passPct}%</text>
            ${areaPts ? `<polygon fill="url(#qs-exam-area)" points="${areaPts}" />` : ""}
            ${slice.length > 1 ? `<polyline fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />` : ""}
            ${slice.map((e, i) => {
              const cx = xAt(i);
              const cy = yAt(rateOf(e));
              const isLast = i === slice.length - 1;
              const showLbl = showAllLabels || isLast || i === maxIdx;
              const tip = formatExamPointTip(e);
              const dateLbl = (formatShanghaiDateTime(e.submittedAt) || String(e.submittedAt || "")).slice(5, 10) || `#${offset + i + 1}`;
              return `
                <g class="exam-dot-g js-exam-dot ${isLast ? "is-active" : ""}" data-sid="${escapeHtml(e.submissionId)}" data-hidden="${e.reviewPolicy === "score_only" ? "1" : ""}" data-tip="${escapeHtml(tip)}">
                  <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="transparent" />
                  <circle class="exam-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isLast ? 4.4 : 3.2}" fill="${e.passed ? "var(--accent)" : "var(--bad)"}" stroke="var(--surface)" stroke-width="1.6" aria-label="${escapeHtml(tip)}" />
                  ${showLbl ? `<text x="${cx.toFixed(1)}" y="${Math.max(11, cy - 8).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="var(--ink)">${e.score}/${e.totalScore}</text>` : ""}
                  <text x="${cx.toFixed(1)}" y="${H - 3}" text-anchor="middle" font-size="10" fill="var(--muted)">${escapeHtml(dateLbl)}</text>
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
                  <th style="width:120px;">${thSort("score", "成绩")}</th>
                  <th style="width:140px;">答对 / 正确率</th>
                  <th style="width:92px;">${thSort("used", "用时")}</th>
                  <th style="width:74px;">切屏</th>
                  <th style="width:148px;">${thSort("time", "交卷时间")}</th>
                  <th style="width:98px;text-align:center;">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filteredRows.map((e) => {
                  const code = formatExamShortCode(e.examId);
                  const hidden = e.reviewPolicy === "score_only";
                  return `
                  <tr class="exam-row">
                    <td data-label="考试名称">
                      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                        ${code ? `<button type="button" class="ex-code-badge js-copy-ex-code" data-code="${escapeHtml(code)}" title="点击复制考试编号 ${escapeHtml(code)}">${escapeHtml(code)}</button>` : ""}
                        <strong>${escapeHtml(e.title)}</strong>
                        ${e.manualGraded ? "" : '<span class="badge warn">待阅卷</span>'}
                      </div>
                    </td>
                    <td data-label="成绩" style="white-space:nowrap;font-variant-numeric:tabular-nums;"><strong style="color:${e.passed ? "var(--ok)" : "var(--bad)"};">${e.score} / ${e.totalScore} 分</strong></td>
                    <td data-label="答对 / 正确率" style="white-space:nowrap;font-variant-numeric:tabular-nums;">${e.correctCount}/${e.totalCount} 题 <span class="muted-text">· ${e.accuracy}%</span></td>
                    <td data-label="用时" style="white-space:nowrap;font-variant-numeric:tabular-nums;">${formatDur(e.usedSeconds)}</td>
                    <td data-label="切屏" style="white-space:nowrap;font-variant-numeric:tabular-nums;" class="${e.tabSwitches > 0 ? "" : "muted-text"}">${e.tabSwitches} 次</td>
                    <td data-label="交卷时间" class="muted-text" style="white-space:nowrap;font-variant-numeric:tabular-nums;">${escapeHtml(formatShanghaiDateTime(e.submittedAt).slice(0, 16) || String(e.submittedAt || "").slice(0, 16).replace("T", " "))}</td>
                    <td data-label="操作" style="text-align:center;white-space:nowrap;">${hidden ? '<span class="muted-text" style="font-size:0.76rem;">已隐藏答卷</span>' : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-stat-exam-detail" data-sid="${escapeHtml(e.submissionId)}">查看答卷</button>`}</td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        ` : '<div class="muted-text" style="font-size:0.8125rem;padding:12px 0;">当前筛选条件下暂无考试记录。</div>'}
      </section>
    </div>
  `;
};
