import { escapeHtml } from "../../api.js";
import { prettifyMath } from "../../ui/markdown.js";

const CALLOUT_META = Object.freeze({
  TIP: { cls: "is-tip", label: "实用技巧" },
  NOTE: { cls: "is-note", label: "说明" },
  IMPORTANT: { cls: "is-important", label: "重要提示" },
  WARNING: { cls: "is-warning", label: "注意事项" },
  CAUTION: { cls: "is-caution", label: "高危警示" }
});

const SAFE_APP_HASH_RE = /^#[a-z]+(?:\?[a-zA-Z0-9_=&/%-]+)?$/;
const SAFE_EXT_URL_RE = /^https?:\/\/[^\s"'<>]+$/i;
const SHOT_LINE_RE = /^::shot\[([a-z0-9][a-z0-9_-]{0,80})(?:\|([^\]]*))?\]$/;
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const renderDualShot = (id, caption) => {
  const cap = formatInlineBasic(caption || "");
  const alt = escapeHtml(caption || id);
  return `
    <figure class="docs-shot js-docs-shot" data-shot-id="${escapeHtml(id)}" data-shot-cap="${alt}" role="button" tabindex="0" title="点击放大预览（自动跟随当前浅色/深色主题）">
      <div class="docs-shot-frame">
        <img class="docs-shot-img is-light" src="/api/docs/asset/light/${escapeHtml(id)}.webp" alt="${alt}（浅色主题）" width="2160" height="1350" loading="lazy" decoding="async">
        <img class="docs-shot-img is-dark" src="/api/docs/asset/dark/${escapeHtml(id)}.webp" alt="${alt}（深色主题）" width="2160" height="1350" loading="lazy" decoding="async">
        <span class="docs-shot-zoom">点击放大</span>
      </div>
      ${cap ? `<figcaption class="docs-shot-cap">${cap}</figcaption>` : ""}
    </figure>
  `;
};

