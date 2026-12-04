import { apiRequest, escapeHtml, getCloudUser, getLocalDailyStats, replaceLocalBankCache, showToast, TYPE_LABELS } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { mountCascadeOrgFilter } from "../../ui/org-picker.js";
import { renderPaneHtml, renderTabsHtml } from "../../ui/surfaces.js";
import { openMySubmissionsModal } from "../exams/exam-submissions-modal.js";
import {
  formatDaySummary,
  formatDuration,
  renderBankMasteryTabHtml,
  renderDailyGoalBarHtml,
  renderDualTrendSvgHtml,
  renderExamTrendTabHtml,
  renderHeatmapCardHtml,
  renderTypeMasteryHtml
} from "./stats-charts.js";

const renderKpiGridHtml = ({ summary, timeSummary, examTrend, bankMastery }) => {
  const m = timeSummary?.month || {};
  const t = timeSummary?.today || {};
  const w = timeSummary?.week || {};
  const totalMastered = bankMastery.reduce((s, b) => s + Number(b.masteredCount || 0), 0);
  const totalWrong = bankMastery.reduce((s, b) => s + Number(b.wrongCount || 0), 0);
  const avgExam = examTrend.length ? Math.round((examTrend.reduce((s, e) => s + e.score, 0) / examTrend.length) * 10) / 10 : null;
  const maxExam = examTrend.length ? Math.max(...examTrend.map((e) => e.score)) : 0;
  const modeTip = `刷题 ${formatDuration(m.practiceSeconds)} · 背题 ${formatDuration(m.reciteSeconds)} · 考试 ${formatDuration(m.examSeconds)} · 搜题 ${formatDuration(m.searchSeconds)}`;

  return `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-head"><span class="muted-text">近 30 天刷题量</span><span class="kpi-icon">${iconSvg("book", 15)}</span></div>
        <div class="kpi-val">${summary.total30} <span class="muted-text" style="font-size:0.8125rem;font-weight:500;">题</span></div>
        <div class="kpi-sub">今日 ${summary.todayCount} 题 · 连续 ${timeSummary?.currentStreakDays ?? summary.streakDays} 天（最长 ${timeSummary?.bestStreakDays ?? summary.streakDays} 天）</div>
      </div>
      <div class="kpi-card" title="${escapeHtml(modeTip)}">
        <div class="kpi-head"><span class="muted-text">近 30 天有效学时</span><span class="kpi-icon">${iconSvg("clock", 15)}</span></div>
        <div class="kpi-val" style="color:var(--accent-fg);">${formatDuration(m.seconds || 0)}</div>
        <div class="kpi-sub">今日 ${formatDuration(t.seconds || 0)} · 近7天 ${formatDuration(w.seconds || 0)} · 均题 ${timeSummary?.avgSecPerQuestion || 0} 秒</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-head"><span class="muted-text">综合正确率</span><span class="kpi-icon">${iconSvg("check", 15)}</span></div>
        <div class="kpi-val" style="color:var(--ok);">${summary.rate30}%</div>
        <div class="kpi-sub">累计答对 ${summary.correct30}/${summary.total30} · 斩题 ${totalMastered} · 错题 ${totalWrong}</div>
      </div>
      <div id="stats-go-exams-tab" class="kpi-card is-clickable" title="点击查看考试成绩走势">
        <div class="kpi-head"><span class="muted-text">正式考试表现</span><span class="kpi-icon">${iconSvg("clock", 15)}</span></div>
        <div class="kpi-val" style="color:var(--accent-fg);">${avgExam !== null ? `${avgExam} 分` : `${examTrend.length} 场`}</div>
        <div class="kpi-sub">${examTrend.length ? `已考 ${examTrend.length} 场 · 最高 ${maxExam} 分 →` : "暂无正式考试记录"}</div>
      </div>
    </div>
  `;
};

