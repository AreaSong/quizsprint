import { shanghaiNowParts } from "../../core/shanghai-time.js";
import { ORG_TYPE_BADGE } from "../../ui/org-picker.js";

export const NODE_DIM = {
  vertical: { w: 216, h: 104, hGap: 26, vGap: 66 },
  horizontal: { w: 224, h: 94, hGap: 76, vGap: 18 }
};

export const TYPE_ACCENT = {
  school: { bar: "#ec4899", bg: "rgba(236,72,153,0.16)", fg: "#db2777" },
  college: { bar: "#f59e0b", bg: "rgba(245,158,11,0.16)", fg: "#d97706" },
  major: { bar: "#6366f1", bg: "rgba(99,102,241,0.16)", fg: "#6366f1" },
  grade: { bar: "#06b6d4", bg: "rgba(6,182,212,0.16)", fg: "#0891b2" },
  class: { bar: "#10b981", bg: "rgba(16,185,129,0.16)", fg: "#059669" },
  root: { bar: "#2b5ce6", bg: "rgba(43,92,230,0.14)", fg: "#2b5ce6" }
};

/** 将平铺组织列表构建为单根树（多顶级节点时自动包裹虚拟全站根） */
export const buildForest = (units) => {
  const byId = new Map(units.map((u) => [u.id, { ...u, children: [] }]));
  const roots = [];
  for (const node of byId.values()) {
    if (node.parentId && byId.has(node.parentId)) byId.get(node.parentId).children.push(node);
    else roots.push(node);
  }
  const sortNodes = (arr) => {
    arr.sort((a, b) => (a.sortOrder - b.sortOrder) || String(a.name).localeCompare(String(b.name), "zh-CN"));
    arr.forEach((n) => sortNodes(n.children));
  };
  sortNodes(roots);
  if (roots.length <= 1) return roots[0] || null;
  const totalMembers = roots.reduce((acc, r) => acc + Number(r.totalMemberCount || 0), 0);
  return {
    id: "__virtual_root__",
    name: "全部组织架构",
    type: "root",
    inScope: false,
    totalMemberCount: totalMembers,
    managers: [],
    children: roots
  };
};

export const countDescendants = (node) => (node.children || []).reduce((s, c) => s + 1 + countDescendants(c), 0);

/** 计算组织树各节点坐标与连线列表 */
export const layoutTree = (root, dir, collapsedSet) => {
  if (!root) return { nodes: [], edges: [], width: 0, height: 0 };
  const dim = NODE_DIM[dir] || NODE_DIM.vertical;
  const nodes = [];
  const edges = [];
  const getVisibleChildren = (n) => (collapsedSet.has(n.id) ? [] : (n.children || []));

  const measureSpan = (n) => {
    const kids = getVisibleChildren(n);
    const selfSpan = dir === "vertical" ? dim.w : dim.h;
    const gap = dir === "vertical" ? dim.hGap : dim.vGap;
    if (!kids.length) { n._span = selfSpan; return selfSpan; }
    const total = kids.reduce((sum, c) => sum + measureSpan(c), 0) + gap * (kids.length - 1);
    n._span = Math.max(selfSpan, total);
    return n._span;
  };
  measureSpan(root);

  const assign = (n, depth, spanStart) => {
    const selfSpan = dir === "vertical" ? dim.w : dim.h;
    const centerOff = spanStart + (n._span - selfSpan) / 2;
    const x = dir === "vertical" ? centerOff : depth * (dim.w + dim.hGap);
    const y = dir === "vertical" ? depth * (dim.h + dim.vGap) : centerOff;
    nodes.push({ node: n, x, y, w: dim.w, h: dim.h });

    const kids = getVisibleChildren(n);
    if (!kids.length) return { x, y };
    const gap = dir === "vertical" ? dim.hGap : dim.vGap;
    const kidsSpan = kids.reduce((s, c) => s + c._span, 0) + gap * (kids.length - 1);
    let cursor = spanStart + (n._span - kidsSpan) / 2;
    for (const c of kids) {
      const childPos = assign(c, depth + 1, cursor);
      edges.push({ from: n, to: c, fx: x, fy: y, tx: childPos.x, ty: childPos.y, w: dim.w, h: dim.h });
      cursor += c._span + gap;
    }
    return { x, y };
  };
  assign(root, 0, 0);

  let maxX = 0; let maxY = 0;
  for (const item of nodes) {
    maxX = Math.max(maxX, item.x + item.w);
    maxY = Math.max(maxY, item.y + item.h);
  }
  return { nodes, edges, width: maxX, height: maxY };
};

/** 收集选中节点的「向上溯源祖先集合」与「向下继承子树集合」 */
export const collectFocusSets = (root, targetId) => {
  const ancestorIds = new Set();
  const descendantIds = new Set();
  if (!root || !targetId) return { ancestorIds, descendantIds };

  const findAncestors = (n, trail) => {
    if (n.id === targetId) {
      trail.forEach((id) => ancestorIds.add(id));
      return true;
    }
    for (const c of (n.children || [])) {
      if (findAncestors(c, [...trail, n.id])) return true;
    }
    return false;
  };
  findAncestors(root, []);

  const walkDown = (n, active) => {
    const hit = active || n.id === targetId;
    if (hit) descendantIds.add(n.id);
    for (const c of (n.children || [])) walkDown(c, hit);
  };
  walkDown(root, false);
  return { ancestorIds, descendantIds };
};

