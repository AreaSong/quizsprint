import {
  buildClearSessionCookie,
  getAdminSessionIdFromRequest,
  getUserFromRequest,
  isAdminRequest,
  isUsingGeneratedPassword,
  safeEqualStr,
  verifyPassword
} from "../services/auth.mjs";
import { getDb } from "../core/db.mjs";
import { getClientIp, verifyProtectedSecret } from "../core/http-guard.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { recordLoginEvent } from "../services/login-log.mjs";
import { canManageBank, canManageSubject, getActorContext } from "../services/org-auth.mjs";
import { filterVisibleBanks, isSubjectVisible, resolveCourseAccess } from "../stores/course-access-store.mjs";
import { requireBankContentActorMw, requireGuestMw, requireLoggedInUser, requireSuperAdminMw } from "../core/route-guards.mjs";
import { countActiveSuperAdmins, getDeactivationPolicy, listAccountDeactivations, purgeExpiredDeactivations, releaseDeactivationCooldown, requestAccountDeactivation, setDeactivationPolicy } from "../stores/deactivation-store.mjs";
import { createRouter } from "../core/router.mjs";
import { createAdminPasswordSession, ensureTrackedSession } from "../services/security-guard.mjs";
import { evaluateBruteForceAfterFail, getSecurityPolicy } from "../services/security-policy.mjs";
import { revokeSession } from "../stores/session-store.mjs";
import { appendContentUpdate } from "../stores/site-store.mjs";
import { APP_VERSION, APP_VERSION_META } from "../core/version.mjs";
import { fmtBankTarget, fmtQuestionSnippet } from "../services/audit-formatter.mjs";

const router = createRouter();
export const listRoutes = router.listRoutes;

/** 校验当前操作者（超管或学科管理员）是否可维护指定题库 */
const guardManageableBank = (rc, bankId) => {
  const bank = rc.store.getBank(bankId);
  if (!bank) {
    rc.sendJson(rc.res, 404, { code: 404, msg: "题库不存在" });
    return null;
  }
  if (!canManageBank(rc.actor, bank)) {
    rc.sendJson(rc.res, 403, { code: 403, msg: "无权维护该题库（仅超级管理员或对应学科管理员可操作）" });
    return null;
  }
  return bank;
};

const resolveReadableBank = (rc, lockedMsg = "该题库已加密，请输入访问密码") => {
  const bank = rc.store.getBank(rc.params.bankId);
  if (!bank) {
    rc.sendJson(rc.res, 404, { code: 404, msg: "题库不存在" });
    return null;
  }
  const bankPwd = rc.url.searchParams.get("pwd") || rc.req.headers["x-bank-password"] || "";
  if (bank.password && !isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore)) {
    const check = verifyProtectedSecret(rc.req, "bank_pwd", bank.id, bankPwd, bank.password);
    if (!check.ok) {
      if (check.limited) {
        rc.sendJson(rc.res, 429, { code: 429, msg: "题库访问密码错误次数过多，请 5 分钟后再试" });
        return null;
      }
      rc.sendJson(rc.res, 403, { code: 403, locked: true, msg: lockedMsg });
      return null;
    }
  }
  return bank;
};

// 健康检查、管理员口令登录、模板与全库搜题
router.get("/health", (rc) => {
  const mt = getSecurityPolicy(rc.dataDir).maintenance || {};
  const status = {
    ok: true,
    version: APP_VERSION,
    versionStage: APP_VERSION_META.stage,
    uptimeSeconds: Math.floor(process.uptime()),
    maintenance: Boolean(mt.enabled),
    readonly: Boolean(mt.readonly)
  };
  if (rc.url.searchParams.get("probe") === "1") return rc.sendJson(rc.res, 200, status);
  const { bankCount, questionCount } = rc.store.getContentCounts();
  rc.sendJson(rc.res, 200, { ...status, count: questionCount, bankCount, questionCount });
});

