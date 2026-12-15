import { escapeHtml, LETTERS, parseMatchPair, TYPE_LABELS } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";
import { renderInlineMarkdown, renderRichMarkdown } from "../../ui/markdown.js";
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

export const isAnswerCorrect = (q, userSelected) => {
  const expected = (q.answers || []).map(normText).filter(Boolean);
  const actual = (Array.isArray(userSelected) ? userSelected : [userSelected]).map(normText).filter(Boolean);
  if (!expected.length || !actual.length) return false;
  if (q.type === "2" || q.type === "7") return expected.length === actual.length && expected.every((ans, idx) => ans === actual[idx]);
  const expSet = new Set(expected);
  const uniq = [...new Set(actual)];
  return uniq.length === expSet.size && uniq.every((item) => expSet.has(item));
};

export const buildInteractionHtml = ({ q, opts, record, multiDraft, showAnswerNow, examSession, orderItems, matchState, essayDraft = "", reciteMode = false, reciteMask = false }) => {
  if (String(q.type) === "9") return '<div id="interactive-lab-slot" class="embedded-lab-slot"></div>';
  if (isOrderType(q)) return buildOrderQuestionHtml({ q, items: orderItems || [], record, showAnswerNow });
  if (isMatchType(q)) return buildMatchQuestionHtml({ q, state: matchState, record, showAnswerNow });
  const isChoice = ["0", "1", "3", "5"].includes(String(q.type));
  if (isChoice && opts.length) {
    const expectedSet = new Set((q.answers || []).map(normText));
    const activeSelected = multiDraft.size ? [...multiDraft] : (record?.selected || []);
    const userSet = new Set(activeSelected.map(normText));
    const hideChoiceAns = Boolean(showAnswerNow && !examSession && reciteMode && reciteMask);
    return `
      <div class="options-list${hideChoiceAns ? " is-mask-hidden" : ""}">
        ${opts.map((opt, idx) => {
          const normOpt = normText(opt);
          let cls = "option-item";
          if (showAnswerNow) {
            if (expectedSet.has(normOpt)) cls += " correct";
            else if (userSet.has(normOpt)) cls += " wrong";
          } else if (userSet.has(normOpt)) {
            cls += " selected";
          }
          return `
            <button type="button" class="${cls}" data-opt="${escapeHtml(opt)}">
              <span class="opt-key">${LETTERS[idx] || idx + 1}</span>
              <span>${renderInlineMarkdown(opt)}</span>
            </button>
          `;
        }).join("")}
      </div>
      ${isMultiChoice(q) && !showAnswerNow ? `
        <div style="margin-top:14px;">
          <button type="button" id="btn-confirm-multi" class="qs-btn qs-btn--primary">确认${q.type === "5" ? "不定项" : "多选"}答案 (Enter)</button>
        </div>
      ` : ""}
    `;
  }
  const val = (record?.selected || []).join(" | ") || (!showAnswerNow ? String(essayDraft || "") : "");
  const recitePrefill = Boolean(showAnswerNow && !examSession && !val);
  const prefillStyle = recitePrefill ? "border-color:var(--ok);background:var(--ok-soft,rgba(22,163,74,.06));" : "";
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
  const fillVal = recitePrefill ? (q.answers || []).join(" | ") : val;
  const fillStyle = recitePrefill ? `${prefillStyle}color:var(--ok);font-weight:600;` : "";
  const fillRo = (showAnswerNow && !examSession) || Boolean(examSession?.submitted);
  const blankCount = q.type === "2" ? (q.answers || []).length : 1;
  if (blankCount > 1) {
    const segVals = recitePrefill ? (q.answers || []) : (record?.selected || []);
    return `
      <div class="multi-blank-grid">
        ${Array.from({ length: blankCount }, (_, i) => `
          <div class="multi-blank-row">
            <label>第 ${i + 1} 空</label>
            <input class="js-fill-seg" data-blank-idx="${i}" type="text" value="${escapeHtml(segVals[i] || "")}" placeholder="请输入第 ${i + 1} 空答案" style="flex:1;${fillStyle}" ${fillRo ? "readonly" : ""}>
          </div>
        `).join("")}
        ${!showAnswerNow ? `<div><button type="button" id="btn-confirm-fill" class="qs-btn qs-btn--primary">提交核对 (Enter)</button></div>` : ""}
      </div>
    `;
  }
  return `
    <div class="row-gap">
      <input id="fill-input" type="text" value="${escapeHtml(fillVal)}" placeholder="输入答案（回车提交）" style="flex:1;${fillStyle}" ${fillRo ? 'readonly title="已提交核对，点击下方「重做」可重新作答"' : ""}>
      ${!showAnswerNow ? `<button type="button" id="btn-confirm-fill" class="qs-btn qs-btn--primary">提交核对</button>` : ""}
    </div>
  `;
};

