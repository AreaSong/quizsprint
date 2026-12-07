import { escapeHtml } from "../api.js";
import { iconSvg } from "./icons.js";

/**
 * 渲染分段切换条（Segmented Control）。
 */
export const renderSegmentedHtml = ({
  items = [],
  activeValue = "",
  dataAttr = "seg-val",
  ariaLabel = "选项切换",
  scrollable = false,
  className = ""
} = {}) => {
  const cls = ["qs-seg", scrollable ? "qs-seg--scroll" : "", className].filter(Boolean).join(" ");
  return `
    <div class="${cls}" role="tablist" aria-label="${escapeHtml(ariaLabel)}">
      ${items.map((it) => {
        const active = String(it.value) === String(activeValue);
        const lbl = escapeHtml(it.label || "");
        const titleText = escapeHtml(it.title || it.label || "");
        return `
          <button type="button" class="qs-seg-btn${active ? " is-active" : ""}" role="tab" aria-selected="${active ? "true" : "false"}" title="${titleText}" aria-label="${lbl}" data-${dataAttr}="${escapeHtml(String(it.value))}">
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
 */
export const renderEmptyStateHtml = ({ icon = "book", title = "暂无内容", desc = "", actionHtml = "" } = {}) => `
  <div class="qs-panel empty-state" style="margin:18px auto;">
    <div class="empty-state-icon">${iconSvg(icon, 20)}</div>
    <strong style="font-size:0.875rem;">${escapeHtml(title)}</strong>
    ${desc ? `<p class="muted-text" style="margin:0;">${escapeHtml(desc)}</p>` : ""}
    ${actionHtml ? `<div style="margin-top:8px;">${actionHtml}</div>` : ""}
  </div>
`;