router.get("/api/auth/me", (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const tracked = ensureTrackedSession(rc.dataDir, rc.req, rc.userStore);
  rc.sendJson(rc.res, 200, {
    code: 200,
    admin: actor.isSuperAdmin,
    isOrgManager: actor.isOrgManager,
    isSubjectManager: actor.isSubjectManager,
    managedSubjectIds: actor.managedSubjectIds,
    canAccessAdmin: actor.canAccessAdmin,
    canManageBankContent: actor.canManageBankContent,
    directOrgIds: actor.scope.directOrgIds,
    manageableOrgIds: actor.scope.manageableOrgIds,
    strictDescendantOrgIds: actor.scope.strictDescendantOrgIds,
    usingGeneratedPassword: actor.isSuperAdmin ? isUsingGeneratedPassword() : false
  }, tracked.setCookie ? { "Set-Cookie": tracked.setCookie } : {});
});

router.post("/api/auth/login", async (rc) => {
  const has2faAdmin = process.env.ALLOW_FALLBACK_ADMIN_LOGIN !== "1"
    && Boolean(getDb(rc.dataDir).prepare("SELECT 1 FROM users WHERE role = 'admin' AND totp_enabled = 1 AND disabled = 0 LIMIT 1").get());
  if (has2faAdmin) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "已启用管理员 2FA 保护，请使用管理员账号 + 动态验证码登录" });
  }
  const body = await rc.readBody(rc.req);
  if (!verifyPassword(body.password)) {
    const logged = recordLoginEvent(rc.dataDir, rc.req, { username: "admin", nickname: "管理口令", role: "admin", status: "failed", reason: "管理密码错误" });
    evaluateBruteForceAfterFail(rc.dataDir, { ip: getClientIp(rc.req), username: "admin", location: logged?.location || "" });
    return rc.sendJson(rc.res, 401, { code: 401, msg: "管理密码错误" });
  }
  const ses = createAdminPasswordSession(rc.dataDir, rc.req);
  recordLoginEvent(rc.dataDir, rc.req, { username: "admin", nickname: "管理口令", role: "admin", status: "success", sessionId: ses.sessionId });
  rc.sendJson(rc.res, 200, { code: 200, admin: true, msg: "登录成功" }, { "Set-Cookie": ses.setCookie });
});

router.post("/api/auth/logout", (rc) => {
  const sid = getAdminSessionIdFromRequest(rc.req);
  if (sid) revokeSession(rc.dataDir, sid);
  rc.sendJson(rc.res, 200, { code: 200, admin: false }, { "Set-Cookie": buildClearSessionCookie() });
});

router.get("/api/template.json", (rc) => {
  rc.sendDownload(rc.res, "quizsprint-question-template.json", rc.template);
});

router.get("/api/search", requireGuestMw, (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  const admin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const paged = rc.store.searchQuestionsPaged({
    query: rc.url.searchParams.get("q") || "",
    bankId: rc.url.searchParams.get("bankId") || "",
    type: rc.url.searchParams.get("type") || "",
    chapter: rc.url.searchParams.get("chapter") || "",
    page: Number(rc.url.searchParams.get("page") || 1),
    pageSize: Number(rc.url.searchParams.get("pageSize") || 50)
  });
  const scopeKey = buildAuthEtagScope({
    userId: user?.id || "",
    role: user?.userRole || "",
    isSuperAdmin: admin,
    apiKeyId: rc.req?._qsApiKey?.id || "",
    extra: `search:${rc.url.search || ""}`
  });
  sendJsonCached(rc.req, rc.res, { code: 200, ...paged }, { scopeKey, fallbackSendJson: rc.sendJson });
});

