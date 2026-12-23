import { BANK_CATEGORIES, escapeHtml, getBankPracticeState } from "../../api.js";
import { shanghaiToday } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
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

/** 渲染中栏：紧凑课程列表（点击选中，不跳页） */
export const renderCourseListColHtml = ({ courses = [], selectedCourseId = "", isLoggedIn = false, isJoinedView = false }) => {
  if (!courses.length) {
    return isJoinedView
      ? `<div class="sq-empty-col muted-text">暂未加入任何课程<br>可从左侧学院目录挑选或直接开始刷题</div>`
      : `<div class="sq-empty-col muted-text">当前筛选下暂无课程</div>`;
  }
  return courses.map((c) => {
    const active = c.id === selectedCourseId;
    const totalQ = c.banks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
    const joined = isLoggedIn && (c.enrolled || c.inLearning);
    return `
      <button type="button" class="sq-course-item ${active ? "is-selected" : ""}" data-select-course="${escapeHtml(c.id)}" aria-current="${active ? "true" : "false"}">
        <div class="sq-course-left">
          <span class="sq-course-name">${escapeHtml(c.name)}</span>
          <div class="sq-course-code-row">
            <span class="sq-course-code">${escapeHtml(c.code || "—")}</span>
            ${joined ? `<span class="sq-joined-dot" title="${c.enrolled ? "已整门加入我的学习" : "已有在学题库"}">${c.enrolled ? "已加" : "在学"}</span>` : ""}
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
    return `<span class="sq-bank-joined-tag" title="已随整门课程加入我的学习，如需退课请点右上角「✓ 已加入」">已随课加入</span>`;
  }
  if (isLoggedIn && joinedBankSet.has(bankId)) {
    return `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm sq-bank-join-btn is-joined" data-action="toggle-join-bank" title="从「我的学习」移出此题库（保留历史刷题记录）">✓ 已加入</button>`;
  }
  return `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm sq-bank-join-btn" data-action="toggle-join-bank" title="单独将此题库加入「我的学习」">+ 加入</button>`;
};

/** 渲染右栏顶栏元信息与操作按钮（滚动后渐显课程名与题量） */
export const renderCourseTopbarParts = ({ course, adminMenuHtml = "" }) => {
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
      ${course.code ? `<span class="sq-detail-code">${escapeHtml(course.code)}</span>` : ""}
      <span class="sq-detail-org" style="color:var(--ink);font-weight:600;">${escapeHtml(course.name)}</span>
      <span class="sq-detail-dot" aria-hidden="true">·</span>
      <span class="sq-detail-org">${escapeHtml(orgPath)} · ${course.banks.length} 套 · ${totalQ} 题</span>
    `,
    opsHtml: adminMenuHtml
  };
};

/** 渲染右栏：当前选中课程正文与旗下题库（支持单选、⌘/Ctrl 多选、Shift 连选与按性质筛选） */
export const renderCourseDetailHtml = ({ course, selectedBankIds = [], joinedBankIds = [], bankCatFilter = "all", isLoggedIn = false, isAdmin = false }) => {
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
  const catCounts = new Map();
  for (const b of course.banks) {
    const k = b.category || "theory";
    catCounts.set(k, (catCounts.get(k) || 0) + 1);
  }
  const activeCat = bankCatFilter !== "all" && catCounts.has(bankCatFilter) ? bankCatFilter : "all";
  const catSelectHtml = catCounts.size >= 2
    ? `<select id="sq-bank-cat-select" class="sq-cat-select" aria-label="按题库类型筛选">
         <option value="all"${activeCat === "all" ? " selected" : ""}>全部类型 (${course.banks.length})</option>
         ${[...catCounts.entries()].map(([k, cnt]) => (
           `<option value="${escapeHtml(k)}"${activeCat === k ? " selected" : ""}>${escapeHtml(BANK_CATEGORIES[k] || "理论")} (${cnt})</option>`
         )).join("")}
       </select>`
    : "";

  const sortedBanks = [...course.banks].sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh-CN", { numeric: true }));
  const banksHtml = sortedBanks
    .map((b, idx) => ({ b, idx }))
    .filter(({ b }) => activeCat === "all" || (b.category || "theory") === activeCat)
    .map(({ b, idx }) => {
    const catLabel = BANK_CATEGORIES[b.category || "theory"] || "理论";
    const bDesc = isMeaningfulDesc(b.description) ? b.description.trim() : "";
    const isSel = selectedSet.has(b.id);
    const st = isLoggedIn ? getBankStats(b) : null;
    const hasProgress = Boolean(st && st.done > 0);
    const primaryText = hasProgress ? "继续刷题" : "开始刷题";
    const bankCode = course.code ? `${course.code}-${idx + 1}` : `#${idx + 1}`;
    const countHtml = hasProgress
      ? `<div class="sq-bank-prog${st.pct >= 100 ? " is-done" : ""}" title="已刷 ${st.done}/${st.total} 题（${st.pct}%）">
           <span class="sq-bank-prog-txt"><strong>${st.done}</strong>/${st.total} · ${st.pct}%</span>
           <span class="wb-track sq-bank-bar" aria-hidden="true"><span style="width:${st.pct}%"></span></span>
         </div>`
      : `<span class="sq-bank-count">${Number(b.questionCount || 0)} 题</span>`;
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
          ${countHtml}
          ${renderSingleBankJoinHtml({ bankId: b.id, courseEnrolled: course.enrolled, joinedBankSet, hasProgress, isLoggedIn })}
          <button type="button" class="qs-btn qs-btn--soft qs-btn--sm" data-action="practice" data-mode="order">${primaryText}</button>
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
    : catSelectHtml;

  const totalQ = course.banks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
  const orgPath = [course.collegeName, course.majorName].filter(Boolean).join(" / ") || "公共与通识";
  return `
    <div class="sq-detail-head">
      <div class="sq-dash-head-main">
        <div class="sq-dash-title-row">
          <h2 class="sq-detail-title">${escapeHtml(course.name)}</h2>
          ${course.code ? `<span class="sq-detail-code">${escapeHtml(course.code)}</span>` : ""}
        </div>
        <span class="sq-dash-sub">${escapeHtml(orgPath)} · ${course.banks.length} 套题库 · 共 ${totalQ} 题${desc ? ` · ${escapeHtml(desc)}` : ""}</span>
      </div>
      ${renderCourseJoinBtnHtml(course, isLoggedIn)}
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

const getCourseMajorKey = (course) => {
  if (!course?.majorName) return "";
  const cKey = course.collegeName ? (course.collegeId || course.collegeName) : "__public__";
  return `major:${cKey}::${course.majorId || course.majorName}`;
};

/** 渲染中栏（学院态）：该学院下的专业清单 */
export const renderMajorListColHtml = ({ majors = [], courses = [], isLoggedIn = false }) => {
  if (!majors.length) return `<div class="sq-empty-col muted-text">当前学院暂无专业分类</div>`;
  return majors.map((maj) => {
    const majCourses = courses.filter((c) => getCourseMajorKey(c) === maj.nodeKey);
    const totalBanks = majCourses.reduce((s, c) => s + c.banks.length, 0);
    const learningCnt = isLoggedIn ? majCourses.filter((c) => c.enrolled || c.inLearning).length : 0;
    return `
      <button type="button" class="sq-course-item sq-major-item" data-select-major="${escapeHtml(maj.nodeKey)}">
        <div class="sq-course-left">
          <span class="sq-course-name">${escapeHtml(maj.name)}</span>
          <div class="sq-course-code-row">
            <span class="sq-course-code">${escapeHtml(maj.code || `${totalBanks} 套题库`)}</span>
            ${learningCnt > 0 ? `<span class="sq-joined-dot">在学 ${learningCnt}</span>` : ""}
          </div>
        </div>
        <div class="sq-course-right sq-major-right">
          <span class="sq-course-stat"><strong>${majCourses.length}</strong> 门</span>
          <span class="sq-major-chev" aria-hidden="true">${iconSvg("chevronRight", 13)}</span>
        </div>
      </button>
    `;
  }).join("");
};

/** 渲染右栏顶栏（学院 Dashboard 态；多选 >= 2 门课时直接置顶展示批量操作条，滚动到任意位置都触手可及） */
export const renderCollegeTopbarParts = ({ college, courses = [], selectedCourseIds = [], isLoggedIn = false, adminMenuHtml = "" }) => {
  if (selectedCourseIds.length > 1) {
    return {
      metaHtml: `
        <div class="sq-batch-bar">
          <span class="sq-batch-count">已选 <strong>${selectedCourseIds.length}</strong> 门</span>
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-batch-courses="join">批量加入课程</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-batch-courses="remove">批量退出</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-batch-courses="clear">取消</button>
        </div>
      `,
      opsHtml: adminMenuHtml
    };
  }
  const totalBanks = courses.reduce((s, c) => s + c.banks.length, 0);
  const totalQ = courses.reduce((s, c) => s + c.banks.reduce((bs, b) => bs + Number(b.questionCount || 0), 0), 0);
  const learningCnt = isLoggedIn ? courses.filter((c) => c.enrolled || c.inLearning).length : 0;
  return {
    metaHtml: `
      ${college.code ? `<span class="sq-detail-code">${escapeHtml(college.code)}</span>` : ""}
      <span class="sq-detail-org">${escapeHtml(college.name)}</span>
      <span class="sq-detail-dot" aria-hidden="true">·</span>
      <span class="sq-detail-org">${college.majors.length} 个专业 · ${courses.length} 门课 · ${totalBanks} 套 · ${totalQ} 题</span>
      ${learningCnt > 0 ? `<span class="sq-joined-dot">在学 ${learningCnt}</span>` : ""}
    `,
    opsHtml: adminMenuHtml
  };
};

const renderDashCourseJoinHtml = (c, isLoggedIn) => {
  if (c.isFallback) return "";
  if (isLoggedIn && c.enrollSource === "inherited") return `<span class="sq-bank-joined-tag">班级课程</span>`;
  if (isLoggedIn && c.enrolled) {
    return `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm sq-bank-join-btn is-joined" data-course-join="${escapeHtml(c.id)}" data-enrolled="1" title="点击退出该课程（保留历史刷题记录）">✓ 已加入</button>`;
  }
  return `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm sq-bank-join-btn" data-course-join="${escapeHtml(c.id)}" data-enrolled="0" title="整门加入「我的学习」">+ 加入</button>`;
};

