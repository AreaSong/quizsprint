/**
 * 全站单源头声明式基础表单控件与按钮原语（Declarative Controls）。
 *
 * 定位与职责：
 * - 为高频重复手写的滑动开关、复选框、勾选筛选胶囊、单选组、标准按钮、纯图标按钮与折叠块
 *   提供「默认配置 + 可选参数覆写/扩展」的标准 HTML 渲染函数；
 * - 所有函数均自动完成 HTML 安全转义与无障碍属性补全（`aria-label`、`data-qs-tip`、`role`），
 *   与 `ui-controls.css`、`ui-kit.css` 及 `tooltip.js` 天然联动，避免各业务视图重复拼接冗长模板。
 *
 * 使用示例：
 * ```js
 * import {
 *   renderSwitchHtml, renderCheckboxHtml, renderCheckChipHtml,
 *   renderRadioGroupHtml, renderBtnHtml, renderIconBtnHtml, renderDisclosureHtml
 * } from "/js/ui/controls.js";
 *
 * // 1. 设置行开关
 * renderSwitchHtml({ id: "sw-auto", label: "答对自动下一题", desc: "仅练习模式生效", checked: true, variant: "row" });
 * // 2. 筛选勾选胶囊
 * renderCheckChipHtml({ id: "sp-bot", label: "拦截脚本登录", checked: true });
 * // 3. 图标按钮（强制带 title 或 tip 以联动 tooltip.js）
 * renderIconBtnHtml({ icon: "copy", title: "复制答案", className: "js-copy-ans", attrs: { "data-idx": 0 } });
 * ```
 */
import { escapeHtml } from "../api.js";
import { iconSvg } from "./icons.js";
import { parseTooltipParts } from "./tooltip.js";

/**
 * 将属性对象或原始属性字符串序列化为安全的 HTML 属性片段（前导带空格）。
 * - 布尔值 `true` 渲染为无值属性（如 `hidden`），`false`/`null`/`undefined` 自动忽略；
 * - 字符串/数字自动经 `escapeHtml` 转义；
 * - 若传入非空字符串，则原样拼接（用于兼容已有静态属性串）。
 *
 * @param {Record<string, string|number|boolean|null|undefined>|string} [attrs] - 扩展属性映射或属性串
 * @returns {string} 形如 `' data-id="1" disabled'` 的属性串（为空时返回 `""`）
 */
export const buildHtmlAttrs = (attrs) => {
  if (!attrs) return "";
  if (typeof attrs === "string") {
    const clean = attrs.trim();
    return clean ? ` ${clean}` : "";
  }
  if (typeof attrs !== "object") return "";
  const parts = [];
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null || val === false) continue;
    if (!/^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/.test(key)) continue;
    if (val === true) parts.push(key);
    else parts.push(`${key}="${escapeHtml(String(val))}"`);
  }
  return parts.length ? ` ${parts.join(" ")}` : "";
};

const renderLabelContent = (label, renderLabel) => {
  if (typeof renderLabel === "function") return String(renderLabel(label) ?? "");
  return escapeHtml(String(label ?? ""));
};

const buildControlInputAttrs = ({ id, name, value, checked, disabled, required, inputClass, ariaLabel, attrs }) => {
  const out = [];
  if (id) out.push(`id="${escapeHtml(id)}"`);
  if (name) out.push(`name="${escapeHtml(name)}"`);
  if (value !== undefined && value !== null) out.push(`value="${escapeHtml(String(value))}"`);
  if (inputClass) out.push(`class="${escapeHtml(inputClass)}"`);
  if (ariaLabel) out.push(`aria-label="${escapeHtml(ariaLabel)}"`);
  if (checked) out.push("checked");
  if (disabled) out.push("disabled");
  if (required) out.push("required");
  const extra = buildHtmlAttrs(attrs);
  return `${out.join(" ")}${extra}`;
};