// 题库 CRUD
router.get("/api/banks", requireGuestMw, (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const rawBanks = rc.store.listBanks().map(({ password, ...rest }) => ({ ...rest, locked: Boolean(password) }));
  const banks = filterVisibleBanks(rc.dataDir, rawBanks, { user: actor.user, isSuperAdmin: actor.isSuperAdmin, manageableOrgIds: actor.scope.manageableOrgIds });
  const scopeKey = buildAuthEtagScope({ userId: actor.user?.id || "", role: actor.user?.userRole || "", isSuperAdmin: actor.isSuperAdmin, apiKeyId: rc.req?._qsApiKey?.id || "", extra: `banks:${actor.user?.orgId || ""}` });
  sendJsonCached(rc.req, rc.res, { code: 200, banks }, { scopeKey, fallbackSendJson: rc.sendJson });
});

router.post("/api/banks", requireBankContentActorMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  if (!rc.actor.isSuperAdmin && !canManageSubject(rc.actor, body?.subjectId)) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "学科管理员只能在自己负责的学科下新建题库" });
  }
  const out = rc.store.createBank(body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  appendContentUpdate(rc.dataDir, { category: "题库", title: `新建题库「${out.bank.name}」` });
  rc.sendJson(rc.res, 200, { code: 200, bank: out.bank });
});

router.get("/api/banks/:bankId", requireGuestMw, (rc) => {
  const bank = rc.store.getBank(rc.params.bankId);
  if (!bank) return rc.sendJson(rc.res, 404, { code: 404, msg: "题库不存在" });
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  if (bank.subjectId && !isSubjectVisible(resolveCourseAccess(rc.dataDir, { user: actor.user, isSuperAdmin: actor.isSuperAdmin, manageableOrgIds: actor.scope.manageableOrgIds }), bank.subjectId)) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "该题库属于专属课程，请通过对应班级或课程邀请码加入后再访问" });
  }
  const { password, ...safeBank } = bank;
  rc.sendJson(rc.res, 200, { code: 200, bank: { ...safeBank, locked: Boolean(password) } });
});

router.put("/api/banks/:bankId", requireBankContentActorMw, async (rc) => {
  const existing = guardManageableBank(rc, rc.params.bankId);
  if (!existing) return;
  const body = await rc.readBody(rc.req);
  if (!rc.actor.isSuperAdmin && body?.subjectId !== undefined && String(body.subjectId || "") !== String(existing.subjectId || "")) {
    if (!canManageSubject(rc.actor, body.subjectId)) {
      return rc.sendJson(rc.res, 403, { code: 403, msg: "学科管理员不能将题库移出自己负责的学科范围" });
    }
  }
  const out = rc.store.updateBank(rc.params.bankId, body);
  if (out.error) {
    const st = out.error.includes("不存在") ? 404 : 400;
    return rc.sendJson(rc.res, st, { code: st, msg: out.error });
  }
  rc.sendJson(rc.res, 200, { code: 200, bank: out.bank });
});

