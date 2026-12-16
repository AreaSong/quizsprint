/**
 * 全站单源头东八区日期/时间选择器接管器（Date & DateTime Picker）。
 *
 * 定位与职责：
 * - 自动接管页面中所有 `<input type="date">` 与 `<input type="datetime-local">`（带 `data-native-date` 属性者跳过）；
 * - 严格基于 `../core/shanghai-time.js` 东八区 wall-clock 计算月历、今日标记与 `min`/`max` 边界钳制，零本地时区漂移；
 * - 浮层定位与软键盘保活收起复用 `./floating.js`，样式/属性镜像与观察器复用 `./control-enhancer.js`。
 *
 * 使用示例：
 * - 业务页面直接写 `<input type="datetime-local" min="..." max="...">` 即可自动升级，照常读写 `.value` 与监听 `change`；
 * - 导出的纯函数 `parseDateValue` / `formatDateValue` / `clampDateTimeToBounds` / `buildCalendarCells` 可直接用于单测或业务复用。
 */
import { shanghaiNowParts } from "../core/shanghai-time.js";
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
import {
  buildCalendarCells,
  clampDateTimeToBounds,
  clampInt,
  formatDateDisplay,
  formatDateValue,
  isMomentOutOfRange,
  pad2,
  parseDateValue
} from "./date-picker-utils.js";
import { applyFloatingMotion, bindFloatingDismiss, computeFloatingPos, getViewportRect } from "./floating.js";
import { animateOutAndRemove } from "./motion.js";
import { notifyPopoverOpen } from "./surfaces.js";

export { buildCalendarCells, clampDateTimeToBounds, formatDateDisplay, formatDateValue, parseDateValue };

const CAL_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;opacity:.62;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';
const PREV_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
const NEXT_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
const DPREV_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="11 17 6 12 11 7"/><polyline points="18 17 13 12 18 7"/></svg>';
const DNEXT_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>';
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

const triggerMap = new WeakMap();
let activeState = null;
let initialized = false;
let nativeValSetter = null;

const isTargetInput = (el) =>
  el instanceof HTMLInputElement && (el.type === "date" || el.type === "datetime-local") && el.dataset.nativeDate === undefined;

const syncTrigger = (inp) => {
  const btn = triggerMap.get(inp);
  if (!btn) return;
  const isDt = inp.type === "datetime-local";
  const shown = formatDateDisplay(inp.value, isDt);
  const placeholder = inp.getAttribute("placeholder") || (isDt ? "选择日期与时间" : "选择日期");
  const labelEl = btn.firstElementChild;
  if (labelEl) labelEl.textContent = shown || placeholder;

  const extraClasses = [];
  if (!shown) extraClasses.push("is-empty");
  if (inp.readOnly) extraClasses.push("is-readonly");
  if (activeState?.inp === inp) extraClasses.push("is-open");

  const { disabled, hidden } = syncTriggerCommon(inp, btn, {
    baseClass: "qs-date-trigger",
    nativeClass: "qs-native-date",
    extraClasses,
    fallbackAriaLabel: shown || placeholder
  });
  if (activeState?.inp === inp && (disabled || hidden || inp.readOnly)) closePicker();
};

