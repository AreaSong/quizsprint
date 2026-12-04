import { getUserFromRequest, isAdminRequest } from "./auth.mjs";
import { getDb } from "./db.mjs";
import { getClientIp } from "./http-guard.mjs";
import { getSecurityPolicy } from "./security-policy.mjs";
import {
  attachSubmissionsSecurityInfo,
  checkExamAccessSecurity,
  getExamSecurityMeta,
  recordExamSubmissionClient,
  saveExamSecurityMeta,
  validateAllowedIps
} from "./exam-security.mjs";
import {
  canManageExam,
  getActorContext,
  guardScopedExam,
  isUserEligibleForExam,
  requireOrgAdminOrSuper,
  validateScopedExamTargets
} from "./org-auth.mjs";
import { appendContentUpdate } from "./site-store.mjs";

/** 挂载在线考试列表、发布、考场拉题、交卷与分级阅卷路由 */
export const handleExamRoutes = async (req, res, url, ctx, { requireLoggedIn }) => {
  const { store, userStore, examStore, readBody, sendJson } = ctx;
  const method = req.method || "GET";
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/api/exams") {
    if (ctx.requireGuestAllowed && !ctx.requireGuestAllowed(req, res)) return true;
    const actor = getActorContext(req, userStore, ctx.dataDir || "");
    const db = ctx.dataDir ? getDb(ctx.dataDir) : null;
    const counts = examStore.countSubmissionsMap();
    const list = examStore.listExams()
      .filter((ex) => actor.isSuperAdmin
        || canManageExam(actor, ex, db)
        || isUserEligibleForExam(ex, actor.user?.id || "", actor.user?.groupName || "", actor.user?.orgId || "", db).ok)
      .map(({ questionsSnapshot, accessCode, questionIds, questionScores, ...meta }) => {
        const secMeta = getExamSecurityMeta(ctx.dataDir, meta.id);
        const canManage = canManageExam(actor, meta, db);
        return {
          ...meta,
          canManage,
          enableWatermark: Boolean(secMeta.enableWatermark),
          ...(canManage ? { accessCode, questionIds, questionScores, allowedIps: secMeta.allowedIps, allowedDevices: secMeta.allowedDevices } : {}),
          hasAccessCode: Boolean(accessCode),
          questionCount: questionsSnapshot?.length || 0,
          submissionCount: counts[meta.id] || 0
        };
      });
    return sendJson(res, 200, { code: 200, exams: list }), true;
  }

  if (method === "POST" && pathname === "/api/exams") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const body = await readBody(req);
    const scopeChk = validateScopedExamTargets(actor, body);
    if (scopeChk.error) return sendJson(res, 403, { code: 403, msg: scopeChk.error }), true;
    if (body?.allowedIps !== undefined) {
      const chk = validateAllowedIps(body.allowedIps);
      if (chk.error) return sendJson(res, 400, { code: 400, msg: chk.error }), true;
    }
    const bank = store.getBank(body.bankId);
    if (!bank) return sendJson(res, 404, { code: 404, msg: "题库不存在" }), true;
    const bankPwd = String(body.bankPassword || req.headers["x-bank-password"] || "");
    if (!actor.isSuperAdmin && bank.password && bankPwd !== bank.password) {
      return sendJson(res, 403, { code: 403, locked: true, msg: "该题库已加密，请先输入访问密码后再组卷" }), true;
    }
    const pool = store.loadBankQuestions(bank.id);
    if (!pool.length) return sendJson(res, 400, { code: 400, msg: "题库为空，无法组卷" }), true;
    const examPayload = actor.isSuperAdmin
      ? { ...body, bankName: bank.name, createdBy: actor.user?.id || "" }
      : { ...body, targetGroups: [], bankName: bank.name, createdBy: actor.user?.id || "" };
    const out = examStore.createExam(examPayload, pool);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    const secMeta = saveExamSecurityMeta(ctx.dataDir, out.exam.id, body);
    appendContentUpdate(ctx.dataDir, { category: "考试", title: `发布新考试「${out.exam.title}」`, detail: `来源题库：${bank.name}` });
    const { accessCode, ...safeExam } = out.exam;
    return sendJson(res, 200, { code: 200, exam: { ...safeExam, ...secMeta, hasAccessCode: Boolean(accessCode), canManage: true } }), true;
  }

  const examMatch = pathname.match(/^\/api\/exams\/([^/]+)$/);
  if (examMatch) {
    const examId = decodeURIComponent(examMatch[1]);
    if (method === "GET") {
      if (!requireLoggedIn()) return true;
      const exam = examStore.getExam(examId);
      if (!exam) return sendJson(res, 404, { code: 404, msg: "考试不存在" }), true;
      const code = url.searchParams.get("code") || "";
      const actor = getActorContext(req, userStore, ctx.dataDir || "");
      const canMgr = canManageExam(actor, exam, ctx.dataDir ? getDb(ctx.dataDir) : null);
      if (exam.accessCode && code !== exam.accessCode && !canMgr) {
        return sendJson(res, 403, { code: 403, needCode: true, title: exam.title, msg: "需要考试密码" }), true;
      }
      const netGuard = checkExamAccessSecurity(ctx.dataDir, exam.id, req, { isAdmin: canMgr });
      if (!netGuard.allowed) return sendJson(res, 403, { code: 403, msg: netGuard.error }), true;
      if (!canMgr) {
        const user = actor.user;
        const elig = examStore.checkExamEligibility(exam, user?.id || "", "", user?.groupName || "", user?.orgId || "");
        if (elig.error) return sendJson(res, 403, { code: 403, msg: elig.error }), true;
      }
      const { accessCode, questionsSnapshot, ...safeExam } = exam;
      const safeQuestions = examStore.sanitizeQuestionsForExam(questionsSnapshot || []);
      const secMeta = getExamSecurityMeta(ctx.dataDir, exam.id);
      const wmMeta = secMeta.enableWatermark ? {
        clientIp: getClientIp(req),
        customText: getSecurityPolicy(ctx.dataDir).watermark?.customText || ""
      } : null;
      return sendJson(res, 200, {
        code: 200,
        exam: {
          ...safeExam,
          canManage: canMgr,
          enableWatermark: Boolean(secMeta.enableWatermark),
          ...(wmMeta ? { watermarkMeta: wmMeta } : {}),
          ...(canMgr ? { allowedIps: secMeta.allowedIps, allowedDevices: secMeta.allowedDevices } : {}),
          hasAccessCode: Boolean(accessCode),
          questionsSnapshot: safeQuestions
        }
      }), true;
    }
    if (method === "PUT") {
      const actor = guardScopedExam(req, res, ctx, examId);
      if (!actor) return true;
      const body = await readBody(req);
      const existing = examStore.getExam(examId);
      const scopeChk = validateScopedExamTargets(actor, body, existing);
      if (scopeChk.error) return sendJson(res, 403, { code: 403, msg: scopeChk.error }), true;
      if (body?.allowedIps !== undefined) {
        const chk = validateAllowedIps(body.allowedIps);
        if (chk.error) return sendJson(res, 400, { code: 400, msg: chk.error }), true;
      }
      const out = examStore.updateExam(examId, actor.isSuperAdmin ? body : { ...body, targetGroups: [] });
      if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error }), true;
      const secMeta = saveExamSecurityMeta(ctx.dataDir, out.exam.id, body);
      return sendJson(res, 200, { code: 200, exam: { ...out.exam, ...secMeta, hasAccessCode: Boolean(out.exam.accessCode), canManage: true } }), true;
    }
    if (method === "DELETE") {
      if (!guardScopedExam(req, res, ctx, examId)) return true;
      const out = examStore.deleteExam(examId);
      if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
      ctx.audit?.("exam.delete", examId);
      return sendJson(res, 200, { code: 200, ok: true }), true;
    }
  }

  const examSubMatch = pathname.match(/^\/api\/exams\/([^/]+)\/(submit|submissions)$/);
  if (examSubMatch) {
    const examId = decodeURIComponent(examSubMatch[1]);
    if (examSubMatch[2] === "submit" && method === "POST") {
      if (!requireLoggedIn()) return true;
      const exam = examStore.getExam(examId);
      if (!exam) return sendJson(res, 404, { code: 404, msg: "考试不存在" }), true;
      const body = await readBody(req);
      const actor = getActorContext(req, userStore, ctx.dataDir || "");
      const canMgr = canManageExam(actor, exam, ctx.dataDir ? getDb(ctx.dataDir) : null);
      if (exam.accessCode && String(body.code || "").trim() !== exam.accessCode && !canMgr) {
        return sendJson(res, 403, { code: 403, msg: "考试密码校验失败，无法交卷" }), true;
      }
      const user = actor.user;
      const netGuard = checkExamAccessSecurity(ctx.dataDir, exam.id, req, { isAdmin: canMgr });
      if (!netGuard.allowed) return sendJson(res, 403, { code: 403, msg: netGuard.error }), true;
      const out = examStore.submitExam(examId, { ...body, userId: user?.id || "", userGroup: user?.groupName || "", userOrgId: user?.orgId || "", isAdmin: canMgr, requireSession: true });
      if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
      recordExamSubmissionClient(ctx.dataDir, {
        submissionId: out.submission.id, examId: exam.id, sessionId: body.sessionId || out.resolvedSessionId || "",
        userId: user?.id || "", studentName: out.submission.studentName, req
      });
      return sendJson(res, 200, { code: 200, submission: out.submission }), true;
    }
    if (examSubMatch[2] === "submissions" && method === "GET") {
      if (!guardScopedExam(req, res, ctx, examId)) return true;
      const subs = attachSubmissionsSecurityInfo(ctx.dataDir, examId, examStore.getSubmissions(examId));
      return sendJson(res, 200, { code: 200, submissions: subs }), true;
    }
  }

  const gradeMatch = pathname.match(/^\/api\/exams\/([^/]+)\/submissions\/([^/]+)\/grade$/);
  if (gradeMatch && method === "POST") {
    const eid = decodeURIComponent(gradeMatch[1]);
    if (!guardScopedExam(req, res, ctx, eid)) return true;
    const body = await readBody(req);
    const out = examStore.gradeSubmission(eid, decodeURIComponent(gradeMatch[2]), body.itemScores || {}, body.itemComments || {});
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("exam.grade", eid, `核分 ${decodeURIComponent(gradeMatch[2])}`);
    return sendJson(res, 200, { code: 200, submission: out.submission }), true;
  }

  return false;
};
