import { escapeHtml } from "../api.js";
import { iconSvg } from "./icons.js";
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
 * 可复用于：管理操作菜单、模式选择器、列表行尾 `⋯` 更多菜单。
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
  pop.style.zIndex = "";
};

const closeAllMenusIn = (root) => {
  root.querySelectorAll(".qs-menu-wrap").forEach((wrap) => {
    const pop = wrap.querySelector(".qs-menu-pop");
    const trig = wrap.querySelector(".js-qs-menu-trigger");
    if (pop) { pop.hidden = true; resetMenuPosition(pop); }
    if (trig) trig.setAttribute("aria-expanded", "false");
  });
};

/**
 * 基于触发按钮视口坐标以 fixed 定位弹层，彻底脱离外层滚动容器（.qs-pane-body 等）裁剪边界。
 */
export const positionMenuToViewport = (pop, trig, win = window) => {
  resetMenuPosition(pop);
  if (!trig || typeof trig.getBoundingClientRect !== "function") return;
  const pad = 10;
  const gap = 6;
  const vw = win.visualViewport?.width || win.innerWidth;
  const vh = win.visualViewport?.height || win.innerHeight;
  const tr = trig.getBoundingClientRect();

  pop.style.position = "fixed";
  pop.style.right = "auto";
  pop.style.bottom = "auto";
  pop.style.zIndex = "1315";
  pop.style.maxHeight = `${Math.max(120, Math.min(400, vh - pad * 2))}px`;

  const rect = pop.getBoundingClientRect();
  const popW = rect.width;
  const naturalH = Math.min(Math.max(rect.height, (pop.scrollHeight || 0) + 4), 400);
  const spaceBelow = Math.max(0, vh - tr.bottom - gap - pad);
  const spaceAbove = Math.max(0, tr.top - gap - pad);
  const openAbove = naturalH > spaceBelow && spaceAbove > spaceBelow;
  const availH = Math.max(120, Math.min(400, openAbove ? spaceAbove : spaceBelow));
  const finalH = Math.min(naturalH, availH);

  pop.style.maxHeight = `${Math.floor(availH)}px`;
  const top = openAbove
    ? Math.max(pad, tr.top - gap - finalH)
    : Math.min(vh - pad - finalH, tr.bottom + gap);
  const alignRight = Boolean(pop.classList?.contains("qs-menu-pop--right"));
  const rawLeft = alignRight ? tr.right - popW : tr.left;
  const left = Math.max(pad, Math.min(vw - pad - popW, rawLeft));

  pop.style.top = `${Math.round(top)}px`;
  pop.style.left = `${Math.round(left)}px`;
};

/**
 * 为指定容器绑定所有 `.qs-menu-wrap` 的开关、点击外部关闭、ESC 关闭及选中回调。
 * 使用事件委托，容器局部重绘后无需重复绑定。
 */
export const bindActionMenus = (root, { signal, onSelect } = {}) => {
  if (!root) return { closeAll: () => {} };
  const closeAll = () => closeAllMenusIn(root);
  const hasOpenMenu = () => Boolean(root.querySelector(".qs-menu-pop:not([hidden])"));

  root.addEventListener("click", (e) => {
    const trig = e.target.closest(".js-qs-menu-trigger");
    if (trig && root.contains(trig)) {
      e.stopPropagation();
      const wrap = trig.closest(".qs-menu-wrap");
      const pop = wrap?.querySelector(".qs-menu-pop");
      if (!pop) return;
      const willOpen = pop.hidden;
      closeAll();
      if (willOpen) {
        notifyPopoverOpen(pop, trig);
        pop.hidden = false;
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

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".qs-menu-wrap") || !root.contains(e.target)) closeAll();
  }, { signal });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !hasOpenMenu()) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    closeAll();
  }, { signal, capture: true });

  window.addEventListener("scroll", (e) => {
    if (!hasOpenMenu()) return;
    if (e.target?.closest?.(".qs-menu-pop")) return;
    closeAll();
  }, { signal, capture: true, passive: true });

  window.addEventListener("resize", () => {
    if (hasOpenMenu()) closeAll();
  }, { signal });

  document.addEventListener("qs:popover-open", (e) => {
    const other = e.detail?.ownerEl;
    if (other && root.contains(other) && other.classList?.contains("qs-menu-pop")) return;
    closeAll();
  }, { signal });

  return { closeAll };
};
