/**
 * 全站单源头自定义下拉选单接管器（Nice Select）。
 *
 * 定位与职责：
 * - 自动接管页面中所有普通单选 `<select>`（跳过 `multiple`、`size > 1` 或带 `data-native-select` 属性者）；
 * - 保留原生 `<select>` 于 DOM 中承接表单提交、`.value` 读写与 `input`/`change` 事件，确保 100% 向后兼容；
 * - 浮层定位与互斥收起复用 `./floating.js`，样式/无障碍同步与 `MutationObserver` 复用 `./control-enhancer.js`。
 *
 * 使用示例：
 * - 业务页面正常书写 `<select id="my-sel">...</select>` 即可自动接管，无需手写初始化；
 * - 如个别特殊场景需强制保留原生选择器，添加 `data-native-select` 属性即可跳过。
 */
import {
  bindNativeProxyEvents,
  createControlObserver,
  createTriggerCleanup,
  ensureTriggerMounted,
  hideNativeControl,
  isTargetInOwnLabels,
  patchPrototypeProperty,
  syncTriggerCommon
} from "./control-enhancer.js";
import { applyFloatingMotion, bindFloatingDismiss, computeFloatingPos, getViewportRect } from "./floating.js";
import { animateOutAndRemove } from "./motion.js";
import { notifyPopoverOpen } from "./surfaces.js";

const CHEVRON_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;opacity:.62;"><polyline points="6 9 12 15 18 9"></polyline></svg>';
const CHECK_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;"><polyline points="20 6 9 17 4 12"></polyline></svg>';

const triggerMap = new WeakMap();
let activeState = null;
let initialized = false;

const isTargetSelect = (sel) =>
  sel instanceof HTMLSelectElement && !sel.multiple && Number(sel.size || 0) <= 1 && sel.dataset.nativeSelect === undefined;

const syncTrigger = (sel) => {
  const btn = triggerMap.get(sel);
  if (!btn) return;
  const opt = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
  const label = opt ? opt.textContent.trim() : "请选择";
  const labelEl = btn.firstElementChild;
  if (labelEl) labelEl.textContent = label;

  const { disabled, hidden } = syncTriggerCommon(sel, btn, {
    baseClass: "qs-select-trigger",
    nativeClass: "qs-native-select",
    extraClasses: activeState?.sel === sel ? ["is-open"] : [],
    fallbackAriaLabel: label
  });
  if (activeState?.sel === sel && (disabled || hidden)) closeMenu();
  if (sel.dataset?.qtype !== undefined) btn.dataset.qtype = sel.dataset.qtype;
  else delete btn.dataset.qtype;
};

const closeMenu = ({ restoreFocus = false } = {}) => {
  if (!activeState) return;
  const { menu, sel, btn } = activeState;
  activeState = null;
  animateOutAndRemove(menu, { timeoutMs: 120 });
  if (sel.isConnected) syncTrigger(sel);
  btn?.setAttribute("aria-expanded", "false");
  if (restoreFocus && btn?.isConnected) btn.focus();
};

const positionMenu = (btn, menu) => {
  const rect = btn.getBoundingClientRect();
  const { width: vw } = getViewportRect();
  const pad = 10;
  const minW = Math.min(Math.max(Math.round(rect.width), 148), vw - pad * 2);
  const maxW = Math.min(360, vw - pad * 2);
  menu.style.minWidth = `${minW}px`;
  menu.style.maxWidth = `${maxW}px`;
  const popW = Math.min(maxW, Math.max(minW, Math.ceil(menu.offsetWidth || minW)));
  menu.style.width = `${popW}px`;
  const naturalH = Math.min(296, menu.scrollHeight || 180);
  const pos = computeFloatingPos(rect, { width: popW, height: naturalH }, {
    placement: "bottom",
    align: "start",
    gap: 6,
    pad,
    maxHeight: 296,
    minHeight: 96
  });
  menu.style.maxHeight = `${pos.maxHeight}px`;
  menu.style.top = `${pos.top}px`;
  menu.style.left = `${pos.left}px`;
  applyFloatingMotion(menu, pos, { align: "start" });
};

