import { buildUserCookie, createUserToken, getUserFromRequest } from "./auth.mjs";
import { restoreDatabaseFromBase64, restoreDatabaseFromBuffer } from "./db-restore.mjs";
import { getExamSecurityMeta, saveExamSecurityMeta } from "./exam-security.mjs";
import { saveDataUrlImage } from "./fs-utils.mjs";
import { guardScopedExam, guardScopedUser, requireOrgAdminOrSuper, validateScopedUserOrgInput } from "./org-auth.mjs";
import { getSecurityPolicy } from "./security-policy.mjs";

const handleBatchAndProfileCrud = async (req, res, pathname, ctx) => {
  const { userStore, readBody, sendJson } = ctx;
  const method = req.method || "GET";
  const isHttps = req.headers["x-forwarded-proto"] === "https";

  if (method === "POST" && pathname === "/api/admin/users/batch") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const body = await readBody(req);
    const orgChk = validateScopedUserOrgInput(actor, ctx.dataDir, body);
    if (orgChk.error) return sendJson(res, 403, { code: 403, msg: orgChk.error }), true;
    const payload = actor.isSuperAdmin ? body : { ...body, role: "student" };
    const out = userStore.batchCreateUsers(payload);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("user.batch_create", `${out.createdCount}个`, `跳过 ${out.skippedCount} 个`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  if (method === "PUT" && pathname === "/api/user/profile") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const out = userStore.updateProfile(user.id, await readBody(req));
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    const sesCfg = getSecurityPolicy(ctx.dataDir).sessions;
    const ttlMs = (out.user.role === "admin" ? sesCfg.adminSessionHours : sesCfg.studentSessionHours) * 3600 * 1000;
    const tok = createUserToken(out.user, { sessionId: user.sessionId || "", ttlMs });
    return sendJson(res, 200, { code: 200, user: out.user }, { "Set-Cookie": buildUserCookie(tok, isHttps, ttlMs) }), true;
  }

  if (method === "POST" && pathname === "/api/user/avatar") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const body = await readBody(req);
    const saved = saveDataUrlImage(ctx.uploadsDir, body?.dataUrl);
    if (saved.error) return sendJson(res, 400, { code: 400, msg: saved.error }), true;
    const out = userStore.updateProfile(user.id, { avatar: saved.url });
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    const sesCfg = getSecurityPolicy(ctx.dataDir).sessions;
    const ttlMs = (out.user.role === "admin" ? sesCfg.adminSessionHours : sesCfg.studentSessionHours) * 3600 * 1000;
    const tok = createUserToken(out.user, { sessionId: user.sessionId || "", ttlMs });
    return sendJson(res, 200, { code: 200, url: saved.url, user: out.user }, { "Set-Cookie": buildUserCookie(tok, isHttps, ttlMs) }), true;
  }
  return false;
};

const handleUserCrud = async (req, res, pathname, ctx) => {
  if (await handleBatchAndProfileCrud(req, res, pathname, ctx)) return true;
  const { userStore, readBody, sendJson, requireAdmin } = ctx;
  const method = req.method || "GET";
  const isHttps = req.headers["x-forwarded-proto"] === "https";

  const adminProfMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/profile$/);
  if (adminProfMatch && method === "PUT") {
    const uid = decodeURIComponent(adminProfMatch[1]);
    const actor = guardScopedUser(req, res, ctx, uid);
    if (!actor) return true;
    const body = await readBody(req);
    if (!actor.isSuperAdmin && (body.orgId !== undefined || body.groupName !== undefined)) {
      const orgChk = validateScopedUserOrgInput(actor, ctx.dataDir, body);
      if (orgChk.error) return sendJson(res, 403, { code: 403, msg: orgChk.error }), true;
    }
    const out = userStore.adminUpdateUser(uid, body);
    if (out.error) {
      const status = out.error.includes("不存在") ? 404 : 400;
      return sendJson(res, status, { code: status, msg: out.error }), true;
    }
    const curActor = getUserFromRequest(req, userStore);
    let headers = {};
    if (curActor?.id === out.user.id) {
      const sesCfg = getSecurityPolicy(ctx.dataDir).sessions;
      const ttlMs = (out.user.role === "admin" ? sesCfg.adminSessionHours : sesCfg.studentSessionHours) * 3600 * 1000;
      headers = { "Set-Cookie": buildUserCookie(createUserToken(out.user, { sessionId: curActor.sessionId || "", ttlMs }), isHttps, ttlMs) };
    }
    return sendJson(res, 200, { code: 200, user: out.user }, headers), true;
  }

  const adminProgMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/progress$/);
  if (adminProgMatch && method === "DELETE") {
    const uid = decodeURIComponent(adminProgMatch[1]);
    if (!guardScopedUser(req, res, ctx, uid)) return true;
    const out = userStore.adminClearUserProgress(uid);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("user.progress_clear", uid);
    return sendJson(res, 200, { code: 200, ok: true }), true;
  }

  const adminStatusMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/status$/);
  if (adminStatusMatch && method === "PUT") {
    const uid = decodeURIComponent(adminStatusMatch[1]);
    if (!guardScopedUser(req, res, ctx, uid)) return true;
    const body = await readBody(req);
    const actor = getUserFromRequest(req, userStore);
    const out = userStore.adminSetDisabled(uid, Boolean(body?.disabled), actor?.id || "");
    if (out.error) {
      const status = out.error.includes("不存在") ? 404 : 400;
      return sendJson(res, status, { code: status, msg: out.error }), true;
    }
    ctx.audit?.("user.status", uid, out.disabled ? "冻结账号" : "解封账号");
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  return false;
};

