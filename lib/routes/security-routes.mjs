import { buildSessionCookie, buildUserCookie, createSessionToken, createUserToken, getAdminSessionIdFromRequest, getAllSessionIdsFromRequest, getSessionIdFromRequest, getUserFromRequest, getUserSessionIdFromRequest, isAdminRequest, rotateAuthSecret } from "../services/auth.mjs";
import { getDb } from "../core/db.mjs";
import { inspectClientTelemetry } from "../services/device-telemetry.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { getClientIp, isHttpsRequest } from "../core/http-guard.mjs";
import { backfillMissingIpGeo, classifyIpNetwork, matchIpOrCidr } from "../services/ip-intel.mjs";
import { aggregateLoginLogsByIp, listLoginLogs } from "../services/login-log.mjs";
import { validateScopedUserOrgInput } from "../services/org-auth.mjs";
import { requireLoggedInUser, requireOrgActorMw, requireSuperAdminMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { ensureTrackedSession } from "../services/security-guard.mjs";
import { fmtIpRuleTarget, fmtUserTarget } from "../services/audit-formatter.mjs";
import {
  addIpRule,
  clearSecurityEvents,
  deleteIpRule,
  findMatchingIpRule,
  getSecurityPolicy,
  listIpRules,
  listSecurityEvents,
  saveSecurityPolicy,
  sendTestWebhook,
  unlockUserAccount
} from "../services/security-policy.mjs";
import {
  createInviteCode,
  deleteInviteCode,
  enrichSessionClientMeta,
  kickUserSessions,
  listActiveSessions,
  listInviteCodes,
  listTrustedDevices,
  recordSessionActivity,
  removeTrustedDevice,
  revokeAllSessions,
  revokeOtherUserSessions,
  revokeSession,
  toggleInviteCode
} from "../stores/session-store.mjs";
import { beginUserTotpSetup, confirmUserTotpSetup, consumeUserTotpCode, disableUserTotp, getUserTotpInfo, regenerateUserRecoveryCodes } from "../services/totp.mjs";
import { resolveEffectiveFeaturePolicy } from "../stores/feature-policy.mjs";

const sanitizeSelfSession = (s, curSid) => ({
  id: s.id,
  device: [s.osDetail, s.browserDetail].filter(Boolean).join(" · ") || s.deviceSummary || "常用设备",
  ip: s.ip,
  location: s.location || "未知",
  createdAt: s.createdAt,
  lastSeenAt: s.lastSeenAt,
  isCurrent: Boolean(curSid && s.id === curSid)
});

const sanitizeSelfLoginLog = (l) => ({
  id: l.id,
  status: l.status,
  ip: l.ip,
  location: l.location || "未知",
  device: l.device || [l.osDetail, l.browserDetail].filter(Boolean).join(" · ") || "未知设备",
  createdAt: l.createdAt
});

const requireAdminAccountMw = (rc) => {
  if (!requireSuperAdminMw(rc)) return false;
  const curUser = getUserFromRequest(rc.req, rc.userStore);
  if (!curUser) {
    rc.sendJson(rc.res, 400, { code: 400, msg: "2FA 需绑定到具体管理员账号，请使用管理员用户名登录" });
    return false;
  }
  rc.curUser = curUser;
  return true;
};

const router = createRouter();
export const listRoutes = router.listRoutes;

// 个人设备会话与登录轨迹
router.get("/api/user/sessions", requireLoggedInUser, (rc) => {
  const tracked = ensureTrackedSession(rc.dataDir, rc.req, rc.userStore);
  const curSid = tracked.sessionId || getSessionIdFromRequest(rc.req);
  const sessions = listActiveSessions(rc.dataDir, { userId: rc.user.id }).map((s) => sanitizeSelfSession(s, curSid));
  sendJsonCached(rc.req, rc.res, { code: 200, sessions }, {
    scopeKey: buildAuthEtagScope({ userId: rc.user.id, role: rc.user.userRole || "", extra: `uses:${curSid}` }),
    extraHeaders: tracked.setCookie ? { "Set-Cookie": tracked.setCookie } : {},
    fallbackSendJson: rc.sendJson
  });
});

router.post("/api/user/sessions/revoke-others", requireLoggedInUser, (rc) => {
  const out = revokeOtherUserSessions(rc.dataDir, rc.user.id, getSessionIdFromRequest(rc.req));
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: `已退出其他 ${out.revoked} 台设备` });
});

