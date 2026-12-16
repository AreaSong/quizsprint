/**
 * 全站单源头 60ms 极速悬浮详情卡引擎（Hover Card）。
 *
 * 定位与职责：
 * - 替代原生慢速 `title` 框，为表格单元格、统计徽章、设备画像等提供富文本悬浮详情；
 * - 视口防裁切定位与跨容器滚动/缩放/路由切换/浮层互斥收起统一复用 `./floating.js`。
 *
 * 使用示例：
 * ```js
 * import { attachHoverCard } from "/js/ui/hover-card.js";
 * attachHoverCard(tbody, { selector: ".js-cell-tip", renderHtml: (el) => `<strong>...</strong>`, width: 300, signal });
 * ```
 */
import { applyFloatingMotion, bindFloatingDismiss, computeFloatingPos, getViewportRect } from "./floating.js";

const positionHoverCard = (card, el, { width, placement, align }) => {
  const { width: vw } = getViewportRect();
  const cw = card.offsetWidth || Math.min(width, vw - 24);
  const ch = card.offsetHeight || 168;
  const pos = computeFloatingPos(el.getBoundingClientRect(), { width: cw, height: ch }, {
    placement,
    align,
    gap: 8,
    padX: 12,
    padY: 10,
    flipRequireFit: true
  });
  card.style.left = `${pos.left}px`;
  card.style.top = `${pos.top}px`;
  applyFloatingMotion(card, pos, { align, distance: 5 });
};

const bindHoverCardEvents = (container, { selector, triggerShow, hide, isOpen, card, signal }) => {
  container.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const el = e.target.closest(selector);
    if (el) triggerShow(el);
  }, { signal });
  container.addEventListener("pointerout", (e) => {
    if (!isOpen()) return;
    const fromEl = e.target.closest(selector);
    if (!fromEl) return;
    if (e.relatedTarget && fromEl.contains(e.relatedTarget)) return;
    hide();
  }, { signal });
  container.addEventListener("focusin", (e) => {
    const el = e.target.closest(selector);
    if (el) triggerShow(el);
  }, { signal });
  container.addEventListener("focusout", hide, { signal });
  container.addEventListener("click", hide, { signal });
  bindFloatingDismiss({
    isOpen,
    getPopover: () => card,
    onClose: hide,
    pointerOutside: false,
    escape: false,
    scroll: true,
    resize: true,
    hashchange: true,
    blur: true,
    popoverMutex: true,
    signal
  });
};

/**
 * 为容器内匹配选择器的元素委托挂载悬浮详情卡。
 *
 * @param {Element|null} container - 委托监听容器
 * @param {object} opts - 挂载选项
 * @param {string} opts.selector - 触发元素的 CSS 选择器
 * @param {(el: Element) => string} opts.renderHtml - 返回安全转义 HTML 的渲染函数（返回空字符串则不展示）
 * @param {number} [opts.width=296] - 卡片默认宽度（px，窄屏自动收缩至 `100vw - 24px`）
 * @param {number} [opts.delayMs=60] - 悬停延迟毫秒数
 * @param {"bottom"|"top"|"left"|"right"} [opts.placement="bottom"] - 首选弹出方向覆写
 * @param {"start"|"center"|"end"} [opts.align="center"] - 交叉轴对齐覆写
 * @param {string} [opts.className=""] - 卡片外层追加业务类名（用于局部覆写样式）
 * @param {AbortSignal} [opts.signal] - 视图生命周期信号（卸载时自动销毁卡片并解绑监听）
 * @returns {{ hide: () => void } | null}
 */
export const attachHoverCard = (container, {
  selector, renderHtml, width = 296, delayMs = 60, placement = "bottom", align = "center", className = "", signal
} = {}) => {
  if (!container || !selector || typeof renderHtml !== "function") return null;
  const card = document.createElement("div");
  card.className = ["qs-hover-card", className].filter(Boolean).join(" ");
  card.setAttribute("role", "tooltip");
  card.style.width = `${width}px`;
  document.body.appendChild(card);

  let showTimer = null;
  let activeEl = null;
  const hide = () => {
    if (showTimer) { clearTimeout(showTimer); showTimer = null; }
    activeEl = null;
    card.classList.remove("is-visible");
  };
  const triggerShow = (el) => {
    if (!el || el === activeEl) return;
    if (showTimer) clearTimeout(showTimer);
    showTimer = setTimeout(() => {
      const html = renderHtml(el);
      if (!html) return;
      activeEl = el;
      card.innerHTML = html;
      positionHoverCard(card, el, { width, placement, align });
      card.classList.add("is-visible");
    }, delayMs);
  };

  bindHoverCardEvents(container, { selector, triggerShow, hide, isOpen: () => Boolean(activeEl || showTimer), card, signal });
  signal?.addEventListener("abort", () => { hide(); card.remove(); }, { once: true });
  return { hide };
};
