import { apiRequest, escapeHtml, getCloudUser, getLocalDailyStats, replaceLocalBankCache, showToast, TYPE_LABELS } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { mountCascadeOrgFilter } from "../../ui/org-picker.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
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

const shortType = (t) => (TYPE_LABELS[t] || "其他").replace("选择题", "").replace("交互实验题", "实验题");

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

const renderHotWrongSectionHtml = (hotList, selectedBankId, isAdmin = false, isFirst = false) => {
  const bankMap = new Map();
  hotList.forEach((it) => { if (!bankMap.has(it.bankId)) bankMap.set(it.bankId, it.bankName); });
  const visible = selectedBankId ? hotList.filter((i) => i.bankId === selectedBankId) : hotList;
  const body = !hotList.length
    ? renderEmptyStateHtml({ icon: "check", title: "暂无高频错题", desc: "同学们开始刷题后将自动汇总高错误率题目。" })
    : `<div class="stats-flat-list">
        ${visible.map((item, idx) => `
          <div class="stats-flat-row">
            <div style="flex:1;min-width:220px;">
              <div class="row-gap" style="gap:6px;">
                <span class="qs-tag qs-tag--bad">#${idx + 1} 错 ${item.wrongCount} 次 · ${item.wrongRate}%</span>
                <span class="type-pill search-type-col" data-qtype="${escapeHtml(item.type)}">${shortType(item.type)}</span>
                <span class="muted-text" style="font-size:0.75rem;">${escapeHtml(item.bankName)}</span>
              </div>
              <div style="margin-top:5px;font-weight:600;font-size:0.875rem;line-height:1.45;">${escapeHtml(item.title)}</div>
            </div>
            <div class="row-gap" style="gap:6px;flex-wrap:nowrap;">
              <button type="button" class="qs-btn qs-btn--soft qs-btn--sm js-practice-hot" data-bank="${escapeHtml(item.bankId)}">刷同库错题</button>
              ${isAdmin ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-del-hot" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">移除</button>` : ""}
            </div>
          </div>
        `).join("")}
      </div>`;

  return `
    <section class="stats-section ${isFirst ? "is-first" : ""}">
      <div class="stats-section-head">
        <div>
          <h3 class="stats-section-title">全班高频易错题 Top ${hotList.length || 0}</h3>
          <span class="muted-text" style="font-size:0.7813rem;">汇总公开题库中答错最多的题目，支持按组织与题库筛选</span>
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

const sumLocalBucket = (arr) => arr.reduce((a, d) => ({
  answered: a.answered + Number(d.answered || 0), correct: a.correct + Number(d.correct || 0),
  seconds: a.seconds + Number(d.seconds || 0), practiceSeconds: a.practiceSeconds + Number(d.practiceSeconds || 0),
  reciteSeconds: a.reciteSeconds + Number(d.reciteSeconds || 0), examSeconds: a.examSeconds + Number(d.examSeconds || 0),
  searchSeconds: a.searchSeconds + Number(d.searchSeconds || 0), sessions: a.sessions + Number(d.sessions || 0)
}), { answered: 0, correct: 0, seconds: 0, practiceSeconds: 0, reciteSeconds: 0, examSeconds: 0, searchSeconds: 0, sessions: 0 });

