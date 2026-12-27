import { buildBankOptionsHtml, escapeHtml, LETTERS, TYPE_LABELS } from "../../api.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { renderCheckboxHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { renderActionMenuHtml } from "../../ui/menu.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { formatQuestionShortCode, highlightText, renderStructuredAnswerHtml, toAnswerPreviewText, toSummaryPlainText } from "./search-helpers.js";

export const normalizeQuestionKey = (t) => String(t || "").replace(/[\s\p{P}]/gu, "").toLowerCase();

export const computeManageMetrics = (questions) => {
  const dupMap = new Map();
  const byId = new Map();
  const normById = new Map();
  const keys = [];
  let noAnalysisCount = 0;
  for (const q of questions) {
    byId.set(q.id, q);
    const norm = normalizeQuestionKey(q.title);
    normById.set(q.id, norm);
    const k = `${q.type}\0${norm}`;
    keys.push(k);
    dupMap.set(k, (dupMap.get(k) || 0) + 1);
    if (!String(q.analysis || "").trim()) noAnalysisCount += 1;
  }
  let dupCount = 0;
  for (const k of keys) {
    if ((dupMap.get(k) || 0) >= 2) dupCount += 1;
  }
  return { dupMap, byId, normById, dupCount, noAnalysisCount, hayById: new Map() };
};

export const filterManageQuestions = (questions, state, dupMap, metrics = null) => {
  const tokens = String(state.keyword || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const normById = metrics?.normById;
  const hayById = metrics?.hayById;
  const filtered = [];
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    const seq = i + 1;
    if (state.type && String(q.type) !== state.type) continue;
    if (state.chapter && q.chapter !== state.chapter) continue;
    let normKey = "";
    if (state.dupOnly) {
      normKey = normById ? (normById.get(q.id) || "") : normalizeQuestionKey(q.title);
      if ((dupMap.get(`${q.type}\0${normKey}`) || 0) < 2) continue;
    }
    if (state.quality === "no_answer") {
      const hasLab = String(q.type) === "9" && q.labSpec && typeof q.labSpec === "object" && Object.keys(q.labSpec).length > 0;
      const hasAns = (q.answers || []).some((a) => String(a ?? "").trim().length > 0);
      if (hasLab || hasAns) continue;
    }
    if (state.quality === "broken_image" && !state.brokenImageIds?.has(q.id)) continue;
    if (state.quality === "no_analysis" && String(q.analysis || "").trim()) continue;
    if (state.quality === "no_chapter" && String(q.chapter || "").trim()) continue;
    if (state.quality === "has_image" && !(q.images?.length || q.answerImages?.length || String(q.title || "").includes("/uploads/") || String(q.analysis || "").includes("/uploads/"))) continue;
    if (state.quality.startsWith("diff_") && (q.difficulty || "中等") !== state.quality.slice(5)) continue;
    if (tokens.length) {
      let hay = hayById?.get(q.id);
      if (hay === undefined) {
        hay = `#${seq} ${formatQuestionShortCode(q.id)} ${q.id} ${q.title} ${(q.options || []).join(" ")} ${(q.answers || []).join(" ")} ${q.analysis || ""} ${q.chapter || ""}`.toLowerCase();
        hayById?.set(q.id, hay);
      }
      if (!tokens.every((tk) => hay.includes(tk))) continue;
    }
    filtered.push({ q, seq, normKey });
  }
  if (state.dupOnly) filtered.sort((a, b) => a.normKey.localeCompare(b.normKey));
  return filtered;
};

