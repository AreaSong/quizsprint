/**
 * 全站原生表单控件自动接管器公共底座（Control Enhancer Base）。
 *
 * 定位与职责：
 * - 为 `nice-select.js`、`date-picker.js`、`datalist-enhance.js` 等原生控件增强器
 *   提供共享的触发按钮样式/无障碍镜像、隐藏原生节点规范、节点重挂载自愈、原型属性
 *   变更劫持、`<form>` 重置同步与 `MutationObserver` 动态扫描能力；
 * - 统一收口 `js-*` 行为钩子隔离、原生 `title` -> `data-qs-tip` 迁移与 `aria-hidden`
 *   读屏去重等细节不变量，避免同类接管器各自维护多份容易漂移的样板。
 *
 * 使用示例：
 * ```js
 * import { createControlObserver, syncTriggerCommon, hideNativeControl } from "./control-enhancer.js";
 *
 * hideNativeControl(sel, "qs-native-select");
 * syncTriggerCommon(sel, btn, { baseClass: "qs-select-trigger", nativeClass: "qs-native-select", fallbackAriaLabel: label });
 * createControlObserver({ selector: "select", match: isTarget, enhance, cleanup, attributeFilter: [...] });
 * ```
 */

/** 触发按钮需要从原生控件镜像的内联布局样式白名单（严禁透传 display 等隐藏属性） */
export const TRIGGER_STYLE_KEYS = [
  "width",
  "minWidth",
  "maxWidth",
  "flex",
  "height",
  "padding",
  "fontSize",
  "marginTop",
  "marginBottom",
  "marginLeft",
  "marginRight",
  "alignSelf"
];

/**
 * HTML 属性值最小转义工具（供控件与增强器模板拼装安全属性使用）。
 *
 * @param {unknown} raw - 原始属性值
 * @returns {string} 转义后的安全属性字符串
 */
