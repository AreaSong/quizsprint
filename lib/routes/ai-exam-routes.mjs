import {
  aiChatWithQuestion,
  aiExplainQuestion,
  aiGenerateQuestions,
  aiGradeSubjective,
  aiListModels,
  aiParseText,
  aiSolveQuestion,
  buildExplainMessages,
  buildQuestionChatMessages,
  callChatStream
} from "../services/ai.mjs";
import { isAdminRequest, safeEqualStr, getUserFromRequest } from "../services/auth.mjs";
import { recordAuditLog } from "../services/audit.mjs";
import { createRateLimiter, getClientIp } from "../core/http-guard.mjs";
import { cleanBrokenBankImages, inspectBankQuality } from "../services/bank-quality.mjs";
import { getDb } from "../core/db.mjs";
import { parsePdfBase64 } from "../services/doc-import.mjs";
import { recordServerError } from "../core/error-tracker.mjs";
import { checkExamAccessSecurity, createWatermarkTrace, recordExamSessionClient, verifyExamSessionLease } from "../services/exam-security.mjs";
import { exportUserSubmissionsXlsx } from "../services/exam-analytics.mjs";
import { shanghaiToday } from "../core/shanghai-time.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { applySecurityHeaders, verifyProtectedSecret } from "../core/http-guard.mjs";
import { canManageExam, getActorContext, guardScopedExam, validateScopedUserOrgInput } from "../services/org-auth.mjs";
import { requireLoggedInMw, requireLoggedInUser, requireOrgActorMw, requireSuperAdminMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { resolveEffectiveFeaturePolicy } from "../stores/feature-policy.mjs";
import { fmtBankTarget, fmtExamTarget } from "../services/audit-formatter.mjs";

const requireAiPolicyMw = (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  if (actor.isSuperAdmin) return true;
  const policy = resolveEffectiveFeaturePolicy(rc.dataDir, { orgId: actor.user?.orgId || "", isAdmin: false });
  if (!policy.allowUserAi) {
    rc.sendJson(rc.res, 403, { code: 403, msg: "管理员已关闭当前组织的 AI 助教使用权限" });
    return false;
  }
  return true;
};

const sendAiError = (sendJson, req, res, pathname, err) => {
  const status = Number(err?.statusCode);
  const code = status >= 400 && status < 600 ? status : 502;
  if (code >= 500) {
    recordServerError({ requestId: res?._qsRequestId || "", method: req?.method || "POST", pathname, status: code, error: err });
  }
  sendJson(res, code, { code, requestId: res?._qsRequestId || "", msg: err?.message || "AI 请求失败，请检查配置后重试" });
};

const runAiJson = async (rc, fn) => {
  try {
    rc.sendJson(rc.res, 200, { code: 200, ...(await fn()) });
  } catch (err) {
    sendAiError(rc.sendJson, rc.req, rc.res, rc.url.pathname, err);
  }
};

const MAX_AI_STREAM_PER_USER = 3;
const MAX_AI_STREAM_TOTAL = 24;
let activeAiStreamsTotal = 0;
const activeAiStreamsByUser = new Map();

const streamSseResponse = async (rc, cfg, messages) => {
  const { req, res, url, sendJson } = rc;
  const pathname = url.pathname;
  const uid = String(getActorContext(req, rc.userStore, rc.dataDir).user?.id || "anon");
  const curUserStreams = activeAiStreamsByUser.get(uid) || 0;
  if (activeAiStreamsTotal >= MAX_AI_STREAM_TOTAL || curUserStreams >= MAX_AI_STREAM_PER_USER) {
    return sendJson(res, 429, { code: 429, msg: "当前 AI 流式并发请求过多，请等待现有生成完成后再试" });
  }
  activeAiStreamsTotal += 1;
  activeAiStreamsByUser.set(uid, curUserStreams + 1);
  const ac = new AbortController();
  const onClose = () => ac.abort();
  try {
    if (res.destroyed || req.destroyed) ac.abort();
    res.on?.("close", onClose);
    res.writeHead(200, applySecurityHeaders({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...(res._qsRequestId ? { "X-Request-Id": res._qsRequestId } : {}),
      ...(res._qsCors || {})
    }));
    const writeEvent = async (obj) => {
      if (res.writableEnded || res.destroyed || ac.signal.aborted) return;
      const ok = res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (ok === false && typeof res.once === "function") {
        await new Promise((resolve) => {
          const done = () => { res.off?.("drain", done); res.off?.("close", done); res.off?.("error", done); ac.signal.removeEventListener("abort", done); resolve(); };
          res.once("drain", done);
          res.once("close", done);
          res.once("error", done);
          ac.signal.addEventListener("abort", done, { once: true });
        });
      }
    };
    try {
      const full = await callChatStream(cfg, messages, { signal: ac.signal, onDelta: (delta) => writeEvent({ delta }) });
      await writeEvent({ done: true, content: full });
    } catch (err) {
      const code = Number(err?.statusCode) || 502;
      if (code >= 500) recordServerError({ requestId: res?._qsRequestId || "", method: req?.method || "POST", pathname, status: code, error: err });
      await writeEvent({ error: err?.message || "AI 流式响应中断", requestId: res?._qsRequestId || "" });
    }
  } finally {
    activeAiStreamsTotal = Math.max(0, activeAiStreamsTotal - 1);
    const left = (activeAiStreamsByUser.get(uid) || 1) - 1;
    if (left <= 0) activeAiStreamsByUser.delete(uid);
    else activeAiStreamsByUser.set(uid, left);
    res.off?.("close", onClose);
    if (!res.writableEnded && !res.destroyed) res.end();
  }
};

const router = createRouter();
export const listRoutes = router.listRoutes;

// AI 接口（模型列表、解析、出题、解释、搜题、流式对话、批量补全解析、主观题预判分）
router.post("/api/ai/models", requireLoggedInMw, requireAiPolicyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  await runAiJson(rc, async () => ({ models: await aiListModels(rc.pickLocalAiConfig(body)) }));
});

