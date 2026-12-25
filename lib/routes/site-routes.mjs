import fs from "node:fs";
import path from "node:path";
import { listAuditLogs } from "../services/audit.mjs";
import { fmtFeaturePolicyDetail } from "../services/audit-formatter.mjs";
import { buildUserCookie, createUserToken, getUserFromRequest, isAdminRequest } from "../services/auth.mjs";
import {
  deleteAutoBackupFile,
  getAutoBackupFile,
  getAutoBackupOverview,
  listAutoBackups,
  reloadAutoBackupScheduler,
  runAutoBackup,
  saveAutoBackupConfig
} from "../services/auto-backup.mjs";
import { createUserMessage } from "../stores/message-store.mjs";
import { getDb } from "../core/db.mjs";
import { createFullBackupBundleBuffer, restoreDatabaseFromBuffer } from "../services/db-restore.mjs";
import { cleanOrphanAssets, scanOrphanAssets } from "../services/orphan-assets.mjs";
import { clearServerErrors, listServerErrors } from "../core/error-tracker.mjs";
import { clearFeedback, countUnreadFeedback, createFeedback, deleteFeedback, getFeedbackById, listFeedback, listUserFeedback, readFeedbackAsset, saveFeedbackImage, updateFeedback } from "../stores/feedback-store.mjs";
import { applySecurityHeaders, createRateLimiter, getClientIp, isHttpsRequest } from "../core/http-guard.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { buildBootstrapPayload, buildSiteInfoPayload } from "../services/bootstrap.mjs";
import { APP_VERSION, readAdminChangelogMarkers, readChangelogPreview } from "../core/version.mjs";
import { getActorContext } from "../services/org-auth.mjs";
import { clearLoginLogs, listLoginLogs, recordLoginEvent } from "../services/login-log.mjs";
import { attachOrgMetaToUsers, listOrgsTree } from "../stores/org-store.mjs";
import { requireCapabilityMw, requireLoggedInUser, requireSuperAdminMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { getSecurityPolicy, saveSecurityPolicy } from "../services/security-policy.mjs";
import { ensureTrackedSession } from "../services/security-guard.mjs";
import { shanghaiDayCompact } from "../core/shanghai-time.mjs";
import {
  getGlobalFeaturePolicy,
  getOrgPolicyOverridesMap,
  resolveEffectiveFeaturePolicy,
  saveGlobalFeaturePolicy
} from "../stores/feature-policy.mjs";
import {
  appendContentUpdate,
  completeInitialSetup,
  deleteContentUpdate,
  exportUserProgressBundle,
  getSiteConfig,
  importUserProgressBundle,
  listContentUpdates,
  markUserSeenUpdates,
  saveSiteConfig
} from "../stores/site-store.mjs";

const feedbackLimiter = createRateLimiter({
  max: process.env.NODE_ENV === "test" ? 120 : 12,
  windowMs: 5 * 60 * 1000
});

const sendAttachment = (res, filename, buf, contentType = "application/octet-stream") => {
  res.writeHead(200, applySecurityHeaders({
    "Content-Type": contentType,
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
  }));
  res.end(buf);
};

const router = createRouter();
export const listRoutes = router.listRoutes;

// 首屏聚合启动接口与站点基础信息、首装向导、更新动态与日志
router.get("/api/bootstrap", (rc) => {
  const { req, res, store, userStore, examStore, dataDir, repoDir, sendJson } = rc;
  const { payload, setCookie, actor, hasAccess, examLocked } = buildBootstrapPayload({ req, store, userStore, examStore, dataDir, repoDir });
  const scopeKey = buildAuthEtagScope({
    userId: actor.user?.id || "",
    role: actor.user?.userRole || "",
    isSuperAdmin: actor.isSuperAdmin,
    isOrgManager: actor.isOrgManager,
    apiKeyId: req?._qsApiKey?.id || "",
    extra: `boot:${hasAccess ? 1 : 0}:${examLocked ? 1 : 0}:${actor.user?.mustChangePassword ? 1 : 0}`
  });
  sendJsonCached(req, res, payload, {
    scopeKey,
    extraHeaders: setCookie ? { "Set-Cookie": setCookie } : {},
    fallbackSendJson: sendJson
  });
});

router.get("/api/site/info", (rc) => {
  const { req, res, userStore, dataDir, repoDir, sendJson } = rc;
  const actor = getActorContext(req, userStore, dataDir);
  const payload = buildSiteInfoPayload({ req, userStore, dataDir, repoDir, actor });
  const scopeKey = buildAuthEtagScope({
    userId: actor.user?.id || "",
    role: actor.user?.userRole || "",
    isSuperAdmin: actor.isSuperAdmin,
    isOrgManager: actor.isOrgManager,
    apiKeyId: req?._qsApiKey?.id || "",
    extra: `site:${actor.user?.mustChangePassword ? 1 : 0}`
  });
  sendJsonCached(req, res, payload, { scopeKey, fallbackSendJson: sendJson });
});

router.get("/api/site/changelog", (rc) => {
  const { req, res, userStore, dataDir, repoDir, sendJson } = rc;
  const actor = getActorContext(req, userStore, dataDir);
  const adminUnlocked = Boolean(actor.isSuperAdmin && !actor.user?.mustChangePassword);
  const payload = {
    code: 200,
    version: APP_VERSION,
    ...(adminUnlocked ? {
      changelogAdminMarkers: readAdminChangelogMarkers(repoDir),
      publicChangelog: readChangelogPreview(repoDir, { isAdmin: false })
    } : {}),
    changelog: readChangelogPreview(repoDir, { isAdmin: adminUnlocked })
  };
  const scopeKey = buildAuthEtagScope({
    userId: actor.user?.id || "",
    role: actor.user?.userRole || "",
    isSuperAdmin: adminUnlocked,
    apiKeyId: req?._qsApiKey?.id || "",
    extra: `cl:${adminUnlocked ? 1 : 0}`
  });
  sendJsonCached(req, res, payload, { scopeKey, fallbackSendJson: sendJson });
});

const LEGAL_DOC_FILES = { terms: "terms.md", privacy: "privacy.md", legal: "legal.md" };

router.get("/api/site/legal/:doc", (rc) => {
  const { req, res, params, dataDir, repoDir, sendJson } = rc;
  const doc = String(params.doc || "").trim().toLowerCase();
  const fileName = LEGAL_DOC_FILES[doc];
  if (!fileName) return sendJson(res, 404, { code: 404, msg: "合规文档不存在" });
  const filePath = path.join(repoDir, "docs", "legal", fileName);
  let raw = "";
  try { raw = fs.readFileSync(filePath, "utf8"); } catch { return sendJson(res, 404, { code: 404, msg: "合规文档未找到" }); }
  const brand = String(getSiteConfig(dataDir)?.siteName || "QuizSprint").trim() || "QuizSprint";
  const markdown = raw.replace(/\{\{\s*brand\s*\}\}/g, brand);
  sendJsonCached(req, res, { code: 200, doc, brand, markdown }, { scopeKey: `legal:${doc}:${brand}`, fallbackSendJson: sendJson });
});

router.post("/api/user/updates/read", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  rc.sendJson(rc.res, 200, { code: 200, seenUpdateIds: markUserSeenUpdates(rc.dataDir, rc.user.id, body?.ids) });
});

