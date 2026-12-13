import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { bindTodoStageActions, copyTextSafe } from "../../features/shell/todo-actions.js";
import { closeTodoFloat, toggleTodoFloat } from "../../features/shell/todo-float.js";
import { parseTodoDocument } from "../../features/shell/todo-render.js";
import { openFormDialog } from "../../ui/dialog.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { bindWorkspaceStageEvents, buildWorkspaceSidebarHtml, renderWorkspaceStageHtml } from "./todo-board.js";
import { bindInsightsEvents, renderInsightsPanelHtml } from "./todo-insights.js";
import { mountTodoInspector } from "./todo-inspector.js";
import { bindTodoQuickAddAndShortcuts, bindWorkspaceResizers, buildTodoWorkspaceShellHtml, loadWorkspacePref, persistWorkspacePref, SCOPE_LABELS } from "./todo-view-shell.js";

/** 渲染超管工业级全页「项目规划中台」（#todo） */
export const renderTodoView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("todo");
  if (!ctx?.isAdmin) {
    showToast("项目规划主页仅限超级管理员访问", "bad");
    if (ctx?.onNavigate) ctx.onNavigate("banks");
    else window.location.hash = "#banks";
    return;
  }
  closeTodoFloat();

  const ws = await apiRequest("/api/admin/todo/workspace", { fresh: true, signal }).catch(() => null);
  if (signal.aborted) return;

  let curInfo = {
    todo: ws?.todo ?? ctx.siteInfo?.todo ?? "",
    todoMeta: ws?.todoMeta ?? (ctx.siteInfo?.todoMeta ? { ...ctx.siteInfo.todoMeta } : null)
  };
  let activityMap = ws?.activity || {};
  let trashList = ws?.trash || [];
  let prefs = ws?.prefs || { savedViews: [] };
  let githubLinks = ws?.githubLinks || {};
  let voteCounts = ws?.voteCounts || {};
  let insights = ws?.insights || null;
  let todoDoc = parseTodoDocument(curInfo.todo);

  let stageAc = new AbortController();
  let sideAc = new AbortController();
  let inspAc = new AbortController();
  let undoTimer = null;
  onCleanup(() => { clearTimeout(undoTimer); stageAc.abort(); sideAc.abort(); inspAc.abort(); });

  const savedPref = loadWorkspacePref();
  const state = {
    mode: savedPref.mode,
    boardBy: savedPref.boardBy,
    sideCollapsed: savedPref.sideCollapsed,
    sideWidth: savedPref.sideWidth,
    inspWidth: savedPref.inspWidth,
    scope: todoDoc.openCount > 0 ? "open" : "all",
    group: "",
    label: "",
    milestone: "",
    activeSavedView: "",
    q: "",
    sortBy: "priority",
    sortDir: "asc",
    selectedId: "",
    checkedIds: new Set()
  };

  container.innerHTML = buildTodoWorkspaceShellHtml(state);

  const shellEl = container.querySelector("#qtp-shell");
  const sideEl = container.querySelector("#qtp-side");
  const scrollEl = container.querySelector("#qtp-scroll");
  const inspHostEl = container.querySelector("#qti-host");
  const inspResizerEl = container.querySelector("#qti-resizer");
  const headingEl = container.querySelector("#qtp-heading");
  const countTagEl = container.querySelector("#qtp-count-tag");
  const syncPillEl = container.querySelector("#qtp-sync-pill");
  const sideToggleBtn = container.querySelector("#qtp-side-toggle");
  const modeSlot = container.querySelector("#qtp-mode-slot");
  const boardBySlot = container.querySelector("#qtp-boardby-slot");
  const savedTabsEl = container.querySelector("#qtp-saved-tabs");
  const focusStripEl = container.querySelector("#qtp-focus-strip");
  const undoBarEl = container.querySelector("#qtp-undo-bar");
  const labelSel = container.querySelector("#qtp-f-label");
  const msSel = container.querySelector("#qtp-f-ms");
  const qEl = container.querySelector("#qtp-q");
  const qClearEl = container.querySelector("#qtp-q-clear");
  const groupInput = container.querySelector("#qtp-group");

  const showUndoBar = (trashId, title) => {
    if (!trashId) return;
    clearTimeout(undoTimer);
    undoBarEl.hidden = false;
    undoBarEl.innerHTML = `<span>已将「<strong>${escapeHtml(title)}</strong>」移入回收站</span><button type="button" id="qtp-undo-btn" class="qs-btn qs-btn--primary qs-btn--sm" data-trash-id="${escapeHtml(trashId)}">撤销删除</button>`;
    undoTimer = setTimeout(() => { undoBarEl.hidden = true; }, 6500);
  };

  undoBarEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("#qtp-undo-btn");
    if (!btn) return;
    clearTimeout(undoTimer);
    undoBarEl.hidden = true;
    try {
      const res = await apiRequest("/api/admin/todo", { method: "PUT", body: JSON.stringify({ action: "restore_trash", trashId: btn.dataset.trashId }), signal });
      if (!signal.aborted) { showToast("已撤销删除", "ok"); applyWorkspacePayload(res); }
    } catch (err) { if (!signal.aborted) showToast(err.message || "撤销失败", "bad"); }
  }, { signal });

  const renderSavedTabsAndFocus = () => {
    const views = prefs?.savedViews || [];
    savedTabsEl.innerHTML = views.map((v) => `
      <button type="button" class="qtp-sv-tab js-sv-tab ${state.activeSavedView === v.id ? "is-active" : ""}" data-sv-id="${escapeHtml(v.id)}">${escapeHtml(v.name)}</button>
    `).join("");

    const msList = [...new Set(todoDoc.items.map((i) => i.milestone).filter(Boolean))].sort();
    msSel.innerHTML = `<option value="">全里程碑</option>${msList.map((m) => `<option value="${escapeHtml(m)}" ${state.milestone === m ? "selected" : ""}>@${escapeHtml(m)}</option>`).join("")}`;

    const starred = todoDoc.items.filter((i) => !i.done && i.starred);
    focusStripEl.hidden = starred.length === 0 || state.mode === "insights";
    if (!focusStripEl.hidden) {
      focusStripEl.innerHTML = `
        <span class="qtp-focus-lbl">★ 今日焦点</span>
        <div class="qtp-focus-items">
          ${starred.slice(0, 6).map((it) => `<button type="button" class="qtp-focus-chip js-focus-open" data-id="${escapeHtml(it.id)}">#${it.num} ${escapeHtml(it.title)}</button>`).join("")}
        </div>
      `;
    }
  };

  savedTabsEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-sv-tab");
    if (!btn) return;
    const v = (prefs?.savedViews || []).find((x) => x.id === btn.dataset.svId);
    if (!v) return;
    state.activeSavedView = v.id;
    const f = v.filter || {};
    state.scope = f.scope || "open";
    state.group = f.group || "";
    state.label = f.label || "";
    state.milestone = f.milestone || "";
    if (state.mode === "insights") state.mode = "board";
    if ((state.label || state.milestone || state.scope !== "open") && state.mode === "board" && state.boardBy === "status" && state.scope !== "review") {
      state.boardBy = "module";
    }
    labelSel.value = state.label;
    msSel.value = state.milestone;
    syncModeControls();
    renderSavedTabsAndFocus();
    renderSidebar();
    renderStage(true);
  }, { signal });

  focusStripEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-focus-open");
    if (btn) selectItem(btn.dataset.id);
  }, { signal });

  const renderInspector = () => {
    inspAc.abort();
    inspAc = new AbortController();
    const item = state.selectedId ? todoDoc.items.find((it) => it.id === state.selectedId) : null;
    if (!item) state.selectedId = "";
    mountTodoInspector({
      hostEl: inspHostEl,
      item,
      todoDoc,
      activity: item ? activityMap[item.key] : null,
      githubLink: item ? githubLinks[item.key] : null,
      signal: inspAc.signal,
      onClose: () => {
        state.selectedId = "";
        renderInspector();
        scrollEl.querySelectorAll(".is-selected").forEach((n) => n.classList.remove("is-selected"));
      },
      onJumpNum: (num) => {
        const found = todoDoc.items.find((x) => x.num === num);
        if (found) selectItem(found.id);
        else showToast(`未找到任务 #${num}`, "bad");
      },
      onWorkspacePayload: applyWorkspacePayload,
      onDeletedWithUndo: showUndoBar
    });
    if (inspResizerEl) inspResizerEl.hidden = inspHostEl.hidden;
  };

  const selectItem = (id) => {
    state.selectedId = state.selectedId === id ? "" : id;
    scrollEl.querySelectorAll("[data-card-id]").forEach((n) => {
      if (!n.classList.contains("js-card-toggle")) n.classList.toggle("is-selected", n.dataset.cardId === state.selectedId);
    });
    renderInspector();
  };

  const syncModeControls = () => {
    modeSlot.innerHTML = renderSegmentedHtml({
      items: [
        { value: "board", label: "看板" },
        { value: "table", label: "表格" },
        { value: "list", label: "列表" },
        { value: "milestones", label: "里程碑" },
        { value: "insights", label: "洞察" }
      ],
      activeValue: state.mode,
      dataAttr: "todo-mode",
      ariaLabel: "规划视图切换"
    });
    boardBySlot.hidden = state.mode !== "board";
    boardBySlot.innerHTML = state.mode === "board"
      ? renderSegmentedHtml({
        items: [{ value: "status", label: "五态" }, { value: "module", label: "模块" }],
        activeValue: state.boardBy,
        dataAttr: "todo-boardby",
        ariaLabel: "看板分列维度"
      })
      : "";
  };

  modeSlot.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-todo-mode]");
    if (!btn) return;
    const next = btn.dataset.todoMode || "board";
    if (state.mode === next) return;
    state.mode = next;
    persistWorkspacePref(state);
    syncModeControls();
    renderSavedTabsAndFocus();
    renderStage(true);
  }, { signal });

  boardBySlot.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-todo-boardby]");
    if (!btn) return;
    const next = btn.dataset.todoBoardby === "module" ? "module" : "status";
    if (state.boardBy === next) return;
    state.boardBy = next;
    persistWorkspacePref(state);
    syncModeControls();
    renderStage(true);
  }, { signal });

  const applyWorkspacePayload = (payload) => {
    if (!payload) return;
    if (typeof payload.todo === "string") {
      const prevSelected = state.selectedId ? todoDoc.items.find((it) => it.id === state.selectedId) : null;
      curInfo = { todo: payload.todo, todoMeta: payload.todoMeta ? { ...payload.todoMeta } : curInfo.todoMeta };
      if (ctx.siteInfo) { ctx.siteInfo.todo = curInfo.todo; ctx.siteInfo.todoMeta = curInfo.todoMeta; }
      todoDoc = parseTodoDocument(curInfo.todo);
      if (prevSelected) {
        const rebound = todoDoc.items.find((it) => it.num === prevSelected.num) || todoDoc.items.find((it) => it.key === prevSelected.key);
        state.selectedId = rebound ? rebound.id : "";
      }
      const validIds = new Set(todoDoc.items.map((it) => it.id));
      for (const cid of [...state.checkedIds]) { if (!validIds.has(cid)) state.checkedIds.delete(cid); }
      window.dispatchEvent(new CustomEvent("qs:todo-updated", { detail: { todo: curInfo.todo, todoMeta: curInfo.todoMeta } }));
    }
    if (payload.activity) activityMap = payload.activity;
    if (payload.trash) trashList = payload.trash;
    if (payload.prefs) prefs = payload.prefs;
    if (payload.githubLinks) githubLinks = payload.githubLinks;
    if (payload.voteCounts) voteCounts = payload.voteCounts;
    if (payload.insights) insights = payload.insights;
    if (state.group && !todoDoc.groups.some((g) => g.name === state.group)) state.group = "";
    renderSavedTabsAndFocus();
    renderSidebar();
    renderStage(false);
    if (state.selectedId) renderInspector();
  };

  const renderSidebar = () => {
    sideAc.abort();
    sideAc = new AbortController();
    const sSig = sideAc.signal;
    sideEl.innerHTML = buildWorkspaceSidebarHtml(todoDoc, state, curInfo.todoMeta, trashList.length);
    syncPillEl.hidden = !(state.sideCollapsed && curInfo.todoMeta?.dirtyInDb);
    const dl = container.querySelector("#qtp-groups-dl");
    if (dl) {
      const names = [...new Set([...todoDoc.groups.map((g) => g.name), "新需求规划", "性能与架构优化", "学员学习与刷题闭环", "考务治理与题库智能"])];
      dl.innerHTML = names.map((g) => `<option value="${escapeHtml(g)}"></option>`).join("");
    }
    sideEl.querySelectorAll(".js-qtp-scope").forEach((btn) => btn.addEventListener("click", () => {
      state.scope = btn.dataset.scope || "open";
      state.group = "";
      state.activeSavedView = "";
      if (state.mode === "insights") state.mode = "board";
      if (state.mode === "board" && state.boardBy === "status") { state.boardBy = "module"; persistWorkspacePref(state); }
      syncModeControls();
      renderSavedTabsAndFocus();
      renderSidebar();
      renderStage(true);
    }, { signal: sSig }));
    sideEl.querySelectorAll(".js-qtp-grp").forEach((btn) => btn.addEventListener("click", () => {
      state.group = btn.dataset.grp || "";
      state.activeSavedView = "";
      if (state.group) groupInput.value = state.group;
      if (state.mode === "insights") state.mode = "board";
      syncModeControls();
      renderSavedTabsAndFocus();
      renderSidebar();
      renderStage(true);
    }, { signal: sSig }));
    sideEl.querySelector("#qtp-to-float")?.addEventListener("click", () => {
      if (ctx?.onNavigate) ctx.onNavigate("banks");
      else window.location.hash = "#banks";
      setTimeout(() => toggleTodoFloat(ctx.siteInfo || curInfo, { forceOpen: true }), 50);
    }, { signal: sSig });
    sideEl.querySelector("#qtp-copy-md")?.addEventListener("click", async () => {
      try {
        await copyTextSafe(curInfo.todo);
        if (!signal.aborted) showToast("已复制最新 TODO.md 内容", "ok");
      } catch { if (!signal.aborted) showToast("复制失败", "bad"); }
    }, { signal: sSig });
    sideEl.querySelector("#qtp-edit-raw")?.addEventListener("click", async () => {
      const vals = await openFormDialog({
        title: "编辑 TODO.md 原文",
        submitText: "保存原文",
        maxWidth: 680,
        fields: [{ name: "markdown", label: "Markdown 正文", type: "textarea", rows: 14, mono: true, required: true, value: curInfo.todo }]
      });
      if (!vals || signal.aborted) return;
      try {
        const res = await apiRequest("/api/admin/todo", { method: "PUT", body: JSON.stringify({ action: "save_raw", markdown: vals.markdown }), signal });
        if (!signal.aborted) { showToast("已保存待办原文", "ok"); applyWorkspacePayload(res); }
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal: sSig });
    bindTodoStageActions({ stageEl: sideEl, info: curInfo, todoDoc, signal: sSig, onUpdated: applyWorkspacePayload });
  };

  const renderStage = (resetScroll = false) => {
    stageAc.abort();
    stageAc = new AbortController();
    const sSig = stageAc.signal;
    const isInsights = state.mode === "insights";
    container.querySelector("#qtp-views-bar").hidden = isInsights;
    container.querySelector("#qtp-add-form").hidden = isInsights;
    scrollEl.classList.toggle("is-board-scroll", state.mode === "board");
    if (isInsights) {
      headingEl.textContent = "研发洞察与联动";
      countTagEl.textContent = `${todoDoc.totalCount} 项`;
      scrollEl.innerHTML = renderInsightsPanelHtml({ insights, trash: trashList, prefs, todoDoc });
      bindInsightsEvents({
        hostEl: scrollEl,
        todoDoc,
        curTodoMd: curInfo.todo,
        signal: sSig,
        onSelectItem: (id) => { state.mode = "board"; syncModeControls(); renderStage(false); selectItem(id); },
        onWorkspacePayload: applyWorkspacePayload
      });
      return;
    }
    const { html, count } = renderWorkspaceStageHtml(todoDoc, state, voteCounts);
    headingEl.textContent = state.mode === "board" && state.boardBy === "status"
      ? (state.group ? `${state.group} · 五态流转` : "五态流转看板")
      : (state.group || SCOPE_LABELS[state.scope] || "全部事项");
    countTagEl.textContent = `${count} 项`;
    scrollEl.innerHTML = html;
    if (resetScroll) scrollEl.scrollTop = 0;
    bindWorkspaceStageEvents({ scrollEl, todoDoc, state, signal: sSig, onSelectItem: selectItem, onRerender: () => renderStage(false), onWorkspacePayload: applyWorkspacePayload });
  };

  sideToggleBtn.addEventListener("click", () => {
    state.sideCollapsed = !state.sideCollapsed;
    shellEl.classList.toggle("is-side-collapsed", state.sideCollapsed);
    sideToggleBtn.textContent = state.sideCollapsed ? "☰" : "◧";
    syncPillEl.hidden = !(state.sideCollapsed && curInfo.todoMeta?.dirtyInDb);
    persistWorkspacePref(state);
  }, { signal });

  syncPillEl.addEventListener("click", () => {
    state.sideCollapsed = false;
    shellEl.classList.remove("is-side-collapsed");
    sideToggleBtn.textContent = "◧";
    syncPillEl.hidden = true;
    persistWorkspacePref(state);
  }, { signal });

  labelSel.addEventListener("change", () => { state.label = labelSel.value; state.activeSavedView = ""; renderSavedTabsAndFocus(); renderStage(true); }, { signal });
  msSel.addEventListener("change", () => { state.milestone = msSel.value; state.activeSavedView = ""; renderSavedTabsAndFocus(); renderStage(true); }, { signal });

  container.querySelector("#qtp-save-view").addEventListener("click", async () => {
    if ((prefs?.savedViews || []).length >= 12) {
      return showToast("快捷视图最多保存 12 个，已达上限", "bad");
    }
    const vals = await openFormDialog({
      title: "保存当前筛选为快捷视图",
      submitText: "保存视图",
      fields: [{ name: "name", label: "视图名称", required: true, placeholder: "例如：v2.1 性能优化" }]
    });
    if (!vals?.name || signal.aborted) return;
    const nextViews = [...(prefs?.savedViews || []), { name: vals.name.trim(), filter: { scope: state.scope, group: state.group, label: state.label, milestone: state.milestone } }];
    try {
      const res = await apiRequest("/api/admin/todo/prefs", { method: "PUT", body: JSON.stringify({ savedViews: nextViews }), signal });
      if (!signal.aborted) { prefs = res.prefs; renderSavedTabsAndFocus(); showToast("已保存快捷视图", "ok"); }
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });

  qEl.addEventListener("input", () => { state.q = qEl.value.trim(); qClearEl.hidden = !state.q; renderStage(true); }, { signal });
  qClearEl.addEventListener("click", () => { qEl.value = ""; state.q = ""; qClearEl.hidden = true; renderStage(true); qEl.focus(); }, { signal });

  bindTodoQuickAddAndShortcuts({
    container,
    inspHostEl,
    scrollEl,
    groupInput,
    getTodoDoc: () => todoDoc,
    state,
    signal,
    onWorkspacePayload: applyWorkspacePayload,
    onRenderInspector: renderInspector
  });

  bindWorkspaceResizers({ shellEl, state, signal });

  document.getElementById("top-todo-btn")?.classList.add("active");
  onCleanup(() => { if (!document.getElementById("qs-todo-float")) document.getElementById("top-todo-btn")?.classList.remove("active"); });

  syncModeControls();
  renderSavedTabsAndFocus();
  renderSidebar();
  renderStage(true);
};