const renderLinkToken = (labelHtml, rawHref) => {
  const href = String(rawHref || "").trim();
  const docMatch = href.match(/^#docs\?doc=([a-z0-9][a-z0-9/_-]{0,120})$/);
  if (docMatch) {
    return `<a href="${escapeHtml(href)}" class="docs-link js-doc-link" data-doc-slug="${escapeHtml(docMatch[1])}">${labelHtml}</a>`;
  }
  if (SAFE_APP_HASH_RE.test(href)) {
    return `<a href="${escapeHtml(href)}" class="docs-jump-pill js-app-jump" data-app-hash="${escapeHtml(href)}"><span>${labelHtml}</span><span class="docs-jump-arrow" aria-hidden="true">↗</span></a>`;
  }
  if (SAFE_EXT_URL_RE.test(href)) {
    return `<a href="${escapeHtml(href)}" class="docs-link" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`;
  }
  return labelHtml;
};

const formatInline = (safeText) => {
  const tokens = [];
  const stash = (html) => { const idx = tokens.length; tokens.push(html); return `@@DI_${idx}@@`; };
  let out = safeText
    .replace(/`([^`]+)`/g, (_m, code) => stash(`<code class="docs-inline-code">${code}</code>`))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, href) => stash(renderLinkToken(formatInlineBasic(label), href)))
    .replace(/\\\((.+?)\\\)/g, (_m, expr) => stash(`<span class="md-math-inline">${prettifyMath(expr)}</span>`))
    .replace(/(^|[^\\$])\$([^\n$]{1,160}?)\$/g, (_m, pre, expr) => `${pre}${stash(`<span class="md-math-inline">${prettifyMath(expr)}</span>`)}`)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  return out.replace(/@@DI_(\d+)@@/g, (_m, i) => tokens[Number(i)] || "");
};

const formatInlineBasic = (safeText) => safeText
  .replace(/`([^`]+)`/g, '<code class="docs-inline-code">$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

const renderTable = (rows) => {
  if (rows.length < 2) return rows.map((r) => `<p>${formatInline(r)}</p>`).join("");
  const parseCells = (line) => line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => formatInline(c.trim()));
  const headers = parseCells(rows[0]);
  const isSep = /^[\s|:-]+$/.test(rows[1].replace(/\|/g, "").trim());
  const bodyRows = (isSep ? rows.slice(2) : rows.slice(1)).map(parseCells);
  return `
    <div class="table-wrap docs-table-wrap">
      <table class="md-table docs-table">
        <thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
        <tbody>${bodyRows.map((cols) => `<tr>${cols.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody>
      </table>
    </div>
  `;
};

const renderCallout = (kind, bodyLines) => {
  const meta = CALLOUT_META[kind] || CALLOUT_META.NOTE;
  const paragraphs = bodyLines.filter(Boolean).map((l) => `<p>${formatInline(l)}</p>`).join("");
  return `
    <div class="docs-callout ${meta.cls}">
      <div class="docs-callout-title">${meta.label}</div>
      <div class="docs-callout-body">${paragraphs}</div>
    </div>
  `;
};

/** 渲染文档正文 Markdown（支持 GitHub Callout、站内直达跳转胶囊、表格、代码块一键复制与 H2/H3 大纲抽取） */
export const renderDocsMarkdown = (rawMd) => {
  const safe = escapeHtml(String(rawMd || ""));
  const blocks = [];
  const pushBlock = (html) => { const idx = blocks.length; blocks.push(html); return `\n@@DB_${idx}@@\n`; };

  const prepared = safe
    .replace(/```([a-zA-Z0-9_+#.-]*)\n?([\s\S]*?)```/g, (_m, lang, code) => {
      const label = String(lang || "text").trim().slice(0, 24);
      return pushBlock(`<div class="md-code-block"><div class="md-code-head"><span>${label}</span><button type="button" class="btn ghost tiny js-copy-code">复制代码</button></div><pre><code>${code.trimEnd()}</code></pre></div>`);
    })
    .replace(/\$\$([\s\S]*?)\$\$/g, (_m, expr) => pushBlock(`<div class="md-math">${prettifyMath(expr)}</div>`));

  const lines = prepared.split(/\r?\n/);
  const out = [];
  const toc = [];
  let listTag = "";
  let tableRows = [];
  let bqLines = [];
  let headingIdx = 0;

  const flushList = () => { if (listTag) { out.push(`</${listTag}>`); listTag = ""; } };
  const flushTable = () => { if (tableRows.length) { out.push(renderTable(tableRows)); tableRows = []; } };
  const flushBq = () => {
    if (!bqLines.length) return;
    const first = bqLines[0].trim();
    const calloutM = first.match(/^\[!(TIP|NOTE|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
    if (calloutM) {
      const kind = calloutM[1].toUpperCase();
      const body = [calloutM[2].trim(), ...bqLines.slice(1).map((l) => l.trim())].filter(Boolean);
      out.push(renderCallout(kind, body));
    } else {
      out.push(`<blockquote class="docs-quote">${bqLines.map((l) => `<p>${formatInline(l)}</p>`).join("")}</blockquote>`);
    }
    bqLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const blkM = trimmed.match(/^@@DB_(\d+)@@$/);
    if (blkM) { flushList(); flushTable(); flushBq(); out.push(blocks[Number(blkM[1])] || ""); continue; }
    const shotM = trimmed.match(SHOT_LINE_RE);
    if (shotM) { flushList(); flushTable(); flushBq(); out.push(renderDualShot(shotM[1], shotM[2] || "")); continue; }
    if (trimmed.startsWith("&gt;")) {
      flushList(); flushTable();
      bqLines.push(trimmed.replace(/^&gt;\s?/, ""));
      continue;
    }
    flushBq();

    if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.includes("|")) {
      flushList(); tableRows.push(trimmed); continue;
    }
    flushTable();

    const hM = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hM) {
      flushList();
      const level = hM[1].length;
      const rawTitle = hM[2].trim();
      const plainTitle = rawTitle.replace(/[`*]/g, "").trim();
      const id = `docs-h-${headingIdx++}`;
      if (level === 2 || level === 3) toc.push({ id, level, text: plainTitle });
      out.push(`<h${level} id="${id}" class="docs-h docs-h${level}">${formatInline(rawTitle)}</h${level}>`);
      continue;
    }

    if (/^---+$/.test(trimmed)) { flushList(); out.push('<hr class="docs-hr">'); continue; }

    const ulM = trimmed.match(/^[-*]\s+(.+)$/);
    if (ulM) {
      if (listTag !== "ul") { flushList(); listTag = "ul"; out.push('<ul class="docs-ul">'); }
      out.push(`<li>${formatInline(ulM[1])}</li>`);
      continue;
    }
    const olM = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olM) {
      if (listTag !== "ol") { flushList(); listTag = "ol"; out.push('<ol class="docs-ol">'); }
      out.push(`<li>${formatInline(olM[1])}</li>`);
      continue;
    }
    flushList();
    if (!trimmed) continue;
    out.push(`<p>${formatInline(trimmed)}</p>`);
  }
  flushList();
  flushTable();
  flushBq();
  return { html: out.join("") || "<p></p>", toc };
};

export const highlightDocsTerm = (rawText, query) => {
  const safe = escapeHtml(String(rawText || ""));
  const terms = String(query || "").trim().split(/\s+/).filter(Boolean).slice(0, 4);
  if (!terms.length) return safe;
  const re = new RegExp(`(${terms.map((t) => escapeRegExp(escapeHtml(t))).join("|")})`, "gi");
  return safe.replace(re, '<mark class="docs-mark">$1</mark>');
};

/** 面向当前角色可见文档索引的实时多关键词全文搜索 */
export const searchDocsIndex = (searchIndex = [], query = "") => {
  const terms = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const results = [];
  for (const item of searchIndex) {
    const titleLow = String(item.title || "").toLowerCase();
    const headLow = (item.headings || []).join(" ").toLowerCase();
    const bodyLow = String(item.plainText || "").toLowerCase();
    const hay = `${titleLow} ${headLow} ${bodyLow}`;
    if (!terms.every((t) => hay.includes(t))) continue;

    let score = 0;
    for (const t of terms) {
      if (titleLow.includes(t)) score += 10;
      else if (headLow.includes(t)) score += 5;
      else score += 1;
    }
    const firstPos = bodyLow.indexOf(terms[0]);
    let snippet = item.summary || "";
    if (firstPos >= 0) {
      const start = Math.max(0, firstPos - 26);
      const end = Math.min(item.plainText.length, firstPos + 88);
      snippet = `${start > 0 ? "…" : ""}${item.plainText.slice(start, end)}${end < item.plainText.length ? "…" : ""}`;
    }
    results.push({ ...item, score, snippet });
  }
  return results.sort((a, b) => b.score - a.score);
};
