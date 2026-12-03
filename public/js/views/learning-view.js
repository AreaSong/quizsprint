import {
  apiRequest, escapeHtml, getBankPracticeState, getCloudUser, LETTERS,
  printQuestionsDocument, replaceLocalBankCache, saveBankPracticeState, showToast, TYPE_LABELS
} from "../api.js";
import { openConfirmDialog } from "../dialog.js";
import { iconSvg } from "../icons.js";
import { stripInlineImages } from "../markdown.js";

const TABS = [
  ["wrong", "我的错题本"],
  ["favorite", "我的收藏夹"],
  ["notes", "我的笔记"]
];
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
  a.download = `QuizSprint-${label}-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const toPrintableQuestions = (items) => items.map((it) => ({
  id: it.questionId,
  type: it.type,
  title: it.title,
  options: it.locked ? [] : (it.options || []),
  answers: it.locked ? ["（加密题库，未包含答案）"] : (it.answers || []),
  analysis: [it.locked ? "" : it.analysis, it.note ? `【个人笔记】${it.note}` : ""].filter(Boolean).join("\n"),
  images: it.locked ? [] : (it.images || []),
  answerImages: it.locked ? [] : (it.answerImages || [])
}));

const renderGuestHtml = () => `
  <div class="panel empty-state">
    <div class="empty-state-icon">${iconSvg("book", 22)}</div>
    <strong style="font-size:1rem;">登录后查看「我的学习」</strong>
    <p class="muted-text" style="margin:0;">跨题库汇总你的错题本、收藏夹与个人笔记，随时定位薄弱点并继续复习。</p>
    <button type="button" id="learn-go-login" class="btn primary tiny">立即登录</button>
  </div>
