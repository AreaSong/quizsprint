/**
 * 全站单源头横向无缝滚动公告条组件（Marquee Ticker）。
 *
 * 定位与职责：
 * - 单条内容静止展示、多条内容匀速无缝滚动，鼠标悬停或键盘聚焦自动暂停，支持 `prefers-reduced-motion`；
 * - 视觉样式单源头位于 `public/css/ui-kit.css`（`.qs-ticker`）。
 *
 * 使用示例：
 * ```js
 * import { renderTickerHtml } from "/js/ui/ticker.js";
 * host.innerHTML = renderTickerHtml({ leadText: "考务动态", items: [{ title: "期末模拟", badge: "进行中", tone: "ok" }] });
 * ```
 */
import { escapeHtml } from "../api.js";
import { iconSvg } from "./icons.js";

const buildDataAttrs = (attrs = {}) => Object.entries(attrs)
  .filter(([, v]) => v !== undefined && v !== null && v !== "")
  .map(([k, v]) => ` data-${k}="${escapeHtml(String(v))}"`)
  .join("");

const renderItemHtml = (item) => {
  const badge = item.badge
    ? `<span class="qs-tag ${item.tone ? `qs-tag--${escapeHtml(item.tone)}` : ""}">${escapeHtml(item.badge)}</span>`
    : "";
  const meta = item.meta ? `<span class="qs-ticker-meta">${escapeHtml(item.meta)}</span>` : "";
  const attrs = buildDataAttrs(item.data);
  const titleAttr = item.tooltip ? ` title="${escapeHtml(item.tooltip)}"` : "";
  return `
    <button type="button" class="qs-ticker-item"${attrs}${titleAttr}>
      ${badge}
      <strong>${escapeHtml(item.title || "")}</strong>
      ${meta}
    </button>
  `;
};

/**
 * 渲染单行横向无缝滚动公告条（Marquee Ticker）。
 * 鼠标悬停或键盘聚焦时自动暂停；单条内容自动切换静止态，多条无缝循环滚动。
 *
 * @param {object} [opts] - 公告条配置
 * @param {string} [opts.id=""] - 容器 `id`
 * @param {string} [opts.leadIcon="bell"] - 左侧图标名（`icons.js`）
 * @param {string} [opts.leadText="动态"] - 左侧引导标题与区域 `aria-label`
 * @param {Array<{title:string,badge?:string,tone?:string,meta?:string,tooltip?:string,data?:Record<string,unknown>}>} [opts.items=[]] - 滚动条目
 * @param {string} [opts.rightHtml=""] - 右侧固定操作区 HTML
 * @param {number} [opts.speedSec=0] - 自定义滚动周期秒数（`0` 时按条目数在 `20~60s` 自动估算）
 * @returns {string} HTML 字符串（条目为空时返回 `""`）
 */
export const renderTickerHtml = ({
  id = "",
  leadIcon = "bell",
  leadText = "动态",
  items = [],
  rightHtml = "",
  speedSec = 0
} = {}) => {
  if (!Array.isArray(items) || !items.length) return "";
  const groupHtml = items
    .map((item, idx) => `${idx > 0 ? '<span class="qs-ticker-dot" aria-hidden="true"></span>' : ""}${renderItemHtml(item)}`)
    .join("");
  // 仅 1 条动态时静止清晰展示，避免重复克隆自身滚动分心；多条时开启无缝匀速滚动
  const isStatic = items.length <= 1;
  const dur = speedSec > 0 ? speedSec : Math.max(20, Math.min(60, items.length * 10));
  const idAttr = id ? ` id="${escapeHtml(id)}"` : "";
  return `
    <div${idAttr} class="qs-ticker${isStatic ? " is-static" : ""}" role="region" aria-label="${escapeHtml(leadText)}" style="--qs-ticker-speed:${dur}s;">
      <div class="qs-ticker-lead">
        ${leadIcon ? iconSvg(leadIcon, 14) : ""}
        <span>${escapeHtml(leadText)}</span>
      </div>
      <div class="qs-ticker-viewport">
        <div class="qs-ticker-track">
          <div class="qs-ticker-group">${groupHtml}</div>
          ${isStatic ? "" : `<div class="qs-ticker-group" aria-hidden="true">${groupHtml}</div>`}
        </div>
      </div>
      ${rightHtml ? `<div class="qs-ticker-right">${rightHtml}</div>` : ""}
    </div>
  `;
};
