/**
 * 全站单源头容器表面与跨浮层互斥原语（Surfaces & Popover Mutex）。
 *
 * 定位与职责：
 * - 提供通高三段面板（`renderPaneHtml`）、统一二级页签条（`renderTabsHtml`）与移动端激活页签居中滚入；
 * - 提供全站浮层互斥事件总线（`notifyPopoverOpen` / `onOtherPopoverOpen`），供 `floating.js` 及所有弹出层共享。
 *
 * 使用示例：
 * ```js
 * import { renderPaneHtml, renderTabsHtml } from "/js/ui/surfaces.js";
 * root.innerHTML = renderPaneHtml({ headHtml: renderTabsHtml({ items, activeValue }), bodyHtml });
 * ```
 */
import { escapeHtml } from "../api.js";
import { iconSvg } from "./icons.js";

/**
 * 渲染通高三段工作面板（Pane：Head / Body / Foot）。
 * 左右双栏或多栏组合时天然顶底齐平、各自独立滚动。
 *
 * @param {object} [opts] - 面板配置
 * @param {string} [opts.id=""] - `<section>` 节点 `id`
 * @param {string} [opts.className=""] - 面板外层追加类名
 * @param {string} [opts.headHtml=""] - 顶栏内容 HTML（为空时不渲染 head）
 * @param {string} [opts.headClass=""] - 顶栏追加类名（如 `qs-pane-head--stack`）
 * @param {string} [opts.bodyId=""] - 主体容器 `id`
 * @param {string} [opts.bodyClass=""] - 主体追加类名（如 `qs-pane-body--flush` / `qs-pane-body--flex`）
 * @param {string} [opts.bodyHtml=""] - 主体内容 HTML
 * @param {string} [opts.footId=""] - 底栏容器 `id`
 * @param {string} [opts.footClass=""] - 底栏追加类名
 * @param {string} [opts.footHtml=""] - 底栏内容 HTML
 * @returns {string} HTML 字符串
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
 *
 * @param {object} [opts] - 页签配置
 * @param {Array<{value:string,label:string,icon?:string,count?:number|string}>} [opts.items=[]] - 页签项
 * @param {string} [opts.activeValue=""] - 当前激活项值
 * @param {string} [opts.dataAttr="tab"] - 按钮上 `data-<dataAttr>` 属性名
 * @param {string} [opts.btnClass=""] - 每个页签按钮追加类名（如 `js-sec-tab`）
 * @param {string} [opts.ariaLabel="页面视图切换"] - `tablist` 无障碍标签
 * @param {string} [opts.className=""] - 外层容器追加类名
 * @returns {string} HTML 字符串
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

/**
 * 将横向可滚页签条中当前激活项温和滚入可视区，避免移动端激活页签被裁切在边缘。
 *
 * @param {Document|Element} [root=document] - 扫描根容器
 */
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

/**
 * 广播浮层/下拉菜单打开事件（`qs:popover-open`），确保全站浮窗互斥（同时仅展开一个）。
 *
 * @param {Element|null} ownerEl - 新打开的浮层根节点
 * @param {Element|null} [anchorEl=ownerEl] - 触发锚点节点（用于允许浮层内嵌套子浮层展开）
 */
export const notifyPopoverOpen = (ownerEl, anchorEl = ownerEl) => {
  if (typeof document === "undefined") return;
  document.dispatchEvent(new CustomEvent("qs:popover-open", { detail: { ownerEl, anchorEl } }));
};

/**
 * 监听站内其他浮层打开事件；若新浮层锚点不在当前浮层内部，则执行关闭回调。
 *
 * @param {Element|(() => Element|null)} ownerOrGetter - 当前浮层节点或其动态获取函数
 * @param {() => void} onClose - 互斥触发时的关闭回调
 * @param {AbortSignal} [signal] - 可选视图生命周期信号
 */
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