/**
 * 渲染全站统一滑动开关（Switch），收口 `.qs-toggle` 行内态、`.switch-row` 设置行态与 `.qs-switch-chip` 胶囊态。
 *
 * @param {object} [opts] - 开关配置
 * @param {string} [opts.id=""] - input `id`
 * @param {string} [opts.name=""] - input `name`
 * @param {string} [opts.value] - 可选 input `value`
 * @param {string} [opts.label=""] - 开关主标题（`variant="row"|"chip"` 时展示）
 * @param {string} [opts.desc=""] - 开关副说明（`variant="row"` 时展示在主标题下方）
 * @param {boolean} [opts.checked=false] - 是否开启
 * @param {boolean} [opts.disabled=false] - 是否禁用
 * @param {"inline"|"row"|"chip"} [opts.variant] - 形态变体：默认有 `label`/`desc` 时取 `"row"`，否则取 `"inline"`
 * @param {"sm"|"md"} [opts.size="md"] - 尺寸覆写（`"sm"` 启用紧凑开关）
 * @param {string} [opts.className=""] - 外层容器追加类名
 * @param {string} [opts.inputClass=""] - 内部 `<input>` 追加类名（常用于 `js-*` 钩子）
 * @param {string} [opts.title=""] - 悬浮提示（自动写入 `data-qs-tip` 与无障碍兜底）
 * @param {string} [opts.ariaLabel=""] - 显式无障碍标签
 * @param {Record<string, unknown>|string} [opts.attrs] - 附加到 `<input>` 上的扩展属性
 * @param {Record<string, unknown>|string} [opts.wrapAttrs] - 附加到外层容器（`<label>`/`<span>`）的扩展属性
 * @param {(label: string) => string} [opts.renderLabel] - 自定义主标题 HTML 覆写函数
 * @returns {string} HTML 字符串
 */
export const renderSwitchHtml = ({
  id = "",
  name = "",
  value,
  label = "",
  desc = "",
  checked = false,
  disabled = false,
  variant = "",
  size = "md",
  className = "",
  inputClass = "",
  title = "",
  ariaLabel = "",
  attrs = "",
  wrapAttrs = "",
  renderLabel
} = {}) => {
  const mode = variant || (label || desc ? "row" : "inline");
  const tipAttr = title ? ` data-qs-tip="${escapeHtml(title)}"` : "";
  const outerExtra = buildHtmlAttrs(wrapAttrs);
  const toggleCls = ["qs-toggle", size === "sm" ? "qs-toggle--sm" : ""].filter(Boolean).join(" ");
  const mergedInputClass = ["qs-toggle-input", inputClass].filter(Boolean).join(" ");
  const resolvedAria = ariaLabel || (mode === "inline" ? (title || label) : "");
  const inputAttrs = buildControlInputAttrs({
    id, name, value, checked, disabled,
    inputClass: mergedInputClass,
    ariaLabel: resolvedAria,
    attrs
  });
  const toggleCore = `<span class="${escapeHtml(toggleCls)}"><input type="checkbox" role="switch" ${inputAttrs}><span class="qs-toggle-track" aria-hidden="true"></span></span>`;

  if (mode === "inline") {
    // WHY: 使用 <span> 而非 <label>，既可独立点击（input 100% 铺满轨道），也可安全嵌套在外部 <label> 行内而不产生非法嵌套标签
    const wrapCls = [toggleCls, disabled ? "is-disabled" : "", className].filter(Boolean).join(" ");
    return `<span class="${escapeHtml(wrapCls)}"${tipAttr}${outerExtra}><input type="checkbox" role="switch" ${inputAttrs}><span class="qs-toggle-track" aria-hidden="true"></span></span>`;
  }

  if (mode === "chip") {
    const wrapCls = ["qs-switch-chip", size === "sm" ? "qs-switch-chip--sm" : "", disabled ? "is-disabled" : "", className].filter(Boolean).join(" ");
    return `<label class="${escapeHtml(wrapCls)}"${tipAttr}${outerExtra}>${toggleCore}<span>${renderLabelContent(label, renderLabel)}</span></label>`;
  }

  const wrapCls = ["switch-row", "qs-switch-row", size === "sm" ? "qs-switch-row--sm" : "", disabled ? "is-disabled" : "", className].filter(Boolean).join(" ");
  const textHtml = desc
    ? `<span class="qs-switch-copy"><span class="qs-switch-title">${renderLabelContent(label, renderLabel)}</span><span class="qs-switch-desc">${escapeHtml(desc)}</span></span>`
    : `<span>${renderLabelContent(label, renderLabel)}</span>`;
  return `<label class="${escapeHtml(wrapCls)}"${tipAttr}${outerExtra}>${textHtml}${toggleCore}</label>`;
};

