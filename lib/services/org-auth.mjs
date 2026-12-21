import { getUserFromRequest, isAdminRequest } from "./auth.mjs";
import { getDb } from "../core/db.mjs";
import {
  buildOrgPathInfo,
  computeScopeFromDirectIds,
  getAncestorOrgIds,
  getDescendantOrgIds,
  getUserOrgScope,
  loadOrgGraph
} from "../stores/org-store.mjs";
import { listManagedSubjectIds } from "../stores/course-access-store.mjs";
import { resolveScopedApiKeyFromReq } from "../stores/scoped-key-store.mjs";

/** 解析当前请求的完整权限上下文（超管 / 组织管理员或受限API Key / 普通学员） */
export const getActorContext = (req, userStore, dataDir = "") => {
  const isSuperAdmin = isAdminRequest(req, userStore.getApiKey(), userStore);
  const user = getUserFromRequest(req, userStore);
  const verifiedKey = req?._qsApiKey || null;
  const scopedKey = (!isSuperAdmin && !user && dataDir)
    ? (verifiedKey?.tier === "org" ? verifiedKey : resolveScopedApiKeyFromReq(req, dataDir))
    : null;
  const isOrgScopedKey = Boolean(scopedKey && scopedKey.tier === "org");
  let scope = {
    orgId: "", orgPath: "", orgPathInfo: null,
    directOrgIds: [], directOrgs: [], manageableOrgIds: [], strictDescendantOrgIds: [], isOrgManager: false
  };
  if (user && dataDir) scope = getUserOrgScope(dataDir, user.id, user.orgId || "");
  else if (isOrgScopedKey && dataDir) {
    scope = { ...scope, ...computeScopeFromDirectIds(loadOrgGraph(getDb(dataDir)), scopedKey.scopeOrgIds) };
  }
  const isOrgManager = Boolean(!isSuperAdmin && scope.isOrgManager);
  const managedSubjectIds = (user?.id && dataDir) ? listManagedSubjectIds(dataDir, user.id) : [];
  const isSubjectManager = Boolean(!isSuperAdmin && managedSubjectIds.length > 0);
  return {
    isSuperAdmin,
    isOrgManager,
    isSubjectManager,
    managedSubjectIds,
    managedSubjectSet: new Set(managedSubjectIds),
    canManageBankContent: Boolean(isSuperAdmin || isSubjectManager),
    isScopedApiKey: Boolean(verifiedKey || scopedKey),
    scopedKey: verifiedKey || scopedKey,
    canAccessAdmin: Boolean(isSuperAdmin || scope.isOrgManager),
    user: user ? { ...user, ...scope, isSubjectManager, managedSubjectIds } : null,
    scope,
    manageableSet: new Set(scope.manageableOrgIds),
    strictDescSet: new Set(scope.strictDescendantOrgIds)
  };
};

export const canManageSubject = (actor, subjectId) => {
  if (actor?.isSuperAdmin) return true;
  const clean = String(subjectId || "").trim();
  return Boolean(clean && actor?.managedSubjectSet?.has(clean));
};

export const canManageBank = (actor, bank) => {
  if (actor?.isSuperAdmin) return true;
  return Boolean(bank?.subjectId && actor?.managedSubjectSet?.has(String(bank.subjectId)));
};

export const requireBankContentAdmin = (req, res, ctx) => {
  const actor = getActorContext(req, ctx.userStore, ctx.dataDir);
  if (actor.canManageBankContent) return actor;
  if (typeof ctx.requireAdmin === "function") {
    if (ctx.requireAdmin(req, res)) {
      return { ...actor, isSuperAdmin: true, canAccessAdmin: true, canManageBankContent: true };
    }
    return null;
  }
  if (actor.user) {
    ctx.sendJson(res, 403, { code: 403, msg: "仅超级管理员或对应学科管理员可执行该题库维护操作" });
    return null;
  }
  ctx.sendJson(res, 401, { code: 401, msg: "请先登录管理员或学科管理员账号" });
  return null;
};

export const requireOrgAdminOrSuper = (req, res, ctx) => {
  const actor = getActorContext(req, ctx.userStore, ctx.dataDir);
  if (actor.canAccessAdmin) return actor;
  if (typeof ctx.requireAdmin === "function") {
    if (ctx.requireAdmin(req, res)) {
      return { ...actor, isSuperAdmin: true, canAccessAdmin: true };
    }
    return null;
  }
  ctx.sendJson(res, 401, { code: 401, msg: "需要管理员或分级管理员登录" });
  return null;
};

