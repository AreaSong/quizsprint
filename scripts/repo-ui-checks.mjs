/**
 * 前端单源头 UI 控件与基础样式静态防退化门禁（由 scripts/check-repo.mjs 调用）：
 * 1. [CSS_ACCENT_COLOR] 禁止新增 `accent-color`，统一使用 ui-controls.css 自定义主题控件；
 * 2. [CSS_DUPLICATE_CHECKBOX] 禁止在 ui-controls.css 之外对 checkbox/radio 重复手写 `appearance: none`；
 * 3. [CSS_BARE_INPUT] 禁止在公共或业务 CSS 中对裸 `input` 施加尺寸/边框/背景样式而未排除 checkbox/radio/range；
 * 4. [UI_CSS_LOAD_ORDER] 校验 public/index.html 中核心 UI 样式底座严格按层叠契约顺序加载。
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

const isUnsafeBareInputSelector = (sel) => {
  const s = sel.trim();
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

/**
 * 执行前端 UI 控件与样式底座防退化静态检查。
 *
 * @param {string} rootDir - 仓库根目录绝对路径
 * @param {string[]} cssFiles - `public/css/` 下全部 CSS 文件绝对路径
 * @returns {string[]} 违规项错误列表
 */
export const checkUiConventions = (rootDir, cssFiles) => {
  const errors = [];

  for (const file of cssFiles) {
    const rel = path.relative(rootDir, file).split(path.sep).join("/");
    const clean = stripCssComments(fs.readFileSync(file, "utf8"));

    if (/\baccent-color\s*:/i.test(clean)) {
      errors.push(`[CSS_ACCENT_COLOR] ${rel} uses accent-color; rely on ui-controls.css custom controls`);
    }

    const rules = extractLeafRules(clean);
    for (const { selector, body } of rules) {
      if (rel !== "public/css/ui-controls.css" && /input\[type=["']?(?:checkbox|radio)["']?\]/i.test(selector) && APPEARANCE_NONE_RE.test(body)) {
        errors.push(`[CSS_DUPLICATE_CHECKBOX] ${rel} redefines checkbox/radio appearance:none ("${selector}"); use ui-controls.css single source`);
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
      "/css/mobile.css"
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
  }

  return errors;
};
