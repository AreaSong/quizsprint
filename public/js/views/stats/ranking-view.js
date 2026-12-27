import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { getEggSnapshot } from "../../features/easter/easter-store.js";
import { iconSvg } from "../../ui/icons.js";
import { mountCascadeOrgFilter } from "../../ui/org-picker.js";
import { renderAvatarCircle } from "../../features/shell/site-shell.js";
import { renderEmptyStateHtml, renderSegmentedHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { hydrateLearningRailCounts, renderLearningTopHeadHtml, renderLearningWorkspaceHtml, syncLearningUrlTab } from "./learning-hub-bar.js";
import { formatDuration } from "./stats-charts.js";
import { renderHotWrongSectionHtml } from "./stats-tabs.js";

const RANK_REVEAL_KEY = "qs_admin_rank_reveal";
const RANK_STEMS = "甲乙丙丁戊己庚辛壬癸";
const RANK_BRANCHES = "子丑寅卯辰巳午未申酉戌亥";
const readRankReveal = () => storageGet(RANK_REVEAL_KEY, "1") !== "0";
const writeRankReveal = (on) => { storageSet(RANK_REVEAL_KEY, on ? "1" : "0"); };
const anonRankName = (i) => (i < 10 ? `${RANK_STEMS[i]}同学` : (i < 22 ? `${RANK_BRANCHES[i - 10]}同学` : `${i + 1}号同学`));

const PERIODS = [["all", "总榜"], ["week", "近 7 天"], ["today", "今日"]];

const compositeScore = (u) =>
  Number(u.totalAnswered || 0) * 2 + Math.floor(Number(u.totalSeconds || 0) / 30) + Number(u.masteredCount || 0) * 3 + Math.round(Number(u.avgExamScore || 0));

const sortLeaderboard = (rows, sortBy) => [...rows].sort((a, b) => {
  if (sortBy === "answered") return (b.totalAnswered - a.totalAnswered) || (b.totalSeconds - a.totalSeconds);
  if (sortBy === "seconds") return (b.totalSeconds - a.totalSeconds) || (b.totalAnswered - a.totalAnswered);
  if (sortBy === "rate") return ((b.totalAnswered > 0 ? b.rate : -1) - (a.totalAnswered > 0 ? a.rate : -1)) || (b.totalAnswered - a.totalAnswered);
  if (sortBy === "mastered") return (b.masteredCount - a.masteredCount) || (b.totalAnswered - a.totalAnswered);
  if (sortBy === "exam") return (b.avgExamScore - a.avgExamScore) || (b.examCount - a.examCount) || (b.totalAnswered - a.totalAnswered);
  if (sortBy === "active") return ((b.activeDays || 0) - (a.activeDays || 0)) || (b.totalAnswered - a.totalAnswered);
  if (sortBy === "today") return ((b.todayAnswered || 0) - (a.todayAnswered || 0)) || ((b.todaySeconds || 0) - (a.todaySeconds || 0));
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

const COMPOSITE_FORMULA_TIP = "综合分 = 刷题数×2 + 有效学时(秒)÷30 + 斩题数×3 + 考试均分";

const renderMyRankStrip = (sorted, user, period, sortBy = "composite", adminSummary = null, showManage = false) => {
  const excluded = showManage ? (adminSummary?.excludedUsers || []) : [];
  const excludedHtml = excluded.length ? `
    <div class="rank-excluded-strip">
      <span class="muted-text" style="font-size:0.75rem;">已移出榜单（${excluded.length}）：</span>
      ${excluded.map((u) => `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-rk-restore" data-uid="${escapeHtml(u.id)}" data-name="${escapeHtml(u.nickname)}">恢复 ${escapeHtml(u.nickname)}</button>`).join("")}
    </div>
  ` : "";

  if (showManage) return excludedHtml;
  if (!user) {
    return `
      <div class="rank-strip">
        <span class="muted-text">访客浏览模式 · 开启隐身的同学已自动匿名</span>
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
  const myName = me?.nickname || user.nickname || user.username;

  return `
    <div class="rank-strip is-logged">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;min-width:0;">
        ${me ? `<span class="qs-tag qs-tag--ok">我的排名 #${idx + 1}</span>` : '<span class="qs-tag qs-tag--warn">暂未上榜</span>'}
        <strong class="rk-name-txt" style="font-size:0.8438rem;" title="${escapeHtml(myName)}">${escapeHtml(myName)}</strong>
        ${renderCollectorBadgeHtml(myBadge)}
        ${user.hideLeaderboard ? '<span class="qs-tag qs-tag--warn">已隐身</span>' : ""}
        ${me ? `<span class="muted-text" style="font-size:0.7813rem;font-variant-numeric:tabular-nums;">${periodLbl} ${me.totalAnswered} 题 (${me.rate}%) · ${formatDuration(me.totalSeconds)} · 活跃 ${me.activeDays} 天${gapHint ? ` · <span title="${COMPOSITE_FORMULA_TIP}" style="border-bottom:1px dotted var(--line);cursor:help;">${escapeHtml(gapHint)}</span>` : ""}</span>` : ""}
      </div>
      <div class="row-gap" style="gap:6px;flex:none;">
        <button type="button" id="rank-toggle-hide" class="qs-btn qs-btn--sm ${user.hideLeaderboard ? "qs-btn--soft" : "qs-btn--ghost"}">${user.hideLeaderboard ? "取消隐身" : "匿名上榜"}</button>
      </div>
    </div>
    ${excludedHtml}
  `;
};

export const renderRankingTableHtml = ({ rows = [], user = null, revealNames = false, sortBy = "composite", sortDir = "desc", query = "", canManage = false }) => {
  const activeRows = rows.filter((u) => Number(u.totalAnswered || 0) > 0 || Number(u.totalSeconds || 0) > 0 || Number(u.examCount || 0) > 0);
  const descSorted = sortLeaderboard(activeRows, sortBy);
  if (!descSorted.length) {
    return `<div style="padding:24px;">${renderEmptyStateHtml({ icon: "trophy", title: "暂无排行榜数据", desc: "当前周期还没有同学产生刷题或学时记录。" })}</div>`;
  }
  let anonIdx = 0;
  const enriched = descSorted.map((u, idx) => {
    const isMe = Boolean(user?.id && u.id === user.id);
    const masked = !revealNames && u.hideLeaderboard && !isMe;
    const name = masked ? anonRankName(anonIdx++) : u.nickname;
    const showUsername = Boolean(canManage && revealNames && !masked && u.username && u.username !== name);
    return { u, rank: idx + 1, isMe, masked, name, showUsername };
  });
  const kw = String(query || "").trim().toLowerCase();
  const matched = kw
    ? enriched.filter((r) => `${r.name} ${r.showUsername ? r.u.username : ""} ${r.u.groupName || ""}`.toLowerCase().includes(kw))
    : enriched;
  if (!matched.length) {
    return `<div style="padding:24px;">${renderEmptyStateHtml({ icon: "search", title: "未找到匹配的同学", desc: "换个昵称、账号或清空搜索条件试试。" })}</div>`;
  }
  const displayRows = sortDir === "asc" ? [...matched].reverse() : matched;

  const thSort = (key, label, width = "") => {
    const isAct = sortBy === key;
    const arr = isAct ? (sortDir === "asc" ? "↑" : "↓") : "⇅";
    const tip = isAct ? `点击切换为${sortDir === "asc" ? "降序" : "升序"}` : `按${label}排序`;
    return `<th${width ? ` style="width:${width};"` : ""}><button type="button" class="rk-th-btn js-rk-th-sort ${isAct ? "is-active" : ""}" data-sort="${key}" title="${tip}">${label}<span class="rk-sort-arr ${isAct ? "" : "is-idle"}">${arr}</span></button></th>`;
  };

  return `
    <div class="ranking-table-wrap">
      <table class="data-table ranking-table">
        <thead>
          <tr>
            ${thSort("composite", "排名", "68px")}
            <th>同学</th>
            ${thSort("answered", "刷题量")}
            ${thSort("rate", "正确率")}
            ${thSort("seconds", "有效学时")}
            ${thSort("active", "活跃")}
            ${thSort("mastered", "斩题")}
            ${thSort("exam", "考试")}
            ${thSort("today", "今日动态")}
            ${canManage ? '<th style="width:88px;">管理</th>' : ""}
          </tr>
        </thead>
        <tbody>
          ${displayRows.map(({ u, rank, isMe, masked, name, showUsername }) => {
            const modeDetail = `刷题 ${formatDuration(u.practiceSeconds)} · 背题 ${formatDuration(u.reciteSeconds)} · 考试 ${formatDuration(u.examSeconds)} · 搜题 ${formatDuration(u.searchSeconds)}`;
            const hasSubTime = u.practiceSeconds > 0 || u.reciteSeconds > 0;
            const cScore = compositeScore(u);
            const rankTip = `综合分 ${cScore}（${COMPOSITE_FORMULA_TIP}）`;
            const rankBadge = rank <= 3
              ? `<span class="rk-medal is-${rank}" title="${rankTip}">#${rank}</span>`
              : `<span class="muted-text" style="font-weight:600;padding-left:6px;cursor:help;" title="${rankTip}">#${rank}</span>`;
            return `
              <tr class="${isMe ? "is-me-row" : ""}">
                <td data-label="排名">${rankBadge}</td>
                <td data-label="同学">
                  <div class="row-gap" style="gap:6px;flex-wrap:nowrap;">
                    ${renderAvatarCircle({ nickname: name, avatar: masked ? "" : u.avatar }, { size: 22, fallbackName: name, lazy: true })}
                    <strong class="rk-name-txt" title="${escapeHtml(name)}">${escapeHtml(name)}</strong>
                    ${showUsername ? `<span class="muted-text" style="font-size:0.74rem;font-variant-numeric:tabular-nums;white-space:nowrap;">(${escapeHtml(u.username)})</span>` : ""}
                    ${!masked ? renderCollectorBadgeHtml(u.collectorBadge) : ""}
                    ${u.groupName ? `<span class="qs-tag" title="${escapeHtml(u.orgPath || u.groupName)}">${escapeHtml(u.groupName)}</span>` : ""}
                    ${isMe ? '<span class="qs-tag qs-tag--accent">我</span>' : ""}
                    ${canManage && revealNames && u.hideLeaderboard ? '<span class="qs-tag qs-tag--warn">已隐身</span>' : ""}
                  </div>
                </td>
                <td data-label="刷题量" class="${sortBy === "answered" ? "is-sort-col" : ""}" style="font-variant-numeric:tabular-nums;">${u.totalAnswered > 0 ? `<strong>${u.totalAnswered} 题</strong>` : '<span class="muted-text">0 题</span>'}</td>
                <td data-label="正确率" class="${sortBy === "rate" ? "is-sort-col" : ""}" style="font-variant-numeric:tabular-nums;">${u.totalAnswered > 0 ? `<strong>${u.rate}%</strong>` : '<span class="muted-text">-</span>'}</td>
                <td data-label="有效学时" class="${sortBy === "seconds" ? "is-sort-col" : ""}" title="${escapeHtml(modeDetail)}" style="font-variant-numeric:tabular-nums;">
                  ${u.totalSeconds > 0 ? `<strong>${formatDuration(u.totalSeconds)}</strong>${hasSubTime ? `<div class="muted-text" style="font-size:0.72rem;">刷 ${formatDuration(u.practiceSeconds)} · 背 ${formatDuration(u.reciteSeconds)}</div>` : ""}` : '<span class="muted-text">-</span>'}
                </td>
                <td data-label="活跃" class="${sortBy === "active" ? "is-sort-col" : ""}" style="font-variant-numeric:tabular-nums;">${u.activeDays > 0 ? `${u.activeDays} 天` : '<span class="muted-text">-</span>'}</td>
                <td data-label="斩题" class="${sortBy === "mastered" ? "is-sort-col" : ""}" style="font-variant-numeric:tabular-nums;">${u.masteredCount > 0 ? `${u.masteredCount} 道` : '<span class="muted-text">-</span>'}</td>
                <td data-label="考试" class="${sortBy === "exam" ? "is-sort-col" : ""}" style="font-variant-numeric:tabular-nums;">${u.examCount ? `${u.examCount} 场 · ${u.avgExamScore} 分` : '<span class="muted-text">-</span>'}</td>
                <td data-label="今日动态" class="${sortBy === "today" ? "is-sort-col" : ""}" style="font-variant-numeric:tabular-nums;">
                  ${(u.todayAnswered > 0 || u.todaySeconds > 0) ? `<span class="rk-today-val">+${u.todayAnswered} 题 · ${formatDuration(u.todaySeconds)}</span>` : '<span class="muted-text">-</span>'}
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
  const { signal, onCleanup } = mountViewScope("ranking");
  const user = getCloudUser();
  const isSuper = Boolean(ctx.isAdmin || user?.userRole === "admin");
  const isAdmin = Boolean(isSuper || ctx.isOrgManager);
  const inAdminView = Boolean(ctx.routeParams?.admin === "1" && isAdmin);
  let rankMode = ctx.routeParams?.tab === "hot" ? "hot" : "board";
  let period = "all";
  let sortBy = "composite";
  let sortDir = "desc";
  let searchQuery = "";
  let orgFilter = "";
  let orgs = [];
  let revealNames = inAdminView && readRankReveal();
  let rows = [];
  let adminSummary = null;
  let hotList = [];
  let hotLoaded = false;
  let selectedHotBank = "";

  const fetchBoard = async (fresh = false) => {
    try {
      const qs = new URLSearchParams({ period, ...(orgFilter ? { orgId: orgFilter } : {}) });
      const res = await apiRequest(`/api/ranking?${qs.toString()}`, { fresh });
      rows = res.leaderboard || [];
      orgs = res.orgs || [];
      adminSummary = res.adminSummary || null;
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    }
  };

  const fetchHotWrong = async (fresh = false) => {
    try {
      const q = orgFilter ? `?orgId=${encodeURIComponent(orgFilter)}` : "";
      const res = await apiRequest(`/api/stats${q}`, { fresh });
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
      await fetchBoard(true);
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
        await fetchHotWrong(true);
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
        await fetchHotWrong(true);
        if (!signal.aborted) updateBodyOnly();
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal }));
  };

  const applySortBy = (nextSort) => {
    const key = nextSort || "composite";
    if (sortBy === key) sortDir = sortDir === "desc" ? "asc" : "desc";
    else { sortBy = key; sortDir = "desc"; }
    updateBodyOnly();
  };

  const updateBodyOnly = () => {
    const isHot = rankMode === "hot";
    container.querySelectorAll(".js-board-only").forEach((el) => { el.hidden = isHot; });
    const revBtn = container.querySelector("#rank-reveal-btn");
    if (revBtn) revBtn.hidden = isHot || !inAdminView;
    const hotRightEl = container.querySelector("#rank-hot-right");
    const stripEl = container.querySelector("#rank-strip-slot");
    const tableEl = container.querySelector("#rank-table-slot");
    const sumEl = container.querySelector("#learn-ranking-summary");
    if (isHot) {
      const bankMap = new Map();
      hotList.forEach((it) => { if (!bankMap.has(it.bankId)) bankMap.set(it.bankId, it.bankName); });
      if (hotRightEl) {
        hotRightEl.hidden = false;
        hotRightEl.innerHTML = `
          ${hotList.length && bankMap.size > 1 ? `
            <select id="stats-hot-bank" class="learn-filter-select">
              <option value="">全部题库 (${hotList.length})</option>
              ${[...bankMap.entries()].map(([id, name]) => `<option value="${escapeHtml(id)}" ${id === selectedHotBank ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}
            </select>
          ` : ""}
          ${isSuper && inAdminView && hotList.length ? '<button type="button" id="stats-hot-clear" class="qs-btn qs-btn--danger-ghost qs-btn--sm">重置错题榜</button>' : ""}
          ${hotList.length ? `<button type="button" id="stats-hot-start" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("play", 13)}<span>专项攻克</span></button>` : ""}
        `;
      }
      if (stripEl) stripEl.innerHTML = "";
      if (sumEl) sumEl.textContent = hotList.length ? `Top ${hotList.length} 道高频易错题` : "暂无高频错题";
      if (tableEl) tableEl.innerHTML = `<div class="rank-hot-body">${renderHotWrongSectionHtml(hotList, selectedHotBank, isSuper && inAdminView, true, { hideHeader: true })}</div>`;
      bindHotWrongEvents();
      return;
    }
    if (hotRightEl) { hotRightEl.hidden = true; hotRightEl.innerHTML = ""; }
    const activeRows = rows.filter((u) => Number(u.totalAnswered || 0) > 0 || Number(u.totalSeconds || 0) > 0 || Number(u.examCount || 0) > 0);
    const sorted = sortLeaderboard(activeRows, sortBy);
    if (stripEl) stripEl.innerHTML = renderMyRankStrip(sorted, user, period, sortBy, inAdminView ? adminSummary : null, inAdminView);
    if (tableEl) tableEl.innerHTML = renderRankingTableHtml({ rows: activeRows, user, revealNames: inAdminView && revealNames, sortBy, sortDir, query: searchQuery, canManage: inAdminView });
    if (sumEl) {
      const act = adminSummary?.activeWeek ? ` · 本周活跃 ${adminSummary.activeWeek}` : "";
      const exCnt = inAdminView ? (adminSummary?.excludedUsers?.length || 0) : 0;
      sumEl.textContent = `${sorted.length} 人上榜${act}${exCnt ? ` · 已屏蔽 ${exCnt} 人` : ""}`;
    }
    container.querySelector("#rank-go-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.(), { signal });
    container.querySelectorAll(".js-rk-th-sort").forEach((b) => b.addEventListener("click", () => applySortBy(b.dataset.sort), { signal }));
    container.querySelector("#rank-toggle-hide")?.addEventListener("click", async () => {
      if (!user) return;
      const next = !user.hideLeaderboard;
      try {
        await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ hideLeaderboard: next }) });
        if (signal.aborted) return;
        user.hideLeaderboard = next;
        showToast(next ? "已开启匿名上榜（他人仅见代号）" : "已恢复显示真实昵称", "ok");
        await fetchBoard(true);
        if (!signal.aborted) updateBodyOnly();
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal });
    container.querySelectorAll(".js-rk-exclude").forEach((b) => b.addEventListener("click", () => toggleExclude(b.dataset.uid, b.dataset.name, true), { signal }));
    container.querySelectorAll(".js-rk-restore").forEach((b) => b.addEventListener("click", () => toggleExclude(b.dataset.uid, b.dataset.name, false), { signal }));
  };

  const modeSegHtml = `
    <div class="stats-micro-tabs" role="tablist" aria-label="公共榜单切换">
      <button type="button" class="stats-micro-btn ${rankMode === "board" ? "is-active" : ""}" data-rmode="board" aria-selected="${rankMode === "board"}">学习排行</button>
      <button type="button" class="stats-micro-btn ${rankMode === "hot" ? "is-active" : ""}" data-rmode="hot" aria-selected="${rankMode === "hot"}">全班易错榜</button>
    </div>
  `;
  const periodSegHtml = renderSegmentedHtml({
    items: PERIODS.map(([k, lbl]) => ({ value: k, label: lbl })),
    activeValue: period,
    dataAttr: "period",
    ariaLabel: "统计周期"
  });
  const rightHtml = `
    <div class="row-gap" style="gap:8px;">
      ${modeSegHtml}
      ${inAdminView ? `<button type="button" id="rank-reveal-btn" class="qs-btn qs-btn--sm ${revealNames ? "qs-btn--soft" : "qs-btn--ghost"}" title="切换管理员榜单姓名视图">${iconSvg(revealNames ? "eye" : "eyeOff", 14)}<span>${revealNames ? "显示真名" : "预览匿名"}</span></button>` : ""}
    </div>
  `;
  const headHtml = inAdminView
    ? `<div class="learn-pane-heading"><h2 class="learn-pane-title">榜单管理</h2><span id="learn-ranking-summary" class="learn-pane-sub"></span></div><div class="learn-top-right">${rightHtml}</div>`
    : renderLearningTopHeadHtml({ activeKey: "ranking", rightHtml });
  const filterBarHtml = `
    <div class="learn-subbar rk-subbar">
      <div class="row-gap" style="justify-content:space-between;width:100%;gap:8px;flex-wrap:wrap;">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <span class="js-board-only">${periodSegHtml}</span>
          <div id="rank-org-filter"></div>
        </div>
        <div class="learn-search-wrap rk-search-wrap js-board-only">
          <span class="learn-search-ico" aria-hidden="true">${iconSvg("search", 13)}</span>
          <input id="rank-search-input" type="text" value="${escapeHtml(searchQuery)}" placeholder="${inAdminView ? "搜同学昵称 / 账号 / 班级..." : "搜同学昵称 / 班级..."}" autocomplete="off">
          <button type="button" id="rank-search-clear" class="rk-search-clear" title="清空搜索" aria-label="清空搜索" ${searchQuery ? "" : "hidden"}>×</button>
        </div>
        <div id="rank-hot-right" class="row-gap" style="gap:6px;flex-wrap:wrap;" hidden></div>
      </div>
    </div>
  `;
  const bodyHtml = `${filterBarHtml}<div id="rank-strip-slot"></div><div id="rank-table-slot"></div>`;
  container.innerHTML = inAdminView
    ? `<div class="view-frame">${renderPaneHtml({ headClass: "learn-pane-head", headHtml, bodyClass: "qs-pane-body--flush", bodyHtml })}</div>`
    : renderLearningWorkspaceHtml({ activeKey: "ranking", headHtml, bodyClass: "qs-pane-body--flush", bodyHtml });

  updateBodyOnly();
  if (!inAdminView) hydrateLearningRailCounts(container, signal);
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
    if (!inAdminView) syncLearningUrlTab("ranking", rankMode === "hot" ? "hot" : "");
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
  let rankSearchTimer = null;
  onCleanup(() => { if (rankSearchTimer) clearTimeout(rankSearchTimer); });
  const searchInp = container.querySelector("#rank-search-input");
  const clearBtn = container.querySelector("#rank-search-clear");
  const syncSearch = (val, immediate = false) => {
    searchQuery = val;
    if (clearBtn) clearBtn.hidden = !val;
    if (rankSearchTimer) clearTimeout(rankSearchTimer);
    if (immediate) { rankSearchTimer = null; if (!signal.aborted) updateBodyOnly(); return; }
    rankSearchTimer = setTimeout(() => { rankSearchTimer = null; if (!signal.aborted) updateBodyOnly(); }, 120);
  };
  searchInp?.addEventListener("input", (e) => syncSearch(e.target.value), { signal });
  searchInp?.addEventListener("keydown", (e) => { if (e.key === "Escape" && searchInp.value) { searchInp.value = ""; syncSearch("", true); } }, { signal });
  clearBtn?.addEventListener("click", () => { if (searchInp) { searchInp.value = ""; searchInp.focus(); } syncSearch("", true); }, { signal });
  container.querySelector("#rank-reveal-btn")?.addEventListener("click", () => {
    revealNames = !revealNames;
    writeRankReveal(revealNames);
    const btn = container.querySelector("#rank-reveal-btn");
    if (btn) {
      btn.className = `qs-btn qs-btn--sm ${revealNames ? "qs-btn--soft" : "qs-btn--ghost"}`;
      btn.innerHTML = `${iconSvg(revealNames ? "eye" : "eyeOff", 14)}<span>${revealNames ? "显示真名" : "预览匿名"}</span>`;
    }
    updateBodyOnly();
  }, { signal });
};
