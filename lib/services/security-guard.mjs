import {
  buildBoundDeviceCookie, buildSessionCookie, buildUserCookie, createSessionToken, createUserToken,
  generateServerDeviceId, getAdminCookiePayload, getBoundDeviceIdFromRequest, getUserFromRequest, isAdminRequest, safeEqualStr
} from "./auth.mjs";
import { resolveScopedApiKeyFromReq } from "../stores/scoped-key-store.mjs";
import { checkDevicePolicy, inspectClientTelemetry } from "./device-telemetry.mjs";
import { createRateLimiter, getClientIp, getRateLimitTier, isHttpsRequest } from "../core/http-guard.mjs";
import { classifyIpNetwork, enrichIpGeoAsync, extractCloudflareGeoHint, getCachedGeo } from "./ip-intel.mjs";
import { recordLoginEvent } from "./login-log.mjs";
import {
  checkUserLocked, evaluateBruteForceAfterFail, findMatchingIpRule, getSecurityPolicy,
  incrementIpRuleHit, recordSecurityEvent, validatePasswordByPolicy
} from "./security-policy.mjs";
import { applyPostRegisterInviteEffects } from "../stores/invite-workflow-store.mjs";
import { cancelDeactivationOnLogin, checkReregisterCooldown, purgeExpiredDeactivations } from "../stores/deactivation-store.mjs";
import { consumeInviteCode, createUserSession, verifyInviteCodeOnly, verifyOrBindTrustedDevice } from "../stores/session-store.mjs";
import { consumeUserTotpCode, getUserTotpInfo } from "./totp.mjs";
import { checkAuthCaptcha, clearLoginFailForCaptcha, recordLoginFailForCaptcha } from "./captcha.mjs";

const MAINT_ALLOW = new Set([
  "/health", "/api/bootstrap", "/api/site/info", "/api/auth/me", "/api/auth/login", "/api/auth/logout",
  "/api/auth/providers", "/api/auth/passkey/login/options", "/api/auth/passkey/login/verify",
  "/api/user/me", "/api/user/login", "/api/user/logout", "/api/telemetry/beacon"
]);
const BOT_GUARD_PATHS = new Set([
  "/api/user/login", "/api/user/register", "/api/auth/login", "/api/auth/recovery-lookup", "/api/auth/recovery-request",
  "/api/auth/recovery-reset-password", "/api/auth/recovery-disable-2fa", "/api/auth/recovery-check-step", "/api/auth/recovery-complete-auto-reset",
  "/api/auth/passkey/login/verify", "/api/auth/oauth/complete-register", "/api/auth/oauth/bind-existing"
]);
const LEGACY_GUARD_PATHS = new Set(["/search", "/probe", "/questions", "/questions/import", "/banks", "/export", "/export.json"]);
const isGuardedApiOrLegacy = (p) => p.startsWith("/api/") || p.startsWith("/uploads/") || LEGACY_GUARD_PATHS.has(p) || p.startsWith("/questions/");
const isStudentExamAction = (p) => /^\/api\/exams\/[^/]+\/(start|draft|submit)$/.test(p);
const isAdminExamRead = (p) => /^\/api\/exams\/[^/]+\/(submissions|analytics|export\.xlsx)$/.test(p);
const isAdminProtectedPath = (method, p) => {
  if (p.startsWith("/api/admin/") || p === "/api/auth/login" || isAdminExamRead(p) || p.endsWith("/quality-check")) return true;
  if (method === "GET" || method === "HEAD") return false;
  if (p === "/api/upload/image" || p === "/api/banks/merge" || p.startsWith("/api/parse/") || p === "/api/ai/parse" || p === "/api/ai/generate") return true;
  if (p.startsWith("/api/banks") || p.startsWith("/api/subjects")) return true;
  if (p.startsWith("/api/exams") && !isStudentExamAction(p)) return true;
  if (p === "/questions" || p === "/questions/import" || p.startsWith("/questions/")) return true;
  return false;
};

const hasVerifiedApiKey = (req, dataDir, userStore) => {
  if (req._qsApiKey) return true;
  const auth = String(req.headers?.authorization || "");
  const raw = String(req.headers?.["x-api-key"] || (auth.startsWith("Bearer ") ? auth.slice(7) : "")).trim();
  if (!raw) return false;
  const rootKey = userStore?.getApiKey?.() || "";
  return Boolean((rootKey && safeEqualStr(raw, rootKey)) || (dataDir && resolveScopedApiKeyFromReq(req, dataDir)));
};

