/**
 * 前端通行密钥（WebAuthn / Passkey）与第三方 OAuth 交互客户端。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openFormDialog } from "../../ui/dialog.js";

export const b64UrlToBytes = (b64url) => {
  const pad = "=".repeat((4 - (String(b64url || "").length % 4)) % 4);
  const b64 = String(b64url || "").replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
};

export const bytesToB64Url = (buf) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export const isPasskeySupported = () => Boolean(
  typeof window !== "undefined"
  && window.isSecureContext
  && window.PublicKeyCredential
  && navigator.credentials
);

const friendlyWebAuthnError = (err, fallback) => {
  if (!err) return fallback;
  if (err.name === "NotAllowedError") return "已取消或未通过本机生物识别/通行密钥验证";
  if (err.name === "InvalidStateError") return "该设备通行密钥已绑定过，无需重复添加";
  if (err.name === "SecurityError") return "当前访问地址不支持通行密钥（公网需使用 HTTPS）";
  return err.message || fallback;
};

/** 发起 Passkey 免密登录（若已输入用户名则精准限定该账号已绑定的本站密钥） */
export const runPasskeyLogin = async (username = "") => {
  if (!isPasskeySupported()) {
    throw new Error("当前浏览器或非 HTTPS 环境不支持通行密钥登录");
  }
  const cleanUser = String(username || "").trim();
  const start = await apiRequest("/api/auth/passkey/login/options", {
    method: "POST",
    body: JSON.stringify(cleanUser ? { username: cleanUser } : {})
  });
  const opt = start.options;
  const publicKey = {
    ...opt,
    challenge: b64UrlToBytes(opt.challenge),
    allowCredentials: (opt.allowCredentials || []).map((c) => ({ ...c, id: b64UrlToBytes(c.id) }))
  };
  let assertion;
  try {
    assertion = await navigator.credentials.get({ publicKey });
  } catch (err) {
    throw new Error(friendlyWebAuthnError(err, "通行密钥登录失败"));
  }
  if (!assertion) throw new Error("未获取到通行密钥凭证");
  const resp = assertion.response;
  return apiRequest("/api/auth/passkey/login/verify", {
    method: "POST",
    body: JSON.stringify({
      challengeId: start.challengeId,
      credential: {
        id: assertion.id,
        rawId: bytesToB64Url(assertion.rawId),
        type: assertion.type,
        response: {
          clientDataJSON: bytesToB64Url(resp.clientDataJSON),
          authenticatorData: bytesToB64Url(resp.authenticatorData),
          signature: bytesToB64Url(resp.signature),
          userHandle: resp.userHandle ? bytesToB64Url(resp.userHandle) : ""
        }
      }
    })
  });
};

/** 发起新 Passkey 设备绑定 */
export const runPasskeyRegister = async (deviceName = "") => {
  if (!isPasskeySupported()) {
    throw new Error("当前浏览器或非 HTTPS 环境不支持通行密钥绑定");
  }
  const start = await apiRequest("/api/user/passkey/register/options", { method: "POST", body: "{}" });
  const opt = start.options;
  const publicKey = {
    ...opt,
    challenge: b64UrlToBytes(opt.challenge),
    user: { ...opt.user, id: b64UrlToBytes(opt.user.id) },
    excludeCredentials: (opt.excludeCredentials || []).map((c) => ({ ...c, id: b64UrlToBytes(c.id) }))
  };
  let cred;
  try {
    cred = await navigator.credentials.create({ publicKey });
  } catch (err) {
    throw new Error(friendlyWebAuthnError(err, "通行密钥绑定失败"));
  }
  if (!cred) throw new Error("未创建通行密钥凭证");
  const resp = cred.response;
  const transports = typeof resp.getTransports === "function" ? resp.getTransports() : [];
  return apiRequest("/api/user/passkey/register/verify", {
    method: "POST",
    body: JSON.stringify({
      challengeId: start.challengeId,
      name: deviceName,
      credential: {
        id: cred.id,
        rawId: bytesToB64Url(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: bytesToB64Url(resp.clientDataJSON),
          attestationObject: bytesToB64Url(resp.attestationObject),
          transports
        }
      }
    })
  });
};

export const startOAuthRedirect = (provider, mode = "login") => {
  const safeProvider = encodeURIComponent(String(provider || "").trim().toLowerCase());
  const safeMode = mode === "bind" ? "bind" : "login";
  window.location.assign(`/api/auth/oauth/${safeProvider}/start?mode=${safeMode}`);
};

const PROVIDER_BADGE = {
  qq: "QQ",
  github: "GH",
  microsoft: "MS",
  oidc: "SSO"
};

export const renderOAuthButtonsHtml = (providers = []) => providers.map((p) => {
  const id = String(p.id || "");
  const badge = PROVIDER_BADGE[id] || "OA";
  return `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm auth-oauth-btn js-oauth-login" data-provider="${escapeHtml(id)}">
    <span class="auth-oauth-badge auth-oauth-badge--${escapeHtml(id)}">${escapeHtml(badge)}</span>
    <span>${escapeHtml(p.name || id)}</span>
  </button>`;
}).join("");

/** 解析并消费 OAuth 回调写回 URL hash 的结果参数 */
export const consumeOAuthHashNotice = async ({ onAfterLogin } = {}) => {
  const rawHash = String(location.hash || "");
  const qIdx = rawHash.indexOf("?");
  if (qIdx < 0) return;
  const baseHash = rawHash.slice(0, qIdx);
  const params = new URLSearchParams(rawHash.slice(qIdx + 1));
  const state = params.get("oauth");
  if (!state) return;

  const label = params.get("label") || "第三方账号";
  const msg = params.get("msg") || "";
  const token = params.get("token") || "";
  const name = params.get("name") || "";

  params.delete("oauth");
  params.delete("label");
  params.delete("msg");
  params.delete("token");
  params.delete("name");
  const nextQuery = params.toString();
  const nextHash = nextQuery ? `${baseHash}?${nextQuery}` : (baseHash || "#banks");
  history.replaceState(null, "", nextHash);

  if (state === "ok") {
    showToast(`${label}登录成功`, "ok");
    return;
  }
  if (state === "bound") {
    showToast(`已成功绑定 ${label}`, "ok");
    return;
  }
  if (state === "error") {
    showToast(msg || "第三方授权失败", "bad");
    return;
  }
  if (state === "invite" && token) {
    const form = await openFormDialog({
      title: `使用 ${label} 注册新账号`,
      description: `已验证您的 ${label} 身份${name ? `（${name}）` : ""}。当前站点开启了邀请码注册，请输入邀请码完成建号并自动绑定：`,
      fields: [{ name: "inviteCode", label: "注册邀请码", placeholder: "请输入管理员提供的邀请码", required: true }],
      submitText: "完成注册并登录"
    });
    if (!form?.inviteCode) return;
    try {
      await apiRequest("/api/auth/oauth/complete-register", {
        method: "POST",
        body: JSON.stringify({ pendingToken: token, inviteCode: form.inviteCode.trim() })
      });
      if (typeof onAfterLogin === "function") await onAfterLogin();
    } catch (err) {
      showToast(err.message || "注册失败", "bad");
    }
  }
};
