/**
 * 全站单源头气泡下拉操作菜单组件（Action Menu）。
 *
 * 定位与职责：
 * - 统一渲染与委托管理管理操作菜单、模式选择器与列表行尾 `⋯` 更多菜单；
 * - 展开时经 `./floating.js` 计算视口 `fixed` 坐标，彻底脱离 `.qs-pane-body` 等外层滚动裁剪容器；
 * - 外部点击、滚动、缩放、`Escape` 捕获收起统一复用 `bindFloatingDismiss`。
 *
 * 使用示例：
 * ```js
 * import { renderActionMenuHtml, bindActionMenus } from "/js/ui/menu.js";
 * container.innerHTML = renderActionMenuHtml({ menuId: "row-1", icon: "more", iconOnly: true, title: "更多操作", items: [...] });
 * bindActionMenus(container, { signal, onSelect: ({ menuId, value }) => { ... } });
 * ```
 */
import { escapeHtml } from "../api.js";
import { applyFloatingMotion, bindFloatingDismiss, computeFloatingPos, getViewportRect } from "./floating.js";
import { iconSvg } from "./icons.js";
import { animateOutAndHide, showAnimated } from "./motion.js";
import { notifyPopoverOpen } from "./surfaces.js";

const buildItemHtml = (item) => {
  if (item.type === "sep") return '<div class="qs-menu-sep" role="separator"></div>';
  if (item.type === "group") return `<div class="qs-menu-group-label">${escapeHtml(item.label || "")}</div>`;
  const cls = ["qs-menu-item"];
  if (item.active) cls.push("is-active");
  if (item.danger) cls.push("is-danger");
  const extraAttrs = Object.entries(item.data || {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => ` data-${k}="${escapeHtml(String(v))}"`)
    .join("");
  return `
    <button type="button" class="${cls.join(" ")}" role="menuitem" data-qs-menu-value="${escapeHtml(item.value || "")}"${extraAttrs}>
      ${item.icon ? iconSvg(item.icon, 14) : ""}
      <span>${escapeHtml(item.label || "")}</span>
      ${item.meta !== undefined && item.meta !== "" ? `<span class="qs-menu-item-meta">${escapeHtml(String(item.meta))}</span>` : ""}
    </button>
  `;
};

/**
 * 渲染统一气泡下拉菜单按钮与弹层。
 *
 * @param {object} opts - 菜单配置
 * @param {string} opts.menuId - 菜单唯一标识（选中回调透传）
 * @param {string} [opts.label=""] - 按钮文字（`iconOnly: true` 时隐藏）
 * @param {string} [opts.icon=""] - `icons.js` 图标名
 * @param {boolean} [opts.caret=true] - 是否展示右侧向下箭头
 * @param {"primary"|"secondary"|"soft"|"ghost"|"danger"} [opts.variant="ghost"] - 按钮视觉层级
 * @param {"sm"|""|"lg"} [opts.size="sm"] - 按钮尺寸
 * @param {boolean} [opts.iconOnly=false] - 是否为纯图标按钮
 * @param {"left"|"right"} [opts.align="right"] - 弹层对齐方向
 * @param {string} [opts.title=""] - 悬浮提示（纯图标默认兜底“更多操作”）
 * @param {string} [opts.triggerAttrs=""] - 附加到触发按钮上的 HTML 属性字符串
 * @param {Array<object>} [opts.items=[]] - 菜单项（支持 `{ type: "sep" | "group" }` 与常规 `{ value, label, icon, meta, active, danger, data }`）
 * @returns {string} HTML 字符串
 */
export const renderActionMenuHtml = ({
  menuId,
  label = "",
  icon = "",
  caret = true,
  variant = "ghost",
  size = "sm",
  iconOnly = false,
  align = "right",
  title = "",
  triggerAttrs = "",
  items = []
}) => {
  const btnCls = ["qs-btn", `qs-btn--${variant}`, size ? `qs-btn--${size}` : "", iconOnly ? "qs-btn--icon" : ""].filter(Boolean).join(" ");
  const popCls = `qs-menu-pop${align === "right" ? " qs-menu-pop--right" : ""}`;
  const resolvedTitle = title || (iconOnly ? "更多操作" : "");
  const titleAttr = resolvedTitle ? ` title="${escapeHtml(resolvedTitle)}" aria-label="${escapeHtml(resolvedTitle)}"` : "";
  return `
    <div class="qs-menu-wrap" data-qs-menu-id="${escapeHtml(menuId)}">
      <button type="button" class="${btnCls} js-qs-menu-trigger" aria-haspopup="menu" aria-expanded="false"${titleAttr}${triggerAttrs ? ` ${triggerAttrs}` : ""}>
        ${icon ? iconSvg(icon, 14) : ""}
        ${!iconOnly && label ? `<span>${escapeHtml(label)}</span>` : ""}
        ${!iconOnly && caret ? iconSvg("chevronDown", 13) : ""}
      </button>
      <div class="${popCls}" role="menu" hidden>
        ${items.map(buildItemHtml).join("")}
      </div>
    </div>
  `;
};

const resetMenuPosition = (pop) => {
  pop.style.position = "";
  pop.style.top = "";
  pop.style.bottom = "";
  pop.style.left = "";
  pop.style.right = "";
  pop.style.maxHeight = "";
  pop.style.transform = "";
  pop.style.transformOrigin = "";
  pop.style.zIndex = "";
  pop.style.removeProperty?.("--qs-pop-x");
  pop.style.removeProperty?.("--qs-pop-y");
};

const closeAllMenusIn = (root) => {
  root.querySelectorAll(".qs-menu-wrap").forEach((wrap) => {
    const pop = wrap.querySelector(".qs-menu-pop");
    const trig = wrap.querySelector(".js-qs-menu-trigger");
    if (pop && !pop.hidden && !pop.classList?.contains?.("is-leaving")) {
      animateOutAndHide(pop, { timeoutMs: 120, onDone: () => resetMenuPosition(pop) });
    }
    if (trig) trig.setAttribute("aria-expanded", "false");
  });
};

/**
 * 基于触发按钮视口坐标以 `fixed` 定位弹层，彻底脱离外层滚动容器裁剪边界。
 *
 * @param {HTMLElement} pop - 菜单弹层节点
 * @param {HTMLElement} trig - 触发按钮节点
 * @param {Window} [win=window] - 可选视口对象（供单测注入）
 */
export const positionMenuToViewport = (pop, trig, win = window) => {
  resetMenuPosition(pop);
  if (!trig || typeof trig.getBoundingClientRect !== "function") return;
  const pad = 10;
  const { height: vh } = getViewportRect(win);
  const tr = trig.getBoundingClientRect();

  pop.style.position = "fixed";
  pop.style.right = "auto";
  pop.style.bottom = "auto";
  // WHY: 使用单源头层级令牌，保持高于模态框内容且低于 Tooltip，避免在弹窗或全屏画布内展开操作菜单被遮挡
  pop.style.zIndex = "var(--qs-z-menu-fixed, 1315)";
  pop.style.maxHeight = `${Math.max(120, Math.min(400, vh - pad * 2))}px`;

  const rect = pop.getBoundingClientRect();
  const naturalH = Math.min(Math.max(rect.height, (pop.scrollHeight || 0) + 4), 400);
  const alignRight = Boolean(pop.classList?.contains("qs-menu-pop--right"));
  const pos = computeFloatingPos(tr, { width: rect.width, height: naturalH }, {
    placement: "bottom",
    align: alignRight ? "end" : "start",
    gap: 6,
    pad,
    maxHeight: 400,
    minHeight: 120,
    win
  });

  pop.style.maxHeight = `${pos.maxHeight}px`;
  pop.style.top = `${pos.top}px`;
  pop.style.left = `${pos.left}px`;
  applyFloatingMotion(pop, pos, { align: alignRight ? "end" : "start" });
};

/**
 * 为指定容器委托绑定所有 `.qs-menu-wrap` 的开关、外部收起、`Escape` 关闭与选中回调。
 * 容器局部重绘后无需重复绑定；传入 `signal` 后随视图卸载自动清理。
 *
 * @param {Element|null} root - 容器节点
 * @param {object} [opts]
 * @param {AbortSignal} [opts.signal] - 视图生命周期信号
 * @param {(payload: { menuId: string, value: string, itemEl: Element, wrapEl: Element }) => void} [opts.onSelect] - 菜单项点击回调
 * @returns {{ closeAll: () => void }}
 */
export const bindActionMenus = (root, { signal, onSelect } = {}) => {
  if (!root) return { closeAll: () => {} };
  const closeAll = () => closeAllMenusIn(root);
  const getOpenPop = () => root.querySelector(".qs-menu-pop:not([hidden]):not(.is-leaving)");

  root.addEventListener("click", (e) => {
    const trig = e.target.closest(".js-qs-menu-trigger");
    if (trig && root.contains(trig)) {
      e.stopPropagation();
      const wrap = trig.closest(".qs-menu-wrap");
      const pop = wrap?.querySelector(".qs-menu-pop");
      if (!pop) return;
      const willOpen = pop.hidden || pop.classList?.contains?.("is-leaving");
      closeAll();
      if (willOpen) {
        notifyPopoverOpen(pop, trig);
        showAnimated(pop);
        trig.setAttribute("aria-expanded", "true");
        positionMenuToViewport(pop, trig);
      }
      return;
    }

    const itemBtn = e.target.closest("[data-qs-menu-value]");
    if (itemBtn && root.contains(itemBtn)) {
      e.stopPropagation();
      const wrap = itemBtn.closest(".qs-menu-wrap");
      const menuId = wrap?.dataset.qsMenuId || "";
      const value = itemBtn.dataset.qsMenuValue || "";
      closeAll();
      onSelect?.({ menuId, value, itemEl: itemBtn, wrapEl: wrap });
      return;
    }

    if (!e.target.closest(".qs-menu-wrap")) closeAll();
  }, { signal });

  bindFloatingDismiss({
    isOpen: () => Boolean(getOpenPop()),
    getPopover: getOpenPop,
    isInside: (t) => Boolean(t instanceof Element && t.closest(".qs-menu-wrap") && root.contains(t)),
    isSamePopover: (other) => Boolean(other && root.contains(other) && other.classList?.contains("qs-menu-pop")),
    onClose: () => closeAll(),
    signal
  });

  return { closeAll };
};
