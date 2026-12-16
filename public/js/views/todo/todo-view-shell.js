import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { storageGetJson, storageSetJson } from "../../core/storage.js";
import { uploadTodoScreenshotFile } from "../../features/shell/todo-actions.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { TODO_LABEL_META } from "../../features/shell/todo-render.js";
import { filterWorkspaceItems } from "./todo-board.js";

const PREF_KEY = "qs_todo_workspace_pref";
const MAX_PENDING_SHOTS = 6;
export const DEFAULT_SIDE_W = 228;
export const DEFAULT_INSP_W = 430;

export const SCOPE_LABELS = {
  open: "待处理事项",
  starred: "今日焦点 ★",
  priority: "高优重点 (P0/P1)",
  done: "已完成归档",
  all: "全部事项"
};

const clamp = (v, lo, hi, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : fb;
};

export const loadWorkspacePref = () => {
  const raw = storageGetJson(PREF_KEY, null);
  const validModes = new Set(["board", "list", "tools"]);
  const validListBy = new Set(["group", "milestone", "priority"]);
  return {
    mode: validModes.has(raw?.mode) ? raw.mode : "board",
    boardBy: raw?.boardBy === "module" ? "module" : "status",
    listBy: validListBy.has(raw?.listBy) ? raw.listBy : "group",
    sideCollapsed: Boolean(raw?.sideCollapsed),
    sideWidth: clamp(raw?.sideWidth, 180, 360, DEFAULT_SIDE_W),
    inspWidth: clamp(raw?.inspWidth, 340, 680, DEFAULT_INSP_W),
    expandedCols: Array.isArray(raw?.expandedCols) ? raw.expandedCols.slice(0, 12) : [],
    collapsedCols: Array.isArray(raw?.collapsedCols) ? raw.collapsedCols.slice(0, 12) : []
  };
};

export const persistWorkspacePref = (state) => storageSetJson(PREF_KEY, {
  mode: state.mode,
  boardBy: state.boardBy,
  listBy: state.listBy,
  sideCollapsed: state.sideCollapsed,
  sideWidth: state.sideWidth,
  inspWidth: state.inspWidth,
  expandedCols: [...(state.expandedCols || [])],
  collapsedCols: [...(state.collapsedCols || [])]
});

