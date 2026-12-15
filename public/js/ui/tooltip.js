/**
 * 全站单源头即时悬浮提示（Tooltip）组件。
 * 统一接管全站所有 [data-qs-tip] 与任意元素的非空 [title] 属性，以及全部带图标按钮（含 aria-label 与简洁按钮文字自动兜底），
 * 消除浏览器原生延迟灰框，鼠标移入或键盘 :focus-visible 聚焦时即刻显示，并自动将末尾 `(快捷键)` 渲染为键帽。
 */
const EXPLICIT_TIP_SEL = "[data-qs-tip], [title]:not([title=\"\"])";
const RICH_HOVER_SKIP_SEL = ".kbd-help-wrap, [data-dp-tip-key], [data-tip-key], [data-hm-tip]";

const AUTO_BTN_SEL = "button, a.qs-btn, a.btn, [role=\"button\"], label.qs-btn";
const SKIP_AUTO_TIP_SEL = ".qs-menu-item, .sub-picker-item, .wb-action-row, .note-history-item, .mastery-info, .qs-tab-btn, .qs-seg-btn, .option-item, .sheet-cell, .sheet-dot, .qs-ticker-item, .dropdown-item, .top-nav-btn, .admin-sub-btn, .qs-select-trigger, .qs-date-trigger";
const BADGE_SEL = ".er-top-ans-cnt, .nav-update-badge, .topbar-todo-badge, .qs-tab-cnt, .sub-picker-cnt, .qs-seg-cnt, .notes-tab-dot, kbd";

let initialized = false;
let tipEl = null;
let activeTarget = null;

/** 拆分提示正文与末尾快捷键标记，例如 "收藏 (F)" -> { text: "收藏", kbd: "F" } */
export const parseTooltipParts = (raw) => {
  const clean = String(raw || "").trim();
  if (!clean) return { text: "", kbd: "" };
  const m = clean.match(/^(.*?)\s*[（(]([A-Za-z0-9/+\-←→↑↓]|Space|Esc|Enter|Tab)[)）]$/);
  if (m && m[1].trim()) return { text: m[1].trim(), kbd: m[2] };
  return { text: clean, kbd: "" };
};

/** 计算基于锚点视口坐标的防溢出定位（优先下方，不足则翻至上方） */
export const computeTooltipPos = (anchorRect, tipRect, win = window) => {
  const pad = 10;
  const gap = 8;
  const vw = win.innerWidth;
  const vh = win.innerHeight;
  const tw = tipRect.width || 80;
  const th = tipRect.height || 28;
  const spaceBelow = vh - anchorRect.bottom - gap - pad;
  const placeTop = spaceBelow < th && anchorRect.top - gap - pad >= th;
  const top = placeTop
    ? Math.max(pad, anchorRect.top - gap - th)
    : Math.min(vh - pad - th, anchorRect.bottom + gap);
  const idealLeft = anchorRect.left + (anchorRect.width - tw) / 2;
  const left = Math.max(pad, Math.min(vw - pad - tw, idealLeft));
  return { top: Math.round(top), left: Math.round(left), placeTop };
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

const PURE_SYMBOL_RE = /^[×✕+−\-＋－·…⋯•!?←→↑↓▲▼◀▶▴▾◂▸★☆✓✔✗✘]+$/;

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

/** 统一解析目标元素的提示文案（title > data-qs-tip > aria-label > 带图标按钮自身紧凑文案） */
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
  tipEl.classList.remove("is-visible", "is-top");
  tipEl.hidden = true;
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
  el.classList.remove("is-visible", "is-top");
  el.hidden = false;
  const pos = computeTooltipPos(target.getBoundingClientRect(), el.getBoundingClientRect());
  el.style.top = `${pos.top}px`;
  el.style.left = `${pos.left}px`;
  el.classList.toggle("is-top", pos.placeTop);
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
  if (explicit && !explicit.disabled && explicit.getAttribute?.("aria-disabled") !== "true") {
    if (explicit.classList?.contains("recite-blur-mask") && explicit.classList.contains("is-revealed")) return null;
    if (explicit.classList?.contains("is-open") && explicit.matches?.(".qs-select-trigger, .qs-date-trigger")) return null;
    return explicit;
  }
  const autoBtn = node.closest(AUTO_BTN_SEL);
  return isEligibleAutoBtn(autoBtn) ? autoBtn : null;
};

const ICON_BTN_A11Y_SEL = "button, a, [role=\"button\"]";

/** 迁移并移除单个元素的原生 title，纯图标/纯符号按钮同步回填 aria-label 保障无障碍 */
export const stripOneTitle = (el) => {
  if (!el || el.tagName === "IFRAME") return;
  const raw = el.getAttribute?.("title");
  if (raw === null || raw === undefined) return;
  const trimmed = String(raw).trim();
  if (trimmed) {
    const inRichHover = Boolean(el.closest?.(RICH_HOVER_SKIP_SEL));
    if (!inRichHover && el.dataset) el.dataset.qsTip = trimmed;
    if (!inRichHover && el.matches?.(ICON_BTN_A11Y_SEL) && !el.getAttribute?.("aria-label") && !extractVisibleText(el)) {
      const a11yText = parseTooltipParts(trimmed).text || trimmed;
      el.setAttribute?.("aria-label", a11yText);
    }
  } else if (el.dataset && "qsTip" in el.dataset) {
    delete el.dataset.qsTip;
  }
  el.removeAttribute?.("title");
};

const stripNativeTitles = (root) => {
  if (!(root instanceof Element || root instanceof Document)) return;
  if (root instanceof Element && root.hasAttribute("title")) stripOneTitle(root);
  root.querySelectorAll?.("[title]").forEach(stripOneTitle);
};

/** 全局挂载单源头即时 Tooltip 监听（在 app.js 启动时调用一次） */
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

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const target = resolveTipTarget(e.target);
    if (!target) { if (activeTarget) hideTooltip(); return; }
    if (target === activeTarget) return;
    showTooltip(target);
  }, { passive: true });

  document.addEventListener("pointerout", (e) => {
    if (!activeTarget) return;
    if (e.relatedTarget && activeTarget.contains(e.relatedTarget)) return;
    const next = resolveTipTarget(e.relatedTarget);
    if (next) showTooltip(next);
    else hideTooltip();
  }, { passive: true });

  document.addEventListener("focusin", (e) => {
    const target = resolveTipTarget(e.target);
    if (target && target.matches?.(":focus-visible")) showTooltip(target);
  });
  document.addEventListener("focusout", hideTooltip);
  document.addEventListener("pointerdown", hideTooltip, { capture: true, passive: true });
  document.addEventListener("keydown", hideTooltip, { capture: true, passive: true });
  window.addEventListener("scroll", hideTooltip, { capture: true, passive: true });
  window.addEventListener("resize", hideTooltip, { passive: true });
  window.addEventListener("blur", hideTooltip);
  window.addEventListener("qs:route-changed", hideTooltip);
  document.addEventListener("qs:popover-open", hideTooltip);
};
