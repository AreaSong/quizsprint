import { getDb } from "./db.mjs";
import { getActorContext, requireOrgAdminOrSuper } from "./org-auth.mjs";
import {
  batchImportOrgPaths,
  createOrgUnit,
  deleteOrgUnit,
  listOrgMembers,
  listOrgsTree,
  setOrgManagers,
  updateOrgUnit
} from "./org-store.mjs";
import {
  createScopedApiKey,
  deleteScopedApiKey,
  listScopedApiKeys,
  toggleScopedApiKey
} from "./scoped-key-store.mjs";

const decorateUnitForActor = (unit, actor) => {
  const inScope = actor.isSuperAdmin || actor.manageableSet.has(unit.id);
  const inStrictDesc = actor.isSuperAdmin || actor.strictDescSet.has(unit.id);
  return {
    ...unit,
    managers: inScope ? (unit.managers || []) : [],
    directMemberCount: inScope ? (unit.directMemberCount || 0) : null,
    totalMemberCount: inScope ? (unit.totalMemberCount || 0) : null,
    inScope,
    canCreateChild: unit.type !== "class" && inScope,
    canEdit: inStrictDesc,
    canDelete: inStrictDesc,
    canManageManagers: inStrictDesc
  };
};

/** 挂载组织架构查询、四级节点维护与多管理员指派路由 */
export const handleOrgRoutes = async (req, res, url, ctx) => {
  const { dataDir, readBody, sendJson } = ctx;
  const method = req.method || "GET";
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/orgs") {
    if (ctx.requireGuestAllowed && !ctx.requireGuestAllowed(req, res)) return true;
    return sendJson(res, 200, { code: 200, units: listOrgsTree(dataDir) }), true;
  }

  if (method === "GET" && pathname === "/api/admin/orgs") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const rawUnits = listOrgsTree(dataDir, { includeManagers: true, includeCounts: true });
    const units = rawUnits.map((u) => decorateUnitForActor(u, actor));
    return sendJson(res, 200, {
      code: 200,
      units,
      isSuperAdmin: actor.isSuperAdmin,
      directOrgIds: actor.scope.directOrgIds,
      manageableOrgIds: actor.scope.manageableOrgIds,
      strictDescendantOrgIds: actor.scope.strictDescendantOrgIds
    }), true;
  }

  if (method === "GET" && pathname === "/api/admin/orgs/candidates") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const db = getDb(dataDir);
    const rows = db.prepare(`
      SELECT id, username, nickname, group_name, org_id, role
      FROM users
      WHERE COALESCE(disabled, 0) = 0
      ORDER BY nickname ASC, username ASC
    `).all();
    const users = rows
      .filter((r) => actor.isSuperAdmin || (r.role !== "admin" && r.org_id && actor.manageableSet.has(r.org_id)))
      .map((r) => ({
        id: r.id,
        username: r.username,
        nickname: r.nickname,
        groupName: String(r.group_name || ""),
        orgId: String(r.org_id || ""),
        role: r.role || "student"
      }));
    return sendJson(res, 200, { code: 200, users }), true;
  }

  if (method === "POST" && pathname === "/api/admin/orgs/batch") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const body = await readBody(req);
    const baseParentId = String(body?.baseParentId || "").trim();
    if (!actor.isSuperAdmin && (!baseParentId || !actor.manageableSet.has(baseParentId))) {
      return sendJson(res, 403, { code: 403, msg: "分级管理员批量建树必须指定自己管辖的上级节点" }), true;
    }
    try {
      const out = batchImportOrgPaths(dataDir, body?.paths ?? body?.lines ?? "", { baseParentId });
      if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
      ctx.audit?.("org.batch_create", `新增 ${out.createdCount}`, `复用 ${out.reusedCount}`);
      return sendJson(res, 200, {
        code: 200,
        createdCount: out.createdCount,
        reusedCount: out.reusedCount,
        units: out.units.map((u) => decorateUnitForActor(u, actor))
      }), true;
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { code: err.statusCode || 400, msg: err.message }), true;
    }
  }

  const membersMatch = pathname.match(/^\/api\/admin\/orgs\/([^/]+)\/members$/);
  if (membersMatch && method === "GET") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const orgId = decodeURIComponent(membersMatch[1]);
    if (!actor.isSuperAdmin && !actor.manageableSet.has(orgId)) {
      return sendJson(res, 403, { code: 403, msg: "无权查看管辖范围之外的组织成员" }), true;
    }
    const out = listOrgMembers(dataDir, orgId, { excludeAdmins: !actor.isSuperAdmin });
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, members: out.members }), true;
  }

  if (pathname === "/api/admin/scoped-keys" || pathname.startsWith("/api/admin/scoped-keys/")) {
    if (!ctx.requireAdmin(req, res)) return true;
    if (method === "GET" && pathname === "/api/admin/scoped-keys") {
      return sendJson(res, 200, { code: 200, keys: listScopedApiKeys(dataDir) }), true;
    }
    if (method === "POST" && pathname === "/api/admin/scoped-keys") {
      const out = createScopedApiKey(dataDir, await readBody(req));
      if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
      ctx.audit?.("scoped_key.create", out.key.name, out.key.scopeLabels.join(", "));
      return sendJson(res, 200, { code: 200, ...out }), true;
    }
    const skMatch = pathname.match(/^\/api\/admin\/scoped-keys\/([^/]+)$/);
    if (skMatch) {
      const kid = decodeURIComponent(skMatch[1]);
      if (method === "PUT") {
        const body = await readBody(req);
        const out = toggleScopedApiKey(dataDir, kid, Boolean(body?.enabled));
        if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
        return sendJson(res, 200, { code: 200, ok: true }), true;
      }
      if (method === "DELETE") {
        const out = deleteScopedApiKey(dataDir, kid);
        if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
        ctx.audit?.("scoped_key.delete", kid);
        return sendJson(res, 200, { code: 200, ok: true }), true;
      }
    }
  }

  if (method === "POST" && pathname === "/api/admin/orgs") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const body = await readBody(req);
    const parentId = String(body?.parentId || "").trim();
    if (!actor.isSuperAdmin) {
      if (!parentId || !actor.manageableSet.has(parentId)) {
        return sendJson(res, 403, { code: 403, msg: "分级管理员仅可在管辖节点下创建下级组织" }), true;
      }
    }
    const out = createOrgUnit(dataDir, body);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("org.create", out.unit.name, `${out.unit.typeLabel} · ${out.unit.pathLabel}`);
    return sendJson(res, 200, { code: 200, unit: decorateUnitForActor(out.unit, actor) }), true;
  }

  const mgrMatch = pathname.match(/^\/api\/admin\/orgs\/([^/]+)\/managers$/);
  if (mgrMatch && method === "PUT") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const orgId = decodeURIComponent(mgrMatch[1]);
    if (!actor.isSuperAdmin && !actor.strictDescSet.has(orgId)) {
      return sendJson(res, 403, { code: 403, msg: "无权指派该层级节点的管理员（仅上级管理员或超管可设置）" }), true;
    }
    const body = await readBody(req);
    const userIds = Array.isArray(body?.userIds) ? [...new Set(body.userIds.map((x) => String(x || "").trim()).filter(Boolean))] : [];
    if (!actor.isSuperAdmin && userIds.length) {
      const ph = userIds.map(() => "?").join(",");
      const rows = getDb(dataDir).prepare(`SELECT id, role, org_id, disabled FROM users WHERE id IN (${ph})`).all(...userIds);
      const validSet = new Set(rows.filter((r) => !r.disabled && r.role !== "admin" && r.org_id && actor.manageableSet.has(r.org_id)).map((r) => r.id));
      if (userIds.some((uid) => !validSet.has(uid))) {
        return sendJson(res, 403, { code: 403, msg: "分级管理员仅可指派管辖范围内的正常学员/教师账号" }), true;
      }
    }
    const out = setOrgManagers(dataDir, orgId, userIds);
    if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error }), true;
    ctx.audit?.("org.managers", out.unit.pathLabel, `指派 ${out.unit.managers.length} 位管理员`);
    return sendJson(res, 200, { code: 200, unit: decorateUnitForActor(out.unit, actor) }), true;
  }

  const orgMatch = pathname.match(/^\/api\/admin\/orgs\/([^/]+)$/);
  if (orgMatch) {
    const orgId = decodeURIComponent(orgMatch[1]);
    if (method === "PUT") {
      const actor = requireOrgAdminOrSuper(req, res, ctx);
      if (!actor) return true;
      if (!actor.isSuperAdmin) {
        if (!actor.strictDescSet.has(orgId)) {
          return sendJson(res, 403, { code: 403, msg: "无权编辑该组织节点（仅上级管理员或超管可修改）" }), true;
        }
        const body = await readBody(req);
        if (body?.parentId !== undefined && (!body.parentId || !actor.manageableSet.has(String(body.parentId)))) {
          return sendJson(res, 403, { code: 403, msg: "不能将节点移出当前管辖范围" }), true;
        }
        const out = updateOrgUnit(dataDir, orgId, body);
        if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error }), true;
        ctx.audit?.("org.update", out.unit.pathLabel);
        return sendJson(res, 200, { code: 200, unit: decorateUnitForActor(out.unit, actor) }), true;
      }
      const out = updateOrgUnit(dataDir, orgId, await readBody(req));
      if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error }), true;
      ctx.audit?.("org.update", out.unit.pathLabel);
      return sendJson(res, 200, { code: 200, unit: decorateUnitForActor(out.unit, actor) }), true;
    }
    if (method === "DELETE") {
      const actor = requireOrgAdminOrSuper(req, res, ctx);
      if (!actor) return true;
      if (!actor.isSuperAdmin && !actor.strictDescSet.has(orgId)) {
        return sendJson(res, 403, { code: 403, msg: "无权删除该组织节点" }), true;
      }
      const out = deleteOrgUnit(dataDir, orgId);
      if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error }), true;
      ctx.audit?.("org.delete", orgId, `级联移除 ${out.removedIds.length} 个节点`);
      return sendJson(res, 200, { code: 200, ...out }), true;
    }
  }

  return false;
};

export { getActorContext };
