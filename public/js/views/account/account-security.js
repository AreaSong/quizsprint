import { apiRequest, escapeHtml, getFeaturePolicy, showToast } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";
import { bindModalBackdropClose, openFormDialog, openStaticModal, renderQrCodeSvg } from "../../ui/index.js";
import { mountAccountAuthMethodsSection } from "./account-auth-methods.js";

const openChangePwdDialog = async (user, signal, onReload) => {
  const hasPassword = user?.hasPassword !== false;
  const fields = [
    ...(hasPassword ? [{ name: "oldPassword", label: "当前密码", type: "password", required: true }] : []),
    { name: "newPassword", label: "新密码（至少 4 位）", type: "password", required: true },
    { name: "confirmPassword", label: "确认新密码", type: "password", required: true }
  ];
  const form = await openFormDialog({
    title: hasPassword ? "修改登录密码" : "设置本地登录密码",
    description: hasPassword ? "" : "当前账号由第三方快捷登录创建，尚未设置本地密码。设置后即可同时使用用户名 + 密码登录。",
    fields,
    submitText: hasPassword ? "确认修改" : "保存密码"
  });
  if (!form || signal.aborted) return;
  if (form.newPassword !== form.confirmPassword) return showToast("两次输入的新密码不一致", "bad");
  try {
    await apiRequest("/api/user/password", {
      method: "POST",
      body: JSON.stringify({ oldPassword: form.oldPassword || "", newPassword: form.newPassword })
    });
    if (signal.aborted) return;
    showToast(hasPassword ? "密码修改成功，其他设备已自动退出登录" : "本地登录密码已设置成功", "ok");
    await onReload();
  } catch (err) {
    if (!signal.aborted) showToast(err.message, "bad");
  }
};

export const renderSecurityTabHtml = (user, ctx = {}) => {
  const policy = getFeaturePolicy();
  const show2faRow = Boolean(ctx.isAdmin || policy.allowUser2fa);
  const hasPassword = user?.hasPassword !== false;
  return `
    <div id="acct-sec-checkup" class="acct-checkup acct-span-full" hidden></div>
    <div id="acct-sec-alert" class="acct-sec-alert" hidden></div>
    <div class="acct-section acct-section--first acct-span-full">
      <span class="acct-group-lbl">${iconSvg("lock", 14)}<span>账号安全</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>登录密码</strong>
            ${hasPassword ? "" : '<span class="qs-tag qs-tag--warn">未设置本地密码</span>'}
          </div>
          <span class="muted-text">${hasPassword ? "定期更换高强度密码；修改密码后，除当前设备外的其他已登录会话将自动下线。" : "当前由第三方快捷登录创建，建议设置本地密码以防解绑后无法登录。"}</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-pwd" class="qs-btn qs-btn--secondary qs-btn--sm">${hasPassword ? "修改密码" : "设置密码"}</button>
        </div>
      </div>
      <div class="acct-row" id="acct-2fa-row" ${show2faRow ? "" : "hidden"}>
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>两步验证（2FA / TOTP）</strong>
            <span id="acct-2fa-badge" class="qs-tag">检测中...</span>
          </div>
          <span class="muted-text" id="acct-2fa-desc">支持本地离线生成二维码，使用 Google / Microsoft Authenticator、Apple 密码或 1Password 扫码绑定。</span>
        </div>
        <div class="acct-row-ctrl" id="acct-2fa-ctrl"></div>
      </div>
    </div>
    <div class="acct-section acct-span-full" id="acct-passkey-section"></div>
    <div class="acct-section acct-span-full" id="acct-oauth-section"></div>
  `;
};

