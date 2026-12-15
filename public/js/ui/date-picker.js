import { shanghaiDayOfWeek, shanghaiNowParts } from "../core/shanghai-time.js";
import { notifyPopoverOpen, onOtherPopoverOpen } from "./surfaces.js";

const CAL_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;opacity:.62;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';
const PREV_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
const NEXT_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
const DPREV_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="11 17 6 12 11 7"/><polyline points="18 17 13 12 18 7"/></svg>';
const DNEXT_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>';
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

const pad2 = (n) => String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, "0");
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const clampInt = (v, min, max, fallback = min) => {
  const n = Number.parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

/** 解析标准 date (YYYY-MM-DD) 或 datetime-local (YYYY-MM-DDTHH:mm) 值 */
export const parseDateValue = (raw, isDateTime = false) => {
  const text = String(raw || "").trim();
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  const hour = isDateTime ? clampInt(m[4], 0, 23, 0) : 0;
  const minute = isDateTime ? clampInt(m[5], 0, 59, 0) : 0;
  return { year, month, day, hour, minute };
};

/** 将拆分后的日期时间对象格式化为标准 input[type="date|datetime-local"] 值 */
export const formatDateValue = (parts, isDateTime = false) => {
  if (!parts) return "";
  const ymd = `${String(parts.year).padStart(4, "0")}-${pad2(parts.month)}-${pad2(parts.day)}`;
  return isDateTime ? `${ymd}T${pad2(parts.hour)}:${pad2(parts.minute)}` : ymd;
};

/** 将标准 date / datetime-local 字符串约束在 min / max 边界内（纯东八区 wall-clock 字符串比较） */
export const clampDateTimeToBounds = (value, minRaw, maxRaw) => {
  const v = String(value || "").trim();
  if (!v) return "";
  const isDateOnly = v.length === 10;
  const minStr = String(minRaw || "").trim();
  const minB = minStr ? (isDateOnly ? minStr.slice(0, 10) : (minStr.length >= 16 ? minStr.slice(0, 16) : (minStr.length === 10 ? `${minStr}T00:00` : ""))) : "";
  if (minB && v < minB) return minB;
  const maxStr = String(maxRaw || "").trim();
  const maxB = maxStr ? (isDateOnly ? maxStr.slice(0, 10) : (maxStr.length >= 16 ? maxStr.slice(0, 16) : (maxStr.length === 10 ? `${maxStr}T23:59` : ""))) : "";
  if (maxB && v > maxB) return maxB;
  return v;
};

/** 生成触发按钮上展示的友好日期文案 */
export const formatDateDisplay = (raw, isDateTime = false) => {
  const p = parseDateValue(raw, isDateTime);
  if (!p) return "";
  const ymd = `${String(p.year).padStart(4, "0")}-${pad2(p.month)}-${pad2(p.day)}`;
  return isDateTime ? `${ymd} ${pad2(p.hour)}:${pad2(p.minute)}` : ymd;
};

/** 构建周一为首列的 42 格月历网格（纯东八区日期，零本地时区偏移） */
export const buildCalendarCells = (year, month) => {
  const firstYmd = `${String(year).padStart(4, "0")}-${pad2(month)}-01`;
  const lead = (shanghaiDayOfWeek(firstYmd) + 6) % 7;
  const prevY = month === 1 ? year - 1 : year;
  const prevM = month === 1 ? 12 : month - 1;
  const nextY = month === 12 ? year + 1 : year;
  const nextM = month === 12 ? 1 : month + 1;
  const prevTotal = daysInMonth(prevY, prevM);
  const curTotal = daysInMonth(year, month);
  const cells = [];
  for (let i = lead - 1; i >= 0; i--) {
    const d = prevTotal - i;
    cells.push({ year: prevY, month: prevM, day: d, out: true, ymd: `${String(prevY).padStart(4, "0")}-${pad2(prevM)}-${pad2(d)}` });
  }
  for (let d = 1; d <= curTotal; d++) {
    cells.push({ year, month, day: d, out: false, ymd: `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(d)}` });
  }
  for (let d = 1; cells.length < 42; d++) {
    cells.push({ year: nextY, month: nextM, day: d, out: true, ymd: `${String(nextY).padStart(4, "0")}-${pad2(nextM)}-${pad2(d)}` });
  }
  return cells;
};

const triggerMap = new WeakMap();
let activeState = null;
let initialized = false;
let nativeValSetter = null;

const isTargetInput = (el) =>
  el instanceof HTMLInputElement && (el.type === "date" || el.type === "datetime-local") && el.dataset.nativeDate === undefined;

const STYLE_KEYS = ["width", "minWidth", "maxWidth", "flex", "height", "padding", "fontSize", "marginTop", "marginBottom", "marginLeft", "marginRight", "alignSelf"];

const copyInlineStyle = (inp, btn) => {
  btn.style.cssText = "";
  STYLE_KEYS.forEach((k) => {
    if (inp.style[k]) btn.style[k] = inp.style[k];
  });
};

const syncTrigger = (inp) => {
  const btn = triggerMap.get(inp);
  if (!btn) return;
  const isDt = inp.type === "datetime-local";
  const shown = formatDateDisplay(inp.value, isDt);
  const placeholder = inp.getAttribute("placeholder") || (isDt ? "选择日期与时间" : "选择日期");
  const labelEl = btn.firstElementChild;
  if (labelEl) labelEl.textContent = shown || placeholder;
  const classes = [...inp.classList].filter((c) => c !== "qs-native-date" && !c.startsWith("js-"));
  if (!shown) classes.push("is-empty");
  if (inp.readOnly) classes.push("is-readonly");
  if (activeState?.inp === inp) classes.push("is-open");
  if (btn.classList.contains("is-invalid") && !classes.includes("is-invalid")) classes.push("is-invalid");
  btn.className = `qs-date-trigger ${classes.join(" ")}`.trim();
  copyInlineStyle(inp, btn);
  btn.disabled = Boolean(inp.disabled);
  btn.hidden = Boolean(inp.hidden || inp.style.display === "none");
  if (activeState?.inp === inp && (btn.disabled || btn.hidden || inp.readOnly)) closePicker();
  btn.setAttribute("aria-label", inp.getAttribute("aria-label") || (shown || placeholder));
  if (inp.required) btn.setAttribute("aria-required", "true");
  else btn.removeAttribute("aria-required");
  const nativeTip = inp.getAttribute("title");
  if (nativeTip) {
    inp.dataset.qsTip = nativeTip;
    inp.removeAttribute("title");
  }
  const tip = inp.dataset?.qsTip || "";
  if (tip) btn.dataset.qsTip = tip;
  else delete btn.dataset.qsTip;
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
  const rect = btn.getBoundingClientRect();
  const vw = window.visualViewport?.width || window.innerWidth;
  const vh = window.visualViewport?.height || window.innerHeight;
  const pad = 10;
  const maxH = Math.max(160, Math.floor(vh - pad * 2));
  pop.style.maxHeight = `${maxH}px`;
  const pw = pop.offsetWidth || 286;
  const ph = Math.min(pop.offsetHeight || 310, maxH);
  const spaceBelow = vh - rect.bottom - pad;
  const openUp = spaceBelow < ph && rect.top > spaceBelow;
  const top = openUp
    ? Math.max(pad, rect.top - ph - 6)
    : Math.max(pad, Math.min(vh - ph - pad, rect.bottom + 6));
  const left = Math.max(pad, Math.min(rect.left, vw - pw - pad));
  pop.style.top = `${Math.round(top)}px`;
  pop.style.left = `${Math.round(left)}px`;
};

const closePicker = ({ restoreFocus = false, cancel = false } = {}) => {
  if (!activeState) return;
  const { pop, inp, btn, isDt, timeDirty, flushTime } = activeState;
  if (!cancel && isDt && timeDirty && inp.isConnected && !inp.disabled && !inp.readOnly) flushTime?.();
  pop.remove();
  activeState = null;
  if (inp.isConnected) syncTrigger(inp);
  btn?.setAttribute("aria-expanded", "false");
  if (restoreFocus && btn?.isConnected) btn.focus();
};

const isMomentOutOfRange = (inp, now, isDt) => {
  const minRaw = String(inp?.min || "").trim();
  const maxRaw = String(inp?.max || "").trim();
  const cur = isDt ? `${now.date}T${now.hm}` : now.date;
  if (minRaw) {
    const cmp = isDt && minRaw.length >= 16 ? minRaw.slice(0, 16) : minRaw.slice(0, 10);
    if (cur.slice(0, cmp.length) < cmp) return true;
  }
  if (maxRaw) {
    const cmp = isDt && maxRaw.length >= 16 ? maxRaw.slice(0, 16) : maxRaw.slice(0, 10);
    if (cur.slice(0, cmp.length) > cmp) return true;
  }
  return false;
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

const bindPopEvents = (state) => {
  const { pop, inp, isDt } = state;
  const readTime = () => ({
    hour: clampInt(pop.querySelector(".js-dp-hh")?.value, 0, 23, state.draft?.hour ?? 0),
    minute: clampInt(pop.querySelector(".js-dp-mm")?.value, 0, 59, state.draft?.minute ?? 0)
  });
  const applyNow = () => {
    const now = shanghaiNowParts();
    if (isMomentOutOfRange(inp, now, isDt)) return;
    const p = parseDateValue(`${now.date}T${now.hm}`, isDt);
    state.timeDirty = false;
    commitInputValue(inp, formatDateValue(p, isDt));
    closePicker();
  };
  state.flushTime = () => {
    const base = state.draft || parseDateValue(state.todayYmd, false);
    const t = readTime();
    state.draft = { ...base, ...t };
    state.timeDirty = false;
    commitInputValue(inp, formatDateValue(state.draft, true));
  };
  pop.addEventListener("click", (e) => {
    const nav = e.target.closest("[data-nav]")?.dataset.nav;
    if (nav) {
      if (nav === "py") state.viewYear -= 1;
      else if (nav === "ny") state.viewYear += 1;
      else if (nav === "pm") { state.viewMonth -= 1; if (state.viewMonth < 1) { state.viewMonth = 12; state.viewYear -= 1; } }
      else if (nav === "nm") { state.viewMonth += 1; if (state.viewMonth > 12) { state.viewMonth = 1; state.viewYear += 1; } }
      if (isDt && state.draft) Object.assign(state.draft, readTime());
      renderPopBody(state);
      return;
    }
    const dayBtn = e.target.closest("[data-ymd]");
    if (dayBtn) {
      const base = parseDateValue(dayBtn.dataset.ymd, false);
      if (!base) return;
      const t = isDt ? readTime() : { hour: 0, minute: 0 };
      const committed = commitInputValue(inp, formatDateValue({ ...base, ...t }, isDt));
      state.draft = parseDateValue(committed, isDt) || { ...base, ...t };
      state.timeDirty = false;
      state.viewYear = state.draft.year;
      state.viewMonth = state.draft.month;
      if (!isDt) closePicker();
      else if (activeState === state) renderPopBody(state);
      return;
    }
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "clear") { state.timeDirty = false; commitInputValue(inp, ""); closePicker(); }
    else if (act === "now") applyNow();
    else if (act === "ok") {
      state.flushTime();
      closePicker();
    }
  });
  pop.addEventListener("input", (e) => {
    if (isDt && e.target.matches(".js-dp-hh, .js-dp-mm")) state.timeDirty = true;
  });
  pop.addEventListener("change", (e) => {
    if (activeState !== state || !isDt || !e.target.matches(".js-dp-hh, .js-dp-mm")) return;
    const t = readTime();
    const base = state.draft || parseDateValue(state.todayYmd, false);
    const clamped = parseDateValue(clampDateTimeToBounds(formatDateValue({ ...base, ...t }, true), inp.min, inp.max), true) || { ...base, ...t };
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
    if (!existing.isConnected || existing.previousElementSibling !== inp) inp.after(existing);
    return syncTrigger(inp);
  }
  const btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("aria-haspopup", "dialog");
  btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = `<span class="qs-date-label"></span>${CAL_SVG}`;
  inp.classList.add("qs-native-date");
  inp.tabIndex = -1;
  inp.setAttribute("aria-hidden", "true");
  inp.after(btn);
  triggerMap.set(inp, btn);
  syncTrigger(inp);
  if (document.activeElement === inp && !btn.disabled && !btn.hidden) btn.focus();
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPicker(inp, btn);
  });
  btn.addEventListener("keydown", (e) => {
    if (activeState?.inp === inp) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openPicker(inp, btn);
    }
  });
  // 拦截 <label> 包裹 date/datetime-local 时点击标签文案触发的原生激活，无缝转发至自研日历面板
  inp.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    syncTrigger(inp);
    if (inp.disabled || inp.readOnly || btn.hidden) return;
    btn.focus();
    openPicker(inp, btn);
  });
  inp.addEventListener("focus", () => {
    syncTrigger(inp);
    if (btn.isConnected && !btn.disabled && !btn.hidden) btn.focus();
  });
  inp.addEventListener("change", () => syncTrigger(inp));
};

