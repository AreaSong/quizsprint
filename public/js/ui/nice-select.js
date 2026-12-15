import { notifyPopoverOpen, onOtherPopoverOpen } from "./surfaces.js";

const CHEVRON_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;opacity:.62;"><polyline points="6 9 12 15 18 9"></polyline></svg>';
const CHECK_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;"><polyline points="20 6 9 17 4 12"></polyline></svg>';
const STYLE_KEYS = ["width", "minWidth", "maxWidth", "flex", "height", "padding", "fontSize", "marginTop", "marginBottom", "marginLeft", "marginRight", "alignSelf"];

const triggerMap = new WeakMap();
let activeState = null;

const shouldSkip = (sel) =>
  !(sel instanceof HTMLSelectElement) || sel.multiple || Number(sel.size || 0) > 1 || sel.dataset.nativeSelect !== undefined;

const copyInlineStyle = (sel, btn) => {
  btn.style.cssText = "";
  STYLE_KEYS.forEach((k) => { if (sel.style[k]) btn.style[k] = sel.style[k]; });
};

const syncTrigger = (sel) => {
  const btn = triggerMap.get(sel);
  if (!btn) return;
  const opt = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
  const label = opt ? opt.textContent.trim() : "请选择";
  const labelEl = btn.firstElementChild;
  if (labelEl) labelEl.textContent = label;
  const classes = [...sel.classList].filter((c) => c !== "qs-native-select" && !c.startsWith("js-"));
  if (activeState?.sel === sel) classes.push("is-open");
  if (btn.classList.contains("is-invalid") && !classes.includes("is-invalid")) classes.push("is-invalid");
  btn.className = `qs-select-trigger ${classes.join(" ")}`.trim();
  copyInlineStyle(sel, btn);
  btn.disabled = Boolean(sel.disabled);
  btn.hidden = Boolean(sel.hidden || sel.style.display === "none");
  if (activeState?.sel === sel && (btn.disabled || btn.hidden)) closeMenu();
  btn.setAttribute("aria-label", sel.getAttribute("aria-label") || label);
  if (sel.required) btn.setAttribute("aria-required", "true");
  else btn.removeAttribute("aria-required");
  if (sel.dataset?.qtype !== undefined) btn.dataset.qtype = sel.dataset.qtype;
  else delete btn.dataset.qtype;
  const nativeTip = sel.getAttribute("title");
  if (nativeTip) {
    sel.dataset.qsTip = nativeTip;
    sel.removeAttribute("title");
  }
  const tip = sel.dataset?.qsTip || "";
  if (tip) btn.dataset.qsTip = tip;
  else delete btn.dataset.qsTip;
};

const closeMenu = ({ restoreFocus = false } = {}) => {
  if (!activeState) return;
  const { menu, sel, btn } = activeState;
  menu.remove();
  activeState = null;
  if (sel.isConnected) syncTrigger(sel);
  btn?.setAttribute("aria-expanded", "false");
  if (restoreFocus && btn?.isConnected) btn.focus();
};

const positionMenu = (btn, menu) => {
  const rect = btn.getBoundingClientRect();
  const vw = window.visualViewport?.width || window.innerWidth;
  const vh = window.visualViewport?.height || window.innerHeight;
  const pad = 10;
  const gap = 6;
  const minW = Math.min(Math.max(Math.round(rect.width), 148), vw - pad * 2);
  menu.style.minWidth = `${minW}px`;
  menu.style.maxWidth = `${Math.min(360, vw - pad * 2)}px`;
  const naturalH = Math.min(280, menu.scrollHeight || 180);
  const spaceBelow = Math.max(0, vh - rect.bottom - gap - pad);
  const spaceAbove = Math.max(0, rect.top - gap - pad);
  const openUp = spaceBelow < naturalH && spaceAbove > spaceBelow;
  const availH = Math.max(96, Math.min(280, openUp ? spaceAbove : spaceBelow));
  const mh = Math.min(naturalH, availH);
  menu.style.maxHeight = `${Math.floor(availH)}px`;
  const top = openUp
    ? Math.max(pad, rect.top - mh - gap)
    : Math.max(pad, Math.min(vh - mh - pad, rect.bottom + gap));
  const left = Math.max(pad, Math.min(rect.left, vw - Math.max(minW, menu.offsetWidth || minW) - pad));
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;
  menu.style.transformOrigin = openUp ? "bottom left" : "top left";
};

const syncActiveOption = () => {
  if (!activeState) return;
  const { items, activeIdx } = activeState;
  items.forEach((it, idx) => it.el.classList.toggle("is-active", idx === activeIdx));
  items[activeIdx]?.el.scrollIntoView({ block: "nearest" });
};

