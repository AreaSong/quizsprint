import { BANK_CATEGORIES, escapeHtml, getBankPracticeState } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";
import { formatShanghaiDateTime, shanghaiToday } from "../../core/shanghai-time.js";
import { renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml, renderSegmentedHtml, renderStatStripHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { renderTickerHtml } from "../../ui/ticker.js";

const IGNORED_DESCS = new Set(["暂无简介", "自动从历史题库迁移的默认题库"]);

export const isMeaningfulDesc = (desc) => {
  const clean = String(desc || "").trim();
  return Boolean(clean && !IGNORED_DESCS.has(clean));
};

export const getBankStats = (bank) => {
  const pState = getBankPracticeState(bank.id);
  const total = Number(bank.questionCount || 0);
  const done = Math.min(total, Object.keys(pState.records || {}).length);
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return {
    done, total, pct,
    wrong: (pState.wrongIds || []).length,
    fav: (pState.favoriteIds || []).length,
    mastered: (pState.masteredIds || []).length
  };
};

export const formatExamCountdown = (examDate) => {
  if (!examDate) return null;
  const target = Date.parse(`${examDate}T00:00:00+08:00`);
  if (!Number.isFinite(target)) return null;
  const today = Date.parse(`${shanghaiToday()}T00:00:00+08:00`);
  const diffDays = Math.round((target - today) / 86400000);
  if (diffDays > 0) return { text: `距考试还有 ${diffDays} 天`, tone: diffDays <= 7 ? "warn" : "accent" };
  if (diffDays === 0) return { text: "今天考试", tone: "bad" };
  return { text: "考试已过", tone: "" };
};

const parseExamTimeMs = (v) => {
  const s = String(v || "").trim();
  if (!s) return NaN;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  return Date.parse(iso.includes("+") || iso.endsWith("Z") ? iso : `${iso}+08:00`);
};

/**
 * 将「在线考试提醒」与「考试安排」合并为单行横向连续滚动公告条（Marquee Ticker）。
 */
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
    const meta = [n.timeText, n.duration, n.note].filter(Boolean).join(" · ");
    items.push({
      badge: cd?.text || "考试安排",
      tone: cd?.tone || "accent",
      title: n.title || "考试通知",
      meta,
      tooltip: meta || n.title || "",
      data: { "ticker-notice": String(idx) }
    });
  });

  if (!items.length) return "";
  const rightParts = [];
  if (upcomingExams.length) {
    rightParts.push('<button type="button" id="banks-go-exams" class="qs-btn qs-btn--soft qs-btn--sm">考场 →</button>');
  }
  if (isAdmin) {
    rightParts.push(`<button type="button" id="btn-edit-exam-notices" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon" title="编辑考试安排">${iconSvg("settings", 14)}</button>`);
  }
  return renderTickerHtml({
    id: "banks-notice-ticker",
    leadIcon: "bell",
    leadText: upcomingExams.length ? "考试动态" : "考试安排",
    items,
    rightHtml: rightParts.join("")
  });
};

export const renderBankTagsHtml = (bank, { hideSubject = false } = {}) => {
  const cat = bank.category || "theory";
  const catTag = `<span class="cat-pill" data-cat="${escapeHtml(cat)}">${BANK_CATEGORIES[cat] || "理论"}</span>`;
  if (hideSubject) return catTag;
  const subLabel = bank.subjectName || (bank.folder && bank.folder !== "默认分组" ? bank.folder : "");
  const subTag = subLabel ? `<span class="qs-tag">${escapeHtml(subLabel)}</span>` : "";
  return `${catTag}${subTag}`;
};

