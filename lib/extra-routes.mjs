import fs from "node:fs";
import path from "node:path";
import { handleAiExamRoutes } from "./ai-exam-routes.mjs";
import {
  buildClearUserCookie,
  buildUserCookie,
  createUserToken,
  getUserFromRequest,
  getUserSessionIdFromRequest,
  isAdminRequest
} from "./auth.mjs";
import {
  buildExcelTemplateBuffer,
  exportBankToExcelBuffer,
  parseExcelBase64,
  parseWordBase64
} from "./doc-import.mjs";
import { handleExamRoutes } from "./exam-routes.mjs";
import { saveDataUrlImage } from "./fs-utils.mjs";
import { handleAdminCrudRoutes } from "./admin-crud-routes.mjs";
import { createBackupBuffer, getDatabaseStats, getDb, maintainDatabase } from "./db.mjs";
import { applySecurityHeaders } from "./http-guard.mjs";
import { getScopedHotWrongQuestions } from "./learning-crud.mjs";
import { getLatestLoginByUserMap } from "./login-log.mjs";
import { appendContentUpdate } from "./site-store.mjs";
import { getActorContext, guardScopedUser, requireOrgAdminOrSuper, validateScopedUserOrgInput } from "./org-auth.mjs";
import { listOrgsTree } from "./org-store.mjs";
import { createRouter, requireSuperAdminMw, requireUserMw } from "./router.mjs";
import { ensureTrackedSession, handleUserLoginWithSecurity, handleUserRegisterWithSecurity } from "./security-guard.mjs";
import { getSecurityPolicy, validatePasswordByPolicy } from "./security-policy.mjs";
import { handleSecurityRoutes } from "./security-routes.mjs";
import { revokeOtherUserSessions, revokeSession } from "./session-store.mjs";
import { handleSiteRoutes } from "./site-routes.mjs";
import { buildPublicLeaderboard, handleStatsDetailRoutes } from "./stats-detail.mjs";
import { shanghaiDayCompact } from "./shanghai-time.mjs";
import { checkRemoteUpdate, getSystemStatus, getUpdateProbeSnapshot, pullRemoteUpdate } from "./system-updater.mjs";
import { listUsersPaged } from "./user-batch.mjs";

const requireLoggedInUser = requireUserMw(getUserFromRequest);

const requireProgressUser = (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  if (!user) {
    rc.sendJson(rc.res, 401, { code: 401, msg: "未登录用户" });
    return false;
  }
  rc.user = user;
  return true;
};

const requireLoggedInMw = (rc) => Boolean(rc.requireLoggedIn());

const requireGuestMw = (rc) => !rc.requireGuestAllowed || Boolean(rc.requireGuestAllowed(rc.req, rc.res));

const requireOrgActorMw = (rc) => {
  const actor = requireOrgAdminOrSuper(rc.req, rc.res, rc);
  if (!actor) return false;
  rc.actor = actor;
  return true;
};

const router = createRouter();

// 普通用户注册 / 登录 / 同步 / 统计
router.get("/api/user/me", (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const tracked = ensureTrackedSession(rc.dataDir, rc.req, rc.userStore);
  rc.sendJson(rc.res, 200, {
    code: 200,
    user: actor.user,
    registrationMode: rc.userStore.getRegistrationPolicy().mode
  }, tracked.setCookie ? { "Set-Cookie": tracked.setCookie } : {});
});

router.post("/api/user/register", async (rc) => {
  handleUserRegisterWithSecurity(rc.dataDir, rc.req, rc.res, await rc.readBody(rc.req), { userStore: rc.userStore, sendJson: rc.sendJson });
});

router.post("/api/user/login", async (rc) => {
  handleUserLoginWithSecurity(rc.dataDir, rc.req, rc.res, await rc.readBody(rc.req), { userStore: rc.userStore, sendJson: rc.sendJson });
});

router.post("/api/user/logout", (rc) => {
  const sid = getUserSessionIdFromRequest(rc.req);
  if (sid) revokeSession(rc.dataDir, sid);
  rc.sendJson(rc.res, 200, { code: 200, ok: true }, { "Set-Cookie": buildClearUserCookie() });
});

router.get("/api/user/progress", requireProgressUser, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, progress: rc.userStore.loadProgress(rc.user.id) });
});

router.post("/api/user/progress", requireProgressUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const progress = rc.userStore.saveBankProgress(rc.user.id, body.bankId, body.bankData, body.dailyDelta);
  rc.sendJson(rc.res, 200, { code: 200, progress });
});

router.get("/api/user/eggs", requireLoggedInUser, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, eggs: rc.userStore.getEggs(rc.user.id) });
});