const isCrossOriginCsrfBlocked = (req, method, pathname, { dataDir = "", userStore = null } = {}) => {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  const isProtectedWrite = pathname.startsWith("/api/") || pathname === "/questions" || pathname === "/questions/import";
  if (!isProtectedWrite) return false;
  const cookieHeader = String(req.headers?.cookie || "");
  const hasSessionCookie = /\b(?:as_qb_user|as_qb_session)=/.test(cookieHeader);
  if (!hasSessionCookie && (req.headers?.["x-api-key"] || req.headers?.authorization)) return false;
  if (hasSessionCookie && hasVerifiedApiKey(req, dataDir, userStore)) return false;
  const trustProxy = process.env.TRUST_PROXY === "1";
  const rawHost = (trustProxy ? req.headers?.["x-forwarded-host"] : "") || req.headers?.host || "";
  const host = String(rawHost).split(",")[0].trim().toLowerCase().replace(/:(80|443)$/, "");
  const expectedProto = isHttpsRequest(req) ? "https:" : "http:";
  const origin = String(req.headers?.origin || "").trim();
  if (origin) {
    if (origin === "null") return true;
    if (!host) return false;
    try {
      const parsed = new URL(origin);
      const originHost = parsed.host.toLowerCase().replace(/:(80|443)$/, "");
      return originHost !== host || (hasSessionCookie && parsed.protocol !== expectedProto);
    } catch {
      return true;
    }
  }
  const fetchSite = String(req.headers?.["sec-fetch-site"] || "").trim().toLowerCase();
  if (fetchSite === "cross-site") return true;
  const referer = String(req.headers?.referer || "").trim();
  if (referer && host) {
    try {
      return new URL(referer).host.toLowerCase().replace(/:(80|443)$/, "") !== host;
    } catch {
      return true;
    }
  }
  return false;
};

let dynamicLimiters = null;
let limiterSig = "";
const legacyUpgradeCache = new Map();
export const clearSecurityGuardRuntimeCache = () => { dynamicLimiters = null; limiterSig = ""; legacyUpgradeCache.clear(); };

const getDynamicLimiters = (policy) => {
  const rl = policy.rateLimit || {};
  const authMax = process.env.RATE_LIMIT_MAX ? Number(process.env.RATE_LIMIT_MAX) : (rl.authMax || 25);
  const heavyMax = process.env.HEAVY_RATE_LIMIT_MAX ? Number(process.env.HEAVY_RATE_LIMIT_MAX) : (rl.heavyMax || 60);
  const studyMax = process.env.STUDY_RATE_LIMIT_MAX ? Number(process.env.STUDY_RATE_LIMIT_MAX) : (rl.studyMax || 120);
  const winMs = (rl.windowMinutes || 5) * 60 * 1000;
  const sig = `${authMax}:${heavyMax}:${studyMax}:${winMs}`;
  if (!dynamicLimiters || limiterSig !== sig) {
    limiterSig = sig;
    dynamicLimiters = {
      auth: createRateLimiter({ max: authMax, windowMs: winMs }),
      heavy: createRateLimiter({ max: heavyMax, windowMs: winMs }),
      study: createRateLimiter({ max: studyMax, windowMs: winMs })
    };
  }
  return dynamicLimiters;
};

