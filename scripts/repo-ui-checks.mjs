/**
 * 前端单源头 UI 控件与基础样式静态防退化门禁（由 scripts/check-repo.mjs 调用）：
 * 1. [CSS_ACCENT_COLOR] 禁止新增 `accent-color`，统一使用 ui-controls.css 自定义主题控件；
 * 2. [CSS_DUPLICATE_CHECKBOX] 禁止在 ui-controls.css 之外对 checkbox/radio 重复手写 `appearance: none`；
 * 3. [CSS_DUPLICATE_RANGE] 禁止在 ui-controls.css 之外重复声明滑动条轨道/滑块伪元素；
 * 4. [CSS_BARE_INPUT] 禁止在公共或业务 CSS 中对裸 `input`（含带容器前缀的 `.foo input`）施加尺寸/边框/背景样式而未排除 checkbox/radio/range；
 * 5. [UI_CSS_LOAD_ORDER] 校验 public/index.html 中核心 UI 样式底座（含 search-suggest/themes/mobile-views）严格按层叠契约顺序加载且无遗漏 ui-*.css；
 * 6. [UI_ICON_BTN_TITLE] 拦截前端模板中缺少 `title` / `data-qs-tip` 的 `.qs-btn--icon` 纯图标按钮；
 * 7. [CSS_DUPLICATE_DETAILS_MARKER] 禁止在 ui-controls.css 之外重复声明 `::-webkit-details-marker`；
 * 8. [UI_RAW_CHECKBOX_RADIO] 禁止在 public/js/ui/controls.js 之外手写 `<input type="checkbox|radio">`，强制复用单源头声明式控件；
 * 9. [UI_RAW_MODAL_CLOSE] 禁止在 public/js/ui/dialog.js 之外私写 `._closeModal =`，强制经 `createModalBackdrop`/`bindModalBackdropClose` 托管；
 * 10. [UI_UNMANAGED_MODAL] 禁止在 public/js/ui/dialog.js 之外动态创建 `.modal-backdrop` 节点而未接入 `createModalBackdrop`/`bindModalBackdropClose`；
 * 11. [CSS_Z_TOKEN_HIGH] 禁止在 public/css/ui-tokens.css 之外硬编码 `z-index >= 500` 魔数，高优先级浮层/弹窗/遮罩/水印必须引用 `--qs-z-*` 令牌。
 */
import fs from "node:fs";
import path from "node:path";

const BOX_VISUAL_PROP_RE = /(?:^|[;{\s])(?:padding(?:-(?:top|right|bottom|left))?|border(?:-(?:width|style|color|radius|top|right|bottom|left))?|background(?:-color)?|height|min-height|width|font-size)\s*:/i;
const APPEARANCE_NONE_RE = /(?:^|[;{\s])(?:-webkit-)?appearance\s*:\s*none\b/i;

const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** 按逗号拆分选择器，但忽略括号内部（如 :where(...) / :not(...) / :has(...)）的逗号 */
const splitTopLevelComma = (str) => {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      out.push(str.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail) out.push(tail);
  return out;
};

/** 递归提取所有叶子规则块（穿透 @media / @supports 等分组规则） */
const extractLeafRules = (css, out = []) => {
  const src = stripCssComments(css);
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf("{", i);
    if (open < 0) break;
    const header = src.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < src.length && depth > 0) {
      if (src[j] === "{") depth += 1;
      else if (src[j] === "}") depth -= 1;
      j += 1;
    }
    const body = src.slice(open + 1, j - 1);
    if (/^@(?:media|supports|layer|container)\b/i.test(header)) {
      extractLeafRules(body, out);
    } else if (!header.startsWith("@")) {
      out.push({ selector: header, body });
    }
    i = j;
  }
  return out;
};

/** 展开顶层 :where(...) / :is(...) 伪类参数，便于精确检测其中是否混入裸 input */
const expandSimpleSelectors = (selText) => {
  const items = [];
  for (const raw of splitTopLevelComma(selText)) {
    const m = raw.match(/^:(?:where|is)\(([\s\S]+)\)(?::[a-zA-Z0-9_-]+(?:\([^)]*\))?)*$/);
    if (m) items.push(...splitTopLevelComma(m[1]));
    else items.push(raw);
  }
  return items;
};

/** 提取复合选择器最末端目标片段（如 `.foo > input` -> `input`），忽略括号与属性内部空白 */
const extractTargetCompound = (sel) => {
  let depth = 0;
  let lastBreak = -1;
  for (let i = 0; i < sel.length; i += 1) {
    const ch = sel[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === " " || ch === "\t" || ch === "\n" || ch === ">" || ch === "+" || ch === "~")) {
      lastBreak = i;
    }
  }
  return sel.slice(lastBreak + 1).trim();
};

