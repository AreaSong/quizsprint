/**
 * 全站单源头 Spotlight 风格即时联想搜索组件（行内灰字补全 + 悬浮结构化候选 + 全键盘闭环）。
 *
 * 定位与职责：
 * - 自动将普通搜索输入框升级为带搜索图标、柔和清除按钮与行内幽灵补全的 `.qs-sbox`（或复用 `.search-input-wrap`）；
 * - 悬浮候选面板视口定位、软键盘缩放重定位与跨浮层互斥统一复用 `./floating.js`。
 *
 * 使用示例：
 * ```js
 * import { attachSearchSuggest } from "/js/ui/search-suggest.js";
 * attachSearchSuggest(inputEl, {
 *   getItems: (q) => [...],
 *   onSelect: (item) => { ... },
 *   signal
 * });
 * ```
 */
import { escapeHtml } from "../api.js";
import { applyFloatingMotion, bindFloatingDismiss, computeFloatingPos, getViewportRect } from "./floating.js";
import { notifyPopoverOpen } from "./surfaces.js";

const CAT_ICONS = {
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  device: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  ip: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  route: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  event: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" x2="12" y1="9" y2="13"/><line x1="12" x2="12.01" y1="17" y2="17"/>',
  action: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  org: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  bug: '<path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/>'
};

const renderIcon = (name = "search", size = 14) => {
  const path = CAT_ICONS[name] || CAT_ICONS.search;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
};

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 将匹配搜索关键词的片段包上 `<mark class="qs-sbox-hl">` 安全高亮标记。
 *
 * @param {string} text - 待高亮原文本
 * @param {string[]} terms - 已拆分的小写搜索词数组
 * @returns {string} 安全转义后的高亮 HTML
 */
export const highlightMatch = (text, terms) => {
  const raw = String(text ?? "");
  if (!raw || !terms.length) return escapeHtml(raw);
  const re = new RegExp(`(${terms.map(escapeRegex).join("|")})`, "ig");
  return raw.split(re).map((part, idx) => (
    idx % 2 === 1 ? `<mark class="qs-sbox-hl">${escapeHtml(part)}</mark>` : escapeHtml(part)
  )).join("");
};

/**
 * 按精确匹配 > 前缀匹配 > 标题包含 > 关键词包含的权重对联想候选项打分排序并截断。
 *
 * @param {Array<object>} items - 候选列表
 * @param {string} query - 用户输入词
 * @param {number} [maxItems=8] - 最多返回条数
 * @returns {Array<object>} 排序后的候选子集
 */
export const scoreAndFilterItems = (items, query, maxItems = 8) => {
  const list = Array.isArray(items) ? items : [];
  const q = String(query || "").trim().toLowerCase();
  if (!q) return list.slice(0, maxItems);
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = [];
  for (let i = 0; i < list.length; i += 1) {
    const it = list[i];
    const val = String(it.value ?? "").toLowerCase();
    const lbl = String(it.label ?? val).toLowerCase();
    const sub = String(it.sub ?? "").toLowerCase();
    const hay = `${lbl} ${val} ${sub} ${String(it.category || "").toLowerCase()} ${String(it.keywords || "").toLowerCase()}`;
    if (!terms.every((t) => hay.includes(t))) continue;
    let score = Number(it.priority || 0);
    if (val === q || lbl === q) score += 120;
    else if (val.startsWith(q) || lbl.startsWith(q)) score += 80;
    else if (lbl.includes(q) || val.includes(q)) score += 40;
    else score += 15;
    scored.push({ it, score, idx: i });
  }
  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  return scored.slice(0, maxItems).map((x) => x.it);
};