/**
 * 渲染全站统一复选框（支持带文字标签态与独立 `bare` 表格/列表勾选框态）。
 *
 * @param {object} [opts] - 复选框配置
 * @param {string} [opts.id=""] - input `id`
 * @param {string} [opts.name=""] - input `name`
 * @param {string} [opts.value] - input `value`
 * @param {string} [opts.label=""] - 右侧标签文字
 * @param {string} [opts.desc=""] - 可选辅助说明
 * @param {boolean} [opts.checked=false] - 初始选中态
 * @param {boolean} [opts.disabled=false] - 是否禁用
 * @param {"sm"|"md"} [opts.size="md"] - 尺寸变体（`"sm"` 为 15px 紧凑态）
 * @param {boolean} [opts.bare=false] - 为 `true` 时仅输出 `<input type="checkbox">`（适合表格首列）
 * @param {string} [opts.className=""] - 外层 `<label>` 追加类名（`bare: true` 时加到 `<input>`）
 * @param {string} [opts.inputClass=""] - `<input>` 追加类名
 * @param {string} [opts.title=""] - 悬浮提示（`bare` 模式自动兜底 `aria-label`）
 * @param {string} [opts.ariaLabel=""] - 无障碍标签
 * @param {Record<string, unknown>|string} [opts.attrs] - 附加到 `<input>` 上的扩展属性
 * @param {Record<string, unknown>|string} [opts.wrapAttrs] - 附加到外层 `<label>` 上的扩展属性
 * @param {(label: string) => string} [opts.renderLabel] - 自定义标签 HTML 覆写函数
 * @returns {string} HTML 字符串
 */
export const renderCheckboxHtml = ({
  id = "",
  name = "",
  value,
  label = "",
  desc = "",
  checked = false,
  disabled = false,
  size = "md",
  bare = false,
  className = "",
  inputClass = "",
  title = "",
  ariaLabel = "",
  attrs = "",
  wrapAttrs = "",
  renderLabel
} = {}) => {
  const sizeCls = size === "sm" ? "qs-chk--sm" : "";
  if (bare || (!label && !desc && typeof renderLabel !== "function")) {
    const mergedCls = [sizeCls, className, inputClass].filter(Boolean).join(" ");
    const resolvedAria = ariaLabel || title;
    const tipAttr = title ? ` data-qs-tip="${escapeHtml(title)}"` : "";
    const inputAttrs = buildControlInputAttrs({ id, name, value, checked, disabled, inputClass: mergedCls, ariaLabel: resolvedAria, attrs });
    return `<input type="checkbox" ${inputAttrs}${tipAttr}>`;
  }
  const wrapCls = ["qs-check", size === "sm" ? "qs-check--sm" : "", disabled ? "is-disabled" : "", className].filter(Boolean).join(" ");
  const mergedInputClass = [sizeCls, inputClass].filter(Boolean).join(" ");
  const tipAttr = title ? ` data-qs-tip="${escapeHtml(title)}"` : "";
  const outerExtra = buildHtmlAttrs(wrapAttrs);
  const inputAttrs = buildControlInputAttrs({ id, name, value, checked, disabled, inputClass: mergedInputClass, ariaLabel, attrs });
  const textHtml = desc
    ? `<span class="qs-check-copy"><span>${renderLabelContent(label, renderLabel)}</span><span class="qs-check-desc">${escapeHtml(desc)}</span></span>`
    : `<span>${renderLabelContent(label, renderLabel)}</span>`;
  return `<label class="${escapeHtml(wrapCls)}"${tipAttr}${outerExtra}><input type="checkbox" ${inputAttrs}>${textHtml}</label>`;
};

