import { BANK_CATEGORIES, escapeHtml, getBankPracticeState } from "../../api.js";
import { shanghaiToday } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";

const IGNORED_DESCS = new Set(["暂无简介", "自动从历史题库迁移的默认题库"]);

export const isMeaningfulDesc = (desc) => {
  const clean = String(desc || "").trim();
  return Boolean(clean && !IGNORED_DESCS.has(clean));
};

export const countDueReviewFromState = (pState, now = Date.now()) => {
  const masterSet = new Set(pState?.masteredIds || []);
  const dueIds = new Set();
  for (const id of pState?.fuzzyIds || []) {
    if (!masterSet.has(id)) dueIds.add(id);
  }
  for (const [qid, item] of Object.entries(pState?.srs || {})) {
    if (!masterSet.has(qid) && item && Number(item.dueAt || 0) <= now) dueIds.add(qid);
  }
  return dueIds.size;
};

const statsFrameMemo = new Map();
let statsClearScheduled = false;

export const getBankStats = (bank) => {
  const total = Number(bank.questionCount || 0);
  const key = `${bank.id}:${total}`;
  const hit = statsFrameMemo.get(key);
  if (hit) return hit;
  const now = Date.now();
  const pState = getBankPracticeState(bank.id);
  const recValues = Object.values(pState.records || {});
  const done = Math.min(total, recValues.length);
  let correct = 0;
  for (let i = 0; i < recValues.length; i += 1) {
    if (recValues[i] && recValues[i].correct === true) correct += 1;
  }
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const accuracy = done > 0 ? Math.min(100, Math.round((correct / done) * 100)) : null;
  const dueReview = Math.min(total, countDueReviewFromState(pState, now));
  const out = {
    done, total, pct, accuracy, dueReview,
    wrong: (pState.wrongIds || []).length,
    fav: (pState.favoriteIds || []).length,
    mastered: (pState.masteredIds || []).length
  };
  statsFrameMemo.set(key, out);
  if (!statsClearScheduled) {
    statsClearScheduled = true;
    queueMicrotask(() => { statsFrameMemo.clear(); statsClearScheduled = false; });
  }
  return out;
};

export const formatExamCountdown = (examDate) => {
  if (!examDate) return null;
  const target = Date.parse(`${examDate}T00:00:00+08:00`);
  if (!Number.isFinite(target)) return null;
  const today = Date.parse(`${shanghaiToday()}T00:00:00+08:00`);
  const diffDays = Math.round((target - today) / 86400000);
  if (diffDays > 0) return { text: `距考 ${diffDays} 天`, fullText: `距考试还有 ${diffDays} 天`, tone: diffDays <= 7 ? "warn" : "accent" };
  if (diffDays === 0) return { text: "今天考试", fullText: "今天考试", tone: "bad" };
  return { text: "考试已过", fullText: "考试已过", tone: "" };
};

export const renderBankTagsHtml = (bank, { hideSubject = false } = {}) => {
  const cat = bank.category || "theory";
  const catTag = `<span class="cat-pill" data-cat="${escapeHtml(cat)}">${BANK_CATEGORIES[cat] || "理论"}</span>`;
  if (hideSubject) return catTag;
  const subLabel = bank.subjectName || (bank.folder && bank.folder !== "默认分组" ? bank.folder : "");
  const subTag = subLabel ? `<span class="qs-tag">${escapeHtml(subLabel)}</span>` : "";
  return `${catTag}${subTag}`;
};

