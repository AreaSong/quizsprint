import { escapeHtml } from "../../api.js";
import { storageGetJson, storageSetJson } from "../../core/storage.js";
import { readCurrentPageContext } from "./todo-actions.js";

const POS_STORAGE_KEY = "qs_todo_float_pref";
const DEFAULT_W = 448;
const DEFAULT_H = 560;
const MIN_W = 340;
const MIN_H = 320;

export const loadFloatPref = () => {
  const raw = storageGetJson(POS_STORAGE_KEY, null);
  if (!raw || typeof raw !== "object") {
    return { x: null, y: null, w: DEFAULT_W, h: DEFAULT_H, minimized: false, includeCtx: true, composeOpen: false };
  }
  return {
    x: Number.isFinite(raw.x) ? raw.x : null,
    y: Number.isFinite(raw.y) ? raw.y : null,
    w: Number.isFinite(raw.w) ? raw.w : (raw.wide ? 640 : DEFAULT_W),
    h: Number.isFinite(raw.h) ? raw.h : DEFAULT_H,
    minimized: Boolean(raw.minimized),
    includeCtx: raw.includeCtx !== false,
    composeOpen: Boolean(raw.composeOpen)
  };
};

export const saveFloatPref = (pref) => {
  storageSetJson(POS_STORAGE_KEY, pref);
};

export const clampFloatBox = (x, y, w, h) => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxW = Math.max(MIN_W, Math.min(1080, vw - 24));
  const maxH = Math.max(MIN_H, vh - 24);
  const nextW = Math.round(Math.max(MIN_W, Math.min(maxW, w || DEFAULT_W)));
  const nextH = Math.round(Math.max(MIN_H, Math.min(maxH, h || DEFAULT_H)));
  const maxX = Math.max(12, vw - nextW - 12);
  const maxY = Math.max(12, vh - Math.min(nextH, 80) - 12);
  return {
    w: nextW,
    h: nextH,
    x: Math.round(Math.max(12, Math.min(maxX, x ?? (vw - nextW - 18)))),
    y: Math.round(Math.max(12, Math.min(maxY, y ?? 66)))
  };
};

export const applyFloatGeometry = (el, pref) => {
  el.classList.toggle("is-min", Boolean(pref.minimized));
  if (window.innerWidth <= 720) {
    el.style.left = "";
    el.style.top = "";
    el.style.right = "";
    el.style.width = "";
    el.style.height = "";
    return;
  }
  const box = clampFloatBox(pref.x, pref.y, pref.w, pref.h);
  el.style.left = `${box.x}px`;
  el.style.top = `${box.y}px`;
  el.style.right = "auto";
  el.style.width = `${box.w}px`;
  el.style.height = pref.minimized ? "auto" : `${box.h}px`;
};

export const resetFloatSize = (el, pref) => {
  pref.w = DEFAULT_W;
  pref.h = DEFAULT_H;
  pref.x = null;
  pref.y = null;
  applyFloatGeometry(el, pref);
  saveFloatPref(pref);
};

