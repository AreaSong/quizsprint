/**
 * 顶部账号登录 / 自助注册弹窗控制器（支持双段切换、密码显隐与强度、选填班级码、协议勾选、2FA、Passkey 与 OAuth）。
 */
import { apiRequest, showToast } from "../../api.js";
import { appState } from "../../core/store.js";
import { renderCheckboxHtml } from "../../ui/controls.js";
import { mountCaptchaWidget } from "../../ui/captcha.js";
import { closeStaticModal, openStaticModal } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import {
  consumeOAuthHashNotice,
  isPasskeySupported,
  renderOAuthButtonsHtml,
  runPasskeyLogin,
  startOAuthRedirect
} from "./auth-methods-client.js";

const evalPwdStrength = (pwd) => {
  const s = String(pwd || "");
  if (!s) return { lvl: 0, text: "" };
  let score = 0;
  if (s.length >= 6) score++;
  if (s.length >= 10) score++;
  if (/[a-z]/.test(s) && /[A-Z]/.test(s)) score++;
  if (/\d/.test(s)) score++;
  if (/[^a-zA-Z0-9]/.test(s)) score++;
  if (s.length < 6 || score <= 1) return { lvl: 1, text: "弱" };
  if (score <= 3) return { lvl: 2, text: "中" };
  return { lvl: 3, text: "强" };
};

