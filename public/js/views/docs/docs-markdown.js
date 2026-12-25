import { escapeHtml } from "../../api.js";
import { renderDisclosureHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";
import { prettifyMath } from "../../ui/markdown.js";
import { renderDocsArticleSkeletonHtml } from "../../ui/skeleton.js";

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
        <div class="docs-shot-actions">
          <button type="button" class="docs-shot-act js-docs-copy-shot" data-shot-id="${escapeHtml(id)}" title="复制当前主题图片链接">复制图片链接</button>
          <span class="docs-shot-act is-hint">点击放大</span>
        </div>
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
      const anchorHtml = (level === 2 || level === 3)
        ? `<button type="button" class="docs-h-anchor js-docs-anchor" data-anchor-id="${id}" title="复制本节直达链接" aria-label="复制本节直达链接">#</button>`
        : "";
      out.push(`<h${level} id="${id}" class="docs-h docs-h${level}">${formatInline(rawTitle)}${anchorHtml}</h${level}>`);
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

const TIER_LABEL = Object.freeze({
  super_admin: { label: "全量文档（含超管）", cls: "qs-tag--ok" },
  scoped_admin: { label: "含分级管理文档", cls: "qs-tag--warn" },
  public: { label: "公开文档", cls: "" }
});

const buildTreeHtml = (sections = []) => sections.map((sec) => renderDisclosureHtml({
  className: "docs-nav-group",
  summaryClass: "docs-nav-group-head",
  bodyClass: "docs-nav-list",
  open: true,
  summaryHtml: `
    <span class="docs-nav-group-title">${escapeHtml(sec.title)}</span>
    ${sec.badge ? `<span class="docs-sec-badge">${escapeHtml(sec.badge)}</span>` : ""}
    <span class="docs-nav-chev">${iconSvg("chevronRight", 13)}</span>
  `,
  bodyHtml: (sec.pages || []).map((p) => `
    <button type="button" class="docs-nav-item js-doc-nav" data-slug="${escapeHtml(p.slug)}">
      <span class="docs-nav-txt">${escapeHtml(p.title)}</span>
      ${p.role === "super_admin" ? '<span class="docs-role-dot is-super" title="仅超级管理员可见"></span>' : (p.role === "scoped_admin" ? '<span class="docs-role-dot is-scoped" title="分级与超级管理员可见"></span>' : "")}
    </button>
  `).join("")
})).join("");

export const buildDocsShellHtml = (tree) => {
  const tier = TIER_LABEL[tree.roleTier] || TIER_LABEL.public;
  const totalDocs = (tree.sections || []).reduce((sum, s) => sum + (s.pages?.length || 0), 0);
  return `
    <section class="docs-shell" id="docs-shell">
      <div class="docs-mobile-bar">
        <button type="button" id="docs-drawer-btn" class="qs-btn qs-btn--ghost qs-btn--sm">☰ 文档目录</button>
        <span id="docs-mobile-title" class="docs-mobile-title">使用文档</span>
      </div>
      <div class="docs-drawer-backdrop" id="docs-backdrop" hidden></div>
      <aside class="docs-sidebar" id="docs-sidebar" aria-label="文档目录导航">
        <div class="docs-sidebar-head">
          <div class="row-gap" style="gap:6px;min-width:0;">
            <strong>使用文档</strong>
            <span class="qs-tag ${tier.cls}">${tier.label}</span>
          </div>
          <button type="button" id="docs-drawer-close" class="qs-btn qs-btn--ghost qs-btn--sm docs-mobile-only">关闭</button>
        </div>
        <div class="docs-search-box">
          <input id="docs-search" type="text" autocomplete="off" placeholder="搜索文档内容… (⌘K)">
          <button type="button" id="docs-search-clear" class="docs-search-clear" title="清空搜索" aria-label="清空搜索" hidden>×</button>
        </div>
        <div class="docs-sidebar-scroll">
          <nav id="docs-tree" class="docs-tree">${buildTreeHtml(tree.sections)}</nav>
          <div id="docs-search-res" class="docs-search-res" hidden></div>
        </div>
        <div class="docs-sidebar-foot">共 ${totalDocs} 篇文档 · 按角色权限隔离</div>
      </aside>
      <div class="docs-resizer is-left" id="docs-resizer-left" role="separator" aria-orientation="vertical" title="左右拖动调整目录宽度（双击恢复默认）"></div>
      <main class="docs-main" id="docs-main">
        <div class="docs-read-progress" aria-hidden="true"><span id="docs-read-bar"></span></div>
        <div class="docs-article-scroll" id="docs-article-scroll">
          ${renderDocsArticleSkeletonHtml()}
        </div>
      </main>
      <div class="docs-resizer is-right" id="docs-resizer-right" role="separator" aria-orientation="vertical" title="左右拖动调整大纲宽度（双击恢复默认）"></div>
      <aside class="docs-toc-rail" aria-label="本页大纲">
        <div class="docs-toc-head">本页大纲</div>
        <nav class="docs-toc-list" id="docs-toc-list"></nav>
        <button type="button" id="docs-back-top" class="qs-btn qs-btn--ghost qs-btn--sm docs-back-top" hidden>↑ 回到顶部</button>
      </aside>
    </section>
  `;
};

const ROLE_BADGE_MAP = Object.freeze({
  public: { label: "", cls: "" },
  scoped_admin: { label: "分级与超管", cls: "qs-tag--warn" },
  super_admin: { label: "仅超管", cls: "qs-tag--bad" }
});

/** 将站内文档 Markdown 转为外部通用的标准 Markdown（::shot 转为完整图片链接，站内 # 锚点补全站点域名） */
export const formatDocsMarkdownForCopy = (rawMd, origin = "", theme = "dark") => {
  const base = String(origin || "").replace(/\/+$/, "");
  const t = theme === "light" ? "light" : "dark";
  return String(rawMd || "")
    .replace(/^::shot\[([a-z0-9][a-z0-9_-]{0,80})(?:\|([^\]]*))?\]\s*$/gm, (_m, id, cap) => {
      const alt = String(cap || id).trim();
      return `![${alt}](${base}/api/docs/asset/${t}/${encodeURIComponent(id)}.webp)`;
    })
    .replace(/\[([^\]]+)\]\((#[a-z][a-zA-Z0-9_=&/%?-]*)\)/g, (_m, label, hash) => `[${label}](${base}/${hash})`);
};

export const buildDocsTocHtml = (toc = []) => {
  if (!toc.length) return '<div class="muted-text" style="font-size:0.75rem;">本页无二级大纲</div>';
  return toc.map((h) => `
    <button type="button" class="docs-toc-item ${h.level === 3 ? "is-sub" : ""}" data-toc-id="${escapeHtml(h.id)}">
      ${escapeHtml(h.text)}
    </button>
  `).join("");
};

export const formatDocsVoteSummary = (stats) => {
  if (!stats || typeof stats !== "object") return "";
  const up = Number(stats.up) || 0;
  const down = Number(stats.down) || 0;
  const total = up + down;
  const text = total ? `有帮助 ${up} · 需改进 ${down}（帮助率 ${Math.round((up / total) * 100)}%）` : "暂无读者评价";
  return `<span class="docs-vote-stat" title="仅管理员可见的本篇文档满意度统计">${text}</span>`;
};

export const buildDocsArticleHtml = (page, html, myVote = "") => {
  const rb = ROLE_BADGE_MAP[page.role] || ROLE_BADGE_MAP.public;
  const updatedDate = String(page.updatedAt || "").slice(0, 10);
  const statHtml = formatDocsVoteSummary(page.voteStats);
  return `
    <div class="docs-article-wrap">
      <div class="docs-breadcrumb-bar">
        <div class="docs-breadcrumb">
          <span>${escapeHtml(page.sectionTitle)}</span>
          <span class="docs-bc-sep">/</span>
          <strong>${escapeHtml(page.title)}</strong>
          ${rb.label ? `<span class="qs-tag ${rb.cls}">${rb.label}</span>` : ""}
        </div>
        <div class="docs-meta-actions">
          <span class="muted-text docs-read-meta">约 ${page.readMinutes || 1} 分钟 · ${page.wordCount || 0} 字</span>
          <button type="button" id="docs-print-btn" class="qs-btn qs-btn--ghost qs-btn--sm" title="打印或另存为 PDF（自动隐藏侧边栏）">打印</button>
          <button type="button" id="docs-copy-md" class="qs-btn qs-btn--ghost qs-btn--sm" title="复制本篇标准 Markdown（含图片链接）">复制 Markdown</button>
          <button type="button" id="docs-copy-link" class="qs-btn qs-btn--ghost qs-btn--sm">复制链接</button>
        </div>
      </div>
      <article class="docs-prose" id="docs-prose">${html}</article>
      <div class="docs-helpful" id="docs-helpful">
        <div class="docs-helpful-meta">
          <span class="muted-text" style="font-size:0.78rem;">${updatedDate ? `最近更新于 ${escapeHtml(updatedDate)} · ` : ""}这篇文档对你有帮助吗？</span>
          ${statHtml}
        </div>
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-doc-vote ${myVote === "up" ? "is-voted" : ""}" data-vote="up">👍 有帮助</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-doc-vote ${myVote === "down" ? "is-voted" : ""}" data-vote="down">👎 需改进</button>
        </div>
      </div>
      <nav class="docs-pager" aria-label="上下篇文档导航">
        ${page.prev
          ? `<button type="button" class="docs-pager-card js-doc-nav" data-slug="${escapeHtml(page.prev.slug)}"><span class="docs-pager-dir">← 上一篇</span><strong>${escapeHtml(page.prev.title)}</strong><span class="docs-pager-sec">${escapeHtml(page.prev.sectionTitle)}</span></button>`
          : '<div></div>'}
        ${page.next
          ? `<button type="button" class="docs-pager-card is-next js-doc-nav" data-slug="${escapeHtml(page.next.slug)}"><span class="docs-pager-dir">下一篇 →</span><strong>${escapeHtml(page.next.title)}</strong><span class="docs-pager-sec">${escapeHtml(page.next.sectionTitle)}</span></button>`
          : '<div></div>'}
      </nav>
    </div>
  `;
};
