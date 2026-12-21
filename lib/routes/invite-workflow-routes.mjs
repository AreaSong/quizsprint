/**
 * 身份学号绑定、万能邀请码老号兑换与双向组织权限审批路由。
 */
import { getDb } from "../core/db.mjs";
import { createRouter } from "../core/router.mjs";
import { requireLoggedInUser, requireOrgActorMw, requireSuperAdminMw } from "../core/route-guards.mjs";
import { canManageTargetUser } from "../services/org-auth.mjs";
import {
  batchAssignUsersSubjects,
  getMyCoursesSummary,
  joinUserSubject,
  leaveUserOrg,
  leaveUserSubject,
  listOrgDirectSubjectIds,
  listSubjectManagers,
  listSubjectsAdminCatalog,
  setOrgSubjectIds,
  setSubjectManagers
} from "../stores/course-access-store.mjs";
import {
  listAdminPermissionRequests,
  listMyPermissionItems,
  redeemInviteCodeForUser,
  respondDirectOrgInvite,
  reviewCodeApplyRequest,
  sendDirectOrgManagerInvite,
  updateUserStudentNo
} from "../stores/invite-workflow-store.mjs";

const router = createRouter();
export const listRoutes = router.listRoutes;

// ---------------- 个人学号绑定与万能邀请码兑换 ----------------
router.post("/api/user/student-no", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = updateUserStudentNo(rc.dataDir, rc.user.id, body?.studentNo, { isAdmin: rc.user.userRole === "admin" });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/user/invites/redeem", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = redeemInviteCodeForUser(rc.dataDir, rc.user, { code: body?.code, note: body?.note });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/user/permission-requests", requireLoggedInUser, (rc) => {
  const items = listMyPermissionItems(rc.dataDir, rc.user.id);
  rc.sendJson(rc.res, 200, { code: 200, ...items });
});

router.post("/api/user/permission-requests/:id/respond", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = respondDirectOrgInvite(rc.dataDir, rc.user, rc.params.id, {
    accept: Boolean(body?.accept),
    note: body?.note || ""
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// ---------------- 个人班级与课程接入/退出（绝不删刷题历史） ----------------
router.get("/api/user/courses", requireLoggedInUser, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, ...getMyCoursesSummary(rc.dataDir, rc.user) });
});