router.delete("/api/user/sessions/:sid", requireLoggedInUser, (rc) => {
  const out = revokeSession(rc.dataDir, rc.params.sid, { ownerUserId: rc.user.id });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.post("/api/user/session-heartbeat", requireLoggedInUser, async (rc) => {
  const sid = getSessionIdFromRequest(rc.req);
  const body = await rc.readBody(rc.req);
  const out = recordSessionActivity(rc.dataDir, sid, {
    mode: body?.mode,
    label: body?.label,
    deltaSeconds: body?.deltaSeconds,
    ip: getClientIp(rc.req)
  });
  enrichSessionClientMeta(rc.dataDir, sid, inspectClientTelemetry(rc.req));
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/user/login-history", requireLoggedInUser, (rc) => {
  const logs = listLoginLogs(rc.dataDir, { userId: rc.user.id, limit: 30 }).map(sanitizeSelfLoginLog);
  sendJsonCached(rc.req, rc.res, { code: 200, logs }, {
    scopeKey: buildAuthEtagScope({ userId: rc.user.id, role: rc.user.userRole || "", extra: "ulh" }),
    fallbackSendJson: rc.sendJson
  });
});

// 个人自助 TOTP 2FA（管理员始终可用，非管理员受当前组织/全站策略 allowUser2fa 控制；已开启者随时可校验关闭）
router.get("/api/user/2fa", requireLoggedInUser, (rc) => {
  const isAdmin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const policy = resolveEffectiveFeaturePolicy(rc.dataDir, { orgId: rc.user.orgId, isAdmin });
  const info = getUserTotpInfo(rc.dataDir, rc.user.id);
  rc.sendJson(rc.res, 200, {
    code: 200,
    enabled: Boolean(info?.enabled),
    allowed: Boolean(isAdmin || policy.allowUser2fa),
    recoveryRemaining: Number(info?.recoveryRemaining || 0),
    username: rc.user.username
  });
});

router.post("/api/user/2fa/setup", requireLoggedInUser, (rc) => {
  const isAdmin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const policy = resolveEffectiveFeaturePolicy(rc.dataDir, { orgId: rc.user.orgId, isAdmin });
  if (!isAdmin && !policy.allowUser2fa) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "管理员尚未对当前组织开放两步验证（2FA）" });
  }
  const out = beginUserTotpSetup(rc.dataDir, rc.user.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/user/2fa/confirm", requireLoggedInUser, async (rc) => {
  const isAdmin = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const policy = resolveEffectiveFeaturePolicy(rc.dataDir, { orgId: rc.user.orgId, isAdmin });
  if (!isAdmin && !policy.allowUser2fa) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "管理员尚未对当前组织开放两步验证（2FA）" });
  }
  const body = await rc.readBody(rc.req);
  const out = confirmUserTotpSetup(rc.dataDir, rc.user.id, body?.code);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("security.2fa_enable", rc.user.username, isAdmin ? "启用管理员 TOTP 双因素认证" : "启用个人 TOTP 双因素认证");
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: "已成功启用 2FA 双因素认证" });
});

router.post("/api/user/2fa/recovery-codes/regenerate", requireLoggedInUser, async (rc) => {
  const info = getUserTotpInfo(rc.dataDir, rc.user.id);
  if (!info?.enabled) return rc.sendJson(rc.res, 400, { code: 400, msg: "当前账号尚未启用 2FA 双因素认证" });
  const body = await rc.readBody(rc.req).catch(() => ({}));
  const totpCheck = consumeUserTotpCode(rc.dataDir, rc.user.id, String(body?.code || body?.totpCode || "").trim());
  if (!totpCheck.ok) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: totpCheck.reason === "replayed" ? "该动态验证码已被使用，请等待下一组 6 位验证码" : "重置恢复码需提供当前有效的 6 位动态验证码或备用恢复码" });
  }
  const out = regenerateUserRecoveryCodes(rc.dataDir, rc.user.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("security.2fa_recovery_regen", rc.user.username, "重新生成 8 组 2FA 备用恢复码（旧码作废）");
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: "已重新生成 8 组备用恢复码，旧恢复码已全部失效" });
});

