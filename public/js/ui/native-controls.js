/**
 * 全站原生表单控件与交互增强统一挂载入口（Native Controls Bootstrap）。
 *
 * 定位与职责：
 * - 在 `public/js/app.js` 启动阶段调用一次 `initNativeControlEnhancers()`；
 * - 按序幂等挂载下拉选单（`nice-select.js`）、即时提示（`tooltip.js`）、东八区日期时间（`date-picker.js`）、
 *   输入联想（`datalist-enhance.js`）与中文表单校验（`form-validation.js`），全站零浏览器原生控件差异。
 *
 * 使用示例：
 * ```js
 * import { initNativeControlEnhancers } from "/js/ui/native-controls.js";
 * initNativeControlEnhancers();
 * ```
 */
import { initDatePickers } from "./date-picker.js";
import { initDatalistEnhance } from "./datalist-enhance.js";
import { initGlobalFormValidation } from "./form-validation.js";
import { initNiceSelects } from "./nice-select.js";
import { initGlobalTooltips } from "./tooltip.js";

/**
 * 统一挂载全站自研控件接管器（select / tooltip / date / datalist / 表单校验），消除浏览器原生 UI 差异。
 * 多次调用安全（各子模块内部均具备幂等初始化守卫）。
 */
export const initNativeControlEnhancers = () => {
  initNiceSelects();
  initGlobalTooltips();
  initDatePickers();
  initDatalistEnhance();
  initGlobalFormValidation();
};
