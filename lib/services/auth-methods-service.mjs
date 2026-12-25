/**
 * 多登录方式统一编排服务（Passkey 注册/登录 + 第三方 OAuth 登录/绑定/邀请制注册）。
 * 登录成功后完整复用站点现有风控（设备类型限制、账号锁、设备锁、会话签发与登录轨迹记录）。
 */
import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { getClientIp, isHttpsRequest } from "../core/http-guard.mjs";
import {
  OAUTH_PROVIDER_IDS,
  OAUTH_PROVIDER_LABELS,
  consumeAuthChallenge,
  createAuthChallenge,
  createOAuthUserWithBinding,
  findOAuthIdentity,
  findPasskeyByCredentialId,
  getAuthMethodsConfig,
  insertUserPasskey,
  listUserPasskeys,
  touchOAuthIdentity,
  updatePasskeyUsage,
  upsertOAuthIdentity
} from "../stores/auth-methods-store.mjs";
import { inspectMergeCandidate, mergeStudentAccountAndTransferOAuth } from "../stores/account-merge.mjs";
import { applyPostRegisterInviteEffects } from "../stores/invite-workflow-store.mjs";
import { consumeInviteCode, createUserSession, verifyInviteCodeOnly, verifyOrBindTrustedDevice } from "../stores/session-store.mjs";
import { cancelDeactivationOnLogin } from "../stores/deactivation-store.mjs";
import { consumeUserTotpCode, getUserTotpInfo } from "./totp.mjs";
import {
  buildBoundDeviceCookie,
  buildUserCookie,
  createUserToken,
  generateServerDeviceId,
  getBoundDeviceIdFromRequest,
  getUserFromRequest
} from "./auth.mjs";
import { checkDevicePolicy, inspectClientTelemetry } from "./device-telemetry.mjs";
import { classifyIpNetwork, getCachedGeo } from "./ip-intel.mjs";
import { recordLoginEvent } from "./login-log.mjs";
import { buildOAuthAuthorizeUrl, exchangeOAuthCodeForProfile, generatePkcePair } from "./oauth-providers.mjs";
import { checkUserLocked, getSecurityPolicy, recordSecurityEvent } from "./security-policy.mjs";
import { verifyAuthenticationResponse, verifyRegistrationResponse } from "./webauthn.mjs";

const getRequestOriginAndHost = (req) => {
  const trustProxy = process.env.TRUST_PROXY === "1";
  const rawHost = String((trustProxy ? req.headers?.["x-forwarded-host"] : "") || req.headers?.host || "localhost").split(",")[0].trim();
  const proto = isHttpsRequest(req) ? "https" : "http";
  const hostNoPort = rawHost.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return { origin: `${proto}://${rawHost}`, host: rawHost, hostname: hostNoPort || "localhost" };
};

export const resolveRpContext = (dataDir, req) => {
  const cfg = getAuthMethodsConfig(dataDir).passkey;
  const { origin, hostname } = getRequestOriginAndHost(req);
  const rpId = cfg.rpId || hostname;
  return { enabled: cfg.enabled, rpName: cfg.rpName || "QuizSprint", rpId, origin };
};

export const buildOAuthCallbackUrl = (req, provider) => {
  const { origin } = getRequestOriginAndHost(req);
  return `${origin}/api/auth/oauth/${encodeURIComponent(provider)}/callback`;
};