export const isOrgInActorScope = (actor, orgId) => {
  if (actor?.isSuperAdmin) return true;
  const clean = String(orgId || "").trim();
  return Boolean(clean && actor?.manageableSet?.has(clean));
};

export const canManageTargetUser = (actor, targetUser, db = null) => {
  if (!targetUser) return false;
  if (actor?.isSuperAdmin) return true;
  if (!actor?.isOrgManager) return false;
  if ((targetUser.role || targetUser.userRole) === "admin") return false;
  if (actor.user?.id && targetUser.id && String(targetUser.id) === String(actor.user.id)) return false;
  const uidOrg = String(targetUser.orgId || targetUser.org_id || "").trim();
  if (!uidOrg || !actor.manageableSet.has(uidOrg)) return false;
  if (db && targetUser.id) {
    const managed = db.prepare("SELECT org_id FROM org_managers WHERE user_id = ?").all(String(targetUser.id));
    if (managed.some((r) => !actor.strictDescSet.has(String(r.org_id || "")))) return false;
  }
  return true;
};

/** 展开一批组织节点为其覆盖的全部下级及自身节点 ID 集合 */
export const expandOrgSubtreeSet = (dataDir, orgIds = []) => {
  const clean = (Array.isArray(orgIds) ? orgIds : []).map((x) => String(x || "").trim()).filter(Boolean);
  if (!clean.length) return new Set();
  const graph = loadOrgGraph(getDb(dataDir));
  const out = new Set();
  for (const id of clean) {
    for (const d of getDescendantOrgIds(graph, id, true)) out.add(d);
  }
  return out;
};

export const getExamEffectiveTargetOrgIds = (exam, db, graph = null) => {
  const direct = Array.isArray(exam?.targetOrgIds) ? exam.targetOrgIds.filter(Boolean) : [];
  const groups = Array.isArray(exam?.targetGroups) ? exam.targetGroups.filter(Boolean) : [];
  if (!groups.length || (!db && !graph)) return direct;
  if (graph?.byId) {
    const groupSet = new Set(groups);
    const byName = [];
    for (const u of graph.byId.values()) {
      if (groupSet.has(u.name)) byName.push(u.id);
    }
    return [...new Set([...direct, ...byName])];
  }
  const ph = groups.map(() => "?").join(",");
  const byName = db.prepare(`SELECT id FROM org_units WHERE name IN (${ph})`).all(...groups).map((r) => r.id);
  return [...new Set([...direct, ...byName])];
};

export const canManageExam = (actor, exam, db, graph = null) => {
  if (!exam) return false;
  if (actor?.isSuperAdmin) return true;
  if (!actor?.isOrgManager) return false;
  const groups = Array.isArray(exam?.targetGroups) ? exam.targetGroups.filter(Boolean) : [];
  if (groups.length) {
    if (!db && !graph) return false;
    for (const g of groups) {
      const matched = graph?.byId
        ? [...graph.byId.values()].filter((u) => u.name === g).map((u) => u.id)
        : db.prepare("SELECT id FROM org_units WHERE name = ?").all(g).map((r) => r.id);
      if (!matched.length || !matched.every((id) => actor.manageableSet.has(id))) return false;
    }
  }
  const targetIds = getExamEffectiveTargetOrgIds(exam, db, graph);
  if (!targetIds.length) return false;
  return targetIds.every((id) => actor.manageableSet.has(id));
};

export const isUserEligibleForExam = (exam, userId = "", userGroup = "", userOrgId = "", db = null, graph = null, precomputedAncestors = null) => {
  const targetOrgIds = Array.isArray(exam?.targetOrgIds) ? exam.targetOrgIds.filter(Boolean) : [];
  const targetGroups = Array.isArray(exam?.targetGroups) ? exam.targetGroups.filter(Boolean) : [];
  if (!targetOrgIds.length && !targetGroups.length) return { ok: true };

  let actualOrgId = String(userOrgId || "").trim();
  let actualGroup = String(userGroup || "").trim();
  if ((!actualOrgId || !actualGroup) && userId && db) {
    const row = db.prepare("SELECT org_id, group_name FROM users WHERE id = ?").get(String(userId));
    if (row) {
      if (!actualOrgId) actualOrgId = String(row.org_id || "").trim();
      if (!actualGroup) actualGroup = String(row.group_name || "").trim();
    }
  }
  if (targetOrgIds.length) {
    if (precomputedAncestors) {
      if (precomputedAncestors.some((id) => targetOrgIds.includes(id))) return { ok: true };
    } else if (actualOrgId && (graph || db)) {
      const g = graph || loadOrgGraph(db);
      const ancestors = getAncestorOrgIds(g, actualOrgId, true);
      if (ancestors.some((id) => targetOrgIds.includes(id))) return { ok: true };
    }
  } else if (targetGroups.length && actualGroup && targetGroups.includes(actualGroup)) {
    return { ok: true };
  }
  const labelList = Array.isArray(exam?.targetOrgLabels) && exam.targetOrgLabels.length
    ? exam.targetOrgLabels
    : targetGroups;
  return { error: `本场考试仅面向指定组织/班级开放${labelList.length ? `（${labelList.join(" / ")}）` : ""}` };
};