const handleExamAndStatsCrud = async (req, res, url, ctx) => {
  const { examStore, userStore, uploadsDir, readBody, sendJson, requireAdmin } = ctx;
  const method = req.method || "GET";
  const pathname = url.pathname;

  const dupMatch = pathname.match(/^\/api\/exams\/([^/]+)\/duplicate$/);
  if (dupMatch && method === "POST") {
    const srcId = decodeURIComponent(dupMatch[1]);
    const actor = guardScopedExam(req, res, ctx, srcId);
    if (!actor) return true;
    const out = examStore.duplicateExam(srcId);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    const secMeta = saveExamSecurityMeta(ctx.dataDir, out.exam.id, getExamSecurityMeta(ctx.dataDir, srcId));
    const { accessCode, ...safeExam } = out.exam;
    return sendJson(res, 200, { code: 200, exam: { ...safeExam, ...secMeta, hasAccessCode: Boolean(accessCode), canManage: true } }), true;
  }

  const subItemMatch = pathname.match(/^\/api\/exams\/([^/]+)\/submissions\/([^/]+)$/);
  if (subItemMatch && method === "DELETE") {
    const eid = decodeURIComponent(subItemMatch[1]);
    if (!guardScopedExam(req, res, ctx, eid)) return true;
    const out = examStore.deleteSubmission(eid, decodeURIComponent(subItemMatch[2]));
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ok: true }), true;
  }

  const subClearMatch = pathname.match(/^\/api\/exams\/([^/]+)\/submissions$/);
  if (subClearMatch && method === "DELETE") {
    const eid = decodeURIComponent(subClearMatch[1]);
    if (!guardScopedExam(req, res, ctx, eid)) return true;
    const out = examStore.clearSubmissions(eid);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("exam.submissions_clear", eid, `删除 ${out.removed} 条`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  if (method === "DELETE" && pathname === "/api/admin/wrong-stats") {
    if (!requireAdmin(req, res)) return true;
    const bankId = url.searchParams.get("bankId") || "";
    const questionId = url.searchParams.get("questionId") || "";
    const out = userStore.deleteWrongStats({ bankId, questionId });
    ctx.audit?.("wrong_stats.clear", bankId || questionId || "ALL", `移除 ${out.removed} 条`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  if (method === "POST" && pathname === "/api/admin/db/restore") {
    if (!requireAdmin(req, res)) return true;
    const ctype = String(req.headers?.["content-type"] || "").toLowerCase();
    let out;
    if (ctype.includes("application/octet-stream") && ctx.readRawBody) {
      out = restoreDatabaseFromBuffer(ctx.dataDir, await ctx.readRawBody(req), uploadsDir);
    } else {
      const body = await readBody(req);
      out = restoreDatabaseFromBase64(ctx.dataDir, body?.base64, uploadsDir);
    }
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("db.restore", "question-bank.db", `恢复图片 ${out.restoredUploads || 0} 张`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  return false;
};

export const handleAdminCrudRoutes = async (req, res, url, ctx) => {
  if (await handleUserCrud(req, res, url.pathname, ctx)) return true;
  return handleExamAndStatsCrud(req, res, url, ctx);
};
