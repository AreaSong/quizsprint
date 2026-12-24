import {
  apiRequest,
  escapeHtml,
  getBankPracticeState,
  getCloudUser,
  getJoinedBankIds,
  saveBankPracticeState,
  showToast,
  toggleJoinedBankId
} from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { buildCourseItems, openJoinByCodeDialog } from "../banks/banks-square-actions.js";

const CAT_LABELS = {
  theory: "理论",
  exam: "真题",
  practice: "实践",
  notes: "课本重点",
  other: "综合"
};

const collapsedCourseIds = new Set();
let historyExpanded = false;

const calcBankStats = (bank) => {
  const st = getBankPracticeState(bank.id) || {};
  const records = st.records && typeof st.records === "object" ? st.records : {};
  const recList = Object.values(records);
  const done = recList.length;
  const correct = recList.filter((r) => r === true || r?.correct === true).length;
  const wrongCnt = Array.isArray(st.wrongIds) ? st.wrongIds.length : 0;
  const total = Math.max(Number(bank.questionCount || 0), done);
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const acc = done > 0 ? Math.round((correct / done) * 100) : null;
  return { done, total, pct, acc, wrongCnt };
};

const collectMyCourses = (subjects = [], banks = []) => {
  const joinedSet = new Set(getJoinedBankIds());
  const allCourses = buildCourseItems(subjects, banks);
  const groups = [];
  const historyBanks = [];

  for (const course of allCourses) {
    const enrolledWhole = Boolean(course.enrolled && !course.isFallback);
    const isOrgAssigned = enrolledWhole && course.enrollSource === "org";
    const sortedCourseBanks = [...course.banks].sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh-Hans-CN", { numeric: true }));
    const matchedBanks = [];

    for (let idx = 0; idx < sortedCourseBanks.length; idx++) {
      const b = sortedCourseBanks[idx];
      const stats = calcBankStats(b);
      const isJoinedBank = joinedSet.has(b.id);
      const bankCode = course.code ? `${course.code}-${idx + 1}` : `#${idx + 1}`;
      if (enrolledWhole || isJoinedBank) {
        matchedBanks.push({ bank: b, bankCode, isJoinedBank, stats });
      } else if (stats.done > 0) {
        historyBanks.push({ bank: b, courseName: course.name || "", bankCode, stats });
      }
    }

    if (!matchedBanks.length && !enrolledWhole) continue;
    const totalDone = matchedBanks.reduce((s, x) => s + x.stats.done, 0);
    const totalQ = matchedBanks.reduce((s, x) => s + x.stats.total, 0);
    const totalPct = totalQ > 0 ? Math.min(100, Math.round((totalDone / totalQ) * 100)) : 0;
    const sourceLabel = enrolledWhole
      ? (isOrgAssigned ? "班级分配" : "已加整门")
      : "单套加入";

    groups.push({
      course,
      enrolledWhole,
      isOrgAssigned,
      canLeaveWhole: enrolledWhole && !isOrgAssigned,
      sourceLabel,
      banks: matchedBanks,
      totalDone,
      totalQ,
      totalPct
    });
  }

  groups.sort((a, b) => {
    if (b.totalDone !== a.totalDone) return b.totalDone - a.totalDone;
    if (a.enrolledWhole !== b.enrolledWhole) return a.enrolledWhole ? -1 : 1;
    return String(a.course.name || "").localeCompare(String(b.course.name || ""), "zh-Hans-CN");
  });
  historyBanks.sort((a, b) => b.stats.done - a.stats.done || String(a.bank.name || "").localeCompare(String(b.bank.name || ""), "zh-Hans-CN", { numeric: true }));

  return { groups, historyBanks };
};