export const enrichExamTargetLabels = (exam, graph) => {
  const ids = Array.isArray(exam?.targetOrgIds) ? exam.targetOrgIds.filter(Boolean) : [];
  if (!ids.length) return [];
  return ids.map((id) => buildOrgPathInfo(graph, id)?.pathLabel || "").filter(Boolean);
};

export const guardScopedUser = (req, res, ctx, targetUserId) => {
  const actor = requireOrgAdminOrSuper(req, res, ctx);
  if (!actor) return null;
  if (actor.isSuperAdmin) return actor;
  const db = getDb(ctx.dataDir);
  const row = db.prepare("SELECT id, role, org_id FROM users WHERE id = ?").get(String(targetUserId || ""));
  if (!row) { ctx.sendJson(res, 404, { code: 404, msg: "账号不存在" }); return null; }
  if (!canManageTargetUser(actor, row, db)) {
    ctx.sendJson(res, 403, { code: 403, msg: "无权操作该组织范围之外或同级/上级管理员账号" });
    return null;
  }
  return actor;
};

export const guardScopedExam = (req, res, ctx, examId) => {
  const actor = requireOrgAdminOrSuper(req, res, ctx);
  if (!actor) return null;
  if (actor.isSuperAdmin) return actor;
  const exam = ctx.examStore.getExam(examId);
  if (!exam) { ctx.sendJson(res, 404, { code: 404, msg: "考试不存在" }); return null; }
  if (!canManageExam(actor, exam, getDb(ctx.dataDir))) {
    ctx.sendJson(res, 403, { code: 403, msg: "无权管理该组织范围之外的考试" });
    return null;
  }
  return actor;
};

export const validateScopedExamTargets = (actor, body, existingExam = null) => {
  if (actor.isSuperAdmin) return { ok: true };
  const targetOrgIds = body?.targetOrgIds !== undefined
    ? (Array.isArray(body.targetOrgIds) ? body.targetOrgIds.map((x) => String(x || "").trim()).filter(Boolean) : [])
    : (existingExam?.targetOrgIds || []);
  if (!targetOrgIds.length) {
    return { error: "分级管理员发布/编辑考试必须至少指定 1 个自己管辖的学院、专业、年级或班级" };
  }
  if (!targetOrgIds.every((id) => actor.manageableSet.has(id))) {
    return { error: "考试面向范围超出了当前管理员的管辖组织" };
  }
  return { ok: true };
};

export const validateScopedUserOrgInput = (actor, dataDir, body = {}) => {
  if (actor.isSuperAdmin) return { ok: true };
  const hasOrg = body.orgId !== undefined;
  const orgId = String(body.orgId || "").trim();
  if (hasOrg) {
    if (!orgId || !actor.manageableSet.has(orgId)) {
      return { error: "分级管理员只能将学员归属到自己管辖的组织/班级" };
    }
    return { ok: true };
  }
  if (body.groupName) {
    const rows = getDb(dataDir).prepare("SELECT id FROM org_units WHERE name = ? AND type = 'class'").all(String(body.groupName).trim());
    const inScope = rows.filter((r) => actor.manageableSet.has(r.id));
    if (inScope.length === 1) {
      body.orgId = inScope[0].id;
      return { ok: true };
    }
    if (inScope.length > 1) return { error: "管辖范围内存在多个同名班级，请直接选择具体组织节点" };
    return { error: "分级管理员只能操作自己管辖的班级" };
  }
  return { error: "分级管理员必须指定管辖范围内的组织/班级" };
};
