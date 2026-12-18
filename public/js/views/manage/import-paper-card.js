import { escapeHtml, LETTERS, TYPE_LABELS } from "../../api.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { renderStructuredAnswerHtml } from "./search-helpers.js";

const DRY_TAG_META = {
  create: { cls: "qs-tag--ok", label: "新增" },
  update: { cls: "qs-tag--warn", label: "覆盖" },
  skip: { cls: "", label: "跳过" },
  invalid: { cls: "qs-tag--bad", label: "异常" }
};

const isOptionSelected = (opt, oi, ansSet) => ansSet.has(String(opt).trim()) || ansSet.has(LETTERS[oi]);

const renderPaperOptionsHtml = (q, idx, ansList) => {
  const t = String(q.type);
  const ansSet = new Set(ansList);

  if (t === "3") {
    return `
      <div class="import-judge-row">
        ${["正确", "错误"].map((val) => {
          const on = ansSet.has(val);
          return `
            <button type="button" class="import-paper-opt is-judge ${on ? "is-correct" : ""}" data-imp-opt-idx="${idx}" data-imp-val="${val}" title="点击直接设为正确答案">
              <span class="import-opt-ind is-radio ${on ? "is-on" : ""}" aria-hidden="true"></span>
              <span class="import-opt-text">${val}</span>
            </button>
          `;
        }).join("")}
      </div>
    `;
  }

  if (["0", "1", "5"].includes(t) && (q.options || []).length) {
    const isMulti = t === "1" || t === "5";
    return `
      <div class="import-paper-opts">
        ${(q.options || []).map((opt, oi) => {
          const on = isOptionSelected(opt, oi, ansSet);
          const letter = LETTERS[oi] || String(oi + 1);
          return `
            <button type="button" class="import-paper-opt ${on ? "is-correct" : ""}" data-imp-opt-idx="${idx}" data-imp-opt-oi="${oi}" title="${isMulti ? "点击切换该选项对错" : "点击设为唯一正确答案"}">
              <span class="import-opt-ind ${isMulti ? "is-check" : "is-radio"} ${on ? "is-on" : ""}" aria-hidden="true"></span>
              <span class="import-opt-letter">${letter}.</span>
              <span class="import-opt-text">${escapeHtml(opt)}</span>
            </button>
          `;
        }).join("")}
      </div>
    `;
  }

  if (t === "2") {
    return `
      <div class="import-paper-blanks">
        ${ansList.map((a, bi) => `<span class="import-blank-chip"><em>空 ${bi + 1}</em><strong>${escapeHtml(a)}</strong></span>`).join("")}
      </div>
    `;
  }

  if (t === "9") {
    return `
      <div class="import-paper-ans-box">
        <div class="import-lab-badge">交互实验：${escapeHtml(describeLabSpec(q))}</div>
        ${ansList.length ? `<div class="md-content" style="margin-top:6px;">${renderRichMarkdown(ansList.join("\n\n"))}</div>` : ""}
      </div>
    `;
  }

  return `
    <div class="import-paper-ans-box">
      <div class="import-paper-ans-lbl">参考答案</div>
      ${renderStructuredAnswerHtml(q, ansList, "")}
    </div>
  `;
};

