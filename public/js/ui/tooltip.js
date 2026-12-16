/**
 * 全站单源头即时悬浮提示（Tooltip）组件。
 *
 * 定位与职责：
 * - 统一接管全站所有 `[data-qs-tip]` 与任意元素的非空 `[title]` 属性，以及带图标按钮
 *   （含 `aria-label` 与简洁按钮文字自动兜底），彻底消除浏览器原生延迟灰框；
 * - 鼠标移入或键盘 `:focus-visible` 聚焦时即刻显示，自动将末尾 `(快捷键)` 渲染为 `<kbd>` 键帽；
 * - 视口防溢出与上下翻转统一复用 `./floating.js` 的 `computeFloatingPos`。
 *
 * 使用示例：
 * - 常规按钮直接写 `title="收藏 (F)"` 或 `data-qs-tip="收藏 (F)"`，`initGlobalTooltips()` 会自动剥离原生 `title`
 *   并为纯图标/纯符号按钮回填 `aria-label`。
 */
import { applyFloatingMotion, bindFloatingDismiss, computeFloatingPos } from "./floating.js";
import { animateOutAndHide, showAnimated } from "./motion.js";

const EXPLICIT_TIP_SEL = "[data-qs-tip], [title]:not([title=\"\"])";
const RICH_HOVER_SKIP_SEL = ".kbd-help-wrap, [data-dp-tip-key], [data-tip-key], [data-hm-tip]";

const AUTO_BTN_SEL = "button, a.qs-btn, a.btn, [role=\"button\"], label.qs-btn, label.btn";
const SKIP_AUTO_TIP_SEL = ".qs-menu-item, .sub-picker-item, .wb-action-row, .note-history-item, .mastery-info, .qs-tab-btn, .qs-seg-btn, .option-item, .sheet-cell, .sheet-dot, .qs-ticker-item, .dropdown-item, .top-nav-btn, .admin-sub-btn, .qs-select-trigger, .qs-date-trigger";
const BADGE_SEL = ".er-top-ans-cnt, .nav-update-badge, .topbar-todo-badge, .qs-tab-cnt, .sub-picker-cnt, .qs-seg-cnt, .notes-tab-dot, kbd";

let initialized = false;
let tipEl = null;
let activeTarget = null;

/**
 * 拆分提示正文与末尾快捷键标记，例如 `"收藏 (F)"` → `{ text: "收藏", kbd: "F" }`。
 * 仅剥离单个键名或标准控制键（`Space`/`Esc`/`Enter`/`Tab`），避免误切 `(TOTP)` 等业务缩写。
 *
 * @param {string} raw - 原始提示文案
 * @returns {{ text: string, kbd: string }} 拆分后的正文与快捷键
 */
export const parseTooltipParts = (raw) => {
  const clean = String(raw || "").trim();
  if (!clean) return { text: "", kbd: "" };
  const m = clean.match(/^(.*?)\s*[（(]([A-Za-z0-9/+\-←→↑↓]|Space|Esc|Enter|Tab)[)）]$/);
  if (m && m[1].trim()) return { text: m[1].trim(), kbd: m[2] };
  return { text: clean, kbd: "" };
};

/**
 * 计算基于锚点视口坐标的防溢出定位（优先下方，下方不足且上方可完整容纳时翻至上方）。
 *
 * @param {DOMRect|{top:number,bottom:number,left:number,width:number}} anchorRect - 触发元素矩形
 * @param {{width?:number,height?:number}} tipRect - 气泡尺寸
 * @param {Window} [win=window] - 可选视口对象（供单测注入）
 * @returns {{ top: number, left: number, placeTop: boolean }}
 */
export const computeTooltipPos = (anchorRect, tipRect, win = window) => {
  const pos = computeFloatingPos(
    anchorRect,
    { width: tipRect.width || 80, height: tipRect.height || 28 },
    { placement: "bottom", align: "center", gap: 8, pad: 10, flipRequireFit: true, win }
  );
  return { top: pos.top, left: pos.left, placeTop: pos.placement === "top" };
};

const ensureTipEl = () => {
  if (tipEl && tipEl.isConnected) return tipEl;
  tipEl = document.createElement("div");
  tipEl.id = "qs-tooltip";
  tipEl.className = "qs-tooltip";
  tipEl.setAttribute("role", "tooltip");
  tipEl.hidden = true;
  document.body.appendChild(tipEl);
  return tipEl;
};

const PURE_SYMBOL_RE = /^[×✕+−\-＋－·…⋯⋮≡☰○●•!?←→↑↓▲▼◀▶▴▾◂▸★☆✓✔✗✘◧◨◩◪◫]+$/;

const extractVisibleText = (el) => {
  if (!el || typeof el.cloneNode !== "function") return "";
  const clone = el.cloneNode(true);
  clone.querySelectorAll?.(BADGE_SEL).forEach((n) => n.remove());
  const text = String(clone.textContent || "").replace(/\s+/g, " ").trim();
  if (!text || PURE_SYMBOL_RE.test(text)) return "";
  return text;
};

