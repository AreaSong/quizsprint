/**
 * 全站单源头公共 UI 组件与原语统一聚合出口（UI Barrel）。
 *
 * 定位与职责：
 * - 为业务视图与功能模块提供清晰的一站式发现与按需导入入口，避免跨文件查找分散路径；
 * - 零运行时副作用（仅纯 ESM re-export），仍100% 兼容各子模块独立路径直接导入；
 * - 底层自动接管器统一由 `public/js/app.js` 调用 `initNativeControlEnhancers()` 幂等挂载。
 *
 * 使用示例：
 * ```js
 * import {
 *   renderPaneHtml, renderTabsHtml, renderSegmentedHtml, renderEmptyStateHtml,
 *   renderSwitchHtml, renderCheckboxHtml, renderCheckChipHtml, renderRadioGroupHtml,
 *   renderBtnHtml, renderIconBtnHtml, renderDisclosureHtml,
 *   openConfirmDialog, openFormDialog, createModalBackdrop,
 *   attachHoverCard, attachSearchSuggest, bindFloatingDismiss, computeFloatingPos
 * } from "/js/ui/index.js";
 * ```
 */

export {
  buildHtmlAttrs,
  renderBtnHtml,
  renderCheckChipHtml,
  renderCheckboxHtml,
  renderDisclosureHtml,
  renderIconBtnHtml,
  renderRadioGroupHtml,
  renderSwitchHtml
} from "./controls.js";

export { filterDatalistOptions } from "./datalist-enhance.js";

export {
  buildCalendarCells,
  clampDateTimeToBounds,
  formatDateDisplay,
  formatDateValue,
  parseDateValue
} from "./date-picker-utils.js";

export {
  bindModalBackdropClose,
  closeStaticModal,
  createModalBackdrop,
  enhanceModalBackdrop,
  initGlobalModalDismiss,
  openConfirmDialog,
  openFormDialog,
  openImageLightbox,
  openStaticModal,
  renderModalShellHtml
} from "./dialog.js";

export {
  applyFloatingMotion,
  bindFloatingDismiss,
  computeFloatingPos,
  getViewportRect,
  resolveFloatingMotionVars
} from "./floating.js";
export {
  animateOutAndHide,
  animateOutAndRemove,
  cancelPendingMotion,
  initTabMotionEnhancer,
  prefersReducedMotion,
  resolveTabSlideMetrics,
  showAnimated,
  triggerOneShotAnimation
} from "./motion.js";

export {
  expandAncestorDetails,
  formatValidityMessage,
  readFieldLabel,
  resolveVisibleFocusTarget
} from "./form-validation.js";

export { attachHoverCard } from "./hover-card.js";
export { iconSvg } from "./icons.js";
export {
  clearMarkdownCache,
  getMarkdownCacheStats,
  prettifyMath,
  renderInlineMarkdown,
  renderRichMarkdown,
  stripInlineImages
} from "./markdown.js";
export { bindActionMenus, positionMenuToViewport, renderActionMenuHtml } from "./menu.js";
export { initNativeControlEnhancers } from "./native-controls.js";
export {
  buildOrgHierarchy,
  buildOrgSelectOptions,
  buildOrgSelectOptionsHtml,
  collectSubtreeOrgIds,
  fetchOrgsTree,
  mountCascadeOrgFilter,
  mountOrgTreeMultiPicker,
  ORG_TYPE_BADGE
} from "./org-picker.js";
export {
  renderEmptyStateHtml,
  renderSegmentedHtml,
  renderStatStripHtml
} from "./primitives.js";
export { buildQrMatrix, renderQrCodeSvg } from "./qrcode-svg.js";
export { attachSearchSuggest, highlightMatch, scoreAndFilterItems } from "./search-suggest.js";
export {
  applyContentReveal,
  crossFadeOutSkeleton,
  mountRouteSkeleton,
  mountWithSkeletonTransition,
  renderDocsArticleSkeletonHtml,
  renderRouteSkeletonHtml,
  SKELETON_ROUTES
} from "./skeleton.js";
export {
  notifyPopoverOpen,
  onOtherPopoverOpen,
  renderPaneHtml,
  renderTabsHtml,
  scrollActiveTabsIntoView
} from "./surfaces.js";
export { renderTickerHtml } from "./ticker.js";
export { computeTooltipPos, parseTooltipParts, readTooltipText } from "./tooltip.js";
