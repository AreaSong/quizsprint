import { CLEAN_TOOLS, parseExamTextDetailed, SAMPLE_TEXT } from "../../../exam-parse.js";
import { aiRequest, apiRequest, buildBankOptionsHtml, escapeHtml, LETTERS, showToast, TYPE_LABELS } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { renderPaneHtml } from "../../ui/surfaces.js";

const CLEAN_EXTRA_ITEMS = [
  ["mergeTrailingAnswers", "文末答案回填"],
  ["expandCompactAnswers", "1-5 ABCDE 转换"],
  ["splitInlineOptions", "横排选项转竖排"],
  ["fullToHalf", "全角转半角"],
  ["replaceBlankUnderscore", "下划线转括号"],
  ["removeEmptyLines", "删除空白行"]
];

const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ""));
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

const DRY_BADGES = {
  create: '<span class="badge ok">新增</span>',
  update: '<span class="badge warn">覆盖更新</span>',
  skip: '<span class="badge">跳过重复</span>',
  invalid: '<span class="badge bad">字段异常</span>'
};

const buildImportShellHtml = (banks, targetBank, isAdmin) => {
  const headHtml = `
    <div class="row-gap" style="justify-content:space-between;width:100%;">
      <div>
        <h2 class="qs-pane-title">${iconSvg("layers", 16)}<span>批量导题工作台</span></h2>
        <div class="muted-text" style="font-size:0.7813rem;margin-top:2px;">支持纯文本、PDF、带图 Word (.docx)、Excel (.xlsx)、JSON 与 AI 智能导题</div>
      </div>
      <div class="row-gap" style="gap:6px;">
        <select id="imp-bank" style="height:var(--qs-h-sm);padding:0 9px;font-size:0.8125rem;">${buildBankOptionsHtml(banks, targetBank.id, { prefix: "导入到：" })}</select>
        <input id="imp-chapter" type="text" placeholder="默认章节（可选）" style="width:130px;height:var(--qs-h-sm);padding:0 9px;font-size:0.8125rem;">
        <label class="row-gap" style="font-size:0.7813rem;cursor:pointer;gap:4px;"><input id="imp-skip" type="checkbox" checked> 跳过已有</label>
        ${isAdmin ? '<button id="imp-dryrun" type="button" class="qs-btn qs-btn--secondary qs-btn--sm">查重预检</button>' : ""}
        <button id="imp-submit" type="button" class="qs-btn qs-btn--primary qs-btn--sm">${isAdmin ? "确认导入 (0)" : "登录后导入"}</button>
      </div>
    </div>
    <div class="row-gap" style="justify-content:space-between;width:100%;">
      <div class="row-gap" style="gap:6px;">
        <label class="qs-btn qs-btn--secondary qs-btn--sm" style="cursor:pointer;">导入 Word / PDF / Excel / JSON<input id="imp-doc-file" type="file" accept=".docx,.pdf,.xlsx,.xls,.csv,.json" hidden></label>
        <a class="qs-btn qs-btn--ghost qs-btn--sm" href="/api/template.xlsx" style="text-decoration:none;">Excel 模板</a>
        <a class="qs-btn qs-btn--ghost qs-btn--sm" href="/api/template.json" style="text-decoration:none;">JSON 模板</a>
      </div>
      <div class="row-gap" style="gap:6px;">
        <button id="imp-ai-parse" type="button" class="qs-btn qs-btn--soft qs-btn--sm">${iconSvg("sparkles", 14)}<span>AI 智能识别</span></button>
        <button id="imp-ai-gen" type="button" class="qs-btn qs-btn--soft qs-btn--sm">${iconSvg("sparkles", 14)}<span>AI 一键出题</span></button>
      </div>
    </div>
  `;
  const bodyHtml = `
    <div class="split-workbench" style="height:100%;">
      <div class="split-col">
        <div class="workbench-pane-head">
          <div class="row-gap" style="gap:4px;">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-tool="autoFormat">一键整理格式</button>
            <div class="clean-menu-wrap" id="imp-clean-wrap">
              <button type="button" id="imp-clean-btn" class="qs-btn qs-btn--ghost qs-btn--sm">更多清洗 ▾</button>
              <div id="imp-clean-menu" class="dropdown-menu clean-menu" hidden>
                ${CLEAN_EXTRA_ITEMS.map(([k, lbl]) => `<button type="button" class="dropdown-item" data-tool="${k}">${lbl}</button>`).join("")}
              </div>
            </div>
          </div>
          <div class="row-gap" style="gap:4px;">
            <button type="button" id="imp-sample" class="qs-btn qs-btn--ghost qs-btn--sm">填入示例</button>
            <button type="button" id="imp-clear" class="qs-btn qs-btn--ghost qs-btn--sm">清空</button>
          </div>
        </div>
        <textarea id="imp-textarea" class="workbench-textarea" placeholder="在此粘贴任意格式试题文本，或从上方导入 Word / PDF / Excel / JSON 文件..."></textarea>
      </div>
      <div class="split-col">
        <div class="workbench-pane-head"><div id="imp-summary" class="row-gap"></div></div>
        <div id="imp-preview" class="preview-scroll"></div>
      </div>
    </div>
  `;
  return renderPaneHtml({ headClass: "qs-pane-head--stack", headHtml, bodyHtml });
};

