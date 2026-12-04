import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { getEggSnapshot } from "../../features/easter/easter-catalog.js";
import { iconSvg } from "../../ui/icons.js";
import { mountCascadeOrgFilter } from "../../ui/org-picker.js";
import { renderAvatarCircle } from "../../features/shell/site-shell.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { formatDuration } from "./stats-charts.js";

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
  if (sortBy === "answered" && prev.totalAnswered > me.totalAnswered) return `距上一名还差 ${prev.totalAnswered - me.totalAnswered} 题`;
  if (sortBy === "seconds" && prev.totalSeconds > me.totalSeconds) return `距上一名还差 ${formatDuration(prev.totalSeconds - me.totalSeconds)}`;
  if (sortBy === "rate" && prev.rate > me.rate) return `距上一名正确率还差 ${prev.rate - me.rate}%`;
  if (sortBy === "mastered" && prev.masteredCount > me.masteredCount) return `距上一名还差 ${prev.masteredCount - me.masteredCount} 道斩题`;
  if (sortBy === "exam" && prev.avgExamScore > me.avgExamScore) return `距上一名考试均分还差 ${(prev.avgExamScore - me.avgExamScore).toFixed(1)} 分`;
  const cGap = compositeScore(prev) - compositeScore(me);
  return cGap > 0 ? `距上一名综合分还差 ${cGap}` : "";
};

const renderCollectorBadgeHtml = (badge) => {
  if (!badge || (badge.tier !== "senior" && badge.tier !== "legend")) return "";
  return `<span class="egg-rank-pill is-${escapeHtml(badge.tier)}" title="彩蛋收集进度 ${badge.unlockedCount}/${badge.totalCount}">${escapeHtml(badge.icon)} ${escapeHtml(badge.label)}</span>`;
};

