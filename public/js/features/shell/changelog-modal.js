import { apiRequest, getCloudUser, getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { buildChangelogShellHtml, matchesChangelogQuery, parseChangelogVersions, renderContentStageHtml, renderTimelineStageHtml } from "./changelog-render.js";
import { bindTodoStageActions } from "./todo-actions.js";
import { matchesTodoQuery, parseTodoDocument, renderTodoStageHtml } from "./todo-render.js";
import { markAllUpdatesRead } from "./update-notice.js";

let activeModalTeardown = null;

/** 零重绘双栏 Release Notes「版本与更新日志」弹窗 */
export const openChangelogModal = (info, isAdmin = false) => {
  const modal = document.getElementById("site-modal");
  if (!modal) return;
  activeModalTeardown?.();
  delete modal.dataset.lockDismiss;
  modal.hidden = false;
  markAllUpdatesRead(info, getCloudUser());

  const versions = parseChangelogVersions(info?.changelog || "");
  const totalItems = versions.reduce((sum, v) => sum + v.items.length, 0);
  const updates = () => (Array.isArray(info?.contentUpdates) ? info.contentUpdates : []);
  let todoDoc = isAdmin ? parseTodoDocument(info?.todo || "") : null;
  let lastTodoSig = `${info?.todo || ""}\n::${Boolean(info?.todoMeta?.dirtyInDb)}::${Boolean(info?.todoMeta?.hasBaseUpdate)}`;
  const applyModalTodoUpdate = ({ todo, todoMeta }) => {
    const nextTodo = typeof todo === "string" ? todo : "";
    const nextMeta = todoMeta ? { ...todoMeta } : null;
    const nextSig = `${nextTodo}\n::${Boolean(nextMeta?.dirtyInDb)}::${Boolean(nextMeta?.hasBaseUpdate)}`;
    if (nextSig === lastTodoSig) return;
    lastTodoSig = nextSig;
    if (info) { info.todo = nextTodo; info.todoMeta = nextMeta; }
    todoDoc = parseTodoDocument(nextTodo);
    syncRail();
    if (state.view === "todo") renderStage(false);
  };
  const state = {
    view: "version",
    activeVerId: versions[0]?.id || "",
    searchVerId: "",
    q: "",
    cat: "all",
    todoFilter: todoDoc?.openCount > 0 ? "open" : "all",
    expandAll: false
  };

  const modalAc = new AbortController();
  const modalSig = modalAc.signal;
  let stageAc = new AbortController();
  let searchTimer = null;
  let composing = false;

  const teardown = () => {
    clearTimeout(searchTimer);
    stageAc.abort();
    modalAc.abort();
    if (activeModalTeardown === teardown) activeModalTeardown = null;
  };
  activeModalTeardown = teardown;
  const closeModal = () => { teardown(); modal.hidden = true; };

  modal.innerHTML = buildChangelogShellHtml(info, versions, totalItems, updates().length, Boolean(getGlobalSettings().autoPopupUpdates), todoDoc);

  const stageEl = modal.querySelector("#cl-stage");
  const qEl = modal.querySelector("#cl-search-q");
  const clearBtn = modal.querySelector("#cl-search-clear");
  const verBtns = [...modal.querySelectorAll(".js-cl-ver")];
  const contentBtn = modal.querySelector(".js-cl-content");
  const todoBtn = modal.querySelector(".js-cl-todo");
  const todoCntEl = modal.querySelector(".js-todo-cnt");
  const todoHitEl = modal.querySelector(".js-todo-hit");
  const cuCntEl = modal.querySelector(".js-cu-cnt");
  const railOrder = [
    ...versions.map((v) => ({ view: "version", id: v.id })),
    { view: "content", id: "__content__" },
    ...(todoDoc ? [{ view: "todo", id: "__todo__" }] : [])
  ];

  const syncRail = () => {
    const ql = String(state.q || "").trim().toLowerCase();
    const isSearching = Boolean(ql);
    if (clearBtn) clearBtn.hidden = !isSearching;
    verBtns.forEach((btn) => {
      const vid = btn.dataset.ver || "";
      const ver = versions.find((v) => v.id === vid);
      const hitEl = btn.querySelector(".js-ver-hit");
      const active = state.view === "version" && (isSearching ? state.searchVerId === vid : state.activeVerId === vid);
      btn.classList.toggle("is-active", active);
      if (isSearching && ver) {
        const hits = ver.items.filter((it) => matchesChangelogQuery(it, ql)).length;
        btn.classList.toggle("is-dimmed", hits === 0);
        if (hitEl) { hitEl.hidden = false; hitEl.textContent = hits > 0 ? `${hits} 命中` : "0"; }
      } else {
        btn.classList.remove("is-dimmed");
        if (hitEl) hitEl.hidden = true;
      }
    });
    contentBtn?.classList.toggle("is-active", state.view === "content");
    if (todoBtn && todoDoc) {
      todoBtn.classList.toggle("is-active", state.view === "todo");
      if (todoCntEl) {
        todoCntEl.textContent = String(todoDoc.openCount);
        todoCntEl.classList.toggle("qs-tag--warn", todoDoc.openCount > 0);
        todoCntEl.classList.toggle("qs-tag--ok", todoDoc.openCount === 0);
      }
      if (isSearching) {
        const hits = todoDoc.items.filter((it) => matchesTodoQuery(it, ql)).length;
        todoBtn.classList.toggle("is-dimmed", hits === 0);
        if (todoHitEl) { todoHitEl.hidden = false; todoHitEl.textContent = hits > 0 ? `${hits} 命中` : "0"; }
      } else {
        todoBtn.classList.remove("is-dimmed");
        if (todoHitEl) todoHitEl.hidden = true;
      }
    }
    if (cuCntEl) {
      const len = updates().length;
      cuCntEl.textContent = String(len);
      cuCntEl.classList.toggle("qs-tag--ok", len > 0);
    }
  };

  const renderStage = (resetScroll = true) => {
    stageAc.abort();
    stageAc = new AbortController();
    const sig = stageAc.signal;
    stageEl.innerHTML = state.view === "content"
      ? renderContentStageHtml(updates(), isAdmin)
      : (state.view === "todo" && todoDoc
          ? renderTodoStageHtml(todoDoc, state, { editable: isAdmin, meta: info?.todoMeta || null })
          : renderTimelineStageHtml(versions, state));
    if (resetScroll) {
      const scroller = stageEl.querySelector(".cl-scroll-body");
      if (scroller) scroller.scrollTop = 0;
    }

    const expandBtn = stageEl.querySelector("#cl-expand-all");
    expandBtn?.addEventListener("click", () => {
      const items = [...stageEl.querySelectorAll("details.cl-tl-item")];
      const shouldOpen = items.some((d) => !d.open);
      state.expandAll = shouldOpen;
      items.forEach((d) => { d.open = shouldOpen; });
      expandBtn.textContent = shouldOpen ? "全部收起" : "全部展开";
    }, { signal: sig });

    stageEl.querySelector("#cl-search-all-vers")?.addEventListener("click", () => {
      state.searchVerId = "";
      state.cat = "all";
      syncRail();
      renderStage(true);
    }, { signal: sig });

    stageEl.querySelectorAll(".js-cl-cat").forEach((btn) => btn.addEventListener("click", () => {
      const next = btn.dataset.cat || "all";
      if (state.cat === next) return;
      state.cat = next;
      state.expandAll = false;
      renderStage(true);
    }, { signal: sig }));

    stageEl.querySelectorAll(".js-todo-filter").forEach((btn) => btn.addEventListener("click", () => {
      const next = btn.dataset.todoFilter || "open";
      if (state.todoFilter === next) return;
      state.todoFilter = next;
      state.expandAll = false;
      renderStage(true);
    }, { signal: sig }));

    if (isAdmin && state.view === "todo" && todoDoc) {
      bindTodoStageActions({
        stageEl,
        info,
        todoDoc,
        signal: sig,
        onUpdated: applyModalTodoUpdate
      });
    }

    if (isAdmin && state.view === "content") {
      stageEl.querySelector("#cl-cu-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const title = stageEl.querySelector("#cl-cu-title")?.value.trim();
        if (!title) return;
        try {
          const res = await apiRequest("/api/admin/content-updates", {
            method: "POST",
            body: JSON.stringify({ category: stageEl.querySelector("#cl-cu-cat").value, title })
          });
          info.contentUpdates = res.updates || [];
          showToast("已记录到内容更新动态", "ok");
          syncRail();
          renderStage(false);
        } catch (err) { showToast(err.message, "bad"); }
      }, { signal: sig });
      stageEl.querySelectorAll(".js-del-cu").forEach((btn) => btn.addEventListener("click", async () => {
        try {
          const res = await apiRequest(`/api/admin/content-updates/${encodeURIComponent(btn.dataset.cuId)}`, { method: "DELETE" });
          info.contentUpdates = res.updates || [];
          syncRail();
          renderStage(false);
        } catch (err) { showToast(err.message, "bad"); }
      }, { signal: sig }));
    }
  };

  const applySearch = (val) => {
    const next = String(val || "").trim();
    const keepView = state.view === "todo" && Boolean(todoDoc);
    if (next === state.q && (state.view === "version" || keepView)) return;
    state.q = next;
    state.searchVerId = "";
    state.cat = "all";
    if (next && !keepView) state.view = "version";
    syncRail();
    renderStage(true);
  };

  modal.querySelector("#cl-close")?.addEventListener("click", closeModal, { signal: modalSig });
  verBtns.forEach((btn) => btn.addEventListener("click", () => {
    const vid = btn.dataset.ver || versions[0]?.id || "";
    state.view = "version";
    state.cat = "all";
    if (state.q) {
      state.searchVerId = state.searchVerId === vid ? "" : vid;
    } else {
      if (state.activeVerId === vid && stageEl.childElementCount > 0) return;
      state.activeVerId = vid;
      state.expandAll = false;
    }
    syncRail();
    renderStage(true);
  }, { signal: modalSig }));

  contentBtn?.addEventListener("click", () => {
    if (state.view === "content") return;
    state.view = "content";
    syncRail();
    renderStage(true);
  }, { signal: modalSig });

  todoBtn?.addEventListener("click", () => {
    if (state.view === "todo") return;
    state.view = "todo";
    state.expandAll = false;
    syncRail();
    renderStage(true);
  }, { signal: modalSig });

  qEl?.addEventListener("compositionstart", () => { composing = true; }, { signal: modalSig });
  qEl?.addEventListener("compositionend", () => { composing = false; clearTimeout(searchTimer); applySearch(qEl.value); }, { signal: modalSig });
  qEl?.addEventListener("input", () => {
    if (composing) return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applySearch(qEl.value), 120);
  }, { signal: modalSig });
  qEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); clearTimeout(searchTimer); applySearch(qEl.value); }
    else if (e.key === "Escape" && qEl.value) { e.preventDefault(); e.stopPropagation(); qEl.value = ""; clearTimeout(searchTimer); applySearch(""); }
  }, { signal: modalSig });
  clearBtn?.addEventListener("click", () => {
    if (qEl) { qEl.value = ""; qEl.focus(); }
    clearTimeout(searchTimer);
    applySearch("");
  }, { signal: modalSig });

  modal.querySelector("#cl-auto-pop")?.addEventListener("change", (e) => {
    const s = getGlobalSettings();
    s.autoPopupUpdates = Boolean(e.target.checked);
    saveGlobalSettings(s);
    showToast(s.autoPopupUpdates ? "已开启：有新更新时将自动弹出提示" : "已关闭：有新更新时仅显示红点提醒", "ok");
  }, { signal: modalSig });

  window.addEventListener("keydown", (e) => {
    if (modal.hidden) { teardown(); return; }
    if (e.key === "Escape") { closeModal(); return; }
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const curIdx = railOrder.findIndex((r) => (r.view === "version" ? state.view === "version" && state.activeVerId === r.id : state.view === r.view));
    const nextIdx = (curIdx + (e.key === "ArrowDown" ? 1 : -1) + railOrder.length) % railOrder.length;
    const target = railOrder[nextIdx];
    state.view = target.view;
    state.cat = "all";
    if (target.view === "version") {
      if (state.q) state.searchVerId = target.id;
      else { state.activeVerId = target.id; state.expandAll = false; }
    } else if (target.view === "todo") {
      state.expandAll = false;
    }
    syncRail();
    renderStage(true);
    modal.querySelector(".cl-rail-item.is-active")?.scrollIntoView({ block: "nearest" });
  }, { signal: modalSig });

  if (isAdmin) {
    window.addEventListener("qs:todo-updated", (e) => {
      const d = e.detail;
      if (!d || typeof d.todo !== "string") return;
      applyModalTodoUpdate({ todo: d.todo, todoMeta: d.todoMeta || null });
    }, { signal: modalSig });
  }

  syncRail();
  renderStage(true);
};