const loadAllStatsData = async (user, isAdmin) => {
  const [baseRes, detailRes] = await Promise.all([
    apiRequest("/api/stats", { fresh: true }).catch(() => ({ days: [], hotWrongQuestions: [] })),
    apiRequest("/api/stats/detail", { fresh: true }).catch(() => ({ heatmapDays: [], timeSummary: {}, bankMastery: [], typeMastery: [], examTrend: [], dailyGoal: {} }))
  ]);
  const data = baseRes || { days: [], hotWrongQuestions: [] };
  const detail = detailRes || { heatmapDays: [], timeSummary: {}, bankMastery: [], typeMastery: [], examTrend: [], dailyGoal: {} };
  if (!user && isAdmin) {
    const localStats = getLocalDailyStats();
    const mapDay = (d) => ({ date: d.date, answered: 0, correct: 0, seconds: 0, practiceSeconds: 0, reciteSeconds: 0, examSeconds: 0, searchSeconds: 0, sessions: 0, ...(localStats[d.date] || {}) });
    data.days = (data.days || []).map(mapDay);
    detail.heatmapDays = (detail.heatmapDays || data.days).map(mapDay);
    detail.timeSummary = { today: sumLocalBucket(detail.heatmapDays.slice(-1)), week: sumLocalBucket(detail.heatmapDays.slice(-7)), month: sumLocalBucket(detail.heatmapDays.slice(-30)), allTime: sumLocalBucket(detail.heatmapDays), currentStreakDays: 0, bestStreakDays: 0, activeDays30: 0, avgSecPerQuestion: 0, avgSessionSeconds: 0 };
  }
  return { data, detail };
};

