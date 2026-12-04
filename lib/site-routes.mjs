import fs from "node:fs";
import { listAuditLogs } from "./audit.mjs";
import { isAdminRequest, buildUserCookie, createUserToken, getUserFromRequest } from "./auth.mjs";
import {
  deleteAutoBackupFile,
  getAutoBackupConfig,
  getAutoBackupFile,
  listAutoBackups,
  reloadAutoBackupScheduler,
  runAutoBackup,
  saveAutoBackupConfig
} from "./auto-backup.mjs";
import { createFullBackupBundleBuffer, restoreDatabaseFromBuffer } from "./db-restore.mjs";
import { clearServerErrors, listServerErrors } from "./error-tracker.mjs";
import {
  clearFeedback,
  countUnreadFeedback,
  createFeedback,
  deleteFeedback,
  getFeedbackById,
  listFeedback,
  listUserFeedback,
  updateFeedback
} from "./feedback-store.mjs";
import { applySecurityHeaders, createRateLimiter, getClientIp } from "./http-guard.mjs";
import { attachOrgMetaToUsers } from "./org-store.mjs";
import { getDb } from "./db.mjs";
import { clearLoginLogs, listLoginLogs, recordLoginEvent } from "./login-log.mjs";
import { getSecurityPolicy } from "./security-policy.mjs";
import { ensureTrackedSession } from "./security-guard.mjs";
import { shanghaiDayCompact } from "./shanghai-time.mjs";
import {
  appendContentUpdate,
  completeInitialSetup,
  deleteContentUpdate,
  exportUserProgressBundle,
  getSiteConfig,
  getUserSeenUpdateIds,
  importUserProgressBundle,
  listContentUpdates,
  markUserSeenUpdates,
  needsInitialSetup,
  saveSiteConfig
} from "./site-store.mjs";
import { APP_VERSION, readChangelogPreview } from "./version.mjs";

const feedbackLimiter = createRateLimiter({
  max: process.env.NODE_ENV === "test" ? 120 : 12,
  windowMs: 5 * 60 * 1000
});