router.post("/api/user/eggs/sync", requireLoggedInUser, async (rc) => {
  const out = rc.userStore.syncEggs(rc.user.id, await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/stats", requireGuestMw, (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  const revealAll = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const orgId = rc.url.searchParams.get("orgId") || "";
  const { days, hotWrongQuestions } = rc.userStore.getStatsAndLeaderboard(user?.id || "", { revealAll });
  const scopedHot = (orgId && rc.dataDir) ? getScopedHotWrongQuestions(rc.dataDir, { orgId }) : null;
  const leaderboard = buildPublicLeaderboard(rc.dataDir, user?.id || "", { revealAll, orgId });
  rc.sendJson(rc.res, 200, {
    code: 200,
    days,
    leaderboard,
    hotWrongQuestions: scopedHot ?? hotWrongQuestions,
    orgs: rc.dataDir ? listOrgsTree(rc.dataDir) : []
  });
});

router.post("/api/user/password", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const pwdCheck = validatePasswordByPolicy(rc.dataDir, body?.newPassword, rc.user.username);
  if (pwdCheck.error) return rc.sendJson(rc.res, 400, { code: 400, msg: pwdCheck.error });
  const out = rc.userStore.changePassword(rc.user.id, body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  revokeOtherUserSessions(rc.dataDir, rc.user.id, rc.user.sessionId || "");
  const sesCfg = getSecurityPolicy(rc.dataDir).sessions;
  const ttlMs = Math.max(1, (out.user?.role === "admin" ? sesCfg.adminSessionHours : sesCfg.studentSessionHours)) * 3600 * 1000;
  const isHttps = rc.req.headers["x-forwarded-proto"] === "https";
  const headers = out.user ? { "Set-Cookie": buildUserCookie(createUserToken(out.user, { sessionId: rc.user.sessionId || "", ttlMs }), isHttps, ttlMs) } : {};
  rc.sendJson(rc.res, 200, { code: 200, msg: "密码修改成功" }, headers);
});

router.get("/api/user/submissions", (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  if (!user) {
    if (isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore)) {
      return rc.sendJson(rc.res, 200, { code: 200, submissions: [] });
    }
    return rc.sendJson(rc.res, 401, { code: 401, msg: "请先登录账号" });
  }
  rc.sendJson(rc.res, 200, { code: 200, submissions: rc.examStore.getUserSubmissions(user.id) });
});

// 图片上传 & 题库合并
router.post("/api/upload/image", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const saved = saveDataUrlImage(rc.uploadsDir, body.dataUrl);
  if (saved.error) return rc.sendJson(rc.res, 400, { code: 400, msg: saved.error });
  rc.sendJson(rc.res, 200, { code: 200, url: saved.url });
});

