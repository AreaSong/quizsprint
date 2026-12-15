/**
 * 全站单源头原生表单校验接管器（Global Form Validation）。
 *
 * 定位与职责：
 * - 捕获阶段拦截全站 `<form>` 的 `invalid` 事件并屏蔽浏览器原生气泡；
 * - 提取字段中文名称并输出友好中文提示（通过 `showToast`），自动展开祖先折叠 `<details>`，
 *   对已隐藏原生控件（`nice-select` / `date-picker`）自动聚焦到可见触发按钮并联动 `.is-invalid` 红框。
 */
import { showToast } from "../api.js";

let initialized = false;
let notifiedInTick = false;

const extractLabelText = (lbl) => {
  if (!lbl || typeof lbl.cloneNode !== "function") return "";
  const clone = lbl.cloneNode(true);
  clone.querySelectorAll?.("input, select, textarea, button, datalist, .qs-select-trigger, .qs-date-trigger, .muted-text").forEach((n) => n.remove());
  const txt = String(clone.textContent || "").replace(/\s+/g, " ").replace(/[：:*（(].*$/, "").trim();
  return txt && txt.length <= 24 ? txt : "";
};

/** 提取表单控件的可读中文标签名 */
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

/** 将浏览器 Constraint Validation 校验状态转换为友好的中文提示文案 */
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

/** 若无效字段已被自研触发器替代（select/date），返回用户可见的触发按钮 */
export const resolveVisibleFocusTarget = (el) => {
  if (!el) return null;
  const cls = el.classList;
  if (cls?.contains("qs-native-select") || cls?.contains("qs-native-date")) {
    const next = el.nextElementSibling;
    if (next && (next.classList?.contains("qs-select-trigger") || next.classList?.contains("qs-date-trigger"))) return next;
  }
  return el;
};

/** 若无效字段位于折叠收起的 details 内，自动展开所有祖先 details 确保可见可聚焦 */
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

/** 捕获全站表单 invalid 事件，彻底屏蔽浏览器原生校验气泡，统一以自研 Toast + 聚焦红框反馈 */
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
