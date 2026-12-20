import {
  API_KEY_PRESETS,
  API_KEY_SCOPES,
  KEY_TIERS,
  ORG_MANAGER_ALLOWED_SCOPES,
  previewKeyMatchedRoutes
} from "../core/api-key-policy.mjs";
import { getDb } from "../core/db.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { rejectLayeredApiKeyMw, requireLoggedInUser, requireOrgActorMw, requireSuperAdminMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { getActorContext } from "../services/org-auth.mjs";
import { getUserFromRequest, isAdminRequest } from "../services/auth.mjs";
import { fmtFeaturePolicyDetail } from "../services/audit-formatter.mjs";
import {
  batchImportOrgPaths,
  batchImportOrgTree,
  createOrgUnit,
  deleteOrgUnit,
  listOrgMembers,
  listOrgsTree,
  setOrgManagers,
  updateOrgUnit
} from "../stores/org-store.mjs";
import {
  createScopedApiKey,
  deleteScopedApiKey,
  listScopedApiKeys,
  rotateScopedApiKey,
  toggleScopedApiKey
} from "../stores/scoped-key-store.mjs";
import { listApiKeyAuditLogs } from "../stores/api-key-audit.mjs";
import { getSiteConfig } from "../stores/site-store.mjs";
import { ROUTE_CATALOG } from "./route-catalog.mjs";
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
  const user = getUserFromRequest(rc.req, rc.userStore);
  const admin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const scopeKey = buildAuthEtagScope({ userId: user?.id || "", role: user?.userRole || "", isSuperAdmin: admin, extra: "orgs:tree" });
  sendJsonCached(rc.req, rc.res, { code: 200, units: listOrgsTree(rc.dataDir) }, {
    scopeKey,
    fallbackSendJson: rc.sendJson
  });
});

router.get("/api/admin/orgs", requireOrgActorMw, (rc) => {
  const { actor, dataDir, req, res, sendJson } = rc;
  const polMap = getOrgPolicyOverridesMap(dataDir);
  const units = listOrgsTree(dataDir, { includeManagers: true, includeCounts: true }).map((u) => decorateUnitForActor(u, actor, polMap));
  const scopeKey = buildAuthEtagScope({
    userId: actor.user?.id || "",
    isSuperAdmin: actor.isSuperAdmin,
    isOrgManager: actor.isOrgManager,
    apiKeyId: req?._qsApiKey?.id || "",
    extra: `aorgs:${[...actor.scope.manageableOrgIds].sort().join(",")}`
  });
  sendJsonCached(req, res, {
    code: 200,
    units,
    isSuperAdmin: actor.isSuperAdmin,
    directOrgIds: actor.scope.directOrgIds,
    manageableOrgIds: actor.scope.manageableOrgIds,
    strictDescendantOrgIds: actor.scope.strictDescendantOrgIds
  }, { scopeKey, fallbackSendJson: sendJson });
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
    const rawTree = body?.tree ?? body?.nodes ?? null;
    const out = rawTree !== null
      ? batchImportOrgTree(dataDir, rawTree, { baseParentId })
      : batchImportOrgPaths(dataDir, body?.paths ?? body?.lines ?? "", { baseParentId });
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
    rc.audit?.("org.batch_create", `新增 ${out.createdCount}`, `复用 ${out.reusedCount}${out.updatedCount ? ` · 更新代码 ${out.updatedCount}` : ""}`);
    sendJson(res, 200, { code: 200, createdCount: out.createdCount, reusedCount: out.reusedCount, updatedCount: out.updatedCount || 0, units: out.units.map((u) => decorateUnitForActor(u, actor)) });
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

router.put("/api/admin/orgs/:orgId/policy", requireOrgActorMw, rejectLayeredApiKeyMw, async (rc) => {
  const { actor, dataDir, req, res, readBody, sendJson, params: { orgId } } = rc;
  if (!actor.isSuperAdmin && !actor.manageableSet.has(orgId)) {
    return sendJson(res, 403, { code: 403, msg: "无权修改管辖范围之外的组织策略" });
  }
  const out = saveOrgPolicyOverride(dataDir, orgId, await readBody(req));
  if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error });
  const orgNode = listOrgsTree(dataDir).find((u) => u.id === orgId);
  const orgLabel = orgNode ? `${(orgNode.pathNames || []).join(" / ") || orgNode.name} (${orgId})` : orgId;
  rc.audit?.("org.feature_policy", orgLabel, fmtFeaturePolicyDetail(out.override));
  sendJson(res, 200, { code: 200, ...out });
});

const buildCatalogRoutesList = () => Object.entries(ROUTE_CATALOG).map(([key, meta]) => {
  const [method, ...rest] = key.split(" ");
  return { method, path: rest.join(" "), desc: meta?.[0] || "" };
});

router.get("/api/admin/scoped-keys/meta", requireOrgActorMw, rejectLayeredApiKeyMw, (rc) => {
  const isSuper = rc.actor.isSuperAdmin;
  const scopes = API_KEY_SCOPES.filter((s) => !s.userOnly && (isSuper || ORG_MANAGER_ALLOWED_SCOPES.has(s.id)));
  const presets = API_KEY_PRESETS.filter((p) => !p.userOnly && (isSuper || !p.superOnly));
  const tiers = isSuper
    ? [{ id: "dev", ...KEY_TIERS.dev }, { id: "org", ...KEY_TIERS.org }]
    : [{ id: "org", ...KEY_TIERS.org }];
  rc.sendJson(rc.res, 200, { code: 200, isSuperAdmin: isSuper, tiers, scopes, presets });
});