const renderBankRowHtml = (entry, activeBankId, group) => {
  const { bank, bankCode, stats } = entry;
  const primaryLabel = stats.done > 0 ? "继续刷题" : "开始刷题";
  const isActive = bank.id === activeBankId;

  return `
    <div class="lc-bank-row ${isActive ? "is-recent" : ""}" data-bank-id="${escapeHtml(bank.id)}" data-lc-text="${escapeHtml(`${bank.name} ${bankCode} ${CAT_LABELS[bank.category] || "综合"}${stats.wrongCnt > 0 ? " 错题" : ""}`.toLowerCase())}">
      <div class="lc-bank-info">
        <div class="lc-bank-name-line">
          ${bank.locked ? `<span class="lc-lock-ico" title="加密题库">${iconSvg("lock", 13)}</span>` : ""}
          <strong class="lc-bank-name" title="${escapeHtml(bank.name)}">${escapeHtml(bank.name)}</strong>
          ${bankCode ? `<span class="lc-bank-code">${escapeHtml(bankCode)}</span>` : ""}
          <span class="lc-bank-cat">${CAT_LABELS[bank.category] || "综合"}</span>
        </div>
        <div class="lc-bank-progress-line">
          <div class="lc-progress-track" aria-hidden="true">
            <div class="lc-progress-fill" style="width:${stats.pct}%"></div>
          </div>
          <span class="lc-progress-text">${stats.done}/${stats.total} (${stats.pct}%)</span>
          ${stats.acc !== null ? `<span class="lc-acc-text">正确率 ${stats.acc}%</span>` : ""}
          ${stats.wrongCnt > 0 ? `<button type="button" class="lc-wrong-link js-lc-start" data-bank="${escapeHtml(bank.id)}" data-mode="wrong" title="直接进入本题库错题本">错题 ${stats.wrongCnt}</button>` : ""}
        </div>
      </div>
      <div class="lc-bank-ops">
        ${!group.isOrgAssigned ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-lc-unjoin-bank" data-bank="${escapeHtml(bank.id)}" data-bank-name="${escapeHtml(bank.name)}" data-course-id="${escapeHtml(group.course.id)}" data-enrolled-whole="${group.enrolledWhole ? "1" : "0"}" title="从我的课程移出该题库">移出</button>` : ""}
        <button type="button" class="qs-btn qs-btn--soft qs-btn--sm lc-start-btn js-lc-start" data-bank="${escapeHtml(bank.id)}" data-mode="order">${primaryLabel}</button>
      </div>
    </div>
  `;
};

const renderCourseCardHtml = (group, activeBankId) => {
  const { course, enrolledWhole, canLeaveWhole, banks, totalDone, totalQ, totalPct } = group;
  const isCollapsed = collapsedCourseIds.has(course.id);
  return `
    <section class="lc-course-card${isCollapsed ? " is-collapsed" : ""}" data-course-id="${escapeHtml(course.id)}" data-lc-course="${escapeHtml(`${course.name} ${course.code || ""}`.toLowerCase())}">
      <header class="lc-course-head">
        <button type="button" class="lc-course-toggle js-lc-toggle-course" data-course-id="${escapeHtml(course.id)}" aria-expanded="${isCollapsed ? "false" : "true"}">
          <span class="lc-course-chevron" aria-hidden="true">${iconSvg("chevronRight", 14)}</span>
          <h3 class="lc-course-title" title="${escapeHtml(course.name)}">${escapeHtml(course.name)}</h3>
          ${course.code ? `<span class="lc-course-code">${escapeHtml(course.code)}</span>` : ""}
          <span class="lc-course-cnt">${banks.length} 套</span>
          ${!enrolledWhole ? '<span class="lc-source-tag">单套加入</span>' : ""}
        </button>
        <div class="lc-course-head-right">
          <div class="lc-course-mini-track" aria-hidden="true"><div class="lc-course-mini-fill" style="width:${totalPct}%"></div></div>
          <span class="lc-course-stat">${totalDone}/${totalQ} · ${totalPct}%</span>
          ${canLeaveWhole ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-lc-leave-course" data-course-id="${escapeHtml(course.id)}" data-course-name="${escapeHtml(course.name)}">退出</button>` : ""}
        </div>
      </header>
      <div class="lc-bank-list">
        ${banks.length
          ? banks.map((entry) => renderBankRowHtml(entry, activeBankId, group)).join("")
          : '<div class="lc-course-empty">该课程下暂未开放题库</div>'}
      </div>
    </section>
  `;
};

const renderHistorySectionHtml = (historyBanks, activeBankId, forceOpen = false) => {
  if (!historyBanks.length) return "";
  const isCollapsed = !forceOpen && !historyExpanded;
  return `
    <section class="lc-course-card lc-history-card${isCollapsed ? " is-collapsed" : ""}" data-course-id="__history__" data-lc-course="历史练习记录">
      <header class="lc-course-head">
        <button type="button" class="lc-course-toggle js-lc-toggle-history" aria-expanded="${isCollapsed ? "false" : "true"}">
          <span class="lc-course-chevron" aria-hidden="true">${iconSvg("chevronRight", 14)}</span>
          <h3 class="lc-course-title">历史练习记录</h3>
          <span class="lc-course-cnt">${historyBanks.length} 套</span>
          <span class="lc-history-hint">已退课但保留刷题进度，手动清理进度后移除</span>
        </button>
      </header>
      <div class="lc-bank-list">
        ${historyBanks.map(({ bank, courseName, bankCode, stats }) => `
          <div class="lc-bank-row ${bank.id === activeBankId ? "is-recent" : ""}" data-bank-id="${escapeHtml(bank.id)}" data-lc-text="${escapeHtml(`${bank.name} ${courseName} ${bankCode} ${CAT_LABELS[bank.category] || "综合"}${stats.wrongCnt > 0 ? " 错题" : ""}`.toLowerCase())}">
            <div class="lc-bank-info">
              <div class="lc-bank-name-line">
                ${bank.locked ? `<span class="lc-lock-ico" title="加密题库">${iconSvg("lock", 13)}</span>` : ""}
                <strong class="lc-bank-name" title="${escapeHtml(bank.name)}">${escapeHtml(bank.name)}</strong>
                ${bankCode ? `<span class="lc-bank-code">${escapeHtml(bankCode)}</span>` : ""}
                ${courseName ? `<span class="lc-bank-cat">${escapeHtml(courseName)}</span>` : ""}
              </div>
              <div class="lc-bank-progress-line">
                <div class="lc-progress-track" aria-hidden="true"><div class="lc-progress-fill" style="width:${stats.pct}%"></div></div>
                <span class="lc-progress-text">${stats.done}/${stats.total} (${stats.pct}%)</span>
                ${stats.acc !== null ? `<span class="lc-acc-text">正确率 ${stats.acc}%</span>` : ""}
                ${stats.wrongCnt > 0 ? `<button type="button" class="lc-wrong-link js-lc-start" data-bank="${escapeHtml(bank.id)}" data-mode="wrong" data-auto-join="1" data-bank-name="${escapeHtml(bank.name)}" title="直接进入本题库错题本">错题 ${stats.wrongCnt}</button>` : ""}
              </div>
            </div>
            <div class="lc-bank-ops">
              <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-lc-clear-history" data-bank="${escapeHtml(bank.id)}" data-bank-name="${escapeHtml(bank.name)}" title="清空本题库刷题进度">清空进度</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-lc-rejoin-bank" data-bank="${escapeHtml(bank.id)}" data-bank-name="${escapeHtml(bank.name)}">重新加入</button>
              <button type="button" class="qs-btn qs-btn--soft qs-btn--sm lc-start-btn js-lc-start" data-bank="${escapeHtml(bank.id)}" data-mode="order" data-auto-join="1" data-bank-name="${escapeHtml(bank.name)}">继续刷题</button>
            </div>
          </div>
        `).join("")}
      </div>
    </section>
  `;
};

export const renderLearningCoursesActionsHtml = (ctx = {}) => {
  const { groups, historyBanks } = collectMyCourses(ctx.subjects || [], ctx.banks || []);
  const hasAny = groups.length > 0 || historyBanks.length > 0;
  return `
  ${hasAny ? `
    <div class="lc-filter-wrap">
      <span class="lc-filter-ico" aria-hidden="true">${iconSvg("search", 13)}</span>
      <input id="lc-filter-input" class="lc-filter-input" type="text" placeholder="筛选课程或题库..." autocomplete="off">
      <button type="button" id="lc-filter-clear" class="lc-filter-clear" title="清空筛选 (Esc)" aria-label="清空筛选" hidden>×</button>
    </div>
  ` : ""}
  ${groups.length > 0 ? '<button type="button" id="lc-toggle-all-btn" class="qs-btn qs-btn--ghost qs-btn--sm">全部折叠</button>' : ""}
  <button type="button" id="lc-join-code-btn" class="qs-btn qs-btn--ghost qs-btn--sm">${iconSvg("plus", 13)}<span>按号加入</span></button>
  <button type="button" id="lc-go-square-btn" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("grid", 13)}<span>去题库广场</span></button>
