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
} from "./ai.mjs";
import { getUserFromRequest } from "./auth.mjs";
import { getDb } from "./db.mjs";
import { parsePdfBase64 } from "./doc-import.mjs";
import { recordServerError } from "./error-tracker.mjs";
import { checkExamAccessSecurity, recordExamSessionClient } from "./exam-security.mjs";
import { applySecurityHeaders } from "./http-guard.mjs";
import { canManageExam, getActorContext, guardScopedExam, requireOrgAdminOrSuper, validateScopedUserOrgInput } from "./org-auth.mjs";

const sendAiError = (sendJson, req, res, pathname, err) => {
  const status = Number(err?.statusCode);
  const code = status >= 400 && status < 600 ? status : 502;
  if (code >= 500) {
    recordServerError({ requestId: res?._qsRequestId || "", method: req?.method || "POST", pathname, status: code, error: err });
  }
  sendJson(res, code, { code, requestId: res?._qsRequestId || "", msg: err?.message || "AI 请求失败，请检查配置后重试" });
};

const streamSseResponse = async (req, res, pathname, cfg, messages) => {
  const ac = new AbortController();
  const onClose = () => ac.abort();
  req.on?.("close", onClose);
  res.writeHead(200, applySecurityHeaders({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    ...(res._qsRequestId ? { "X-Request-Id": res._qsRequestId } : {}),
    ...(res._qsCors || {})
  }));
  const writeEvent = (obj) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`);
  };
  try {
    const full = await callChatStream(cfg, messages, {
      signal: ac.signal,
      onDelta: (delta) => writeEvent({ delta })
    });
    writeEvent({ done: true, content: full });
  } catch (err) {
    const code = Number(err?.statusCode) || 502;
    if (code >= 500) {
      recordServerError({ requestId: res?._qsRequestId || "", method: req?.method || "POST", pathname, status: code, error: err });
    }
    writeEvent({ error: err?.message || "AI 流式响应中断", requestId: res?._qsRequestId || "" });
  } finally {
    req.off?.("close", onClose);
    if (!res.writableEnded) res.end();
  }
};

const handleAiRoutes = async (req, res, pathname, ctx, helpers) => {
  const { readBody, sendJson, requireAdmin, store, examStore } = ctx;
  const { requireLoggedIn, pickLocalAiConfig } = helpers;
  const method = req.method || "GET";

  const runAiJson = async (fn) => {
    try {
      const data = await fn();
      sendJson(res, 200, { code: 200, ...data });
    } catch (err) {
      sendAiError(sendJson, req, res, pathname, err);
    }
    return true;
  };

  if (method === "POST" && pathname === "/api/ai/models") {
    if (!requireLoggedIn()) return true;
    const body = await readBody(req);
    return runAiJson(async () => ({ models: await aiListModels(pickLocalAiConfig(body)) }));
  }
  if (method === "POST" && pathname === "/api/ai/parse") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    return runAiJson(async () => ({ questions: await aiParseText(pickLocalAiConfig(body), body.text) }));
  }
  if (method === "POST" && pathname === "/api/ai/generate") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    return runAiJson(async () => ({
      questions: await aiGenerateQuestions(pickLocalAiConfig(body), body.topic, body.count, {
        typeHint: body.typeHint, difficulty: body.difficulty, sourceText: body.sourceText
      })
    }));
  }
  if (method === "POST" && pathname === "/api/ai/explain") {
    if (!requireLoggedIn()) return true;
    const body = await readBody(req);
    return runAiJson(async () => ({ explanation: await aiExplainQuestion(pickLocalAiConfig(body), body.question || {}) }));
  }
  if (method === "POST" && pathname === "/api/ai/solve") {
    if (!requireLoggedIn()) return true;
    const body = await readBody(req);
    return runAiJson(async () => ({ answer: await aiSolveQuestion(pickLocalAiConfig(body), body.query) }));
  }
  if (method === "POST" && pathname === "/api/ai/chat") {
    if (!requireLoggedIn()) return true;
    const body = await readBody(req);
    return runAiJson(async () => ({ reply: await aiChatWithQuestion(pickLocalAiConfig(body), body.question, body.messages) }));
  }
  if (method === "POST" && pathname === "/api/ai/chat/stream") {
    if (!requireLoggedIn()) return true;
    const body = await readBody(req);
    await streamSseResponse(req, res, pathname, pickLocalAiConfig(body), buildQuestionChatMessages(body.question, body.messages));
    return true;
  }
  if (method === "POST" && pathname === "/api/ai/explain/stream") {
    if (!requireLoggedIn()) return true;
    const body = await readBody(req);
    await streamSseResponse(req, res, pathname, pickLocalAiConfig(body), buildExplainMessages(body.question || {}));
    return true;
  }

  const aiFillMatch = pathname.match(/^\/api\/banks\/([^/]+)\/ai-fill-analysis$/);
  if (aiFillMatch && method === "POST") {
    if (!requireAdmin(req, res)) return true;
    const bankId = decodeURIComponent(aiFillMatch[1]);
    const body = await readBody(req);
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const limit = Math.min(10, Math.max(1, Number(body.limit || 5)));
    const all = store.loadBankQuestions(bankId);
    const targets = (ids.length ? all.filter((q) => ids.includes(q.id)) : all.filter((q) => !String(q.analysis || "").trim())).slice(0, limit);
    if (!targets.length) return sendJson(res, 200, { code: 200, filled: 0, total: 0, failed: [], msg: "没有需要补全解析的题目" }), true;
    const cfg = pickLocalAiConfig(body);
    return runAiJson(async () => {
      let filled = 0;
      const failed = [];
      for (const q of targets) {
        try {
          const text = await aiExplainQuestion(cfg, q);
          if (text) {
            store.updateQuestion(bankId, q.id, { ...q, analysis: text });
            filled += 1;
          }
        } catch (err) {
          failed.push({ id: q.id, error: err?.message || "生成失败" });
        }
      }
      return { filled, total: targets.length, failed };
    });
  }

  const aiGradeMatch = pathname.match(/^\/api\/exams\/([^/]+)\/submissions\/([^/]+)\/ai-grade$/);
  if (aiGradeMatch && method === "POST") {
    if (!requireAdmin(req, res)) return true;
    const examId = decodeURIComponent(aiGradeMatch[1]);
    const subId = decodeURIComponent(aiGradeMatch[2]);
    const body = await readBody(req);
    const sub = examStore.getSubmissionById(subId);
    if (!sub || sub.examId !== examId) return sendJson(res, 404, { code: 404, msg: "交卷记录不存在" }), true;
    const item = (sub.details || []).find((d) => String(d.questionId) === String(body.questionId || ""));
    if (!item) return sendJson(res, 404, { code: 404, msg: "试题不存在" }), true;
    return runAiJson(() => aiGradeSubjective(pickLocalAiConfig(body), {
      title: item.title, expected: item.expected, selected: item.selected, maxScore: item.maxScore
    }));
  }
  return false;
};

const handleExamSessionAndOpsRoutes = async (req, res, pathname, ctx, helpers) => {
  const { store, userStore, examStore, readBody, sendJson, requireAdmin } = ctx;
  const { requireLoggedIn } = helpers;
  const method = req.method || "GET";

  const startMatch = pathname.match(/^\/api\/exams\/([^/]+)\/start$/);
  if (startMatch && method === "POST") {
    if (!requireLoggedIn()) return true;
    const examId = decodeURIComponent(startMatch[1]);
    const exam = examStore.getExam(examId);
    if (!exam) return sendJson(res, 404, { code: 404, msg: "考试不存在" }), true;
    const body = await readBody(req);
    const actor = getActorContext(req, userStore, ctx.dataDir || "");
    const canMgr = canManageExam(actor, exam, ctx.dataDir ? getDb(ctx.dataDir) : null);
    if (exam.accessCode && String(body.code || "").trim() !== exam.accessCode && !canMgr) {
      return sendJson(res, 403, { code: 403, msg: "考试密码错误" }), true;
    }
    const user = actor.user;
    const netGuard = checkExamAccessSecurity(ctx.dataDir, exam.id, req, { isAdmin: canMgr });
    if (!netGuard.allowed) return sendJson(res, 403, { code: 403, msg: netGuard.error }), true;
    if (!canMgr) {
      const elig = examStore.checkExamEligibility(exam, user?.id || "", body.studentName || user?.nickname || "", user?.groupName || "", user?.orgId || "");
      if (elig.error) return sendJson(res, 403, { code: 403, msg: elig.error }), true;
    }
    const out = examStore.startSession(exam.id, {
      userId: user?.id || "",
      studentName: body.studentName || user?.nickname || user?.username || "",
      studentNo: body.studentNo || user?.username || ""
    });
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    recordExamSessionClient(ctx.dataDir, out.session?.id || "", req);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  const draftMatch = pathname.match(/^\/api\/exams\/([^/]+)\/draft$/);
  if (draftMatch && method === "PUT") {
    if (!requireLoggedIn()) return true;
    const examId = decodeURIComponent(draftMatch[1]);
    const body = await readBody(req);
    const actor = getActorContext(req, userStore, ctx.dataDir || "");
    const exam = examStore.getExam(examId);
    const canMgr = exam ? canManageExam(actor, exam, ctx.dataDir ? getDb(ctx.dataDir) : null) : actor.isSuperAdmin;
    const out = examStore.saveDraft(examId, body.sessionId, {
      userId: actor.user?.id || "", isAdmin: canMgr, answers: body.answers, tabSwitches: body.tabSwitches
    });
    if (out.error) return sendJson(res, out.notFound ? 404 : 400, { code: out.notFound ? 404 : 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  const qGradeMatch = pathname.match(/^\/api\/exams\/([^/]+)\/grade-question$/);
  if (qGradeMatch && method === "POST") {
    const eid = decodeURIComponent(qGradeMatch[1]);
    if (!guardScopedExam(req, res, ctx, eid)) return true;
    const body = await readBody(req);
    const out = examStore.batchGradeQuestion(eid, body.questionId, body.grades);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("exam.grade_question", eid, `批量评阅 ${out.updatedCount} 份`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  const anaMatch = pathname.match(/^\/api\/exams\/([^/]+)\/analytics$/);
  if (anaMatch && method === "GET") {
    const eid = decodeURIComponent(anaMatch[1]);
    if (!guardScopedExam(req, res, ctx, eid)) return true;
    const out = examStore.getAnalytics(eid);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  const expXlsxMatch = pathname.match(/^\/api\/exams\/([^/]+)\/export\.xlsx$/);
  if (expXlsxMatch && method === "GET") {
    const eid = decodeURIComponent(expXlsxMatch[1]);
    if (!guardScopedExam(req, res, ctx, eid)) return true;
    const out = examStore.exportSubmissionsXlsx(eid);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    res.writeHead(200, applySecurityHeaders({
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${out.exam.title}-成绩单.xlsx`)}`
    }));
    res.end(out.buffer);
    return true;
  }

  const syncWrongMatch = pathname.match(/^\/api\/user\/submissions\/([^/]+)\/sync-wrong$/);
  if (syncWrongMatch && method === "POST") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const out = examStore.syncWrongToUser(userStore, user.id, decodeURIComponent(syncWrongMatch[1]));
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  const dedupMatch = pathname.match(/^\/api\/banks\/([^/]+)\/deduplicate$/);
  if (dedupMatch && method === "POST") {
    if (!requireAdmin(req, res)) return true;
    const bankId = decodeURIComponent(dedupMatch[1]);
    const body = await readBody(req);
    const out = store.deduplicateBank(bankId, { dryRun: Boolean(body?.dryRun) });
    if (!body?.dryRun && out.removed > 0) ctx.audit?.("bank.deduplicate", bankId, `清理重复题 ${out.removed} 道`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  if (method === "POST" && pathname === "/api/parse/pdf") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    return sendJson(res, 200, { code: 200, ...parsePdfBase64(body.base64, { chapter: body.chapter || "" }) }), true;
  }

  if (method === "GET" && pathname === "/api/admin/user-groups") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    if (actor.isSuperAdmin) return sendJson(res, 200, { code: 200, groups: userStore.listUserGroups() }), true;
    const ids = actor.scope.manageableOrgIds;
    const groups = ids.length
      ? [...new Set(getDb(ctx.dataDir).prepare(`SELECT name FROM org_units WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY name ASC`).all(...ids).map((r) => r.name))]
      : [];
    return sendJson(res, 200, { code: 200, groups }), true;
  }
  if (method === "POST" && pathname === "/api/admin/users/roster") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const body = await readBody(req);
    const orgChk = validateScopedUserOrgInput(actor, ctx.dataDir, body);
    if (orgChk.error) return sendJson(res, 403, { code: 403, msg: orgChk.error }), true;
    const payload = actor.isSuperAdmin
      ? body
      : { ...body, role: "student", entries: (Array.isArray(body?.entries) ? body.entries : []).map((it) => ({ ...it, orgId: body.orgId, groupName: body.groupName })) };
    const out = userStore.batchCreateRoster(payload);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("user.roster_import", `${out.createdCount}人`, `跳过 ${out.skippedCount}`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "POST" && pathname === "/api/admin/users/batch-action") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const out = userStore.adminBatchUsers(await readBody(req), actor.user?.id || "", actor.isOrgManager ? actor.manageableSet : null);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.(`user.batch_${out.action}`, `${out.affected}人`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  return false;
};

/** 挂载 AI（含流式/错误透传/预判分）、考试会话与分析、去重、PDF 与班级批建路由 */
export const handleAiExamRoutes = async (req, res, url, ctx, helpers) => {
  if (await handleAiRoutes(req, res, url.pathname, ctx, helpers)) return true;
  return handleExamSessionAndOpsRoutes(req, res, url.pathname, ctx, helpers);
};
