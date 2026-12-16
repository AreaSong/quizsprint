import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import {
  apiRequest, escapeHtml, getBankPracticeState, getCloudUser, LETTERS,
  printQuestionsDocument, replaceLocalBankCache, saveBankPracticeState, showToast, TYPE_LABELS
} from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { shanghaiToday } from "../../core/shanghai-time.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { renderCheckboxHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { bindActionMenus, renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import {
  formatFullQuestionCopyText, highlightText, renderStructuredAnswerHtml, toSummaryPlainText
} from "../manage/search-helpers.js";
import { renderLearningHubBarHtml, renderLearningTopHeadHtml, setLearningCountsCache, syncLearningUrlTab } from "./learning-hub-bar.js";

const TAB_TITLES = { review: "今日待复习", wrong: "错题本", favorite: "收藏夹", notes: "个人笔记" };
const itemKey = (it) => `${it.bankId}\0${it.questionId}`;
const shortTypeLabel = (type) => (TYPE_LABELS[type] || "其他").replace("选择题", "").replace("交互实验题", "实验题");

const downloadLearningMarkdown = (tab, items) => {
  const label = TAB_TITLES[tab] || "学习记录";
  const lines = [`# QuizSprint ${label}（共 ${items.length} 条）\n`];
  items.forEach((it, idx) => {
    lines.push(`## ${idx + 1}. [${TYPE_LABELS[it.type] || "其他"}] ${it.title}`);
    lines.push(`- 题库：${it.bankName}${it.chapter ? ` · ${it.chapter}` : ""}`);
    if (it.locked) lines.push("- 详情：该题库当前未解锁，完整选项与答案请在验证访问密码后查看。");
    else {
      if (Array.isArray(it.options) && it.options.length && !["3", "9"].includes(String(it.type))) {
        it.options.forEach((o, i) => lines.push(`  - ${LETTERS[i] || i + 1}. ${o}`));
      }
      if (Array.isArray(it.answers) && it.answers.length) lines.push(`- 参考答案：${it.answers.join(" | ")}`);
      if (it.analysis) lines.push(`- 解析：${it.analysis}`);
    }
    if (it.note) lines.push(`- 我的笔记：${it.note}`);
    lines.push("");
  });
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `QuizSprint-${label}-${shanghaiToday()}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const toPrintableQuestions = (items) => items.map((it) => ({
  id: it.questionId, type: it.type, title: it.title,
  options: it.locked ? [] : (it.options || []),
  answers: it.locked ? ["（加密题库，未包含答案）"] : (it.answers || []),
  analysis: [it.locked ? "" : it.analysis, it.note ? `【个人笔记】${it.note}` : ""].filter(Boolean).join("\n"),
  images: it.locked ? [] : (it.images || []),
  answerImages: it.locked ? [] : (it.answerImages || [])
}));

const renderGuestHtml = (activeTab = "wrong") => `
  <div class="view-frame">
    ${renderPaneHtml({
      headClass: "learn-pane-head",
      headHtml: renderLearningTopHeadHtml({ activeKey: activeTab }),
      bodyHtml: renderEmptyStateHtml({
        icon: "book",
        title: "登录后查看「我的学习」",
        desc: "跨题库汇总你的错题本、收藏夹与个人笔记，随时定位薄弱点并继续复习。",
        actionHtml: '<button type="button" id="learn-go-login" class="qs-btn qs-btn--primary qs-btn--sm">立即登录</button>'
      })
    })}
  </div>
`;

const renderExpandedBodyHtml = (item, tab, keyword) => {
  const key = itemKey(item);
  const mode = tab === "favorite" ? "favorite" : (tab === "wrong" ? "wrong" : "order");
  const goLabel = tab === "wrong" ? "去刷此题" : (tab === "favorite" ? "去刷收藏" : "跳转原题");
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
  const optsHtml = t === "9"
    ? `<div class="search-opt"><span>🧪 交互实验：${escapeHtml(describeLabSpec(item))}</span></div>`
    : (t === "3" ? "" : (item.options || []).map((opt, oi) => {
      const ok = ansSet.has(String(opt).trim()) || ansSet.has(LETTERS[oi]);
      return `<div class="search-opt ${ok ? "is-correct" : ""}"><span>${LETTERS[oi] || oi + 1}. ${highlightText(opt, keyword)}</span>${ok ? `<span>${iconSvg("check", 14)}</span>` : ""}</div>`;
    }).join(""));
  const inlineAns = ansList.length > 0 && !["4", "6", "7", "8", "9"].includes(t) && !(t === "2" && ansList.length > 1);
  return `
    <div class="search-detail-body">
      ${hasRichTitle ? `<div class="md-content search-full-title">${renderRichMarkdown(rawTitle)}</div>` : ""}
      ${(item.images || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${item.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" loading="lazy" decoding="async" style="max-width:220px;max-height:140px;">`).join("")}</div>` : ""}
      ${optsHtml ? `<div class="search-opts-wrap">${optsHtml}</div>` : ""}
      ${inlineAns
        ? `<div class="search-plain-row"><strong class="search-plain-lbl">参考答案：</strong><span>${highlightText(ansList.join(" / "), keyword)}</span></div>`
        : `<div class="search-plain-block"><strong class="search-plain-lbl">参考答案：</strong>${renderStructuredAnswerHtml(item, ansList, keyword)}</div>`}
      ${(item.answerImages || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${item.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" loading="lazy" decoding="async" style="max-width:260px;max-height:180px;">`).join("")}</div>` : ""}
      ${item.analysis ? `<div class="search-plain-ana"><span class="search-ana-lbl">解析：</span><div class="md-content">${renderRichMarkdown(item.analysis)}</div></div>` : ""}
      <div class="search-item-foot">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-learn-go" data-bank="${escapeHtml(item.bankId)}" data-mode="${mode}" data-qid="${escapeHtml(item.questionId)}">${iconSvg("play", 13)}<span>${goLabel}</span></button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-copy" data-key="${escapeHtml(key)}">${iconSvg("copy", 13)}<span>复制整题</span></button>
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-learn-ai" data-key="${escapeHtml(key)}">${iconSvg("sparkles", 13)}<span>问 AI</span></button>
        </div>
        <div class="row-gap" style="gap:6px;">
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
      : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}" title="编辑笔记">编辑</button>`);
  const noteBlock = tab === "notes" ? (isEditing ? `
    <div class="learn-note-bar stack-form">
      <textarea class="learning-note-editor" id="learn-note-ta">${escapeHtml(item.note || "")}</textarea>
      <div class="row-gap" style="justify-content:flex-end;gap:6px;">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-cancel-note">取消</button>
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-learn-save-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">保存笔记</button>
      </div>
    </div>
  ` : `<div class="learn-note-bar"><div class="learn-note-quote md-content">${renderRichMarkdown(item.note || "")}</div></div>`) : "";

  return `
    <div class="learn-row-wrap ${checked ? "is-selected" : ""}">
      <details class="search-item learn-row" ${autoOpen ? "open" : ""}>
        <summary class="search-summary">
          <div class="search-sum-main">
            ${renderCheckboxHtml({
              bare: true,
              inputClass: "learn-row-chk js-learn-chk",
              checked,
              ariaLabel: "选中该题",
              attrs: { "data-key": key }
            })}
            <span class="type-pill search-type-col" data-qtype="${escapeHtml(item.type)}" title="${escapeHtml(TYPE_LABELS[item.type] || "其他")}">${shortTypeLabel(item.type)}</span>
            <div class="search-title-col">
              <span class="search-q-title" title="${escapeHtml(titleText)}">${highlightText(titleText, keyword)}</span>
              <div class="search-meta-sub">
                <span>${metaParts.join(' <span class="search-meta-dot" aria-hidden="true">·</span> ')}</span>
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
        ${renderExpandedBodyHtml(item, tab, keyword)}
      </details>
      ${noteBlock}
    </div>
  `;
};

/** 渲染「我的学习」跨题库错题本、收藏夹与笔记汇总页（整行纯内容展开 + 多词组合筛选） */
export const renderLearningView = async (container, ctx = {}) => {
  const { signal, onCleanup } = mountViewScope("learning");
  const user = getCloudUser();
  let activeTab = ["review", "wrong", "favorite", "notes"].includes(ctx.routeParams?.tab) ? ctx.routeParams.tab : "wrong";
  if (!user) {
    container.innerHTML = renderGuestHtml(activeTab);
    container.querySelector("#learn-go-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.(), { signal });
    return;
  }
  let bankFilter = "";
  let typeFilter = "";
  let keyword = "";
  let editingKey = "";
  let kwTimer = null;
  let allExpanded = false;
  const selectedKeys = new Set();
  let data = { wrongItems: [], favoriteItems: [], noteItems: [], reviewItems: [], banksMeta: [], counts: { wrong: 0, favorite: 0, notes: 0, review: 0 } };

  try {
    data = await apiRequest("/api/user/learning-items", { fresh: true });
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
    return data.noteItems || [];
  };

  const getFiltered = () => {
    const rawList = getRawListForTab();
    const tokens = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return rawList.filter((it) => {
      if (bankFilter && it.bankId !== bankFilter) return false;
      if (typeFilter && String(it.type) !== typeFilter) return false;
      if (!tokens.length) return true;
      const hay = `${it.title} ${it.bankName} ${it.chapter} ${it.note || ""} ${(it.answers || []).join(" ")}`.toLowerCase();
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
      <div id="learn-list-slot"></div>
    `;
    container.innerHTML = `
      <div class="view-frame">
        ${renderPaneHtml({
          headClass: "learn-pane-head",
          headHtml,
          bodyClass: "qs-pane-body--flush",
          bodyHtml,
          footId: "learn-batch-slot",
          footHtml: ""
        })}
      </div>
    `;
    container.querySelector("#learn-hub-slot")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-learning-tab]");
      if (!btn) return;
      e.stopPropagation();
      const next = btn.dataset.learningTab;
      if (next && next !== activeTab) {
        activeTab = next;
        editingKey = "";
        allExpanded = false;
        selectedKeys.clear();
        syncLearningUrlTab("learning", activeTab);
        renderDynamicSlots();
      }
    }, { signal });
    container.querySelector("#learn-bank-filter")?.addEventListener("change", (e) => { bankFilter = e.target.value; selectedKeys.clear(); renderDynamicSlots(); }, { signal });
    container.querySelector("#learn-type-filter")?.addEventListener("change", (e) => { typeFilter = e.target.value; selectedKeys.clear(); renderDynamicSlots(); }, { signal });
    container.querySelector("#learn-kw")?.addEventListener("input", (e) => {
      keyword = e.target.value;
      clearTimeout(kwTimer);
      kwTimer = setTimeout(renderDynamicSlots, 120);
    }, { signal });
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

  const renderDynamicSlots = () => {
    const rawList = getRawListForTab();
    const filtered = getFiltered();
    const playable = filtered.filter((it) => !it.locked);
    const selectedItems = filtered.filter((it) => selectedKeys.has(itemKey(it)));
    const allChecked = filtered.length > 0 && selectedItems.length === filtered.length;
    const actionLbl = activeTab === "wrong" ? "移出错题" : (activeTab === "favorite" ? "取消收藏" : (activeTab === "review" ? "标记掌握" : "删除笔记"));
    const byKey = new Map(filtered.map((it) => [itemKey(it), it]));

    setLearningCountsCache(user.id, data.counts);
    const hubSlot = container.querySelector("#learn-hub-slot");
    if (hubSlot) hubSlot.innerHTML = renderLearningHubBarHtml(activeTab, data.counts);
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
    const footEl = container.querySelector("#learn-batch-slot");
    if (footEl) {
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
    }
    container.querySelector("#learn-list-slot").innerHTML = filtered.length
      ? `<div class="search-list">${filtered.map((it) => renderItemRowHtml(it, activeTab, editingKey, selectedKeys, keyword, allExpanded)).join("")}</div>`
      : `<div style="padding:24px;">${renderEmptyStateHtml({
        icon: "check",
        title: "暂无符合条件的记录",
        desc: activeTab === "wrong" ? "当前没有待巩固错题，继续保持！" : (activeTab === "favorite" ? "刷题时点击右上角「收藏」即可收录重点题目。" : "刷题时在右侧「笔记」面板记录的内容会自动汇总到这里。")
      })}</div>`;

    const learnChkAll = container.querySelector("#learn-chk-all");
    if (learnChkAll) {
      learnChkAll.indeterminate = selectedItems.length > 0 && !allChecked;
      learnChkAll.addEventListener("change", (e) => { if (e.target.checked) filtered.forEach((it) => selectedKeys.add(itemKey(it))); else filtered.forEach((it) => selectedKeys.delete(itemKey(it))); renderDynamicSlots(); }, { signal });
    }
    container.querySelectorAll(".js-learn-chk").forEach((chk) => {
      chk.addEventListener("click", (e) => e.stopPropagation(), { signal });
      chk.addEventListener("change", (e) => { if (e.target.checked) selectedKeys.add(chk.dataset.key); else selectedKeys.delete(chk.dataset.key); renderDynamicSlots(); }, { signal });
    });
    container.querySelector("#learn-clear-sel")?.addEventListener("click", () => { selectedKeys.clear(); renderDynamicSlots(); }, { signal });
    container.querySelector("#learn-sel-practice")?.addEventListener("click", () => launchCustomPractice(selectedItems), { signal });
    container.querySelector("#learn-batch-remove")?.addEventListener("click", () => applyBatchRemove(selectedItems, actionLbl), { signal });
    container.querySelector("#learn-toggle-all")?.addEventListener("click", () => {
      allExpanded = !allExpanded;
      container.querySelectorAll("details.learn-row").forEach((d) => { d.open = allExpanded; });
      const btn = container.querySelector("#learn-toggle-all");
      if (btn) btn.textContent = allExpanded ? "全部收起" : "全部展开";
    }, { signal });
    container.querySelector("#learn-batch-practice")?.addEventListener("click", () => {
      if (bankFilter && activeTab !== "notes" && !typeFilter && !keyword.trim()) {
        ctx.onSelectBank?.(bankFilter);
        return ctx.onNavigate?.("practice", { mode: activeTab === "favorite" ? "favorite" : "wrong" });
      }
      launchCustomPractice(filtered);
    }, { signal });
    container.querySelectorAll(".js-learn-go").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); ctx.onSelectBank?.(b.dataset.bank); ctx.onNavigate?.("practice", { mode: b.dataset.mode, targetQid: b.dataset.qid }); }, { signal }));
    container.querySelectorAll(".js-learn-copy").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const it = byKey.get(b.dataset.key);
      if (it) navigator.clipboard?.writeText(formatFullQuestionCopyText(it)).then(() => showToast("已复制整道题目与答案", "ok"));
    }, { signal }));
    container.querySelectorAll(".js-learn-ai").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); const it = byKey.get(b.dataset.key); if (it) openQuestionAiDrawer({ ...it, userNote: it.note || "" }); }, { signal }));
    container.querySelectorAll(".js-learn-rm-wrong").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); const { bank, qid } = b.dataset; updateBankStateItem(bank, (st) => { st.wrongIds = (st.wrongIds || []).filter((id) => id !== qid); delete st.wrongStreaks?.[qid]; }, "已移出错题本"); data.wrongItems = data.wrongItems.filter((x) => !(x.bankId === bank && x.questionId === qid)); data.counts.wrong = data.wrongItems.length; renderDynamicSlots(); }, { signal }));
    container.querySelectorAll(".js-learn-rm-fav").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); const { bank, qid } = b.dataset; updateBankStateItem(bank, (st) => { st.favoriteIds = (st.favoriteIds || []).filter((id) => id !== qid); }, "已取消收藏"); data.favoriteItems = data.favoriteItems.filter((x) => !(x.bankId === bank && x.questionId === qid)); data.counts.favorite = data.favoriteItems.length; renderDynamicSlots(); }, { signal }));
    container.querySelectorAll(".js-learn-edit-note").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); editingKey = `${b.dataset.bank}\0${b.dataset.qid}`; renderDynamicSlots(); container.querySelector("#learn-note-ta")?.focus(); }, { signal }));
    container.querySelectorAll(".js-learn-cancel-note").forEach((b) => b.addEventListener("click", () => { editingKey = ""; renderDynamicSlots(); }, { signal }));
    container.querySelectorAll(".js-learn-save-note").forEach((b) => b.addEventListener("click", () => {
      const { bank, qid } = b.dataset;
      const text = String(container.querySelector("#learn-note-ta")?.value || "").trim();
      updateBankStateItem(bank, (st) => { st.notes = st.notes || {}; if (text) st.notes[qid] = text; else delete st.notes[qid]; }, text ? "笔记已更新" : "已清空该笔记");
      if (text) data.noteItems = data.noteItems.map((x) => (x.bankId === bank && x.questionId === qid ? { ...x, note: text } : x));
      else data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.notes = data.noteItems.length; editingKey = ""; renderDynamicSlots();
    }, { signal }));
    container.querySelectorAll(".js-learn-del-note").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const { bank, qid } = b.dataset;
      updateBankStateItem(bank, (st) => { if (st.notes) delete st.notes[qid]; }, "已删除笔记");
      data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.notes = data.noteItems.length; renderDynamicSlots();
    }, { signal }));
  };

  mountShell();
  renderDynamicSlots();
};
