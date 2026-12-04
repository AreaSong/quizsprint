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
import { ensureTrackedSession, handleUserLoginWithSecurity, handleUserRegisterWithSecurity } from "./security-guard.mjs";
import { getSecurityPolicy, validatePasswordByPolicy } from "./security-policy.mjs";
import { handleSecurityRoutes } from "./security-routes.mjs";
import { revokeOtherUserSessions, revokeSession } from "./session-store.mjs";
import { handleSiteRoutes } from "./site-routes.mjs";
import { buildPublicLeaderboard, handleStatsDetailRoutes } from "./stats-detail.mjs";
import { shanghaiDayCompact } from "./shanghai-time.mjs";
import { checkRemoteUpdate, getSystemStatus, getUpdateProbeSnapshot, pullRemoteUpdate } from "./system-updater.mjs";
import { listUsersPaged } from "./user-batch.mjs";

export const handleExtraRoutes = async (req, res, url, ctx) => {
  const { method, pathname } = { method: req.method || "GET", pathname: url.pathname };
  const { store, userStore, examStore, uploadsDir, readBody, sendJson, requireAdmin } = ctx;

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

  // 普通用户注册 / 登录 / 同步 / 统计
  if (method === "GET" && pathname === "/api/user/me") {
    const actor = getActorContext(req, userStore, ctx.dataDir);
    const tracked = ensureTrackedSession(ctx.dataDir, req, userStore);
    return sendJson(res, 200, {
      code: 200,
      user: actor.user,
      registrationMode: userStore.getRegistrationPolicy().mode
    }, tracked.setCookie ? { "Set-Cookie": tracked.setCookie } : {}), true;
  }
  if (method === "POST" && pathname === "/api/user/register") {
    handleUserRegisterWithSecurity(ctx.dataDir, req, res, await readBody(req), { userStore, sendJson });
    return true;
  }
  if (method === "POST" && pathname === "/api/user/login") {
    handleUserLoginWithSecurity(ctx.dataDir, req, res, await readBody(req), { userStore, sendJson });
    return true;
  }
  if (method === "POST" && pathname === "/api/user/logout") {
    const sid = getUserSessionIdFromRequest(req);
    if (sid) revokeSession(ctx.dataDir, sid);
    return sendJson(res, 200, { code: 200, ok: true }, { "Set-Cookie": buildClearUserCookie() }), true;
  }
  if (method === "GET" && pathname === "/api/user/progress") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "未登录用户" }), true;
    return sendJson(res, 200, { code: 200, progress: userStore.loadProgress(user.id) }), true;
  }
  if (method === "POST" && pathname === "/api/user/progress") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "未登录用户" }), true;
    const body = await readBody(req);
    const progress = userStore.saveBankProgress(user.id, body.bankId, body.bankData, body.dailyDelta);
    return sendJson(res, 200, { code: 200, progress }), true;
  }
  if (method === "GET" && pathname === "/api/user/eggs") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    return sendJson(res, 200, { code: 200, eggs: userStore.getEggs(user.id) }), true;
  }
  if (method === "POST" && pathname === "/api/user/eggs/sync") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const out = userStore.syncEggs(user.id, await readBody(req));
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "GET" && pathname === "/api/stats") {
    if (ctx.requireGuestAllowed && !ctx.requireGuestAllowed(req, res)) return true;
    const user = getUserFromRequest(req, userStore);
    const revealAll = isAdminRequest(req, userStore.getApiKey(), userStore);
    const orgId = url.searchParams.get("orgId") || "";
    const { days, hotWrongQuestions } = userStore.getStatsAndLeaderboard(user?.id || "", { revealAll });
    const scopedHot = (orgId && ctx.dataDir) ? getScopedHotWrongQuestions(ctx.dataDir, { orgId }) : null;
    const leaderboard = buildPublicLeaderboard(ctx.dataDir, user?.id || "", { revealAll, orgId });
    return sendJson(res, 200, {
      code: 200,
      days,
      leaderboard,
      hotWrongQuestions: scopedHot ?? hotWrongQuestions,
      orgs: ctx.dataDir ? listOrgsTree(ctx.dataDir) : []
    }), true;
  }
  if (await handleStatsDetailRoutes(req, res, url, ctx)) return true;
  if (method === "POST" && pathname === "/api/user/password") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const body = await readBody(req);
    const pwdCheck = validatePasswordByPolicy(ctx.dataDir, body?.newPassword, user.username);
    if (pwdCheck.error) return sendJson(res, 400, { code: 400, msg: pwdCheck.error }), true;
    const out = userStore.changePassword(user.id, body);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    revokeOtherUserSessions(ctx.dataDir, user.id, user.sessionId || "");
    const sesCfg = getSecurityPolicy(ctx.dataDir).sessions;
    const ttlMs = Math.max(1, (out.user?.role === "admin" ? sesCfg.adminSessionHours : sesCfg.studentSessionHours)) * 3600 * 1000;
    const isHttps = req.headers["x-forwarded-proto"] === "https";
    const headers = out.user ? { "Set-Cookie": buildUserCookie(createUserToken(out.user, { sessionId: user.sessionId || "", ttlMs }), isHttps, ttlMs) } : {};
    return sendJson(res, 200, { code: 200, msg: "密码修改成功" }, headers), true;
  }
  if (method === "GET" && pathname === "/api/user/submissions") {
    const user = getUserFromRequest(req, userStore);
    if (!user) {
      if (isAdminRequest(req, userStore.getApiKey(), userStore)) {
        return sendJson(res, 200, { code: 200, submissions: [] }), true;
      }
      return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    }
    return sendJson(res, 200, { code: 200, submissions: examStore.getUserSubmissions(user.id) }), true;
  }

  // 图片上传 & 题库合并
  if (method === "POST" && pathname === "/api/upload/image") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    const saved = saveDataUrlImage(uploadsDir, body.dataUrl);
    if (saved.error) return sendJson(res, 400, { code: 400, msg: saved.error }), true;
    return sendJson(res, 200, { code: 200, url: saved.url }), true;
  }
  if (method === "POST" && pathname === "/api/banks/merge") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    const out = store.mergeBanks(body);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    if (out.bank) {
      appendContentUpdate(ctx.dataDir, { category: "题库", title: `合并新建题库「${out.bank.name}」`, detail: `共收录 ${out.created || 0} 道题` });
      ctx.audit?.("bank.merge", out.bank.id, `合并新建「${out.bank.name}」(${out.created || 0} 题)`);
    }
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  // Excel / Word 导入与导出
  if (method === "GET" && pathname === "/api/template.xlsx") {
    const buf = buildExcelTemplateBuffer();
    res.writeHead(200, applySecurityHeaders({
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("quizsprint-template.xlsx")}`
    }));
    res.end(buf);
    return true;
  }
  const excelExportMatch = pathname.match(/^\/api\/banks\/([^/]+)\/export\.xlsx$/);
  if (excelExportMatch && method === "GET") {
    if (!requireLoggedIn()) return true;
    const bank = store.getBank(decodeURIComponent(excelExportMatch[1]));
    if (!bank) return sendJson(res, 404, { code: 404, msg: "题库不存在" }), true;
    const bankPwd = url.searchParams.get("pwd") || req.headers["x-bank-password"] || "";
    if (bank.password && bankPwd !== bank.password && !isAdminRequest(req, userStore.getApiKey(), userStore)) {
      return sendJson(res, 403, { code: 403, locked: true, msg: "该题库已加密，请输入访问密码" }), true;
    }
    const buf = exportBankToExcelBuffer(store.loadBankQuestions(bank.id));
    res.writeHead(200, applySecurityHeaders({
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${bank.name}.xlsx`)}`
    }));
    res.end(buf);
    return true;
  }
  const docParseMatch = pathname.match(/^\/api\/parse\/(word|excel)$/);
  if (docParseMatch && method === "POST") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    const parsed = docParseMatch[1] === "word"
      ? await parseWordBase64(body.base64, { chapter: body.chapter || "" }, { uploadsDir })
      : parseExcelBase64(body.base64, { chapter: body.chapter || "" });
    return sendJson(res, 200, { code: 200, ...parsed }), true;
  }

  // API Key 管理（供外部脚本直接 CRUD 调用）
  if (method === "GET" && pathname === "/api/admin/apikey") {
    if (!requireAdmin(req, res)) return true;
    return sendJson(res, 200, { code: 200, apiKey: userStore.getApiKey() }), true;
  }
  if (method === "POST" && pathname === "/api/admin/apikey") {
    if (!requireAdmin(req, res)) return true;
    const next = userStore.rotateApiKey();
    if (next?.error) return sendJson(res, 400, { code: 400, msg: next.error }), true;
    ctx.audit?.("apikey.rotate", "api_key", "重置外部 CRUD API 密钥");
    return sendJson(res, 200, { code: 200, apiKey: next }), true;
  }

  if (await handleAiExamRoutes(req, res, url, ctx, { requireLoggedIn, pickLocalAiConfig })) return true;

  // 管理员系统状态与 Git 在线更新
  if (method === "GET" && pathname === "/api/admin/system/status") {
    if (!requireAdmin(req, res)) return true;
    const st = await getSystemStatus(ctx.repoDir);
    return sendJson(res, 200, { code: 200, ...st, updateProbe: getUpdateProbeSnapshot(ctx.repoDir) }), true;
  }
  if (method === "POST" && pathname === "/api/admin/system/check-update") {
    if (!requireAdmin(req, res)) return true;
    try {
      const checked = await checkRemoteUpdate(ctx.repoDir);
      return sendJson(res, 200, { code: 200, ...checked, updateProbe: getUpdateProbeSnapshot(ctx.repoDir) }), true;
    } catch (err) {
      return sendJson(res, 500, { code: 500, msg: err instanceof Error ? err.message : "检查更新失败" }), true;
    }
  }
  if (method === "POST" && pathname === "/api/admin/system/update") {
    if (!requireAdmin(req, res)) return true;
    try {
      const body = await readBody(req).catch(() => ({}));
      const out = await pullRemoteUpdate(ctx.repoDir);
      if (out.error) return sendJson(res, 409, { code: 409, msg: out.error }), true;
      const restarting = Boolean(out.updated && body?.autoRestart);
      if (restarting) {
        ctx.audit?.("system.update", out.afterCommit || "", "拉取更新并自动重启");
        sendJson(res, 200, { code: 200, ...out, restarting: true });
        ctx.onRequestRestart?.();
        return true;
      }
      return sendJson(res, 200, { code: 200, ...out, restarting: false }), true;
    } catch (err) {
      return sendJson(res, 500, { code: 500, msg: err instanceof Error ? err.message : "拉取更新失败" }), true;
    }
  }
  if (method === "POST" && pathname === "/api/admin/system/restart") {
    if (!requireAdmin(req, res)) return true;
    ctx.audit?.("system.restart", "server", "管理员手动触发优雅重启");
    sendJson(res, 200, { code: 200, restarting: true, msg: "正在优雅重启服务，请稍候..." });
    ctx.onRequestRestart?.();
    return true;
  }
  if (method === "GET" && pathname === "/api/admin/backup.db") {
    if (!requireAdmin(req, res)) return true;
    const dbPath = path.join(ctx.dataDir || "", "question-bank.db");
    if (!fs.existsSync(dbPath)) return sendJson(res, 404, { code: 404, msg: "数据库文件不存在" }), true;
    const day = shanghaiDayCompact();
    const buf = createBackupBuffer(ctx.dataDir);
    res.writeHead(200, applySecurityHeaders({
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="quizsprint-backup-${day}.db"`
    }));
    res.end(buf);
    return true;
  }
  if (method === "GET" && pathname === "/api/admin/db/stats") {
    if (!requireAdmin(req, res)) return true;
    return sendJson(res, 200, { code: 200, ...getDatabaseStats(ctx.dataDir, uploadsDir) }), true;
  }
  if (method === "POST" && pathname === "/api/admin/db/maintain") {
    if (!requireAdmin(req, res)) return true;
    const out = maintainDatabase(ctx.dataDir, uploadsDir);
    ctx.audit?.("db.maintain", "question-bank.db", `清理图片 ${out.removedImages}，孤立进度 ${out.removedProgress}`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "GET" && pathname === "/api/admin/registration") {
    if (!requireAdmin(req, res)) return true;
    return sendJson(res, 200, { code: 200, ...userStore.getRegistrationPolicy() }), true;
  }
  if (method === "PUT" && pathname === "/api/admin/registration") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    const out = userStore.setRegistrationPolicy(body);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("registration.update", out.mode);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "GET" && pathname === "/api/admin/users") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const lastMap = actor.isSuperAdmin ? getLatestLoginByUserMap(ctx.dataDir) : {};
    if (url.searchParams.has("page") || url.searchParams.has("paged")) {
      const paged = listUsersPaged(getDb(ctx.dataDir), {
        page: url.searchParams.get("page") || 1,
        pageSize: url.searchParams.get("pageSize") || 30,
        role: url.searchParams.get("role") || "",
        orgId: url.searchParams.get("orgId") || "",
        keyword: url.searchParams.get("kw") || "",
        allowedOrgSet: actor.isSuperAdmin ? null : actor.manageableSet,
        lastMap
      });
      return sendJson(res, 200, { code: 200, ...paged }), true;
    }
    const allUsers = userStore.listUsers();
    const visible = actor.isSuperAdmin
      ? allUsers
      : allUsers.filter((u) => u.role !== "admin" && u.orgId && actor.manageableSet.has(u.orgId));
    const users = visible.map((u) => ({ ...u, lastLogin: lastMap[u.id] || null }));
    return sendJson(res, 200, { code: 200, users }), true;
  }
  if (method === "POST" && pathname === "/api/admin/users") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const body = await readBody(req);
    const orgChk = validateScopedUserOrgInput(actor, ctx.dataDir, body);
    if (orgChk.error) return sendJson(res, 403, { code: 403, msg: orgChk.error }), true;
    const out = userStore.register({
      username: body.username,
      password: body.password,
      nickname: body.nickname,
      ...(body.orgId !== undefined ? { orgId: body.orgId } : { groupName: body.groupName || "" }),
      role: actor.isSuperAdmin && body.role === "admin" ? "admin" : "student",
      mustChangePassword: body.mustChangePassword !== false
    });
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("user.create", out.user.username, `角色 ${out.user.role}${out.user.groupName ? ` · ${out.user.groupName}` : ""}`);
    return sendJson(res, 200, { code: 200, user: out.user }), true;
  }
  const userPwdMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/password$/);
  if (userPwdMatch && method === "POST") {
    const uid = decodeURIComponent(userPwdMatch[1]);
    if (!guardScopedUser(req, res, ctx, uid)) return true;
    const body = await readBody(req);
    const out = userStore.adminResetPassword(uid, body.newPassword, Boolean(body.mustChangePassword));
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("user.password_reset", uid);
    return sendJson(res, 200, { code: 200, msg: "密码已重置" }), true;
  }
  const userRoleMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/role$/);
  if (userRoleMatch && method === "PUT") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    const out = userStore.adminUpdateRole(decodeURIComponent(userRoleMatch[1]), body.role);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("user.role", decodeURIComponent(userRoleMatch[1]), `变更为 ${out.role}`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  const userDelMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (userDelMatch && method === "DELETE") {
    const uid = decodeURIComponent(userDelMatch[1]);
    const actor = guardScopedUser(req, res, ctx, uid);
    if (!actor) return true;
    const out = userStore.adminDeleteUser(uid, actor.user?.id || "");
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("user.delete", uid);
    return sendJson(res, 200, { code: 200, ok: true }), true;
  }

  // B 端在线考试
  if (await handleExamRoutes(req, res, url, ctx, { requireLoggedIn })) return true;

  // 科目管理接口
  if (method === "GET" && pathname === "/api/subjects") {
    if (ctx.requireGuestAllowed && !ctx.requireGuestAllowed(req, res)) return true;
    return sendJson(res, 200, { code: 200, subjects: store.listSubjects() }), true;
  }
  if (method === "POST" && pathname === "/api/subjects") {
    if (!requireAdmin(req, res)) return true;
    const out = store.createSubject(await readBody(req));
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, subject: out.subject }), true;
  }
  const subjectMatch = pathname.match(/^\/api\/subjects\/([^/]+)$/);
  if (subjectMatch) {
    const subjectId = decodeURIComponent(subjectMatch[1]);
    if (method === "PUT") {
      if (!requireAdmin(req, res)) return true;
      const out = store.updateSubject(subjectId, await readBody(req));
      if (out.error) {
        const st = out.error.includes("不存在") ? 404 : 400;
        return sendJson(res, st, { code: st, msg: out.error }), true;
      }
      return sendJson(res, 200, { code: 200, subject: out.subject }), true;
    }
    if (method === "DELETE") {
      if (!requireAdmin(req, res)) return true;
      const out = store.deleteSubject(subjectId);
      if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
      return sendJson(res, 200, { code: 200, ok: true }), true;
    }
  }

  if (await handleSecurityRoutes(req, res, url, ctx)) return true;
  if (await handleSiteRoutes(req, res, url, ctx)) return true;
  if (await handleAdminCrudRoutes(req, res, url, ctx)) return true;

  return false;
};
