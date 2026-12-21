import { escapeHtml } from "../../api.js";
import { renderIconBtnHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";
import { renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { formatExamCountdown, getBankStats, isMeaningfulDesc, renderBankTagsHtml } from "./banks-renderers.js";

const buildAdminMenuItems = (curSubject) => {
  const items = [
    { type: "group", label: "题库操作" },
    { value: "new-bank", label: "新建题库", icon: "plus" },
    { value: "go-import", label: "批量导题", icon: "layers" },
    { value: "merge-bank", label: "合并题库", icon: "shuffle" },
    { type: "sep" },
    { type: "group", label: "课程与目录" },
    { value: "manage-catalog", label: "管理分类目录", icon: "layers" },
    { value: "new-subject", label: "新建课程", icon: "book" }
  ];
  if (curSubject) {
    items.push(
      { value: "edit-subject", label: `编辑「${curSubject.name}」`, icon: "settings" },
      { value: "subject-managers", label: "指派学科管理员", icon: "user" },
      { value: "del-subject", label: `删除「${curSubject.name}」`, icon: "alert", danger: true }
    );
  }
  return items;
};

export const renderBanksAdminMenuHtml = (curSubject) => renderActionMenuHtml({
  menuId: "banks-admin",
  label: "管理",
  icon: "plus",
  variant: "secondary",
  size: "sm",
  align: "right",
  title: "题库与科目管理",
  items: buildAdminMenuItems(curSubject)
});

const renderPickerItemHtml = (s, activeSubjectId, modCountMap) => {
  const cd = formatExamCountdown(s.examDate);
  const mods = modCountMap.get(s.id) || 0;
  const active = activeSubjectId === s.id;
  return `
    <button type="button" class="sub-picker-item ${active ? "is-active" : ""}" data-subject-id="${escapeHtml(s.id)}" title="${escapeHtml(s.name)}">
      <span class="sub-picker-item-main">
        <span class="sub-picker-item-name">${escapeHtml(s.name)}</span>
        <span class="sub-picker-item-meta">
          <span>${mods} 模块 · ${s.questionCount || 0} 题</span>
          ${cd ? `<span class="sub-picker-cd is-${cd.tone || "accent"}">${escapeHtml(cd.text)}</span>` : ""}
        </span>
      </span>
      ${active ? `<span class="sub-picker-check" aria-hidden="true">${iconSvg("check", 14)}</span>` : ""}
    </button>
  `;
};

/** 复合选科浮层内部列表（支持按学期自动分组与关键字过滤） */
export const renderSubjectPickerListHtml = ({ terms, activeTerm, termSubjects, activeSubjectId, banks, pickerKw = "" }) => {
  const kw = String(pickerKw || "").trim().toLowerCase();
  const modCountMap = new Map();
  banks.forEach((b) => { if (b.subjectId) modCountMap.set(b.subjectId, (modCountMap.get(b.subjectId) || 0) + 1); });
  const termSubjectIds = new Set(termSubjects.map((s) => s.id));
  const scopeTotal = banks.filter((b) => activeTerm === "ALL" || termSubjectIds.has(b.subjectId))
    .reduce((sum, b) => sum + Number(b.questionCount || 0), 0);
  const ungroupedCnt = banks.filter((b) => !b.subjectId).reduce((sum, b) => sum + Number(b.questionCount || 0), 0);
  const filteredSubs = kw ? termSubjects.filter((s) => `${s.name} ${s.code || ""} ${s.term || ""}`.toLowerCase().includes(kw)) : termSubjects;

  const parts = [];
  if (!kw) {
    parts.push(`
      <button type="button" class="sub-picker-item ${!activeSubjectId ? "is-active" : ""}" data-subject-id="">
        <span class="sub-picker-item-main">
          <span class="sub-picker-item-name">${activeTerm === "ALL" ? "全部科目" : `${escapeHtml(activeTerm)} · 全部科目`}</span>
          <span class="sub-picker-item-meta"><span>共 ${scopeTotal} 题</span></span>
        </span>
        ${!activeSubjectId ? `<span class="sub-picker-check" aria-hidden="true">${iconSvg("check", 14)}</span>` : ""}
      </button>
    `);
  }

  if (activeTerm === "ALL" && terms.length >= 2 && !kw) {
    terms.forEach((t) => {
      const list = filteredSubs.filter((s) => s.term === t);
      if (!list.length) return;
      parts.push(`<div class="sub-picker-group-lbl">${escapeHtml(t)}</div>`);
      parts.push(list.map((s) => renderPickerItemHtml(s, activeSubjectId, modCountMap)).join(""));
    });
    const noTerm = filteredSubs.filter((s) => !s.term);
    if (noTerm.length) {
      parts.push('<div class="sub-picker-group-lbl">其他科目</div>');
      parts.push(noTerm.map((s) => renderPickerItemHtml(s, activeSubjectId, modCountMap)).join(""));
    }
  } else if (filteredSubs.length) {
    parts.push(filteredSubs.map((s) => renderPickerItemHtml(s, activeSubjectId, modCountMap)).join(""));
  } else if (kw) {
    parts.push('<div class="sub-picker-empty">未找到匹配的科目</div>');
  }

  if (!kw && activeTerm === "ALL" && ungroupedCnt > 0 && termSubjects.length > 0) {
    const active = activeSubjectId === "__none__";
    parts.push(`
      <button type="button" class="sub-picker-item ${active ? "is-active" : ""}" data-subject-id="__none__">
        <span class="sub-picker-item-main">
          <span class="sub-picker-item-name">未分类题库</span>
          <span class="sub-picker-item-meta"><span>${ungroupedCnt} 题</span></span>
        </span>
        ${active ? `<span class="sub-picker-check" aria-hidden="true">${iconSvg("check", 14)}</span>` : ""}
      </button>
    `);
  }
  return parts.join("");
};

/** 顶部单行复合选科触发器 + 360px 宽选科浮层（彻底解决长短课名与空白侧栏） */
export const renderSubjectPickerHtml = ({ terms, activeTerm, termSubjects, activeSubjectId, curSubject, banks, scopeBanks, isAdmin }) => {
  const scopeCount = scopeBanks.reduce((sum, b) => sum + Number(b.questionCount || 0), 0);
  const isFiltered = activeTerm !== "ALL" || Boolean(activeSubjectId);
  const triggerLabel = curSubject
    ? curSubject.name
    : (activeSubjectId === "__none__" ? "未分类" : (activeTerm !== "ALL" ? activeTerm : "全部科目"));
  const showSearch = termSubjects.length >= 6;
  const termPillsHtml = terms.length ? `
    <div class="sub-picker-terms" role="tablist" aria-label="按学期筛选">
      <button type="button" class="sub-picker-term ${activeTerm === "ALL" ? "is-active" : ""}" data-picker-term="ALL">全部学期</button>
      ${terms.map((t) => `<button type="button" class="sub-picker-term ${activeTerm === t ? "is-active" : ""}" data-picker-term="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join("")}
    </div>
  ` : "";

  return `
    <div class="sub-picker-wrap">
      <button type="button" id="sub-picker-btn" class="sub-picker-btn ${isFiltered ? "is-filtered" : ""}" aria-haspopup="dialog" aria-expanded="false" title="${escapeHtml(triggerLabel)}">
        <span class="sub-picker-ico">${iconSvg("book", 14)}</span>
        <span class="sub-picker-lbl">${escapeHtml(triggerLabel)}</span>
        <span class="sub-picker-cnt">${scopeCount}</span>
        <svg class="sub-picker-caret" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5l3 3 3-3"/></svg>
      </button>
      ${isFiltered ? `<button type="button" id="sub-picker-clear" class="sub-picker-clear" title="重置为全部科目" aria-label="重置为全部科目">×</button>` : ""}
      <div id="sub-picker-pop" class="sub-picker-pop" role="dialog" aria-label="切换学期与科目" hidden>
        ${(termPillsHtml || showSearch) ? `
          <div class="sub-picker-head">
            ${termPillsHtml}
            ${showSearch ? `<input id="sub-picker-kw" class="sub-picker-search" type="search" placeholder="筛选科目..." autocomplete="off">` : ""}
          </div>
        ` : ""}
        <div id="sub-picker-list" class="sub-picker-list">
          ${renderSubjectPickerListHtml({ terms, activeTerm, termSubjects, activeSubjectId, banks })}
        </div>
        ${isAdmin ? `
          <div class="sub-picker-foot">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-picker-action="new-subject">${iconSvg("plus", 13)}<span>新建科目</span></button>
            ${curSubject ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-picker-action="edit-subject">${iconSvg("settings", 13)}<span>编辑当前</span></button>` : ""}
          </div>
        ` : ""}
      </div>
    </div>
  `;
};

const renderWbActionRow = ({ mode, tone, icon, title, sub, badge = "", badgeActive = false, arrow = false }) => `
  <button type="button" class="wb-action-row tone-${tone} ${badgeActive ? "is-highlighted" : ""}" data-wb-mode="${mode}">
    <span class="wb-action-icon">${iconSvg(icon, 15)}</span>
    <span class="wb-action-text">
      <span class="wb-action-title">${title}</span>
      <span class="wb-action-sub">${sub}</span>
    </span>
    ${badge ? `<span class="wb-action-badge ${badgeActive ? "is-active" : ""}">${badge}</span>` : ""}
    ${arrow ? `<span class="wb-action-arrow" aria-hidden="true">→</span>` : ""}
  </button>
`;

/** 右侧清爽工作台（无套盒进度带 + 主次双键 + 无框单列模式菜单 + 底栏工具） */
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
  const altMode = isNotes ? "order" : "recite";
  const altLabel = isNotes ? "刷题" : "背题";
  const desc = isMeaningfulDesc(bank.description) ? escapeHtml(bank.description) : "支持顺序、分章、背题与限时模考";
  const accText = st.accuracy === null ? "--" : `${st.accuracy}%`;

  const headHtml = `
    <div class="wb-head-wrap">
      <div class="wb-top">
        <span class="bank-cover ${isNotes ? "is-notes" : ""}">${iconSvg(isNotes ? "eye" : "book", 17)}</span>
        <div style="min-width:0;flex:1;">
          <h2 class="wb-title">${bank.locked ? `<span style="display:inline-flex;color:var(--warn);">${iconSvg("lock", 13)}</span>` : ""}<span>${escapeHtml(bank.name)}</span></h2>
          <div class="row-gap" style="margin-top:5px;gap:5px;">${renderBankTagsHtml(bank)}</div>
        </div>
      </div>
      <div class="wb-sub" title="${desc}">${desc}</div>
    </div>
  `;

  const bodyHtml = `
    <div class="wb-prog">
      <div class="wb-prog-head">
        <span class="wb-prog-lbl">掌握进度</span>
        <strong class="wb-progress-pct">${st.pct}%</strong>
      </div>
      <div class="wb-track"><span style="width:${st.pct}%"></span></div>
      <div class="wb-prog-meta">
        <span>共 <strong>${st.total}</strong> 题</span>
        <span class="wb-meta-dot" aria-hidden="true">·</span>
        <span>已练 <strong>${st.done}</strong></span>
        <span class="wb-meta-dot" aria-hidden="true">·</span>
        <span>正确率 <strong>${accText}</strong></span>
      </div>
    </div>

    <div class="wb-cta-row">
      <button type="button" id="wb-start-btn" class="qs-btn qs-btn--primary wb-primary-cta" data-start-mode="${startMode}">
        ${iconSvg(isNotes ? "eye" : "play", 14)}<span>${startLabel}</span>
      </button>
      <button type="button" class="qs-btn qs-btn--secondary wb-alt-cta" data-wb-mode="${altMode}" title="切换至${altLabel}模式">
        ${iconSvg(isNotes ? "play" : "eye", 14)}<span>${altLabel}</span>
      </button>
    </div>

    <div class="wb-nav-group">
      <div class="wb-sec-lbl">刷题模式</div>
      <div class="wb-action-list">
        ${renderWbActionRow({ mode: "chapter", tone: "accent", icon: "layers", title: "章节练习", sub: "按章节分块逐个击破", arrow: true })}
        ${renderWbActionRow({ mode: "random", tone: "violet", icon: "shuffle", title: "随机练习", sub: "打乱题序抽题巩固", arrow: true })}
        ${renderWbActionRow({ mode: "type", tone: "violet", icon: "sliders", title: "题型专项", sub: "按单选 / 多选 / 简答等分类", arrow: true })}
      </div>
    </div>

    <div class="wb-nav-group">
      <div class="wb-sec-lbl">复习与自测</div>
      <div class="wb-action-list">
        ${renderWbActionRow({ mode: "review", tone: "accent", icon: "rotate", title: "今日待复习", sub: "艾宾浩斯间隔重复到期队列", badge: `${st.dueReview} 题`, badgeActive: st.dueReview > 0 })}
        ${renderWbActionRow({ mode: "wrong", tone: "bad", icon: "alert", title: "错题本", sub: "集中攻克历史错题", badge: `${st.wrong} 题`, badgeActive: st.wrong > 0 })}
        ${renderWbActionRow({ mode: "favorite", tone: "warn", icon: "star", title: "收藏夹", sub: "重点收藏随时回顾", badge: `${st.fav} 题`, badgeActive: st.fav > 0 })}
        ${renderWbActionRow({ mode: "exam", tone: "warn", icon: "clock", title: "模拟考试", sub: "限时组卷全真自测", arrow: true })}
      </div>
    </div>

    <div class="qs-pane-spacer"></div>
  `;

  const bid = escapeHtml(bank.id);
  const footHtml = `
    <div class="row-gap" style="gap:4px;" data-bank-id="${bid}">
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-action="manage">${iconSvg("list", 13)}<span>${isAdmin ? "管理试题" : "查看试题"}</span></button>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-action="print">${iconSvg("book", 13)}<span>打印</span></button>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-action="export-xlsx">${iconSvg("layers", 13)}<span>导出</span></button>
    </div>
    ${isAdmin ? `<div data-bank-id="${bid}">${renderIconBtnHtml({ icon: "settings", title: "题库设置与加密", attrs: { "data-action": "config" } })}</div>` : ""}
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