const wrapSearchInput = (input) => {
  const existingWrap = input.closest(".search-input-wrap");
  const field = document.createElement("span");
  field.className = "qs-sbox-field";
  const ghost = document.createElement("span");
  ghost.className = "qs-sbox-ghost";
  ghost.setAttribute("aria-hidden", "true");
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "qs-sbox-clear";
  clearBtn.dataset.qsTip = "清空搜索";
  clearBtn.setAttribute("aria-label", "清空搜索");
  clearBtn.textContent = "×";
  clearBtn.hidden = !input.value;

  if (existingWrap) {
    input.parentNode.insertBefore(field, input);
    field.appendChild(ghost);
    field.appendChild(input);
    input.classList.add("qs-sbox-input");
    const existClr = existingWrap.querySelector(".search-clear-btn, .qs-sbox-clear");
    if (!existClr) existingWrap.appendChild(clearBtn);
    return { anchor: existingWrap, ghost, clearBtn: existClr || clearBtn };
  }

  const box = document.createElement("span");
  box.className = "qs-sbox";
  const st = input.style;
  ["width", "minWidth", "maxWidth", "flex", "height", "fontSize"].forEach((k) => {
    if (st[k]) { box.style[k] = st[k]; st[k] = ""; }
  });
  st.padding = "";
  const ico = document.createElement("span");
  ico.className = "qs-sbox-ico";
  ico.innerHTML = renderIcon("search", 13);

  input.parentNode.insertBefore(box, input);
  box.appendChild(ico);
  box.appendChild(field);
  field.appendChild(ghost);
  field.appendChild(input);
  box.appendChild(clearBtn);
  input.classList.add("qs-sbox-input");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  return { anchor: box, ghost, clearBtn };
};

const buildPopItemHtml = (it, idx, activeIdx, terms) => {
  const toneCls = it.tone ? ` is-${escapeHtml(it.tone)}` : "";
  const pillTone = it.badgeTone || it.tone || "";
  const pillCls = pillTone ? ` is-${escapeHtml(pillTone)}` : "";
  return `
    <button type="button" class="qs-sbox-item${idx === activeIdx ? " is-active" : ""}" data-sidx="${idx}" role="option" aria-selected="${idx === activeIdx ? "true" : "false"}">
      <span class="qs-sbox-item-ico${toneCls}">${renderIcon(it.icon || "search", 14)}</span>
      <span class="qs-sbox-item-main">
        <span class="qs-sbox-item-top">
          <span class="qs-sbox-title">${highlightMatch(it.label || it.value, terms)}</span>
          ${it.category ? `<span class="qs-sbox-cat">${escapeHtml(it.category)}</span>` : ""}
        </span>
        ${it.sub ? `<span class="qs-sbox-sub">${highlightMatch(it.sub, terms)}</span>` : ""}
      </span>
      <span class="qs-sbox-item-right">
        ${it.badge ? `<span class="qs-sbox-pill${pillCls}">${escapeHtml(it.badge)}</span>` : ""}
        <span class="qs-sbox-enter" aria-hidden="true">↵</span>
      </span>
    </button>
  `;
};

const createPopElement = (minWidth) => {
  const pop = document.createElement("div");
  pop.className = "qs-sbox-pop";
  pop.setAttribute("role", "listbox");
  if (minWidth) pop.style.minWidth = `${minWidth}px`;
  document.body.appendChild(pop);
  return pop;
};

const renderSuggestGhost = ({ input, ghost, composing, visibleItems, activeIdx, defaultHint }) => {
  const raw = input.value || "";
  if (!raw || composing || document.activeElement !== input || input.scrollLeft > 0 || !visibleItems.length) {
    ghost.innerHTML = "";
    return;
  }
  const item = visibleItems[activeIdx] || visibleItems[0];
  if (!item) { ghost.innerHTML = ""; return; }
  const cand = String(item.completeText || item.value || item.label || "");
  const hint = item.hint || defaultHint;
  if (cand.toLowerCase().startsWith(raw.toLowerCase())) {
    const rest = cand.slice(raw.length);
    ghost.innerHTML = `<span class="qs-sbox-ghost-typed">${escapeHtml(raw)}</span>${rest ? `<span class="qs-sbox-ghost-rest">${escapeHtml(rest)}</span>` : ""}${hint ? `<span class="qs-sbox-ghost-hint"> — ${escapeHtml(hint)}</span>` : ""}`;
    return;
  }
  ghost.innerHTML = `<span class="qs-sbox-ghost-typed">${escapeHtml(raw)}</span><span class="qs-sbox-ghost-hint"> — ${escapeHtml(item.label || item.value)}</span>`;
};

