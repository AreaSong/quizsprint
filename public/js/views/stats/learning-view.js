import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import {
  apiRequest, escapeHtml, getBankPracticeState, getCloudUser, LETTERS,
  printQuestionsDocument, replaceLocalBankCache, saveBankPracticeState, showToast, TYPE_LABELS
} from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { shanghaiToday } from "../../core/shanghai-time.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { bindActionMenus, renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { toSummaryPlainText } from "../manage/search-helpers.js";
import { renderLearningHubBarHtml, renderLearningTopHeadHtml, setLearningCountsCache, syncLearningUrlTab } from "./learning-hub-bar.js";

const TAB_TITLES = { wrong: "错题本", favorite: "收藏夹", notes: "个人笔记" };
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
      if (Array.isArray(it.options) && it.options.length && String(it.type) !== "9" && String(it.type) !== "3") {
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

const buildItemActionsHtml = (item, tab) => {
  const mode = tab === "favorite" ? "favorite" : (tab === "wrong" ? "wrong" : "order");
  const goLabel = tab === "wrong" ? "去刷错题" : (tab === "favorite" ? "去刷收藏" : "跳转原题");
  return `
    <div class="learn-item-actions">
      <button type="button" class="qs-btn qs-btn--soft qs-btn--sm js-learn-go" data-bank="${escapeHtml(item.bankId)}" data-mode="${mode}" data-qid="${escapeHtml(item.questionId)}">${iconSvg("play", 12)}<span>${goLabel}</span></button>
      ${!item.locked ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-ai" data-key="${escapeHtml(itemKey(item))}">问 AI</button>` : ""}
      ${tab === "wrong" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-wrong" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">移出</button>` : ""}
      ${tab === "favorite" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-fav" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">取消收藏</button>` : ""}
      ${tab === "notes" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">编辑</button><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-learn-del-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">删除</button>` : ""}
    </div>
  `;
};

const renderAnswerContentHtml = (item) => {
  const t = String(item.type);
  const ansList = (item.answers || []).map((a) => String(a).trim()).filter(Boolean);
  const ansSet = new Set(ansList);
  const showOpts = !["3", "9"].includes(t) && Array.isArray(item.options) && item.options.length > 0;
  const optsHtml = showOpts ? `<div class="learn-opts-list">${item.options.map((o, i) => {
    const ok = ansSet.has(String(o).trim()) || ansSet.has(LETTERS[i]);
    return `<div class="learn-opt-line ${ok ? "is-correct" : ""}"><span>${LETTERS[i] || i + 1}. ${escapeHtml(o)}</span>${ok ? iconSvg("check", 13) : ""}</div>`;
  }).join("")}</div>` : "";
  return `
    ${optsHtml}
    ${ansList.length ? `<div class="learn-plain-ans"><strong class="learn-ans-lbl">参考答案：</strong><span>${escapeHtml(ansList.join(" / "))}</span></div>` : ""}
    ${item.analysis ? `<div class="learn-plain-ana"><span class="learn-ana-lbl">解析：</span><div class="md-content">${renderRichMarkdown(item.analysis)}</div></div>` : ""}
  `;
};

const renderItemRowHtml = (item, tab, editingKey, selectedKeys) => {
  const key = itemKey(item);
  const isEditing = tab === "notes" && editingKey === key;
  const checked = selectedKeys.has(key);
  const titleText = toSummaryPlainText(item.title);
  const metaParts = [escapeHtml(item.bankName), item.chapter ? escapeHtml(item.chapter) : ""].filter(Boolean);
  return `
    <div class="learn-item ${checked ? "is-selected" : ""}">
      <div class="learn-item-top">
        <input type="checkbox" class="learn-chk js-learn-chk" data-key="${escapeHtml(key)}" ${checked ? "checked" : ""} aria-label="选中该题">
        <span class="type-pill search-type-col" data-qtype="${escapeHtml(item.type)}" title="${escapeHtml(TYPE_LABELS[item.type] || "其他")}">${shortTypeLabel(item.type)}</span>
        <div class="learn-item-main">
          <div class="learn-item-title">${escapeHtml(titleText)}</div>
          <div class="learn-item-meta">
            <span>${metaParts.join(" · ")}</span>
            ${tab === "wrong" && item.streak > 0 ? `<span class="qs-tag qs-tag--warn">已巩固 ${item.streak} 次</span>` : ""}
            ${item.locked ? '<span class="qs-tag">加密题库</span>' : ""}
          </div>
          ${!item.locked ? `
            <details class="learn-ans-details">
              <summary class="learn-ans-summary">查看参考答案与解析</summary>
              <div class="learn-ans-body">${renderAnswerContentHtml(item)}</div>
            </details>
          ` : ""}
          ${tab === "notes" ? (isEditing ? `
            <div class="stack-form" style="margin-top:8px;">
              <textarea class="learning-note-editor" id="learn-note-ta">${escapeHtml(item.note || "")}</textarea>
              <div class="row-gap" style="justify-content:flex-end;gap:6px;">
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-cancel-note">取消</button>
                <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-learn-save-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">保存笔记</button>
              </div>
            </div>
          ` : `<div class="learn-note-quote md-content">${renderRichMarkdown(item.note || "")}</div>`) : ""}
        </div>
        ${buildItemActionsHtml(item, tab)}
      </div>
    </div>
  `;
};

/** 渲染「我的学习」跨题库错题本、收藏夹与笔记汇总页（单顶栏导航 + 局部重绘防失焦） */
export const renderLearningView = async (container, ctx = {}) => {
  const { signal, onCleanup } = mountViewScope("learning");
  const user = getCloudUser();
  let activeTab = ["wrong", "favorite", "notes"].includes(ctx.routeParams?.tab) ? ctx.routeParams.tab : "wrong";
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
  const selectedKeys = new Set();
  let data = { wrongItems: [], favoriteItems: [], noteItems: [], banksMeta: [], counts: { wrong: 0, favorite: 0, notes: 0 } };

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

  const getFiltered = () => {
    const rawList = activeTab === "wrong" ? data.wrongItems : (activeTab === "favorite" ? data.favoriteItems : data.noteItems);
    const kw = keyword.trim().toLowerCase();
    return rawList.filter((it) => {
      if (bankFilter && it.bankId !== bankFilter) return false;
      if (typeFilter && String(it.type) !== typeFilter) return false;
      if (!kw) return true;
      return `${it.title} ${it.bankName} ${it.chapter} ${it.note || ""}`.toLowerCase().includes(kw);
    });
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
      if (activeTab === "wrong") { data.wrongItems = data.wrongItems.filter((x) => !dropSet.has(itemKey(x))); data.counts.wrong = data.wrongItems.length; }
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
            <input id="learn-kw" type="search" value="${escapeHtml(keyword)}" placeholder="筛选题干、章节或笔记内容...">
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
    // 在本页内点击顶部「错题本/收藏夹/我的笔记」本地瞬时切换，不重复发网络请求
    container.querySelector("#learn-hub-slot")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-learning-tab]");
      if (!btn) return;
      e.stopPropagation();
      const next = btn.dataset.learningTab;
      if (next && next !== activeTab) {
        activeTab = next;
        editingKey = "";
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
        else if (value === "clear") applyBatchRemove(filtered, `清空筛选${TAB_TITLES[activeTab]}`);
      }
    });
  };

  const renderDynamicSlots = () => {
    const rawList = activeTab === "wrong" ? data.wrongItems : (activeTab === "favorite" ? data.favoriteItems : data.noteItems);
    const filtered = getFiltered();
    const playable = filtered.filter((it) => !it.locked);
    const selectedItems = filtered.filter((it) => selectedKeys.has(itemKey(it)));
    const allChecked = filtered.length > 0 && selectedItems.length === filtered.length;
    const actionLbl = activeTab === "wrong" ? "移出错题" : (activeTab === "favorite" ? "取消收藏" : "删除笔记");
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
          { type: "sep" },
          { value: "clear", label: `清空当前筛选 (${filtered.length})`, icon: "alert", danger: true }
        ]
      }) : ""}
    `;
    const footEl = container.querySelector("#learn-batch-slot");
    footEl.hidden = !filtered.length;
    footEl.innerHTML = filtered.length ? `
      <label class="row-gap" style="gap:6px;font-size:0.8125rem;cursor:pointer;">
        <input type="checkbox" id="learn-chk-all" ${allChecked ? "checked" : ""}>
        <span>全选当前 (${filtered.length})</span>
        ${selectedItems.length ? `<span class="qs-tag qs-tag--accent">已选 ${selectedItems.length} 条</span>` : ""}
      </label>
      <div class="row-gap" style="gap:6px;">
        ${selectedItems.length ? `
          <button type="button" id="learn-batch-remove" class="qs-btn qs-btn--danger qs-btn--sm">批量${actionLbl}</button>
          <button type="button" id="learn-clear-sel" class="qs-btn qs-btn--ghost qs-btn--sm">取消选择</button>
        ` : `<span class="muted-text" style="font-size:0.75rem;">勾选题目后可批量${actionLbl}</span>`}
      </div>
    ` : "";
    container.querySelector("#learn-list-slot").innerHTML = filtered.length
      ? `<div class="learn-list">${filtered.map((it) => renderItemRowHtml(it, activeTab, editingKey, selectedKeys)).join("")}</div>`
      : `<div style="padding:24px;">${renderEmptyStateHtml({
        icon: "check",
        title: "暂无符合条件的记录",
        desc: activeTab === "wrong" ? "当前没有待巩固错题，继续保持！" : (activeTab === "favorite" ? "刷题时点击右上角「收藏」即可收录重点题目。" : "刷题时在右侧「笔记」面板记录的内容会自动汇总到这里。")
      })}</div>`;

    container.querySelector("#learn-chk-all")?.addEventListener("change", (e) => { if (e.target.checked) filtered.forEach((it) => selectedKeys.add(itemKey(it))); else filtered.forEach((it) => selectedKeys.delete(itemKey(it))); renderDynamicSlots(); }, { signal });
    container.querySelectorAll(".js-learn-chk").forEach((chk) => chk.addEventListener("change", (e) => { if (e.target.checked) selectedKeys.add(chk.dataset.key); else selectedKeys.delete(chk.dataset.key); renderDynamicSlots(); }, { signal }));
    container.querySelector("#learn-clear-sel")?.addEventListener("click", () => { selectedKeys.clear(); renderDynamicSlots(); }, { signal });
    container.querySelector("#learn-batch-remove")?.addEventListener("click", () => applyBatchRemove(selectedItems, actionLbl), { signal });
    container.querySelector("#learn-batch-practice")?.addEventListener("click", () => {
      if (bankFilter && activeTab !== "notes" && !typeFilter) {
        ctx.onSelectBank?.(bankFilter);
        return ctx.onNavigate?.("practice", { mode: activeTab === "favorite" ? "favorite" : "wrong" });
      }
      if (!playable.length) return showToast("当前筛选结果均为加密未解锁题目", "bad");
      const customQuestions = playable.map((it) => ({
        id: it.questionId, _bankId: it.bankId, title: it.title, type: it.type,
        chapter: `${it.bankName}${it.chapter ? ` · ${it.chapter}` : ""}`,
        options: it.options || [], answers: it.answers || [], analysis: it.analysis || "",
        images: it.images || [], answerImages: it.answerImages || []
      }));
      ctx.onSelectBank?.(playable[0].bankId);
      ctx.onNavigate?.("practice", { mode: "crossMix", customQuestions });
    }, { signal });
    container.querySelectorAll(".js-learn-go").forEach((b) => b.addEventListener("click", () => { ctx.onSelectBank?.(b.dataset.bank); ctx.onNavigate?.("practice", { mode: b.dataset.mode, targetQid: b.dataset.qid }); }, { signal }));
    container.querySelectorAll(".js-learn-ai").forEach((b) => b.addEventListener("click", () => { const it = byKey.get(b.dataset.key); if (it) openQuestionAiDrawer({ ...it, userNote: it.note || "" }); }, { signal }));
    container.querySelectorAll(".js-learn-rm-wrong").forEach((b) => b.addEventListener("click", () => { const { bank, qid } = b.dataset; updateBankStateItem(bank, (st) => { st.wrongIds = (st.wrongIds || []).filter((id) => id !== qid); delete st.wrongStreaks?.[qid]; }, "已移出错题本"); data.wrongItems = data.wrongItems.filter((x) => !(x.bankId === bank && x.questionId === qid)); data.counts.wrong = data.wrongItems.length; renderDynamicSlots(); }, { signal }));
    container.querySelectorAll(".js-learn-rm-fav").forEach((b) => b.addEventListener("click", () => { const { bank, qid } = b.dataset; updateBankStateItem(bank, (st) => { st.favoriteIds = (st.favoriteIds || []).filter((id) => id !== qid); }, "已取消收藏"); data.favoriteItems = data.favoriteItems.filter((x) => !(x.bankId === bank && x.questionId === qid)); data.counts.favorite = data.favoriteItems.length; renderDynamicSlots(); }, { signal }));
    container.querySelectorAll(".js-learn-edit-note").forEach((b) => b.addEventListener("click", () => { editingKey = `${b.dataset.bank}\0${b.dataset.qid}`; renderDynamicSlots(); container.querySelector("#learn-note-ta")?.focus(); }, { signal }));
    container.querySelectorAll(".js-learn-cancel-note").forEach((b) => b.addEventListener("click", () => { editingKey = ""; renderDynamicSlots(); }, { signal }));
    container.querySelectorAll(".js-learn-save-note").forEach((b) => b.addEventListener("click", () => {
      const { bank, qid } = b.dataset;
      const text = String(container.querySelector("#learn-note-ta")?.value || "").trim();
      updateBankStateItem(bank, (st) => { st.notes = st.notes || {}; if (text) st.notes[qid] = text; else delete st.notes[qid]; }, text ? "笔记已更新" : "已清空该笔记");
      if (text) data.noteItems = data.noteItems.map((x) => (x.bankId === bank && x.questionId === qid ? { ...x, note: text } : x));
      else data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.notes = data.noteItems.length; editingKey = ""; renderDynamicSlots();
    }, { signal }));
    container.querySelectorAll(".js-learn-del-note").forEach((b) => b.addEventListener("click", () => {
      const { bank, qid } = b.dataset;
      updateBankStateItem(bank, (st) => { if (st.notes) delete st.notes[qid]; }, "已删除笔记");
      data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.notes = data.noteItems.length; renderDynamicSlots();
    }, { signal }));
  };

  mountShell();
  renderDynamicSlots();
};
