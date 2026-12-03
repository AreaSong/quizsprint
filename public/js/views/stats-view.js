import { apiRequest, escapeHtml, getCloudUser, getLocalDailyStats, showToast, TYPE_LABELS } from "../api.js";
import { openConfirmDialog } from "../dialog.js";
import { iconSvg } from "../icons.js";
import {
  formatDaySummary,
  formatDuration,
  renderBankMasteryTabHtml,
  renderClassOverviewTabHtml,
  renderDualTrendSvgHtml,
  renderExamTrendTabHtml,
  renderHeatmapCardHtml,
  renderTimeBreakdownCardHtml,
  renderTypeMasteryHtml
} from "./stats-charts.js";

const RANK_REVEAL_KEY = "qs_admin_rank_reveal";
const RANK_STEMS = "甲乙丙丁戊己庚辛壬癸";
const RANK_BRANCHES = "子丑寅卯辰巳午未申酉戌亥";
const readRankReveal = () => { try { return localStorage.getItem(RANK_REVEAL_KEY) !== "0"; } catch { return true; } };
const writeRankReveal = (on) => { try { localStorage.setItem(RANK_REVEAL_KEY, on ? "1" : "0"); } catch { /* ignore */ } };
const anonRankName = (i) => (i < 10 ? `${RANK_STEMS[i]}同学` : (i < 22 ? `${RANK_BRANCHES[i - 10]}同学` : `${i + 1}号同学`));

const renderKpiGridHtml = ({ summary, timeSummary, hotList, examTrend, bankMastery, user }) => {
  const m = timeSummary?.month || {};
  const t = timeSummary?.today || {};
  const w = timeSummary?.week || {};
  const totalMastered = bankMastery.reduce((s, b) => s + Number(b.masteredCount || 0), 0);
  const totalWrong = bankMastery.reduce((s, b) => s + Number(b.wrongCount || 0), 0);
  const avgExam = examTrend.length ? Math.round((examTrend.reduce((s, e) => s + e.score, 0) / examTrend.length) * 10) / 10 : null;
  const maxExam = examTrend.length ? Math.max(...examTrend.map((e) => e.score)) : 0;

  return `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-head"><span class="muted-text">近 30 天刷题量</span><span class="kpi-icon">${iconSvg("book", 15)}</span></div>
        <div class="kpi-val">${summary.total30} <span class="muted-text" style="font-size:0.8125rem;font-weight:500;">题</span></div>
        <div class="kpi-sub">今日 ${summary.todayCount} 题 · 连续 ${timeSummary?.currentStreakDays ?? summary.streakDays} 天 (最长 ${timeSummary?.bestStreakDays ?? summary.streakDays} 天)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-head"><span class="muted-text">近 30 天有效学时</span><span class="kpi-icon">${iconSvg("clock", 15)}</span></div>
        <div class="kpi-val" style="color:var(--accent-fg);">${formatDuration(m.seconds || 0)}</div>
        <div class="kpi-sub">今日 ${formatDuration(t.seconds || 0)} · 近7天 ${formatDuration(w.seconds || 0)} · 均题 ${timeSummary?.avgSecPerQuestion || 0} 秒</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-head"><span class="muted-text">综合正确率</span><span class="kpi-icon">${iconSvg("check", 15)}</span></div>
        <div class="kpi-val" style="color:var(--ok);">${summary.rate30}%</div>
        <div class="kpi-sub">累计答对 ${summary.correct30}/${summary.total30} · 斩题 ${totalMastered} · 错题 ${totalWrong}</div>
      </div>
      <div id="stats-go-exams-tab" class="kpi-card is-clickable" title="查看考试走势与成绩档案">
        <div class="kpi-head"><span class="muted-text">${user ? "正式考试表现" : "全班高频易错题"}</span><span class="kpi-icon">${iconSvg(user ? "clock" : "alert", 15)}</span></div>
        <div class="kpi-val" style="color:${user ? "var(--accent-fg)" : "var(--bad)"};">${user ? (avgExam !== null ? `${avgExam} 分` : `${examTrend.length} 场`) : `${hotList.length} 道`}</div>
        <div class="kpi-sub">${user ? (examTrend.length ? `已考 ${examTrend.length} 场 · 最高 ${maxExam} 分 →` : "暂无正式考试记录") : (hotList.length ? `最高错误率 ${hotList[0].wrongRate}%` : "暂无聚合错题")}</div>
      </div>
    </div>
  `;
};