const renderDashCourseCardHtml = (c, majorKey, isLoggedIn, isSelected = false) => {
  const totalQ = c.banks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
  const desc = isMeaningfulDesc(c.description) ? c.description.trim() : "顺序刷题、错题自动收录与模拟自测";
  let done = 0;
  if (isLoggedIn) {
    for (const b of c.banks) done += getBankStats(b).done;
  }
  const pct = totalQ > 0 ? Math.min(100, Math.round((done / totalQ) * 100)) : 0;
  const isJoined = isLoggedIn && (c.enrolled || c.inLearning);
  const rightMetaHtml = done > 0
    ? `<div class="sq-dash-prog">
         <span class="sq-dash-prog-txt"><strong>${done}</strong>/${totalQ} · ${pct}%</span>
         <span class="wb-track sq-dash-bar" aria-hidden="true"><span style="width:${pct}%"></span></span>
       </div>`
    : `<span class="sq-dash-meta">${c.banks.length} 套 · ${totalQ} 题</span>`;
  return `
    <div role="button" tabindex="0" class="sq-dash-card${isJoined ? " is-joined" : ""}${isSelected ? " is-selected" : ""}" data-dash-course="${escapeHtml(c.id)}" data-dash-major="${escapeHtml(majorKey)}">
      <div class="sq-dash-main">
        <div class="sq-dash-card-top">
          <strong class="sq-dash-title">${escapeHtml(c.name)}</strong>
          <span class="sq-dash-code">${escapeHtml(c.code || "—")}</span>
        </div>
        <p class="sq-dash-desc">${escapeHtml(desc)}</p>
      </div>
      <div class="sq-dash-right">
        ${rightMetaHtml}
        ${renderDashCourseJoinHtml(c, isLoggedIn)}
        <button type="button" class="sq-dash-open-btn" data-dash-open="${escapeHtml(c.id)}" data-dash-major="${escapeHtml(majorKey)}" title="进入该课程查看题库" aria-label="进入课程">${iconSvg("chevronRight", 13)}</button>
      </div>
    </div>
  `;
};

