/**
 * 多登录方式声明式路由（Passkey 通行密钥 + QQ / GitHub / Microsoft / 通用 OIDC）。
 */
import { applySecurityHeaders } from "../core/http-guard.mjs";
import { createRouter } from "../core/router.mjs";
import { requireLoggedInUser, requireSuperAdminMw } from "../core/route-guards.mjs";
import { getUserFromRequest } from "../services/auth.mjs";
import {
  beginOAuthFlow,
  beginPasskeyLogin,
  beginPasskeyRegistration,
  bindOAuthToExistingAccount,
  buildOAuthCallbackUrl,
  completeOAuthInviteRegister,
  confirmOAuthAccountMerge,
  finishPasskeyLogin,
  finishPasskeyRegistration,
  handleOAuthCallback
} from "../services/auth-methods-service.mjs";
import {
  OAUTH_PROVIDER_IDS,
  adminForceUnbindAuthMethod,
  deleteUserOAuthBinding,
  deleteUserPasskey,
  getAuthMethodsAdminView,
  getAuthMethodsConfig,
  getPublicAuthProviders,
  listUserOAuthBindings,
  listUserPasskeys,
  renameUserPasskey,
  saveAuthMethodsConfig
} from "../stores/auth-methods-store.mjs";

const router = createRouter();
export const listRoutes = router.listRoutes;

const redirectWithHeaders = (res, location, setCookie = null) => {
  const headers = applySecurityHeaders({
    Location: location,
    "Cache-Control": "no-store",
    ...(setCookie ? { "Set-Cookie": setCookie } : {})
  });
  res.writeHead(302, headers);
  res.end();
};

const buildCallbackRedirect = (result) => {
  const params = new URLSearchParams();
  if (result.status === "logged_in") {
    params.set("oauth", "ok");
    if (result.label) params.set("label", result.label);
    return `/#?${params.toString()}`;
  }
  if (result.status === "bound") {
    params.set("tab", "security");
    params.set("oauth", "bound");
    if (result.label) params.set("label", result.label);
    return `/#account?${params.toString()}`;
  }
  if (result.status === "onboarding") {
    params.set("oauth", "onboarding");
    params.set("token", result.pendingToken || "");
    params.set("regMode", result.regMode || "open");
    if (result.label) params.set("label", result.label);
    if (result.name) params.set("name", result.name);
    return `/#?${params.toString()}`;
  }
  if (result.status === "merge_offer") {
    const s = result.sourceSummary || {};
    params.set("tab", "security");
    params.set("oauth", "merge");
    params.set("token", result.mergeToken || "");
    if (result.label) params.set("label", result.label);
    if (s.username) params.set("src", s.username);
    params.set("banks", String(s.bankCount || 0));
    params.set("mastered", String(s.masteredCount || 0));
    params.set("notes", String(s.notesCount || 0));
    return `/#account?${params.toString()}`;
  }
  params.set("oauth", "error");
  params.set("msg", String(result.msg || "第三方授权失败").slice(0, 160));
  if (result.mode === "bind") {
    params.set("tab", "security");
    return `/#account?${params.toString()}`;
  }
  return `/#?${params.toString()}`;
};

// ---------------- 公开：查询启用的登录方式 ----------------
router.get("/api/auth/providers", (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, ...getPublicAuthProviders(rc.dataDir) });
});

// ---------------- Passkey 免密登录 ----------------
router.post("/api/auth/passkey/login/options", async (rc) => {
  const body = await rc.readBody(rc.req).catch(() => ({}));
  const out = beginPasskeyLogin(rc.dataDir, rc.req, { username: body?.username || "" });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, challengeId: out.challengeId, options: out.options });
});

router.post("/api/auth/passkey/login/verify", async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = finishPasskeyLogin(rc.dataDir, rc.req, rc.userStore, {
    challengeId: body?.challengeId,
    credential: body?.credential
  });
  if (out.error) return rc.sendJson(rc.res, out.status || 401, { code: out.status || 401, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, user: out.user }, out.setCookie ? { "Set-Cookie": out.setCookie } : {});
});

// ---------------- 个人 Passkey 绑定与管理 ----------------
router.get("/api/user/passkeys", requireLoggedInUser, (rc) => {
  const maxPerUser = Number(getAuthMethodsConfig(rc.dataDir).passkey?.maxPerUser ?? 3);
  rc.sendJson(rc.res, 200, { code: 200, passkeys: listUserPasskeys(rc.dataDir, rc.user.id), maxPerUser });
});

router.post("/api/user/passkey/register/options", requireLoggedInUser, (rc) => {
  const out = beginPasskeyRegistration(rc.dataDir, rc.req, rc.user);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, challengeId: out.challengeId, options: out.options });
});

router.post("/api/user/passkey/register/verify", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = finishPasskeyRegistration(rc.dataDir, rc.user, {
    challengeId: body?.challengeId,
    credential: body?.credential,
    name: body?.name
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, passkey: out.passkey });
});

router.patch("/api/user/passkeys/:id", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = renameUserPasskey(rc.dataDir, rc.user.id, rc.params.id, body?.name);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/user/passkeys/:id", requireLoggedInUser, (rc) => {
  const out = deleteUserPasskey(rc.dataDir, rc.user.id, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

// ---------------- OAuth 授权发起、回调、二选一引导与双号合并（静态路由优先于 :provider） ----------------
router.post("/api/auth/oauth/bind-existing", async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = await bindOAuthToExistingAccount(rc.dataDir, rc.req, rc.userStore, {
    pendingToken: body?.pendingToken,
    username: body?.username,
    password: body?.password,
    totpCode: body?.totpCode
  });
  if (out.error) return rc.sendJson(rc.res, out.status || 400, { code: out.status || 400, msg: out.error, ...(out.needTotp ? { needTotp: true } : {}) });
  rc.sendJson(rc.res, 200, { code: 200, user: out.user }, out.setCookie ? { "Set-Cookie": out.setCookie } : {});
});

router.post("/api/auth/oauth/complete-register", async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = completeOAuthInviteRegister(rc.dataDir, rc.req, rc.userStore, {
    pendingToken: body?.pendingToken,
    inviteCode: body?.inviteCode
  });
  if (out.error) return rc.sendJson(rc.res, out.status || 400, { code: out.status || 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, user: out.user }, out.setCookie ? { "Set-Cookie": out.setCookie } : {});
});

