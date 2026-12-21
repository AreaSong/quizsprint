/**
 * 题库广场独立两级分类目录存储（一级方向/学院 -> 二级专业/子分类）。
 * 与学生行政组织树（org_units）物理隔离，避免考研/四六级/考证等公开分类污染学校班级架构。
 */
import crypto from "node:crypto";
import { getDb, withTx } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";

const sanitizeCode = (raw) => String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 16);

export const loadCatalogMap = (db) => {
  const rows = db.prepare(`
    SELECT id, parent_id, name, code, sort_order, created_at, updated_at
    FROM catalog_nodes
    ORDER BY sort_order ASC, created_at ASC, name ASC
  `).all();
  const byId = new Map();
  for (const r of rows) {
    byId.set(r.id, {
      id: r.id,
      parentId: String(r.parent_id || ""),
      name: String(r.name || ""),
      code: String(r.code || ""),
      sortOrder: Number(r.sort_order || 0),
      createdAt: r.created_at || "",
      updatedAt: r.updated_at || ""
    });
  }
  return { rows, byId };
};

export const resolveCatalogCodePrefix = (db, catalogNodeId = "") => {
  const cid = String(catalogNodeId || "").trim();
  if (!cid) return "";
  const { byId } = loadCatalogMap(db);
  const node = byId.get(cid);
  if (!node) return "";
  const parent = node.parentId ? byId.get(node.parentId) : null;
  const parts = [];
  const cleanPart = (s) => sanitizeCode(s).replace(/[-_]+$/, "").slice(0, 10);
  if (parent && cleanPart(parent.code)) parts.push(cleanPart(parent.code));
  if (cleanPart(node.code)) parts.push(cleanPart(node.code));
  if (parts.length >= 2) return `${parts.join("-")}-`;
  if (parts.length === 1) return `${parts[0]}-`;
  return "CAT-";
};

export const resolveSubjectCatalogNodeMeta = (catalogById, catalogNodeId = "") => {
  const cid = String(catalogNodeId || "").trim();
  if (!cid || !catalogById?.has(cid)) return null;
  const node = catalogById.get(cid);
  const parent = node.parentId ? catalogById.get(node.parentId) : null;
  if (parent) {
    return {
      collegeId: parent.id,
      collegeName: parent.name,
      collegeCode: parent.code,
      majorId: node.id,
      majorName: node.name,
      majorCode: node.code
    };
  }
  return {
    collegeId: node.id,
    collegeName: node.name,
    collegeCode: node.code,
    majorId: "",
    majorName: "",
    majorCode: ""
  };
};

export const listCatalogNodes = (dataDir) => {
  const db = getDb(dataDir);
  const { byId } = loadCatalogMap(db);
  const cntRows = db.prepare("SELECT catalog_node_id, COUNT(*) AS cnt FROM subjects WHERE catalog_node_id != '' GROUP BY catalog_node_id").all();
  const directCnt = new Map(cntRows.map((r) => [r.catalog_node_id, Number(r.cnt || 0)]));
  const childCnt = new Map();
  for (const n of byId.values()) {
    if (n.parentId) childCnt.set(n.parentId, (childCnt.get(n.parentId) || 0) + (directCnt.get(n.id) || 0));
  }

  return [...byId.values()].map((n) => {
    const parent = n.parentId ? byId.get(n.parentId) : null;
    const level = parent ? 2 : 1;
    const pathLabel = parent ? `${parent.name} / ${n.name}` : n.name;
    const chainedCode = [parent?.code, n.code].filter(Boolean).join("-");
    const subjectCount = (directCnt.get(n.id) || 0) + (level === 1 ? (childCnt.get(n.id) || 0) : 0);
    return {
      ...n,
      level,
      parentName: parent?.name || "",
      parentCode: parent?.code || "",
      pathLabel,
      chainedCode,
      subjectCount
    };
  });
};