export const buildFloatShellHtml = (pref, groups) => {
  const presetGroups = [...new Set([...groups.map((g) => g.name), "新需求规划", "性能与架构优化", "产品功能与体验规划", "近期发布与依赖治理"])];
  const defGroup = presetGroups.includes("新需求规划") ? "新需求规划" : (presetGroups[0] || "新需求规划");
  const curRoute = String(window.location.hash || "#banks").split("?")[0] || "#banks";
  return `
    <div class="qtf-head" id="qtf-drag-handle" title="按住拖动浮窗位置 · 双击还原默认大小">
      <div class="qtf-head-l">
        <span class="qtf-grip" aria-hidden="true">⋮⋮</span>
        <strong class="qtf-title">规划待办</strong>
        <span class="qs-tag qs-tag--warn qtf-open-tag" id="qtf-open-cnt">0</span>
        <span class="qtf-dirty-dot" id="qtf-dirty-dot" title="有网页修改尚未写回 TODO.md" hidden></span>
      </div>
      <div class="qtf-head-r">
        <button type="button" class="qtf-icon-btn" id="qtf-full-btn" title="切换为独立全页规划主页 (#todo)">全页</button>
        <button type="button" class="qtf-icon-btn" id="qtf-copy-top" title="复制最新 TODO.md">复制</button>
        <button type="button" class="qtf-icon-btn" id="qtf-raw-top" title="编辑 TODO.md 原文">原文</button>
        <button type="button" class="qtf-icon-btn" id="qtf-min-btn" title="折叠/展开浮窗">${pref.minimized ? "展开" : "收起"}</button>
        <button type="button" class="qtf-icon-btn is-close" id="qtf-close-btn" title="关闭浮窗 (Alt+T)" aria-label="关闭待办浮窗">×</button>
      </div>
    </div>
    <div class="qtf-content" id="qtf-content">
      <form class="qtf-compose ${pref.composeOpen ? "is-open" : ""}" id="qtf-compose-form">
        <div class="qtf-compose-row">
          <input id="qtf-title" type="text" placeholder="边测边记：输入想法或 Ctrl+V 直接粘贴截图…" aria-label="待办标题" maxlength="120" required class="qtf-in-title">
          <input id="qtf-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
          <button type="button" id="qtf-pick-shot" class="qs-btn qs-btn--ghost qs-btn--sm" title="选择或拖拽/粘贴截图">贴图</button>
          <button type="button" id="qtf-more-btn" class="qs-btn qs-btn--ghost qs-btn--sm" aria-expanded="${pref.composeOpen ? "true" : "false"}" title="展开分组、优先级与细节选项">${pref.composeOpen ? "精简" : "选项"}</button>
          <button type="submit" id="qtf-submit" class="qs-btn qs-btn--primary qs-btn--sm">记下</button>
        </div>
        <div class="qtf-compose-extra" id="qtf-compose-extra" ${pref.composeOpen ? "" : "hidden"}>
          <div class="qtf-compose-row">
            <input id="qtf-group" list="qtf-groups-dl" value="${escapeHtml(defGroup)}" placeholder="分组" maxlength="40" class="cl-todo-in-group">
            <datalist id="qtf-groups-dl">${presetGroups.map((g) => `<option value="${escapeHtml(g)}"></option>`).join("")}</datalist>
            <select id="qtf-pri" class="manage-select-sm cl-todo-in-pri" aria-label="优先级">
              <option value="p1" selected>P1 高优</option>
              <option value="p0">P0 紧急</option>
              <option value="p2">P2 常规</option>
              <option value="">无标记</option>
            </select>
            <button type="button" id="qtf-ctx-toggle" class="qtf-ctx-chip ${pref.includeCtx ? "is-on" : ""}" aria-pressed="${pref.includeCtx ? "true" : "false"}" title="记录当前测试页面路由与视口尺寸">
              <span>附带当前页</span>
              <code id="qtf-ctx-val">${escapeHtml(readCurrentPageContext())}</code>
            </button>
          </div>
          <div class="qtf-compose-row">
            <input id="qtf-note" type="text" placeholder="补充细节（可选，提交时自动归入子说明）" maxlength="300" class="qtf-in-note">
          </div>
        </div>
        <div class="qtf-attach-list" id="qtf-attach-list" hidden></div>
      </form>
      <div class="qtf-search-bar">
        <div class="qtf-search-row">
          <input id="qtf-q" type="text" autocomplete="off" placeholder="筛选待办关键词…">
          <button type="button" id="qtf-q-clear" class="cl-search-clear" title="清空" aria-label="清空筛选" hidden>×</button>
        </div>
        <button type="button" id="qtf-route-only" class="qtf-ctx-chip" aria-pressed="false" title="仅显示包含当前路由标记的待办">
          <span>仅本页</span><code id="qtf-route-tag">${escapeHtml(curRoute)}</code>
        </button>
      </div>
      <div class="qtf-stage" id="qtf-stage"></div>
    </div>
    <span class="qtf-rz qtf-rz-e" data-dir="e" aria-hidden="true"></span>
    <span class="qtf-rz qtf-rz-w" data-dir="w" aria-hidden="true"></span>
    <span class="qtf-rz qtf-rz-s" data-dir="s" aria-hidden="true"></span>
    <span class="qtf-rz qtf-rz-se" data-dir="se" title="拖拽自由调整浮窗大小" aria-hidden="true"></span>
  `;
};

