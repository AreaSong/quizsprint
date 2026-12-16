/**
 * 全站单源头浮层定位与统一收起原语（Floating Positioning & Dismiss）。
 *
 * 定位与职责：
 * - 统一处理全站所有 `position: fixed` 弹出层（下拉选单、日期面板、datalist 联想、
 *   操作菜单、即时 Tooltip、悬浮详情卡、Spotlight 搜索联想）的视口防溢出计算与自动翻转；
 * - 统一绑定外部点击（`pointerdown`）、滚动、`resize`/`visualViewport`、`hashchange`、
 *   捕获阶段 `Escape` 拦截与跨浮层互斥（`qs:popover-open`），消除各组件重复样板。
 *
 * 使用示例：
 * ```js
 * import { computeFloatingPos, bindFloatingDismiss } from "./floating.js";
 *
 * const pos = computeFloatingPos(anchor.getBoundingClientRect(), { width: 240, height: 200 }, {
 *   placement: "bottom", align: "start", gap: 6, pad: 10, maxHeight: 280, minHeight: 96
 * });
 * pop.style.top = `${pos.top}px`;
 * pop.style.left = `${pos.left}px`;
 *
 * bindFloatingDismiss({
 *   isOpen: () => Boolean(active),
 *   getPopover: () => active?.pop || null,
 *   getAnchor: () => active?.btn || null,
 *   onClose: (reason) => close({ restoreFocus: reason === "escape" })
 * });
 * ```
 */
import { applyFloatingMotion, resolveFloatingMotionVars } from "./motion.js";
import { onOtherPopoverOpen } from "./surfaces.js";

export { applyFloatingMotion, resolveFloatingMotionVars };

/**
 * 读取当前可视视口尺寸（优先 `visualViewport`，兼容移动端软键盘弹出缩高场景）。
 *
 * @param {Window|null} [win] - 视口对象，默认全局 `window`（单测可注入桩对象）
 * @returns {{ width: number, height: number }} 可视区域宽高（px）
 */
export const getViewportRect = (win = typeof window !== "undefined" ? window : null) => ({
  width: Number(win?.visualViewport?.width || win?.innerWidth || 0),
  height: Number(win?.visualViewport?.height || win?.innerHeight || 0)
});

const normalizeAnchorRect = (rect = {}) => {
  const top = Number(rect.top || 0);
  const left = Number(rect.left || 0);
  const width = rect.width !== undefined ? Number(rect.width) : Math.max(0, Number(rect.right || left) - left);
  const height = rect.height !== undefined ? Number(rect.height) : Math.max(0, Number(rect.bottom || top) - top);
  return {
    top,
    left,
    width,
    height,
    right: rect.right !== undefined ? Number(rect.right) : left + width,
    bottom: rect.bottom !== undefined ? Number(rect.bottom) : top + height
  };
};

const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

const alignCrossAxis = (start, size, popSize, align) => {
  if (align === "center") return start + (size - popSize) / 2;
  if (align === "end") return start + size - popSize;
  return start;
};