export const buildTodoWorkspaceShellHtml = (state) => `
  <div class="qtp-shell ${state.sideCollapsed ? "is-side-collapsed" : ""}" id="qtp-shell" style="--qtp-side-w:${state.sideWidth || DEFAULT_SIDE_W}px;--qti-w:${state.inspWidth || DEFAULT_INSP_W}px;">
    <aside class="qtp-side" id="qtp-side" aria-label="规划分组导航"></aside>
    <div class="qtp-resizer" id="qtp-side-resizer" role="separator" aria-orientation="vertical" title="拖动调整左侧栏宽度（双击还原默认）"></div>
    <main class="qtp-main">
      <header class="qtp-main-head">
        <div class="qtp-head-l">
          <button type="button" id="qtp-side-toggle" class="qtp-collapse-btn" title="${state.sideCollapsed ? "展开左侧栏" : "收起左侧栏，扩展全宽画布"}" aria-label="切换左侧栏">${state.sideCollapsed ? "☰" : "◧"}</button>
          <h2 id="qtp-heading" class="qtp-heading">项目规划</h2>
          <span id="qtp-count-tag" class="qs-tag">0 项</span>
          <span id="qtp-sync-pill" class="qs-tag qs-tag--warn" hidden>未写回</span>
        </div>
        <div class="qtp-head-r">
          <div class="qtp-search" id="qtp-search-wrap">
            <input id="qtp-q" type="text" autocomplete="off" placeholder="搜 #编号、标题、#标签…">
            <button type="button" id="qtp-q-clear" class="cl-search-clear" title="清空" aria-label="清空搜索" hidden>×</button>
          </div>
          <div class="qtp-filter-anchor" id="qtp-filter-anchor">
            <button type="button" id="qtp-filter-btn" class="qs-btn qs-btn--ghost qs-btn--sm" aria-expanded="false">筛选<span id="qtp-filter-dot" class="qtp-filter-dot" hidden></span></button>
            <div id="qtp-filter-pop" class="qtp-filter-pop" hidden>
              <div class="qtp-fp-sec">
                <div class="qtp-fp-lbl">按类型标签</div>
                <div class="qtp-fp-chips" id="qtp-fp-labels">
                  ${TODO_LABEL_META.map((l) => `<button type="button" class="qtb-lbl is-${l.tone} js-fp-lbl" data-lbl="${l.key}">${l.label}</button>`).join("")}
                </div>
              </div>
              <div class="qtp-fp-sec">
                <div class="qtp-fp-lbl">按版本里程碑</div>
                <div class="qtp-fp-chips" id="qtp-fp-ms"></div>
              </div>
              <div class="qtp-fp-foot">
                <button type="button" id="qtp-fp-clear" class="qs-btn qs-btn--ghost qs-btn--sm">清空筛选</button>
                <button type="button" id="qtp-fp-close" class="qs-btn qs-btn--primary qs-btn--sm">完成</button>
              </div>
            </div>
          </div>
          <div id="qtp-submode-slot"></div>
          <div id="qtp-mode-slot"></div>
          <button type="button" id="qtp-remote-btn" class="qs-btn qs-btn--ghost qs-btn--sm" title="配置规划数据源（本地 / 直连公网 / 直连内网）">数据源</button>
          <button type="button" id="qtp-new-btn" class="qs-btn qs-btn--primary qs-btn--sm" title="按 C 快速新建">+ 新建</button>
        </div>
      </header>

      <div id="qtp-undo-bar" class="qtp-undo-bar" hidden></div>

      <form id="qtp-composer" class="qtp-composer" hidden>
        <div class="qtp-comp-row">
          <input id="qtp-title" type="text" placeholder="输入待办标题（支持 Ctrl+V 直接粘贴截图，回车入库，Esc 收起）…" aria-label="待办标题" maxlength="120" required class="qtp-comp-in">
          <input id="qtp-group" list="qtp-groups-dl" value="工程治理与发布收口" placeholder="分组" maxlength="40" class="qtp-comp-grp">
          <datalist id="qtp-groups-dl"></datalist>
          <div class="qtp-comp-pri" id="qtp-comp-pri" role="group" aria-label="优先级">
            <button type="button" class="qti-seg-btn js-comp-pri" data-val="p0" title="优先级 P0（最高）">P0</button>
            <button type="button" class="qti-seg-btn js-comp-pri is-active" data-val="p1" title="优先级 P1（重要）">P1</button>
            <button type="button" class="qti-seg-btn js-comp-pri" data-val="p2" title="优先级 P2（常规）">P2</button>
            <button type="button" class="qti-seg-btn js-comp-pri" data-val="" title="不设优先级">无</button>
          </div>
          <input id="qtp-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
          <button type="button" id="qtp-pick-shot" class="qs-btn qs-btn--ghost qs-btn--sm">贴图</button>
          <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">添加</button>
          <button type="button" id="qtp-comp-close" class="qtf-icon-btn is-close" title="收起 (Esc)" aria-label="收起">×</button>
        </div>
        <div class="qtf-attach-list" id="qtp-attach-list" hidden></div>
      </form>

      <div class="qtp-work-area">
        <div class="qtp-scroll" id="qtp-scroll"></div>
        <div class="qtp-resizer is-insp" id="qti-resizer" role="separator" aria-orientation="vertical" hidden title="拖动调整详情面板宽度（双击还原默认）"></div>
        <aside class="qti-host" id="qti-host" hidden aria-label="待办详情检查器"></aside>
      </div>
    </main>
  </div>
`;

