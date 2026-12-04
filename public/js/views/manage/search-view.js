import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import { aiRequest, apiRequest, buildBankOptionsHtml, escapeHtml, getBankPracticeState, LETTERS, saveBankPracticeState, showToast, TYPE_LABELS } from "../../api.js";
import { storageGetJson, storageSetJson } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { renderSearchEasterCard } from "../../features/easter/easter-eggs.js";
import { iconSvg } from "../../ui/icons.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { renderRichMarkdown, stripInlineImages } from "../../ui/markdown.js";
import { startStudyTracker } from "../../features/shell/study-tracker.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { openQuestionEditorModal } from "./question-editor-modal.js";

const HISTORY_KEY = "qs_search_history_v1";
const loadSearchHistory = () => {
  const a = storageGetJson(HISTORY_KEY, []);
  return Array.isArray(a) ? a.slice(0, 8) : [];
};
const pushSearchHistory = (kw) => {
  const clean = String(kw || "").trim();
  if (!clean) return;
  const next = [clean, ...loadSearchHistory().filter((x) => x !== clean)].slice(0, 8);
  storageSetJson(HISTORY_KEY, next);
};

const highlightText = (text, keyword) => {
  const raw = String(text ?? "");
  const kw = String(keyword || "").trim();
  if (!kw) return escapeHtml(raw);
  const re = new RegExp(`(${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
  return raw.split(re).map((part, idx) => (idx % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part))).join("");
};

const renderSearchItemHtml = (item, q, idx, isAdmin = false, isLoggedIn = false) => {
  const ansList = (item.answers || []).map((a) => String(a).trim()).filter(Boolean);
  const ansSet = new Set(ansList);
  const ansText = ansList.join(" / ");
  const previewText = ansText.split(/\r?\n/)[0].replace(/[#`*]/g, "").trim();
  const isRich = item.type === "4" || item.type === "6" || item.type === "9";
  const optsHtml = item.type === "9"
    ? `<div class="search-opt"><span>🧪 交互实验：${escapeHtml(describeLabSpec(item))}</span></div>`
    : (item.options || []).map((opt, oi) => {
      const isCorrect = ansSet.has(String(opt).trim()) || ansSet.has(LETTERS[oi]);
      return `<div class="search-opt ${isCorrect ? "is-correct" : ""}"><span>${LETTERS[oi] || oi + 1}. ${highlightText(opt, q)}</span>${isCorrect ? `<span>${iconSvg("check", 14)}</span>` : ""}</div>`;
    }).join("");

  const hasInlineImg = /!\[[^\]]*\]\(\/uploads\/[a-zA-Z0-9._-]+\)/.test(item.title || "");
  return `
    <details class="search-item">
      <summary class="search-summary">
        <div class="search-sum-main">
          <span class="type-pill" data-qtype="${escapeHtml(item.type)}">${TYPE_LABELS[item.type] || "其他"}</span>
          <span class="bank-pill">${escapeHtml(item.bankName || "")}</span>
          ${item.chapter ? `<span class="tag-pill">${escapeHtml(item.chapter)}</span>` : ""}
          <span class="search-q-title">${highlightText(stripInlineImages(item.title), q)}</span>
        </div>
        <div class="search-sum-right">
          ${previewText ? `<span class="search-ans-preview" title="${escapeHtml(ansText)}">${escapeHtml(previewText)}</span>` : ""}
          <button type="button" class="btn ghost tiny js-copy-ans" data-idx="${idx}" title="复制答案">${iconSvg("copy", 13)}</button>
          <span class="search-chevron">${iconSvg("chevronRight", 14)}</span>
        </div>
      </summary>
      <div class="search-detail-body">
        ${hasInlineImg ? `<div class="md-content" style="margin-bottom:6px;">${renderRichMarkdown(item.title)}</div>` : ""}
        ${(item.images || []).length ? `<div class="row-gap">${item.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" style="max-width:220px;max-height:140px;">`).join("")}</div>` : ""}
        ${optsHtml ? `<div style="display:flex;flex-direction:column;gap:6px;">${optsHtml}</div>` : ""}
        <div>
          <strong style="color:var(--ok);">正确答案：</strong>
          ${isRich ? `<div class="md-content" style="margin-top:4px;">${renderRichMarkdown(ansList.join("\n\n"))}</div>` : highlightText(ansText || "暂无", q)}
        </div>
        ${(item.answerImages || []).length ? `<div class="row-gap">${item.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" style="max-width:260px;max-height:180px;">`).join("")}</div>` : ""}
        ${item.analysis ? `<div><strong>解析：</strong><div class="md-content" style="margin-top:4px;">${renderRichMarkdown(item.analysis)}</div></div>` : ""}
        <div class="row-gap" style="justify-content:space-between;padding-top:8px;border-top:1px dashed var(--line);flex-wrap:wrap;">
          <div class="row-gap">
            ${isLoggedIn ? `<button type="button" class="btn primary tiny js-search-practice" data-idx="${idx}">去刷此题</button>` : ""}
            ${isLoggedIn ? `<button type="button" class="btn ghost tiny js-search-fav" data-idx="${idx}">加入收藏</button>` : ""}
            ${isLoggedIn ? `<button type="button" class="btn soft-active tiny js-search-ai" data-idx="${idx}">问 AI</button>` : ""}
          </div>
          ${isAdmin ? `<div class="row-gap"><button type="button" class="btn ghost tiny js-search-edit" data-idx="${idx}">编辑试题</button><button type="button" class="btn ghost-danger tiny js-search-del" data-idx="${idx}">删除试题</button></div>` : ""}
        </div>
      </div>
    </details>
  `;
};