const computeHorizontalPos = ({ anchor, popW, popH, vw, vh, placement, align, gap, padX, padY, maxHeight, minHeight, flip, flipBias, flipThreshold, flipRequireFit, availWidth }) => {
  const spaceRight = Math.max(0, vw - anchor.right - gap - padX);
  const spaceLeft = Math.max(0, anchor.left - gap - padX);
  const needW = flipThreshold > 0 ? flipThreshold : popW;
  const isRight = placement === "right";
  const primarySpace = isRight ? spaceRight : spaceLeft;
  const oppSpace = isRight ? spaceLeft : spaceRight;
  const shouldFlip = flip && primarySpace < needW && (
    flipRequireFit ? oppSpace >= popW : oppSpace > primarySpace + flipBias
  );
  const finalPlacement = shouldFlip ? (isRight ? "left" : "right") : placement;
  const rawLeft = finalPlacement === "left" ? anchor.left - gap - popW : anchor.right + gap;
  const left = clamp(rawLeft, padX, Math.max(padX, vw - padX - popW));
  const availH = maxHeight > 0 ? Math.max(minHeight, Math.min(maxHeight, vh - padY * 2)) : Math.max(0, vh - padY * 2);
  const usedH = maxHeight > 0 ? Math.min(popH || availH, availH) : popH;
  const top = clamp(alignCrossAxis(anchor.top, anchor.height, usedH, align), padY, Math.max(padY, vh - padY - usedH));
  const vOrigin = align === "end" ? "bottom" : (align === "center" ? "center" : "top");
  return {
    top: Math.round(top), left: Math.round(left), placement: finalPlacement,
    flipped: finalPlacement !== placement, maxHeight: Math.floor(availH),
    availHeight: Math.floor(availH), availWidth: Math.floor(availWidth),
    transformOrigin: `${vOrigin} ${finalPlacement === "left" ? "right" : "left"}`
  };
};

const computeVerticalPos = ({ anchor, popW, popH, vw, vh, placement, align, gap, padX, padY, maxHeight, minHeight, flip, flipBias, flipThreshold, flipRequireFit, availWidth }) => {
  const spaceBelow = Math.max(0, vh - anchor.bottom - gap - padY);
  const spaceAbove = Math.max(0, anchor.top - gap - padY);
  const needH = flipThreshold > 0 ? flipThreshold : popH;
  const isBottom = placement !== "top";
  const primarySpace = isBottom ? spaceBelow : spaceAbove;
  const oppSpace = isBottom ? spaceAbove : spaceBelow;
  const shouldFlip = flip && primarySpace < needH && (
    flipRequireFit ? oppSpace >= popH : oppSpace > primarySpace + flipBias
  );
  const finalPlacement = shouldFlip ? (isBottom ? "top" : "bottom") : (isBottom ? "bottom" : "top");
  const activeSpace = finalPlacement === "top" ? spaceAbove : spaceBelow;
  const availH = maxHeight > 0 ? Math.max(minHeight, Math.min(maxHeight, activeSpace)) : Math.max(minHeight, activeSpace);
  const usedH = maxHeight > 0 ? Math.min(popH || availH, availH) : popH;
  const rawTop = finalPlacement === "top" ? anchor.top - gap - usedH : anchor.bottom + gap;
  const top = clamp(rawTop, padY, Math.max(padY, vh - padY - usedH));
  const left = clamp(alignCrossAxis(anchor.left, anchor.width, popW, align), padX, Math.max(padX, vw - padX - popW));
  const hOrigin = align === "end" ? "right" : (align === "center" ? "center" : "left");
  return {
    top: Math.round(top), left: Math.round(left), placement: finalPlacement,
    flipped: finalPlacement !== placement, maxHeight: Math.floor(availH),
    availHeight: Math.floor(availH), availWidth: Math.floor(availWidth),
    transformOrigin: `${finalPlacement === "top" ? "bottom" : "top"} ${hOrigin}`
  };
};

/**
 * 基于锚点视口坐标计算防溢出、可自动翻转的 `fixed` 浮层定位结果（纯函数，无 DOM 副作用）。
 *
 * 可重载参数：
 * - `placement`: 首选方向 `"bottom" | "top" | "left" | "right"`（默认 `"bottom"`）
 * - `align`: 交叉轴对齐 `"start" | "center" | "end"`（默认 `"start"`）
 * - `gap`: 浮层与锚点间距 px（默认 `6`）
 * - `pad` / `padX` / `padY`: 视口四边安全留白 px（默认 `10`）
 * - `maxHeight` / `minHeight`: 纵向弹层限高上限与最小可用高度（默认 `0`，即不限制）
 * - `flip`: 空间不足时是否自动翻向对侧（默认 `true`）
 * - `flipBias`: 对侧需比首选侧多出的额外余量才触发翻转（默认 `0`）
 * - `flipThreshold`: 触发翻转的自定义高度阈值（默认取 `popRect.height`）
 * - `flipRequireFit`: 为 `true` 时仅当对侧可完整容纳浮层才翻转（Tooltip / HoverCard 语义）
 * - `win`: 自定义视口对象（便于单测注入 `visualViewport`）
 *
 * @param {DOMRect|{top:number,left:number,right?:number,bottom?:number,width?:number,height?:number}} anchorRect - 锚点矩形
 * @param {{width?:number,height?:number}} [popRect] - 浮层目标尺寸（宽、高）
 * @param {object} [opts] - 定位与翻转覆写配置
 * @returns {{
 *   top: number,
 *   left: number,
 *   placement: "bottom"|"top"|"left"|"right",
 *   flipped: boolean,
 *   maxHeight: number,
 *   availHeight: number,
 *   availWidth: number,
 *   transformOrigin: string
 * }} 定位坐标与可用空间元数据
 */