export const bindTodoComposerAndShortcuts = ({
  container,
  inspHostEl,
  scrollEl,
  groupInput,
  getTodoDoc,
  state,
  signal,
  onWorkspacePayload,
  onRenderInspector
}) => {
  const composerEl = container.querySelector("#qtp-composer");
  const titleEl = container.querySelector("#qtp-title");
  const attachListEl = container.querySelector("#qtp-attach-list");
  let curPri = "p1";
  let pendingShots = [];
  let uploading = false;
  let submitting = false;

  const openComposer = () => {
    showAnimated(composerEl);
    if (state.group) groupInput.value = state.group;
    titleEl.focus();
  };
  const closeComposer = () => { animateOutAndHide(composerEl, { timeoutMs: 120 }); };

  container.querySelector("#qtp-new-btn")?.addEventListener("click", () => {
    if (composerEl.hidden || composerEl.classList.contains("is-leaving")) openComposer();
    else closeComposer();
  }, { signal });
  container.querySelector("#qtp-comp-close")?.addEventListener("click", closeComposer, { signal });

  container.querySelector("#qtp-comp-pri")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-comp-pri");
    if (!btn) return;
    curPri = btn.dataset.val ?? "";
    container.querySelectorAll(".js-comp-pri").forEach((b) => b.classList.toggle("is-active", b === btn));
  }, { signal });

  const renderPendingShots = () => {
    attachListEl.hidden = pendingShots.length === 0;
    attachListEl.innerHTML = pendingShots.map((s, idx) => `<span class="qtf-attach-item"><img class="cl-todo-thumb" src="${escapeHtml(s.url)}" alt="截图 ${idx + 1}" loading="lazy" decoding="async"><button type="button" class="qtf-attach-rm js-rm-shot" data-idx="${idx}" title="移除截图" aria-label="移除截图">×</button></span>`).join("");
  };

  attachListEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-rm-shot");
    if (!btn) return;
    pendingShots.splice(Number(btn.dataset.idx), 1);
    renderPendingShots();
  }, { signal });

  const handleFiles = async (files) => {
    const imgs = [...(files || [])].filter((f) => String(f?.type || "").startsWith("image/"));
    if (!imgs.length || uploading) return;
    const remain = MAX_PENDING_SHOTS - pendingShots.length;
    if (remain <= 0) return showToast(`单条待办最多附带 ${MAX_PENDING_SHOTS} 张截图`, "bad");
    showAnimated(composerEl);
    uploading = true;
    try {
      for (const f of imgs.slice(0, remain)) {
        const res = await uploadTodoScreenshotFile(f, signal);
        if (signal.aborted || !res?.url) return;
        pendingShots.push({ url: res.url, mdToken: res.mdToken });
      }
      renderPendingShots();
      showToast("截图已附带，回车即可入库", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message || "上传失败", "bad"); }
    finally { uploading = false; }
  };

  composerEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submitting || uploading) return;
    const title = titleEl.value.trim();
    if (!title) return;
    submitting = true;
    try {
      const res = await apiRequest("/api/admin/todo", {
        method: "PUT",
        body: JSON.stringify({
          action: "add",
          group: groupInput.value.trim() || state.group || "工程治理与发布收口",
          status: "todo",
          priority: curPri,
          labels: state.label ? [state.label] : [],
          milestone: state.milestone || "",
          title,
          details: pendingShots.map((s) => s.mdToken).join("\n")
        }),
        signal
      });
      if (!signal.aborted) {
        titleEl.value = "";
        pendingShots = [];
        renderPendingShots();
        showToast("已添加到待办清单", "ok");
        onWorkspacePayload(res);
      }
    } catch (err) { if (!signal.aborted) showToast(err.message || "添加失败", "bad"); }
    finally { submitting = false; }
  }, { signal });

  container.addEventListener("paste", (e) => {
    if (inspHostEl.contains(e.target)) return;
    const files = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith("image/")).map((i) => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); handleFiles(files); }
  }, { signal });

  const fileInput = container.querySelector("#qtp-file");
  container.querySelector("#qtp-pick-shot")?.addEventListener("click", () => fileInput.click(), { signal });
  fileInput.addEventListener("change", () => { handleFiles(fileInput.files); fileInput.value = ""; }, { signal });

  // Linear 键盘流：C 唤起新建、J/K 上下切任务、Esc 收起新建或检查器
  window.addEventListener("keydown", (e) => {
    if (document.querySelector(".modal-backdrop:not([hidden]):not(.modal-closing)")) return;
    const tag = document.activeElement?.tagName;
    const editing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
    if (e.key === "Escape") {
      if (!composerEl.hidden && composerEl.contains(document.activeElement)) { closeComposer(); return; }
      if (state.selectedId) {
        state.selectedId = "";
        onRenderInspector();
        scrollEl.querySelectorAll(".is-selected").forEach((n) => n.classList.remove("is-selected"));
        return;
      }
      if (!composerEl.hidden) closeComposer();
      return;
    }
    if (editing || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = String(e.key || "").toLowerCase();
    if (k === "c") { e.preventDefault(); openComposer(); return; }
    if (k === "j" || k === "k") {
      const { list } = filterWorkspaceItems(getTodoDoc(), state);
      if (!list.length) return;
      e.preventDefault();
      const idx = list.findIndex((x) => x.id === state.selectedId);
      const nextIdx = k === "j" ? (idx + 1) % list.length : (idx <= 0 ? list.length - 1 : idx - 1);
      state.selectedId = list[nextIdx].id;
      scrollEl.querySelectorAll("[data-card-id]").forEach((n) => {
        if (!n.classList.contains("js-card-toggle")) n.classList.toggle("is-selected", n.dataset.cardId === state.selectedId);
      });
      onRenderInspector();
    }
  }, { signal });
};

