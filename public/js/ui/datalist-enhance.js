import { notifyPopoverOpen, onOtherPopoverOpen } from "./surfaces.js";

/** 过滤并排序 datalist 候选项（去重，前缀命中优先，最多返回 12 项） */
export const filterDatalistOptions = (options, query, limit = 12) => {
  const seen = new Set();
  const list = [];
  for (const raw of options || []) {
    const text = String(raw || "").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    list.push(text);
  }
  const q = String(query || "").trim().toLowerCase();
  if (!q) return list.slice(0, limit);
  const starts = [];
  const contains = [];
  for (const item of list) {
    const low = item.toLowerCase();
    if (low === q) continue;
    if (low.startsWith(q)) starts.push(item);
    else if (low.includes(q)) contains.push(item);
  }
  return [...starts, ...contains].slice(0, limit);
};

const enhanced = new WeakSet();
let activeState = null;
let initialized = false;
let menuPointerActive = false;

const closeMenu = () => {
  menuPointerActive = false;
  if (!activeState) return;
  const { inp, menu } = activeState;
  menu.remove();
  activeState = null;
  if (inp?.isConnected) inp.setAttribute("aria-expanded", "false");
};

const readListValues = (inp) => {
  const listId = inp.dataset?.qsList;
  if (!listId) return [];
  const dl = document.getElementById(listId);
  if (!dl) return [];
  return [...dl.querySelectorAll("option")].filter((o) => !o.disabled).map((o) => o.value || o.textContent || "");
};

const positionMenu = (inp, menu) => {
  const rect = inp.getBoundingClientRect();
  const vw = window.visualViewport?.width || window.innerWidth;
  const vh = window.visualViewport?.height || window.innerHeight;
  const pad = 10;
  const gap = 5;
  const minW = Math.min(Math.max(Math.round(rect.width), 160), vw - pad * 2);
  menu.style.minWidth = `${minW}px`;
  menu.style.maxWidth = `${Math.min(360, vw - pad * 2)}px`;
  const naturalH = Math.min(230, menu.scrollHeight || 160);
  const spaceBelow = Math.max(0, vh - rect.bottom - gap - pad);
  const spaceAbove = Math.max(0, rect.top - gap - pad);
  const openUp = spaceBelow < naturalH && spaceAbove > spaceBelow;
  const availH = Math.max(88, Math.min(230, openUp ? spaceAbove : spaceBelow));
  const mh = Math.min(naturalH, availH);
  menu.style.maxHeight = `${Math.floor(availH)}px`;
  const top = openUp
    ? Math.max(pad, rect.top - mh - gap)
    : Math.max(pad, Math.min(vh - mh - pad, rect.bottom + gap));
  const left = Math.max(pad, Math.min(rect.left, vw - Math.max(minW, menu.offsetWidth || minW) - pad));
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;
};

const appendHighlightedText = (parent, text, query) => {
  const q = String(query || "").trim();
  const idx = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (idx < 0) { parent.textContent = text; return; }
  parent.textContent = "";
  if (idx > 0) parent.appendChild(document.createTextNode(text.slice(0, idx)));
  const mark = document.createElement("mark");
  mark.textContent = text.slice(idx, idx + q.length);
  parent.appendChild(mark);
  if (idx + q.length < text.length) parent.appendChild(document.createTextNode(text.slice(idx + q.length)));
};

const pickOption = (inp, val) => {
  const prev = inp.value;
  inp.value = val;
  closeMenu();
  if (prev !== val) {
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new Event("change", { bubbles: true }));
  }
};

const syncActiveRow = () => {
  if (!activeState) return;
  const rows = activeState.menu.querySelectorAll(".qs-dl-opt");
  rows.forEach((row, i) => row.classList.toggle("is-active", i === activeState.idx));
  rows[activeState.idx]?.scrollIntoView({ block: "nearest" });
};

const renderMenu = (inp, { showAllOnExact = false } = {}) => {
  if (!inp.isConnected || inp.disabled || inp.readOnly || inp.hidden) return closeMenu();
  const rawList = readListValues(inp);
  const valLow = String(inp.value || "").trim().toLowerCase();
  const exactMatch = showAllOnExact && valLow && rawList.some((x) => String(x || "").trim().toLowerCase() === valLow);
  const items = filterDatalistOptions(rawList, exactMatch ? "" : inp.value);
  if (!items.length) return closeMenu();
  const menu = activeState?.inp === inp ? activeState.menu : document.createElement("div");
  if (!menu._qsDlBound) {
    menu._qsDlBound = true;
    menu.addEventListener("mousedown", (e) => { e.preventDefault(); });
    menu.addEventListener("pointerdown", () => { menuPointerActive = true; });
    const releasePointer = () => { setTimeout(() => { menuPointerActive = false; }, 0); };
    menu.addEventListener("pointerup", releasePointer);
    menu.addEventListener("pointercancel", releasePointer);
  }
  menu.className = "qs-dl-menu";
  menu.setAttribute("role", "listbox");
  menu.textContent = "";
  items.forEach((val, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const isCur = exactMatch && val.toLowerCase() === valLow;
    btn.className = `qs-dl-opt${isCur ? " is-current" : ""}`;
    btn.setAttribute("role", "option");
    const span = document.createElement("span");
    appendHighlightedText(span, val, exactMatch ? "" : inp.value);
    btn.appendChild(span);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      pickOption(inp, val);
    });
    btn.addEventListener("mouseenter", () => {
      if (activeState) { activeState.idx = idx; syncActiveRow(); }
    });
    menu.appendChild(btn);
  });
  if (!activeState || activeState.inp !== inp) {
    closeMenu();
    notifyPopoverOpen(menu, inp);
    document.body.appendChild(menu);
  }
  activeState = { inp, menu, items, idx: -1, showAllOnExact };
  inp.setAttribute("aria-expanded", "true");
  positionMenu(inp, menu);
};