const buildPreviewHtml = ({ questions, errors }, dryMap, previewLimit) => {
  if (!questions.length && !errors.length) {
    return `
      <div class="empty-state" style="margin:auto;">
        <div class="empty-state-icon">${iconSvg("note", 22)}</div>
        <strong style="font-size:0.875rem;">等待输入或导入试题</strong>
        <p class="muted-text" style="margin:0;">在左侧粘贴文本，或点上方导入 Word / PDF / Excel / JSON，此处实时校验并支持导前查重。</p>
      </div>
    `;
  }
  const errorHtml = errors.map((err) => `
    <div class="panel" style="padding:10px;border-color:var(--bad);background:var(--bad-soft);">
      <strong style="color:var(--bad);">第 ${err.index} 块错误：${escapeHtml(err.message)}</strong>
      <div class="muted-text">${escapeHtml(err.title)}</div>
    </div>
  `).join("");
  const shown = questions.slice(0, previewLimit);
  const cardsHtml = shown.map((q, idx) => {
    const dry = dryMap?.get(idx);
    return `
    <div class="panel" style="padding:10px;">
      <div class="row-gap" style="justify-content:space-between;">
        <div class="row-gap" style="gap:6px;">
          <span class="type-pill" data-qtype="${escapeHtml(q.type)}">${TYPE_LABELS[q.type] || "其他"}</span>
          ${dry ? (DRY_BADGES[dry.status] || "") : ""}
          ${dry?.reason && dry.status !== "create" ? `<span class="muted-text" style="font-size:0.72rem;">${escapeHtml(dry.reason)}</span>` : ""}
        </div>
        <div class="row-gap" style="gap:6px;">
          <span class="muted-text" style="font-size:0.75rem;">#${idx + 1}</span>
          <button type="button" class="btn ghost-danger tiny js-imp-drop" data-idx="${idx}" title="从本次导入剔除">剔除</button>
        </div>
      </div>
      <div style="font-weight:600;margin:6px 0;">${escapeHtml(q.title)}</div>
      ${String(q.type) === "9" ? `<div class="muted-text">🧪 交互实验：${escapeHtml(describeLabSpec(q))}</div>` : (q.options || []).map((o, i) => `<div class="muted-text">${LETTERS[i] || i + 1}. ${escapeHtml(o)}</div>`).join("")}
      <div style="margin-top:6px;color:var(--ok);font-weight:600;">答案：${escapeHtml((q.answers || []).join(" | "))}</div>
      ${q.analysis ? `<div class="muted-text" style="margin-top:4px;">解析：${escapeHtml(q.analysis)}</div>` : ""}
    </div>
  `;
  }).join("");
  const moreHtml = questions.length > previewLimit
    ? `<div style="text-align:center;padding:8px;"><button type="button" id="imp-show-more" class="btn ghost tiny">展开更多预览（剩余 ${questions.length - previewLimit} 题）</button></div>`
    : "";
  return errorHtml + cardsHtml + moreHtml;
};