export const bindFloatDrag = (el, handle, pref, signal) => {
  let drag = null;
  handle.addEventListener("dblclick", (e) => {
    if (window.innerWidth <= 720 || e.target.closest("button")) return;
    resetFloatSize(el, pref);
  }, { signal });

  handle.addEventListener("pointerdown", (e) => {
    if (window.innerWidth <= 720 || e.button !== 0 || e.target.closest("button")) return;
    const rect = el.getBoundingClientRect();
    drag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origX: rect.left, origY: rect.top };
    handle.setPointerCapture?.(e.pointerId);
    el.classList.add("is-dragging");
  }, { signal });

  handle.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const box = clampFloatBox(drag.origX + (e.clientX - drag.startX), drag.origY + (e.clientY - drag.startY), pref.w, pref.h);
    el.style.left = `${box.x}px`;
    el.style.top = `${box.y}px`;
    el.style.right = "auto";
    pref.x = box.x;
    pref.y = box.y;
  }, { signal });

  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    el.classList.remove("is-dragging");
    saveFloatPref(pref);
  };
  handle.addEventListener("pointerup", endDrag, { signal });
  handle.addEventListener("pointercancel", endDrag, { signal });
};

/** 绑定东/西/南/东南四向边缘拉伸，自由调整浮窗宽高并持久化 */
export const bindFloatResize = (el, pref, signal) => {
  let rz = null;
  el.querySelectorAll(".qtf-rz").forEach((handle) => {
    handle.addEventListener("pointerdown", (e) => {
      if (window.innerWidth <= 720 || pref.minimized || e.button !== 0) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      rz = {
        id: e.pointerId,
        dir: handle.dataset.dir || "se",
        startX: e.clientX,
        startY: e.clientY,
        origX: rect.left,
        origY: rect.top,
        origW: rect.width,
        origH: rect.height
      };
      handle.setPointerCapture?.(e.pointerId);
      el.classList.add("is-dragging");
    }, { signal });

    handle.addEventListener("pointermove", (e) => {
      if (!rz || e.pointerId !== rz.id) return;
      const dx = e.clientX - rz.startX;
      const dy = e.clientY - rz.startY;
      let nextX = rz.origX;
      let nextW = rz.origW;
      let nextH = rz.origH;
      if (rz.dir.includes("e")) nextW = rz.origW + dx;
      if (rz.dir.includes("w")) {
        const clampedW = Math.max(MIN_W, Math.min(Math.min(1080, window.innerWidth - 24), rz.origW - dx));
        nextX = rz.origX + (rz.origW - clampedW);
        nextW = clampedW;
      }
      if (rz.dir.includes("s")) nextH = rz.origH + dy;
      const box = clampFloatBox(nextX, rz.origY, nextW, nextH);
      el.style.left = `${box.x}px`;
      el.style.width = `${box.w}px`;
      el.style.height = `${box.h}px`;
      pref.x = box.x;
      pref.w = box.w;
      pref.h = box.h;
    }, { signal });

    const endRz = (e) => {
      if (!rz || e.pointerId !== rz.id) return;
      rz = null;
      el.classList.remove("is-dragging");
      saveFloatPref(pref);
    };
    handle.addEventListener("pointerup", endRz, { signal });
    handle.addEventListener("pointercancel", endRz, { signal });
  });
};
