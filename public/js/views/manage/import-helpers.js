import { buildBankOptionsHtml, escapeHtml, LETTERS, TYPE_LABELS } from "../../api.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { renderCheckboxHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { renderStructuredAnswerHtml, toAnswerPreviewText, toSummaryPlainText } from "./search-helpers.js";
import { renderImportPaperCardHtml } from "./import-paper-card.js";

export const CLEAN_EXTRA_ITEMS = [
  { value: "mergeTrailingAnswers", label: "文末答案回填" },
  { value: "expandCompactAnswers", label: "1-5 ABCDE 转换" },
  { value: "splitInlineOptions", label: "横排选项转竖排" },
  { value: "fullToHalf", label: "全角转半角" },
  { value: "replaceBlankUnderscore", label: "下划线转括号" },
  { value: "removeEmptyLines", label: "删除空白行" }
];

const DRY_TAG_META = {
  create: { cls: "qs-tag--ok", label: "新增" },
  update: { cls: "qs-tag--warn", label: "覆盖" },
  skip: { cls: "", label: "跳过" },
  invalid: { cls: "qs-tag--bad", label: "异常" }
};

export const buildImportSubbarActionsHtml = (banks, targetBank, isAdmin) => `
  <select id="imp-bank" class="manage-select-bank" aria-label="选择目标题库">
    ${buildBankOptionsHtml(banks, targetBank.id, { prefix: "导入到：" })}
  </select>
  ${isAdmin ? '<button id="imp-dryrun" type="button" class="qs-btn qs-btn--secondary qs-btn--sm" disabled>查重预检</button>' : ""}
  <button id="imp-submit" type="button" class="qs-btn qs-btn--primary qs-btn--sm" ${isAdmin ? "disabled" : ""}>${isAdmin ? "确认导入 (0)" : "登录后导入"}</button>
`;

