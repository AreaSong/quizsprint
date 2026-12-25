/**
 * 多维学情统计、学习时长、跨库学习资产 CRUD 与排行榜声明式路由。
 */
import { getDb } from "../core/db.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { requireGuestMw, requireLoggedInUser, requireUserWithMsg } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { getUserFromRequest, isAdminRequest } from "../services/auth.mjs";
import { canManageTargetUser, getActorContext } from "../services/org-auth.mjs";
import {
  buildPublicLeaderboard,
  getClassRankingSummary,
  getStatsDetail,
  getUserLearningItems,
  recordStudyTime
} from "../services/stats-detail.mjs";
import {
  batchMutateLearningItems,
  getUserLearningSettings,
  resetUserBankProgress,
  resetUserDailyStats,
  saveUserDailyGoal,
  setUserRankingExcluded
} from "../stores/learning-crud.mjs";
import { listOrgsTree } from "../stores/org-store.mjs";
import { getSiteConfig } from "../stores/site-store.mjs";
import { resolveEffectiveFeaturePolicy } from "../stores/feature-policy.mjs";
import { archiveBankResetSnapshot, clearUserTrash, deleteUserTrashItem, listUserTrash, restoreUserTrashItem } from "../stores/trash-store.mjs";

const router = createRouter();
export const listRoutes = router.listRoutes;
const requireStudyUser = requireUserWithMsg("未登录用户");

// 学习目标、统计重置、单库进度重置、跨库批量清理与排行榜排除
router.get("/api/user/learning-settings", requireLoggedInUser, (rc) => {
  sendJsonCached(rc.req, rc.res, { code: 200, ...getUserLearningSettings(rc.dataDir, rc.user.id) }, {
    scopeKey: buildAuthEtagScope({ userId: rc.user.id, role: rc.user.userRole || "", extra: "uls" }),
    fallbackSendJson: rc.sendJson
  });
});

router.put("/api/user/daily-goal", requireLoggedInUser, async (rc) => {
  const out = saveUserDailyGoal(rc.dataDir, rc.user.id, await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/user/daily-stats", requireLoggedInUser, (rc) => {
  const isAdmin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  if (!isAdmin && !getSiteConfig(rc.dataDir).allowUserClearStats) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "管理员已关闭学员自行清空学情功能" });
  }
  rc.sendJson(rc.res, 200, { code: 200, ...resetUserDailyStats(rc.dataDir, rc.user.id, { scope: rc.url.searchParams.get("scope") || "all" }) });
});

router.post("/api/user/banks/:bankId/reset", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const isAdmin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const policy = resolveEffectiveFeaturePolicy(rc.dataDir, { orgId: rc.user.orgId, isAdmin });
  if (!isAdmin && !policy.allowUserBankReset) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "管理员已关闭当前组织的题库进度重置权限" });
  }
  const allowStudyTimeReset = isAdmin || Boolean(getSiteConfig(rc.dataDir).allowUserClearStats);
  const opts = { ...body, resetStudyTime: allowStudyTimeReset ? Boolean(body?.resetStudyTime) : false };
  const snapshot = archiveBankResetSnapshot(rc.dataDir, rc.user.id, rc.params.bankId);
  const out = resetUserBankProgress(rc.dataDir, rc.user.id, rc.params.bankId, opts);
  rc.sendJson(rc.res, 200, { code: 200, ...out, ...(snapshot ? { trashSnapshotId: snapshot.id } : {}) });
});

router.get("/api/user/trash", requireLoggedInUser, (rc) => {
  const kind = String(rc.url.searchParams.get("kind") || "all");
  rc.sendJson(rc.res, 200, { code: 200, ...listUserTrash(rc.dataDir, rc.user.id, { kind }) });
});

