import { BANK_CATEGORIES, escapeHtml, getBankPracticeState } from "../../api.js";
import { formatShanghaiDateTime, shanghaiToday } from "../../core/shanghai-time.js";
import { renderIconBtnHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";
import { renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderTickerHtml } from "../../ui/ticker.js";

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

/** 汇总所有题库的今日到期复习队列，供题库中心跨库一键复习 */
export const renderDueReviewBannerHtml = (banks = []) => {
  const now = Date.now();
  const list = [];
  let totalDue = 0;
  for (const b of banks) {
    const due = Math.min(Number(b.questionCount || 0), countDueReviewFromState(getBankPracticeState(b.id), now));
    if (due > 0) {
      totalDue += due;
      list.push({ id: b.id, name: b.name, due });
    }
  }
  if (!totalDue) return "";
  list.sort((a, b) => b.due - a.due);
  const top = list[0];
  const pills = list.slice(0, 3).map((it) => `
    <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-review-bank="${escapeHtml(it.id)}" title="进入「${escapeHtml(it.name)}」待复习队列">
      <span>${escapeHtml(it.name)}</span>
      <span class="qs-tag qs-tag--warn">${it.due}</span>
    </button>
  `).join("");
  return `
    <div id="banks-due-review-bar" class="qs-bar" style="margin-bottom:8px;padding:8px 12px;border-radius:var(--r-md);border:1px solid var(--line);background:var(--surface);justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <div class="row-gap" style="gap:8px;min-width:0;flex-wrap:wrap;">
        <span class="qs-tag qs-tag--warn" style="display:inline-flex;align-items:center;gap:4px;">${iconSvg("rotate", 13)}今日待复习</span>
        <span style="font-size:0.84rem;color:var(--ink);">共 <strong>${totalDue}</strong> 题已到期（涉及 ${list.length} 个题库）</span>
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">${pills}${list.length > 3 ? `<span class="muted-text" style="font-size:0.75rem;">等 ${list.length} 库</span>` : ""}</div>
      </div>
      <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-review-bank="${escapeHtml(top.id)}">
        ${iconSvg("play", 13)}<span>立即复习</span>
      </button>
    </div>
  `;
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

const parseExamTimeMs = (v) => {
  const s = String(v || "").trim();
  if (!s) return NaN;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  return Date.parse(iso.includes("+") || iso.endsWith("Z") ? iso : `${iso}+08:00`);
};

/** 顶部单行考试动态条（单条静止清爽展示、多条自动循环滚动，保留 #banks-upcoming-exams #banks-go-exams 契约） */
export const renderBanksTickerHtml = ({ upcomingExams = [], examNotices = [], isAdmin = false }) => {
  const now = Date.now();
  const items = [];
  for (const ex of upcomingExams) {
    const st = parseExamTimeMs(ex.startTime);
    const live = !Number.isFinite(st) || st <= now;
    const endLabel = ex.endTime ? `截止 ${formatShanghaiDateTime(ex.endTime) || ex.endTime}` : "点击进入在线考场";
    items.push({
      badge: live ? "进行中" : "即将开始",
      tone: live ? "ok" : "warn",
      title: ex.title || "在线考试",
      meta: endLabel,
      tooltip: `${ex.title} · ${endLabel}`,
      data: { "ticker-exam": ex.id }
    });
  }
  examNotices.forEach((n, idx) => {
    const dateMatch = String(n.timeText || "").match(/\b(\d{4}-\d{2}-\d{2})\b/);
    const cd = formatExamCountdown(dateMatch?.[1] || "");
    if (cd?.text === "考试已过") return;
    const meta = [n.timeText, n.duration, n.note].filter(Boolean).join(" · ");
    items.push({
      badge: cd?.fullText || "考试安排",
      tone: cd?.tone || "accent",
      title: n.title || "考试通知",
      meta,
      tooltip: meta || n.title || "",
      data: { "ticker-notice": String(idx) }
    });
  });
  if (!items.length) return "";
  const rightParts = [];
  if (items.length > 1) {
    rightParts.push(`<button type="button" id="banks-all-notices" class="qs-btn qs-btn--ghost qs-btn--sm" title="一次查看全部考试与考期日程">日程 (${items.length})</button>`);
  }
  if (upcomingExams.length) {
    rightParts.push('<button type="button" id="banks-go-exams" class="qs-btn qs-btn--soft qs-btn--sm">考场 →</button>');
  }
  if (isAdmin) {
    rightParts.push(renderIconBtnHtml({ id: "btn-edit-exam-notices", icon: "settings", title: "编辑考试安排" }));
  }
  return renderTickerHtml({
    id: "banks-notice-ticker",
    leadIcon: "bell",
    leadText: upcomingExams.length ? "考试动态" : "考试安排",
    items,
    rightHtml: rightParts.join("")
  });
};

/** 中间栏顶部极简下划线性质页签 */
export const renderCategoryTabsHtml = (activeCategory = "") => {
  const items = [{ value: "", label: "全部" }, ...Object.entries(BANK_CATEGORIES).map(([k, lbl]) => ({ value: k, label: lbl }))];
  return `
    <div class="banks-cat-tabs" role="tablist" aria-label="按题库性质筛选">
      ${items.map((it) => `
        <button type="button" role="tab" class="banks-cat-tab ${activeCategory === it.value ? "is-active" : ""}" data-cat-filter="${escapeHtml(it.value)}" aria-selected="${activeCategory === it.value ? "true" : "false"}">${escapeHtml(it.label)}</button>
      `).join("")}
    </div>
  `;
};

export const renderBankTagsHtml = (bank, { hideSubject = false } = {}) => {
  const cat = bank.category || "theory";
  const catTag = `<span class="cat-pill" data-cat="${escapeHtml(cat)}">${BANK_CATEGORIES[cat] || "理论"}</span>`;
  if (hideSubject) return catTag;
  const subLabel = bank.subjectName || (bank.folder && bank.folder !== "默认分组" ? bank.folder : "");
  const subTag = subLabel ? `<span class="qs-tag">${escapeHtml(subLabel)}</span>` : "";
  return `${catTag}${subTag}`;
};

/** 顶部极简合并状态条（替代厚重的考试跑马灯与待复习大横幅，保留 #banks-upcoming-exams #banks-go-exams 契约） */
export const renderBanksCompactStripHtml = ({ banks = [], upcomingExams = [], examNotices = [], isAdmin = false }) => {
  const now = Date.now();
  let totalDue = 0;
  let topDueBank = null;
  for (const b of banks) {
    const due = Math.min(Number(b.questionCount || 0), countDueReviewFromState(getBankPracticeState(b.id), now));
    if (due > 0) {
      totalDue += due;
      if (!topDueBank || due > topDueBank.due) topDueBank = { id: b.id, name: b.name, due };
    }
  }
  const activeNotices = examNotices.filter((n) => {
    const m = String(n.timeText || "").match(/\b(\d{4}-\d{2}-\d{2})\b/);
    return formatExamCountdown(m?.[1] || "")?.text !== "考试已过";
  });
  const totalExamCount = upcomingExams.length + activeNotices.length;
  if (!totalDue && !totalExamCount) return "";

  const leftHtml = totalDue
    ? `
      <div class="banks-strip-left">
        <span class="banks-strip-dot" aria-hidden="true"></span>
        <span class="banks-strip-text">今日待复习 <strong>${totalDue}</strong> 题</span>
        <button type="button" class="qs-btn qs-btn--soft qs-btn--sm" data-review-bank="${escapeHtml(topDueBank.id)}">
          ${iconSvg("play", 12)}<span>立即复习</span>
        </button>
      </div>
    `
    : `<div class="banks-strip-left"><span class="banks-strip-text muted-text">近期考试动态</span></div>`;

  const rightParts = [];
  const leadExam = upcomingExams[0] || null;
  const leadTitle = leadExam?.title || activeNotices[0]?.title || "";
  if (leadTitle) {
    rightParts.push(`<span class="banks-strip-exam" title="${escapeHtml(leadTitle)}">${iconSvg("bell", 13)}<span>${escapeHtml(leadTitle)}</span></span>`);
  }
  if (totalExamCount > 1) {
    rightParts.push(`<button type="button" id="banks-all-notices" class="qs-btn qs-btn--ghost qs-btn--sm" title="查看全部考试动态与考期日程">日程 (${totalExamCount})</button>`);
  }
  if (upcomingExams.length) {
    rightParts.push('<button type="button" id="banks-go-exams" class="qs-btn qs-btn--ghost qs-btn--sm">考场 →</button>');
  }
  if (isAdmin && totalExamCount > 0) {
    rightParts.push(renderIconBtnHtml({ id: "btn-edit-exam-notices", icon: "settings", title: "编辑考试安排" }));
  }
  return `
    <div id="banks-due-review-bar" class="banks-status-strip">
      ${leftHtml}
      <div id="banks-upcoming-exams" class="banks-strip-right">${rightParts.join("")}</div>
    </div>
  `;
};

export const renderSubjectOverviewHtml = (subject, subjectBanks) => {
  if (!subject) return "";
  const total = subjectBanks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
  const done = subjectBanks.reduce((s, b) => s + getBankStats(b).done, 0);
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const cd = formatExamCountdown(subject.examDate);
  return `
    <div class="subject-inline-summary">
      <div class="subject-inline-left">
        <button type="button" id="btn-back-all-subjects" class="qs-btn qs-btn--ghost qs-btn--sm">${iconSvg("chevronLeft", 13)}<span>全部科目</span></button>
        ${subject.term ? `<span class="qs-tag">${escapeHtml(subject.term)}</span>` : ""}
        ${cd ? `<span class="qs-tag qs-tag--${cd.tone || "accent"}">${escapeHtml(cd.fullText)}</span>` : ""}
        <span class="muted-text subject-inline-meta">已练 ${done} / ${total} 题</span>
      </div>
      <div class="subject-ov-prog">
        <div class="wb-track" style="flex:1;"><span style="width:${pct}%"></span></div>
        <span class="bank-pct-num">${pct}%</span>
      </div>
    </div>
  `;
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
    { type: "group", label: "本题库复习" },
    { value: "practice-review", label: "到期复习", icon: "rotate", data: { "bank-id": bid } },
    { value: "practice-wrong", label: "本题库错题", icon: "alert", data: { "bank-id": bid } },
    { value: "practice-favorite", label: "本题库收藏", icon: "star", data: { "bank-id": bid } },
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

const buildBankMetaLine = (bank, st) => {
  const parts = [`${st.total} 题`, `已练 ${st.done}`];
  if (st.wrong > 0) parts.push(`错 ${st.wrong}`);
  if (st.fav > 0) parts.push(`藏 ${st.fav}`);
  if (isMeaningfulDesc(bank.description)) parts.push(escapeHtml(bank.description));
  return parts.join(" · ");
};

const renderBankItemHtml = (bank, viewMode, { st, isCurrent, isAdmin, hideSubject }) => {
  const isNotes = (bank.category || "theory") === "notes";
  const primaryMode = isNotes ? "recite" : "order";
  const primaryText = isNotes ? (st.done > 0 ? "继续背题" : "开始背题") : (st.done > 0 ? "继续刷题" : "开始刷题");
  const altMode = isNotes ? "order" : "recite";
  const altText = isNotes ? "刷题" : "背题";
  const tagsHtml = renderBankTagsHtml(bank, { hideSubject });
  const moreMenu = renderBankMoreMenuHtml(bank, isAdmin);

  if (viewMode === "grid") {
    return `
      <div class="bank-card ${isCurrent ? "selected" : ""}" data-bank-id="${escapeHtml(bank.id)}">
        <div>
          <div class="bank-card-head">
            <div class="row-gap" style="flex:1;min-width:0;flex-wrap:nowrap;cursor:pointer;" data-select-bank="${escapeHtml(bank.id)}" title="双击直接${primaryText}">
              <span class="bank-cover-sm ${isNotes ? "is-notes" : ""}">${iconSvg(isNotes ? "eye" : "book", 16)}</span>
              <div style="min-width:0;">
                <h3 class="bank-card-title">${bank.locked ? iconSvg("lock", 13) : ""}<span>${escapeHtml(bank.name)}</span></h3>
                <div class="row-gap" style="margin-top:5px;gap:5px;">${tagsHtml}</div>
              </div>
            </div>
            ${moreMenu}
          </div>
          <div class="bank-card-meta" style="margin-top:10px;">${buildBankMetaLine(bank, st)}</div>
          <div class="row-gap" style="margin-top:12px;"><div class="wb-track" style="flex:1;"><span style="width:${st.pct}%"></span></div><span class="bank-pct-num">${st.pct}%</span></div>
        </div>
        <div class="row-gap" style="gap:8px;margin-top:4px;">
          <button type="button" class="qs-btn ${isCurrent ? "qs-btn--primary" : "qs-btn--soft"} qs-btn--sm" style="flex:1;" data-action="practice" data-mode="${primaryMode}">${primaryText}</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-action="practice" data-mode="${altMode}">${altText}</button>
        </div>
      </div>
    `;
  }
  return `
    <div class="qs-row banks-list-row ${isCurrent ? "is-selected" : ""}" data-bank-id="${escapeHtml(bank.id)}">
      <div class="qs-row-main" data-select-bank="${escapeHtml(bank.id)}" title="双击直接${primaryText}">
        <span class="bank-cover-sm ${isNotes ? "is-notes" : ""}">${iconSvg(isNotes ? "eye" : "book", 16)}</span>
        <div class="qs-row-body">
          <div class="qs-row-title">${bank.locked ? iconSvg("lock", 13) : ""}<span>${escapeHtml(bank.name)}</span>${tagsHtml}</div>
          <div class="qs-row-meta">${buildBankMetaLine(bank, st)}</div>
        </div>
      </div>
      <div class="qs-row-right">
        <div class="bank-row-prog"><div class="wb-track" style="flex:1;"><span style="width:${st.pct}%"></span></div><span class="bank-pct-num">${st.pct}%</span></div>
        <button type="button" class="qs-btn ${isCurrent ? "qs-btn--primary" : "qs-btn--soft"} qs-btn--sm" data-action="practice" data-mode="${primaryMode}">${primaryText}</button>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-action="practice" data-mode="${altMode}">${altText}</button>
        ${moreMenu}
      </div>
    </div>
  `;
};

const renderItemsCollectionHtml = (list, viewMode, ctx, hideSubject = false) => {
  const html = list.map((b) => renderBankItemHtml(b, viewMode, {
    st: getBankStats(b),
    isCurrent: b.id === ctx.currentActiveId,
    isAdmin: ctx.isAdmin,
    hideSubject
  })).join("");
  return viewMode === "grid" ? `<div class="cards-grid">${html}</div>` : `<div class="qs-list">${html}</div>`;
};

const renderSubjectGroupBlockHtml = (subject, groupBanks, viewMode, ctx) => {
  const total = groupBanks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
  const done = groupBanks.reduce((s, b) => s + getBankStats(b).done, 0);
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const cd = subject ? formatExamCountdown(subject.examDate) : null;
  const subId = subject ? subject.id : "__none__";
  return `
    <section class="subject-group-block" data-group-subject="${escapeHtml(subId)}">
      <div class="subject-group-head" data-enter-subject="${escapeHtml(subId)}" title="点击进入该科目查看分模块详情">
        <div class="subject-group-head-left">
          <span class="subject-group-name">${escapeHtml(subject ? subject.name : "未分类题库")}</span>
          ${subject?.term ? `<span class="qs-tag">${escapeHtml(subject.term)}</span>` : ""}
          ${cd ? `<span class="qs-tag qs-tag--${cd.tone || "accent"}">${escapeHtml(cd.fullText)}</span>` : ""}
        </div>
        <div class="subject-group-head-right">
          <span class="muted-text" style="font-size:0.75rem;">${groupBanks.length} 模块 · ${total} 题</span>
          <div class="subject-group-prog"><div class="wb-track" style="flex:1;"><span style="width:${pct}%"></span></div><span class="bank-pct-num">${pct}%</span></div>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-enter-subject="${escapeHtml(subId)}">进入 →</button>
        </div>
      </div>
      <div class="subject-group-body">${renderItemsCollectionHtml(groupBanks, viewMode, ctx, true)}</div>
    </section>
  `;
};

export const renderGroupedBanksHtml = (opts) => {
  const { visibleBanks, subjects, activeSubjectId, activeCategory, keyword, viewMode } = opts;
  if (!visibleBanks.length) {
    return renderEmptyStateHtml({
      icon: "book",
      title: "当前筛选下暂无题库",
      desc: "可切换科目/性质筛选，或通过左侧管理菜单新建题库。"
    });
  }
  if (!activeSubjectId && !keyword.trim() && subjects.length > 0) {
    const bySub = new Map();
    for (const b of visibleBanks) {
      const k = b.subjectId || "__none__";
      if (!bySub.has(k)) bySub.set(k, []);
      bySub.get(k).push(b);
    }
    const orderedIds = [...subjects.map((s) => s.id).filter((id) => bySub.has(id)), ...(bySub.has("__none__") ? ["__none__"] : [])];
    const subMap = new Map(subjects.map((s) => [s.id, s]));
    return `<div class="subject-group-list">${orderedIds.map((id) => renderSubjectGroupBlockHtml(subMap.get(id) || null, bySub.get(id), viewMode, opts)).join("")}</div>`;
  }
  const hideSub = Boolean(activeSubjectId && activeSubjectId !== "__none__");
  if (activeSubjectId && !activeCategory) {
    const noteBanks = visibleBanks.filter((b) => (b.category || "theory") === "notes");
    const quizBanks = visibleBanks.filter((b) => (b.category || "theory") !== "notes");
    if (noteBanks.length && quizBanks.length) {
      return `
        <div class="module-section">
          <div class="module-section-head"><span>刷题题库</span><span class="muted-text">${quizBanks.length} 个</span></div>
          ${renderItemsCollectionHtml(quizBanks, viewMode, opts, hideSub)}
        </div>
        <div class="module-section">
          <div class="module-section-head is-notes"><span>课本重点 · 老师标注知识点</span><span class="muted-text">${noteBanks.length} 个</span></div>
          ${renderItemsCollectionHtml(noteBanks, viewMode, opts, hideSub)}
        </div>
      `;
    }
  }
  return renderItemsCollectionHtml(visibleBanks, viewMode, opts, hideSub);
};
