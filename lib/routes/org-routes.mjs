import { getDb } from "../core/db.mjs";
import { getActorContext } from "../services/org-auth.mjs";
import {
  batchImportOrgPaths,
  createOrgUnit,
  deleteOrgUnit,
  listOrgMembers,
  listOrgsTree,
  setOrgManagers,
  updateOrgUnit
} from "../stores/org-store.mjs";
import { requireOrgActorMw, requireSuperAdminMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import {
  createScopedApiKey,
  deleteScopedApiKey,
  listScopedApiKeys,
  toggleScopedApiKey
} from "../stores/scoped-key-store.mjs";
import {
  getGlobalFeaturePolicy,
  getOrgPolicyOverride,
  getOrgPolicyOverridesMap,
  resolveEffectiveFeaturePolicy,
  saveOrgPolicyOverride
} from "../stores/feature-policy.mjs";

const decorateUnitForActor = (unit, actor, polMap = {}) => {
  const inScope = actor.isSuperAdmin || actor.manageableSet.has(unit.id);
  const inStrictDesc = actor.isSuperAdmin || actor.strictDescSet.has(unit.id);
  const ov = polMap[unit.id];
  return {
    ...unit,
    managers: inScope ? (unit.managers || []) : [],
    directMemberCount: inScope ? (unit.directMemberCount || 0) : null,
    totalMemberCount: inScope ? (unit.totalMemberCount || 0) : null,
    policyOverrideCount: inScope && ov ? Object.keys(ov).length : 0,
    inScope,
    canCreateChild: unit.type !== "class" && inScope,
    canEdit: inStrictDesc,
    canDelete: inStrictDesc,
    canManageManagers: inStrictDesc
  };
};

const router = createRouter();
export const listRoutes = router.listRoutes;

router.get("/api/orgs", (rc) => {
  if (rc.requireGuestAllowed && !rc.requireGuestAllowed(rc.req, rc.res)) return;
  rc.sendJson(rc.res, 200, { code: 200, units: listOrgsTree(rc.dataDir) });
});

router.get("/api/admin/orgs", requireOrgActorMw, (rc) => {
  const { actor, dataDir, res, sendJson } = rc;
  const polMap = getOrgPolicyOverridesMap(dataDir);
  const units = listOrgsTree(dataDir, { includeManagers: true, includeCounts: true }).map((u) => decorateUnitForActor(u, actor, polMap));
  sendJson(res, 200, {
    code: 200,
    units,
    isSuperAdmin: actor.isSuperAdmin,
    directOrgIds: actor.scope.directOrgIds,
    manageableOrgIds: actor.scope.manageableOrgIds,
    strictDescendantOrgIds: actor.scope.strictDescendantOrgIds
  });
});

router.get("/api/admin/orgs/candidates", requireOrgActorMw, (rc) => {
  const { actor, dataDir, res, sendJson } = rc;
  const rows = getDb(dataDir).prepare(`
    SELECT id, username, nickname, group_name, org_id, role
    FROM users
    WHERE COALESCE(disabled, 0) = 0
    ORDER BY nickname ASC, username ASC
  `).all();
  const users = rows
    .filter((r) => actor.isSuperAdmin || (r.role !== "admin" && r.org_id && actor.manageableSet.has(r.org_id)))
    .map((r) => ({ id: r.id, username: r.username, nickname: r.nickname, groupName: String(r.group_name || ""), orgId: String(r.org_id || ""), role: r.role || "student" }));
  sendJson(res, 200, { code: 200, users });
});

router.post("/api/admin/orgs/batch", requireOrgActorMw, async (rc) => {
  const { actor, dataDir, req, res, readBody, sendJson } = rc;
  const body = await readBody(req);
  const baseParentId = String(body?.baseParentId || "").trim();
  if (!actor.isSuperAdmin && (!baseParentId || !actor.manageableSet.has(baseParentId))) {
    return sendJson(res, 403, { code: 403, msg: "分级管理员批量建树必须指定自己管辖的上级节点" });
  }
  try {
    const out = batchImportOrgPaths(dataDir, body?.paths ?? body?.lines ?? "", { baseParentId });
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
    rc.audit?.("org.batch_create", `新增 ${out.createdCount}`, `复用 ${out.reusedCount}`);
    sendJson(res, 200, { code: 200, createdCount: out.createdCount, reusedCount: out.reusedCount, units: out.units.map((u) => decorateUnitForActor(u, actor)) });
  } catch (err) {
    sendJson(res, err.statusCode || 400, { code: err.statusCode || 400, msg: err.message });
  }
});

router.get("/api/admin/orgs/:orgId/members", requireOrgActorMw, (rc) => {
  const { actor, dataDir, res, sendJson, params: { orgId } } = rc;
  if (!actor.isSuperAdmin && !actor.manageableSet.has(orgId)) {
    return sendJson(res, 403, { code: 403, msg: "无权查看管辖范围之外的组织成员" });
  }
  const out = listOrgMembers(dataDir, orgId, { excludeAdmins: !actor.isSuperAdmin });
  if (out.error) return sendJson(res, 404, { code: 404, msg: out.error });
  sendJson(res, 200, { code: 200, members: out.members });
});

router.get("/api/admin/orgs/:orgId/policy", requireOrgActorMw, (rc) => {
  const { actor, dataDir, res, sendJson, params: { orgId } } = rc;
  if (!actor.isSuperAdmin && !actor.manageableSet.has(orgId)) {
    return sendJson(res, 403, { code: 403, msg: "无权查看管辖范围之外的组织策略" });
  }
  sendJson(res, 200, {
    code: 200,
    orgId,
    globalPolicy: getGlobalFeaturePolicy(dataDir),
    override: getOrgPolicyOverride(dataDir, orgId),
    effective: resolveEffectiveFeaturePolicy(dataDir, { orgId, isAdmin: false })
  });
});

router.put("/api/admin/orgs/:orgId/policy", requireOrgActorMw, async (rc) => {
  const { actor, dataDir, req, res, readBody, sendJson, params: { orgId } } = rc;
  if (!actor.isSuperAdmin && !actor.manageableSet.has(orgId)) {
    return sendJson(res, 403, { code: 403, msg: "无权修改管辖范围之外的组织策略" });
  }
  const out = saveOrgPolicyOverride(dataDir, orgId, await readBody(req));
  if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error });
  rc.audit?.("org.feature_policy", orgId, JSON.stringify(out.override));
  sendJson(res, 200, { code: 200, ...out });
});