/** 全局请求级安全守卫：IP 黑白名单、公私网门禁、后台白名单、代理/脚本拦截、维护模式与动态限流 */
export const enforceRequestSecurity = (dataDir, req, res, url, { userStore, sendJson }) => {
  const pathname = url.pathname;
  const method = req.method || "GET";
  if (pathname === "/health" || method === "OPTIONS") return true;
  if (isCrossOriginCsrfBlocked(req, method, pathname, { dataDir, userStore })) {
    sendJson(res, 403, { code: 403, msg: "跨源写请求被安全策略拦截" });
    return false;
  }

  const ip = getClientIp(req);
  const netInfo = classifyIpNetwork(ip, req);
  const policy = getSecurityPolicy(dataDir);
  const isWhitelisted = Boolean(findMatchingIpRule(dataDir, ip, "whitelist"));

  // 1. IP 黑名单拦截（白名单优先放行）
  if (!isWhitelisted) {
    const black = findMatchingIpRule(dataDir, ip, "blacklist");
    if (black) {
      incrementIpRuleHit(dataDir, black.id);
      recordSecurityEvent(dataDir, {
        eventType: "ip_blocked", severity: "high", ip, netType: netInfo.netType, path: pathname,
        detail: `命中黑名单 ${black.cidr}${black.reason ? `：${black.reason}` : ""}`
      });
      sendJson(res, 403, { code: 403, blocked: true, msg: `当前 IP (${ip}) 已被限制访问${black.reason ? `：${black.reason}` : ""}` });
      return false;
    }
  }

  // 2. 仅限私网/内网访问
  if (policy.access.privateNetOnly && !isWhitelisted && netInfo.netType === "public") {
    recordSecurityEvent(dataDir, {
      eventType: "ip_blocked", severity: "warn", ip, netType: netInfo.netType, path: pathname,
      detail: "已开启仅限私网/局域网访问，拦截公网请求"
    });
    sendJson(res, 403, { code: 403, blocked: true, msg: "系统已设置为仅限局域网 / 内网访问" });
    return false;
  }

  // 3. 管理后台与核心管理写接口专属 IP 白名单
  if (isAdminProtectedPath(method, pathname) && policy.access.adminIpWhitelistOnly && !isWhitelisted) {
    const adminAllowed = Boolean(findMatchingIpRule(dataDir, ip, "admin_whitelist"));
    if (!adminAllowed) {
      recordSecurityEvent(dataDir, {
        eventType: "ip_blocked", severity: "high", ip, netType: netInfo.netType, path: pathname,
        detail: "管理后台 IP 白名单拦截"
      });
      sendJson(res, 403, { code: 403, blocked: true, msg: `当前 IP (${ip}) 不在管理后台允许白名单内` });
      return false;
    }
  }

  // 4. 机房/代理 IP 拦截（覆盖业务 API 与油猴接口）
  if (policy.access.blockProxyIp && !isWhitelisted && netInfo.netType === "public" && isGuardedApiOrLegacy(pathname)) {
    const geo = getCachedGeo(dataDir, ip);
    if (geo?.isProxy) {
      recordSecurityEvent(dataDir, {
        eventType: "ip_blocked", severity: "warn", ip, location: geo.label, netType: netInfo.netType, path: pathname,
        detail: `拦截疑似云机房/代理 IP（${geo.isp || geo.org || "代理"}）`
      });
      sendJson(res, 403, { code: 403, blocked: true, msg: "系统已禁止代理 / 云机房 IP 访问" });
      return false;
    }
  }

  // 5. 脚本/无头客户端拦截（认证入口）
  if (policy.access.blockBots && method === "POST" && BOT_GUARD_PATHS.has(pathname)) {
    const tel = inspectClientTelemetry(req);
    if (tel.isBot) {
      recordSecurityEvent(dataDir, {
        eventType: "device_blocked", severity: "warn", ip, netType: netInfo.netType,
        deviceId: tel.deviceId, device: tel.deviceSummary, path: pathname,
        detail: "拦截脚本/无头客户端登录请求"
      });
      sendJson(res, 403, { code: 403, msg: "系统已禁止脚本或无头浏览器执行登录/注册" });
      return false;
    }
  }

  // 6. 紧急维护模式 / 只读熔断（覆盖全部业务 API 与油猴路由，超管不受限）
  if ((policy.maintenance.enabled || policy.maintenance.readonly) && isGuardedApiOrLegacy(pathname) && !MAINT_ALLOW.has(pathname)) {
    const admin = isAdminRequest(req, userStore.getApiKey(), userStore);
    if (!admin) {
      if (policy.maintenance.enabled) {
        sendJson(res, 503, {
          code: 503,
          maintenance: true,
          title: policy.maintenance.title,
          msg: policy.maintenance.message,
          eta: policy.maintenance.eta || "",
          startedAt: policy.maintenance.startedAt || ""
        });
        return false;
      }
      if (policy.maintenance.readonly && method !== "GET" && method !== "HEAD") {
        sendJson(res, 503, { code: 503, readonly: true, msg: "系统当前处于只读维护模式，暂不允许写入" });
        return false;
      }
    }
  }

  // 7. 分级动态限流
  const rlTier = getRateLimitTier(method, pathname);
  if (rlTier) {
    const limiters = getDynamicLimiters(policy);
    const rl = limiters[rlTier]?.check(`${ip}:${rlTier}:${pathname}`);
    if (rl && !rl.allowed) {
      recordSecurityEvent(dataDir, {
        eventType: "rate_limited", severity: "warn", ip, netType: netInfo.netType, path: pathname,
        detail: `触发 ${rlTier} 限流，需等待 ${rl.retryAfterSec}s`
      });
      sendJson(res, 429, { code: 429, msg: `请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` }, { "Retry-After": String(rl.retryAfterSec) });
      return false;
    }
  }
  return true;
};

