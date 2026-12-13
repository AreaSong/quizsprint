import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { storageGetJson, storageSetJson } from "../../core/storage.js";
import { uploadTodoScreenshotFile } from "../../features/shell/todo-actions.js";
import { TODO_LABEL_META } from "../../features/shell/todo-render.js";
import { openFormDialog } from "../../ui/dialog.js";
import { filterWorkspaceItems } from "./todo-board.js";

const PREF_KEY = "qs_todo_workspace_pref";
const MAX_PENDING_SHOTS = 6;

export const SCOPE_LABELS = {
  open: "全部未完成", starred: "今日焦点 ★", doing: "进行中", review: "待验收",
  priority: "高优重点 (P0/P1)", backlog: "想法池", all: "全部事项", done: "已完成"
};

export const TASK_TEMPLATES = {
  bug: { label: "Bug 缺陷", labels: ["bug"], priority: "p1", group: "近期发布与测试治理", details: "复现步骤：\n预期结果：\n实际表现：" },
  feat: { label: "新功能", labels: ["feat"], priority: "p1", group: "学员学习与刷题闭环", details: "需求背景：\n设计要点：\n验收标准：" },
  perf: { label: "性能优化", labels: ["perf"], priority: "p1", group: "性能与架构优化", details: "当前瓶颈指标：\n优化方案：\n目标提升：" }
};

export const DEFAULT_SIDE_W = 238;
export const DEFAULT_INSP_W = 430;
const clamp = (v, lo, hi, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : fb;
};

export const loadWorkspacePref = () => {
  const raw = storageGetJson(PREF_KEY, null);
  const validModes = new Set(["board", "table", "list", "milestones", "insights"]);
  return {
    mode: validModes.has(raw?.mode) ? raw.mode : "board",
    boardBy: raw?.boardBy === "module" ? "module" : "status",
    sideCollapsed: Boolean(raw?.sideCollapsed),
    sideWidth: clamp(raw?.sideWidth, 180, 380, DEFAULT_SIDE_W),
    inspWidth: clamp(raw?.inspWidth, 340, 680, DEFAULT_INSP_W)
  };
};