export const initAuthModal = ({ userModal, onAfterLogin }) => {
  let userRegisterMode = false;
  let requireAdminPrompt = false;
  let cachedProviders = null;

  const altBox = document.getElementById("u-alt-auth");
  const modeFoot = document.getElementById("u-mode-foot");
  const modeFootTxt = document.getElementById("u-mode-foot-txt");
  const toggleModeBtn = document.getElementById("u-toggle-mode");
  const passInput = document.getElementById("u-pass");
  const pass2Input = document.getElementById("u-pass2");
  const passEyeBtn = document.getElementById("u-pass-eye");
  const pass2EyeBtn = document.getElementById("u-pass2-eye");
  const strengthBox = document.getElementById("u-pwd-strength");
  const strengthTxt = document.getElementById("u-pwd-strength-txt");
  const pass2Err = document.getElementById("u-pass2-err");
  const regExtraRow = document.getElementById("u-reg-extra-row");
  const forgotBtn = document.getElementById("u-forgot-btn");
  const totpLostBtn = document.getElementById("u-totp-lost-btn");
  const agreeSlot = document.getElementById("u-reg-agree-slot");
  const captchaWidget = mountCaptchaWidget(document.getElementById("u-captcha-slot"), { scene: "login" });

  const bindEyeToggle = (btn, input) => {
    if (!btn || !input) return;
    const syncIcon = () => {
      const shown = input.type === "text";
      btn.innerHTML = iconSvg(shown ? "eyeOff" : "eye", 15);
      btn.title = shown ? "隐藏密码" : "显示密码";
    };
    syncIcon();
    btn.addEventListener("click", () => {
      input.type = input.type === "password" ? "text" : "password";
      syncIcon();
      input.focus();
    });
  };
  bindEyeToggle(passEyeBtn, passInput);
  bindEyeToggle(pass2EyeBtn, pass2Input);

  if (agreeSlot) {
    agreeSlot.innerHTML = `
      <div class="auth-agree-row">
        ${renderCheckboxHtml({ bare: true, id: "u-agree-chk", checked: false, ariaLabel: "同意用户协议与隐私政策" })}
        <span class="auth-agree-text" id="u-agree-text">我已阅读并同意 <a href="#legal?tab=terms" class="js-auth-legal" data-legal="terms">《用户协议》</a> 与 <a href="#legal?tab=privacy" class="js-auth-legal" data-legal="privacy">《隐私政策》</a></span>
      </div>
    `;
    agreeSlot.querySelector("#u-agree-text")?.addEventListener("click", (ev) => {
      if (ev.target.closest("a")) return;
      const chk = document.getElementById("u-agree-chk");
      if (chk) chk.checked = !chk.checked;
    });
    agreeSlot.querySelectorAll(".js-auth-legal").forEach((a) => a.addEventListener("click", () => closeStaticModal(userModal)));
  }

  const updatePass2Mismatch = () => {
    if (!pass2Err) return;
    const p1 = passInput?.value || "";
    const p2 = pass2Input?.value || "";
    if (!userRegisterMode || !p2) {
      pass2Err.textContent = "";
      pass2Err.classList.remove("is-ok");
      return;
    }
    const ok = p1 === p2;
    pass2Err.textContent = ok ? "密码一致 ✓" : "两次密码不一致";
    pass2Err.classList.toggle("is-ok", ok);
  };
  const updateStrength = () => {
    if (!strengthBox || !strengthTxt) return;
    const pwd = passInput?.value || "";
    strengthBox.hidden = !userRegisterMode;
    if (!userRegisterMode || !pwd) {
      strengthBox.classList.remove("is-visible");
      strengthBox.dataset.lvl = "0";
      return;
    }
    const st = evalPwdStrength(pwd);
    strengthBox.dataset.lvl = String(st.lvl);
    strengthTxt.textContent = st.text;
    strengthBox.classList.add("is-visible");
  };
  passInput?.addEventListener("input", () => { updateStrength(); updatePass2Mismatch(); });
  pass2Input?.addEventListener("input", updatePass2Mismatch);
  document.getElementById("u-totp")?.addEventListener("input", (e) => {
    const cleaned = e.target.value.replace(/[^0-9a-zA-Z-]+/g, "").toUpperCase().slice(0, 10);
    if (e.target.value !== cleaned) e.target.value = cleaned;
  });
  document.getElementById("u-name")?.addEventListener("input", () => {
    const tw = document.getElementById("u-totp-wrap");
    if (tw && !tw.hidden) { tw.hidden = true; const ti = document.getElementById("u-totp"); if (ti) ti.value = ""; }
  });

  const openRecoveryPage = (mode = "") => {
    const uname = document.getElementById("u-name")?.value.trim() || "";
    const qs = new URLSearchParams();
    if (uname) qs.set("u", uname);
    if (mode) qs.set("mode", mode);
    closeStaticModal(userModal);
    window.location.hash = qs.toString() ? `#recovery?${qs.toString()}` : "#recovery";
  };
  forgotBtn?.addEventListener("click", () => openRecoveryPage(""));
  totpLostBtn?.addEventListener("click", () => openRecoveryPage("2fa"));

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
      ${showPasskey ? `<button type="button" id="u-passkey-login" class="qs-btn qs-btn--secondary auth-passkey-btn">${iconSvg("key", 15)}<span>通行密钥（指纹 / 面容）登录</span></button>` : ""}
      ${oauthList.length ? `<div class="auth-oauth-grid">${renderOAuthButtonsHtml(oauthList)}</div>` : ""}
    `;
    altBox.querySelector("#u-passkey-login")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const username = document.getElementById("u-name")?.value.trim() || "";
        const res = await runPasskeyLogin(username);
        if (res?.deactivationCancelled) showToast("欢迎回来！您的账号注销申请已自动撤销，数据完整保留", "ok");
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
    const regClosed = regMode === "closed";
    if (regClosed) userRegisterMode = false;
    if (modeFoot) modeFoot.hidden = regClosed;
    if (modeFootTxt) modeFootTxt.textContent = userRegisterMode ? "已有账号？" : "还没有账号？";
    if (toggleModeBtn) toggleModeBtn.textContent = userRegisterMode ? "返回登录" : "立即注册";
    document.getElementById("user-modal-title").textContent = userRegisterMode
      ? "加入 QuizSprint"
      : (requireAdminPrompt ? "管理员账号登录" : "欢迎回到 QuizSprint");
    document.getElementById("user-modal-desc").textContent = userRegisterMode
      ? "创建账号即享云端刷题同步、错题本与学习笔记"
      : (requireAdminPrompt
        ? "当前操作需要管理员权限，请使用管理员账号登录"
        : "同步你的刷题进度、错题本与个人学习档案");

    const nameInput = document.getElementById("u-name");
    if (nameInput) {
      nameInput.placeholder = userRegisterMode ? "2-24 位中英文、数字或下划线" : "请输入用户名";
    }
    if (passInput) {
      passInput.autocomplete = userRegisterMode ? "new-password" : "current-password";
      passInput.placeholder = userRegisterMode ? "设置登录密码（至少 4 位，建议字母+数字）" : "请输入密码";
    }
    if (forgotBtn) forgotBtn.hidden = userRegisterMode;
    document.getElementById("u-pass2-wrap").hidden = !userRegisterMode;
    if (pass2Input) pass2Input.required = userRegisterMode;
    if (regExtraRow) regExtraRow.hidden = !userRegisterMode;

    const showInvite = userRegisterMode && (regMode === "invite" || regMode === "open");
    const needInvite = userRegisterMode && regMode === "invite";
    document.getElementById("u-invite-wrap").hidden = !showInvite;
    if (regExtraRow) regExtraRow.classList.toggle("is-single", userRegisterMode && !showInvite);
    const invLbl = document.getElementById("u-invite-lbl");
    const invInput = document.getElementById("u-invite");
    if (invLbl) invLbl.textContent = needInvite ? "注册邀请码（必填）" : "班级邀请码（选填）";
    if (invInput) {
      invInput.required = needInvite;
      invInput.placeholder = needInvite ? "输入管理员邀请码" : "选填，自动入班";
    }
    document.getElementById("u-reg-closed-tip").hidden = !regClosed;
    if (agreeSlot) agreeSlot.hidden = !userRegisterMode;
    document.getElementById("u-submit-btn").textContent = userRegisterMode ? "注册并登录" : "登录";
    if (userRegisterMode) void captchaWidget.refresh("register", false);
    else captchaWidget.hide();
    updateStrength();
    updatePass2Mismatch();
    void renderAltAuth();
  };

  toggleModeBtn?.addEventListener("click", () => {
    userRegisterMode = !userRegisterMode;
    if (userRegisterMode) requireAdminPrompt = false;
    const totpWrap = document.getElementById("u-totp-wrap");
    if (totpWrap) totpWrap.hidden = true;
    syncUserModalMode();
    document.getElementById("u-name")?.focus();
  });

  const openAccountModal = (requireAdmin = false) => {
    userRegisterMode = false;
    requireAdminPrompt = requireAdmin;
    if (passInput) { passInput.value = ""; passInput.type = "password"; }
    if (pass2Input) { pass2Input.value = ""; pass2Input.type = "password"; }
    if (passEyeBtn) passEyeBtn.innerHTML = iconSvg("eye", 15);
    if (pass2EyeBtn) pass2EyeBtn.innerHTML = iconSvg("eye", 15);
    document.getElementById("u-invite").value = "";
    const agreeChk = document.getElementById("u-agree-chk");
    if (agreeChk) agreeChk.checked = false;
    const totpWrap = document.getElementById("u-totp-wrap");
    if (totpWrap) { totpWrap.hidden = true; document.getElementById("u-totp").value = ""; }
    syncUserModalMode();
    openStaticModal(userModal);
    document.getElementById("u-name").focus();
  };

  document.getElementById("user-close")?.addEventListener("click", () => closeStaticModal(userModal));

  document.getElementById("user-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById("u-submit-btn");
    if (submitBtn?.disabled) return;
    const username = document.getElementById("u-name").value.trim();
    const password = passInput?.value || "";
    if (!username) { document.getElementById("u-name")?.focus(); return showToast("请输入用户名", "bad"); }
    if (!password) { passInput?.focus(); return showToast("请输入密码", "bad"); }
    if (userRegisterMode) {
      if (password !== (pass2Input?.value || "")) {
        pass2Input?.focus();
        return showToast("两次输入的密码不一致，请核对", "bad");
      }
      if ((appState.registrationMode || "open") === "invite" && !document.getElementById("u-invite")?.value.trim()) {
        document.getElementById("u-invite")?.focus();
        return showToast("请输入管理员提供的注册邀请码", "bad");
      }
      if (!document.getElementById("u-agree-chk")?.checked) {
        return showToast("请先阅读并勾选同意《用户协议》与《隐私政策》", "bad");
      }
    }
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = userRegisterMode ? "注册中..." : "登录中...";
    }
    try {
      if (userRegisterMode) {
        const capPayload = captchaWidget.getPayload();
        if (captchaWidget.isVisible() && !capPayload.captchaCode) {
          captchaWidget.focus();
          return showToast("请输入右侧 4 位图形验证码", "bad");
        }
        await apiRequest("/api/user/register", {
          method: "POST",
          body: JSON.stringify({
            username,
            password,
            nickname: document.getElementById("u-nick").value.trim(),
            inviteCode: document.getElementById("u-invite").value.trim(),
            ...capPayload
          })
        });
      } else {
        const totpCode = document.getElementById("u-totp")?.value.trim() || "";
        const capPayload = captchaWidget.getPayload();
        if (captchaWidget.isVisible() && !capPayload.captchaCode) {
          captchaWidget.focus();
          return showToast("请输入右侧 4 位图形验证码", "bad");
        }
        try {
          const loginRes = await apiRequest("/api/user/login", {
            method: "POST",
            body: JSON.stringify({ username, password, ...(totpCode ? { totpCode } : {}), ...capPayload })
          });
          if (loginRes?.deactivationCancelled) {
            showToast("欢迎回来！您的账号注销申请已自动撤销，数据完整保留", "ok");
          }
          if (loginRes?.recoveryWarning) {
            showToast(loginRes.recoveryWarning, "warn");
          }
        } catch (loginErr) {
          if (loginErr.data?.needCaptcha) {
            void captchaWidget.refresh("login", true);
            throw loginErr;
          }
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
      if (err.status === 423 || err.data?.locked) {
        showToast(`${err.message}（若忘记密码，可点「忘记密码？」用离线恢复密钥立即解锁改密）`, "bad");
        forgotBtn?.focus();
      } else {
        if (captchaWidget.isVisible() && !err.data?.needCaptcha) {
          void captchaWidget.refresh(userRegisterMode ? "register" : "login", false);
        }
        showToast(err.message, "bad");
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = userRegisterMode ? "注册并登录" : "登录";
      }
    }
  });

  setTimeout(() => { void consumeOAuthHashNotice({ onAfterLogin }); }, 260);
  return { openAccountModal, syncUserModalMode };
};