const commitInputValue = (inp, val) => {
  const prev = inp.value;
  const nextVal = val ? clampDateTimeToBounds(val, inp.min, inp.max) : "";
  if (nativeValSetter) nativeValSetter.call(inp, nextVal);
  else inp.value = nextVal;
  syncTrigger(inp);
  if (prev !== nextVal) {
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return nextVal;
};

const positionPop = (btn, pop) => {
  const pad = 10;
  const { height: vh } = getViewportRect();
  const maxH = Math.max(160, Math.floor(vh - pad * 2));
  pop.style.maxHeight = `${maxH}px`;
  const pw = pop.offsetWidth || 286;
  const ph = Math.min(pop.offsetHeight || 310, maxH);
  const pos = computeFloatingPos(btn.getBoundingClientRect(), { width: pw, height: ph }, {
    placement: "bottom",
    align: "start",
    gap: 6,
    pad
  });
  pop.style.top = `${pos.top}px`;
  pop.style.left = `${pos.left}px`;
  applyFloatingMotion(pop, pos, { align: "start" });
};

const closePicker = ({ restoreFocus = false, cancel = false } = {}) => {
  if (!activeState) return;
  const { pop, inp, btn, isDt, timeDirty, flushTime } = activeState;
  // WHY: 修改时分后点击外部关闭应自动落盘未提交的时分；仅按 Esc 取消时丢弃草稿
  if (!cancel && isDt && timeDirty && inp.isConnected && !inp.disabled && !inp.readOnly) flushTime?.();
  activeState = null;
  animateOutAndRemove(pop, { timeoutMs: 120 });
  if (inp.isConnected) syncTrigger(inp);
  btn?.setAttribute("aria-expanded", "false");
  if (restoreFocus && btn?.isConnected) btn.focus();
};

const renderPopBody = (state) => {
  const { pop, inp, isDt, viewYear, viewMonth, draft, todayYmd } = state;
  const selYmd = draft ? `${String(draft.year).padStart(4, "0")}-${pad2(draft.month)}-${pad2(draft.day)}` : "";
  const minYmd = String(inp?.min || "").slice(0, 10);
  const maxYmd = String(inp?.max || "").slice(0, 10);
  const todayDisabled = isMomentOutOfRange(inp, shanghaiNowParts(), isDt);
  const cells = buildCalendarCells(viewYear, viewMonth);
  pop.innerHTML = `
    <div class="qs-date-head">
      <div class="qs-date-nav-grp">
        <button type="button" class="qs-date-nav" data-nav="py" data-qs-tip="上一年" aria-label="上一年">${DPREV_SVG}</button>
        <button type="button" class="qs-date-nav" data-nav="pm" data-qs-tip="上一月" aria-label="上一月">${PREV_SVG}</button>
      </div>
      <span class="qs-date-ym">${viewYear} 年 ${pad2(viewMonth)} 月</span>
      <div class="qs-date-nav-grp">
        <button type="button" class="qs-date-nav" data-nav="nm" data-qs-tip="下一月" aria-label="下一月">${NEXT_SVG}</button>
        <button type="button" class="qs-date-nav" data-nav="ny" data-qs-tip="下一年" aria-label="下一年">${DNEXT_SVG}</button>
      </div>
    </div>
    <div class="qs-date-weekdays">${WEEKDAYS.map((w) => `<span>${w}</span>`).join("")}</div>
    <div class="qs-date-grid">${cells.map((c) => {
      const dis = (minYmd && c.ymd < minYmd) || (maxYmd && c.ymd > maxYmd);
      const cls = ["qs-date-day", c.out ? "is-out" : "", c.ymd === todayYmd ? "is-today" : "", c.ymd === selYmd ? "is-selected" : ""].filter(Boolean).join(" ");
      return `<button type="button" class="${cls}" data-ymd="${c.ymd}" aria-label="${c.ymd}" aria-pressed="${c.ymd === selYmd ? "true" : "false"}"${c.ymd === todayYmd ? ' aria-current="date"' : ""}${dis ? " disabled" : ""}>${c.day}</button>`;
    }).join("")}</div>
    ${isDt ? `
      <div class="qs-date-time">
        <span class="qs-date-time-lbl">时间（北京时间）</span>
        <div class="qs-date-time-ctrls">
          <input type="number" class="qs-date-spin js-dp-hh" min="0" max="23" value="${pad2(draft?.hour ?? 0)}" aria-label="小时">
          <span>:</span>
          <input type="number" class="qs-date-spin js-dp-mm" min="0" max="59" value="${pad2(draft?.minute ?? 0)}" aria-label="分钟">
        </div>
      </div>` : ""}
    <div class="qs-date-foot">
      <button type="button" class="qs-date-act" data-act="clear">清除</button>
      <div class="qs-date-foot-r">
        <button type="button" class="qs-date-act" data-act="now"${todayDisabled ? " disabled" : ""}>${isDt ? "此刻" : "今天"}</button>
        ${isDt ? '<button type="button" class="qs-date-act is-primary" data-act="ok">确定</button>' : ""}
      </div>
    </div>
  `;
};

const readTimeFromPop = (state) => ({
  hour: clampInt(state.pop.querySelector(".js-dp-hh")?.value, 0, 23, state.draft?.hour ?? 0),
  minute: clampInt(state.pop.querySelector(".js-dp-mm")?.value, 0, 59, state.draft?.minute ?? 0)
});

const stepCalendarNav = (state, nav) => {
  if (nav === "py") state.viewYear -= 1;
  else if (nav === "ny") state.viewYear += 1;
  else if (nav === "pm") { state.viewMonth -= 1; if (state.viewMonth < 1) { state.viewMonth = 12; state.viewYear -= 1; } }
  else if (nav === "nm") { state.viewMonth += 1; if (state.viewMonth > 12) { state.viewMonth = 1; state.viewYear += 1; } }
  if (state.isDt && state.draft) Object.assign(state.draft, readTimeFromPop(state));
  renderPopBody(state);
};

const selectCalendarDay = (state, ymd) => {
  const { inp, isDt } = state;
  const base = parseDateValue(ymd, false);
  if (!base) return;
  const t = isDt ? readTimeFromPop(state) : { hour: 0, minute: 0 };
  const committed = commitInputValue(inp, formatDateValue({ ...base, ...t }, isDt));
  state.draft = parseDateValue(committed, isDt) || { ...base, ...t };
  state.timeDirty = false;
  state.viewYear = state.draft.year;
  state.viewMonth = state.draft.month;
  if (!isDt) closePicker();
  else if (activeState === state) renderPopBody(state);
};

const handlePopAction = (state, act) => {
  if (act === "clear") { state.timeDirty = false; commitInputValue(state.inp, ""); closePicker(); return; }
  if (act === "ok") { state.flushTime(); closePicker(); return; }
  if (act !== "now") return;
  const now = shanghaiNowParts();
  if (isMomentOutOfRange(state.inp, now, state.isDt)) return;
  const p = parseDateValue(`${now.date}T${now.hm}`, state.isDt);
  state.timeDirty = false;
  commitInputValue(state.inp, formatDateValue(p, state.isDt));
  closePicker();
};

const bindPopEvents = (state) => {
  const { pop, inp, isDt } = state;
  state.flushTime = () => {
    const base = state.draft || parseDateValue(state.todayYmd, false);
    state.draft = { ...base, ...readTimeFromPop(state) };
    state.timeDirty = false;
    commitInputValue(inp, formatDateValue(state.draft, true));
  };
  pop.addEventListener("click", (e) => {
    const nav = e.target.closest("[data-nav]")?.dataset.nav;
    if (nav) return stepCalendarNav(state, nav);
    const dayBtn = e.target.closest("[data-ymd]");
    if (dayBtn) return selectCalendarDay(state, dayBtn.dataset.ymd);
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act) handlePopAction(state, act);
  });
  pop.addEventListener("input", (e) => {
    if (isDt && e.target.matches(".js-dp-hh, .js-dp-mm")) state.timeDirty = true;
  });
  pop.addEventListener("change", (e) => {
    if (activeState !== state || !isDt || !e.target.matches(".js-dp-hh, .js-dp-mm")) return;
    const base = state.draft || parseDateValue(state.todayYmd, false);
    const clamped = parseDateValue(clampDateTimeToBounds(formatDateValue({ ...base, ...readTimeFromPop(state) }, true), inp.min, inp.max), true) || { ...base, ...readTimeFromPop(state) };
    const hhEl = pop.querySelector(".js-dp-hh");
    const mmEl = pop.querySelector(".js-dp-mm");
    if (hhEl) hhEl.value = pad2(clamped.hour);
    if (mmEl) mmEl.value = pad2(clamped.minute);
    state.draft = clamped;
    state.timeDirty = false;
    commitInputValue(inp, formatDateValue(state.draft, true));
  });
  pop.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !isDt || !e.target.matches(".js-dp-hh, .js-dp-mm")) return;
    e.preventDefault();
    state.flushTime();
    closePicker({ restoreFocus: true });
  });
};

