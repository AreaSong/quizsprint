/**
 * 全站单源头展示型基础原语（Segmented / StatStrip / EmptyState）。
 *
 * 定位与职责：
 * - 统一渲染分段切换条（`renderSegmentedHtml`）、紧凑一行数据条（`renderStatStripHtml`）与空状态卡片（`renderEmptyStateHtml`）；
 * - 表单控件（开关、复选框、筛选胶囊、单选组、按钮、折叠块）请使用同目录 `./controls.js`。
 *
 * 使用示例：
 * ```js
 * import { renderSegmentedHtml, renderStatStripHtml, renderEmptyStateHtml } from "/js/ui/primitives.js";
 * ```
 */
import { escapeHtml } from "../api.js";
import { buildHtmlAttrs } from "./controls.js";
import { iconSvg } from "./icons.js";

/**
 * 渲染分段切换条（Segmented Control），替代成排描边胶囊。
 *
 * @param {object} [opts] - 分段条配置
 * @param {string} [opts.id=""] - 外层容器 `id`
 * @param {Array<{value:string,label:string,id?:string,title?:string,icon?:string,count?:number|string,btnClass?:string,attrs?:Record<string,unknown>|string}>} [opts.items=[]] - 分段项
 * @param {string} [opts.activeValue=""] - 当前选中值
 * @param {string} [opts.dataAttr="seg-val"] - 按钮上 `data-<dataAttr>` 属性名
 * @param {string} [opts.ariaLabel="选项切换"] - 无障碍标签
 * @param {boolean} [opts.scrollable=false] - 窄屏是否允许横向滚动
 * @param {string} [opts.className=""] - 容器追加类名
 * @param {string} [opts.btnClass=""] - 所有分段按钮统一追加类名（如 `js-xxx` 事件钩子）
 * @param {Record<string, unknown>|string} [opts.wrapAttrs=""] - 外层容器扩展属性
 * @returns {string} HTML 字符串
 */
export const renderSegmentedHtml = ({
  id = "",
  items = [],
  activeValue = "",
  dataAttr = "seg-val",
  ariaLabel = "选项切换",
  scrollable = false,
  className = "",
  btnClass = "",
  wrapAttrs = ""
} = {}) => {
  const cls = ["qs-seg", scrollable ? "qs-seg--scroll" : "", className].filter(Boolean).join(" ");
  const idAttr = id ? ` id="${escapeHtml(id)}"` : "";
  const extraWrap = buildHtmlAttrs(wrapAttrs);
  return `
    <div${idAttr} class="${escapeHtml(cls)}" role="tablist" aria-label="${escapeHtml(ariaLabel)}"${extraWrap}>
      ${items.map((it) => {
        const active = String(it.value) === String(activeValue);
        const lbl = escapeHtml(it.label || "");
        const titleText = escapeHtml(it.title || it.label || "");
        const bCls = ["qs-seg-btn", btnClass, it.btnClass || "", active ? "is-active" : ""].filter(Boolean).join(" ");
        const itemId = it.id ? ` id="${escapeHtml(it.id)}"` : "";
        const itemExtra = buildHtmlAttrs(it.attrs);
        return `
          <button type="button"${itemId} class="${escapeHtml(bCls)}" role="tab" aria-selected="${active ? "true" : "false"}" title="${titleText}" aria-label="${lbl}" data-${dataAttr}="${escapeHtml(String(it.value))}"${itemExtra}>
            ${it.icon ? iconSvg(it.icon, 14) : ""}
            <span>${lbl}</span>
            ${it.count !== undefined && it.count !== null ? `<span class="qs-seg-cnt">${escapeHtml(String(it.count))}</span>` : ""}
          </button>
        `;
      }).join("")}
    </div>
  `;
};

/**
 * 渲染紧凑一行数据条（StatStrip）。
 *
 * @param {Array<{value:string|number,label:string,tone?:"accent"|"ok"|"warn"|"bad"}>} [items=[]] - 指标列表
 * @returns {string} HTML 字符串
 */
export const renderStatStripHtml = (items = []) => {
  if (!items.length) return "";
  return `
    <div class="qs-stat-strip">
      ${items.map((it) => `
        <div class="qs-stat-item${it.tone ? ` is-${escapeHtml(it.tone)}` : ""}">
          <strong class="qs-stat-val">${escapeHtml(String(it.value ?? 0))}</strong>
          <span class="qs-stat-lbl">${escapeHtml(it.label || "")}</span>
        </div>
      `).join("")}
    </div>
  `;
};

/**
 * 渲染全站统一空状态组件。
 *
 * @param {object} [opts] - 空状态配置
 * @param {string} [opts.icon="book"] - `icons.js` 图标名
 * @param {string} [opts.title="暂无内容"] - 主标题
 * @param {string} [opts.desc=""] - 辅助说明
 * @param {string} [opts.actionHtml=""] - 底部操作区 HTML
 * @returns {string} HTML 字符串
 */
export const renderEmptyStateHtml = ({ icon = "book", title = "暂无内容", desc = "", actionHtml = "" } = {}) => `
  <div class="qs-panel empty-state" style="margin:18px auto;">
    <div class="empty-state-icon">${iconSvg(icon, 20)}</div>
    <strong style="font-size:0.875rem;">${escapeHtml(title)}</strong>
    ${desc ? `<p class="muted-text" style="margin:0;">${escapeHtml(desc)}</p>` : ""}
    ${actionHtml ? `<div style="margin-top:8px;">${actionHtml}</div>` : ""}
  </div>
`;