`;

const buildItemActionsHtml = (item, tab) => {
  const mode = tab === "favorite" ? "favorite" : (tab === "wrong" ? "wrong" : "order");
  const goLabel = tab === "wrong" ? "刷这库错题" : (tab === "favorite" ? "刷这库收藏" : "跳转原题");
  return `
    <div class="row-gap" style="gap:6px;">
      <button type="button" class="btn primary tiny js-learn-go" data-bank="${escapeHtml(item.bankId)}" data-mode="${mode}" data-qid="${escapeHtml(item.questionId)}">${goLabel}</button>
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
          </div>
        </div>
        ${buildItemActionsHtml(item, tab)}
      </div>
      ${tab === "notes" ? (isEditing ? `
        <div class="stack-form">
          <textarea class="learning-note-editor" id="learn-note-ta">${escapeHtml(item.note || "")}</textarea>
          <div class="row-gap" style="justify-content:flex-end;">
            <button type="button" class="btn ghost tiny js-learn-cancel-note">取消</button>
            <button type="button" class="btn primary tiny js-learn-save-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">保存笔记</button>
          </div>
        </div>
      ` : `<div class="muted-text" style="padding:8px 10px;border-radius:8px;background:var(--surface-soft);white-space:pre-wrap;font-size:0.8438rem;">${escapeHtml(item.note || "")}</div>`) : ""}
    </div>
  `;
};

/** 渲染「我的学习」跨题库错题本、收藏夹与笔记汇总页 */
export const renderLearningView = async (container, ctx = {}) => {
  const user = getCloudUser();
  if (!user) {
    container.innerHTML = renderGuestHtml();
    container.querySelector("#learn-go-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.());
    return;
  }

  let activeTab = ["wrong", "favorite", "notes"].includes(ctx.routeParams?.tab) ? ctx.routeParams.tab : "wrong";
  let bankFilter = "";
  let keyword = "";
  let editingKey = "";
  const selectedKeys = new Set();
  let data = { wrongItems: [], favoriteItems: [], noteItems: [], banksMeta: [], counts: { wrong: 0, favorite: 0, notes: 0 } };

  const loadData = async () => {
    try { data = await apiRequest("/api/user/learning-items", { fresh: true }); }
    catch (err) { showToast(err.message, "bad"); }
  };
  await loadData();

  const updateBankStateItem = (bankId, mutator, toastMsg) => {
    const st = getBankPracticeState(bankId);
    mutator(st);
    saveBankPracticeState(bankId, st);
    showToast(toastMsg, "ok");
  };

  const applyBatchRemove = async (targetItems, label) => {
    if (!targetItems.length) return;
    const ok = await openConfirmDialog({
      title: `批量${label}`,
      message: `确定${label}这 ${targetItems.length} 条记录吗？操作会同步更新云端学习进度。`,
      confirmText: label,
      danger: true
    });
    if (!ok) return;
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
      renderPage();
    } catch (err) {
      showToast(err.message, "bad");
    }
  };

  const renderPage = () => {
    const rawList = activeTab === "wrong" ? data.wrongItems : (activeTab === "favorite" ? data.favoriteItems : data.noteItems);
    const kw = keyword.trim().toLowerCase();
    const filtered = rawList.filter((it) => {
      if (bankFilter && it.bankId !== bankFilter) return false;
      if (!kw) return true;
      return `${it.title} ${it.bankName} ${it.chapter} ${it.note || ""}`.toLowerCase().includes(kw);
    });
    const playable = filtered.filter((it) => !it.locked);
    const selectedItems = filtered.filter((it) => selectedKeys.has(itemKey(it)));
    const allChecked = filtered.length > 0 && selectedItems.length === filtered.length;
    const actionLbl = activeTab === "wrong" ? "移出错题" : (activeTab === "favorite" ? "取消收藏" : "删除笔记");

    container.innerHTML = `
      <div class="panel view-frame">
        <div class="view-head">
          <div class="learning-subbar">
            <div class="stats-tab-group">
              ${TABS.map(([k, label]) => `<button type="button" class="stats-tab-btn ${activeTab === k ? "active" : ""}" data-ltab="${k}">${label} (${data.counts?.[k] ?? 0})</button>`).join("")}
            </div>
            <div class="row-gap">
              <button type="button" id="learn-go-ranking" class="btn ghost tiny">学习排行榜</button>
              <button type="button" id="learn-go-stats" class="btn soft-active tiny">学习统计 →</button>
            </div>
          </div>
          <div class="row-gap" style="margin-top:10px;flex-wrap:wrap;">
            ${filtered.length ? `<label class="row-gap" style="gap:5px;font-size:0.8125rem;cursor:pointer;"><input type="checkbox" id="learn-chk-all" ${allChecked ? "checked" : ""}><span>全选 (${filtered.length})</span></label>` : ""}
            <select id="learn-bank-filter">
              <option value="">全部题库 (${rawList.length})</option>
              ${(data.banksMeta || []).map((b) => `<option value="${escapeHtml(b.id)}" ${bankFilter === b.id ? "selected" : ""}>${escapeHtml(b.subjectName)} · ${escapeHtml(b.name)}</option>`).join("")}
            </select>
            <input id="learn-kw" type="search" value="${escapeHtml(keyword)}" placeholder="筛选题干、章节或笔记内容..." style="flex:1;min-width:180px;">
            ${filtered.length ? `
              <button type="button" id="learn-export-md" class="btn ghost tiny">${iconSvg("download", 13)}<span>导出 Markdown</span></button>
              <button type="button" id="learn-print-view" class="btn ghost tiny">打印讲义</button>
              <button type="button" id="learn-clear-filtered" class="btn ghost-danger tiny">清空当前 (${filtered.length})</button>
            ` : ""}
            ${activeTab !== "notes" && playable.length ? `
              <button type="button" id="learn-batch-practice" class="btn primary tiny">${iconSvg("play", 13)}<span>${bankFilter ? "本库" : "跨题库"}专项练习 (${playable.length})</span></button>
            ` : ""}
          </div>
          ${selectedItems.length ? `
            <div class="learn-batch-bar">
              <span style="font-size:0.8125rem;">已选中 <strong>${selectedItems.length}</strong> 条记录</span>
              <div class="row-gap" style="gap:8px;">
                <button type="button" id="learn-batch-remove" class="btn ghost-danger tiny">批量${actionLbl}</button>
                <button type="button" id="learn-clear-sel" class="btn ghost tiny">取消选择</button>
              </div>
            </div>
          ` : ""}
        </div>
        <div class="view-scroll" style="margin-top:12px;display:flex;flex-direction:column;gap:10px;">
          ${filtered.length ? filtered.map((it) => renderItemCardHtml(it, activeTab, editingKey, selectedKeys)).join("") : `
            <div class="empty-state">
              <div class="empty-state-icon">${iconSvg("check", 20)}</div>
              <strong>暂无符合条件的记录</strong>
              <p class="muted-text" style="margin:0;">${activeTab === "wrong" ? "当前没有待巩固错题，继续保持！" : (activeTab === "favorite" ? "刷题时点击右上角「收藏」即可收录重点题目。" : "刷题时在左侧记下的笔记会自动汇总到这里。")}</p>
            </div>
          `}
        </div>
      </div>
    `;
    bindEvents(filtered, playable, selectedItems, actionLbl);
  };

  const bindEvents = (filtered, playable, selectedItems, actionLbl) => {
    container.querySelectorAll("button[data-ltab]").forEach((b) => b.addEventListener("click", () => {
      activeTab = b.dataset.ltab; editingKey = ""; selectedKeys.clear(); renderPage();
    }));
    container.querySelector("#learn-go-ranking")?.addEventListener("click", () => ctx.onNavigate?.("ranking"));
    container.querySelector("#learn-go-stats")?.addEventListener("click", () => ctx.onNavigate?.("stats"));
    container.querySelector("#learn-bank-filter")?.addEventListener("change", (e) => { bankFilter = e.target.value; selectedKeys.clear(); renderPage(); });
    container.querySelector("#learn-kw")?.addEventListener("input", (e) => { keyword = e.target.value; renderPage(); });
    container.querySelector("#learn-chk-all")?.addEventListener("change", (e) => {
      if (e.target.checked) filtered.forEach((it) => selectedKeys.add(itemKey(it)));
      else filtered.forEach((it) => selectedKeys.delete(itemKey(it)));
      renderPage();
    });
    container.querySelectorAll(".js-learn-chk").forEach((chk) => chk.addEventListener("change", (e) => {
      if (e.target.checked) selectedKeys.add(chk.dataset.key);
      else selectedKeys.delete(chk.dataset.key);
      renderPage();
    }));
    container.querySelector("#learn-clear-sel")?.addEventListener("click", () => { selectedKeys.clear(); renderPage(); });
    container.querySelector("#learn-batch-remove")?.addEventListener("click", () => applyBatchRemove(selectedItems, actionLbl));
    container.querySelector("#learn-clear-filtered")?.addEventListener("click", () => applyBatchRemove(filtered, `清空筛选${TAB_TITLES[activeTab]}`));
    container.querySelector("#learn-export-md")?.addEventListener("click", () => {
      downloadLearningMarkdown(activeTab, filtered);
      showToast(`已导出 ${filtered.length} 条记录`, "ok");
    });
    container.querySelector("#learn-print-view")?.addEventListener("click", () => {
      printQuestionsDocument(`QuizSprint ${TAB_TITLES[activeTab] || "学习讲义"}`, toPrintableQuestions(filtered), true);
    });
    container.querySelector("#learn-batch-practice")?.addEventListener("click", () => {
      if (bankFilter) {
        ctx.onSelectBank?.(bankFilter);
        return ctx.onNavigate?.("practice", { mode: activeTab === "favorite" ? "favorite" : "wrong" });
      }
      if (!playable.length) return showToast("当前筛选结果均为加密未解锁题目", "bad");
      const customQuestions = playable.map((it) => ({
        id: it.questionId,
        _bankId: it.bankId,
        title: it.title,
        type: it.type,
        chapter: `${it.bankName}${it.chapter ? ` · ${it.chapter}` : ""}`,
        options: it.options || [],
        answers: it.answers || [],
        analysis: it.analysis || "",
        images: it.images || [],
        answerImages: it.answerImages || []
      }));
      ctx.onSelectBank?.(playable[0].bankId);
      ctx.onNavigate?.("practice", { mode: "crossMix", customQuestions });
    });

    container.querySelectorAll(".js-learn-go").forEach((b) => b.addEventListener("click", () => {
      ctx.onSelectBank?.(b.dataset.bank);
      ctx.onNavigate?.("practice", { mode: b.dataset.mode, targetQid: b.dataset.qid });
    }));
    container.querySelectorAll(".js-learn-rm-wrong").forEach((b) => b.addEventListener("click", () => {
      const { bank, qid } = b.dataset;
      updateBankStateItem(bank, (st) => { st.wrongIds = (st.wrongIds || []).filter((id) => id !== qid); delete st.wrongStreaks?.[qid]; }, "已移出错题本");
      data.wrongItems = data.wrongItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.wrong = data.wrongItems.length;
      renderPage();
    }));
    container.querySelectorAll(".js-learn-rm-fav").forEach((b) => b.addEventListener("click", () => {
      const { bank, qid } = b.dataset;
      updateBankStateItem(bank, (st) => { st.favoriteIds = (st.favoriteIds || []).filter((id) => id !== qid); }, "已取消收藏");
      data.favoriteItems = data.favoriteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.favorite = data.favoriteItems.length;
      renderPage();
    }));
    container.querySelectorAll(".js-learn-edit-note").forEach((b) => b.addEventListener("click", () => {
      editingKey = `${b.dataset.bank}\0${b.dataset.qid}`; renderPage();
      container.querySelector("#learn-note-ta")?.focus();
    }));
    container.querySelectorAll(".js-learn-cancel-note").forEach((b) => b.addEventListener("click", () => { editingKey = ""; renderPage(); }));
    container.querySelectorAll(".js-learn-save-note").forEach((b) => b.addEventListener("click", () => {
      const { bank, qid } = b.dataset;
      const text = String(container.querySelector("#learn-note-ta")?.value || "").trim();
      updateBankStateItem(bank, (st) => { st.notes = st.notes || {}; if (text) st.notes[qid] = text; else delete st.notes[qid]; }, text ? "笔记已更新" : "已清空该笔记");
      if (text) data.noteItems = data.noteItems.map((x) => (x.bankId === bank && x.questionId === qid ? { ...x, note: text } : x));
      else data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.notes = data.noteItems.length;
      editingKey = "";
      renderPage();
    }));
    container.querySelectorAll(".js-learn-del-note").forEach((b) => b.addEventListener("click", () => {
      const { bank, qid } = b.dataset;
      updateBankStateItem(bank, (st) => { if (st.notes) delete st.notes[qid]; }, "已删除笔记");
      data.noteItems = data.noteItems.filter((x) => !(x.bankId === bank && x.questionId === qid));
      data.counts.notes = data.noteItems.length;
      renderPage();
    }));
  };

  renderPage();
};