const renderHotWrongSectionHtml = (hotList, selectedBankId, isAdmin = false) => {
  const bankMap = new Map();
  hotList.forEach((it) => { if (!bankMap.has(it.bankId)) bankMap.set(it.bankId, it.bankName); });
  const visible = selectedBankId ? hotList.filter((i) => i.bankId === selectedBankId) : hotList;
  const body = !hotList.length
    ? `<div class="empty-state" style="margin:12px auto;"><div class="empty-state-icon">${iconSvg("check", 20)}</div><strong style="font-size:0.875rem;">暂无高频错题</strong><p class="muted-text" style="margin:0;">同学们开始刷题后将自动汇总高错误率题目。</p></div>`
    : `<div class="search-list" style="margin-top:12px;">
        ${visible.map((item, idx) => `
          <div class="hot-row">
            <div style="flex:1;min-width:220px;">
              <div class="row-gap">
                <span class="badge bad">#${idx + 1} 错 ${item.wrongCount} 次 · 错误率 ${item.wrongRate}%</span>
                <span class="type-pill" data-qtype="${escapeHtml(item.type)}">${TYPE_LABELS[item.type] || "其他"}</span>
                <span class="bank-pill">${escapeHtml(item.bankName)}</span>
              </div>
              <div style="margin-top:6px;font-weight:600;">${escapeHtml(item.title)}</div>
            </div>
            <div class="row-gap" style="gap:6px;flex-wrap:nowrap;">
              <button type="button" class="btn ghost tiny js-practice-hot" data-bank="${escapeHtml(item.bankId)}">刷同库错题</button>
              ${isAdmin ? `<button type="button" class="btn ghost-danger tiny js-del-hot" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">移除</button>` : ""}
            </div>
          </div>
        `).join("")}
      </div>`;

  return `
    <section class="panel">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <div>
          <h3 style="margin:0;font-size:1rem;">全班高频易错题 Top ${hotList.length || 0}</h3>
          <span class="muted-text">汇总公开题库中答错最多的题目，可按学院/专业/年级/班级筛选</span>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <div id="stats-hot-org-filter"></div>
          ${hotList.length && bankMap.size > 1 ? `
            <select id="stats-hot-bank">
              <option value="">全部题库 (${hotList.length})</option>
              ${[...bankMap.entries()].map(([id, name]) => `<option value="${escapeHtml(id)}" ${id === selectedBankId ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}
            </select>
          ` : ""}
          ${isAdmin && hotList.length ? '<button type="button" id="stats-hot-clear" class="btn ghost-danger tiny">重置错题榜</button>' : ""}
          ${hotList.length ? `<button type="button" id="stats-hot-start" class="btn primary tiny">${iconSvg("play", 13)}<span>专项攻克高频错题</span></button>` : ""}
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
    detail.timeSummary = { today: sumLocalBucket(detail.heatmapDays.slice(-1)), week: sumLocalBucket(detail.heatmapDays.slice(-7)), month: sumLocalBucket(detail.heatmapDays.slice(-30)), allTime: sumLocalBucket(detail.heatmapDays), currentStreakDays: 0, bestStreakDays: 0, avgSecPerQuestion: 0, avgSessionSeconds: 0 };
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
  const statusLabel = user ? `${escapeHtml(user.nickname)}（云端同步）` : "管理员本地记录";
  const showPersonal = Boolean(user || isAdmin);
  let activeTab = ["overview", "banks", "types", "exams"].includes(ctx.routeParams?.tab) ? ctx.routeParams.tab : "overview";
  let rangeDays = 30;
  let selectedHotBank = "";
  const expandedBanks = new Set();

  const startHotPractice = (bankId) => {
    const targetBank = bankId || hotList[0]?.bankId;
    if (!targetBank) return;
    onSelectBank?.(targetBank);
    onNavigate?.("practice", { mode: "hotWrong", hotIds: hotList.filter((i) => i.bankId === targetBank).map((i) => i.questionId) });
  };

  const renderTrendCardInner = (slice, activeIdx) => `
    <div class="row-gap" style="justify-content:space-between;">
      <div class="row-gap"><h2 style="margin:0;font-size:1.0625rem;">每日刷题量与正确率双轴趋势</h2><span class="badge">${statusLabel}</span></div>
      <div class="seg-row cols-2" style="width:auto;min-width:156px;">
        ${[14, 30].map((r) => `<button type="button" class="theme-seg-btn ${rangeDays === r ? "active" : ""} js-stats-range" data-range="${r}">近 ${r} 天</button>`).join("")}
      </div>
    </div>
    <div id="stats-day-detail" class="chart-tip-row">
      <span>${escapeHtml(formatDaySummary(slice[activeIdx]))}</span>
      <span><span style="color:var(--accent);font-weight:600;">■</span> 刷题数 · <span style="color:#16a34a;font-weight:600;">●</span> 正确率</span>
    </div>
    ${renderDualTrendSvgHtml(days, rangeDays, activeIdx)}
  `;

  const renderTabBody = (slice, activeIdx) => {
    if (!showPersonal) {
      return `
        <div style="display:flex;flex-direction:column;gap:14px;">
          <section class="panel rank-self-banner">
            <div>
              <strong>登录后查看个人学习统计</strong>
              <span class="muted-text" style="margin-left:8px;">记录刷题量、有效学时、薄弱章节/题型诊断与考试成绩走势。</span>
            </div>
            <div class="row-gap">
              <button type="button" id="stats-guest-ranking" class="btn ghost tiny">查看学习排行榜 →</button>
              <button type="button" id="stats-guest-login" class="btn primary tiny">立即登录</button>
            </div>
          </section>
          <div id="stats-hot-slot">${renderHotWrongSectionHtml(hotList, selectedHotBank, false)}</div>
        </div>
      `;
    }
    if (activeTab === "banks") return renderBankMasteryTabHtml(detail.bankMastery || [], expandedBanks);
    if (activeTab === "types") {
      return `
        <div style="display:flex;flex-direction:column;gap:14px;">
          <section class="panel">
            <div class="row-gap" style="justify-content:space-between;margin-bottom:10px;">
              <div><h3 style="margin:0;font-size:1rem;">各题型能力分布</h3><span class="muted-text">识别薄弱题型，直接发起专项突破练习</span></div>
            </div>
            ${renderTypeMasteryHtml(detail.typeMastery || [])}
          </section>
          <div id="stats-hot-slot">${renderHotWrongSectionHtml(hotList, selectedHotBank, isAdmin)}</div>
        </div>
      `;
    }
    if (activeTab === "exams") return renderExamTrendTabHtml(detail.examTrend || [], user);

    const canClearStats = Boolean(detail.allowUserClearStats);
    return `
      <div style="display:flex;flex-direction:column;gap:14px;">
        ${user ? `<div id="stats-goal-slot">${renderDailyGoalBarHtml(detail.dailyGoal, detail.timeSummary?.today, { canClearStats })}</div>` : ""}
        ${renderKpiGridHtml({ summary, timeSummary: detail.timeSummary, examTrend: detail.examTrend || [], bankMastery: detail.bankMastery || [] })}
        <section id="stats-trend-slot" class="panel">${renderTrendCardInner(slice, activeIdx)}</section>
        ${renderHeatmapCardHtml(detail.heatmapDays || [])}
      </div>
    `;
  };

  const renderPage = (preserveScroll = false) => {
    const prevScroll = preserveScroll ? (container.querySelector(".qs-pane-body")?.scrollTop || 0) : 0;
    const slice = days.slice(-rangeDays);
    const activeIdx = Math.max(0, slice.length - 1);
    const tabs = [["overview", "学习总览"], ["banks", "科目与章节"], ["types", "题型与错题"], ["exams", "考试走势"]];
    const headHtml = showPersonal ? `
      ${renderTabsHtml({
        items: tabs.map(([k, lbl]) => ({ value: k, label: lbl })),
        activeValue: activeTab,
        dataAttr: "stab",
        btnClass: "stats-tab-btn",
        ariaLabel: "学习统计视图切换"
      })}
      <div class="row-gap" style="gap:6px;">
        <button type="button" id="stats-go-learning" class="qs-btn qs-btn--ghost qs-btn--sm">错题 / 收藏 / 笔记</button>
        <button type="button" id="stats-go-ranking" class="qs-btn qs-btn--soft qs-btn--sm">学习排行榜 →</button>
      </div>
    ` : "";
    container.innerHTML = `
      ${renderPaneHtml({
        headHtml,
        bodyHtml: renderTabBody(slice, activeIdx)
      })}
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
      if (!form) return;
      try {
        const res = await apiRequest("/api/user/daily-goal", { method: "PUT", body: JSON.stringify(form) });
        detail.dailyGoal = res.dailyGoal;
        const slot = container.querySelector("#stats-goal-slot");
        if (slot) { slot.innerHTML = renderDailyGoalBarHtml(detail.dailyGoal, detail.timeSummary?.today, { canClearStats: Boolean(detail.allowUserClearStats) }); bindGoalAndResetEvents(); }
        showToast("每日目标已更新", "ok");
      } catch (err) { showToast(err.message, "bad"); }
    });
    container.querySelector("#stats-reset-daily")?.addEventListener("click", async () => {
      const scopePick = await openConfirmDialog({
        title: "清空学情统计",
        message: "请选择清理范围（仅清空刷题计数、有效学时与热力图，不会删除你的错题本、收藏和笔记）：",
        confirmText: "清空全部学情", cancelText: "仅清今日", threeState: true
      });
      if (scopePick === null) return;
      const scope = scopePick ? "all" : "today";
      try {
        await apiRequest(`/api/user/daily-stats?scope=${scope}`, { method: "DELETE" });
        showToast(scope === "today" ? "已清空今日学情统计" : "已清空全部学情统计", "ok");
        renderStatsView(container, ctx);
      } catch (err) { showToast(err.message, "bad"); }
    });
  };

  const bindTrendEvents = (slice) => {
    container.querySelectorAll(".js-stats-range").forEach((b) => b.addEventListener("click", () => {
      rangeDays = Number(b.dataset.range || 30);
      const nextSlice = days.slice(-rangeDays);
      const slot = container.querySelector("#stats-trend-slot");
      if (slot) { slot.innerHTML = renderTrendCardInner(nextSlice, Math.max(0, nextSlice.length - 1)); bindTrendEvents(nextSlice); }
    }));
    const detailEl = container.querySelector("#stats-day-detail span");
    container.querySelectorAll(".js-dual-col").forEach((el) => {
      const showDay = () => { if (detailEl) detailEl.textContent = formatDaySummary(slice[Number(el.dataset.idx)]); };
      el.addEventListener("mouseenter", showDay);
      el.addEventListener("click", showDay);
    });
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
            hotList = next.hotWrongQuestions || [];
            const slot = container.querySelector("#stats-hot-slot");
            if (slot) { slot.innerHTML = renderHotWrongSectionHtml(hotList, selectedHotBank, isAdmin); bindHotWrongEvents(); }
          } catch (err) { showToast(err.message, "bad"); }
        }
      });
    }
    container.querySelector("#stats-hot-bank")?.addEventListener("change", (e) => {
      selectedHotBank = e.target.value;
      const slot = container.querySelector("#stats-hot-slot");
      if (slot) { slot.innerHTML = renderHotWrongSectionHtml(hotList, selectedHotBank, isAdmin); bindHotWrongEvents(); }
    });
    container.querySelector("#stats-hot-start")?.addEventListener("click", () => startHotPractice(selectedHotBank));
    container.querySelectorAll(".js-practice-hot").forEach((b) => b.addEventListener("click", () => startHotPractice(b.dataset.bank)));
    container.querySelector("#stats-hot-clear")?.addEventListener("click", async () => {
      const ok = await openConfirmDialog({ title: "重置全班错题榜", message: selectedHotBank ? "确定清空所选题库的全班错题聚合统计吗？" : "确定清空全部公开题库的全班错题统计吗？", confirmText: "确认重置", danger: true });
      if (!ok) return;
      try {
        await apiRequest(`/api/admin/wrong-stats${selectedHotBank ? `?bankId=${encodeURIComponent(selectedHotBank)}` : ""}`, { method: "DELETE" });
        showToast("已重置高频错题统计", "ok");
        renderStatsView(container, ctx);
      } catch (err) { showToast(err.message, "bad"); }
    });
    container.querySelectorAll(".js-del-hot").forEach((b) => b.addEventListener("click", async () => {
      const ok = await openConfirmDialog({ title: "移除错题记录", message: "确定从全班高频错题榜中移除该题的累计记录吗？", confirmText: "确认移除", danger: true });
      if (!ok) return;
      try {
        await apiRequest(`/api/admin/wrong-stats?bankId=${encodeURIComponent(b.dataset.bank)}&questionId=${encodeURIComponent(b.dataset.qid)}`, { method: "DELETE" });
        showToast("已移除该题错题统计", "ok");
        renderStatsView(container, ctx);
      } catch (err) { showToast(err.message, "bad"); }
    }));
  };

  const bindPageEvents = (slice) => {
    const modal = container.querySelector("#stats-modal");
    container.querySelectorAll("button[data-stab]").forEach((b) => b.addEventListener("click", () => { activeTab = b.dataset.stab; renderPage(); }));
    container.querySelector("#stats-go-learning")?.addEventListener("click", () => onNavigate?.("learning"));
    container.querySelector("#stats-go-ranking")?.addEventListener("click", () => onNavigate?.("ranking"));
    container.querySelector("#stats-guest-ranking")?.addEventListener("click", () => onNavigate?.("ranking"));
    container.querySelector("#stats-guest-login")?.addEventListener("click", () => onRequireUserLogin?.());
    container.querySelector("#stats-go-exams-tab")?.addEventListener("click", () => { activeTab = "exams"; renderPage(); });
    container.querySelector("#stats-open-subs-modal")?.addEventListener("click", () => openMySubmissionsModal(modal).catch((err) => showToast(err.message, "bad")));
    container.querySelectorAll(".js-stat-exam-detail").forEach((b) => b.addEventListener("click", () => openMySubmissionsModal(modal, b.dataset.sid).catch((err) => showToast(err.message, "bad"))));

    const hmTip = container.querySelector("#hm-day-tip");
    container.querySelectorAll(".hm-cell[data-hm-tip]").forEach((c) => {
      c.addEventListener("mouseenter", () => { if (hmTip) hmTip.textContent = c.dataset.hmTip; });
      c.addEventListener("click", () => { if (hmTip) hmTip.textContent = c.dataset.hmTip; });
    });

    bindGoalAndResetEvents();
    bindTrendEvents(slice);
    bindHotWrongEvents();

    container.querySelectorAll(".js-toggle-chapters").forEach((b) => b.addEventListener("click", () => {
      const id = b.dataset.bank;
      if (expandedBanks.has(id)) expandedBanks.delete(id); else expandedBanks.add(id);
      renderPage(true);
    }));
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
      if (!form) return;
      try {
        const res = await apiRequest(`/api/user/banks/${encodeURIComponent(b.dataset.bank)}/reset`, { method: "POST", body: JSON.stringify(form) });
        if (res.bankData) replaceLocalBankCache(b.dataset.bank, res.bankData);
        showToast("已重置该题库学习进度", "ok");
        renderStatsView(container, { ...ctx, routeParams: { tab: "banks" } });
      } catch (err) { showToast(err.message, "bad"); }
    }));
    container.querySelectorAll(".js-stat-practice").forEach((b) => b.addEventListener("click", () => {
      onSelectBank?.(b.dataset.bank);
      onNavigate?.("practice", { mode: b.dataset.mode || "order" });
    }));
    container.querySelectorAll(".js-stat-chapter").forEach((b) => b.addEventListener("click", () => {
      onSelectBank?.(b.dataset.bank);
      onNavigate?.("practice", { mode: "chapter", chapterFilter: b.dataset.chapter });
    }));
    container.querySelectorAll(".js-stat-type").forEach((b) => b.addEventListener("click", () => {
      const sortedBanks = [...(detail.bankMastery || [])].filter((x) => !x.locked && x.total > 0).sort((a, b2) => b2.done - a.done || b2.total - a.total);
      const targetBank = sortedBanks[0]?.bankId || activeBankId || "";
      if (targetBank) onSelectBank?.(targetBank);
      onNavigate?.("practice", { mode: "type", typeFilter: b.dataset.type });
    }));
  };

  renderPage();
};
