/**
 * 全站单源头安全 Markdown 与数学公式渲染器（Safe Markdown & Math）。
 *
 * 定位与职责：
 * - 全程先 `escapeHtml` 再按白名单语法还原（行内/块级公式、表格、代码块、安全上传配图 `/uploads/*` 与交互实验按钮），杜绝 XSS；
 * - 供题干、解析、AI 助教回答、笔记与内置文档渲染共享。
 *
 * 使用示例：
 * ```js
 * import { renderRichMarkdown, renderInlineMarkdown, stripInlineImages } from "/js/ui/markdown.js";
 * ```
 */
import { escapeHtml } from "../api.js";

const GREEK_AND_SYMBOLS = [
  [/\\(?:rightarrow|to)\b/g, "→"], [/\\leftarrow\b/g, "←"], [/\\leftrightarrow\b/g, "↔"],
  [/\\Rightarrow\b/g, "⇒"], [/\\Leftarrow\b/g, "⇐"], [/\\Leftrightarrow\b/g, "⇔"],
  [/\\(?:leq|le)\b/g, "≤"], [/\\(?:geq|ge)\b/g, "≥"], [/\\(?:neq|ne)\b/g, "≠"],
  [/\\times\b/g, "×"], [/\\cdot\b/g, "·"], [/\\div\b/g, "÷"], [/\\approx\b/g, "≈"],
  [/\\equiv\b/g, "≡"], [/\\infty\b/g, "∞"], [/\\pm\b/g, "±"], [/\\mp\b/g, "∓"],
  [/\\sum\b/g, "∑"], [/\\prod\b/g, "∏"], [/\\int\b/g, "∫"], [/\\partial\b/g, "∂"],
  [/\\in\b/g, "∈"], [/\\notin\b/g, "∉"], [/\\subset\b/g, "⊂"], [/\\subseteq\b/g, "⊆"],
  [/\\cup\b/g, "∪"], [/\\cap\b/g, "∩"], [/\\emptyset\b/g, "∅"], [/\\forall\b/g, "∀"],
  [/\\exists\b/g, "∃"], [/\\land\b/g, "∧"], [/\\lor\b/g, "∨"], [/\\(?:neg|lnot)\b/g, "¬"],
  [/\\alpha\b/g, "α"], [/\\beta\b/g, "β"], [/\\gamma\b/g, "γ"], [/\\delta\b/g, "δ"],
  [/\\epsilon\b/g, "ε"], [/\\theta\b/g, "θ"], [/\\lambda\b/g, "λ"], [/\\mu\b/g, "μ"],
  [/\\pi\b/g, "π"], [/\\rho\b/g, "ρ"], [/\\sigma\b/g, "σ"], [/\\tau\b/g, "τ"],
  [/\\phi\b/g, "φ"], [/\\omega\b/g, "ω"], [/\\Delta\b/g, "Δ"], [/\\Sigma\b/g, "Σ"],
  [/\\Pi\b/g, "Π"], [/\\Omega\b/g, "Ω"], [/\\(?:cdots|dots|ldots)\b/g, "…"],
  [/\\[,;! ]/g, " "], [/\\(?:left|right)\b/g, ""]
];

/**
 * 将基础 LaTeX 数学表达式轻量美化为可读 HTML（希腊字母、运算符、分式、根号与上下标）。
 * 调用前须已对原始文本完成 `escapeHtml`，确保零 XSS 风险。
 *
 * @param {string} expr - 已转义的数学表达式片段
 * @returns {string} 美化后的安全 HTML
 */
export const prettifyMath = (expr) => {
  let out = String(expr || "").trim();
  for (const [re, sym] of GREEK_AND_SYMBOLS) out = out.replace(re, sym);
  out = out
    .replace(/\\text\{([^}]*)\}/g, "$1")
    .replace(/\\mathrm\{([^}]*)\}/g, "$1")
    .replace(/\\mathbf\{([^}]*)\}/g, "<b>$1</b>")
    .replace(/\\sqrt\{([^{}]+)\}/g, "√($1)")
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "<span class=\"md-frac\"><span class=\"md-frac-n\">$1</span><span class=\"md-frac-d\">$2</span></span>")
    .replace(/\^\{([^{}]+)\}/g, "<sup>$1</sup>")
    .replace(/_\{([^{}]+)\}/g, "<sub>$1</sub>")
    .replace(/\^([a-zA-Z0-9+-])/g, "<sup>$1</sup>")
    .replace(/_([a-zA-Z0-9])/g, "<sub>$1</sub>");
  return out.trim();
};