const positionSuggestPop = ({ anchor, pop, minWidth, onClose }) => {
  const r = anchor.getBoundingClientRect();
  if (!r.width || !r.height) { onClose(); return; }
  const { width: vw } = getViewportRect();
  const pad = 10;
  const width = Math.min(Math.max(r.width, minWidth), Math.min(460, vw - pad * 2));
  const headH = pop.querySelector(".qs-sbox-head")?.offsetHeight || 30;
  const listEl = pop.querySelector(".qs-sbox-list");
  const naturalH = Math.min(pop.scrollHeight || 260, 360);
  const pos = computeFloatingPos(r, { width, height: naturalH }, {
    placement: "bottom",
    align: "start",
    gap: 6,
    pad,
    maxHeight: 360,
    minHeight: 110,
    flipThreshold: Math.min(naturalH, 210),
    flipBias: 24
  });
  if (listEl) listEl.style.maxHeight = `${Math.max(72, Math.floor(pos.maxHeight - headH))}px`;
  pop.classList.toggle("is-above", pos.placement === "top");
  pop.style.width = `${Math.round(width)}px`;
  pop.style.left = `${pos.left}px`;
  pop.style.top = `${pos.top}px`;
  applyFloatingMotion(pop, pos, { align: "start" });
};

const renderSuggestPopDom = ({ input, pop, loading, visibleItems, activeIdx, emptyTitle, emptyText }) => {
  const q = (input.value || "").trim();
  const terms = q ? q.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const headTitle = loading ? "正在加载候选项…" : (q ? `匹配 ${visibleItems.length} 项` : emptyTitle);
  const bodyHtml = loading
    ? '<div class="qs-sbox-empty">正在读取检索建议…</div>'
    : (visibleItems.length
      ? visibleItems.map((it, i) => buildPopItemHtml(it, i, activeIdx, terms)).join("")
      : `<div class="qs-sbox-empty">${escapeHtml(emptyText)}</div>`);
  pop.innerHTML = `
    <div class="qs-sbox-head">
      <span>${escapeHtml(headTitle)}</span>
      <span class="qs-sbox-keys"><kbd>↑</kbd><kbd>↓</kbd><kbd>Tab</kbd><kbd>↵</kbd></span>
    </div>
    <div class="qs-sbox-list">${bodyHtml}</div>
  `;
};

const createSuggestKeyHandler = (st, actions) => (e) => {
  if (st.composing) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    if (!st.isOpen) actions.refresh({ openIfReady: true });
    else actions.moveActive(1);
  } else if (e.key === "ArrowUp" && st.isOpen) {
    e.preventDefault();
    actions.moveActive(-1);
  } else if (e.key === "Tab" && st.isOpen && st.visibleItems.length) {
    if (actions.acceptGhost()) e.preventDefault();
  } else if (e.key === "ArrowRight" && st.isOpen && st.visibleItems.length && st.input.selectionStart === st.input.value.length) {
    if (actions.acceptGhost()) e.preventDefault();
  } else if (e.key === "Enter" && st.isOpen && st.visibleItems.length) {
    e.preventDefault();
    e.stopImmediatePropagation();
    actions.pickItem(st.activeIdx);
  } else if (e.key === "Escape" && st.isOpen) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    actions.close();
  }
};