router.post("/api/user/trash/:id/restore", requireLoggedInUser, (rc) => {
  const out = restoreUserTrashItem(rc.dataDir, rc.userStore, rc.user.id, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/user/trash/:id", requireLoggedInUser, (rc) => {
  const out = deleteUserTrashItem(rc.dataDir, rc.user.id, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.delete("/api/user/trash", requireLoggedInUser, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, ...clearUserTrash(rc.dataDir, rc.user.id) });
});

router.post("/api/user/learning-items/batch", requireLoggedInUser, async (rc) => {
  const out = batchMutateLearningItems(rc.dataDir, rc.userStore, rc.user.id, await rc.readBody(rc.req, 256 * 1024));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.put("/api/admin/users/:targetId/ranking-exclude", async (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  if (!actor.canAccessAdmin) return rc.sendJson(rc.res, 401, { code: 401, msg: "需要管理员登录" });
  const { targetId } = rc.params;
  const db = getDb(rc.dataDir);
  const targetRow = db.prepare("SELECT id, role, org_id FROM users WHERE id = ?").get(targetId);
  if (!targetRow) return rc.sendJson(rc.res, 404, { code: 404, msg: "账号不存在" });
  if (!canManageTargetUser(actor, targetRow, db)) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "无权管理该组织范围之外的学员排行榜状态" });
  }
  const body = await rc.readBody(rc.req);
  const out = setUserRankingExcluded(rc.dataDir, targetId, Boolean(body?.excluded));
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// 学习时长上报、跨库学习资产、多维学情详情与排行榜
router.post("/api/user/study-time", requireStudyUser, async (rc) => {
  const out = recordStudyTime(rc.dataDir, rc.userStore, rc.user.id, await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 401, { code: 401, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/user/learning-items", requireLoggedInUser, (rc) => {
  const scopeKey = buildAuthEtagScope({ userId: rc.user.id, role: rc.user.userRole || "", extra: "learning:items" });
  sendJsonCached(rc.req, rc.res, { code: 200, ...getUserLearningItems(rc.dataDir, rc.userStore, rc.user.id) }, {
    scopeKey,
    fallbackSendJson: rc.sendJson
  });
});

router.get("/api/stats/detail", requireGuestMw, (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  const scopeKey = buildAuthEtagScope({ userId: user?.id || "", role: user?.userRole || "", extra: "stats:detail" });
  sendJsonCached(rc.req, rc.res, { code: 200, ...getStatsDetail(rc.dataDir, rc.userStore, user?.id || "") }, {
    scopeKey,
    fallbackSendJson: rc.sendJson
  });
});

router.get("/api/user/activity-logs", requireLoggedInUser, (rc) => {
  const db = getDb(rc.dataDir);
  const uname = String(rc.user.username || "").trim();
  const limit = Math.min(50, Math.max(5, Number(rc.url.searchParams.get("limit") || 20) || 20));
  const rows = uname ? db.prepare(`
    SELECT id, action, target, detail, ip, created_at
    FROM audit_logs
    WHERE (actor = ? OR actor LIKE ?)
      AND (
        action IN (
          'export.study_print', 'export.study_md', 'export.legal_pdf',
          'export.docs_print', 'export.submissions_xlsx', 'export.progress_json'
        )
        OR (
          (action LIKE 'security.2fa_%' OR action LIKE 'user.auth_%' OR action = 'session.revoke')
          AND (COALESCE(target, '') = '' OR target = ?)
        )
      )
    ORDER BY created_at DESC
    LIMIT ?
  `).all(uname, `%(${uname})`, uname, limit) : [];
  rc.sendJson(rc.res, 200, {
    code: 200,
    logs: rows.map((r) => ({ id: r.id, action: r.action, target: r.target, detail: r.detail, ip: r.ip, createdAt: r.created_at }))
  });
});

router.get("/api/ranking", requireGuestMw, (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const rawPeriod = rc.url.searchParams.get("period") || "all";
  const period = ["all", "week", "today"].includes(rawPeriod) ? rawPeriod : "all";
  const groupName = rc.url.searchParams.get("group") || "";
  const orgId = rc.url.searchParams.get("orgId") || "";
  const db = getDb(rc.dataDir);
  const groups = db.prepare("SELECT DISTINCT group_name FROM users WHERE COALESCE(disabled, 0) = 0 AND group_name != '' ORDER BY group_name ASC").all().map((r) => r.group_name);
  const orgs = listOrgsTree(rc.dataDir);
  const payload = {
    code: 200, period, groupName, orgId, groups, orgs,
    leaderboard: buildPublicLeaderboard(rc.dataDir, actor.user?.id || "", {
      revealAll: actor.isSuperAdmin,
      revealOrgSet: actor.isOrgManager ? actor.manageableSet : null,
      period, groupName, orgId
    }),
    ...(actor.canAccessAdmin ? { adminSummary: getClassRankingSummary(db, actor.isSuperAdmin ? null : actor.scope.manageableOrgIds) } : {})
  };
  const scopeKey = buildAuthEtagScope({
    userId: actor.user?.id || "",
    role: actor.user?.userRole || "",
    isSuperAdmin: actor.isSuperAdmin,
    isOrgManager: actor.isOrgManager,
    extra: `rank:${period}:${groupName}:${orgId}:${(actor.scope.manageableOrgIds || []).join(",")}`
  });
  sendJsonCached(rc.req, rc.res, payload, { scopeKey, fallbackSendJson: rc.sendJson });
});

export const handleStatsRoutes = (req, res, url, ctx) => router.handle(req, res, url, ctx);
export const handleStatsDetailRoutes = handleStatsRoutes;

export { handleStatsRoutes as handle };