const renderLeaderboardHtml = (leaderboard, user, revealNames) => {
  const maxAns = Math.max(1, ...leaderboard.map((u) => Number(u.totalAnswered || 0)));
  if (!leaderboard.length) return '<p class="muted-text" style="margin:0;">暂无排行数据，快去注册学员账号刷题吧！</p>';
  let anonIdx = 0;
  return `
    <div class="rank-list">
      ${leaderboard.map((u, i) => {
        const isMe = Boolean(user?.id && u.id === user.id);
        const masked = !revealNames && u.hideLeaderboard && !isMe;
        const name = masked ? anonRankName(anonIdx++) : u.nickname;
        const pct = Math.round((Number(u.totalAnswered || 0) / maxAns) * 100);
        return `
          <div class="rank-row ${isMe ? "is-me" : ""}">
            <div class="row-gap" style="justify-content:space-between;">
              <span class="row-gap" style="gap:6px;">
                <span class="badge ${i === 0 ? "warn" : (i < 3 ? "ok" : "")}">#${i + 1}</span>
                <strong>${escapeHtml(name)}</strong>
                ${isMe ? '<span class="badge">我</span>' : ""}
                ${revealNames && u.hideLeaderboard ? '<span class="badge">隐</span>' : ""}
              </span>
              <span class="muted-text" style="font-variant-numeric:tabular-nums;">${u.totalAnswered} 题 · ${u.rate}%</span>
            </div>
            <div class="rank-track"><span style="width:${pct}%"></span></div>
          </div>
        `;
      }).join("")}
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
      <div class="row-gap" style="justify-content:space-between;">
        <div>
          <h3 style="margin:0;font-size:1rem;">全班高频易错题 Top ${hotList.length || 20}</h3>
          <span class="muted-text">汇总公开题库中答错最多的题目，建议按题库集中攻克</span>
        </div>
        ${hotList.length ? `
          <div class="row-gap">
            ${bankMap.size > 1 ? `
              <select id="stats-hot-bank">
                <option value="">全部题库 (${hotList.length})</option>
                ${[...bankMap.entries()].map(([id, name]) => `<option value="${escapeHtml(id)}" ${id === selectedBankId ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}
              </select>
            ` : ""}
            ${isAdmin ? '<button type="button" id="stats-hot-clear" class="btn ghost-danger tiny">重置错题榜</button>' : ""}
            <button type="button" id="stats-hot-start" class="btn primary tiny">${iconSvg("play", 13)}<span>专项攻克高频错题</span></button>
          </div>
        ` : ""}
      </div>
      ${body}
    </section>
  `;
};

const sumLocalBucket = (arr) => arr.reduce((a, d) => ({
  answered: a.answered + Number(d.answered || 0),
  correct: a.correct + Number(d.correct || 0),
  seconds: a.seconds + Number(d.seconds || 0),
  practiceSeconds: a.practiceSeconds + Number(d.practiceSeconds || 0),
  reciteSeconds: a.reciteSeconds + Number(d.reciteSeconds || 0),
  examSeconds: a.examSeconds + Number(d.examSeconds || 0),
  searchSeconds: a.searchSeconds + Number(d.searchSeconds || 0),
  sessions: a.sessions + Number(d.sessions || 0)
}), { answered: 0, correct: 0, seconds: 0, practiceSeconds: 0, reciteSeconds: 0, examSeconds: 0, searchSeconds: 0, sessions: 0 });

const loadAllStatsData = async (user, isAdmin) => {
  const [baseRes, detailRes] = await Promise.all([
    apiRequest("/api/stats").catch(() => ({ days: [], leaderboard: [], hotWrongQuestions: [] })),
    apiRequest("/api/stats/detail").catch(() => ({ heatmapDays: [], timeSummary: {}, bankMastery: [], typeMastery: [], examTrend: [] }))
  ]);
  const data = baseRes || { days: [], leaderboard: [], hotWrongQuestions: [] };
  const detail = detailRes || { heatmapDays: [], timeSummary: {}, bankMastery: [], typeMastery: [], examTrend: [] };
  if (!user && isAdmin) {
    const localStats = getLocalDailyStats();
    const mapDay = (d) => ({
      date: d.date, answered: 0, correct: 0, seconds: 0,
      practiceSeconds: 0, reciteSeconds: 0, examSeconds: 0, searchSeconds: 0, sessions: 0,
      ...(localStats[d.date] || {})
    });
    data.days = (data.days || []).map(mapDay);
    detail.heatmapDays = (detail.heatmapDays || data.days).map(mapDay);
    detail.timeSummary = {
      today: sumLocalBucket(detail.heatmapDays.slice(-1)),
      week: sumLocalBucket(detail.heatmapDays.slice(-7)),
      month: sumLocalBucket(detail.heatmapDays.slice(-30)),
      allTime: sumLocalBucket(detail.heatmapDays),
      currentStreakDays: 0, bestStreakDays: 0, avgSecPerQuestion: 0, avgSessionSeconds: 0
    };
  }
  return { data, detail };
};

export const renderStatsView = async (container, ctx = {}) => {
  const user = getCloudUser();
  const { isAdmin, activeBankId, onSelectBank, onNavigate } = ctx;
  const { data, detail } = await loadAllStatsData(user, isAdmin);
  const days = detail.heatmapDays?.length ? detail.heatmapDays.slice(-30) : (data.days || []);
  const hotList = data.hotWrongQuestions || [];
  const total30 = days.reduce((s, d) => s + Number(d.answered || 0), 0);
  const correct30 = days.reduce((s, d) => s + Number(d.correct || 0), 0);
  const summary = {
    total30, correct30,
    rate30: total30 ? Math.round((correct30 / total30) * 100) : 0,
    todayCount: days.length ? Number(days[days.length - 1].answered || 0) : 0,
    streakDays: detail.timeSummary?.currentStreakDays || 0
  };
  const statusLabel = user ? `${escapeHtml(user.nickname)}（云端同步）` : (isAdmin ? "管理员本地记录" : "访客模式");

  const canRevealNames = Boolean(isAdmin || user?.userRole === "admin");
  let activeTab = ["overview", "banks", "types", "exams", "class"].includes(ctx.routeParams?.tab) ? ctx.routeParams.tab : "overview";
  let rangeDays = 30;
  let timeBucket = "month";
  let selectedHotBank = "";
  let revealNames = canRevealNames && readRankReveal();
  const expandedBanks = new Set();

  const startHotPractice = (bankId) => {
    const targetBank = bankId || hotList[0]?.bankId;
    if (!targetBank) return;
    onSelectBank?.(targetBank);
    onNavigate?.("practice", { mode: "hotWrong", hotIds: hotList.filter((i) => i.bankId === targetBank).map((i) => i.questionId) });
  };

  const renderTabBody = (slice, activeIdx) => {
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
          ${renderHotWrongSectionHtml(hotList, selectedHotBank, isAdmin)}
        </div>
      `;
    }
    if (activeTab === "exams") return renderExamTrendTabHtml(detail.examTrend || [], user);
    if (activeTab === "class") return renderClassOverviewTabHtml(detail.classOverview);

    return `
      <div style="display:flex;flex-direction:column;gap:14px;">
        ${renderKpiGridHtml({ summary, timeSummary: detail.timeSummary, hotList, examTrend: detail.examTrend || [], bankMastery: detail.bankMastery || [], user })}
        ${renderTimeBreakdownCardHtml(detail.timeSummary, timeBucket)}
        ${renderHeatmapCardHtml(detail.heatmapDays || [])}
        <div class="stats-grid">
          <section class="panel">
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
          </section>
          <aside class="panel">
            <div class="rank-head">
              <h3 style="margin:0;font-size:1rem;">同学刷题排行榜</h3>
              <span class="rank-head-meta muted-text" style="font-size:0.75rem;">
                ${canRevealNames ? `<button type="button" id="stats-rank-reveal" class="btn ghost tiny rank-reveal-btn ${revealNames ? "is-on" : ""}" title="${revealNames ? "隐藏真实姓名" : "显示真实姓名"}">${iconSvg(revealNames ? "eye" : "eyeOff", 14)}</button>` : ""}
                ${(data.leaderboard || []).length} 人
              </span>
            </div>
            ${renderLeaderboardHtml(data.leaderboard || [], user, revealNames)}
          </aside>
        </div>
        ${renderHotWrongSectionHtml(hotList, selectedHotBank, isAdmin)}
      </div>
    `;
  };

  const renderPage = () => {
    const slice = days.slice(-rangeDays);
    const activeIdx = Math.max(0, slice.length - 1);
    const tabs = [["overview", "总览与趋势"], ["banks", "科目与章节"], ["types", "题型能力"], ["exams", "考试走势"]];
    if (canRevealNames) tabs.push(["class", "全班学情"]);
    container.innerHTML = `
      <div class="view-scroll" style="padding-right:4px;">
        <div style="display:flex;flex-direction:column;gap:14px;">
          <div class="stats-subbar">
            <div class="stats-tab-group">
              ${tabs.map(([k, lbl]) => `<button type="button" class="stats-tab-btn ${activeTab === k ? "active" : ""}" data-stab="${k}">${lbl}</button>`).join("")}
            </div>
            <div class="row-gap">
              ${user ? `<button type="button" id="stats-go-learning" class="btn ghost tiny">错题/收藏/笔记 →</button>` : ""}
            </div>
          </div>
          ${renderTabBody(slice, activeIdx)}
        </div>
      </div>
    `;
    bindPageEvents(slice);
  };

  const bindPageEvents = (slice) => {
    container.querySelectorAll("button[data-stab]").forEach((b) => b.addEventListener("click", () => { activeTab = b.dataset.stab; renderPage(); }));
    container.querySelector("#stats-go-learning")?.addEventListener("click", () => onNavigate?.("learning", { tab: "wrong" }));
    container.querySelector("#stats-go-exams-tab")?.addEventListener("click", () => { if (user) { activeTab = "exams"; renderPage(); } });
    container.querySelector("#stats-open-subs-modal")?.addEventListener("click", () => onNavigate?.("exams", { openMySubs: true }));
    container.querySelectorAll(".js-time-bucket").forEach((b) => b.addEventListener("click", () => { timeBucket = b.dataset.bucket; renderPage(); }));
    container.querySelectorAll(".js-stats-range").forEach((b) => b.addEventListener("click", () => { rangeDays = Number(b.dataset.range || 30); renderPage(); }));

    const hmTip = container.querySelector("#hm-day-tip");
    container.querySelectorAll(".hm-cell[data-hm-tip]").forEach((c) => {
      c.addEventListener("mouseenter", () => { if (hmTip) hmTip.textContent = c.dataset.hmTip; });
      c.addEventListener("click", () => { if (hmTip) hmTip.textContent = c.dataset.hmTip; });
    });

    const detailEl = container.querySelector("#stats-day-detail span");
    container.querySelectorAll(".js-dual-col").forEach((el) => {
      const showDay = () => { if (detailEl) detailEl.textContent = formatDaySummary(slice[Number(el.dataset.idx)]); };
      el.addEventListener("mouseenter", showDay);
      el.addEventListener("click", showDay);
    });

    container.querySelector("#stats-rank-reveal")?.addEventListener("click", () => { revealNames = !revealNames; writeRankReveal(revealNames); renderPage(); });
    container.querySelectorAll(".js-toggle-chapters").forEach((b) => b.addEventListener("click", () => {
      const id = b.dataset.bank;
      if (expandedBanks.has(id)) expandedBanks.delete(id); else expandedBanks.add(id);
      renderPage();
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
      const targetBank = activeBankId || detail.bankMastery?.[0]?.bankId || "";
      if (targetBank) onSelectBank?.(targetBank);
      onNavigate?.("practice", { mode: "type", typeFilter: b.dataset.type });
    }));

    container.querySelector("#stats-hot-bank")?.addEventListener("change", (e) => { selectedHotBank = e.target.value; renderPage(); });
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

  renderPage();
};
