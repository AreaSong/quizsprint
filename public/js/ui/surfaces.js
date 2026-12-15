import { escapeHtml } from "../api.js";
import { iconSvg } from "./icons.js";

/**
 * 渲染通高三段工作面板（Pane：Head / Body / Foot）。
 * 左右双栏或多栏组合时天然顶底齐平、各自独立滚动。
 */
export const renderPaneHtml = ({
  id = "",
  className = "",
  headHtml = "",
  headClass = "",
  bodyId = "",
  bodyClass = "",
  bodyHtml = "",
  footId = "",
  footClass = "",
  footHtml = ""
} = {}) => `
  <section${id ? ` id="${escapeHtml(id)}"` : ""} class="qs-pane${className ? ` ${className}` : ""}">
    ${headHtml ? `<div class="qs-pane-head${headClass ? ` ${headClass}` : ""}">${headHtml}</div>` : ""}
    <div${bodyId ? ` id="${escapeHtml(bodyId)}"` : ""} class="qs-pane-body${bodyClass ? ` ${bodyClass}` : ""}">${bodyHtml}</div>
    ${(footHtml || footId) ? `<div${footId ? ` id="${escapeHtml(footId)}"` : ""} class="qs-pane-foot${footClass ? ` ${footClass}` : ""}">${footHtml}</div>` : ""}
  </section>
`;

/**
 * 渲染全站统一二级页签条（Tabs）。
 */
export const renderTabsHtml = ({
  items = [],
  activeValue = "",
  dataAttr = "tab",
  btnClass = "",
  ariaLabel = "页面视图切换",
  className = ""
} = {}) => `
  <div class="qs-tabs${className ? ` ${className}` : ""}" role="tablist" aria-label="${escapeHtml(ariaLabel)}">
    ${items.map((it) => {
      const on = String(it.value) === String(activeValue);
      return `
        <button type="button" class="qs-tab-btn${btnClass ? ` ${btnClass}` : ""}${on ? " is-active active" : ""}" role="tab" aria-selected="${on ? "true" : "false"}" data-${dataAttr}="${escapeHtml(String(it.value))}">
          ${it.icon ? iconSvg(it.icon, 14) : ""}
          <span>${escapeHtml(it.label || "")}</span>
          ${it.count !== undefined && it.count !== null ? `<span class="qs-tab-cnt">${escapeHtml(String(it.count))}</span>` : ""}
        </button>
      `;
    }).join("")}
  </div>
`;

/** 将横向可滚页签条中当前激活项温和滚入可视区，避免移动端激活页签被裁切在边缘 */
export const scrollActiveTabsIntoView = (root = document) => {
  if (typeof requestAnimationFrame !== "function" || !root?.querySelectorAll) return;
  requestAnimationFrame(() => {
    const pairs = [
      [".qs-tabs", ".qs-tab-btn.is-active, .qs-tab-btn.active"],
      [".learn-top-nav-slot", ".learn-top-tab.is-active"],
      [".admin-subbar-left", ".admin-sub-btn.active"]
    ];
    for (const [wrapSel, activeSel] of pairs) {
      root.querySelectorAll(wrapSel).forEach((wrap) => {
        if (wrap.scrollWidth <= wrap.clientWidth + 2) return;
        const active = wrap.querySelector(activeSel);
        if (!active) return;
        const target = active.offsetLeft - Math.max(12, Math.round((wrap.clientWidth - active.offsetWidth) / 2));
        wrap.scrollLeft = Math.max(0, target);
      });
    }
  });
};

/** 广播浮层/下拉菜单打开事件，确保全站浮窗互斥（同时仅展开一个） */
export const notifyPopoverOpen = (ownerEl, anchorEl = ownerEl) => {
  if (typeof document === "undefined") return;
  document.dispatchEvent(new CustomEvent("qs:popover-open", { detail: { ownerEl, anchorEl } }));
};

/** 监听站内其他浮层打开事件；若新浮层锚点不在当前浮层内部，则执行关闭回调 */
export const onOtherPopoverOpen = (ownerOrGetter, onClose, signal) => {
  if (typeof document === "undefined") return;
  document.addEventListener("qs:popover-open", (e) => {
    const owner = typeof ownerOrGetter === "function" ? ownerOrGetter() : ownerOrGetter;
    const { ownerEl: other, anchorEl } = e.detail || {};
    if (owner && other === owner) return;
    if (owner && anchorEl && typeof owner.contains === "function") {
      try { if (owner.contains(anchorEl)) return; } catch {}
    }
    onClose();
  }, signal ? { signal } : undefined);
};
