import crypto from "node:crypto";
import { getDb, withTx } from "../core/db.mjs";
import { ensureClassByName } from "./org-schema.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { pruneDeletedOrgPolicies } from "./feature-policy.mjs";

export const ORG_TYPES = ["school", "college", "major", "grade", "class"];
export const ORG_TYPE_LABELS = { school: "学校", college: "学院", major: "专业", grade: "年级", class: "班级" };
export const ORG_LEVEL = { school: 0, college: 1, major: 2, grade: 3, class: 4 };

export const loadOrgGraph = (db) => {
  const rows = db.prepare("SELECT * FROM org_units ORDER BY sort_order ASC, created_at ASC, name ASC").all();
  const byId = new Map();
  const childrenMap = new Map();
  for (const r of rows) {
    const unit = {
      id: r.id,
      name: r.name,
      code: String(r.code || ""),
      type: ORG_TYPES.includes(r.type) ? r.type : "class",
      typeLabel: ORG_TYPE_LABELS[r.type] || "班级",
      parentId: String(r.parent_id || ""),
      sortOrder: Number(r.sort_order || 0),
      createdAt: r.created_at,
      updatedAt: r.updated_at
    };
    byId.set(unit.id, unit);
    if (!childrenMap.has(unit.parentId)) childrenMap.set(unit.parentId, []);
    childrenMap.get(unit.parentId).push(unit);
  }
  return { rows, byId, childrenMap };
};

export const buildOrgPathInfo = (graph, orgId) => {
  const cleanId = String(orgId || "").trim();
  if (!cleanId || !graph.byId.has(cleanId)) return null;
  const chain = []; const seen = new Set(); let cur = graph.byId.get(cleanId);
  while (cur && !seen.has(cur.id)) { seen.add(cur.id); chain.unshift(cur); cur = cur.parentId ? graph.byId.get(cur.parentId) : null; }
  const byType = { schoolId: "", collegeId: "", majorId: "", gradeId: "", classId: "" };
  for (const node of chain) byType[`${node.type}Id`] = node.id;
  return { id: cleanId, name: graph.byId.get(cleanId).name, type: graph.byId.get(cleanId).type, pathIds: chain.map((n) => n.id), pathNames: chain.map((n) => n.name), pathLabel: chain.map((n) => n.name).join(" / "), ...byType };
};

export const getDescendantOrgIds = (graph, rootId, includeSelf = true) => {
  const clean = String(rootId || "").trim();
  if (!clean || !graph.byId.has(clean)) return [];
  const out = includeSelf ? [clean] : [];
  const queue = [clean];
  const seen = new Set([clean]);
  while (queue.length) {
    const cur = queue.shift();
    for (const child of (graph.childrenMap.get(cur) || [])) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child.id);
      queue.push(child.id);
    }
  }
  return out;
};

export const getAncestorOrgIds = (graph, orgId, includeSelf = true) => {
  const info = buildOrgPathInfo(graph, orgId);
  if (!info) return [];
  return includeSelf ? [...info.pathIds] : info.pathIds.slice(0, -1);
};

/** 同步解析用户或邀请码传入的 orgId / groupName，保证两者始终一致 */
export const resolveOrgAssignment = (db, { orgId, groupName } = {}) => {
  const cleanOrgId = String(orgId || "").trim();
  if (cleanOrgId) {
    const row = db.prepare("SELECT id, name FROM org_units WHERE id = ?").get(cleanOrgId);
    if (!row) return { error: "指定的组织/班级节点不存在" };
    return { orgId: row.id, groupName: String(row.name || "").slice(0, 32) };
  }
  const cleanGroup = String(groupName || "").trim().slice(0, 32);
  if (!cleanGroup) return { orgId: "", groupName: "" };
  const resolvedId = ensureClassByName(db, cleanGroup, shanghaiNowIso());
  return { orgId: resolvedId, groupName: cleanGroup };
};