const renderModeTilesHtml = (stats) => {
  const tiles = [
    { mode: "order", icon: "play", title: "顺序练习", tone: "tone-accent", meta: stats.total ? `${stats.done}/${stats.total}` : "全部", isCount: Boolean(stats.total) },
    { mode: "chapter", icon: "layers", title: "章节练习", tone: "tone-accent", meta: "分章", isCount: false },
    { mode: "random", icon: "shuffle", title: "随机练习", tone: "tone-violet", meta: "抽题", isCount: false },
    { mode: "recite", icon: "eye", title: "背题模式", tone: "tone-ok", meta: "看解", isCount: false },
    { mode: "wrong", icon: "alert", title: "错题本", tone: "tone-bad", meta: stats.wrong ? String(stats.wrong) : "0题", isCount: stats.wrong > 0 },
    { mode: "favorite", icon: "star", title: "收藏夹", tone: "tone-warn", meta: stats.fav ? String(stats.fav) : "0题", isCount: stats.fav > 0 },
    { mode: "type", icon: "sliders", title: "题型专项", tone: "tone-violet", meta: "分类", isCount: false },
    { mode: "exam", icon: "clock", title: "模拟考试", tone: "tone-warn", meta: "限时", isCount: false }
  ];
  return `
    <div class="mode-tiles">
      ${tiles.map((t) => `
        <button type="button" class="mode-tile ${t.tone}" data-wb-mode="${t.mode}">
          <span class="mode-tile-icon">${iconSvg(t.icon, 14)}</span>
          <span class="mode-tile-label">${t.title}</span>
          <span class="mode-tile-badge" data-count="${t.isCount ? "1" : "0"}">${t.meta}</span>
        </button>
      `).join("")}
    </div>
  `;
};

