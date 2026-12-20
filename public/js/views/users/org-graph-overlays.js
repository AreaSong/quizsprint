import { escapeHtml } from "../../api.js";
import { applyFloatingMotion, computeFloatingPos } from "../../ui/floating.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { iconSvg } from "../../ui/icons.js";
import { ORG_TYPE_BADGE } from "../../ui/org-picker.js";
import { countDescendants, TYPE_ACCENT } from "./org-graph-layout.js";

/** 按巡检透视模式收集命中的节点 ID 集合 */
export const collectLensMatchIds = (units, lens) => {
  const set = new Set();
  if (!lens) return set;
  for (const u of units) {
    if (lens === "no_mgr" && u.inScope && !(u.managers || []).length) set.add(u.id);
    if (lens === "policy" && Number(u.policyOverrideCount || 0) > 0) set.add(u.id);
  }
  return set;
};

/** 构建单个组织架构节点卡片 HTML */
export const buildNodeHtml = ({ node: u, x, y, w, h }, { selectedId, ancestorIds, descendantIds, lensIds, hasFocus, collapsedSet, dir }) => {
  const isVirtual = u.id === "__virtual_root__";
  const isSel = selectedId === u.id;
  const isAnc = ancestorIds.has(u.id);
  const isDesc = descendantIds.has(u.id) && !isSel;
  const isLens = lensIds?.has(u.id);
  const isDim = hasFocus && !isSel && !isAnc && !isDesc && !isLens;
  const childCnt = (u.children || []).length;
  const collapsed = collapsedSet.has(u.id);
  const descCnt = collapsed ? countDescendants(u) : 0;
  const typeLabel = isVirtual ? "全站总览" : (ORG_TYPE_BADGE[u.type] || "班级");
  const mgrs = u.managers || [];
  const mgrText = isVirtual
    ? `${childCnt} 个顶级组织`
    : (!u.inScope
      ? "上级节点"
      : (mgrs.length ? mgrs.slice(0, 2).map((m) => m.nickname || m.username).join("、") + (mgrs.length > 2 ? ` +${mgrs.length - 2}` : "") : "未指定管理员"));
  const cntText = isVirtual || u.inScope ? `${u.totalMemberCount ?? 0} 人` : "—";

  const cls = [
    "org-gnode", `is-type-${escapeHtml(u.type)}`,
    isSel ? "is-selected" : "",
    isDesc ? "is-inherited" : "",
    isAnc ? "is-ancestor" : "",
    isLens && !isSel ? "is-lens-hit" : "",
    isDim ? "is-dimmed" : ""
  ].filter(Boolean).join(" ");

  return `
    <div class="${cls}" data-gnode="${escapeHtml(u.id)}"
         style="left:${Math.round(x)}px;top:${Math.round(y)}px;width:${w}px;height:${h}px;">
      <div class="org-gnode-head">
        <span class="org-gnode-type is-type-${escapeHtml(u.type)}">${escapeHtml(typeLabel)}${u.code ? ` · ${escapeHtml(u.code)}` : ""}</span>
        <span class="org-gnode-head-r">
          <span class="org-gnode-cnt">${escapeHtml(cntText)}</span>
          ${u.canCreateChild ? `<button type="button" class="org-gnode-qadd" data-gqadd="${escapeHtml(u.id)}" title="快速新建下级节点" aria-label="快速新建下级节点">+</button>` : ""}
        </span>
      </div>
      <div class="org-gnode-name" title="${escapeHtml(u.pathLabel || u.name)}">${escapeHtml(u.name)}</div>
      <div class="org-gnode-foot">
        <span class="org-gnode-mgr" title="${escapeHtml(mgrText)}">${escapeHtml(mgrText)}</span>
        ${u.policyOverrideCount > 0 ? `<span class="qs-tag qs-tag--warn org-gnode-pol" title="已配置 ${u.policyOverrideCount} 项独立策略">策略 ${u.policyOverrideCount}</span>` : ""}
      </div>
      ${childCnt > 0 ? `
        <button type="button" class="org-gnode-fold is-${dir}" data-gfold="${escapeHtml(u.id)}" title="${collapsed ? "展开下级节点" : "折叠下级节点"}" aria-label="${collapsed ? "展开下级节点" : "折叠下级节点"}">
          ${collapsed ? `+${descCnt}` : "−"}
        </button>
      ` : ""}
    </div>
  `;
};