router.delete("/api/banks/:bankId", requireBankContentActorMw, (rc) => {
  const snap = guardManageableBank(rc, rc.params.bankId);
  if (!snap) return;
  const out = rc.store.deleteBank(rc.params.bankId);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("bank.delete", fmtBankTarget(snap, rc.params.bankId), snap ? `原含 ${snap.questionCount || 0} 道题${snap.folder ? ` · 分组「${snap.folder}」` : ""}` : "");
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

// 题库导出、导题与题目 CRUD
router.get("/api/banks/:bankId/export", (rc) => {
  if (!getUserFromRequest(rc.req, rc.userStore) && !isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore)) {
    return rc.sendJson(rc.res, 401, { code: 401, msg: "请先登录账号后再导出题库" });
  }
  const bank = resolveReadableBank(rc);
  if (!bank) return;
  const qs = rc.store.loadBankQuestions(bank.id);
  rc.audit?.("export.bank_json", `${bank.name} (${bank.id})`, `导出题库 JSON · 共 ${qs.length} 题 · 文件 ${bank.name}.json`);
  rc.sendDownload(rc.res, `${bank.name}.json`, { bank: bank.name, questions: qs });
});

router.get("/api/banks/:bankId/questions", requireGuestMw, (rc) => {
  const bank = resolveReadableBank(rc);
  if (!bank) return;
  const user = getUserFromRequest(rc.req, rc.userStore);
  const admin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const { password, ...safeBank } = bank;
  const paged = rc.store.queryBankQuestionsPage(bank.id, {
    q: rc.url.searchParams.get("q") || "",
    type: rc.url.searchParams.get("type") || "",
    chapter: rc.url.searchParams.get("chapter") || "",
    difficulty: rc.url.searchParams.get("difficulty") || "",
    quality: rc.url.searchParams.get("quality") || "",
    page: Number(rc.url.searchParams.get("page") || 0),
    pageSize: Number(rc.url.searchParams.get("pageSize") || 50)
  });
  const scopeKey = buildAuthEtagScope({
    userId: user?.id || "",
    role: user?.userRole || "",
    isSuperAdmin: admin,
    apiKeyId: rc.req?._qsApiKey?.id || "",
    extra: `bq:${bank.id}:${password ? "unlocked" : "open"}:${rc.url.search || ""}`
  });
  sendJsonCached(rc.req, rc.res, { code: 200, bank: safeBank, total: paged.total, questions: paged.questions }, {
    scopeKey,
    fallbackSendJson: rc.sendJson
  });
});

router.post("/api/banks/:bankId/questions", requireBankContentActorMw, async (rc) => {
  const bank = guardManageableBank(rc, rc.params.bankId);
  if (!bank) return;
  const body = await rc.readBody(rc.req);
  const result = rc.store.upsertQuestion(bank.id, body);
  if (result.status === 200 && result.created) {
    appendContentUpdate(rc.dataDir, { category: "题目", title: `题库「${bank.name}」新增 1 道题`, detail: String(body?.title || "").slice(0, 48) });
  }
  rc.sendJson(rc.res, result.status, { code: result.status, ...result });
});

router.post("/api/banks/:bankId/import", requireBankContentActorMw, async (rc) => {
  const bank = guardManageableBank(rc, rc.params.bankId);
  if (!bank) return;
  const body = await rc.readBody(rc.req);
  const items = Array.isArray(body) ? body : (Array.isArray(body.questions) ? body.questions : []);
  if (!items.length) return rc.sendJson(rc.res, 400, { code: 400, msg: "没有可导入的题目" });
  if (body?.dryRun) {
    const preview = rc.store.previewImport(bank.id, items, Boolean(body.skipIfExists));
    return rc.sendJson(rc.res, 200, { code: 200, dryRun: true, ...preview });
  }
  const result = rc.store.importQuestions(bank.id, items, Boolean(body.skipIfExists));
  if (result.status === 200 && (result.created > 0 || result.updated > 0)) {
    appendContentUpdate(rc.dataDir, { category: "导题", title: `题库「${bank.name}」新增 ${result.created} 题${result.updated ? ` / 更新 ${result.updated} 题` : ""}` });
    rc.audit?.("question.import", fmtBankTarget(bank, bank.id), `新增 ${result.created} / 更新 ${result.updated} / 跳过 ${result.skipped}`);
  }
  rc.sendJson(rc.res, result.status, {
    code: result.status,
    ...result,
    msg: `导入完成：新增 ${result.created}，更新 ${result.updated}，跳过 ${result.skipped}`
  });
});

router.post("/api/banks/:bankId/questions/batch", requireBankContentActorMw, async (rc) => {
  const bank = guardManageableBank(rc, rc.params.bankId);
  if (!bank) return;
  const body = await rc.readBody(rc.req);
  const result = rc.store.batchUpdateOrDelete(rc.params.bankId, body);
  if (result.status === 200 && body?.action === "delete") {
    rc.audit?.("question.batch_delete", fmtBankTarget(bank, rc.params.bankId), `批量删除 ${result.affected} 道题`);
  }
  rc.sendJson(rc.res, result.status, { code: result.status, ...result });
});

router.get("/api/banks/:bankId/questions/:qId", requireGuestMw, (rc) => {
  const bank = resolveReadableBank(rc, "该题库已加密");
  if (!bank) return;
  const question = rc.store.getSingleQuestion(bank.id, rc.params.qId);
  if (!question) return rc.sendJson(rc.res, 404, { code: 404, msg: "试题不存在" });
  rc.sendJson(rc.res, 200, { code: 200, question });
});

router.put("/api/banks/:bankId/questions/:qId", requireBankContentActorMw, async (rc) => {
  if (!guardManageableBank(rc, rc.params.bankId)) return;
  const result = rc.store.updateQuestion(rc.params.bankId, rc.params.qId, await rc.readBody(rc.req));
  rc.sendJson(rc.res, result.status, { code: result.status, ...result });
});

router.patch("/api/banks/:bankId/questions/:qId", requireBankContentActorMw, async (rc) => {
  const { bankId, qId } = rc.params;
  if (!guardManageableBank(rc, bankId)) return;
  const cur = rc.store.getSingleQuestion(bankId, qId);
  if (!cur) return rc.sendJson(rc.res, 404, { code: 404, msg: "试题不存在" });
  const result = rc.store.updateQuestion(bankId, qId, { ...cur, ...(await rc.readBody(rc.req)) });
  rc.sendJson(rc.res, result.status, { code: result.status, ...result });
});

router.delete("/api/banks/:bankId/questions/:qId", requireBankContentActorMw, (rc) => {
  const { bankId, qId } = rc.params;
  const bank = guardManageableBank(rc, bankId);
  if (!bank) return;
  const qSnap = rc.store.getSingleQuestion(bankId, qId);
  const result = rc.store.deleteQuestion(bankId, qId);
  if (result.status === 200) {
    rc.audit?.("question.delete", fmtBankTarget(bank, bankId), qSnap ? `删除试题 ${fmtQuestionSnippet(qSnap, qId)}` : `试题 ID：${qId}`);
  }
  rc.sendJson(rc.res, result.status, { code: result.status, ...result });
});

const checkSelfDeactivateGuard = (rc, row, actor) => {
  if (String(row?.username || "").toLowerCase() === "admin") {
    return "系统初始超级管理员（admin）受永久保护，不可注销账号";
  }
  if ((actor.isSuperAdmin || row.role === "admin") && countActiveSuperAdmins(rc.dataDir) <= 1) {
    return "你是系统唯一剩余的超级管理员，请先在「组织与学员」中指定其他超级管理员后再申请注销";
  }
  return "";
};

router.get("/api/user/deactivation-policy", requireLoggedInUser, (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const row = getDb(rc.dataDir).prepare("SELECT id, username, role FROM users WHERE id = ?").get(rc.user.id);
  const blockReason = row ? checkSelfDeactivateGuard(rc, row, actor) : "";
  rc.sendJson(rc.res, 200, { code: 200, ...getDeactivationPolicy(rc.dataDir), canDeactivate: !blockReason, blockReason });
});

router.post("/api/user/deactivate", requireLoggedInUser, async (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const db = getDb(rc.dataDir);
  const row = db.prepare("SELECT id, username, nickname, group_name, role, password_hash FROM users WHERE id = ?").get(rc.user.id);
  if (!row) return rc.sendJson(rc.res, 404, { code: 404, msg: "账号不存在" });
  const guardMsg = checkSelfDeactivateGuard(rc, row, actor);
  if (guardMsg) return rc.sendJson(rc.res, 403, { code: 403, msg: guardMsg });
  const activeExam = db.prepare(
    "SELECT id FROM exam_sessions WHERE user_id = ? AND status = 'active' AND expires_at > datetime('now') LIMIT 1"
  ).get(row.id);
  if (activeExam) {
    return rc.sendJson(rc.res, 409, { code: 409, msg: "当前有正在进行的正式考试，请交卷后再申请注销" });
  }
  const body = await rc.readBody(rc.req);
  if (String(body?.confirmText || "").trim() !== "确认注销") {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "请准确输入「确认注销」以确认账号注销申请" });
  }
  const hasPassword = Boolean(row.password_hash);
  if (hasPassword) {
    const pwd = String(body?.password || "");
    if (!pwd) return rc.sendJson(rc.res, 400, { code: 400, msg: "请输入当前登录密码以完成身份核验" });
    const authRes = await rc.userStore.authenticateAsync({ username: row.username, password: pwd });
    if (authRes?.error) return rc.sendJson(rc.res, 403, { code: 403, msg: "当前登录密码不正确" });
  } else if (String(body?.confirmUsername || "").trim() !== row.username) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "输入的用户名与当前账号不一致" });
  }
  const out = requestAccountDeactivation(rc.dataDir, row, { ip: getClientIp(rc.req) });
  if (out.coolingDays === 0) {
    purgeExpiredDeactivations(rc.dataDir, rc.userStore, {
      onPurged: (rec) => rc.audit?.("user.self_delete", `${rec.nickname || rec.username} (${rec.username})`, `用户自助立即注销${rec.cooldownUntil ? `，重注册冷却至 ${rec.cooldownUntil}` : ""}`)
    });
    rc.res.setHeader("Set-Cookie", buildClearSessionCookie(rc.req));
    return rc.sendJson(rc.res, 200, {
      code: 200, ok: true, ...out, immediate: true,
      msg: `账号已立即注销并清除个人数据${out.cooldownDays > 0 ? `，原用户名 ${out.cooldownDays} 天内不可重新注册` : ""}`
    });
  }
  rc.audit?.("user.deactivate_request", `${row.nickname || row.username} (${row.username})`, `进入 ${out.coolingDays} 天注销冷静期，预计彻底注销：${out.scheduledAt}`);
  rc.res.setHeader("Set-Cookie", buildClearSessionCookie(rc.req));
  rc.sendJson(rc.res, 200, {
    code: 200, ok: true, ...out,
    msg: `注销申请已提交，账号已进入 ${out.coolingDays} 天冷静期（${out.scheduledAt.slice(0, 16)} 自动彻底注销）；期间重新登录可随时撤销`
  });
});

