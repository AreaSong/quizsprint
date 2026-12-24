import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import { aiRequest, apiRequest, buildBankOptionsHtml, escapeHtml, getBankPracticeState, getJoinedBankIds, saveBankPracticeState, showToast, TYPE_LABELS } from "../../api.js";
import { buildHashForRoute } from "../../core/router-helper.js";
import { mountViewScope } from "../../core/view-host.js";
import { renderIconBtnHtml } from "../../ui/controls.js";
import { bindFloatingDismiss } from "../../ui/floating.js";
import { renderSearchEasterCard } from "../../features/easter/easter-eggs.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { startStudyTracker } from "../../features/shell/study-tracker.js";
import { notifyPopoverOpen, renderPaneHtml } from "../../ui/surfaces.js";
import { cleanPastedQuestionQuery, clearSearchHistory, extractCoreQuestionQuery, extractQuestionCode, formatFullQuestionCopyText, loadPageSize, loadSearchHistory, PAGE_SIZE_OPTIONS, pushSearchHistory, removeSearchHistory, renderEmptySearchHtml, renderPagerHtml, renderSearchDetailPaneHtml, renderSearchRowHtml, savePageSize } from "./search-helpers.js";

const buildSearchViewShell = (banks, subjects, initialPageSize) => {
  const enrolledSubIds = new Set((subjects || []).filter((s) => s.enrolled && !s.isFallback).map((s) => s.id));
  const joinedSet = new Set(getJoinedBankIds());
  const pinnedIds = new Set((banks || []).filter((b) => joinedSet.has(b.id) || (b.subjectId && enrolledSubIds.has(b.subjectId))).map((b) => b.id));
  const headHtml = `
    <div class="search-bar-main">
      <div class="search-filter-selects">
        <select id="search-bank" data-searchable="1" aria-label="按题库筛选">${buildBankOptionsHtml(banks, "", { includeAllLabel: "全部题库", pinnedIds })}</select>
        <select id="search-type" aria-label="按题型筛选">
          <option value="">全部题型</option>
          ${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}
        </select>
      </div>
      <div class="search-input-wrap">
        <span class="search-input-ico" aria-hidden="true">${iconSvg("search", 15)}</span>
        <input id="search-input" type="search" placeholder="搜题干、选项、解析，或粘贴整道题..." autocomplete="off">
        <kbd id="search-slash-kbd" class="search-kbd-hint" title="按 / 快速聚焦">/</kbd>
        ${renderIconBtnHtml({ id: "search-clear-btn", symbol: "×", title: "清空搜索词 (Esc)", attrs: { hidden: true } })}
        ${renderIconBtnHtml({ id: "search-paste-btn", icon: "clipboard", iconSize: 13, title: "粘贴剪贴板并提纯搜题" })}
        <div id="search-hist-pop" class="search-hist-pop" hidden></div>
      </div>
      <div class="search-bar-btns">
        <button id="search-submit-btn" type="button" class="qs-btn qs-btn--primary">${iconSvg("search", 14)}<span>搜索</span></button>
        <button id="search-ai-btn" type="button" class="qs-btn qs-btn--soft">${iconSvg("sparkles", 14)}<span>AI 搜题</span></button>
      </div>
    </div>
  `;
  const footHtml = `
    <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
      <span id="search-meta" class="muted-text" style="font-size:0.7813rem;font-variant-numeric:tabular-nums;"></span>
      <button id="search-reset-filters" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>重置筛选</button>
      <label class="search-psize-wrap">
        <span class="muted-text" style="font-size:0.75rem;">每页</span>
        <select id="search-page-size" aria-label="每页显示条数">
          ${PAGE_SIZE_OPTIONS.map((n) => `<option value="${n}" ${n === initialPageSize ? "selected" : ""}>${n} 条</option>`).join("")}
        </select>
      </label>
    </div>
    <div id="search-pager" class="row-gap" style="gap:4px;"></div>
  `;
  return `
    <div class="search-workbench">
      <div class="search-topbar">${headHtml}</div>
      <div id="search-egg-box" hidden></div>
      <div id="search-smart-tip" class="search-smart-tip" hidden></div>
      <div id="search-ai-box" class="search-ai-card" hidden></div>
      <div class="search-split-grid">
        ${renderPaneHtml({
          className: "search-list-pane",
          bodyHtml: '<div id="search-results" role="listbox" aria-label="搜题结果列表"></div>',
          footHtml
        })}
        <section id="search-detail-pane" class="qs-pane search-detail-pane" aria-label="试题详情预览"></section>
      </div>
    </div>
  `;
};

