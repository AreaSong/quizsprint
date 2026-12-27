import { CLEAN_TOOLS, parseExamTextDetailed, SAMPLE_TEXT } from "../../../exam-parse.js";
import { aiRequest, apiRequest, escapeHtml, LETTERS, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { bindModalBackdropClose, openFormDialog, openStaticModal } from "../../ui/dialog.js";
import { bindActionMenus } from "../../ui/menu.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import {
  buildImportPreviewHtml,
  buildImportShellHtml,
  buildImportSubbarActionsHtml,
  buildImportSummaryHtml
} from "./import-helpers.js";
import { buildImportGuideModalHtml, createImportScrollSync } from "./import-paper-card.js";

const ALLOWED_EXT_RE = /\.(docx|pdf|xlsx|xls|csv|json|txt|md)$/i;
const TEMPLATE_PATHS = {
  docx: "/api/template.docx",
  xlsx: "/api/template.xlsx",
  csv: "/api/template.csv",
  json: "/api/template.json",
  txt: "/api/template.txt"
};

const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ""));
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

const triggerTemplateDownload = (kind) => {
  const a = document.createElement("a");
  a.href = TEMPLATE_PATHS[kind] || TEMPLATE_PATHS.xlsx;
  a.click();
};

const sanitizeQuestionsForUpload = (list) => list.map(({ _lineStart, _lineEnd, ...q }) => q);

const renderNoBankHtml = () => renderPaneHtml({
  bodyHtml: renderEmptyStateHtml({
    icon: "book",
    title: "暂无可导入的目标题库",
    desc: "请先在「题库中心」创建一个题库，再进入批量导题。",
    actionHtml: '<button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-route="banks">前往题库中心</button>'
  })
});