export const buildManageSubbarActionsHtml = (bank, banks, canEditBank, isSuperAdmin = canEditBank) => {
  const superItems = isSuperAdmin ? [
    { value: "quality-check", label: "题库质量一键体检", icon: "shield" },
    { value: "dedup", label: "一键智能去重", icon: "layers" },
    { value: "merge-bank", label: "合并多个题库", icon: "shuffle" },
    { value: "ai-fill", label: "AI 补全缺失解析", icon: "sparkles" },
    { type: "sep" }
  ] : [];
  const toolsMenuHtml = canEditBank ? renderActionMenuHtml({
    menuId: "manage-tools",
    label: "题库工具",
    title: "题库工具",
    icon: "settings",
    variant: "secondary",
    size: "sm",
    align: "right",
    items: [
      ...superItems,
      { value: "export-xlsx", label: "导出本题库 Excel", icon: "book" },
      { value: "export-json", label: "导出本题库 JSON", icon: "copy" },
      { type: "sep" },
      { value: "clear-bank", label: "清空当前题库全部试题", icon: "alert", danger: true }
    ]
  }) : "";
  return `
    <select id="m-bank-select" class="manage-select-bank" aria-label="切换管理题库">
      ${buildBankOptionsHtml(banks, bank.id, { showCount: true })}
    </select>
    ${toolsMenuHtml}
    <button id="btn-add-one" type="button" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>${canEditBank ? "单题录入" : "登录管理"}</span></button>
  `;
};