router.post("/api/ai/parse", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  await runAiJson(rc, async () => ({ questions: await aiParseText(rc.pickLocalAiConfig(body), body.text) }));
});

router.post("/api/ai/generate", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  await runAiJson(rc, async () => ({
    questions: await aiGenerateQuestions(rc.pickLocalAiConfig(body), body.topic, body.count, {
      typeHint: body.typeHint, difficulty: body.difficulty, sourceText: body.sourceText
    })
  }));
});

router.post("/api/ai/explain", requireLoggedInMw, requireAiPolicyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  await runAiJson(rc, async () => ({ explanation: await aiExplainQuestion(rc.pickLocalAiConfig(body), body.question || {}) }));
});

router.post("/api/ai/solve", requireLoggedInMw, requireAiPolicyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  await runAiJson(rc, async () => ({ answer: await aiSolveQuestion(rc.pickLocalAiConfig(body), body.query) }));
});

router.post("/api/ai/chat", requireLoggedInMw, requireAiPolicyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  await runAiJson(rc, async () => ({ reply: await aiChatWithQuestion(rc.pickLocalAiConfig(body), body.question, body.messages) }));
});

router.post("/api/ai/chat/stream", requireLoggedInMw, requireAiPolicyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  await streamSseResponse(rc, rc.pickLocalAiConfig(body), buildQuestionChatMessages(body.question, body.messages));
});

router.post("/api/ai/explain/stream", requireLoggedInMw, requireAiPolicyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  await streamSseResponse(rc, rc.pickLocalAiConfig(body), buildExplainMessages(body.question || {}));
});

router.post("/api/banks/:bankId/ai-fill-analysis", requireSuperAdminMw, async (rc) => {
  const { bankId } = rc.params;
  const body = await rc.readBody(rc.req);
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  const limit = Math.min(10, Math.max(1, Number(body.limit || 5)));
  const all = rc.store.loadBankQuestions(bankId);
  const targets = (ids.length ? all.filter((q) => ids.includes(q.id)) : all.filter((q) => !String(q.analysis || "").trim())).slice(0, limit);
  if (!targets.length) return rc.sendJson(rc.res, 200, { code: 200, filled: 0, total: 0, failed: [], msg: "没有需要补全解析的题目" });
  const cfg = rc.pickLocalAiConfig(body);
  await runAiJson(rc, async () => {
    let filled = 0;
    const failed = [];
    for (const q of targets) {
      try {
        const text = await aiExplainQuestion(cfg, q);
        if (text) { rc.store.updateQuestion(bankId, q.id, { ...q, analysis: text }); filled += 1; }
      } catch (err) {
        failed.push({ id: q.id, error: err?.message || "生成失败" });
      }
    }
    return { filled, total: targets.length, failed };
  });
});