const renderMyRankBanner = (sorted, user, period, sortBy = "composite") => {
  if (!user) {
    return `
      <div class="rank-self-banner">
        <span>当前为访客浏览模式，榜单已对开启「隐藏姓名」的同学自动匿名。</span>
        <button type="button" id="rank-go-login" class="btn primary tiny">登录参与排名</button>
      </div>
    `;
  }
  const idx = sorted.findIndex((u) => u.id === user.id);
  const me = idx >= 0 ? sorted[idx] : null;
  const prev = idx > 0 ? sorted[idx - 1] : null;
  const periodLbl = period === "today" ? "今日" : (period === "week" ? "近 7 天" : "累计");
  const gapHint = buildGapHint(me, prev, idx, sortBy);
  const myBadge = me?.collectorBadge || getEggSnapshot().collector;

  return `
    <div class="rank-self-banner is-logged">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        ${me ? `<span class="badge ok">我的排名 #${idx + 1}</span>` : '<span class="badge warn">当前账号未上榜</span>'}
        <strong>${escapeHtml(me?.nickname || user.nickname || user.username)}</strong>
        ${renderCollectorBadgeHtml(myBadge)}
        ${user.hideLeaderboard ? '<span class="badge warn">已开启隐身（他人看为匿名）</span>' : ""}
        ${me ? `<span class="muted-text" style="font-variant-numeric:tabular-nums;">${periodLbl}刷 ${me.totalAnswered} 题（${me.rate}%）· 学时 ${formatDuration(me.totalSeconds)} · 活跃 ${me.activeDays} 天${gapHint ? ` · ${gapHint}` : ""}</span>` : ""}
      </div>
      <div class="row-gap" style="gap:6px;">
        <button type="button" id="rank-toggle-hide" class="btn ghost tiny ${user.hideLeaderboard ? "soft-active" : ""}">${user.hideLeaderboard ? "取消隐身" : "匿名上榜"}</button>
        <button type="button" id="rank-go-stats" class="btn ghost tiny">查看个人统计 →</button>
      </div>
    </div>
  `;
};

const renderAdminSummaryBar = (summary) => {
  if (!summary) return "";
  const excluded = summary.excludedUsers || [];
  return `
    <div class="rank-self-banner" style="margin-top:8px;">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        <span class="badge">班级概览</span>
        <span class="muted-text" style="font-variant-numeric:tabular-nums;">
          共 ${summary.totalUsers || 0} 位同学 · 本周活跃 ${summary.activeWeek || 0} 人 · 累计刷题 ${summary.totalAnswered || 0} 题 · 总学时 ${formatDuration(summary.totalSeconds || 0)}
        </span>
      </div>
      ${excluded.length ? `
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <span class="muted-text">已移出榜单：</span>
          ${excluded.map((u) => `<button type="button" class="btn ghost tiny js-rk-restore" data-uid="${escapeHtml(u.id)}" data-name="${escapeHtml(u.nickname)}">恢复 ${escapeHtml(u.nickname)}</button>`).join("")}
        </div>
      ` : ""}
    </div>
  `;
};

export const renderRankingTableHtml = ({ rows = [], user = null, revealNames = false, sortBy = "composite", canManage = false }) => {
  const sorted = sortLeaderboard(rows, sortBy);
  if (!sorted.length) {
    return `<div class="empty-state"><div class="empty-state-icon">${iconSvg("book", 20)}</div><strong>暂无排行榜数据</strong><p class="muted-text" style="margin:0;">当前周期还没有同学产生刷题或学时记录。</p></div>`;
  }
  let anonIdx = 0;
  const maxRef = Math.max(1, ...sorted.map((u) => (sortBy === "seconds" ? u.totalSeconds : (sortBy === "rate" ? u.rate : (sortBy === "mastered" ? u.masteredCount : (sortBy === "exam" ? u.avgExamScore : (sortBy === "answered" ? u.totalAnswered : compositeScore(u))))))));

  return `
    <div class="ranking-table-wrap">
      <table class="data-table ranking-table">
        <thead>
          <tr>
            <th style="width:68px;">排名</th>
            <th>同学</th>
            <th>刷题与正确率</th>
            <th>有效学时（分场景）</th>
            <th>活跃天数</th>
            <th>斩题数</th>
            <th>考试表现</th>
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
            return `
              <tr class="${isMe ? "is-me-row" : ""}">
                <td data-label="排名"><span class="badge ${i === 0 ? "warn" : (i < 3 ? "ok" : "")}">#${i + 1}</span></td>
                <td data-label="同学">
                  <div class="row-gap" style="gap:7px;">
                    ${renderAvatarCircle({ nickname: name, avatar: masked ? "" : u.avatar }, { size: 22, fallbackName: name })}
                    <strong>${escapeHtml(name)}</strong>
                    ${showUsername ? `<span class="muted-text" style="font-size:0.75rem;font-variant-numeric:tabular-nums;">(${escapeHtml(u.username)})</span>` : ""}
                    ${!masked ? renderCollectorBadgeHtml(u.collectorBadge) : ""}
                    ${u.groupName ? `<span class="tag-pill" title="${escapeHtml(u.orgPath || u.groupName)}">${escapeHtml(u.groupName)}</span>` : ""}
                    ${isMe ? '<span class="badge">我</span>' : ""}
                    ${revealNames && u.hideLeaderboard ? '<span class="badge">隐</span>' : ""}
                  </div>
                  <div class="rank-track" style="margin-top:5px;max-width:140px;"><span style="width:${pct}%"></span></div>
                </td>
                <td data-label="刷题与正确率" style="font-variant-numeric:tabular-nums;"><strong>${u.totalAnswered} 题</strong> <span class="muted-text">· ${u.rate}%</span></td>
                <td data-label="有效学时" title="${escapeHtml(modeDetail)}" style="font-variant-numeric:tabular-nums;">
                  <strong>${formatDuration(u.totalSeconds)}</strong>
                  <div class="muted-text" style="font-size:0.72rem;">刷 ${formatDuration(u.practiceSeconds)} · 背 ${formatDuration(u.reciteSeconds)}</div>
                </td>
                <td data-label="活跃天数" style="font-variant-numeric:tabular-nums;">${u.activeDays || 0} 天</td>
                <td data-label="斩题数" style="font-variant-numeric:tabular-nums;">${u.masteredCount || 0} 道</td>
                <td data-label="考试表现" style="font-variant-numeric:tabular-nums;">${u.examCount ? `${u.examCount} 场 · 均 ${u.avgExamScore} 分` : '<span class="muted-text">暂无</span>'}</td>
                <td data-label="今日动态" style="font-variant-numeric:tabular-nums;">
                  ${(u.todayAnswered > 0 || u.todaySeconds > 0) ? `<span class="badge ok">+${u.todayAnswered} 题 / ${formatDuration(u.todaySeconds)}</span>` : '<span class="muted-text">今日未学</span>'}
                </td>
                ${canManage ? `<td data-label="管理">${u.canManageRow !== false ? `<button type="button" class="btn ghost tiny js-rk-exclude" data-uid="${escapeHtml(u.id)}" data-name="${escapeHtml(u.nickname)}">屏蔽上榜</button>` : '<span class="muted-text">-</span>'}</td>` : ""}
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    </div>
  `;
};