export const listOrgsTree = (dataDir, { includeManagers = false, includeCounts = false } = {}) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const managerMap = new Map();
  if (includeManagers) {
    const mRows = db.prepare(`
      SELECT om.org_id, u.id, u.username, u.nickname, u.group_name, u.org_id AS user_org_id
      FROM org_managers om
      JOIN users u ON u.id = om.user_id
      WHERE COALESCE(u.disabled, 0) = 0
      ORDER BY u.nickname ASC, u.username ASC
    `).all();
    for (const r of mRows) {
      if (!managerMap.has(r.org_id)) managerMap.set(r.org_id, []);
      managerMap.get(r.org_id).push({
        id: r.id,
        username: r.username,
        nickname: r.nickname,
        groupName: String(r.group_name || ""),
        orgId: String(r.user_org_id || "")
      });
    }
  }
  const directCounts = new Map();
  if (includeCounts) {
    for (const r of db.prepare("SELECT org_id, COUNT(*) AS cnt FROM users WHERE org_id != '' GROUP BY org_id").all()) {
      directCounts.set(r.org_id, Number(r.cnt || 0));
    }
  }
  return [...graph.byId.values()].map((u) => {
    const info = buildOrgPathInfo(graph, u.id);
    const item = {
      ...u,
      pathIds: info.pathIds,
      pathNames: info.pathNames,
      pathLabel: info.pathLabel,
      collegeId: info.collegeId,
      majorId: info.majorId,
      gradeId: info.gradeId,
      classId: info.classId
    };
    if (includeManagers) item.managers = managerMap.get(u.id) || [];
    if (includeCounts) {
      const descIds = getDescendantOrgIds(graph, u.id, true);
      item.directMemberCount = directCounts.get(u.id) || 0;
      item.totalMemberCount = descIds.reduce((s, id) => s + (directCounts.get(id) || 0), 0);
    }
    return item;
  });
};

const validateOrgParent = (graph, type, parentId, selfId = "") => {
  if (!ORG_TYPES.includes(type)) return { error: "不支持的组织层级类型" };
  const cleanParent = String(parentId || "").trim();
  if (type === "school" && cleanParent) return { error: "学校为最顶级组织，不能挂接上级节点" };
  if (!cleanParent) return { parentId: "" };
  if (selfId && cleanParent === selfId) return { error: "不能将自己设为上级节点" };
  const parent = graph.byId.get(cleanParent);
  if (!parent) return { error: "上级组织节点不存在" };
  if (ORG_LEVEL[parent.type] >= ORG_LEVEL[type]) {
    return { error: `「${ORG_TYPE_LABELS[type]}」必须挂在更高层级下（如学校/学院/专业/年级）` };
  }
  if (selfId && getDescendantOrgIds(graph, selfId, true).includes(cleanParent)) {
    return { error: "不能将当前节点移动到其下级节点内部" };
  }
  return { parentId: cleanParent };
};