router.post("/api/admin/content-updates", requireSuperAdminMw, async (rc) => {
  const out = appendContentUpdate(rc.dataDir, await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("content_update.add", out.entry.category, out.entry.title);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/admin/content-updates/:id", requireSuperAdminMw, (rc) => {
  const snap = listContentUpdates(rc.dataDir, 80).find((x) => x.id === rc.params.id);
  const out = deleteContentUpdate(rc.dataDir, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("content_update.delete", snap?.category || rc.params.id, snap?.title ? `删除动态「${snap.title}」` : "");
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/setup", async (rc) => {
  const { req, res, userStore, dataDir, readBody, sendJson } = rc;
  const out = completeInitialSetup(dataDir, userStore, await readBody(req));
  if (out.error) return sendJson(res, out.status || 400, { code: out.status || 400, msg: out.error });
  const isHttps = isHttpsRequest(req);
  const tracked = ensureTrackedSession(dataDir, req, userStore, out.user);
  recordLoginEvent(dataDir, req, { userId: out.user.id, username: out.user.username, nickname: out.user.nickname, role: out.user.role, status: "success", reason: "首装向导创建管理员", sessionId: tracked.sessionId });
  rc.audit?.("system.setup", out.user.username, `初始化站点：${out.siteConfig.siteName}`);
  sendJson(res, 200, { code: 200, user: { ...out.user, sessionId: tracked.sessionId }, siteConfig: out.siteConfig }, {
    "Set-Cookie": tracked.setCookie || buildUserCookie(createUserToken(out.user), isHttps)
  });
});

router.put("/api/admin/site", requireSuperAdminMw, async (rc) => {
  const siteConfig = saveSiteConfig(rc.dataDir, await rc.readBody(rc.req));
  rc.audit?.("site.update", siteConfig.siteName, siteConfig.allowGuestBrowse ? "允许访客" : "仅登录浏览");
  rc.sendJson(rc.res, 200, { code: 200, siteConfig });
});

router.get("/api/admin/audit-logs", requireSuperAdminMw, (rc) => {
  const logs = listAuditLogs(rc.dataDir, {
    limit: Number(rc.url.searchParams.get("limit") || 100),
    keyword: rc.url.searchParams.get("q") || "",
    action: rc.url.searchParams.get("action") || ""
  });
  sendJsonCached(rc.req, rc.res, { code: 200, logs }, {
    scopeKey: buildAuthEtagScope({ isSuperAdmin: true, apiKeyId: rc.req?._qsApiKey?.id || "", extra: `audit:${rc.url.search}` }),
    fallbackSendJson: rc.sendJson
  });
});

router.get("/api/admin/login-logs", requireSuperAdminMw, (rc) => {
  const logs = listLoginLogs(rc.dataDir, {
    limit: Number(rc.url.searchParams.get("limit") || 120),
    keyword: rc.url.searchParams.get("q") || "",
    status: rc.url.searchParams.get("status") || "",
    userId: rc.url.searchParams.get("userId") || "",
    ip: rc.url.searchParams.get("ip") || "",
    riskOnly: rc.url.searchParams.get("riskOnly") === "1",
    sinceHours: Number(rc.url.searchParams.get("hours") || 0),
    profileState: rc.url.searchParams.get("profileState") || ""
  });
  sendJsonCached(rc.req, rc.res, { code: 200, logs }, {
    scopeKey: buildAuthEtagScope({ isSuperAdmin: true, apiKeyId: rc.req?._qsApiKey?.id || "", extra: `ll:${rc.url.search}` }),
    fallbackSendJson: rc.sendJson
  });
});

router.delete("/api/admin/login-logs", requireSuperAdminMw, (rc) => {
  const out = clearLoginLogs(rc.dataDir);
  rc.audit?.("login_logs.clear", "ALL", `清理 ${out.removed} 条登录记录`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/server-errors", requireSuperAdminMw, (rc) => {
  const errors = listServerErrors({
    requestId: rc.url.searchParams.get("requestId") || "",
    q: rc.url.searchParams.get("q") || "",
    limit: Number(rc.url.searchParams.get("limit") || 50)
  });
  rc.sendJson(rc.res, 200, { code: 200, errors });
});

router.delete("/api/admin/server-errors", requireSuperAdminMw, (rc) =>
  rc.sendJson(rc.res, 200, { code: 200, ...clearServerErrors() }));

// 反馈留言与管理员收件箱
router.post("/api/feedback", async (rc) => {
  const { req, res, userStore, dataDir, readBody, sendJson } = rc;
  const ip = getClientIp(req);
  const curUser = getUserFromRequest(req, userStore);
  const admin = isAdminRequest(req, userStore.getApiKey(), userStore);
  if (getSiteConfig(dataDir).allowGuestBrowse === false && !curUser && !admin) {
    return sendJson(res, 401, { code: 401, msg: "当前站点仅限登录用户提交反馈，请先登录账号" });
  }
  const rl = feedbackLimiter.check(`fb:${curUser?.id || ip}`);
  if (!rl.allowed) return sendJson(res, 429, { code: 429, msg: `提交过于频繁，请 ${rl.retryAfterSec} 秒后再试` });
  const body = await readBody(req, 256 * 1024);
  let userMeta = { userId: "", username: "", nickname: "", orgPath: "" };
  if (curUser) {
    const full = userStore.getUserById(curUser.id);
    const enriched = full ? attachOrgMetaToUsers(getDb(dataDir), [full])[0] : null;
    userMeta = { userId: curUser.id, username: enriched?.username || curUser.username || "", nickname: enriched?.nickname || curUser.nickname || "", orgPath: enriched?.orgPath || enriched?.groupName || "" };
  } else if (admin) {
    userMeta = { userId: "admin_key", username: "admin", nickname: "管理员", orgPath: "" };
  }
  const out = createFeedback(dataDir, {
    kind: body?.kind, content: body?.content, images: body?.images, guestName: curUser || admin ? "" : body?.guestName,
    route: body?.route, diagnosticReport: body?.diagnosticReport, ...userMeta, ip
  });
  if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
  sendJson(res, 200, { code: 200, item: out.item, msg: "已成功发送给管理员" });
});

const fbImgLimiter = createRateLimiter({ max: 20, windowMs: 10 * 60 * 1000 });
router.post("/api/feedback/image", async (rc) => {
  const curUser = getUserFromRequest(rc.req, rc.userStore);
  const admin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  if (!curUser && !admin) return rc.sendJson(rc.res, 401, { code: 401, msg: "请先登录账号后再上传反馈截图" });
  const rl = fbImgLimiter.check(`fbimg:${curUser?.id || getClientIp(rc.req)}`);
  if (!rl.allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: `上传截图过于频繁，请 ${rl.retryAfterSec} 秒后再试` });
  const body = await rc.readBody(rc.req, 3.2 * 1024 * 1024);
  const saved = saveFeedbackImage(rc.dataDir, body?.dataUrl);
  if (saved.error) return rc.sendJson(rc.res, 400, { code: 400, msg: saved.error });
  rc.sendJson(rc.res, 200, { code: 200, file: saved.file, url: saved.url });
});

router.get("/api/feedback/assets/:file", (rc) => {
  const curUser = getUserFromRequest(rc.req, rc.userStore);
  const admin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  if (!curUser && !admin) return rc.sendJson(rc.res, 401, { code: 401, msg: "请先登录账号" });
  const asset = readFeedbackAsset(rc.dataDir, rc.params.file);
  if (!asset) return rc.sendJson(rc.res, 404, { code: 404, msg: "图片不存在" });
  rc.res.writeHead(200, applySecurityHeaders({ "Content-Type": asset.mime, "Cache-Control": "private, max-age=86400", "Content-Security-Policy": "default-src 'none'" }));
  rc.res.end(asset.buf);
});

router.get("/api/user/feedback", (rc) => {
  const curUser = getUserFromRequest(rc.req, rc.userStore);
  if (!curUser) return rc.sendJson(rc.res, 401, { code: 401, msg: "请先登录账号后再查看个人反馈记录" });
  const items = listUserFeedback(rc.dataDir, curUser.id, Number(rc.url.searchParams.get("limit") || 30));
  sendJsonCached(rc.req, rc.res, { code: 200, items }, {
    scopeKey: buildAuthEtagScope({ userId: curUser.id, role: curUser.userRole || "", extra: `ufb:${rc.url.search}` }),
    fallbackSendJson: rc.sendJson
  });
});

router.get("/api/admin/feedback", requireCapabilityMw("feedback:read"), (rc) => {
  const out = listFeedback(rc.dataDir, {
    status: rc.url.searchParams.get("status") || "",
    kind: rc.url.searchParams.get("kind") || "",
    q: rc.url.searchParams.get("q") || "",
    limit: Number(rc.url.searchParams.get("limit") || 80)
  });
  sendJsonCached(rc.req, rc.res, { code: 200, ...out }, {
    scopeKey: buildAuthEtagScope({ isSuperAdmin: true, apiKeyId: rc.req?._qsApiKey?.id || "", extra: `afb:${rc.url.search}` }),
    fallbackSendJson: rc.sendJson
  });
});

router.delete("/api/admin/feedback", requireSuperAdminMw, (rc) => {
  const scope = rc.url.searchParams.get("scope") === "all" ? "all" : "resolved";
  const out = clearFeedback(rc.dataDir, scope);
  rc.audit?.("feedback.clear", scope, `清理 ${out.removed} 条用户反馈`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/feedback/:fbId", requireCapabilityMw("feedback:read"), (rc) => {
  const item = getFeedbackById(rc.dataDir, rc.params.fbId);
  if (!item) return rc.sendJson(rc.res, 404, { code: 404, msg: "反馈记录不存在" });
  rc.sendJson(rc.res, 200, { code: 200, item });
});

router.patch("/api/admin/feedback/:fbId", requireCapabilityMw("feedback:write"), async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = updateFeedback(rc.dataDir, rc.params.fbId, body);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  if (out.item?.userId && String(body?.adminReply || "").trim()) {
    createUserMessage(rc.dataDir, {
      userId: out.item.userId,
      kind: "system",
      category: "feedback",
      title: `你的反馈已收到回复：${out.item.title || "问题反馈"}`,
      content: String(body.adminReply).trim(),
      senderName: "管理员回复",
      actionRoute: "#account"
    });
  }
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/admin/feedback/:fbId", requireSuperAdminMw, (rc) => {
  const snap = getFeedbackById(rc.dataDir, rc.params.fbId);
  const out = deleteFeedback(rc.dataDir, rc.params.fbId);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  const who = snap?.username || snap?.guestName || rc.params.fbId;
  const brief = String(snap?.content || "").replace(/\s+/g, " ").trim().slice(0, 40);
  rc.audit?.("feedback.delete", who, brief ? `原留言：${brief}` : `反馈 ID：${rc.params.fbId}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// 个人学习进度导出/导入（按组织策略控制 + 本账号 HMAC 防篡改签名）
router.get("/api/user/progress/export", requireLoggedInUser, (rc) => {
  const isAdmin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const policy = resolveEffectiveFeaturePolicy(rc.dataDir, { orgId: rc.user.orgId, isAdmin });
  if (!isAdmin && policy.progressTransferMode === "off") {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "管理员已关闭当前组织的学习进度导出功能" });
  }
  const bundle = exportUserProgressBundle(rc.userStore, rc.user, rc.dataDir);
  const bankCnt = Object.keys(bundle?.progress?.banks || {}).length;
  rc.audit?.("export.progress_json", `${rc.user.nickname || rc.user.username} (${rc.user.username})`, `导出个人学习进度签名备份 JSON · 覆盖 ${bankCnt} 个题库`);
  sendAttachment(rc.res, `quizsprint-progress-${rc.user.username}-${shanghaiDayCompact()}.json`, `${JSON.stringify(bundle, null, 2)}\n`, "application/json; charset=utf-8");
});

router.post("/api/user/progress/import", requireLoggedInUser, async (rc) => {
  const isAdmin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const policy = resolveEffectiveFeaturePolicy(rc.dataDir, { orgId: rc.user.orgId, isAdmin });
  if (!isAdmin && policy.progressTransferMode !== "self_signed") {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "管理员已关闭当前组织的学习进度导入功能" });
  }
  const out = importUserProgressBundle(rc.dataDir, rc.userStore, rc.user, await rc.readBody(rc.req), {
    requireSignature: !isAdmin,
    isAdmin
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// 全站学员功能权限策略（超管读写，组织节点可在 /api/admin/orgs/:orgId/policy 覆写）
router.get("/api/admin/feature-policy", requireSuperAdminMw, (rc) => {
  const orgOverrides = getOrgPolicyOverridesMap(rc.dataDir);
  const orgNames = Object.keys(orgOverrides).length
    ? Object.fromEntries(listOrgsTree(rc.dataDir).map((u) => [u.id, (u.pathNames || []).join(" / ") || u.name]))
    : {};
  rc.sendJson(rc.res, 200, {
    code: 200,
    policy: getGlobalFeaturePolicy(rc.dataDir),
    orgOverrides,
    orgNames
  });
});

router.put("/api/admin/feature-policy", requireSuperAdminMw, async (rc) => {
  const next = saveGlobalFeaturePolicy(rc.dataDir, await rc.readBody(rc.req));
  rc.audit?.("site.feature_policy", "全站默认策略", fmtFeaturePolicyDetail(next));
  rc.sendJson(rc.res, 200, { code: 200, policy: next });
});

router.put("/api/admin/service-mode", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req) || {};
  const mode = String(body.mode || "").trim().toLowerCase();
  if (!["normal", "readonly", "maintenance"].includes(mode)) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "服务状态仅支持 normal / readonly / maintenance" });
  }
  const cur = getSecurityPolicy(rc.dataDir).maintenance || {};
  const patch = {
    enabled: mode === "maintenance",
    readonly: mode === "readonly",
    title: body.title !== undefined ? body.title : cur.title,
    message: body.message !== undefined ? body.message : cur.message,
    eta: body.eta !== undefined ? body.eta : cur.eta
  };
  const out = saveSecurityPolicy(rc.dataDir, { maintenance: patch });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  const mt = out.policy.maintenance;
  const label = mode === "maintenance" ? "停服维护（仅超管可访）" : (mode === "readonly" ? "只读保护模式" : "恢复正常运行");
  const detail = [label, mt.title, mt.eta ? `预计恢复 ${mt.eta}` : ""].filter(Boolean).join(" · ");
  rc.audit?.("service.mode_change", mode, detail);
  rc.sendJson(rc.res, 200, { code: 200, mode, maintenance: mt, msg: `服务状态已切换为：${label}` });
});

// 全量灾备与定时快照（固定子路径置于 :name 之前）
router.get("/api/admin/routes", requireSuperAdminMw, (rc) => {
  const routes = rc.listMountedRoutes?.() || [];
  const scopeKey = buildAuthEtagScope({ isSuperAdmin: true, apiKeyId: rc.req?._qsApiKey?.id || "", extra: "admin:routes" });
  sendJsonCached(rc.req, rc.res, { code: 200, total: routes.length, routes }, { scopeKey, fallbackSendJson: rc.sendJson });
});

router.get("/api/admin/maintenance/orphan-assets", requireSuperAdminMw, (rc) => {
  const { _files, ...pub } = scanOrphanAssets(rc.dataDir, rc.uploadsDir, rc.repoDir);
  rc.sendJson(rc.res, 200, { code: 200, ...pub });
});

router.post("/api/admin/maintenance/orphan-assets/clean", requireSuperAdminMw, (rc) => {
  const out = cleanOrphanAssets(rc.dataDir, rc.uploadsDir, rc.repoDir);
  if (out.removedCount > 0) rc.audit?.("maintenance.clean_orphans", `${out.removedCount}个`, `释放 ${out.freedBytes} 字节`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/backup/full", requireSuperAdminMw, (rc) =>
  sendAttachment(rc.res, `quizsprint-full-${shanghaiDayCompact()}.qsbak`, createFullBackupBundleBuffer(rc.dataDir, rc.uploadsDir)));

const sendFileAttachmentStream = (res, filename, filePath, sizeBytes) => {
  res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${String(filename).replace(/["\r\n]/g, "_")}"`,
    "Content-Length": String(sizeBytes),
    "Cache-Control": "no-store"
  }));
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => { if (!res.writableEnded) res.destroy(); });
  stream.pipe(res);
};

