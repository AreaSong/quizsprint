import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import { aiRequest, apiRequest, buildBankOptionsHtml, escapeHtml, getBankPracticeState, saveBankPracticeState, showToast, TYPE_LABELS } from "../../api.js";
import { storageGet, storageGetJson, storageSet, storageSetJson } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { renderIconBtnHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { bindFloatingDismiss } from "../../ui/floating.js";
import { renderSearchEasterCard } from "../../features/easter/easter-eggs.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { startStudyTracker } from "../../features/shell/study-tracker.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { notifyPopoverOpen, renderPaneHtml } from "../../ui/surfaces.js";
import { openQuestionEditorModal } from "./question-editor-modal.js";
import { extractCoreQuestionQuery, formatFullQuestionCopyText, renderPagerHtml, renderSearchItemHtml } from "./search-helpers.js";

const HISTORY_KEY = "qs_search_history_v1";
const PAGE_SIZE_KEY = "qs_search_page_size_v1";
const PAGE_SIZE_OPTIONS = [20, 40, 80, 100, 200];
const loadPageSize = () => {
  const n = Number(storageGet(PAGE_SIZE_KEY) || 40);
  return PAGE_SIZE_OPTIONS.includes(n) ? n : 40;
};
const loadSearchHistory = () => {
  const a = storageGetJson(HISTORY_KEY, []);
  return Array.isArray(a) ? a.slice(0, 8) : [];
};
const pushSearchHistory = (kw) => {
  const clean = String(kw || "").trim().slice(0, 80);
  if (!clean) return;
  storageSetJson(HISTORY_KEY, [clean, ...loadSearchHistory().filter((x) => x !== clean)].slice(0, 8));
};
const removeSearchHistory = (kw) => { storageSetJson(HISTORY_KEY, loadSearchHistory().filter((x) => x !== kw)); };
const clearSearchHistory = () => { storageSetJson(HISTORY_KEY, []); };

const renderEmptySearchHtml = (q) => renderEmptyStateHtml({
  icon: "search",
  title: q ? "未在题库中匹配到相关题目" : "当前筛选条件下暂无题目",
  desc: q ? "可尝试用空格拆成 2～3 个核心词（如「进程 死锁」），或直接交给 AI 解答。" : "可切换题库、题型或输入关键词开始跨库搜题。",
  actionHtml: q ? `<button type="button" id="search-empty-ai" class="qs-btn qs-btn--soft qs-btn--sm">${iconSvg("sparkles", 14)}<span>交给 AI 解答</span></button>` : ""
});

const buildSearchViewShell = (banks, initialPageSize) => {
  const headHtml = `
    <div class="search-bar-main">
      <div class="search-filter-selects">
        <select id="search-bank" aria-label="按题库筛选">${buildBankOptionsHtml(banks, "", { includeAllLabel: "全部题库" })}</select>
        <select id="search-type" aria-label="按题型筛选">
          <option value="">全部题型</option>
          ${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}
        </select>
      </div>
      <div class="search-input-wrap">
        <span class="search-input-ico" aria-hidden="true">${iconSvg("search", 15)}</span>
        <input id="search-input" type="search" placeholder="搜题干、选项、解析（空格多词组合），或粘贴整道题..." autocomplete="off">
        <kbd id="search-slash-kbd" class="search-kbd-hint" title="按 / 快速聚焦">/</kbd>
        ${renderIconBtnHtml({ id: "search-clear-btn", symbol: "×", title: "清空搜索词 (Esc)", attrs: { hidden: true } })}
        <div id="search-hist-pop" class="search-hist-pop" hidden></div>
      </div>
      <div class="search-bar-btns">
        <button id="search-paste-btn" type="button" class="qs-btn qs-btn--secondary qs-btn--sm" title="读取剪贴板并自动提纯题干搜索">${iconSvg("copy", 13)}<span>粘贴即搜</span></button>
        <button id="search-submit-btn" type="button" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("search", 13)}<span>搜索</span></button>
        <button id="search-ai-btn" type="button" class="qs-btn qs-btn--soft qs-btn--sm">${iconSvg("sparkles", 13)}<span>AI 搜题</span></button>
      </div>
    </div>
  `;
  const footHtml = `
    <div class="row-gap" style="gap:10px;flex-wrap:wrap;">
      <span id="search-meta" class="muted-text" style="font-size:0.7813rem;"></span>
      <label class="search-psize-wrap">
        <span class="muted-text" style="font-size:0.75rem;">每页</span>
        <select id="search-page-size" aria-label="每页显示条数">
          ${PAGE_SIZE_OPTIONS.map((n) => `<option value="${n}" ${n === initialPageSize ? "selected" : ""}>${n} 条</option>`).join("")}
        </select>
      </label>
    </div>
    <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
      <div id="search-pager" class="row-gap" style="gap:4px;"></div>
      <button id="search-toggle-all" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>全部展开</button>
    </div>
  `;
  return `
    ${renderPaneHtml({
      className: "search-main-pane",
      headClass: "qs-pane-head--stack",
      headHtml,
      bodyHtml: '<div id="search-egg-box" hidden></div><div id="search-smart-tip" class="search-smart-tip" hidden></div><div id="search-ai-box" class="search-ai-card" hidden></div><div id="search-results"></div>',
      footHtml
    })}
    <div id="search-edit-modal" class="modal-backdrop" hidden></div>
  `;
};

export const renderSearchView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("search");
  const { banks, isLoggedIn, isAdmin, routeParams, onRequireUserLogin, onRefreshBanks, onSelectBank, onNavigate } = ctx;
  const initialQuery = String(routeParams?.query || "").trim();
  let pageSize = loadPageSize();
  // 首屏先等待首轮搜题接口返回再挂载真实壳层，避免同步清空 app.js 路由专属骨架屏
  let initialData = null;
  let initialErr = null;
  try {
    const initParams = new URLSearchParams({ q: initialQuery, bankId: "", type: "", page: "1", pageSize: String(pageSize) });
    initialData = await apiRequest(`/api/search?${initParams.toString()}`, { signal });
  } catch (err) {
    if (signal.aborted) return;
    initialErr = err;
  }
  if (signal.aborted) return;
  container.innerHTML = buildSearchViewShell(banks, pageSize);

  const editModal = container.querySelector("#search-edit-modal");
  const inputEl = container.querySelector("#search-input");
  if (inputEl && initialQuery) inputEl.value = initialQuery;
  const clearBtn = container.querySelector("#search-clear-btn");
  const slashKbd = container.querySelector("#search-slash-kbd");
  const bankEl = container.querySelector("#search-bank");
  const typeEl = container.querySelector("#search-type");
  const pageSizeEl = container.querySelector("#search-page-size");
  const paneBodyEl = container.querySelector(".qs-pane-body");
  const metaEl = container.querySelector("#search-meta");
  const pagerEl = container.querySelector("#search-pager");
  const histPopEl = container.querySelector("#search-hist-pop");
  const inputWrapEl = container.querySelector(".search-input-wrap");
  const toggleAllBtn = container.querySelector("#search-toggle-all");
  const eggBox = container.querySelector("#search-egg-box");
  const smartTip = container.querySelector("#search-smart-tip");
  const aiBox = container.querySelector("#search-ai-box");
  const listEl = container.querySelector("#search-results");

  let currentItems = [];
  let page = 1;
  let debounceTimer = null;
  let searchSeq = 0;
  let histActiveIdx = -1;

  const syncInputDecor = () => {
    const hasVal = Boolean(inputEl.value.trim());
    if (clearBtn) clearBtn.hidden = !hasVal;
    if (slashKbd) slashKbd.hidden = hasVal;
  };

  const hideHistPop = () => { histActiveIdx = -1; animateOutAndHide(histPopEl, { timeoutMs: 120 }); };

  const syncHistActive = () => {
    const rows = [...histPopEl.querySelectorAll(".search-hist-row")];
    rows.forEach((r, idx) => r.classList.toggle("is-active", idx === histActiveIdx));
    if (histActiveIdx >= 0 && rows[histActiveIdx]) rows[histActiveIdx].scrollIntoView({ block: "nearest" });
  };

  const renderHistory = (keepOpen = false) => {
    const hist = loadSearchHistory();
    histActiveIdx = -1;
    if (!hist.length) { histPopEl.innerHTML = ""; hideHistPop(); return; }
    histPopEl.innerHTML = `
      <div class="search-hist-head">
        <span>最近搜索</span>
        <button type="button" id="search-hist-clear" class="qs-btn qs-btn--ghost qs-btn--sm" style="height:24px;padding:0 7px;font-size:0.72rem;">清空全部</button>
      </div>
      <div class="search-hist-list">
        ${hist.map((h) => `
          <div class="search-hist-row">
            <button type="button" class="search-hist-pick js-search-hist" data-kw="${escapeHtml(h)}" title="${escapeHtml(h)}">
              ${iconSvg("clock", 13)}<span>${escapeHtml(h)}</span>
            </button>
            <button type="button" class="search-hist-del js-search-hist-del" data-kw="${escapeHtml(h)}" title="移除该记录" aria-label="移除">×</button>
          </div>
        `).join("")}
      </div>
    `;
    if (keepOpen && !inputEl.value.trim()) {
      notifyPopoverOpen(histPopEl, inputWrapEl);
      showAnimated(histPopEl);
    }
  };

  const maybeOpenHistPop = () => {
    if (inputEl.value.trim()) return hideHistPop();
    renderHistory(true);
  };

  const syncToggleLabel = () => {
    const items = [...listEl.querySelectorAll(".search-item")];
    toggleAllBtn.textContent = items.length > 0 && items.every((d) => d.open) ? "全部收起" : "全部展开";
  };

  const fetchSearch = (qVal) => {
    const params = new URLSearchParams({ q: qVal, bankId: bankEl.value, type: typeEl.value, page: String(page), pageSize: String(pageSize) });
    return apiRequest(`/api/search?${params.toString()}`, { signal });
  };

  const runSearch = async ({ resetPage = false, recordHistory = false, prefetched = null } = {}) => {
    if (resetPage) page = 1;
    const seq = ++searchSeq;
    const rawQ = inputEl.value.trim();
    syncInputDecor();
    renderSearchEasterCard(eggBox, rawQ);
    if (recordHistory && rawQ) { pushSearchHistory(rawQ); renderHistory(); }
    if (smartTip) smartTip.hidden = true;

    try {
      let usedQ = rawQ;
      let data = prefetched || await fetchSearch(usedQ);
      if (signal.aborted || seq !== searchSeq) return;
      let items = data.items || [];

      if (!items.length && rawQ.length >= 16) {
        const core = extractCoreQuestionQuery(rawQ);
        if (core && core !== rawQ) {
          const retry = await fetchSearch(core);
          if (signal.aborted || seq !== searchSeq) return;
          if ((retry.items || []).length) {
            data = retry; items = retry.items || []; usedQ = core;
            if (smartTip) {
              smartTip.hidden = false;
              smartTip.innerHTML = `<span>未直接命中整段原文，已为你自动提纯核心题干「<strong>${escapeHtml(core)}</strong>」匹配到 ${Number(data.total || items.length)} 题</span><button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-apply-core" data-core="${escapeHtml(core)}">填入搜索框</button>`;
            }
          }
        }
      }

      currentItems = items;
      const total = Number(data.total || currentItems.length);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      metaEl.textContent = `共找到 ${total} 条匹配试题（第 ${page} / ${totalPages} 页）`;
      pagerEl.innerHTML = renderPagerHtml(page, totalPages);
      const goPage = (p) => { page = Math.max(1, Math.min(totalPages, p)); if (paneBodyEl) paneBodyEl.scrollTop = 0; runSearch(); };
      pagerEl.querySelector("#sp-prev")?.addEventListener("click", () => { if (page > 1) goPage(page - 1); }, { signal });
      pagerEl.querySelector("#sp-next")?.addEventListener("click", () => { if (page < totalPages) goPage(page + 1); }, { signal });
      pagerEl.querySelectorAll(".js-sp-goto").forEach((b) => b.addEventListener("click", () => {
        const target = Number(b.dataset.page);
        if (target && target !== page) goPage(target);
      }, { signal }));
      toggleAllBtn.hidden = currentItems.length === 0;
      if (!currentItems.length) { listEl.innerHTML = renderEmptySearchHtml(rawQ); return; }
      const autoExpandFirst = Boolean(usedQ) && currentItems.length <= 3;
      const hideBankTag = Boolean(bankEl.value);
      listEl.innerHTML = `<div class="search-list">${currentItems.map((it, idx) => renderSearchItemHtml(it, usedQ, idx, {
        isAdmin: Boolean(isAdmin), isLoggedIn: Boolean(isLoggedIn), autoOpen: autoExpandFirst && idx === 0, hideBankTag
      })).join("")}</div>`;
      syncToggleLabel();
    } catch (err) {
      if (!signal.aborted && seq === searchSeq) showToast(err.message, "bad");
    }
  };

  const scheduleSearch = () => {
    syncInputDecor();
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => runSearch({ resetPage: true }), 220);
  };

  const runAiSolve = async () => {
    if (!isLoggedIn) { showToast("请先登录账号后再使用 AI 搜题", "bad"); return onRequireUserLogin(); }
    const q = inputEl.value.trim();
    if (!q) return showToast("请先输入题目", "bad");
    pushSearchHistory(q);
    renderHistory();
    showAnimated(aiBox);
    aiBox.innerHTML = `<div class="ai-thinking"><span class="ai-spinner" aria-hidden="true"></span><span>AI 正在分析并生成解答</span><span class="ai-dots" aria-hidden="true"><i></i><i></i><i></i></span></div>`;
    try {
      const res = await aiRequest("/api/ai/solve", { query: q });
      if (signal.aborted) return;
      const answerText = String(res.answer || "");
      aiBox.innerHTML = `
        <div class="row-gap" style="justify-content:space-between;padding-bottom:8px;border-bottom:1px solid var(--line);">
          <div class="row-gap" style="gap:6px;color:var(--accent-fg);">${iconSvg("sparkles", 15)}<strong>AI 解答</strong></div>
          <div class="row-gap" style="gap:6px;">
            <button type="button" id="search-ai-retry" class="qs-btn qs-btn--ghost qs-btn--sm">重新解答</button>
            <button type="button" id="search-ai-copy" class="qs-btn qs-btn--ghost qs-btn--sm">${iconSvg("copy", 13)}<span>复制解答</span></button>
            <button type="button" id="search-ai-hide" class="qs-btn qs-btn--ghost qs-btn--sm">收起</button>
          </div>
        </div>
        <div class="ai-msg-bubble">${renderRichMarkdown(answerText)}</div>
      `;
      aiBox.querySelector("#search-ai-retry")?.addEventListener("click", runAiSolve, { signal });
      aiBox.querySelector("#search-ai-copy")?.addEventListener("click", () => navigator.clipboard?.writeText(answerText).then(() => showToast("已复制解答", "ok")).catch(() => {}), { signal });
      aiBox.querySelector("#search-ai-hide")?.addEventListener("click", () => { animateOutAndHide(aiBox, { timeoutMs: 120 }); }, { signal });
    } catch (err) {
      if (signal.aborted) return;
      aiBox.innerHTML = `<span style="color:var(--bad);">${escapeHtml(err.message)}</span>`;
    }
  };

  bankEl.addEventListener("change", () => runSearch({ resetPage: true }), { signal });
  typeEl.addEventListener("change", () => runSearch({ resetPage: true }), { signal });
  pageSizeEl?.addEventListener("change", () => {
    const next = Number(pageSizeEl.value || 40);
    pageSize = PAGE_SIZE_OPTIONS.includes(next) ? next : 40;
    storageSet(PAGE_SIZE_KEY, String(pageSize));
    if (paneBodyEl) paneBodyEl.scrollTop = 0;
    runSearch({ resetPage: true });
  }, { signal });
  inputEl.addEventListener("input", () => { if (inputEl.value.trim()) hideHistPop(); else maybeOpenHistPop(); scheduleSearch(); }, { signal });
  inputEl.addEventListener("click", maybeOpenHistPop, { signal });
  inputEl.addEventListener("keydown", (e) => {
    const rows = histPopEl.hidden ? [] : [...histPopEl.querySelectorAll(".js-search-hist")];
    if (e.key === "ArrowDown" && !inputEl.value.trim()) {
      e.preventDefault();
      if (histPopEl.hidden) { maybeOpenHistPop(); return; }
      if (rows.length) { histActiveIdx = (histActiveIdx + 1) % rows.length; syncHistActive(); }
      return;
    }
    if (e.key === "ArrowUp" && !histPopEl.hidden && rows.length) {
      e.preventDefault();
      histActiveIdx = histActiveIdx <= 0 ? rows.length - 1 : histActiveIdx - 1;
      syncHistActive();
      return;
    }
    if (e.key === "Enter") {
      if (!histPopEl.hidden && histActiveIdx >= 0 && rows[histActiveIdx]) {
        e.preventDefault();
        inputEl.value = rows[histActiveIdx].dataset.kw || "";
        hideHistPop();
        runSearch({ resetPage: true });
        return;
      }
      hideHistPop();
      if (debounceTimer) clearTimeout(debounceTimer);
      runSearch({ resetPage: true, recordHistory: true });
    } else if (e.key === "Escape") {
      if (!histPopEl.hidden) { e.preventDefault(); hideHistPop(); }
      else if (inputEl.value) { e.preventDefault(); inputEl.value = ""; runSearch({ resetPage: true }); }
    }
  }, { signal });
  clearBtn?.addEventListener("click", () => { inputEl.value = ""; inputEl.focus(); maybeOpenHistPop(); runSearch({ resetPage: true }); }, { signal });
  container.querySelector("#search-submit-btn").addEventListener("click", () => { hideHistPop(); if (debounceTimer) clearTimeout(debounceTimer); runSearch({ resetPage: true, recordHistory: true }); }, { signal });
  container.querySelector("#search-ai-btn").addEventListener("click", () => { hideHistPop(); runAiSolve(); }, { signal });
  smartTip?.addEventListener("click", (e) => {
    const b = e.target.closest(".js-apply-core");
    if (b) { inputEl.value = b.dataset.core || ""; runSearch({ resetPage: true, recordHistory: true }); }
  }, { signal });
  histPopEl.addEventListener("mousedown", (e) => e.preventDefault(), { signal });
  histPopEl.addEventListener("click", (e) => {
    if (e.target.closest("#search-hist-clear")) { clearSearchHistory(); renderHistory(false); return; }
    const delB = e.target.closest(".js-search-hist-del");
    if (delB) { removeSearchHistory(delB.dataset.kw); renderHistory(true); return; }
    const b = e.target.closest(".js-search-hist");
    if (b) { inputEl.value = b.dataset.kw; hideHistPop(); runSearch({ resetPage: true }); }
  }, { signal });
  bindFloatingDismiss({
    isOpen: () => Boolean(histPopEl && !histPopEl.hidden && !histPopEl.classList.contains("is-leaving")),
    getPopover: () => histPopEl,
    getAnchor: () => inputWrapEl,
    onClose: hideHistPop,
    escape: false,
    scroll: false,
    resize: false,
    signal
  });
  toggleAllBtn.addEventListener("click", () => {
    const items = [...listEl.querySelectorAll(".search-item")];
    const shouldOpen = !items.every((d) => d.open);
    items.forEach((d) => { d.open = shouldOpen; });
    syncToggleLabel();
  }, { signal });
  container.querySelector("#search-paste-btn").addEventListener("click", async () => {
    try {
      const txt = (await navigator.clipboard.readText()).trim();
      if (!txt) return showToast("剪贴板为空");
      inputEl.value = txt; hideHistPop();
      runSearch({ resetPage: true, recordHistory: true });
    } catch {
      inputEl.value = ""; inputEl.focus();
      showToast("浏览器未授权读取剪贴板，请直接 Ctrl/Cmd+V 粘贴");
    }
  }, { signal });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
    if (document.querySelector(".modal-backdrop:not([hidden]):not(.modal-closing)")) return;
    e.preventDefault();
    inputEl.focus();
    inputEl.select();
  }, { signal });

  listEl.addEventListener("click", async (e) => {
    const filterBankBtn = e.target.closest(".js-filter-bank");
    if (filterBankBtn) {
      e.preventDefault(); e.stopPropagation();
      const bid = filterBankBtn.dataset.bankId || "";
      if (bid && bankEl.value !== bid) { bankEl.value = bid; runSearch({ resetPage: true }); }
      return;
    }
    const copyBtn = e.target.closest(".js-copy-ans");
    if (copyBtn) {
      e.preventDefault(); e.stopPropagation();
      const item = currentItems[Number(copyBtn.dataset.idx)];
      const ans = (item?.answers || []).join(" / ");
      if (!ans) return showToast("该题暂无答案", "bad");
      return navigator.clipboard?.writeText(ans).then(() => showToast("已复制答案", "ok")).catch(() => {});
    }
    const copyFullBtn = e.target.closest(".js-copy-full");
    if (copyFullBtn) {
      const item = currentItems[Number(copyFullBtn.dataset.idx)];
      if (item) navigator.clipboard?.writeText(formatFullQuestionCopyText(item)).then(() => showToast("已复制完整题目与答案", "ok")).catch(() => {});
      return;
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
      if (!item) return;
      const st = getBankPracticeState(item.bankId);
      const has = (st.favoriteIds || []).includes(item.id);
      st.favoriteIds = has ? st.favoriteIds.filter((x) => x !== item.id) : [...new Set([...(st.favoriteIds || []), item.id])];
      saveBankPracticeState(item.bankId, st);
      favBtn.classList.toggle("qs-btn--soft", !has);
      favBtn.classList.toggle("qs-btn--ghost", has);
      const sp = favBtn.querySelector("span");
      if (sp) sp.textContent = has ? "加入收藏" : "已收藏";
      showToast(has ? "已取消收藏" : "已加入收藏夹", "ok");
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
      if (item && editModal) openQuestionEditorModal(editModal, { bankId: item.bankId, item, onSaved: async () => { await onRefreshBanks?.(); await runSearch(); } });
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
        await runSearch();
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest("#search-empty-ai")) runAiSolve();
  }, { signal });

  listEl.addEventListener("toggle", syncToggleLabel, { capture: true, signal });
  const tracker = startStudyTracker({ container, isAlive: () => !signal.aborted && (!location.hash.startsWith("#") || location.hash.startsWith("#search")), getMode: () => "search", getBankId: () => bankEl.value || "" });
  onCleanup(() => { if (debounceTimer) clearTimeout(debounceTimer); tracker.stop(); });

  renderHistory();
  syncInputDecor();
  if (initialData) await runSearch({ resetPage: true, prefetched: initialData });
  else if (initialErr) showToast(initialErr.message || "加载试题列表失败", "bad");
  else await runSearch({ resetPage: true });
  if (window.innerWidth > 768) inputEl.focus();
};