/** 复用现有风控链路为用户签发正式会话 Cookie 并记录登录轨迹 */
export const issueAuthenticatedSession = (dataDir, req, user, { methodLabel = "第三方登录", path = "/api/auth/login" } = {}) => {
  if (!user || user.disabled) return { error: "账号不存在或已被冻结", status: 403 };
  const ip = getClientIp(req);
  const netInfo = classifyIpNetwork(ip, req);
  const boundDid = getBoundDeviceIdFromRequest(req) || generateServerDeviceId();
  req._qsBoundDeviceId = boundDid;
  const telemetry = inspectClientTelemetry(req);
  const policy = getSecurityPolicy(dataDir);

  const lock = checkUserLocked(dataDir, user.username);
  if (lock.locked) return { error: `该账号已被临时锁定，请于 ${lock.until} 后再试`, status: 423 };

  if (policy.access.allowedDeviceTypes.length) {
    const devCheck = checkDevicePolicy(telemetry, policy.access);
    if (!devCheck.allowed) {
      recordLoginEvent(dataDir, req, { userId: user.id, username: user.username, nickname: user.nickname, role: user.userRole || user.role, status: "failed", reason: `${methodLabel}被设备策略拦截：${devCheck.reason}` });
      return { error: devCheck.reason, status: 403 };
    }
  }

  const cachedGeo = netInfo.netType === "public" ? getCachedGeo(dataDir, ip) : null;
  const initLoc = netInfo.localLabel || cachedGeo?.label || "公网 IP";
  const devBind = verifyOrBindTrustedDevice(dataDir, { user, telemetry, ip, location: initLoc });
  if (!devBind.allowed) {
    recordLoginEvent(dataDir, req, { userId: user.id, username: user.username, nickname: user.nickname, role: user.userRole || user.role, status: "failed", reason: `${methodLabel}触发设备锁：${devBind.reason}` });
    return { error: devBind.reason, status: 403 };
  }

  const role = user.userRole || user.role || "student";
  const ttlHours = role === "admin" ? policy.sessions.adminSessionHours : policy.sessions.studentSessionHours;
  const ttlMs = Math.max(1, ttlHours) * 60 * 60 * 1000;
  const { sessionId } = createUserSession(dataDir, { user: { ...user, role }, ip, netType: netInfo.netType, location: initLoc, telemetry, ttlMs });
  const logged = recordLoginEvent(dataDir, req, {
    userId: user.id, username: user.username, nickname: user.nickname, role,
    status: "success", reason: `${methodLabel}成功`, sessionId
  });
  if (role === "admin") {
    recordSecurityEvent(dataDir, {
      eventType: "admin_login", severity: logged?.riskFlags?.length ? "high" : "info",
      ip, location: logged?.location || initLoc, netType: netInfo.netType,
      username: user.username, deviceId: telemetry.deviceId, device: telemetry.deviceSummary,
      path, detail: `管理员通过${methodLabel}成功`
    });
  }
  const deactRes = cancelDeactivationOnLogin(dataDir, user.id);
  const isHttps = isHttpsRequest(req);
  const userCookie = buildUserCookie(createUserToken({ ...user, role }, { sessionId, ttlMs }), isHttps, ttlMs);
  const devCookie = buildBoundDeviceCookie(boundDid, isHttps);
  return {
    ok: true,
    user: { ...user, role, userRole: role, sessionId },
    ...(deactRes.cancelled ? { deactivationCancelled: true } : {}),
    setCookie: devCookie ? [userCookie, devCookie] : userCookie
  };
};

// ---------------- Passkey 流程 ----------------

export const beginPasskeyRegistration = (dataDir, req, user) => {
  const rp = resolveRpContext(dataDir, req);
  if (!rp.enabled) return { error: "管理员暂未启用通行密钥登录" };
  const maxPerUser = Number(getAuthMethodsConfig(dataDir).passkey?.maxPerUser ?? 3);
  const existing = listUserPasskeys(dataDir, user.id);
  if (maxPerUser > 0 && existing.length >= maxPerUser) {
    return { error: `每个账号最多绑定 ${maxPerUser} 台通行密钥设备，请先删除旧设备或联系管理员解除限制` };
  }
  const challenge = crypto.randomBytes(32).toString("base64url");
  const challengeId = createAuthChallenge(dataDir, {
    kind: "passkey_reg",
    userId: user.id,
    payload: { challenge, rpId: rp.rpId, origin: rp.origin },
    ttlMs: 5 * 60 * 1000
  });
  return {
    ok: true,
    challengeId,
    options: {
      challenge,
      rp: { name: rp.rpName, id: rp.rpId },
      user: {
        id: Buffer.from(String(user.id), "utf8").toString("base64url"),
        name: user.username,
        displayName: user.nickname || user.username
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
        { type: "public-key", alg: -8 }
      ],
      timeout: 120000,
      attestation: "none",
      authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "preferred" },
      excludeCredentials: existing.map((k) => ({ id: k.credentialId, type: "public-key", transports: k.transports }))
    }
  };
};