export const renderImportView = (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("import");
  const { banks, activeBankId, isAdmin, isSubjectManager, managedSubjectIds = [], onRequireLogin, onRefreshBanks, onSelectBank, onNavigate, adminSubbarActions } = ctx;
  const managedSet = new Set(managedSubjectIds);
  const visibleBanks = isAdmin ? banks : (isSubjectManager ? banks.filter((b) => b.subjectId && managedSet.has(b.subjectId)) : banks);
  const canImport = Boolean(isAdmin || (isSubjectManager && visibleBanks.length > 0));
  const targetBank = visibleBanks.find((b) => b.id === activeBankId) || visibleBanks[0];
  if (!targetBank) return void (container.innerHTML = renderNoBankHtml());

  const hasSubbarSlot = Boolean(adminSubbarActions);
  container.innerHTML = buildImportShellHtml(visibleBanks, targetBank, canImport, hasSubbarSlot);
  if (hasSubbarSlot) {
    adminSubbarActions.innerHTML = buildImportSubbarActionsHtml(visibleBanks, targetBank, canImport);
    onCleanup(() => { adminSubbarActions.innerHTML = ""; });
  }
  const actionHost = hasSubbarSlot ? adminSubbarActions : container;

  const textarea = container.querySelector("#imp-textarea");
  const rightHeadEl = container.querySelector("#imp-right-head");
  const resultBar = container.querySelector("#imp-result-bar");
  const previewEl = container.querySelector("#imp-preview");
  const sourceBar = container.querySelector("#imp-source-bar");
  const dropZone = container.querySelector("#imp-drop-zone");
  const guideModal = container.querySelector("#imp-guide-modal");
  const chapterEl = container.querySelector("#imp-chapter");
  const skipEl = container.querySelector("#imp-skip");
  const bankEl = actionHost.querySelector("#imp-bank");
  const dryBtn = actionHost.querySelector("#imp-dryrun");
  const submitBtn = actionHost.querySelector("#imp-submit");
  const scrollSync = createImportScrollSync(textarea, previewEl, { signal, onCleanup });

  let parsed = { questions: [], errors: [] };
  let sourceMode = "text";
  let sourceMeta = null;
  let dryReport = null;
  let filterMode = "all";
  let viewMode = "paper";
  let expandedAll = false;
  let previewLimit = 80;
  let busy = false;
  let parseDebounceTimer = null;
  onCleanup(() => { clearTimeout(parseDebounceTimer); });

  const applyDefaultChapter = (res) => {
    const chap = chapterEl.value.trim();
    if (!chap) return res;
    return { ...res, questions: (res.questions || []).map((q) => (q.chapter ? q : { ...q, chapter: chap })) };
  };

  const syncSourceBar = () => {
    if (!sourceBar) return;
    if (sourceMode !== "external" || !sourceMeta) {
      animateOutAndHide(sourceBar, { timeoutMs: 120, onDone: () => { if (sourceBar.hidden) sourceBar.innerHTML = ""; } });
      return;
    }
    const extra = sourceMeta.images ? ` · 含 ${sourceMeta.images} 张配图` : "";
    const warnHint = sourceMeta.label.includes("微调") ? ' <span class="muted-text">（修改左侧原文将重新解析）</span>' : "";
    showAnimated(sourceBar);
    sourceBar.innerHTML = `
      <span class="import-source-text">当前预览来源：<strong>${escapeHtml(sourceMeta.label)}</strong>（${parsed.questions.length} 题${extra}）${warnHint}</span>
      <button type="button" id="imp-exit-external" class="qs-btn qs-btn--ghost qs-btn--sm">切回左侧原文</button>
    `;
  };

  const syncActionButtons = () => {
    const cnt = parsed.questions.length;
    if (dryBtn) dryBtn.disabled = busy || cnt === 0;
    if (submitBtn) {
      submitBtn.disabled = canImport && (busy || cnt === 0);
      submitBtn.textContent = canImport ? (busy ? "导入中..." : `确认导入 (${cnt})`) : "登录后导入";
    }
  };

  const hideResultBar = () => {
    if (!resultBar) return;
    animateOutAndHide(resultBar, { timeoutMs: 120, onDone: () => { if (resultBar.hidden) resultBar.innerHTML = ""; } });
  };

  const renderPreview = (overrideResult = null, { keepDry = false, meta = undefined, preserveScroll = false } = {}) => {
    if (parseDebounceTimer) { clearTimeout(parseDebounceTimer); parseDebounceTimer = null; }
    const prevScroll = preserveScroll ? previewEl.scrollTop : 0;
    if (!keepDry) {
      dryReport = null;
      if (!["all", "errors"].includes(filterMode)) filterMode = "all";
    }
    if (overrideResult) {
      sourceMode = "external";
      if (meta !== undefined) sourceMeta = meta;
      parsed = applyDefaultChapter(overrideResult);
      if (!preserveScroll) previewLimit = 80;
    } else if (sourceMode === "external") {
      parsed = applyDefaultChapter(parsed);
    } else {
      sourceMode = "text";
      sourceMeta = null;
      parsed = parseExamTextDetailed(textarea.value, { chapter: chapterEl.value.trim() });
    }
    if (filterMode === "errors" && !parsed.errors.length) filterMode = "all";
    syncSourceBar();
    syncActionButtons();
    rightHeadEl.innerHTML = buildImportSummaryHtml(parsed, dryReport, filterMode, viewMode, expandedAll);
    const dryMap = dryReport ? new Map((dryReport.items || []).map((it) => [it.index, it])) : null;
    const canJumpSource = Boolean(textarea.value.trim());
    previewEl.innerHTML = buildImportPreviewHtml(parsed, dryMap, { filterMode, viewMode, previewLimit, expandedAll, canJumpSource });
    if (preserveScroll) previewEl.scrollTop = prevScroll;
  };

  const markManualAdjusted = () => {
    hideResultBar();
    if (!sourceMeta) sourceMeta = { label: "已手动微调预览", images: 0 };
    else if (!sourceMeta.label.includes("已微调")) sourceMeta = { ...sourceMeta, label: `${sourceMeta.label}（已微调）` };
    sourceMode = "external";
  };

  const handleImportFile = async (file) => {
    if (!file) return;
    if (!isAdmin) return onRequireLogin();
    hideResultBar();
    const name = file.name.toLowerCase();
    if (!ALLOWED_EXT_RE.test(name)) return showToast("仅支持 .docx / .pdf / .xlsx / .xls / .csv / .json / .txt / .md 文件", "bad");
    showToast(`正在解析「${file.name}」...`);
    try {
      if (name.endsWith(".txt") || name.endsWith(".md")) {
        const txt = await file.text();
        if (signal.aborted) return;
        sourceMode = "text"; sourceMeta = null;
        textarea.value = txt;
        renderPreview();
        showToast(`已载入文本文件「${file.name}」，识别 ${parsed.questions.length} 题`, "ok");
        return;
      }
      if (name.endsWith(".json")) {
        const json = JSON.parse(await file.text());
        if (signal.aborted) return;
        const items = Array.isArray(json) ? json : (Array.isArray(json.questions) ? json.questions : []);
        const valid = []; const errs = [];
        items.forEach((it, i) => {
          if (!String(it?.title || it?.question || "").trim() || !(Array.isArray(it?.answers) ? it.answers.length : it?.answer)) {
            errs.push({ index: i + 1, title: it?.title || `第 ${i + 1} 项`, message: "缺少题干或答案" });
          } else {
            const { _lineStart, _lineEnd, ...cleanItem } = it && typeof it === "object" ? it : {};
            valid.push(cleanItem);
          }
        });
        renderPreview({ questions: valid, errors: errs }, { meta: { label: file.name, images: 0 } });
        showToast(`已从 JSON 解析 ${valid.length} 题${errs.length ? `（跳过异常 ${errs.length} 项）` : ""}`, "ok");
        return;
      }
      const endpoint = name.endsWith(".docx") ? "/api/parse/word" : (name.endsWith(".pdf") ? "/api/parse/pdf" : "/api/parse/excel");
      const base64 = await fileToBase64(file);
      if (signal.aborted) return;
      const res = await apiRequest(endpoint, { method: "POST", body: JSON.stringify({ base64, chapter: chapterEl.value.trim() }), signal });
      if (signal.aborted) return;
      if (name.endsWith(".pdf") && res.rawText) textarea.value = res.rawText;
      renderPreview({ questions: res.questions || [], errors: res.errors || [] }, { meta: { label: file.name, images: Number(res.extractedImages || 0) } });
      showToast(`文档解析完成：${res.questions?.length || 0} 题${res.extractedImages ? `（已提取 ${res.extractedImages} 张配图）` : ""}`, "ok");
    } catch (err) {
      if (!signal.aborted) showToast(err.message || "文档解析失败", "bad");
    }
  };

  const openQuickEditQuestion = async (idx) => {
    const q = parsed.questions[idx];
    if (!q) return;
    const t = String(q.type);
    const ansInit = ["4", "6", "9"].includes(t) ? (q.answers || []).join("\n\n") : (["7", "8"].includes(t) ? (q.answers || []).join("\n") : (q.answers || []).join(" | "));
    const form = await openFormDialog({
      title: `微调第 ${idx + 1} 题（入库前修改）`,
      fields: [
        { name: "title", label: "题干", type: "textarea", value: q.title || "", required: true },
        { name: "options", label: "选项（每行一项，非选择题留空）", type: "textarea", value: (q.options || []).join("\n") },
        { name: "answers", label: "正确答案（多选/填空用 | 分隔，排序/配对每行一项）", type: "textarea", value: ansInit, required: true },
        { name: "analysis", label: "解析（可选）", type: "textarea", value: q.analysis || "" },
        { name: "chapter", label: "章节（可选）", value: q.chapter || "" },
        { name: "difficulty", label: "难度", type: "select", value: q.difficulty || "中等", options: ["简单", "中等", "困难"].map((d) => ({ value: d, label: d })) }
      ],
      submitText: "应用修改"
    });
    if (!form || signal.aborted) return;
    const nextOpts = form.options.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const rawAns = form.answers.trim();
    const nextAns = ["4", "6", "9"].includes(t) ? [rawAns] : (["7", "8"].includes(t) ? rawAns.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : rawAns.split("|").map((s) => s.trim()).filter(Boolean));
    parsed.questions[idx] = { ...q, title: form.title.trim(), options: nextOpts, answers: nextAns, analysis: form.analysis.trim(), chapter: form.chapter.trim(), difficulty: form.difficulty || "中等" };
    markManualAdjusted();
    renderPreview(parsed, { preserveScroll: true });
    showToast(`已更新第 ${idx + 1} 题`, "ok");
  };

  bindActionMenus(container, {
    signal,
    onSelect: ({ menuId, value }) => {
      if (menuId === "imp-tpl") return triggerTemplateDownload(value);
      if (menuId === "imp-clean") {
        const fn = CLEAN_TOOLS[value];
        if (!fn) return;
        hideResultBar(); sourceMode = "text"; sourceMeta = null;
        textarea.value = fn(textarea.value);
        renderPreview();
        showToast("已应用文本整理");
      }
    }
  });

  rightHeadEl.addEventListener("click", (e) => {
    const fBtn = e.target.closest("[data-imp-filter]");
    if (fBtn) { filterMode = fBtn.dataset.impFilter || "all"; renderPreview(null, { keepDry: true }); return; }
    const vBtn = e.target.closest("[data-imp-view]");
    if (vBtn) { viewMode = vBtn.dataset.impView === "compact" ? "compact" : "paper"; renderPreview(null, { keepDry: true }); return; }
    if (e.target.closest("#imp-toggle-expand")) { expandedAll = !expandedAll; renderPreview(null, { keepDry: true }); }
  }, { signal });

  previewEl.addEventListener("click", (e) => {
    const jumpEl = e.target.closest(".js-imp-jump-line");
    if (jumpEl) {
      scrollSync.jumpToLines(jumpEl.dataset.lineStart, jumpEl.dataset.lineEnd);
      return;
    }
    const editBtn = e.target.closest(".js-imp-edit");
    if (editBtn) { e.preventDefault(); e.stopPropagation(); openQuickEditQuestion(Number(editBtn.dataset.idx)); return; }
    const dropBtn = e.target.closest(".js-imp-drop");
    if (dropBtn) {
      e.preventDefault(); e.stopPropagation();
      parsed.questions.splice(Number(dropBtn.dataset.idx), 1);
      markManualAdjusted();
      renderPreview(parsed, { preserveScroll: true });
      return;
    }
    const optBtn = e.target.closest("[data-imp-opt-idx]");
    if (optBtn) {
      const idx = Number(optBtn.dataset.impOptIdx);
      const q = parsed.questions[idx];
      if (!q) return;
      const t = String(q.type);
      if (t === "3") {
        q.answers = [optBtn.dataset.impVal || "正确"];
      } else {
        const oi = Number(optBtn.dataset.impOptOi);
        const optText = String(q.options?.[oi] || "").trim();
        if (!optText) return;
        if (t === "0") {
          q.answers = [optText];
        } else {
          const cur = (q.answers || []).map((a) => {
            const up = String(a).trim().toUpperCase();
            const li = LETTERS.indexOf(up);
            return li >= 0 && q.options?.[li] ? String(q.options[li]).trim() : String(a).trim();
          }).filter(Boolean);
          const next = cur.includes(optText) ? cur.filter((x) => x !== optText) : [...cur, optText];
          if (!next.length) return showToast("至少保留一个正确答案", "bad");
          q.answers = next;
        }
      }
      markManualAdjusted();
      renderPreview(parsed, { preserveScroll: true });
      return;
    }
    if (e.target.closest("#imp-show-more")) { previewLimit += 120; renderPreview(null, { keepDry: true, preserveScroll: true }); }
  }, { signal });

  previewEl.addEventListener("change", (e) => {
    const sel = e.target.closest("[data-imp-type-idx]");
    if (!sel) return;
    const idx = Number(sel.dataset.impTypeIdx);
    const q = parsed.questions[idx];
    if (!q) return;
    q.type = sel.value;
    if (q.type === "0" && (q.answers || []).length > 1) q.answers = [q.answers[0]];
    if (q.type === "3") { q.options = ["正确", "错误"]; if (!["正确", "错误"].includes(q.answers?.[0])) q.answers = ["正确"]; }
    markManualAdjusted();
    renderPreview(parsed, { preserveScroll: true });
  }, { signal });

  sourceBar?.addEventListener("click", (e) => {
    if (!e.target.closest("#imp-exit-external")) return;
    hideResultBar(); sourceMode = "text"; sourceMeta = null; renderPreview();
  }, { signal });

  resultBar?.addEventListener("click", (e) => {
    if (e.target.closest("#imp-res-clear")) {
      hideResultBar(); sourceMode = "text"; sourceMeta = null; textarea.value = ""; parsed = { questions: [], errors: [] }; filterMode = "all"; renderPreview();
    } else if (e.target.closest("#imp-res-manage")) {
      onSelectBank?.(bankEl.value);
      onNavigate?.("manage");
    } else if (e.target.closest("#imp-res-close")) {
      hideResultBar();
    }
  }, { signal });

  const closeGuideDom = () => { if (guideModal) { guideModal.hidden = true; guideModal.innerHTML = ""; } };
  let closeGuide = closeGuideDom;
  container.querySelector("#imp-guide")?.addEventListener("click", () => {
    if (!guideModal) return;
    guideModal.innerHTML = buildImportGuideModalHtml();
    openStaticModal(guideModal);
    closeGuide = bindModalBackdropClose(guideModal, closeGuideDom, { signal });
  }, { signal });
  guideModal?.addEventListener("click", (e) => { if (e.target.closest("[data-modal-close]")) closeGuide(); }, { signal });

  const flushPendingPreview = () => {
    if (parseDebounceTimer) { clearTimeout(parseDebounceTimer); parseDebounceTimer = null; renderPreview(); }
  };
  const schedulePreview = () => {
    clearTimeout(parseDebounceTimer);
    parseDebounceTimer = setTimeout(() => { parseDebounceTimer = null; if (!signal.aborted) renderPreview(); }, 160);
  };
  textarea.addEventListener("input", () => { hideResultBar(); sourceMode = "text"; sourceMeta = null; schedulePreview(); }, { signal });
  chapterEl.addEventListener("input", schedulePreview, { signal });
  skipEl?.addEventListener("change", () => { if (dryReport) renderPreview(); }, { signal });
  bankEl?.addEventListener("change", () => { onSelectBank?.(bankEl.value); if (dryReport) renderPreview(); }, { signal });

  container.querySelector('[data-tool="autoFormat"]')?.addEventListener("click", () => {
    hideResultBar(); sourceMode = "text"; sourceMeta = null;
    textarea.value = CLEAN_TOOLS.autoFormat(textarea.value);
    renderPreview();
    showToast("已一键整理格式");
  }, { signal });
  container.querySelector("#imp-sample")?.addEventListener("click", () => { hideResultBar(); sourceMode = "text"; sourceMeta = null; textarea.value = SAMPLE_TEXT; renderPreview(); }, { signal });
  container.querySelector("#imp-clear")?.addEventListener("click", () => {
    hideResultBar(); sourceMode = "text"; sourceMeta = null; textarea.value = ""; parsed = { questions: [], errors: [] }; filterMode = "all"; renderPreview();
  }, { signal });

  container.querySelector("#imp-doc-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    await handleImportFile(file);
  }, { signal });

  let dragDepth = 0;
  dropZone?.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth += 1; dropZone.classList.add("is-dragover"); }, { signal });
  dropZone?.addEventListener("dragover", (e) => { e.preventDefault(); }, { signal });
  dropZone?.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropZone.classList.remove("is-dragover"); }, { signal });
  dropZone?.addEventListener("drop", async (e) => {
    e.preventDefault(); dragDepth = 0; dropZone.classList.remove("is-dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) await handleImportFile(file);
  }, { signal });

  dryBtn?.addEventListener("click", async () => {
    flushPendingPreview();
    if (!parsed.questions.length || busy) return showToast("当前没有待导入题目", "bad");
    busy = true; syncActionButtons();
    try {
      dryReport = await apiRequest(`/api/banks/${encodeURIComponent(bankEl.value)}/import`, {
        method: "POST",
        body: JSON.stringify({ questions: sanitizeQuestionsForUpload(parsed.questions), skipIfExists: Boolean(skipEl?.checked), dryRun: true }),
        signal
      });
      if (signal.aborted) return;
      renderPreview(null, { keepDry: true });
      showToast(`查重预检完成：新增 ${dryReport.summary.create}，覆盖 ${dryReport.summary.update}，跳过 ${dryReport.summary.skip}`, "ok");
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    } finally {
      if (!signal.aborted) { busy = false; syncActionButtons(); }
    }
  }, { signal });

  container.querySelector("#imp-ai-parse")?.addEventListener("click", async () => {
    if (!canImport) return onRequireLogin();
    if (!textarea.value.trim()) return showToast("请先在左侧粘贴文本", "bad");
    hideResultBar();
    showToast("AI 正在智能解析文本...");
    try {
      const res = await aiRequest("/api/ai/parse", { text: textarea.value });
      if (signal.aborted) return;
      renderPreview({ questions: res.questions || [], errors: [] }, { meta: { label: "AI 智能识别结果", images: 0 } });
      showToast(`AI 解析成功：${res.questions?.length || 0} 题`, "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });

  container.querySelector("#imp-ai-gen")?.addEventListener("click", async () => {
    if (!canImport) return onRequireLogin();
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
    if (!form || !form.topic.trim() || signal.aborted) return;
    hideResultBar();
    showToast("AI 正在出题...");
    try {
      const res = await aiRequest("/api/ai/generate", {
        topic: form.topic.trim(), count: form.count,
        typeHint: form.typeHint || "", difficulty: form.difficulty || "中等", sourceText: form.sourceText || ""
      });
      if (signal.aborted) return;
      renderPreview({ questions: res.questions || [], errors: [] }, { meta: { label: `AI 出题：${form.topic.trim()}`, images: 0 } });
      showToast(`AI 已生成 ${res.questions?.length || 0} 题，请核对后点击确认导入`, "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });

  submitBtn?.addEventListener("click", async () => {
    if (!canImport) return onRequireLogin();
    flushPendingPreview();
    if (!parsed.questions.length || busy) return showToast("没有可导入的有效题目", "bad");
    busy = true; syncActionButtons();
    try {
      const res = await apiRequest(`/api/banks/${encodeURIComponent(bankEl.value)}/import`, {
        method: "POST",
        body: JSON.stringify({ questions: sanitizeQuestionsForUpload(parsed.questions), skipIfExists: Boolean(skipEl?.checked) }),
        signal
      });
      if (signal.aborted) return;
      showToast(res.msg || "导入完成", "ok");
      onSelectBank?.(bankEl.value);
      dryReport = null;
      if (resultBar) {
        showAnimated(resultBar);
        resultBar.innerHTML = `
          <span class="import-result-text">✓ ${escapeHtml(res.msg || "导入完成")}</span>
          <div class="row-gap" style="gap:6px;flex:none;">
            <button type="button" id="imp-res-manage" class="qs-btn qs-btn--primary qs-btn--sm">去试题管理查看</button>
            <button type="button" id="imp-res-clear" class="qs-btn qs-btn--ghost qs-btn--sm">清空待导入区</button>
            <button type="button" id="imp-res-close" class="qs-btn qs-btn--ghost qs-btn--sm" title="关闭提示" aria-label="关闭提示">×</button>
          </div>
        `;
      }
      if (ctx.onRefreshBanksDataOnly) {
        const latest = await ctx.onRefreshBanksDataOnly();
        if (latest?.banks) ctx.banks = latest.banks;
      } else await onRefreshBanks?.();
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    } finally {
      if (!signal.aborted) { busy = false; syncActionButtons(); }
    }
  }, { signal });

  renderPreview();
};