/**
 * 渲染全站统一勾选筛选胶囊（Check Chip，收敛原 `.sec-check-chip` 37 处手写模板）。
 *
 * @param {object} [opts] - 胶囊配置
 * @param {string} [opts.id=""] - input `id`
 * @param {string} [opts.name=""] - input `name`
 * @param {string} [opts.value] - input `value`
 * @param {string} [opts.label=""] - 胶囊展示文案
 * @param {boolean} [opts.checked=false] - 选中状态
 * @param {boolean} [opts.disabled=false] - 禁用状态
 * @param {"sm"|"md"} [opts.size="md"] - 紧凑/标准尺寸
 * @param {string} [opts.className=""] - 外层 `<label>` 追加类名
 * @param {string} [opts.inputClass=""] - `<input>` 追加类名
 * @param {string} [opts.title=""] - 悬浮提示（写入 `data-qs-tip`）
 * @param {string} [opts.ariaLabel=""] - 显式无障碍标签
 * @param {Record<string, unknown>|string} [opts.attrs] - 附加到 `<input>` 上的扩展属性
 * @param {Record<string, unknown>|string} [opts.wrapAttrs] - 附加到外层 `<label>` 上的扩展属性
 * @param {(label: string) => string} [opts.renderLabel] - 自定义文案渲染覆写
 * @returns {string} HTML 字符串
 */
export const renderCheckChipHtml = ({
  id = "",
  name = "",
  value,
  label = "",
  checked = false,
  disabled = false,
  size = "md",
  className = "",
  inputClass = "",
  title = "",
  ariaLabel = "",
  attrs = "",
  wrapAttrs = "",
  renderLabel
} = {}) => {
  const wrapCls = ["qs-check-chip", size === "sm" ? "qs-check-chip--sm" : "", disabled ? "is-disabled" : "", className].filter(Boolean).join(" ");
  const tipAttr = title ? ` data-qs-tip="${escapeHtml(title)}"` : "";
  const outerExtra = buildHtmlAttrs(wrapAttrs);
  const inputAttrs = buildControlInputAttrs({ id, name, value, checked, disabled, inputClass, ariaLabel, attrs });
  return `<label class="${escapeHtml(wrapCls)}"${tipAttr}${outerExtra}><input type="checkbox" ${inputAttrs}><span>${renderLabelContent(label, renderLabel)}</span></label>`;
};

/**
 * 渲染全站统一单选组（Radio Group），支持列表态（`list`）、胶囊态（`chip`）与分段态（`seg`）。
 *
 * @param {object} opts - 单选组配置
 * @param {string} opts.name - 单选组 `name`
 * @param {Array<{value:string,label:string,desc?:string,disabled?:boolean,title?:string,attrs?:Record<string,unknown>|string}>} [opts.items=[]] - 选项列表
 * @param {string} [opts.value=""] - 当前选中值
 * @param {"list"|"chip"|"seg"} [opts.variant="chip"] - 展示形态
 * @param {"sm"|"md"} [opts.size="md"] - 尺寸
 * @param {string} [opts.className=""] - 外层容器追加类名
 * @param {string} [opts.itemClass=""] - 单个选项 `<label>` 追加类名
 * @param {string} [opts.ariaLabel=""] - 组级无障碍标签
 * @param {Record<string, unknown>|string} [opts.wrapAttrs] - 附加到外层容器的扩展属性
 * @param {(item: object, checked: boolean) => string} [opts.renderLabel] - 自定义选项文案覆写
 * @returns {string} HTML 字符串
 */
export const renderRadioGroupHtml = ({
  name = "",
  items = [],
  value = "",
  variant = "chip",
  size = "md",
  className = "",
  itemClass = "",
  ariaLabel = "",
  wrapAttrs = "",
  renderLabel
} = {}) => {
  const groupCls = ["qs-radio-group", `qs-radio-group--${variant}`, size === "sm" ? "qs-radio-group--sm" : "", className].filter(Boolean).join(" ");
  const ariaAttr = ariaLabel ? ` aria-label="${escapeHtml(ariaLabel)}"` : "";
  const outerExtra = buildHtmlAttrs(wrapAttrs);
  return `
    <div class="${escapeHtml(groupCls)}" role="radiogroup"${ariaAttr}${outerExtra}>
      ${items.map((it) => {
        const isChecked = String(it.value ?? "") === String(value ?? "");
        const optCls = ["qs-radio-opt", it.disabled ? "is-disabled" : "", itemClass].filter(Boolean).join(" ");
        const tipAttr = it.title ? ` data-qs-tip="${escapeHtml(it.title)}"` : "";
        const inputAttrs = buildControlInputAttrs({
          name,
          value: it.value ?? "",
          checked: isChecked,
          disabled: Boolean(it.disabled),
          attrs: it.attrs
        });
        const labelHtml = typeof renderLabel === "function"
          ? String(renderLabel(it, isChecked) ?? "")
          : (it.desc
            ? `<span class="qs-check-copy"><span>${escapeHtml(it.label || "")}</span><span class="qs-check-desc">${escapeHtml(it.desc)}</span></span>`
            : `<span>${escapeHtml(it.label || "")}</span>`);
        return `<label class="${escapeHtml(optCls)}"${tipAttr}><input type="radio" ${inputAttrs}>${labelHtml}</label>`;
      }).join("")}
    </div>
  `;
};

