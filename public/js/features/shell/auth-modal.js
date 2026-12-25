/**
 * 顶部账号登录 / 自助注册弹窗控制器（从 app.js 拆分的高内聚壳层模块）。
 */
import { apiRequest, showToast } from "../../api.js";
import { appState } from "../../core/store.js";
import { closeStaticModal, openStaticModal } from "../../ui/dialog.js";
import {
  consumeOAuthHashNotice,
  isPasskeySupported,
  renderOAuthButtonsHtml,
  runPasskeyLogin,
  startOAuthRedirect
} from "./auth-methods-client.js";

export const initAuthModal = ({
  userModal,
  onAfterLogin
}) => {
  let userRegisterMode = false;
  let requireAdminPrompt = false;
  let cachedProviders = null;

  const altBox = document.getElementById("u-alt-auth");

  const getProviders = async () => {
    if (appState.siteInfo?.authProviders) return appState.siteInfo.authProviders;
    if (cachedProviders) return cachedProviders;
    try {
      const res = await apiRequest("/api/auth/providers", { fresh: true });
      cachedProviders = { passkey: Boolean(res.passkey), oauth: res.oauth || [] };
      return cachedProviders;
    } catch {
      return { passkey: false, oauth: [] };
    }
  };

  const renderAltAuth = async () => {
    if (!altBox) return;
    if (userRegisterMode) { altBox.hidden = true; altBox.innerHTML = ""; return; }
    const providers = await getProviders();
    const showPasskey = Boolean(providers.passkey && isPasskeySupported());
    const oauthList = Array.isArray(providers.oauth) ? providers.oauth : [];
    if (!showPasskey && !oauthList.length) {
      altBox.hidden = true;
      altBox.innerHTML = "";
      return;
    }
    altBox.hidden = false;
    altBox.innerHTML = `
      <div class="auth-alt-divider"><span>其他快捷登录方式</span></div>
      ${showPasskey ? '<button type="button" id="u-passkey-login" class="qs-btn qs-btn--secondary auth-passkey-btn">使用通行密钥（指纹 / 面容）一键登录</button>' : ""}
      ${oauthList.length ? `<div class="auth-oauth-grid">${renderOAuthButtonsHtml(oauthList)}</div>` : ""}
    `;
    altBox.querySelector("#u-passkey-login")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const username = document.getElementById("u-name")?.value.trim() || "";
        await runPasskeyLogin(username);
        closeStaticModal(userModal);
        await onAfterLogin();
      } catch (err) {
        showToast(err.message || "通行密钥登录失败", "bad");
      } finally {
        btn.disabled = false;
      }
    });
    altBox.querySelectorAll(".js-oauth-login").forEach((btn) => {
      btn.addEventListener("click", () => startOAuthRedirect(btn.dataset.provider, "login"));
    });
  };

  const syncUserModalMode = () => {
    const regMode = appState.registrationMode || "open";
    if (regMode === "closed") userRegisterMode = false;
    document.getElementById("user-modal-title").textContent = userRegisterMode
      ? "注册学员账号"
      : (requireAdminPrompt ? "管理员账号登录" : "账号登录");
    document.getElementById("user-modal-desc").textContent = requireAdminPrompt && !userRegisterMode
      ? "当前操作需要管理员权限，请使用管理员账号（如 admin）登录。"
      : "访客仅支持查看题库与搜题；登录后可刷题、考试与云端同步，管理员账号自动解锁建库、导题与发考权限。";
    document.getElementById("u-nick-wrap").hidden = !userRegisterMode;
    const needInvite = userRegisterMode && regMode === "invite";
    document.getElementById("u-invite-wrap").hidden = !needInvite;
    document.getElementById("u-invite").required = needInvite;
    document.getElementById("u-reg-closed-tip").hidden = regMode !== "closed";
    document.getElementById("u-toggle-mode").hidden = regMode === "closed";
    const regDisc = document.getElementById("u-reg-disclaimer");
    if (regDisc) regDisc.hidden = !userRegisterMode;
    document.getElementById("u-submit-btn").textContent = userRegisterMode ? "注册并登录" : "登录";
    document.getElementById("u-toggle-mode").textContent = userRegisterMode ? "已有账号？去登录" : "没有账号？去注册";
    void renderAltAuth();
  };

  const openAccountModal = (requireAdmin = false) => {
    userRegisterMode = false;
    requireAdminPrompt = requireAdmin;
    syncUserModalMode();
    document.getElementById("u-pass").value = "";
    document.getElementById("u-invite").value = "";
    const totpWrap = document.getElementById("u-totp-wrap");
    if (totpWrap) { totpWrap.hidden = true; document.getElementById("u-totp").value = ""; }
    openStaticModal(userModal);
    document.getElementById("u-name").focus();
  };

  document.getElementById("user-close")?.addEventListener("click", () => closeStaticModal(userModal));
  document.getElementById("u-toggle-mode")?.addEventListener("click", () => {
    userRegisterMode = !userRegisterMode;
    if (userRegisterMode) requireAdminPrompt = false;
    syncUserModalMode();
  });

  document.getElementById("user-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById("u-submit-btn");
    if (submitBtn?.disabled) return;
    if (submitBtn) submitBtn.disabled = true;
    const username = document.getElementById("u-name").value.trim();
    const password = document.getElementById("u-pass").value;
    try {
      if (userRegisterMode) {
        await apiRequest("/api/user/register", {
          method: "POST",
          body: JSON.stringify({
            username,
            password,
            nickname: document.getElementById("u-nick").value.trim(),
            inviteCode: document.getElementById("u-invite").value.trim()
          })
        });
      } else {
        const totpCode = document.getElementById("u-totp")?.value.trim() || "";
        try {
          const loginRes = await apiRequest("/api/user/login", {
            method: "POST",
            body: JSON.stringify({ username, password, ...(totpCode ? { totpCode } : {}) })
          });
          if (loginRes?.deactivationCancelled) {
            showToast("欢迎回来！您的账号注销申请已自动撤销，数据完整保留", "ok");
          }
        } catch (loginErr) {
          if (loginErr.data?.needTotp) {
            document.getElementById("u-totp-wrap").hidden = false;
            document.getElementById("u-totp")?.focus();
            throw loginErr;
          }
          if (loginErr.status === 401 && username.toLowerCase() === "admin") {
            await apiRequest("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) });
          } else {
            throw loginErr;
          }
        }
      }
      closeStaticModal(userModal);
      await onAfterLogin();
    } catch (err) {
      showToast(err.message, "bad");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  setTimeout(() => { void consumeOAuthHashNotice({ onAfterLogin }); }, 260);

  return { openAccountModal };
};