router.get("/api/admin/scoped-keys", requireSuperAdminMw, (rc) =>
  rc.sendJson(rc.res, 200, { code: 200, keys: listScopedApiKeys(rc.dataDir) }));

router.post("/api/admin/scoped-keys", requireSuperAdminMw, async (rc) => {
  const out = createScopedApiKey(rc.dataDir, await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("scoped_key.create", out.key.name, out.key.scopeLabels.join(", "));
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.put("/api/admin/scoped-keys/:kid", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = toggleScopedApiKey(rc.dataDir, rc.params.kid, Boolean(body?.enabled));
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.delete("/api/admin/scoped-keys/:kid", requireSuperAdminMw, (rc) => {
  const out = deleteScopedApiKey(rc.dataDir, rc.params.kid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("scoped_key.delete", rc.params.kid);
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.post("/api/admin/orgs", requireOrgActorMw, async (rc) => {
  const { actor, dataDir, req, res, readBody, sendJson } = rc;
  const body = await readBody(req);
  const parentId = String(body?.parentId || "").trim();
  if (!actor.isSuperAdmin && (!parentId || !actor.manageableSet.has(parentId))) {
    return sendJson(res, 403, { code: 403, msg: "分级管理员仅可在管辖节点下创建下级组织" });
  }
  const out = createOrgUnit(dataDir, body);
  if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
  rc.audit?.("org.create", out.unit.name, `${out.unit.typeLabel} · ${out.unit.pathLabel}`);
  sendJson(res, 200, { code: 200, unit: decorateUnitForActor(out.unit, actor) });
});

router.put("/api/admin/orgs/:orgId/managers", requireOrgActorMw, async (rc) => {
  const { actor, dataDir, req, res, readBody, sendJson, params: { orgId } } = rc;
  if (!actor.isSuperAdmin && !actor.strictDescSet.has(orgId)) {
    return sendJson(res, 403, { code: 403, msg: "无权指派该层级节点的管理员（仅上级管理员或超管可设置）" });
  }
  const body = await readBody(req);
  const userIds = Array.isArray(body?.userIds) ? [...new Set(body.userIds.map((x) => String(x || "").trim()).filter(Boolean))] : [];
  if (!actor.isSuperAdmin && userIds.length) {
    const ph = userIds.map(() => "?").join(",");
    const rows = getDb(dataDir).prepare(`SELECT id, role, org_id, disabled FROM users WHERE id IN (${ph})`).all(...userIds);
    const validSet = new Set(rows.filter((r) => !r.disabled && r.role !== "admin" && r.org_id && actor.manageableSet.has(r.org_id)).map((r) => r.id));
    if (userIds.some((uid) => !validSet.has(uid))) {
      return sendJson(res, 403, { code: 403, msg: "分级管理员仅可指派管辖范围内的正常学员/教师账号" });
    }
  }
  const out = setOrgManagers(dataDir, orgId, userIds);
  if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error });
  rc.audit?.("org.managers", out.unit.pathLabel, `指派 ${out.unit.managers.length} 位管理员`);
  sendJson(res, 200, { code: 200, unit: decorateUnitForActor(out.unit, actor) });
});

router.put("/api/admin/orgs/:orgId", requireOrgActorMw, async (rc) => {
  const { actor, dataDir, req, res, readBody, sendJson, params: { orgId } } = rc;
  const body = await readBody(req);
  if (!actor.isSuperAdmin) {
    if (!actor.strictDescSet.has(orgId)) {
      return sendJson(res, 403, { code: 403, msg: "无权编辑该组织节点（仅上级管理员或超管可修改）" });
    }
    if (body?.parentId !== undefined && (!body.parentId || !actor.manageableSet.has(String(body.parentId)))) {
      return sendJson(res, 403, { code: 403, msg: "不能将节点移出当前管辖范围" });
    }
  }
  const out = updateOrgUnit(dataDir, orgId, body);
  if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error });
  rc.audit?.("org.update", out.unit.pathLabel);
  sendJson(res, 200, { code: 200, unit: decorateUnitForActor(out.unit, actor) });
});

router.delete("/api/admin/orgs/:orgId", requireOrgActorMw, (rc) => {
  const { actor, dataDir, res, sendJson, params: { orgId } } = rc;
  if (!actor.isSuperAdmin && !actor.strictDescSet.has(orgId)) {
    return sendJson(res, 403, { code: 403, msg: "无权删除该组织节点" });
  }
  const out = deleteOrgUnit(dataDir, orgId);
  if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error });
  rc.audit?.("org.delete", orgId, `级联移除 ${out.removedIds.length} 个节点`);
  sendJson(res, 200, { code: 200, ...out });
});

/** 挂载组织架构查询、四级节点维护与多管理员指派路由 */
export const handleOrgRoutes = (req, res, url, ctx) => router.handle(req, res, url, ctx);

export { getActorContext };

export { handleOrgRoutes as handle };