`;
};

export const filterLearningCoursesDom = (container, rawQuery = "") => {
  const kw = String(rawQuery || "").trim().toLowerCase();
  const clearBtn = container?.querySelector?.("#lc-filter-clear");
  if (clearBtn) clearBtn.hidden = !kw;
  const cards = container?.querySelectorAll?.(".lc-course-card") || [];
  let visibleCards = 0;
  cards.forEach((card) => {
    const isHist = card.dataset.courseId === "__history__";
    const courseMatch = !kw || (!isHist && (card.dataset.lcCourse || "").includes(kw));
    const rows = card.querySelectorAll(".lc-bank-row");
    let visibleRows = 0;
    rows.forEach((row) => {
      const hit = courseMatch || (row.dataset.lcText || "").includes(kw);
      row.hidden = !hit;
      if (hit) visibleRows += 1;
    });
    const show = !kw || courseMatch || visibleRows > 0;
    card.hidden = !show;
    if (kw && show) card.classList.remove("is-collapsed");
    else if (!kw) card.classList.toggle("is-collapsed", isHist ? !historyExpanded : collapsedCourseIds.has(card.dataset.courseId));
    if (show) visibleCards += 1;
  });
  const emptyEl = container?.querySelector?.("#lc-filter-empty");
  if (emptyEl) emptyEl.hidden = !kw || visibleCards > 0;
};

export const getLearningCoursesSummaryText = (ctx = {}) => {
  const { groups, historyBanks } = collectMyCourses(ctx.subjects || [], ctx.banks || []);
  if (!groups.length) return historyBanks.length ? `暂无在学 · ${historyBanks.length} 套历史练习记录` : "";
  const totalBanks = groups.reduce((s, g) => s + g.banks.length, 0);
  const totalDone = groups.reduce((s, g) => s + g.totalDone, 0);
  const totalQ = groups.reduce((s, g) => s + g.totalQ, 0);
  const overallPct = totalQ > 0 ? Math.min(100, Math.round((totalDone / totalQ) * 100)) : 0;
  return `${groups.length} 门在学 · ${totalBanks} 套题库 · 已刷 ${overallPct}%`;
};

export const renderLearningCoursesPanelHtml = (ctx = {}) => {
  const { groups, historyBanks } = collectMyCourses(ctx.subjects || [], ctx.banks || []);
  if (!groups.length && !historyBanks.length) {
    return renderEmptyStateHtml({
      icon: "book",
      title: "还没有加入任何课程或题库",
      desc: "去「题库广场」挑喜欢的课程整门加入，或直接按课程号加入，你的刷题进度会自动汇总在这里。",
      actionHtml: `
        <div class="row-gap" style="gap:8px;justify-content:center;flex-wrap:wrap;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-lc-go-square">去题库广场挑课</button>
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-lc-join-code">+ 按课程号加入</button>
        </div>
      `
    });
  }
  return `
    <div class="lc-wrap">
      ${!groups.length ? `
        <div class="lc-no-active-tip">
          <span>当前暂无在学课程，可去「题库广场」挑选新课，或从下方历史记录一键继续学习。</span>
        </div>
      ` : ""}
      <div class="lc-course-list">
        ${groups.map((g) => renderCourseCardHtml(g, ctx.activeBankId || "")).join("")}
        ${renderHistorySectionHtml(historyBanks, ctx.activeBankId || "", !groups.length)}
      </div>
      <div id="lc-filter-empty" class="lc-empty-wrap" hidden>${renderEmptyStateHtml({ icon: "search", title: "没有匹配的课程或题库", desc: "试试更换关键词，或前往题库广场浏览全部课程。" })}</div>
    </div>
  `;
};

const syncCtxCourseData = async (ctx) => {
  const res = await ctx.onRefreshBanksDataOnly?.();
  if (res && Array.isArray(res.banks)) ctx.banks = res.banks;
  if (res && Array.isArray(res.subjects)) ctx.subjects = res.subjects;
};

export const handleLearningCoursesClick = async (e, ctx, rerender) => {
  const clearBtn = e.target.closest("#lc-filter-clear");
  if (clearBtn) {
    const scope = clearBtn.closest(".learn-ws-main") || document;
    const inp = scope.querySelector("#lc-filter-input");
    if (inp) { inp.value = ""; inp.focus(); }
    filterLearningCoursesDom(scope, "");
    return true;
  }

  const startBtn = e.target.closest(".js-lc-start");
  if (startBtn) {
    const bankId = startBtn.dataset.bank;
    const mode = startBtn.dataset.mode || "order";
    if (startBtn.dataset.autoJoin === "1" && bankId) {
      toggleJoinedBankId(bankId, true);
      showToast(`已重新加入「${startBtn.dataset.bankName || "该题库"}」`, "ok");
    }
    ctx.onSelectBank?.(bankId);
    ctx.onNavigate?.("practice", { bankId, mode });
    return true;
  }

  const clearHistBtn = e.target.closest(".js-lc-clear-history");
  if (clearHistBtn) {
    const { bank: bankId, bankName } = clearHistBtn.dataset;
    if (!bankId) return true;
    const ok = await openConfirmDialog({
      title: "清空刷题进度",
      message: `确定清空「${bankName || "该题库"}」的刷题记录吗？清空后将从历史练习记录中移除（收藏与笔记仍保留）。`,
      confirmText: "确认清空",
      danger: true
    });
    if (!ok) return true;
    const st = getBankPracticeState(bankId);
    st.records = {};
    st.lastIndex = 0;
    saveBankPracticeState(bankId, st);
    showToast(`已清空「${bankName || "该题库"}」的刷题进度`, "ok");
    rerender();
    return true;
  }

  const rejoinBtn = e.target.closest(".js-lc-rejoin-bank");
  if (rejoinBtn) {
    const { bank: bankId, bankName } = rejoinBtn.dataset;
    if (bankId) {
      toggleJoinedBankId(bankId, true);
      showToast(`已重新加入「${bankName || "该题库"}」`, "ok");
      rerender();
    }
    return true;
  }

  const toggleHistBtn = e.target.closest(".js-lc-toggle-history");
  if (toggleHistBtn) {
    const card = toggleHistBtn.closest(".lc-course-card");
    if (card) {
      historyExpanded = card.classList.contains("is-collapsed");
      card.classList.toggle("is-collapsed", !historyExpanded);
      toggleHistBtn.setAttribute("aria-expanded", historyExpanded ? "true" : "false");
    }
    return true;
  }

  if (e.target.closest("#lc-go-square-btn, .js-lc-go-square")) {
    ctx.onNavigate?.("banks");
    return true;
  }

  if (e.target.closest("#lc-join-code-btn, .js-lc-join-code")) {
    await openJoinByCodeDialog({
      allCourses: buildCourseItems(ctx.subjects || [], ctx.banks || []),
      isLoggedIn: Boolean(ctx.isLoggedIn || getCloudUser()),
      onRequireUserLogin: ctx.onRequireUserLogin,
      onRefreshBanks: async () => {
        await syncCtxCourseData(ctx);
        rerender();
      }
    });
    return true;
  }

  const toggleAllBtn = e.target.closest("#lc-toggle-all-btn");
  if (toggleAllBtn) {
    const cards = [...document.querySelectorAll(".lc-course-card:not([hidden]):not(.lc-history-card)")];
    const shouldCollapse = cards.some((c) => !c.classList.contains("is-collapsed"));
    cards.forEach((c) => {
      const cid = c.dataset.courseId;
      if (cid) { if (shouldCollapse) collapsedCourseIds.add(cid); else collapsedCourseIds.delete(cid); }
      c.classList.toggle("is-collapsed", shouldCollapse);
      c.querySelector(".js-lc-toggle-course")?.setAttribute("aria-expanded", shouldCollapse ? "false" : "true");
    });
    toggleAllBtn.textContent = shouldCollapse ? "全部展开" : "全部折叠";
    return true;
  }

  const toggleBtn = e.target.closest(".js-lc-toggle-course");
  if (toggleBtn) {
    const cid = toggleBtn.dataset.courseId;
    const card = toggleBtn.closest(".lc-course-card");
    if (cid && card) {
      const nextCollapsed = !card.classList.contains("is-collapsed");
      if (nextCollapsed) collapsedCourseIds.add(cid);
      else collapsedCourseIds.delete(cid);
      card.classList.toggle("is-collapsed", nextCollapsed);
      toggleBtn.setAttribute("aria-expanded", nextCollapsed ? "false" : "true");
      const allBtn = document.querySelector("#lc-toggle-all-btn");
      if (allBtn) {
        const cards = [...document.querySelectorAll(".lc-course-card:not([hidden])")];
        allBtn.textContent = cards.length && cards.every((c) => c.classList.contains("is-collapsed")) ? "全部展开" : "全部折叠";
      }
    }
    return true;
  }

  const unjoinBtn = e.target.closest(".js-lc-unjoin-bank");
  if (unjoinBtn) {
    const { bank: bankId, bankName, courseId, enrolledWhole } = unjoinBtn.dataset;
    if (!(await openConfirmDialog({ title: "移出题库", message: `确定将「${bankName || "该题库"}」移出我的课程吗？历史刷题进度和错题仍会保留。`, confirmText: "确认移出", danger: true }))) return true;
    try {
      if (enrolledWhole === "1" && courseId) {
        await apiRequest(`/api/user/courses/${encodeURIComponent(courseId)}`, { method: "DELETE" });
        for (const b of ctx.banks || []) {
          if (b.subjectId === courseId && b.id !== bankId) toggleJoinedBankId(b.id, true);
        }
        toggleJoinedBankId(bankId, false);
        await syncCtxCourseData(ctx);
      } else {
        toggleJoinedBankId(bankId, false);
      }
      showToast("已从我的课程移出该题库", "ok");
      rerender();
    } catch (err) {
      showToast(err.message || "移出失败", "bad");
    }
    return true;
  }

  const leaveBtn = e.target.closest(".js-lc-leave-course");
  if (leaveBtn) {
    const { courseId, courseName } = leaveBtn.dataset;
    const ok = await openConfirmDialog({
      title: "退出课程",
      message: `确定退出「${courseName || "该课程"}」吗？已有的刷题记录和错题仍会保留。`,
      confirmText: "确认退出",
      danger: true
    });
    if (!ok) return true;
    try {
      await apiRequest(`/api/user/courses/${encodeURIComponent(courseId)}`, { method: "DELETE" });
      for (const b of ctx.banks || []) {
        if (b.subjectId === courseId) toggleJoinedBankId(b.id, false);
      }
      showToast("已退出课程", "ok");
      await syncCtxCourseData(ctx);
      rerender();
    } catch (err) {
      showToast(err.message || "退出失败", "bad");
    }
    return true;
  }

  return false;
};