const renderBankMoreMenuHtml = (bank, isAdmin) => {
  const bid = bank.id;
  const items = [
    { type: "group", label: "更多刷题模式" },
    { value: "practice-chapter", label: "章节练习", icon: "layers", data: { "bank-id": bid } },
    { value: "practice-random", label: "随机练习", icon: "shuffle", data: { "bank-id": bid } },
    { value: "practice-type", label: "题型专项", icon: "sliders", data: { "bank-id": bid } },
    { value: "practice-exam", label: "模拟自测", icon: "clock", data: { "bank-id": bid } },
    { type: "sep" },
    { value: "manage", label: isAdmin ? "管理试题" : "查看试题", icon: "list", data: { "bank-id": bid } },
    { value: "print", label: "打印 / 导出 PDF", icon: "book", data: { "bank-id": bid } },
    { value: "export-xlsx", label: "导出 Excel", icon: "layers", data: { "bank-id": bid } },
    { value: "export-json", label: "导出 JSON", icon: "copy", data: { "bank-id": bid } }
  ];
  if (isAdmin) {
    items.push(
      { type: "sep" },
      { value: "config", label: "题库设置与加密", icon: "settings", data: { "bank-id": bid } },
      { value: "delete", label: "删除题库", icon: "alert", danger: true, data: { "bank-id": bid } }
    );
  }
  return renderActionMenuHtml({
    menuId: `bank-more-${bid}`,
    icon: "more",
    iconOnly: true,
    caret: false,
    variant: "ghost",
    size: "sm",
    align: "right",
    title: "更多模式与操作",
    items
  });
};

/** 渲染中栏：紧凑课程列表（点击选中，不跳页） */
export const renderCourseListColHtml = ({ courses = [], selectedCourseId = "", isLoggedIn = false }) => {
  if (!courses.length) {
    return `<div class="sq-empty-col muted-text">当前筛选下暂无课程</div>`;
  }
  return courses.map((c) => {
    const active = c.id === selectedCourseId;
    const totalQ = c.banks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
    const joined = isLoggedIn && c.enrolled;
    return `
      <button type="button" class="sq-course-item ${active ? "is-selected" : ""}" data-select-course="${escapeHtml(c.id)}" aria-current="${active ? "true" : "false"}">
        <div class="sq-course-left">
          <span class="sq-course-name">${escapeHtml(c.name)}</span>
          <div class="sq-course-code-row">
            <span class="sq-course-code">${escapeHtml(c.code || "—")}</span>
            ${joined ? '<span class="sq-joined-dot" title="已加入我的学习">已加</span>' : ""}
          </div>
        </div>
        <div class="sq-course-right">
          <span class="sq-course-stat"><strong>${c.banks.length}</strong> 套 · <strong>${totalQ}</strong> 题</span>
        </div>
      </button>
    `;
  }).join("");
};

const renderCourseJoinBtnHtml = (course, isLoggedIn) => {
  if (course.isFallback) return "";
  if (isLoggedIn && course.enrollSource === "inherited") {
    return `<span class="course-join-badge is-inherited" title="所属班级已包含该课程">班级课程</span>`;
  }
  if (isLoggedIn && course.enrolled) {
    return `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm course-join-btn is-joined" data-course-join="${escapeHtml(course.id)}" data-enrolled="1" title="点击退出该课程（保留历史刷题进度）">✓ 已加入</button>`;
  }
  return `<button type="button" class="qs-btn qs-btn--primary qs-btn--sm course-join-btn" data-course-join="${escapeHtml(course.id)}" data-enrolled="0" title="整门加入「我的学习」，包含旗下全部题库">+ 加入课程</button>`;
};

const renderSingleBankJoinHtml = ({ bankId, courseEnrolled, joinedBankSet, isLoggedIn }) => {
  if (isLoggedIn && courseEnrolled) {
    return `<span class="sq-bank-joined-tag" title="已随整门课程加入我的学习">已随课加入</span>`;
  }
  if (isLoggedIn && joinedBankSet.has(bankId)) {
    return `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm sq-bank-join-btn is-joined" data-action="toggle-join-bank" title="从「我的学习」移出此题库">✓ 已加入</button>`;
  }
  return `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm sq-bank-join-btn" data-action="toggle-join-bank" title="单独将此题库加入「我的学习」">+ 加入</button>`;
};

/** 渲染右栏顶栏元信息与操作按钮 */
export const renderCourseTopbarParts = ({ course, isLoggedIn = false, adminMenuHtml = "" }) => {
  if (!course) {
    return {
      metaHtml: '<span class="sq-detail-org">未选择课程</span>',
      opsHtml: adminMenuHtml
    };
  }
  const totalQ = course.banks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
  const orgPath = [course.collegeName, course.majorName].filter(Boolean).join(" / ") || "公共与通识";
  return {
    metaHtml: `
      <span class="sq-detail-code">${escapeHtml(course.code || "—")}</span>
      <span class="sq-detail-org">${escapeHtml(orgPath)}</span>
      <span class="sq-detail-dot" aria-hidden="true">·</span>
      <span class="sq-detail-org">${course.banks.length} 套 · ${totalQ} 题</span>
    `,
    opsHtml: `${renderCourseJoinBtnHtml(course, isLoggedIn)}${adminMenuHtml}`
  };
};