/**
 * 渲染全站标准 4 级按钮（`.qs-btn`）。
 *
 * @param {object} [opts] - 按钮配置
 * @param {string} [opts.id=""] - 按钮 `id`
 * @param {string} [opts.label=""] - 按钮文案
 * @param {string} [opts.icon=""] - `icons.js` 图标名
 * @param {number} [opts.iconSize=14] - 图标尺寸（px）
 * @param {"primary"|"secondary"|"soft"|"ghost"|"danger"} [opts.variant="secondary"] - 视觉层级
 * @param {"sm"|""|"lg"} [opts.size=""] - 尺寸修饰
 * @param {"button"|"submit"|"reset"} [opts.type="button"] - 按钮类型
 * @param {boolean} [opts.active=false] - 激活态（`.is-active`）
 * @param {boolean} [opts.disabled=false] - 禁用态
 * @param {string} [opts.className=""] - 追加类名
 * @param {string} [opts.title=""] - 悬浮提示（写入 `data-qs-tip`）
 * @param {string} [opts.ariaLabel=""] - 无障碍标签
 * @param {Record<string, unknown>|string} [opts.attrs] - 附加 HTML 属性
 * @param {string} [opts.suffixHtml=""] - 末尾附加 HTML（如角标/红点）
 * @returns {string} HTML 字符串
 */
export const renderBtnHtml = ({
  id = "",
  label = "",
  icon = "",
  iconSize = 14,
  variant = "secondary",
  size = "",
  type = "button",
  active = false,
  disabled = false,
  className = "",
  title = "",
  ariaLabel = "",
  attrs = "",
  suffixHtml = ""
} = {}) => {
  const cls = [
    "qs-btn",
    `qs-btn--${variant}`,
    size ? `qs-btn--${size}` : "",
    active ? "is-active" : "",
    className
  ].filter(Boolean).join(" ");
  const idAttr = id ? ` id="${escapeHtml(id)}"` : "";
  const tipAttr = title ? ` data-qs-tip="${escapeHtml(title)}"` : "";
  const resolvedAria = ariaLabel || (!label && title ? (parseTooltipParts(title).text || title) : "");
  const ariaAttr = resolvedAria ? ` aria-label="${escapeHtml(resolvedAria)}"` : "";
  const disAttr = disabled ? " disabled" : "";
  const extra = buildHtmlAttrs(attrs);
  return `<button type="${escapeHtml(type)}"${idAttr} class="${escapeHtml(cls)}"${tipAttr}${ariaAttr}${disAttr}${extra}>${icon ? iconSvg(icon, iconSize) : ""}${label ? `<span>${escapeHtml(label)}</span>` : ""}${suffixHtml || ""}</button>`;
};

/**
 * 渲染纯图标/纯符号按钮（`.qs-btn--icon`）。
 * 强约束：必须传入非空 `title` 或 `tip`（以与 `tooltip.js` 即时气泡及读屏无障碍标签联动），缺失时抛出 `TypeError`。
 *
 * @param {object} opts - 图标按钮配置
 * @param {string} [opts.id=""] - 按钮 `id`
 * @param {string} [opts.icon=""] - `icons.js` 图标名（与 `symbol` 二选一）
 * @param {string} [opts.symbol=""] - 纯文本符号（如 `"×"` / `"⋯"`）
 * @param {number} [opts.iconSize=14] - 图标尺寸（px）
 * @param {"primary"|"secondary"|"soft"|"ghost"|"danger"} [opts.variant="ghost"] - 视觉层级
 * @param {"sm"|""|"lg"} [opts.size="sm"] - 尺寸修饰
 * @param {"button"|"submit"|"reset"} [opts.type="button"] - 按钮类型
 * @param {boolean} [opts.active=false] - 激活态
 * @param {boolean} [opts.disabled=false] - 禁用态
 * @param {string} [opts.className=""] - 追加类名
 * @param {string} [opts.title=""] - 悬浮提示文案（与 `tip` 至少填一个）
 * @param {string} [opts.tip=""] - `title` 别名，优先写入 `data-qs-tip`
 * @param {string} [opts.ariaLabel=""] - 显式无障碍标签（默认取去除快捷键后的 `title`/`tip`）
 * @param {Record<string, unknown>|string} [opts.attrs] - 附加 HTML 属性
 * @param {string} [opts.suffixHtml=""] - 末尾附加 HTML（如未读红点）
 * @returns {string} HTML 字符串
 */