export const resolveChoiceAnswerLetters = (q, opts = []) => {
  if (!["0", "1", "5"].includes(String(q?.type)) || !Array.isArray(opts) || !opts.length) return [];
  const expectedSet = new Set((q.answers || []).map(normText).filter(Boolean));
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
  if (isSubjectiveType(q) || String(q.type) === "9") {
    return `<div class="md-content recite-ans-body">${renderRichMarkdown(ansList.join("\n\n"))}</div>`;
  }
  const letters = resolveChoiceAnswerLetters(q, opts);
  const displayAns = letters.length ? letters.join("、") : ansList.join(" | ");
  return `<strong style="color:var(--ok);">正确答案：${escapeHtml(displayAns)}</strong>`;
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

export const buildAnswerPanelHtml = ({ q, opts = [], record, showAnswerNow, bankState, examSession, reciteMode = false, reciteMask = false, bankCategory = "" }) => {
  if (!showAnswerNow) return "";
  const isSubj = isSubjectiveType(q);
  const isRichAns = isSubj || String(q.type) === "9";
  const isRichHeader = isRichAns || isOrderType(q) || isMatchType(q);
  const isChoiceWithOpts = ["0", "1", "3", "5"].includes(String(q.type)) && Array.isArray(opts) && opts.length > 0;
  const isReciteClean = Boolean(reciteMode && !examSession);
  const inFuzzy = !examSession && (bankState?.fuzzyIds || []).includes(q.id);
  const isPassiveReveal = isSubj && Boolean(record && (record.selected || []).length === 1 && record.selected[0] === "（已查看参考答案）");
  const showResultBadge = Boolean(record && !isPassiveReveal);
  const hasExtraInfo = Boolean(String(q.analysis || "").trim()) || (q.answerImages || []).length > 0;
  if (isReciteClean && !reciteMask && isChoiceWithOpts && !hasExtraInfo && !showResultBadge && !inFuzzy) return "";
  const showSelfEval = !examSession && !isReciteClean && (isRichAns || record?.correct === false || inFuzzy);
  const selfEvalHtml = showSelfEval ? `
    <div class="flashcard-bar" role="group" aria-label="掌握程度自评">
      <span class="flashcard-lbl">自评</span>
      <button type="button" id="btn-eval-master" class="qs-btn qs-btn--sm eval-pill is-ok" title="标记秒会并斩题 (1)">✓ 秒会 <kbd>1</kbd></button>
      <button type="button" id="btn-eval-fuzzy" class="qs-btn qs-btn--sm eval-pill is-warn ${inFuzzy ? "is-active" : ""}" title="标记模糊，12h 后加入待复习 (2)">? 模糊 <kbd>2</kbd></button>
      <button type="button" id="btn-eval-bad" class="qs-btn qs-btn--sm eval-pill is-bad" title="加入错题本与待复习队列 (3)">✕ 不会 <kbd>3</kbd></button>
    </div>
  ` : "";
  const richLabel = isRichAns ? (bankCategory === "notes" ? "重点内容" : "参考答案") : "答案与解析";
  const ansImgsHtml = (q.answerImages || []).length ? `
    <div class="answer-img-wrap">
      <div class="muted-text" style="font-size:0.75rem;font-weight:600;margin-bottom:6px;">参考答案配图（流程图 / 运行结果）</div>
      <div class="row-gap">${q.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" style="max-width:100%;max-height:300px;">`).join("")}</div>
    </div>
  ` : "";
  const maskCls = isReciteClean && reciteMask ? " recite-blur-mask" : "";
  const toneCls = showResultBadge ? (record.correct ? " is-ok" : " is-bad") : "";
  const isDirectBody = isRichHeader && !showResultBadge && !inFuzzy;

  return `
    <div class="answer-box${isReciteClean ? " is-recite-clean" : ""}${isDirectBody ? " is-direct-body" : ""}${toneCls}" aria-label="${richLabel}">
      ${isDirectBody ? "" : `
        <div class="ans-head">
          <div class="ans-head-left">
            ${showResultBadge ? `<span class="badge ${record.correct ? "ok" : "bad"}">${record.correct ? "✓ 回答正确" : "✕ 回答错误"}</span>` : ""}
            ${!isRichHeader ? `<span class="ans-inline-val${maskCls}" title="${maskCls ? "点击或按 Space 显示答案" : ""}">${renderAnswerContentHtml(q, opts)}</span>` : `<strong class="ans-rich-label">${richLabel}</strong>`}
            ${inFuzzy ? `<span class="badge warn">待复习</span>` : ""}
          </div>
        </div>
      `}
      <div class="ans-body${maskCls}" title="${maskCls ? "点击或按 Space 显示答案" : ""}">
        ${isRichHeader ? renderAnswerContentHtml(q, opts) : ""}
        ${ansImgsHtml}
        ${buildAnalysisHtml(q.analysis)}
      </div>
      ${selfEvalHtml}
    </div>
  `;
};

export const buildSheetInnerHtml = ({ list, currentIndex, activeRecords, examSession, settings, mode, bankState, includeSettings = false }) => {
  const correctCount = list.filter((item) => activeRecords[item.id]?.correct === true).length;
  const wrongCount = list.filter((item) => activeRecords[item.id]?.correct === false).length;
  const doneCount = correctCount + wrongCount;
  const rate = doneCount ? Math.round((correctCount / doneCount) * 100) : 0;
  const wrongLen = !examSession ? (bankState?.wrongIds || []).length : 0;
  const favLen = !examSession ? (bankState?.favoriteIds || []).length : 0;
  const masterLen = !examSession ? (bankState?.masteredIds || []).length : 0;

  return `
    <div class="sheet-wrap">
      <div class="sheet-summary">
        <div class="sheet-stats">
          <span class="is-ok">对 ${correctCount}</span>
          <span class="is-bad">错 ${wrongCount}</span>
          <span class="muted-text">正确率 ${rate}%</span>
        </div>
        <div class="sheet-legend" aria-hidden="true">
          <span><i class="is-ok"></i>对</span>
          <span><i class="is-bad"></i>错</span>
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
      ${examSession ? "" : `
        <div class="sheet-foot-actions">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm p-danger-btn js-reset-progress">清空进度</button>
          ${wrongLen ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm p-danger-btn js-clear-wrong">清错题 (${wrongLen})</button>` : ""}
          ${favLen ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm p-danger-btn js-clear-fav">清收藏 (${favLen})</button>` : ""}
          ${masterLen ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm p-danger-btn js-clear-mastered">清斩题 (${masterLen})</button>` : ""}
        </div>
      `}
      ${includeSettings ? `
        <details class="sheet-settings">
          <summary>练习偏好设置 ▾</summary>
          <div style="margin-top:8px;">
            <label class="switch-row"><span>背题模式（直出答案）</span><input class="js-sw-recite" type="checkbox" ${settings.reciteMode ? "checked" : ""}></label>
            <label class="switch-row"><span>背题遮罩自测（Space 翻卡）</span><input class="js-sw-recite-mask" type="checkbox" ${settings.reciteMask ? "checked" : ""}></label>
            <label class="switch-row"><span>答对自动下一题</span><input class="js-sw-auto" type="checkbox" ${settings.autoNext ? "checked" : ""}></label>
            <label class="switch-row"><span>选项乱序</span><input class="js-sw-shuffle" type="checkbox" ${settings.shuffleOptions ? "checked" : ""}></label>
            ${examSession ? "" : `
              <div class="switch-row">
                <span>选题策略</span>
                <select class="js-sw-strategy" style="padding:3px 6px;font-size:0.75rem;">
                  <option value="default" ${settings.strategy === "default" ? "selected" : ""}>默认顺序</option>
                  <option value="wrongFirst" ${settings.strategy === "wrongFirst" ? "selected" : ""}>错题优先</option>
                  <option value="unansweredFirst" ${settings.strategy === "unansweredFirst" ? "selected" : ""}>未做题优先</option>
                </select>
              </div>
              <div class="switch-row">
                <span>错题移出条件</span>
                <select class="js-sw-streak" style="padding:3px 6px;font-size:0.75rem;">
                  ${[1, 2, 3].map((n) => `<option value="${n}" ${Number(settings.wrongClearStreak || 1) === n ? "selected" : ""}>连续答对 ${n} 次</option>`).join("")}
                </select>
              </div>
            `}
          </div>
        </details>
      ` : ""}
    </div>
  `;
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
        <button type="button" class="btn ghost-danger tiny js-del-note" data-del-note="${escapeHtml(entry.item.id)}" title="删除此笔记" style="padding:0 6px;flex:none;">×</button>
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

export const buildExamSetupHtml = (bankName, allQuestions) => {
  const counts = {};
  for (const q of allQuestions) counts[q.type] = (counts[q.type] || 0) + 1;
  const typeRows = Object.entries(TYPE_LABELS)
    .filter(([k]) => counts[k] > 0)
    .map(([k, label]) => `
      <div class="row-gap" style="justify-content:space-between;" data-type-row="${k}">
        <span style="min-width:110px;">${label}（共 ${counts[k]} 题）</span>
        <label class="row-gap" style="font-weight:400;">抽 <input class="ex-tc-cnt" data-type="${k}" type="number" min="0" max="${counts[k]}" value="${Math.min(5, counts[k])}" style="width:68px;"> 题</label>
        <label class="row-gap" style="font-weight:400;">每题 <input class="ex-tc-score" data-type="${k}" type="number" min="0.5" step="0.5" value="2" style="width:68px;"> 分</label>
      </div>
    `).join("");

  return `
    <div class="qs-pane exam-setup-card">
      <div class="qs-pane-head">
        <h2 class="qs-pane-title">${iconSvg("clock", 16)}<span>${escapeHtml(bankName)} · 模拟考试配置</span></h2>
        <button type="button" id="ex-cancel" class="qs-btn qs-btn--ghost qs-btn--sm">返回练习</button>
      </div>
      <form id="exam-setup-form" class="qs-pane-body stack-form">
        <div class="exam-setup-modes">
          <label class="exam-mode-opt"><input type="radio" name="ex-mode" value="quick" checked> <span>快速随机抽题</span></label>
          <label class="exam-mode-opt"><input type="radio" name="ex-mode" value="byType"> <span>按题型抽题设分</span></label>
        </div>
        <div id="ex-quick-box">
          <label><span>抽取题数（最多 ${allQuestions.length} 题，总分 100 分）</span>
            <input id="ex-count" type="number" min="1" max="${allQuestions.length}" value="${Math.min(20, allQuestions.length)}">
          </label>
        </div>
        <div id="ex-type-box" class="stack-form" style="padding:12px;background:var(--surface-soft);border:1px solid var(--qs-surface-border);border-radius:10px;" hidden>
          ${typeRows}
          <div class="muted-text">当前卷面总分：<strong id="ex-total-preview">0</strong> 分</div>
        </div>
        <div class="row-gap">
          <label style="flex:1;"><span>考试时长（分钟）</span><input id="ex-mins" type="number" min="1" max="240" value="30" required></label>
          <label style="flex:1;"><span>及格分数线</span><input id="ex-pass" type="number" min="1" value="60" required></label>
        </div>
        <div class="row-gap" style="justify-content:flex-end;padding-top:6px;">
          <button type="submit" class="qs-btn qs-btn--primary">${iconSvg("play", 14)}<span>开始模拟考试</span></button>
        </div>
      </form>
    </div>
  `;
};

export const buildImmersiveBarHtml = (bankName, currentIndex, total, settings) => {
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
      ${settings.reciteMode ? `<button type="button" id="btn-imm-mask" class="qs-btn qs-btn--sm qs-btn--icon imm-tool-btn ${settings.reciteMask ? "qs-btn--soft" : "qs-btn--ghost"}" title="背题遮罩自测（按 Space 翻卡）" aria-label="背题遮罩">${iconSvg("sliders", 14)}</button>` : ""}
      <button type="button" id="btn-imm-recite" class="qs-btn qs-btn--sm qs-btn--icon imm-tool-btn ${settings.reciteMode ? "qs-btn--soft" : "qs-btn--ghost"}" title="开启或关闭背题模式 (R)" aria-label="背题模式">${iconSvg("eye", 15)}</button>
      <span class="qs-bar-sep desktop-only-btn" aria-hidden="true"></span>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon imm-tool-btn js-open-notes-modal" title="本题笔记" aria-label="本题笔记">${iconSvg("note", 15)}<i class="notes-tab-dot js-notes-tab-dot" hidden></i></button>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon imm-tool-btn js-open-ai-modal" title="AI 助教 (I)" aria-label="AI 助教">${iconSvg("sparkles", 15)}</button>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon imm-tool-btn js-open-sheet" title="答题卡与设置" aria-label="答题卡与设置">${iconSvg("grid", 15)}</button>
      <button type="button" id="btn-imm-theme" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon imm-tool-btn" title="外观与主题" aria-label="外观与主题">${iconSvg("sliders", 15)}</button>
    </div>
  </div>
`;
};

export { buildPracticeModeBarHtml as buildModeBarHtml } from "./practice-toolbar.js";

export const buildPracticeShellHtml = () => `
  <div class="practice-shell">
    <div id="p-modebar-slot"></div>
    <div id="p-immbar-slot"></div>
    <div id="p-examres-slot"></div>
    <div id="p-empty-slot" class="panel" hidden><p class="muted-text" style="margin:0;">当前模式下暂无题目（比如错题本/收藏夹/所选章节为空）。</p></div>
    <div class="practice-layout">
      <section class="question-box">
        <div id="p-q-head" class="row-gap q-head" style="justify-content:space-between;"></div>
        <div id="p-q-body" class="q-body-scroll"></div>
        <div class="aside-quick-dock" aria-label="快捷展开辅助栏">
          <button type="button" class="aside-dock-btn js-dock-tab" data-tab="sheet" title="展开答题卡">${iconSvg("grid", 15)}</button>
          <button type="button" class="aside-dock-btn js-dock-tab" data-tab="notes" title="展开本题笔记">${iconSvg("note", 15)}<i class="notes-tab-dot js-notes-tab-dot" hidden></i></button>
          <button type="button" class="aside-dock-btn js-dock-tab" data-tab="ai" title="展开 AI 助教">${iconSvg("sparkles", 15)}</button>
        </div>
        <div id="p-q-footer" class="row-gap practice-nav-footer">
          <button type="button" id="btn-prev" class="qs-btn qs-btn--secondary p-nav-btn">${iconSvg("chevronLeft", 15)}<span>上一题</span></button>
          <div class="kbd-help-wrap kbd-hint" tabindex="0" aria-label="快捷键说明">
            <span class="kbd-help-trigger">? 快捷键</span>
            <div class="kbd-help-pop" role="tooltip">
              <div><kbd>A-I</kbd> / <kbd>1-9</kbd> 选择选项</div>
              <div><kbd>Enter</kbd> 确认或下一题 · <kbd>←</kbd><kbd>→</kbd> 切题</div>
              <div><kbd>Space</kbd> 背题翻卡 · <kbd>F</kbd> 收藏 · <kbd>M</kbd> 斩题</div>
              <div><kbd>R</kbd> 背题模式 · <kbd>I</kbd> AI 解析</div>
            </div>
          </div>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm mobile-only-btn js-fav-btn">${iconSvg("star", 14)}</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm mobile-only-btn p-foot-icon-btn js-open-notes-modal" title="本题笔记" aria-label="本题笔记">${iconSvg("note", 16)}<span>笔记</span><i class="notes-tab-dot js-notes-tab-dot" hidden></i></button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm mobile-sheet-trigger p-foot-icon-btn js-open-sheet" title="答题卡" aria-label="答题卡">${iconSvg("grid", 16)}<span>答题卡</span></button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm mobile-only-btn p-foot-icon-btn js-open-ai-modal" title="AI 助教" aria-label="AI 助教">${iconSvg("sparkles", 16)}<span>AI</span></button>
          <button type="button" id="btn-next" class="qs-btn qs-btn--primary p-nav-btn"><span>下一题</span>${iconSvg("chevronRight", 15)}</button>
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
  isFav, isMastered, inWrong = false, canRedo = false, canCopyAns = false, canAi = true
}) => `
  <div class="row-gap" style="gap:7px;">
    <span class="type-pill" data-qtype="${escapeHtml(q.type)}">${TYPE_LABELS[q.type] || "其他"}</span>
    ${q.chapter ? `<span class="tag-pill">${escapeHtml(q.chapter)}</span>` : ""}
    ${examSession ? `<span class="badge ok">${scoreVal} 分</span>` : ""}
    ${streakBadge}
    <span class="q-index-lbl">第 ${currentIndex + 1} 题<span class="mobile-only-inline"> / ${total}</span></span>
  </div>
  <div class="row-gap q-head-actions" style="gap:3px;">
    ${inWrong ? `<button type="button" id="btn-rm-wrong" class="qs-btn qs-btn--ghost qs-btn--sm" title="移出错题本" aria-label="移出错题"><span>移出错题</span></button>` : ""}
    ${canRedo ? `<button type="button" id="btn-redo-q" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon" title="重做本题" aria-label="重做本题">${iconSvg("rotate", 14)}</button>` : ""}
    ${canCopyAns ? `<button type="button" id="btn-copy-ans" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon" title="复制参考答案" aria-label="复制参考答案">${iconSvg("copy", 14)}</button>` : ""}
    <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon js-copy-qlink" title="复制本题分享链接" aria-label="复制本题链接">${iconSvg("link", 14)}</button>
    <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-fav-btn ${isFav ? "is-fav-active" : ""}" title="收藏 (F)" aria-label="${isFav ? "取消收藏" : "收藏"}">${iconSvg("star", 14)}<span>${isFav ? "已收藏" : "收藏"}</span></button>
    <button type="button" id="btn-master" class="qs-btn qs-btn--ghost qs-btn--sm ${isMastered ? "is-master-active" : ""}" title="斩题 (M)" aria-label="${isMastered ? "取消斩题" : "斩题"}">${iconSvg("check", 14)}<span>${isMastered ? "已斩题" : "斩题"}</span></button>
    ${canAi ? `<button type="button" id="btn-ai-explain" class="qs-btn qs-btn--ghost qs-btn--sm" title="AI 详细解析 (I)" aria-label="AI 解析">${iconSvg("sparkles", 14)}<span>AI 解析</span></button>` : ""}
  </div>
`;

export const buildQuestionBodyHtml = ({ q, opts, record, multiDraft, showAnswerNow, bankState, examSession, orderItems, matchState, reciteMode = false, reciteMask = false, bankCategory = "", essayDraft = "" }) => `
  <div class="q-title md-content">${renderRichMarkdown(q.title)}</div>
  ${(q.images || []).length ? `<div class="row-gap" style="margin-bottom:12px;">${q.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" style="max-width:100%;max-height:300px;">`).join("")}</div>` : ""}
  ${buildInteractionHtml({ q, opts, record, multiDraft, showAnswerNow, examSession, orderItems, matchState, essayDraft, reciteMode, reciteMask })}
  ${buildAnswerPanelHtml({ q, opts, record, showAnswerNow, bankState, examSession, reciteMode, reciteMask, bankCategory })}
`;

export const buildPracticeLoginHtml = () => `
  <div class="panel" style="max-width:520px;margin:28px auto;text-align:center;">
    <h2 style="margin-top:0;">请先登录账号</h2>
    <p class="muted-text">访客模式下仅支持浏览题库与搜题看题；登录账号后即可开启顺序/随机刷题、章节练习、背题模式、笔记与模拟考试。</p>
    <button id="p-go-login" class="btn primary">立即登录</button>
  </div>
`;

export const buildExamBannerHtml = (examRes, examSession, total) => examRes
  ? `<div class="answer-box row-gap" style="margin-bottom:14px;border-color:var(--accent);justify-content:space-between;">
      <div><strong>模拟考试成绩：${examRes.score} / ${examSession.totalScore} 分</strong>（答对 ${examRes.correctCount} / ${total}，及格线 ${examSession.passScore} 分）</div>
      <div class="row-gap">
        <button type="button" id="btn-exam-only-wrong" class="btn ghost tiny">${examSession.onlyWrong ? "查看全部题目" : "只看错题"}</button>
        <button type="button" id="btn-exam-retake" class="btn primary tiny">再考一次</button>
      </div>
    </div>`
  : "";