const bindSuggestListeners = (st, actions, signal) => {
  const { input, anchor, pop, clearBtn } = st;
  input.addEventListener("focus", () => actions.refresh({ openIfReady: true }), { signal });
  input.addEventListener("click", () => { if (!st.isOpen) actions.refresh({ openIfReady: true }); }, { signal });
  input.addEventListener("input", () => { actions.syncClear(); if (!st.composing) actions.refresh({ openIfReady: true }); }, { signal });
  input.addEventListener("scroll", actions.renderGhost, { passive: true, signal });
  input.addEventListener("compositionstart", () => { st.composing = true; st.ghost.innerHTML = ""; }, { signal });
  input.addEventListener("compositionend", () => { st.composing = false; actions.refresh({ openIfReady: true }); }, { signal });
  input.addEventListener("keydown", createSuggestKeyHandler(st, actions), { signal });
  input.addEventListener("blur", () => setTimeout(() => {
    if (st.popPointerActive) return;
    if (!pop.contains(document.activeElement)) actions.close();
  }, 110), { signal });
  clearBtn?.addEventListener("mousedown", (e) => e.preventDefault(), { signal });
  clearBtn?.addEventListener("click", actions.handleClear, { signal });
  // WHY: 触屏滚动或慢点候选项时标记指针活跃，防止 blur 延迟回调抢先关闭面板
  pop.addEventListener("pointerdown", () => { st.popPointerActive = true; }, { signal });
  const releasePointer = () => { setTimeout(() => { st.popPointerActive = false; }, 0); };
  pop.addEventListener("pointerup", releasePointer, { signal });
  pop.addEventListener("pointercancel", releasePointer, { signal });
  pop.addEventListener("mousedown", (e) => {
    const btn = e.target.closest(".qs-sbox-item");
    if (!btn) return;
    e.preventDefault();
    actions.pickItem(Number(btn.dataset.sidx));
  }, { signal });
  pop.addEventListener("pointermove", (e) => {
    const btn = e.target.closest(".qs-sbox-item");
    if (!btn) return;
    const idx = Number(btn.dataset.sidx);
    if (Number.isInteger(idx) && idx !== st.activeIdx) {
      st.activeIdx = idx;
      pop.querySelectorAll(".qs-sbox-item").forEach((el, i) => el.classList.toggle("is-active", i === st.activeIdx));
      actions.renderGhost();
    }
  }, { signal });
  bindFloatingDismiss({
    isOpen: () => st.isOpen, getPopover: () => pop, getAnchor: () => anchor,
    onClose: actions.close, onResize: actions.positionPop, onScroll: actions.positionPop,
    pointerOutside: false, escape: false, hashchange: true, popoverMutex: true, signal
  });
  signal?.addEventListener("abort", () => { actions.close(); pop.remove(); delete input._qsSuggestCtrl; }, { once: true });
};