const extractCompactButtonText = (el) => {
  const text = extractVisibleText(el);
  return text.length <= 24 ? text : "";
};

/**
 * 按 `title` > `data-qs-tip` > `aria-label` > 带图标按钮自身紧凑文案的优先级解析目标提示文案。
 *
 * @param {Element|null} el - 目标节点
 * @returns {string} 解析后的提示文案（无提示时返回空串）
 */
export const readTooltipText = (el) => {
  if (!el) return "";
  const nativeTitle = el.getAttribute?.("title");
  if (nativeTitle) {
    if (el.dataset) el.dataset.qsTip = nativeTitle;
    el.removeAttribute?.("title");
    return String(nativeTitle).trim();
  }
  const stored = String(el.dataset?.qsTip || "").trim();
  if (stored) return stored;
  const aria = String(el.getAttribute?.("aria-label") || "").trim();
  if (aria) return aria;
  if (el.querySelector?.("svg")) return extractCompactButtonText(el);
  return "";
};

const hideTooltip = () => {
  activeTarget = null;
  if (!tipEl) return;
  tipEl.classList.remove("is-visible");
  animateOutAndHide(tipEl, {
    leavingClass: "is-leaving",
    timeoutMs: 100,
    onDone: () => tipEl?.classList?.remove?.("is-top")
  });
};

const showTooltip = (target) => {
  if (!target || !target.isConnected) return hideTooltip();
  const raw = readTooltipText(target);
  if (!raw) return hideTooltip();
  const el = ensureTipEl();
  const { text, kbd } = parseTooltipParts(raw);
  el.textContent = "";
  const textSpan = document.createElement("span");
  textSpan.textContent = text;
  el.appendChild(textSpan);
  if (kbd) {
    const kbdEl = document.createElement("kbd");
    kbdEl.textContent = kbd;
    el.appendChild(kbdEl);
  }
  activeTarget = target;
  showAnimated(el);
  el.classList.remove("is-visible", "is-top");
  const pos = computeTooltipPos(target.getBoundingClientRect(), el.getBoundingClientRect());
  el.style.top = `${pos.top}px`;
  el.style.left = `${pos.left}px`;
  el.classList.toggle("is-top", pos.placeTop);
  applyFloatingMotion(el, {
    placement: pos.placeTop ? "top" : "bottom",
    transformOrigin: `${pos.placeTop ? "bottom" : "top"} center`
  }, { align: "center", distance: 4 });
  requestAnimationFrame(() => {
    if (activeTarget === target && !el.hidden) el.classList.add("is-visible");
  });
};

const isEligibleAutoBtn = (btn) => {
  if (!btn || btn.disabled || btn.getAttribute?.("aria-disabled") === "true") return false;
  if (btn.matches?.(SKIP_AUTO_TIP_SEL)) return false;
  if (btn.getAttribute?.("aria-label")) return true;
  return Boolean(btn.querySelector?.("svg"));
};

const resolveTipTarget = (node) => {
  if (!node || typeof node.closest !== "function") return null;
  if (node.closest(RICH_HOVER_SKIP_SEL)) return null;
  const explicit = node.closest(EXPLICIT_TIP_SEL);
  if (explicit) {
    if (explicit.classList?.contains("recite-blur-mask") && explicit.classList.contains("is-revealed")) return null;
    if (explicit.classList?.contains("is-open") && explicit.matches?.(".qs-select-trigger, .qs-date-trigger")) return null;
    return explicit;
  }
  const autoBtn = node.closest(AUTO_BTN_SEL);
  return isEligibleAutoBtn(autoBtn) ? autoBtn : null;
};

const DISABLED_TIP_SEL = ":scope > :disabled[data-qs-tip]";

/**
 * 检索直接子元素中位于指定坐标下且带显式提示的禁用控件（弥补浏览器不对 `:disabled` 派发 `pointerover` 的限制）。
 *
 * @param {Element|null} container - 宿主容器节点
 * @param {number} clientX - 指针视口横坐标
 * @param {number} clientY - 指针视口纵坐标
 * @returns {Element|null} 命中的禁用控件或 `null`
 */
export const findDisabledTipAtPoint = (container, clientX, clientY) => {
  if (!container || typeof container.querySelectorAll !== "function") return null;
  const nodes = container.querySelectorAll(DISABLED_TIP_SEL);
  for (const el of nodes) {
    if (!el.dataset?.qsTip || el.closest?.(RICH_HOVER_SKIP_SEL)) continue;
    if (typeof getComputedStyle === "function" && getComputedStyle(el)?.visibility === "hidden") continue;
    const r = el.getBoundingClientRect?.();
    if (!r || r.width <= 0 || r.height <= 0) continue;
    if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return el;
  }
  return null;
};

const ICON_BTN_A11Y_SEL = 'button, a, [role="button"], input[type="checkbox"], input[type="radio"]';