/** 渲染右栏（学院态）：按专业分组的课程总览 Dashboard（支持单选、⌘/Ctrl 多选、Shift 连选、双击进入） */
export const renderCollegeDashboardHtml = ({ college, courses = [], selectedCourseIds = [], isLoggedIn = false, isJoinedScope = false }) => {
  if (!courses.length) {
    return renderEmptyStateHtml({
      icon: "book",
      title: isJoinedScope ? "该学院下暂无已加课程" : "当前学院暂无课程",
      desc: "可切换其他学院，或使用右上角全局搜索快速定位课程。"
    });
  }
  const totalBanks = courses.reduce((s, c) => s + c.banks.length, 0);
  const learningCnt = isLoggedIn ? courses.filter((c) => c.enrolled || c.inLearning).length : 0;
  const selSet = new Set(selectedCourseIds);
  const usedIds = new Set();
  const sections = [];

  for (const maj of college.majors) {
    const list = courses.filter((c) => getCourseMajorKey(c) === maj.nodeKey);
    if (!list.length) continue;
    list.forEach((c) => usedIds.add(c.id));
    const unjoinedCount = list.filter((c) => !c.isFallback && !c.enrolled).length;
    const majorJoinHtml = isLoggedIn && unjoinedCount === 0
      ? `<span class="sq-bank-joined-tag sq-major-joined-tag">✓ 已全加</span>`
      : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm sq-major-join-btn" data-join-major="${escapeHtml(maj.nodeKey)}" data-major-name="${escapeHtml(maj.name)}" title="将「${escapeHtml(maj.name)}」下全部课程加入我的学习">+ 加入本专业</button>`;
    sections.push(`
      <section class="sq-dash-group">
        <div class="sq-dash-group-head">
          <div class="sq-dash-group-left">
            <span class="sq-dash-group-name">${escapeHtml(maj.name)}</span>
            <span class="sq-dash-group-cnt">${list.length} 门课</span>
          </div>
          <div class="sq-dash-group-ops">
            ${majorJoinHtml}
            <button type="button" class="sq-dash-enter-btn" data-select-major="${escapeHtml(maj.nodeKey)}">进入专业 →</button>
          </div>
        </div>
        <div class="sq-dash-grid">${list.map((c) => renderDashCourseCardHtml(c, maj.nodeKey, isLoggedIn, selSet.has(c.id))).join("")}</div>
      </section>
    `);
  }
  const rest = courses.filter((c) => !usedIds.has(c.id));
  if (rest.length) {
    sections.push(`
      <section class="sq-dash-group">
        <div class="sq-dash-group-head"><span class="sq-dash-group-name">其他课程</span><span class="sq-dash-group-cnt">${rest.length} 门课</span></div>
        <div class="sq-dash-grid">${rest.map((c) => renderDashCourseCardHtml(c, "", isLoggedIn, selSet.has(c.id))).join("")}</div>
      </section>
    `);
  }

  const totalQAll = courses.reduce((s, c) => s + c.banks.reduce((bs, b) => bs + Number(b.questionCount || 0), 0), 0);
  return `
    <div class="sq-dash-head">
      <div class="sq-dash-head-main">
        <div class="sq-dash-title-row">
          <h2 class="sq-detail-title">${escapeHtml(college.name)}</h2>
          ${college.code ? `<span class="sq-detail-code">${escapeHtml(college.code)}</span>` : ""}
        </div>
        <span class="sq-dash-sub">${isJoinedScope ? "已加课程总览" : `${college.majors.length} 个专业 · 共 ${totalQAll} 道试题`}</span>
      </div>
      <div class="sq-dash-stats">
        <span class="sq-dash-stat-pill"><strong>${courses.length}</strong> 门课程</span>
        <span class="sq-dash-stat-pill"><strong>${totalBanks}</strong> 套题库</span>
        ${learningCnt > 0 ? `<span class="sq-dash-stat-pill is-ok"><strong>${learningCnt}</strong> 门在学</span>` : ""}
      </div>
    </div>
    <div class="sq-dash-groups">${sections.join("")}</div>
  `;
};