router.post("/api/user/courses", requireLoggedInUser, async (rc) => {
  const body = await rc.readJsonBody(rc.req);
  const out = joinUserSubject(rc.dataDir, {
    user: rc.user,
    isSuperAdmin: rc.isAdmin,
    subjectId: body?.subjectId || "",
    code: body?.code || ""
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/user/courses/:subjectId", requireLoggedInUser, (rc) => {
  const out = leaveUserSubject(rc.dataDir, rc.user.id, rc.params.subjectId);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/user/org/leave", requireLoggedInUser, (rc) => {
  const out = leaveUserOrg(rc.dataDir, rc.user.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

// ---------------- 管理员：组织课程包绑定 ----------------
router.get("/api/admin/orgs/:orgId/subjects", requireOrgActorMw, (rc) => {
  const orgId = String(rc.params.orgId || "");
  if (!rc.actor.isSuperAdmin && !rc.actor.manageableSet?.has(orgId)) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "无权查看该组织节点的课程绑定" });
  }
  rc.sendJson(rc.res, 200, {
    code: 200,
    orgId,
    subjectIds: listOrgDirectSubjectIds(rc.dataDir, orgId),
    allSubjects: rc.store.listSubjects()
  });
});

router.put("/api/admin/orgs/:orgId/subjects", requireOrgActorMw, async (rc) => {
  const orgId = String(rc.params.orgId || "");
  if (!rc.actor.isSuperAdmin && !rc.actor.manageableSet?.has(orgId)) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "无权配置该组织节点的课程包" });
  }
  const body = await rc.readBody(rc.req);
  const out = setOrgSubjectIds(rc.dataDir, orgId, body?.subjectIds);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("org.subjects_update", orgId, `更新组织课程包（共 ${out.subjectIds.length} 门课）`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// ---------------- 管理员：定向管理邀请与审批队列（静态路由位于 :id 之前） ----------------
router.get("/api/admin/permission-requests", requireOrgActorMw, (rc) => {
  const requests = listAdminPermissionRequests(rc.dataDir, rc.actor);
  rc.sendJson(rc.res, 200, { code: 200, requests });
});

router.post("/api/admin/permission-requests/direct-invite", requireOrgActorMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = sendDirectOrgManagerInvite(rc.dataDir, rc.actor, {
    orgId: body?.orgId,
    targetUserId: body?.targetUserId,
    note: body?.note || ""
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  const reqObj = out.request;
  rc.audit?.("org.manager_invite", reqObj?.orgPath || body?.orgId || "", `向 ${reqObj?.target?.username || body?.targetUserId} 发送组织管理权限邀请`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/permission-requests/:id/review", requireOrgActorMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const approve = Boolean(body?.approve);
  const out = reviewCodeApplyRequest(rc.dataDir, rc.actor, rc.params.id, {
    approve,
    reviewNote: body?.reviewNote || ""
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  const roleLabel = out.grantRole === "org_manager" ? "组织管理权限" : "加入班级";
  rc.audit?.("org.request_review", out.orgPath || rc.params.id, `${approve ? "批准" : "驳回"} ${out.targetUserId} 申请${roleLabel}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// ---------------- 管理员：学科目录、学科管理员与用户批量分配课程 ----------------
router.get("/api/admin/subjects/catalog", requireOrgActorMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, subjects: listSubjectsAdminCatalog(rc.dataDir, rc.store) });
});

router.post("/api/admin/users/batch-subjects", requireOrgActorMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const userIds = Array.isArray(body?.userIds) ? body.userIds.map((x) => String(x || "").trim()).filter(Boolean) : [];
  if (!userIds.length) return rc.sendJson(rc.res, 400, { code: 400, msg: "请至少选择 1 位目标用户" });
  if (!rc.actor.isSuperAdmin) {
    const db = getDb(rc.dataDir);
    const ph = userIds.map(() => "?").join(",");
    const rows = db.prepare(`SELECT id, role, org_id FROM users WHERE id IN (${ph})`).all(...userIds);
    if (rows.length !== userIds.length || rows.some((r) => !canManageTargetUser(rc.actor, r, db))) {
      return rc.sendJson(rc.res, 403, { code: 403, msg: "存在超出当前组织管辖范围的用户，无法批量分配课程" });
    }
  }
  const out = batchAssignUsersSubjects(rc.dataDir, {
    userIds,
    subjectIds: body?.subjectIds,
    subjectCodes: body?.subjectCodes,
    mode: body?.mode
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.(
    "user.batch_subjects",
    `${out.userCount}人`,
    `${out.mode === "remove" ? "移除" : "分配"} ${out.subjectIds.length} 门课程（影响 ${out.affected} 条绑定）`
  );
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/subjects/:subjectId/managers", requireSuperAdminMw, (rc) => {
  const sub = rc.store.getSubject(rc.params.subjectId);
  if (!sub) return rc.sendJson(rc.res, 404, { code: 404, msg: "科目不存在" });
  rc.sendJson(rc.res, 200, { code: 200, subject: sub, managers: listSubjectManagers(rc.dataDir, sub.id) });
});

router.put("/api/admin/subjects/:subjectId/managers", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const sub = rc.store.getSubject(rc.params.subjectId);
  if (!sub) return rc.sendJson(rc.res, 404, { code: 404, msg: "科目不存在" });
  const out = setSubjectManagers(rc.dataDir, sub.id, body?.userIds);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("subject.managers", `${sub.name}${sub.code ? ` (${sub.code})` : ""}`, `设置学科管理员共 ${out.managers.length} 人`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

export const handle = router.handle;
