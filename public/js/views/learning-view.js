import { apiRequest, escapeHtml, getBankPracticeState, getCloudUser, saveBankPracticeState, showToast, TYPE_LABELS } from "../api.js";
import { iconSvg } from "../icons.js";
import { stripInlineImages } from "../markdown.js";

const TABS = [
  ["wrong", "我的错题本"],
  ["favorite", "我的收藏夹"],
  ["notes", "我的笔记"]
];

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

const renderItemCardHtml = (item, tab, editingKey) => {
  const key = `${item.bankId}\0${item.questionId}`;
  const isEditing = tab === "notes" && editingKey === key;
  return `
    <div class="learning-item-card">
      <div class="row-gap" style="justify-content:space-between;align-items:flex-start;">
        <div style="flex:1;min-width:220px;">
          <div class="row-gap" style="gap:6px;">
            <span class="type-pill" data-qtype="${escapeHtml(item.type)}">${TYPE_LABELS[item.type] || "其他"}</span>
            <span class="bank-pill">${escapeHtml(item.bankName)}</span>
            ${item.chapter ? `<span class="tag-pill">${escapeHtml(item.chapter)}</span>` : ""}
            ${tab === "wrong" && item.streak > 0 ? `<span class="badge warn">已巩固 ${item.streak} 次</span>` : ""}
          </div>
          <div style="margin-top:6px;font-weight:600;">${escapeHtml(stripInlineImages(item.title))}</div>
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

  const renderPage = () => {
    const rawList = activeTab === "wrong" ? data.wrongItems : (activeTab === "favorite" ? data.favoriteItems : data.noteItems);
    const kw = keyword.trim().toLowerCase();
    const filtered = rawList.filter((it) => {
      if (bankFilter && it.bankId !== bankFilter) return false;
      if (!kw) return true;
      return `${it.title} ${it.bankName} ${it.chapter} ${it.note || ""}`.toLowerCase().includes(kw);
    });

    container.innerHTML = `
      <div class="panel view-frame">
        <div class="view-head">
          <div class="learning-subbar">
            <div class="stats-tab-group">
              ${TABS.map(([k, label]) => `<button type="button" class="stats-tab-btn ${activeTab === k ? "active" : ""}" data-ltab="${k}">${label} (${data.counts?.[k] ?? 0})</button>`).join("")}
            </div>
            <div class="row-gap">
              <button type="button" id="learn-go-account" class="btn ghost tiny">个人中心</button>
              <button type="button" id="learn-go-stats" class="btn soft-active tiny">学习统计 →</button>
            </div>
          </div>
          <div class="row-gap" style="margin-top:10px;">
            <select id="learn-bank-filter">
              <option value="">全部题库 (${rawList.length})</option>
              ${(data.banksMeta || []).map((b) => `<option value="${escapeHtml(b.id)}" ${bankFilter === b.id ? "selected" : ""}>${escapeHtml(b.subjectName)} · ${escapeHtml(b.name)}</option>`).join("")}
            </select>
            <input id="learn-kw" type="search" value="${escapeHtml(keyword)}" placeholder="筛选题干、章节或笔记内容..." style="flex:1;min-width:200px;">
            ${activeTab !== "notes" && filtered.length && bankFilter ? `<button type="button" id="learn-batch-practice" class="btn primary tiny">${iconSvg("play", 13)}<span>开始本库专项练习 (${filtered.length})</span></button>` : ""}
          </div>
        </div>
        <div class="view-scroll" style="margin-top:12px;display:flex;flex-direction:column;gap:10px;">
          ${filtered.length ? filtered.map((it) => renderItemCardHtml(it, activeTab, editingKey)).join("") : `
            <div class="empty-state">
              <div class="empty-state-icon">${iconSvg("check", 20)}</div>
              <strong>暂无符合条件的记录</strong>
              <p class="muted-text" style="margin:0;">${activeTab === "wrong" ? "当前没有待巩固错题，继续保持！" : (activeTab === "favorite" ? "刷题时点击右上角「收藏」即可收录重点题目。" : "刷题时在左侧记下的笔记会自动汇总到这里。")}</p>
            </div>
          `}
        </div>
      </div>
    `;
    bindEvents();
  };

  const bindEvents = () => {
    container.querySelectorAll("button[data-ltab]").forEach((b) => b.addEventListener("click", () => {
      activeTab = b.dataset.ltab; editingKey = ""; renderPage();
    }));
    container.querySelector("#learn-go-account")?.addEventListener("click", () => ctx.onNavigate?.("account"));
    container.querySelector("#learn-go-stats")?.addEventListener("click", () => ctx.onNavigate?.("stats"));
    container.querySelector("#learn-bank-filter")?.addEventListener("change", (e) => { bankFilter = e.target.value; renderPage(); });
    container.querySelector("#learn-kw")?.addEventListener("input", (e) => { keyword = e.target.value; renderPage(); });
    container.querySelector("#learn-batch-practice")?.addEventListener("click", () => {
      if (!bankFilter) return;
      ctx.onSelectBank?.(bankFilter);
      ctx.onNavigate?.("practice", { mode: activeTab === "favorite" ? "favorite" : "wrong" });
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