const RICH_MD_CACHE_LIMIT = 300;
const INLINE_MD_CACHE_LIMIT = 500;
const RICH_MD_MAX_CHARS = 32768;
const INLINE_MD_MAX_CHARS = 4096;
const richMdCache = new Map();
const inlineMdCache = new Map();
let mdCacheStats = { richHits: 0, richMisses: 0, inlineHits: 0, inlineMisses: 0 };

const lruGet = (cache, key) => {
  if (!cache.has(key)) return undefined;
  const val = cache.get(key);
  cache.delete(key);
  cache.set(key, val);
  return val;
};

const lruSet = (cache, key, val, limit) => {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, val);
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
};

export const clearMarkdownCache = () => {
  richMdCache.clear();
  inlineMdCache.clear();
  mdCacheStats = { richHits: 0, richMisses: 0, inlineHits: 0, inlineMisses: 0 };
};

export const getMarkdownCacheStats = () => ({
  ...mdCacheStats,
  richSize: richMdCache.size,
  inlineSize: inlineMdCache.size
});

const UPLOAD_IMG_LINE_RE = /^!\[([^\]]*)\]\((\/uploads\/[a-zA-Z0-9._-]+)\)$/;
const UPLOAD_IMG_INLINE_RE = /!\[([^\]]*)\]\((\/uploads\/[a-zA-Z0-9._-]+)\)/g;
const LAB_BTN_LINE_RE = /^::lab\[(pert|dfd|decision|blackbox|whitebox|os_sched|os_banker|os_paging|os_disk|os_mem)\|([^\]]+)\]$/;
const LAB_BTN_INLINE_RE = /::lab\[(pert|dfd|decision|blackbox|whitebox|os_sched|os_banker|os_paging|os_disk|os_mem)\|([^\]]+)\]/g;

const formatInlineMd = (text) => {
  const tokens = [];
  const stash = (html) => { const i = tokens.length; tokens.push(html); return `@@INL_${i}@@`; };
  let out = text
    .replace(UPLOAD_IMG_INLINE_RE, (_m, alt, src) => stash(`<img class="q-img md-img-inline" src="${src}" alt="${alt}" loading="lazy" decoding="async">`))
    .replace(LAB_BTN_INLINE_RE, (_m, tab, label) => stash(`<button type="button" class="btn soft-active tiny js-open-se-lab" data-lab="${tab}">🧪 ${label}</button>`))
    .replace(/`([^`]+)`/g, (_m, code) => stash(`<code>${code}</code>`))
    .replace(/\\\((.+?)\\\)/g, (_m, expr) => stash(`<span class="md-math-inline">${prettifyMath(expr)}</span>`))
    .replace(/(^|[^\\$])\$([^\n$]{1,160}?)\$/g, (_m, pre, expr) => `${pre}${stash(`<span class="md-math-inline">${prettifyMath(expr)}</span>`)}`)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return out.replace(/@@INL_(\d+)@@/g, (_m, i) => tokens[Number(i)] || "");
};

/**
 * 安全渲染选项或标题中的行内 Markdown、内联代码与数学公式。
 *
 * @param {string} rawText - 原始纯文本
 * @returns {string} 转义并格式化的行内安全 HTML
 */
export const renderInlineMarkdown = (rawText) => {
  const src = String(rawText || "");
  if (src.length <= INLINE_MD_MAX_CHARS) {
    const cached = lruGet(inlineMdCache, src);
    if (cached !== undefined) { mdCacheStats.inlineHits += 1; return cached; }
    mdCacheStats.inlineMisses += 1;
    const html = formatInlineMd(escapeHtml(src));
    lruSet(inlineMdCache, src, html, INLINE_MD_CACHE_LIMIT);
    return html;
  }
  return formatInlineMd(escapeHtml(src));
};

/**
 * 将题干中的内联图片与实验按钮标记替换为简洁占位符，供列表单行摘要展示。
 *
 * @param {string} text - 原始题干文本
 * @returns {string} 单行摘要纯文本
 */
export const stripInlineImages = (text) =>
  String(text || "")
    .replace(UPLOAD_IMG_INLINE_RE, " [图] ")
    .replace(LAB_BTN_INLINE_RE, " [实验] ")
    .replace(/\s+/g, " ")
    .trim();

const renderTableHtml = (rows) => {
  if (rows.length < 2) return rows.map((r) => `<p>${formatInlineMd(r)}</p>`).join("");
  const parseCells = (line) => line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => formatInlineMd(c.trim()));
  const headers = parseCells(rows[0]);
  const isSep = /^[\s|:-]+$/.test(rows[1].replace(/\|/g, "").trim());
  const bodyRows = (isSep ? rows.slice(2) : rows.slice(1)).map(parseCells);
  const thHtml = headers.map((h) => `<th>${h}</th>`).join("");
  const trHtml = bodyRows.map((cols) => `<tr>${cols.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("");
  return `<div class="table-wrap"><table class="md-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`;
};