const scrollOptionIntoList = (listEl, el, { center = false } = {}) => {
  if (!listEl || !el) return;
  const top = el.offsetTop;
  const bottom = top + el.offsetHeight;
  if (center) {
    listEl.scrollTop = Math.max(0, top - Math.round((listEl.clientHeight - el.offsetHeight) / 2));
    return;
  }
  if (top < listEl.scrollTop) listEl.scrollTop = top;
  else if (bottom > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = bottom - listEl.clientHeight;
};

const syncActiveOption = ({ scroll = false, center = false } = {}) => {
  if (!activeState) return;
  const { items, activeIdx, listEl } = activeState;
  items.forEach((it, idx) => it.el.classList.toggle("is-active", idx === activeIdx));
  if (scroll) scrollOptionIntoList(listEl, items[activeIdx]?.el, { center });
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

const appendSelectOption = (menu, sel, items, opt, groupDisabled = false) => {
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
      if (activeState) { activeState.activeIdx = idx; syncActiveOption({ scroll: false }); }
    });
  }
  item.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    commitOption(sel, opt);
  });
  menu.appendChild(item);
};

const populateSelectMenu = (menu, sel, items) => {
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
      [...child.children].forEach((o) => { if (o.tagName === "OPTION") appendSelectOption(menu, sel, items, o, grpDis); });
    } else if (child.tagName === "OPTION") {
      appendSelectOption(menu, sel, items, child);
    }
  });
};

const attachMenuSearch = (menu, listEl, items) => {
  const wrap = document.createElement("div");
  wrap.className = "qs-select-search-wrap";
  const inp = document.createElement("input");
  inp.type = "search";
  inp.className = "qs-select-search";
  inp.placeholder = "输入关键词筛选...";
  inp.setAttribute("aria-label", "筛选下拉选项");
  wrap.appendChild(inp);
  menu.prepend(wrap);
  const groups = [...listEl.querySelectorAll(".qs-select-group")];
  const emptyTip = document.createElement("div");
  emptyTip.className = "qs-select-empty";
  emptyTip.textContent = "无匹配项";
  emptyTip.hidden = true;
  listEl.appendChild(emptyTip);
  inp.addEventListener("input", () => {
    const q = inp.value.trim().toLowerCase();
    let visCount = 0;
    for (const it of items) {
      const grpTxt = it.opt.parentElement?.tagName === "OPTGROUP" ? (it.opt.parentElement.label || "") : "";
      const hit = !q || `${it.opt.textContent} ${grpTxt}`.toLowerCase().includes(q);
      it.el.hidden = !hit;
      if (hit) visCount += 1;
    }
    for (const g of groups) {
      let sib = g.nextElementSibling;
      let any = false;
      while (sib && !sib.classList.contains("qs-select-group") && !sib.classList.contains("qs-select-empty")) {
        if (!sib.hidden) { any = true; break; }
        sib = sib.nextElementSibling;
      }
      g.hidden = !any;
    }
    emptyTip.hidden = visCount > 0;
    listEl.scrollTop = 0;
  });
  wrap.addEventListener("click", (e) => e.stopPropagation());
  requestAnimationFrame(() => { if (document.body.contains(inp)) inp.focus({ preventScroll: true }); });
};

const openMenu = (sel, btn) => {
  if (activeState?.sel === sel) return closeMenu();
  closeMenu();
  if (sel.disabled || !sel.options.length) return;

  const menu = document.createElement("div");
  menu.className = "dropdown-menu qs-select-menu";
  menu.setAttribute("role", "listbox");
  const listEl = document.createElement("div");
  listEl.className = "qs-select-list";
  const items = [];
  populateSelectMenu(listEl, sel, items);
  menu.appendChild(listEl);
  if (sel.dataset.searchable !== "0" && (sel.dataset.searchable === "1" || sel.options.length >= 25)) attachMenuSearch(menu, listEl, items);

  notifyPopoverOpen(menu, btn);
  document.body.appendChild(menu);
  const selIdx = items.findIndex((it) => it.opt.selected);
  activeState = { sel, btn, menu, listEl, items, activeIdx: selIdx >= 0 ? selIdx : 0 };
  btn.setAttribute("aria-expanded", "true");
  syncTrigger(sel);
  positionMenu(btn, menu);
  syncActiveOption({ scroll: true, center: true });
};

