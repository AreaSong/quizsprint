import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { getEggSnapshot } from "../../features/easter/easter-catalog.js";
import { iconSvg } from "../../ui/icons.js";
import { mountCascadeOrgFilter } from "../../ui/org-picker.js";
import { renderAvatarCircle } from "../../features/shell/site-shell.js";
import { renderEmptyStateHtml, renderSegmentedHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { hydrateLearningRailCounts, renderLearningTopHeadHtml, syncLearningUrlTab } from "./learning-hub-bar.js";
import { formatDuration } from "./stats-charts.js";
import { renderHotWrongSectionHtml } from "./stats-tabs.js";

const RANK_REVEAL_KEY = "qs_admin_rank_reveal";
const RANK_STEMS = "甲乙丙丁戊己庚辛壬癸";
const RANK_BRANCHES = "子丑寅卯辰巳午未申酉戌亥";
const readRankReveal = () => storageGet(RANK_REVEAL_KEY, "1") !== "0";
const writeRankReveal = (on) => { storageSet(RANK_REVEAL_KEY, on ? "1" : "0"); };
const anonRankName = (i) => (i < 10 ? `${RANK_STEMS[i]}同学` : (i < 22 ? `${RANK_BRANCHES[i - 10]}同学` : `${i + 1}号同学`));

const PERIODS = [["all", "总榜"], ["week", "近 7 天"], ["today", "今日"]];
const SORTS = [
  ["composite", "综合"],
  ["answered", "刷题量"],
  ["seconds", "有效学时"],
  ["rate", "正确率"],
  ["mastered", "斩题数"],
  ["exam", "考试均分"]
];

const compositeScore = (u) =>
  Number(u.totalAnswered || 0) * 2 + Math.floor(Number(u.totalSeconds || 0) / 30) + Number(u.masteredCount || 0) * 3 + Math.round(Number(u.avgExamScore || 0));

const sortLeaderboard = (rows, sortBy) => [...rows].sort((a, b) => {
  if (sortBy === "answered") return (b.totalAnswered - a.totalAnswered) || (b.totalSeconds - a.totalSeconds);
  if (sortBy === "seconds") return (b.totalSeconds - a.totalSeconds) || (b.totalAnswered - a.totalAnswered);
  if (sortBy === "rate") return ((b.totalAnswered > 0 ? b.rate : -1) - (a.totalAnswered > 0 ? a.rate : -1)) || (b.totalAnswered - a.totalAnswered);
  if (sortBy === "mastered") return (b.masteredCount - a.masteredCount) || (b.totalAnswered - a.totalAnswered);
  if (sortBy === "exam") return (b.avgExamScore - a.avgExamScore) || (b.examCount - a.examCount) || (b.totalAnswered - a.totalAnswered);
  return (compositeScore(b) - compositeScore(a)) || (b.totalAnswered - a.totalAnswered) || (b.totalSeconds - a.totalSeconds);
});

const buildGapHint = (me, prev, idx, sortBy) => {
  if (idx === 0) return "当前稳居榜首";
  if (!me || !prev) return "";
  if (sortBy === "answered" && prev.totalAnswered > me.totalAnswered) return `距上一名差 ${prev.totalAnswered - me.totalAnswered} 题`;
  if (sortBy === "seconds" && prev.totalSeconds > me.totalSeconds) return `距上一名差 ${formatDuration(prev.totalSeconds - me.totalSeconds)}`;
  if (sortBy === "rate" && prev.rate > me.rate) return `距上一名差 ${prev.rate - me.rate}%`;
  if (sortBy === "mastered" && prev.masteredCount > me.masteredCount) return `距上一名差 ${prev.masteredCount - me.masteredCount} 道斩题`;
  if (sortBy === "exam" && prev.avgExamScore > me.avgExamScore) return `距上一名差 ${(prev.avgExamScore - me.avgExamScore).toFixed(1)} 分`;
  const cGap = compositeScore(prev) - compositeScore(me);
  return cGap > 0 ? `距上一名差 ${cGap} 综合分` : "";
};

const renderCollectorBadgeHtml = (badge) => {
  if (!badge || (badge.tier !== "senior" && badge.tier !== "legend")) return "";
  return `<span class="egg-rank-pill is-${escapeHtml(badge.tier)}" title="彩蛋收集进度 ${badge.unlockedCount}/${badge.totalCount}">${escapeHtml(badge.icon)} ${escapeHtml(badge.label)}</span>`;
};

const renderMyRankStrip = (sorted, user, period, sortBy = "composite", adminSummary = null) => {
  const excluded = adminSummary?.excludedUsers || [];
  const adminNote = adminSummary
    ? `<span class="muted-text" style="font-size:0.75rem;font-variant-numeric:tabular-nums;">全班 ${adminSummary.totalUsers || 0} 人 · 本周活跃 ${adminSummary.activeWeek || 0} · 累计 ${adminSummary.totalAnswered || 0} 题 / ${formatDuration(adminSummary.totalSeconds || 0)}</span>`
    : "";
  const excludedHtml = excluded.length ? `
    <div class="rank-excluded-strip">
      <span class="muted-text" style="font-size:0.75rem;">已移出榜单：</span>
      ${excluded.map((u) => `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-rk-restore" data-uid="${escapeHtml(u.id)}" data-name="${escapeHtml(u.nickname)}">恢复 ${escapeHtml(u.nickname)}</button>`).join("")}
    </div>
  ` : "";

  if (!user) {
    return `
      <div class="rank-strip">
        <div class="row-gap" style="gap:10px;flex-wrap:wrap;">
          <span class="muted-text">访客浏览模式 · 开启隐身的同学已自动匿名</span>
          ${adminNote}
        </div>
        <button type="button" id="rank-go-login" class="qs-btn qs-btn--primary qs-btn--sm">登录参与排名</button>
      </div>
      ${excludedHtml}
    `;
  }
  const idx = sorted.findIndex((u) => u.id === user.id);
  const me = idx >= 0 ? sorted[idx] : null;
  const prev = idx > 0 ? sorted[idx - 1] : null;
  const periodLbl = period === "today" ? "今日" : (period === "week" ? "近 7 天" : "累计");
  const gapHint = buildGapHint(me, prev, idx, sortBy);
  const myBadge = me?.collectorBadge || getEggSnapshot().collector;

  return `
    <div class="rank-strip is-logged">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;min-width:0;">
        ${me ? `<span class="qs-tag qs-tag--ok">我的排名 #${idx + 1}</span>` : '<span class="qs-tag qs-tag--warn">暂未上榜</span>'}
        <strong style="font-size:0.8438rem;">${escapeHtml(me?.nickname || user.nickname || user.username)}</strong>
        ${renderCollectorBadgeHtml(myBadge)}
        ${user.hideLeaderboard ? '<span class="qs-tag qs-tag--warn">已隐身</span>' : ""}
        ${me ? `<span class="muted-text" style="font-size:0.7813rem;font-variant-numeric:tabular-nums;">${periodLbl} ${me.totalAnswered} 题 (${me.rate}%) · ${formatDuration(me.totalSeconds)} · 活跃 ${me.activeDays} 天${gapHint ? ` · ${gapHint}` : ""}</span>` : ""}
        ${adminNote ? `<span class="muted-text" style="opacity:0.45;">|</span>${adminNote}` : ""}
      </div>
      <div class="row-gap" style="gap:6px;flex:none;">
        <button type="button" id="rank-toggle-hide" class="qs-btn qs-btn--sm ${user.hideLeaderboard ? "qs-btn--soft" : "qs-btn--ghost"}">${user.hideLeaderboard ? "取消隐身" : "匿名上榜"}</button>
        <button type="button" id="rank-go-stats" class="qs-btn qs-btn--ghost qs-btn--sm">个人统计 →</button>
      </div>
    </div>
    ${excludedHtml}
  `;
};

export const renderRankingTableHtml = ({ rows = [], user = null, revealNames = false, sortBy = "composite", canManage = false }) => {
  const sorted = sortLeaderboard(rows, sortBy);
  if (!sorted.length) {
    return `<div style="padding:24px;">${renderEmptyStateHtml({ icon: "trophy", title: "暂无排行榜数据", desc: "当前周期还没有同学产生刷题或学时记录。" })}</div>`;
  }
  let anonIdx = 0;
  const maxRef = Math.max(1, ...sorted.map((u) => (sortBy === "seconds" ? u.totalSeconds : (sortBy === "rate" ? u.rate : (sortBy === "mastered" ? u.masteredCount : (sortBy === "exam" ? u.avgExamScore : (sortBy === "answered" ? u.totalAnswered : compositeScore(u))))))));

  return `
    <div class="ranking-table-wrap">
      <table class="data-table ranking-table">
        <thead>
          <tr>
            <th style="width:62px;">排名</th>
            <th>同学</th>
            <th>刷题 / 正确率</th>
            <th>有效学时</th>
            <th>活跃</th>
            <th>斩题</th>
            <th>考试</th>
            <th>今日动态</th>
            ${canManage ? '<th style="width:88px;">管理</th>' : ""}
          </tr>
        </thead>
        <tbody>
          ${sorted.map((u, i) => {
            const isMe = Boolean(user?.id && u.id === user.id);
            const masked = !revealNames && u.hideLeaderboard && !isMe;
            const name = masked ? anonRankName(anonIdx++) : u.nickname;
            const showUsername = !masked && u.username && u.username !== name;
            const curVal = sortBy === "seconds" ? u.totalSeconds : (sortBy === "rate" ? u.rate : (sortBy === "mastered" ? u.masteredCount : (sortBy === "exam" ? u.avgExamScore : (sortBy === "answered" ? u.totalAnswered : compositeScore(u)))));
            const pct = Math.min(100, Math.round((Number(curVal || 0) / maxRef) * 100));
            const modeDetail = `刷题 ${formatDuration(u.practiceSeconds)} · 背题 ${formatDuration(u.reciteSeconds)} · 考试 ${formatDuration(u.examSeconds)} · 搜题 ${formatDuration(u.searchSeconds)}`;
            const rankBadge = i === 0
              ? '<span class="qs-tag qs-tag--warn">#1</span>'
              : (i < 3 ? `<span class="qs-tag qs-tag--ok">#${i + 1}</span>` : `<span class="muted-text" style="font-weight:600;padding-left:4px;">#${i + 1}</span>`);
            return `
              <tr class="${isMe ? "is-me-row" : ""}">
                <td data-label="排名">${rankBadge}</td>
                <td data-label="同学">
                  <div class="row-gap" style="gap:7px;">
                    ${renderAvatarCircle({ nickname: name, avatar: masked ? "" : u.avatar }, { size: 22, fallbackName: name })}
                    <strong>${escapeHtml(name)}</strong>
                    ${showUsername ? `<span class="muted-text" style="font-size:0.75rem;font-variant-numeric:tabular-nums;">(${escapeHtml(u.username)})</span>` : ""}
                    ${!masked ? renderCollectorBadgeHtml(u.collectorBadge) : ""}
                    ${u.groupName ? `<span class="qs-tag" title="${escapeHtml(u.orgPath || u.groupName)}">${escapeHtml(u.groupName)}</span>` : ""}
                    ${isMe ? '<span class="qs-tag qs-tag--accent">我</span>' : ""}
                    ${revealNames && u.hideLeaderboard ? '<span class="qs-tag">隐</span>' : ""}
                  </div>
                  <div class="rank-track" style="margin-top:5px;max-width:140px;"><span style="width:${pct}%"></span></div>
                </td>
                <td data-label="刷题 / 正确率" style="font-variant-numeric:tabular-nums;"><strong>${u.totalAnswered} 题</strong> <span class="muted-text">· ${u.rate}%</span></td>
                <td data-label="有效学时" title="${escapeHtml(modeDetail)}" style="font-variant-numeric:tabular-nums;">
                  <strong>${formatDuration(u.totalSeconds)}</strong>
                  <div class="muted-text" style="font-size:0.72rem;">刷 ${formatDuration(u.practiceSeconds)} · 背 ${formatDuration(u.reciteSeconds)}</div>
                </td>
                <td data-label="活跃" style="font-variant-numeric:tabular-nums;">${u.activeDays || 0} 天</td>
                <td data-label="斩题" style="font-variant-numeric:tabular-nums;">${u.masteredCount || 0} 道</td>
                <td data-label="考试" style="font-variant-numeric:tabular-nums;">${u.examCount ? `${u.examCount} 场 · ${u.avgExamScore} 分` : '<span class="muted-text">-</span>'}</td>
                <td data-label="今日动态" style="font-variant-numeric:tabular-nums;">
                  ${(u.todayAnswered > 0 || u.todaySeconds > 0) ? `<span class="qs-tag qs-tag--ok">+${u.todayAnswered} 题 / ${formatDuration(u.todaySeconds)}</span>` : '<span class="muted-text">-</span>'}
                </td>
                ${canManage ? `<td data-label="管理">${u.canManageRow !== false ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-rk-exclude" data-uid="${escapeHtml(u.id)}" data-name="${escapeHtml(u.nickname)}">屏蔽上榜</button>` : '<span class="muted-text">-</span>'}</td>` : ""}
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    </div>
  `;
};

/** 渲染全班公共视角「排行榜」页面（支持「学习排行 ⇄ 全班易错榜」双视图） */
export const renderRankingView = async (container, ctx = {}) => {
  const { signal } = mountViewScope("ranking");
  const user = getCloudUser();
  const isSuper = Boolean(ctx.isAdmin || user?.userRole === "admin");
  const isAdmin = Boolean(isSuper || ctx.isOrgManager);
  let rankMode = ctx.routeParams?.tab === "hot" ? "hot" : "board";
  let period = "all";
  let sortBy = "composite";
  let orgFilter = "";
  let orgs = [];
  let revealNames = isAdmin && readRankReveal();
  let rows = [];
  let adminSummary = null;
  let hotList = [];
  let hotLoaded = false;
  let selectedHotBank = "";

  const fetchBoard = async () => {
    try {
      const qs = new URLSearchParams({ period, ...(orgFilter ? { orgId: orgFilter } : {}) });
      const res = await apiRequest(`/api/ranking?${qs.toString()}`, { fresh: true });
      rows = res.leaderboard || [];
      orgs = res.orgs || [];
      adminSummary = res.adminSummary || null;
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    }
  };

  const fetchHotWrong = async () => {
    try {
      const q = orgFilter ? `?orgId=${encodeURIComponent(orgFilter)}` : "";
      const res = await apiRequest(`/api/stats${q}`, { fresh: true });
      hotList = res.hotWrongQuestions || [];
      hotLoaded = true;
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    }
  };

  await Promise.all([fetchBoard(), ...(rankMode === "hot" ? [fetchHotWrong()] : [])]);
  if (signal.aborted) return;

  const startHotPractice = (bankId) => {
    const targetBank = bankId || hotList[0]?.bankId;
    if (!targetBank) return;
    ctx.onSelectBank?.(targetBank);
    ctx.onNavigate?.("practice", { mode: "hotWrong", hotIds: hotList.filter((i) => i.bankId === targetBank).map((i) => i.questionId) });
  };

  const toggleExclude = async (uid, name, excluded) => {
    const ok = await openConfirmDialog({
      title: excluded ? "屏蔽该账号上榜" : "恢复该账号上榜",
      message: excluded ? `确定将「${name}」从公开排行榜中移出吗？（仅影响榜单显示，不删除学习数据，随时可恢复）` : `确定恢复「${name}」参与公开排行榜展示吗？`,
      confirmText: excluded ? "屏蔽" : "恢复",
      danger: excluded
    });
    if (!ok || signal.aborted) return;
    try {
      await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/ranking-exclude`, { method: "PUT", body: JSON.stringify({ excluded }) });
      if (signal.aborted) return;
      showToast(excluded ? `已将「${name}」移出排行榜` : `已恢复「${name}」参与排名`, "ok");
      await fetchBoard();
      if (!signal.aborted) updateBodyOnly();
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    }
  };

  const bindHotWrongEvents = () => {
    container.querySelector("#stats-hot-bank")?.addEventListener("change", (e) => {
      selectedHotBank = e.target.value;
      updateBodyOnly();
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
        await fetchHotWrong();
        if (!signal.aborted) updateBodyOnly();
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal });
    container.querySelectorAll(".js-del-hot").forEach((b) => b.addEventListener("click", async () => {
      const ok = await openConfirmDialog({ title: "移除错题记录", message: "确定从全班高频错题榜中移除该题的累计记录吗？", confirmText: "确认移除", danger: true });
      if (!ok || signal.aborted) return;
      try {
        await apiRequest(`/api/admin/wrong-stats?bankId=${encodeURIComponent(b.dataset.bank)}&questionId=${encodeURIComponent(b.dataset.qid)}`, { method: "DELETE" });
        if (signal.aborted) return;
        showToast("已移除该题错题统计", "ok");
        await fetchHotWrong();
        if (!signal.aborted) updateBodyOnly();
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal }));
  };

  const updateBodyOnly = () => {
    const isHot = rankMode === "hot";
    const boardCtrls = container.querySelectorAll(".js-board-only");
    boardCtrls.forEach((el) => { el.hidden = isHot; });
    const stripEl = container.querySelector("#rank-strip-slot");
    const tableEl = container.querySelector("#rank-table-slot");
    const countEl = container.querySelector("#rank-total-count");
    if (isHot) {
      if (stripEl) stripEl.innerHTML = "";
      if (countEl) countEl.textContent = `${hotList.length} 题`;
      if (tableEl) tableEl.innerHTML = `<div class="rank-hot-body">${renderHotWrongSectionHtml(hotList, selectedHotBank, isSuper, true)}</div>`;
      bindHotWrongEvents();
      return;
    }
    const sorted = sortLeaderboard(rows, sortBy);
    if (stripEl) stripEl.innerHTML = renderMyRankStrip(sorted, user, period, sortBy, isAdmin ? adminSummary : null);
    if (tableEl) tableEl.innerHTML = renderRankingTableHtml({ rows, user, revealNames, sortBy, canManage: isAdmin });
    if (countEl) countEl.textContent = `${sorted.length} 人`;
    container.querySelector("#rank-go-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.(), { signal });
    container.querySelector("#rank-go-stats")?.addEventListener("click", () => ctx.onNavigate?.("stats"), { signal });
    container.querySelector("#rank-toggle-hide")?.addEventListener("click", async () => {
      if (!user) return;
      const next = !user.hideLeaderboard;
      try {
        await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ hideLeaderboard: next }) });
        if (signal.aborted) return;
        user.hideLeaderboard = next;
        showToast(next ? "已开启匿名上榜（他人仅见代号）" : "已恢复显示真实昵称", "ok");
        await fetchBoard();
        if (!signal.aborted) updateBodyOnly();
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal });
    container.querySelectorAll(".js-rk-exclude").forEach((b) => b.addEventListener("click", () => toggleExclude(b.dataset.uid, b.dataset.name, true), { signal }));
    container.querySelectorAll(".js-rk-restore").forEach((b) => b.addEventListener("click", () => toggleExclude(b.dataset.uid, b.dataset.name, false), { signal }));
  };

  const modeSegHtml = renderSegmentedHtml({
    items: [{ value: "board", label: "学习排行" }, { value: "hot", label: "全班易错榜" }],
    activeValue: rankMode,
    dataAttr: "rmode",
    ariaLabel: "公共榜单切换"
  });
  const periodSegHtml = renderSegmentedHtml({
    items: PERIODS.map(([k, lbl]) => ({ value: k, label: lbl })),
    activeValue: period,
    dataAttr: "period",
    ariaLabel: "统计周期"
  });
  const sortSegHtml = renderSegmentedHtml({
    items: SORTS.map(([k, lbl]) => ({ value: k, label: lbl })),
    activeValue: sortBy,
    dataAttr: "sort",
    ariaLabel: "排序维度",
    scrollable: true
  });
  const headHtml = renderLearningTopHeadHtml({
    activeKey: "ranking",
    rightHtml: isAdmin
      ? `<button type="button" id="rank-reveal-btn" class="qs-btn qs-btn--sm js-board-only ${revealNames ? "qs-btn--soft" : "qs-btn--ghost"}" title="切换管理员榜单姓名视图">${iconSvg(revealNames ? "eye" : "eyeOff", 14)}<span>${revealNames ? "显示真名" : "预览匿名"}</span></button>`
      : ""
  });
  const filterBarHtml = `
    <div class="learn-subbar">
      <div class="row-gap" style="justify-content:space-between;width:100%;gap:8px;flex-wrap:wrap;">
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
          ${modeSegHtml}
          <span class="js-board-only">${periodSegHtml}</span>
          <div id="rank-org-filter"></div>
          <span id="rank-total-count" class="qs-tag"></span>
        </div>
        <span class="js-board-only">${sortSegHtml}</span>
      </div>
    </div>
  `;
  container.innerHTML = `
    <div class="view-frame">
      ${renderPaneHtml({
        headClass: "learn-pane-head",
        headHtml,
        bodyClass: "qs-pane-body--flush",
        bodyHtml: `${filterBarHtml}<div id="rank-strip-slot"></div><div id="rank-table-slot"></div>`
      })}
    </div>
  `;

  updateBodyOnly();
  hydrateLearningRailCounts(container, signal);
  mountCascadeOrgFilter(container.querySelector("#rank-org-filter"), orgs, {
    value: orgFilter,
    onChange: async (nextOrg) => {
      orgFilter = nextOrg;
      selectedHotBank = "";
      if (rankMode === "hot") await fetchHotWrong();
      else await fetchBoard();
      if (!signal.aborted) updateBodyOnly();
    }
  });
  container.querySelectorAll("button[data-rmode]").forEach((b) => b.addEventListener("click", async () => {
    const next = b.dataset.rmode || "board";
    if (next === rankMode) return;
    rankMode = next;
    syncLearningUrlTab("ranking", rankMode === "hot" ? "hot" : "");
    container.querySelectorAll("button[data-rmode]").forEach((x) => { const on = x.dataset.rmode === rankMode; x.classList.toggle("is-active", on); x.setAttribute("aria-selected", on ? "true" : "false"); });
    if (rankMode === "hot" && !hotLoaded) await fetchHotWrong();
    if (!signal.aborted) updateBodyOnly();
  }, { signal }));
  container.querySelectorAll("button[data-period]").forEach((b) => b.addEventListener("click", async () => {
    period = b.dataset.period || "all";
    container.querySelectorAll("button[data-period]").forEach((x) => { const on = x.dataset.period === period; x.classList.toggle("is-active", on); x.setAttribute("aria-selected", on ? "true" : "false"); });
    await fetchBoard();
    if (!signal.aborted) updateBodyOnly();
  }, { signal }));
  container.querySelectorAll("button[data-sort]").forEach((b) => b.addEventListener("click", () => {
    sortBy = b.dataset.sort || "composite";
    container.querySelectorAll("button[data-sort]").forEach((x) => { const on = x.dataset.sort === sortBy; x.classList.toggle("is-active", on); x.setAttribute("aria-selected", on ? "true" : "false"); });
    updateBodyOnly();
  }, { signal }));
  container.querySelector("#rank-reveal-btn")?.addEventListener("click", () => {
    revealNames = !revealNames;
    writeRankReveal(revealNames);
    const btn = container.querySelector("#rank-reveal-btn");
    if (btn) {
      btn.className = `qs-btn qs-btn--sm js-board-only ${revealNames ? "qs-btn--soft" : "qs-btn--ghost"}`;
      btn.innerHTML = `${iconSvg(revealNames ? "eye" : "eyeOff", 14)}<span>${revealNames ? "显示真名" : "预览匿名"}</span>`;
    }
    updateBodyOnly();
  }, { signal });
};