router.post("/api/exams/:examId/submissions/:subId/ai-grade", async (rc) => {
  const { examId, subId } = rc.params;
  if (!guardScopedExam(rc.req, rc.res, rc, examId)) return;
  const body = await rc.readBody(rc.req);
  const sub = rc.examStore.getSubmissionById(subId);
  if (!sub || sub.examId !== examId) return rc.sendJson(rc.res, 404, { code: 404, msg: "交卷记录不存在" });
  const item = (sub.details || []).find((d) => String(d.questionId) === String(body.questionId || ""));
  if (!item) return rc.sendJson(rc.res, 404, { code: 404, msg: "试题不存在" });
  await runAiJson(rc, () => aiGradeSubjective(rc.pickLocalAiConfig(body), {
    title: item.title, expected: item.expected, selected: item.selected, maxScore: item.maxScore
  }));
});

// 考试会话、草稿、按题批量阅卷、成绩分析、Excel 导出、错题回流
router.post("/api/exams/:examId/start", requireLoggedInMw, async (rc) => {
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
      return sendJson(res, 403, { code: 403, msg: "考试密码错误" });
    }
  }
  const user = actor.user;
  const netGuard = checkExamAccessSecurity(dataDir, exam.id, req, { isAdmin: canMgr });
  if (!netGuard.allowed) return sendJson(res, 403, { code: 403, msg: netGuard.error });
  if (!canMgr) {
    const elig = examStore.checkExamEligibility(exam, user?.id || "", body.studentName || user?.nickname || "", user?.groupName || "", user?.orgId || "");
    if (elig.error) return sendJson(res, 403, { code: 403, msg: elig.error });
  }
  const out = examStore.startSession(exam.id, {
    userId: user?.id || "",
    studentName: body.studentName || user?.nickname || user?.username || "",
    studentNo: body.studentNo || user?.username || ""
  });
  if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
  const lease = recordExamSessionClient(dataDir, out.session?.id || "", req, { examId: exam.id, resumed: Boolean(out.resumed), isAdmin: canMgr });
  if (lease.blocked) return sendJson(res, 403, { code: 403, msg: lease.error });
  const wmTrace = createWatermarkTrace(dataDir, {
    exam, sessionId: out.session?.id || "", user,
    studentName: body.studentName || user?.nickname || user?.username || "",
    studentNo: body.studentNo || user?.username || "", req
  });
  if (out.session) {
    out.session.clientToken = lease.clientToken || "";
    out.session.deviceMode = lease.deviceMode || "single_kick";
    out.session.takenOver = Boolean(lease.takenOver);
    out.session.watermarkTraceId = wmTrace.traceId || "";
    out.session.watermarkCreatedAt = wmTrace.createdAt || "";
  }
  sendJson(res, 200, { code: 200, ...out, questionScores: exam.questionScores || {}, questionsSnapshot: examStore.sanitizeQuestionsForExam(exam.questionsSnapshot || []) });
});

router.put("/api/exams/:examId/draft", requireLoggedInMw, async (rc) => {
  const { req, res, userStore, examStore, readBody, sendJson, dataDir = "", params: { examId } } = rc;
  const body = await readBody(req, 512 * 1024);
  const actor = getActorContext(req, userStore, dataDir);
  const exam = examStore.getExam(examId);
  if (!exam) return sendJson(res, 404, { code: 404, msg: "考试不存在" });
  const canMgr = canManageExam(actor, exam, dataDir ? getDb(dataDir) : null);
  const netGuard = checkExamAccessSecurity(dataDir, exam.id, req, { isAdmin: canMgr });
  if (!netGuard.allowed) return sendJson(res, 403, { code: 403, msg: netGuard.error });
  const leaseChk = verifyExamSessionLease(dataDir, exam.id, body.sessionId, body.clientToken, { userId: actor.user?.id || "", isAdmin: canMgr, req });
  if (leaseChk.blocked) return sendJson(res, 403, { code: 403, msg: leaseChk.error });
  if (leaseChk.kickedOut) {
    return sendJson(res, 409, { code: 409, kickedOut: true, submitted: Boolean(leaseChk.submitted), activeDevice: leaseChk.activeDevice, takeoverAt: leaseChk.takeoverAt, msg: leaseChk.error });
  }
  const out = examStore.saveDraft(exam.id, body.sessionId, {
    userId: actor.user?.id || "", isAdmin: canMgr, clientToken: String(body.clientToken || "").trim(), answers: body.answers, tabSwitches: body.tabSwitches, heartbeat: Boolean(body.heartbeat)
  });
  if (out.error) return sendJson(res, out.kickedOut ? 409 : (out.notFound ? 404 : 400), { code: out.kickedOut ? 409 : (out.notFound ? 404 : 400), ...(out.kickedOut ? { kickedOut: true } : {}), msg: out.error });
  sendJson(res, 200, { code: 200, ...out });
});

