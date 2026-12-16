/**
 * 全站单源头模态弹窗壳层原语与底座自动增强器（Modal Shell）。
 *
 * 定位与职责：
 * - 提供声明式 `renderModalShellHtml` 生成统一四档尺寸（sm / md / lg / xl）、顶栏、滚动正文与底栏结构；
 * - 提供 `enhanceModalBackdrop` 由 `dialog.js` 托管调用，自动将全站弹窗顶栏纯文字「关闭」升级为统一 `×` 图标键，
 *   并为中大型内容弹窗自动注入「全屏放大 / 还原」按钮与双击顶栏全屏切换，彻底消除各业务页各自为政。
 */
import { escapeHtml } from "../api.js";
import { iconSvg } from "./icons.js";

const SIZE_CLASS_MAP = {
  sm: "modal-size-sm",
  md: "modal-size-md",
  lg: "modal-size-lg",
  xl: "modal-size-xl"
};

const CLOSE_TEXT_RE = /^(?:关闭|×|✕)$/;
const INTERACTIVE_SEL = "button, a, input, select, textarea, label, [role='button']";

const parseInlineMaxWidth = (card) => {
  const raw = card?.style?.maxWidth || "";
  const m = raw.match(/^(\d+(?:\.\d+)?)px$/i);
  return m ? Number(m[1]) : 0;
};

const shouldBeMaximizable = (card) => {
  if (!card || card.classList?.contains?.("img-lightbox-card")) return false;
  if (card.dataset?.modalMaximizable === "0") return false;
  if (card.dataset?.modalMaximizable === "1") return true;
  if (!card.classList?.contains?.("modal-shell")) return false;
  if (card.classList.contains("modal-size-sm")) return false;
  const inlinePx = parseInlineMaxWidth(card);
  if (inlinePx > 0 && inlinePx < 560) return false;
  return true;
};

const syncMaximizeButton = (card, btn) => {
  const isMax = Boolean(card.classList?.contains?.("is-maximized"));
  btn.innerHTML = iconSvg(isMax ? "minimize" : "maximize", 15);
  const tip = isMax ? "还原窗口" : "全屏放大";
  btn.title = tip;
  btn.setAttribute("aria-label", tip);
};

const upgradeCloseButton = (head) => {
  const existingIcon = head.querySelector(".qs-modal-close:not(.qs-modal-max)");
  if (existingIcon) return existingIcon;
  const btns = [...head.querySelectorAll("button")];
  const target = btns.find((b) => CLOSE_TEXT_RE.test(String(b.textContent || "").trim()));
  if (!target) return null;
  target.classList.remove("btn", "qs-btn", "qs-btn--ghost", "qs-btn--sm", "qs-btn--secondary", "ghost", "tiny");
  target.classList.add("qs-modal-close");
  target.innerHTML = iconSvg("x", 16);
  if (!target.title) target.title = "关闭 (Esc)";
  if (!target.getAttribute("aria-label")) target.setAttribute("aria-label", "关闭弹窗");
  return target;
};

/** 对已挂载的 `.modal-backdrop` 执行幂等底座增强：统一图标关闭键 + 中大型弹窗自动全屏切换 + 入场稳定态标记 */
export const enhanceModalBackdrop = (backdrop) => {
  if (!backdrop || typeof backdrop.querySelector !== "function") return;
  if (!backdrop.dataset?.qsSettledBound) {
    backdrop.dataset.qsSettledBound = "1";
    const markSettled = () => { if (!backdrop.hidden) backdrop.classList.add("is-settled"); };
    backdrop.addEventListener("animationend", (e) => {
      if (e.target instanceof Element && e.target.classList.contains("modal-card")) markSettled();
    });
    setTimeout(markSettled, 260);
  }
  if (backdrop.dataset?.lockDismiss === "1") return;
  const card = backdrop.querySelector(".modal-card");
  if (!card || card.dataset?.qsModalEnhanced === "1") return;
  const head = card.querySelector(".modal-head");
  if (!head) return;
  card.dataset.qsModalEnhanced = "1";

  const closeBtn = upgradeCloseButton(head);
  if (!shouldBeMaximizable(card) || head.querySelector(".qs-modal-max")) return;

  const maxBtn = document.createElement("button");
  maxBtn.type = "button";
  maxBtn.className = "qs-modal-close qs-modal-max";
  syncMaximizeButton(card, maxBtn);

  const toggleMaximize = () => {
    card.classList.toggle("is-maximized");
    syncMaximizeButton(card, maxBtn);
  };
  maxBtn.addEventListener("click", toggleMaximize);
  head.addEventListener("dblclick", (e) => {
    if (e.target instanceof Element && e.target.closest(INTERACTIVE_SEL)) return;
    toggleMaximize();
  });

  if (closeBtn && closeBtn.parentElement === head) {
    const group = document.createElement("div");
    group.className = "qs-modal-head-actions";
    head.insertBefore(group, closeBtn);
    group.appendChild(maxBtn);
    group.appendChild(closeBtn);
  } else if (closeBtn && closeBtn.parentElement) {
    closeBtn.parentElement.insertBefore(maxBtn, closeBtn);
  } else {
    head.appendChild(maxBtn);
  }
};

