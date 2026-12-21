import { escapeHtml, getBankPracticeState, LETTERS, TYPE_LABELS } from "../../api.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { renderIconBtnHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown, stripInlineImages } from "../../ui/markdown.js";

/** 从粘贴的整道题目中提纯核心题干（剥离题号、题型标签、末尾选项与多余换行） */
export const extractCoreQuestionQuery = (raw) => {
  let s = String(raw || "").replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/^(?:第?\s*\d+\s*[.、．)）:：\s]+|[\(（]\d+[\)）]\s*)/, "");
  s = s.replace(/^(?:【[^】]{1,12}】|\[[^\]]{1,12}\])\s*/g, "");
  const optCut = s.search(/\s+[A-Fa-f][.、．:：\s]\s*\S/);
  if (optCut >= 6) s = s.slice(0, optCut);
  s = s.replace(/[（(]\s*[A-Fa-f√×对错]*\s*[）)]\s*$/, "").trim();
  return s.slice(0, 42).trim();
};

/** 清洗折叠摘要行里的 Markdown 表格（含单行 || 表格）、代码块、反引号与粗体标记，保持单行整洁易扫读 */
export const toSummaryPlainText = (title) => {
  const lines = stripInlineImages(String(title || "")).split(/\r?\n/);
  const kept = [];
  let inFence = false;
  let hadTable = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("```")) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (/^\|.*\|$/.test(line) || /^\|?\s*:?-{3,}:?\s*\|/.test(line)) { hadTable = true; continue; }
    if (line) kept.push(line);
  }
  let joined = kept.join(" ");
  if ((joined.match(/\|/g) || []).length >= 3) {
    joined = joined.replace(/\|[^]*\|/g, () => { hadTable = true; return " "; });
  }
  joined = joined
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const base = joined || stripInlineImages(String(title || "")).replace(/\s+/g, " ").trim();
  return hadTable && !base.includes("[含表格]") ? `${base} [含表格]` : base;
};

const isLabJsonStr = (s) => /^\s*\{[\s\S]*\}\s*$/.test(String(s || "").trim());
const stripOptPrefix = (opt, idx) => {
  const letter = LETTERS[idx] || "";
  const s = String(opt ?? "").trim();
  return letter ? s.replace(new RegExp(`^${letter}\\s*[.、．:：)）]\\s*`, "i"), "") : s;
};
const expandAnsTokens = (ansList) => {
  const out = new Set();
  for (const raw of ansList) {
    const s = String(raw || "").trim();
    if (!s) continue;
    out.add(s);
    const up = s.toUpperCase();
    if (/^[A-I]{2,}$/.test(up)) for (const ch of up) out.add(ch);
    else if (/^[A-I]$/.test(up)) out.add(up);
  }
  return out;
};

