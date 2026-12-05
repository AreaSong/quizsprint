import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import {
  apiRequest, escapeHtml, getBankPracticeState, getCloudUser, LETTERS,
  printQuestionsDocument, replaceLocalBankCache, saveBankPracticeState, showToast, TYPE_LABELS
} from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown, stripInlineImages } from "../../ui/markdown.js";
import { shanghaiToday } from "../../core/shanghai-time.js";
import { bindActionMenus, renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml, renderTabsHtml } from "../../ui/surfaces.js";
import { renderLearningHubBarHtml } from "./learning-hub-bar.js";

const TABS = [["wrong", "我的错题本"], ["favorite", "我的收藏夹"], ["notes", "我的笔记"]];
const TAB_TITLES = { wrong: "错题本", favorite: "收藏夹", notes: "个人笔记" };
const itemKey = (it) => `${it.bankId}\0${it.questionId}`;

const downloadLearningMarkdown = (tab, items) => {
  const label = TAB_TITLES[tab] || "学习记录";
  const lines = [`# QuizSprint ${label}（共 ${items.length} 条）\n`];
  items.forEach((it, idx) => {
    lines.push(`## ${idx + 1}. [${TYPE_LABELS[it.type] || "其他"}] ${it.title}`);
    lines.push(`- 题库：${it.bankName}${it.chapter ? ` · ${it.chapter}` : ""}`);
    if (it.locked) lines.push("- 详情：该题库当前未解锁，完整选项与答案请在验证访问密码后查看。");
    else {
      if (Array.isArray(it.options) && it.options.length && String(it.type) !== "9") {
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
    ${renderLearningHubBarHtml(activeTab)}
    ${renderPaneHtml({
      bodyHtml: `
        <div class="empty-state">
          <div class="empty-state-icon">${iconSvg("book", 22)}</div>
          <strong style="font-size:1rem;">登录后查看「我的学习」</strong>
          <p class="muted-text" style="margin:0;">跨题库汇总你的错题本、收藏夹与个人笔记，随时定位薄弱点并继续复习。</p>
          <button type="button" id="learn-go-login" class="btn primary tiny">立即登录</button>
        </div>
      `
    })}
  </div>
`;

const buildItemActionsHtml = (item, tab) => {
  const mode = tab === "favorite" ? "favorite" : (tab === "wrong" ? "wrong" : "order");
  const goLabel = tab === "wrong" ? "刷这库错题" : (tab === "favorite" ? "刷这库收藏" : "跳转原题");
  return `
    <div class="row-gap" style="gap:6px;">
      <button type="button" class="btn primary tiny js-learn-go" data-bank="${escapeHtml(item.bankId)}" data-mode="${mode}" data-qid="${escapeHtml(item.questionId)}">${goLabel}</button>
      ${!item.locked ? `<button type="button" class="btn ghost tiny js-learn-ai" data-key="${escapeHtml(itemKey(item))}">问 AI</button>` : ""}
      ${tab === "wrong" ? `<button type="button" class="btn ghost tiny js-learn-rm-wrong" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">移出错题</button>` : ""}
      ${tab === "favorite" ? `<button type="button" class="btn ghost tiny js-learn-rm-fav" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">取消收藏</button>` : ""}
      ${tab === "notes" ? `<button type="button" class="btn ghost tiny js-learn-edit-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">编辑</button><button type="button" class="btn ghost-danger tiny js-learn-del-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">删除</button>` : ""}
    </div>
  `;
};

const renderItemCardHtml = (item, tab, editingKey, selectedKeys) => {
  const key = itemKey(item);
  const isEditing = tab === "notes" && editingKey === key;
  const checked = selectedKeys.has(key);
  return `
    <div class="learning-item-card">
      <div class="row-gap" style="justify-content:space-between;align-items:flex-start;">
        <div class="row-gap" style="flex:1;min-width:220px;align-items:flex-start;gap:10px;">
          <input type="checkbox" class="js-learn-chk" data-key="${escapeHtml(key)}" ${checked ? "checked" : ""} aria-label="选中该题" style="margin-top:4px;">
          <div style="flex:1;min-width:200px;">
            <div class="row-gap" style="gap:6px;">
              <span class="type-pill" data-qtype="${escapeHtml(item.type)}">${TYPE_LABELS[item.type] || "其他"}</span>
              <span class="bank-pill">${escapeHtml(item.bankName)}</span>
              ${item.chapter ? `<span class="tag-pill">${escapeHtml(item.chapter)}</span>` : ""}
              ${tab === "wrong" && item.streak > 0 ? `<span class="badge warn">已巩固 ${item.streak} 次</span>` : ""}
              ${item.locked ? '<span class="badge">加密题库</span>' : ""}
            </div>
            <div style="margin-top:6px;font-weight:600;">${escapeHtml(stripInlineImages(item.title))}</div>
            ${!item.locked ? `
              <details style="margin-top:6px;">
                <summary class="muted-text" style="cursor:pointer;font-size:0.8rem;">展开参考答案与解析 ▾</summary>
                <div style="margin-top:6px;padding:8px 10px;border-radius:8px;background:var(--surface-soft);font-size:0.84rem;">
                  <div style="color:var(--ok);font-weight:600;">答案：${escapeHtml((item.answers || []).join(" | "))}</div>
                  ${item.analysis ? `<div class="md-content" style="margin-top:4px;">${renderRichMarkdown(item.analysis)}</div>` : ""}
                </div>
              </details>
            ` : ""}
          </div>
        </div>
        ${buildItemActionsHtml(item, tab)}
      </div>
      ${tab === "notes" ? (isEditing ? `
        <div class="stack-form" style="margin-top:8px;">
          <textarea class="learning-note-editor" id="learn-note-ta">${escapeHtml(item.note || "")}</textarea>
          <div class="row-gap" style="justify-content:flex-end;">
            <button type="button" class="btn ghost tiny js-learn-cancel-note">取消</button>
            <button type="button" class="btn primary tiny js-learn-save-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">保存笔记</button>
          </div>
        </div>
      ` : `<div class="md-content" style="margin-top:8px;padding:8px 10px;border-radius:8px;background:var(--surface-soft);font-size:0.8438rem;">${renderRichMarkdown(item.note || "")}</div>`) : ""}
    </div>
  `;
};

/** 渲染「我的学习」跨题库错题本、收藏夹与笔记汇总页（局部重绘避免搜索框失焦） */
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

  try { data = await apiRequest("/api/user/learning-items", { fresh: true }); }
  catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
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
      Object.entries(res.progress?.banks || {}).forEach(([bid, st]) => replaceLocalBankCache(bid, st));
      const dropSet = new Set(targetItems.map(itemKey));
      if (activeTab === "wrong") { data.wrongItems = data.wrongItems.filter((x) => !dropSet.has(itemKey(x))); data.counts.wrong = data.wrongItems.length; }
      else if (activeTab === "favorite") { data.favoriteItems = data.favoriteItems.filter((x) => !dropSet.has(itemKey(x))); data.counts.favorite = data.favoriteItems.length; }
      else { data.noteItems = data.noteItems.filter((x) => !dropSet.has(itemKey(x))); data.counts.notes = data.noteItems.length; }
      dropSet.forEach((k) => selectedKeys.delete(k));
      showToast(`已${label} ${res.removed ?? targetItems.length} 条记录`, "ok");
      renderDynamicSlots();
    } catch (err) { showToast(err.message, "bad"); }
  };

  const mountShell = () => {
    const headHtml = `
      <div class="row-gap" style="justify-content:space-between;width:100%;">
        <div id="learn-tabs-slot"></div>
        <div id="learn-actions-slot" class="row-gap" style="gap:6px;"></div>
      </div>
      <div class="row-gap" style="width:100%;">
        <select id="learn-bank-filter" style="height:var(--qs-h-sm);padding:0 9px;font-size:0.8125rem;"></select>
        <select id="learn-type-filter" style="height:var(--qs-h-sm);padding:0 9px;font-size:0.8125rem;">
          <option value="">全部题型</option>
          ${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}
        </select>
        <input id="learn-kw" type="search" value="${escapeHtml(keyword)}" placeholder="筛选题干、章节或笔记内容..." style="flex:1;min-width:180px;height:var(--qs-h-sm);padding:0 10px;font-size:0.8125rem;">
      </div>
    `;
    container.innerHTML = `
      <div class="view-frame">
        <div id="learn-hub-slot">${renderLearningHubBarHtml(activeTab)}</div>
        ${renderPaneHtml({
          headClass: "qs-pane-head--stack",
          headHtml,
          bodyId: "learn-list-slot",
          bodyClass: "qs-pane-body--flex",
          footId: "learn-batch-slot",
          footHtml: ""
        })}
      </div>
    `;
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

    const hubSlot = container.querySelector("#learn-hub-slot");
    if (hubSlot) hubSlot.innerHTML = renderLearningHubBarHtml(activeTab);
    container.querySelector("#learn-tabs-slot").innerHTML = renderTabsHtml({
      items: TABS.map(([k, label]) => ({ value: k, label, count: data.counts?.[k] ?? 0 })),
      activeValue: activeTab,
      dataAttr: "ltab",
      ariaLabel: "学习资产切换"
    });
    container.querySelector("#learn-bank-filter").innerHTML = `<option value="">全部题库 (${rawList.length})</option>${(data.banksMeta || []).map((b) => `<option value="${escapeHtml(b.id)}" ${bankFilter === b.id ? "selected" : ""}>${escapeHtml(b.subjectName)} · ${escapeHtml(b.name)}</option>`).join("")}`;

    container.querySelector("#learn-actions-slot").innerHTML = `
      ${playable.length ? `<button type="button" id="learn-batch-practice" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("play", 13)}<span>${bankFilter && activeTab !== "notes" ? "本库" : "跨库"}专项 (${playable.length})</span></button>` : ""}
      ${filtered.length ? renderActionMenuHtml({
        menuId: "learn-export",
        label: "整理 / 导出",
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
      ? filtered.map((it) => renderItemCardHtml(it, activeTab, editingKey, selectedKeys)).join("")
      : renderEmptyStateHtml({
        icon: "check",
        title: "暂无符合条件的记录",
        desc: activeTab === "wrong" ? "当前没有待巩固错题，继续保持！" : (activeTab === "favorite" ? "刷题时点击右上角「收藏」即可收录重点题目。" : "刷题时在左侧记下的笔记会自动汇总到这里。")
      });

    container.querySelectorAll("button[data-ltab]").forEach((b) => b.addEventListener("click", () => { activeTab = b.dataset.ltab; editingKey = ""; selectedKeys.clear(); renderDynamicSlots(); }));
    container.querySelector("#learn-chk-all")?.addEventListener("change", (e) => { if (e.target.checked) filtered.forEach((it) => selectedKeys.add(itemKey(it))); else filtered.forEach((it) => selectedKeys.delete(itemKey(it))); renderDynamicSlots(); });
    container.querySelectorAll(".js-learn-chk").forEach((chk) => chk.addEventListener("change", (e) => { if (e.target.checked) selectedKeys.add(chk.dataset.key); else selectedKeys.delete(chk.dataset.key); renderDynamicSlots(); }));
    container.querySelector("#learn-clear-sel")?.addEventListener("click", () => { selectedKeys.clear(); renderDynamicSlots(); });
    container.querySelector("#learn-batch-remove")?.addEventListener("click", () => applyBatchRemove(selectedItems, actionLbl));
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
    });
    container.querySelectorAll(".js-learn-go").forEach((b) => b.addEventListener("click", () => { ctx.onSelectBank?.(b.dataset.bank); ctx.onNavigate?.("practice", { mode: b.dataset.mode, targetQid: b.dataset.qid }); }));
    container.querySelectorAll(".js-learn-ai").forEach((b) => b.addEventListener("click", () => { const it = byKey.get(b.dataset.key); if (it) openQuestionAiDrawer({ ...it, userNote: it.note || "" }); }));
    container.querySelectorAll(".js-learn-rm-wrong").forEach((b) => b.addEventListener("click", () => { const { bank, qid } = b.dataset; updateBankStateItem(bank, (st) => { st.wrongIds = (st.wrongIds || []).filter((id) => id !== qid); delete st.wrongStreaks?.[qid]; }, "已移出错题本"); data.wrongItems = data.wrongItems.filter((x) => !(x.bankId === bank && x.questionId === qid)); data.counts.wrong = data.wrongItems.length; renderDynamicSlots(); }));
    container.querySelectorAll(".js-learn-rm-fav").forEach((b) => b.addEventListener("click", () => { const { bank, qid } = b.dataset; updateBankStateItem(bank, (st) => { st.favoriteIds = (st.favoriteIds || []).filter((id) => id !== qid); }, "已取消收藏"); data.favoriteItems = data.favoriteItems.filter((x) => !(x.bankId === bank && x.questionId === qid)); data.counts.favorite = data.favoriteItems.length; renderDynamicSlots(); }));
    container.querySelectorAll(".js-learn-edit-note").forEach((b) => b.addEventListener("click", () => { editingKey = `${b.dataset.bank}\0${b.dataset.qid}`; renderDynamicSlots(); container.querySelector("#learn-note-ta")?.focus(); }));
    container.querySelectorAll(".js-learn-cancel-note").forEach((b) => b.addEventListener("click", () => { editingKey = ""; renderDynamicSlots(); }));
    container.querySelectorAll(".js-learn-save-note").forEach((b) => b.addEventListener("click", () => {
      const { bank, qid } = b.dataset;
      const text = String(container.querySelector("#learn-note-ta")?.value || "").trim();
      updateBankStateItem(bank, (st) => { st.notes = st.notes || {}; if (text) st.notes[qid] = text; else delete st.notes[qid]; }, text ? "笔记已更新" : "已清空该笔记");
      if (text) data.noteItems = data.noteItems.map((x) => (x.bankId === bank && x.questionId === qid ? { ...x, note: text } : x));
      else data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.notes = data.noteItems.length; editingKey = ""; renderDynamicSlots();
    }));
    container.querySelectorAll(".js-learn-del-note").forEach((b) => b.addEventListener("click", () => {
      const { bank, qid } = b.dataset;
      updateBankStateItem(bank, (st) => { if (st.notes) delete st.notes[qid]; }, "已删除笔记");
      data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.notes = data.noteItems.length; renderDynamicSlots();
    }));
  };

  mountShell();
  renderDynamicSlots();
};