/** 构建顶部右侧悬浮节点操作条 HTML（展示紧凑节点名，完整路径放悬停提示防碰撞） */
export const buildInspectorHtml = (unit) => {
  if (!unit || unit.id === "__virtual_root__") return "";
  return `
    <div class="org-graph-inspector-info" title="${escapeHtml(unit.pathLabel || unit.name)}">
      <span class="qs-tag ${unit.type === "college" ? "qs-tag--warn" : ""}">${escapeHtml(ORG_TYPE_BADGE[unit.type] || "班级")}</span>
      <strong class="org-graph-inspector-name">${escapeHtml(unit.name)}</strong>
      ${unit.inScope ? `<span class="muted-text" style="font-size:0.75rem;flex:none;">${unit.totalMemberCount ?? 0} 人</span>` : ""}
    </div>
    <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
      ${unit.inScope ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-gact="members">成员</button>' : ""}
      ${unit.inScope ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-gact="courses">课程包</button>' : ""}
      ${unit.inScope ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-gact="policy">功能策略</button>' : ""}
      ${unit.canCreateChild ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-gact="add_child">+ 下级</button>' : ""}
      ${unit.canManageManagers ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-gact="mgr">指派管理员</button>' : ""}
      ${unit.canEdit ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-gact="edit">编辑</button>' : ""}
      ${unit.canDelete ? '<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm" data-gact="del">删除</button>' : ""}
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-gact="deselect" title="取消选中" aria-label="取消选中">×</button>
    </div>
  `;
};

/** 构建无限画布舞台与工具栏骨架 HTML */
export const buildStageShellHtml = (state) => `
  <div id="og-stage" class="org-graph-stage ${state.isFullscreen ? "is-fullscreen" : ""}" tabindex="0" aria-label="组织架构无限画布">
    <div id="og-world" class="org-graph-world">
      <svg id="og-edges" class="org-graph-edges" aria-hidden="true"></svg>
      <div id="og-nodes" class="org-graph-nodes"></div>
    </div>
    <div class="org-gtop-left">
      <div class="org-gsearch" id="og-search-wrap">
        <span class="org-gsearch-ico" aria-hidden="true">${iconSvg("search", 14)}</span>
        <input id="og-search-input" class="org-gsearch-input" type="search" placeholder="定位组织 / 管理员… (/)" autocomplete="off">
        <div id="og-search-list" class="org-gsearch-list" hidden></div>
      </div>
      <div class="org-glens" role="group" aria-label="架构巡检高亮">
        <button type="button" class="org-glens-btn ${state.lens === "no_mgr" ? "is-active" : ""}" data-glens="no_mgr" title="高亮尚未指派管理员的节点">无管理员</button>
        <button type="button" class="org-glens-btn ${state.lens === "policy" ? "is-active" : ""}" data-glens="policy" title="高亮配置了独立功能策略的节点">独立策略</button>
      </div>
    </div>
    <div id="og-inspector" class="org-graph-inspector" hidden></div>
    <div id="og-ctx-menu" class="org-gctx-menu" hidden></div>
    <div class="org-graph-hint muted-text">拖拽漫游 · 滚轮/捏合缩放 · 双击空白居中 · 右键节点快捷治理</div>
    <div id="og-minimap-wrap" class="org-minimap-wrap" ${state.showMinimap ? "" : "hidden"}></div>
    <div class="org-graph-controls">
      <button type="button" id="og-dir" class="qs-btn qs-btn--ghost qs-btn--sm" title="切换竖排树 / 横排脑图"></button>
      <button type="button" id="og-fold-top" class="qs-btn qs-btn--ghost qs-btn--sm" title="收起至学院/顶级层看宏观概览">收至学院</button>
      <button type="button" id="og-expand-all" class="qs-btn qs-btn--ghost qs-btn--sm" title="展开全部折叠节点">全展开</button>
      <button type="button" id="og-minimap-btn" class="qs-btn qs-btn--ghost qs-btn--sm ${state.showMinimap ? "is-active" : ""}" title="显示/隐藏缩略小地图">小地图</button>
      <span class="manage-batch-sep" aria-hidden="true"></span>
      <button type="button" id="og-zoom-out" class="qs-btn qs-btn--ghost qs-btn--sm" title="缩小" aria-label="缩小画布">−</button>
      <span id="og-zoom-val" class="org-graph-zoom-val">100%</span>
      <button type="button" id="og-zoom-in" class="qs-btn qs-btn--ghost qs-btn--sm" title="放大" aria-label="放大画布">+</button>
      <button type="button" id="og-fit" class="qs-btn qs-btn--secondary qs-btn--sm" title="自适应全图居中（双击空白也可触发）">自适应</button>
      <span class="manage-batch-sep" aria-hidden="true"></span>
      <div class="org-gexport-wrap">
        <button type="button" id="og-export-btn" class="qs-btn qs-btn--ghost qs-btn--sm" title="离线导出高清架构图">导出 ▾</button>
        <div id="og-export-menu" class="org-gexport-menu" hidden>
          <button type="button" class="org-gctx-item" data-gexp="png">导出高清 PNG 图片</button>
          <button type="button" class="org-gctx-item" data-gexp="svg">导出矢量 SVG 源码</button>
        </div>
      </div>
      <button type="button" id="og-fs-btn" class="qs-btn qs-btn--ghost qs-btn--sm ${state.isFullscreen ? "is-active" : ""}" title="全屏查看画布（Esc 退出）">${state.isFullscreen ? "退出全屏" : "全屏"}</button>
    </div>
  </div>
`;