const render2faSetupHtml = (res) => {
  const qrSvg = renderQrCodeSvg(res.otpauthUri, { size: 164 });
  return `
    <div class="acct-2fa-modal-body">
      <div class="acct-2fa-qr-wrap">
        <div class="acct-qr-frame">${qrSvg}</div>
        <div class="muted-text" style="font-size:0.76rem;text-align:center;">使用 Google / Microsoft Authenticator、Apple 密码或 1Password 扫描上方二维码</div>
      </div>
      <div class="acct-2fa-secret-row">
        <div class="acct-2fa-secret-meta">
          <span class="muted-text" style="font-size:0.7rem;">无法扫码？手动输入密钥（离线生成，绝不上传）</span>
          <code>${escapeHtml(res.secret)}</code>
        </div>
        <button type="button" id="acct-2fa-copy" class="qs-btn qs-btn--secondary qs-btn--sm">复制</button>
      </div>
      <div class="acct-2fa-verify">
        <label class="muted-text" for="acct-2fa-code" style="font-size:0.75rem;font-weight:600;">输入验证器中的 6 位动态验证码</label>
        <div class="acct-2fa-verify-row">
          <input id="acct-2fa-code" inputmode="numeric" autocomplete="one-time-code" placeholder="000000" maxlength="6" class="acct-2fa-code-input">
          <button type="button" id="acct-2fa-confirm" class="qs-btn qs-btn--primary">验证并启用</button>
        </div>
      </div>
    </div>
  `;
};

const open2faSetupModal = (res, signal, onBound) => {
  const modalEl = document.getElementById("acct-modal");
  if (!modalEl) return;
  const mc = new AbortController();
  modalEl.innerHTML = `
    <div class="modal-card modal-size-sm" style="max-width:430px;width:min(94vw,430px);">
      <div class="modal-head" style="margin-bottom:14px;">
        <h3 style="margin:0;font-size:0.98rem;">开启两步验证（2FA / TOTP）</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-2fa">关闭</button>
      </div>
      ${render2faSetupHtml(res)}
    </div>
  `;
  openStaticModal(modalEl);
  const close = bindModalBackdropClose(modalEl, () => { mc.abort(); modalEl.hidden = true; modalEl.innerHTML = ""; }, { signal });
  modalEl.querySelectorAll(".js-close-2fa").forEach((b) => b.addEventListener("click", close, { signal: mc.signal }));
  const codeInput = modalEl.querySelector("#acct-2fa-code");
  codeInput?.focus();
  codeInput?.addEventListener("input", () => {
    const digits = codeInput.value.replace(/\D+/g, "").slice(0, 6);
    if (codeInput.value !== digits) codeInput.value = digits;
  }, { signal: mc.signal });
  modalEl.querySelector("#acct-2fa-copy")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(res.secret)
      .then(() => showToast("密钥已复制", "ok"))
      .catch(() => showToast("复制失败，请手动选中密钥", "bad"));
  }, { signal: mc.signal });
  const submitConfirm = async () => {
    const code = codeInput?.value.trim() || "";
    if (!code) return showToast("请输入 6 位动态验证码", "bad");
    try {
      await apiRequest("/api/user/2fa/confirm", { method: "POST", body: JSON.stringify({ code }) });
      if (signal.aborted) return;
      close();
      showToast("2FA 双因素认证已启用", "ok");
      await onBound?.();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };
  modalEl.querySelector("#acct-2fa-confirm")?.addEventListener("click", submitConfirm, { signal: mc.signal });
  codeInput?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submitConfirm(); } }, { signal: mc.signal });
};

