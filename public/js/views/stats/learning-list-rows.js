import { escapeHtml, LETTERS, TYPE_LABELS } from "../../api.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { renderCheckboxHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { highlightText, renderStructuredAnswerHtml, toSummaryPlainText } from "../manage/search-helpers.js";
import { parseQuestionNotes } from "../practice/practice-note-items.js";
import { renderQuestionTagChipsHtml } from "../practice/practice-tags.js";

export const itemKey = (it) => `${it.bankId}::${it.questionId}`;
const shortTypeLabel = (type) => (TYPE_LABELS[type] || "其他").replace("选择题", "").replace("交互实验题", "实验题");

export const renderExpandedBodyHtml = (item, tab, keyword) => {
  const key = itemKey(item);
  const mode = tab === "review" ? "review" : (tab === "favorite" ? "favorite" : (tab === "wrong" ? "wrong" : (tab === "tags" ? "tag" : "order")));
  const goLabel = tab === "review" ? "去复习" : (tab === "wrong" ? "去刷此题" : (tab === "favorite" ? "去刷收藏" : (tab === "tags" ? "按标签刷" : "跳转原题")));
  if (item.locked) {
    return `
      <div class="search-detail-body">
        <div class="muted-text" style="font-size:0.8125rem;">该题库为加密题库，前往刷题并验证访问口令后可查看完整选项、答案与解析。</div>
        <div class="search-item-foot">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-learn-go" data-bank="${escapeHtml(item.bankId)}" data-mode="${mode}" data-qid="${escapeHtml(item.questionId)}">${iconSvg("play", 13)}<span>解锁并刷题</span></button>
        </div>
      </div>
    `;
  }
  const t = String(item.type);
  const rawTitle = String(item.title || "");
  const hasRichTitle = /!\[[^\]]*\]\(\/uploads\/[a-zA-Z0-9._-]+\)|\n|\|[^|]+\|[^|]+\||`[^`]+`|```/.test(rawTitle);
  const ansList = (item.answers || []).map((a) => String(a).trim()).filter(Boolean);
  const ansSet = new Set(ansList);
  for (const a of ansList) { const u = a.toUpperCase(); if (/^[A-I]{2,}$/.test(u)) for (const c of u) ansSet.add(c); else if (/^[A-I]$/.test(u)) ansSet.add(u); }
  const matchedLetters = [];
  const optsHtml = t === "9"
    ? `<div class="search-opt"><span>交互实验：${escapeHtml(describeLabSpec(item))}</span></div>`
    : (t === "3" ? "" : (item.options || []).map((opt, oi) => {
      const letter = LETTERS[oi] || String(oi + 1);
      const cleanOpt = String(opt ?? "").trim().replace(new RegExp(`^${letter}\\s*[.、．:：)）]\\s*`, "i"), "");
      const ok = ansSet.has(String(opt).trim()) || ansSet.has(cleanOpt) || ansSet.has(letter);
      if (ok) matchedLetters.push(letter);
      return `<div class="search-opt ${ok ? "is-correct" : ""}"><span>${letter}. ${highlightText(cleanOpt, keyword)}</span>${ok ? `<span>${iconSvg("check", 14)}</span>` : ""}</div>`;
    }).join(""));
  const inlineAns = ansList.length > 0 && !["4", "6", "7", "8", "9"].includes(t) && !(t === "2" && ansList.length > 1);
  const compactChoiceAns = inlineAns && ["0", "1", "5"].includes(t) && matchedLetters.length > 0 ? matchedLetters.join("、") : "";
  const rawAna = String(item.analysis || "").trim();
  const isInlineAna = Boolean(rawAna && rawAna.length <= 120 && !/[\r\n]|```|^#{1,6}\s|\|.*\|/m.test(rawAna));
  return `
    <div class="search-detail-body">
      ${hasRichTitle ? `<div class="md-content search-full-title">${renderRichMarkdown(rawTitle)}</div>` : ""}
      ${(item.images || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${item.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" loading="lazy" decoding="async" style="max-width:220px;max-height:140px;">`).join("")}</div>` : ""}
      ${optsHtml ? `<div class="search-opts-wrap">${optsHtml}</div>` : ""}
      ${inlineAns
        ? `<div class="search-plain-row"><strong class="search-plain-lbl">参考答案：</strong><span>${compactChoiceAns ? escapeHtml(compactChoiceAns) : highlightText(ansList.join(" / "), keyword)}</span></div>`
        : `<div class="search-plain-block"><strong class="search-plain-lbl">参考答案：</strong>${renderStructuredAnswerHtml(item, ansList, keyword)}</div>`}
      ${(item.answerImages || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${item.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" loading="lazy" decoding="async" style="max-width:260px;max-height:180px;">`).join("")}</div>` : ""}
      ${rawAna ? `<div class="search-plain-ana${isInlineAna ? " is-inline" : ""}"><span class="search-ana-lbl">解析：</span>${isInlineAna ? (keyword.trim() ? `<span>${highlightText(rawAna, keyword)}</span>` : `<div class="md-content learn-inline-md">${renderRichMarkdown(rawAna)}</div>`) : `<div class="md-content">${renderRichMarkdown(rawAna)}</div>`}</div>` : ""}
      <div class="search-item-foot">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-learn-go" data-bank="${escapeHtml(item.bankId)}" data-mode="${mode}" data-qid="${escapeHtml(item.questionId)}">${iconSvg("play", 13)}<span>${goLabel}</span></button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-copy" data-key="${escapeHtml(key)}">${iconSvg("copy", 13)}<span>复制整题</span></button>
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-learn-ai" data-key="${escapeHtml(key)}">${iconSvg("sparkles", 13)}<span>问 AI</span></button>
        </div>
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-tags" data-key="${escapeHtml(key)}">改标签</button>
          ${tab === "review" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-mark-mastered" data-key="${escapeHtml(key)}">标记已掌握</button>` : ""}
          ${tab === "wrong" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-wrong" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">移出错题本</button>` : ""}
          ${tab === "favorite" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-fav" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">取消收藏</button>` : ""}
          ${tab === "notes" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">编辑笔记</button><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-learn-del-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">删除笔记</button>` : ""}
        </div>
      </div>
    </div>
  `;
};

const renderNoteCardHtml = (item, editingKey, selectedKeys, keyword, autoOpen) => {
  const key = itemKey(item);
  const isEditing = editingKey === key;
  const checked = selectedKeys.has(key);
  const titleText = toSummaryPlainText(item.title);
  const metaParts = [escapeHtml(item.bankName), item.chapter ? escapeHtml(item.chapter) : ""].filter(Boolean);
  const noteEntries = parseQuestionNotes(item.note);

  return `
    <article class="learn-row-wrap note-card-wrap${checked ? " is-selected" : ""}" data-row-key="${escapeHtml(key)}">
      <header class="note-card-head">
        <div class="note-card-meta">
          <span class="note-card-chk">${renderCheckboxHtml({ bare: true, inputClass: "learn-row-chk js-learn-chk", checked, ariaLabel: "选中该笔记", attrs: { "data-key": key } })}</span>
          <span class="note-card-bank">${metaParts.join(' <span class="search-meta-dot" aria-hidden="true">·</span> ')}</span>
          ${renderQuestionTagChipsHtml(item.tags)}
        </div>
        <div class="note-card-ops">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--icon qs-btn--sm js-learn-copy-note" data-key="${escapeHtml(key)}" title="复制笔记内容" aria-label="复制笔记内容">${iconSvg("copy", 13)}</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">编辑</button>
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-learn-del-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">删除</button>
        </div>
      </header>
      <div class="note-card-body">
        ${isEditing ? `
          <div class="stack-form" style="gap:8px;">
            <textarea class="learning-note-editor" id="learn-note-ta" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}" placeholder="支持多条笔记（空行加 --- 分隔）...">${escapeHtml(item.note || "")}</textarea>
            <div class="row-gap" style="justify-content:space-between;gap:8px;">
              <span class="muted-text" style="font-size:0.74rem;">⌘/Ctrl + Enter 保存 · Esc 取消 · 多条可用空行 + --- 分隔</span>
              <div class="row-gap" style="gap:6px;">
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-cancel-note">取消</button>
                <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-learn-save-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}">保存笔记</button>
              </div>
            </div>
          </div>
        ` : `<div class="note-card-entries">${noteEntries.map((entry, ni) => `
          <div class="note-card-entry js-learn-dbl-edit-note" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}" title="双击编辑笔记">
            ${noteEntries.length > 1 ? `<span class="learn-note-idx">#${ni + 1}</span>` : ""}
            <div class="md-content note-card-md">${renderRichMarkdown(entry)}</div>
          </div>
        `).join("")}</div>`}
      </div>
      <details class="learn-row note-source-details" data-key="${escapeHtml(key)}" ${autoOpen ? "open" : ""}>
        <summary class="note-source-summary">
          <div class="note-source-left">
            <span class="type-pill search-type-col" data-qtype="${escapeHtml(item.type)}" title="${escapeHtml(TYPE_LABELS[item.type] || "其他")}">${shortTypeLabel(item.type)}</span>
            <span class="note-source-title" title="${escapeHtml(titleText)}">${highlightText(titleText, keyword)}</span>
          </div>
          <span class="note-source-toggle"><span>原题</span><span class="search-chevron">${iconSvg("chevronRight", 13)}</span></span>
        </summary>
        ${autoOpen ? renderExpandedBodyHtml(item, "notes", keyword) : '<div class="learn-detail-lazy"></div>'}
      </details>
    </article>
  `;
};

export const renderItemRowHtml = (item, tab, editingKey, selectedKeys, keyword, autoOpen) => {
  if (tab === "notes") return renderNoteCardHtml(item, editingKey, selectedKeys, keyword, autoOpen);
  const key = itemKey(item);
  const checked = selectedKeys.has(key);
  const titleText = toSummaryPlainText(item.title);
  const metaParts = [escapeHtml(item.bankName), item.chapter ? escapeHtml(item.chapter) : ""].filter(Boolean);
  const quickOp = tab === "review"
    ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-mark-mastered" data-key="${escapeHtml(key)}" title="标记为已掌握并移出今日待复习">已掌握</button>`
    : (tab === "wrong"
      ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-wrong" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}" title="移出错题本">移出</button>`
      : (tab === "favorite"
        ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-rm-fav" data-bank="${escapeHtml(item.bankId)}" data-qid="${escapeHtml(item.questionId)}" title="取消收藏">取消收藏</button>`
        : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-learn-edit-tags" data-key="${escapeHtml(key)}" title="编辑标签">改标签</button>`));
  const reviewTag = tab === "review"
    ? (item.srsStatus === "fuzzy" ? '<span class="qs-tag qs-tag--warn">模糊待巩固</span>' : '<span class="qs-tag">到期复习</span>')
    : "";

  return `
    <div class="learn-row-wrap ${checked ? "is-selected" : ""}" data-row-key="${escapeHtml(key)}">
      <details class="search-item learn-row" data-key="${escapeHtml(key)}" ${autoOpen ? "open" : ""}>
        <summary class="search-summary">
          <div class="search-sum-main">
            ${renderCheckboxHtml({ bare: true, inputClass: "learn-row-chk js-learn-chk", checked, ariaLabel: "选中该题", attrs: { "data-key": key } })}
            <span class="type-pill search-type-col" data-qtype="${escapeHtml(item.type)}" title="${escapeHtml(TYPE_LABELS[item.type] || "其他")}">${shortTypeLabel(item.type)}</span>
            <div class="search-title-col">
              <span class="search-q-title" title="${escapeHtml(titleText)}">${highlightText(titleText, keyword)}</span>
              <div class="search-meta-sub">
                <span>${metaParts.join(' <span class="search-meta-dot" aria-hidden="true">·</span> ')}</span>
                ${reviewTag}
                ${renderQuestionTagChipsHtml(item.tags)}
                ${tab === "wrong" && item.streak > 0 ? `<span class="qs-tag qs-tag--warn">已巩固 ${item.streak} 次</span>` : ""}
                ${item.locked ? '<span class="qs-tag">加密题库</span>' : ""}
              </div>
            </div>
          </div>
          <div class="search-sum-right">
            <span class="learn-quick-ops">${quickOp}</span>
            <span class="search-chevron">${iconSvg("chevronRight", 14)}</span>
          </div>
        </summary>
        ${autoOpen ? renderExpandedBodyHtml(item, tab, keyword) : '<div class="learn-detail-lazy"></div>'}
      </details>
    </div>
  `;
};