const openPicker = (inp, btn) => {
  if (activeState?.inp === inp) return closePicker();
  closePicker();
  if (inp.disabled || inp.readOnly) return;
  const isDt = inp.type === "datetime-local";
  const now = shanghaiNowParts();
  const parsed = parseDateValue(inp.value, isDt);
  const fallback = parseDateValue(`${now.date}T${now.hm}`, isDt);
  const pop = document.createElement("div");
  pop.className = "qs-date-pop";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", isDt ? "选择日期与时间" : "选择日期");
  const state = {
    inp, btn, pop, isDt,
    timeDirty: false,
    todayYmd: now.date,
    draft: parsed || (isDt ? { ...fallback } : null),
    viewYear: (parsed || fallback).year,
    viewMonth: (parsed || fallback).month
  };
  renderPopBody(state);
  bindPopEvents(state);
  notifyPopoverOpen(pop, btn);
  document.body.appendChild(pop);
  activeState = state;
  btn.setAttribute("aria-expanded", "true");
  syncTrigger(inp);
  positionPop(btn, pop);
};

const enhanceDateInput = (inp) => {
  if (!isTargetInput(inp)) return;
  const existing = triggerMap.get(inp);
  if (existing) {
    ensureTriggerMounted(inp, existing);
    return syncTrigger(inp);
  }
  const btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("aria-haspopup", "dialog");
  btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = `<span class="qs-date-label"></span>${CAL_SVG}`;
  hideNativeControl(inp, "qs-native-date");
  inp.after(btn);
  triggerMap.set(inp, btn);
  syncTrigger(inp);
  if (document.activeElement === inp && !btn.disabled && !btn.hidden) btn.focus();

  btn.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    openPicker(inp, btn);
  });
  btn.addEventListener("keydown", (e) => {
    if (activeState?.inp === inp) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openPicker(inp, btn);
    }
  });
  bindNativeProxyEvents(inp, btn, {
    onSync: syncTrigger,
    onOpen: openPicker,
    canOpen: (el, trig) => !el.disabled && !el.readOnly && !trig.hidden
  });
};

