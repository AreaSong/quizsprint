/**
 * 前端通行密钥（WebAuthn / Passkey）与第三方 OAuth 交互客户端。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { createModalBackdrop, openConfirmDialog } from "../../ui/dialog.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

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

const PROVIDER_ICON_SVG = {
  qq: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3c-3.3 0-5.4 2.4-5.4 6.2 0 .9.1 1.7.3 2.3-1 1.1-1.9 2.7-1.9 4 0 .8.4 1.1.9.9.4-.1.8-.5 1.1-1 .4 1.2 1.1 2.1 2 2.7-.8.4-1.3.9-1.3 1.4 0 .7 1 1.2 2.4 1.2.9 0 1.6-.2 1.9-.6.3.4 1 .6 1.9.6 1.4 0 2.4-.5 2.4-1.2 0-.5-.5-1-1.3-1.4.9-.6 1.6-1.5 2-2.7.3.5.7.9 1.1 1 .5.2.9-.1.9-.9 0-1.3-.9-2.9-1.9-4 .2-.6.3-1.4.3-2.3C17.4 5.4 15.3 3 12 3z"/></svg>',
  github: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/></svg>',
  microsoft: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7.5" height="7.5" rx="1.2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.2"/></svg>',
  oidc: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>'
};

export const renderOAuthButtonsHtml = (providers = []) => providers.map((p) => {
  const id = String(p.id || "");
  const name = String(p.name || id);
  const ico = PROVIDER_ICON_SVG[id] || PROVIDER_ICON_SVG.oidc;
  const tip = `使用 ${name} 快捷登录`;
  return `<button type="button" class="qs-btn qs-btn--secondary auth-oauth-btn js-oauth-login" data-provider="${escapeHtml(id)}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
    <span class="auth-oauth-ico auth-oauth-ico--${escapeHtml(id)}">${ico}</span>
  </button>`;
}).join("");

const openOAuthOnboardingModal = ({ token, regMode, label, name, onAfterLogin }) => {
  const allowCreate = regMode !== "closed";
  let mode = allowCreate ? "bind" : "bind";
  const ac = new AbortController();
  const { backdrop, close } = createModalBackdrop({ onClose: () => ac.abort() });
  const nameHint = name ? `（${escapeHtml(name)}）` : "";
  const segHtml = allowCreate
    ? renderSegmentedHtml({
        items: [{ value: "bind", label: "绑定已有账号" }, { value: "create", label: "创建全新账号" }],
        activeValue: "bind",
        dataAttr: "oa-mode",
        ariaLabel: "选择首次第三方登录方式"
      })
    : "";
  backdrop.innerHTML = `
    <div class="modal-card modal-shell modal-size-sm">
      <div class="modal-head">
        <h3>完成 ${escapeHtml(label)} 首次登录</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
      </div>
      <div class="modal-body stack-form" style="gap:12px;">
        <p class="muted-text" style="margin:0;">已验证您的 ${escapeHtml(label)} 身份${nameHint}。${allowCreate ? "若已有学校/管理员分配的账号，建议直接绑定以免产生双号。" : "当前站点已关闭自主注册，请绑定已有本站账号。"}</p>
        ${segHtml}
        <form id="oa-onboard-form" class="stack-form" style="gap:10px;">
          <div id="oa-bind-fields" class="stack-form" style="gap:10px;">
            <label><span>已有用户名 / 学号</span><input id="oa-b-user" autocomplete="username" placeholder="输入学校或管理员分配的账号"></label>
            <label><span>登录密码</span><input id="oa-b-pass" type="password" autocomplete="current-password" placeholder="输入该账号的登录密码"></label>
            <label id="oa-b-totp-wrap" hidden><span>2FA 动态验证码（6 位）</span><input id="oa-b-totp" inputmode="numeric" maxlength="6" placeholder="请输入 6 位动态验证码"></label>
          </div>
          <div id="oa-create-fields" class="stack-form" style="gap:10px;" hidden>
            <p class="muted-text" style="margin:0;">系统将为您自动生成新学员账号并绑定 ${escapeHtml(label)}，后续可在「账号安全」中补设本地密码。</p>
            ${regMode === "invite" ? '<label><span>注册邀请码</span><input id="oa-c-invite" placeholder="请输入管理员提供的邀请码"></label>' : ""}
          </div>
          <div class="modal-actions" style="justify-content:flex-end;">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>取消</button>
            <button type="submit" id="oa-onboard-submit" class="qs-btn qs-btn--primary qs-btn--sm">绑定并登录</button>
          </div>
        </form>
      </div>
    </div>
  `;
  const bindBox = backdrop.querySelector("#oa-bind-fields");
  const createBox = backdrop.querySelector("#oa-create-fields");
  const submitBtn = backdrop.querySelector("#oa-onboard-submit");
  const syncMode = (next) => {
    mode = next;
    backdrop.querySelectorAll("[data-oa-mode]").forEach((b) => b.classList.toggle("is-active", b.dataset.oaMode === next));
    if (bindBox) bindBox.hidden = next !== "bind";
    if (createBox) createBox.hidden = next !== "create";
    if (submitBtn) submitBtn.textContent = next === "bind" ? "绑定并登录" : "创建新账号并登录";
  };
  backdrop.querySelectorAll("[data-oa-mode]").forEach((btn) => {
    btn.addEventListener("click", () => syncMode(btn.dataset.oaMode), { signal: ac.signal });
  });
  backdrop.querySelector("#oa-onboard-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submitBtn?.disabled) return;
    if (submitBtn) submitBtn.disabled = true;
    try {
      if (mode === "bind") {
        const username = backdrop.querySelector("#oa-b-user")?.value.trim() || "";
        const password = backdrop.querySelector("#oa-b-pass")?.value || "";
        const totpCode = backdrop.querySelector("#oa-b-totp")?.value.trim() || "";
        if (!username || !password) throw new Error("请输入已有账号的用户名和密码");
        await apiRequest("/api/auth/oauth/bind-existing", {
          method: "POST",
          body: JSON.stringify({ pendingToken: token, username, password, ...(totpCode ? { totpCode } : {}) })
        });
      } else {
        const inviteCode = backdrop.querySelector("#oa-c-invite")?.value.trim() || "";
        if (regMode === "invite" && !inviteCode) throw new Error("请输入注册邀请码");
        await apiRequest("/api/auth/oauth/complete-register", {
          method: "POST",
          body: JSON.stringify({ pendingToken: token, inviteCode })
        });
      }
      close();
      if (typeof onAfterLogin === "function") await onAfterLogin();
    } catch (err) {
      if (err?.data?.needTotp) {
        const tw = backdrop.querySelector("#oa-b-totp-wrap");
        if (tw) { tw.hidden = false; backdrop.querySelector("#oa-b-totp")?.focus(); }
      }
      showToast(err.message || "操作失败", "bad");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }, { signal: ac.signal });
};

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
  const regMode = params.get("regMode") || "open";
  const srcUser = params.get("src") || "";
  const banks = Number(params.get("banks") || 0);
  const mastered = Number(params.get("mastered") || 0);
  const notes = Number(params.get("notes") || 0);

  for (const k of ["oauth", "label", "msg", "token", "name", "regMode", "src", "banks", "mastered", "notes"]) params.delete(k);
  const nextQuery = params.toString();
  const nextHash = nextQuery ? `${baseHash}?${nextQuery}` : (baseHash || "#banks");
  history.replaceState(null, "", nextHash);

  if (state === "ok") return showToast(`${label}登录成功`, "ok");
  if (state === "bound") return showToast(`已成功绑定 ${label}`, "ok");
  if (state === "error") return showToast(msg || "第三方授权失败", "bad");
  if (state === "onboarding" && token) {
    openOAuthOnboardingModal({ token, regMode, label, name, onAfterLogin });
    return;
  }
  if (state === "merge" && token) {
    const ok = await openConfirmDialog({
      title: `将旧号合并至当前账号并换绑 ${label}`,
      message: `检测到该 ${label} 此前绑定在账号「${srcUser || "旧账号"}」（含 ${banks} 个题库进度、${mastered} 道已掌握、${notes} 条笔记）。确认后将把旧号的学习进度、错题与笔记并入当前账号，把 ${label} 换绑过来并注销旧号。`,
      confirmText: "确认合并并换绑",
      danger: true
    });
    if (!ok) return;
    try {
      const res = await apiRequest("/api/auth/oauth/confirm-merge", {
        method: "POST",
        body: JSON.stringify({ mergeToken: token })
      });
      showToast(`已成功换绑 ${label}，并合并 ${res.mergedBanks || 0} 个题库进度`, "ok");
      if (typeof onAfterLogin === "function") await onAfterLogin();
    } catch (err) {
      showToast(err.message || "合并失败", "bad");
    }
  }
};