const renderEmptySearchHtml = (q) => `
  <div class="empty-state">
    <div class="empty-state-icon">${iconSvg("search", 22)}</div>
    <strong style="font-size:0.9375rem;">${q ? "未在题库中匹配到相关题目" : "当前筛选条件下暂无题目"}</strong>
    <p class="muted-text" style="margin:0;">${q ? "可以缩短关键词重试，或直接交给 AI 解答该题目。" : "可切换题库、题型或输入关键词开始搜索。"}</p>
    ${q ? `<button type="button" id="search-empty-ai" class="btn soft-active tiny" style="margin-top:4px;">${iconSvg("sparkles", 14)}<span>交给 AI 解答</span></button>` : ""}
  </div>
`;

const buildSearchViewShell = (banks, activeBankId) => {
  const headHtml = `
    <div class="row-gap" style="justify-content:space-between;width:100%;">
      <h2 class="qs-pane-title">${iconSvg("search", 16)}<span>搜题中心</span></h2>
      <span class="muted-text" style="font-size:0.7813rem;">跨库检索题干、选项、章节与解析，结果一键直达刷题与 AI</span>
    </div>
    <div class="row-gap" style="width:100%;">
      <select id="search-bank" style="height:var(--qs-h-md);padding:0 10px;">${buildBankOptionsHtml(banks, activeBankId, { includeAllLabel: "全部题库" })}</select>
      <select id="search-type" style="height:var(--qs-h-md);padding:0 10px;">
        <option value="">全部题型</option>
        ${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}
      </select>
      <input id="search-input" type="search" placeholder="输入题目关键词、章节名，或粘贴整道题..." style="flex:1;min-width:220px;height:var(--qs-h-md);padding:0 11px;">
      <button id="search-paste-btn" type="button" class="qs-btn qs-btn--secondary" title="读取剪贴板并立即搜索">粘贴即搜</button>
      <button id="search-submit-btn" type="button" class="qs-btn qs-btn--primary">${iconSvg("search", 14)}<span>搜索</span></button>
      <button id="search-ai-btn" type="button" class="qs-btn qs-btn--soft">${iconSvg("sparkles", 14)}<span>AI 搜题</span></button>
    </div>
    <div id="search-history-row" class="row-gap" style="gap:4px;"></div>
  `;
  const footHtml = `
    <span id="search-meta" class="muted-text" style="font-size:0.7813rem;"></span>
    <div class="row-gap" style="gap:6px;">
      <div id="search-pager" class="row-gap" style="gap:6px;"></div>
      <button id="search-toggle-all" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>全部展开</button>
    </div>
  `;
  return `
    ${renderPaneHtml({
      headClass: "qs-pane-head--stack",
      headHtml,
      bodyHtml: '<div id="search-egg-box" hidden></div><div id="search-ai-box" class="search-ai-card" hidden></div><div id="search-results"></div>',
      footHtml
    })}
    <div id="search-edit-modal" class="modal-backdrop" hidden></div>
  `;
};

