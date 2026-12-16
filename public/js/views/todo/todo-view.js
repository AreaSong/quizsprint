import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { bindTodoStageActions, copyTextSafe } from "../../features/shell/todo-actions.js";
import { closeTodoFloat, toggleTodoFloat } from "../../features/shell/todo-float.js";
import { parseTodoDocument } from "../../features/shell/todo-render.js";
import { openFormDialog } from "../../ui/dialog.js";
import { bindFloatingDismiss } from "../../ui/floating.js";
import { animateOutAndHide, showAnimated, triggerOneShotAnimation } from "../../ui/motion.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { notifyPopoverOpen } from "../../ui/surfaces.js";
import { bindWorkspaceStageEvents, buildWorkspaceSidebarHtml, renderWorkspaceStageHtml } from "./todo-board.js";
import { bindInsightsEvents, renderInsightsPanelHtml } from "./todo-insights.js";
import { openTodoRemoteConfigModal } from "./todo-remote-modal.js";
import { mountTodoInspector } from "./todo-inspector.js";
import {
  bindTodoComposerAndShortcuts,
  bindWorkspaceResizers,
  buildTodoWorkspaceShellHtml,
  loadWorkspacePref,
  persistWorkspacePref,
  SCOPE_LABELS
} from "./todo-view-shell.js";