const isUnsafeBareInputSelector = (sel) => {
  const s = extractTargetCompound(sel.trim());
  if (!/^input(?=$|[:.\s\[])/i.test(s)) return false;
  if (/^input(?:\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+)/i.test(s)) return false;
  // WHY: 先剔除 :not(...) 内部再检测顶层 [type=...]，防止 input:not([type="checkbox"]) 漏排 radio/range 被误放行
  const withoutNot = s.replace(/:not\([^)]*\)/gi, "");
  if (/\[type\s*=|::-webkit-|::-moz-|::-ms-|:-webkit-autofill|:autofill|:focus-visible\b/i.test(withoutNot)) return false;
  const hasAllExclusions =
    /:not\(\s*\[type=["']?checkbox["']?\]\s*\)/i.test(s) &&
    /:not\(\s*\[type=["']?radio["']?\]\s*\)/i.test(s) &&
    /:not\(\s*\[type=["']?range["']?\]\s*\)/i.test(s);
  return !hasAllExclusions;
};

const ICON_BTN_CLS_RE = /(?<![a-zA-Z0-9_-])qs-btn--icon(?![a-zA-Z0-9_-])/;
const VALID_TIP_ATTR_RE = /(?<![a-zA-Z0-9_-])(?:title|data-qs-tip)\s*=\s*(?:"[^"]+"|'[^']+'|\$\{)/;
const RAW_CHK_RADIO_RE = /(?<![a-zA-Z0-9_-])type\s*=\s*(?:"(?:checkbox|radio)"|'(?:checkbox|radio)'|(?:checkbox|radio)(?=[\s/>]))/i;

/** 提取源码中指定标签的全部开标签（大小写不敏感、剔除注释，兼容引号内 `>` 与模板插值 `${...}` 嵌套引号/大括号） */
const extractHtmlOpenTags = (src, tagName) => {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const lower = clean.toLowerCase();
  const needle = `<${tagName.toLowerCase()}`;
  const len = needle.length;
  const tags = [];
  let idx = 0;
  while ((idx = lower.indexOf(needle, idx)) >= 0) {
    const nextCh = clean[idx + len] || "";
    if (!/[\s>]/.test(nextCh)) { idx += len; continue; }
    let i = idx + len;
    let tplDepth = 0;
    let quote = "";
    while (i < clean.length) {
      const ch = clean[i];
      if (ch === "$" && clean[i + 1] === "{") { tplDepth += 1; i += 2; continue; }
      if (tplDepth > 0) {
        if (ch === "{") tplDepth += 1;
        else if (ch === "}") tplDepth -= 1;
        i += 1;
        continue;
      }
      if (quote) {
        if (ch === "\\" && i + 1 < clean.length) { i += 2; continue; }
        if (ch === quote) quote = "";
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; i += 1; continue; }
      if (ch === ">") { tags.push(clean.slice(idx, i + 1)); idx = i + 1; break; }
      i += 1;
    }
    if (i >= clean.length) break;
  }
  return tags;
};

const scanIconButtonsInSource = (rel, src, errors) => {
  if (!src.includes("qs-btn--icon")) return;
  for (const tag of extractHtmlOpenTags(src, "button")) {
    if (!ICON_BTN_CLS_RE.test(tag)) continue;
    if (!VALID_TIP_ATTR_RE.test(tag)) {
      errors.push(`[UI_ICON_BTN_TITLE] ${rel} renders .qs-btn--icon without title or data-qs-tip: ${tag.slice(0, 90)}`);
    }
  }
};

const scanRawCheckboxesInSource = (rel, src, errors) => {
  if (!/<input[\s>]/i.test(src)) return;
  for (const tag of extractHtmlOpenTags(src, "input")) {
    if (RAW_CHK_RADIO_RE.test(tag)) {
      errors.push(`[UI_RAW_CHECKBOX_RADIO] ${rel} renders raw checkbox/radio input; use ui/controls.js single source: ${tag.slice(0, 90)}`);
    }
  }
};

const scanRawModalCloseInSource = (rel, src, errors) => {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  if (/(?:\._closeModal|\[\s*["']_closeModal["']\s*\])\s*=(?!=)/.test(clean)) {
    errors.push(`[UI_RAW_MODAL_CLOSE] ${rel} assigns ._closeModal directly; use ui/dialog.js createModalBackdrop/bindModalBackdropClose`);
  }
  const createsBackdrop = /\.className\s*=\s*["'`][^"'`]*\bmodal-backdrop\b/.test(clean)
    || /\.classList\.add\([^)]*["']modal-backdrop["']/.test(clean);
  if (createsBackdrop && !/\b(?:createModalBackdrop|bindModalBackdropClose)\b/.test(clean)) {
    errors.push(`[UI_UNMANAGED_MODAL] ${rel} creates .modal-backdrop dynamically without ui/dialog.js createModalBackdrop/bindModalBackdropClose`);
  }
};

/**
 * 执行前端 UI 控件与样式底座防退化静态检查。
 *
 * @param {string} rootDir - 仓库根目录绝对路径
 * @param {string[]} cssFiles - `public/css/` 下全部 CSS 文件绝对路径
 * @param {string[]} [frontendFiles=[]] - `public/js/` 下全部前端 JS 文件绝对路径
 * @returns {string[]} 违规项错误列表
 */
export const checkUiConventions = (rootDir, cssFiles, frontendFiles = []) => {
  const errors = [];

  for (const file of cssFiles) {
    const rel = path.relative(rootDir, file).split(path.sep).join("/");
    const clean = stripCssComments(fs.readFileSync(file, "utf8"));

    if (/\baccent-color\s*:/i.test(clean)) {
      errors.push(`[CSS_ACCENT_COLOR] ${rel} uses accent-color; rely on ui-controls.css custom controls`);
    }
    if (rel !== "public/css/ui-controls.css" && /::-webkit-details-marker\b/i.test(clean)) {
      errors.push(`[CSS_DUPLICATE_DETAILS_MARKER] ${rel} duplicates ::-webkit-details-marker reset; already handled globally in ui-controls.css`);
    }
    if (rel !== "public/css/ui-controls.css" && /::(?:-webkit-slider-(?:thumb|runnable-track)|-moz-range-(?:thumb|track))\b/i.test(clean)) {
      errors.push(`[CSS_DUPLICATE_RANGE] ${rel} duplicates range slider pseudo-element styling; use ui-controls.css single source`);
    }

    const rules = extractLeafRules(clean);
    for (const { selector, body } of rules) {
      if (rel !== "public/css/ui-controls.css" && /input\[type=["']?(?:checkbox|radio)["']?\]/i.test(selector) && APPEARANCE_NONE_RE.test(body)) {
        errors.push(`[CSS_DUPLICATE_CHECKBOX] ${rel} redefines checkbox/radio appearance:none ("${selector}"); use ui-controls.css single source`);
      }
      if (rel !== "public/css/ui-tokens.css") {
        for (const m of body.matchAll(/(?:^|[;{\s])z-index\s*:\s*(\d+)\b/gi)) {
          if (Number(m[1]) >= 500) {
            errors.push(`[CSS_Z_TOKEN_HIGH] ${rel} hardcodes high z-index (${m[1]}) on "${selector}"; use ui-tokens.css --qs-z-* token`);
          }
        }
      }
      if (BOX_VISUAL_PROP_RE.test(body)) {
        for (const item of expandSimpleSelectors(selector)) {
          if (isUnsafeBareInputSelector(item)) {
            errors.push(`[CSS_BARE_INPUT] ${rel} styles bare input "${item}" without excluding checkbox/radio/range`);
          }
        }
      }
    }
  }

  const indexPath = path.join(rootDir, "public/index.html");
  if (fs.existsSync(indexPath)) {
    const html = fs.readFileSync(indexPath, "utf8");
    const requiredOrder = [
      "/css/main.css",
      "/css/ui-tokens.css",
      "/css/ui-kit.css",
      "/css/ui-surfaces.css",
      "/css/ui-controls.css",
      "/css/ui-popovers.css",
      "/css/search-suggest.css",
      "/css/themes.css",
      "/css/mobile.css",
      "/css/mobile-views.css"
    ];
    let prevPos = -1;
    let prevHref = "";
    for (const href of requiredOrder) {
      const idx = html.indexOf(`href="${href}"`);
      if (idx < 0) {
        errors.push(`[UI_CSS_LOAD_ORDER] public/index.html missing required base stylesheet: ${href}`);
        break;
      }
      if (idx <= prevPos) {
        errors.push(`[UI_CSS_LOAD_ORDER] public/index.html must load ${prevHref} before ${href}`);
      }
      prevPos = idx;
      prevHref = href;
    }
    for (const file of cssFiles) {
      const base = path.basename(file);
      if (base.startsWith("ui-") && !html.includes(`href="/css/${base}"`)) {
        errors.push(`[UI_CSS_LOAD_ORDER] public/index.html missing UI foundation stylesheet: /css/${base}`);
      }
    }
    scanIconButtonsInSource("public/index.html", html, errors);
    scanRawCheckboxesInSource("public/index.html", html, errors);
  }

  for (const file of frontendFiles) {
    const rel = path.relative(rootDir, file).split(path.sep).join("/");
    const src = fs.readFileSync(file, "utf8");
    if (rel !== "public/js/ui/controls.js") {
      scanRawCheckboxesInSource(rel, src, errors);
    }
    if (rel !== "public/js/ui/controls.js" && rel !== "public/js/ui/menu.js") {
      scanIconButtonsInSource(rel, src, errors);
    }
    if (rel !== "public/js/ui/dialog.js") {
      scanRawModalCloseInSource(rel, src, errors);
    }
  }

  return errors;
};