router.post("/api/auth/oauth/confirm-merge", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = confirmOAuthAccountMerge(rc.dataDir, rc.user, { mergeToken: body?.mergeToken });
  if (out.error) return rc.sendJson(rc.res, out.status || 400, { code: out.status || 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/auth/oauth/:provider/start", async (rc) => {
  const provider = String(rc.params.provider || "").trim().toLowerCase();
  const mode = rc.url.searchParams.get("mode") === "bind" ? "bind" : "login";
  let userId = "";
  if (mode === "bind") {
    const user = getUserFromRequest(rc.req, rc.userStore);
    if (!user) return redirectWithHeaders(rc.res, buildCallbackRedirect({ status: "error", mode: "bind", msg: "请先登录后再绑定第三方账号" }));
    userId = user.id;
  }
  try {
    const out = await beginOAuthFlow(rc.dataDir, rc.req, { provider, mode, userId });
    if (out.error) return redirectWithHeaders(rc.res, buildCallbackRedirect({ status: "error", mode, msg: out.error }));
    return redirectWithHeaders(rc.res, out.authorizeUrl);
  } catch (err) {
    return redirectWithHeaders(rc.res, buildCallbackRedirect({ status: "error", mode, msg: err instanceof Error ? err.message : "发起第三方登录失败" }));
  }
});

router.get("/api/auth/oauth/:provider/callback", async (rc) => {
  const provider = String(rc.params.provider || "").trim().toLowerCase();
  const errDesc = rc.url.searchParams.get("error_description") || rc.url.searchParams.get("error") || "";
  if (errDesc) {
    return redirectWithHeaders(rc.res, buildCallbackRedirect({ status: "error", msg: `已取消或拒绝授权：${errDesc}` }));
  }
  const code = String(rc.url.searchParams.get("code") || "").trim();
  const state = String(rc.url.searchParams.get("state") || "").trim();
  if (!code || !state) {
    return redirectWithHeaders(rc.res, buildCallbackRedirect({ status: "error", msg: "第三方回调缺少必要授权参数" }));
  }
  const result = await handleOAuthCallback(rc.dataDir, rc.req, rc.userStore, { provider, code, state });
  return redirectWithHeaders(rc.res, buildCallbackRedirect(result), result.setCookie || null);
});

// ---------------- 个人 OAuth 绑定管理 ----------------
router.get("/api/user/oauth-bindings", requireLoggedInUser, (rc) => {
  rc.sendJson(rc.res, 200, {
    code: 200,
    bindings: listUserOAuthBindings(rc.dataDir, rc.user.id),
    providers: getPublicAuthProviders(rc.dataDir).oauth
  });
});

router.delete("/api/user/oauth-bindings/:provider", requireLoggedInUser, (rc) => {
  const provider = String(rc.params.provider || "").trim().toLowerCase();
  const out = deleteUserOAuthBinding(rc.dataDir, rc.user.id, provider);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

// ---------------- 超管可视化配置与单账号身份治理 ----------------
router.get("/api/admin/users/:uid/auth-methods", requireSuperAdminMw, (rc) => {
  const uid = String(rc.params.uid || "");
  const u = rc.userStore.getUserById(uid);
  rc.sendJson(rc.res, 200, {
    code: 200,
    hasPassword: u ? u.hasPassword !== false : true,
    passkeys: listUserPasskeys(rc.dataDir, uid),
    bindings: listUserOAuthBindings(rc.dataDir, uid)
  });
});

router.delete("/api/admin/users/:uid/auth-methods/:kind/:targetId", requireSuperAdminMw, (rc) => {
  const uid = String(rc.params.uid || "");
  const kind = String(rc.params.kind || "").toLowerCase();
  const targetId = String(rc.params.targetId || "");
  const out = adminForceUnbindAuthMethod(rc.dataDir, uid, kind, targetId);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.auth_unbind", uid, `超管强制解绑 ${kind === "passkey" ? "通行密钥" : "第三方身份"} (${targetId})`);
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

router.get("/api/admin/auth-methods", requireSuperAdminMw, (rc) => {
  const callbacks = {};
  for (const id of OAUTH_PROVIDER_IDS) callbacks[id] = buildOAuthCallbackUrl(rc.req, id);
  rc.sendJson(rc.res, 200, { code: 200, config: getAuthMethodsAdminView(rc.dataDir), callbacks });
});

router.put("/api/admin/auth-methods", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const saved = saveAuthMethodsConfig(rc.dataDir, body || {});
  const enabledList = [
    ...(saved.passkey?.enabled ? ["Passkey"] : []),
    ...OAUTH_PROVIDER_IDS.filter((id) => saved.oauth?.[id]?.enabled).map((id) => id.toUpperCase())
  ];
  rc.audit?.("auth_methods.update", "auth_methods", `更新多登录方式配置（已启用：${enabledList.join(" / ") || "仅账号密码"}）`);
  const callbacks = {};
  for (const id of OAUTH_PROVIDER_IDS) callbacks[id] = buildOAuthCallbackUrl(rc.req, id);
  rc.sendJson(rc.res, 200, { code: 200, config: saved, callbacks });
});

export const handle = router.handle;