export const buildImportShellHtml = (banks, targetBank, isAdmin, useSubbarSlot = true) => {
  const tplMenuHtml = renderActionMenuHtml({
    menuId: "imp-tpl",
    label: "下载模板",
    icon: "book",
    variant: "ghost",
    size: "sm",
    align: "left",
    items: [
      { value: "docx", label: "Word 导入模板 (.docx)", icon: "note" },
      { value: "xlsx", label: "Excel 导入模板 (.xlsx)", icon: "book" },
      { value: "csv", label: "CSV 导入模板 (.csv)", icon: "layers" },
      { value: "json", label: "JSON 导入模板 (.json)", icon: "copy" },
      { value: "txt", label: "纯文本 / Markdown 模板 (.txt)", icon: "note" }
    ]
  });
  const cleanMenuHtml = renderActionMenuHtml({
    menuId: "imp-clean",
    label: "更多清洗",
    icon: "settings",
    variant: "ghost",
    size: "sm",
    align: "left",
    items: CLEAN_EXTRA_ITEMS
  });
  const inlineSubbarHtml = useSubbarSlot ? "" : `<div class="row-gap" style="gap:6px;flex:none;">${buildImportSubbarActionsHtml(banks, targetBank, isAdmin)}</div>`;
  const headHtml = `
    <div class="import-toolbar-row">
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <label class="qs-btn qs-btn--secondary qs-btn--sm" style="cursor:pointer;">
          ${iconSvg("layers", 14)}<span>导入 Word / PDF / Excel / JSON / TXT</span>
          <input id="imp-doc-file" type="file" accept=".docx,.pdf,.xlsx,.xls,.csv,.json,.txt,.md" hidden>
        </label>
        ${tplMenuHtml}
        <span class="manage-batch-sep" aria-hidden="true"></span>
        <button id="imp-ai-parse" type="button" class="qs-btn qs-btn--soft qs-btn--sm">${iconSvg("sparkles", 14)}<span>AI 智能识别</span></button>
        <button id="imp-ai-gen" type="button" class="qs-btn qs-btn--soft qs-btn--sm">${iconSvg("sparkles", 14)}<span>AI 一键出题</span></button>
      </div>
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        <input id="imp-chapter" type="text" class="import-chapter-input" placeholder="默认章节（可选）">
        ${renderCheckboxHtml({
          id: "imp-skip",
          label: "跳过已有",
          checked: true,
          size: "sm",
          className: "manage-foot-chk",
          inputClass: "manage-chk",
          title: "勾选后遇到同题型同题干将跳过，不覆盖原题"
        })}
        ${inlineSubbarHtml}
      </div>
    </div>
  `;
  const bodyHtml = `
    <div id="imp-drop-zone" class="split-workbench import-workbench">
      <section class="split-col import-col import-col-card">
        <div class="import-col-head">
          <div class="row-gap" style="gap:4px;">
            <span class="import-col-title">源文本 / 文档</span>
            <span class="manage-batch-sep" aria-hidden="true"></span>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-tool="autoFormat">一键整理格式</button>
            ${cleanMenuHtml}
          </div>
          <div class="row-gap" style="gap:4px;">
            <button type="button" id="imp-guide" class="qs-btn qs-btn--ghost qs-btn--sm">格式说明</button>
            <button type="button" id="imp-sample" class="qs-btn qs-btn--ghost qs-btn--sm">填入示例</button>
            <button type="button" id="imp-clear" class="qs-btn qs-btn--ghost qs-btn--sm">清空</button>
          </div>
        </div>
        <div id="imp-source-bar" class="import-source-bar" hidden></div>
        <div class="import-editor-wrap">
          <textarea id="imp-textarea" class="workbench-textarea import-textarea" placeholder="在此粘贴任意格式试题文本，或直接将 Word (.docx) / PDF / Excel / JSON / TXT / MD 文件拖放到此处..."></textarea>
        </div>
      </section>
      <section class="split-col import-col import-col-card">
        <div id="imp-right-head" class="import-col-head"></div>
        <div id="imp-result-bar" class="import-result-bar" hidden></div>
        <div id="imp-preview" class="preview-scroll import-preview-scroll"></div>
      </section>
      <div class="import-drop-mask" aria-hidden="true">
        ${iconSvg("layers", 26)}
        <strong>松手立即解析文件</strong>
        <span>支持 .docx（自动提图）、.pdf、.xlsx、.xls、.csv、.json、.txt、.md</span>
      </div>
    </div>
  `;
  return `
    ${renderPaneHtml({ className: "import-main-pane", headHtml, bodyClass: "import-pane-body", bodyHtml })}
    <div id="imp-guide-modal" class="modal-backdrop" hidden></div>
  `;
};

export const buildImportSummaryHtml = ({ questions, errors }, dryReport, filterMode, viewMode, expandedAll) => {
  const pill = (mode, label, cls = "") => `<button type="button" class="import-filter-pill ${filterMode === mode ? "is-active" : ""} ${cls}" data-imp-filter="${mode}">${label}</button>`;
  const drySum = dryReport?.summary;
  const pills = [
    pill("all", `识别 ${questions.length} 题`),
    errors.length ? pill("errors", `错误 ${errors.length}`, "is-bad") : ""
  ];
  if (drySum) {
    if (drySum.create) pills.push(pill("create", `新增 ${drySum.create}`, "is-ok"));
    if (drySum.update) pills.push(pill("update", `覆盖 ${drySum.update}`, "is-warn"));
    if (drySum.skip) pills.push(pill("skip", `跳过 ${drySum.skip}`));
    if (drySum.invalid) pills.push(pill("invalid", `异常 ${drySum.invalid}`, "is-bad"));
  }
  const viewSwitchHtml = questions.length ? `
    <div class="qs-seg import-view-seg" role="tablist" aria-label="预览视图模式">
      <button type="button" class="qs-seg-btn ${viewMode === "paper" ? "is-active" : ""}" data-imp-view="paper" title="所见即所得试卷卡片，支持直接点击改答案">直览</button>
      <button type="button" class="qs-seg-btn ${viewMode === "compact" ? "is-active" : ""}" data-imp-view="compact" title="紧凑折叠列表，适合百题快速扫查">紧凑</button>
    </div>
  ` : "";
  const expandHtml = questions.length && viewMode === "compact"
    ? `<button type="button" id="imp-toggle-expand" class="qs-btn qs-btn--ghost qs-btn--sm manage-expand-btn">${expandedAll ? "全部收起" : "全部展开"}</button>`
    : "";
  return `
    <div class="row-gap" style="gap:5px;flex-wrap:wrap;min-width:0;">
      <span class="import-col-title">实时校验预览</span>
      <span class="manage-batch-sep" aria-hidden="true"></span>
      ${pills.filter(Boolean).join("")}
    </div>
    <div class="row-gap" style="gap:6px;flex:none;">
      ${viewSwitchHtml}
      ${expandHtml}
    </div>
  `;
};