/** 返回目标节点的所有祖先 ID（用于在搜索定位时自动展开被折叠的上级） */
export const findAncestorIds = (root, targetId) => {
  const res = [];
  const dfs = (n, path) => {
    if (!n) return false;
    if (n.id === targetId) { res.push(...path); return true; }
    for (const c of (n.children || [])) {
      if (dfs(c, [...path, n.id])) return true;
    }
    return false;
  };
  dfs(root, []);
  return res;
};

export const buildEdgePath = (e, dir) => {
  if (dir === "horizontal") {
    const x1 = e.fx + e.w;
    const y1 = e.fy + e.h / 2;
    const x2 = e.tx;
    const y2 = e.ty + e.h / 2;
    const mx = (x1 + x2) / 2;
    return `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
  }
  const x1 = e.fx + e.w / 2;
  const y1 = e.fy + e.h;
  const x2 = e.tx + e.w / 2;
  const y2 = e.ty;
  const my = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
};

const escXml = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const cutText = (s, maxLen = 14) => {
  const str = String(s || "");
  return str.length > maxLen ? `${str.slice(0, maxLen - 1)}…` : str;
};

const buildExportSvgString = (layout, dir) => {
  const cs = getComputedStyle(document.documentElement);
  const pick = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  const bg = pick("--bg", "#f8f9fa");
  const surface = pick("--surface", "#ffffff");
  const ink = pick("--ink", "#1e293b");
  const muted = pick("--muted", "#64748b");
  const line = pick("--line-strong", "#cbd5e1");
  const accent = pick("--accent", "#2b5ce6");
  const pad = 44;
  const w = Math.max(400, Math.ceil(layout.width + pad * 2));
  const h = Math.max(240, Math.ceil(layout.height + pad * 2));
  const font = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";

  const edgesSvg = layout.edges.map((e) => (
    `<path d="${buildEdgePath(e, dir)}" fill="none" stroke="${escXml(line)}" stroke-width="1.8"/>`
  )).join("");

  const nodesSvg = layout.nodes.map(({ node: u, x, y, w: nw, h: nh }) => {
    const isVirtual = u.id === "__virtual_root__";
    const pal = TYPE_ACCENT[u.type] || { bar: accent, bg: "rgba(43,92,230,0.14)", fg: accent };
    const barColor = u.type === "root" ? accent : pal.bar;
    const typeLabel = isVirtual ? "全站总览" : (ORG_TYPE_BADGE[u.type] || "班级");
    const cntText = isVirtual || u.inScope ? `${u.totalMemberCount ?? 0} 人` : "—";
    const mgrs = u.managers || [];
    const mgrText = isVirtual
      ? `${(u.children || []).length} 个顶级组织`
      : (!u.inScope ? "上级节点" : (mgrs.length ? mgrs.slice(0, 2).map((m) => m.nickname || m.username).join("、") : "未指定管理员"));
    return `
      <g transform="translate(${Math.round(x)}, ${Math.round(y)})">
        <rect x="0" y="0" width="${nw}" height="${nh}" rx="11" fill="${escXml(surface)}" stroke="${escXml(line)}" stroke-width="1.2"/>
        <path d="M 11 0.6 L ${nw - 11} 0.6 Q ${nw - 0.6} 0.6 ${nw - 0.6} 11 L ${nw - 0.6} 4 L 0.6 4 L 0.6 11 Q 0.6 0.6 11 0.6 Z" fill="${escXml(barColor)}"/>
        <rect x="12" y="13" width="${Math.max(40, typeLabel.length * 13 + 12)}" height="19" rx="5" fill="${escXml(pal.bg)}"/>
        <text x="18" y="26" font-size="11" font-weight="700" fill="${escXml(pal.fg)}">${escXml(typeLabel)}</text>
        <text x="${nw - 12}" y="26" font-size="11.5" font-weight="600" text-anchor="end" fill="${escXml(muted)}">${escXml(cntText)}</text>
        <text x="12" y="${Math.round(nh * 0.57)}" font-size="14" font-weight="700" fill="${escXml(ink)}">${escXml(cutText(u.name, 14))}</text>
        <text x="12" y="${nh - 14}" font-size="11.5" fill="${escXml(muted)}">${escXml(cutText(mgrText, 16))}</text>
        ${u.policyOverrideCount > 0 ? `<text x="${nw - 12}" y="${nh - 14}" font-size="10.5" font-weight="700" text-anchor="end" fill="#d97706">策略 ${u.policyOverrideCount}</text>` : ""}
      </g>
    `;
  }).join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <rect width="100%" height="100%" fill="${escXml(bg)}"/>
  <g transform="translate(${pad}, ${pad})" font-family="${font}">
    ${edgesSvg}
    ${nodesSvg}
  </g>
</svg>`;
};

const triggerDownload = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};

/** 离线导出当前完整组织架构图为高清 SVG 或 2× PNG */
export const exportOrgGraphImage = async (layout, { dir = "vertical", format = "png" } = {}) => {
  if (!layout?.nodes?.length) return false;
  const { date, time } = shanghaiNowParts();
  const stamp = `${date}-${time.replace(/:/g, "")}`;
  const svgText = buildExportSvgString(layout, dir);
  const svgBlob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });

  if (format === "svg") {
    triggerDownload(svgBlob, `组织架构图-${stamp}.svg`);
    return true;
  }

  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("图像渲染失败"));
      el.src = url;
    });
    const maxDim = 4096;
    const dpr = Math.min(2, maxDim / Math.max(img.width || 1, img.height || 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * dpr));
    canvas.height = Math.max(1, Math.round(img.height * dpr));
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!pngBlob) return false;
    triggerDownload(pngBlob, `组织架构图-${stamp}.png`);
    return true;
  } finally {
    URL.revokeObjectURL(url);
  }
};
