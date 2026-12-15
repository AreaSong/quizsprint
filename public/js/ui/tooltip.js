/**
 * 全站单源头即时悬浮提示（Tooltip）组件。
 * 自动接管 button/a 的 title 与任意 [data-qs-tip] 元素，消除浏览器原生 1s 延迟灰框，
 * 鼠标移入或键盘 :focus-visible 聚焦时即刻显示，并自动将末尾 `(快捷键)` 渲染为键帽。
 */
const TIP_SELECTOR = "[data-qs-tip], button[title], a[title], [role=\"button\"][title]";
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

const readTipText = (el) => {
  if (!el) return "";
  const nativeTitle = el.getAttribute("title");
  if (nativeTitle) {
    el.dataset.qsTip = nativeTitle;
    el.removeAttribute("title");
  }
  return String(el.dataset.qsTip || "").trim();
};

const hideTooltip = () => {
  activeTarget = null;
  if (!tipEl) return;
  tipEl.classList.remove("is-visible", "is-top");
  tipEl.hidden = true;
};

const showTooltip = (target) => {
  if (!target || !target.isConnected) return hideTooltip();
  const raw = readTipText(target);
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

const resolveTipTarget = (node) => {
  const hit = node?.closest?.(TIP_SELECTOR);
  if (!hit || hit.disabled || hit.getAttribute("aria-disabled") === "true") return null;
  if (hit.closest?.(".kbd-help-wrap")) return null;
  return hit;
};

/** 全局挂载单源头即时 Tooltip 监听（在 app.js 启动时调用一次） */
export const initGlobalTooltips = () => {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const target = resolveTipTarget(e.target);
    if (!target) { if (activeTarget && !activeTarget.contains(e.target)) hideTooltip(); return; }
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
};
