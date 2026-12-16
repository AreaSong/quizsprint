/**
 * 全站单源头微动效与进退场控制原语（Motion Primitives）。
 *
 * 定位与职责：
 * - 统一收口 `prefers-reduced-motion: reduce` 无障碍降级判定；
 * - 提供竞态安全的浮层/弹窗/底栏显隐原语（`showAnimated`、`animateOutAndHide`、`animateOutAndRemove`、`cancelPendingMotion`），
 *   连续快速开关时自动取消旧退场，并附安全超时兜底防 `transitionend`/`animationend` 丢失；
 * - 提供方向感知浮层动画变量计算（`resolveFloatingMotionVars`、`applyFloatingMotion`），让浮层沿触发方向自然弹出；
 * - 提供可打断单次微动效触发（`triggerOneShotAnimation`）与零 DOM 污染的页签滑动指示增强（`initTabMotionEnhancer`）。
 */

const pendingLeaveMap = new WeakMap();
const pendingOneShotMap = new WeakMap();
let tabMotionInited = false;

/**
 * 判断当前是否应降级/跳过非必要动效（遵循系统 `prefers-reduced-motion: reduce` 或根级精简动效标记）。
 *
 * @param {Window|null} [win] - 可选视口对象（供单测注入）
 * @returns {boolean}
 */