router.delete("/api/user/2fa", requireLoggedInUser, async (rc) => {
  const info = getUserTotpInfo(rc.dataDir, rc.user.id);
  if (info?.enabled) {
    const body = await rc.readBody(rc.req).catch(() => ({}));
    const totpCheck = consumeUserTotpCode(rc.dataDir, rc.user.id, String(body?.code || body?.totpCode || "").trim());
    if (!totpCheck.ok) {
      return rc.sendJson(rc.res, 400, { code: 400, msg: totpCheck.reason === "replayed" ? "该动态验证码已被使用，请等待下一组 6 位验证码" : "关闭 2FA 需提供当前有效的 6 位动态验证码或 8 位备用恢复码" });
    }
  }
  const out = disableUserTotp(rc.dataDir, rc.user.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("security.2fa_disable", rc.user.username, "关闭 TOTP 2FA 双因素认证");
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: "已关闭 2FA 双因素认证" });
});

// 管理员 TOTP 2FA
router.get("/api/admin/2fa", requireAdminAccountMw, (rc) => {
  const info = getUserTotpInfo(rc.dataDir, rc.curUser.id);
  rc.sendJson(rc.res, 200, { code: 200, enabled: Boolean(info?.enabled), recoveryRemaining: Number(info?.recoveryRemaining || 0), username: rc.curUser.username });
});

router.post("/api/admin/2fa/setup", requireAdminAccountMw, (rc) => {
  const out = beginUserTotpSetup(rc.dataDir, rc.curUser.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/2fa/confirm", requireAdminAccountMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = confirmUserTotpSetup(rc.dataDir, rc.curUser.id, body?.code);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("security.2fa_enable", rc.curUser.username, "启用管理员 TOTP 双因素认证");
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: "已成功启用 2FA 双因素认证" });
});

router.delete("/api/admin/2fa", requireAdminAccountMw, async (rc) => {
  const info = getUserTotpInfo(rc.dataDir, rc.curUser.id);
  if (info?.enabled) {
    const body = await rc.readBody(rc.req).catch(() => ({}));
    const totpCheck = consumeUserTotpCode(rc.dataDir, rc.curUser.id, String(body?.code || body?.totpCode || "").trim());
    if (!totpCheck.ok) {
      return rc.sendJson(rc.res, 400, { code: 400, msg: totpCheck.reason === "replayed" ? "该动态验证码已被使用，请等待下一组 6 位验证码" : "关闭 2FA 需提供当前有效的 6 位动态验证码或 8 位备用恢复码" });
    }
  }
  const out = disableUserTotp(rc.dataDir, rc.curUser.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("security.2fa_disable", rc.curUser.username, "关闭管理员 2FA 双因素认证");
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: "已关闭 2FA 双因素认证" });
});

// 全局安全策略、告警 Webhook、安全事件与全员下线
router.get("/api/admin/security/policy", requireSuperAdminMw, (rc) => {
  const ip = getClientIp(rc.req);
  const inAdminWhitelist = Boolean(
    findMatchingIpRule(rc.dataDir, ip, "whitelist") || findMatchingIpRule(rc.dataDir, ip, "admin_whitelist")
  );
  rc.sendJson(rc.res, 200, {
    code: 200,
    policy: getSecurityPolicy(rc.dataDir),
    currentClient: { ip, ...classifyIpNetwork(ip, rc.req), inAdminWhitelist, telemetry: inspectClientTelemetry(rc.req) }
  });
});

router.put("/api/admin/security/policy", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const curIp = getClientIp(rc.req);
  const curNet = classifyIpNetwork(curIp, rc.req);
  const hasGlobalWl = Boolean(findMatchingIpRule(rc.dataDir, curIp, "whitelist"));
  const hasAdminWl = hasGlobalWl || Boolean(findMatchingIpRule(rc.dataDir, curIp, "admin_whitelist"));
  if (body?.access?.adminIpWhitelistOnly && !hasAdminWl) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: `当前管理端 IP (${curIp}) 不在白名单中，请先点击「将本机 IP 加入后台白名单」后再开启` });
  }
  if (body?.access?.privateNetOnly && curNet.netType === "public" && !hasGlobalWl) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: `当前管理端为公网 IP (${curIp})，请先加入全局白名单再开启「仅限内网/私网」` });
  }
  const out = saveSecurityPolicy(rc.dataDir, body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("security.policy_update", "security_policy", "更新全局安全与风控策略");
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/security/webhook-test", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = await sendTestWebhook(body?.url || getSecurityPolicy(rc.dataDir).webhook.url);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/security/events", requireSuperAdminMw, (rc) => {
  const events = listSecurityEvents(rc.dataDir, {
    limit: Number(rc.url.searchParams.get("limit") || 120),
    eventType: rc.url.searchParams.get("type") || "",
    keyword: rc.url.searchParams.get("q") || ""
  });
  rc.sendJson(rc.res, 200, { code: 200, events });
});