router.post("/api/exams/:eid/grade-question", async (rc) => {
  const { eid } = rc.params;
  if (!guardScopedExam(rc.req, rc.res, rc, eid)) return;
  const exam = rc.examStore.getExam(eid);
  const body = await rc.readBody(rc.req);
  const out = rc.examStore.batchGradeQuestion(eid, body.questionId, body.grades);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("exam.grade_question", fmtExamTarget(exam, eid), `按题批量评阅 ${out.updatedCount} 份答卷`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/exams/:eid/analytics", (rc) => {
  const { eid } = rc.params;
  const actor = guardScopedExam(rc.req, rc.res, rc, eid);
  if (!actor) return;
  const out = rc.examStore.getAnalytics(eid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  sendJsonCached(rc.req, rc.res, { code: 200, ...out }, {
    scopeKey: buildAuthEtagScope({
      userId: actor.user?.id || "", role: actor.user?.userRole || "",
      isSuperAdmin: actor.isSuperAdmin, isOrgManager: actor.isOrgManager,
      apiKeyId: rc.req?._qsApiKey?.id || "", extra: `exana:${eid}`
    }),
    fallbackSendJson: rc.sendJson
  });
});

router.get("/api/exams/:eid/export.xlsx", (rc) => {
  const { eid } = rc.params;
  if (!guardScopedExam(rc.req, rc.res, rc, eid)) return;
  const out = rc.examStore.exportSubmissionsXlsx(eid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("export.exam_xlsx", fmtExamTarget(out.exam), `导出考场全员成绩矩阵 Excel · 文件 ${out.exam.title}-成绩单.xlsx`);
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${out.exam.title}-成绩单.xlsx`)}`
  }));
  rc.res.end(out.buffer);
});

