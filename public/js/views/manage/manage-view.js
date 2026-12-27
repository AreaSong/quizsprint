import { aiRequest, apiRequest, downloadBankFileSafe, escapeHtml, fetchBankQuestionsSafe, showToast, TYPE_LABELS } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { bindActionMenus } from "../../ui/menu.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { buildManageShellHtml, buildManageSubbarActionsHtml, buildQuestionListHtml, computeManageMetrics, filterManageQuestions, renderManageDetailBodyHtml } from "./manage-helpers.js";
import { openBankQualityModal } from "./manage-quality-modal.js";
import { openQuestionEditorModal } from "./question-editor-modal.js";
import { renderCatalogManagePanel } from "./catalog-manage-panel.js";

const renderNoBankHtml = () => renderPaneHtml({
  bodyHtml: renderEmptyStateHtml({
    icon: "book",
    title: "暂无可管理的题库",
    desc: "请先在「题库中心」选择或创建一个题库，再进入试题管理。",
    actionHtml: '<button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-route="banks">前往题库中心</button>'
  })
});

export const renderManageView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("manage");
  const { activeBankId, banks, isAdmin, managedSubjectIds = [], onRequireLogin, onSelectBank, adminSubbarActions, routeParams } = ctx;
  if (routeParams?.tab === "catalog" && isAdmin) {
    if (adminSubbarActions) adminSubbarActions.innerHTML = "";
    return renderCatalogManagePanel(container, ctx, {
      signal,
      onSwitchToQuestions: () => ctx.onNavigate?.("manage")
    });
  }
  const bank = banks.find((b) => b.id === activeBankId) || banks[0];
  if (!bank) return void (container.innerHTML = renderNoBankHtml());
  const canEditBank = Boolean(isAdmin || (bank.subjectId && managedSubjectIds.includes(bank.subjectId)));

  let questions = [];
  try {
    questions = (await fetchBankQuestionsSafe(bank.id)).questions || [];
  } catch (err) {
    if (signal.aborted) return;
    container.innerHTML = renderPaneHtml({
      bodyHtml: renderEmptyStateHtml({ icon: "lock", title: "无法读取题库试题", desc: err.message || "加载失败" })
    });
    return;
  }
  if (signal.aborted) return;

  const state = { type: "", chapter: "", quality: "", keyword: "", dupOnly: false, expandedAll: false, page: 1, pageSize: 30, selectedIds: new Set(), brokenImageIds: new Set() };
  const hasSubbarSlot = Boolean(adminSubbarActions);
  container.innerHTML = buildManageShellHtml(bank, banks, canEditBank, hasSubbarSlot, isAdmin);
  if (hasSubbarSlot) {
    adminSubbarActions.innerHTML = buildManageSubbarActionsHtml(bank, banks, canEditBank, isAdmin);
    onCleanup(() => { adminSubbarActions.innerHTML = ""; });
  }
  const actionHost = hasSubbarSlot ? adminSubbarActions : container;

  actionHost.querySelector("#btn-open-catalog")?.addEventListener("click", () => ctx.onNavigate?.("manage", { tab: "catalog" }), { signal });
  const chapterSel = container.querySelector("#f-chapter");
  const typeSel = container.querySelector("#f-type");
  const qualitySel = container.querySelector("#f-quality");
  const kwInput = container.querySelector("#f-kw");
  const listEl = container.querySelector("#m-list");
  const footEl = container.querySelector("#m-foot");
  const chkAll = container.querySelector("#chk-all");
  const batchBar = container.querySelector("#m-batch-bar");
  const modal = container.querySelector("#edit-modal");
  const dupBtn = container.querySelector("#btn-dup-check");
  const noAnaBtn = container.querySelector("#btn-noana-check");
  const resetBtn = container.querySelector("#btn-reset-filters");
  const expandBtn = container.querySelector("#btn-toggle-expand");
  let currentFiltered = [];
  let currentPageItems = [];
  let listController = null;
  signal.addEventListener("abort", () => listController?.abort(), { once: true });

  const getBankChapters = () => [...new Set(questions.map((q) => q.chapter).filter(Boolean))];
  const syncChapters = () => {
    const chapters = getBankChapters();
    if (state.chapter && !chapters.includes(state.chapter)) state.chapter = "";
    chapterSel.innerHTML = `<option value="">全部章节</option>${chapters.map((c) => `<option value="${escapeHtml(c)}" ${state.chapter === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}`;
  };

  const syncSelectionUi = (syncRows = false) => {
    if (syncRows && listEl) {
      listEl.querySelectorAll(".manage-item").forEach((row) => {
        const chk = row.querySelector(".row-chk");
        if (chk) chk.checked = state.selectedIds.has(row.dataset.qid);
      });
    }
    if (chkAll) {
      const selOnPage = currentPageItems.filter(({ q }) => state.selectedIds.has(q.id)).length;
      chkAll.checked = currentPageItems.length > 0 && selOnPage === currentPageItems.length;
      chkAll.indeterminate = selOnPage > 0 && selOnPage < currentPageItems.length;
    }
    const showBatch = Boolean(canEditBank && state.selectedIds.size > 0);
    if (batchBar) {
      if (showBatch) showAnimated(batchBar);
      else animateOutAndHide(batchBar, { timeoutMs: 120 });
    }
    footEl?.classList.toggle("has-batch", showBatch);
    const selCntEl = container.querySelector("#m-sel-cnt");
    if (selCntEl) selCntEl.textContent = String(state.selectedIds.size);
  };

  let cachedQuestionsRef = null;
  let cachedMetrics = null;
  let kwDebounceTimer = null;
  onCleanup(() => { clearTimeout(kwDebounceTimer); });

  const renderListPart = () => {
    if (cachedQuestionsRef !== questions || !cachedMetrics) {
      syncChapters();
      cachedMetrics = computeManageMetrics(questions);
      cachedQuestionsRef = questions;
    }
    const { dupMap, dupCount, noAnalysisCount } = cachedMetrics;
    currentFiltered = filterManageQuestions(questions, state, dupMap, cachedMetrics);

    const hasFilter = Boolean(state.type || state.chapter || state.quality || state.keyword.trim() || state.dupOnly);
    const totalPages = Math.max(1, Math.ceil(currentFiltered.length / state.pageSize));
    state.page = Math.min(state.page, totalPages);
    const startIdx = (state.page - 1) * state.pageSize;
    currentPageItems = currentFiltered.slice(startIdx, startIdx + state.pageSize);

    if (dupBtn) {
      dupBtn.hidden = dupCount === 0 && !state.dupOnly;
      dupBtn.textContent = `重复题 ${dupCount}`;
      dupBtn.classList.toggle("qs-btn--soft", state.dupOnly);
      dupBtn.classList.toggle("qs-btn--ghost", !state.dupOnly);
    }
    if (noAnaBtn) {
      const noAnaOn = state.quality === "no_analysis";
      noAnaBtn.hidden = noAnalysisCount === 0 && !noAnaOn;
      noAnaBtn.textContent = `缺解析 ${noAnalysisCount}`;
      noAnaBtn.classList.toggle("qs-btn--soft", noAnaOn);
      noAnaBtn.classList.toggle("qs-btn--ghost", !noAnaOn);
    }
    if (resetBtn) resetBtn.hidden = !hasFilter;
    if (expandBtn) expandBtn.textContent = state.expandedAll ? "全部收起" : "全部展开";

    listController?.abort();
    listController = new AbortController();
    listEl.innerHTML = buildQuestionListHtml(currentPageItems, state.selectedIds, canEditBank, state.keyword, state.expandedAll, questions.length);
    listEl.querySelectorAll(".manage-chk-hit").forEach((el) => {
      el.addEventListener("click", (e) => e.stopPropagation(), { signal: listController.signal });
    });
    syncSelectionUi(false);
    const countText = hasFilter ? `匹配 ${currentFiltered.length} / ${questions.length} 题` : `共 ${questions.length} 题`;
    container.querySelector("#m-page-info").textContent = `${countText}（第 ${state.page} / ${totalPages} 页）`;
    container.querySelector("#pg-prev").disabled = state.page <= 1;
    container.querySelector("#pg-next").disabled = state.page >= totalPages;
  };

  const reloadQuestions = async () => {
    questions = (await fetchBankQuestionsSafe(bank.id, { fresh: true })).questions || [];
    if (signal.aborted) return;
    const latest = await ctx.onRefreshBanksDataOnly?.();
    if (latest?.banks) ctx.banks = latest.banks;
    if (latest?.subjects) ctx.subjects = latest.subjects;
    if (signal.aborted) return;
    renderListPart();
  };

  const runBatch = async (payload, okMsg) => {
    try {
      await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/questions/batch`, {
        method: "POST",
        body: JSON.stringify({ ids: [...state.selectedIds], ...payload })
      });
      if (signal.aborted) return;
      state.selectedIds.clear();
      showToast(okMsg, "ok");
      await reloadQuestions();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };

  const runQualityCheck = async () => {
    try {
      const report = await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/quality-check`);
      if (signal.aborted) return;
      state.brokenImageIds = new Set(report.ids?.brokenImage || []);
      openBankQualityModal(report, {
        onFilter: (key) => {
          state.type = "";
          state.chapter = "";
          state.keyword = "";
          if (typeSel) typeSel.value = "";
          if (chapterSel) chapterSel.value = "";
          if (kwInput) kwInput.value = "";
          if (key === "duplicate") {
            state.dupOnly = true;
            state.quality = "";
          } else {
            state.dupOnly = false;
            state.quality = key;
          }
          if (qualitySel) qualitySel.value = state.quality;
          state.page = 1;
          renderListPart();
        },
        onDedup: runDedupAuto,
        onAiFill: runAiFillAna,
        onCleanBrokenImages: async () => {
          const ok = await openConfirmDialog({
            title: "一键清理失效图片引用",
            message: `确定从当前题库的 ${report.summary?.brokenImage || 0} 道题中剥离所有已丢失的 /uploads/ 图片引用吗？（不影响正常存在的图片）`,
            confirmText: "确认清理",
            danger: true
          });
          if (!ok || signal.aborted) return;
          try {
            const done = await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/quality-check/clean-broken-images`, { method: "POST" });
            if (signal.aborted) return;
            state.brokenImageIds.clear();
            showToast(`已清理 ${done.cleanedQuestions} 题共 ${done.removedRefs} 处失效图片引用`, "ok");
            await reloadQuestions();
          } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
        }
      });
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    }
  };

  const runDedupAuto = async () => {
    try {
      const preview = await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/deduplicate`, { method: "POST", body: JSON.stringify({ dryRun: true }) });
      if (signal.aborted) return;
      if (!preview.removableCount) return showToast("当前题库未发现同题型重复题", "ok");
      const ok = await openConfirmDialog({
        title: "一键智能去重",
        message: `检测到 ${preview.groupCount} 组重复题，可清理 ${preview.removableCount} 道冗余副本（自动保留有解析、有配图、内容最完整的一条）。确定执行去重吗？`,
        confirmText: `清理 ${preview.removableCount} 题`,
        danger: true
      });
      if (!ok || signal.aborted) return;
      const done = await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/deduplicate`, { method: "POST", body: JSON.stringify({ dryRun: false }) });
      if (signal.aborted) return;
      showToast(`已自动清理 ${done.removed} 道重复题`, "ok");
      await reloadQuestions();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };

  const runAiFillAna = async () => {
    const ids = [...state.selectedIds];
    const noAnaCnt = questions.filter((q) => !String(q.analysis || "").trim()).length;
    if (!ids.length && !noAnaCnt) return showToast("当前题库所有题目均已有解析", "ok");
    const ok = await openConfirmDialog({
      title: "AI 批量补全缺失解析",
      message: ids.length
        ? `将使用本地 AI 为已勾选的前 ${Math.min(5, ids.length)} 题生成解析并保存。确认继续？`
        : `将使用本地 AI 为题库内缺失解析的前 ${Math.min(5, noAnaCnt)} 题自动补全解析。确认继续？`,
      confirmText: "开始生成"
    });
    if (!ok || signal.aborted) return;
    showToast("AI 正在批量生成解析，请稍候...");
    try {
      const res = await aiRequest(`/api/banks/${encodeURIComponent(bank.id)}/ai-fill-analysis`, { ids, limit: 5 });
      if (signal.aborted) return;
      const failCnt = Number(res.failed || 0);
      showToast(`解析补全完成：成功 ${res.filled}/${res.total} 题${failCnt ? `，失败 ${failCnt} 题` : ""}`, res.filled > 0 ? "ok" : "bad");
      await reloadQuestions();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };

  const runClearBank = async () => {
    if (!questions.length) return showToast("当前题库已为空");
    const ok = await openConfirmDialog({
      title: "清空题库试题",
      message: `确定永久删除「${bank.name}」内的全部 ${questions.length} 道试题吗？此操作不可恢复。`,
      confirmText: "确认清空",
      danger: true
    });
    if (!ok || signal.aborted) return;
    try {
      await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/questions/batch`, {
        method: "POST",
        body: JSON.stringify({ action: "delete", ids: questions.map((q) => q.id) })
      });
      if (signal.aborted) return;
      state.selectedIds.clear();
      showToast("已清空当前题库全部试题", "ok");
      await reloadQuestions();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };

  actionHost.querySelector("#m-bank-select")?.addEventListener("change", (e) => {
    onSelectBank?.(e.target.value);
    renderManageView(container, { ...ctx, activeBankId: e.target.value });
  }, { signal });
  typeSel?.addEventListener("change", (e) => { state.type = e.target.value; state.page = 1; renderListPart(); }, { signal });
  chapterSel?.addEventListener("change", (e) => { state.chapter = e.target.value; state.page = 1; renderListPart(); }, { signal });
  qualitySel?.addEventListener("change", (e) => { state.quality = e.target.value; state.page = 1; renderListPart(); }, { signal });
  kwInput?.addEventListener("input", (e) => {
    state.keyword = e.target.value;
    state.page = 1;
    clearTimeout(kwDebounceTimer);
    kwDebounceTimer = setTimeout(renderListPart, 140);
  }, { signal });
  kwInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && kwInput.value) {
      e.preventDefault(); clearTimeout(kwDebounceTimer); kwInput.value = ""; state.keyword = ""; state.page = 1; renderListPart();
    }
  }, { signal });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector(".modal-backdrop:not([hidden]):not(.modal-closing)")) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
    e.preventDefault();
    e.stopPropagation();
    kwInput?.focus();
  }, { signal });

  dupBtn?.addEventListener("click", () => { state.dupOnly = !state.dupOnly; state.page = 1; renderListPart(); }, { signal });
  noAnaBtn?.addEventListener("click", () => {
    state.quality = state.quality === "no_analysis" ? "" : "no_analysis";
    if (qualitySel) qualitySel.value = state.quality;
    state.page = 1;
    renderListPart();
  }, { signal });
  resetBtn?.addEventListener("click", () => {
    clearTimeout(kwDebounceTimer);
    state.type = ""; state.chapter = ""; state.quality = ""; state.keyword = ""; state.dupOnly = false; state.page = 1;
    if (typeSel) typeSel.value = "";
    if (chapterSel) chapterSel.value = "";
    if (qualitySel) qualitySel.value = "";
    if (kwInput) kwInput.value = "";
    renderListPart();
  }, { signal });
  const hydrateManageDetail = (detailsEl) => {
    const slot = detailsEl?.querySelector?.(".js-manage-detail-slot");
    if (!slot) return;
    const qid = detailsEl.dataset.qid;
    const target = cachedMetrics?.byId?.get(qid) || questions.find((q) => q.id === qid);
    if (!target) return;
    slot.outerHTML = renderManageDetailBodyHtml(target, state.keyword, canEditBank);
  };
  listEl?.addEventListener("toggle", (e) => {
    const detailsEl = e.target;
    if (detailsEl?.matches?.("details.manage-item") && detailsEl.open) hydrateManageDetail(detailsEl);
  }, { capture: true, signal });
  expandBtn?.addEventListener("click", () => {
    state.expandedAll = !state.expandedAll;
    listEl?.querySelectorAll("details.manage-item").forEach((d) => {
      if (state.expandedAll) hydrateManageDetail(d);
      d.open = state.expandedAll;
    });
    expandBtn.textContent = state.expandedAll ? "全部收起" : "全部展开";
  }, { signal });
  container.querySelector("#btn-sel-all-filtered")?.addEventListener("click", () => {
    currentFiltered.forEach(({ q }) => state.selectedIds.add(q.id));
    showToast(`已选中全部匹配结果（${currentFiltered.length} 题）`, "ok");
    syncSelectionUi(true);
  }, { signal });

  bindActionMenus(actionHost, {
    signal,
    onSelect: ({ menuId, value }) => {
      if (menuId !== "manage-tools") return;
      if (value === "quality-check") runQualityCheck();
      else if (value === "dedup") runDedupAuto();
      else if (value === "merge-bank") {
        import("../banks/banks-modals.js").then(({ openBankMergeModal }) => openBankMergeModal({
          banks,
          subjects: ctx.subjects || [],
          defaultSubjectId: bank.subjectId || "",
          onMerged: async (b) => { if (b?.id) onSelectBank?.(b.id); await ctx.onRefreshBanks?.(); }
        }));
      }
      else if (value === "ai-fill") runAiFillAna();
      else if (value === "export-xlsx") downloadBankFileSafe(bank, "xlsx").catch((err) => showToast(err.message, "bad"));
      else if (value === "export-json") downloadBankFileSafe(bank, "json").catch((err) => showToast(err.message, "bad"));
      else if (value === "clear-bank") runClearBank();
    }
  });

  container.querySelector("#pg-size")?.addEventListener("change", (e) => { state.pageSize = Number(e.target.value); state.page = 1; renderListPart(); }, { signal });
  container.querySelector("#pg-prev")?.addEventListener("click", () => { if (state.page > 1) { state.page -= 1; renderListPart(); } }, { signal });
  container.querySelector("#pg-next")?.addEventListener("click", () => { state.page += 1; renderListPart(); }, { signal });
  actionHost.querySelector("#btn-add-one")?.addEventListener("click", () => {
    if (!canEditBank) return onRequireLogin();
    openQuestionEditorModal(modal, { bankId: bank.id, item: null, chapters: getBankChapters(), onSaved: reloadQuestions, viewSignal: signal });
  }, { signal });

  chkAll?.addEventListener("change", () => {
    currentPageItems.forEach(({ q }) => (chkAll.checked ? state.selectedIds.add(q.id) : state.selectedIds.delete(q.id)));
    syncSelectionUi(true);
  }, { signal });
  listEl?.addEventListener("change", (e) => {
    const chk = e.target.closest(".row-chk");
    if (!chk) return;
    const qid = chk.closest(".manage-item")?.dataset.qid;
    if (!qid) return;
    if (chk.checked) state.selectedIds.add(qid); else state.selectedIds.delete(qid);
    syncSelectionUi(false);
  }, { signal });
  listEl?.addEventListener("click", async (e) => {
    if (e.target.closest("#m-empty-add")) {
      if (!canEditBank) return onRequireLogin();
      return openQuestionEditorModal(modal, { bankId: bank.id, item: null, chapters: getBankChapters(), onSaved: reloadQuestions, viewSignal: signal });
    }
    if (e.target.closest("#m-empty-reset")) return resetBtn?.click();
    const copyCodeBtn = e.target.closest(".js-copy-qcode");
    if (copyCodeBtn) {
      e.preventDefault();
      e.stopPropagation();
      const code = copyCodeBtn.dataset.qcode || "";
      if (code) navigator.clipboard?.writeText(code).then(() => showToast(`已复制题号 ${code}`, "ok")).catch(() => {});
      return;
    }
    if (e.target.closest(".manage-chk-hit")) {
      e.stopPropagation();
      return;
    }
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const qid = btn.closest(".manage-item")?.dataset.qid;
    const target = cachedMetrics?.byId?.get(qid) || questions.find((q) => q.id === qid);
    if (!target) return;
    if (btn.dataset.act === "edit") return openQuestionEditorModal(modal, { bankId: bank.id, item: target, chapters: getBankChapters(), onSaved: reloadQuestions, viewSignal: signal });
    if (btn.dataset.act === "clone") return openQuestionEditorModal(modal, { bankId: bank.id, item: null, cloneFrom: target, chapters: getBankChapters(), onSaved: reloadQuestions, viewSignal: signal });
    if (!(await openConfirmDialog({ title: "删除试题", message: "确定删除该试题吗？删除后无法恢复。", confirmText: "确认删除", danger: true }))) return;
    if (signal.aborted) return;
    try {
      await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/questions/${encodeURIComponent(qid)}`, { method: "DELETE" });
      if (signal.aborted) return;
      state.selectedIds.delete(qid);
      showToast("已删除", "ok");
      await reloadQuestions();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });

  container.querySelector("#btn-batch-clear")?.addEventListener("click", () => { state.selectedIds.clear(); syncSelectionUi(true); }, { signal });
  container.querySelector("#btn-batch-del")?.addEventListener("click", async () => {
    if (await openConfirmDialog({ title: "批量删除试题", message: `确定删除选中的 ${state.selectedIds.size} 道试题吗？`, confirmText: "确认删除", danger: true })) {
      runBatch({ action: "delete" }, "批量删除成功");
    }
  }, { signal });
  container.querySelector("#btn-batch-chapter")?.addEventListener("click", async () => {
    const form = await openFormDialog({ title: `批量修改章节（已选 ${state.selectedIds.size} 题）`, fields: [{ name: "chapter", label: "新的章节名称", placeholder: "如：第一章 绪论" }], submitText: "应用修改" });
    if (form && !signal.aborted) runBatch({ action: "update", chapter: form.chapter.trim() }, "批量修改章节成功");
  }, { signal });
  container.querySelector("#btn-batch-type")?.addEventListener("click", async () => {
    const form = await openFormDialog({ title: `批量修改题型（已选 ${state.selectedIds.size} 题）`, fields: [{ name: "type", label: "目标题型", type: "select", value: "0", options: Object.entries(TYPE_LABELS).map(([k, v]) => ({ value: k, label: v })) }], submitText: "应用修改" });
    if (form && TYPE_LABELS[form.type] && !signal.aborted) runBatch({ action: "update", type: form.type }, "批量修改题型成功");
  }, { signal });
  container.querySelector("#btn-batch-diff")?.addEventListener("click", async () => {
    const form = await openFormDialog({ title: `批量修改难度（已选 ${state.selectedIds.size} 题）`, fields: [{ name: "difficulty", label: "目标难度", type: "select", value: "中等", options: ["简单", "中等", "困难"].map((d) => ({ value: d, label: d })) }], submitText: "应用修改" });
    if (form?.difficulty && !signal.aborted) runBatch({ action: "update", difficulty: form.difficulty }, "批量修改难度成功");
  }, { signal });

  const runTransfer = async (mode) => {
    const others = banks.filter((b) => b.id !== bank.id && (isAdmin || (b.subjectId && managedSubjectIds.includes(b.subjectId))));
    if (!others.length) return showToast("没有其他有权维护的可选目标题库", "bad");
    const form = await openFormDialog({
      title: `批量${mode === "move" ? "移动" : "复制"}试题（已选 ${state.selectedIds.size} 题）`,
      fields: [{ name: "targetBankId", label: "目标题库", type: "select", value: others[0].id, options: others.map((b) => ({ value: b.id, label: b.name })) }],
      submitText: mode === "move" ? "确认移动" : "确认复制"
    });
    if (form?.targetBankId && !signal.aborted) runBatch({ action: mode, targetBankId: form.targetBankId }, mode === "move" ? "试题已移动至目标题库" : "试题已复制到目标题库");
  };
  container.querySelector("#btn-batch-move")?.addEventListener("click", () => runTransfer("move"), { signal });
  container.querySelector("#btn-batch-copy")?.addEventListener("click", () => runTransfer("copy"), { signal });

  renderListPart();
};