router.delete("/api/admin/security/events", requireSuperAdminMw, (rc) => {
  const out = clearSecurityEvents(rc.dataDir);
  rc.audit?.("security.events_clear", "ALL", `清理 ${out.removed} 条拦截日志`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/security/kick-all", requireSuperAdminMw, async (rc) => {
  const { req, res, userStore, dataDir, readBody, sendJson } = rc;
  const body = await readBody(req).catch(() => ({}));
  const curUser = getUserFromRequest(req, userStore);
  const keepSids = getAllSessionIdsFromRequest(req);
  const userSid = curUser?.sessionId || getUserSessionIdFromRequest(req);
  const adminSid = getAdminSessionIdFromRequest(req);
  const keepSelf = body?.keepSelf !== false;
  const out = revokeAllSessions(dataDir, keepSelf ? { exceptUserId: curUser?.id || "", exceptSessionIds: keepSids } : {});
  const rotated = Boolean(body?.rotateSecret && !process.env.AUTH_SECRET);
  const extraHeaders = {};
  if (rotated) {
    rotateAuthSecret(getDb(dataDir));
    if (keepSelf) {
      const isHttps = isHttpsRequest(req);
      const sesCfg = getSecurityPolicy(dataDir).sessions;
      const admTtlMs = Math.max(1, sesCfg.adminSessionHours) * 3600 * 1000;
      const newCookies = [];
      if (curUser) newCookies.push(buildUserCookie(createUserToken(curUser, { sessionId: userSid, ttlMs: admTtlMs }), isHttps, admTtlMs));
      if (adminSid) newCookies.push(buildSessionCookie(createSessionToken({ sessionId: adminSid, ttlMs: admTtlMs }), isHttps, admTtlMs));
      if (newCookies.length) extraHeaders["Set-Cookie"] = newCookies.length === 1 ? newCookies[0] : newCookies;
    }
  }
  rc.audit?.("security.kick_all", "ALL", `全员下线 ${out.revokedSessions} 个会话${rotated ? "并轮换签名密钥" : ""}`);
  const extraTip = body?.rotateSecret && process.env.AUTH_SECRET ? "（已通过环境变量固定 AUTH_SECRET，需修改环境变量生效）" : "";
  sendJson(res, 200, { code: 200, ...out, msg: `已强制下线 ${out.revokedSessions} 个在线会话${extraTip}` }, extraHeaders);
});

// IP 黑白名单规则
router.get("/api/admin/ip-rules", requireSuperAdminMw, (rc) => {
  const ip = getClientIp(rc.req);
  const rules = listIpRules(rc.dataDir, {
    ruleType: rc.url.searchParams.get("type") || "",
    includeExpired: rc.url.searchParams.get("includeExpired") === "1"
  });
  const inAdminWhitelist = Boolean(
    findMatchingIpRule(rc.dataDir, ip, "whitelist") || findMatchingIpRule(rc.dataDir, ip, "admin_whitelist")
  );
  rc.sendJson(rc.res, 200, { code: 200, rules, inAdminWhitelist });
});

router.post("/api/admin/ip-rules", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  if (!body?.ruleType && body?.type) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "请使用 ruleType 字段指定规则类型（blacklist / whitelist / admin_whitelist）" });
  }
  const effectiveType = body?.ruleType || "blacklist";
  const curIp = getClientIp(rc.req);
  if (effectiveType === "blacklist" && matchIpOrCidr(curIp, body?.cidr) && !findMatchingIpRule(rc.dataDir, curIp, "whitelist")) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: `不能将包含当前管理端 IP (${curIp}) 的地址加入黑名单，防止自我锁定` });
  }
  const actor = getUserFromRequest(rc.req, rc.userStore);
  const out = addIpRule(rc.dataDir, { ...body, ruleType: effectiveType, createdBy: actor?.username || "admin" });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("ip_rule.add", fmtIpRuleTarget(out.ruleType, out.cidr), body?.reason || (body?.durationMinutes ? `有效期 ${body.durationMinutes} 分钟` : "永久生效"));
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/admin/ip-rules/:id", requireSuperAdminMw, (rc) => {
  const { id } = rc.params;
  const curIp = getClientIp(rc.req);
  const curPolicy = getSecurityPolicy(rc.dataDir);
  const allRules = listIpRules(rc.dataDir);
  const target = allRules.find((r) => r.id === id);
  if (target && (target.ruleType === "whitelist" || target.ruleType === "admin_whitelist")) {
    const rest = allRules.filter((r) => r.id !== id);
    const stillGlobal = rest.some((r) => r.ruleType === "whitelist" && matchIpOrCidr(curIp, r.cidr));
    const stillAdmin = stillGlobal || rest.some((r) => r.ruleType === "admin_whitelist" && matchIpOrCidr(curIp, r.cidr));
    if (curPolicy.access.adminIpWhitelistOnly && !stillAdmin) {
      return rc.sendJson(rc.res, 400, { code: 400, msg: "后台 IP 白名单已开启，禁止删除覆盖当前管理端的最后一条白名单规则" });
    }
    if (curPolicy.access.privateNetOnly && classifyIpNetwork(curIp, rc.req).netType === "public" && !stillGlobal) {
      return rc.sendJson(rc.res, 400, { code: 400, msg: "仅限内网访问已开启，禁止删除覆盖当前公网管理端的最后一条全局白名单" });
    }
  }
  const out = deleteIpRule(rc.dataDir, id);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("ip_rule.delete", target ? fmtIpRuleTarget(target.ruleType, target.cidr) : id, target?.reason ? `原备注：${target.reason}` : "");
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