const bindUser2fa = async (container, signal, onChanged) => {
  const row = container.querySelector("#acct-2fa-row");
  const badge = container.querySelector("#acct-2fa-badge");
  const ctrl = container.querySelector("#acct-2fa-ctrl");
  if (!row) return;

  const reload2fa = async () => {
    try {
      const info = await apiRequest("/api/user/2fa", { fresh: true });
      if (signal.aborted) return;
      const enabled = Boolean(info.enabled);
      const visible = Boolean(info.allowed || enabled);
      row.hidden = !visible;
      if (!visible) return;
      if (badge) {
        badge.textContent = enabled ? "已开启" : "未开启";
        badge.className = enabled ? "qs-tag qs-tag--ok" : "qs-tag";
      }
      onChanged?.();
      if (!ctrl) return;
      ctrl.innerHTML = enabled
        ? '<button type="button" id="acct-2fa-disable" class="qs-btn qs-btn--danger-ghost qs-btn--sm">关闭 2FA</button>'
        : '<button type="button" id="acct-2fa-enable" class="qs-btn qs-btn--secondary qs-btn--sm">开启绑定</button>';

      ctrl.querySelector("#acct-2fa-enable")?.addEventListener("click", async () => {
        try {
          const res = await apiRequest("/api/user/2fa/setup", { method: "POST" });
          if (signal.aborted) return;
          open2faSetupModal(res, signal, reload2fa);
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });

      ctrl.querySelector("#acct-2fa-disable")?.addEventListener("click", async () => {
        const form = await openFormDialog({
          title: "关闭两步验证（2FA）",
          description: "请输入当前验证器中的 6 位动态验证码以确认关闭：",
          fields: [{ name: "code", label: "6 位动态验证码", placeholder: "输入 6 位数字", required: true }],
          submitText: "验证并关闭"
        });
        const code = String(form?.code || "").trim();
        if (!code || signal.aborted) return;
        try {
          await apiRequest("/api/user/2fa", { method: "DELETE", body: JSON.stringify({ code }) });
          if (signal.aborted) return;
          showToast("已关闭两步验证", "ok");
          await reload2fa();
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });
    } catch {
      if (badge) badge.textContent = "不可用";
    }
  };
  await reload2fa();
};

export const bindSecurityTab = (container, _user, _ctx, signal) => {
  const renderCheckup = () => {
    const box = container.querySelector("#acct-sec-checkup");
    if (!box) return;
    const hasPwd = _user?.hasPassword !== false;
    const has2fa = Boolean(container.querySelector("#acct-2fa-badge")?.classList.contains("qs-tag--ok") || _user?.totpEnabled);
    const hasPk = Boolean(container.querySelector("#acct-passkey-section .js-pk-del"));
    const checks = [
      { ok: hasPwd, label: hasPwd ? "已设本地密码" : "未设本地密码", target: "#acct-pwd" },
      { ok: has2fa, label: has2fa ? "2FA 已开启" : "未开启 2FA", target: "#acct-2fa-row" },
      { ok: hasPk, label: hasPk ? "已绑通行密钥" : "未绑通行密钥", target: "#acct-passkey-section" }
    ];
    const done = checks.filter((c) => c.ok).length;
    box.hidden = false;
    box.innerHTML = `
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        <span class="acct-checkup-title">${iconSvg("lock", 14)} 账号安全体检</span>
        <span class="qs-tag ${done === checks.length ? "qs-tag--ok" : (done >= 2 ? "qs-tag--warn" : "qs-tag--bad")}">${done}/${checks.length} 项就绪</span>
      </div>
      <div class="acct-checkup-items">
        ${checks.map((c) => `<button type="button" class="acct-check-pill ${c.ok ? "is-ok" : "is-todo"}" data-sec-target="${c.target}">${c.ok ? "✓" : "!"} ${c.label}</button>`).join("")}
      </div>
    `;
    box.querySelectorAll("[data-sec-target]").forEach((btn) => btn.addEventListener("click", () => {
      container.querySelector(btn.dataset.secTarget)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, { signal }));
  };
  container.querySelector("#acct-pwd")?.addEventListener("click", () => openChangePwdDialog(_user, signal, async () => { await _ctx?.onAuthChanged?.(); }), { signal });
  return Promise.all([
    bindUser2fa(container, signal, renderCheckup),
    mountAccountAuthMethodsSection(container, signal, renderCheckup)
  ]).then(() => { if (!signal.aborted) renderCheckup(); });
};