export const createCatalogNode = (dataDir, { name, code = "", parentId = "", sortOrder = 0 } = {}) => {
  const cleanName = String(name || "").trim().slice(0, 60);
  if (!cleanName) return { error: "分类名称不能为空" };
  const db = getDb(dataDir);
  const cleanParent = String(parentId || "").trim();
  if (cleanParent) {
    const pRow = db.prepare("SELECT id, parent_id FROM catalog_nodes WHERE id = ?").get(cleanParent);
    if (!pRow) return { error: "所属一级分类不存在" };
    if (pRow.parent_id) return { error: "题库分类最多支持两级（一级方向/学院 → 二级专业/子分类）" };
  }
  const dup = db.prepare("SELECT 1 FROM catalog_nodes WHERE parent_id = ? AND LOWER(name) = LOWER(?)").get(cleanParent, cleanName);
  if (dup) return { error: "同级下已存在同名分类" };

  const id = `cat_${crypto.randomUUID().slice(0, 8)}`;
  const cleanCode = sanitizeCode(code);
  const now = shanghaiNowIso();
  db.prepare(`
    INSERT INTO catalog_nodes (id, parent_id, name, code, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, cleanParent, cleanName, cleanCode, Math.trunc(Number(sortOrder || 0)), now, now);
  return { node: listCatalogNodes(dataDir).find((x) => x.id === id) };
};

export const updateCatalogNode = (dataDir, nodeId, { name, code, parentId, sortOrder } = {}) => {
  const db = getDb(dataDir);
  const id = String(nodeId || "").trim();
  const cur = db.prepare("SELECT * FROM catalog_nodes WHERE id = ?").get(id);
  if (!cur) return { error: "分类节点不存在" };

  const nextName = name !== undefined ? String(name || "").trim().slice(0, 60) : cur.name;
  if (!nextName) return { error: "分类名称不能为空" };
  const nextCode = code !== undefined ? sanitizeCode(code) : cur.code;
  const nextParent = parentId !== undefined ? String(parentId || "").trim() : cur.parent_id;
  if (nextParent === id) return { error: "不能将分类设为自身下级" };
  if (nextParent) {
    const pRow = db.prepare("SELECT id, parent_id FROM catalog_nodes WHERE id = ?").get(nextParent);
    if (!pRow) return { error: "目标一级分类不存在" };
    if (pRow.parent_id) return { error: "目标节点已是二级分类，最多支持两级" };
    const hasChild = db.prepare("SELECT 1 FROM catalog_nodes WHERE parent_id = ?").get(id);
    if (hasChild) return { error: "该分类下已有子分类，不能降级为二级分类" };
  }
  const dup = db.prepare("SELECT 1 FROM catalog_nodes WHERE parent_id = ? AND LOWER(name) = LOWER(?) AND id != ?").get(nextParent, nextName, id);
  if (dup) return { error: "同级下已存在同名分类" };

  const nextOrder = sortOrder !== undefined ? Math.trunc(Number(sortOrder || 0)) : cur.sort_order;
  db.prepare(`
    UPDATE catalog_nodes SET name = ?, code = ?, parent_id = ?, sort_order = ?, updated_at = ?
    WHERE id = ?
  `).run(nextName, nextCode, nextParent, nextOrder, shanghaiNowIso(), id);
  return { node: listCatalogNodes(dataDir).find((x) => x.id === id) };
};

export const deleteCatalogNode = (dataDir, nodeId) => {
  const db = getDb(dataDir);
  const id = String(nodeId || "").trim();
  const cur = db.prepare("SELECT id, name FROM catalog_nodes WHERE id = ?").get(id);
  if (!cur) return { error: "分类节点不存在" };
  const children = db.prepare("SELECT id FROM catalog_nodes WHERE parent_id = ?").all(id).map((r) => r.id);
  const allIds = [id, ...children];
  withTx(db, () => {
    const ph = allIds.map(() => "?").join(",");
    db.prepare(`UPDATE subjects SET catalog_node_id = '' WHERE catalog_node_id IN (${ph})`).run(...allIds);
    db.prepare(`DELETE FROM catalog_nodes WHERE id IN (${ph})`).run(...allIds);
  });
  return { ok: true, deletedIds: allIds, name: cur.name };
};
