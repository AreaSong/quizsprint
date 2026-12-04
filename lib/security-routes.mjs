import { buildSessionCookie, buildUserCookie, createSessionToken, createUserToken, getAdminSessionIdFromRequest, getAllSessionIdsFromRequest, getSessionIdFromRequest, getUserFromRequest, getUserSessionIdFromRequest, rotateAuthSecret } from "./auth.mjs";
import { getDb } from "./db.mjs";
import { inspectClientTelemetry } from "./device-telemetry.mjs";
import { getClientIp } from "./http-guard.mjs";
import { backfillMissingIpGeo, classifyIpNetwork, matchIpOrCidr } from "./ip-intel.mjs";
import { aggregateLoginLogsByIp, listLoginLogs } from "./login-log.mjs";
import { ensureTrackedSession } from "./security-guard.mjs";
import { requireOrgAdminOrSuper, validateScopedUserOrgInput } from "./org-auth.mjs";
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
} from "./security-policy.mjs";
import {
  createInviteCode,
  deleteInviteCode,
  kickUserSessions,
  listActiveSessions,
  listInviteCodes,
  listTrustedDevices,
  removeTrustedDevice,
  revokeAllSessions,
  revokeOtherUserSessions,
  revokeSession,
  toggleInviteCode
} from "./session-store.mjs";
import { beginUserTotpSetup, confirmUserTotpSetup, disableUserTotp, getUserTotpInfo, verifyTotpCode } from "./totp.mjs";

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

const handleUserSelfSecurityRoutes = async (req, res, pathname, ctx) => {
  const { userStore, sendJson } = ctx;
  const method = req.method || "GET";
  if (method === "GET" && pathname === "/api/user/sessions") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const tracked = ensureTrackedSession(ctx.dataDir, req, userStore);
    const curSid = tracked.sessionId || getSessionIdFromRequest(req);
    const sessions = listActiveSessions(ctx.dataDir, { userId: user.id }).map((s) => sanitizeSelfSession(s, curSid));
    return sendJson(res, 200, { code: 200, sessions }, tracked.setCookie ? { "Set-Cookie": tracked.setCookie } : {}), true;
  }
  if (method === "POST" && pathname === "/api/user/sessions/revoke-others") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const curSid = getSessionIdFromRequest(req);
    const out = revokeOtherUserSessions(ctx.dataDir, user.id, curSid);
    return sendJson(res, 200, { code: 200, ...out, msg: `已退出其他 ${out.revoked} 台设备` }), true;
  }
  const mySesMatch = pathname.match(/^\/api\/user\/sessions\/([^/]+)$/);
  if (mySesMatch && method === "DELETE") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const out = revokeSession(ctx.dataDir, decodeURIComponent(mySesMatch[1]), { ownerUserId: user.id });
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ok: true }), true;
  }
  if (method === "GET" && pathname === "/api/user/login-history") {
    const user = getUserFromRequest(req, userStore);
    if (!user) return sendJson(res, 401, { code: 401, msg: "请先登录账号" }), true;
    const logs = listLoginLogs(ctx.dataDir, { userId: user.id, limit: 30 }).map(sanitizeSelfLoginLog);
    return sendJson(res, 200, { code: 200, logs }), true;
  }
  return false;
};