export const computeFloatingPos = (anchorRect, popRect = {}, opts = {}) => {
  const {
    placement = "bottom", align = "start", gap = 6, pad = 10,
    padX = pad, padY = pad, maxHeight = 0, minHeight = 0,
    flip = true, flipBias = 0, flipThreshold = 0, flipRequireFit = false,
    win = typeof window !== "undefined" ? window : null
  } = opts;
  const { width: vw, height: vh } = getViewportRect(win);
  const ctx = {
    anchor: normalizeAnchorRect(anchorRect),
    popW: Number(popRect.width || 0),
    popH: Number(popRect.height || 0),
    vw, vh, placement, align, gap, padX, padY, maxHeight, minHeight,
    flip, flipBias, flipThreshold, flipRequireFit,
    availWidth: Math.max(0, vw - padX * 2)
  };
  return (placement === "left" || placement === "right")
    ? computeHorizontalPos(ctx)
    : computeVerticalPos(ctx);
};

const createLinkedAbortController = (signal) => {
  const ctrl = new AbortController();
  // WHY: 兼容 Safari < 17.4 / Firefox < 124 等未实现 AbortSignal.any 的浏览器环境
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener("abort", () => ctrl.abort(), { once: true });
  }
  return ctrl;
};

const bindViewportDismiss = ({ isOpen, getPopover, onClose, onResize, onScroll, resize, hashchange, blur, scroll, sig }) => {
  if (resize) {
    const handleResize = (e) => {
      if (!isOpen()) return;
      if (onResize) onResize(e);
      else onClose("resize", e);
    };
    window.addEventListener("resize", handleResize, { passive: true, signal: sig });
    window.visualViewport?.addEventListener("resize", handleResize, { passive: true, signal: sig });
  }
  if (hashchange) window.addEventListener("hashchange", (e) => { if (isOpen()) onClose("hashchange", e); }, { signal: sig });
  if (blur) window.addEventListener("blur", (e) => { if (isOpen()) onClose("blur", e); }, { signal: sig });
  if (scroll) {
    window.addEventListener("scroll", (e) => {
      if (!isOpen()) return;
      const pop = getPopover();
      if (pop && (e.target === pop || (e.target instanceof Node && pop.contains(e.target)))) return;
      if (onScroll) onScroll(e);
      else onClose("scroll", e);
    }, { capture: true, passive: true, signal: sig });
  }
};

