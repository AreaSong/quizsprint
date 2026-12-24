import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import {
  apiRequest, escapeHtml, getBankPracticeState, getCloudUser, LETTERS,
  printQuestionsDocument, replaceLocalBankCache, saveBankPracticeState, showToast, TYPE_LABELS
} from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { renderCheckboxHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { bindActionMenus, renderActionMenuHtml } from "../../ui/menu.js";
import { triggerOneShotAnimation } from "../../ui/motion.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import {
  formatFullQuestionCopyText, highlightText, renderStructuredAnswerHtml, toSummaryPlainText
} from "../manage/search-helpers.js";
import { downloadLearningMarkdown, LEARNING_TAB_TITLES as TAB_TITLES, renderLearningHubBarHtml, renderLearningSidebarHtml, renderLearningTagBarHtml, renderLearningTopHeadHtml, renderLearningWorkspaceHtml, setLearningCountsCache, syncLearningUrlTab, syncTagsIntoLearningData, toPrintableLearningQuestions as toPrintableQuestions } from "./learning-hub-bar.js";
import { filterLearningCoursesDom, getLearningCoursesSummaryText, handleLearningCoursesClick, renderLearningCoursesActionsHtml, renderLearningCoursesPanelHtml } from "./learning-courses-panel.js";
import { openQuestionTagsModal, renderQuestionTagChipsHtml } from "../practice/practice-tags.js";

const itemKey = (it) => `${it.bankId}\0${it.questionId}`;
const shortTypeLabel = (type) => (TYPE_LABELS[type] || "其他").replace("选择题", "").replace("交互实验题", "实验题");

const renderGuestHtml = (activeTab = "courses") => renderLearningWorkspaceHtml({
  activeKey: activeTab,
  headHtml: renderLearningTopHeadHtml({ activeKey: activeTab }),
  bodyHtml: renderEmptyStateHtml({
    icon: "book", title: "登录后查看「我的学习」",
    desc: "汇总你加入的课程、在线考试、错题本、收藏夹与个人笔记，随时继续复习。",
    actionHtml: '<button type="button" id="learn-go-login" class="qs-btn qs-btn--primary qs-btn--sm">立即登录</button>'
  })
});