export const renderSearchView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("search");
  const { banks, subjects = [], isLoggedIn, routeParams, onRequireUserLogin, onSelectBank, onNavigate } = ctx;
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
  container.innerHTML = buildSearchViewShell(banks, subjects, pageSize);

  const inputEl = container.querySelector("#search-input");
  if (inputEl && initialQuery) inputEl.value = initialQuery;
  const clearBtn = container.querySelector("#search-clear-btn");
  const slashKbd = container.querySelector("#search-slash-kbd");
  const bankEl = container.querySelector("#search-bank");
  const typeEl = container.querySelector("#search-type");
  const pageSizeEl = container.querySelector("#search-page-size");
  const paneBodyEl = container.querySelector(".search-list-pane .qs-pane-body");
  const metaEl = container.querySelector("#search-meta");
  const resetFiltersBtn = container.querySelector("#search-reset-filters");
  const pagerEl = container.querySelector("#search-pager");
  const histPopEl = container.querySelector("#search-hist-pop");
  const inputWrapEl = container.querySelector(".search-input-wrap");
  const eggBox = container.querySelector("#search-egg-box");
  const smartTip = container.querySelector("#search-smart-tip");
  const aiBox = container.querySelector("#search-ai-box");
  const listEl = container.querySelector("#search-results");
  const detailPaneEl = container.querySelector("#search-detail-pane");
  const wbEl = container.querySelector(".search-workbench");

  let currentItems = [];
  let currentUsedQ = "";
  let selectedIdx = -1;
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

  const selectItem = (idx, { scrollIntoView = false } = {}) => {
    if (!currentItems.length) {
      selectedIdx = -1;
      if (detailPaneEl) detailPaneEl.innerHTML = renderSearchDetailPaneHtml(null, "", -1, { isLoggedIn: Boolean(isLoggedIn) });
      return;
    }
    const nextIdx = Math.max(0, Math.min(currentItems.length - 1, Number(idx) || 0));
    selectedIdx = nextIdx;
    listEl.querySelectorAll(".search-row-card").forEach((el, i) => {
      const on = i === nextIdx;
      el.classList.toggle("is-active", on);
      el.setAttribute("aria-selected", on ? "true" : "false");
      if (on && scrollIntoView) el.scrollIntoView({ block: "nearest" });
    });
    if (detailPaneEl) detailPaneEl.innerHTML = renderSearchDetailPaneHtml(currentItems[nextIdx], currentUsedQ, nextIdx, { isLoggedIn: Boolean(isLoggedIn) });
  };

  const fetchSearch = (qVal) => {
    const params = new URLSearchParams({ q: qVal, bankId: bankEl.value, type: typeEl.value, page: String(page), pageSize: String(pageSize) });
    return apiRequest(`/api/search?${params.toString()}`, { signal });
  };

  const runSearch = async ({ resetPage = false, recordHistory = false, prefetched = null } = {}) => {
    if (resetPage) page = 1;
    const seq = ++searchSeq;
    const rawQ = inputEl.value.trim();
    if (resetFiltersBtn) resetFiltersBtn.hidden = !bankEl.value && !typeEl.value;
    if (typeof history?.replaceState === "function" && location.hash.startsWith("#search")) {
      history.replaceState(null, "", buildHashForRoute("search", { query: rawQ }));
    }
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
      currentUsedQ = usedQ;
      const total = Number(data.total || currentItems.length);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      metaEl.textContent = `共 ${total} 题 · 第 ${page}/${totalPages} 页`;
      pagerEl.innerHTML = renderPagerHtml(page, totalPages);
      const goPage = (p) => { page = Math.max(1, Math.min(totalPages, p)); if (paneBodyEl) paneBodyEl.scrollTop = 0; runSearch(); };
      pagerEl.querySelector("#sp-prev")?.addEventListener("click", () => { if (page > 1) goPage(page - 1); }, { signal });
      pagerEl.querySelector("#sp-next")?.addEventListener("click", () => { if (page < totalPages) goPage(page + 1); }, { signal });
      pagerEl.querySelectorAll(".js-sp-goto").forEach((b) => b.addEventListener("click", () => {
        const target = Number(b.dataset.page);
        if (target && target !== page) goPage(target);
      }, { signal }));
      if (!currentItems.length) {
        listEl.innerHTML = renderEmptySearchHtml(rawQ);
        selectItem(-1);
        return;
      }
      const hideBankTag = Boolean(bankEl.value);
      listEl.innerHTML = `<div class="search-list">${currentItems.map((it, idx) => renderSearchRowHtml(it, usedQ, idx, { active: idx === 0, hideBankTag })).join("")}</div>`;
      selectItem(0);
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
    savePageSize(pageSize);
    if (paneBodyEl) paneBodyEl.scrollTop = 0;
    runSearch({ resetPage: true });
  }, { signal });
  resetFiltersBtn?.addEventListener("click", () => {
    bankEl.value = "";
    typeEl.value = "";
    if (paneBodyEl) paneBodyEl.scrollTop = 0;
    runSearch({ resetPage: true });
  }, { signal });
  const applyPastedQuery = (raw) => {
    const qCode = extractQuestionCode(raw);
    if (qCode) {
      bankEl.value = "";
      typeEl.value = "";
      inputEl.value = qCode;
      hideHistPop();
      showToast(`已识别专属题号 ${qCode}，精准定位原题`, "ok");
      runSearch({ resetPage: true, recordHistory: true });
      return true;
    }
    const cleaned = cleanPastedQuestionQuery(raw);
    if (!cleaned) return false;
    inputEl.value = cleaned;
    hideHistPop();
    if (cleaned !== raw.trim()) showToast("已自动提纯题干并搜题", "ok");
    runSearch({ resetPage: true, recordHistory: true });
    return true;
  };
  inputEl.addEventListener("paste", (e) => {
    const raw = e.clipboardData?.getData("text/plain") || "";
    const qCode = extractQuestionCode(raw);
    if (!qCode && !/[\r\n]/.test(raw) && !/(?:参考答案|解析)\s*[:：]/.test(raw)) return;
    e.preventDefault();
    applyPastedQuery(raw);
  }, { signal });
  inputEl.addEventListener("input", () => { if (inputEl.value.trim()) hideHistPop(); else maybeOpenHistPop(); scheduleSearch(); }, { signal });
  inputEl.addEventListener("click", maybeOpenHistPop, { signal });
  inputEl.addEventListener("keydown", (e) => {
    const rows = histPopEl.hidden ? [] : [...histPopEl.querySelectorAll(".js-search-hist")];
    if (e.key === "ArrowDown") {
      if (!inputEl.value.trim()) {
        e.preventDefault();
        if (histPopEl.hidden) { maybeOpenHistPop(); return; }
        if (rows.length) { histActiveIdx = (histActiveIdx + 1) % rows.length; syncHistActive(); }
        return;
      }
      if (histPopEl.hidden && currentItems.length) { e.preventDefault(); selectItem(selectedIdx + 1, { scrollIntoView: true }); return; }
    }
    if (e.key === "ArrowUp") {
      if (!histPopEl.hidden && rows.length) {
        e.preventDefault();
        histActiveIdx = histActiveIdx <= 0 ? rows.length - 1 : histActiveIdx - 1;
        syncHistActive();
        return;
      }
      if (histPopEl.hidden && currentItems.length) { e.preventDefault(); selectItem(selectedIdx - 1, { scrollIntoView: true }); return; }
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
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
    if (document.querySelector(".modal-backdrop:not([hidden]):not(.modal-closing)")) return;
    if (e.key === "/") {
      e.preventDefault();
      inputEl.focus();
      inputEl.select();
    } else if (e.key === "ArrowDown" && currentItems.length) {
      e.preventDefault();
      selectItem(selectedIdx + 1, { scrollIntoView: true });
    } else if (e.key === "ArrowUp" && currentItems.length) {
      e.preventDefault();
      selectItem(selectedIdx - 1, { scrollIntoView: true });
    }
  }, { signal });

  wbEl?.addEventListener("click", async (e) => {
    const filterBankBtn = e.target.closest(".js-filter-bank");
    if (filterBankBtn) {
      e.preventDefault(); e.stopPropagation();
      const bid = filterBankBtn.dataset.bankId || "";
      if (bid && bankEl.value !== bid) { bankEl.value = bid; runSearch({ resetPage: true }); }
      return;
    }
    const copyCodeBtn = e.target.closest(".js-copy-qcode");
    if (copyCodeBtn) {
      e.preventDefault(); e.stopPropagation();
      const code = copyCodeBtn.dataset.qcode || "";
      if (code) navigator.clipboard?.writeText(code).then(() => showToast(`已复制题号 ${code}`, "ok")).catch(() => {});
      return;
    }
    const rowCard = e.target.closest(".search-row-card[data-select-idx]");
    if (rowCard) {
      selectItem(Number(rowCard.dataset.selectIdx));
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
      if (sp) sp.textContent = has ? "收藏" : "已收藏";
      showToast(has ? "已取消收藏" : "已加入收藏夹", "ok");
      return;
    }
    const aiBtn = e.target.closest(".js-search-ai");
    if (aiBtn) {
      const item = currentItems[Number(aiBtn.dataset.idx)];
      if (item) openQuestionAiDrawer(item);
      return;
    }
    if (e.target.closest("#search-empty-ai")) runAiSolve();
  }, { signal });

  container.querySelector("#search-paste-btn").addEventListener("click", async () => {
    try {
      const txt = (await navigator.clipboard.readText()).trim();
      if (!txt) return showToast("剪贴板为空");
      if (!applyPastedQuery(txt)) { inputEl.value = txt; hideHistPop(); runSearch({ resetPage: true, recordHistory: true }); }
    } catch {
      inputEl.value = ""; inputEl.focus();
      showToast("浏览器未授权读取剪贴板，请直接 Ctrl/Cmd+V 粘贴");
    }
  }, { signal });
  const tracker = startStudyTracker({ container, isAlive: () => !signal.aborted && (!location.hash.startsWith("#") || location.hash.startsWith("#search")), getMode: () => "search", getBankId: () => bankEl.value || "" });
  onCleanup(() => { if (debounceTimer) clearTimeout(debounceTimer); tracker.stop(); });

  renderHistory();
  syncInputDecor();
  if (initialData) await runSearch({ resetPage: true, prefetched: initialData });
  else if (initialErr) showToast(initialErr.message || "加载试题列表失败", "bad");
  else await runSearch({ resetPage: true });
  if (window.innerWidth > 768) inputEl.focus();
};