export const escapeAttr = (raw) => String(raw ?? "")
  .replace(/&/g, "&amp;")
  .replace(/"/g, "&quot;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;");

/**
 * 将原生控件上的内联布局样式镜像到自研触发按钮上。
 *
 * @param {HTMLElement} source - 原始表单控件
 * @param {HTMLElement} trigger - 自研触发按钮
 * @param {string[]} [keys=TRIGGER_STYLE_KEYS] - 允许同步的样式属性白名单
 */
export const copyTriggerInlineStyle = (source, trigger, keys = TRIGGER_STYLE_KEYS) => {
  trigger.style.cssText = "";
  keys.forEach((k) => {
    if (source.style[k]) trigger.style[k] = source.style[k];
  });
};

/**
 * 以读屏无重复、键盘不误落焦的方式将原生控件移出可视区（仍保留在 DOM 与表单提交流中）。
 *
 * @param {HTMLElement} source - 原生表单控件
 * @param {string} nativeClass - 隐藏样式类名（如 `qs-native-select` / `qs-native-date`）
 */
export const hideNativeControl = (source, nativeClass) => {
  source.classList.add(nativeClass);
  source.tabIndex = -1;
  // WHY: 自研触发按钮已承载完整可见标签与 aria 语义，必须屏蔽隐藏原生节点防读屏重复播报
  source.setAttribute("aria-hidden", "true");
};

/**
 * 确保自研触发按钮紧跟在原生控件之后（修复业务脚本移动或重新挂载原生节点后触发器丢失问题）。
 *
 * @param {HTMLElement} source - 原生表单控件
 * @param {HTMLElement} trigger - 自研触发按钮
 */
export const ensureTriggerMounted = (source, trigger) => {
  if (!trigger.isConnected || trigger.previousElementSibling !== source) {
    source.after(trigger);
  }
};

/**
 * 同步原生控件与自研触发按钮的公共类名、内联样式、禁用/显隐、必填与悬浮提示属性。
 *
 * WHY：
 * - 透传类名时强制过滤 `js-*` 业务事件钩子，防止事件委托误将触发按钮识别为原生控件；
 * - 保留已有 `is-invalid` 校验态类名，防止 `syncTrigger` 刷新时冲掉 `form-validation.js` 标红；
 * - 将原生 `title` 迁移至 `data-qs-tip` 并同步给触发按钮，杜绝原生灰框与提示丢失。
 *
 * @param {HTMLElement} source - 原生表单控件
 * @param {HTMLButtonElement} trigger - 自研触发按钮
 * @param {object} opts - 同步配置
 * @param {string} opts.baseClass - 触发按钮基础类名（如 `qs-select-trigger`）
 * @param {string} opts.nativeClass - 需过滤的隐藏原生类名（如 `qs-native-select`）
 * @param {string[]} [opts.extraClasses] - 附加动态状态类（如 `is-open` / `is-empty` / `is-readonly`）
 * @param {string} [opts.fallbackAriaLabel] - 当原生未显式设置 `aria-label` 时的兜底无障碍名称
 * @param {string[]} [opts.styleKeys=TRIGGER_STYLE_KEYS] - 同步样式白名单覆写
 * @returns {{ disabled: boolean, hidden: boolean }} 同步后的禁用与隐藏状态
 */
export const syncTriggerCommon = (source, trigger, {
  baseClass,
  nativeClass,
  extraClasses = [],
  fallbackAriaLabel = "",
  styleKeys = TRIGGER_STYLE_KEYS
} = {}) => {
  const classes = [...source.classList].filter((c) => c !== nativeClass && !c.startsWith("js-"));
  for (const cls of extraClasses) {
    if (cls && !classes.includes(cls)) classes.push(cls);
  }
  if (trigger.classList.contains("is-invalid") && !classes.includes("is-invalid")) {
    classes.push("is-invalid");
  }
  trigger.className = `${baseClass} ${classes.join(" ")}`.trim();
  copyTriggerInlineStyle(source, trigger, styleKeys);

  const disabled = Boolean(source.disabled);
  const hidden = Boolean(source.hidden || source.style.display === "none");
  trigger.disabled = disabled;
  trigger.hidden = hidden;
  trigger.setAttribute("aria-label", source.getAttribute("aria-label") || fallbackAriaLabel);
  if (source.required) trigger.setAttribute("aria-required", "true");
  else trigger.removeAttribute("aria-required");

  const nativeTip = source.getAttribute("title");
  if (nativeTip) {
    source.dataset.qsTip = nativeTip;
    source.removeAttribute("title");
  }
  const tip = source.dataset?.qsTip || "";
  if (tip) trigger.dataset.qsTip = tip;
  else delete trigger.dataset.qsTip;

  return { disabled, hidden };
};

/**
 * 判断点击目标是否落在原生控件所属的任意 `<label>` 内部（避免点击标签文案时先关闭再重开闪弹）。
 *
 * @param {HTMLInputElement|HTMLSelectElement|null} source - 原生表单控件
 * @param {EventTarget|null} target - 事件目标节点
 * @returns {boolean} 是否命中所属 label
 */
export const isTargetInOwnLabels = (source, target) =>
  Boolean(source?.labels && target instanceof Node && [...source.labels].some((lbl) => lbl.contains(target)));

/**
 * 为已增强的隐藏原生表单控件绑定统一的代理事件：
 * - 拦截 `<label>` 点击触发的原生激活并转发到自研触发器展开面板；
 * - 拦截程序化 `.focus()` 并将焦点安全转移至可见触发按钮；
 * - 监听原生 `change` 同步触发器文案与状态。
 *
 * @param {HTMLElement} source - 已隐藏的原生控件
 * @param {HTMLButtonElement} trigger - 自研触发按钮
 * @param {object} opts - 回调钩子
 * @param {(el: HTMLElement) => void} opts.onSync - 同步触发器文案与状态的回调
 * @param {(el: HTMLElement, trigger: HTMLButtonElement) => void} opts.onOpen - 展开自研面板的回调
 * @param {(el: HTMLElement, trigger: HTMLButtonElement) => boolean} [opts.canOpen] - 允许展开前置判定（默认非 disabled 且未 hidden）
 */
export const bindNativeProxyEvents = (source, trigger, { onSync, onOpen, canOpen } = {}) => {
  source.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    onSync?.(source);
    const allowed = canOpen ? canOpen(source, trigger) : (!source.disabled && !trigger.hidden);
    if (!allowed) return;
    trigger.focus();
    onOpen?.(source, trigger);
  });
  source.addEventListener("focus", () => {
    onSync?.(source);
    if (trigger.isConnected && !trigger.disabled && !trigger.hidden) trigger.focus();
  });
  source.addEventListener("change", () => onSync?.(source));
};

/**
 * 构造 `createControlObserver` 的节点移除清理函数，在原生控件从 DOM 卸载时同步移除其关联的自研触发按钮。
 *
 * @param {WeakMap<Element, Element>} triggerMap - 原生节点到自研触发器的映射表
 * @param {string} nativeSelector - 已隐藏原生控件的 CSS 选择器（如 `"select.qs-native-select"`）
 * @param {(node: Node) => boolean} [matchDirect] - 直接命中单节点的判定（可选，默认按 `matches(nativeSelector)`）
 * @returns {(node: Node) => void} 传给 `createControlObserver({ cleanup })` 的清理回调
 */