export const persistWorkspacePref = (state) => storageSetJson(PREF_KEY, {
  mode: state.mode,
  boardBy: state.boardBy,
  sideCollapsed: state.sideCollapsed,
  sideWidth: state.sideWidth,
  inspWidth: state.inspWidth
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
          <div class="qtp-search">
            <input id="qtp-q" type="text" autocomplete="off" placeholder="搜 #编号、标题、#标签、@版本…">
            <button type="button" id="qtp-q-clear" class="cl-search-clear" title="清空" hidden>×</button>
          </div>
          <div id="qtp-boardby-slot"></div>
          <div id="qtp-mode-slot"></div>
        </div>
      </header>

      <div class="qtp-views-bar" id="qtp-views-bar">
        <div class="qtp-saved-tabs" id="qtp-saved-tabs"></div>
        <div class="qtp-filter-pills">
          <select id="qtp-f-label" class="manage-select-sm qtp-mini-sel" aria-label="按标签筛选">
            <option value="">全标签</option>
            ${TODO_LABEL_META.map((l) => `<option value="${l.key}">#${l.label}</option>`).join("")}
          </select>
          <select id="qtp-f-ms" class="manage-select-sm qtp-mini-sel" aria-label="按里程碑筛选"><option value="">全里程碑</option></select>
          <button type="button" id="qtp-save-view" class="qtf-icon-btn" title="将当前筛选存为快捷视图">+ 存视图</button>
        </div>
      </div>

      <div id="qtp-focus-strip" class="qtp-focus-strip" hidden></div>
      <div id="qtp-undo-bar" class="qtp-undo-bar" hidden></div>

      <form id="qtp-add-form" class="qtp-quick-bar">
        <span class="qtp-plus" aria-hidden="true">+</span>
        <input id="qtp-title" type="text" placeholder="按 C 快速新建待办（支持 Ctrl+V 直接粘贴截图，回车入库）…" maxlength="120" required class="qtp-quick-in">
        <input id="qtp-group" list="qtp-groups-dl" value="新需求规划" placeholder="分组" maxlength="40" class="qtp-quick-grp">
        <datalist id="qtp-groups-dl"></datalist>
        <select id="qtp-pri" class="manage-select-sm qtp-quick-pri" aria-label="优先级">
          <option value="p1" selected>P1 高优</option><option value="p0">P0 紧急</option><option value="p2">P2 常规</option><option value="">无标记</option>
        </select>
        <select id="qtp-tpl" class="manage-select-sm qtp-mini-sel" aria-label="套用任务模板">
          <option value="">快速模板…</option>
          <option value="bug">Bug 缺陷</option><option value="feat">新功能</option><option value="perf">性能优化</option>
        </select>
        <input id="qtp-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
        <button type="button" id="qtp-pick-shot" class="qs-btn qs-btn--ghost qs-btn--sm">贴图</button>
        <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">添加</button>
        <div class="qtf-attach-list" id="qtp-attach-list" hidden style="width:100%;"></div>
      </form>

      <div class="qtp-work-area">
        <div class="qtp-scroll" id="qtp-scroll"></div>
        <div class="qtp-resizer is-insp" id="qti-resizer" role="separator" aria-orientation="vertical" hidden title="拖动调整详情面板宽度（双击还原默认）"></div>
        <aside class="qti-host" id="qti-host" hidden aria-label="待办详情检查器"></aside>
      </div>
    </main>
  </div>
`;

export const bindTodoQuickAddAndShortcuts = ({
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
  const attachListEl = container.querySelector("#qtp-attach-list");
  let pendingShots = [];
  let uploading = false;
  let submitting = false;

  const renderPendingShots = () => {
    attachListEl.hidden = pendingShots.length === 0;
    attachListEl.innerHTML = pendingShots.map((s, idx) => `<span class="qtf-attach-item"><img class="cl-todo-thumb" src="${escapeHtml(s.url)}" alt="截图 ${idx + 1}"><button type="button" class="qtf-attach-rm js-rm-shot" data-idx="${idx}" aria-label="移除">×</button></span>`).join("");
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

  container.querySelector("#qtp-tpl").addEventListener("change", async (e) => {
    const tpl = TASK_TEMPLATES[e.target.value];
    e.target.value = "";
    if (!tpl) return;
    const vals = await openFormDialog({
      title: `使用「${tpl.label}」模板新建待办`,
      submitText: "创建待办",
      maxWidth: 520,
      fields: [
        { name: "title", label: "标题", required: true, placeholder: "输入简明标题…" },
        { name: "group", label: "分组", value: tpl.group, required: true },
        { name: "milestone", label: "里程碑（可选）", placeholder: "如 v2.0.0" },
        { name: "details", label: "说明（已预填模板）", type: "textarea", rows: 5, value: tpl.details }
      ]
    });
    if (!vals || signal.aborted) return;
    try {
      const res = await apiRequest("/api/admin/todo", { method: "PUT", body: JSON.stringify({ action: "add", ...vals, priority: tpl.priority, labels: tpl.labels, status: "todo" }), signal });
      if (!signal.aborted) { showToast("已按模板创建待办", "ok"); onWorkspacePayload(res); }
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });

  container.querySelector("#qtp-add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submitting || uploading) return;
    const titleEl = container.querySelector("#qtp-title");
    const title = titleEl.value.trim();
    if (!title) return;
    submitting = true;
    try {
      const res = await apiRequest("/api/admin/todo", {
        method: "PUT",
        body: JSON.stringify({
          action: "add",
          group: groupInput.value.trim() || state.group || "新需求规划",
          status: state.scope === "doing" ? "doing" : (state.scope === "backlog" ? "backlog" : "todo"),
          priority: container.querySelector("#qtp-pri").value || "",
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
  container.querySelector("#qtp-pick-shot").addEventListener("click", () => fileInput.click(), { signal });
  fileInput.addEventListener("change", () => { handleFiles(fileInput.files); fileInput.value = ""; }, { signal });

  // Linear 风格键盘流：C 聚焦新建、J/K 上下切任务、Esc 关检查器
  window.addEventListener("keydown", (e) => {
    if (document.querySelector(".modal-backdrop:not([hidden])")) return;
    const tag = document.activeElement?.tagName;
    const editing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
    if (e.key === "Escape" && state.selectedId) {
      state.selectedId = "";
      onRenderInspector();
      scrollEl.querySelectorAll(".is-selected").forEach((n) => n.classList.remove("is-selected"));
      return;
    }
    if (editing || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = String(e.key || "").toLowerCase();
    if (k === "c") { e.preventDefault(); container.querySelector("#qtp-title")?.focus(); return; }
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

/** 绑定左右分隔条拖拽调宽（支持 PointerCapture 顺滑拖拽、双击还原默认宽度与持久化记忆） */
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
    min: 180, max: 380, fallback: DEFAULT_SIDE_W, cssVar: "--qtp-side-w", stateKey: "sideWidth", invert: false
  });
  bindDrag(shellEl.querySelector("#qti-resizer"), {
    min: 340, max: 680, fallback: DEFAULT_INSP_W, cssVar: "--qti-w", stateKey: "inspWidth", invert: true
  });
};