export const renderImportView = (container, ctx) => {
  const { signal } = mountViewScope("import");
  const { banks, activeBankId, isAdmin, onRequireLogin, onRefreshBanks, onSelectBank } = ctx;
  const targetBank = banks.find((b) => b.id === activeBankId) || banks[0];
  if (!targetBank) return void (container.innerHTML = '<div class="panel"><p class="muted-text">请先在“题库中心”创建一个题库。</p></div>');

  container.innerHTML = buildImportShellHtml(banks, targetBank, isAdmin);
  const textarea = container.querySelector("#imp-textarea");
  const summaryEl = container.querySelector("#imp-summary");
  const previewEl = container.querySelector("#imp-preview");
  const chapterEl = container.querySelector("#imp-chapter");
  const bankEl = container.querySelector("#imp-bank");
  const submitBtn = container.querySelector("#imp-submit");
  const cleanMenu = container.querySelector("#imp-clean-menu");
  let parsed = { questions: [], errors: [] };
  let sourceMode = "text";
  let dryReport = null;
  let previewLimit = 80;

  const applyDefaultChapter = (res) => {
    const chap = chapterEl.value.trim();
    if (!chap) return res;
    return { ...res, questions: (res.questions || []).map((q) => (q.chapter ? q : { ...q, chapter: chap })) };
  };

  const renderPreview = (overrideResult = null, keepDry = false) => {
    if (!keepDry) dryReport = null;
    if (overrideResult) {
      sourceMode = "external";
      parsed = applyDefaultChapter(overrideResult);
      previewLimit = 80;
    } else if (sourceMode === "external") {
      parsed = applyDefaultChapter(parsed);
    } else {
      sourceMode = "text";
      parsed = parseExamTextDetailed(textarea.value, { chapter: chapterEl.value.trim() });
    }
    const { questions, errors } = parsed;
    const typeCounts = questions.reduce((acc, q) => { acc[q.type] = (acc[q.type] || 0) + 1; return acc; }, {});
    const countTags = Object.entries(typeCounts).map(([k, v]) => `<span class="type-pill" data-qtype="${escapeHtml(k)}">${TYPE_LABELS[k] || "其他"} ${v}</span>`).join("");
    const drySum = dryReport?.summary
      ? `<span class="badge ok">预检：新增 ${dryReport.summary.create} / 更新 ${dryReport.summary.update} / 跳过 ${dryReport.summary.skip}${dryReport.summary.invalid ? ` / 异常 ${dryReport.summary.invalid}` : ""}</span>`
      : "";
    summaryEl.innerHTML = `<span class="badge ok">识别 ${questions.length} 题</span>${errors.length ? `<span class="badge bad">错误 ${errors.length} 处</span>` : ""}${drySum}${countTags}`;
    if (isAdmin) submitBtn.textContent = `确认导入 (${questions.length})`;
    const dryMap = dryReport ? new Map((dryReport.items || []).map((it) => [it.index, it])) : null;
    previewEl.innerHTML = buildPreviewHtml(parsed, dryMap, previewLimit);
  };

  previewEl.addEventListener("click", (e) => {
    const dropBtn = e.target.closest(".js-imp-drop");
    if (dropBtn) {
      const idx = Number(dropBtn.dataset.idx);
      parsed.questions.splice(idx, 1);
      sourceMode = "external";
      renderPreview(parsed);
      return;
    }
    if (e.target.closest("#imp-show-more")) {
      previewLimit += 120;
      renderPreview(null, true);
    }
  });

  textarea.addEventListener("input", () => { sourceMode = "text"; renderPreview(); });
  chapterEl.addEventListener("input", () => renderPreview());
  container.querySelector("#imp-clean-btn").addEventListener("click", (e) => { e.stopPropagation(); cleanMenu.hidden = !cleanMenu.hidden; });
  container.addEventListener("click", (e) => { if (!cleanMenu.hidden && !e.target.closest("#imp-clean-wrap")) cleanMenu.hidden = true; }, { signal });
  container.querySelectorAll("[data-tool]").forEach((btn) => btn.addEventListener("click", () => {
    const fn = CLEAN_TOOLS[btn.dataset.tool];
    if (!fn) return;
    sourceMode = "text";
    textarea.value = fn(textarea.value);
    cleanMenu.hidden = true;
    renderPreview();
    showToast("已应用文本整理");
  }));
  container.querySelector("#imp-sample").addEventListener("click", () => { sourceMode = "text"; textarea.value = SAMPLE_TEXT; renderPreview(); });
  container.querySelector("#imp-clear").addEventListener("click", () => { sourceMode = "text"; textarea.value = ""; parsed = { questions: [], errors: [] }; renderPreview(); });

  container.querySelector("#imp-doc-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!isAdmin) return onRequireLogin();
    const name = file.name.toLowerCase();
    try {
      if (name.endsWith(".json")) {
        const json = JSON.parse(await file.text());
        if (signal.aborted) return;
        const items = Array.isArray(json) ? json : (Array.isArray(json.questions) ? json.questions : []);
        const valid = []; const errs = [];
        items.forEach((it, i) => {
          if (!String(it?.title || it?.question || "").trim() || !(Array.isArray(it?.answers) ? it.answers.length : it?.answer)) {
            errs.push({ index: i + 1, title: it?.title || `第 ${i + 1} 项`, message: "缺少题干或答案" });
          } else valid.push(it);
        });
        renderPreview({ questions: valid, errors: errs });
        showToast(`已从 JSON 解析 ${valid.length} 题${errs.length ? `（跳过异常 ${errs.length} 项）` : ""}`, "ok");
      } else {
        const endpoint = name.endsWith(".docx") ? "/api/parse/word" : (name.endsWith(".pdf") ? "/api/parse/pdf" : "/api/parse/excel");
        const res = await apiRequest(endpoint, { method: "POST", body: JSON.stringify({ base64: await fileToBase64(file), chapter: chapterEl.value.trim() }) });
        if (name.endsWith(".pdf") && res.rawText) textarea.value = res.rawText;
        renderPreview({ questions: res.questions || [], errors: res.errors || [] });
        showToast(`文档解析完成：${res.questions?.length || 0} 题${res.extractedImages ? `（已提取 ${res.extractedImages} 张配图）` : ""}`, "ok");
      }
    } catch (err) { showToast(err.message, "bad"); }
    e.target.value = "";
  });

  container.querySelector("#imp-dryrun")?.addEventListener("click", async () => {
    if (!parsed.questions.length) return showToast("当前没有待导入题目", "bad");
    try {
      dryReport = await apiRequest(`/api/banks/${encodeURIComponent(bankEl.value)}/import`, {
        method: "POST",
        body: JSON.stringify({ questions: parsed.questions, skipIfExists: container.querySelector("#imp-skip").checked, dryRun: true })
      });
      renderPreview(null, true);
      showToast(`查重预检完成：新增 ${dryReport.summary.create}，覆盖 ${dryReport.summary.update}，跳过 ${dryReport.summary.skip}`, "ok");
    } catch (err) { showToast(err.message, "bad"); }
  });

  container.querySelector("#imp-ai-parse").addEventListener("click", async () => {
    if (!isAdmin) return onRequireLogin();
    if (!textarea.value.trim()) return showToast("请先在左侧粘贴文本", "bad");
    showToast("AI 正在智能解析文本...");
    try {
      const res = await aiRequest("/api/ai/parse", { text: textarea.value });
      renderPreview({ questions: res.questions || [], errors: [] });
      showToast(`AI 解析成功：${res.questions?.length || 0} 题`, "ok");
    } catch (err) { showToast(err.message, "bad"); }
  });

  container.querySelector("#imp-ai-gen").addEventListener("click", async () => {
    if (!isAdmin) return onRequireLogin();
    const form = await openFormDialog({
      title: "AI 一键智能出题",
      fields: [
        { name: "topic", label: "出题主题", required: true, placeholder: "如：计算机网络 TCP 协议" },
        { name: "count", label: "生成题数（1-20）", type: "number", min: 1, max: 20, value: 5, required: true },
        { name: "typeHint", label: "指定题型偏好（可选）", placeholder: "如：全部单选 / 单选+简答" },
        { name: "difficulty", label: "目标难度", type: "select", value: "中等", options: ["简单", "中等", "困难"].map((d) => ({ value: d, label: d })) },
        { name: "sourceText", label: "指定教材/讲义片段（可选，留空按主题出题）", type: "textarea", placeholder: "可粘贴复习提纲片段让 AI 精准命题..." }
      ],
      submitText: "开始生成"
    });
    if (!form || !form.topic.trim()) return;
    showToast("AI 正在出题...");
    try {
      const res = await aiRequest("/api/ai/generate", {
        topic: form.topic.trim(), count: form.count,
        typeHint: form.typeHint || "", difficulty: form.difficulty || "中等", sourceText: form.sourceText || ""
      });
      renderPreview({ questions: res.questions || [], errors: [] });
      showToast(`AI 已生成 ${res.questions?.length || 0} 题，请点击确认导入`, "ok");
    } catch (err) { showToast(err.message, "bad"); }
  });

  submitBtn.addEventListener("click", async () => {
    if (!isAdmin) return onRequireLogin();
    if (!parsed.questions.length) return showToast("没有可导入的有效题目", "bad");
    try {
      const res = await apiRequest(`/api/banks/${encodeURIComponent(bankEl.value)}/import`, {
        method: "POST", body: JSON.stringify({ questions: parsed.questions, skipIfExists: container.querySelector("#imp-skip").checked })
      });
      showToast(res.msg || "导入完成", "ok");
      onSelectBank(bankEl.value);
      if (ctx.onRefreshBanksDataOnly) await ctx.onRefreshBanksDataOnly();
      else await onRefreshBanks();
    } catch (err) { showToast(err.message, "bad"); }
  });

  renderPreview();
};
