import { initDatePickers } from "./date-picker.js";
import { initDatalistEnhance } from "./datalist-enhance.js";
import { initNiceSelects } from "./nice-select.js";
import { initGlobalTooltips } from "./tooltip.js";

/** 统一挂载全站自研控件接管器（select / tooltip / date / datalist），消除浏览器原生 UI 差异 */
export const initNativeControlEnhancers = () => {
  initNiceSelects();
  initGlobalTooltips();
  initDatePickers();
  initDatalistEnhance();
};