export const renderStatsView = async (container, ctx = {}) => {
  const { signal } = mountViewScope("stats");
  const user = getCloudUser();
  const { isAdmin, activeBankId, onSelectBank, onNavigate, onRequireUserLogin } = ctx;
  const { data, detail } = await loadAllStatsData(user, isAdmin);
  if (signal.aborted) return;
  const days = detail.heatmapDays?.length ? detail.heatmapDays.slice(-30) : (data.days || []);
  let hotList = data.hotWrongQuestions || [];
  const orgUnits = data.orgs || [];
  let selectedOrgId = "";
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
  let selectedHotBank = "";
  let bankSort = "weak";
  let bankSubject = "";
  const masteryAll = detail.bankMastery || [];
  const expandedBanks = new Set(masteryAll.length <= 3 ? masteryAll.map((b) => b.bankId) : (masteryAll[0] ? [masteryAll[0].bankId] : []));

  const startHotPractice = (bankId) => {
    const targetBank = bankId || hotList[0]?.bankId;
    if (!targetBank) return;
    onSelectBank?.(targetBank);
    onNavigate?.("practice", { mode: "hotWrong", hotIds: hotList.filter((i) => i.bankId === targetBank).map((i) => i.questionId) });
  };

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
      return `
        <div class="stats-stack">
          <div class="rank-self-banner">
            <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
              <strong>登录后查看个人学习统计</strong>
              <span class="muted-text">记录刷题量、有效学时、薄弱章节/题型诊断与考试成绩走势。</span>
            </div>
            <div class="row-gap" style="gap:6px;">
              <button type="button" id="stats-guest-ranking" class="qs-btn qs-btn--ghost qs-btn--sm">查看排行榜 →</button>
              <button type="button" id="stats-guest-login" class="qs-btn qs-btn--primary qs-btn--sm">立即登录</button>
            </div>
          </div>
          <div id="stats-hot-slot">${renderHotWrongSectionHtml(hotList, selectedHotBank, false, true)}</div>
        </div>
      `;
    }
    if (activeTab === "banks") return renderBankMasteryTabHtml(detail.bankMastery || [], expandedBanks, { sortBy: bankSort, subjectFilter: bankSubject });
    if (activeTab === "types") {
      return `
        <div class="stats-stack">
          <section class="stats-section is-first">
            <div class="stats-section-head">
              <div>
                <h3 class="stats-section-title">各题型能力分布</h3>
                <span class="muted-text" style="font-size:0.7813rem;">识别薄弱题型，直接发起专项突破练习</span>
              </div>
            </div>
            ${renderTypeMasteryHtml(detail.typeMastery || [])}
          </section>
          <div id="stats-hot-slot">${renderHotWrongSectionHtml(hotList, selectedHotBank, isAdmin, false)}</div>
        </div>
      `;
    }
    if (activeTab === "exams") return renderExamTrendTabHtml(detail.examTrend || [], user);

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

  const bindHotWrongEvents = () => {
    const orgHost = container.querySelector("#stats-hot-org-filter");
    if (orgHost && orgUnits.length) {
      mountCascadeOrgFilter(orgHost, orgUnits, {
        value: selectedOrgId,
        onChange: async (nextOrgId) => {
          selectedOrgId = nextOrgId || "";
          selectedHotBank = "";
          try {
            const q = selectedOrgId ? `?orgId=${encodeURIComponent(selectedOrgId)}` : "";
            const next = await apiRequest(`/api/stats${q}`, { fresh: true });
            if (signal.aborted) return;
            hotList = next.hotWrongQuestions || [];
            const slot = container.querySelector("#stats-hot-slot");
            if (slot) { slot.innerHTML = renderHotWrongSectionHtml(hotList, selectedHotBank, isAdmin, !showPersonal); bindHotWrongEvents(); }
          } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
        }
      });
    }
    container.querySelector("#stats-hot-bank")?.addEventListener("change", (e) => {
      selectedHotBank = e.target.value;
      const slot = container.querySelector("#stats-hot-slot");
      if (slot) { slot.innerHTML = renderHotWrongSectionHtml(hotList, selectedHotBank, isAdmin, !showPersonal); bindHotWrongEvents(); }
    }, { signal });
    container.querySelector("#stats-hot-start")?.addEventListener("click", () => startHotPractice(selectedHotBank), { signal });
    container.querySelectorAll(".js-practice-hot").forEach((b) => b.addEventListener("click", () => startHotPractice(b.dataset.bank), { signal }));
    container.querySelector("#stats-hot-clear")?.addEventListener("click", async () => {
      const ok = await openConfirmDialog({ title: "重置全班错题榜", message: selectedHotBank ? "确定清空所选题库的全班错题聚合统计吗？" : "确定清空全部公开题库的全班错题统计吗？", confirmText: "确认重置", danger: true });
      if (!ok || signal.aborted) return;
      try {
        await apiRequest(`/api/admin/wrong-stats${selectedHotBank ? `?bankId=${encodeURIComponent(selectedHotBank)}` : ""}`, { method: "DELETE" });
        if (signal.aborted) return;
        showToast("已重置高频错题统计", "ok");
        renderStatsView(container, ctx);
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal });
    container.querySelectorAll(".js-del-hot").forEach((b) => b.addEventListener("click", async () => {
      const ok = await openConfirmDialog({ title: "移除错题记录", message: "确定从全班高频错题榜中移除该题的累计记录吗？", confirmText: "确认移除", danger: true });
      if (!ok || signal.aborted) return;
      try {
        await apiRequest(`/api/admin/wrong-stats?bankId=${encodeURIComponent(b.dataset.bank)}&questionId=${encodeURIComponent(b.dataset.qid)}`, { method: "DELETE" });
        if (signal.aborted) return;
        showToast("已移除该题错题统计", "ok");
        renderStatsView(container, ctx);
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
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
    container.querySelector("#stats-open-subs-modal")?.addEventListener("click", () => openMySubmissionsModal(modal).catch((err) => showToast(err.message, "bad")), { signal });
    container.querySelectorAll(".js-stat-exam-detail").forEach((b) => b.addEventListener("click", () => openMySubmissionsModal(modal, b.dataset.sid).catch((err) => showToast(err.message, "bad")), { signal }));

    const hmTip = container.querySelector("#hm-day-tip");
    container.querySelectorAll(".hm-cell[data-hm-tip]").forEach((c) => {
      c.addEventListener("mouseenter", () => { if (hmTip) hmTip.textContent = c.dataset.hmTip; }, { signal });
      c.addEventListener("click", () => { if (hmTip) hmTip.textContent = c.dataset.hmTip; }, { signal });
    });

    bindGoalAndResetEvents();
    bindTrendEvents(slice);
    bindTimeBreakdownEvents();
    bindHotWrongEvents();

    container.querySelector("#stats-bank-subject")?.addEventListener("change", (e) => {
      bankSubject = e.target.value;
      renderPage(true);
    }, { signal });
    container.querySelectorAll(".js-bank-sort").forEach((b) => b.addEventListener("click", () => {
      bankSort = b.dataset.bsort || "weak";
      renderPage(true);
    }, { signal }));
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