router.post("/api/banks/merge", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = rc.store.mergeBanks(body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  if (out.bank) {
    appendContentUpdate(rc.dataDir, { category: "题库", title: `合并新建题库「${out.bank.name}」`, detail: `共收录 ${out.created || 0} 道题` });
    rc.audit?.("bank.merge", out.bank.id, `合并新建「${out.bank.name}」(${out.created || 0} 题)`);
  }
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// Excel / Word 导入与导出
router.get("/api/template.xlsx", (rc) => {
  const buf = buildExcelTemplateBuffer();
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("quizsprint-template.xlsx")}`
  }));
  rc.res.end(buf);
});

router.get("/api/banks/:bankId/export.xlsx", requireLoggedInMw, (rc) => {
  const bank = rc.store.getBank(rc.params.bankId);
  if (!bank) return rc.sendJson(rc.res, 404, { code: 404, msg: "题库不存在" });
  const bankPwd = rc.url.searchParams.get("pwd") || rc.req.headers["x-bank-password"] || "";
  if (bank.password && bankPwd !== bank.password && !isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore)) {
    return rc.sendJson(rc.res, 403, { code: 403, locked: true, msg: "该题库已加密，请输入访问密码" });
  }
  const buf = exportBankToExcelBuffer(rc.store.loadBankQuestions(bank.id));
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${bank.name}.xlsx`)}`
  }));
  rc.res.end(buf);
});

router.post("/api/parse/word", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const parsed = await parseWordBase64(body.base64, { chapter: body.chapter || "" }, { uploadsDir: rc.uploadsDir });
  rc.sendJson(rc.res, 200, { code: 200, ...parsed });
});

router.post("/api/parse/excel", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const parsed = parseExcelBase64(body.base64, { chapter: body.chapter || "" });
  rc.sendJson(rc.res, 200, { code: 200, ...parsed });
});

// API Key 管理（供外部脚本直接 CRUD 调用）
router.get("/api/admin/apikey", requireSuperAdminMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, apiKey: rc.userStore.getApiKey() });
});

router.post("/api/admin/apikey", requireSuperAdminMw, (rc) => {
  const next = rc.userStore.rotateApiKey();
  if (next?.error) return rc.sendJson(rc.res, 400, { code: 400, msg: next.error });
  rc.audit?.("apikey.rotate", "api_key", "重置外部 CRUD API 密钥");
  rc.sendJson(rc.res, 200, { code: 200, apiKey: next });
});

// 管理员系统状态与 Git 在线更新
router.get("/api/admin/system/status", requireSuperAdminMw, async (rc) => {
  const st = await getSystemStatus(rc.repoDir);
  rc.sendJson(rc.res, 200, { code: 200, ...st, updateProbe: getUpdateProbeSnapshot(rc.repoDir) });
});

router.post("/api/admin/system/check-update", requireSuperAdminMw, async (rc) => {
  try {
    const checked = await checkRemoteUpdate(rc.repoDir);
    rc.sendJson(rc.res, 200, { code: 200, ...checked, updateProbe: getUpdateProbeSnapshot(rc.repoDir) });
  } catch (err) {
    rc.sendJson(rc.res, 500, { code: 500, msg: err instanceof Error ? err.message : "检查更新失败" });
  }
});

router.post("/api/admin/system/update", requireSuperAdminMw, async (rc) => {
  try {
    const body = await rc.readBody(rc.req).catch(() => ({}));
    const out = await pullRemoteUpdate(rc.repoDir);
    if (out.error) return rc.sendJson(rc.res, 409, { code: 409, msg: out.error });
    const restarting = Boolean(out.updated && body?.autoRestart);
    if (restarting) {
      rc.audit?.("system.update", out.afterCommit || "", "拉取更新并自动重启");
      rc.sendJson(rc.res, 200, { code: 200, ...out, restarting: true });
      rc.onRequestRestart?.();
      return;
    }
    rc.sendJson(rc.res, 200, { code: 200, ...out, restarting: false });
  } catch (err) {
    rc.sendJson(rc.res, 500, { code: 500, msg: err instanceof Error ? err.message : "拉取更新失败" });
  }
});

router.post("/api/admin/system/restart", requireSuperAdminMw, (rc) => {
  rc.audit?.("system.restart", "server", "管理员手动触发优雅重启");
  rc.sendJson(rc.res, 200, { code: 200, restarting: true, msg: "正在优雅重启服务，请稍候..." });
  rc.onRequestRestart?.();
});

router.get("/api/admin/backup.db", requireSuperAdminMw, (rc) => {
  const dbPath = path.join(rc.dataDir || "", "question-bank.db");
  if (!fs.existsSync(dbPath)) return rc.sendJson(rc.res, 404, { code: 404, msg: "数据库文件不存在" });
  const day = shanghaiDayCompact();
  const buf = createBackupBuffer(rc.dataDir);
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="quizsprint-backup-${day}.db"`
  }));
  rc.res.end(buf);
});

router.get("/api/admin/db/stats", requireSuperAdminMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, ...getDatabaseStats(rc.dataDir, rc.uploadsDir) });
});

