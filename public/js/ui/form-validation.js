/**
 * 全站单源头原生表单校验接管器（Global Form Validation）。
 *
 * 定位与职责：
 * - 捕获阶段拦截全站 `<form>` 的 `invalid` 事件并屏蔽浏览器原生气泡；
 * - 提取字段中文名称并输出友好中文提示（通过 `showToast`），自动展开祖先折叠 `<details>`，
 *   对已隐藏原生控件（`nice-select` / `date-picker`）自动聚焦到可见触发按钮并联动 `.is-invalid` 红框。
 *
 * 使用示例：
 * - 由 `native-controls.js` 启动时统一挂载一次 `initGlobalFormValidation()`，业务表单正常使用原生
 *   `required` / `min` / `max` / `minlength` / `pattern` 即可获得统一中文校验反馈。
 */
import { showToast } from "../api.js";
import { prefersReducedMotion } from "./motion.js";

/** 已隐藏的原生接管控件类名与其对应的可见触发器类名（新增接管器时仅需追加此处单源头表） */
const NATIVE_CONTROL_CLASSES = ["qs-native-select", "qs-native-date"];
const TRIGGER_CONTROL_CLASSES = ["qs-select-trigger", "qs-date-trigger"];
const TRIGGER_EXCLUDE_SEL = `input, select, textarea, button, datalist, ${TRIGGER_CONTROL_CLASSES.map((c) => `.${c}`).join(", ")}, .muted-text`;

let initialized = false;
let notifiedInTick = false;

