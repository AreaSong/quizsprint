import { escapeHtml, showToast } from "../../api.js";
import { openFormDialog } from "../../ui/dialog.js";
import { animateOutAndRemove } from "../../ui/motion.js";
import { bindTodoStageActions, copyTextSafe, readCurrentPageContext, runTodoMutation, uploadTodoScreenshotFile } from "./todo-actions.js";
import { applyFloatGeometry, bindFloatDrag, bindFloatResize, buildFloatShellHtml, loadFloatPref, saveFloatPref } from "./todo-float-layout.js";
import { parseTodoDocument, renderTodoStageHtml } from "./todo-render.js";

const MAX_PENDING_SHOTS = 6;
let activeFloat = null;

/** 关闭并销毁超管非模态待办浮窗 */
export const closeTodoFloat = () => {
  activeFloat?.close();
};

/** 站点信息刷新时同步已打开的待办浮窗 */
export const syncOpenTodoFloat = (info) => {
  if (activeFloat && info) activeFloat.syncInfo(info);
};

const currentRouteTag = () => String(window.location.hash || "#banks").split("?")[0] || "#banks";

/** 打开或切换超管可拖动/可拉伸待办浮窗（非模态，切路由保持打开，支持粘贴/拖拽截图与切全页） */
export const toggleTodoFloat = (info, { forceOpen = false } = {}) => {
  if (activeFloat) {
    if (forceOpen) {
      activeFloat.unminimize();
      activeFloat.syncInfo(info);
      return;
    }
    activeFloat.close();
    return;
  }

  const pref = loadFloatPref();
  const ac = new AbortController();
  const sig = ac.signal;
  let stageAc = new AbortController();
  let curInfo = { todo: info?.todo || "", todoMeta: info?.todoMeta ? { ...info.todoMeta } : null };
  let todoDoc = parseTodoDocument(curInfo.todo);
  let lastSig = `${curInfo.todo}\n::${Boolean(curInfo.todoMeta?.dirtyInDb)}::${Boolean(curInfo.todoMeta?.hasBaseUpdate)}`;
  let pendingShots = [];
  let uploading = false;
  let submitting = false;
  let routeOnly = false;
  const state = { q: "", routeFilter: "", todoFilter: todoDoc.openCount > 0 ? "open" : "all", expandAll: false };

  const el = document.createElement("aside");
  el.id = "qs-todo-float";
  el.className = "qtf-win";
  el.setAttribute("role", "region");
  el.setAttribute("aria-label", "超管项目待办浮窗");
  el.innerHTML = buildFloatShellHtml(pref, todoDoc.groups);
  document.body.appendChild(el);
  applyFloatGeometry(el, pref);

  const stageEl = el.querySelector("#qtf-stage");
  const openCntEl = el.querySelector("#qtf-open-cnt");
  const dirtyDotEl = el.querySelector("#qtf-dirty-dot");
  const attachListEl = el.querySelector("#qtf-attach-list");
  const qEl = el.querySelector("#qtf-q");
  const qClearEl = el.querySelector("#qtf-q-clear");
  const ctxValEl = el.querySelector("#qtf-ctx-val");
  const ctxBtn = el.querySelector("#qtf-ctx-toggle");
  const routeOnlyBtn = el.querySelector("#qtf-route-only");
  const routeTagEl = el.querySelector("#qtf-route-tag");
  const moreBtn = el.querySelector("#qtf-more-btn");
  const extraEl = el.querySelector("#qtf-compose-extra");
  const composeForm = el.querySelector("#qtf-compose-form");
  const minBtn = el.querySelector("#qtf-min-btn");

  const applyUpdated = ({ todo, todoMeta }) => {
    const nextTodo = typeof todo === "string" ? todo : "";
    const nextMeta = todoMeta ? { ...todoMeta } : null;
    const nextSig = `${nextTodo}\n::${Boolean(nextMeta?.dirtyInDb)}::${Boolean(nextMeta?.hasBaseUpdate)}`;
    if (nextSig === lastSig) return;
    lastSig = nextSig;
    curInfo = { todo: nextTodo, todoMeta: nextMeta };
    todoDoc = parseTodoDocument(nextTodo);
    syncHeader();
    renderStage(false);
  };

  const renderPendingShots = () => {
    if (!attachListEl) return;
    attachListEl.hidden = pendingShots.length === 0;
    attachListEl.innerHTML = pendingShots.map((s, idx) => `
      <span class="qtf-attach-item">
        <img class="cl-todo-thumb" src="${escapeHtml(s.url)}" alt="待附截图 ${idx + 1}" loading="lazy" decoding="async">
        <button type="button" class="qtf-attach-rm js-rm-shot" data-idx="${idx}" title="移除截图" aria-label="移除截图">×</button>
      </span>
    `).join("");
    attachListEl.querySelectorAll(".js-rm-shot").forEach((b) => b.addEventListener("click", () => {
      pendingShots.splice(Number(b.dataset.idx), 1);
      renderPendingShots();
    }, { signal: sig }));
  };

  const syncHeader = () => {
    if (openCntEl) {
      openCntEl.textContent = String(todoDoc.openCount);
      openCntEl.classList.toggle("qs-tag--warn", todoDoc.openCount > 0);
      openCntEl.classList.toggle("qs-tag--ok", todoDoc.openCount === 0);
    }
    if (dirtyDotEl) dirtyDotEl.hidden = !curInfo?.todoMeta?.dirtyInDb;
    const dl = el.querySelector("#qtf-groups-dl");
    if (dl) {
      const names = [...new Set([...todoDoc.groups.map((g) => g.name), "新需求规划", "性能与架构优化", "产品功能与体验规划", "近期发布与依赖治理"])];
      dl.innerHTML = names.map((g) => `<option value="${escapeHtml(g)}"></option>`).join("");
    }
  };

  const renderStage = (resetScroll = false) => {
    stageAc.abort();
    stageAc = new AbortController();
    const sSig = stageAc.signal;
    state.routeFilter = routeOnly ? currentRouteTag() : "";
    stageEl.innerHTML = renderTodoStageHtml(todoDoc, state, {
      editable: true,
      meta: curInfo?.todoMeta || null,
      hideHead: true,
      hideQuickAdd: true
    });
    if (resetScroll) {
      const scroller = stageEl.querySelector(".cl-scroll-body");
      if (scroller) scroller.scrollTop = 0;
    }
    stageEl.querySelectorAll(".js-todo-filter").forEach((btn) => btn.addEventListener("click", () => {
      const next = btn.dataset.todoFilter || "open";
      if (state.todoFilter === next) return;
      state.todoFilter = next;
      state.expandAll = false;
      renderStage(true);
    }, { signal: sSig }));
    stageEl.querySelector("#cl-expand-all")?.addEventListener("click", () => {
      const items = [...stageEl.querySelectorAll("details.cl-tl-item")];
      const shouldOpen = items.some((d) => !d.open);
      state.expandAll = shouldOpen;
      items.forEach((d) => { d.open = shouldOpen; });
      const btn = stageEl.querySelector("#cl-expand-all");
      if (btn) btn.textContent = shouldOpen ? "全部收起" : "全部展开";
    }, { signal: sSig });
    bindTodoStageActions({ stageEl, info: curInfo, todoDoc, signal: sSig, onUpdated: applyUpdated });
  };

  const handleFiles = async (files) => {
    const imgs = [...(files || [])].filter((f) => String(f?.type || "").startsWith("image/"));
    if (!imgs.length || uploading) return;
    if (pendingShots.length >= MAX_PENDING_SHOTS) {
      showToast(`单条待办最多附带 ${MAX_PENDING_SHOTS} 张截图`, "bad");
      return;
    }
    uploading = true;
    try {
      for (const file of imgs.slice(0, MAX_PENDING_SHOTS - pendingShots.length)) {
        const res = await uploadTodoScreenshotFile(file, sig);
        if (sig.aborted || !res?.url) return;
        pendingShots.push({ url: res.url, mdToken: res.mdToken });
      }
      renderPendingShots();
      showToast("截图已附带，点「记下」即可存入待办", "ok");
    } catch (err) {
      if (!sig.aborted) showToast(err.message || "截图上传失败", "bad");
    } finally {
      uploading = false;
    }
  };

  composeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submitting || uploading) return;
    const titleEl = el.querySelector("#qtf-title");
    const noteEl = el.querySelector("#qtf-note");
    const title = titleEl.value.trim();
    if (!title) return;
    const detailLines = [];
    const note = noteEl.value.trim();
    if (note) detailLines.push(note);
    if (pref.includeCtx) detailLines.push(`测试上下文：${readCurrentPageContext()}`);
    for (const shot of pendingShots) detailLines.push(shot.mdToken);

    submitting = true;
    try {
      await runTodoMutation({
        action: "add",
        group: el.querySelector("#qtf-group").value.trim() || "新需求规划",
        priority: el.querySelector("#qtf-pri").value || "",
        title,
        details: detailLines.join("\n")
      }, {
        signal: sig,
        successMsg: "已记录到待办清单",
        onUpdated: (next) => {
          titleEl.value = "";
          noteEl.value = "";
          pendingShots = [];
          renderPendingShots();
          applyUpdated(next);
        }
      });
    } catch (err) {
      if (!sig.aborted) showToast(err.message || "添加失败", "bad");
    } finally {
      submitting = false;
    }
  }, { signal: sig });

  el.addEventListener("paste", (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const files = items.filter((i) => i.type.startsWith("image/")).map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    handleFiles(files);
  }, { signal: sig });

  el.addEventListener("dragover", (e) => {
    if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
    e.preventDefault();
    el.classList.add("is-dragover");
  }, { signal: sig });
  el.addEventListener("dragleave", (e) => {
    if (!el.contains(e.relatedTarget)) el.classList.remove("is-dragover");
  }, { signal: sig });
  el.addEventListener("drop", (e) => {
    el.classList.remove("is-dragover");
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    handleFiles(files);
  }, { signal: sig });

  const fileInput = el.querySelector("#qtf-file");
  el.querySelector("#qtf-pick-shot").addEventListener("click", () => fileInput.click(), { signal: sig });
  fileInput.addEventListener("change", () => { handleFiles(fileInput.files); fileInput.value = ""; }, { signal: sig });

  moreBtn.addEventListener("click", () => {
    pref.composeOpen = !pref.composeOpen;
    composeForm.classList.toggle("is-open", pref.composeOpen);
    extraEl.hidden = !pref.composeOpen;
    moreBtn.textContent = pref.composeOpen ? "精简" : "选项";
    moreBtn.setAttribute("aria-expanded", pref.composeOpen ? "true" : "false");
    saveFloatPref(pref);
  }, { signal: sig });

  ctxBtn.addEventListener("click", () => {
    pref.includeCtx = !pref.includeCtx;
    ctxBtn.classList.toggle("is-on", pref.includeCtx);
    ctxBtn.setAttribute("aria-pressed", pref.includeCtx ? "true" : "false");
    saveFloatPref(pref);
  }, { signal: sig });

  routeOnlyBtn.addEventListener("click", () => {
    routeOnly = !routeOnly;
    routeOnlyBtn.classList.toggle("is-on", routeOnly);
    routeOnlyBtn.setAttribute("aria-pressed", routeOnly ? "true" : "false");
    renderStage(true);
  }, { signal: sig });

  qEl.addEventListener("input", () => {
    state.q = qEl.value.trim();
    qClearEl.hidden = !state.q;
    renderStage(true);
  }, { signal: sig });
  qClearEl.addEventListener("click", () => {
    qEl.value = "";
    state.q = "";
    qClearEl.hidden = true;
    renderStage(true);
    qEl.focus();
  }, { signal: sig });

  el.querySelector("#qtf-copy-top").addEventListener("click", async () => {
    try {
      await copyTextSafe(curInfo?.todo || "");
      if (!sig.aborted) showToast("已复制最新 TODO.md 内容", "ok");
    } catch { if (!sig.aborted) showToast("复制失败，请点「原文」手动复制", "bad"); }
  }, { signal: sig });

  el.querySelector("#qtf-raw-top").addEventListener("click", async () => {
    const vals = await openFormDialog({
      title: "编辑 TODO.md 原文",
      description: "保存后先存于站内数据库（不影响生产一键更新）；本地开发时可点击「写回 TODO.md」同步落盘。",
      submitText: "保存原文",
      maxWidth: 680,
      fields: [{ name: "markdown", label: "Markdown 正文", type: "textarea", rows: 14, mono: true, required: true, value: curInfo?.todo || "" }]
    });
    if (!vals || sig.aborted) return;
    try {
      await runTodoMutation({ action: "save_raw", markdown: vals.markdown }, { signal: sig, successMsg: "已保存待办原文", onUpdated: applyUpdated });
    } catch (err) { if (!sig.aborted) showToast(err.message, "bad"); }
  }, { signal: sig });

  minBtn.addEventListener("click", () => {
    pref.minimized = !pref.minimized;
    minBtn.textContent = pref.minimized ? "展开" : "收起";
    applyFloatGeometry(el, pref);
    saveFloatPref(pref);
  }, { signal: sig });

  const close = () => {
    stageAc.abort();
    ac.abort();
    document.getElementById("top-todo-btn")?.classList.toggle("active", currentRouteTag() === "#todo");
    if (activeFloat?.el === el) activeFloat = null;
    el.removeAttribute("id");
    animateOutAndRemove(el, { timeoutMs: 140 });
  };
  el.querySelector("#qtf-close-btn").addEventListener("click", close, { signal: sig });
  el.querySelector("#qtf-full-btn").addEventListener("click", () => {
    close();
    window.location.hash = "#todo";
  }, { signal: sig });

  bindFloatDrag(el, el.querySelector("#qtf-drag-handle"), pref, sig);
  bindFloatResize(el, pref, sig);

  const updateCtx = () => {
    if (ctxValEl) ctxValEl.textContent = readCurrentPageContext();
    if (routeTagEl) routeTagEl.textContent = currentRouteTag();
    if (routeOnly) renderStage(false);
  };
  window.addEventListener("hashchange", updateCtx, { signal: sig });
  window.addEventListener("qs:route-changed", updateCtx, { signal: sig });
  window.addEventListener("resize", () => { updateCtx(); applyFloatGeometry(el, pref); }, { signal: sig });
  window.addEventListener("qs:todo-updated", (e) => {
    const d = e.detail;
    if (!d || typeof d.todo !== "string") return;
    applyUpdated({ todo: d.todo, todoMeta: d.todoMeta || null });
  }, { signal: sig });

  document.getElementById("top-todo-btn")?.classList.add("active");
  activeFloat = {
    el,
    close,
    unminimize: () => {
      if (!pref.minimized) return;
      pref.minimized = false;
      minBtn.textContent = "收起";
      applyFloatGeometry(el, pref);
      saveFloatPref(pref);
    },
    syncInfo: (nextInfo) => {
      if (!nextInfo) return;
      applyUpdated({ todo: nextInfo.todo || "", todoMeta: nextInfo.todoMeta || null });
    }
  };

  syncHeader();
  renderStage(true);
  if (!pref.minimized) el.querySelector("#qtf-title")?.focus();
};
