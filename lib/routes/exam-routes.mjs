import { extendExamSession, grantExamRetake } from "../services/exam-accommodations.mjs";
import { fmtExamTarget } from "../services/audit-formatter.mjs";
import { buildVisibleExamsList } from "../stores/exam-list.mjs";
import { createUserMessage } from "../stores/message-store.mjs";
import { getDb } from "../core/db.mjs";
import { safeEqualStr } from "../services/auth.mjs";
import {
  attachSubmissionsSecurityInfo,
  checkExamAccessSecurity,
  checkExamActiveDeviceLock,
  createAdminWatermarkTrace,
  findUserActiveExamSession,
  getExamSecurityMeta,
  lookupWatermarkTrace,
  recordExamSubmissionClient,
  saveExamSecurityMeta,
  validateAllowedIps,
  verifyExamSessionLease
} from "../services/exam-security.mjs";
import { getClientIp, verifyProtectedSecret } from "../core/http-guard.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import {
  canManageExam,
  getActorContext,
  guardScopedExam,
  guardScopedUser,
  requireOrgAdminOrSuper,
  validateScopedExamTargets
} from "../services/org-auth.mjs";
import { requireGuestMw, requireLoggedInMw, requireOrgActorMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { findMatchingIpRule, getSecurityPolicy } from "../services/security-policy.mjs";
import { appendContentUpdate } from "../stores/site-store.mjs";

const router = createRouter();
export const listRoutes = router.listRoutes;

router.get("/api/exams", requireGuestMw, (rc) => {
  const { req, res, userStore, examStore, dataDir = "", sendJson } = rc;
  const actor = getActorContext(req, userStore, dataDir);
  const { exams: list, adminIpOk } = buildVisibleExamsList({ req, examStore, dataDir, actor });
  const scopeKey = buildAuthEtagScope({
    userId: actor.user?.id || "",
    role: actor.user?.userRole || "",
    isSuperAdmin: actor.isSuperAdmin,
    isOrgManager: actor.isOrgManager,
    extra: `exams:${adminIpOk ? 1 : 0}:${(actor.scope.manageableOrgIds || []).join(",")}`
  });
  sendJsonCached(req, res, { code: 200, exams: list }, { scopeKey, fallbackSendJson: sendJson });
});

router.post("/api/exams", async (rc) => {
  const { req, res, store, examStore, readBody, sendJson, dataDir } = rc;
  const actor = requireOrgAdminOrSuper(req, res, rc);
  if (!actor) return;
  const body = await readBody(req);
  const scopeChk = validateScopedExamTargets(actor, body);
  if (scopeChk.error) return sendJson(res, 403, { code: 403, msg: scopeChk.error });
  if (body?.allowedIps !== undefined) {
    const chk = validateAllowedIps(body.allowedIps);
    if (chk.error) return sendJson(res, 400, { code: 400, msg: chk.error });
  }
  const bank = store.getBank(body.bankId);
  if (!bank) return sendJson(res, 404, { code: 404, msg: "题库不存在" });
  const bankPwd = String(body.bankPassword || req.headers["x-bank-password"] || "");
  if (!actor.isSuperAdmin && bank.password) {
    const check = verifyProtectedSecret(req, "bank_pwd", bank.id, bankPwd, bank.password);
    if (!check.ok) {
      if (check.limited) return sendJson(res, 429, { code: 429, msg: "题库密码错误次数过多，请 5 分钟后再试" });
      return sendJson(res, 403, { code: 403, locked: true, msg: "该题库已加密，请先输入访问密码后再组卷" });
    }
  }
  const pool = store.loadBankQuestions(bank.id);
  if (!pool.length) return sendJson(res, 400, { code: 400, msg: "题库为空，无法组卷" });
  const examPayload = actor.isSuperAdmin
    ? { ...body, bankName: bank.name, createdBy: actor.user?.id || "" }
    : { ...body, targetGroups: [], bankName: bank.name, createdBy: actor.user?.id || "" };
  const out = examStore.createExam(examPayload, pool);
  if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
  const secMeta = saveExamSecurityMeta(dataDir, out.exam.id, body);
  appendContentUpdate(dataDir, { category: "考试", title: `发布新考试「${out.exam.title}」`, detail: `来源题库：${bank.name}` });
  const { accessCode, ...safeExam } = out.exam;
  sendJson(res, 200, { code: 200, exam: { ...safeExam, ...secMeta, hasAccessCode: Boolean(accessCode), canManage: true } });
});

router.post("/api/admin/watermark-traces/issue", requireOrgActorMw, async (rc) => {
  const { req, res, readBody, sendJson, actor, dataDir = "" } = rc;
  const body = await readBody(req).catch(() => ({}));
  const issued = createAdminWatermarkTrace(dataDir, {
    req,
    user: actor.user,
    route: String(body?.route || ""),
    pageLabel: String(body?.pageLabel || ""),
    isSuperAdmin: actor.isSuperAdmin
  });
  sendJson(res, 200, { code: 200, ...issued });
});

router.get("/api/admin/watermark-traces/:traceId", requireOrgActorMw, (rc) => {
  const { actor, examStore, dataDir = "", res, sendJson, params: { traceId } } = rc;
  const trace = lookupWatermarkTrace(dataDir, traceId);
  if (!trace) return sendJson(res, 404, { code: 404, msg: "未找到该溯源编号对应的取证档案" });
  const isAdminTrace = String(trace.examId || "").startsWith("admin:");
  if (isAdminTrace) {
    if (!actor.isSuperAdmin) return sendJson(res, 403, { code: 403, msg: "管理后台溯源档案仅限超级管理员查看" });
  } else if (!actor.isSuperAdmin) {
    const exam = trace.examId ? examStore.getExam(trace.examId) : null;
    const ok = exam && canManageExam(actor, exam, dataDir ? getDb(dataDir) : null);
    if (!ok) return sendJson(res, 403, { code: 403, msg: "该溯源记录不在您管辖的考试范围内" });
  }
  const includePii = !rc.req?._qsApiKey || Boolean(rc.req._qsApiKey.scopes?.includes("users:pii"));
  const safeTrace = includePii
    ? trace
    : (() => { const { ip, ipLocation, deviceId, deviceSummary, ...rest } = trace; return rest; })();
  sendJson(res, 200, { code: 200, trace: safeTrace });
});

router.get("/api/exams/active-session", requireLoggedInMw, (rc) => {
  const { req, res, userStore, examStore, sendJson, dataDir = "" } = rc;
  const actor = getActorContext(req, userStore, dataDir);
  const activeSession = findUserActiveExamSession(dataDir, examStore, actor.user, req, {
    isAdmin: actor.isSuperAdmin,
    canManageFn: (ex, db) => canManageExam(actor, ex, db)
  });
  sendJson(res, 200, { code: 200, activeSession });
});

router.get("/api/exams/:examId", requireLoggedInMw, (rc) => {
  const { req, res, url, userStore, examStore, sendJson, dataDir = "", params: { examId } } = rc;
  const exam = examStore.getExam(examId);
  if (!exam) return sendJson(res, 404, { code: 404, msg: "考试不存在" });
  const code = String(req.headers?.["x-exam-code"] || url.searchParams.get("code") || "").trim();
  const actor = getActorContext(req, userStore, dataDir);
  const policy = dataDir ? getSecurityPolicy(dataDir) : null;
  const reqIp = getClientIp(req);
  const adminIpOk = !policy?.access?.adminIpWhitelistOnly
    || Boolean(findMatchingIpRule(dataDir, reqIp, "whitelist") || findMatchingIpRule(dataDir, reqIp, "admin_whitelist"));
  const canMgr = adminIpOk && canManageExam(actor, exam, dataDir ? getDb(dataDir) : null);
  if (exam.accessCode && !canMgr) {
    const check = verifyProtectedSecret(req, "exam_code", exam.id, code, exam.accessCode);
    if (!check.ok) {
      if (check.limited) return sendJson(res, 429, { code: 429, msg: "考试密码错误次数过多，请 5 分钟后再试" });
      return sendJson(res, 403, { code: 403, needCode: true, title: exam.title, msg: "需要考试密码" });
    }
  }
  const netGuard = checkExamAccessSecurity(dataDir, exam.id, req, { isAdmin: canMgr });
  if (!netGuard.allowed) return sendJson(res, 403, { code: 403, msg: netGuard.error });
  const devLock = checkExamActiveDeviceLock(dataDir, exam.id, actor.user?.id || "", req, { isAdmin: canMgr });
  if (!devLock.allowed) return sendJson(res, 403, { code: 403, msg: devLock.error });
  if (!canMgr) {
    const user = actor.user;
    const elig = examStore.checkExamEligibility(exam, user?.id || "", "", user?.groupName || "", user?.orgId || "");
    if (elig.error) return sendJson(res, 403, { code: 403, msg: elig.error });
  }
  const { accessCode, questionsSnapshot, ...safeExam } = exam;
  const questionCount = (questionsSnapshot || []).length;
  const safeQuestions = canMgr ? examStore.sanitizeQuestionsForExam(questionsSnapshot || []) : [];
  const secMeta = getExamSecurityMeta(dataDir, exam.id);
  const wmMeta = secMeta.enableWatermark ? {
    clientIp: getClientIp(req),
    customText: getSecurityPolicy(dataDir).watermark?.customText || ""
  } : null;
  const publicExam = canMgr
    ? safeExam
    : (() => {
        const { questionIds, questionScores, bankName, bankId, ...minimalExam } = safeExam;
        return { ...minimalExam, bankId: "" };
      })();
  sendJsonCached(req, res, {
    code: 200,
    exam: {
      ...publicExam,
      hasBank: Boolean(exam.bankId),
      canManage: canMgr,
      enableWatermark: Boolean(secMeta.enableWatermark),
      requireFullscreen: Boolean(secMeta.requireFullscreen),
      deviceMode: secMeta.deviceMode || "single_kick",
      ...(wmMeta ? { watermarkMeta: wmMeta } : {}),
      ...(canMgr ? { allowedIps: secMeta.allowedIps, allowedDevices: secMeta.allowedDevices } : {}),
      hasAccessCode: Boolean(accessCode),
      questionCount,
      questionsSnapshot: safeQuestions
    }
  }, {
    scopeKey: buildAuthEtagScope({
      userId: actor.user?.id || "", role: actor.user?.userRole || "",
      isSuperAdmin: actor.isSuperAdmin, isOrgManager: actor.isOrgManager,
      apiKeyId: req?._qsApiKey?.id || "", extra: `ex:${exam.id}:${canMgr ? 1 : 0}:${wmMeta?.clientIp || ""}`
    }),
    fallbackSendJson: sendJson
  });
});

router.post("/api/exams/:examId/sessions/:sessionId/extend", async (rc) => {
  const { req, res, examStore, readBody, sendJson, dataDir, params: { examId, sessionId } } = rc;
  const actor = guardScopedExam(req, res, rc, examId);
  if (!actor) return;
  const exam = examStore.getExam(examId);
  const body = await readBody(req);
  const out = extendExamSession(getDb(dataDir), examId, sessionId, body?.extraMinutes);
  if (out.error) return sendJson(res, out.statusCode || 400, { code: out.statusCode || 400, msg: out.error });
  rc.audit?.("exam.extend_session", fmtExamTarget(exam, examId), `会话 ${sessionId} 加时 ${out.addedMinutes} 分钟至 ${out.expiresAt}`);
  sendJson(res, 200, { code: 200, ...out });
});

router.post("/api/exams/:examId/users/:userId/grant-retake", async (rc) => {
  const { req, res, examStore, readBody, sendJson, dataDir, params: { examId, userId } } = rc;
  const actor = guardScopedExam(req, res, rc, examId);
  if (!actor) return;
  if (!actor.isSuperAdmin && !guardScopedUser(req, res, rc, userId)) return;
  const exam = examStore.getExam(examId);
  const body = await readBody(req);
  const out = grantExamRetake(getDb(dataDir), examId, userId, body?.count || 1);
  if (out.error) return sendJson(res, out.statusCode || 400, { code: out.statusCode || 400, msg: out.error });
  createUserMessage(dataDir, {
    userId,
    kind: "system",
    category: "exam",
    title: "管理员已为你开放考试补考机会",
    content: `管理员已为你额外开放 +${body?.count || 1} 次补考机会，可前往在线考试页面重新参加作答。`,
    senderName: "考务通知",
    actionRoute: `#exams?examId=${encodeURIComponent(examId)}`
  });
  rc.audit?.("exam.grant_retake", fmtExamTarget(exam, examId), `准予 ${out.username} 额外补考 +${body?.count || 1} 次`);
  sendJson(res, 200, { code: 200, ...out });
});

router.put("/api/exams/:examId", async (rc) => {
  const { req, res, examStore, readBody, sendJson, dataDir, params: { examId } } = rc;
  const actor = guardScopedExam(req, res, rc, examId);
  if (!actor) return;
  const body = await readBody(req);
  const existing = examStore.getExam(examId);
  const scopeChk = validateScopedExamTargets(actor, body, existing);
  if (scopeChk.error) return sendJson(res, 403, { code: 403, msg: scopeChk.error });
  if (body?.allowedIps !== undefined) {
    const chk = validateAllowedIps(body.allowedIps);
    if (chk.error) return sendJson(res, 400, { code: 400, msg: chk.error });
  }
  const out = examStore.updateExam(examId, actor.isSuperAdmin ? body : { ...body, targetGroups: [] });
  if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error });
  const secMeta = saveExamSecurityMeta(dataDir, out.exam.id, body);
  sendJson(res, 200, { code: 200, exam: { ...out.exam, ...secMeta, hasAccessCode: Boolean(out.exam.accessCode), canManage: true } });
});