export const renderImportPaperCardHtml = ({ q, idx, dry }, canJumpSource = false) => {
  const t = String(q.type);
  const ansList = (q.answers || []).map((a) => String(a).trim()).filter(Boolean);
  const dryMeta = dry ? DRY_TAG_META[dry.status] : null;
  const lineStart = Number.isInteger(Number(q._lineStart)) && Number(q._lineStart) > 0 ? Number(q._lineStart) : 0;
  const lineEnd = Number.isInteger(Number(q._lineEnd)) && Number(q._lineEnd) >= lineStart ? Number(q._lineEnd) : lineStart;
  const typeOptsHtml = Object.entries(TYPE_LABELS)
    .map(([k, lbl]) => `<option value="${k}" ${t === k ? "selected" : ""}>${lbl.replace("选择题", "").replace("交互实验题", "实验题")}</option>`)
    .join("");
  const metaTags = [
    q.chapter ? `<span class="qs-tag">${escapeHtml(q.chapter)}</span>` : "",
    q.difficulty && q.difficulty !== "中等" ? `<span class="qs-tag">${escapeHtml(q.difficulty)}</span>` : "",
    dryMeta ? `<span class="qs-tag ${dryMeta.cls}" title="${escapeHtml(dry?.reason || "")}">${dryMeta.label}</span>` : ""
  ].filter(Boolean).join("");

  return `
    <article class="import-paper-card" data-imp-card="${idx}">
      <div class="import-paper-head">
        <div class="row-gap" style="gap:7px;flex-wrap:wrap;min-width:0;">
          <span class="import-paper-num">${idx + 1}.</span>
          <select class="type-pill import-type-select" data-qtype="${escapeHtml(t)}" data-imp-type-idx="${idx}" aria-label="切换第 ${idx + 1} 题题型" title="点击直接纠正题型">${typeOptsHtml}</select>
          ${metaTags}
        </div>
        <div class="import-paper-acts">
          ${canJumpSource && lineStart ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-imp-jump-line" data-line-start="${lineStart}" data-line-end="${lineEnd}" title="在左侧原文中定位">定位</button>` : ""}
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-imp-edit" data-idx="${idx}" title="微调题干、答案或解析">编辑</button>
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-imp-drop" data-idx="${idx}" title="从本次导入剔除">剔除</button>
        </div>
      </div>
      <div class="import-paper-stem md-content">${renderRichMarkdown(String(q.title || ""))}</div>
      ${(q.images || []).length ? `<div class="row-gap" style="flex-wrap:wrap;margin-top:8px;">${q.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="题干配图" loading="lazy" decoding="async" style="max-width:220px;max-height:140px;">`).join("")}</div>` : ""}
      ${renderPaperOptionsHtml(q, idx, ansList)}
      ${(q.answerImages || []).length ? `<div class="row-gap" style="flex-wrap:wrap;margin-top:8px;">${q.answerImages.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" loading="lazy" decoding="async" style="max-width:220px;max-height:140px;border-color:var(--ok);">`).join("")}</div>` : ""}
      <div class="import-paper-ana">
        <span class="import-paper-ana-lbl">解析：</span>
        ${q.analysis ? `<div class="md-content import-paper-ana-body">${renderRichMarkdown(q.analysis)}</div>` : '<span class="muted-text">暂无解析</span>'}
      </div>
    </article>
  `;
};

export const buildImportGuideModalHtml = () => `
  <div class="modal-card modal-shell" style="max-width:680px;">
    <div class="modal-head">
      <h3>${iconSvg("note", 16)} 批量导题文本格式速查</h3>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
    </div>
    <div class="modal-body stack-form" style="gap:10px;">
      <p class="muted-text" style="margin:0;font-size:0.8125rem;line-height:1.55;">
        直接粘贴任意试卷文本即可实时识别，也支持在右侧「试卷直览」里<strong>直接点选项改答案、点题型徽章纠偏、点报错卡片定位原文</strong>。
      </p>
      <div class="import-guide-grid">
        <div class="import-guide-item">
          <strong>单选 / 多选 / 不定项（3 种标答案写法均可）</strong>
          <pre>1.题干内容（B）
A. 选项一  B. 选项二（正确答案）
答案:AB
解析：支持多行解析</pre>
        </div>
        <div class="import-guide-item">
          <strong>判断题 / 填空题</strong>
          <pre>判断题
2.地球绕太阳公转一周是一年（√）
填空题
3.中国的首都是（）
答案:北京</pre>
        </div>
        <div class="import-guide-item">
          <strong>简答 / 实操（支持多行与代码块）</strong>
          <pre>实操题
4.写出建索引 SQL 语句
答案:
CREATE INDEX idx_u ON users(name);</pre>
        </div>
        <div class="import-guide-item">
          <strong>排序拖动 / 拖拽配对（换行或 | 分隔）</strong>
          <pre>排序拖动题
5.排列流程
答案:
第一步
第二步

拖拽配对题
6.协议端口配对
答案:
HTTP => 80
HTTPS => 443</pre>
        </div>
      </div>
      <div class="muted-text" style="font-size:0.75rem;">
        提示：如果复制的文本选项挤在一行、题号带全角符号或答案集中在文末，点击左栏「一键整理格式」或「更多清洗 ▾」即可自动清洗；复杂乱序资料可点「AI 智能识别」。
      </div>
    </div>
  </div>
`;

/** 左右双栏双向同步滚动（防回环抖动），并提供定位原文时短暂静音反向同步 */
export const createImportScrollSync = (textarea, previewEl, { signal, onCleanup } = {}) => {
  let activeSide = "";
  let unlockTimer = null;
  const clearUnlock = () => { if (unlockTimer) { clearTimeout(unlockTimer); unlockTimer = null; } };
  onCleanup?.(clearUnlock);

  const lockSide = (side, ms = 90) => {
    activeSide = side;
    clearUnlock();
    unlockTimer = setTimeout(() => { activeSide = ""; unlockTimer = null; }, ms);
  };

  const syncScroll = (fromEl, toEl, side) => {
    if (!fromEl || !toEl || (activeSide && activeSide !== side)) return;
    const fromMax = fromEl.scrollHeight - fromEl.clientHeight;
    const toMax = toEl.scrollHeight - toEl.clientHeight;
    if (fromMax <= 0 || toMax <= 0) return;
    lockSide(side);
    toEl.scrollTop = Math.round((fromEl.scrollTop / fromMax) * toMax);
  };

  textarea?.addEventListener("scroll", () => syncScroll(textarea, previewEl, "left"), { signal, passive: true });
  previewEl?.addEventListener("scroll", () => syncScroll(previewEl, textarea, "right"), { signal, passive: true });

  return {
    jumpToLines: (lineStart, lineEnd) => {
      if (!textarea || !lineStart) return;
      lockSide("right", 160);
      const raw = textarea.value.replace(/\r\n/g, "\n");
      const lines = raw.split("\n");
      const s = Math.max(1, Math.min(lines.length, Number(lineStart)));
      const e = Math.max(s, Math.min(lines.length, Number(lineEnd || s)));
      let startOff = 0;
      for (let i = 0; i < s - 1; i += 1) startOff += lines[i].length + 1;
      let endOff = startOff;
      for (let i = s - 1; i < e; i += 1) endOff += lines[i].length + (i < e - 1 ? 1 : 0);
      textarea.focus();
      textarea.setSelectionRange(startOff, endOff);
      const lineH = parseFloat(getComputedStyle(textarea).lineHeight) || 21;
      textarea.scrollTop = Math.max(0, (s - 3) * lineH);
    }
  };
};