const enhanceInput = (inp) => {
  if (!(inp instanceof HTMLInputElement)) return;
  const listId = inp.getAttribute("list");
  if (!listId) return;
  inp.dataset.qsList = listId;
  inp.removeAttribute("list");
  if (enhanced.has(inp)) return;
  enhanced.add(inp);
  if (!inp.getAttribute("autocomplete")) inp.setAttribute("autocomplete", "off");
  inp.setAttribute("aria-autocomplete", "list");
  inp.setAttribute("aria-expanded", "false");
  inp.addEventListener("focus", () => renderMenu(inp, { showAllOnExact: true }));
  inp.addEventListener("click", () => { if (!activeState || activeState.inp !== inp) renderMenu(inp, { showAllOnExact: true }); });
  inp.addEventListener("input", () => renderMenu(inp));
  inp.addEventListener("blur", () => {
    setTimeout(() => {
      if (activeState?.inp !== inp || menuPointerActive) return;
      if (!activeState.menu.contains(document.activeElement)) closeMenu();
    }, 120);
  });
  inp.addEventListener("keydown", (e) => {
    if (!activeState || activeState.inp !== inp) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        renderMenu(inp, { showAllOnExact: true });
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeState.idx = (activeState.idx + 1) % activeState.items.length;
      syncActiveRow();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeState.idx = (activeState.idx - 1 + activeState.items.length) % activeState.items.length;
      syncActiveRow();
    } else if (e.key === "Tab") {
      closeMenu();
    } else if (e.key === "Enter" && activeState.idx >= 0) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      pickOption(inp, activeState.items[activeState.idx]);
    }
  });
};

const scanRoot = (root) => {
  if (!(root instanceof Element || root instanceof Document)) return;
  if (root instanceof HTMLInputElement && root.hasAttribute("list")) enhanceInput(root);
  else root.querySelectorAll?.("input[list]").forEach(enhanceInput);
};

/** 自动接管全站所有 input[list] 原生 datalist 为主题一致的可筛选键盘联想菜单 */
export const initDatalistEnhance = () => {
  if (initialized || typeof document === "undefined") return;
  initialized = true;
  scanRoot(document.body);

  const mo = new MutationObserver((muts) => {
    let refreshActive = false;
    const activeInp = activeState?.inp || (document.activeElement instanceof HTMLInputElement && document.activeElement.dataset?.qsList ? document.activeElement : null);
    const activeListId = activeInp?.dataset?.qsList || "";
    for (const m of muts) {
      if (m.type === "attributes") {
        if (m.target instanceof HTMLInputElement && m.target.hasAttribute("list")) enhanceInput(m.target);
        else if (activeListId && m.target instanceof Element && m.target.closest("datalist")?.id === activeListId) refreshActive = true;
      } else if (m.type === "childList") {
        m.addedNodes.forEach((n) => {
          scanRoot(n);
          if (activeListId && n instanceof Element && (n.id === activeListId || n.querySelector?.(`datalist#${CSS.escape(activeListId)}`))) refreshActive = true;
        });
        if (activeListId && m.target instanceof Element && m.target.closest("datalist")?.id === activeListId) refreshActive = true;
      }
    }
    if (activeState && (!activeState.inp.isConnected || activeState.inp.disabled || activeState.inp.readOnly || activeState.inp.hidden)) closeMenu();
    else if (refreshActive && activeState?.inp) renderMenu(activeState.inp, { showAllOnExact: Boolean(activeState.showAllOnExact) });
    else if (refreshActive && activeInp?.isConnected) renderMenu(activeInp, { showAllOnExact: true });
  });
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["list", "value", "disabled", "readonly", "hidden"] });

  document.addEventListener("pointerdown", (e) => {
    if (!activeState) return;
    if (!activeState.menu.contains(e.target) && !activeState.inp.contains(e.target)) closeMenu();
  });
  onOtherPopoverOpen(() => activeState?.menu || null, closeMenu);
  const handleViewportResize = () => {
    if (!activeState) return;
    if (!activeState.inp.isConnected) return closeMenu();
    if (document.activeElement === activeState.inp) { positionMenu(activeState.inp, activeState.menu); return; }
    closeMenu();
  };
  window.addEventListener("resize", handleViewportResize);
  window.visualViewport?.addEventListener("resize", handleViewportResize);
  window.addEventListener("hashchange", closeMenu);
  window.addEventListener("scroll", (e) => {
    if (activeState && e.target !== activeState.menu && !activeState.menu.contains(e.target)) closeMenu();
  }, true);
  // 捕获阶段优先拦截 Esc，确保弹窗/抽屉内关闭联想菜单时不误关底层弹窗
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && activeState) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      closeMenu();
    }
  }, { capture: true });
};