router.delete("/api/exams/:examId", (rc) => {
  const { req, res, examStore, sendJson, params: { examId } } = rc;
  if (!guardScopedExam(req, res, rc, examId)) return;
  const snap = examStore.getExam(examId);
  const subCnt = snap ? (examStore.countSubmissionsMap()[examId] || 0) : 0;
  const out = examStore.deleteExam(examId);
  if (out.error) return sendJson(res, 404, { code: 404, msg: out.error });
  const detail = snap ? `原含 ${(snap.questionsSnapshot || []).length} 题 · 关联 ${subCnt} 份交卷${snap.bankName ? ` · 源库「${snap.bankName}」` : ""}` : "";
  rc.audit?.("exam.delete", fmtExamTarget(snap, examId), detail);
  sendJson(res, 200, { code: 200, ok: true });
});

router.post("/api/exams/:examId/submit", requireLoggedInMw, async (rc) => {
  const { req, res, userStore, examStore, readBody, sendJson, dataDir = "", params: { examId } } = rc;
  const exam = examStore.getExam(examId);
  if (!exam) return sendJson(res, 404, { code: 404, msg: "考试不存在" });
  const body = await readBody(req);
  const actor = getActorContext(req, userStore, dataDir);
  const canMgr = canManageExam(actor, exam, dataDir ? getDb(dataDir) : null);
  if (exam.accessCode && !canMgr) {
    const check = verifyProtectedSecret(req, "exam_code", exam.id, String(body.code || "").trim(), exam.accessCode);
    if (!check.ok) {
      if (check.limited) return sendJson(res, 429, { code: 429, msg: "考试密码错误次数过多，请 5 分钟后再试" });
      return sendJson(res, 403, { code: 403, msg: "考试密码校验失败，无法交卷" });
    }
  }
  const user = actor.user;
  const netGuard = checkExamAccessSecurity(dataDir, exam.id, req, { isAdmin: canMgr });
  if (!netGuard.allowed) return sendJson(res, 403, { code: 403, msg: netGuard.error });
  const leaseChk = verifyExamSessionLease(dataDir, exam.id, body.sessionId, body.clientToken, { userId: user?.id || "", isAdmin: canMgr, req });
  if (leaseChk.blocked) return sendJson(res, 403, { code: 403, msg: leaseChk.error });
  if (leaseChk.kickedOut) {
    return sendJson(res, 409, { code: 409, kickedOut: true, submitted: Boolean(leaseChk.submitted), activeDevice: leaseChk.activeDevice, takeoverAt: leaseChk.takeoverAt, msg: leaseChk.error });
  }
  const safeStudentName = String(body.studentName || user?.nickname || user?.username || "").trim().slice(0, 32);
  const safeStudentNo = String(body.studentNo || "").trim().slice(0, 32);
  const out = examStore.submitExam(examId, { ...body, studentName: safeStudentName, studentNo: safeStudentNo, userId: user?.id || "", userGroup: user?.groupName || "", userOrgId: user?.orgId || "", isAdmin: canMgr, requireSession: true, clientToken: String(body.clientToken || "").trim() });
  if (out.error) return sendJson(res, out.kickedOut ? 409 : 400, { code: out.kickedOut ? 409 : 400, ...(out.kickedOut ? { kickedOut: true } : {}), msg: out.error });
  recordExamSubmissionClient(dataDir, {
    submissionId: out.submission.id, examId: exam.id, sessionId: out.resolvedSessionId || body.sessionId || "",
    userId: user?.id || "", studentName: out.submission.studentName, req,
    behavior: body.behavior || null,
    submission: { ...out.submission, totalScore: exam.totalScore }
  });
  sendJson(res, 200, { code: 200, submission: out.submission });
});

