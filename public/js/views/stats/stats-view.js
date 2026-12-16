import { apiRequest, escapeHtml, getCloudUser, getLocalDailyStats, replaceLocalBankCache, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { triggerOneShotAnimation } from "../../ui/motion.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { hydrateLearningRailCounts, renderLearningTopHeadHtml, syncLearningUrlTab } from "./learning-hub-bar.js";
import { openMySubmissionsModal } from "../exams/exam-submissions-modal.js";
import {
  formatDaySummary,
  formatDuration,
  renderBankMasteryTabHtml,
  renderDailyGoalBarHtml,
  renderDualTrendSvgHtml,
  renderExamTrendTabHtml,
  renderGoalWidgetHtml,
  renderHeatmapCardHtml,
  renderRecentExamsOverviewHtml,
  renderTimeBreakdownHtml,
  renderTypeMasteryHtml,
  renderWeaknessOverviewHtml
} from "./stats-charts.js";

const renderCompactKpiStripHtml = ({ summary, timeSummary, examTrend, bankMastery }) => {
  const m = timeSummary?.month || {};
  const t = timeSummary?.today || {};
  const w = timeSummary?.week || {};
  const totalMastered = bankMastery.reduce((s, b) => s + Number(b.masteredCount || 0), 0);
  const totalWrong = bankMastery.reduce((s, b) => s + Number(b.wrongCount || 0), 0);
  const avgExam = examTrend.length ? Math.round((examTrend.reduce((s, e) => s + e.score, 0) / examTrend.length) * 10) / 10 : null;
  const maxExam = examTrend.length ? Math.max(...examTrend.map((e) => e.score)) : 0;
  const passRate = examTrend.length ? Math.round((examTrend.filter((e) => e.passed).length / examTrend.length) * 100) : 0;

  return `
    <div class="stats-kpi-strip">
      <div class="stats-kpi-cell">
        <span class="stats-kpi-lbl">近 30 天刷题</span>
        <div class="stats-kpi-val">${summary.total30}<small>题</small></div>
        <div class="stats-kpi-sub">今日 ${summary.todayCount} 题 · 活跃 ${timeSummary?.activeDays30 ?? 0}/30 天</div>
      </div>
      <div class="stats-kpi-cell">
        <span class="stats-kpi-lbl">近 30 天有效学时</span>
        <div class="stats-kpi-val is-accent">${formatDuration(m.seconds || 0)}</div>
        <div class="stats-kpi-sub">今日 ${formatDuration(t.seconds || 0)} · 近 7 天 ${formatDuration(w.seconds || 0)}</div>
      </div>
      <div class="stats-kpi-cell">
        <span class="stats-kpi-lbl">综合正确率</span>
        <div class="stats-kpi-val is-ok">${summary.rate30}%</div>
        <div class="stats-kpi-sub">对 ${summary.correct30}/${summary.total30} · 斩题 ${totalMastered} · 错题 ${totalWrong}</div>
      </div>
      <div id="stats-go-exams-tab" class="stats-kpi-cell is-clickable" title="点击查看考试成绩走势">
        <span class="stats-kpi-lbl">正式考试表现</span>
        <div class="stats-kpi-val is-accent">${avgExam !== null ? `${avgExam}<small>分</small>` : `${examTrend.length}<small>场</small>`}</div>
        <div class="stats-kpi-sub">${examTrend.length ? `${examTrend.length} 场 · 最高 ${maxExam} 分 · 及格 ${passRate}% →` : "暂无正式考试记录"}</div>
      </div>
    </div>
  `;
};

const sumLocalBucket = (arr) => arr.reduce((a, d) => ({
  answered: a.answered + Number(d.answered || 0), correct: a.correct + Number(d.correct || 0),
  seconds: a.seconds + Number(d.seconds || 0), practiceSeconds: a.practiceSeconds + Number(d.practiceSeconds || 0),
  reciteSeconds: a.reciteSeconds + Number(d.reciteSeconds || 0), examSeconds: a.examSeconds + Number(d.examSeconds || 0),
  searchSeconds: a.searchSeconds + Number(d.searchSeconds || 0), sessions: a.sessions + Number(d.sessions || 0)
}), { answered: 0, correct: 0, seconds: 0, practiceSeconds: 0, reciteSeconds: 0, examSeconds: 0, searchSeconds: 0, sessions: 0 });

const loadPersonalStatsData = async (user, isAdmin) => {
  const detailRes = await apiRequest("/api/stats/detail")
    .catch(() => ({ heatmapDays: [], timeSummary: {}, bankMastery: [], typeMastery: [], examTrend: [], dailyGoal: {} }));
  const detail = detailRes || { heatmapDays: [], timeSummary: {}, bankMastery: [], typeMastery: [], examTrend: [], dailyGoal: {} };
  if (!user && isAdmin) {
    const localStats = getLocalDailyStats();
    const mapDay = (d) => ({ date: d.date, answered: 0, correct: 0, seconds: 0, practiceSeconds: 0, reciteSeconds: 0, examSeconds: 0, searchSeconds: 0, sessions: 0, ...(localStats[d.date] || {}) });
    detail.heatmapDays = (detail.heatmapDays || []).map(mapDay);
    detail.timeSummary = { today: sumLocalBucket(detail.heatmapDays.slice(-1)), week: sumLocalBucket(detail.heatmapDays.slice(-7)), month: sumLocalBucket(detail.heatmapDays.slice(-30)), allTime: sumLocalBucket(detail.heatmapDays), currentStreakDays: 0, bestStreakDays: 0, activeDays30: 0, avgSecPerQuestion: 0, avgSessionSeconds: 0 };
  }
  return detail;
};

export const renderStatsView = async (container, ctx = {}) => {
  const { signal } = mountViewScope("stats");
  const user = getCloudUser();
  const { isAdmin, activeBankId, onSelectBank, onNavigate, onRequireUserLogin } = ctx;
  const detail = await loadPersonalStatsData(user, isAdmin);
  if (signal.aborted) return;
  const days = (detail.heatmapDays || []).slice(-30);
  const total30 = days.reduce((s, d) => s + Number(d.answered || 0), 0);
  const correct30 = days.reduce((s, d) => s + Number(d.correct || 0), 0);
  const summary = {
    total30, correct30,
    rate30: total30 ? Math.round((correct30 / total30) * 100) : 0,
    todayCount: days.length ? Number(days[days.length - 1].answered || 0) : 0,
    streakDays: detail.timeSummary?.currentStreakDays || 0
  };
  const showPersonal = Boolean(user || isAdmin);
  let activeTab = ["overview", "banks", "types", "exams"].includes(ctx.routeParams?.tab) ? ctx.routeParams.tab : "overview";
  let rangeDays = 30;
  let trendMetric = (total30 < 5 && Number(detail.timeSummary?.month?.seconds || 0) >= 120) ? "seconds" : "answered";
  let timeScope = "month";
  let bankSort = "weak";
  let bankSubject = "";
  let examLimit = (detail.examTrend || []).length > 10 ? "10" : "all";
  let examFilter = "all";
  let examTitleFilter = "";
  const masteryAll = detail.bankMastery || [];
  const expandedBanks = new Set(masteryAll.length <= 3 ? masteryAll.map((b) => b.bankId) : (masteryAll[0] ? [masteryAll[0].bankId] : []));

  const renderTrendCardInner = (slice, activeIdx) => `
    <div class="stats-block-head" style="margin-bottom:6px;">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        <span class="stats-block-title">每日学习趋势</span>
        <div class="stats-micro-tabs" role="tablist" aria-label="趋势维度">
          <button type="button" class="stats-micro-btn ${trendMetric === "answered" ? "is-active" : ""}" data-tmetric="answered">刷题与正确率</button>
          <button type="button" class="stats-micro-btn ${trendMetric === "seconds" ? "is-active" : ""}" data-tmetric="seconds">有效学时</button>
        </div>
      </div>
      <div class="stats-micro-tabs" role="tablist" aria-label="趋势周期">
        <button type="button" class="stats-micro-btn ${rangeDays === 14 ? "is-active" : ""}" data-range="14">14天</button>
        <button type="button" class="stats-micro-btn ${rangeDays === 30 ? "is-active" : ""}" data-range="30">30天</button>
      </div>
    </div>
    <div id="stats-day-detail" class="chart-tip-row">
      <span>${escapeHtml(formatDaySummary(slice[activeIdx]))}</span>
      <span>${trendMetric === "seconds" ? '<span style="color:var(--accent);font-weight:600;">■</span> 学时(分钟)' : '<span style="color:var(--accent);font-weight:600;">■</span> 刷题数 · <span style="color:var(--ok);font-weight:600;">●</span> 正确率'}</span>
    </div>
    ${renderDualTrendSvgHtml(days, rangeDays, activeIdx, trendMetric)}
  `;

  const renderTabBody = (slice, activeIdx) => {
    if (!showPersonal) {
      return renderEmptyStateHtml({
        icon: "chart",
        title: "登录后查看个人学习统计",
        desc: "记录你的刷题量、有效学时、科目/题型掌握度与正式考试成绩走势；全班排行榜与高频易错榜无需登录也可浏览。",
        actionHtml: `
          <div class="row-gap" style="gap:8px;justify-content:center;">
            <button type="button" id="stats-guest-login" class="qs-btn qs-btn--primary qs-btn--sm">立即登录</button>
            <button type="button" id="stats-guest-ranking" class="qs-btn qs-btn--secondary qs-btn--sm">查看全班排行榜 →</button>
          </div>
        `
      });
    }
    if (activeTab === "banks") return renderBankMasteryTabHtml(detail.bankMastery || [], expandedBanks, { sortBy: bankSort, subjectFilter: bankSubject });
    if (activeTab === "types") return renderTypeMasteryHtml(detail.typeMastery || []);
    if (activeTab === "exams") return renderExamTrendTabHtml(detail.examTrend || [], user, { limit: examLimit, filter: examFilter, examTitle: examTitleFilter });

    return `
      <div class="stats-overview-layout">
        ${renderCompactKpiStripHtml({ summary, timeSummary: detail.timeSummary, examTrend: detail.examTrend || [], bankMastery: detail.bankMastery || [] })}
        <div class="stats-bento">
          <div class="stats-bento-main">
            <div id="stats-trend-slot" class="stats-chart-block">${renderTrendCardInner(slice, activeIdx)}</div>
            ${renderHeatmapCardHtml(detail.heatmapDays || [], detail.timeSummary)}
          </div>
          <aside class="stats-bento-aside">
            <div id="stats-time-slot">${renderTimeBreakdownHtml(detail.timeSummary, timeScope)}</div>
            <div id="stats-goal-widget">${user ? renderGoalWidgetHtml(detail.dailyGoal, detail.timeSummary?.today) : ""}</div>
            ${renderWeaknessOverviewHtml(detail.bankMastery || [], detail.typeMastery || [])}
            ${renderRecentExamsOverviewHtml(detail.examTrend || [])}
          </aside>
        </div>
      </div>
    `;
  };

  const setActiveTab = (nextTab) => {
    activeTab = nextTab;
    syncLearningUrlTab("stats", activeTab === "overview" ? "" : activeTab);
    renderPage();
    triggerOneShotAnimation(container.querySelector(".qs-pane-body"), "qs-subpanel-in", { timeoutMs: 160 });
  };

  const renderPage = (preserveScroll = false) => {
    const prevScroll = preserveScroll ? (container.querySelector(".qs-pane-body")?.scrollTop || 0) : 0;
    const slice = days.slice(-rangeDays);
    const activeIdx = Math.max(0, slice.length - 1);
    const rightHtml = showPersonal ? (
      activeTab === "overview" && user
        ? `<div id="stats-goal-slot">${renderDailyGoalBarHtml(detail.dailyGoal, detail.timeSummary?.today, { canClearStats: Boolean(detail.allowUserClearStats) })}</div>`
        : (activeTab === "banks" && (detail.bankMastery || []).length
          ? `<button type="button" id="stats-toggle-all-ch" class="qs-btn qs-btn--ghost qs-btn--sm">${expandedBanks.size ? "收起全部章节" : "展开全部章节"}</button>`
          : "")
    ) : "";
    const headHtml = renderLearningTopHeadHtml({ activeKey: activeTab, rightHtml, navSlotId: "learn-rail-slot" });
    container.innerHTML = `
      <div class="view-frame">
        ${renderPaneHtml({
          headClass: "learn-pane-head",
          headHtml,
          bodyHtml: renderTabBody(slice, activeIdx)
        })}
      </div>
      <div id="stats-modal" class="modal-backdrop" hidden></div>
    `;
    bindPageEvents(slice);
    if (preserveScroll && prevScroll > 0) {
      const vs = container.querySelector(".qs-pane-body");
      if (vs) vs.scrollTop = prevScroll;
    }
  };

  const bindGoalAndResetEvents = () => {
    container.querySelector("#stats-edit-goal")?.addEventListener("click", async () => {
      const g = detail.dailyGoal || {};
      const form = await openFormDialog({
        title: "设置每日学习目标",
        fields: [
          { name: "enabled", label: "启用每日目标进度展示", type: "checkbox", value: g.enabled !== false },
          { name: "questions", label: "每日刷题目标（题）", type: "number", value: String(g.questions || 30), required: true },
          { name: "minutes", label: "每日有效学时目标（分钟）", type: "number", value: String(g.minutes || 30), required: true }
        ],
        submitText: "保存目标"
      });
      if (!form || signal.aborted) return;
      try {
        const res = await apiRequest("/api/user/daily-goal", { method: "PUT", body: JSON.stringify(form) });
        if (signal.aborted) return;
        detail.dailyGoal = res.dailyGoal;
        const slot = container.querySelector("#stats-goal-slot");
        if (slot) { slot.innerHTML = renderDailyGoalBarHtml(detail.dailyGoal, detail.timeSummary?.today, { canClearStats: Boolean(detail.allowUserClearStats) }); bindGoalAndResetEvents(); }
        const gw = container.querySelector("#stats-goal-widget");
        if (gw) gw.innerHTML = renderGoalWidgetHtml(detail.dailyGoal, detail.timeSummary?.today);
        showToast("每日目标已更新", "ok");
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal });
    container.querySelector("#stats-reset-daily")?.addEventListener("click", async () => {
      const scopePick = await openConfirmDialog({
        title: "清空学情统计",
        message: "请选择清理范围（仅清空刷题计数、有效学时与热力图，不会删除你的错题本、收藏和笔记）：",
        confirmText: "清空全部学情", cancelText: "仅清今日", threeState: true
      });
      if (scopePick === null || signal.aborted) return;
      const scope = scopePick ? "all" : "today";
      try {
        await apiRequest(`/api/user/daily-stats?scope=${scope}`, { method: "DELETE" });
        if (signal.aborted) return;
        showToast(scope === "today" ? "已清空今日学情统计" : "已清空全部学情统计", "ok");
        renderStatsView(container, ctx);
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal });
  };

  const bindTrendEvents = (slice) => {
    container.querySelectorAll("button[data-range]").forEach((b) => b.addEventListener("click", () => {
      rangeDays = Number(b.dataset.range || 30);
      const nextSlice = days.slice(-rangeDays);
      const slot = container.querySelector("#stats-trend-slot");
      if (slot) { slot.innerHTML = renderTrendCardInner(nextSlice, Math.max(0, nextSlice.length - 1)); bindTrendEvents(nextSlice); }
    }, { signal }));
    container.querySelectorAll("button[data-tmetric]").forEach((b) => b.addEventListener("click", () => {
      trendMetric = b.dataset.tmetric || "answered";
      const nextSlice = days.slice(-rangeDays);
      const slot = container.querySelector("#stats-trend-slot");
      if (slot) { slot.innerHTML = renderTrendCardInner(nextSlice, Math.max(0, nextSlice.length - 1)); bindTrendEvents(nextSlice); }
    }, { signal }));
    const detailEl = container.querySelector("#stats-day-detail span");
    const cols = [...container.querySelectorAll("#stats-trend-slot .js-dual-col")];
    cols.forEach((el) => {
      const showDay = () => {
        const idx = Number(el.dataset.idx);
        if (detailEl) detailEl.textContent = formatDaySummary(slice[idx]);
        cols.forEach((c) => {
          const hit = Number(c.dataset.idx) === idx;
          c.classList.toggle("is-active", hit);
          if (c.tagName.toLowerCase() === "circle") c.setAttribute("r", hit ? "4.2" : "2.8");
        });
      };
      el.addEventListener("mouseenter", showDay, { signal });
      el.addEventListener("click", showDay, { signal });
    });
  };

  const bindTimeBreakdownEvents = () => {
    container.querySelectorAll("button[data-tscope]").forEach((b) => b.addEventListener("click", () => {
      timeScope = b.dataset.tscope || "month";
      const slot = container.querySelector("#stats-time-slot");
      if (slot) { slot.innerHTML = renderTimeBreakdownHtml(detail.timeSummary, timeScope); bindTimeBreakdownEvents(); }
    }, { signal }));
  };

  const bindPageEvents = (slice) => {
    const modal = container.querySelector("#stats-modal");
    container.querySelector("#learn-rail-slot")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-stats-tab]");
      if (!btn) return;
      e.stopPropagation();
      const next = btn.dataset.statsTab;
      if (next && next !== activeTab) setActiveTab(next);
    }, { signal });
    container.querySelector("#stats-toggle-all-ch")?.addEventListener("click", () => {
      if (expandedBanks.size) expandedBanks.clear();
      else (detail.bankMastery || []).forEach((b) => expandedBanks.add(b.bankId));
      renderPage(true);
    }, { signal });
    container.querySelectorAll(".js-goto-stab").forEach((b) => b.addEventListener("click", () => setActiveTab(b.dataset.target || "banks"), { signal }));
    container.querySelectorAll(".js-goto-bank").forEach((b) => b.addEventListener("click", () => {
      if (b.dataset.bank) expandedBanks.add(b.dataset.bank);
      setActiveTab("banks");
    }, { signal }));
    container.querySelector("#stats-guest-ranking")?.addEventListener("click", () => onNavigate?.("ranking"), { signal });
    container.querySelector("#stats-guest-login")?.addEventListener("click", () => onRequireUserLogin?.(), { signal });
    container.querySelector("#stats-go-exams-tab")?.addEventListener("click", () => setActiveTab("exams"), { signal });
    container.querySelectorAll(".js-stat-exam-detail").forEach((b) => b.addEventListener("click", () => openMySubmissionsModal(modal, b.dataset.sid).catch((err) => showToast(err.message, "bad")), { signal }));
    container.querySelector("#stats-exam-title")?.addEventListener("change", (e) => { examTitleFilter = e.target.value; renderPage(true); }, { signal });
    container.querySelectorAll(".js-exam-limit").forEach((b) => b.addEventListener("click", () => { examLimit = b.dataset.elimit || "all"; renderPage(true); }, { signal }));
    container.querySelectorAll(".js-exam-filter").forEach((b) => b.addEventListener("click", () => { examFilter = b.dataset.efilter || "all"; renderPage(true); }, { signal }));
    const examTip = container.querySelector("#exam-chart-detail span");
    const examDots = [...container.querySelectorAll(".js-exam-dot")];
    examDots.forEach((g) => {
      g.addEventListener("mouseenter", () => {
        if (examTip && g.dataset.tip) examTip.textContent = g.dataset.tip;
        examDots.forEach((x) => {
          const hit = x === g;
          x.classList.toggle("is-active", hit);
          x.querySelector(".exam-dot")?.setAttribute("r", hit ? "5" : "3.6");
        });
      }, { signal });
      g.addEventListener("click", () => openMySubmissionsModal(modal, g.dataset.sid).catch((err) => showToast(err.message, "bad")), { signal });
    });

    const hmTip = container.querySelector("#hm-day-tip");
    const hmWrap = container.querySelector(".hm-grid") || container;
    const syncHmTip = (e) => {
      const cell = e.target.closest?.(".hm-cell[data-hm-tip]");
      if (cell && hmTip) hmTip.textContent = cell.dataset.hmTip;
    };
    hmWrap.addEventListener("pointerover", syncHmTip, { signal });
    hmWrap.addEventListener("click", syncHmTip, { signal });

    bindGoalAndResetEvents();
    bindTrendEvents(slice);
    bindTimeBreakdownEvents();

    container.querySelector("#stats-bank-subject")?.addEventListener("change", (e) => { bankSubject = e.target.value; renderPage(true); }, { signal });
    container.querySelectorAll(".js-bank-sort").forEach((b) => b.addEventListener("click", () => { bankSort = b.dataset.bsort || "weak"; renderPage(true); }, { signal }));
    container.querySelectorAll(".js-toggle-chapters").forEach((b) => b.addEventListener("click", () => {
      const id = b.dataset.bank;
      if (expandedBanks.has(id)) expandedBanks.delete(id); else expandedBanks.add(id);
      renderPage(true);
    }, { signal }));
    container.querySelectorAll(".js-stat-reset-bank").forEach((b) => b.addEventListener("click", async () => {
      const fields = [
        { name: "keepNotes", label: "保留本题库的全部笔记", type: "checkbox", value: true },
        { name: "keepFavorites", label: "保留本题库的全部收藏", type: "checkbox", value: true }
      ];
      if (detail.allowUserClearStats) fields.push({ name: "resetStudyTime", label: "同时清零本题库的投入学时", type: "checkbox", value: false });
      const form = await openFormDialog({
        title: `重置题库进度 · ${b.dataset.name}`,
        description: "将清空本题库的已作答记录、错题标记与已斩题标记以便重新刷题：",
        fields,
        submitText: "确认重置"
      });
      if (!form || signal.aborted) return;
      try {
        const res = await apiRequest(`/api/user/banks/${encodeURIComponent(b.dataset.bank)}/reset`, { method: "POST", body: JSON.stringify(form) });
        if (signal.aborted) return;
        if (res.bankData) replaceLocalBankCache(b.dataset.bank, res.bankData);
        showToast("已重置该题库学习进度", "ok");
        renderStatsView(container, { ...ctx, routeParams: { tab: "banks" } });
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal }));
    container.querySelectorAll(".js-stat-practice").forEach((b) => b.addEventListener("click", () => {
      onSelectBank?.(b.dataset.bank);
      onNavigate?.("practice", { mode: b.dataset.mode || "order" });
    }, { signal }));
    container.querySelectorAll(".js-stat-chapter").forEach((b) => b.addEventListener("click", () => {
      onSelectBank?.(b.dataset.bank);
      onNavigate?.("practice", { mode: "chapter", chapterFilter: b.dataset.chapter });
    }, { signal }));
    container.querySelectorAll(".js-stat-type").forEach((b) => b.addEventListener("click", () => {
      const sortedBanks = [...(detail.bankMastery || [])].filter((x) => !x.locked && x.total > 0).sort((a, b2) => b2.done - a.done || b2.total - a.total);
      const targetBank = sortedBanks[0]?.bankId || activeBankId || "";
      if (targetBank) onSelectBank?.(targetBank);
      onNavigate?.("practice", { mode: "type", typeFilter: b.dataset.type });
    }, { signal }));
  };

  renderPage();
  hydrateLearningRailCounts(container, signal);
};