/** 绑定左右分隔条拖拽调宽（顺滑拖拽、双击还原默认宽度并持久化记忆） */
export const bindWorkspaceResizers = ({ shellEl, state, signal }) => {
  const bindDrag = (handleEl, { min, max, fallback, cssVar, stateKey, invert = false }) => {
    if (!handleEl) return;
    let dragging = false;
    let startX = 0;
    let startW = fallback;
    handleEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (!invert && state.sideCollapsed) return;
      e.preventDefault();
      dragging = true;
      startX = e.clientX;
      startW = state[stateKey] || fallback;
      try { handleEl.setPointerCapture?.(e.pointerId); } catch {}
      handleEl.classList.add("is-dragging");
      shellEl.classList.add("is-resizing");
    }, { signal });
    window.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const nextW = Math.max(min, Math.min(max, Math.round(startW + (invert ? -dx : dx))));
      state[stateKey] = nextW;
      shellEl.style.setProperty(cssVar, `${nextW}px`);
    }, { signal });
    const stop = () => {
      if (!dragging) return;
      dragging = false;
      handleEl.classList.remove("is-dragging");
      shellEl.classList.remove("is-resizing");
      persistWorkspacePref(state);
    };
    window.addEventListener("pointerup", stop, { signal });
    window.addEventListener("pointercancel", stop, { signal });
    handleEl.addEventListener("dblclick", () => {
      state[stateKey] = fallback;
      shellEl.style.setProperty(cssVar, `${fallback}px`);
      persistWorkspacePref(state);
    }, { signal });
  };

  bindDrag(shellEl.querySelector("#qtp-side-resizer"), {
    min: 180, max: 360, fallback: DEFAULT_SIDE_W, cssVar: "--qtp-side-w", stateKey: "sideWidth", invert: false
  });
  bindDrag(shellEl.querySelector("#qti-resizer"), {
    min: 340, max: 680, fallback: DEFAULT_INSP_W, cssVar: "--qti-w", stateKey: "inspWidth", invert: true
  });
};