export const createOrgUnit = (dataDir, { name, code = "", type = "class", parentId = "", sortOrder = 0 } = {}) => {
  const cleanName = String(name || "").trim().slice(0, 40);
  if (!cleanName) return { error: "组织名称不能为空" };
  const cleanCode = String(code || "").trim().slice(0, 32);
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const pChk = validateOrgParent(graph, type, parentId);
  if (pChk.error) return pChk;
  const dup = db.prepare("SELECT id FROM org_units WHERE LOWER(name) = LOWER(?) AND type = ? AND parent_id = ?")
    .get(cleanName, type, pChk.parentId);
  if (dup) return { error: `同级下已存在「${cleanName}」` };

  const id = `org_${crypto.randomUUID().slice(0, 8)}`;
  const now = shanghaiNowIso();
  db.prepare(`
    INSERT INTO org_units (id, name, code, type, parent_id, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, cleanName, cleanCode, type, pChk.parentId, Math.trunc(Number(sortOrder || 0)), now, now);
  return { ok: true, unit: listOrgsTree(dataDir, { includeManagers: true, includeCounts: true }).find((x) => x.id === id) };
};

export const updateOrgUnit = (dataDir, id, { name, code, parentId, sortOrder } = {}) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const existing = graph.byId.get(String(id || ""));
  if (!existing) return { error: "组织节点不存在", notFound: true };
  const nextName = name !== undefined ? String(name || "").trim().slice(0, 40) : existing.name;
  if (!nextName) return { error: "组织名称不能为空" };
  const nextCode = code !== undefined ? String(code || "").trim().slice(0, 32) : (existing.code || "");
  let nextParent = existing.parentId;
  if (parentId !== undefined) {
    const pChk = validateOrgParent(graph, existing.type, parentId, existing.id);
    if (pChk.error) return pChk;
    nextParent = pChk.parentId;
  }
  const dup = db.prepare("SELECT id FROM org_units WHERE LOWER(name) = LOWER(?) AND type = ? AND parent_id = ? AND id != ?")
    .get(nextName, existing.type, nextParent, existing.id);
  if (dup) return { error: `同级下已存在「${nextName}」` };

  const nextSort = sortOrder !== undefined ? Math.trunc(Number(sortOrder || 0)) : existing.sortOrder;
  const now = shanghaiNowIso();
  withTx(db, () => {
    db.prepare("UPDATE org_units SET name = ?, code = ?, parent_id = ?, sort_order = ?, updated_at = ? WHERE id = ?")
      .run(nextName, nextCode, nextParent, nextSort, now, existing.id);
    if (nextName !== existing.name) {
      db.prepare("UPDATE users SET group_name = ? WHERE org_id = ?").run(nextName.slice(0, 32), existing.id);
      db.prepare("UPDATE invite_codes SET group_name = ? WHERE org_id = ?").run(nextName.slice(0, 32), existing.id);
    }
  });
  return { ok: true, unit: listOrgsTree(dataDir, { includeManagers: true, includeCounts: true }).find((x) => x.id === existing.id) };
};

export const deleteOrgUnit = (dataDir, id) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const cleanId = String(id || "");
  if (!graph.byId.has(cleanId)) return { error: "组织节点不存在", notFound: true };
  const removeIds = getDescendantOrgIds(graph, cleanId, true);
  const removeSet = new Set(removeIds);
  for (const ex of db.prepare("SELECT title, target_org_ids_json FROM exams WHERE target_org_ids_json != '[]'").all()) {
    let ids = [];
    try { ids = JSON.parse(ex.target_org_ids_json || "[]"); } catch { ids = []; }
    if (Array.isArray(ids) && ids.some((tid) => removeSet.has(String(tid)))) {
      return { error: `存在考试「${ex.title}」仍定向关联该组织或其下级，请先修改或删除相关考试后再删除` };
    }
  }
  const ph = removeIds.map(() => "?").join(",");
  withTx(db, () => {
    db.prepare(`UPDATE users SET org_id = '', group_name = '' WHERE org_id IN (${ph})`).run(...removeIds);
    // 同步停用关联组织的邀请码，避免降级为不限组织的公开注册码
    db.prepare(`UPDATE invite_codes SET enabled = 0, org_id = '', group_name = '' WHERE org_id IN (${ph})`).run(...removeIds);
    const keyRows = db.prepare("SELECT id, scope_org_ids_json FROM scoped_api_keys").all();
    const updKey = db.prepare("UPDATE scoped_api_keys SET scope_org_ids_json = ?, enabled = CASE WHEN ? = 0 THEN 0 ELSE enabled END WHERE id = ?");
    for (const kr of keyRows) {
      let ids = [];
      try { ids = JSON.parse(kr.scope_org_ids_json || "[]"); } catch { ids = []; }
      if (!Array.isArray(ids) || !ids.some((tid) => removeSet.has(String(tid)))) continue;
      const kept = ids.map(String).filter((tid) => !removeSet.has(tid));
      updKey.run(JSON.stringify(kept), kept.length, kr.id);
    }
    db.prepare(`DELETE FROM org_units WHERE id IN (${ph})`).run(...removeIds);
    db.prepare(`DELETE FROM org_subjects WHERE org_id IN (${ph})`).run(...removeIds);
    pruneDeletedOrgPolicies(db, removeIds);
  });
  return { ok: true, removedIds: removeIds };
};

export const setOrgManagers = (dataDir, orgId, userIds = []) => {
  const db = getDb(dataDir);
  const cleanOrg = String(orgId || "").trim();
  const unit = db.prepare("SELECT id FROM org_units WHERE id = ?").get(cleanOrg);
  if (!unit) return { error: "组织节点不存在", notFound: true };
  const uniqueIds = [...new Set((Array.isArray(userIds) ? userIds : []).map((x) => String(x || "").trim()).filter(Boolean))];
  const validIds = [];
  if (uniqueIds.length) {
    const ph = uniqueIds.map(() => "?").join(",");
    const found = db.prepare(`SELECT id FROM users WHERE id IN (${ph}) AND COALESCE(disabled, 0) = 0`).all(...uniqueIds);
    for (const r of found) validIds.push(r.id);
  }
  const now = shanghaiNowIso();
  withTx(db, () => {
    db.prepare("DELETE FROM org_managers WHERE org_id = ?").run(cleanOrg);
    const ins = db.prepare("INSERT INTO org_managers (org_id, user_id, created_at) VALUES (?, ?, ?)");
    for (const uid of validIds) ins.run(cleanOrg, uid, now);
  });
  return { ok: true, unit: listOrgsTree(dataDir, { includeManagers: true, includeCounts: true }).find((x) => x.id === cleanOrg) };
};

export const computeScopeFromDirectIds = (graph, directOrgIds = []) => {
  const validDirect = directOrgIds.filter((id) => graph.byId.has(id));
  const manageableSet = new Set();
  const strictDescSet = new Set();
  for (const oid of validDirect) {
    for (const d of getDescendantOrgIds(graph, oid, true)) manageableSet.add(d);
    for (const d of getDescendantOrgIds(graph, oid, false)) strictDescSet.add(d);
  }
  const directOrgs = validDirect.map((id) => buildOrgPathInfo(graph, id)).filter(Boolean);
  return {
    directOrgIds: validDirect,
    directOrgs,
    manageableOrgIds: [...manageableSet],
    strictDescendantOrgIds: [...strictDescSet],
    isOrgManager: validDirect.length > 0
  };
};

/** 计算用户当前所属组织路径与可管理作用域（支持多节点兼管与自动向下继承） */
export const getUserOrgScope = (dataDir, userId = "", userOrgId = "") => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const pathInfo = buildOrgPathInfo(graph, userOrgId);
  if (!userId) {
    return {
      orgId: pathInfo?.id || "", orgPath: pathInfo?.pathLabel || "", orgPathInfo: pathInfo,
      directOrgIds: [], directOrgs: [], manageableOrgIds: [], strictDescendantOrgIds: [], isOrgManager: false
    };
  }
  const directRows = db.prepare("SELECT org_id FROM org_managers WHERE user_id = ?").all(String(userId));
  return {
    orgId: pathInfo?.id || "",
    orgPath: pathInfo?.pathLabel || "",
    orgPathInfo: pathInfo,
    ...computeScopeFromDirectIds(graph, directRows.map((r) => r.org_id))
  };
};

/** 按斜杠路径（如 计算机学院/软件工程/2024级/1班）解析或按需创建组织节点 */
export const resolveOrgByPathOrName = (db, rawInput, { allowCreate = true, allowedOrgSet = null } = {}) => {
  const text = String(rawInput || "").trim();
  if (!text) return { orgId: "", groupName: "" };
  const parts = text.split(/\s*[/|｜>]\s*/).map((s) => s.trim().slice(0, 40)).filter(Boolean);
  if (parts.length <= 1 && !/[/|｜>]/.test(text)) {
    const clean = text.slice(0, 32);
    if (allowedOrgSet) {
      const matches = db.prepare("SELECT id, name FROM org_units WHERE name = ? AND type = 'class'").all(clean)
        .filter((r) => allowedOrgSet.has(r.id));
      if (matches.length === 1) return { orgId: matches[0].id, groupName: matches[0].name.slice(0, 32) };
      return { error: matches.length > 1 ? `管辖内存在多个同名班级「${clean}」，请改用完整路径` : `班级「${clean}」不在管辖范围内` };
    }
    return { orgId: ensureClassByName(db, clean, shanghaiNowIso()), groupName: clean };
  }
  if (parts.length > ORG_TYPES.length) return { error: `路径「${text}」超过五级（学校/学院/专业/年级/班级）` };
  const offset = parts.length === ORG_TYPES.length ? 0 : 1;
  let parentId = "";
  let leaf = null;
  const now = shanghaiNowIso();
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    const type = ORG_TYPES[offset + i];
    let row = db.prepare("SELECT id, name, type FROM org_units WHERE LOWER(name) = LOWER(?) AND type = ? AND parent_id = ?").get(seg, type, parentId);
    if (!row && allowCreate && !allowedOrgSet) {
      const id = `org_${crypto.randomUUID().slice(0, 8)}`;
      db.prepare("INSERT INTO org_units (id, name, type, parent_id, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)").run(id, seg, type, parentId, now, now);
      row = { id, name: seg, type };
    }
    if (!row) return { error: `路径节点「${seg}」不存在` };
    parentId = row.id;
    leaf = row;
  }
  if (allowedOrgSet && (!leaf || !allowedOrgSet.has(leaf.id))) {
    return { error: `组织路径「${text}」不在当前管辖范围内` };
  }
  return { orgId: leaf.id, groupName: String(leaf.name || "").slice(0, 32) };
};

/** 解析单段路径中的可选组织代码，如 "软件工程[SE]" -> { name: "软件工程", code: "SE" } */
const parsePathSeg = (raw) => {
  const m = String(raw || "").trim().match(/^(.+?)\s*[\[【(（]\s*([A-Za-z0-9_-]{1,32})\s*[\]】)）]$/);
  if (m) return { name: m[1].trim().slice(0, 40), code: m[2].trim().slice(0, 32) };
  return { name: String(raw || "").trim().slice(0, 40), code: "" };
};

/** 在事务内按名称/类型/父节点查找或新建节点（已有节点若传入新 code 则补全/更新） */
const upsertOrgNodeInTx = (db, { name, code = "", type, parentId, sortOrder = 0, now }) => {
  const exist = db.prepare("SELECT id, code FROM org_units WHERE LOWER(name) = LOWER(?) AND type = ? AND parent_id = ?").get(name, type, parentId);
  if (exist) {
    let updated = false;
    if (code && String(exist.code || "") !== code) {
      db.prepare("UPDATE org_units SET code = ?, updated_at = ? WHERE id = ?").run(code, now, exist.id);
      updated = true;
    }
    return { id: exist.id, created: false, updated };
  }
  const id = `org_${crypto.randomUUID().slice(0, 8)}`;
  db.prepare("INSERT INTO org_units (id, name, code, type, parent_id, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, name, code, type, parentId, Number.isFinite(Number(sortOrder)) ? Math.trunc(Number(sortOrder)) : 0, now, now);
  return { id, created: true, updated: false };
};

/** 批量导入四级组织路径（支持相对基础父节点，路径段可选附带 [组织代码]） */
export const batchImportOrgPaths = (dataDir, rawLines, { baseParentId = "" } = {}) => {
  const lines = (Array.isArray(rawLines) ? rawLines : String(rawLines || "").split(/\r?\n/))
    .map((l) => String(l || "").trim())
    .filter(Boolean);
  if (!lines.length) return { error: "请至少输入一行组织路径" };
  if (lines.length > 200) return { error: "单次最多批量导入 200 条组织路径" };
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const cleanBase = String(baseParentId || "").trim();
  const baseNode = cleanBase ? graph.byId.get(cleanBase) : null;
  if (cleanBase && !baseNode) return { error: "指定的基准上级节点不存在" };
  const baseLvl = baseNode ? ORG_LEVEL[baseNode.type] + 1 : -1;
  if (baseLvl >= ORG_TYPES.length) return { error: "班级为最末级，不能再挂载下级节点" };

  let createdCount = 0; let reusedCount = 0; let updatedCount = 0;
  const now = shanghaiNowIso();
  withTx(db, () => {
    for (const line of lines) {
      const parts = line.split(/\s*(?:[/|｜>\t]|->)\s*/).map((s) => s.trim()).filter(Boolean);
      if (!parts.length) continue;
      const startLvl = baseLvl >= 0 ? baseLvl : (parts.length === ORG_TYPES.length ? 0 : 1);
      if (startLvl + parts.length > ORG_TYPES.length) {
        throw Object.assign(new Error(`「${line}」层级超出「学校/学院/专业/年级/班级」五级上限`), { statusCode: 400 });
      }
      let curParent = cleanBase;
      for (let i = 0; i < parts.length; i += 1) {
        const { name, code } = parsePathSeg(parts[i]);
        if (!name) continue;
        const r = upsertOrgNodeInTx(db, { name, code, type: ORG_TYPES[startLvl + i], parentId: curParent, now });
        curParent = r.id;
        if (r.created) createdCount += 1; else reusedCount += 1;
        if (r.updated) updatedCount += 1;
      }
    }
  });
  return { ok: true, createdCount, reusedCount, updatedCount, units: listOrgsTree(dataDir, { includeManagers: true, includeCounts: true }) };
};

/** 批量导入 JSON 嵌套组织树（支持五级学校/学院/专业/年级/班级、code、sortOrder 及叶子简写） */
export const batchImportOrgTree = (dataDir, rawTree, { baseParentId = "" } = {}) => {
  const roots = Array.isArray(rawTree)
    ? rawTree
    : (Array.isArray(rawTree?.nodes) ? rawTree.nodes : (Array.isArray(rawTree?.tree) ? rawTree.tree : (rawTree && typeof rawTree === "object" ? [rawTree] : [])));
  if (!roots.length) return { error: "JSON 组织树为空，请提供节点数组" };
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const cleanBase = String(baseParentId || "").trim();
  const baseNode = cleanBase ? graph.byId.get(cleanBase) : null;
  if (cleanBase && !baseNode) return { error: "指定的基准上级节点不存在" };
  const treeDepth = (arr) => arr.reduce((m, it) => Math.max(m, 1 + (Array.isArray(it?.children) && it.children.length ? treeDepth(it.children) : 0)), 0);
  const hasSchoolRoot = roots.some((r) => String(r?.type || "").trim() === "school") || treeDepth(roots) >= ORG_TYPES.length;
  const startLvl = baseNode ? ORG_LEVEL[baseNode.type] + 1 : (hasSchoolRoot ? 0 : 1);
  if (startLvl >= ORG_TYPES.length) return { error: "班级为最末级，不能再挂载下级节点" };

  let createdCount = 0; let reusedCount = 0; let updatedCount = 0; let totalVisited = 0;
  const now = shanghaiNowIso();
  const walk = (nodes, parentId, lvl) => {
    for (const item of nodes) {
      totalVisited += 1;
      if (totalVisited > 500) throw Object.assign(new Error("单次最多批量导入 500 个组织节点"), { statusCode: 400 });
      const obj = typeof item === "string" ? parsePathSeg(item) : (item && typeof item === "object" ? item : null);
      const name = String(obj?.name || "").trim().slice(0, 40);
      if (!name) throw Object.assign(new Error(`第 ${totalVisited} 个节点缺少有效的 name 字段`), { statusCode: 400 });
      if (lvl >= ORG_TYPES.length) throw Object.assign(new Error(`节点「${name}」超出「学校/学院/专业/年级/班级」五级上限`), { statusCode: 400 });
      const rawType = String(obj.type || "").trim();
      const type = ORG_TYPES.includes(rawType) ? rawType : ORG_TYPES[lvl];
      if (ORG_LEVEL[type] < lvl && !(parentId === "" && type === "school")) {
        throw Object.assign(new Error(`节点「${name}」的层级类型 (${type}) 不能高于上级节点`), { statusCode: 400 });
      }
      const code = String(obj.code || "").trim().slice(0, 32);
      const r = upsertOrgNodeInTx(db, { name, code, type, parentId, sortOrder: obj.sortOrder || 0, now });
      if (r.created) createdCount += 1; else reusedCount += 1;
      if (r.updated) updatedCount += 1;
      if (Array.isArray(obj.children) && obj.children.length) walk(obj.children, r.id, ORG_LEVEL[type] + 1);
    }
  };
  withTx(db, () => walk(roots, cleanBase, startLvl));
  return { ok: true, createdCount, reusedCount, updatedCount, units: listOrgsTree(dataDir, { includeManagers: true, includeCounts: true }) };
};

export const listOrgMembers = (dataDir, orgId, { includeDescendants = true, excludeAdmins = false } = {}) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  if (!graph.byId.has(String(orgId || ""))) return { error: "组织节点不存在", notFound: true };
  const ids = getDescendantOrgIds(graph, orgId, true);
  const targetIds = includeDescendants ? ids : [String(orgId)];
  const ph = targetIds.map(() => "?").join(",");
  const adminCond = excludeAdmins ? "AND role != 'admin'" : "";
  const rows = db.prepare(`
    SELECT id, username, nickname, group_name, org_id, role, disabled
    FROM users WHERE org_id IN (${ph}) ${adminCond}
    ORDER BY role DESC, username ASC
  `).all(...targetIds);
  return {
    ok: true,
    members: rows.map((r) => ({
      id: r.id,
      username: r.username,
      nickname: r.nickname,
      groupName: String(r.group_name || ""),
      orgId: String(r.org_id || ""),
      orgPath: buildOrgPathInfo(graph, r.org_id)?.pathLabel || "",
      role: r.role || "student",
      disabled: Boolean(r.disabled)
    }))
  };
};

export const attachOrgMetaToUsers = (db, users = []) => {
  if (!users.length) return users;
  const graph = loadOrgGraph(db);
  const mgrMap = new Map();
  for (const r of db.prepare("SELECT org_id, user_id FROM org_managers").all()) {
    const info = buildOrgPathInfo(graph, r.org_id);
    if (!info) continue;
    if (!mgrMap.has(r.user_id)) mgrMap.set(r.user_id, []);
    mgrMap.get(r.user_id).push({ id: info.id, name: info.name, type: info.type, pathLabel: info.pathLabel });
  }
  return users.map((u) => {
    const info = buildOrgPathInfo(graph, u.orgId);
    return {
      ...u,
      orgPath: info?.pathLabel || "",
      groupName: info ? info.name : u.groupName,
      managedOrgs: mgrMap.get(u.id) || []
    };
  });
};