/** 渲染超管全页「项目规划工作台」（#todo）— 极简单顶栏 + 3 大视图（看板 / 清单 / 工具） */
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
  let prefs = ws?.prefs || {};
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
    listBy: savedPref.listBy,
    sideCollapsed: savedPref.sideCollapsed,
    sideWidth: savedPref.sideWidth,
    inspWidth: savedPref.inspWidth,
    expandedCols: new Set(savedPref.expandedCols || []),
    collapsedCols: new Set(savedPref.collapsedCols || []),
    scope: todoDoc.openCount > 0 ? "open" : "all",
    group: "",
    label: "",
    milestone: "",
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
  const subModeSlot = container.querySelector("#qtp-submode-slot");
  const filterBtn = container.querySelector("#qtp-filter-btn");
  const filterDot = container.querySelector("#qtp-filter-dot");
  const filterPop = container.querySelector("#qtp-filter-pop");
  const filterMsBox = container.querySelector("#qtp-fp-ms");
  const undoBarEl = container.querySelector("#qtp-undo-bar");
  const qEl = container.querySelector("#qtp-q");
  const qClearEl = container.querySelector("#qtp-q-clear");
  const groupInput = container.querySelector("#qtp-group");

  const closeFilterPop = () => {
    animateOutAndHide(filterPop, { timeoutMs: 120 });
    filterBtn.setAttribute("aria-expanded", "false");
  };
  bindFloatingDismiss({
    isOpen: () => Boolean(filterPop && !filterPop.hidden && !filterPop.classList.contains("is-leaving")),
    getPopover: () => filterPop,
    getAnchor: () => container.querySelector("#qtp-filter-anchor"),
    onClose: closeFilterPop,
    scroll: false,
    resize: false,
    signal
  });

  const syncFilterUi = () => {
    const hasFilter = Boolean(state.label || state.milestone);
    filterDot.hidden = !hasFilter;
    filterBtn.classList.toggle("is-active", hasFilter);
    filterPop.querySelectorAll(".js-fp-lbl").forEach((b) => b.classList.toggle("is-on", b.dataset.lbl === state.label));
    const msList = [...new Set(todoDoc.items.map((i) => i.milestone).filter(Boolean))].sort();
    filterMsBox.innerHTML = msList.length
      ? msList.map((m) => `<button type="button" class="qtb-ms-pill js-fp-ms ${state.milestone === m ? "is-on" : ""}" data-ms="${escapeHtml(m)}">@${escapeHtml(m)}</button>`).join("")
      : '<span class="muted-text" style="font-size:0.74rem;">暂无版本标签</span>';
  };

  filterBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = filterPop.hidden || filterPop.classList.contains("is-leaving");
    if (open) { notifyPopoverOpen(filterPop, filterBtn); syncFilterUi(); showAnimated(filterPop); }
    else animateOutAndHide(filterPop, { timeoutMs: 120 });
    filterBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }, { signal });

  filterPop.addEventListener("click", (e) => {
    const lblBtn = e.target.closest(".js-fp-lbl");
    if (lblBtn) {
      state.label = state.label === lblBtn.dataset.lbl ? "" : (lblBtn.dataset.lbl || "");
      syncFilterUi();
      renderStage(true);
      return;
    }
    const msBtn = e.target.closest(".js-fp-ms");
    if (msBtn) {
      state.milestone = state.milestone === msBtn.dataset.ms ? "" : (msBtn.dataset.ms || "");
      syncFilterUi();
      renderStage(true);
    }
  }, { signal });
  container.querySelector("#qtp-fp-clear")?.addEventListener("click", () => {
    state.label = "";
    state.milestone = "";
    syncFilterUi();
    renderStage(true);
  }, { signal });
  container.querySelector("#qtp-fp-close")?.addEventListener("click", closeFilterPop, { signal });

  const showUndoBar = (trashId, title) => {
    if (!trashId) return;
    clearTimeout(undoTimer);
    showAnimated(undoBarEl);
    undoBarEl.innerHTML = `<span>已将「<strong>${escapeHtml(title)}</strong>」移入回收站</span><button type="button" id="qtp-undo-btn" class="qs-btn qs-btn--primary qs-btn--sm" data-trash-id="${escapeHtml(trashId)}">撤销删除</button>`;
    undoTimer = setTimeout(() => animateOutAndHide(undoBarEl, { timeoutMs: 120 }), 6500);
  };

  undoBarEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("#qtp-undo-btn");
    if (!btn) return;
    clearTimeout(undoTimer);
    animateOutAndHide(undoBarEl, { timeoutMs: 120 });
    try {
      const res = await apiRequest("/api/admin/todo", { method: "PUT", body: JSON.stringify({ action: "restore_trash", trashId: btn.dataset.trashId }), signal });
      if (!signal.aborted) { showToast("已撤销删除", "ok"); applyWorkspacePayload(res); }
    } catch (err) { if (!signal.aborted) showToast(err.message || "撤销失败", "bad"); }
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
    if (inspResizerEl) inspResizerEl.hidden = !item;
  };

  const selectItem = (id) => {
    state.selectedId = state.selectedId === id ? "" : id;
    scrollEl.querySelectorAll("[data-card-id]").forEach((n) => {
      if (!n.classList.contains("js-card-toggle")) n.classList.toggle("is-selected", n.dataset.cardId === state.selectedId);
    });
    renderInspector();
  };

  let renderedSubMode = "";
  const syncSegActive = (el, attr, val) => {
    el.querySelectorAll(`[data-${attr}]`).forEach((b) => {
      const on = (b.getAttribute(`data-${attr}`) || "") === val;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
  };

  const syncModeControls = () => {
    const isTools = state.mode === "tools";
    container.querySelector("#qtp-search-wrap").hidden = isTools;
    container.querySelector("#qtp-filter-anchor").hidden = isTools;
    if (!modeSlot.querySelector(".qs-seg")) {
      modeSlot.innerHTML = renderSegmentedHtml({
        items: [
          { value: "board", label: "看板" },
          { value: "list", label: "清单" },
          { value: "tools", label: "工具" }
        ],
        activeValue: state.mode,
        dataAttr: "todo-mode",
        ariaLabel: "规划视图切换"
      });
    } else {
      syncSegActive(modeSlot, "todo-mode", state.mode);
    }
    subModeSlot.hidden = isTools;
    if (state.mode === "board") {
      if (renderedSubMode !== "board") {
        renderedSubMode = "board";
        subModeSlot.innerHTML = renderSegmentedHtml({
          items: [{ value: "status", label: "状态" }, { value: "module", label: "分组" }],
          activeValue: state.boardBy,
          dataAttr: "todo-boardby",
          ariaLabel: "看板分列维度"
        });
      } else {
        syncSegActive(subModeSlot, "todo-boardby", state.boardBy);
      }
    } else if (state.mode === "list") {
      if (renderedSubMode !== "list") {
        renderedSubMode = "list";
        subModeSlot.innerHTML = renderSegmentedHtml({
          items: [{ value: "group", label: "分组" }, { value: "milestone", label: "版本" }, { value: "priority", label: "表格" }],
          activeValue: state.listBy,
          dataAttr: "todo-listby",
          ariaLabel: "清单组织方式"
        });
      } else {
        syncSegActive(subModeSlot, "todo-listby", state.listBy);
      }
    } else {
      renderedSubMode = "";
      subModeSlot.innerHTML = "";
    }
  };

  modeSlot.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-todo-mode]");
    if (!btn) return;
    const next = btn.dataset.todoMode || "board";
    if (state.mode === next) return;
    state.mode = next;
    persistWorkspacePref(state);
    syncModeControls();
    renderStage(true);
    triggerOneShotAnimation(scrollEl, "qs-subpanel-in", { timeoutMs: 160 });
  }, { signal });

  subModeSlot.addEventListener("click", (e) => {
    const bBtn = e.target.closest("[data-todo-boardby]");
    if (bBtn) {
      const next = bBtn.dataset.todoBoardby === "module" ? "module" : "status";
      if (state.boardBy === next) return;
      state.boardBy = next;
      persistWorkspacePref(state);
      syncModeControls();
      renderStage(true);
      return;
    }
    const lBtn = e.target.closest("[data-todo-listby]");
    if (lBtn) {
      const next = lBtn.dataset.todoListby || "group";
      if (state.listBy === next) return;
      state.listBy = next;
      persistWorkspacePref(state);
      syncModeControls();
      renderStage(true);
    }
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
    syncFilterUi();
    renderSidebar();
    renderStage(false);
    if (state.selectedId) renderInspector();
  };

  const renderSidebar = () => {
    sideAc.abort();
    sideAc = new AbortController();
    const sSig = sideAc.signal;
    sideEl.innerHTML = buildWorkspaceSidebarHtml(todoDoc, state, curInfo.todoMeta, trashList.length);
    syncPillEl.hidden = !(state.sideCollapsed && curInfo.todoMeta?.dirtyInDb && curInfo.todoMeta?.writable);
    const dl = container.querySelector("#qtp-groups-dl");
    if (dl) {
      const names = [...new Set([...todoDoc.groups.map((g) => g.name), "工程治理与发布收口", "产品演进想法池", "新需求规划"])];
      dl.innerHTML = names.map((g) => `<option value="${escapeHtml(g)}"></option>`).join("");
    }
    sideEl.querySelectorAll(".js-qtp-scope").forEach((btn) => btn.addEventListener("click", () => {
      state.scope = btn.dataset.scope || "open";
      state.group = "";
      if (state.mode === "tools") state.mode = "board";
      if (state.mode === "board" && state.boardBy === "status" && state.scope !== "all" && state.scope !== "open") {
        state.boardBy = "module";
        persistWorkspacePref(state);
      }
      syncModeControls();
      renderSidebar();
      renderStage(true);
    }, { signal: sSig }));
    sideEl.querySelectorAll(".js-qtp-grp").forEach((btn) => btn.addEventListener("click", () => {
      state.group = btn.dataset.grp || "";
      if (state.group) groupInput.value = state.group;
      if (state.mode === "tools") state.mode = "board";
      syncModeControls();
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
    const isTools = state.mode === "tools";
    scrollEl.classList.toggle("is-board-scroll", state.mode === "board");
    if (isTools) {
      headingEl.textContent = "工具与偏好设置";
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
      ? (state.group ? `${state.group} · 看板` : "五态流转看板")
      : (state.group || SCOPE_LABELS[state.scope] || "全部事项");
    countTagEl.textContent = `${count} 项`;
    scrollEl.innerHTML = html;
    if (resetScroll) scrollEl.scrollTop = 0;
    bindWorkspaceStageEvents({
      scrollEl,
      todoDoc,
      state,
      signal: sSig,
      onSelectItem: selectItem,
      onRerender: () => renderStage(false),
      onPersistPref: () => persistWorkspacePref(state),
      onWorkspacePayload: applyWorkspacePayload
    });
  };

  sideToggleBtn.addEventListener("click", () => {
    state.sideCollapsed = !state.sideCollapsed;
    shellEl.classList.toggle("is-side-collapsed", state.sideCollapsed);
    sideToggleBtn.textContent = state.sideCollapsed ? "☰" : "◧";
    syncPillEl.hidden = !(state.sideCollapsed && curInfo.todoMeta?.dirtyInDb && curInfo.todoMeta?.writable);
    persistWorkspacePref(state);
  }, { signal });

  syncPillEl.addEventListener("click", () => {
    state.sideCollapsed = false;
    shellEl.classList.remove("is-side-collapsed");
    sideToggleBtn.textContent = "◧";
    syncPillEl.hidden = true;
    persistWorkspacePref(state);
  }, { signal });

  let todoKwTimer = null;
  signal.addEventListener("abort", () => clearTimeout(todoKwTimer), { once: true });
  qEl.addEventListener("input", () => {
    state.q = qEl.value.trim();
    qClearEl.hidden = !state.q;
    clearTimeout(todoKwTimer);
    todoKwTimer = setTimeout(() => { if (!signal.aborted) renderStage(true); }, 120);
  }, { signal });
  qClearEl.addEventListener("click", () => { clearTimeout(todoKwTimer); qEl.value = ""; state.q = ""; qClearEl.hidden = true; renderStage(true); qEl.focus(); }, { signal });

  bindTodoComposerAndShortcuts({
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
  syncFilterUi();
  renderSidebar();
  renderStage(true);

  const remoteBtn = container.querySelector("#qtp-remote-btn");
  const syncRemoteBtn = (cfg) => {
    if (!remoteBtn || !cfg) return;
    remoteBtn.textContent = cfg.active ? (cfg.mode === "lan" ? "内网直连" : "公网直连") : "数据源";
    remoteBtn.classList.toggle("qs-btn--soft", Boolean(cfg.active));
    remoteBtn.classList.toggle("qs-btn--ghost", !cfg.active);
    remoteBtn.title = cfg.active ? `当前已直连 ${cfg.url}（点击切换）` : "配置规划数据源（本地 / 直连公网 / 直连内网）";
  };
  apiRequest("/api/admin/todo/remote-config", { fresh: true, signal }).then((res) => {
    if (!signal.aborted) syncRemoteBtn(res.config);
  }).catch(() => {});
  remoteBtn?.addEventListener("click", () => openTodoRemoteConfigModal({
    onSaved: async (cfg) => {
      if (signal.aborted) return;
      syncRemoteBtn(cfg);
      try {
        const ws = await apiRequest("/api/admin/todo/workspace", { fresh: true, signal });
        if (!signal.aborted) applyWorkspacePayload(ws);
      } catch (err) { if (!signal.aborted) showToast(err.message || "刷新工作区失败", "bad"); }
    }
  }), { signal });
};