const cleanupRemoved = createTriggerCleanup(triggerMap, "input.qs-native-date", (n) => n instanceof HTMLInputElement);

/**
 * 全局初始化单源头东八区日期/时间选择器接管器（由 `native-controls.js` 幂等调用一次）。
 */
export const initDatePickers = () => {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  nativeValSetter = patchPrototypeProperty(
    HTMLInputElement.prototype,
    "value",
    (el) => syncTrigger(el),
    (el) => triggerMap.has(el)
  );

  createControlObserver({
    selector: 'input[type="date"], input[type="datetime-local"]',
    match: isTargetInput,
    enhance: enhanceDateInput,
    cleanup: cleanupRemoved,
    attributeFilter: ["hidden", "disabled", "readonly", "required", "type", "class", "style", "title", "value", "aria-label", "placeholder", "data-qs-tip", "min", "max"],
    nativeSelector: "input.qs-native-date",
    onFormReset: syncTrigger,
    onMutation: (m) => {
      if (m.type !== "attributes") return;
      if (triggerMap.has(m.target)) {
        syncTrigger(m.target);
        if (activeState?.inp === m.target && (m.attributeName === "min" || m.attributeName === "max")) renderPopBody(activeState);
      } else if (isTargetInput(m.target)) {
        enhanceDateInput(m.target);
      }
    },
    onAfterBatch: () => {
      if (activeState && !activeState.inp.isConnected) closePicker();
    }
  });

  bindFloatingDismiss({
    isOpen: () => Boolean(activeState),
    getPopover: () => activeState?.pop || null,
    getAnchor: () => activeState?.btn || null,
    isInside: (target) => isTargetInOwnLabels(activeState?.inp, target),
    onClose: (reason) => closePicker({ restoreFocus: reason === "escape", cancel: reason === "escape" }),
    onResize: () => {
      if (!activeState) return;
      const { pop, btn, inp } = activeState;
      if (!inp.isConnected || !btn.isConnected) return closePicker();
      // WHY: 移动端编辑时分框弹出软键盘触发 resize 时必须保活并重定位，避免直接关闭打断输入
      if (pop.contains(document.activeElement)) { positionPop(btn, pop); return; }
      closePicker();
    }
  });
};