/** 渲染右栏：当前选中课程正文与旗下题库（支持单选、⌘/Ctrl 多选、Shift 连选） */
export const renderCourseDetailHtml = ({ course, selectedBankIds = [], joinedBankIds = [], isLoggedIn = false, isAdmin = false }) => {
  if (!course) {
    return renderEmptyStateHtml({
      icon: "book",
      title: "请从左侧选择一门课程",
      desc: "选中课程后，可查看全部题库、加入「我的学习」或直接开始练习。"
    });
  }
  const desc = isMeaningfulDesc(course.description) ? course.description.trim() : "";
  const joinedBankSet = new Set(joinedBankIds);
  const selectedSet = new Set(selectedBankIds);
  const multiCount = selectedSet.size;

  const banksHtml = course.banks.map((b, idx) => {
    const isNotes = (b.category || "theory") === "notes";
    const catLabel = BANK_CATEGORIES[b.category || "theory"] || "理论";
    const bDesc = isMeaningfulDesc(b.description) ? b.description.trim() : "";
    const isSel = selectedSet.has(b.id);
    const primaryMode = isNotes ? "recite" : "order";
    const primaryText = isNotes ? "开始背题" : "开始刷题";
    const altMode = isNotes ? "order" : "recite";
    const altText = isNotes ? "刷题" : "背题";
    const bankCode = course.code ? `${course.code}-${idx + 1}` : `#${idx + 1}`;
    return `
      <div class="sq-bank-row ${isSel ? "is-selected" : ""}" data-bank-id="${escapeHtml(b.id)}" data-select-bank="${escapeHtml(b.id)}">
        <div class="sq-bank-main">
          <div class="sq-bank-title-line">
            ${b.locked ? `<span class="square-lock-ico" title="加密题库">${iconSvg("lock", 13)}</span>` : ""}
            <span class="sq-bank-name">${escapeHtml(b.name || "未命名题库")}</span>
            <span class="sq-bank-code">${escapeHtml(bankCode)}</span>
            <span class="sq-bank-tag">${escapeHtml(catLabel)}</span>
          </div>
          ${bDesc ? `<p class="sq-bank-desc">${escapeHtml(bDesc)}</p>` : ""}
        </div>
        <div class="sq-bank-actions">
          <span class="sq-bank-count">${Number(b.questionCount || 0)} 题</span>
          ${renderSingleBankJoinHtml({ bankId: b.id, courseEnrolled: course.enrolled, joinedBankSet, isLoggedIn })}
          <button type="button" class="qs-btn qs-btn--soft qs-btn--sm" data-action="practice" data-mode="${primaryMode}">${primaryText}</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-action="practice" data-mode="${altMode}">${altText}</button>
          ${renderBankMoreMenuHtml(b, isAdmin)}
        </div>
      </div>
    `;
  }).join("");

  const secRightHtml = multiCount > 1
    ? `
      <div class="sq-batch-bar">
        <span class="sq-batch-count">已选 <strong>${multiCount}</strong> 套</span>
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-batch-banks="join">批量加入学习</button>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-batch-banks="remove">批量移出</button>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-batch-banks="clear">取消</button>
      </div>
    `
    : `<span class="sq-multi-hint">支持 ⌘ / Ctrl 多选、Shift 连选</span>`;

  return `
    <div class="sq-detail-head">
      <h2 class="sq-detail-title">${escapeHtml(course.name)}</h2>
      ${desc ? `<p class="sq-detail-desc">${escapeHtml(desc)}</p>` : ""}
    </div>

    <div class="sq-detail-section">
      <div class="sq-detail-sec-head">
        <span>包含题库（${course.banks.length}）</span>
        ${secRightHtml}
      </div>
      <div class="sq-bank-list">${banksHtml}</div>
    </div>
  `;
};