/** 账号登录完整安全编排：锁定检查、多核异步密码校验、设备准入、2FA 校验、设备锁、会话签发与风控记录 */
export const handleUserLoginWithSecurity = async (dataDir, req, res, body, { userStore, sendJson }) => {
  const username = String(body?.username || "").trim();
  const ip = getClientIp(req);
  const netInfo = classifyIpNetwork(ip, req);
  const boundDid = getBoundDeviceIdFromRequest(req) || generateServerDeviceId();
  req._qsBoundDeviceId = boundDid;
  const telemetry = inspectClientTelemetry(req);
  const policy = getSecurityPolicy(dataDir);

  purgeExpiredDeactivations(dataDir, userStore);
  const lockSt = checkUserLocked(dataDir, username);
  if (lockSt.locked) {
    recordLoginEvent(dataDir, req, { username, status: "failed", reason: `账号已临时锁定（剩余约 ${lockSt.remainMinutes} 分钟）` });
    return sendJson(res, 423, { code: 423, locked: true, msg: `该账号因连续输错密码已被临时锁定，请 ${lockSt.remainMinutes} 分钟后再试或联系管理员解锁` });
  }

  const capChk = checkAuthCaptcha(dataDir, req, body, { scene: "login", username, policy });
  if (!capChk.ok) return sendJson(res, 400, { code: 400, needCaptcha: true, msg: capChk.msg });
  const out = typeof userStore.authenticateAsync === "function"
    ? await userStore.authenticateAsync(body)
    : userStore.authenticate(body);
  if (out.error) {
    recordLoginFailForCaptcha(ip, username);
    const logged = recordLoginEvent(dataDir, req, { username, status: "failed", reason: out.error });
    evaluateBruteForceAfterFail(dataDir, {
      ip, username, location: logged?.location || "", netType: netInfo.netType,
      device: telemetry.deviceSummary, deviceId: telemetry.deviceId
    });
    return sendJson(res, 401, { code: 401, msg: out.error });
  }

  const user = out.user;
  if (user.role !== "admin") {
    const devCheck = checkDevicePolicy(telemetry, policy.access);
    if (!devCheck.allowed) {
      recordLoginEvent(dataDir, req, { userId: user.id, username: user.username, nickname: user.nickname, role: user.role, status: "failed", reason: devCheck.reason });
      recordSecurityEvent(dataDir, {
        eventType: "device_blocked", severity: "warn", ip, netType: netInfo.netType,
        username: user.username, deviceId: telemetry.deviceId, device: telemetry.deviceSummary,
        path: "/api/user/login", detail: devCheck.reason
      });
      return sendJson(res, 403, { code: 403, msg: devCheck.reason });
    }
  }

  // 2FA 校验（支持 6 位 TOTP 动态码或 8 位一次性备用恢复码）
  let recoveryWarning = "";
  const totp = getUserTotpInfo(dataDir, user.id);
  if (totp?.enabled && totp.secret) {
    const code = String(body?.totpCode || "").trim();
    if (!code) return sendJson(res, 401, { code: 401, needTotp: true, msg: "该账号已开启 2FA 双因素认证，请输入 6 位动态验证码或 8 位备用恢复码" });
    const totpCheck = consumeUserTotpCode(dataDir, user.id, code);
    if (!totpCheck.ok) {
      const failReason = totpCheck.reason === "replayed" ? "2FA 动态验证码已被使用" : "2FA 验证码或备用恢复码错误";
      const loggedFail = recordLoginEvent(dataDir, req, { userId: user.id, username: user.username, nickname: user.nickname, role: user.role, status: "failed", reason: failReason });
      evaluateBruteForceAfterFail(dataDir, { ip, username: user.username, location: loggedFail?.location || "", netType: netInfo.netType, device: telemetry.deviceSummary, deviceId: telemetry.deviceId });
      recordSecurityEvent(dataDir, { eventType: "2fa_failed", severity: "high", ip, netType: netInfo.netType, username: user.username, deviceId: telemetry.deviceId, device: telemetry.deviceSummary, path: "/api/user/login", detail: failReason });
      return sendJson(res, 401, { code: 401, needTotp: true, msg: totpCheck.reason === "replayed" ? "该动态验证码已被使用，请等待下一组 6 位验证码" : "动态验证码或备用恢复码错误，请重试" });
    }
    if (totpCheck.usedRecovery) {
      recoveryWarning = totpCheck.remainingRecoveryCodes <= 2
        ? `本次已消耗 1 组备用恢复码（仅剩 ${totpCheck.remainingRecoveryCodes} 组），建议尽快在「个人中心 → 安全」重置恢复码`
        : `本次已消耗 1 组备用恢复码（剩余 ${totpCheck.remainingRecoveryCodes} / 8 组）`;
    }
  }

  // 设备锁校验与信任设备登记
  const cachedGeo = netInfo.netType === "public" ? getCachedGeo(dataDir, ip) : null;
  const initLoc = netInfo.localLabel || cachedGeo?.label || "公网 IP";
  const devBind = verifyOrBindTrustedDevice(dataDir, { user, telemetry, ip, location: initLoc });
  if (!devBind.allowed) {
    recordLoginEvent(dataDir, req, { userId: user.id, username: user.username, nickname: user.nickname, role: user.role, status: "failed", reason: devBind.reason });
    return sendJson(res, 403, { code: 403, deviceLocked: true, msg: devBind.reason });
  }

  const ttlHours = user.role === "admin" ? policy.sessions.adminSessionHours : policy.sessions.studentSessionHours;
  const ttlMs = Math.max(1, ttlHours) * 60 * 60 * 1000;
  const { sessionId } = createUserSession(dataDir, { user, ip, netType: netInfo.netType, location: initLoc, telemetry, ttlMs });
  const logged = recordLoginEvent(dataDir, req, {
    userId: user.id, username: user.username, nickname: user.nickname, role: user.role,
    status: "success", sessionId
  });
  if (user.role === "admin") {
    recordSecurityEvent(dataDir, {
      eventType: "admin_login", severity: logged?.riskFlags?.length ? "high" : "info",
      ip, location: logged?.location || initLoc, netType: netInfo.netType,
      username: user.username, deviceId: telemetry.deviceId, device: telemetry.deviceSummary,
      path: "/api/user/login",
      detail: `管理员登录成功${logged?.riskFlags?.length ? `（风险：${logged.riskFlags.join("、")}）` : ""}`
    });
  }
  clearLoginFailForCaptcha(ip, user.username);
  const deactRes = cancelDeactivationOnLogin(dataDir, user.id);
  const isHttps = isHttpsRequest(req);
  const userCookie = buildUserCookie(createUserToken(user, { sessionId, ttlMs }), isHttps, ttlMs);
  const devCookie = buildBoundDeviceCookie(boundDid, isHttps);
  return sendJson(
    res, 200,
    { code: 200, user: { ...user, sessionId }, ...(deactRes.cancelled ? { deactivationCancelled: true } : {}), ...(recoveryWarning ? { recoveryWarning } : {}) },
    { "Set-Cookie": devCookie ? [userCookie, devCookie] : userCookie }
  );
};