/**
 * 迁移并移除单个元素的原生 `title` 至 `data-qs-tip`，对纯图标/纯符号按钮自动回填无障碍 `aria-label`。
 *
 * @param {Element|null} el - 待处理节点
 */
export const stripOneTitle = (el) => {
  if (!el || el.tagName === "IFRAME") return;
  const raw = el.getAttribute?.("title");
  if (raw === null || raw === undefined) return;
  const trimmed = String(raw).trim();
  if (trimmed) {
    const inRichHover = Boolean(el.closest?.(RICH_HOVER_SKIP_SEL));
    if (!inRichHover && el.dataset) el.dataset.qsTip = trimmed;
    const canSyncAria = !el.getAttribute?.("aria-label") || el.dataset?.qsAutoAria === "1";
    if (!inRichHover && el.matches?.(ICON_BTN_A11Y_SEL) && canSyncAria && !extractVisibleText(el)) {
      const a11yText = parseTooltipParts(trimmed).text || trimmed;
      el.setAttribute?.("aria-label", a11yText);
      if (el.dataset) el.dataset.qsAutoAria = "1";
    }
  } else {
    if (el.dataset && "qsTip" in el.dataset) delete el.dataset.qsTip;
    if (el.dataset?.qsAutoAria === "1") {
      el.removeAttribute?.("aria-label");
      delete el.dataset.qsAutoAria;
    }
  }
  el.removeAttribute?.("title");
  if (activeTarget === el && tipEl && !tipEl.hidden) {
    if (trimmed && !el.closest?.(RICH_HOVER_SKIP_SEL)) showTooltip(el);
    else hideTooltip();
  }
};

const stripNativeTitles = (root) => {
  if (!(root instanceof Element || root instanceof Document)) return;
  if (root instanceof Element && root.hasAttribute("title")) stripOneTitle(root);
  root.querySelectorAll?.("[title]").forEach(stripOneTitle);
};

const bindPointerListeners = () => {
  let watchDisabledHost = null;
  const isDisabledEl = (el) => Boolean(el && (el.disabled || el.matches?.(":disabled")));
  const syncDisabledWatch = (node) => {
    watchDisabledHost = node instanceof Element && node.querySelector?.(DISABLED_TIP_SEL) ? node : null;
  };
  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    syncDisabledWatch(e.target);
    const hitDisabled = watchDisabledHost ? findDisabledTipAtPoint(watchDisabledHost, e.clientX, e.clientY) : null;
    const target = hitDisabled || resolveTipTarget(e.target);
    if (!target) { if (activeTarget) hideTooltip(); return; }
    if (target === activeTarget) return;
    showTooltip(target);
  }, { passive: true });
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    if (watchDisabledHost && !watchDisabledHost.isConnected) watchDisabledHost = null;
    const activeDis = isDisabledEl(activeTarget);
    if (!watchDisabledHost && !activeDis) return;
    const host = watchDisabledHost || activeTarget?.parentElement;
    const hit = host ? findDisabledTipAtPoint(host, e.clientX, e.clientY) : null;
    if (hit) {
      if (hit !== activeTarget) showTooltip(hit);
    } else if (activeDis) {
      const fallback = resolveTipTarget(e.target);
      if (fallback) showTooltip(fallback);
      else hideTooltip();
    }
  }, { passive: true });
  document.addEventListener("pointerout", (e) => {
    const rel = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (watchDisabledHost && (!rel || !watchDisabledHost.contains(rel))) watchDisabledHost = null;
    if (!activeTarget) return;
    if (rel && activeTarget.contains(rel)) return;
    const next = resolveTipTarget(rel);
    if (next) showTooltip(next);
    else hideTooltip();
  }, { passive: true });
};

/**
 * 全局初始化单源头即时 Tooltip 监听（由 `native-controls.js` 启动时幂等调用一次）。
 */
export const initGlobalTooltips = () => {
  if (initialized || typeof document === "undefined") return;
  initialized = true;
  stripNativeTitles(document.body);

  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "attributes" && m.target instanceof Element) stripOneTitle(m.target);
      else if (m.type === "childList") m.addedNodes.forEach((n) => stripNativeTitles(n));
    }
  });
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["title"] });

  bindPointerListeners();
  document.addEventListener("focusin", (e) => {
    const target = resolveTipTarget(e.target);
    if (target && target.matches?.(":focus-visible")) showTooltip(target);
  });
  document.addEventListener("focusout", hideTooltip);
  document.addEventListener("pointerdown", hideTooltip, { capture: true, passive: true });
  document.addEventListener("keydown", hideTooltip, { capture: true, passive: true });
  window.addEventListener("qs:route-changed", hideTooltip);
  bindFloatingDismiss({
    isOpen: () => Boolean(activeTarget || (tipEl && !tipEl.hidden && !tipEl.classList?.contains?.("is-leaving"))),
    getPopover: () => tipEl,
    onClose: hideTooltip,
    pointerOutside: false,
    escape: false,
    hashchange: false,
    scroll: true,
    resize: true,
    blur: true,
    popoverMutex: true
  });
};
