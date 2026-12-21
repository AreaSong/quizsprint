import {
  apiRequest,
  escapeHtml,
  getBankPracticeState,
  getJoinedBankIds,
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

  for (const course of allCourses) {
    const enrolledWhole = Boolean(course.enrolled && !course.isFallback);
    const matchedBanks = [];

    for (let idx = 0; idx < course.banks.length; idx++) {
      const b = course.banks[idx];
      const stats = calcBankStats(b);
      const isJoinedBank = joinedSet.has(b.id);
      const hasProgress = stats.done > 0;
      if (enrolledWhole || isJoinedBank || hasProgress) {
        matchedBanks.push({
          bank: b,
          bankCode: course.code ? `${course.code}-${idx + 1}` : "",
          isJoinedBank,
          hasProgress,
          stats
        });
      }
    }

    if (!matchedBanks.length && !enrolledWhole) continue;
    const totalDone = matchedBanks.reduce((s, x) => s + x.stats.done, 0);
    const totalQ = matchedBanks.reduce((s, x) => s + x.stats.total, 0);
    const totalPct = totalQ > 0 ? Math.min(100, Math.round((totalDone / totalQ) * 100)) : 0;
    const sourceLabel = enrolledWhole
      ? (course.enrollSource === "org" ? "班级分配" : "已加整门")
      : (matchedBanks.some((x) => x.isJoinedBank) ? "单套加入" : "练习记录");

    groups.push({
      course,
      enrolledWhole,
      canLeaveWhole: enrolledWhole && course.enrollSource !== "org",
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

  return groups;
};

const renderBankRowHtml = (entry, activeBankId) => {
  const { bank, bankCode, isJoinedBank, stats } = entry;
  const isNotes = (bank.category || "theory") === "notes";
  const catLabel = CAT_LABELS[bank.category || "theory"] || "题库";
  const primaryMode = isNotes ? "recite" : "order";
  const primaryLabel = stats.done > 0 ? (isNotes ? "继续背题" : "继续刷题") : (isNotes ? "开始背题" : "开始刷题");
  const secondaryMode = isNotes ? "order" : "recite";
  const secondaryLabel = isNotes ? "刷题" : "背题";
  const isActive = bank.id === activeBankId;

  return `
    <div class="lc-bank-row ${isActive ? "is-recent" : ""}" data-bank-id="${escapeHtml(bank.id)}">
      <div class="lc-bank-info">
        <div class="lc-bank-name-line">
          ${bank.locked ? `<span class="lc-lock-ico" title="加密题库">${iconSvg("lock", 13)}</span>` : ""}
          <strong class="lc-bank-name" title="${escapeHtml(bank.name)}">${escapeHtml(bank.name)}</strong>
          ${bankCode ? `<span class="lc-bank-code">${escapeHtml(bankCode)}</span>` : ""}
          <span class="lc-bank-cat">${escapeHtml(catLabel)}</span>
        </div>
        <div class="lc-bank-progress-line">
          <div class="lc-progress-track" aria-hidden="true">
            <div class="lc-progress-fill" style="width:${stats.pct}%"></div>
          </div>
          <span class="lc-progress-text">${stats.done} / ${stats.total} 题 (${stats.pct}%)</span>
          ${stats.acc !== null ? `<span class="lc-acc-text">正确率 ${stats.acc}%</span>` : ""}
          ${stats.wrongCnt > 0 ? `<span class="lc-wrong-text">错题 ${stats.wrongCnt}</span>` : ""}
        </div>
      </div>
      <div class="lc-bank-ops">
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-lc-start" data-bank="${escapeHtml(bank.id)}" data-mode="${primaryMode}">${primaryLabel}</button>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-lc-start" data-bank="${escapeHtml(bank.id)}" data-mode="${secondaryMode}">${secondaryLabel}</button>
        ${isJoinedBank ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-lc-unjoin-bank" data-bank="${escapeHtml(bank.id)}" title="从我的学习移出该题库">移出</button>` : ""}
      </div>
    </div>
  `;
};

const renderCourseCardHtml = (group, activeBankId) => {
  const { course, sourceLabel, canLeaveWhole, banks, totalDone, totalQ, totalPct } = group;
  const pathText = [course.collegeName, course.majorName].filter(Boolean).join(" / ");
  return `
    <section class="lc-course-card">
      <header class="lc-course-head">
        <div class="lc-course-head-left">
          <div class="lc-course-title-row">
            <h3 class="lc-course-title">${escapeHtml(course.name)}</h3>
            ${course.code ? `<span class="lc-course-code">${escapeHtml(course.code)}</span>` : ""}
            <span class="lc-source-pill">${escapeHtml(sourceLabel)}</span>
          </div>
          ${pathText ? `<div class="lc-course-path">${escapeHtml(pathText)}</div>` : ""}
        </div>
        <div class="lc-course-head-right">
          <span class="lc-course-stat">已练 ${totalDone} / ${totalQ} 题 · ${totalPct}%</span>
          ${canLeaveWhole ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-lc-leave-course" data-course-id="${escapeHtml(course.id)}" data-course-name="${escapeHtml(course.name)}">退出课程</button>` : ""}
        </div>
      </header>
      <div class="lc-bank-list">
        ${banks.length
          ? banks.map((entry) => renderBankRowHtml(entry, activeBankId)).join("")
          : '<div class="lc-course-empty">该课程下暂未开放题库</div>'}
      </div>
    </section>
  `;
};

export const renderLearningCoursesActionsHtml = () => `
  <button type="button" id="lc-join-code-btn" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("plus", 13)}<span>按号加入</span></button>
  <button type="button" id="lc-go-square-btn" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("grid", 13)}<span>去题库广场</span></button>
`;

export const renderLearningCoursesPanelHtml = (ctx = {}) => {
  const groups = collectMyCourses(ctx.subjects || [], ctx.banks || []);
  if (!groups.length) {
    return `
      <div class="lc-empty-wrap">
        ${renderEmptyStateHtml({
          icon: "book",
          title: "还没有加入任何课程或题库",
          desc: "去「题库广场」挑喜欢的课程整门加入，或直接按课程号加入，你的刷题进度会自动汇总在这里。",
          actionHtml: `
            <div class="row-gap" style="gap:8px;justify-content:center;flex-wrap:wrap;">
              <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-lc-go-square">去题库广场挑课</button>
              <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-lc-join-code">+ 按课程号加入</button>
            </div>
          `
        })}
      </div>
    `;
  }

  const totalBanks = groups.reduce((s, g) => s + g.banks.length, 0);
  const totalDone = groups.reduce((s, g) => s + g.totalDone, 0);
  const totalQ = groups.reduce((s, g) => s + g.totalQ, 0);
  const overallPct = totalQ > 0 ? Math.min(100, Math.round((totalDone / totalQ) * 100)) : 0;

  return `
    <div class="lc-wrap">
      <div class="lc-summary-bar">
        <div class="lc-sum-item"><strong>${groups.length}</strong><span>门在学课程</span></div>
        <span class="lc-sum-sep" aria-hidden="true"></span>
        <div class="lc-sum-item"><strong>${totalBanks}</strong><span>套在练题库</span></div>
        <span class="lc-sum-sep" aria-hidden="true"></span>
        <div class="lc-sum-item"><strong>${totalDone} / ${totalQ}</strong><span>已刷题数 (${overallPct}%)</span></div>
      </div>
      <div class="lc-course-list">
        ${groups.map((g) => renderCourseCardHtml(g, ctx.activeBankId || "")).join("")}
      </div>
    </div>
  `;
};

export const handleLearningCoursesClick = async (e, ctx, rerender) => {
  const startBtn = e.target.closest(".js-lc-start");
  if (startBtn) {
    const bankId = startBtn.dataset.bank;
    const mode = startBtn.dataset.mode || "order";
    ctx.onSelectBank?.(bankId);
    ctx.onNavigate?.("practice", { bankId, mode });
    return true;
  }

  if (e.target.closest("#lc-go-square-btn, .js-lc-go-square")) {
    ctx.onNavigate?.("banks");
    return true;
  }

  if (e.target.closest("#lc-join-code-btn, .js-lc-join-code")) {
    await openJoinByCodeDialog({
      onJoined: async () => {
        await ctx.onRefreshBanksDataOnly?.();
        rerender();
      }
    });
    return true;
  }

  const unjoinBtn = e.target.closest(".js-lc-unjoin-bank");
  if (unjoinBtn) {
    const bankId = unjoinBtn.dataset.bank;
    toggleJoinedBankId(bankId, false);
    showToast("已从我的学习移出该题库", "ok");
    rerender();
    return true;
  }

  const leaveBtn = e.target.closest(".js-lc-leave-course");
  if (leaveBtn) {
    const { courseId, courseName } = leaveBtn.dataset;
    const ok = await openConfirmDialog({
      title: "退出课程",
      message: `确定退出「${courseName || "该课程"}」吗？已有的刷题记录和错题仍会保留。`,
      confirmText: "确认退出"
    });
    if (!ok) return true;
    try {
      await apiRequest(`/api/user/courses/${encodeURIComponent(courseId)}`, { method: "DELETE" });
      showToast("已退出课程", "ok");
      await ctx.onRefreshBanksDataOnly?.();
      rerender();
    } catch (err) {
      showToast(err.message || "退出失败", "bad");
    }
    return true;
  }

  return false;
};
