import { buildUserCookie, createUserToken, getUserFromRequest, isAdminRequest } from "../services/auth.mjs";
import { resolveEffectiveFeaturePolicy } from "../stores/feature-policy.mjs";
import { restoreDatabaseFromBase64, restoreDatabaseFromBuffer } from "../services/db-restore.mjs";
import { getExamSecurityMeta, saveExamSecurityMeta } from "../services/exam-security.mjs";
import { saveDataUrlImage } from "../core/fs-utils.mjs";
import { isHttpsRequest } from "../core/http-guard.mjs";
import { guardScopedExam, guardScopedUser, validateScopedUserOrgInput } from "../services/org-auth.mjs";
import { requireLoggedInUser, requireOrgActorMw, requireSuperAdminMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { buildAdminDashboardPayload } from "../services/admin-dashboard.mjs";
import { getSecurityPolicy } from "../services/security-policy.mjs";
import { fmtBankTarget, fmtExamTarget, fmtUserTarget } from "../services/audit-formatter.mjs";
import { resetAllUserAvatars } from "../stores/user-eggs.mjs";

const buildRefreshedUserHeaders = (req, dataDir, updatedUser, sessionId = "") => {
  const isHttps = isHttpsRequest(req);
  const sesCfg = getSecurityPolicy(dataDir).sessions;
  const ttlMs = (updatedUser.role === "admin" ? sesCfg.adminSessionHours : sesCfg.studentSessionHours) * 3600 * 1000;
  const tok = createUserToken(updatedUser, { sessionId, ttlMs });
  return { "Set-Cookie": buildUserCookie(tok, isHttps, ttlMs) };
};

const router = createRouter();
export const listRoutes = router.listRoutes;

router.post("/api/admin/users/batch", requireOrgActorMw, async (rc) => {
  const { actor } = rc;
  const body = await rc.readBody(rc.req);
  const orgChk = validateScopedUserOrgInput(actor, rc.dataDir, body);
  if (orgChk.error) return rc.sendJson(rc.res, 403, { code: 403, msg: orgChk.error });
  const out = rc.userStore.batchCreateUsers(actor.isSuperAdmin ? body : { ...body, role: "student" });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.batch_create", `${out.createdCount}个`, `跳过 ${out.skippedCount} 个`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/users/avatars/reset-all", requireSuperAdminMw, async (rc) => {
  const out = resetAllUserAvatars(rc.dataDir, rc.uploadsDir);
  rc.audit?.("user.avatars_reset_all", "全站用户", `重置 ${out.clearedUsers} 名用户头像为默认（清理 ${out.deletedFiles} 个头像文件）`);
  const curActor = getUserFromRequest(rc.req, rc.userStore);
  const freshUser = curActor?.id ? rc.userStore.getUserById(curActor.id) : null;
  const headers = freshUser ? buildRefreshedUserHeaders(rc.req, rc.dataDir, freshUser, curActor.sessionId || "") : {};
  const msg = out.clearedUsers > 0
    ? `已将 ${out.clearedUsers} 名用户头像恢复为默认（清理 ${out.deletedFiles} 个旧头像文件）`
    : "当前所有用户均已使用默认头像，无需清理";
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg }, headers);
});

router.put("/api/user/profile", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  if (body?.hideLeaderboard !== undefined && typeof body.hideLeaderboard !== "boolean") {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "排行榜匿名设置必须为布尔值" });
  }
  const isAdmin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  if (!isAdmin && body?.hideLeaderboard === true) {
    const policy = resolveEffectiveFeaturePolicy(rc.dataDir, { orgId: rc.user.orgId, isAdmin: false });
    if (!policy.allowUserHideLeaderboard) {
      return rc.sendJson(rc.res, 403, { code: 403, msg: "管理员已要求当前组织在排行榜实名展示" });
    }
  }
  const out = rc.userStore.updateProfile(rc.user.id, body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, user: out.user }, buildRefreshedUserHeaders(rc.req, rc.dataDir, out.user, rc.user.sessionId || ""));
});

router.post("/api/user/avatar", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const saved = saveDataUrlImage(rc.uploadsDir, body?.dataUrl);
  if (saved.error) return rc.sendJson(rc.res, 400, { code: 400, msg: saved.error });
  const out = rc.userStore.updateProfile(rc.user.id, { avatar: saved.url });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, url: saved.url, user: out.user }, buildRefreshedUserHeaders(rc.req, rc.dataDir, out.user, rc.user.sessionId || ""));
});