router.get("/api/admin/backup/pre-restore", requireSuperAdminMw, (rc) => {
  const prePath = path.join(path.resolve(rc.dataDir), "question-bank.pre-restore.db");
  const st = fs.lstatSync(prePath, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile()) {
    return rc.sendJson(rc.res, 404, { code: 404, msg: "当前暂无覆盖恢复前的应急快照" });
  }
  sendFileAttachmentStream(rc.res, "question-bank.pre-restore.db", prePath, st.size);
});

router.get("/api/admin/backups", requireSuperAdminMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, ...getAutoBackupOverview(rc.dataDir) });
});

router.put("/api/admin/backups/config", requireSuperAdminMw, async (rc) => {
  const out = saveAutoBackupConfig(rc.dataDir, await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  reloadAutoBackupScheduler(rc.dataDir, rc.uploadsDir);
  rc.audit?.("backup.config", out.resolvedDir, `${out.config.enabled ? `每 ${out.config.intervalHours}h` : "已停用"} · 保留 ${out.config.keepCount} 份`);
  rc.sendJson(rc.res, 200, { code: 200, ...out, backups: listAutoBackups(rc.dataDir, out.resolvedDir) });
});

router.post("/api/admin/backups/run", requireSuperAdminMw, (rc) => {
  const out = runAutoBackup(rc.dataDir, rc.uploadsDir, { force: true, source: "manual" });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("backup.auto_run", out.name, `${out.sizeBytes} 字节 -> ${out.resolvedDir}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/backups/:name/restore", requireSuperAdminMw, (rc) => {
  const found = getAutoBackupFile(rc.dataDir, rc.params.name);
  if (!found) return rc.sendJson(rc.res, 404, { code: 404, msg: "备份文件不存在" });
  if (!found.canHotRestore) return rc.sendJson(rc.res, 400, { code: 400, msg: "本地快照体积超过 64 MiB 热恢复上限，请下载后离线恢复" });
  const out = restoreDatabaseFromBuffer(rc.dataDir, fs.readFileSync(found.full), rc.uploadsDir);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("db.restore_snapshot", found.name, `还原图片 ${out.restoredUploads || 0} 张`);
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: `已从本地快照 ${found.name} 恢复数据` });
});

router.get("/api/admin/backups/:name", requireSuperAdminMw, (rc) => {
  const found = getAutoBackupFile(rc.dataDir, rc.params.name);
  if (!found) return rc.sendJson(rc.res, 404, { code: 404, msg: "备份文件不存在" });
  sendFileAttachmentStream(rc.res, found.name, found.full, found.sizeBytes);
});

router.delete("/api/admin/backups/:name", requireSuperAdminMw, (rc) => {
  const out = deleteAutoBackupFile(rc.dataDir, rc.params.name);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("backup.delete", out.name, "删除本地自动备份快照文件");
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

/** 处理版本透出、首次安装向导、站点设置、审计日志与完整灾备路由 */
export const handleSiteRoutes = (req, res, url, ctx) => router.handle(req, res, url, ctx);

export { handleSiteRoutes as handle };