/**
 * 为浮层统一绑定外部点击、滚动、视口缩放、路由切换、Esc 拦截与跨浮层互斥收起逻辑。
 *
 * WHY：
 * - 统一使用 `pointerdown` 替代 `mousedown`，兼顾移动端轻触空白处收起；
 * - 捕获阶段监听 `Escape` 并调用 `stopImmediatePropagation()`，防止弹窗内关闭下拉/日历时误关底层弹窗；
 * - 滚动监听自动忽略发生在浮层内部的滚动，避免长列表滚动时意外收起。
 *
 * @param {object} opts - 绑定配置
 * @param {() => boolean} opts.isOpen - 判断当前浮层是否处于打开态
 * @param {() => (Element|null)} [opts.getPopover] - 返回当前浮层节点（用于内部点击/滚动放行与互斥判定）
 * @param {() => (Element|null)} [opts.getAnchor] - 返回当前触发锚点节点（点击锚点自身不触发外部收起）
 * @param {(target: EventTarget|null) => boolean} [opts.isInside] - 额外放行判定（如点击所属 `<label>`）
 * @param {(reason: string, event?: Event) => void} opts.onClose - 关闭回调（reason: outside/escape/scroll/resize/hashchange/blur/popover）
 * @param {(event?: Event) => void} [opts.onResize] - 视口缩放自定义处理（软键盘弹出需重定位而非直接关闭时覆写）
 * @param {(event?: Event) => void} [opts.onScroll] - 外部滚动自定义处理（需跟随重定位时覆写）
 * @param {boolean} [opts.pointerOutside=true] - 是否监听外部 `pointerdown`
 * @param {boolean} [opts.escape=true] - 是否捕获阶段监听 `Escape`
 * @param {boolean} [opts.scroll=true] - 是否捕获阶段监听外部 `scroll`
 * @param {boolean} [opts.resize=true] - 是否监听 `window` 与 `visualViewport` 的 `resize`
 * @param {boolean} [opts.hashchange=true] - 是否监听 `hashchange`
 * @param {boolean} [opts.blur=false] - 是否在窗口失焦时收起（适合 Tooltip / HoverCard）
 * @param {boolean} [opts.popoverMutex=true] - 是否接入 `qs:popover-open` 互斥关闭
 * @param {(ownerEl: Element|null, anchorEl: Element|null) => boolean} [opts.isSamePopover] - 可选同源浮层判定（用于单容器管理多个菜单等场景）
 * @param {AbortSignal} [opts.signal] - 可选视图生命周期信号（视图卸载自动解绑）
 * @returns {{ dispose: () => void }} 手动解绑句柄
 */
export const bindFloatingDismiss = ({
  isOpen, getPopover = () => null, getAnchor = () => null, isInside = null,
  onClose, onResize = null, onScroll = null,
  pointerOutside = true, escape = true, scroll = true, resize = true,
  hashchange = true, blur = false, popoverMutex = true, isSamePopover = null, signal
} = {}) => {
  if (typeof document === "undefined" || typeof window === "undefined" || typeof isOpen !== "function" || typeof onClose !== "function") {
    return { dispose: () => {} };
  }
  const ctrl = createLinkedAbortController(signal);
  const sig = ctrl.signal;

  if (pointerOutside) {
    document.addEventListener("pointerdown", (e) => {
      if (!isOpen()) return;
      const t = e.target;
      if (getPopover()?.contains?.(t) || getAnchor()?.contains?.(t) || isInside?.(t)) return;
      onClose("outside", e);
    }, { signal: sig });
  }
  if (popoverMutex) {
    if (typeof isSamePopover === "function") {
      document.addEventListener("qs:popover-open", (e) => {
        if (!isOpen()) return;
        const { ownerEl, anchorEl } = e.detail || {};
        if (isSamePopover(ownerEl || null, anchorEl || null)) return;
        const pop = getPopover();
        if (pop && anchorEl && typeof pop.contains === "function") {
          try { if (pop.contains(anchorEl)) return; } catch {}
        }
        onClose("popover", e);
      }, { signal: sig });
    } else {
      onOtherPopoverOpen(getPopover, () => { if (isOpen()) onClose("popover"); }, sig);
    }
  }
  bindViewportDismiss({ isOpen, getPopover, onClose, onResize, onScroll, resize, hashchange, blur, scroll, sig });
  if (escape) {
    // 捕获阶段优先拦截 Esc，避免在弹窗内关闭子浮层时误关底层弹窗
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !isOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      onClose("escape", e);
    }, { capture: true, signal: sig });
  }

  return { dispose: () => ctrl.abort() };
};