/** 根据关键词筛选可定位的组织节点（支持匹配名称、完整路径与管理员） */
export const searchOrgNodes = (units, keyword) => {
  const q = String(keyword || "").trim().toLowerCase();
  if (!q) return [];
  return units.filter((u) => {
    const mgrs = (u.managers || []).map((m) => `${m.nickname || ""} ${m.username || ""}`).join(" ");
    const hay = `${u.name || ""} ${u.pathLabel || ""} ${mgrs}`.toLowerCase();
    return hay.includes(q);
  }).slice(0, 12);
};

/** 渲染搜索结果下拉列表 */
export const renderSearchResultsHtml = (matches, activeIdx = 0) => {
  if (!matches.length) {
    return '<div class="org-gsearch-empty muted-text">未找到匹配的组织或管理员</div>';
  }
  return matches.map((u, idx) => `
    <button type="button" class="org-gsearch-item ${idx === activeIdx ? "is-active" : ""}" data-gsearch-id="${escapeHtml(u.id)}">
      <span class="org-gnode-type is-type-${escapeHtml(u.type)}">${escapeHtml(ORG_TYPE_BADGE[u.type] || "班级")}</span>
      <span class="org-gsearch-meta">
        <strong>${escapeHtml(u.name)}</strong>
        <small class="muted-text">${escapeHtml(u.pathLabel || u.name)}${u.inScope ? ` · ${u.totalMemberCount ?? 0} 人` : ""}</small>
      </span>
    </button>
  `).join("");
};

