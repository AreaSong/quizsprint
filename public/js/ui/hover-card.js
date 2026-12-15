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
import { bindFloatingDismiss, computeFloatingPos, getViewportRect } from "./floating.js";

/**
 * 为容器内匹配选择器的元素委托挂载悬浮详情卡。
 *
 * @param {Element|null} container - 委托监听容器
 * @param {object} opts - 挂载选项
 * @param {string} opts.selector - 触发元素的 CSS 选择器
 * @param {(el: Element) => string} opts.renderHtml - 返回安全转义 HTML 的渲染函数（返回空字符串则不展示）
 * @param {number} [opts.width=296] - 卡片默认宽度（px，窄屏自动收缩至 `100vw - 24px`）
 * @param {number} [opts.delayMs=60] - 悬停延迟毫秒数
 * @param {AbortSignal} [opts.signal] - 视图生命周期信号（卸载时自动销毁卡片并解绑监听）
 * @returns {{ hide: () => void } | null}
 */
export const attachHoverCard = (container, {
  selector,
  renderHtml,
  width = 296,
  delayMs = 60,
  signal
} = {}) => {
  if (!container || !selector || typeof renderHtml !== "function") return null;
  const card = document.createElement("div");
  card.setAttribute("role", "tooltip");
  card.style.cssText = `
    position:fixed;left:0;top:0;z-index:1350;width:${width}px;max-width:calc(100vw - 24px);padding:11px 13px;pointer-events:none;
    background:var(--surface);border:1px solid var(--line-strong,var(--line));border-radius:12px;
    box-shadow:0 14px 36px rgba(0,0,0,0.34);opacity:0;transform:translateY(4px);
    transition:opacity 110ms ease,transform 110ms ease;visibility:hidden;
  `;
  document.body.appendChild(card);

  let showTimer = null;
  let activeEl = null;

  const hide = () => {
    if (showTimer) { clearTimeout(showTimer); showTimer = null; }
    activeEl = null;
    card.style.opacity = "0";
    card.style.transform = "translateY(4px)";
    card.style.visibility = "hidden";
  };

  const positionCard = (el) => {
    const { width: vw } = getViewportRect();
    const cw = card.offsetWidth || Math.min(width, vw - 24);
    const ch = card.offsetHeight || 168;
    const pos = computeFloatingPos(el.getBoundingClientRect(), { width: cw, height: ch }, {
      placement: "bottom",
      align: "center",
      gap: 8,
      padX: 12,
      padY: 10,
      flipRequireFit: true
    });
    card.style.left = `${pos.left}px`;
    card.style.top = `${pos.top}px`;
  };

  const triggerShow = (el) => {
    if (!el || el === activeEl) return;
    if (showTimer) clearTimeout(showTimer);
    showTimer = setTimeout(() => {
      const html = renderHtml(el);
      if (!html) return;
      activeEl = el;
      card.innerHTML = html;
      card.style.visibility = "visible";
      positionCard(el);
      card.style.opacity = "1";
      card.style.transform = "translateY(0)";
    }, delayMs);
  };

  container.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const el = e.target.closest(selector);
    if (el) triggerShow(el);
  }, { signal });

  container.addEventListener("pointerout", (e) => {
    if (!activeEl && !showTimer) return;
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
  container.closest(".admin-table-wrap")?.addEventListener("scroll", hide, { passive: true, signal });

  bindFloatingDismiss({
    isOpen: () => Boolean(activeEl || showTimer),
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
  signal?.addEventListener("abort", () => { hide(); card.remove(); }, { once: true });

  return { hide };
};