router.put("/api/admin/users/:uid/profile", async (rc) => {
  const { uid } = rc.params;
  const actor = guardScopedUser(rc.req, rc.res, rc, uid);
  if (!actor) return;
  const body = await rc.readBody(rc.req);
  if (!actor.isSuperAdmin && (body.orgId !== undefined || body.groupName !== undefined)) {
    const orgChk = validateScopedUserOrgInput(actor, rc.dataDir, body);
    if (orgChk.error) return rc.sendJson(rc.res, 403, { code: 403, msg: orgChk.error });
  }
  const out = rc.userStore.adminUpdateUser(uid, body);
  if (out.error) {
    const status = out.error.includes("不存在") ? 404 : 400;
    return rc.sendJson(rc.res, status, { code: status, msg: out.error });
  }
  const curActor = getUserFromRequest(rc.req, rc.userStore);
  const headers = curActor?.id === out.user.id
    ? buildRefreshedUserHeaders(rc.req, rc.dataDir, out.user, curActor.sessionId || "")
    : {};
  rc.sendJson(rc.res, 200, { code: 200, user: out.user }, headers);
});

router.delete("/api/admin/users/:uid/progress", async (rc) => {
  const { uid } = rc.params;
  if (!guardScopedUser(rc.req, rc.res, rc, uid)) return;
  const snap = rc.userStore.getUserById(uid);
  const out = rc.userStore.adminClearUserProgress(uid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("user.progress_clear", fmtUserTarget(snap, uid), "清空全部题库刷题进度与每日打卡统计");
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.put("/api/admin/users/:uid/status", async (rc) => {
  const { uid } = rc.params;
  if (!guardScopedUser(rc.req, rc.res, rc, uid)) return;
  const snap = rc.userStore.getUserById(uid);
  const body = await rc.readBody(rc.req);
  const actor = getUserFromRequest(rc.req, rc.userStore);
  const out = rc.userStore.adminSetDisabled(uid, Boolean(body?.disabled), actor?.id || "");
  if (out.error) {
    const status = out.error.includes("不存在") ? 404 : 400;
    return rc.sendJson(rc.res, status, { code: status, msg: out.error });
  }
  rc.audit?.("user.status", fmtUserTarget(snap, uid), out.disabled ? "冻结账号（已吊销在线会话）" : "解封账号恢复登录");
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/exams/:eid/duplicate", async (rc) => {
  const { eid } = rc.params;
  if (!guardScopedExam(rc.req, rc.res, rc, eid)) return;
  const out = rc.examStore.duplicateExam(eid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  const secMeta = saveExamSecurityMeta(rc.dataDir, out.exam.id, getExamSecurityMeta(rc.dataDir, eid));
  const { accessCode, ...safeExam } = out.exam;
  rc.sendJson(rc.res, 200, { code: 200, exam: { ...safeExam, ...secMeta, hasAccessCode: Boolean(accessCode), canManage: true } });
});

router.delete("/api/exams/:eid/submissions/:sid", async (rc) => {
  const { eid, sid } = rc.params;
  if (!guardScopedExam(rc.req, rc.res, rc, eid)) return;
  const out = rc.examStore.deleteSubmission(eid, sid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.delete("/api/exams/:eid/submissions", async (rc) => {
  const { eid } = rc.params;
  if (!guardScopedExam(rc.req, rc.res, rc, eid)) return;
  const exam = rc.examStore.getExam(eid);
  const out = rc.examStore.clearSubmissions(eid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("exam.submissions_clear", fmtExamTarget(exam, eid), `清空交卷记录 ${out.removed} 份`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/admin/wrong-stats", requireSuperAdminMw, async (rc) => {
  const bankId = rc.url.searchParams.get("bankId") || "";
  const questionId = rc.url.searchParams.get("questionId") || "";
  const bank = bankId ? rc.store.getBank(bankId) : null;
  const out = rc.userStore.deleteWrongStats({ bankId, questionId });
  const target = bank ? fmtBankTarget(bank, bankId) : (questionId || "ALL");
  rc.audit?.("wrong_stats.clear", target, `移除高频错题统计 ${out.removed} 条`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/db/restore", requireSuperAdminMw, async (rc) => {
  const ctype = String(rc.req.headers?.["content-type"] || "").toLowerCase();
  const out = ctype.includes("application/octet-stream") && rc.readRawBody
    ? restoreDatabaseFromBuffer(rc.dataDir, await rc.readRawBody(rc.req), rc.uploadsDir)
    : restoreDatabaseFromBase64(rc.dataDir, (await rc.readBody(rc.req))?.base64, rc.uploadsDir);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("db.restore", "question-bank.db", `恢复图片 ${out.restoredUploads || 0} 张`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/dashboard", requireSuperAdminMw, (rc) => {
  rc.sendJson(rc.res, 200, buildAdminDashboardPayload({ dataDir: rc.dataDir, repoDir: rc.repoDir, store: rc.store }));
});

export const handleAdminCrudRoutes = (req, res, url, ctx) => router.handle(req, res, url, ctx);

export { handleAdminCrudRoutes as handle };