const renderImportDetailBodyHtml = (q) => {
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
      return `<div class="search-opt ${ok ? "is-correct" : ""}"><span>${LETTERS[oi] || oi + 1}. ${escapeHtml(opt)}</span>${ok ? `<span>${iconSvg("check", 14)}</span>` : ""}</div>`;
    }).join(""));
  const inlineAns = ansList.length > 0 && !["4", "6", "7", "8", "9"].includes(t) && !(t === "2" && ansList.length > 1);
  return `
    <div class="search-detail-body import-detail-body">
      ${hasRichTitle ? `<div class="md-content search-full-title">${renderRichMarkdown(rawTitle)}</div>` : ""}
      ${(q.images || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${q.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="题干配图" style="max-width:200px;max-height:130px;">`).join("")}</div>` : ""}
      ${optsHtml ? `<div class="search-opts-wrap">${optsHtml}</div>` : ""}
      ${inlineAns
        ? `<div class="search-plain-row"><strong class="search-plain-lbl">参考答案：</strong><span>${escapeHtml(ansText)}</span></div>`
        : `<div class="search-plain-block"><strong class="search-plain-lbl">参考答案：</strong>${renderStructuredAnswerHtml(q, ansList, "")}</div>`}
      ${(q.answerImages || []).length ? `<div class="row-gap" style="flex-wrap:wrap;">${q.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" style="max-width:220px;max-height:150px;border-color:var(--ok);">`).join("")}</div>` : ""}
      ${q.analysis ? `<div class="search-plain-ana"><span class="search-ana-lbl">解析：</span><div class="md-content">${renderRichMarkdown(q.analysis)}</div></div>` : ""}
    </div>
  `;
};

export const buildImportPreviewHtml = ({ questions, errors }, dryMap, { filterMode = "all", viewMode = "paper", previewLimit = 80, expandedAll = false, canJumpSource = false } = {}) => {
  if (!questions.length && !errors.length) {
    return `<div class="import-empty-center">${renderEmptyStateHtml({
      icon: "note",
      title: "等待粘贴文本或拖入文档",
      desc: "在左侧粘贴任意格式试题，或直接将 Word / PDF / Excel / JSON / TXT / MD 文件拖入工作区，此处实时校验全题型并支持直接点击修改答案。"
    })}</div>`;
  }
  const showErrors = filterMode === "all" || filterMode === "errors";
  const errorHtml = showErrors && errors.length ? `<div class="import-err-stack">${errors.map((err) => `
    <div class="import-err-card ${canJumpSource && err.lineStart ? "is-jumpable js-imp-jump-line" : ""}" ${err.lineStart ? `data-line-start="${err.lineStart}" data-line-end="${err.lineEnd || err.lineStart}" title="点击定位左侧对应行"` : ""}>
      <div class="row-gap" style="justify-content:space-between;gap:8px;">
        <strong style="color:var(--bad);font-size:0.8125rem;">第 ${err.index} 块格式异常：${escapeHtml(err.message)}</strong>
        ${canJumpSource && err.lineStart ? `<span class="import-err-jump">第 ${err.lineStart} 行 · 定位原文</span>` : ""}
      </div>
      <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">${escapeHtml(err.title)}</div>
    </div>
  `).join("")}</div>` : "";
  if (filterMode === "errors") return errorHtml || '<div class="muted-text" style="text-align:center;padding:32px 12px;">当前没有解析错误</div>';

  const entries = questions.map((q, idx) => ({ q, idx, dry: dryMap?.get(idx) || null }))
    .filter(({ dry }) => filterMode === "all" || (dry && dry.status === filterMode));
  if (!entries.length) {
    return `${errorHtml}<div class="muted-text" style="text-align:center;padding:32px 12px;font-size:0.8438rem;">当前筛选分类下没有试题</div>`;
  }

  const shown = entries.slice(0, previewLimit);
  const moreHtml = entries.length > previewLimit
    ? `<div style="text-align:center;padding:10px;"><button type="button" id="imp-show-more" class="qs-btn qs-btn--ghost qs-btn--sm">展开更多预览（剩余 ${entries.length - previewLimit} 题）</button></div>`
    : "";

  if (viewMode === "paper") {
    const cardsHtml = shown.map((entry) => renderImportPaperCardHtml(entry, canJumpSource)).join("");
    return `${errorHtml}<div class="import-paper-list">${cardsHtml}</div>${moreHtml}`;
  }
  const rowsHtml = shown.map(({ q, idx, dry }) => {
    const fullType = TYPE_LABELS[q.type] || "其他";
    const typeShort = fullType.replace("选择题", "").replace("交互实验题", "实验题");
    const summaryTitle = toSummaryPlainText(q.title);
    const ansList = (q.answers || []).map((a) => String(a).trim()).filter(Boolean);
    const previewAns = toAnswerPreviewText(ansList);
    const dryMeta = dry ? DRY_TAG_META[dry.status] : null;
    const metaParts = [
      `#${idx + 1}`,
      q.chapter ? escapeHtml(q.chapter) : "",
      q.images?.length ? `图 ${q.images.length}` : "",
      q.answerImages?.length ? `答图 ${q.answerImages.length}` : "",
      dry?.reason && dry.status !== "create" ? escapeHtml(dry.reason) : ""
    ].filter(Boolean);
    return `
      <details class="search-item import-item" ${expandedAll ? "open" : ""}>
        <summary class="search-summary import-summary">
          <div class="search-sum-main">
            <span class="type-pill search-type-col" data-qtype="${escapeHtml(q.type)}" title="${escapeHtml(fullType)}">${escapeHtml(typeShort)}</span>
            <div class="search-title-col">
              <span class="search-q-title" title="${escapeHtml(summaryTitle)}">${escapeHtml(summaryTitle)}</span>
              <div class="search-meta-sub">${metaParts.join('<span class="search-meta-dot" aria-hidden="true">·</span>')}</div>
            </div>
          </div>
          <div class="search-sum-right">
            ${dryMeta ? `<span class="qs-tag ${dryMeta.cls}">${dryMeta.label}</span>` : ""}
            ${previewAns ? `<span class="search-ans-preview import-ans-preview" title="${escapeHtml(ansList.join(" / "))}">${escapeHtml(previewAns)}</span>` : ""}
            <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-imp-drop" data-idx="${idx}" title="从本次导入剔除">剔除</button>
            <span class="search-chevron">${iconSvg("chevronRight", 14)}</span>
          </div>
        </summary>
        ${renderImportDetailBodyHtml(q)}
      </details>
    `;
  }).join("");

  return `${errorHtml}<div class="search-list import-list">${rowsHtml}</div>${moreHtml}`;
};