const commitOption = (sel, opt) => {
  const prev = sel.value;
  const prevIdx = sel.selectedIndex;
  sel.selectedIndex = opt.index;
  if (sel.value !== opt.value) sel.value = opt.value;
  closeMenu({ restoreFocus: true });
  syncTrigger(sel);
  if (prev !== opt.value || prevIdx !== sel.selectedIndex) {
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
};

const openMenu = (sel, btn) => {
  if (activeState?.sel === sel) return closeMenu();
  closeMenu();
  if (sel.disabled || !sel.options.length) return;

  const menu = document.createElement("div");
  menu.className = "dropdown-menu qs-select-menu";
  menu.setAttribute("role", "listbox");
  const items = [];

  const appendOpt = (opt, groupDisabled = false) => {
    if (opt.hidden) return;
    const isDisabled = Boolean(opt.disabled || groupDisabled);
    const item = document.createElement("button");
    item.type = "button";
    item.className = `dropdown-item qs-select-option${opt.selected ? " is-selected" : ""}`;
    item.disabled = isDisabled;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", opt.selected ? "true" : "false");
    const text = document.createElement("span");
    text.textContent = opt.textContent.trim();
    item.appendChild(text);
    const optTip = opt.dataset?.qsTip || opt.getAttribute("title") || "";
    if (optTip) item.dataset.qsTip = optTip;
    if (opt.selected) item.insertAdjacentHTML("beforeend", CHECK_SVG);
    if (!isDisabled) {
      const idx = items.length;
      items.push({ el: item, opt });
      item.addEventListener("mouseenter", () => {
        if (activeState) { activeState.activeIdx = idx; syncActiveOption(); }
      });
    }
    item.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      commitOption(sel, opt);
    });
    menu.appendChild(item);
  };

  [...sel.children].forEach((child) => {
    if (child.tagName === "OPTGROUP") {
      if (child.hidden) return;
      const grpDis = Boolean(child.disabled);
      if (child.label) {
        const grp = document.createElement("div");
        grp.className = `qs-select-group${grpDis ? " is-disabled" : ""}`;
        grp.textContent = child.label;
        menu.appendChild(grp);
      }
      [...child.children].forEach((o) => { if (o.tagName === "OPTION") appendOpt(o, grpDis); });
    } else if (child.tagName === "OPTION") {
      appendOpt(child);
    }
  });

  notifyPopoverOpen(menu, btn);
  document.body.appendChild(menu);
  const selIdx = items.findIndex((it) => it.opt.selected);
  activeState = { sel, btn, menu, items, activeIdx: selIdx >= 0 ? selIdx : 0 };
  btn.setAttribute("aria-expanded", "true");
  syncTrigger(sel);
  positionMenu(btn, menu);
  syncActiveOption();
};

const handleMenuKeydown = (e) => {
  if (!activeState) return;
  const { items, sel } = activeState;
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); closeMenu({ restoreFocus: true }); return; }
  if (e.key === "Tab") { closeMenu(); return; }
  if (!items.length) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); closeMenu({ restoreFocus: true }); }
    return;
  }
  if (e.key === "ArrowDown") {
    e.preventDefault();
    e.stopPropagation();
    activeState.activeIdx = (activeState.activeIdx + 1) % items.length;
    syncActiveOption();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    activeState.activeIdx = (activeState.activeIdx - 1 + items.length) % items.length;
    syncActiveOption();
  } else if (e.key === "Home") {
    e.preventDefault();
    e.stopPropagation();
    activeState.activeIdx = 0;
    syncActiveOption();
  } else if (e.key === "End") {
    e.preventDefault();
    e.stopPropagation();
    activeState.activeIdx = items.length - 1;
    syncActiveOption();
  } else if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const cur = items[activeState.activeIdx];
    if (cur) commitOption(sel, cur.opt);
  }
};

const cleanupRemoved = (node) => {
  if (!(node instanceof Element)) return;
  const cleanOne = (sel) => {
    const btn = triggerMap.get(sel);
    if (btn && !sel.isConnected) btn.remove();
  };
  if (node instanceof HTMLSelectElement) cleanOne(node);
  else node.querySelectorAll?.("select.qs-native-select").forEach(cleanOne);
};