export const finishPasskeyRegistration = (dataDir, user, { challengeId, credential, name = "" }) => {
  const ch = consumeAuthChallenge(dataDir, challengeId, "passkey_reg");
  if (!ch || ch.userId !== user.id) return { error: "注册会话已过期，请重新发起绑定" };
  try {
    const verified = verifyRegistrationResponse({
      credential,
      expectedChallenge: ch.payload.challenge,
      expectedOrigin: ch.payload.origin,
      expectedRpId: ch.payload.rpId
    });
    if (findPasskeyByCredentialId(dataDir, verified.credentialId)) {
      return { error: "该设备通行密钥已绑定过，请勿重复添加" };
    }
    const maxPerUser = Number(getAuthMethodsConfig(dataDir).passkey?.maxPerUser ?? 3);
    if (maxPerUser > 0 && listUserPasskeys(dataDir, user.id).length >= maxPerUser) {
      return { error: `每个账号最多绑定 ${maxPerUser} 台通行密钥设备，请先删除旧设备或联系管理员解除限制` };
    }
    const saved = insertUserPasskey(dataDir, { userId: user.id, ...verified, name });
    return { ok: true, passkey: saved };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "通行密钥校验失败" };
  }
};

export const beginPasskeyLogin = (dataDir, req, { username = "" } = {}) => {
  const rp = resolveRpContext(dataDir, req);
  if (!rp.enabled) return { error: "管理员暂未启用通行密钥登录" };
  const challenge = crypto.randomBytes(32).toString("base64url");
  const challengeId = createAuthChallenge(dataDir, {
    kind: "passkey_login",
    payload: { challenge, rpId: rp.rpId, origin: rp.origin },
    ttlMs: 5 * 60 * 1000
  });
  let allowCredentials = [];
  const cleanName = String(username || "").trim();
  if (cleanName) {
    // 若用户填写了用户名，静默限定为该账号已绑定的本站密钥（不泄露账号是否存在），避免 localhost 误选其他项目的旧通行密钥
    const row = getDb(dataDir).prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND disabled = 0").get(cleanName);
    if (row?.id) {
      allowCredentials = listUserPasskeys(dataDir, row.id).map((k) => ({
        id: k.credentialId,
        type: "public-key",
        ...(k.transports?.length ? { transports: k.transports } : {})
      }));
    }
  }
  return {
    ok: true,
    challengeId,
    options: {
      challenge,
      rpId: rp.rpId,
      timeout: 120000,
      userVerification: "preferred",
      allowCredentials
    }
  };
};