const extractLabelText = (lbl) => {
  if (!lbl || typeof lbl.cloneNode !== "function") return "";
  const clone = lbl.cloneNode(true);
  clone.querySelectorAll?.(TRIGGER_EXCLUDE_SEL).forEach((n) => n.remove());
  const txt = String(clone.textContent || "").replace(/\s+/g, " ").replace(/[：:*（(].*$/, "").trim();
  return txt && txt.length <= 24 ? txt : "";
};

/**
 * 按 `aria-label` → 包裹 `<label>` → `label[for]` → `placeholder` 优先级提取表单控件的可读中文名称。
 *
 * @param {HTMLElement|null} el - 目标表单控件
 * @returns {string} 提取到的字段标签（无法识别时返回空串）
 */
export const readFieldLabel = (el) => {
  if (!el) return "";
  const aria = String(el.getAttribute?.("aria-label") || "").trim();
  if (aria) return aria;
  const wrapText = extractLabelText(el.closest?.("label"));
  if (wrapText) return wrapText;
  const id = String(el.id || el.getAttribute?.("id") || "").trim();
  if (id && typeof document !== "undefined" && typeof document.querySelector === "function") {
    const safeId = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(id) : id.replace(/["\\]/g, "\\$&");
    const forText = extractLabelText(document.querySelector(`label[for="${safeId}"]`));
    if (forText) return forText;
  }
  const ph = String(el.getAttribute?.("placeholder") || "").trim();
  if (ph && ph.length <= 24) return ph;
  return "";
};

/**
 * 将浏览器 Constraint Validation 校验状态转换为友好的中文提示文案。
 *
 * @param {HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement|null} el - 触发 `invalid` 的表单控件
 * @returns {string} 中文错误提示文案
 */
export const formatValidityMessage = (el) => {
  const v = el?.validity;
  const name = readFieldLabel(el);
  const tag = name ? `「${name}」` : "该项";
  if (!v) return `${tag}填写不符合要求`;
  if (v.valueMissing) {
    const isPick = el.tagName === "SELECT" || ["checkbox", "radio", "date", "datetime-local", "time", "month", "week", "file"].includes(el.type);
    return isPick ? `请选择${tag}` : `请填写${tag}`;
  }
  if (v.typeMismatch) {
    if (el.type === "url") return `${tag}请输入有效网址（以 http:// 或 https:// 开头）`;
    if (el.type === "email") return `${tag}请输入有效的邮箱地址`;
    return `${tag}格式不正确`;
  }
  const fmtBound = (raw) => (el.type === "datetime-local" ? String(raw || "").replace("T", " ") : String(raw || ""));
  if (v.rangeUnderflow) return `${tag}不能小于 ${fmtBound(el.min)}`;
  if (v.rangeOverflow) return `${tag}不能大于 ${fmtBound(el.max)}`;
  if (v.stepMismatch) return el.step && el.step !== "any" ? `${tag}需按 ${el.step} 的步长填写` : `${tag}数值步长不符合要求`;
  if (v.tooShort) return `${tag}至少需要 ${el.minLength} 个字符`;
  if (v.tooLong) return `${tag}不能超过 ${el.maxLength} 个字符`;
  if (v.patternMismatch) return `${tag}格式不符合要求`;
  if (v.badInput) return `${tag}输入内容无效`;
  return String(el.validationMessage || `${tag}输入内容不符合要求`).trim();
};

/**
 * 若无效字段已被自研触发器替代（select/date），解析并返回用户可见的触发按钮以承接聚焦与红框。
 *
 * @param {HTMLElement|null} el - 原生表单控件
 * @returns {HTMLElement|null} 可见聚焦目标
 */
export const resolveVisibleFocusTarget = (el) => {
  if (!el) return null;
  const cls = el.classList;
  if (NATIVE_CONTROL_CLASSES.some((c) => cls?.contains(c))) {
    const next = el.nextElementSibling;
    if (next && TRIGGER_CONTROL_CLASSES.some((c) => next.classList?.contains(c))) return next;
  }
  return el;
};

/**
 * 若无效字段位于折叠收起的 `<details>` 内，自动展开所有祖先 `<details>` 确保可见可聚焦。
 *
 * @param {HTMLElement|null} el - 目标节点
 */
export const expandAncestorDetails = (el) => {
  let cur = el?.parentElement || null;
  while (cur) {
    if (cur.tagName === "DETAILS" && !cur.open) cur.open = true;
    cur = cur.parentElement || null;
  }
};

const invalidCleanups = new WeakMap();

const markInvalidVisual = (sourceEl, targetEl) => {
  const targets = [targetEl, sourceEl !== targetEl ? sourceEl : null].filter((n) => n?.classList);
  if (!targets.length) return;
  if (sourceEl && invalidCleanups.has(sourceEl)) invalidCleanups.get(sourceEl)();
  if (!prefersReducedMotion()) void targetEl?.offsetWidth;
  targets.forEach((n) => n.classList.add("is-invalid"));
  let tid = null;
  const clear = () => {
    if (tid != null) { clearTimeout(tid); tid = null; }
    sourceEl?.removeEventListener?.("input", clear);
    sourceEl?.removeEventListener?.("change", clear);
    targets.forEach((n) => n.classList.remove("is-invalid"));
    if (sourceEl && invalidCleanups.get(sourceEl) === clear) invalidCleanups.delete(sourceEl);
  };
  sourceEl?.addEventListener?.("input", clear);
  sourceEl?.addEventListener?.("change", clear);
  tid = setTimeout(clear, 3200);
  if (sourceEl) invalidCleanups.set(sourceEl, clear);
};

/**
 * 全局初始化单源头表单校验接管器（由 `native-controls.js` 启动时幂等调用一次）。
 */
export const initGlobalFormValidation = () => {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  document.addEventListener("invalid", (e) => {
    const el = e.target;
    if (!el || typeof el !== "object") return;
    e.preventDefault();
    if (notifiedInTick) return;
    notifiedInTick = true;
    queueMicrotask(() => { notifiedInTick = false; });

    const focusTarget = resolveVisibleFocusTarget(el);
    expandAncestorDetails(focusTarget);
    markInvalidVisual(el, focusTarget);
    try { focusTarget?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); } catch {}
    try { focusTarget?.focus?.(); } catch {}
    showToast(formatValidityMessage(el), "bad");
  }, true);
};
