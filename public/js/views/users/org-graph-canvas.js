import { showToast } from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { bindFloatingDismiss } from "../../ui/floating.js";
import { iconSvg } from "../../ui/icons.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { notifyPopoverOpen } from "../../ui/surfaces.js";
import {
  buildEdgePath,
  buildForest,
  collectFocusSets,
  exportOrgGraphImage,
  findAncestorIds,
  layoutTree
} from "./org-graph-layout.js";
import {
  buildInspectorHtml,
  buildNodeHtml,
  buildStageShellHtml,
  collectLensMatchIds,
  renderMinimap,
  renderSearchResultsHtml,
  searchOrgNodes,
  showGraphContextMenu
} from "./org-graph-overlays.js";

/** 创建持久化画布状态，在编辑/刷新组织数据时保留视角与折展状态 */
export const createOrgGraphState = () => ({
  dir: storageGet("qs_org_graph_dir") === "horizontal" ? "horizontal" : "vertical",
  showMinimap: storageGet("qs_org_graph_minimap") !== "0",
  scale: 1, panX: 40, panY: 40, hasCamera: false,
  selectedId: "", lens: "", isFullscreen: false,
  collapsedSet: new Set()
});

/** 挂载「无限画布组织架构图」：视角记忆、搜索飞跃、小地图、右键治理、双向链路高亮、全屏与高清导出 */
export const mountOrgGraphView = (host, { units = [], isSuperAdmin = false, state = createOrgGraphState(), onAction, onCreateCollege } = {}) => {
  if (!host) return () => {};
  const ac = new AbortController();
  const { signal } = ac;

  if (!units.length) {
    document.body.classList.remove("org-graph-fs-lock");
    host.innerHTML = `
      <div class="org-graph-empty">
        <div class="empty-state-icon">${iconSvg("layers", 22)}</div>
        <strong style="font-size:0.9375rem;">暂无组织架构节点</strong>
        <p class="muted-text" style="margin:0;">创建第一个学院或独立班级后，这里将以可无限漫游的拓扑图呈现全站层级结构。</p>
        ${isSuperAdmin ? '<button type="button" id="og-empty-add" class="qs-btn qs-btn--primary qs-btn--sm" style="margin-top:6px;">+ 新建学院</button>' : ""}
      </div>
    `;
    host.querySelector("#og-empty-add")?.addEventListener("click", () => onCreateCollege?.(), { signal });
    return () => ac.abort();
  }

  const root = buildForest(units);
  const unitMap = new Map(units.map((u) => [u.id, u]));
  if (state.selectedId && !unitMap.has(state.selectedId)) state.selectedId = "";

  host.innerHTML = buildStageShellHtml(state);

  const stage = host.querySelector("#og-stage");
  const world = host.querySelector("#og-world");
  const edgesSvg = host.querySelector("#og-edges");
  const nodesWrap = host.querySelector("#og-nodes");
  const inspector = host.querySelector("#og-inspector");
  const ctxMenu = host.querySelector("#og-ctx-menu");
  const minimapWrap = host.querySelector("#og-minimap-wrap");
  const minimapBtn = host.querySelector("#og-minimap-btn");
  const zoomValEl = host.querySelector("#og-zoom-val");
  const dirBtn = host.querySelector("#og-dir");
  const fsBtn = host.querySelector("#og-fs-btn");
  const exportBtn = host.querySelector("#og-export-btn");
  const exportMenu = host.querySelector("#og-export-menu");
  const searchInput = host.querySelector("#og-search-input");
  const searchList = host.querySelector("#og-search-list");

  let lastLayout = { nodes: [], edges: [], width: 0, height: 0 };
  let lastFocusIds = new Set();
  let minimapMapper = null;
  let animTimer = null;
  let searchMatches = [];
  let searchActiveIdx = 0;

  document.body.classList.toggle("org-graph-fs-lock", Boolean(state.isFullscreen));

  const setAnimating = (on) => {
    clearTimeout(animTimer);
    world.classList.toggle("is-animating", Boolean(on));
    if (on) animTimer = setTimeout(() => world.classList.remove("is-animating"), 260);
  };

  const syncMinimap = () => {
    if (!state.showMinimap || minimapWrap.hidden) return;
    minimapMapper = renderMinimap(minimapWrap, {
      layout: lastLayout,
      stageRect: stage.getBoundingClientRect(),
      scale: state.scale,
      panX: state.panX,
      panY: state.panY,
      selectedId: state.selectedId,
      focusIds: lastFocusIds
    });
  };

  const applyTransform = (animate = false) => {
    setAnimating(animate);
    world.style.transform = `translate3d(${state.panX.toFixed(1)}px, ${state.panY.toFixed(1)}px, 0) scale(${state.scale.toFixed(4)})`;
    const grid = Math.max(12, Math.round(24 * state.scale));
    stage.style.backgroundSize = `${grid}px ${grid}px`;
    stage.style.backgroundPosition = `${Math.round(state.panX)}px ${Math.round(state.panY)}px`;
    if (zoomValEl) zoomValEl.textContent = `${Math.round(state.scale * 100)}%`;
    syncMinimap();
  };

  const fitView = (animate = false) => {
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height || !lastLayout.width) return;
    const padX = 48; const topPad = 68; const botPad = 64;
    const sx = (rect.width - padX * 2) / Math.max(1, lastLayout.width);
    const sy = (rect.height - topPad - botPad) / Math.max(1, lastLayout.height);
    state.scale = Math.max(0.24, Math.min(1.08, Math.min(sx, sy)));
    state.panX = (rect.width - lastLayout.width * state.scale) / 2;
    const availH = rect.height - topPad - botPad;
    state.panY = topPad + Math.max(0, (availH - lastLayout.height * state.scale) / 2);
    state.hasCamera = true;
    applyTransform(animate);
  };

  const focusNode = (id, animate = true) => {
    const item = lastLayout.nodes.find((n) => n.node.id === id);
    const rect = stage.getBoundingClientRect();
    if (!item || !rect.width || !rect.height) return;
    const targetScale = Math.max(state.scale, 0.92);
    state.scale = Math.min(1.35, targetScale);
    state.panX = rect.width / 2 - (item.x + item.w / 2) * state.scale;
    state.panY = rect.height / 2 - (item.y + item.h / 2) * state.scale;
    state.hasCamera = true;
    applyTransform(animate);
  };

  const renderGraph = (shouldFit = false, animateFit = false) => {
    lastLayout = layoutTree(root, state.dir, state.collapsedSet);
    const { ancestorIds, descendantIds } = collectFocusSets(root, state.selectedId);
    const lensIds = state.selectedId ? new Set() : collectLensMatchIds(units, state.lens);
    const hasFocus = Boolean((state.selectedId && unitMap.has(state.selectedId)) || state.lens);
    lastFocusIds = new Set([...ancestorIds, ...descendantIds, ...lensIds]);

    const pad = 80;
    edgesSvg.setAttribute("width", String(lastLayout.width + pad));
    edgesSvg.setAttribute("height", String(lastLayout.height + pad));
    edgesSvg.innerHTML = lastLayout.edges.map((e) => {
      const isDown = descendantIds.has(e.from.id) && descendantIds.has(e.to.id);
      const isUp = ancestorIds.has(e.from.id) && (ancestorIds.has(e.to.id) || e.to.id === state.selectedId);
      const cls = ["org-gedge", isDown ? "is-highlight" : "", isUp ? "is-ancestor-edge" : "", hasFocus && !isDown && !isUp ? "is-dimmed" : ""].filter(Boolean).join(" ");
      return `<path class="${cls}" d="${buildEdgePath(e, state.dir)}"/>`;
    }).join("");

    nodesWrap.innerHTML = lastLayout.nodes.map((item) => (
      buildNodeHtml(item, { selectedId: state.selectedId, ancestorIds, descendantIds, lensIds, hasFocus, collapsedSet: state.collapsedSet, dir: state.dir })
    )).join("");

    host.querySelectorAll("[data-glens]").forEach((b) => b.classList.toggle("is-active", !state.selectedId && state.lens === b.dataset.glens));
    const selUnit = state.selectedId ? unitMap.get(state.selectedId) : null;
    inspector.innerHTML = selUnit ? buildInspectorHtml(selUnit) : "";
    inspector.hidden = !selUnit;
    if (dirBtn) dirBtn.textContent = state.dir === "vertical" ? "横排脑图" : "竖排架构";
    if (shouldFit) fitView(animateFit);
    else applyTransform(false);
  };

  const zoomAt = (nextScale, cx, cy, animate = false) => {
    const clamped = Math.max(0.28, Math.min(2.1, nextScale));
    if (Math.abs(clamped - state.scale) < 0.001) return;
    const ratio = clamped / state.scale;
    state.panX = cx - (cx - state.panX) * ratio;
    state.panY = cy - (cy - state.panY) * ratio;
    state.scale = clamped;
    state.hasCamera = true;
    applyTransform(animate);
  };

  const hidePop = (el) => animateOutAndHide(el, { timeoutMs: 120 });
  const isPopOpen = (el) => Boolean(el && !el.hidden && !el.classList.contains("is-leaving"));
  const closeMenus = () => { hidePop(ctxMenu); hidePop(exportMenu); hidePop(searchList); };

  const toggleFullscreen = (next) => {
    const target = typeof next === "boolean" ? next : !state.isFullscreen;
    if (target === state.isFullscreen) return;
    const before = stage.getBoundingClientRect();
    state.isFullscreen = target;
    stage.classList.toggle("is-fullscreen", target);
    document.body.classList.toggle("org-graph-fs-lock", target);
    if (fsBtn) {
      fsBtn.textContent = target ? "退出全屏" : "全屏";
      fsBtn.classList.toggle("is-active", target);
    }
    requestAnimationFrame(() => {
      if (signal.aborted) return;
      const after = stage.getBoundingClientRect();
      state.panX += (after.width - before.width) / 2;
      state.panY += (after.height - before.height) / 2;
      applyTransform(true);
    });
  };

  // 画布拖拽平移
  let dragging = false;
  let dragMoved = false;
  let startX = 0; let startY = 0; let origPanX = 0; let origPanY = 0;
  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest(".org-graph-controls, .org-graph-inspector, .org-gtop-left, .org-minimap-wrap, .org-gctx-menu, [data-gfold], [data-gqadd]")) return;
    closeMenus();
    dragging = true;
    dragMoved = false;
    startX = e.clientX; startY = e.clientY;
    origPanX = state.panX; origPanY = state.panY;
    stage.classList.add("is-dragging");
    stage.setPointerCapture?.(e.pointerId);
  }, { signal });
  stage.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX; const dy = e.clientY - startY;
    if (Math.hypot(dx, dy) > 4) dragMoved = true;
    state.panX = origPanX + dx;
    state.panY = origPanY + dy;
    state.hasCamera = true;
    applyTransform(false);
  }, { signal });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    stage.classList.remove("is-dragging");
    if (stage.hasPointerCapture?.(e.pointerId)) stage.releasePointerCapture(e.pointerId);
  };
  stage.addEventListener("pointerup", endDrag, { signal });
  stage.addEventListener("pointercancel", endDrag, { signal });

  // 滚轮缩放 & 触控板双指平移 / 捏合缩放
  stage.addEventListener("wheel", (e) => {
    if (e.target.closest(".org-gsearch-list")) return;
    e.preventDefault();
    closeMenus();
    const rect = stage.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.max(0.82, Math.min(1.22, Math.exp(-e.deltaY * 0.008)));
      zoomAt(state.scale * factor, e.clientX - rect.left, e.clientY - rect.top, false);
      return;
    }
    if (Math.abs(e.deltaX) > 0) {
      state.panX -= e.deltaX;
      state.panY -= e.deltaY;
      state.hasCamera = true;
      applyTransform(false);
      return;
    }
    const factor = Math.max(0.84, Math.min(1.19, Math.exp(-e.deltaY * 0.0022)));
    zoomAt(state.scale * factor, e.clientX - rect.left, e.clientY - rect.top, false);
  }, { signal, passive: false });

  // 单击、折展、快速建下级与空白取消选中
  stage.addEventListener("click", (e) => {
    if (dragMoved) return;
    if (!e.target.closest(".org-gctx-menu")) hidePop(ctxMenu);
    if (!e.target.closest(".org-gexport-wrap")) hidePop(exportMenu);
    if (!e.target.closest(".org-gsearch")) hidePop(searchList);

    const qAdd = e.target.closest("[data-gqadd]");
    if (qAdd) {
      e.stopPropagation();
      const u = unitMap.get(qAdd.dataset.gqadd);
      if (u) onAction?.("add_child", u);
      return;
    }
    const foldBtn = e.target.closest("[data-gfold]");
    if (foldBtn) {
      e.stopPropagation();
      const id = foldBtn.dataset.gfold;
      if (state.collapsedSet.has(id)) state.collapsedSet.delete(id);
      else state.collapsedSet.add(id);
      renderGraph(false);
      return;
    }
    const nodeEl = e.target.closest("[data-gnode]");
    if (nodeEl) {
      const id = nodeEl.dataset.gnode;
      state.selectedId = (id === "__virtual_root__" || state.selectedId === id) ? "" : id;
      renderGraph(false);
      return;
    }
    if (!e.target.closest(".org-graph-inspector, .org-graph-controls, .org-gtop-left, .org-minimap-wrap, .org-gctx-menu") && (state.selectedId || state.lens)) {
      state.selectedId = "";
      state.lens = "";
      renderGraph(false);
    }
  }, { signal });

  // 双击空白自适应居中；双击节点直达成员
  stage.addEventListener("dblclick", (e) => {
    if (e.target.closest(".org-graph-controls, .org-graph-inspector, .org-gtop-left, .org-minimap-wrap, .org-gctx-menu, [data-gfold], [data-gqadd]")) return;
    const nodeEl = e.target.closest("[data-gnode]");
    if (nodeEl) {
      const u = unitMap.get(nodeEl.dataset.gnode);
      if (u?.inScope) onAction?.("members", u);
      else if (u) focusNode(u.id, true);
      return;
    }
    fitView(true);
  }, { signal });

  // 右键节点快捷菜单
  stage.addEventListener("contextmenu", (e) => {
    const nodeEl = e.target.closest("[data-gnode]");
    if (!nodeEl) return;
    const u = unitMap.get(nodeEl.dataset.gnode);
    if (!u || u.id === "__virtual_root__") return;
    e.preventDefault();
    hidePop(exportMenu);
    state.selectedId = u.id;
    renderGraph(false);
    notifyPopoverOpen(ctxMenu, stage);
    showGraphContextMenu(ctxMenu, stage, { clientX: e.clientX, clientY: e.clientY, unit: u });
  }, { signal });

  ctxMenu.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-gctx-act]");
    if (!btn) return;
    hidePop(ctxMenu);
    const u = unitMap.get(state.selectedId);
    if (u) onAction?.(btn.dataset.gctxAct, u);
  }, { signal });

  inspector.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-gact]");
    if (!btn) return;
    const act = btn.dataset.gact;
    if (act === "deselect") { state.selectedId = ""; renderGraph(false); return; }
    const unit = unitMap.get(state.selectedId);
    if (unit) onAction?.(act, unit);
  }, { signal });

  // 缩略小地图点击与拖拽跳转
  let mmDrag = false;
  const panFromMinimap = (e) => {
    if (!minimapMapper) return;
    const rect = minimapWrap.getBoundingClientRect();
    const pos = minimapMapper.pointToPan(e.clientX - rect.left, e.clientY - rect.top);
    state.panX = pos.panX;
    state.panY = pos.panY;
    state.hasCamera = true;
    applyTransform(false);
  };
  minimapWrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    mmDrag = true;
    minimapWrap.setPointerCapture?.(e.pointerId);
    panFromMinimap(e);
  }, { signal });
  minimapWrap.addEventListener("pointermove", (e) => { if (mmDrag) panFromMinimap(e); }, { signal });
  const endMm = (e) => {
    if (!mmDrag) return;
    mmDrag = false;
    if (minimapWrap.hasPointerCapture?.(e.pointerId)) minimapWrap.releasePointerCapture(e.pointerId);
  };
  minimapWrap.addEventListener("pointerup", endMm, { signal });
  minimapWrap.addEventListener("pointercancel", endMm, { signal });

  // 悬浮搜索定位 + 自动展开祖先 + 平滑飞行聚焦
  const flyToMatch = (id) => {
    if (!unitMap.has(id)) return;
    findAncestorIds(root, id).forEach((aid) => state.collapsedSet.delete(aid));
    state.selectedId = id;
    hidePop(searchList);
    searchInput.blur();
    renderGraph(false);
    focusNode(id, true);
  };

  const refreshSearch = () => {
    const q = searchInput.value.trim();
    if (!q) { hidePop(searchList); searchMatches = []; return; }
    searchMatches = searchOrgNodes(units, q);
    searchActiveIdx = 0;
    searchList.innerHTML = renderSearchResultsHtml(searchMatches, searchActiveIdx);
    if (!isPopOpen(searchList)) notifyPopoverOpen(searchList, searchInput);
    showAnimated(searchList);
  };
  searchInput.addEventListener("input", refreshSearch, { signal });
  searchInput.addEventListener("focus", () => { if (searchInput.value.trim()) refreshSearch(); }, { signal });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { searchInput.value = ""; hidePop(searchList); searchInput.blur(); return; }
    if (!searchMatches.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); searchActiveIdx = (searchActiveIdx + 1) % searchMatches.length; searchList.innerHTML = renderSearchResultsHtml(searchMatches, searchActiveIdx); }
    else if (e.key === "ArrowUp") { e.preventDefault(); searchActiveIdx = (searchActiveIdx - 1 + searchMatches.length) % searchMatches.length; searchList.innerHTML = renderSearchResultsHtml(searchMatches, searchActiveIdx); }
    else if (e.key === "Enter") { e.preventDefault(); flyToMatch(searchMatches[searchActiveIdx].id); }
  }, { signal });
  searchList.addEventListener("click", (e) => {
    const item = e.target.closest("[data-gsearch-id]");
    if (item) flyToMatch(item.dataset.gsearchId);
  }, { signal });

  host.querySelectorAll("[data-glens]").forEach((btn) => btn.addEventListener("click", () => {
    const next = btn.dataset.glens;
    state.lens = state.lens === next ? "" : next;
    state.selectedId = "";
    if (state.lens) {
      const hits = collectLensMatchIds(units, state.lens);
      hits.forEach((id) => findAncestorIds(root, id).forEach((aid) => state.collapsedSet.delete(aid)));
      const label = state.lens === "no_mgr" ? "未指派管理员" : "已配独立策略";
      showToast(hits.size ? `已高亮 ${hits.size} 个${label}节点` : `暂无${label}的节点`, hits.size ? "ok" : "");
    }
    renderGraph(false);
  }, { signal }));

  // 底部工具栏按钮
  dirBtn?.addEventListener("click", () => {
    state.dir = state.dir === "vertical" ? "horizontal" : "vertical";
    storageSet("qs_org_graph_dir", state.dir);
    renderGraph(true, true);
  }, { signal });
  host.querySelector("#og-fold-top")?.addEventListener("click", () => {
    state.collapsedSet.clear();
    const colleges = units.filter((u) => u.type === "college");
    const targets = colleges.length ? colleges : (root?.id === "__virtual_root__" ? (root.children || []) : (root ? [root] : []));
    targets.forEach((u) => { if (units.some((c) => c.parentId === u.id)) state.collapsedSet.add(u.id); });
    renderGraph(true, true);
  }, { signal });
  host.querySelector("#og-expand-all")?.addEventListener("click", () => { state.collapsedSet.clear(); renderGraph(true, true); }, { signal });
  minimapBtn?.addEventListener("click", () => {
    state.showMinimap = !state.showMinimap;
    storageSet("qs_org_graph_minimap", state.showMinimap ? "1" : "0");
    minimapWrap.hidden = !state.showMinimap;
    minimapBtn.classList.toggle("is-active", state.showMinimap);
    if (state.showMinimap) syncMinimap();
  }, { signal });
  host.querySelector("#og-zoom-in")?.addEventListener("click", () => { const r = stage.getBoundingClientRect(); zoomAt(state.scale * 1.22, r.width / 2, r.height / 2, true); }, { signal });
  host.querySelector("#og-zoom-out")?.addEventListener("click", () => { const r = stage.getBoundingClientRect(); zoomAt(state.scale / 1.22, r.width / 2, r.height / 2, true); }, { signal });
  host.querySelector("#og-fit")?.addEventListener("click", () => fitView(true), { signal });
  fsBtn?.addEventListener("click", () => toggleFullscreen(), { signal });

  exportBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    hidePop(ctxMenu);
    const willOpen = !isPopOpen(exportMenu);
    if (willOpen) { notifyPopoverOpen(exportMenu, exportBtn); showAnimated(exportMenu); }
    else hidePop(exportMenu);
  }, { signal });
  bindFloatingDismiss({
    isOpen: () => isPopOpen(ctxMenu) || isPopOpen(exportMenu) || isPopOpen(searchList),
    getPopover: () => (isPopOpen(ctxMenu) ? ctxMenu : (isPopOpen(exportMenu) ? exportMenu : searchList)),
    isInside: (t) => Boolean(t instanceof Node && (ctxMenu.contains(t) || exportMenu.contains(t) || exportBtn?.contains(t) || searchList.contains(t) || searchInput.contains(t))),
    onClose: closeMenus,
    escape: false,
    scroll: false,
    resize: false,
    signal
  });
  exportMenu?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-gexp]");
    if (!btn) return;
    hidePop(exportMenu);
    const fmt = btn.dataset.gexp;
    try {
      const ok = await exportOrgGraphImage(lastLayout, { dir: state.dir, format: fmt });
      if (!signal.aborted && ok) showToast(`组织架构图已导出为 ${fmt.toUpperCase()}`, "ok");
    } catch (err) {
      if (!signal.aborted) showToast(err.message || "导出架构图失败", "bad");
    }
  }, { signal });

  // 键盘快捷键：/ 聚焦搜索，Esc 分层关闭
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) return;
      if (!stage.isConnected) return;
      e.preventDefault();
      searchInput.focus();
      return;
    }
    if (e.key !== "Escape") return;
    if (isPopOpen(ctxMenu) || isPopOpen(exportMenu)) { closeMenus(); return; }
    if (isPopOpen(searchList)) { hidePop(searchList); return; }
    if (state.isFullscreen) { toggleFullscreen(false); return; }
    if (state.selectedId || state.lens) { state.selectedId = ""; state.lens = ""; renderGraph(false); }
  }, { signal });

  const onResize = () => syncMinimap();
  window.addEventListener("resize", onResize, { signal });

  renderGraph(false);
  if (!state.hasCamera) requestAnimationFrame(() => requestAnimationFrame(() => { if (!signal.aborted) fitView(false); }));
  return () => {
    clearTimeout(animTimer);
    document.body.classList.remove("org-graph-fs-lock");
    ac.abort();
  };
};