export const createTriggerCleanup = (triggerMap, nativeSelector, matchDirect = null) => (node) => {
  if (!(node instanceof Element)) return;
  const cleanOne = (el) => {
    const btn = triggerMap.get(el);
    if (btn && !el.isConnected) btn.remove();
  };
  if (matchDirect ? matchDirect(node) : node.matches?.(nativeSelector)) cleanOne(node);
  else node.querySelectorAll?.(nativeSelector).forEach(cleanOne);
};

/**
 * 轻量包装原生表单控件原型属性 setter（如 `value` / `selectedIndex` / `selected`），
 * 使业务代码通过脚本赋值时也能自动通过微任务同步自研触发按钮显示。
 *
 * @param {object} proto - 原型对象（如 `HTMLSelectElement.prototype`）
 * @param {string} prop - 属性名
 * @param {(instance: any) => void} onSet - 赋值后在微任务中触发的同步回调
 * @param {(instance: any) => boolean} [shouldSync] - 可选同步前置过滤（避免对未接管的普通输入框排队微任务）
 * @returns {((value: any) => void)|null} 原始 setter 函数（供内部写值避免重复触发）
 */
export const patchPrototypeProperty = (proto, prop, onSet, shouldSync = null) => {
  const desc = Object.getOwnPropertyDescriptor(proto, prop);
  if (!desc?.set || !desc?.get) return null;
  Object.defineProperty(proto, prop, {
    configurable: true,
    get() { return desc.get.call(this); },
    set(v) {
      desc.set.call(this, v);
      if (!shouldSync || shouldSync(this)) queueMicrotask(() => onSet(this));
    }
  });
  return desc.set;
};

const bindFormResetSync = (nativeSelector, onFormReset) => {
  if (!nativeSelector || typeof onFormReset !== "function" || typeof document === "undefined") return null;
  const resetHandler = (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    queueMicrotask(() => {
      form.querySelectorAll(nativeSelector).forEach(onFormReset);
    });
  };
  document.addEventListener("reset", resetHandler, true);
  return () => document.removeEventListener("reset", resetHandler, true);
};

/**
 * 创建并启动原生控件动态接管观察器（含首屏扫描、增量挂载/卸载、`form.reset` 同步）。
 *
 * @param {object} opts - 观察器配置
 * @param {Element} [opts.root=document.body] - 扫描与观察根节点
 * @param {string} opts.selector - 子树匹配选择器（如 `"select"`）
 * @param {(node: Node) => boolean} opts.match - 单节点匹配判定
 * @param {(el: Element) => void} opts.enhance - 单个控件增强函数
 * @param {(node: Node) => void} [opts.cleanup] - 节点移除时的清理回调
 * @param {(muts: MutationRecord[], scanNode: (node: Node) => void) => void} [opts.onMutations] - 变更批处理覆写钩子
 * @param {(mut: MutationRecord) => void} [opts.onMutation] - 单条属性/文本变更处理回调
 * @param {() => void} [opts.onAfterBatch] - 每批变更结束后执行的收尾回调（如检测当前展开节点是否已卸载）
 * @param {string[]} [opts.attributeFilter] - 监听的属性白名单
 * @param {boolean} [opts.characterData=false] - 是否监听文本节点变化
 * @param {string} [opts.nativeSelector] - `form.reset` 时需重新同步的已增强控件选择器
 * @param {(el: Element) => void} [opts.onFormReset] - `form.reset` 单控件同步回调
 * @returns {{ observer: MutationObserver, scanRoot: (node: Node) => void, disconnect: () => void }} 观察器句柄
 */
export const createControlObserver = ({
  root = typeof document !== "undefined" ? document.body : null,
  selector, match, enhance, cleanup = null, onMutations = null, onMutation = null,
  onAfterBatch = null, attributeFilter = [], characterData = false, nativeSelector = "", onFormReset = null
} = {}) => {
  const scanRoot = (node) => {
    if (!(node instanceof Element || node instanceof Document)) return;
    if (match(node)) enhance(node);
    else node.querySelectorAll?.(selector).forEach(enhance);
  };
  if (!root || typeof MutationObserver === "undefined") {
    return { observer: null, scanRoot, disconnect: () => {} };
  }
  scanRoot(root);
  const observer = new MutationObserver((muts) => {
    if (onMutations) onMutations(muts, scanRoot);
    else {
      for (const m of muts) {
        if (m.type === "childList") {
          m.addedNodes.forEach((n) => scanRoot(n));
          if (cleanup) m.removedNodes.forEach((n) => cleanup(n));
        }
        onMutation?.(m);
      }
    }
    onAfterBatch?.();
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: Boolean(characterData),
    attributes: attributeFilter.length > 0,
    ...(attributeFilter.length > 0 ? { attributeFilter } : {})
  });
  const unbindReset = bindFormResetSync(nativeSelector, onFormReset);
  return { observer, scanRoot, disconnect: () => { observer.disconnect(); unbindReset?.(); } };
};
