/**
 * 独立 #recovery 账号找回中心视图（渐进式连锁核验：答够分随时提前放行改密）。
 */
import { apiRequest, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { mountCaptchaWidget } from "../../ui/captcha.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRecoveryPageStageHtml, renderRecoveryPageStepper } from "./recovery-view-templates.js";

const bindPwdEye = (root, btnSel, inputSel, signal) => {
  const btn = root.querySelector(btnSel);
  const input = root.querySelector(inputSel);
  if (!btn || !input) return;
  const sync = () => {
    const shown = input.type === "text";
    btn.innerHTML = iconSvg(shown ? "eyeOff" : "eye", 15);
    btn.title = shown ? "隐藏密码" : "显示密码";
  };
  sync();
  btn.addEventListener("click", () => {
    input.type = input.type === "password" ? "text" : "password";
    sync();
    input.focus();
  }, { signal });
};

const formatRk = (raw) => {
  const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
  const parts = [];
  for (let i = 0; i < clean.length; i += 4) parts.push(clean.slice(i, i + 4));
  return parts.join("-");
};

export const renderRecoveryView = async (container, ctx) => {
  const { signal } = mountViewScope("recovery");
  const params = ctx?.routeParams || {};
  const mode = String(params.mode || "");

  let stage = "lookup";
  let savedUser = String(params.u || "").trim();
  let caps = { hasRecoveryKey: false, totpEnabled: false, hasPasskey: false, hasOAuth: false };
  let manualKind = mode === "2fa" ? "reset_2fa" : "reset_password";
  let evDraft = { nickname: "", studentNo: "", groupName: "", commonOs: "", recentBank: "", studyKeyword: "" };
  let savedNote = "";
  let savedContact = "";
  let savedContact2 = "";
  let autoResetToken = "";
  let autoResetScore = 0;
  let isNewDeviceHint = false;
  let doneTitle = "核验申请已提交";
  let doneMsg = "";
  let doneSelfResolved = false;

  const hasSelf = () => Boolean(caps.hasRecoveryKey || caps.totpEnabled || caps.hasPasskey || caps.hasOAuth);
  const stepNum = () => (stage === "lookup" ? 1 : (stage === "auto_reset" || stage === "done" ? 3 : 2));

  const goBackToLogin = (focusTotp = false) => {
    if (ctx?.onNavigate) ctx.onNavigate("home");
    else window.location.hash = "#home";
    setTimeout(() => {
      ctx?.onRequireLogin?.(false);
      const uEl = document.getElementById("u-name");
      const pEl = document.getElementById("u-pass");
      const tEl = document.getElementById("u-totp");
      if (uEl && savedUser) uEl.value = savedUser;
      if (doneSelfResolved) {
        if (pEl) pEl.value = "";
        if (tEl) tEl.value = "";
        const tw = document.getElementById("u-totp-wrap");
        if (tw && manualKind === "reset_2fa") tw.hidden = true;
      }
      (focusTotp ? tEl : pEl)?.focus();
    }, 120);
  };

  const render = () => {
    if (signal.aborted) return;
    container.innerHTML = `
      <div class="rec-page-shell">
        <div class="rec-page-card">
          <aside class="rec-aside">
            <div>
              <span class="rec-aside-badge">${iconSvg("lock", 13)}<span>安全中心 · 自助找回</span></span>
              <h2 class="rec-aside-title">账号安全找回</h2>
              <p class="rec-aside-desc">自助验证本人身份，快速重置登录密码或解除两步验证绑定。</p>
              ${renderRecoveryPageStepper(stage === "done" ? 4 : stepNum())}
            </div>
            <div class="rec-aside-foot">
              <button type="button" id="qs-rec-go-login" class="qs-btn qs-btn--ghost qs-btn--sm">← 返回登录</button>
              <span class="muted-text" style="font-size:0.72rem;">全程离线加密校验</span>
            </div>
          </aside>
          <section class="rec-main">
            <div class="rec-stage">${renderRecoveryPageStageHtml({
              stage, savedUser, caps, manualKind, evDraft, savedNote, savedContact, savedContact2,
              autoResetScore, isNewDeviceHint, doneTitle, doneMsg, doneSelfResolved, hasSelf: hasSelf()
            })}</div>
          </section>
        </div>
      </div>
    `;

    container.querySelector("#qs-rec-go-login")?.addEventListener("click", () => goBackToLogin(false), { signal });
    container.querySelector("#qs-rec-reuser")?.addEventListener("click", () => { stage = "lookup"; render(); }, { signal });
    container.querySelector("#qs-rej-reuser")?.addEventListener("click", () => { stage = "lookup"; render(); }, { signal });
    container.querySelector("#qs-rej-retry")?.addEventListener("click", () => { stage = "round1"; render(); }, { signal });
    container.querySelector("#qs-rec-back-choose")?.addEventListener("click", () => { stage = hasSelf() ? "choose" : "lookup"; render(); }, { signal });
    container.querySelector("#qs-rec-quick-login")?.addEventListener("click", () => goBackToLogin(false), { signal });
    container.querySelector("#qs-rec-back-login")?.addEventListener("click", () => goBackToLogin(true), { signal });
    container.querySelector("#qs-rec-done-login")?.addEventListener("click", () => goBackToLogin(false), { signal });
    container.querySelector("#qs-rec-to-round1")?.addEventListener("click", () => { manualKind = "reset_password"; stage = "round1"; render(); }, { signal });
    container.querySelector("#qs-rec-to-round1-2fa")?.addEventListener("click", () => { manualKind = "reset_2fa"; stage = "round1"; render(); }, { signal });
    container.querySelectorAll("[data-go-stage]").forEach((b) => {
      b.addEventListener("click", () => { stage = b.dataset.goStage; render(); }, { signal });
    });

    if (stage === "lookup") {
      const uEl = container.querySelector("#qs-lookup-user");
      const btn = container.querySelector("#qs-lookup-btn");
      const capWidget = mountCaptchaWidget(container.querySelector("#qs-lookup-captcha"), { scene: "recovery" });
      void capWidget.refresh("recovery", false);
      uEl?.focus();
      container.querySelector("#qs-rec-lookup-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (btn?.disabled) return;
        const clean = uEl?.value.trim() || "";
        if (!clean) { uEl?.focus(); return showToast("请输入需要找回的用户名", "bad"); }
        const capPayload = capWidget.getPayload();
        if (capWidget.isVisible() && !capPayload.captchaCode) { capWidget.focus(); return showToast("请输入右侧 4 位图形验证码", "bad"); }
        if (btn) { btn.disabled = true; btn.textContent = "查询中..."; }
        try {
          const res = await apiRequest("/api/auth/recovery-lookup", {
            method: "POST",
            body: JSON.stringify({ username: clean, ...capPayload }),
            signal
          });
          if (signal.aborted) return;
          savedUser = res.username || clean;
          caps = {
            hasRecoveryKey: Boolean(res.hasRecoveryKey),
            totpEnabled: Boolean(res.totpEnabled),
            hasPasskey: Boolean(res.hasPasskey),
            hasOAuth: Boolean(res.hasOAuth)
          };
          if (mode === "2fa" && caps.totpEnabled) { manualKind = "reset_2fa"; stage = "self_2fa"; }
          else if (!hasSelf()) { manualKind = "reset_password"; stage = "round1"; }
          else { manualKind = "reset_password"; stage = "choose"; }
          render();
        } catch (err) {
          if (signal.aborted) return;
          void capWidget.refresh("recovery", Boolean(err.data?.needCaptcha));
          showToast(err.message || "未找到该账号，请检查用户名", "bad");
          if (btn) { btn.disabled = false; btn.textContent = "下一步"; }
        }
      }, { signal });
    }

    if (stage === "self_pwd") {
      const kEl = container.querySelector("#qs-rk-key");
      const p1El = container.querySelector("#qs-rk-pwd");
      const p2El = container.querySelector("#qs-rk-pwd2");
      const btn = container.querySelector("#qs-rk-submit");
      bindPwdEye(container, "#qs-rk-pwd-eye", "#qs-rk-pwd", signal);
      bindPwdEye(container, "#qs-rk-pwd2-eye", "#qs-rk-pwd2", signal);
      kEl?.focus();
      kEl?.addEventListener("input", () => { const f = formatRk(kEl.value); if (kEl.value !== f) kEl.value = f; }, { signal });
      container.querySelector("#qs-rec-self-pwd")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (btn?.disabled) return;
        const recoveryKey = kEl?.value.trim() || "";
        const newPassword = p1El?.value || "";
        if (recoveryKey.replace(/-/g, "").length < 12) { kEl?.focus(); return showToast("请输入完整的离线账号恢复密钥", "bad"); }
        if (newPassword.length < 4) { p1El?.focus(); return showToast("新密码至少需要 4 位", "bad"); }
        if (newPassword !== (p2El?.value || "")) { p2El?.focus(); return showToast("两次输入的新密码不一致", "bad"); }
        if (btn) { btn.disabled = true; btn.textContent = "验证并重置中..."; }
        try {
          const res = await apiRequest("/api/auth/recovery-reset-password", {
            method: "POST",
            body: JSON.stringify({ username: savedUser, recoveryKey, newPassword }),
            signal
          });
          if (signal.aborted) return;
          doneSelfResolved = true; manualKind = "reset_password";
          doneTitle = "密码已自助重置"; doneMsg = res.msg || "密码已重置成功，请返回使用新密码登录。";
          stage = "done"; render();
        } catch (err) {
          if (signal.aborted) return;
          showToast(err.message || "重置失败", "bad");
          if (btn) { btn.disabled = false; btn.textContent = "验证恢复密钥并重置密码"; }
        }
      }, { signal });
    }

    if (stage === "self_2fa") {
      const pEl = container.querySelector("#qs-r2-pwd");
      const cEl = container.querySelector("#qs-r2-code");
      const btn = container.querySelector("#qs-r2-submit");
      bindPwdEye(container, "#qs-r2-pwd-eye", "#qs-r2-pwd", signal);
      pEl?.focus();
      cEl?.addEventListener("input", () => {
        const clean = cEl.value.replace(/[^0-9a-zA-Z-]+/g, "").toUpperCase().slice(0, 10);
        if (cEl.value !== clean) cEl.value = clean;
      }, { signal });
      container.querySelector("#qs-rec-self-2fa")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (btn?.disabled) return;
        const password = pEl?.value || "";
        const recoveryCode = cEl?.value.trim() || "";
        if (!password) { pEl?.focus(); return showToast("请输入当前登录密码", "bad"); }
        if (!recoveryCode) { cEl?.focus(); return showToast("请输入 8 位备用恢复码", "bad"); }
        if (btn) { btn.disabled = true; btn.textContent = "验证并解绑中..."; }
        try {
          const res = await apiRequest("/api/auth/recovery-disable-2fa", {
            method: "POST",
            body: JSON.stringify({ username: savedUser, password, recoveryCode }),
            signal
          });
          if (signal.aborted) return;
          doneSelfResolved = true; manualKind = "reset_2fa";
          doneTitle = "2FA 已自助解绑"; doneMsg = res.msg || "两步验证已解除，请返回使用账号密码登录。";
          stage = "done"; render();
        } catch (err) {
          if (signal.aborted) return;
          showToast(err.message || "解绑失败", "bad");
          if (btn) { btn.disabled = false; btn.textContent = "验证并自助解绑 2FA"; }
        }
      }, { signal });
    }

    if (stage === "round1") {
      const btn = container.querySelector("#qs-r1-next");
      container.querySelector("#qs-ev-nick")?.focus();
      container.querySelectorAll("[data-rec-mkind]").forEach((b) => {
        b.addEventListener("click", () => {
          manualKind = b.dataset.recMkind || "reset_password";
          container.querySelectorAll("[data-rec-mkind]").forEach((x) => {
            const on = x === b;
            x.classList.toggle("is-active", on);
            x.setAttribute("aria-pressed", String(on));
          });
        }, { signal });
      });
      const saveR1 = () => {
        evDraft.nickname = container.querySelector("#qs-ev-nick")?.value.trim() || "";
        evDraft.studentNo = container.querySelector("#qs-ev-stuno")?.value.trim() || "";
        evDraft.groupName = container.querySelector("#qs-ev-group")?.value.trim() || "";
      };
      container.querySelector("#qs-r1-back")?.addEventListener("click", () => { saveR1(); stage = hasSelf() ? "choose" : "lookup"; render(); }, { signal });
      container.querySelector("#qs-rec-r1-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (btn?.disabled) return;
        saveR1();
        if (!evDraft.nickname && !evDraft.studentNo && !evDraft.groupName) {
          container.querySelector("#qs-ev-nick")?.focus();
          return showToast("请至少填写昵称、学号或班级中的一项", "bad");
        }
        if (btn) { btn.disabled = true; btn.textContent = "核验中..."; }
        try {
          const res = await apiRequest("/api/auth/recovery-check-step", {
            method: "POST",
            body: JSON.stringify({ username: savedUser, kind: manualKind, round: 1, evidence: evDraft }),
            signal
          });
          if (signal.aborted) return;
          if (res.passed && res.resetToken) {
            autoResetToken = res.resetToken; autoResetScore = Number(res.score || 0);
            stage = "auto_reset"; render();
            return;
          }
          isNewDeviceHint = res.sameDevice === false;
          stage = "round2"; render();
        } catch (err) {
          if (signal.aborted) return;
          showToast(err.message || "核验失败", "bad");
          if (btn) { btn.disabled = false; btn.textContent = "验证并继续 →"; }
        }
      }, { signal });
    }

    if (stage === "round2") {
      const btn = container.querySelector("#qs-r2-next");
      const saveR2 = () => {
        evDraft.commonOs = container.querySelector("#qs-ev-os")?.value || "";
        evDraft.recentBank = container.querySelector("#qs-ev-bank")?.value.trim() || "";
        evDraft.studyKeyword = container.querySelector("#qs-ev-kw")?.value.trim() || "";
      };
      const goR1 = () => { saveR2(); stage = "round1"; render(); };
      container.querySelector("#qs-r2-back")?.addEventListener("click", goR1, { signal });
      container.querySelector("#qs-r2-prev")?.addEventListener("click", goR1, { signal });
      container.querySelector("#qs-rec-r2-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (btn?.disabled) return;
        saveR2();
        if (btn) { btn.disabled = true; btn.textContent = "核验中..."; }
        try {
          const res = await apiRequest("/api/auth/recovery-check-step", {
            method: "POST",
            body: JSON.stringify({ username: savedUser, kind: manualKind, round: 2, evidence: evDraft }),
            signal
          });
          if (signal.aborted) return;
          if (res.passed && res.resetToken) {
            autoResetToken = res.resetToken; autoResetScore = Number(res.score || 0);
            stage = "auto_reset"; render();
            return;
          }
          if (res.rejected) {
            stage = "rejected"; render();
            return;
          }
          stage = "round3"; render();
        } catch (err) {
          if (signal.aborted) return;
          showToast(err.message || "核验失败", "bad");
          if (btn) { btn.disabled = false; btn.textContent = "验证并继续 →"; }
        }
      }, { signal });
    }

    if (stage === "round3") {
      const btn = container.querySelector("#qs-r3-submit");
      const c1El = container.querySelector("#qs-rec-contact");
      const c2El = container.querySelector("#qs-rec-contact2");
      const c2Err = container.querySelector("#qs-rec-contact2-err");
      const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
      const syncMatch = () => {
        if (!c2Err) return;
        const v1 = c1El?.value.trim().toLowerCase() || "";
        const v2 = c2El?.value.trim().toLowerCase() || "";
        if (!v2) { c2Err.textContent = ""; c2Err.classList.remove("is-ok"); return; }
        const ok = Boolean(v1 && v1 === v2);
        c2Err.textContent = ok ? "邮箱一致 ✓" : "两次邮箱不一致";
        c2Err.classList.toggle("is-ok", ok);
      };
      c1El?.addEventListener("input", syncMatch, { signal });
      c2El?.addEventListener("input", syncMatch, { signal });
      syncMatch();
      const saveR3 = () => {
        savedContact = c1El?.value.trim() || "";
        savedContact2 = c2El?.value.trim() || "";
        savedNote = container.querySelector("#qs-rec-note")?.value.trim() || "";
      };
      const goR2 = () => { saveR3(); stage = "round2"; render(); };
      container.querySelector("#qs-r3-back")?.addEventListener("click", goR2, { signal });
      container.querySelector("#qs-r3-prev")?.addEventListener("click", goR2, { signal });
      c1El?.focus();
      container.querySelector("#qs-rec-r3-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (btn?.disabled) return;
        saveR3();
        if (!EMAIL_RE.test(savedContact)) { c1El?.focus(); return showToast("请填写有效的电子邮箱（如 name@qq.com）", "bad"); }
        if (savedContact.toLowerCase() !== savedContact2.toLowerCase()) { c2El?.focus(); return showToast("两次输入的电子邮箱不一致，请仔细核对", "bad"); }
        if (btn) { btn.disabled = true; btn.textContent = "提交中..."; }
        try {
          const res = await apiRequest("/api/auth/recovery-request", {
            method: "POST",
            body: JSON.stringify({ username: savedUser, kind: manualKind, evidence: evDraft, note: savedNote, contact: savedContact }),
            signal
          });
          if (signal.aborted) return;
          if (res.autoApproved && res.resetToken) {
            autoResetToken = res.resetToken; autoResetScore = Number(res.score || 0);
            stage = "auto_reset"; render();
            return;
          }
          doneSelfResolved = false; doneTitle = "核验申请已提交管理员";
          doneMsg = res.msg || "核验申请已送达管理员队列，管理员核验后会发送邮件至您的邮箱。";
          stage = "done"; render();
        } catch (err) {
          if (signal.aborted) return;
          showToast(err.message || "提交失败", "bad");
          if (btn) { btn.disabled = false; btn.textContent = "提交管理员复核"; }
        }
      }, { signal });
    }

    if (stage === "auto_reset") {
      const p1El = container.querySelector("#qs-ar-pwd");
      const p2El = container.querySelector("#qs-ar-pwd2");
      const btn = container.querySelector("#qs-ar-submit");
      bindPwdEye(container, "#qs-ar-pwd-eye", "#qs-ar-pwd", signal);
      bindPwdEye(container, "#qs-ar-pwd2-eye", "#qs-ar-pwd2", signal);
      p1El?.focus();
      container.querySelector("#qs-auto-reset-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (btn?.disabled) return;
        const newPassword = p1El?.value || "";
        if (newPassword.length < 4) { p1El?.focus(); return showToast("新密码至少需要 4 位", "bad"); }
        if (newPassword !== (p2El?.value || "")) { p2El?.focus(); return showToast("两次输入的新密码不一致", "bad"); }
        if (btn) { btn.disabled = true; btn.textContent = "保存中..."; }
        try {
          const res = await apiRequest("/api/auth/recovery-complete-auto-reset", {
            method: "POST",
            body: JSON.stringify({ resetToken: autoResetToken, newPassword }),
            signal
          });
          if (signal.aborted) return;
          doneSelfResolved = true; manualKind = "reset_password";
          doneTitle = "密码已自助重置"; doneMsg = res.msg || "密码已重置成功，请使用新密码立即登录。";
          stage = "done"; render();
        } catch (err) {
          if (signal.aborted) return;
          showToast(err.message || "重置失败，请重新核验", "bad");
          if (btn) { btn.disabled = false; btn.textContent = "保存新密码并下线旧会话"; }
        }
      }, { signal });
    }
  };

  render();
};