router.put("/api/admin/deactivations/policy", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const next = setDeactivationPolicy(rc.dataDir, { coolingDays: body?.coolingDays, cooldownDays: body?.cooldownDays });
  rc.audit?.("user.deactivate_policy", "账号注销策略", `注销冷静期：${next.coolingDays} 天 · 重注册冷却期：${next.cooldownDays} 天`);
  rc.sendJson(rc.res, 200, { code: 200, ok: true, ...next, msg: `已更新注销策略：冷静期 ${next.coolingDays} 天，重注册冷却 ${next.cooldownDays} 天` });
});

router.get("/api/admin/deactivations", requireSuperAdminMw, (rc) => {
  purgeExpiredDeactivations(rc.dataDir, rc.userStore, {
    onPurged: (rec) => rc.audit?.("user.self_delete", `${rec.nickname || rec.username} (${rec.username})`, `冷静期满系统自动彻底注销，重注册冷却至 ${rec.cooldownUntil}`)
  });
  const status = String(rc.url.searchParams.get("status") || "all");
  rc.sendJson(rc.res, 200, { code: 200, ...listAccountDeactivations(rc.dataDir, { status }) });
});

router.post("/api/admin/deactivations/:id/release-cooldown", requireSuperAdminMw, (rc) => {
  const out = releaseDeactivationCooldown(rc.dataDir, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.deactivate_release", `${out.record.nickname || out.record.username} (${out.record.username})`, "超管提前解除注销后重注册冷却期");
  rc.sendJson(rc.res, 200, { code: 200, ok: true, record: out.record, msg: "已解除该用户名的重注册冷却期" });
});

export const handleCoreRoutes = (req, res, url, ctx) => router.handle(req, res, url, ctx);

export { handleCoreRoutes as handle };