router.post("/api/admin/scoped-keys/preview", requireOrgActorMw, rejectLayeredApiKeyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const tier = rc.actor.isSuperAdmin && body?.tier === "dev" ? "dev" : "org";
  const preview = previewKeyMatchedRoutes({
    tier,
    scopes: Array.isArray(body?.scopes) ? body.scopes : [],
    allowedMethods: Array.isArray(body?.allowedMethods) ? body.allowedMethods : ["*"]
  }, rc.listMountedRoutes ? rc.listMountedRoutes() : buildCatalogRoutesList());
  rc.sendJson(rc.res, 200, { code: 200, ...preview });
});

router.get("/api/admin/scoped-keys", requireOrgActorMw, rejectLayeredApiKeyMw, (rc) =>
  rc.sendJson(rc.res, 200, { code: 200, keys: listScopedApiKeys(rc.dataDir, rc.actor) }));

router.post("/api/admin/scoped-keys", requireOrgActorMw, rejectLayeredApiKeyMw, async (rc) => {
  const out = createScopedApiKey(rc.dataDir, await rc.readBody(rc.req), rc.actor);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("scoped_key.create", out.key.name, `${out.key.tierLabel} · ${out.key.scopes.join(",")}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/scoped-keys/:kid/rotate", requireOrgActorMw, rejectLayeredApiKeyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = rotateScopedApiKey(rc.dataDir, rc.params.kid, { graceMinutes: body?.graceMinutes }, rc.actor);
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 400, { code: out.statusCode || 400, msg: out.error });
  rc.audit?.("scoped_key.rotate", out.key.name, `宽限期至 ${out.graceUntil || "立即失效"}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.put("/api/admin/scoped-keys/:kid", requireOrgActorMw, rejectLayeredApiKeyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = toggleScopedApiKey(rc.dataDir, rc.params.kid, Boolean(body?.enabled), rc.actor);
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 404, { code: out.statusCode || 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true, key: out.key });
});

router.delete("/api/admin/scoped-keys/:kid", requireOrgActorMw, rejectLayeredApiKeyMw, (rc) => {
  const keySnap = listScopedApiKeys(rc.dataDir, rc.actor).find((k) => k.id === rc.params.kid);
  const out = deleteScopedApiKey(rc.dataDir, rc.params.kid, rc.actor);
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 404, { code: out.statusCode || 404, msg: out.error });
  const target = keySnap?.name ? `${keySnap.name} (${keySnap.prefix || rc.params.kid})` : rc.params.kid;
  rc.audit?.("scoped_key.delete", target, keySnap?.tierLabel ? `层级：${keySnap.tierLabel}` : "");
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.get("/api/admin/api-key-logs", requireOrgActorMw, rejectLayeredApiKeyMw, (rc) => {
  const sp = rc.url.searchParams;
  const logs = listApiKeyAuditLogs(rc.dataDir, {
    keyId: sp.get("keyId") || "",
    tier: sp.get("tier") || "",
    onlyDenied: sp.get("onlyDenied") === "1",
    keyword: sp.get("q") || "",
    limit: Number(sp.get("limit") || 100),
    actor: rc.actor
  });
  rc.sendJson(rc.res, 200, { code: 200, logs });
});

/* ---------- L3 普通学员个人 API Key（PAT，严格 self-only，受站点开关管控） ---------- */
router.get("/api/user/api-keys", requireLoggedInUser, rejectLayeredApiKeyMw, (rc) => {
  const enabled = Boolean(getSiteConfig(rc.dataDir).allowUserApiKeys);
  const keys = listScopedApiKeys(rc.dataDir, { isSuperAdmin: false, isOrgManager: false, user: rc.user });
  const scopes = API_KEY_SCOPES.filter((s) => s.userOnly);
  rc.sendJson(rc.res, 200, { code: 200, enabled, keys, scopes });
});

router.post("/api/user/api-keys", requireLoggedInUser, rejectLayeredApiKeyMw, async (rc) => {
  if (!getSiteConfig(rc.dataDir).allowUserApiKeys) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "站点暂未开放普通学员个人 API Key 功能" });
  }
  const body = await rc.readBody(rc.req);
  const out = createScopedApiKey(rc.dataDir, { ...body, tier: "user" }, { isSuperAdmin: false, isOrgManager: false, user: rc.user });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.put("/api/user/api-keys/:kid", requireLoggedInUser, rejectLayeredApiKeyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = toggleScopedApiKey(rc.dataDir, rc.params.kid, Boolean(body?.enabled), { isSuperAdmin: false, isOrgManager: false, user: rc.user });
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 404, { code: out.statusCode || 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true, key: out.key });
});

router.delete("/api/user/api-keys/:kid", requireLoggedInUser, rejectLayeredApiKeyMw, (rc) => {
  const out = deleteScopedApiKey(rc.dataDir, rc.params.kid, { isSuperAdmin: false, isOrgManager: false, user: rc.user });
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 404, { code: out.statusCode || 404, msg: out.error });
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

router.put("/api/admin/orgs/:orgId/managers", requireOrgActorMw, rejectLayeredApiKeyMw, async (rc) => {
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
  const orgNode = listOrgsTree(dataDir).find((u) => u.id === orgId);
  const out = deleteOrgUnit(dataDir, orgId);
  if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error });
  const orgLabel = orgNode ? `${(orgNode.pathNames || []).join(" / ") || orgNode.name} (${orgId})` : orgId;
  rc.audit?.("org.delete", orgLabel, `级联移除 ${out.removedIds.length} 个组织节点`);
  sendJson(res, 200, { code: 200, ...out });
});

/** 挂载组织架构查询、四级节点维护与多管理员指派路由 */
export const handleOrgRoutes = (req, res, url, ctx) => router.handle(req, res, url, ctx);

export { getActorContext };

export { handleOrgRoutes as handle };