export const renderIconBtnHtml = ({
  id = "",
  icon = "",
  symbol = "",
  iconSize = 14,
  variant = "ghost",
  size = "sm",
  type = "button",
  active = false,
  disabled = false,
  className = "",
  title = "",
  tip = "",
  ariaLabel = "",
  attrs = "",
  suffixHtml = ""
} = {}) => {
  const resolvedTip = String(tip || title || "").trim();
  if (!resolvedTip) {
    throw new TypeError("renderIconBtnHtml requires a non-empty title or tip for tooltip & accessibility");
  }
  const cls = [
    "qs-btn",
    `qs-btn--${variant}`,
    size ? `qs-btn--${size}` : "",
    "qs-btn--icon",
    active ? "is-active" : "",
    className
  ].filter(Boolean).join(" ");
  const idAttr = id ? ` id="${escapeHtml(id)}"` : "";
  const resolvedAria = String(ariaLabel || parseTooltipParts(resolvedTip).text || resolvedTip).trim();
  const disAttr = disabled ? " disabled" : "";
  const extra = buildHtmlAttrs(attrs);
  const inner = icon ? iconSvg(icon, iconSize) : escapeHtml(symbol);
  return `<button type="${escapeHtml(type)}"${idAttr} class="${escapeHtml(cls)}" data-qs-tip="${escapeHtml(resolvedTip)}" aria-label="${escapeHtml(resolvedAria)}"${disAttr}${extra}>${inner}${suffixHtml || ""}</button>`;
};

/**
 * 渲染全站统一折叠块（`<details>` + `<summary>`，自动承接 `ui-controls.css` 旋转箭头样式）。
 *
 * @param {object} opts - 折叠块配置
 * @param {string} [opts.id=""] - `<details>` `id`
 * @param {string} opts.summary - 折叠标题文本
 * @param {string} [opts.summaryHtml=""] - 自定义标题 HTML（设置时覆盖纯文本 `summary`）
 * @param {string} [opts.bodyHtml=""] - 折叠内容区域 HTML
 * @param {boolean} [opts.open=false] - 默认是否展开
 * @param {string} [opts.className=""] - `<details>` 追加类名
 * @param {string} [opts.summaryClass=""] - `<summary>` 追加类名
 * @param {string} [opts.bodyClass=""] - 内容包裹容器追加类名
 * @param {Record<string, unknown>|string} [opts.attrs] - 附加到 `<details>` 上的扩展属性
 * @returns {string} HTML 字符串
 */
export const renderDisclosureHtml = ({
  id = "",
  summary = "",
  summaryHtml = "",
  bodyHtml = "",
  open = false,
  className = "",
  summaryClass = "",
  bodyClass = "",
  attrs = ""
} = {}) => {
  const idAttr = id ? ` id="${escapeHtml(id)}"` : "";
  const cls = ["qs-disclosure", className].filter(Boolean).join(" ");
  const sumCls = ["qs-disclosure-sum", summaryClass].filter(Boolean).join(" ");
  const bodyCls = ["qs-disclosure-body", bodyClass].filter(Boolean).join(" ");
  const openAttr = open ? " open" : "";
  const extra = buildHtmlAttrs(attrs);
  return `
    <details${idAttr} class="${escapeHtml(cls)}"${openAttr}${extra}>
      <summary class="${escapeHtml(sumCls)}">${summaryHtml || `<span>${escapeHtml(summary)}</span>`}</summary>
      <div class="${escapeHtml(bodyCls)}">${bodyHtml}</div>
    </details>
  `;
};