const normalizeCredId = (raw) => String(raw || "").trim().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const finishPasskeyLogin = (dataDir, req, userStore, { challengeId, credential }) => {
  const ch = consumeAuthChallenge(dataDir, challengeId, "passkey_login");
  if (!ch) return { error: "登录会话已过期，请重试", status: 400 };
  const candidates = [...new Set([
    normalizeCredId(credential?.rawId),
    normalizeCredId(credential?.id),
    String(credential?.id || "").trim()
  ].filter(Boolean))];
  let stored = null;
  for (const cid of candidates) {
    stored = findPasskeyByCredentialId(dataDir, cid);
    if (stored) break;
  }
  if (!stored) {
    return { error: "未在本站找到该通行密钥（请确认未误选同域名其他项目的旧密钥，或先输入用户名后再点通行密钥登录）", status: 401 };
  }
  const user = userStore.getUserById(stored.userId);
  if (!user) return { error: "该通行密钥对应的账号已不存在或已被冻结", status: 403 };
  try {
    const verified = verifyAuthenticationResponse({
      credential,
      storedPasskey: stored,
      expectedChallenge: ch.payload.challenge,
      expectedOrigin: ch.payload.origin,
      expectedRpId: ch.payload.rpId
    });
    updatePasskeyUsage(dataDir, stored.id, verified.newSignCount);
    return issueAuthenticatedSession(dataDir, req, user, {
      methodLabel: `通行密钥登录（${stored.name}）`,
      path: "/api/auth/passkey/login/verify"
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "通行密钥验证失败", status: 401 };
  }
};

// ---------------- OAuth 流程 ----------------

export const beginOAuthFlow = async (dataDir, req, { provider, mode = "login", userId = "", httpFetch }) => {
  if (!OAUTH_PROVIDER_IDS.includes(provider)) return { error: "不支持的第三方登录方式" };
  const cfg = getAuthMethodsConfig(dataDir).oauth[provider];
  if (!cfg?.enabled || !cfg.clientId || !cfg.clientSecret) {
    return { error: `${OAUTH_PROVIDER_LABELS[provider] || provider} 登录尚未启用或配置不完整` };
  }
  const pkce = generatePkcePair();
  const redirectUri = buildOAuthCallbackUrl(req, provider);
  const state = createAuthChallenge(dataDir, {
    kind: "oauth_state",
    userId: mode === "bind" ? userId : "",
    payload: { provider, mode: mode === "bind" ? "bind" : "login", redirectUri, codeVerifier: pkce.verifier },
    ttlMs: 10 * 60 * 1000
  });
  const authorizeUrl = await buildOAuthAuthorizeUrl({
    provider, cfg, redirectUri, state, codeChallenge: pkce.challenge, httpFetch
  });
  return { ok: true, authorizeUrl, state };
};

export const handleOAuthCallback = async (dataDir, req, userStore, { provider, code, state, httpFetch }) => {
  const ch = consumeAuthChallenge(dataDir, state, "oauth_state");
  if (!ch || ch.payload.provider !== provider) {
    return { status: "error", msg: "第三方授权状态已过期或无效，请重新发起登录" };
  }
  const cfg = getAuthMethodsConfig(dataDir).oauth[provider];
  if (!cfg?.enabled || !cfg.clientId || !cfg.clientSecret) {
    return { status: "error", msg: "该第三方登录方式已被管理员停用" };
  }
  const label = provider === "oidc" ? (cfg.displayName || "通用 OIDC") : (OAUTH_PROVIDER_LABELS[provider] || provider);
  let profile;
  try {
    profile = await exchangeOAuthCodeForProfile({
      provider, cfg, code, redirectUri: ch.payload.redirectUri, codeVerifier: ch.payload.codeVerifier, httpFetch
    });
  } catch (err) {
    return { status: "error", msg: err instanceof Error ? err.message : `${label} 授权失败` };
  }

  // 模式 A：已登录账号绑定第三方身份（强制校验回调请求会话与发起绑定用户一致，防止切换账号误绑/Bind CSRF）
  if (ch.payload.mode === "bind" && ch.userId) {
    const curUser = getUserFromRequest(req, userStore);
    if (!curUser || curUser.id !== ch.userId) {
      return { status: "error", mode: "bind", msg: "当前登录账号状态已变更，请重新登录后再发起绑定" };
    }
    const conflict = findOAuthIdentity(dataDir, provider, profile.uid);
    if (conflict && conflict.userId !== curUser.id) {
      const check = inspectMergeCandidate(dataDir, conflict.userId, curUser.id);
      if (!check.allowed) return { status: "error", mode: "bind", msg: check.reason };
      const mergeToken = createAuthChallenge(dataDir, {
        kind: "oauth_merge",
        userId: curUser.id,
        payload: { provider, label, profile, sourceUserId: conflict.userId, summary: check.summary },
        ttlMs: 10 * 60 * 1000
      });
      return { status: "merge_offer", mode: "bind", mergeToken, provider, label, sourceSummary: check.summary };
    }
    const bound = upsertOAuthIdentity(dataDir, {
      userId: ch.userId,
      provider,
      providerUid: profile.uid,
      providerUsername: profile.username,
      providerName: profile.name,
      providerEmail: profile.email,
      avatarUrl: profile.avatar
    });
    if (bound.error) return { status: "error", mode: "bind", msg: bound.error };
    return { status: "bound", mode: "bind", provider, label };
  }

  // 模式 B：第三方登录
  const existing = findOAuthIdentity(dataDir, provider, profile.uid);
  if (existing) {
    const user = userStore.getUserById(existing.userId);
    if (!user) return { status: "error", msg: "绑定的本站账号已冻结或不存在，请联系管理员" };
    touchOAuthIdentity(dataDir, existing.id);
    const issued = issueAuthenticatedSession(dataDir, req, user, {
      methodLabel: `${label} 登录`,
      path: `/api/auth/oauth/${provider}/callback`
    });
    if (issued.error) return { status: "error", msg: issued.error };
    return { status: "logged_in", setCookie: issued.setCookie, label };
  }

  // 尚未绑定任何本站账号：统一进入「二选一引导」（绑定已有学校/本地账号 或 按站点注册策略创建新账号）
  const regMode = userStore.getRegistrationPolicy().mode;
  const pendingToken = createAuthChallenge(dataDir, {
    kind: "oauth_onboarding",
    payload: { provider, label, profile },
    ttlMs: 10 * 60 * 1000
  });
  return { status: "onboarding", pendingToken, regMode, provider, label, name: profile.name || profile.username || "" };
};

/** 首次第三方登录二选一引导 -> 选项 A：验证并绑定已有本站账号（如学校分配的学号） */
export const bindOAuthToExistingAccount = async (dataDir, req, userStore, { pendingToken, username, password, totpCode = "" }) => {
  const auth = typeof userStore.authenticateAsync === "function"
    ? await userStore.authenticateAsync({ username, password })
    : userStore.authenticate({ username, password });
  if (auth.error) return { error: auth.error, status: 401 };
  const user = auth.user;
  const totp = getUserTotpInfo(dataDir, user.id);
  if (totp?.enabled && totp.secret) {
    const code = String(totpCode || "").trim();
    if (!code) return { error: "该账号已开启 2FA，请输入 6 位动态验证码", status: 401, needTotp: true };
    const totpCheck = consumeUserTotpCode(dataDir, user.id, code);
    if (!totpCheck.ok) return { error: "6 位动态验证码错误或已使用，请重试", status: 401, needTotp: true };
  }
  const ch = consumeAuthChallenge(dataDir, pendingToken, "oauth_onboarding");
  if (!ch) return { error: "授权引导已过期，请重新点击第三方登录", status: 400 };
  const { provider, label, profile } = ch.payload;
  const bound = upsertOAuthIdentity(dataDir, {
    userId: user.id, provider, providerUid: profile.uid,
    providerUsername: profile.username, providerName: profile.name,
    providerEmail: profile.email, avatarUrl: profile.avatar
  });
  if (bound.error) return { error: bound.error, status: 400 };
  return issueAuthenticatedSession(dataDir, req, user, {
    methodLabel: `${label} 首次绑定登录`,
    path: "/api/auth/oauth/bind-existing"
  });
};

/** 首次第三方登录二选一引导 -> 选项 B：按站点注册策略创建新账号（开放模式免邀请码，邀请模式验邀请码入班） */
export const completeOAuthInviteRegister = (dataDir, req, userStore, { pendingToken, inviteCode = "" }) => {
  const regMode = userStore.getRegistrationPolicy().mode;
  if (regMode === "closed") return { error: "当前站点已关闭自主注册，请改为绑定已有账号", status: 403 };
  let inv = { orgId: "", groupName: "", inviteId: "" };
  if (regMode === "invite") {
    inv = verifyInviteCodeOnly(dataDir, inviteCode, (c) => userStore.verifyRegistrationPolicy(c));
    if (inv.error) return { error: inv.error, status: 403 };
  } else if (inviteCode) {
    const optInv = verifyInviteCodeOnly(dataDir, inviteCode);
    if (optInv.ok) inv = optInv;
  }
  const ch = consumeAuthChallenge(dataDir, pendingToken, "oauth_onboarding")
    || consumeAuthChallenge(dataDir, pendingToken, "oauth_pending_reg");
  if (!ch) return { error: "注册会话已过期，请重新点击第三方登录", status: 400 };
  const { provider, label, profile } = ch.payload;
  const created = createOAuthUserWithBinding(dataDir, {
    provider, profile, orgId: inv.orgId || "", groupName: inv.groupName || ""
  });
  if (created.error) return { error: created.error, status: 400 };
  if (inv.inviteId && !consumeInviteCode(dataDir, inv.inviteId)) {
    try { userStore.adminDeleteUser(created.user.id); } catch { /* ignore */ }
    return { error: "该邀请码已达到使用次数上限或已失效", status: 403 };
  }
  applyPostRegisterInviteEffects(dataDir, created.user, inv);
  return issueAuthenticatedSession(dataDir, req, created.user, {
    methodLabel: regMode === "invite" ? `${label} 邀请码注册登录` : `${label} 首次注册登录`,
    path: "/api/auth/oauth/complete-register"
  });
};

/** 已登录账号确认将本人旧临时号合并进当前账号并迁移第三方绑定 */
export const confirmOAuthAccountMerge = (dataDir, currentUser, { mergeToken }) => {
  if (!currentUser?.id) return { error: "请先登录目标账号", status: 401 };
  const ch = consumeAuthChallenge(dataDir, mergeToken, "oauth_merge");
  if (!ch || ch.userId !== currentUser.id) {
    return { error: "合并确认已过期或与当前登录账号不匹配，请重新发起绑定", status: 400 };
  }
  const { provider, label, profile, sourceUserId } = ch.payload;
  const out = mergeStudentAccountAndTransferOAuth(dataDir, {
    sourceUserId, targetUserId: currentUser.id, provider, providerUid: profile.uid, profile
  });
  if (out.error) return { error: out.error, status: 400 };
  return { ok: true, label, mergedBanks: out.mergedBanks, removedSourceUsername: out.removedSourceUsername };
};
