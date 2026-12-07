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
  const titleAttr = title ? ` title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}"` : "";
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

const closeAllMenusIn = (root) => {
  root.querySelectorAll(".qs-menu-wrap").forEach((wrap) => {
    const pop = wrap.querySelector(".qs-menu-pop");
    const trig = wrap.querySelector(".js-qs-menu-trigger");
    if (pop) pop.hidden = true;
    if (trig) trig.setAttribute("aria-expanded", "false");
  });
};

const clampMenuToViewport = (pop) => {
  pop.style.transform = "";
  pop.style.top = "";
  pop.style.bottom = "";
  const rect = pop.getBoundingClientRect();
  const pad = 10;
  const scrollWrap = pop.closest(".admin-table-wrap, .qs-pane-body");
  const bottomLimit = scrollWrap ? Math.min(window.innerHeight - pad, scrollWrap.getBoundingClientRect().bottom - 4) : window.innerHeight - pad;
  if (rect.bottom > bottomLimit && rect.top - rect.height > pad) {
    pop.style.top = "auto";
    pop.style.bottom = "calc(100% + 6px)";
  }
  let shiftX = 0;
  if (rect.right > window.innerWidth - pad) shiftX = window.innerWidth - pad - rect.right;
  if (rect.left + shiftX < pad) shiftX += pad - (rect.left + shiftX);
  if (shiftX) pop.style.transform = `translateX(${Math.round(shiftX)}px)`;
};

/**
 * 为指定容器绑定所有 `.qs-menu-wrap` 的开关、点击外部关闭、ESC 关闭及选中回调。
 * 使用事件委托，容器局部重绘后无需重复绑定。
 */
export const bindActionMenus = (root, { signal, onSelect } = {}) => {
  if (!root) return { closeAll: () => {} };
  const closeAll = () => closeAllMenusIn(root);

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
        clampMenuToViewport(pop);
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
    if (e.key === "Escape") closeAll();
  }, { signal });

  document.addEventListener("qs:popover-open", (e) => {
    const other = e.detail?.ownerEl;
    if (other && root.contains(other) && other.classList?.contains("qs-menu-pop")) return;
    closeAll();
  }, { signal });

  return { closeAll };
};