/** 渲染并同步右下角轻量缩略小地图（Minimap），返回坐标换算器供拖拽/点击跳转 */
export const renderMinimap = (host, { layout, stageRect, scale, panX, panY, selectedId, focusIds }) => {
  if (!host || !layout?.nodes?.length || !stageRect?.width || !stageRect?.height) return null;
  const mw = 176;
  const mh = 112;
  const pad = 10;
  const gw = Math.max(1, layout.width);
  const gh = Math.max(1, layout.height);
  const k = Math.min((mw - pad * 2) / gw, (mh - pad * 2) / gh);
  const ox = (mw - gw * k) / 2;
  const oy = (mh - gh * k) / 2;

  const rects = layout.nodes.map(({ node: u, x, y, w, h }) => {
    const pal = TYPE_ACCENT[u.type] || TYPE_ACCENT.root;
    const isSel = u.id === selectedId;
    const isFocus = focusIds?.has(u.id);
    const op = focusIds?.size && !isFocus ? "0.28" : "0.92";
    const fill = isSel ? "var(--accent)" : pal.bar;
    return `<rect x="${(ox + x * k).toFixed(1)}" y="${(oy + y * k).toFixed(1)}" width="${Math.max(3, w * k).toFixed(1)}" height="${Math.max(2.5, h * k).toFixed(1)}" rx="1.5" fill="${fill}" opacity="${op}"/>`;
  }).join("");

  const vx = (-panX / scale) * k + ox;
  const vy = (-panY / scale) * k + oy;
  const vw = (stageRect.width / scale) * k;
  const vh = (stageRect.height / scale) * k;

  host.innerHTML = `
    <svg class="org-minimap-svg" width="${mw}" height="${mh}" viewBox="0 0 ${mw} ${mh}">
      ${rects}
      <rect class="org-minimap-vp" x="${vx.toFixed(1)}" y="${vy.toFixed(1)}" width="${Math.max(8, vw).toFixed(1)}" height="${Math.max(8, vh).toFixed(1)}" rx="2"/>
    </svg>
  `;

  return {
    pointToPan: (mx, my) => {
      const worldX = (mx - ox) / k;
      const worldY = (my - oy) / k;
      return {
        panX: stageRect.width / 2 - worldX * scale,
        panY: stageRect.height / 2 - worldY * scale
      };
    }
  };
};

/** 在画布内弹出节点右键快捷治理菜单（自动防溢出裁切） */
export const showGraphContextMenu = (menuEl, stageEl, { clientX, clientY, unit }) => {
  if (!menuEl || !stageEl || !unit || unit.id === "__virtual_root__") return;
  const items = [
    unit.inScope ? { act: "members", label: "查看成员" } : null,
    unit.inScope ? { act: "courses", label: "配置课程包" } : null,
    unit.inScope ? { act: "policy", label: `功能策略${unit.policyOverrideCount > 0 ? ` (${unit.policyOverrideCount})` : ""}` } : null,
    unit.canCreateChild ? { act: "add_child", label: "+ 新建下级节点" } : null,
    unit.canManageManagers ? { act: "mgr", label: "指派管理员" } : null,
    unit.canEdit ? { act: "edit", label: "编辑节点" } : null,
    unit.canDelete ? { act: "del", label: "删除节点", danger: true } : null
  ].filter(Boolean);

  if (!items.length) {
    animateOutAndHide(menuEl, { timeoutMs: 120 });
    return;
  }

  menuEl.innerHTML = `
    <div class="org-gctx-head">
      <span class="org-gnode-type is-type-${escapeHtml(unit.type)}">${escapeHtml(ORG_TYPE_BADGE[unit.type] || "班级")}</span>
      <strong class="org-gctx-title">${escapeHtml(unit.name)}</strong>
    </div>
    <div class="org-gctx-list">
      ${items.map((it) => `
        <button type="button" class="org-gctx-item ${it.danger ? "is-danger" : ""}" data-gctx-act="${escapeHtml(it.act)}">
          ${escapeHtml(it.label)}
        </button>
      `).join("")}
    </div>
  `;
  showAnimated(menuEl);

  const sRect = stageEl.getBoundingClientRect();
  const mRect = menuEl.getBoundingClientRect();
  const pos = computeFloatingPos(
    { left: clientX - sRect.left, top: clientY - sRect.top, width: 0, height: 0 },
    { width: mRect.width, height: mRect.height },
    {
      placement: "bottom",
      align: "start",
      gap: 0,
      pad: 8,
      win: { innerWidth: sRect.width, innerHeight: sRect.height }
    }
  );
  menuEl.style.left = `${pos.left}px`;
  menuEl.style.top = `${pos.top}px`;
  applyFloatingMotion(menuEl, pos, { align: "start" });
};
