/**
 * 第三方 OAuth 2.0 / OIDC 适配器（内置 QQ 互联、GitHub、Microsoft 与通用 OIDC）。
 * 所有出站 HTTP 请求统一经由 outbound-http.mjs 校验目标地址并限制响应体大小。
 */
import crypto from "node:crypto";
import { fetchVerifiedTarget, readBoundedBuffer, readBoundedJson, resolveOutboundTarget } from "./outbound-http.mjs";

const oidcDiscoveryCache = new Map();
const DISCOVERY_TTL_MS = 10 * 60 * 1000;

export const generatePkcePair = () => {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
};

const defaultHttpFetch = async (urlStr, init = {}) => {
  const target = await resolveOutboundTarget(new URL(urlStr), { allowPrivate: process.env.OAUTH_ALLOW_PRIVATE === "1" });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetchVerifiedTarget(target, { ...init, signal: controller.signal });
    const text = (await readBoundedBuffer(res, 512 * 1024)).toString("utf8");
    return { ok: res.ok, status: res.status, text, json: () => JSON.parse(text) };
  } finally {
    clearTimeout(timer);
  }
};

const decodeJwtPayload = (jwt) => {
  const parts = String(jwt || "").split(".");
  if (parts.length < 2) return null;
  try { return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); } catch { return null; }
};

const parseTokenBody = (text) => {
  const trimmed = String(text || "").trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{")) {
    try { return JSON.parse(trimmed); } catch { return {}; }
  }
  const params = new URLSearchParams(trimmed);
  return Object.fromEntries(params.entries());
};

const parseJsonOrJsonp = (text) => {
  const trimmed = String(text || "").trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  const m = trimmed.match(/callback\s*\(\s*(\{[\s\S]*\})\s*\)/);
  if (m) return JSON.parse(m[1]);
  throw new Error("无法解析第三方返回的身份数据");
};

const resolveOidcEndpoints = async (cfg, httpFetch) => {
  if (cfg.authorizationUrl && cfg.tokenUrl && cfg.userInfoUrl) {
    return { authorizationUrl: cfg.authorizationUrl, tokenUrl: cfg.tokenUrl, userInfoUrl: cfg.userInfoUrl };
  }
  if (!cfg.issuer) throw new Error("通用 OIDC 尚未配置 Issuer 或端点地址");
  const cacheKey = cfg.issuer;
  const hit = oidcDiscoveryCache.get(cacheKey);
  if (hit && hit.exp > Date.now()) return hit.data;
  const res = await httpFetch(`${cfg.issuer}/.well-known/openid-configuration`, {
    method: "GET",
    headers: { Accept: "application/json" }
  });
  if (!res.ok) throw new Error(`拉取 OIDC Discovery 元数据失败 (HTTP ${res.status})`);
  const doc = res.json();
  const data = {
    authorizationUrl: cfg.authorizationUrl || String(doc.authorization_endpoint || ""),
    tokenUrl: cfg.tokenUrl || String(doc.token_endpoint || ""),
    userInfoUrl: cfg.userInfoUrl || String(doc.userinfo_endpoint || "")
  };
  if (!data.authorizationUrl || !data.tokenUrl) throw new Error("OIDC Discovery 缺少授权或令牌端点");
  oidcDiscoveryCache.set(cacheKey, { data, exp: Date.now() + DISCOVERY_TTL_MS });
  return data;
};