router.post("/api/admin/db/maintain", requireSuperAdminMw, (rc) => {
  const out = maintainDatabase(rc.dataDir, rc.uploadsDir);
  rc.audit?.("db.maintain", "question-bank.db", `清理图片 ${out.removedImages}，孤立进度 ${out.removedProgress}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/registration", requireSuperAdminMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, ...rc.userStore.getRegistrationPolicy() });
});

router.put("/api/admin/registration", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = rc.userStore.setRegistrationPolicy(body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("registration.update", out.mode);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// 用户管理
router.get("/api/admin/users", requireOrgActorMw, (rc) => {
  const { actor } = rc;
  const lastMap = actor.isSuperAdmin ? getLatestLoginByUserMap(rc.dataDir) : {};
  if (rc.url.searchParams.has("page") || rc.url.searchParams.has("paged")) {
    const paged = listUsersPaged(getDb(rc.dataDir), {
      page: rc.url.searchParams.get("page") || 1,
      pageSize: rc.url.searchParams.get("pageSize") || 30,
      role: rc.url.searchParams.get("role") || "",
      orgId: rc.url.searchParams.get("orgId") || "",
      keyword: rc.url.searchParams.get("kw") || "",
      allowedOrgSet: actor.isSuperAdmin ? null : actor.manageableSet,
      lastMap
    });
    return rc.sendJson(rc.res, 200, { code: 200, ...paged });
  }
  const allUsers = rc.userStore.listUsers();
  const visible = actor.isSuperAdmin
    ? allUsers
    : allUsers.filter((u) => u.role !== "admin" && u.orgId && actor.manageableSet.has(u.orgId));
  const users = visible.map((u) => ({ ...u, lastLogin: lastMap[u.id] || null }));
  rc.sendJson(rc.res, 200, { code: 200, users });
});

router.post("/api/admin/users", requireOrgActorMw, async (rc) => {
  const { actor } = rc;
  const body = await rc.readBody(rc.req);
  const orgChk = validateScopedUserOrgInput(actor, rc.dataDir, body);
  if (orgChk.error) return rc.sendJson(rc.res, 403, { code: 403, msg: orgChk.error });
  const out = rc.userStore.register({
    username: body.username,
    password: body.password,
    nickname: body.nickname,
    ...(body.orgId !== undefined ? { orgId: body.orgId } : { groupName: body.groupName || "" }),
    role: actor.isSuperAdmin && body.role === "admin" ? "admin" : "student",
    mustChangePassword: body.mustChangePassword !== false
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.create", out.user.username, `角色 ${out.user.role}${out.user.groupName ? ` · ${out.user.groupName}` : ""}`);
  rc.sendJson(rc.res, 200, { code: 200, user: out.user });
});

router.post("/api/admin/users/:uid/password", async (rc) => {
  const { uid } = rc.params;
  if (!guardScopedUser(rc.req, rc.res, rc, uid)) return;
  const body = await rc.readBody(rc.req);
  const out = rc.userStore.adminResetPassword(uid, body.newPassword, Boolean(body.mustChangePassword));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.password_reset", uid);
  rc.sendJson(rc.res, 200, { code: 200, msg: "密码已重置" });
});

router.put("/api/admin/users/:uid/role", requireSuperAdminMw, async (rc) => {
  const { uid } = rc.params;
  const body = await rc.readBody(rc.req);
  const out = rc.userStore.adminUpdateRole(uid, body.role);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.role", uid, `变更为 ${out.role}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/admin/users/:uid", (rc) => {
  const { uid } = rc.params;
  const actor = guardScopedUser(rc.req, rc.res, rc, uid);
  if (!actor) return;
  const out = rc.userStore.adminDeleteUser(uid, actor.user?.id || "");
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.delete", uid);
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

// 科目管理接口
router.get("/api/subjects", requireGuestMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, subjects: rc.store.listSubjects() });
});

router.post("/api/subjects", requireSuperAdminMw, async (rc) => {
  const out = rc.store.createSubject(await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, subject: out.subject });
});

router.put("/api/subjects/:subjectId", requireSuperAdminMw, async (rc) => {
  const out = rc.store.updateSubject(rc.params.subjectId, await rc.readBody(rc.req));
  if (out.error) {
    const st = out.error.includes("不存在") ? 404 : 400;
    return rc.sendJson(rc.res, st, { code: st, msg: out.error });
  }
  rc.sendJson(rc.res, 200, { code: 200, subject: out.subject });
});

router.delete("/api/subjects/:subjectId", requireSuperAdminMw, (rc) => {
  const out = rc.store.deleteSubject(rc.params.subjectId);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

export const handleExtraRoutes = async (req, res, url, ctx) => {
  const { userStore, sendJson } = ctx;

  const requireLoggedIn = () => {
    if (getUserFromRequest(req, userStore) || isAdminRequest(req, userStore.getApiKey(), userStore)) return true;
    sendJson(res, 401, { code: 401, msg: "请先登录账号后再进行操作" });
    return false;
  };

  const pickLocalAiConfig = (body) => {
    const cfg = body?.aiConfig || {};
    return {
      baseUrl: String(cfg.baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, ""),
      apiKey: String(cfg.apiKey || "").trim(),
      model: String(cfg.model || "gpt-4o-mini").trim(),
      allowPrivate: isAdminRequest(req, userStore.getApiKey(), userStore) || process.env.ALLOW_LOCAL_AI === "1"
    };
  };

  if (await router.handle(req, res, url, { ...ctx, requireLoggedIn })) return true;
  if (await handleStatsDetailRoutes(req, res, url, ctx)) return true;
  if (await handleAiExamRoutes(req, res, url, ctx, { requireLoggedIn, pickLocalAiConfig })) return true;
  if (await handleExamRoutes(req, res, url, ctx, { requireLoggedIn })) return true;
  if (await handleSecurityRoutes(req, res, url, ctx)) return true;
  if (await handleSiteRoutes(req, res, url, ctx)) return true;
  if (await handleAdminCrudRoutes(req, res, url, ctx)) return true;

  return false;
};