const dispatchInputChange = (input) => {
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

const createSuggestRefresh = (st, { getItems, emptyTitle, emptyText, maxItems, showOnFocus, signal }, helpers) => {
  const { input, anchor, pop } = st;
  const renderPop = (loading = false) => {
    renderSuggestPopDom({ input, pop, loading, visibleItems: st.visibleItems, activeIdx: st.activeIdx, emptyTitle, emptyText });
    helpers.positionPop();
    helpers.renderGhost();
  };
  return async ({ openIfReady = true } = {}) => {
    helpers.syncClear();
    const q = input.value || "";
    if (!q.trim() && !showOnFocus) { st.visibleItems = []; helpers.close(); return; }
    const seq = ++st.reqSeq;
    let rawRes;
    try {
      rawRes = getItems(q);
      if (rawRes && typeof rawRes.then === "function") {
        if (openIfReady) { st.isOpen = true; notifyPopoverOpen(pop, anchor); renderPop(true); pop.classList.add("is-open"); }
        rawRes = await rawRes;
      }
    } catch { rawRes = []; }
    if (seq !== st.reqSeq || signal?.aborted) return;
    st.visibleItems = scoreAndFilterItems(rawRes, q, maxItems);
    st.activeIdx = 0;
    if (!openIfReady || document.activeElement !== input) { helpers.renderGhost(); return; }
    if (!st.visibleItems.length && !q.trim()) { helpers.close(); return; }
    st.isOpen = true;
    notifyPopoverOpen(pop, anchor);
    renderPop(false);
    pop.classList.add("is-open");
    helpers.positionPop();
  };
};

const createSuggestActions = (st, opts) => {
  const { input, anchor, pop, ghost, clearBtn } = st;
  const { onSelect, onClear, defaultHint, minWidth, fillOnSelect } = opts;
  const syncClear = () => { if (clearBtn) clearBtn.hidden = !input.value; };
  const renderGhost = () => renderSuggestGhost({ input, ghost, composing: st.composing, visibleItems: st.visibleItems, activeIdx: st.activeIdx, defaultHint });
  const close = () => { st.isOpen = false; st.popPointerActive = false; pop.classList.remove("is-open"); ghost.innerHTML = ""; };
  const positionPop = () => positionSuggestPop({ anchor, pop, minWidth, onClose: close });
  const refresh = createSuggestRefresh(st, opts, { syncClear, renderGhost, close, positionPop });
  const pickItem = (idx) => {
    const item = st.visibleItems[idx];
    if (!item) return;
    if (fillOnSelect) input.value = String(item.value ?? item.label ?? "");
    syncClear();
    close();
    if (typeof onSelect === "function") onSelect(item, input);
    else dispatchInputChange(input);
  };
  const acceptGhost = () => {
    const item = st.visibleItems[st.activeIdx] || st.visibleItems[0];
    const cand = String(item?.completeText || item?.value || item?.label || "");
    if (!cand || cand === input.value) return false;
    input.value = cand;
    input.setSelectionRange(cand.length, cand.length);
    syncClear();
    refresh({ openIfReady: true });
    return true;
  };
  const moveActive = (delta) => {
    if (!st.visibleItems.length) return;
    st.activeIdx = (st.activeIdx + delta + st.visibleItems.length) % st.visibleItems.length;
    pop.querySelectorAll(".qs-sbox-item").forEach((el, i) => {
      const on = i === st.activeIdx;
      el.classList.toggle("is-active", on);
      el.setAttribute("aria-selected", on ? "true" : "false");
      if (on) el.scrollIntoView({ block: "nearest" });
    });
    renderGhost();
  };
  const handleClear = (e) => {
    e.preventDefault(); e.stopPropagation();
    input.value = ""; syncClear(); close();
    if (typeof onClear === "function") onClear(input);
    else dispatchInputChange(input);
    input.focus();
  };
  return { syncClear, renderGhost, close, positionPop, refresh, pickItem, acceptGhost, moveActive, handleClear };
};

/**
 * 为任意搜索框挂载 Spotlight 风格即时联想、行内灰字补全与柔和清除按钮。
 *
 * @param {HTMLInputElement|null} input - 目标搜索输入框（重复挂载幂等返回已有控制器）
 * @param {object} opts - 挂载配置
 * @param {(query: string) => (Array<object>|Promise<Array<object>>)} opts.getItems - 同步或异步候选项源
 * @param {(item: object, input: HTMLInputElement) => void} [opts.onSelect] - 选中候选回调（默认派发 `input`/`change`）
 * @param {(input: HTMLInputElement) => void} [opts.onClear] - 清空按钮回调（默认派发 `input`/`change`）
 * @param {string} [opts.emptyTitle="推荐快捷检索"] - 空关键字时浮层顶栏标题
 * @param {string} [opts.emptyText="无直接匹配项，按回车执行自由检索"] - 无匹配项兜底文案
 * @param {string} [opts.defaultHint="回车选中"] - 行内灰字尾随操作提示
 * @param {number} [opts.maxItems=8] - 最多展示候选条数
 * @param {number} [opts.minWidth=300] - 悬浮面板最小宽度 px
 * @param {boolean} [opts.showOnFocus=true] - 聚焦且输入为空时是否自动展开推荐
 * @param {boolean} [opts.fillOnSelect=true] - 选中后是否自动回填输入框值
 * @param {AbortSignal} [opts.signal] - 视图生命周期信号（卸载时自动移除面板与监听）
 * @returns {{ open: () => Promise<void>, close: () => void, refresh: (o?: { openIfReady?: boolean }) => Promise<void>, syncClear: () => void } | null}
 */
export const attachSearchSuggest = (input, {
  getItems, onSelect, onClear, emptyTitle = "推荐快捷检索", emptyText = "无直接匹配项，按回车执行自由检索",
  defaultHint = "回车选中", maxItems = 8, minWidth = 300, showOnFocus = true, fillOnSelect = true, signal
} = {}) => {
  if (!input || typeof getItems !== "function") return null;
  if (input._qsSuggestCtrl) return input._qsSuggestCtrl;

  const { anchor, ghost, clearBtn } = wrapSearchInput(input);
  const pop = createPopElement(minWidth);
  const st = { input, anchor, ghost, clearBtn, pop, isOpen: false, composing: false, popPointerActive: false, activeIdx: 0, visibleItems: [], reqSeq: 0 };
  const actions = createSuggestActions(st, { getItems, onSelect, onClear, emptyTitle, emptyText, defaultHint, maxItems, minWidth, showOnFocus, fillOnSelect, signal });
  bindSuggestListeners(st, actions, signal);

  const ctrl = { open: () => actions.refresh({ openIfReady: true }), close: actions.close, refresh: actions.refresh, syncClear: actions.syncClear };
  input._qsSuggestCtrl = ctrl;
  return ctrl;
};