const cleanupRemoved = (node) => {
  if (!(node instanceof Element)) return;
  const cleanOne = (inp) => {
    const btn = triggerMap.get(inp);
    if (btn && !inp.isConnected) btn.remove();
  };
  if (node instanceof HTMLInputElement) cleanOne(node);
  else node.querySelectorAll?.("input.qs-native-date").forEach(cleanOne);
};

const scanRoot = (root) => {
  if (!(root instanceof Element || root instanceof Document)) return;
  if (isTargetInput(root)) enhanceDateInput(root);
  else root.querySelectorAll?.('input[type="date"], input[type="datetime-local"]').forEach(enhanceDateInput);
};

const bindGlobalPickerListeners = () => {
  document.addEventListener("pointerdown", (e) => {
    if (!activeState) return;
    const inOwnLabel = Boolean(activeState.inp.labels && [...activeState.inp.labels].some((l) => l.contains(e.target)));
    if (!activeState.pop.contains(e.target) && !activeState.btn.contains(e.target) && !inOwnLabel) closePicker();
  });
  document.addEventListener("reset", (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    queueMicrotask(() => { form.querySelectorAll("input.qs-native-date").forEach(syncTrigger); });
  }, true);
  onOtherPopoverOpen(() => activeState?.pop || null, () => closePicker());
  const handleViewportResize = () => {
    if (!activeState) return;
    const { pop, btn, inp } = activeState;
    if (!inp.isConnected || !btn.isConnected) return closePicker();
    if (pop.contains(document.activeElement)) { positionPop(btn, pop); return; }
    closePicker();
  };
  window.addEventListener("resize", handleViewportResize);
  window.visualViewport?.addEventListener("resize", handleViewportResize);
  window.addEventListener("hashchange", () => closePicker());
  window.addEventListener("scroll", (e) => {
    if (activeState && e.target !== activeState.pop && !activeState.pop.contains(e.target)) closePicker();
  }, true);
  // 捕获阶段优先拦截 Esc，避免在弹窗内关闭日历面板时误关底层弹窗
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && activeState) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      closePicker({ restoreFocus: true, cancel: true });
    }
  }, { capture: true });
};