router.get("/api/user/submissions/export.xlsx", requireLoggedInUser, (rc) => {
  const subs = rc.examStore.getUserSubmissions(rc.user.id);
  const filter = String(rc.url.searchParams.get("filter") || "all");
  const examTitle = String(rc.url.searchParams.get("examTitle") || "");
  const out = exportUserSubmissionsXlsx(subs, { filter, examTitle });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("export.submissions_xlsx", `${rc.user.nickname || rc.user.username} (${rc.user.username})`, `导出个人考试成绩单 Excel · 共 ${out.count} 条${examTitle ? ` · 试卷「${examTitle}」` : ""}${filter !== "all" ? ` · 筛选=${filter}` : ""}`);
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`QuizSprint-考试成绩单-${shanghaiToday()}.xlsx`)}`
  }));
  rc.res.end(out.buffer);
});

const CLIENT_EXPORT_ACTIONS = new Set(["export.study_print", "export.study_md", "export.legal_pdf", "export.docs_print", "export.exam_csv", "export.audit_csv"]);
const exportAuditLimiter = createRateLimiter({ max: 30, windowMs: 60 * 1000 });
router.post("/api/user/export-audit", async (rc) => {
  const ip = getClientIp(rc.req);
  if (!exportAuditLimiter.check(ip).allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: "请求过于频繁" });
  const body = await rc.readBody(rc.req);
  const action = String(body?.action || "").trim();
  if (!CLIENT_EXPORT_ACTIONS.has(action)) return rc.sendJson(rc.res, 400, { code: 400, msg: "不支持的导出审计动作" });
  const target = String(body?.target || "").trim().slice(0, 120);
  const detail = String(body?.detail || "").trim().slice(0, 240);
  const user = getUserFromRequest(rc.req, rc.userStore);
  const admin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  if (!user && !admin) {
    if (action !== "export.legal_pdf" && action !== "export.docs_print") return rc.sendJson(rc.res, 401, { code: 401, msg: "请先登录" });
    recordAuditLog(rc.dataDir, { actor: "访客 (未登录)", actorRole: "guest", action, target, detail, ip });
  } else {
    rc.audit?.(action, target, detail);
  }
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.post("/api/user/submissions/:subId/sync-wrong", requireLoggedInUser, (rc) => {
  const out = rc.examStore.syncWrongToUser(rc.userStore, rc.user.id, rc.params.subId);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// 题库质量体检、去重、PDF 解析、班级与花名册批建
router.get("/api/banks/:bankId/quality-check", requireSuperAdminMw, (rc) => {
  const out = inspectBankQuality(getDb(rc.dataDir), rc.params.bankId, rc.uploadsDir);
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 400, { code: out.statusCode || 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/banks/:bankId/quality-check/clean-broken-images", requireSuperAdminMw, (rc) => {
  const bank = rc.store.getBank(rc.params.bankId);
  const out = cleanBrokenBankImages(getDb(rc.dataDir), rc.params.bankId, rc.uploadsDir);
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 400, { code: out.statusCode || 400, msg: out.error });
  if (out.cleanedQuestions > 0) rc.audit?.("bank.clean_broken_images", fmtBankTarget(bank, rc.params.bankId), `清理 ${out.cleanedQuestions} 题共 ${out.removedRefs} 处失效图片引用`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/banks/:bankId/deduplicate", requireSuperAdminMw, async (rc) => {
  const { bankId } = rc.params;
  const bank = rc.store.getBank(bankId);
  const body = await rc.readBody(rc.req);
  const out = rc.store.deduplicateBank(bankId, { dryRun: Boolean(body?.dryRun) });
  if (!body?.dryRun && out.removed > 0) rc.audit?.("bank.deduplicate", fmtBankTarget(bank, bankId), `清理重复题 ${out.removed} 道`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/parse/pdf", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  rc.sendJson(rc.res, 200, { code: 200, ...parsePdfBase64(body.base64, { chapter: body.chapter || "" }) });
});

router.get("/api/admin/user-groups", requireOrgActorMw, (rc) => {
  const { actor, userStore, dataDir, res, sendJson } = rc;
  if (actor.isSuperAdmin) return sendJson(res, 200, { code: 200, groups: userStore.listUserGroups() });
  const ids = actor.scope.manageableOrgIds;
  const groups = ids.length
    ? [...new Set(getDb(dataDir).prepare(`SELECT name FROM org_units WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY name ASC`).all(...ids).map((r) => r.name))]
    : [];
  sendJson(res, 200, { code: 200, groups });
});

router.post("/api/admin/users/roster", requireOrgActorMw, async (rc) => {
  const { actor, userStore, dataDir, req, res, readBody, sendJson } = rc;
  const body = await readBody(req);
  if (!actor.isSuperAdmin && (body?.orgId || body?.groupName)) {
    const orgChk = validateScopedUserOrgInput(actor, dataDir, body);
    if (orgChk.error) return sendJson(res, 403, { code: 403, msg: orgChk.error });
  }
  const out = userStore.batchCreateRoster(body, actor.isOrgManager ? actor.manageableSet : null);
  if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.roster_import", `${out.createdCount}人`, `跳过 ${out.skippedCount}`);
  sendJson(res, 200, { code: 200, ...out });
});

router.post("/api/admin/users/batch-action", requireOrgActorMw, async (rc) => {
  const { actor, userStore, req, res, readBody, sendJson } = rc;
  const body = await readBody(req);
  if (req._qsApiKey && body?.action === "delete" && !req._qsApiKey.scopes?.includes("users:delete")) {
    return sendJson(res, 403, { code: 403, msg: "当前 API Key 缺少 users:delete 权限，禁止批量删除账号" });
  }
  const out = userStore.adminBatchUsers(body, actor.user?.id || "", actor.isOrgManager ? actor.manageableSet : null, actor.isOrgManager ? actor.strictDescSet : null);
  if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
  const batchDetail = body?.groupName ? `目标组织：${body.groupName}` : `涉及 ${out.affected} 个账号`;
  rc.audit?.(`user.batch_${out.action}`, `${out.affected}个账号`, batchDetail);
  sendJson(res, 200, { code: 200, ...out });
});

/** 挂载 AI（含流式/错误透传/预判分）、考试会话与分析、去重、PDF 与班级批建路由 */
const getAiConfigPicker = (req, userStore) => (body) => {
  const cfg = body?.aiConfig || {};
  return {
    baseUrl: String(cfg.baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, ""),
    apiKey: String(cfg.apiKey || "").trim(),
    model: String(cfg.model || "gpt-4o-mini").trim(),
    allowPrivate: isAdminRequest(req, userStore.getApiKey(), userStore) && process.env.ALLOW_LOCAL_AI === "1"
  };
};

export const handleAiExamRoutes = (req, res, url, ctx, helpers) =>
  router.handle(req, res, url, { ...ctx, pickLocalAiConfig: getAiConfigPicker(req, ctx.userStore), ...helpers });

export { handleAiExamRoutes as handle };