const handleFeedbackRoutes = async (req, res, url, ctx) => {
  const { userStore, readBody, sendJson, requireAdmin } = ctx;
  const method = req.method || "GET";
  const pathname = url.pathname;

  if (method === "POST" && pathname === "/api/feedback") {
    const ip = getClientIp(req);
    const curUser = getUserFromRequest(req, userStore);
    const admin = isAdminRequest(req, userStore.getApiKey(), userStore);
    const siteCfg = getSiteConfig(ctx.dataDir);
    if (siteCfg.allowGuestBrowse === false && !curUser && !admin) {
      return sendJson(res, 401, { code: 401, msg: "当前站点仅限登录用户提交反馈，请先登录账号" }), true;
    }
    const rl = feedbackLimiter.check(`fb:${curUser?.id || ip}`);
    if (!rl.allowed) {
      return sendJson(res, 429, { code: 429, msg: `提交过于频繁，请 ${rl.retryAfterSec} 秒后再试` }), true;
    }
    const body = await readBody(req);
    let userMeta = { userId: "", username: "", nickname: "", orgPath: "" };
    if (curUser) {
      const full = userStore.getUserById(curUser.id);
      const enriched = full ? attachOrgMetaToUsers(getDb(ctx.dataDir), [full])[0] : null;
      userMeta = {
        userId: curUser.id,
        username: enriched?.username || curUser.username || "",
        nickname: enriched?.nickname || curUser.nickname || "",
        orgPath: enriched?.orgPath || enriched?.groupName || ""
      };
    } else if (admin) {
      userMeta = { userId: "admin_key", username: "admin", nickname: "管理员", orgPath: "" };
    }
    const out = createFeedback(ctx.dataDir, {
      kind: body?.kind,
      content: body?.content,
      guestName: curUser || admin ? "" : body?.guestName,
      route: body?.route,
      diagnosticReport: body?.diagnosticReport,
      ...userMeta,
      ip
    });
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, item: out.item, msg: "已成功发送给管理员" }), true;
  }

  if (method === "GET" && pathname === "/api/user/feedback") {
    const curUser = getUserFromRequest(req, userStore);
    if (!curUser) return sendJson(res, 401, { code: 401, msg: "请先登录账号后再查看个人反馈记录" }), true;
    const items = listUserFeedback(ctx.dataDir, curUser.id, Number(url.searchParams.get("limit") || 30));
    return sendJson(res, 200, { code: 200, items }), true;
  }

  if (method === "GET" && pathname === "/api/admin/feedback") {
    if (!requireAdmin(req, res)) return true;
    const out = listFeedback(ctx.dataDir, {
      status: url.searchParams.get("status") || "",
      kind: url.searchParams.get("kind") || "",
      q: url.searchParams.get("q") || "",
      limit: Number(url.searchParams.get("limit") || 80)
    });
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  if (method === "DELETE" && pathname === "/api/admin/feedback") {
    if (!requireAdmin(req, res)) return true;
    const scope = url.searchParams.get("scope") === "all" ? "all" : "resolved";
    const out = clearFeedback(ctx.dataDir, scope);
    ctx.audit?.("feedback.clear", scope, `清理 ${out.removed} 条用户反馈`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }

  const fbMatch = pathname.match(/^\/api\/admin\/feedback\/([^/]+)$/);
  if (!fbMatch) return false;
  if (!requireAdmin(req, res)) return true;
  const fbId = decodeURIComponent(fbMatch[1]);
  if (method === "GET") {
    const item = getFeedbackById(ctx.dataDir, fbId);
    if (!item) return sendJson(res, 404, { code: 404, msg: "反馈记录不存在" }), true;
    return sendJson(res, 200, { code: 200, item }), true;
  }
  if (method === "PATCH") {
    const out = updateFeedback(ctx.dataDir, fbId, await readBody(req));
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "DELETE") {
    const out = deleteFeedback(ctx.dataDir, fbId);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("feedback.delete", fbId);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  return false;
};

const sendAttachment = (res, filename, buf, contentType = "application/octet-stream") => {
  res.writeHead(200, applySecurityHeaders({
    "Content-Type": contentType,
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
  }));
  res.end(buf);
};

const handleUserProgressTransfer = async (req, res, pathname, ctx) => {
  const { userStore, readBody, sendJson } = ctx;
  const method = req.method || "GET";
  if (method === "GET" && pathname === "/api/user/progress/export") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const bundle = exportUserProgressBundle(userStore, user);
    const day = shanghaiDayCompact();
    sendAttachment(res, `quizsprint-progress-${user.username}-${day}.json`, `${JSON.stringify(bundle, null, 2)}\n`, "application/json; charset=utf-8");
    return true;
  }
  if (method === "POST" && pathname === "/api/user/progress/import") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const out = importUserProgressBundle(ctx.dataDir, userStore, user, await readBody(req));
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  return false;
};

const handleBackupBundleRoutes = async (req, res, pathname, ctx) => {
  const { uploadsDir, readBody, sendJson, requireAdmin } = ctx;
  const method = req.method || "GET";
  if (method === "GET" && pathname === "/api/admin/backup/full") {
    if (!requireAdmin(req, res)) return true;
    const day = shanghaiDayCompact();
    sendAttachment(res, `quizsprint-full-${day}.qsbak`, createFullBackupBundleBuffer(ctx.dataDir, uploadsDir));
    return true;
  }
  if (method === "GET" && pathname === "/api/admin/backups") {
    if (!requireAdmin(req, res)) return true;
    const { config, resolvedDir } = getAutoBackupConfig(ctx.dataDir);
    return sendJson(res, 200, { code: 200, config, resolvedDir, backups: listAutoBackups(ctx.dataDir, resolvedDir) }), true;
  }
  if (method === "PUT" && pathname === "/api/admin/backups/config") {
    if (!requireAdmin(req, res)) return true;
    const out = saveAutoBackupConfig(ctx.dataDir, await readBody(req));
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    reloadAutoBackupScheduler(ctx.dataDir, uploadsDir);
    ctx.audit?.("backup.config", out.resolvedDir, `${out.config.enabled ? `每 ${out.config.intervalHours}h` : "已停用"} · 保留 ${out.config.keepCount} 份`);
    return sendJson(res, 200, { code: 200, ...out, backups: listAutoBackups(ctx.dataDir, out.resolvedDir) }), true;
  }
  if (method === "POST" && pathname === "/api/admin/backups/run") {
    if (!requireAdmin(req, res)) return true;
    const out = runAutoBackup(ctx.dataDir, uploadsDir, { force: true });
    ctx.audit?.("backup.auto_run", out.name, `${out.sizeBytes} 字节 -> ${out.resolvedDir}`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  const bakRestoreMatch = pathname.match(/^\/api\/admin\/backups\/([^/]+)\/restore$/);
  if (bakRestoreMatch && method === "POST") {
    if (!requireAdmin(req, res)) return true;
    const found = getAutoBackupFile(ctx.dataDir, decodeURIComponent(bakRestoreMatch[1]));
    if (!found) return sendJson(res, 404, { code: 404, msg: "备份文件不存在" }), true;
    const out = restoreDatabaseFromBuffer(ctx.dataDir, fs.readFileSync(found.full), uploadsDir);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("db.restore_snapshot", found.name, `还原图片 ${out.restoredUploads || 0} 张`);
    return sendJson(res, 200, { code: 200, ...out, msg: `已从本地快照 ${found.name} 恢复数据` }), true;
  }
  const bakMatch = pathname.match(/^\/api\/admin\/backups\/([^/]+)$/);
  if (bakMatch && method === "GET") {
    if (!requireAdmin(req, res)) return true;
    const found = getAutoBackupFile(ctx.dataDir, decodeURIComponent(bakMatch[1]));
    if (!found) return sendJson(res, 404, { code: 404, msg: "备份文件不存在" }), true;
    sendAttachment(res, found.name, fs.readFileSync(found.full));
    return true;
  }
  if (bakMatch && method === "DELETE") {
    if (!requireAdmin(req, res)) return true;
    const out = deleteAutoBackupFile(ctx.dataDir, decodeURIComponent(bakMatch[1]));
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("backup.delete", out.name);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  return false;
};

/** 处理版本透出、首次安装向导、站点设置、审计日志与完整灾备路由 */
export const handleSiteRoutes = async (req, res, url, ctx) => {
  const method = req.method || "GET";
  const pathname = url.pathname;
  const { userStore, readBody, sendJson, requireAdmin } = ctx;

  if (method === "GET" && pathname === "/api/site/info") {
    const rawSiteConfig = getSiteConfig(ctx.dataDir);
    const curUser = getUserFromRequest(req, userStore);
    const admin = isAdminRequest(req, userStore.getApiKey(), userStore);
    const hasAccess = rawSiteConfig.allowGuestBrowse !== false || Boolean(curUser) || admin;
    const siteConfig = hasAccess ? rawSiteConfig : { ...rawSiteConfig, examNotices: [] };
    const secPolicy = getSecurityPolicy(ctx.dataDir);
    const showWm = Boolean(secPolicy.watermark?.enabled || admin);
    const showMaint = Boolean(secPolicy.maintenance?.enabled || secPolicy.maintenance?.readonly || admin);
    return sendJson(res, 200, {
      code: 200,
      version: APP_VERSION,
      needsSetup: needsInitialSetup(ctx.dataDir),
      siteConfig,
      securityPublic: {
        ...(showWm ? { watermark: secPolicy.watermark, clientIp: getClientIp(req) } : {}),
        ...(showMaint ? { maintenance: secPolicy.maintenance } : {})
      },
      contentUpdates: hasAccess ? listContentUpdates(ctx.dataDir, 30) : [],
      seenUpdateIds: curUser ? getUserSeenUpdateIds(ctx.dataDir, curUser.id) : [],
      ...(admin ? { unreadFeedbackCount: countUnreadFeedback(ctx.dataDir) } : {}),
      changelog: readChangelogPreview(ctx.repoDir, { isAdmin: admin })
    }), true;
  }
  if (method === "POST" && pathname === "/api/user/updates/read") {
    const curUser = getUserFromRequest(req, userStore);
    if (!curUser) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const body = await readBody(req);
    const seenUpdateIds = markUserSeenUpdates(ctx.dataDir, curUser.id, body?.ids);
    return sendJson(res, 200, { code: 200, seenUpdateIds }), true;
  }
  if (method === "POST" && pathname === "/api/admin/content-updates") {
    if (!requireAdmin(req, res)) return true;
    const out = appendContentUpdate(ctx.dataDir, await readBody(req));
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("content_update.add", out.entry.category, out.entry.title);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  const cuDelMatch = pathname.match(/^\/api\/admin\/content-updates\/([^/]+)$/);
  if (cuDelMatch && method === "DELETE") {
    if (!requireAdmin(req, res)) return true;
    const out = deleteContentUpdate(ctx.dataDir, decodeURIComponent(cuDelMatch[1]));
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("content_update.delete", decodeURIComponent(cuDelMatch[1]));
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "POST" && pathname === "/api/setup") {
    const body = await readBody(req);
    const out = completeInitialSetup(ctx.dataDir, userStore, body);
    if (out.error) return sendJson(res, out.status || 400, { code: out.status || 400, msg: out.error }), true;
    const isHttps = req.headers["x-forwarded-proto"] === "https";
    const tracked = ensureTrackedSession(ctx.dataDir, req, userStore, out.user);
    recordLoginEvent(ctx.dataDir, req, { userId: out.user.id, username: out.user.username, nickname: out.user.nickname, role: out.user.role, status: "success", reason: "首装向导创建管理员", sessionId: tracked.sessionId });
    ctx.audit?.("system.setup", out.user.username, `初始化站点：${out.siteConfig.siteName}`);
    return sendJson(res, 200, { code: 200, user: { ...out.user, sessionId: tracked.sessionId }, siteConfig: out.siteConfig }, {
      "Set-Cookie": tracked.setCookie || buildUserCookie(createUserToken(out.user), isHttps)
    }), true;
  }
  if (method === "PUT" && pathname === "/api/admin/site") {
    if (!requireAdmin(req, res)) return true;
    const siteConfig = saveSiteConfig(ctx.dataDir, await readBody(req));
    ctx.audit?.("site.update", siteConfig.siteName, siteConfig.allowGuestBrowse ? "允许访客" : "仅登录浏览");
    return sendJson(res, 200, { code: 200, siteConfig }), true;
  }
  if (method === "GET" && pathname === "/api/admin/audit-logs") {
    if (!requireAdmin(req, res)) return true;
    const logs = listAuditLogs(ctx.dataDir, {
      limit: Number(url.searchParams.get("limit") || 100),
      keyword: url.searchParams.get("q") || "",
      action: url.searchParams.get("action") || ""
    });
    return sendJson(res, 200, { code: 200, logs }), true;
  }
  if (method === "GET" && pathname === "/api/admin/login-logs") {
    if (!requireAdmin(req, res)) return true;
    const logs = listLoginLogs(ctx.dataDir, {
      limit: Number(url.searchParams.get("limit") || 120),
      keyword: url.searchParams.get("q") || "",
      status: url.searchParams.get("status") || "",
      userId: url.searchParams.get("userId") || "",
      ip: url.searchParams.get("ip") || "",
      riskOnly: url.searchParams.get("riskOnly") === "1"
    });
    return sendJson(res, 200, { code: 200, logs }), true;
  }
  if (method === "DELETE" && pathname === "/api/admin/login-logs") {
    if (!requireAdmin(req, res)) return true;
    const out = clearLoginLogs(ctx.dataDir);
    ctx.audit?.("login_logs.clear", "ALL", `清理 ${out.removed} 条登录记录`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "GET" && pathname === "/api/admin/server-errors") {
    if (!requireAdmin(req, res)) return true;
    const errors = listServerErrors({
      requestId: url.searchParams.get("requestId") || "",
      q: url.searchParams.get("q") || "",
      limit: Number(url.searchParams.get("limit") || 50)
    });
    return sendJson(res, 200, { code: 200, errors }), true;
  }
  if (method === "DELETE" && pathname === "/api/admin/server-errors") {
    if (!requireAdmin(req, res)) return true;
    return sendJson(res, 200, { code: 200, ...clearServerErrors() }), true;
  }
  if (await handleFeedbackRoutes(req, res, url, ctx)) return true;
  if (await handleUserProgressTransfer(req, res, pathname, ctx)) return true;
  return handleBackupBundleRoutes(req, res, pathname, ctx);
};