const handleMenuKeydown = (e) => {
  if (!activeState) return;
  const { items, sel } = activeState;
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); closeMenu({ restoreFocus: true }); return; }
  if (e.key === "Tab") { closeMenu(); return; }
  // WHY: 当所有选项都被禁用时，拦截 Enter/Space 避免在表单中误触发表单提交
  if (!items.length) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); closeMenu({ restoreFocus: true }); }
    return;
  }
  const inSearch = e.target?.classList?.contains?.("qs-select-search");
  if (inSearch && (e.key === " " || e.key === "Home" || e.key === "End")) return;
  if (e.key === "ArrowDown") {
    e.preventDefault(); e.stopPropagation();
    activeState.activeIdx = (activeState.activeIdx + 1) % items.length;
    syncActiveOption({ scroll: true });
  } else if (e.key === "ArrowUp") {
    e.preventDefault(); e.stopPropagation();
    activeState.activeIdx = (activeState.activeIdx - 1 + items.length) % items.length;
    syncActiveOption({ scroll: true });
  } else if (e.key === "Home") {
    e.preventDefault(); e.stopPropagation();
    activeState.activeIdx = 0;
    syncActiveOption({ scroll: true });
  } else if (e.key === "End") {
    e.preventDefault(); e.stopPropagation();
    activeState.activeIdx = items.length - 1;
    syncActiveOption({ scroll: true });
  } else if (e.key === "Enter" || e.key === " ") {
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    const cur = inSearch ? items.find((it) => !it.el.hidden) : items[activeState.activeIdx];
    if (cur) commitOption(sel, cur.opt);
  }
};

const cleanupRemoved = createTriggerCleanup(triggerMap, "select.qs-native-select", (n) => n instanceof HTMLSelectElement);

const enhanceSelect = (sel) => {
  if (!isTargetSelect(sel)) return;
  const existing = triggerMap.get(sel);
  if (existing) {
    ensureTriggerMounted(sel, existing);
    return syncTrigger(sel);
  }
  const btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = `<span class="qs-select-label"></span>${CHEVRON_SVG}`;
  hideNativeControl(sel, "qs-native-select");
  sel.after(btn);
  triggerMap.set(sel, btn);
  syncTrigger(sel);
  if (document.activeElement === sel && !btn.disabled && !btn.hidden) btn.focus();

  btn.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    openMenu(sel, btn);
  });
  btn.addEventListener("keydown", (e) => {
    if (activeState?.sel === sel) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openMenu(sel, btn);
    }
  });
  bindNativeProxyEvents(sel, btn, { onSync: syncTrigger, onOpen: openMenu });
};

/**
 * 全局初始化单源头下拉选单接管器（由 `native-controls.js` 启动时幂等调用一次）。
 */
export const initNiceSelects = () => {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  patchPrototypeProperty(HTMLSelectElement.prototype, "value", (el) => syncTrigger(el), (el) => triggerMap.has(el));
  patchPrototypeProperty(HTMLSelectElement.prototype, "selectedIndex", (el) => syncTrigger(el), (el) => triggerMap.has(el));
  patchPrototypeProperty(HTMLOptionElement.prototype, "selected", (opt) => {
    const owner = opt.closest?.("select");
    if (owner && triggerMap.has(owner)) syncTrigger(owner);
  });

  createControlObserver({
    selector: "select",
    match: isTargetSelect,
    enhance: enhanceSelect,
    cleanup: cleanupRemoved,
    characterData: true,
    attributeFilter: ["hidden", "disabled", "required", "class", "style", "title", "selected", "label", "aria-label", "data-qtype", "data-qs-tip"],
    nativeSelector: "select.qs-native-select",
    onFormReset: syncTrigger,
    onMutation: (m) => {
      const targetEl = m.target instanceof Element ? m.target : m.target?.parentElement;
      const ownerSel = targetEl ? targetEl.closest("select") : null;
      if (!ownerSel) return;
      if (m.type === "attributes" || m.type === "characterData") {
        // WHY: 展开态下子 option/optgroup 发生变更时先收起旧菜单，防止界面展示过期的选项列表
        if (activeState?.sel === ownerSel && m.target !== ownerSel) closeMenu();
        syncTrigger(ownerSel);
      } else if (m.type === "childList") {
        if (activeState?.sel === ownerSel) closeMenu();
        syncTrigger(ownerSel);
      }
    },
    onAfterBatch: () => {
      if (activeState && !activeState.sel.isConnected) closeMenu();
    }
  });

  bindFloatingDismiss({
    isOpen: () => Boolean(activeState),
    getPopover: () => activeState?.menu || null,
    getAnchor: () => activeState?.btn || null,
    isInside: (target) => isTargetInOwnLabels(activeState?.sel, target),
    onClose: () => closeMenu(),
    escape: false
  });
  // 捕获阶段统一接管方向键/回车/Esc，避免弹窗内按 Esc 时穿透关闭底层弹窗
  document.addEventListener("keydown", handleMenuKeydown, { capture: true });
};