/** 自动接管全站所有 input[type="date"] / input[type="datetime-local"] 为自研主题日历控件 */
export const initDatePickers = () => {
  if (initialized || typeof document === "undefined") return;
  initialized = true;
  scanRoot(document.body);

  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  if (desc?.set && desc?.get) {
    nativeValSetter = desc.set;
    Object.defineProperty(HTMLInputElement.prototype, "value", {
      configurable: true,
      get() { return desc.get.call(this); },
      set(v) {
        desc.set.call(this, v);
        if (triggerMap.has(this)) queueMicrotask(() => syncTrigger(this));
      }
    });
  }

  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "attributes") {
        if (triggerMap.has(m.target)) {
          syncTrigger(m.target);
          if (activeState?.inp === m.target && (m.attributeName === "min" || m.attributeName === "max")) renderPopBody(activeState);
        } else if (isTargetInput(m.target)) enhanceDateInput(m.target);
      } else if (m.type === "childList") {
        m.addedNodes.forEach((n) => scanRoot(n));
        m.removedNodes.forEach((n) => cleanupRemoved(n));
      }
    }
    if (activeState && !activeState.inp.isConnected) closePicker();
  });
  mo.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["hidden", "disabled", "readonly", "required", "type", "class", "style", "title", "value", "aria-label", "placeholder", "data-qs-tip", "min", "max"]
  });

  bindGlobalPickerListeners();
};