const renderExpandedBodyHtml = (item, tab, keyword) => {
  const key = itemKey(item);
  const mode = tab === "favorite" ? "favorite" : (tab === "wrong" ? "wrong" : (tab === "tags" ? "tag" : "order"));
  const goLabel = tab === "wrong" ? "去刷此题" : (tab === "favorite" ? "去刷收藏" : (tab === "tags" ? "按标签刷" : "跳转原题"));
  if (item.locked) {
    return `
      <div class="search-detail-body">
        <div class="muted-text" style="font-size:0.8125rem;">该题库为加密题库，前往刷题并验证访问口令后可查看完整选项、答案与解析。</div>
        <div class="search-item-foot">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-learn-go" data-bank="${escapeHtml(item.bankId)}" data-mode="${mode}" data-qid="${escapeHtml(item.questionId)}">${iconSvg("play", 13)}<span>解锁并刷题</span></button>
        </div>
      </div>
    `;
  }
  const t = String(item.type);
  const rawTitle = String(item.title || "");
  const hasRichTitle = /!\[[^\]]*\]\(\/uploads\/[a-zA-Z0-9._-]+\)|\n|\|[^|]+\|[^|]+\||`[^`]+`|```/.test(rawTitle);
  const ansList = (item.answers || []).map((a) => String(a).trim()).filter(Boolean);
  const ansSet = new Set(ansList);
  for (const a of ansList) { const u = a.toUpperCase(); if (/^[A-I]{2,}$/.test(u)) for (const c of u) ansSet.add(c); else if (/^[A-I]$/.test(u)) ansSet.add(u); }
  const matchedLetters = [];
  const optsHtml = t === "9"
    ? `<div class="search-opt"><span>交互实验：${escapeHtml(describeLabSpec(item))}</span></div>`
    : (t === "3" ? "" : (item.options || []).map((opt, oi) => {
      const letter = LETTERS[oi] || String(oi + 1);
      const cleanOpt = String(opt ?? "").trim().replace(new RegExp(`^${letter}\\s*[.、．:：)）]\\s*`, "i"), "");
      const ok = ansSet.has(String(opt).trim()) || ansSet.has(cleanOpt) || ansSet.has(letter);
      if (ok) matchedLetters.push(letter);
      return `<div class="search-opt ${ok ? "is-correct" : ""}"><span>${letter}. ${highlightText(cleanOpt, keyword)}</span>${ok ? `<span>${iconSvg("check", 14)}</span>` : ""}</div>`;
    }).join(""));
  const inlineAns = ansList.length > 0 && !["4", "6", "7", "8", "9"].includes(t) && !(t === "2" && ansList.length > 1);
  const compactChoiceAns = inlineAns && ["0", "1", "5"].includes(t) && matchedLetters.length > 0 ? matchedLetters.join("、") : "";
  const rawAna = String(item.analysis || "").trim();
  const isInlineAna = Boolean(rawAna && rawAna.length <= 120 && !/[\r\n]|```|^#{1,6}\s|\|.*\|/m.test(rawAna));
  return `
    <div class="search-detail-body">
      ${hasRichTitle ? `<div class="md-content search-full-title">${renderRichMarkdown(rawTitle)}</div>` : ""}
      ${(item.images || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${item.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" loading="lazy" decoding="async" style="max-width:220px;max-height:140px;">`).join("")}</div>` : ""}
      ${optsHtml ? `<div class="search-opts-wrap">${optsHtml}</div>` : ""}
      ${inlineAns
        ? `<div class="search-plain-row"><strong class="search-plain-lbl">参考答案：</strong><span>${compactChoiceAns ? escapeHtml(compactChoiceAns) : highlightText(ansList.join(" / "), keyword)}</span></div>`
        : `<div class="search-plain-block"><strong class="search-plain-lbl">参考答案：</strong>${renderStructuredAnswerHtml(item, ansList, keyword)}</div>`}
      ${(item.answerImages || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${item.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" loading="lazy" decoding="async" style="max-width:260px;max-height:180px;">`).join("")}</div>` : ""}
      ${rawAna ? `<div class="search-plain-ana${isInlineAna ? " is-inline" : ""}"><span class="search-ana-lbl">解析：</span>${isInlineAna ? `<span>${highlightText(rawAna, keyword)}</span>` : `<div class="md-content">${renderRichMarkdown(rawAna)}</div>`}</div>` : ""}
      <div class="search-item-foot">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-learn-go" data-bank="${escapeHtml(item.bankId)}" data-mode="${mode}" data-qid="${escapeHtml(item.questionId)}">${iconSvg("play", 13)}<span>${goLabel}</span></button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-copy" data-key="${escapeHtml(key)}">${iconSvg("copy", 13)}<span>复制整题</span></button>
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-learn-ai" data-key="${escapeHtml(key)}">${iconSvg("sparkles", 13)}<span>问 AI</span></button>
        </div>
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-tags" data-key="${escapeHtml(key)}">改标签</button>
          ${tab === "wrong" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-wrong" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">移出错题本</button>` : ""}
          ${tab === "favorite" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-fav" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">取消收藏</button>` : ""}
          ${tab === "notes" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">编辑笔记</button><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-learn-del-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">删除笔记</button>` : ""}
        </div>
      </div>
    </div>
  `;
};

const renderItemRowHtml = (item, tab, editingKey, selectedKeys, keyword, autoOpen) => {
  const key = itemKey(item);
  const isEditing = tab === "notes" && editingKey === key;
  const checked = selectedKeys.has(key);
  const titleText = toSummaryPlainText(item.title);
  const metaParts = [escapeHtml(item.bankName), item.chapter ? escapeHtml(item.chapter) : ""].filter(Boolean);
  const quickOp = tab === "wrong"
    ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-wrong" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}" title="移出错题本">移出</button>`
    : (tab === "favorite"
      ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-fav" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}" title="取消收藏">取消收藏</button>`
      : (tab === "tags"
        ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-tags" data-key="${escapeHtml(key)}" title="编辑标签">改标签</button>`
        : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}" title="编辑笔记">编辑</button>`));
  const noteBlock = tab === "notes" ? (isEditing ? `
    <div class="learn-note-bar stack-form">
      <textarea class="learning-note-editor" id="learn-note-ta" placeholder="支持多条笔记（空行加 --- 分隔）...">${escapeHtml(item.note || "")}</textarea>
      <div class="row-gap" style="justify-content:space-between;gap:6px;"><span class="muted-text" style="font-size:0.72rem;">多条笔记可用空行 + --- 分隔</span><div class="row-gap" style="gap:6px;"><button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-cancel-note">取消</button><button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-learn-save-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">保存笔记</button></div></div>
    </div>
  ` : `<div class="learn-note-bar"><div class="learn-note-quote md-content">${renderRichMarkdown(item.note || "")}</div></div>`) : "";

  return `
    <div class="learn-row-wrap ${checked ? "is-selected" : ""}" data-row-key="${escapeHtml(key)}">
      <details class="search-item learn-row" data-key="${escapeHtml(key)}" ${autoOpen ? "open" : ""}>
        <summary class="search-summary">
          <div class="search-sum-main">
            ${renderCheckboxHtml({ bare: true, inputClass: "learn-row-chk js-learn-chk", checked, ariaLabel: "选中该题", attrs: { "data-key": key } })}
            <span class="type-pill search-type-col" data-qtype="${escapeHtml(item.type)}" title="${escapeHtml(TYPE_LABELS[item.type] || "其他")}">${shortTypeLabel(item.type)}</span>
            <div class="search-title-col">
              <span class="search-q-title" title="${escapeHtml(titleText)}">${highlightText(titleText, keyword)}</span>
              <div class="search-meta-sub">
                <span>${metaParts.join(' <span class="search-meta-dot" aria-hidden="true">·</span> ')}</span>
                ${renderQuestionTagChipsHtml(item.tags)}
                ${tab === "wrong" && item.streak > 0 ? `<span class="qs-tag qs-tag--warn">已巩固 ${item.streak} 次</span>` : ""}
                ${item.locked ? '<span class="qs-tag">加密题库</span>' : ""}
              </div>
            </div>
          </div>
          <div class="search-sum-right">
            <span class="learn-quick-ops">${quickOp}</span>
            <span class="search-chevron">${iconSvg("chevronRight", 14)}</span>
          </div>
        </summary>
        ${autoOpen ? renderExpandedBodyHtml(item, tab, keyword) : '<div class="learn-detail-lazy"></div>'}
      </details>
      ${noteBlock}
    </div>
  `;
};

/** 渲染「我的学习」跨题库错题本、收藏夹与笔记汇总页（整行纯内容展开 + 多词组合筛选） */
export const renderLearningView = async (container, ctx = {}) => {
  const { signal, onCleanup } = mountViewScope("learning");
  const user = getCloudUser();
  let activeTab = ["courses", "review", "wrong", "favorite", "tags", "notes"].includes(ctx.routeParams?.tab) ? ctx.routeParams.tab : "courses";
  if (!user) {
    container.innerHTML = renderGuestHtml(activeTab);
    container.querySelector("#learn-go-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.(), { signal });
    return;
  }
  let bankFilter = ""; let typeFilter = ""; let tagFilter = ""; let keyword = ""; let editingKey = ""; let kwTimer = null; let allExpanded = false;
  const selectedKeys = new Set();
  let data = { wrongItems: [], favoriteItems: [], noteItems: [], reviewItems: [], taggedItems: [], tagSummary: [], banksMeta: [], counts: { wrong: 0, favorite: 0, notes: 0, review: 0, tagged: 0 } };

  try {
    data = await apiRequest("/api/user/learning-items", { signal });
    if (data?.counts) setLearningCountsCache(user.id, data.counts);
  } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  if (signal.aborted) return;

  const updateBankStateItem = (bankId, mutator, toastMsg) => {
    const st = getBankPracticeState(bankId);
    mutator(st);
    saveBankPracticeState(bankId, st);
    showToast(toastMsg, "ok");
  };

  const getRawListForTab = () => {
    if (activeTab === "review") return data.reviewItems || [];
    if (activeTab === "wrong") return data.wrongItems || [];
    if (activeTab === "favorite") return data.favoriteItems || [];
    if (activeTab === "tags") return data.taggedItems || [];
    return data.noteItems || [];
  };

  const getFiltered = () => {
    const rawList = getRawListForTab();
    const tokens = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return rawList.filter((it) => {
      if (bankFilter && it.bankId !== bankFilter) return false;
      if (typeFilter && String(it.type) !== typeFilter) return false;
      if (tagFilter && !(it.tags || []).includes(tagFilter)) return false;
      if (!tokens.length) return true;
      const hay = `${it.title} ${it.bankName} ${it.chapter} ${it.note || ""} ${(it.tags || []).join(" ")} ${(it.answers || []).join(" ")}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  };

  const launchCustomPractice = (items) => {
    const playable = items.filter((it) => !it.locked);
    if (!playable.length) return showToast("所选题目均为加密未解锁题目", "bad");
    const customQuestions = playable.map((it) => ({
      id: it.questionId, _bankId: it.bankId, title: it.title, type: it.type,
      chapter: `${it.bankName}${it.chapter ? ` · ${it.chapter}` : ""}`,
      options: it.options || [], answers: it.answers || [], analysis: it.analysis || "",
      images: it.images || [], answerImages: it.answerImages || []
    }));
    ctx.onSelectBank?.(playable[0].bankId);
    ctx.onNavigate?.("practice", { mode: "crossMix", customQuestions });
  };

  const applyBatchRemove = async (targetItems, label) => {
    if (!targetItems.length) return;
    if (!(await openConfirmDialog({ title: `批量${label}`, message: `确定${label}这 ${targetItems.length} 条记录吗？操作会同步更新云端学习进度。`, confirmText: label, danger: true }))) return;
    try {
      const payload = { tab: activeTab, items: targetItems.map((it) => ({ bankId: it.bankId, questionId: it.questionId })) };
      const res = await apiRequest("/api/user/learning-items/batch", { method: "POST", body: JSON.stringify(payload) });
      if (signal.aborted) return;
      Object.entries(res.progress?.banks || {}).forEach(([bid, st]) => replaceLocalBankCache(bid, st));
      const dropSet = new Set(targetItems.map(itemKey));
      if (activeTab === "review") { data.reviewItems = (data.reviewItems || []).filter((x) => !dropSet.has(itemKey(x))); data.counts.review = data.reviewItems.length; }
      else if (activeTab === "wrong") { data.wrongItems = data.wrongItems.filter((x) => !dropSet.has(itemKey(x))); data.counts.wrong = data.wrongItems.length; }
      else if (activeTab === "favorite") { data.favoriteItems = data.favoriteItems.filter((x) => !dropSet.has(itemKey(x))); data.counts.favorite = data.favoriteItems.length; }
      else { data.noteItems = data.noteItems.filter((x) => !dropSet.has(itemKey(x))); data.counts.notes = data.noteItems.length; }
      dropSet.forEach((k) => selectedKeys.delete(k));
      showToast(`已${label} ${res.removed ?? targetItems.length} 条记录`, "ok");
      renderDynamicSlots();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };

  const mountShell = () => {
    const headHtml = renderLearningTopHeadHtml({
      activeKey: activeTab,
      counts: data.counts,
      rightHtml: '<div id="learn-actions-slot" class="row-gap" style="gap:6px;"></div>',
      navSlotId: "learn-hub-slot"
    });
    const bodyHtml = `
      <div class="learn-subbar">
        <div class="learn-toolbar">
          <select id="learn-bank-filter" class="learn-filter-select" aria-label="按题库筛选"></select>
          <select id="learn-type-filter" class="learn-filter-select" aria-label="按题型筛选">
            <option value="">全部题型</option>
            ${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}
          </select>
          <div class="learn-search-wrap">
            <span class="learn-search-ico" aria-hidden="true">${iconSvg("search", 14)}</span>
            <input id="learn-kw" type="search" value="${escapeHtml(keyword)}" placeholder="空格多词筛选题干、章节、答案或笔记...">
          </div>
        </div>
      </div>
      <div id="learn-tagbar-slot"></div>
      <div id="learn-list-slot"></div>
    `;
    container.innerHTML = renderLearningWorkspaceHtml({
      activeKey: activeTab,
      counts: data.counts,
      headHtml,
      bodyClass: "qs-pane-body--flush",
      bodyHtml,
      footId: "learn-batch-slot",
      footHtml: ""
    });
    container.querySelector(".learn-ws-frame")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-learning-tab]");
      if (!btn) return;
      e.stopPropagation();
      const next = btn.dataset.learningTab;
      if (!next || next === activeTab) return;
      activeTab = next; editingKey = ""; allExpanded = false; selectedKeys.clear();
      syncLearningUrlTab("learning", activeTab);
      renderDynamicSlots();
      triggerOneShotAnimation(container.querySelector(".qs-pane-body"), "qs-subpanel-in", { timeoutMs: 160 });
    }, { signal });
    container.querySelector("#learn-tagbar-slot")?.addEventListener("click", (e) => {
      const btn = e.target.closest(".js-learn-tag-filter");
      if (!btn) return;
      tagFilter = btn.dataset.tag || ""; selectedKeys.clear(); renderDynamicSlots();
    }, { signal });
    container.querySelector("#learn-bank-filter")?.addEventListener("change", (e) => { bankFilter = e.target.value; selectedKeys.clear(); renderDynamicSlots(); }, { signal });
    container.querySelector("#learn-type-filter")?.addEventListener("change", (e) => { typeFilter = e.target.value; selectedKeys.clear(); renderDynamicSlots(); }, { signal });
    container.querySelector("#learn-kw")?.addEventListener("input", (e) => { keyword = e.target.value; clearTimeout(kwTimer); kwTimer = setTimeout(renderDynamicSlots, 120); }, { signal });
    onCleanup(() => clearTimeout(kwTimer));
    bindActionMenus(container, {
      signal,
      onSelect: ({ menuId, value }) => {
        if (menuId !== "learn-export") return;
        const filtered = getFiltered();
        if (!filtered.length) return;
        if (value === "md") { downloadLearningMarkdown(activeTab, filtered); showToast(`已导出 ${filtered.length} 条记录`, "ok"); }
        else if (value === "print-view") printQuestionsDocument(`QuizSprint ${TAB_TITLES[activeTab]}`, toPrintableQuestions(filtered), true);
        else if (value === "print-blank") printQuestionsDocument(`QuizSprint ${TAB_TITLES[activeTab]} · 重做卷`, toPrintableQuestions(filtered), false);
        else if (value === "print-blank-appendix") printQuestionsDocument(`QuizSprint ${TAB_TITLES[activeTab]} · 重做卷`, toPrintableQuestions(filtered), false, { answerAppendix: true });
        else if (value === "clear") applyBatchRemove(filtered, `清空筛选${TAB_TITLES[activeTab]}`);
      }
    });
  };

  let currentFiltered = [];
  let currentByKey = new Map();

  const hydrateDetailEl = (detEl) => {
    const lazyEl = detEl?.querySelector?.(":scope > .learn-detail-lazy");
    if (!lazyEl) return;
    const item = currentByKey.get(detEl.dataset.key);
    if (item) lazyEl.outerHTML = renderExpandedBodyHtml(item, activeTab, keyword);
  };

  const getBatchActionLabel = () => (activeTab === "wrong" ? "移出错题" : (activeTab === "favorite" ? "取消收藏" : (activeTab === "review" ? "标记掌握" : "删除笔记")));

  const syncBatchFooter = () => {
    const filtered = currentFiltered;
    const selectedItems = filtered.filter((it) => selectedKeys.has(itemKey(it)));
    const allChecked = filtered.length > 0 && selectedItems.length === filtered.length;
    const actionLbl = getBatchActionLabel();
    const footEl = container.querySelector("#learn-batch-slot");
    if (!footEl) return;
    footEl.hidden = !filtered.length;
    footEl.innerHTML = filtered.length ? `
      ${renderCheckboxHtml({
        id: "learn-chk-all",
        checked: allChecked,
        className: "row-gap",
        label: `全选当前 (${filtered.length})`,
        renderLabel: (txt) => `${escapeHtml(txt)}${selectedItems.length ? ` <span class="qs-tag qs-tag--accent">已选 ${selectedItems.length} 条</span>` : ""}`
      })}
      <div class="row-gap" style="gap:6px;">
        ${selectedItems.length ? `
          <button type="button" id="learn-sel-practice" class="qs-btn qs-btn--primary qs-btn--sm">刷已选 (${selectedItems.length})</button>
          <button type="button" id="learn-batch-remove" class="qs-btn qs-btn--danger qs-btn--sm">批量${actionLbl}</button>
          <button type="button" id="learn-clear-sel" class="qs-btn qs-btn--ghost qs-btn--sm">取消选择</button>
        ` : ""}
        <button type="button" id="learn-toggle-all" class="qs-btn qs-btn--ghost qs-btn--sm" style="min-width:74px;justify-content:center;">${allExpanded ? "全部收起" : "全部展开"}</button>
      </div>
    ` : "";
    const learnChkAll = footEl.querySelector("#learn-chk-all");
    if (learnChkAll) learnChkAll.indeterminate = selectedItems.length > 0 && !allChecked;
  };

  const bindListDelegation = () => {
    const footEl = container.querySelector("#learn-batch-slot");
    footEl?.addEventListener("change", (e) => {
      if (e.target.id !== "learn-chk-all") return;
      if (e.target.checked) currentFiltered.forEach((it) => selectedKeys.add(itemKey(it)));
      else currentFiltered.forEach((it) => selectedKeys.delete(itemKey(it)));
      container.querySelectorAll(".js-learn-chk").forEach((c) => {
        const on = selectedKeys.has(c.dataset.key);
        c.checked = on;
        c.closest(".learn-row-wrap")?.classList.toggle("is-selected", on);
      });
      syncBatchFooter();
    }, { signal });
    footEl?.addEventListener("click", (e) => {
      if (e.target.closest("#learn-clear-sel")) {
        selectedKeys.clear();
        container.querySelectorAll(".js-learn-chk").forEach((c) => {
          c.checked = false;
          c.closest(".learn-row-wrap")?.classList.remove("is-selected");
        });
        return syncBatchFooter();
      }
      if (e.target.closest("#learn-sel-practice")) {
        return launchCustomPractice(currentFiltered.filter((it) => selectedKeys.has(itemKey(it))));
      }
      if (e.target.closest("#learn-batch-remove")) {
        return applyBatchRemove(currentFiltered.filter((it) => selectedKeys.has(itemKey(it))), getBatchActionLabel());
      }
      if (e.target.closest("#learn-toggle-all")) {
        allExpanded = !allExpanded;
        container.querySelectorAll("details.learn-row").forEach((d) => {
          if (allExpanded) hydrateDetailEl(d);
          d.open = allExpanded;
        });
        const btn = footEl.querySelector("#learn-toggle-all");
        if (btn) btn.textContent = allExpanded ? "全部收起" : "全部展开";
      }
    }, { signal });
    const actionsSlot = container.querySelector("#learn-actions-slot");
    actionsSlot?.addEventListener("input", (e) => { if (activeTab === "courses" && e.target.matches("#lc-filter-input")) filterLearningCoursesDom(container, e.target.value); }, { signal });
    actionsSlot?.addEventListener("keydown", (e) => { if (e.key === "Escape" && activeTab === "courses" && e.target.matches("#lc-filter-input") && e.target.value) { e.target.value = ""; filterLearningCoursesDom(container, ""); } }, { signal });
    actionsSlot?.addEventListener("click", (e) => {
      if (activeTab === "courses") { void handleLearningCoursesClick(e, ctx, renderDynamicSlots); return; }
      if (!e.target.closest("#learn-batch-practice")) return;
      if (bankFilter && activeTab !== "notes" && !typeFilter && !keyword.trim()) {
        ctx.onSelectBank?.(bankFilter);
        const targetMode = activeTab === "favorite" ? "favorite" : (activeTab === "tags" ? "tag" : "wrong");
        return ctx.onNavigate?.("practice", { mode: targetMode, ...(tagFilter ? { tagFilter } : {}) });
      }
      launchCustomPractice(currentFiltered);
    }, { signal });
    const listSlot = container.querySelector("#learn-list-slot");
    if (!listSlot) return;
    listSlot.addEventListener("toggle", (e) => {
      const det = e.target;
      if (det instanceof HTMLDetailsElement && det.open && det.classList.contains("learn-row")) hydrateDetailEl(det);
    }, { capture: true, signal });
    listSlot.addEventListener("change", (e) => {
      const chk = e.target.closest?.(".js-learn-chk");
      if (!chk) return;
      if (chk.checked) selectedKeys.add(chk.dataset.key); else selectedKeys.delete(chk.dataset.key);
      chk.closest(".learn-row-wrap")?.classList.toggle("is-selected", chk.checked);
      syncBatchFooter();
    }, { signal });
    listSlot.addEventListener("click", (e) => {
      if (activeTab === "courses") { void handleLearningCoursesClick(e, ctx, renderDynamicSlots); return; }
      if (e.target.closest(".js-learn-chk")) { e.stopPropagation(); return; }
      const goBtn = e.target.closest(".js-learn-go");
      if (goBtn) { e.stopPropagation(); ctx.onSelectBank?.(goBtn.dataset.bank); ctx.onNavigate?.("practice", { mode: goBtn.dataset.mode, targetQid: goBtn.dataset.qid }); return; }
      const cpBtn = e.target.closest(".js-learn-copy");
      if (cpBtn) { e.stopPropagation(); const it = currentByKey.get(cpBtn.dataset.key); if (it) navigator.clipboard?.writeText(formatFullQuestionCopyText(it)).then(() => showToast("已复制整道题目与答案", "ok")); return; }
      const aiBtn = e.target.closest(".js-learn-ai");
      if (aiBtn) { e.stopPropagation(); const it = currentByKey.get(aiBtn.dataset.key); if (it) openQuestionAiDrawer({ ...it, userNote: it.note || "" }); return; }
      const tagBtn = e.target.closest(".js-learn-edit-tags");
      if (tagBtn) { e.stopPropagation(); const it = currentByKey.get(tagBtn.dataset.key); if (it) { const st = getBankPracticeState(it.bankId); openQuestionTagsModal({ qid: it.questionId, bankState: st, onSaved: (nextTags) => { saveBankPracticeState(it.bankId, st); syncTagsIntoLearningData(data, it, nextTags); renderDynamicSlots(); } }); } return; }
      const rmWrong = e.target.closest(".js-learn-rm-wrong");
      if (rmWrong) { e.stopPropagation(); const { bank, qid } = rmWrong.dataset; void openConfirmDialog({ title: "移出错题本", message: "确定将本题移出错题本吗？（不影响历史做题统计）", confirmText: "确认移出", danger: true }).then((ok) => { if (!ok || signal.aborted) return; updateBankStateItem(bank, (st) => { st.wrongIds = (st.wrongIds || []).filter((id) => id !== qid); delete st.wrongStreaks?.[qid]; }, "已移出错题本"); data.wrongItems = data.wrongItems.filter((x) => !(x.bankId === bank && x.questionId === qid)); data.counts.wrong = data.wrongItems.length; renderDynamicSlots(); }); return; }
      const rmFav = e.target.closest(".js-learn-rm-fav");
      if (rmFav) { e.stopPropagation(); const { bank, qid } = rmFav.dataset; void openConfirmDialog({ title: "取消收藏", message: "确定将本题移出收藏夹吗？", confirmText: "确认移出", danger: true }).then((ok) => { if (!ok || signal.aborted) return; updateBankStateItem(bank, (st) => { st.favoriteIds = (st.favoriteIds || []).filter((id) => id !== qid); }, "已取消收藏"); data.favoriteItems = data.favoriteItems.filter((x) => !(x.bankId === bank && x.questionId === qid)); data.counts.favorite = data.favoriteItems.length; renderDynamicSlots(); }); return; }
      const editNote = e.target.closest(".js-learn-edit-note");
      if (editNote) { e.stopPropagation(); editingKey = `${editNote.dataset.bank}\0${editNote.dataset.qid}`; renderDynamicSlots(); container.querySelector("#learn-note-ta")?.focus(); return; }
      if (e.target.closest(".js-learn-cancel-note")) { editingKey = ""; renderDynamicSlots(); return; }
      const saveNote = e.target.closest(".js-learn-save-note");
      if (saveNote) {
        const { bank, qid } = saveNote.dataset;
        const text = String(container.querySelector("#learn-note-ta")?.value || "").trim();
        updateBankStateItem(bank, (st) => { st.notes = st.notes || {}; if (text) st.notes[qid] = text; else delete st.notes[qid]; }, text ? "笔记已更新" : "已清空该笔记");
        if (text) data.noteItems = data.noteItems.map((x) => (x.bankId === bank && x.questionId === qid ? { ...x, note: text } : x));
        else data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
        data.counts.notes = data.noteItems.length; editingKey = ""; renderDynamicSlots(); return;
      }
      const delNote = e.target.closest(".js-learn-del-note");
      if (delNote) {
        e.stopPropagation();
        const { bank, qid } = delNote.dataset;
        void openConfirmDialog({ title: "删除笔记", message: "确定删除这条个人笔记吗？删除后无法恢复。", confirmText: "确认删除", danger: true }).then((ok) => {
          if (!ok || signal.aborted) return;
          updateBankStateItem(bank, (st) => { if (st.notes) delete st.notes[qid]; }, "已删除笔记");
          data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
          data.counts.notes = data.noteItems.length; renderDynamicSlots();
        });
      }
    }, { signal });
  };

  const renderDynamicSlots = () => {
    setLearningCountsCache(user.id, data.counts);
    const sideSlot = container.querySelector("#learn-sidebar-slot");
    if (sideSlot) sideSlot.innerHTML = renderLearningSidebarHtml(activeTab, data.counts);
    const hubSlot = container.querySelector("#learn-hub-slot");
    if (hubSlot) hubSlot.innerHTML = renderLearningHubBarHtml(activeTab, data.counts);
    const subbarEl = container.querySelector(".learn-subbar:not(.lc-subbar)");
    const tagSlot = container.querySelector("#learn-tagbar-slot");
    const footEl = container.querySelector("#learn-batch-slot");
    if (activeTab === "courses") {
      if (subbarEl) subbarEl.hidden = true;
      if (tagSlot) tagSlot.innerHTML = "";
      if (footEl) { footEl.hidden = true; footEl.innerHTML = ""; }
      const sumEl = container.querySelector("#learn-courses-summary");
      if (sumEl) sumEl.textContent = getLearningCoursesSummaryText(ctx);
      container.querySelector("#learn-actions-slot").innerHTML = renderLearningCoursesActionsHtml(ctx);
      container.querySelector("#learn-list-slot").innerHTML = renderLearningCoursesPanelHtml(ctx);
      return;
    }
    if (subbarEl) subbarEl.hidden = false;
    const rawList = getRawListForTab();
    currentFiltered = getFiltered();
    currentByKey = new Map(currentFiltered.map((it) => [itemKey(it), it]));
    const filtered = currentFiltered;
    const playable = filtered.filter((it) => !it.locked);
    if (tagSlot) tagSlot.innerHTML = (activeTab === "tags" || activeTab === "favorite") ? renderLearningTagBarHtml(data.tagSummary, tagFilter) : "";
    container.querySelector("#learn-bank-filter").innerHTML = `<option value="">全部题库 (${rawList.length})</option>${(data.banksMeta || []).map((b) => `<option value="${escapeHtml(b.id)}" ${bankFilter === b.id ? "selected" : ""}>${escapeHtml(b.subjectName)} · ${escapeHtml(b.name)}</option>`).join("")}`;

    container.querySelector("#learn-actions-slot").innerHTML = `
      ${playable.length ? `<button type="button" id="learn-batch-practice" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("play", 13)}<span>${bankFilter && activeTab !== "notes" ? "本库" : "跨库"}专项 (${playable.length})</span></button>` : ""}
      ${filtered.length ? renderActionMenuHtml({
        menuId: "learn-export",
        label: "导出 / 清理",
        icon: "layers",
        variant: "secondary",
        size: "sm",
        align: "right",
        items: [
          { value: "md", label: "导出 Markdown 讲义", icon: "book" },
          { value: "print-view", label: "打印含解析讲义", icon: "list" },
          { value: "print-blank", label: "打印空白重做卷", icon: "copy" },
          { value: "print-blank-appendix", label: "空白重做卷 + 独立答案附录", icon: "layers" },
          { type: "sep" },
          { value: "clear", label: `清空当前筛选 (${filtered.length})`, icon: "alert", danger: true }
        ]
      }) : ""}
    `;
    syncBatchFooter();
    container.querySelector("#learn-list-slot").innerHTML = filtered.length
      ? `<div class="search-list">${filtered.map((it) => renderItemRowHtml(it, activeTab, editingKey, selectedKeys, keyword, allExpanded)).join("")}</div>`
      : renderEmptyStateHtml({
        icon: "check",
        title: "暂无符合条件的记录",
        desc: activeTab === "wrong" ? "当前没有待巩固错题，继续保持！" : (activeTab === "favorite" ? "刷题时点击右上角「收藏」即可收录重点题目。" : (activeTab === "tags" ? "刷题时点击右上角「标签」即可为题目打上必考、易错或自定义标签。" : "刷题时在右侧「笔记」面板记录的内容会自动汇总到这里。"))
      });
  };

  mountShell();
  bindListDelegation();
  renderDynamicSlots();
};