/** 构造第三方 OAuth 授权跳转 URL */
export const buildOAuthAuthorizeUrl = async ({ provider, cfg, redirectUri, state, codeChallenge, httpFetch = defaultHttpFetch }) => {
  if (provider === "qq") {
    const u = new URL("https://graph.qq.com/oauth2.0/authorize");
    u.searchParams.set("response_type", "code");
    u.searchParams.set("client_id", cfg.clientId);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("state", state);
    u.searchParams.set("scope", "get_user_info");
    return u.toString();
  }
  if (provider === "github") {
    const u = new URL("https://github.com/login/oauth/authorize");
    u.searchParams.set("client_id", cfg.clientId);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("state", state);
    u.searchParams.set("scope", "read:user user:email");
    return u.toString();
  }
  if (provider === "microsoft") {
    const tenant = encodeURIComponent(cfg.tenant || "common");
    const u = new URL(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`);
    u.searchParams.set("client_id", cfg.clientId);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("response_mode", "query");
    u.searchParams.set("scope", "openid profile email User.Read");
    u.searchParams.set("state", state);
    u.searchParams.set("code_challenge", codeChallenge);
    u.searchParams.set("code_challenge_method", "S256");
    return u.toString();
  }
  if (provider === "oidc") {
    const ep = await resolveOidcEndpoints(cfg, httpFetch);
    const u = new URL(ep.authorizationUrl);
    if (!["https:", "http:"].includes(u.protocol)) throw new Error("OIDC 授权地址协议无效，仅支持 http/https");
    u.searchParams.set("client_id", cfg.clientId);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("scope", cfg.scopes || "openid profile email");
    u.searchParams.set("state", state);
    u.searchParams.set("code_challenge", codeChallenge);
    u.searchParams.set("code_challenge_method", "S256");
    return u.toString();
  }
  throw new Error(`不支持的第三方登录方式: ${provider}`);
};

/** 使用授权码换取 Access Token 并拉取标准化的第三方用户信息 { uid, username, name, email, avatar } */
export const exchangeOAuthCodeForProfile = async ({ provider, cfg, code, redirectUri, codeVerifier, httpFetch = defaultHttpFetch }) => {
  if (provider === "qq") {
    const tokenUrl = new URL("https://graph.qq.com/oauth2.0/token");
    tokenUrl.searchParams.set("grant_type", "authorization_code");
    tokenUrl.searchParams.set("client_id", cfg.clientId);
    tokenUrl.searchParams.set("client_secret", cfg.clientSecret);
    tokenUrl.searchParams.set("code", code);
    tokenUrl.searchParams.set("redirect_uri", redirectUri);
    tokenUrl.searchParams.set("fmt", "json");
    const tokenRes = await httpFetch(tokenUrl.toString(), { method: "GET" });
    const tokenData = parseTokenBody(tokenRes.text);
    const accessToken = tokenData.access_token;
    if (!accessToken) throw new Error(tokenData.error_description || "QQ 授权令牌交换失败");
    const meRes = await httpFetch(`https://graph.qq.com/oauth2.0/me?access_token=${encodeURIComponent(accessToken)}&fmt=json`, { method: "GET" });
    const me = parseJsonOrJsonp(meRes.text);
    const openid = String(me.openid || "").trim();
    if (!openid) throw new Error("获取 QQ OpenID 失败");
    const infoUrl = `https://graph.qq.com/user/get_user_info?access_token=${encodeURIComponent(accessToken)}&oauth_consumer_key=${encodeURIComponent(cfg.clientId)}&openid=${encodeURIComponent(openid)}`;
    const infoRes = await httpFetch(infoUrl, { method: "GET" });
    const info = infoRes.ok ? parseTokenBody(infoRes.text) : {};
    return {
      uid: openid,
      username: "",
      name: String(info.nickname || "QQ用户").trim(),
      email: "",
      avatar: String(info.figureurl_qq_2 || info.figureurl_qq_1 || "")
    };
  }

  if (provider === "github") {
    const tokenRes = await httpFetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        redirect_uri: redirectUri
      }).toString()
    });
    const tokenData = parseTokenBody(tokenRes.text);
    const accessToken = tokenData.access_token;
    if (!accessToken) throw new Error(tokenData.error_description || "GitHub 授权令牌交换失败");
    const userRes = await httpFetch("https://api.github.com/user", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "QuizSprint-OAuth"
      }
    });
    if (!userRes.ok) throw new Error(`获取 GitHub 用户信息失败 (HTTP ${userRes.status})`);
    const u = userRes.json();
    if (!u?.id) throw new Error("GitHub 返回缺少用户唯一标识");
    return {
      uid: String(u.id),
      username: String(u.login || ""),
      name: String(u.name || u.login || "GitHub用户").trim(),
      email: String(u.email || ""),
      avatar: String(u.avatar_url || "")
    };
  }

  if (provider === "microsoft") {
    const tenant = encodeURIComponent(cfg.tenant || "common");
    const tokenRes = await httpFetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: codeVerifier
      }).toString()
    });
    const tokenData = parseTokenBody(tokenRes.text);
    if (!tokenData.access_token && !tokenData.id_token) {
      throw new Error(tokenData.error_description || "Microsoft 授权令牌交换失败");
    }
    let info = null;
    if (tokenData.access_token) {
      try {
        const uiRes = await httpFetch("https://graph.microsoft.com/oidc/userinfo", {
          method: "GET",
          headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: "application/json" }
        });
        if (uiRes.ok) info = uiRes.json();
      } catch { /* fallback to id_token */ }
    }
    const claims = info || decodeJwtPayload(tokenData.id_token) || {};
    const uid = String(claims.sub || claims.oid || "").trim();
    if (!uid) throw new Error("Microsoft 返回缺少用户唯一标识");
    const email = String(claims.email || claims.preferred_username || "");
    return {
      uid,
      username: email ? email.split("@")[0] : "",
      name: String(claims.name || claims.given_name || email || "Microsoft用户").trim(),
      email,
      avatar: ""
    };
  }

  if (provider === "oidc") {
    const ep = await resolveOidcEndpoints(cfg, httpFetch);
    const tokenRes = await httpFetch(ep.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier
      }).toString()
    });
    const tokenData = parseTokenBody(tokenRes.text);
    if (!tokenData.access_token && !tokenData.id_token) {
      throw new Error(tokenData.error_description || "OIDC 授权令牌交换失败");
    }
    let info = null;
    if (ep.userInfoUrl && tokenData.access_token) {
      try {
        const uiRes = await httpFetch(ep.userInfoUrl, {
          method: "GET",
          headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: "application/json" }
        });
        if (uiRes.ok) info = uiRes.json();
      } catch { /* fallback to id_token */ }
    }
    const claims = { ...(decodeJwtPayload(tokenData.id_token) || {}), ...(info || {}) };
    const uid = String(claims.sub || claims.id || "").trim();
    if (!uid) throw new Error("OIDC 返回缺少用户 sub 标识");
    const email = String(claims.email || "");
    return {
      uid,
      username: String(claims.preferred_username || claims.username || (email ? email.split("@")[0] : "")),
      name: String(claims.name || claims.nickname || claims.preferred_username || "OIDC用户").trim(),
      email,
      avatar: String(claims.picture || claims.avatar_url || "")
    };
  }

  throw new Error(`不支持的第三方登录方式: ${provider}`);
};

export const clearOidcDiscoveryCache = () => oidcDiscoveryCache.clear();