export const toAnswerPreviewText = (ansList, type = "") => {
  const list = String(type) === "9" ? ansList.filter((a) => !isLabJsonStr(a)) : ansList;
  if (!list.length) return String(type) === "9" ? "交互实验" : "";
  const raw = list.join(" / ");
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const firstMeaningful = lines.find((l) => !/^```[a-zA-Z0-9_+-]*$/.test(l)) || "";
  const cleaned = firstMeaningful.replace(/^```[a-zA-Z0-9_+-]*/, "").replace(/[#`*]/g, "").trim();
  if (cleaned) return cleaned;
  return lines.some((l) => l.startsWith("```")) ? "[代码参考答案]" : "";
};

export const highlightText = (text, keyword) => {
  const raw = String(text ?? "");
  const tokens = [...new Set(String(keyword || "").trim().split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!tokens.length) return escapeHtml(raw);
  const re = new RegExp(`(${tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return raw.split(re).map((part, idx) => (idx % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part))).join("");
};

export const formatFullQuestionCopyText = (item) => {
  const parts = [stripInlineImages(item.title || "").trim()];
  if ((item.options || []).length) {
    parts.push(item.options.map((o, i) => `${LETTERS[i] || i + 1}. ${String(o).trim()}`).join("\n"));
  }
  const ans = (item.answers || []).map((a) => String(a).trim()).filter(Boolean).join(" / ");
  if (ans) parts.push(`参考答案：${ans}`);
  if (item.analysis) parts.push(`解析：${String(item.analysis).trim()}`);
  return parts.filter(Boolean).join("\n\n");
};

export const renderStructuredAnswerHtml = (item, ansList, q) => {
  if (!ansList.length) return '<span class="muted-text">暂无参考答案</span>';
  const t = String(item.type);
  if (t === "8") {
    return `<div class="search-struct-list">${ansList.map((row) => {
      const m = row.split(/\s*(?:=>|->|→)\s*/);
      return m.length >= 2
        ? `<div class="search-pair-row"><span class="search-pair-l">${highlightText(m[0], q)}</span><span class="search-pair-arrow" aria-hidden="true">→</span><span class="search-pair-r">${highlightText(m.slice(1).join(" → "), q)}</span></div>`
        : `<div class="search-pair-row"><span class="search-pair-r">${highlightText(row, q)}</span></div>`;
    }).join("")}</div>`;
  }
  if (t === "7") {
    return `<div class="search-struct-list">${ansList.map((step, i) => `
      <div class="search-step-row"><span class="search-step-num">${i + 1}</span><span>${highlightText(step, q)}</span></div>
    `).join("")}</div>`;
  }
  if (t === "2" && ansList.length > 1) {
    return `<div class="row-gap" style="gap:6px;flex-wrap:wrap;">${ansList.map((a, i) => `
      <span class="search-blank-chip"><b>第 ${i + 1} 空</b>${highlightText(a, q)}</span>
    `).join("")}</div>`;
  }
  if (t === "4" || t === "6" || t === "9") {
    const clean = t === "9" ? ansList.filter((a) => !isLabJsonStr(a)) : ansList;
    if (!clean.length) return '<span class="muted-text">交互式画布题，点击「去刷此题」可进行实操演练</span>';
    return `<div class="md-content">${renderRichMarkdown(clean.join("\n\n"))}</div>`;
  }
  return `<div class="search-ans-inline">${highlightText(ansList.join(" / "), q)}</div>`;
};

const isQuestionFavorited = (bankId, qid) => Boolean(getBankPracticeState(bankId)?.favoriteIds?.includes(qid));

export const renderSearchItemHtml = (item, q, idx, { isAdmin, isLoggedIn, autoOpen, hideBankTag }) => {
  const ansList = (item.answers || []).map((a) => String(a).trim()).filter(Boolean);
  const ansSet = expandAnsTokens(ansList);
  const ansText = (String(item.type) === "9" ? ansList.filter((a) => !isLabJsonStr(a)) : ansList).join(" / ");
  const previewText = toAnswerPreviewText(ansList, item.type);
  const fav = isLoggedIn && isQuestionFavorited(item.bankId, item.id);
  const t = String(item.type);
  const optsHtml = t === "9"
    ? `<div class="search-opt"><span>交互实验：${escapeHtml(describeLabSpec(item))}</span></div>`
    : (t === "3" ? "" : (item.options || []).map((opt, oi) => {
      const cleanOpt = stripOptPrefix(opt, oi);
      const isCorrect = ansSet.has(String(opt).trim()) || ansSet.has(cleanOpt) || ansSet.has(LETTERS[oi]);
      return `<div class="search-opt ${isCorrect ? "is-correct" : ""}"><span>${LETTERS[oi] || oi + 1}. ${highlightText(cleanOpt, q)}</span>${isCorrect ? `<span>${iconSvg("check", 14)}</span>` : ""}</div>`;
    }).join(""));
  const inlineAns = ansList.length > 0 && !["4", "6", "7", "8", "9"].includes(t) && !(t === "2" && ansList.length > 1);

  const rawTitle = String(item.title || "");
  const hasRichTitle = /!\[[^\]]*\]\(\/uploads\/[a-zA-Z0-9._-]+\)|\n|\|.*\|.*\|`|```/.test(rawTitle) || /\|[^|]+\|[^|]+\|/.test(rawTitle) || /`[^`]+`/.test(rawTitle);
  const summaryTitle = toSummaryPlainText(rawTitle);
  const fullTypeLabel = TYPE_LABELS[item.type] || "其他";
  const typeShort = fullTypeLabel.replace("选择题", "").replace("交互实验题", "实验题");
  const metaParts = [
    !hideBankTag && item.bankName ? `<button type="button" class="search-meta-link js-filter-bank" data-bank-id="${escapeHtml(item.bankId || "")}" title="仅看「${escapeHtml(item.bankName)}」">${escapeHtml(item.bankName)}</button>` : "",
    item.chapter ? `<span>${escapeHtml(item.chapter)}</span>` : ""
  ].filter(Boolean);
  return `
    <details class="search-item" ${autoOpen ? "open" : ""}>
      <summary class="search-summary">
        <div class="search-sum-main">
          <span class="type-pill search-type-col" data-qtype="${escapeHtml(item.type)}" title="${escapeHtml(TYPE_LABELS[item.type] || typeShort)}">${typeShort}</span>
          <div class="search-title-col">
            <span class="search-q-title" title="${escapeHtml(summaryTitle)}">${highlightText(summaryTitle, q)}</span>
            ${metaParts.length ? `<div class="search-meta-sub">${metaParts.join('<span class="search-meta-dot" aria-hidden="true">·</span>')}</div>` : ""}
          </div>
        </div>
        <div class="search-sum-right">
          ${previewText ? `<span class="search-ans-preview" title="${escapeHtml(ansText)}">${escapeHtml(previewText)}</span>` : ""}
          ${renderIconBtnHtml({ icon: "copy", iconSize: 13, className: "js-copy-ans", title: "复制答案", attrs: { "data-idx": idx } })}
          <span class="search-chevron">${iconSvg("chevronRight", 14)}</span>
        </div>
      </summary>
      <div class="search-detail-body">
        ${hasRichTitle ? `<div class="md-content search-full-title">${renderRichMarkdown(rawTitle)}</div>` : ""}
        ${(item.images || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${item.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" loading="lazy" decoding="async" style="max-width:220px;max-height:140px;">`).join("")}</div>` : ""}
        ${optsHtml ? `<div class="search-opts-wrap">${optsHtml}</div>` : ""}
        ${inlineAns
          ? `<div class="search-plain-row"><strong class="search-plain-lbl">参考答案：</strong><span>${highlightText(ansText, q)}</span></div>`
          : `<div class="search-plain-block"><strong class="search-plain-lbl">参考答案：</strong>${renderStructuredAnswerHtml(item, ansList, q)}</div>`}
        ${(item.answerImages || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${item.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" loading="lazy" decoding="async" style="max-width:260px;max-height:180px;">`).join("")}</div>` : ""}
        ${item.analysis ? `<div class="search-plain-ana"><span class="search-ana-lbl">解析：</span><div class="md-content">${renderRichMarkdown(item.analysis)}</div></div>` : ""}
        <div class="search-item-foot">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            ${isLoggedIn ? `<button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-search-practice" data-idx="${idx}">${iconSvg("play", 13)}<span>去刷此题</span></button>` : ""}
            ${isLoggedIn ? `<button type="button" class="qs-btn ${fav ? "qs-btn--soft" : "qs-btn--ghost"} qs-btn--sm js-search-fav" data-idx="${idx}">${iconSvg("star", 13)}<span>${fav ? "已收藏" : "加入收藏"}</span></button>` : ""}
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-copy-full" data-idx="${idx}">${iconSvg("copy", 13)}<span>复制整题</span></button>
            ${isLoggedIn ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-search-ai" data-idx="${idx}">${iconSvg("sparkles", 13)}<span>问 AI</span></button>` : ""}
          </div>
          ${isAdmin ? `<div class="row-gap" style="gap:6px;"><button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-search-edit" data-idx="${idx}">编辑试题</button><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-search-del" data-idx="${idx}">删除试题</button></div>` : ""}
        </div>
      </div>
    </details>
  `;
};

export const renderPagerHtml = (page, totalPages) => {
  if (totalPages <= 1) return "";
  const pages = [];
  const push = (p) => { if (p >= 1 && p <= totalPages && !pages.includes(p)) pages.push(p); };
  push(1); push(page - 1); push(page); push(page + 1); push(totalPages);
  pages.sort((a, b) => a - b);
  let btns = "";
  let prev = 0;
  for (const p of pages) {
    if (prev && p - prev > 1) btns += '<span class="muted-text" style="font-size:0.75rem;padding:0 2px;">…</span>';
    btns += `<button type="button" class="qs-btn ${p === page ? "qs-btn--primary" : "qs-btn--ghost"} qs-btn--sm js-sp-goto" data-page="${p}" style="min-width:28px;padding:0 7px;">${p}</button>`;
    prev = p;
  }
  return `
    <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="sp-prev" ${page <= 1 ? "disabled" : ""}>上一页</button>
    ${btns}
    <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="sp-next" ${page >= totalPages ? "disabled" : ""}>下一页</button>
  `;
};