router.get("/api/exams/:examId/submissions", (rc) => {
  const { req, res, examStore, sendJson, dataDir, params: { examId } } = rc;
  const actor = guardScopedExam(req, res, rc, examId);
  if (!actor) return;
  const includePii = !req?._qsApiKey || Boolean(req._qsApiKey.scopes?.includes("users:pii"));
  const subs = attachSubmissionsSecurityInfo(dataDir, examId, examStore.getSubmissions(examId), { includePii });
  sendJsonCached(req, res, { code: 200, submissions: subs }, {
    scopeKey: buildAuthEtagScope({
      userId: actor.user?.id || "",
      isSuperAdmin: actor.isSuperAdmin,
      isOrgManager: actor.isOrgManager,
      apiKeyId: req?._qsApiKey?.id || "",
      extra: `exsubs:${examId}:pii:${includePii ? 1 : 0}`
    }),
    fallbackSendJson: sendJson
  });
});

router.post("/api/exams/:examId/submissions/:subId/grade", async (rc) => {
  const { req, res, examStore, readBody, sendJson, params: { examId, subId } } = rc;
  if (!guardScopedExam(req, res, rc, examId)) return;
  const exam = examStore.getExam(examId);
  const body = await readBody(req);
  const out = examStore.gradeSubmission(examId, subId, body.itemScores || {}, body.itemComments || {});
  if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
  const stu = out.submission?.studentName ? `${out.submission.studentName}（${out.submission.score}分）` : subId;
  rc.audit?.("exam.grade", fmtExamTarget(exam, examId), `人工核分：${stu}`);
  sendJson(res, 200, { code: 200, submission: out.submission });
});

/** 挂载在线考试列表、发布、考场拉题、交卷与分级阅卷路由 */
export const handleExamRoutes = (req, res, url, ctx, opts = {}) =>
  router.handle(req, res, url, { ...ctx, ...opts });

export { handleExamRoutes as handle };