const enhanceSelect = (sel) => {
  if (shouldSkip(sel)) return;
  const existing = triggerMap.get(sel);
  if (existing) {
    if (!existing.isConnected || existing.previousElementSibling !== sel) sel.after(existing);
    return syncTrigger(sel);
  }
  const btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = `<span class="qs-select-label"></span>${CHEVRON_SVG}`;
  sel.classList.add("qs-native-select");
  sel.tabIndex = -1;
  sel.setAttribute("aria-hidden", "true");
  sel.after(btn);
  triggerMap.set(sel, btn);
  syncTrigger(sel);
  if (document.activeElement === sel && !btn.disabled && !btn.hidden) btn.focus();

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu(sel, btn);
  });
  btn.addEventListener("keydown", (e) => {
    if (activeState?.sel === sel) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openMenu(sel, btn);
    }
  });
  // 拦截 <label> 包裹 <select> 时点击标签文案触发的原生激活，无缝转发至自研下拉菜单
  sel.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    syncTrigger(sel);
    if (sel.disabled || btn.hidden) return;
    btn.focus();
    openMenu(sel, btn);
  });
  sel.addEventListener("focus", () => {
    syncTrigger(sel);
    if (btn.isConnected && !btn.disabled && !btn.hidden) btn.focus();
  });
  sel.addEventListener("change", () => syncTrigger(sel));
};

const scanRoot = (root) => {
  if (!(root instanceof Element || root instanceof Document)) return;
  if (root instanceof HTMLSelectElement) enhanceSelect(root);
  else root.querySelectorAll?.("select").forEach(enhanceSelect);
};

const patchSelectProp = (prop) => {
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
  if (!desc?.set || !desc?.get) return;
  Object.defineProperty(HTMLSelectElement.prototype, prop, {
    configurable: true,
    get() { return desc.get.call(this); },
    set(v) { desc.set.call(this, v); queueMicrotask(() => syncTrigger(this)); }
  });
};

const patchOptionSelected = () => {
  const desc = Object.getOwnPropertyDescriptor(HTMLOptionElement.prototype, "selected");
  if (!desc?.set || !desc?.get) return;
  Object.defineProperty(HTMLOptionElement.prototype, "selected", {
    configurable: true,
    get() { return desc.get.call(this); },
    set(v) {
      desc.set.call(this, v);
      const owner = this.closest?.("select");
      if (owner && triggerMap.has(owner)) queueMicrotask(() => syncTrigger(owner));
    }
  });
};

let initialized = false;

/** 将站内全部普通 select 控件统一升级为与主题一致的弹出菜单 */
export const initNiceSelects = () => {
  if (initialized) return;
  initialized = true;
  scanRoot(document.body);
  patchSelectProp("value");
  patchSelectProp("selectedIndex");
  patchOptionSelected();

  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      const targetEl = m.target instanceof Element ? m.target : m.target?.parentElement;
      const ownerSel = targetEl ? targetEl.closest("select") : null;
      if ((m.type === "attributes" || m.type === "characterData") && ownerSel) {
        if (activeState?.sel === ownerSel && m.target !== ownerSel) closeMenu();
        syncTrigger(ownerSel);
      } else if (m.type === "childList") {
        if (ownerSel) {
          if (activeState?.sel === ownerSel) closeMenu();
          syncTrigger(ownerSel);
        }
        m.addedNodes.forEach((n) => scanRoot(n));
        m.removedNodes.forEach((n) => cleanupRemoved(n));
      }
    }
    if (activeState && !activeState.sel.isConnected) closeMenu();
  });
  mo.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["hidden", "disabled", "required", "class", "style", "title", "selected", "label", "aria-label", "data-qtype", "data-qs-tip"]
  });

  document.addEventListener("pointerdown", (e) => {
    if (!activeState) return;
    const inOwnLabel = Boolean(activeState.sel.labels && [...activeState.sel.labels].some((l) => l.contains(e.target)));
    if (!activeState.menu.contains(e.target) && !activeState.btn.contains(e.target) && !inOwnLabel) closeMenu();
  });
  document.addEventListener("reset", (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    queueMicrotask(() => { form.querySelectorAll("select.qs-native-select").forEach(syncTrigger); });
  }, true);
  onOtherPopoverOpen(() => activeState?.menu || null, closeMenu);
  window.addEventListener("resize", () => closeMenu());
  window.visualViewport?.addEventListener("resize", () => closeMenu());
  window.addEventListener("hashchange", () => closeMenu());
  window.addEventListener("scroll", (e) => {
    if (activeState && e.target !== activeState.menu && !activeState.menu.contains(e.target)) closeMenu();
  }, true);
  // 捕获阶段优先拦截 Esc，避免在弹窗内关闭下拉框时误关底层弹窗
  document.addEventListener("keydown", handleMenuKeydown, { capture: true });
};