export const renderWorkbenchHtml = (bank, isAdmin = false) => {
  if (!bank) {
    return renderPaneHtml({
      className: "bank-workbench",
      bodyHtml: renderEmptyStateHtml({ icon: "book", title: "未选择题库", desc: "请先在左侧选择或新建一个题库。" })
    });
  }
  const st = getBankStats(bank);
  const isNotes = (bank.category || "theory") === "notes";
  const startMode = isNotes ? "recite" : "order";
  const startLabel = isNotes ? (st.done > 0 ? "继续背题" : "开始背题") : (st.done > 0 ? "继续刷题" : "开始刷题");
  const desc = isMeaningfulDesc(bank.description) ? escapeHtml(bank.description) : "支持顺序、分章、背题与限时模考";
  const statStrip = renderStatStripHtml([
    { label: "进度", value: `${st.pct}%`, tone: st.pct > 0 ? "accent" : "" },
    { label: "总题", value: st.total },
    { label: "已练", value: st.done },
    { label: "错题", value: st.wrong, tone: st.wrong > 0 ? "bad" : "" },
    { label: "收藏", value: st.fav, tone: st.fav > 0 ? "warn" : "" }
  ]);
  const headHtml = `
    <div class="wb-head-wrap">
      <div class="wb-top">
        <span class="bank-cover">${iconSvg(isNotes ? "eye" : "book", 17)}</span>
        <div style="min-width:0;flex:1;">
          <h2 class="wb-title">${bank.locked ? iconSvg("lock", 13) : ""}<span>${escapeHtml(bank.name)}</span></h2>
          <div class="row-gap" style="margin-top:5px;gap:5px;">${renderBankTagsHtml(bank)}</div>
        </div>
      </div>
      <div class="wb-sub" title="${desc}">${desc}</div>
    </div>
  `;
  const bodyHtml = `
    ${statStrip}
    <button type="button" id="wb-start-btn" class="qs-btn qs-btn--primary wb-primary-cta" data-start-mode="${startMode}">
      ${iconSvg(isNotes ? "eye" : "play", 14)}<span>${startLabel}</span>
    </button>
    ${renderModeTilesHtml(st)}
    <div class="qs-pane-spacer"></div>
  `;
  const bid = escapeHtml(bank.id);
  const footHtml = `
    <div class="row-gap" style="gap:4px;" data-bank-id="${bid}">
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-action="manage">${iconSvg("list", 13)}<span>${isAdmin ? "管理试题" : "查看试题"}</span></button>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-action="print">${iconSvg("book", 13)}<span>打印</span></button>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-action="export-xlsx">${iconSvg("layers", 13)}<span>导出</span></button>
    </div>
    ${isAdmin ? `<div data-bank-id="${bid}"><button type="button" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon" data-action="config" title="题库设置与加密">${iconSvg("settings", 14)}</button></div>` : ""}
  `;
  return renderPaneHtml({
    className: "bank-workbench",
    headClass: "qs-pane-head--stack wb-pane-head",
    headHtml,
    bodyClass: "qs-pane-body--flex",
    bodyHtml,
    footHtml
  });
};

const buildAdminMenuItems = (curSubject) => {
  const items = [
    { type: "group", label: "题库操作" },
    { value: "new-bank", label: "新建题库", icon: "plus" },
    { value: "go-import", label: "批量导题", icon: "layers" },
    { value: "merge-bank", label: "合并题库", icon: "shuffle" },
    { type: "sep" },
    { type: "group", label: "科目操作" },
    { value: "new-subject", label: "新建科目", icon: "book" }
  ];
  if (curSubject) {
    items.push(
      { value: "edit-subject", label: `编辑「${curSubject.name}」`, icon: "settings" },
      { value: "del-subject", label: `删除「${curSubject.name}」`, icon: "alert", danger: true }
    );
  }
  return items;
};

export const renderSubjectBarHtml = ({ terms, activeTerm, termSubjects, activeSubjectId, curSubject, banks, isAdmin }) => {
  const allCount = banks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
  const ungroupedCnt = banks.filter((b) => !b.subjectId).reduce((s, b) => s + Number(b.questionCount || 0), 0);
  const segItems = [
    { value: "", label: "全部科目", count: allCount },
    ...termSubjects.map((s) => ({ value: s.id, label: s.name, count: s.questionCount || 0 }))
  ];
  if (activeTerm === "ALL" && ungroupedCnt > 0) {
    segItems.push({ value: "__none__", label: "未分类", count: ungroupedCnt });
  }
  return `
    <div class="qs-bar banks-subject-bar">
      <div class="qs-bar-start qs-bar-start--grow">
        ${terms.length ? `
          <select id="sub-term-sel" class="subject-term-sel" aria-label="按学期筛选">
            <option value="ALL" ${activeTerm === "ALL" ? "selected" : ""}>全部学期</option>
            ${terms.map((t) => `<option value="${escapeHtml(t)}" ${activeTerm === t ? "selected" : ""}>${escapeHtml(t)}</option>`).join("")}
          </select>
          <span class="qs-bar-sep" aria-hidden="true"></span>
        ` : ""}
        ${renderSegmentedHtml({ items: segItems, activeValue: activeSubjectId, dataAttr: "subject-id", ariaLabel: "按科目筛选", scrollable: true })}
      </div>
      ${isAdmin ? `
        <div class="qs-bar-end">
          ${renderActionMenuHtml({
            menuId: "banks-admin",
            label: "管理",
            icon: "settings",
            variant: "secondary",
            size: "sm",
            align: "right",
            items: buildAdminMenuItems(curSubject)
          })}
        </div>
      ` : ""}
    </div>
  `;
};

export const renderSubjectOverviewHtml = (subject, subjectBanks) => {
  if (!subject) return "";
  const total = subjectBanks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
  const done = subjectBanks.reduce((s, b) => s + getBankStats(b).done, 0);
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const cd = formatExamCountdown(subject.examDate);
  const notesCount = subjectBanks.filter((b) => (b.category || "theory") === "notes").length;
  const quizCount = subjectBanks.length - notesCount;
  const modText = notesCount && quizCount ? `刷题库 ${quizCount} · 课本重点 ${notesCount}` : `${subjectBanks.length} 个模块`;
  return `
    <div class="subject-inline-summary">
      <div class="subject-inline-left">
        <button type="button" id="btn-back-all-subjects" class="qs-btn qs-btn--ghost qs-btn--sm">${iconSvg("chevronLeft", 13)}<span>全部</span></button>
        <strong class="subject-inline-name">${escapeHtml(subject.name)}</strong>
        ${subject.term ? `<span class="qs-tag">${escapeHtml(subject.term)}</span>` : ""}
        ${cd ? `<span class="qs-tag qs-tag--${cd.tone || "accent"}">${escapeHtml(cd.text)}</span>` : ""}
        <span class="muted-text subject-inline-meta">${modText} · ${total} 题 · 已练 ${done}</span>
      </div>
      <div class="subject-ov-prog">
        <div class="progress-bar" style="flex:1;height:5px;"><span style="width:${pct}%"></span></div>
        <span class="bank-pct-num">${pct}%</span>
      </div>
    </div>
  `;
};

const renderBankMoreMenuHtml = (bank, isAdmin) => {
  const items = [
    { value: "practice-order", label: "顺序刷题", icon: "play", data: { "bank-id": bank.id } },
    { value: "practice-recite", label: "背题模式", icon: "eye", data: { "bank-id": bank.id } },
    { value: "practice-exam", label: "模拟考试", icon: "clock", data: { "bank-id": bank.id } },
    { type: "sep" },
    { value: "manage", label: isAdmin ? "管理试题" : "查看试题", icon: "list", data: { "bank-id": bank.id } },
    { value: "print", label: "打印 / 导出 PDF", icon: "book", data: { "bank-id": bank.id } },
    { value: "export-xlsx", label: "导出 Excel", icon: "layers", data: { "bank-id": bank.id } },
    { value: "export-json", label: "导出 JSON", icon: "copy", data: { "bank-id": bank.id } }
  ];
  if (isAdmin) {
    items.push(
      { type: "sep" },
      { value: "config", label: "题库设置与加密", icon: "settings", data: { "bank-id": bank.id } },
      { value: "delete", label: "删除题库", icon: "alert", danger: true, data: { "bank-id": bank.id } }
    );
  }
  return renderActionMenuHtml({
    menuId: `bank-more-${bank.id}`,
    icon: "more",
    iconOnly: true,
    caret: false,
    variant: "ghost",
    size: "sm",
    align: "right",
    title: "更多操作",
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
  const primaryText = isNotes ? "背题" : "刷题";
  const tagsHtml = renderBankTagsHtml(bank, { hideSubject });
  const moreMenu = renderBankMoreMenuHtml(bank, isAdmin);

  if (viewMode === "grid") {
    return `
      <div class="bank-card ${isCurrent ? "selected" : ""}" data-bank-id="${escapeHtml(bank.id)}">
        <div>
          <div class="bank-card-head">
            <div class="row-gap" style="flex:1;min-width:0;flex-wrap:nowrap;" data-select-bank="${escapeHtml(bank.id)}">
              <span class="bank-cover-sm">${iconSvg(isNotes ? "eye" : "book", 16)}</span>
              <div style="min-width:0;">
                <h3 class="bank-card-title">${bank.locked ? iconSvg("lock", 13) : ""}<span>${escapeHtml(bank.name)}</span></h3>
                <div class="row-gap" style="margin-top:5px;gap:5px;">${tagsHtml}</div>
                <div class="bank-card-meta">${buildBankMetaLine(bank, st)}</div>
              </div>
            </div>
            ${moreMenu}
          </div>
          <div class="row-gap" style="margin-top:12px;"><div class="progress-bar" style="flex:1;height:5px;"><span style="width:${st.pct}%"></span></div><span class="bank-pct-num">${st.pct}%</span></div>
        </div>
        <div class="row-gap">
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" style="flex:1;" data-action="practice" data-mode="${primaryMode}">${primaryText}</button>
        </div>
      </div>
    `;
  }
  return `
    <div class="qs-row ${isCurrent ? "is-selected" : ""}" data-bank-id="${escapeHtml(bank.id)}">
      <div class="qs-row-main" data-select-bank="${escapeHtml(bank.id)}" title="点击在右侧工作台预览">
        <span class="bank-cover-sm">${iconSvg(isNotes ? "eye" : "book", 16)}</span>
        <div class="qs-row-body">
          <div class="qs-row-title">${bank.locked ? iconSvg("lock", 13) : ""}<span>${escapeHtml(bank.name)}</span>${tagsHtml}</div>
          <div class="qs-row-meta">${buildBankMetaLine(bank, st)}</div>
        </div>
      </div>
      <div class="qs-row-right">
        <div class="bank-row-prog"><div class="progress-bar"><span style="width:${st.pct}%"></span></div><span class="bank-pct-num">${st.pct}%</span></div>
        <button type="button" class="qs-btn ${isCurrent ? "qs-btn--soft" : "qs-btn--ghost"} qs-btn--sm" data-action="practice" data-mode="${primaryMode}">${primaryText}</button>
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
          ${cd ? `<span class="qs-tag qs-tag--${cd.tone || "accent"}">${escapeHtml(cd.text)}</span>` : ""}
        </div>
        <div class="subject-group-head-right">
          <span class="muted-text" style="font-size:0.75rem;">${groupBanks.length} 模块 · ${total} 题</span>
          <div class="subject-group-prog"><div class="progress-bar" style="flex:1;height:5px;"><span style="width:${pct}%"></span></div><span class="bank-pct-num">${pct}%</span></div>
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
      desc: "可切换学期/科目，或通过右上角管理菜单新建题库。"
    });
  }
  if (!activeSubjectId && !keyword.trim()) {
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
