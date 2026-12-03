import crypto from "node:crypto";
import { getDb, withTx } from "./db.mjs";
import { ensureClassByName } from "./org-schema.mjs";
import { shanghaiNowIso } from "./shanghai-time.mjs";

export const ORG_TYPES = ["college", "major", "grade", "class"];
export const ORG_TYPE_LABELS = { college: "学院", major: "专业", grade: "年级", class: "班级" };
export const ORG_LEVEL = { college: 0, major: 1, grade: 2, class: 3 };

export const loadOrgGraph = (db) => {
  const rows = db.prepare("SELECT * FROM org_units ORDER BY sort_order ASC, created_at ASC, name ASC").all();
  const byId = new Map();
  const childrenMap = new Map();
  for (const r of rows) {
    const unit = {
      id: r.id,
      name: r.name,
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
  const chain = [];
  const seen = new Set();
  let cur = graph.byId.get(cleanId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? graph.byId.get(cur.parentId) : null;
  }
  const byType = { collegeId: "", majorId: "", gradeId: "", classId: "" };
  for (const node of chain) byType[`${node.type}Id`] = node.id;
  return {
    id: cleanId,
    name: graph.byId.get(cleanId).name,
    type: graph.byId.get(cleanId).type,
    pathIds: chain.map((n) => n.id),
    pathNames: chain.map((n) => n.name),
    pathLabel: chain.map((n) => n.name).join(" / "),
    ...byType
  };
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
  const hasOrgId = orgId !== undefined;
  const cleanOrgId = String(orgId || "").trim();
  if (hasOrgId) {
    if (!cleanOrgId) return { orgId: "", groupName: "" };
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
  if (type === "college" && cleanParent) return { error: "学院为顶级组织，不能挂接上级节点" };
  if (!cleanParent) return { parentId: "" };
  if (selfId && cleanParent === selfId) return { error: "不能将自己设为上级节点" };
  const parent = graph.byId.get(cleanParent);
  if (!parent) return { error: "上级组织节点不存在" };
  if (ORG_LEVEL[parent.type] >= ORG_LEVEL[type]) {
    return { error: `「${ORG_TYPE_LABELS[type]}」必须挂在更高层级下（如学院/专业/年级）` };
  }
  if (selfId && getDescendantOrgIds(graph, selfId, true).includes(cleanParent)) {
    return { error: "不能将当前节点移动到其下级节点内部" };
  }
  return { parentId: cleanParent };
};

export const createOrgUnit = (dataDir, { name, type = "class", parentId = "", sortOrder = 0 } = {}) => {
  const cleanName = String(name || "").trim().slice(0, 40);
  if (!cleanName) return { error: "组织名称不能为空" };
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
    INSERT INTO org_units (id, name, type, parent_id, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, cleanName, type, pChk.parentId, Math.trunc(Number(sortOrder || 0)), now, now);
  return { ok: true, unit: listOrgsTree(dataDir, { includeManagers: true, includeCounts: true }).find((x) => x.id === id) };
};

export const updateOrgUnit = (dataDir, id, { name, parentId, sortOrder } = {}) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const existing = graph.byId.get(String(id || ""));
  if (!existing) return { error: "组织节点不存在", notFound: true };
  const nextName = name !== undefined ? String(name || "").trim().slice(0, 40) : existing.name;
  if (!nextName) return { error: "组织名称不能为空" };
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
    db.prepare("UPDATE org_units SET name = ?, parent_id = ?, sort_order = ?, updated_at = ? WHERE id = ?")
      .run(nextName, nextParent, nextSort, now, existing.id);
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
  const ph = removeIds.map(() => "?").join(",");
  withTx(db, () => {
    db.prepare(`UPDATE users SET org_id = '', group_name = '' WHERE org_id IN (${ph})`).run(...removeIds);
    db.prepare(`UPDATE invite_codes SET org_id = '' WHERE org_id IN (${ph})`).run(...removeIds);
    db.prepare(`DELETE FROM org_units WHERE id IN (${ph})`).run(...removeIds);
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

/** 计算用户当前所属组织路径与可管理作用域（支持多节点兼管与自动向下继承） */
export const getUserOrgScope = (dataDir, userId = "", userOrgId = "") => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const pathInfo = buildOrgPathInfo(graph, userOrgId);
  if (!userId) {
    return {
      orgId: pathInfo?.id || "",
      orgPath: pathInfo?.pathLabel || "",
      orgPathInfo: pathInfo,
      directOrgIds: [],
      directOrgs: [],
      manageableOrgIds: [],
      strictDescendantOrgIds: [],
      isOrgManager: false
    };
  }
  const directRows = db.prepare("SELECT org_id FROM org_managers WHERE user_id = ?").all(String(userId));
  const directOrgIds = directRows.map((r) => r.org_id).filter((id) => graph.byId.has(id));
  const manageableSet = new Set();
  const strictDescSet = new Set();
  for (const oid of directOrgIds) {
    for (const d of getDescendantOrgIds(graph, oid, true)) manageableSet.add(d);
    for (const d of getDescendantOrgIds(graph, oid, false)) strictDescSet.add(d);
  }
  const directOrgs = directOrgIds.map((id) => buildOrgPathInfo(graph, id)).filter(Boolean);
  return {
    orgId: pathInfo?.id || "",
    orgPath: pathInfo?.pathLabel || "",
    orgPathInfo: pathInfo,
    directOrgIds,
    directOrgs,
    manageableOrgIds: [...manageableSet],
    strictDescendantOrgIds: [...strictDescSet],
    isOrgManager: directOrgIds.length > 0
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