const handleAdmin2faRoutes = async (req, res, pathname, ctx) => {
  const { userStore, readBody, sendJson, requireAdmin } = ctx;
  const method = req.method || "GET";
  if (!pathname.startsWith("/api/admin/2fa")) return false;
  if (!requireAdmin(req, res)) return true;
  const curUser = getUserFromRequest(req, userStore);
  if (!curUser) {
    return sendJson(res, 400, { code: 400, msg: "2FA 需绑定到具体管理员账号，请使用管理员用户名登录" }), true;
  }
  if (method === "GET" && pathname === "/api/admin/2fa") {
    const info = getUserTotpInfo(ctx.dataDir, curUser.id);
    return sendJson(res, 200, { code: 200, enabled: Boolean(info?.enabled), username: curUser.username }), true;
  }
  if (method === "POST" && pathname === "/api/admin/2fa/setup") {
    const out = beginUserTotpSetup(ctx.dataDir, curUser.id);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "POST" && pathname === "/api/admin/2fa/confirm") {
    const body = await readBody(req);
    const out = confirmUserTotpSetup(ctx.dataDir, curUser.id, body?.code);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("security.2fa_enable", curUser.username, "启用管理员 TOTP 双因素认证");
    return sendJson(res, 200, { code: 200, ...out, msg: "已成功启用 2FA 双因素认证" }), true;
  }
  if (method === "DELETE" && pathname === "/api/admin/2fa") {
    const info = getUserTotpInfo(ctx.dataDir, curUser.id);
    if (info?.enabled) {
      const body = await readBody(req).catch(() => ({}));
      const code = String(body?.code || body?.totpCode || "").trim();
      if (!verifyTotpCode(info.secret, code)) {
        return sendJson(res, 400, { code: 400, msg: "关闭 2FA 需提供当前有效的 6 位动态验证码" }), true;
      }
    }
    const out = disableUserTotp(ctx.dataDir, curUser.id);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("security.2fa_disable", curUser.username, "关闭管理员 2FA 双因素认证");
    return sendJson(res, 200, { code: 200, ...out, msg: "已关闭 2FA 双因素认证" }), true;
  }
  return false;
};

