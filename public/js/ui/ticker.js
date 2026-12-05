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
 * 鼠标悬停或键盘聚焦时自动暂停；支持点击每一条触发业务回调。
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
