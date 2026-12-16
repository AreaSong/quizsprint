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
import { initGlobalFormValidation } from "./form-validation.js";
import { initTabMotionEnhancer } from "./motion.js";
import { initNiceSelects } from "./nice-select.js";
import { initGlobalTooltips } from "./tooltip.js";

const DATE_SEL = 'input[type="date"], input[type="datetime-local"]';
const DATALIST_SEL = "input[list]";
let lazyObserver = null;
let dateLoading = false;
let dateReady = false;
let datalistLoading = false;
let datalistReady = false;

const maybeDisconnectObserver = () => {
  if (dateReady && datalistReady && lazyObserver) {
    lazyObserver.disconnect();
    lazyObserver = null;
  }
};

const loadDateOnce = () => {
  if (dateLoading || dateReady) return;
  dateLoading = true;
  void import("./date-picker.js")
    .then((m) => { m.initDatePickers(); dateReady = true; maybeDisconnectObserver(); })
    .catch(() => { dateLoading = false; });
};

const loadDatalistOnce = () => {
  if (datalistLoading || datalistReady) return;
  datalistLoading = true;
  void import("./datalist-enhance.js")
    .then((m) => { m.initDatalistEnhance(); datalistReady = true; maybeDisconnectObserver(); })
    .catch(() => { datalistLoading = false; });
};

const scanLazyTriggers = (root) => {
  if (!root || typeof root.querySelector !== "function") return;
  if (!dateLoading && !dateReady && (root.matches?.(DATE_SEL) || root.querySelector(DATE_SEL))) loadDateOnce();
  if (!datalistLoading && !datalistReady && (root.matches?.(DATALIST_SEL) || root.querySelector(DATALIST_SEL))) loadDatalistOnce();
};

/**
 * 统一挂载全站自研控件接管器（select / tooltip / 表单校验立即生效；date / datalist 在首次出现对应控件时按需加载）。
 * 多次调用安全（各子模块内部均具备幂等初始化守卫）。
 */
export const initNativeControlEnhancers = () => {
  initNiceSelects();
  initGlobalTooltips();
  initGlobalFormValidation();
  initTabMotionEnhancer();
  if (typeof document === "undefined" || !document.body) return;
  scanLazyTriggers(document.body);
  if ((!dateReady || !datalistReady) && !lazyObserver && typeof MutationObserver === "function") {
    lazyObserver = new MutationObserver((records) => {
      for (const rec of records) {
        if (rec.type === "attributes" && rec.target?.nodeType === 1) {
          scanLazyTriggers(rec.target);
        } else {
          for (const node of rec.addedNodes) {
            if (node.nodeType === 1) scanLazyTriggers(node);
          }
        }
        if (!lazyObserver) return;
      }
    });
    lazyObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["type", "list"] });
  }
};