export const renderSearchView = (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("search");
  const { banks, activeBankId, isLoggedIn, isAdmin, onRequireUserLogin, onRefreshBanks, onSelectBank, onNavigate } = ctx;
  container.innerHTML = buildSearchViewShell(banks, activeBankId);
  const editModal = container.querySelector("#search-edit-modal");

  const inputEl = container.querySelector("#search-input");
  const bankEl = container.querySelector("#search-bank");
  const typeEl = container.querySelector("#search-type");
  const metaEl = container.querySelector("#search-meta");
  const pagerEl = container.querySelector("#search-pager");
  const histEl = container.querySelector("#search-history-row");
  const toggleAllBtn = container.querySelector("#search-toggle-all");
  const eggBox = container.querySelector("#search-egg-box");
  const aiBox = container.querySelector("#search-ai-box");
  const listEl = container.querySelector("#search-results");

  let currentItems = [];
  let page = 1;
  const pageSize = 40;
  let debounceTimer = null;
  let searchSeq = 0;

  const renderHistory = () => {
    const hist = loadSearchHistory();
    if (!hist.length) { histEl.innerHTML = ""; return; }
    histEl.innerHTML = `<span class="muted-text" style="font-size:0.75rem;">最近搜索：</span>${hist.map((h) => `<button type="button" class="btn ghost tiny js-search-hist" data-kw="${escapeHtml(h)}">${escapeHtml(h.slice(0, 18))}</button>`).join("")}`;
  };

  const syncToggleLabel = () => {
    const items = [...listEl.querySelectorAll(".search-item")];
    toggleAllBtn.textContent = items.length > 0 && items.every((d) => d.open) ? "全部收起" : "全部展开";
  };

  const runSearch = async (resetPage = false) => {
    if (resetPage) page = 1;
    const seq = ++searchSeq;
    const q = inputEl.value.trim();
    renderSearchEasterCard(eggBox, q);
    if (q) { pushSearchHistory(q); renderHistory(); }
    const params = new URLSearchParams({ q, bankId: bankEl.value, type: typeEl.value, page: String(page), pageSize: String(pageSize) });
    try {
      const data = await apiRequest(`/api/search?${params.toString()}`);
      if (signal.aborted || seq !== searchSeq) return;
      currentItems = data.items || [];
      const total = Number(data.total || currentItems.length);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      metaEl.textContent = `共找到 ${total} 条匹配试题（第 ${page} / ${totalPages} 页）`;
      pagerEl.innerHTML = totalPages > 1 ? `
        <button type="button" class="btn ghost tiny" id="sp-prev" ${page <= 1 ? "disabled" : ""}>上一页</button>
        <button type="button" class="btn ghost tiny" id="sp-next" ${page >= totalPages ? "disabled" : ""}>下一页</button>
      ` : "";
      pagerEl.querySelector("#sp-prev")?.addEventListener("click", () => { if (page > 1) { page -= 1; runSearch(false); } });
      pagerEl.querySelector("#sp-next")?.addEventListener("click", () => { if (page < totalPages) { page += 1; runSearch(false); } });
      toggleAllBtn.hidden = currentItems.length === 0;
      if (!currentItems.length) { listEl.innerHTML = renderEmptySearchHtml(q); return; }
      listEl.innerHTML = `<div class="search-list">${currentItems.map((it, idx) => renderSearchItemHtml(it, q, idx, Boolean(isAdmin), Boolean(isLoggedIn))).join("")}</div>`;
      syncToggleLabel();
    } catch (err) {
      if (!signal.aborted && seq === searchSeq) showToast(err.message, "bad");
    }
  };

  const scheduleSearch = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => runSearch(true), 220);
  };

  const runAiSolve = async () => {
    if (!isLoggedIn) { showToast("请先登录账号后再使用 AI 搜题", "bad"); return onRequireUserLogin(); }
    const q = inputEl.value.trim();
    if (!q) return showToast("请先输入题目", "bad");
    aiBox.hidden = false;
    aiBox.innerHTML = `<div class="ai-thinking"><span class="ai-spinner" aria-hidden="true"></span><span>AI 正在分析并生成解答</span><span class="ai-dots" aria-hidden="true"><i></i><i></i><i></i></span></div>`;
    try {
      const res = await aiRequest("/api/ai/solve", { query: q });
      if (signal.aborted) return;
      const answerText = String(res.answer || "");
      aiBox.innerHTML = `
        <div class="row-gap" style="justify-content:space-between;padding-bottom:8px;border-bottom:1px solid var(--line);">
          <div class="row-gap" style="gap:6px;color:var(--accent-fg);">${iconSvg("sparkles", 15)}<strong>AI 解答</strong></div>
          <div class="row-gap">
            <button type="button" id="search-ai-copy" class="btn ghost tiny">${iconSvg("copy", 13)}<span>复制解答</span></button>
            <button type="button" id="search-ai-hide" class="btn ghost tiny">收起</button>
          </div>
        </div>
        <div class="ai-msg-bubble">${renderRichMarkdown(answerText)}</div>
      `;
      aiBox.querySelector("#search-ai-copy")?.addEventListener("click", () => navigator.clipboard?.writeText(answerText).then(() => showToast("已复制解答", "ok")).catch(() => {}));
      aiBox.querySelector("#search-ai-hide")?.addEventListener("click", () => { aiBox.hidden = true; });
    } catch (err) {
      if (signal.aborted) return;
      aiBox.innerHTML = `<span style="color:var(--bad);">${escapeHtml(err.message)}</span>`;
    }
  };

  bankEl.addEventListener("change", () => runSearch(true));
  typeEl.addEventListener("change", () => runSearch(true));
  inputEl.addEventListener("input", scheduleSearch);
  inputEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { if (debounceTimer) clearTimeout(debounceTimer); runSearch(true); } });
  container.querySelector("#search-submit-btn").addEventListener("click", () => { if (debounceTimer) clearTimeout(debounceTimer); runSearch(true); });
  container.querySelector("#search-ai-btn").addEventListener("click", runAiSolve);
  histEl.addEventListener("click", (e) => {
    const b = e.target.closest(".js-search-hist");
    if (b) { inputEl.value = b.dataset.kw; runSearch(true); }
  });
  toggleAllBtn.addEventListener("click", () => {
    const items = [...listEl.querySelectorAll(".search-item")];
    const shouldOpen = !items.every((d) => d.open);
    items.forEach((d) => { d.open = shouldOpen; });
    syncToggleLabel();
  });
  container.querySelector("#search-paste-btn").addEventListener("click", async () => {
    try { inputEl.value = (await navigator.clipboard.readText()).trim(); runSearch(true); }
    catch { inputEl.value = ""; inputEl.focus(); showToast("浏览器未授权读取剪贴板，请直接 Ctrl/Cmd+V 粘贴"); }
  });
  listEl.addEventListener("click", async (e) => {
    const copyBtn = e.target.closest(".js-copy-ans");
    if (copyBtn) {
      e.preventDefault(); e.stopPropagation();
      const item = currentItems[Number(copyBtn.dataset.idx)];
      const ans = (item?.answers || []).join(" / ");
      if (!ans) return showToast("该题暂无答案", "bad");
      return navigator.clipboard?.writeText(ans).then(() => showToast("已复制答案", "ok")).catch(() => {});
    }
    const pracBtn = e.target.closest(".js-search-practice");
    if (pracBtn) {
      const item = currentItems[Number(pracBtn.dataset.idx)];
      if (item) { onSelectBank?.(item.bankId); onNavigate?.("practice", { bankId: item.bankId, targetQid: item.id }); }
      return;
    }
    const favBtn = e.target.closest(".js-search-fav");
    if (favBtn) {
      const item = currentItems[Number(favBtn.dataset.idx)];
      if (item) {
        const st = getBankPracticeState(item.bankId);
        st.favoriteIds = [...new Set([...(st.favoriteIds || []), item.id])];
        saveBankPracticeState(item.bankId, st);
        showToast("已加入收藏夹", "ok");
      }
      return;
    }
    const aiBtn = e.target.closest(".js-search-ai");
    if (aiBtn) {
      const item = currentItems[Number(aiBtn.dataset.idx)];
      if (item) openQuestionAiDrawer(item);
      return;
    }
    const editBtn = e.target.closest(".js-search-edit");
    if (editBtn) {
      const item = currentItems[Number(editBtn.dataset.idx)];
      if (item && editModal) openQuestionEditorModal(editModal, { bankId: item.bankId, item, onSaved: async () => { await onRefreshBanks?.(); await runSearch(false); } });
      return;
    }
    const delBtn = e.target.closest(".js-search-del");
    if (delBtn) {
      const item = currentItems[Number(delBtn.dataset.idx)];
      if (!item) return;
      if (!(await openConfirmDialog({ title: "删除试题", message: `确定从「${item.bankName || "题库"}」中永久删除该试题吗？`, confirmText: "确认删除", danger: true }))) return;
      try {
        await apiRequest(`/api/banks/${encodeURIComponent(item.bankId)}/questions/${encodeURIComponent(item.id)}`, { method: "DELETE" });
        showToast("已删除试题", "ok");
        await onRefreshBanks?.();
        await runSearch(false);
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest("#search-empty-ai")) runAiSolve();
  });
  listEl.addEventListener("toggle", syncToggleLabel, true);
  const tracker = startStudyTracker({ container, isAlive: () => !signal.aborted && (!location.hash.startsWith("#") || location.hash.startsWith("#search")), getMode: () => "search", getBankId: () => bankEl.value || "" });
  onCleanup(() => { if (debounceTimer) clearTimeout(debounceTimer); tracker.stop(); });

  renderHistory();
  runSearch(true);
};