/** 渲染独立全宽「学习排行榜」页面 */
export const renderRankingView = async (container, ctx = {}) => {
  const { signal } = mountViewScope("ranking");
  const user = getCloudUser();
  const isSuper = Boolean(ctx.isAdmin || user?.userRole === "admin");
  const isAdmin = Boolean(isSuper || ctx.isOrgManager);
  let period = "all";
  let sortBy = "composite";
  let orgFilter = "";
  let orgs = [];
  let revealNames = isAdmin && readRankReveal();
  let rows = [];
  let adminSummary = null;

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
  await fetchBoard();
  if (signal.aborted) return;

  const toggleExclude = async (uid, name, excluded) => {
    const ok = await openConfirmDialog({
      title: excluded ? "屏蔽该账号上榜" : "恢复该账号上榜",
      message: excluded ? `确定将「${name}」从公开排行榜中移出吗？（仅影响榜单显示，不删除学习数据，随时可恢复）` : `确定恢复「${name}」参与公开排行榜展示吗？`,
      confirmText: excluded ? "屏蔽" : "恢复",
      danger: excluded
    });
    if (!ok) return;
    try {
      await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/ranking-exclude`, { method: "PUT", body: JSON.stringify({ excluded }) });
      showToast(excluded ? `已将「${name}」移出排行榜` : `已恢复「${name}」参与排名`, "ok");
      await fetchBoard();
      updateBodyOnly();
    } catch (err) {
      showToast(err.message, "bad");
    }
  };

  const updateBodyOnly = () => {
    const sorted = sortLeaderboard(rows, sortBy);
    const bannerEl = container.querySelector("#rank-banner-slot");
    const adminEl = container.querySelector("#rank-admin-slot");
    const tableEl = container.querySelector("#rank-table-slot");
    const countEl = container.querySelector("#rank-total-count");
    if (bannerEl) bannerEl.innerHTML = renderMyRankBanner(sorted, user, period, sortBy);
    if (adminEl) adminEl.innerHTML = isAdmin ? renderAdminSummaryBar(adminSummary) : "";
    if (tableEl) tableEl.innerHTML = renderRankingTableHtml({ rows, user, revealNames, sortBy, canManage: isAdmin });
    if (countEl) countEl.textContent = `共 ${sorted.length} 位同学`;
    container.querySelector("#rank-go-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.());
    container.querySelector("#rank-go-stats")?.addEventListener("click", () => ctx.onNavigate?.("stats"));
    container.querySelector("#rank-toggle-hide")?.addEventListener("click", async () => {
      if (!user) return;
      const next = !user.hideLeaderboard;
      try {
        await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ hideLeaderboard: next }) });
        user.hideLeaderboard = next;
        showToast(next ? "已开启匿名上榜（他人仅见代号）" : "已恢复显示真实昵称", "ok");
        await fetchBoard();
        updateBodyOnly();
      } catch (err) {
        showToast(err.message, "bad");
      }
    });
    container.querySelectorAll(".js-rk-exclude").forEach((b) => b.addEventListener("click", () => toggleExclude(b.dataset.uid, b.dataset.name, true)));
    container.querySelectorAll(".js-rk-restore").forEach((b) => b.addEventListener("click", () => toggleExclude(b.dataset.uid, b.dataset.name, false)));
  };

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
  const headHtml = `
    <div class="row-gap" style="justify-content:space-between;width:100%;">
      <div>
        <h2 class="qs-pane-title">${iconSvg("star", 16)}<span>学习排行榜</span><span id="rank-total-count" class="qs-tag"></span></h2>
        <div class="muted-text" style="font-size:0.7813rem;margin-top:2px;">展示刷题量、有效学时、活跃天数、斩题数与考试表现（支持一键匿名上榜）</div>
      </div>
      <div class="row-gap" style="gap:6px;">
        ${isAdmin ? `<button type="button" id="rank-reveal-btn" class="qs-btn qs-btn--sm ${revealNames ? "qs-btn--soft" : "qs-btn--ghost"}">${iconSvg(revealNames ? "eye" : "eyeOff", 14)}<span>${revealNames ? "当前显示真名" : "当前预览匿名"}</span></button>` : ""}
        ${user ? '<button type="button" id="rank-top-learning" class="qs-btn qs-btn--ghost qs-btn--sm">错题 / 笔记</button>' : ""}
        <button type="button" id="rank-top-stats" class="qs-btn qs-btn--soft qs-btn--sm">学习统计 →</button>
      </div>
    </div>
    <div class="row-gap" style="justify-content:space-between;width:100%;">
      <div class="row-gap" style="flex-wrap:wrap;">
        ${periodSegHtml}
        <div id="rank-org-filter"></div>
      </div>
      ${sortSegHtml}
    </div>
    <div id="rank-banner-slot" style="width:100%;"></div>
    <div id="rank-admin-slot" style="width:100%;"></div>
  `;
  container.innerHTML = renderPaneHtml({
    headClass: "qs-pane-head--stack",
    headHtml,
    bodyId: "rank-table-slot",
    bodyClass: "qs-pane-body--flush"
  });

  updateBodyOnly();
  mountCascadeOrgFilter(container.querySelector("#rank-org-filter"), orgs, {
    value: orgFilter,
    onChange: async (nextOrg) => { orgFilter = nextOrg; await fetchBoard(); if (!signal.aborted) updateBodyOnly(); }
  });
  container.querySelector("#rank-top-learning")?.addEventListener("click", () => ctx.onNavigate?.("learning"), { signal });
  container.querySelector("#rank-top-stats")?.addEventListener("click", () => ctx.onNavigate?.("stats"), { signal });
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
      btn.className = `qs-btn qs-btn--sm ${revealNames ? "qs-btn--soft" : "qs-btn--ghost"}`;
      btn.innerHTML = `${iconSvg(revealNames ? "eye" : "eyeOff", 14)}<span>${revealNames ? "当前显示真名" : "当前预览匿名"}</span>`;
    }
    updateBodyOnly();
  }, { signal });
};