/** 账号注册安全编排：密码强度、多邀请码绑班、会话签发 */
export const handleUserRegisterWithSecurity = async (dataDir, req, res, body, { userStore, sendJson }) => {
  const capChk = checkAuthCaptcha(dataDir, req, body, { scene: "register" });
  if (!capChk.ok) return sendJson(res, 400, { code: 400, needCaptcha: true, msg: capChk.msg });
  purgeExpiredDeactivations(dataDir, userStore);
  const cd = checkReregisterCooldown(dataDir, body?.username);
  if (cd.blocked) return sendJson(res, 403, { code: 403, msg: `该用户名刚完成注销，需在 ${cd.cooldownUntil.slice(0, 16)} 后方可重新注册` });
  const pwdCheck = validatePasswordByPolicy(dataDir, body?.password, body?.username);
  if (pwdCheck.error) return sendJson(res, 400, { code: 400, msg: pwdCheck.error });

  const regPolicy = userStore.getRegistrationPolicy();
  let assignedGroup = "";
  let assignedOrgId = "";
  let matchedInviteId = "";
  let matchedInvite = null;
  if (regPolicy.mode === "closed") {
    return sendJson(res, 403, { code: 403, msg: "当前已关闭自主注册，请联系管理员开通账号" });
  }
  if (regPolicy.mode === "invite") {
    const inv = verifyInviteCodeOnly(dataDir, body?.inviteCode, (c) => userStore.verifyRegistrationPolicy(c));
    if (inv.error) return sendJson(res, 403, { code: 403, msg: inv.error });
    assignedGroup = inv.groupName || "";
    assignedOrgId = inv.orgId || "";
    matchedInviteId = inv.inviteId || "";
    matchedInvite = inv;
  } else if (body?.inviteCode) {
    const inv = verifyInviteCodeOnly(dataDir, body.inviteCode);
    if (inv.ok) {
      if (inv.groupName) assignedGroup = inv.groupName;
      if (inv.orgId) assignedOrgId = inv.orgId;
      matchedInviteId = inv.inviteId || "";
      matchedInvite = inv;
    }
  }

  const ip = getClientIp(req);
  const netInfo = classifyIpNetwork(ip, req);
  const boundDid = getBoundDeviceIdFromRequest(req) || generateServerDeviceId();
  req._qsBoundDeviceId = boundDid;
  const telemetry = inspectClientTelemetry(req);
  const policy = getSecurityPolicy(dataDir);
  if (policy.access.allowedDeviceTypes.length) {
    const devCheck = checkDevicePolicy(telemetry, policy.access);
    if (!devCheck.allowed) return sendJson(res, 403, { code: 403, msg: devCheck.reason });
  }

  // 公开注册严禁信任客户端自填 groupName / orgId，仅采信已核验邀请码绑定的组织/班级
  const regPayload = {
    username: body?.username,
    password: body?.password,
    nickname: body?.nickname,
    ...(assignedOrgId ? { orgId: assignedOrgId } : { groupName: assignedGroup }),
    role: "student"
  };
  const out = typeof userStore.registerAsync === "function"
    ? await userStore.registerAsync(regPayload)
    : userStore.register(regPayload);
  if (out.error) return sendJson(res, 400, { code: 400, msg: out.error });
  if (matchedInviteId && !consumeInviteCode(dataDir, matchedInviteId)) {
    try { userStore.adminDeleteUser(out.user.id); } catch {}
    return sendJson(res, 403, { code: 403, msg: "该邀请码已达到使用次数上限或已失效" });
  }
  applyPostRegisterInviteEffects(dataDir, out.user, matchedInvite);
  const ttlMs = Math.max(1, policy.sessions.studentSessionHours) * 60 * 60 * 1000;
  const cachedGeo = netInfo.netType === "public" ? getCachedGeo(dataDir, ip) : null;
  const initLoc = netInfo.localLabel || cachedGeo?.label || "公网 IP";
  const devBind = verifyOrBindTrustedDevice(dataDir, { user: out.user, telemetry, ip, location: initLoc });
  if (!devBind.allowed) return sendJson(res, 403, { code: 403, deviceLocked: true, msg: devBind.reason });
  const { sessionId } = createUserSession(dataDir, { user: out.user, ip, netType: netInfo.netType, location: initLoc, telemetry, ttlMs });
  recordLoginEvent(dataDir, req, {
    userId: out.user.id, username: out.user.username, nickname: out.user.nickname,
    role: out.user.role, status: "success", reason: assignedGroup ? `邀请码注册（自动入班：${assignedGroup}）` : "新用户注册登录", sessionId
  });
  const isHttps = isHttpsRequest(req);
  const userCookie = buildUserCookie(createUserToken(out.user, { sessionId, ttlMs }), isHttps, ttlMs);
  const devCookie = buildBoundDeviceCookie(boundDid, isHttps);
  return sendJson(
    res, 200,
    { code: 200, user: { ...out.user, sessionId } },
    { "Set-Cookie": devCookie ? [userCookie, devCookie] : userCookie }
  );
};