/**
 * 全站单源头声明式模态弹窗壳层原语。
 *
 * @param {object} opts
 * @param {string} opts.title - 弹窗主标题
 * @param {string} [opts.subtitle=""] - 可选副标题
 * @param {string} [opts.badgesHtml=""] - 标题右侧可选徽章 HTML
 * @param {string} [opts.headerRightHtml=""] - 顶栏右侧附加控件（如搜索框）HTML
 * @param {string} [opts.bodyHtml=""] - 主体滚动区 HTML
 * @param {string} [opts.footHtml=""] - 可选底栏 HTML
 * @param {"sm"|"md"|"lg"|"xl"} [opts.size="md"] - 标准四档宽度
 * @param {boolean} [opts.maximizable] - 是否允许全屏放大（默认非 `sm` 均开启）
 * @param {string} [opts.cardClass=""] - 附加到 `.modal-card` 的类名
 * @param {string} [opts.bodyClass=""] - 附加到 `.modal-body` 的类名
 * @param {string} [opts.footClass=""] - 附加到 `.modal-foot` 的类名
 * @param {string} [opts.ariaLabel=""] - 无障碍标签
 * @param {string} [opts.closeAttrs=""] - 附加到关闭按钮的属性（默认含 `data-modal-close`）
 */
export const renderModalShellHtml = ({
  title = "",
  subtitle = "",
  badgesHtml = "",
  headerRightHtml = "",
  bodyHtml = "",
  footHtml = "",
  size = "md",
  maximizable,
  cardClass = "",
  bodyClass = "",
  footClass = "",
  ariaLabel = "",
  closeAttrs = ""
} = {}) => {
  const sizeCls = SIZE_CLASS_MAP[size] || SIZE_CLASS_MAP.md;
  const allowMax = maximizable !== undefined ? Boolean(maximizable) : size !== "sm";
  const cardClasses = ["modal-card", "modal-shell", sizeCls, cardClass].filter(Boolean).join(" ");
  const bodyClasses = ["modal-body", bodyClass].filter(Boolean).join(" ");
  const footClasses = ["modal-foot", footClass].filter(Boolean).join(" ");
  return `
    <div class="${cardClasses}" role="dialog" aria-modal="true" aria-label="${escapeHtml(ariaLabel || title)}" data-modal-maximizable="${allowMax ? "1" : "0"}">
      <div class="modal-head">
        <div class="qs-modal-head-title">
          <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
            <h3>${escapeHtml(title)}</h3>
            ${badgesHtml}
          </div>
          ${subtitle ? `<div class="muted-text qs-modal-head-sub">${escapeHtml(subtitle)}</div>` : ""}
        </div>
        <div class="qs-modal-head-actions">
          ${headerRightHtml}
          <button type="button" class="qs-modal-close" data-modal-close title="关闭 (Esc)" aria-label="关闭弹窗" ${closeAttrs}>${iconSvg("x", 16)}</button>
        </div>
      </div>
      <div class="${bodyClasses}">${bodyHtml}</div>
      ${footHtml ? `<div class="${footClasses}">${footHtml}</div>` : ""}
    </div>
  `;
};