/** 安全治理中心全套路由：策略、IP 规则、事件、会话、设备锁、多邀请码与 2FA */
export const handleSecurityRoutes = async (req, res, url, ctx) => {
  const method = req.method || "GET";
  const pathname = url.pathname;
  const { userStore, readBody, sendJson, requireAdmin } = ctx;

  if (await handleUserSelfSecurityRoutes(req, res, pathname, ctx)) return true;
  if (await handleAdmin2faRoutes(req, res, pathname, ctx)) return true;

  // 当前请求自检（用于前端展示管理员自身 IP，避免误封自己）
  if (method === "GET" && pathname === "/api/admin/security/policy") {
    if (!requireAdmin(req, res)) return true;
    const ip = getClientIp(req);
    return sendJson(res, 200, {
      code: 200,
      policy: getSecurityPolicy(ctx.dataDir),
      currentClient: { ip, ...classifyIpNetwork(ip, req), telemetry: inspectClientTelemetry(req) }
    }), true;
  }
  if (method === "PUT" && pathname === "/api/admin/security/policy") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    const curIp = getClientIp(req);
    const curNet = classifyIpNetwork(curIp, req);
    const hasGlobalWl = Boolean(findMatchingIpRule(ctx.dataDir, curIp, "whitelist"));
    const hasAdminWl = hasGlobalWl || Boolean(findMatchingIpRule(ctx.dataDir, curIp, "admin_whitelist"));
    if (body?.access?.adminIpWhitelistOnly && !hasAdminWl) {
      return sendJson(res, 400, { code: 400, msg: `当前管理端 IP (${curIp}) 不在白名单中，请先点击「将本机 IP 加入后台白名单」后再开启` }), true;
    }
    if (body?.access?.privateNetOnly && curNet.netType === "public" && !hasGlobalWl) {
      return sendJson(res, 400, { code: 400, msg: `当前管理端为公网 IP (${curIp})，请先加入全局白名单再开启「仅限内网/私网」` }), true;
    }
    const out = saveSecurityPolicy(ctx.dataDir, body);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("security.policy_update", "security_policy", "更新全局安全与风控策略");
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "POST" && pathname === "/api/admin/security/webhook-test") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    const out = await sendTestWebhook(body?.url || getSecurityPolicy(ctx.dataDir).webhook.url);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "GET" && pathname === "/api/admin/security/events") {
    if (!requireAdmin(req, res)) return true;
    const events = listSecurityEvents(ctx.dataDir, {
      limit: Number(url.searchParams.get("limit") || 120),
      eventType: url.searchParams.get("type") || "",
      keyword: url.searchParams.get("q") || ""
    });
    return sendJson(res, 200, { code: 200, events }), true;
  }
  if (method === "DELETE" && pathname === "/api/admin/security/events") {
    if (!requireAdmin(req, res)) return true;
    const out = clearSecurityEvents(ctx.dataDir);
    ctx.audit?.("security.events_clear", "ALL", `清理 ${out.removed} 条拦截日志`);
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  if (method === "POST" && pathname === "/api/admin/security/kick-all") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req).catch(() => ({}));
    const curUser = getUserFromRequest(req, userStore);
    const keepSids = getAllSessionIdsFromRequest(req);
    const userSid = curUser?.sessionId || getUserSessionIdFromRequest(req);
    const adminSid = getAdminSessionIdFromRequest(req);
    const keepSelf = body?.keepSelf !== false;
    const out = revokeAllSessions(ctx.dataDir, keepSelf ? { exceptUserId: curUser?.id || "", exceptSessionIds: keepSids } : {});
    const rotated = Boolean(body?.rotateSecret && !process.env.AUTH_SECRET);
    const extraHeaders = {};
    if (rotated) {
      rotateAuthSecret(getDb(ctx.dataDir));
      if (keepSelf) {
        const isHttps = req.socket?.encrypted || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
        const newCookies = [];
        if (curUser) newCookies.push(buildUserCookie(createUserToken(curUser, { sessionId: userSid }), isHttps));
        if (adminSid) newCookies.push(buildSessionCookie(createSessionToken({ sessionId: adminSid }), isHttps));
        if (newCookies.length) extraHeaders["Set-Cookie"] = newCookies.length === 1 ? newCookies[0] : newCookies;
      }
    }
    ctx.audit?.("security.kick_all", "ALL", `全员下线 ${out.revokedSessions} 个会话${rotated ? "并轮换签名密钥" : ""}`);
    const extraTip = body?.rotateSecret && process.env.AUTH_SECRET ? "（已通过环境变量固定 AUTH_SECRET，需修改环境变量生效）" : "";
    return sendJson(res, 200, { code: 200, ...out, msg: `已强制下线 ${out.revokedSessions} 个在线会话${extraTip}` }, extraHeaders), true;
  }

  // IP 黑白名单规则
  if (method === "GET" && pathname === "/api/admin/ip-rules") {
    if (!requireAdmin(req, res)) return true;
    const rules = listIpRules(ctx.dataDir, {
      ruleType: url.searchParams.get("type") || "",
      includeExpired: url.searchParams.get("includeExpired") === "1"
    });
    return sendJson(res, 200, { code: 200, rules }), true;
  }
  if (method === "POST" && pathname === "/api/admin/ip-rules") {
    if (!requireAdmin(req, res)) return true;
    const body = await readBody(req);
    const curIp = getClientIp(req);
    if (body?.ruleType === "blacklist" && matchIpOrCidr(curIp, body?.cidr) && !findMatchingIpRule(ctx.dataDir, curIp, "whitelist")) {
      return sendJson(res, 400, { code: 400, msg: `不能将包含当前管理端 IP (${curIp}) 的地址加入黑名单，防止自我锁定` }), true;
    }
    const actor = getUserFromRequest(req, userStore);
    const out = addIpRule(ctx.dataDir, { ...body, createdBy: actor?.username || "admin" });
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("ip_rule.add", `${out.ruleType}:${out.cidr}`, body?.reason || "");
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  const ipRuleMatch = pathname.match(/^\/api\/admin\/ip-rules\/([^/]+)$/);
  if (ipRuleMatch && method === "DELETE") {
    if (!requireAdmin(req, res)) return true;
    const id = decodeURIComponent(ipRuleMatch[1]);
    const curIp = getClientIp(req);
    const curPolicy = getSecurityPolicy(ctx.dataDir);
    const allRules = listIpRules(ctx.dataDir);
    const target = allRules.find((r) => r.id === id);
    if (target && (target.ruleType === "whitelist" || target.ruleType === "admin_whitelist")) {
      const rest = allRules.filter((r) => r.id !== id);
      const stillGlobal = rest.some((r) => r.ruleType === "whitelist" && matchIpOrCidr(curIp, r.cidr));
      const stillAdmin = stillGlobal || rest.some((r) => r.ruleType === "admin_whitelist" && matchIpOrCidr(curIp, r.cidr));
      if (curPolicy.access.adminIpWhitelistOnly && !stillAdmin) {
        return sendJson(res, 400, { code: 400, msg: "后台 IP 白名单已开启，禁止删除覆盖当前管理端的最后一条白名单规则" }), true;
      }
      if (curPolicy.access.privateNetOnly && classifyIpNetwork(curIp, req).netType === "public" && !stillGlobal) {
        return sendJson(res, 400, { code: 400, msg: "仅限内网访问已开启，禁止删除覆盖当前公网管理端的最后一条全局白名单" }), true;
      }
    }
    const out = deleteIpRule(ctx.dataDir, id);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("ip_rule.delete", id);
    return sendJson(res, 200, { code: 200, ok: true }), true;
  }

  // 在线会话与单用户安全操作
  if (method === "GET" && pathname === "/api/admin/sessions") {
    if (!requireAdmin(req, res)) return true;
    const tracked = ensureTrackedSession(ctx.dataDir, req, userStore);
    const mySidSet = new Set([...getAllSessionIdsFromRequest(req), ...(tracked.sessionId ? [tracked.sessionId] : [])]);
    const sessions = listActiveSessions(ctx.dataDir, { userId: url.searchParams.get("userId") || "", limit: 250 })
      .map((s) => ({ ...s, isCurrent: mySidSet.has(s.id) }));
    return sendJson(res, 200, { code: 200, sessions }, tracked.setCookie ? { "Set-Cookie": tracked.setCookie } : {}), true;
  }
  const sesDelMatch = pathname.match(/^\/api\/admin\/sessions\/([^/]+)$/);
  if (sesDelMatch && method === "DELETE") {
    if (!requireAdmin(req, res)) return true;
    const sid = decodeURIComponent(sesDelMatch[1]);
    const out = revokeSession(ctx.dataDir, sid);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("session.revoke", sid);
    return sendJson(res, 200, { code: 200, ok: true }), true;
  }

  const userKickMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/kick$/);
  if (userKickMatch && method === "POST") {
    if (!requireAdmin(req, res)) return true;
    const uid = decodeURIComponent(userKickMatch[1]);
    const out = kickUserSessions(ctx.dataDir, uid);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("user.kick", out.username, `强制下线（吊销 ${out.revokedSessions} 个会话）`);
    return sendJson(res, 200, { code: 200, ...out, msg: `已强制下线 ${out.username}` }), true;
  }
  const userUnlockMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/unlock$/);
  if (userUnlockMatch && method === "POST") {
    if (!requireAdmin(req, res)) return true;
    const uid = decodeURIComponent(userUnlockMatch[1]);
    const out = unlockUserAccount(ctx.dataDir, uid);
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("user.unlock", uid, "管理员手动解除登录锁定");
    return sendJson(res, 200, { code: 200, ok: true, msg: "已解除该账号的临时锁定" }), true;
  }
  const userHistMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/login-history$/);
  if (userHistMatch && method === "GET") {
    if (!requireAdmin(req, res)) return true;
    const uid = decodeURIComponent(userHistMatch[1]);
    const mySidSet = new Set(getAllSessionIdsFromRequest(req));
    return sendJson(res, 200, {
      code: 200,
      logs: listLoginLogs(ctx.dataDir, { userId: uid, limit: 80 }),
      devices: listTrustedDevices(ctx.dataDir, uid),
      sessions: listActiveSessions(ctx.dataDir, { userId: uid, limit: 20 }).map((s) => ({ ...s, isCurrent: mySidSet.has(s.id) }))
    }), true;
  }
  const userDevDelMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/devices\/([^/]+)$/);
  if (userDevDelMatch && method === "DELETE") {
    if (!requireAdmin(req, res)) return true;
    const out = removeTrustedDevice(ctx.dataDir, decodeURIComponent(userDevDelMatch[1]), decodeURIComponent(userDevDelMatch[2]));
    if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
    ctx.audit?.("user.device_unbind", decodeURIComponent(userDevDelMatch[1]), decodeURIComponent(userDevDelMatch[2]));
    return sendJson(res, 200, { code: 200, ok: true }), true;
  }

  // 登录日志增强：IP 聚合 + 归属地一键补查
  if (method === "GET" && pathname === "/api/admin/login-logs/aggregate") {
    if (!requireAdmin(req, res)) return true;
    return sendJson(res, 200, { code: 200, groups: aggregateLoginLogsByIp(ctx.dataDir, { limit: 120 }) }), true;
  }
  if (method === "POST" && pathname === "/api/admin/login-logs/backfill") {
    if (!requireAdmin(req, res)) return true;
    const out = await backfillMissingIpGeo(ctx.dataDir, 40);
    return sendJson(res, 200, { code: 200, ...out, msg: `已检查 ${out.checkedIps} 个 IP，成功补全 ${out.resolvedIps} 个（更新 ${out.updatedRows} 条记录）` }), true;
  }

  // 多邀请码管理（支持分级管理员按管辖组织发码）
  if (method === "GET" && pathname === "/api/admin/invites") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const all = listInviteCodes(ctx.dataDir);
    const invites = actor.isSuperAdmin ? all : all.filter((i) => i.orgId && actor.manageableSet.has(i.orgId));
    return sendJson(res, 200, { code: 200, invites }), true;
  }
  if (method === "POST" && pathname === "/api/admin/invites") {
    const actor = requireOrgAdminOrSuper(req, res, ctx);
    if (!actor) return true;
    const body = await readBody(req);
    const orgChk = validateScopedUserOrgInput(actor, ctx.dataDir, body);
    if (orgChk.error) return sendJson(res, 403, { code: 403, msg: orgChk.error }), true;
    const out = createInviteCode(ctx.dataDir, body);
    if (out.error) return sendJson(res, 400, { code: 400, msg: out.error }), true;
    ctx.audit?.("invite.create", out.invite.code, out.invite.orgPath || out.invite.groupName || "未绑班");
    return sendJson(res, 200, { code: 200, ...out }), true;
  }
  const invMatch = pathname.match(/^\/api\/admin\/invites\/([^/]+)$/);
  if (invMatch) {
    const id = decodeURIComponent(invMatch[1]);
    if (method === "PUT" || method === "DELETE") {
      const actor = requireOrgAdminOrSuper(req, res, ctx);
      if (!actor) return true;
      if (!actor.isSuperAdmin) {
        const row = getDb(ctx.dataDir).prepare("SELECT org_id FROM invite_codes WHERE id = ?").get(id);
        if (!row) return sendJson(res, 404, { code: 404, msg: "邀请码不存在" }), true;
        if (!row.org_id || !actor.manageableSet.has(row.org_id)) {
          return sendJson(res, 403, { code: 403, msg: "无权操作管辖范围之外的邀请码" }), true;
        }
      }
      if (method === "PUT") {
        const body = await readBody(req);
        const out = toggleInviteCode(ctx.dataDir, id, Boolean(body?.enabled));
        if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
        return sendJson(res, 200, { code: 200, ok: true }), true;
      }
      const out = deleteInviteCode(ctx.dataDir, id);
      if (out.error) return sendJson(res, 404, { code: 404, msg: out.error }), true;
      ctx.audit?.("invite.delete", id);
      return sendJson(res, 200, { code: 200, ok: true }), true;
    }
  }

  return false;
};