const renderCodeBlock = (langRaw, code) => {
  const lang = String(langRaw || "").trim().slice(0, 24);
  return `<div class="md-code-block"><div class="md-code-head"><span>${lang || "code"}</span><button type="button" class="btn ghost tiny js-copy-code">复制代码</button></div><pre><code>${code.trimEnd()}</code></pre></div>`;
};

const extractMarkdownBlocks = (safe) => {
  const blocks = [];
  const pushBlock = (html) => {
    const idx = blocks.length;
    blocks.push(html);
    return `\n@@BLOCK_${idx}@@\n`;
  };
  const withPlaceholders = safe
    .replace(/```([a-zA-Z0-9_+#.-]*)\n?([\s\S]*?)```/g, (_m, lang, code) => pushBlock(renderCodeBlock(lang, code)))
    .replace(/\$\$([\s\S]*?)\$\$/g, (_m, expr) => pushBlock(`<div class="md-math">${prettifyMath(expr)}</div>`))
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, expr) => pushBlock(`<div class="md-math">${prettifyMath(expr)}</div>`))
    .split("\n")
    .map((line) => {
      const m = line.trim().match(UPLOAD_IMG_LINE_RE);
      if (m) return pushBlock(`<div class="md-img-wrap"><img class="q-img" src="${m[2]}" alt="${m[1]}" loading="lazy" decoding="async"></div>`);
      const labM = line.trim().match(LAB_BTN_LINE_RE);
      return labM ? pushBlock(`<div class="md-lab-wrap"><button type="button" class="btn soft-active tiny js-open-se-lab" data-lab="${labM[1]}">🧪 ${labM[2]}</button></div>`) : line;
    })
    .join("\n");
  return { blocks, lines: withPlaceholders.split("\n") };
};

/**
 * 将题干、答案与 AI 回复中的块级 Markdown（代码块、表格、`$$`/`\[` 公式块、安全配图与实验按钮）转为安全 HTML。
 *
 * @param {string} rawText - 原始 Markdown 文本
 * @returns {string} 块级安全 HTML 字符串
 */
export const renderRichMarkdown = (rawText) => {
  const src = String(rawText || "");
  if (src.length <= RICH_MD_MAX_CHARS) {
    const cached = lruGet(richMdCache, src);
    if (cached !== undefined) { mdCacheStats.richHits += 1; return cached; }
    mdCacheStats.richMisses += 1;
  }
  const { blocks, lines } = extractMarkdownBlocks(escapeHtml(src));
  const out = [];
  let listTag = "";
  let tableRows = [];
  const flushList = () => { if (listTag) { out.push(`</${listTag}>`); listTag = ""; } };
  const flushTable = () => { if (tableRows.length) { out.push(renderTableHtml(tableRows)); tableRows = []; } };

  for (const line of lines) {
    const trimmed = line.trim();
    const blkMatch = trimmed.match(/^@@BLOCK_(\d+)@@$/);
    if (blkMatch) { flushList(); flushTable(); out.push(blocks[Number(blkMatch[1])] || ""); continue; }
    if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.includes("|")) {
      flushList(); tableRows.push(trimmed); continue;
    }
    flushTable();
    const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (ulMatch) {
      if (listTag !== "ul") { flushList(); listTag = "ul"; out.push("<ul>"); }
      out.push(`<li>${formatInlineMd(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listTag !== "ol") { flushList(); listTag = "ol"; out.push("<ol>"); }
      out.push(`<li>${formatInlineMd(olMatch[1])}</li>`);
      continue;
    }
    flushList();
    if (!trimmed) continue;
    const bqMatch = trimmed.match(/^&gt;\s*(.+)$/);
    if (bqMatch) { out.push(`<blockquote>${formatInlineMd(bqMatch[1])}</blockquote>`); continue; }
    const hMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    out.push(hMatch ? `<h4>${formatInlineMd(hMatch[1])}</h4>` : `<p>${formatInlineMd(trimmed)}</p>`);
  }
  flushList();
  flushTable();
  const html = out.join("") || "<p></p>";
  if (src.length <= RICH_MD_MAX_CHARS) lruSet(richMdCache, src, html, RICH_MD_CACHE_LIMIT);
  return html;
};