// 在线会话与单用户安全操作
router.get("/api/admin/sessions", requireSuperAdminMw, (rc) => {
  const tracked = ensureTrackedSession(rc.dataDir, rc.req, rc.userStore);
  const mySidSet = new Set([...getAllSessionIdsFromRequest(rc.req), ...(tracked.sessionId ? [tracked.sessionId] : [])]);
  const targetUid = rc.url.searchParams.get("userId") || "";
  const sessions = listActiveSessions(rc.dataDir, { userId: targetUid, limit: 250 })
    .map((s) => ({ ...s, isCurrent: mySidSet.has(s.id) }));
  sendJsonCached(rc.req, rc.res, { code: 200, sessions }, {
    scopeKey: buildAuthEtagScope({ isSuperAdmin: true, apiKeyId: rc.req?._qsApiKey?.id || "", extra: `ases:${targetUid}:${[...mySidSet].sort().join(",")}` }),
    extraHeaders: tracked.setCookie ? { "Set-Cookie": tracked.setCookie } : {},
    fallbackSendJson: rc.sendJson
  });
});

router.delete("/api/admin/sessions/:sid", requireSuperAdminMw, (rc) => {
  const sesSnap = getDb(rc.dataDir).prepare("SELECT username, nickname, ip, device_summary, device_model FROM user_sessions WHERE id = ?").get(rc.params.sid);
  const out = revokeSession(rc.dataDir, rc.params.sid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  const target = sesSnap ? fmtUserTarget(sesSnap, rc.params.sid) : rc.params.sid;
  const detail = sesSnap ? `${sesSnap.device_summary || sesSnap.device_model || "未知设备"} · IP ${sesSnap.ip || "-"}` : "";
  rc.audit?.("session.revoke", target, detail);
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.post("/api/admin/users/:uid/kick", requireSuperAdminMw, (rc) => {
  const out = kickUserSessions(rc.dataDir, rc.params.uid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("user.kick", out.username, `强制下线（吊销 ${out.revokedSessions} 个会话）`);
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: `已强制下线 ${out.username}` });
});

router.post("/api/admin/users/:uid/unlock", requireSuperAdminMw, (rc) => {
  const snap = rc.userStore.getUserById(rc.params.uid);
  const out = unlockUserAccount(rc.dataDir, rc.params.uid);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("user.unlock", fmtUserTarget(snap, rc.params.uid), "管理员手动解除登录锁定");
  rc.sendJson(rc.res, 200, { code: 200, ok: true, msg: "已解除该账号的临时锁定" });
});

router.get("/api/admin/users/:uid/login-history", requireSuperAdminMw, (rc) => {
  const { uid } = rc.params;
  const mySidSet = new Set(getAllSessionIdsFromRequest(rc.req));
  rc.sendJson(rc.res, 200, {
    code: 200,
    logs: listLoginLogs(rc.dataDir, { userId: uid, limit: 80 }),
    devices: listTrustedDevices(rc.dataDir, uid),
    sessions: listActiveSessions(rc.dataDir, { userId: uid, limit: 20 }).map((s) => ({ ...s, isCurrent: mySidSet.has(s.id) }))
  });
});

router.delete("/api/admin/users/:uid/devices/:devId", requireSuperAdminMw, (rc) => {
  const { uid, devId } = rc.params;
  const snap = rc.userStore.getUserById(uid);
  const out = removeTrustedDevice(rc.dataDir, uid, devId);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("user.device_unbind", fmtUserTarget(snap, uid), `解绑信任设备：${devId}`);
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

// 登录日志聚合与归属地补查
router.get("/api/admin/login-logs/aggregate", requireSuperAdminMw, (rc) =>
  rc.sendJson(rc.res, 200, {
    code: 200,
    groups: aggregateLoginLogsByIp(rc.dataDir, { limit: 120, sinceHours: Number(rc.url.searchParams.get("hours") || 0) })
  }));

router.post("/api/admin/login-logs/backfill", requireSuperAdminMw, async (rc) => {
  const out = await backfillMissingIpGeo(rc.dataDir, 40);
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: `已检查 ${out.checkedIps} 个 IP，成功补全 ${out.resolvedIps} 个（更新 ${out.updatedRows} 条记录）` });
});

// 多邀请码管理（支持分级管理员按管辖组织发码）
router.get("/api/admin/invites", requireOrgActorMw, (rc) => {
  const all = listInviteCodes(rc.dataDir);
  const invites = rc.actor.isSuperAdmin ? all : all.filter((i) => i.orgId && rc.actor.manageableSet.has(i.orgId));
  rc.sendJson(rc.res, 200, { code: 200, invites });
});

const maskInviteCode = (code) => {
  const s = String(code || "").trim();
  if (s.length <= 4) return "***";
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
};

router.post("/api/admin/invites", requireOrgActorMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const orgChk = validateScopedUserOrgInput(rc.actor, rc.dataDir, body);
  if (orgChk.error) return rc.sendJson(rc.res, 403, { code: 403, msg: orgChk.error });
  if (body?.grantRole === "org_manager" && !rc.actor.isSuperAdmin) {
    const strictSet = new Set(rc.actor.scope?.strictDescendantOrgIds || []);
    if (!body?.orgId || !strictSet.has(String(body.orgId))) {
      return rc.sendJson(rc.res, 403, { code: 403, msg: "分级管理员仅可为下级组织节点创建管理权限邀请码" });
    }
  }
  const out = createInviteCode(rc.dataDir, { ...body, createdBy: rc.actor.user?.id || "__admin__" });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  const roleDesc = out.invite.grantRole === "org_manager" ? "（申请管理权限·需审批）" : (out.invite.requireApproval ? "（入班·需审批）" : "");
  rc.audit?.("invite.create", `${out.invite.id} (${maskInviteCode(out.invite.code)})`, `${out.invite.orgPath || out.invite.groupName || "未绑班"}${roleDesc}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

const guardScopedInviteMw = (rc) => {
  if (!requireOrgActorMw(rc)) return false;
  if (rc.actor.isSuperAdmin) return true;
  const row = getDb(rc.dataDir).prepare("SELECT org_id FROM invite_codes WHERE id = ?").get(rc.params.id);
  if (!row) { rc.sendJson(rc.res, 404, { code: 404, msg: "邀请码不存在" }); return false; }
  if (!row.org_id || !rc.actor.manageableSet.has(row.org_id)) {
    rc.sendJson(rc.res, 403, { code: 403, msg: "无权操作管辖范围之外的邀请码" });
    return false;
  }
  return true;
};

router.put("/api/admin/invites/:id", guardScopedInviteMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = toggleInviteCode(rc.dataDir, rc.params.id, Boolean(body?.enabled));
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.delete("/api/admin/invites/:id", guardScopedInviteMw, (rc) => {
  const invSnap = getDb(rc.dataDir).prepare("SELECT code, group_name FROM invite_codes WHERE id = ?").get(rc.params.id);
  const out = deleteInviteCode(rc.dataDir, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  const masked = invSnap?.code ? `${rc.params.id} (${maskInviteCode(invSnap.code)})` : rc.params.id;
  rc.audit?.("invite.delete", masked, invSnap?.group_name ? `原绑定：${invSnap.group_name}` : "");
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

/** 安全治理中心全套路由：策略、IP 规则、事件、会话、设备锁、多邀请码与 2FA */
export const handleSecurityRoutes = (req, res, url, ctx) => router.handle(req, res, url, ctx);

export { handleSecurityRoutes as handle };