export const prefersReducedMotion = (win = typeof window !== "undefined" ? window : null) => {
  if (typeof document !== "undefined" && document.documentElement?.dataset?.reducedMotion === "1") {
    return true;
  }
  try {
    return Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
};

/**
 * 根据浮层最终方向与交叉轴对齐，计算 `transform-origin` 与入场位移动效向量（纯函数）。
 *
 * @param {"bottom"|"top"|"left"|"right"} [placement="bottom"] - 最终弹出方向
 * @param {"start"|"center"|"end"} [align="start"] - 交叉轴对齐方式
 * @param {number} [distance=4] - 入场初始位移像素值（px）
 * @returns {{ placement: "bottom"|"top"|"left"|"right", transformOrigin: string, offsetX: string, offsetY: string }}
 */
export const resolveFloatingMotionVars = (placement = "bottom", align = "start", distance = 4) => {
  const dir = (placement === "top" || placement === "left" || placement === "right") ? placement : "bottom";
  const d = Math.max(0, Number.isFinite(Number(distance)) ? Number(distance) : 4);
  if (dir === "left" || dir === "right") {
    const vOrigin = align === "end" ? "bottom" : (align === "center" ? "center" : "top");
    const hOrigin = dir === "left" ? "right" : "left";
    return {
      placement: dir,
      transformOrigin: `${vOrigin} ${hOrigin}`,
      offsetX: `${dir === "left" ? d : -d}px`,
      offsetY: "0px"
    };
  }
  const hOrigin = align === "end" ? "right" : (align === "center" ? "center" : "left");
  const vOrigin = dir === "top" ? "bottom" : "top";
  return {
    placement: dir,
    transformOrigin: `${vOrigin} ${hOrigin}`,
    offsetX: "0px",
    offsetY: `${dir === "top" ? d : -d}px`
  };
};

/**
 * 将 `computeFloatingPos` 产出的方向元数据同步到浮层节点的 `transform-origin`、`data-placement` 与 `--qs-pop-x/y`。
 *
 * @param {HTMLElement|null} el - 浮层节点
 * @param {{ placement?: string, transformOrigin?: string }} [pos] - `computeFloatingPos` 返回值
 * @param {{ placement?: string, align?: string, distance?: number }} [opts] - 覆写参数
 * @returns {{ placement: string, transformOrigin: string, offsetX: string, offsetY: string }}
 */
export const applyFloatingMotion = (el, pos = {}, opts = {}) => {
  const vars = resolveFloatingMotionVars(
    pos?.placement || opts.placement || "bottom",
    opts.align || "start",
    opts.distance ?? 4
  );
  const origin = pos?.transformOrigin || vars.transformOrigin;
  if (el?.style) {
    el.style.transformOrigin = origin;
    el.style.setProperty?.("--qs-pop-x", vars.offsetX);
    el.style.setProperty?.("--qs-pop-y", vars.offsetY);
  }
  if (el?.dataset) el.dataset.placement = vars.placement;
  return { ...vars, transformOrigin: origin };
};

/**
 * 取消节点上尚未完成的退场动画或定时器（用于连续快速开关时防止旧退场误隐藏/误删新打开节点）。
 *
 * @param {HTMLElement|null} el
 */
export const cancelPendingMotion = (el) => {
  if (!el || typeof el !== "object") return;
  const entry = pendingLeaveMap.get(el);
  if (entry) {
    pendingLeaveMap.delete(el);
    entry.cancel();
  }
};

/**
 * 取消节点上正在进行的退场状态并立即展示，可选触发单次入场类名。
 *
 * @param {HTMLElement|null} el
 * @param {{ leavingClass?: string, enterClass?: string, timeoutMs?: number }} [opts]
 */
export const showAnimated = (el, { leavingClass = "is-leaving", enterClass = "", timeoutMs = 220 } = {}) => {
  if (!el || typeof el !== "object") return;
  cancelPendingMotion(el);
  el.classList?.remove?.(leavingClass);
  el.hidden = false;
  if (enterClass) triggerOneShotAnimation(el, enterClass, { timeoutMs });
};

const runAnimatedExit = (el, { kind = "hide", leavingClass = "is-leaving", timeoutMs = 150, finishAction, onDone, win }) => {
  if (!el || typeof el !== "object") { onDone?.(); return false; }
  const existing = pendingLeaveMap.get(el);
  if (existing && existing.leavingClass === leavingClass && existing.kind === kind) {
    if (typeof onDone === "function") existing.addDone(onDone);
    return true;
  }
  cancelPendingMotion(el);
  const dur = Math.max(0, Number(timeoutMs) || 0);
  const hostWin = win === undefined ? (typeof window !== "undefined" ? window : null) : win;
  const canAnimate = Boolean(hostWin && typeof el.addEventListener === "function" && el.classList);
  if (dur <= 0 || !canAnimate || prefersReducedMotion(hostWin)) {
    el.classList?.remove?.(leavingClass);
    finishAction();
    onDone?.();
    return false;
  }

  let finished = false;
  let timer = null;
  const doneCallbacks = typeof onDone === "function" ? [onDone] : [];
  const detach = () => {
    if (timer != null) { clearTimeout(timer); timer = null; }
    el.removeEventListener?.("animationend", onEnd);
    el.removeEventListener?.("transitionend", onEnd);
  };
  const complete = () => {
    if (finished) return;
    finished = true;
    detach();
    if (pendingLeaveMap.get(el) === entry) pendingLeaveMap.delete(el);
    el.classList?.remove?.(leavingClass);
    finishAction();
    for (const cb of doneCallbacks) cb();
  };
  const cancel = () => {
    if (finished) return;
    finished = true;
    detach();
    el.classList?.remove?.(leavingClass);
  };
  const onEnd = (e) => { if (!e?.target || e.target === el) complete(); };
  const entry = { kind, leavingClass, cancel, addDone: (cb) => doneCallbacks.push(cb) };

  pendingLeaveMap.set(el, entry);
  el.classList?.add?.(leavingClass);
  el.addEventListener?.("animationend", onEnd);
  el.addEventListener?.("transitionend", onEnd);
  timer = setTimeout(complete, dur + 40);
  return true;
};

/**
 * 播放退场动效后再设置 `el.hidden = true`（支持竞态取消、`prefers-reduced-motion` 同步降级与超时兜底）。
 *
 * @param {HTMLElement|null} el
 * @param {{ leavingClass?: string, timeoutMs?: number, onDone?: () => void, win?: Window|null }} [opts]
 * @returns {boolean} 是否进入了异步退场态
 */
export const animateOutAndHide = (el, { leavingClass = "is-leaving", timeoutMs = 150, onDone, win } = {}) => {
  if (!el || el.hidden) {
    if (el) {
      cancelPendingMotion(el);
      el.classList?.remove?.(leavingClass);
    }
    onDone?.();
    return false;
  }
  return runAnimatedExit(el, {
    kind: "hide",
    leavingClass,
    timeoutMs,
    win,
    finishAction: () => { el.hidden = true; },
    onDone
  });
};

/**
 * 播放退场动效后再调用 `el.remove()`（支持竞态取消、`prefers-reduced-motion` 同步降级与超时兜底）。
 *
 * @param {HTMLElement|null} el
 * @param {{ leavingClass?: string, timeoutMs?: number, onDone?: () => void, win?: Window|null }} [opts]
 * @returns {boolean} 是否进入了异步退场态
 */
export const animateOutAndRemove = (el, { leavingClass = "is-leaving", timeoutMs = 150, onDone, win } = {}) =>
  runAnimatedExit(el, {
    kind: "remove",
    leavingClass,
    timeoutMs,
    win,
    finishAction: () => { el.remove?.(); },
    onDone
  });

/**
 * 触发一次可随时打断的微动效类名（切题方向滑入、收藏/斩题轻弹、错误轻抖），结束后自动清理避免残留合成层。
 *
 * @param {HTMLElement|null} el
 * @param {string} className
 * @param {{ timeoutMs?: number, clearClasses?: string[], win?: Window|null }} [opts]
 * @returns {boolean} 是否成功触发动画
 */
export const triggerOneShotAnimation = (el, className, { timeoutMs = 240, clearClasses = [], win } = {}) => {
  if (!el || typeof el !== "object") return false;
  const prev = pendingOneShotMap.get(el);
  if (prev) {
    pendingOneShotMap.delete(el);
    prev();
  }
  for (const cls of clearClasses) if (cls) el.classList?.remove?.(cls);
  if (className) el.classList?.remove?.(className);
  if (!className || prefersReducedMotion(win)) return false;

  // WHY: 连续快速按键切题或连点收藏时，通过强制读取几何矩形重启动画并即时覆盖旧动画（兼容 HTMLElement 与 SVGElement），绝不排队阻塞
  if (typeof el.getBoundingClientRect === "function") el.getBoundingClientRect();
  else void el.offsetWidth;
  el.classList?.add?.(className);

  let done = false;
  let timer = null;
  const cleanup = () => {
    if (done) return;
    done = true;
    if (timer != null) { clearTimeout(timer); timer = null; }
    el.removeEventListener?.("animationend", onEnd);
    el.classList?.remove?.(className);
    if (pendingOneShotMap.get(el) === cleanup) pendingOneShotMap.delete(el);
  };
  const onEnd = (e) => {
    if (e && e.target && e.target !== el) return;
    cleanup();
  };
  pendingOneShotMap.set(el, cleanup);
  el.addEventListener?.("animationend", onEnd);
  timer = setTimeout(cleanup, Math.max(60, Number(timeoutMs) || 240) + 40);
  return true;
};

const TAB_BAR_SEL = ".qs-tabs, .qs-seg, .aside-tabs, .learning-hub-bar, .acct-top-tabs, .learn-top-tabs, .banks-cat-tabs, .seg-row, .stats-micro-tabs, .view-seg";
const TAB_BTN_SEL = ".qs-tab-btn, .qs-seg-btn, .aside-tab-btn, .learning-hub-pill, .learn-top-tab, .banks-cat-tab, .theme-seg-btn, .stats-micro-btn, .view-seg-btn";
const ACTIVE_BTN_SEL = ".qs-tab-btn.is-active, .qs-tab-btn.active, .qs-seg-btn.is-active, .aside-tab-btn.active, .learning-hub-pill.is-active, .learn-top-tab.is-active, .banks-cat-tab.is-active, .theme-seg-btn.active, .stats-micro-btn.is-active, .view-seg-btn.active";
const REMOUNT_BAR_CLASSES = ["qs-tabs", "qs-seg", "aside-tabs", "learning-hub-bar", "acct-top-tabs", "learn-top-tabs", "banks-cat-tabs", "seg-row", "stats-micro-tabs", "view-seg"];

/**
 * 计算页签/分段指示条在条内坐标系中的目标位置与 GPU 滑移增量（纯函数，免疫点击后水平滚动偏移）。
 *
 * @param {number} prevOffsetX - 切换前激活项相对页签条内容左缘的偏移（px）
 * @param {number} prevWidth - 切换前激活项宽度（px）
 * @param {number} nextOffsetX - 切换后激活项相对页签条内容左缘的偏移（px）
 * @param {number} nextWidth - 切换后激活项宽度（px）
 * @returns {{ x: number, width: number, dx: number, scaleX: number } | null}
 */
export const resolveTabSlideMetrics = (prevOffsetX, prevWidth, nextOffsetX, nextWidth) => {
  const fromX = Math.round(Number(prevOffsetX) || 0);
  const toX = Math.round(Number(nextOffsetX) || 0);
  const pw = Number(prevWidth) || 0;
  const nw = Number(nextWidth) || 0;
  if (pw <= 0 || nw <= 0) return null;
  if (Math.abs(toX - fromX) < 3 && Math.abs(nw - pw) < 3) return null;
  return {
    x: toX,
    width: Math.round(nw),
    dx: fromX - toX,
    scaleX: Math.max(0.35, Math.min(2.8, pw / Math.max(1, nw)))
  };
};

const findLiveTabBar = (bar, { barId, aria, barClass, scope }) => {
  if (bar?.isConnected) return bar;
  if (barId) return document.getElementById(barId);
  const root = scope?.isConnected ? scope : (document.getElementById("app-main") || document);
  if (aria) {
    const sel = barClass ? `.${barClass}[aria-label="${CSS.escape(aria)}"]` : `[aria-label="${CSS.escape(aria)}"]`;
    const byAria = root.querySelectorAll(sel);
    if (byAria.length === 1) return byAria[0];
  }
  if (barClass) {
    const byCls = root.querySelectorAll(`.${barClass}`);
    if (byCls.length === 1) return byCls[0];
  }
  return null;
};

const slideTabIndicator = (bar, prevOffsetX, prevWidth, nextBtn) => {
  if (!bar || !nextBtn || typeof bar.getBoundingClientRect !== "function") return;
  if (nextBtn.classList?.contains?.("is-on") || nextBtn.classList?.contains?.("is-off")) return;
  const barRect = bar.getBoundingClientRect();
  const nextRect = nextBtn.getBoundingClientRect();
  if (!barRect.width || !nextRect.width) return;
  const inset = bar.classList?.contains?.("banks-cat-tabs") ? 10 : 0;
  const nextOffsetX = nextRect.left - barRect.left - (bar.clientLeft || 0) + (bar.scrollLeft || 0) + inset;
  const metrics = resolveTabSlideMetrics(
    prevOffsetX + inset,
    Math.max(12, prevWidth - inset * 2),
    nextOffsetX,
    Math.max(12, nextRect.width - inset * 2)
  );
  if (!metrics) return;
  bar.style.setProperty("--qs-ind-x", `${metrics.x}px`);
  bar.style.setProperty("--qs-ind-w", `${metrics.width}px`);
  bar.style.setProperty("--qs-ind-dx", `${metrics.dx}px`);
  bar.style.setProperty("--qs-ind-sx", String(metrics.scaleX));
  triggerOneShotAnimation(bar, "is-tab-sliding", { timeoutMs: 210 });
};

/**
 * 全局幂等挂载页签/分段控件选中态平滑滑移增强（纯 CSS 伪元素 + GPU transform，零额外 DOM 节点）。
 */
export const initTabMotionEnhancer = () => {
  if (tabMotionInited || typeof document === "undefined") return;
  tabMotionInited = true;

  document.addEventListener("click", (e) => {
    if (prefersReducedMotion()) return;
    const target = e.target instanceof Element ? e.target.closest(TAB_BTN_SEL) : null;
    if (!target || target.disabled) return;
    const bar = target.closest(TAB_BAR_SEL);
    if (!bar) return;
    const prevActive = bar.querySelector(ACTIVE_BTN_SEL);
    if (!prevActive || prevActive === target) return;
    const barRect = bar.getBoundingClientRect();
    const prevRect = prevActive.getBoundingClientRect();
    if (!barRect.width || !prevRect.width) return;
    // WHY: 在点击当下即换算为条内 padding-box 坐标并锁定所属容器作用域，避免滚条偏移或模态弹窗内重绘串匹配底层页签
    const prevOffsetX = prevRect.left - barRect.left - (bar.clientLeft || 0) + (bar.scrollLeft || 0);
    const meta = {
      barId: bar.id || "",
      aria: bar.getAttribute("aria-label") || "",
      barClass: REMOUNT_BAR_CLASSES.find((c) => bar.classList.contains(c)) || "",
      scope: bar.closest(".modal-backdrop, .qtf-win, #app-main")
    };
    requestAnimationFrame(() => {
      const liveBar = findLiveTabBar(bar, meta);
      if (!liveBar) return;
      const nextActive = liveBar.querySelector(ACTIVE_BTN_SEL);
      if (nextActive && nextActive !== prevActive) {
        slideTabIndicator(liveBar, prevOffsetX, prevRect.width, nextActive);
      }
    });
  }, true);
};