export const buildManageShellHtml = (bank, banks, canEditBank, useSubbarSlot = true, isSuperAdmin = canEditBank) => {
  const inlineActionsHtml = useSubbarSlot ? "" : buildManageSubbarActionsHtml(bank, banks, canEditBank, isSuperAdmin);
  const headHtml = `
    <div class="manage-toolbar-row">
      <div class="manage-filters-group">
        <select id="f-type" class="manage-select-sm" aria-label="按题型筛选"><option value="">全部题型</option>${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
        <select id="f-chapter" class="manage-select-sm" aria-label="按章节筛选"><option value="">全部章节</option></select>
        <select id="f-quality" class="manage-select-sm" aria-label="按质量筛选">
          <option value="">全部质量</option>
          <option value="no_answer">缺少答案</option>
          <option value="no_analysis">缺少解析</option>
          <option value="broken_image">失效图片（体检）</option>
          <option value="no_chapter">未分章节</option>
          <option value="has_image">包含配图</option>
          <option value="diff_简单">难度：简单</option>
          <option value="diff_中等">难度：中等</option>
          <option value="diff_困难">难度：困难</option>
        </select>
      </div>
      <div class="search-input-wrap manage-search-wrap">
        <span class="search-input-ico">${iconSvg("search", 15)}</span>
        <input id="f-kw" type="search" autocomplete="off" placeholder="搜题干、选项、答案或 #题号（空格多词）...">
        <kbd class="search-kbd-hint" title="按 / 快速聚焦，Esc 清空">/</kbd>
      </div>
      <div class="row-gap" style="gap:6px;flex:none;flex-wrap:wrap;">
        <button id="btn-dup-check" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>重复题</button>
        <button id="btn-noana-check" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>缺解析</button>
        <button id="btn-reset-filters" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>重置</button>
        ${inlineActionsHtml}
      </div>
    </div>
  `;
  const bodyHtml = `<div id="m-list" class="search-list manage-list"></div>`;
  const batchInlineHtml = canEditBank ? `
    <div id="m-batch-bar" class="manage-foot-batch" role="region" aria-label="批量操作" hidden>
      <span class="manage-batch-count">已选 <strong id="m-sel-cnt">0</strong> 题</span>
      <span class="manage-batch-sep" aria-hidden="true"></span>
      <div class="manage-batch-acts">
        <button id="btn-batch-chapter" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">改章节</button>
        <button id="btn-batch-type" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">改题型</button>
        <button id="btn-batch-diff" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">改难度</button>
        <button id="btn-batch-move" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">移动</button>
        <button id="btn-batch-copy" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">复制</button>
        <span class="manage-batch-sep" aria-hidden="true"></span>
        <button id="btn-batch-del" type="button" class="qs-btn qs-btn--danger qs-btn--sm">批量删除</button>
        <button id="btn-batch-clear" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">取消</button>
      </div>
    </div>
  ` : "";
  const footHtml = `
    <div class="manage-foot-left">
      ${canEditBank ? `${renderCheckboxHtml({ id: "chk-all", label: "全选本页", className: "manage-foot-chk", inputClass: "manage-chk" })}<button id="btn-sel-all-filtered" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">全选匹配</button>` : ""}
      <div class="manage-foot-pager">
        <span id="m-page-info" class="muted-text" style="font-size:0.7813rem;"></span>
        <label class="search-psize-wrap">
          <span class="muted-text" style="font-size:0.75rem;">每页</span>
          <select id="pg-size">${[30, 50, 100].map((n) => `<option value="${n}">${n} 条</option>`).join("")}</select>
        </label>
        <div class="row-gap" style="gap:4px;">
          <button type="button" id="pg-prev" class="qs-btn qs-btn--ghost qs-btn--sm">上一页</button>
          <button type="button" id="pg-next" class="qs-btn qs-btn--ghost qs-btn--sm">下一页</button>
        </div>
      </div>
    </div>
    <div class="manage-foot-center">${batchInlineHtml}</div>
    <div class="manage-foot-right">
      <button id="btn-toggle-expand" type="button" class="qs-btn qs-btn--ghost qs-btn--sm manage-expand-btn">全部展开</button>
    </div>
  `;
  return `
    ${renderPaneHtml({ className: "manage-main-pane", headHtml, bodyId: "m-pane-body", bodyClass: "manage-pane-body", bodyHtml, footId: "m-foot", footClass: "manage-foot", footHtml })}
    <div id="edit-modal" class="modal-backdrop" hidden></div>
  `;
};

export const renderManageDetailBodyHtml = (q, kw, isAdmin) => {
  const t = String(q.type);
  const ansList = (q.answers || []).map((a) => String(a).trim()).filter(Boolean);
  const ansSet = new Set(ansList);
  const ansText = ansList.join(" / ");
  const rawTitle = String(q.title || "");
  const hasRichTitle = /!\[[^\]]*\]\(\/uploads\/[a-zA-Z0-9._-]+\)|\n|\|[^|]+\|[^|]+\||```|`[^`]+`/.test(rawTitle);
  const optsHtml = t === "9"
    ? `<div class="search-opt"><span>交互实验：${escapeHtml(describeLabSpec(q))}</span></div>`
    : (t === "3" ? "" : (q.options || []).map((opt, oi) => {
      const ok = ansSet.has(String(opt).trim()) || ansSet.has(LETTERS[oi]);
      return `<div class="search-opt ${ok ? "is-correct" : ""}"><span>${LETTERS[oi] || oi + 1}. ${highlightText(opt, kw)}</span>${ok ? `<span>${iconSvg("check", 14)}</span>` : ""}</div>`;
    }).join(""));
  const inlineAns = ansList.length > 0 && !["4", "6", "7", "8", "9"].includes(t) && !(t === "2" && ansList.length > 1);
  return `
    <div class="search-detail-body manage-detail-body">
      ${hasRichTitle ? `<div class="md-content search-full-title">${renderRichMarkdown(rawTitle)}</div>` : ""}
      ${(q.images || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${q.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" loading="lazy" decoding="async" style="max-width:220px;max-height:140px;">`).join("")}</div>` : ""}
      ${optsHtml ? `<div class="search-opts-wrap">${optsHtml}</div>` : ""}
      ${inlineAns
        ? `<div class="search-plain-row"><strong class="search-plain-lbl">参考答案：</strong><span>${highlightText(ansText, kw)}</span></div>`
        : `<div class="search-plain-block"><strong class="search-plain-lbl">参考答案：</strong>${renderStructuredAnswerHtml(q, ansList, kw)}</div>`}
      ${(q.answerImages || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${q.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" loading="lazy" decoding="async" style="max-width:260px;max-height:180px;border-color:var(--ok);">`).join("")}</div>` : ""}
      ${q.analysis ? `<div class="search-plain-ana"><span class="search-ana-lbl">解析：</span><div class="md-content">${renderRichMarkdown(q.analysis)}</div></div>` : ""}
      ${isAdmin ? `
        <div class="search-item-foot">
          <span class="muted-text" style="font-size:0.75rem;">${escapeHtml(q.chapter || "未分章节")} · ${escapeHtml(q.difficulty || "中等")}</span>
          <div class="row-gap" style="gap:6px;">
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" data-act="edit">编辑试题</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-act="clone">克隆新题</button>
            <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm" data-act="del">删除试题</button>
          </div>
        </div>
      ` : ""}
    </div>
  `;
};

export const buildQuestionListHtml = (pageEntries, selectedIds, isAdmin, keyword, expandedAll, totalBankQuestions = 1) => {
  if (!pageEntries.length) {
    if (totalBankQuestions === 0) {
      return `
        <div class="empty-state" style="padding:48px 16px;">
          <div class="empty-state-icon">${iconSvg("note", 22)}</div>
          <strong style="font-size:0.9375rem;">当前题库还没有试题</strong>
          <p class="muted-text" style="margin:0;">你可以直接手工单题录入，或一键前往「批量导题」导入 Word / PDF / Excel / 文本。</p>
          ${isAdmin ? `
            <div class="row-gap" style="gap:8px;margin-top:6px;">
              <button type="button" id="m-empty-add" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>单题录入</span></button>
              <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" data-route="import">前往批量导题</button>
            </div>
          ` : ""}
        </div>
      `;
    }
    return `
      <div class="empty-state" style="padding:40px 16px;">
        <div class="empty-state-icon">${iconSvg("search", 20)}</div>
        <strong style="font-size:0.9rem;">当前筛选条件下无匹配试题</strong>
        <p class="muted-text" style="margin:0;">尝试放宽题型、章节、质量筛选或清空搜索关键词。</p>
        <button type="button" id="m-empty-reset" class="qs-btn qs-btn--secondary qs-btn--sm" style="margin-top:4px;">重置筛选条件</button>
      </div>
    `;
  }
  return pageEntries.map(({ q, seq }) => {
    const inlineMatches = String(q.title || "").match(/!\[[^\]]*\]\(\/uploads\/[a-zA-Z0-9._-]+\)/g) || [];
    const totalStemImgs = (q.images?.length || 0) + inlineMatches.length;
    const summaryTitle = toSummaryPlainText(q.title);
    const fullTypeLabel = TYPE_LABELS[q.type] || "其他";
    const typeShort = fullTypeLabel.replace("选择题", "").replace("交互实验题", "实验题");
    const ansList = (q.answers || []).map((a) => String(a).trim()).filter(Boolean);
    const previewText = toAnswerPreviewText(ansList);
    const qCode = formatQuestionShortCode(q.id);
    const metaParts = [
      `#${seq}`,
      qCode ? `<button type="button" class="search-meta-link js-copy-qcode" data-qcode="${escapeHtml(qCode)}" title="点击复制专属题号">${escapeHtml(qCode)}</button>` : "",
      q.chapter ? escapeHtml(q.chapter) : "未分章节",
      escapeHtml(q.difficulty || "中等"),
      totalStemImgs ? `图 ${totalStemImgs}` : "",
      q.answerImages?.length ? `答图 ${q.answerImages.length}` : "",
      !String(q.analysis || "").trim() ? '<span class="manage-meta-warn">缺解析</span>' : ""
    ].filter(Boolean);
    return `
      <details class="search-item manage-item" data-qid="${escapeHtml(q.id)}" ${expandedAll ? "open" : ""}>
        <summary class="search-summary">
          <div class="search-sum-main">
            ${isAdmin ? `<label class="manage-chk-hit" title="选中此题">${renderCheckboxHtml({ bare: true, inputClass: "row-chk manage-chk", checked: selectedIds.has(q.id), ariaLabel: "选中此题" })}</label>` : ""}
            <span class="type-pill search-type-col" data-qtype="${escapeHtml(q.type)}" title="${escapeHtml(fullTypeLabel)}">${escapeHtml(typeShort)}</span>
            <div class="search-title-col">
              <span class="search-q-title" title="${escapeHtml(summaryTitle)}">${highlightText(summaryTitle, keyword)}</span>
              <div class="search-meta-sub">${metaParts.join('<span class="search-meta-dot" aria-hidden="true">·</span>')}</div>
            </div>
          </div>
          <div class="search-sum-right">
            ${previewText ? `<span class="search-ans-preview" title="${escapeHtml(ansList.join(" / "))}">${escapeHtml(previewText)}</span>` : ""}
            ${isAdmin ? `
              <div class="manage-row-acts">
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-act="edit">编辑</button>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-act="clone">克隆</button>
                <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm" data-act="del">删除</button>
              </div>
            ` : ""}
            <span class="search-chevron">${iconSvg("chevronRight", 14)}</span>
          </div>
        </summary>
        ${expandedAll ? renderManageDetailBodyHtml(q, keyword, isAdmin) : '<div class="js-manage-detail-slot"></div>'}
      </details>
    `;
  }).join("");
};