/** 为管理口令登录创建可追踪会话并签发带 sid 的 Cookie */
export const createAdminPasswordSession = (dataDir, req) => {
  const ip = getClientIp(req);
  const netInfo = classifyIpNetwork(ip, req);
  const telemetry = inspectClientTelemetry(req);
  const cachedGeo = netInfo.netType === "public" ? getCachedGeo(dataDir, ip) : null;
  const cfHint = netInfo.netType === "public" && !cachedGeo ? extractCloudflareGeoHint(req) : null;
  const initLoc = netInfo.localLabel || cachedGeo?.label || cfHint?.label || "公网 IP";
  const ttlMs = Math.max(1, getSecurityPolicy(dataDir).sessions.adminSessionHours) * 60 * 60 * 1000;
  const { sessionId } = createUserSession(dataDir, {
    user: { id: "__admin_password__", username: "admin", nickname: "管理口令", role: "admin" },
    ip, netType: netInfo.netType, location: initLoc, telemetry, ttlMs
  });
  if (netInfo.netType === "public" && !cachedGeo) enrichIpGeoAsync(dataDir, ip, { sessionId });
  const isHttps = isHttpsRequest(req);
  return { sessionId, ttlMs, setCookie: buildSessionCookie(createSessionToken({ sessionId, ttlMs }), isHttps, ttlMs) };
};

