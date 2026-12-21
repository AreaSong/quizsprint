import { escapeHtml, LETTERS, parseMatchPair, TYPE_LABELS } from "../../api.js";
import { renderDisclosureHtml, renderIconBtnHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";
import { renderInlineMarkdown, renderRichMarkdown } from "../../ui/markdown.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { buildPracticeModeGridHtml, buildPracticeSettingsFieldsHtml } from "./practice-toolbar.js";
import { renderQuestionTagChipsHtml } from "./practice-tags.js";
import {
  buildMatchQuestionHtml,
  buildOrderQuestionHtml,
  isMatchType,
  isOrderType,
  isSubjectiveType
} from "./practice-drag.js";

export const shuffleArray = (arr) => {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

export const computeChapterStats = (questions, records) => {
  const map = new Map();
  for (const q of questions) {
    const name = String(q.chapter || "").trim() || "未分章节";
    const cur = map.get(name) || { name, total: 0, done: 0 };
    cur.total += 1;
    if (records[q.id]) cur.done += 1;
    map.set(name, cur);
  }
  return [...map.values()];
};

export const normText = (v) => String(v || "").trim().toLowerCase()
  .replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  .replace(/\s+/g, " ");
export const isMultiChoice = (q) => q.type === "1" || q.type === "5";

const expandChoiceExpected = (q) => {
  const raw = (q?.answers || []).map(normText).filter(Boolean);
  if (!["0", "1", "3", "5"].includes(String(q?.type)) || !Array.isArray(q?.options) || !q.options.length) return raw;
  return raw.map((a) => {
    const idx = a.length === 1 ? LETTERS.indexOf(a.toUpperCase()) : -1;
    return idx >= 0 && q.options[idx] !== undefined ? normText(q.options[idx]) : a;
  });
};
const stripDupOptPrefix = (opt) => String(opt || "").replace(/^\s*[A-I][.、．:：]\s*/i, "");

export const isAnswerCorrect = (q, userSelected) => {
  const expected = expandChoiceExpected(q);
  const actual = (Array.isArray(userSelected) ? userSelected : [userSelected]).map(normText).filter(Boolean);
  if (!expected.length || !actual.length) return false;
  if (q.type === "2" || q.type === "7") return expected.length === actual.length && expected.every((ans, idx) => ans === actual[idx]);
  const expSet = new Set(expected);
  const uniq = [...new Set(actual)];
  return uniq.length === expSet.size && uniq.every((item) => expSet.has(item));
};

export const buildInteractionHtml = ({ q, opts, record, multiDraft, showAnswerNow, examSession, orderItems, matchState, essayDraft = "", reciteMode = false, reciteMask = false }) => {
  const reciteClean = Boolean(showAnswerNow && !examSession && reciteMode);
  const maskAns = Boolean(reciteClean && reciteMask);
  if (String(q.type) === "9") return '<div id="interactive-lab-slot" class="embedded-lab-slot"></div>';
  if (isOrderType(q)) return buildOrderQuestionHtml({ q, items: orderItems || [], record, showAnswerNow, maskAns, reciteClean });
  if (isMatchType(q)) return buildMatchQuestionHtml({ q, state: matchState, record, showAnswerNow, maskAns, reciteClean });
  const isChoice = ["0", "1", "3", "5"].includes(String(q.type));
  if (isChoice && opts.length) {
    const expectedSet = new Set(expandChoiceExpected(q));
    const activeSelected = reciteClean ? [] : (multiDraft.size ? [...multiDraft] : (record?.selected || []));
    const userSet = new Set(activeSelected.map(normText));
    return `
      <div class="options-list${maskAns ? " is-mask-hidden" : ""}">
        ${opts.map((opt, idx) => {
          const normOpt = normText(opt);
          let cls = "option-item";
          if (showAnswerNow) {
            if (expectedSet.has(normOpt)) cls += " correct";
            else if (userSet.has(normOpt)) cls += " wrong";
          } else if (userSet.has(normOpt)) {
            cls += " selected";
          }
          const displayOpt = stripDupOptPrefix(opt) || opt;
          return `<button type="button" class="${cls}" data-opt="${escapeHtml(opt)}"><span class="opt-key">${LETTERS[idx] || idx + 1}</span><span>${renderInlineMarkdown(displayOpt)}</span></button>`;
        }).join("")}
      </div>
      ${isMultiChoice(q) && !showAnswerNow ? `<div style="margin-top:14px;"><button type="button" id="btn-confirm-multi" class="qs-btn qs-btn--primary">确认${q.type === "5" ? "不定项" : "多选"}答案 (Enter)</button></div>` : ""}
    `;
  }
  const val = reciteClean ? "" : ((record?.selected || []).join(" | ") || (!showAnswerNow ? String(essayDraft || "") : ""));
  if (isSubjectiveType(q)) {
    if (showAnswerNow && !examSession && (!val || val === "（已查看参考答案）")) return "";
    const ph = q.type === "6"
      ? "先在心中过一遍实现步骤 / 伪代码 / 算法矩阵（也可以在这里默写关键词），再点下方翻看参考答案..."
      : "在此输入你的简答作答思路（提交后可对照参考答案自评）...";
    return `
      <div class="stack-form">
        <textarea id="essay-input" rows="5" placeholder="${ph}" ${examSession?.submitted ? "readonly" : ""}>${escapeHtml(val)}</textarea>
        ${!showAnswerNow ? `<div><button type="button" id="btn-confirm-essay" class="qs-btn qs-btn--primary">翻看参考答案 (Space)</button></div>` : ""}
      </div>
    `;
  }
  const recitePrefill = Boolean(showAnswerNow && !examSession && (reciteClean || !val));
  const fillVal = recitePrefill ? (q.answers || []).join(" | ") : val;
  const fillCls = recitePrefill ? `recite-fill-ans${maskAns ? " recite-blur-mask" : ""}` : "";
  const fillRo = (showAnswerNow && !examSession) || Boolean(examSession?.submitted);
  const blankCount = q.type === "2" ? (q.answers || []).length : 1;
  if (blankCount > 1) {
    const segVals = recitePrefill ? (q.answers || []) : (record?.selected || []);
    return `
      <div class="multi-blank-grid">
        ${Array.from({ length: blankCount }, (_, i) => `
          <div class="multi-blank-row">
            <label>第 ${i + 1} 空</label>
            <input class="js-fill-seg${fillCls ? ` ${fillCls}` : ""}" data-blank-idx="${i}" type="text" value="${escapeHtml(segVals[i] || "")}" placeholder="请输入第 ${i + 1} 空答案" style="flex:1;" ${fillRo ? "readonly" : ""}${maskAns ? ' title="点击或按 Space 揭晓答案"' : ""}>
          </div>
        `).join("")}
        ${!showAnswerNow ? `<div><button type="button" id="btn-confirm-fill" class="qs-btn qs-btn--primary">提交核对 (Enter)</button></div>` : ""}
      </div>
    `;
  }
  if (recitePrefill) {
    return `
      <div class="recite-fill-box${maskAns ? " recite-blur-mask" : ""}" title="${maskAns ? "点击或按 Space 揭晓答案" : ""}">
        <span class="recite-fill-prefix">答案：</span>
        <span class="recite-fill-val">${escapeHtml(fillVal)}</span>
      </div>
    `;
  }
  return `
    <div class="row-gap">
      <input id="fill-input" type="text" value="${escapeHtml(fillVal)}" placeholder="输入答案（回车提交）" style="flex:1;" ${fillRo ? 'readonly title="已提交核对，点击右上角「重做」可重新作答"' : ""}>
      ${!showAnswerNow ? `<button type="button" id="btn-confirm-fill" class="qs-btn qs-btn--primary">提交核对</button>` : ""}
    </div>
  `;
};

export const resolveChoiceAnswerLetters = (q, opts = []) => {
  if (!["0", "1", "5"].includes(String(q?.type)) || !Array.isArray(opts) || !opts.length) return [];
  const expectedSet = new Set(expandChoiceExpected(q));
  const letters = [];
  opts.forEach((opt, idx) => {
    if (expectedSet.has(normText(opt))) letters.push(LETTERS[idx] || String(idx + 1));
  });
  return letters;
};

const renderAnswerContentHtml = (q, opts = []) => {
  const ansList = q.answers || [];
  if (isOrderType(q)) {
    return `<div style="margin-top:8px;"><strong style="color:var(--ok);">正确顺序：</strong><ol style="margin:6px 0 0;padding-left:20px;">${ansList.map((a) => `<li>${escapeHtml(a)}</li>`).join("")}</ol></div>`;
  }
  if (isMatchType(q)) {
    return `<div style="margin-top:8px;"><strong style="color:var(--ok);">正确配对：</strong><div class="stack-form" style="gap:4px;margin-top:6px;">${ansList.map((a) => {
      const p = parseMatchPair(a);
      return `<div><strong>${escapeHtml(p.left)}</strong> <span class="muted-text">→</span> <span style="color:var(--ok);font-weight:600;">${escapeHtml(p.right)}</span></div>`;
    }).join("")}</div></div>`;
  }
  if (String(q.type) === "9") {
    const humanAns = ansList.filter((a) => !/^\s*\{[\s\S]*\}\s*$/m.test(String(a || "").trim()));
    return humanAns.length ? `<div class="md-content recite-ans-body">${renderRichMarkdown(humanAns.join("\n\n"))}</div>` : "";
  }
  if (isSubjectiveType(q)) return `<div class="md-content recite-ans-body">${renderRichMarkdown(ansList.join("\n\n"))}</div>`;
  const letters = resolveChoiceAnswerLetters(q, opts);
  const displayAns = letters.length ? letters.join("、") : ansList.join(" | ");
  return `<strong style="color:var(--ok);">答案：${escapeHtml(displayAns)}</strong>`;
};

const isCompactAnalysis = (text) => Boolean(
  text && text.length <= 90 && !/[\r\n]|```|^#{1,6}\s|^[-*+]\s|^\d+\.\s|\|.*\|/m.test(text)
);

const buildAnalysisHtml = (rawAnalysis) => {
  const text = String(rawAnalysis || "").trim();
  if (!text) return "";
  if (isCompactAnalysis(text)) {
    return `<div class="ans-analysis is-inline"><span class="ans-analysis-tag">解析</span><span class="ans-analysis-text">${renderInlineMarkdown(text)}</span></div>`;
  }
  return `<div class="ans-analysis"><span class="ans-analysis-tag">解析</span><div class="md-content ans-analysis-rich">${renderRichMarkdown(text)}</div></div>`;
};

export const buildAnswerPanelHtml = ({ q, opts = [], record, showAnswerNow, bankState, examSession, reciteMode = false, reciteMask = false, showAnalysis = true, bankCategory = "" }) => {
  if (!showAnswerNow) return "";
  const isSubj = isSubjectiveType(q);
  const isRichAns = isSubj || String(q.type) === "9";
  const isDragAns = isOrderType(q) || isMatchType(q);
  const isRichHeader = isRichAns || isDragAns;
  const isChoiceWithOpts = ["0", "1", "3", "5"].includes(String(q.type)) && Array.isArray(opts) && opts.length > 0;
  const isReciteClean = Boolean(reciteMode && !examSession);
  const inFuzzy = !examSession && (bankState?.fuzzyIds || []).includes(q.id);
  const isPassiveReveal = isSubj && Boolean(record && (record.selected || []).length === 1 && record.selected[0] === "（已查看参考答案）");
  const showResultBadge = Boolean(record && !isPassiveReveal && !isReciteClean);
  const analysisText = showAnalysis ? String(q.analysis || "").trim() : "";
  const ansImgsHtml = (q.answerImages || []).length ? `
    <div class="answer-img-wrap">
      <div class="muted-text" style="font-size:0.75rem;font-weight:600;margin-bottom:6px;">参考答案配图（流程图 / 运行结果）</div>
      <div class="row-gap">${q.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" loading="lazy" decoding="async" style="max-width:100%;max-height:300px;">`).join("")}</div>
    </div>
  ` : "";
  const hasExtraInfo = Boolean(analysisText) || Boolean(ansImgsHtml);
  // 填空/排序/配对在背题模式上方原控件已直接展示完整答案，下方仅按需展示解析或配图；选择题下方始终保留紧凑「答案：A、B、C」
  const isLabType = String(q.type) === "9";
  const hasLabHumanAns = isLabType && (q.answers || []).some((a) => !/^\s*\{[\s\S]*\}\s*$/.test(String(a || "").trim()));
  const omitReciteInlineAns = (isReciteClean && !isRichAns && !isChoiceWithOpts) || (isLabType && !hasLabHumanAns);
  const omitRepeatDragAns = isDragAns && (!record || record.correct === true);
  if (omitReciteInlineAns && !hasExtraInfo && !inFuzzy && !(isLabType && !isReciteClean && !examSession)) return "";
  if (omitRepeatDragAns && !hasExtraInfo && !showResultBadge && !inFuzzy) return "";
  const showSelfEval = !examSession && (isRichAns || Boolean(reciteMode));
  const selfEvalHtml = showSelfEval ? `
    <div class="flashcard-bar" role="group" aria-label="掌握程度自评">
      <span class="flashcard-lbl">自评</span>
      <button type="button" id="btn-eval-master" class="qs-btn qs-btn--sm eval-pill is-ok" title="标记秒会并斩题 (1)">✓ 秒会 <kbd>1</kbd></button>
      <button type="button" id="btn-eval-fuzzy" class="qs-btn qs-btn--sm eval-pill is-warn ${inFuzzy ? "is-active" : ""}" title="标记模糊，12h 后加入待复习 (2)">? 模糊 <kbd>2</kbd></button>
      <button type="button" id="btn-eval-bad" class="qs-btn qs-btn--sm eval-pill is-bad" title="加入错题本与待复习队列 (3)">✕ 不会 <kbd>3</kbd></button>
    </div>
  ` : "";
  const richLabel = isRichAns ? (bankCategory === "notes" ? "重点内容" : "参考答案") : "答案与解析";
  const maskCls = isReciteClean && reciteMask ? " recite-blur-mask" : "";
  const toneCls = showResultBadge ? (record.correct ? " is-ok" : " is-bad") : "";
  const isDirectBody = (isRichHeader || omitReciteInlineAns) && !showResultBadge && !inFuzzy;

  return `
    <div class="answer-box${isReciteClean ? " is-recite-clean" : ""}${isDirectBody ? " is-direct-body" : ""}${toneCls}" aria-label="${richLabel}">
      ${isDirectBody ? "" : `
        <div class="ans-head">
          <div class="ans-head-left">
            ${showResultBadge ? `<span class="badge ${record.correct ? "ok" : "bad"}">${record.correct ? "✓ 回答正确" : "✕ 回答错误"}</span>` : ""}
            ${!isRichHeader && !omitReciteInlineAns ? `<span class="ans-inline-val${maskCls}" title="${maskCls ? "点击或按 Space 显示答案" : ""}">${renderAnswerContentHtml(q, opts)}</span>` : (!omitReciteInlineAns ? `<strong class="ans-rich-label">${richLabel}</strong>` : "")}
            ${inFuzzy ? `<span class="badge warn">待复习</span>` : ""}
          </div>
        </div>
      `}
      <div class="ans-body${maskCls}" title="${maskCls ? "点击或按 Space 显示答案" : ""}">
        ${isRichHeader && !omitRepeatDragAns && !omitReciteInlineAns ? renderAnswerContentHtml(q, opts) : ""}
        ${ansImgsHtml}
        ${buildAnalysisHtml(analysisText)}
      </div>
      ${selfEvalHtml}
    </div>
  `;
};

const buildSheetStatsHtml = (list, activeRecords, inExamPending) => {
  if (inExamPending) {
    let ans = 0;
    for (let i = 0; i < list.length; i += 1) if (activeRecords[list[i].id]) ans += 1;
    return `<span class="is-ans">已答 ${ans}</span><span class="muted-text">未答 ${list.length - ans}</span>`;
  }
  let ok = 0; let bad = 0;
  for (let i = 0; i < list.length; i += 1) {
    const rec = activeRecords[list[i].id];
    if (rec?.correct === true) ok += 1;
    else if (rec?.correct === false) bad += 1;
  }
  const rate = ok + bad ? Math.round((ok / (ok + bad)) * 100) : 0;
  return `<span class="is-ok">对 ${ok}</span><span class="is-bad">错 ${bad}</span><span class="muted-text">正确率 ${rate}%</span>`;
};

export const buildSheetInnerHtml = ({ list, currentIndex, activeRecords, examSession, settings, mode, bankState, dueReviewCount = 0, includeSettings = false }) => {
  const inExamPending = Boolean(examSession && !examSession.submitted);
  const wrongLen = !examSession ? (bankState?.wrongIds || []).length : 0;
  const favLen = !examSession ? (bankState?.favoriteIds || []).length : 0;
  const masterLen = !examSession ? (bankState?.masteredIds || []).length : 0;

  return `
    <div class="sheet-wrap">
      <div class="sheet-summary">
        <div class="sheet-stats">${buildSheetStatsHtml(list, activeRecords, inExamPending)}</div>
        <div class="sheet-legend" aria-hidden="true">
          ${inExamPending ? '<span><i class="is-ans"></i>已答</span>' : '<span><i class="is-ok"></i>对</span><span><i class="is-bad"></i>错</span>'}
          <span><i class="is-cur"></i>当前</span>
        </div>
      </div>
      <div class="sheet-grid">
        ${list.map((item, idx) => {
          const rec = activeRecords[item.id];
          const cls = ["sheet-cell"];
          if (idx === currentIndex) cls.push("current");
          if (rec && (!examSession || examSession.submitted)) cls.push(rec.correct ? "ok" : "bad");
          else if (rec && examSession) cls.push("answered");
          return `<button type="button" class="${cls.join(" ")}" data-jump="${idx}">${idx + 1}</button>`;
        }).join("")}
      </div>
      ${mode === "wrong" && list.length ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-export-wrong" style="width:100%;justify-content:center;flex:none;">导出 / 打印错题本</button>` : ""}
      ${inExamPending ? "" : buildPracticeModeGridHtml({ mode, bankState, dueReviewCount })}
      <div class="sheet-foot-actions${mode === "exam" || examSession ? " is-hidden" : ""}"${mode === "exam" || examSession ? ' aria-hidden="true"' : ""}>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm p-danger-btn js-reset-progress">清空进度</button>
        ${wrongLen ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm p-danger-btn js-clear-wrong">清错题 (${wrongLen})</button>` : ""}
        ${favLen ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm p-danger-btn js-clear-fav">清收藏 (${favLen})</button>` : ""}
        ${masterLen ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm p-danger-btn js-clear-mastered">清斩题 (${masterLen})</button>` : ""}
      </div>
      ${includeSettings ? renderDisclosureHtml({
        className: "sheet-settings",
        summary: "练习偏好设置",
        bodyHtml: buildPracticeSettingsFieldsHtml({ settings, examSession, selectClass: "", selectStyle: "padding:3px 6px;font-size:0.75rem;" })
      }) : ""}
    </div>
  `;
};

/** 增量同步大题库答题卡状态（切题/单题作答仅原地更新目标格子与统计文本，避免千题级 DOM 反复全量遍历） */
export const patchPracticeSheetDom = (bodyEl, { list, currentIndex, activeRecords, examSession, bankState, qChanged = false, fullSync = false, changedIdx = -1 }) => {
  if (!bodyEl) return;
  bodyEl.querySelectorAll(".sheet-cell.current").forEach((c) => c.classList.remove("current"));
  const curCell = bodyEl.querySelector(`.sheet-cell[data-jump="${currentIndex}"]`);
  curCell?.classList.add("current");
  if (qChanged) curCell?.scrollIntoView({ block: "nearest" });
  if (!fullSync) return;

  const inExamPending = Boolean(examSession && !examSession.submitted);
  const syncCell = (cell, rec) => {
    if (!cell) return;
    cell.classList.toggle("ok", Boolean(rec && !inExamPending && rec.correct === true));
    cell.classList.toggle("bad", Boolean(rec && !inExamPending && rec.correct === false));
    cell.classList.toggle("answered", Boolean(rec && inExamPending));
  };
  if (changedIdx >= 0 && changedIdx < list.length) {
    syncCell(bodyEl.querySelector(`.sheet-cell[data-jump="${changedIdx}"]`), activeRecords[list[changedIdx].id]);
  } else {
    const cells = bodyEl.querySelectorAll(".sheet-grid .sheet-cell");
    for (let i = 0; i < list.length; i += 1) syncCell(cells[i], activeRecords[list[i].id]);
  }
  const statsEl = bodyEl.querySelector(".sheet-stats");
  if (statsEl) statsEl.innerHTML = buildSheetStatsHtml(list, activeRecords, inExamPending);
  if (!examSession && bankState) {
    const setTxt = (sel, lbl, n) => { const el = bodyEl.querySelector(sel); if (el) el.textContent = `${lbl} (${n})`; };
    setTxt(".js-clear-wrong", "清错题", (bankState.wrongIds || []).length);
    setTxt(".js-clear-fav", "清收藏", (bankState.favoriteIds || []).length);
    setTxt(".js-clear-mastered", "清斩题", (bankState.masteredIds || []).length);
  }
};

export const buildNoteHistoryItemsHtml = (list, notesMap = {}) => {
  const notedEntries = list
    .map((item, idx) => ({ item, idx, note: notesMap[item.id] }))
    .filter((entry) => entry.note && entry.note.trim());
  return {
    count: notedEntries.length,
    html: notedEntries.map((entry) => `
      <div class="row-gap" style="gap:4px;align-items:stretch;flex-wrap:nowrap;">
        <button type="button" class="note-history-item" style="flex:1;min-width:0;" data-jump="${entry.idx}">
          <div style="font-weight:600;color:var(--accent-fg);">第 ${entry.idx + 1} 题 · ${escapeHtml(entry.item.title.slice(0, 16))}</div>
          <div class="muted-text" style="margin-top:2px;">${escapeHtml(entry.note.slice(0, 36))}</div>
        </button>
        <button type="button" class="btn ghost-danger tiny js-del-note" data-del-note="${escapeHtml(entry.item.id)}" title="删除此笔记" aria-label="删除此笔记" style="padding:0 6px;flex:none;">×</button>
      </div>
    `).join("") || '<p class="muted-text" style="margin:4px 0;font-size:0.75rem;">暂无历史笔记</p>'
  };
};

export const buildNotesPanelHtml = (list, q, bankState, inputId = "aside-note-input") => {
  const notesMap = bankState.notes || {};
  const { count, html } = buildNoteHistoryItemsHtml(list, notesMap);

  return `
    <div class="notes-panel-body">
      <div class="row-gap" style="justify-content:space-between;flex:none;">
        <span class="row-gap" style="gap:6px;">${iconSvg("note", 14)}<strong>本题笔记</strong></span>
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="btn ghost tiny js-clear-cur-note" style="padding:1px 7px;" ${notesMap[q.id]?.trim() ? "" : "hidden"}>清空</button>
          <span class="muted-text js-note-status" style="font-size:0.75rem;">自动保存</span>
        </div>
      </div>
      <textarea id="${inputId}" class="note-textarea" placeholder="在此记录解题思路、记忆口诀或易错点（停笔自动保存）...">${escapeHtml(notesMap[q.id] || "")}</textarea>
      <div style="flex:none;font-size:0.8125rem;"><strong>本卷已记 (<span class="js-note-history-count">${count}</span>)</strong></div>
      <div class="note-history-list js-note-history-wrap">${html}</div>
    </div>
  `;
};

export const buildImmersiveBarHtml = (bankName, currentIndex, total, settings, isFs = false) => {
  const pct = total ? Math.round(((currentIndex + 1) / total) * 100) : 0;
  const prog = total ? `${currentIndex + 1} / ${total}` : "0 / 0";
  return `
  <div class="immersive-bar">
    <div class="imm-progress-track"><div id="imm-progress-fill" class="imm-progress-fill" style="width:${pct}%"></div></div>
    <div class="imm-bar-left"></div>
    <button type="button" id="btn-exit-immersive" class="imm-center-pill" title="点击或按 Esc 退出沉浸模式" aria-label="退出沉浸模式">
      <span class="imm-pill-exit">${iconSvg("chevronLeft", 14)}</span>
      <strong class="imm-pill-bank">${escapeHtml(bankName)}</strong>
      <span id="imm-prog-text" class="imm-pill-prog">${prog}</span>
      <kbd class="imm-pill-kbd">Esc</kbd>
    </button>
    <div class="imm-bar-right">
      ${renderIconBtnHtml({ id: "btn-imm-fullscreen", icon: isFs ? "minimize" : "maximize", variant: isFs ? "soft" : "ghost", className: "imm-tool-btn", title: isFs ? "退出全屏 (Esc)" : "浏览器全屏" })}
      ${settings.reciteMode ? renderIconBtnHtml({ id: "btn-imm-mask", icon: "sliders", variant: settings.reciteMask ? "soft" : "ghost", className: "imm-tool-btn", title: "背题遮罩自测（按 Space 翻卡）", ariaLabel: "背题遮罩" }) : ""}
      ${renderIconBtnHtml({ id: "btn-imm-recite", icon: "eye", iconSize: 15, variant: settings.reciteMode ? "soft" : "ghost", className: "imm-tool-btn", title: "开启或关闭背题模式 (R)", ariaLabel: "背题模式" })}
      <span class="qs-bar-sep desktop-only-btn" aria-hidden="true"></span>
      ${renderIconBtnHtml({ icon: "note", iconSize: 15, className: "imm-tool-btn js-open-notes-modal", title: "本题笔记", suffixHtml: '<i class="notes-tab-dot js-notes-tab-dot" hidden></i>' })}
      ${renderIconBtnHtml({ icon: "sparkles", iconSize: 15, className: "imm-tool-btn js-open-ai-modal", title: "AI 助教 (I)", ariaLabel: "AI 助教" })}
      ${renderIconBtnHtml({ icon: "grid", iconSize: 15, className: "imm-tool-btn js-open-sheet", title: "答题卡与设置" })}
      ${renderIconBtnHtml({ id: "btn-imm-theme", icon: "sliders", iconSize: 15, className: "imm-tool-btn", title: "外观与主题" })}
    </div>
  </div>
`;
};

export { buildPracticeEmptyHtml, buildPracticeModeBarHtml as buildModeBarHtml } from "./practice-toolbar.js";

export const buildPracticeShellHtml = () => `
  <div class="practice-shell">
    <div id="p-modebar-slot"></div>
    <div id="p-immbar-slot"></div>
    <div id="p-examres-slot"></div>
    <div class="practice-layout">
      <section class="question-box">
        <div id="p-empty-slot" class="qs-empty-stage" hidden></div>
        <div id="p-q-head" class="row-gap q-head" style="justify-content:space-between;"></div>
        <div id="p-q-body" class="q-body-scroll"></div>
        <div class="aside-quick-dock" aria-label="快捷展开辅助栏">
          <button type="button" class="aside-dock-btn js-dock-tab" data-tab="sheet" title="展开答题卡" aria-label="展开答题卡">${iconSvg("grid", 15)}</button>
          <button type="button" class="aside-dock-btn js-dock-tab" data-tab="notes" title="展开本题笔记" aria-label="展开本题笔记">${iconSvg("note", 15)}<i class="notes-tab-dot js-notes-tab-dot" hidden></i></button>
          <button type="button" class="aside-dock-btn js-dock-tab" data-tab="ai" title="展开 AI 助教" aria-label="展开 AI 助教">${iconSvg("sparkles", 15)}</button>
        </div>
        <div id="p-q-footer" class="row-gap practice-nav-footer">
          <button type="button" id="btn-prev" class="qs-btn qs-btn--secondary p-nav-btn" title="上一题 (←)">${iconSvg("chevronLeft", 15)}<span>上一题</span></button>
          <div class="kbd-help-wrap kbd-hint" tabindex="0" aria-label="快捷键说明">
            <span class="kbd-help-trigger">? 快捷键</span>
            <div class="kbd-help-pop" role="tooltip">
              <div><kbd>A-I</kbd> / <kbd>1-9</kbd> 选择选项</div>
              <div><kbd>Enter</kbd> 确认或下一题 · <kbd>←</kbd><kbd>→</kbd> 切题</div>
              <div><kbd>Space</kbd> 背题翻卡 · <kbd>F</kbd> 收藏 · <kbd>M</kbd> 斩题</div>
              <div><kbd>R</kbd> 背题模式 · <kbd>I</kbd> AI 解析</div>
            </div>
          </div>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm mobile-only-btn js-fav-btn" title="收藏 (F)" aria-label="收藏">${iconSvg("star", 14)}</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm mobile-only-btn p-foot-icon-btn js-open-notes-modal" title="本题笔记" aria-label="本题笔记">${iconSvg("note", 16)}<span>笔记</span><i class="notes-tab-dot js-notes-tab-dot" hidden></i></button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm mobile-sheet-trigger p-foot-icon-btn js-open-sheet" title="答题卡" aria-label="答题卡">${iconSvg("grid", 16)}<span>答题卡</span></button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm mobile-only-btn p-foot-icon-btn js-open-ai-modal" title="AI 助教 (I)" aria-label="AI 助教">${iconSvg("sparkles", 16)}<span>AI</span></button>
          <button type="button" id="btn-next" class="qs-btn qs-btn--primary p-nav-btn" title="下一题 (→)"><span>下一题</span>${iconSvg("chevronRight", 15)}</button>
        </div>
      </section>
      <div class="pane-resizer" data-resize="aside" title="左右拖动调节辅助栏宽度（双击恢复默认）"></div>
      <aside class="practice-aside">
        <div id="p-aside-tabs" class="aside-tabs aside-tabs--3">
          <button type="button" class="aside-tab-btn js-aside-tab active" data-tab="sheet">答题卡</button>
          <button type="button" class="aside-tab-btn js-aside-tab" data-tab="notes"><span>笔记</span><i class="notes-tab-dot js-notes-tab-dot" hidden></i></button>
          <button type="button" class="aside-tab-btn js-aside-tab" data-tab="ai">AI 助教</button>
        </div>
        <div id="p-aside-body" class="aside-body-scroll"></div>
      </aside>
    </div>
    <div id="notes-modal" class="modal-backdrop" hidden><div class="modal-card"><div class="modal-head"><h3>题目笔记</h3><button id="notes-modal-close" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button></div><div id="modal-notes-body"></div></div></div>
    <div id="sheet-modal" class="modal-backdrop" hidden><div class="modal-card"><div class="modal-head"><h3>答题卡与设置</h3><button id="sheet-modal-close" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button></div><div id="modal-sheet-body"></div></div></div>
    <div id="ai-chat-modal" class="modal-backdrop" hidden><div class="modal-card" style="max-width:520px;"><div class="modal-head"><h3>AI 题伴助教</h3><button id="ai-chat-modal-close" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button></div><div id="modal-ai-chat"></div></div></div>
  </div>
`;

export const buildQuestionHeadHtml = ({
  q, currentIndex, total, examSession, scoreVal, streakBadge,
  isFav, isMastered, qTags = [], inWrong = false, canRedo = false, canCopyAns = false, canAi = true, subFilterHtml = ""
}) => `
  <div class="row-gap" style="gap:7px;">
    <span class="type-pill" data-qtype="${escapeHtml(q.type)}">${TYPE_LABELS[q.type] || "其他"}</span>
    ${q.chapter ? `<span class="tag-pill">${escapeHtml(q.chapter)}</span>` : ""}
    ${renderQuestionTagChipsHtml(qTags)}
    ${examSession ? `<span class="badge ok">${scoreVal} 分</span>` : ""}
    ${streakBadge}
    <span class="q-index-lbl">第 ${currentIndex + 1} 题<span class="mobile-only-inline"> / ${total}</span></span>
  </div>
  <div class="row-gap q-head-actions" style="gap:3px;">
    ${subFilterHtml ? `<span class="q-head-sub-filter">${subFilterHtml}</span><span class="qs-bar-sep" aria-hidden="true"></span>` : ""}
    ${inWrong ? `<button type="button" id="btn-rm-wrong" class="qs-btn qs-btn--ghost qs-btn--sm" title="移出错题本" aria-label="移出错题"><span>移出错题</span></button>` : ""}
    ${canRedo ? renderIconBtnHtml({ id: "btn-redo-q", icon: "rotate", title: "重做本题" }) : ""}
    ${canCopyAns ? renderIconBtnHtml({ id: "btn-copy-ans", icon: "copy", title: "复制参考答案" }) : ""}
    ${renderIconBtnHtml({ icon: "link", className: "js-copy-qlink", title: "复制本题分享链接", ariaLabel: "复制本题链接" })}
    <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-fav-btn ${isFav ? "is-fav-active" : ""}" title="收藏 (F)" aria-label="${isFav ? "取消收藏" : "收藏"}">${iconSvg("star", 14)}<span>${isFav ? "已收藏" : "收藏"}</span></button>
    <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-tag-btn ${qTags.length ? "is-fav-active" : ""}" title="给本题打标签（预设或自定义）" aria-label="题目标签"><span>${qTags.length ? `标签 (${qTags.length})` : "标签"}</span></button>
    <button type="button" id="btn-master" class="qs-btn qs-btn--ghost qs-btn--sm ${isMastered ? "is-master-active" : ""}" title="斩题 (M)" aria-label="${isMastered ? "取消斩题" : "斩题"}">${iconSvg("check", 14)}<span>${isMastered ? "已斩题" : "斩题"}</span></button>
    ${canAi ? `<button type="button" id="btn-ai-explain" class="qs-btn qs-btn--ghost qs-btn--sm" title="AI 详细解析 (I)" aria-label="AI 解析">${iconSvg("sparkles", 14)}<span>AI 解析</span></button>` : ""}
  </div>
`;

export const buildQuestionBodyHtml = ({ q, opts, record, multiDraft, showAnswerNow, bankState, examSession, orderItems, matchState, reciteMode = false, reciteMask = false, showAnalysis = true, bankCategory = "", essayDraft = "" }) => `
  <div class="q-title md-content">${renderRichMarkdown(q.title)}</div>
  ${(q.images || []).length ? `<div class="row-gap" style="margin-bottom:12px;">${q.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" decoding="async" style="max-width:100%;max-height:300px;">`).join("")}</div>` : ""}
  ${buildInteractionHtml({ q, opts, record, multiDraft, showAnswerNow, examSession, orderItems, matchState, essayDraft, reciteMode, reciteMask })}
  ${buildAnswerPanelHtml({ q, opts, record, showAnswerNow, bankState, examSession, reciteMode, reciteMask, showAnalysis, bankCategory })}
`;

export const buildPracticeLoginHtml = () => `<div class="qs-empty-stage">${renderEmptyStateHtml({ icon: "lock", title: "登录后开始在线刷题", desc: "登录账号后即可开启顺序/随机刷题、章节专项、背题模式、笔记与模拟考试。", actionHtml: '<button type="button" id="p-go-login" class="qs-btn qs-btn--primary qs-btn--sm">立即登录</button>' })}</div>`;

export const buildExamBannerHtml = () => "";