const upgradeLegacyKey = (key, builder) => {
  const now = Date.now();
  const hit = legacyUpgradeCache.get(key);
  if (hit && hit.exp > now) return hit.val;
  if (legacyUpgradeCache.size > 1000) {
    for (const [k, v] of legacyUpgradeCache.entries()) if (v.exp <= now) legacyUpgradeCache.delete(k);
  }
  const val = builder();
  legacyUpgradeCache.set(key, { val, exp: now + 5000 });
  return val;
};

/** 无感补登记升级前旧 Cookie 的在线会话（含 5s 并发幂等防重与双 Cookie 兼容；严禁 API Key 身份签发 Cookie） */
export const ensureTrackedSession = (dataDir, req, userStore, explicitUser = null) => {
  if (req?._qsApiKey || req?._qsApiKeyUser) {
    return { sessionId: "", setCookie: "" };
  }
  const user = explicitUser || getUserFromRequest(req, userStore);
  const admCookie = getAdminCookiePayload(req);
  const needsUpgrade = Boolean((user && !user.sessionId) || (admCookie && !admCookie.sid));
  if (!needsUpgrade) {
    return { sessionId: String(user?.sessionId || admCookie?.sid || ""), setCookie: "" };
  }
  const ip = getClientIp(req);
  const telemetry = inspectClientTelemetry(req);
  const setCookies = [];
  let sessionId = "";

  if (user) {
    if (user.sessionId) {
      sessionId = user.sessionId;
    } else {
      const upgraded = upgradeLegacyKey(`${dataDir}:u:${user.id}:${telemetry.deviceId}`, () => {
        const netInfo = classifyIpNetwork(ip, req);
        const cachedGeo = netInfo.netType === "public" ? getCachedGeo(dataDir, ip) : null;
        const cfHint = netInfo.netType === "public" && !cachedGeo ? extractCloudflareGeoHint(req) : null;
        const initLoc = netInfo.localLabel || cachedGeo?.label || cfHint?.label || "公网 IP";
        const sesCfg = getSecurityPolicy(dataDir).sessions;
        const role = user.role || user.userRole || "student";
        const ttlMs = Math.max(1, role === "admin" ? sesCfg.adminSessionHours : sesCfg.studentSessionHours) * 3600 * 1000;
        const { sessionId: sid } = createUserSession(dataDir, {
          user: { ...user, role }, ip, netType: netInfo.netType, location: initLoc, telemetry, ttlMs
        });
        if (netInfo.netType === "public" && !cachedGeo) enrichIpGeoAsync(dataDir, ip, { sessionId: sid });
        const isHttps = isHttpsRequest(req);
        return { sessionId: sid, setCookie: buildUserCookie(createUserToken(user, { sessionId: sid, ttlMs }), isHttps, ttlMs) };
      });
      sessionId = upgraded.sessionId;
      setCookies.push(upgraded.setCookie);
    }
  }
  if (admCookie) {
    if (admCookie.sid) {
      if (!sessionId) sessionId = String(admCookie.sid);
    } else {
      const upgraded = upgradeLegacyKey(`${dataDir}:adm:${telemetry.deviceId}`, () => createAdminPasswordSession(dataDir, req));
      if (!sessionId) sessionId = upgraded.sessionId;
      setCookies.push(upgraded.setCookie);
    }
  }
  return {
    sessionId,
    setCookie: setCookies.length === 1 ? setCookies[0] : (setCookies.length > 1 ? setCookies : "")
  };
};
