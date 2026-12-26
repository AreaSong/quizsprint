import { apiRequest, escapeHtml, getFeaturePolicy, showToast } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";
import { bindModalBackdropClose, createModalBackdrop, openConfirmDialog, openFormDialog, openStaticModal, renderQrCodeSvg } from "../../ui/index.js";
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
      <div class="acct-row" id="acct-rk-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>离线账号恢复密钥</strong>
            <span id="acct-rk-badge" class="qs-tag">检测中...</span>
          </div>
          <span class="muted-text" id="acct-rk-desc">无需邮箱与管理员介入，忘记密码时可凭此一次性密钥在登录页 10 秒自助重置密码。</span>
        </div>
        <div class="acct-row-ctrl" id="acct-rk-ctrl"></div>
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

export const openRecoveryCodesModal = (codes, signal, username = "") => {
  if (!Array.isArray(codes) || !codes.length) return;
  const textBlock = [
    `QuizSprint 2FA 备用恢复码（账号：${username || "当前账号"}）`,
    "以下 8 组恢复码每组仅可使用 1 次，请妥善离线保存：",
    "",
    ...codes.map((c, i) => `${i + 1}. ${c}`)
  ].join("\n");
  const { backdrop, close } = createModalBackdrop({
    signal,
    html: `
      <div class="modal-card modal-size-sm" style="max-width:440px;width:min(94vw,440px);">
        <div class="modal-head" style="margin-bottom:12px;">
          <h3 style="margin:0;font-size:1rem;">请立即保存 2FA 备用恢复码</h3>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
        </div>
        <div class="recovery-tip-box" style="margin-bottom:12px;">
          <strong>仅展示这一次</strong>
          <p class="muted-text" style="margin:4px 0 0;font-size:0.78rem;line-height:1.5;">当您的验证器手机丢失或卸载时，可在登录页 2FA 输入框中输入任意一组备用恢复码应急登录（每组仅限使用 1 次）。</p>
        </div>
        <div class="acct-recovery-grid">
          ${codes.map((c) => `<code class="acct-recovery-code">${escapeHtml(c)}</code>`).join("")}
        </div>
        <div class="row-gap" style="justify-content:space-between;gap:8px;margin-top:14px;flex-wrap:wrap;">
          <div class="row-gap" style="gap:6px;">
            <button type="button" id="qs-rc-copy" class="qs-btn qs-btn--secondary qs-btn--sm">复制全部</button>
            <button type="button" id="qs-rc-dl" class="qs-btn qs-btn--secondary qs-btn--sm">下载 .txt 备份</button>
          </div>
          <button type="button" id="qs-rc-done" class="qs-btn qs-btn--primary qs-btn--sm">我已妥善保存</button>
        </div>
      </div>
    `
  });
  backdrop.querySelector("#qs-rc-copy")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(codes.join("\n"))
      .then(() => showToast("已复制全部 8 组恢复码", "ok"))
      .catch(() => showToast("复制失败，请手动记录或下载备份", "bad"));
  }, { signal });
  backdrop.querySelector("#qs-rc-dl")?.addEventListener("click", () => {
    const blob = new Blob([textBlock], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `quizsprint-2fa-recovery-${(username || "account").replace(/[^a-zA-Z0-9_-]/g, "")}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("备用恢复码文件已下载", "ok");
  }, { signal });
  backdrop.querySelector("#qs-rc-done")?.addEventListener("click", close, { signal });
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
      const out = await apiRequest("/api/user/2fa/confirm", { method: "POST", body: JSON.stringify({ code }) });
      if (signal.aborted) return;
      close();
      showToast("2FA 双因素认证已启用", "ok");
      await onBound?.();
      if (Array.isArray(out?.recoveryCodes) && out.recoveryCodes.length) {
        openRecoveryCodesModal(out.recoveryCodes, signal, res.username || "");
      }
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };
  modalEl.querySelector("#acct-2fa-confirm")?.addEventListener("click", submitConfirm, { signal: mc.signal });
  codeInput?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submitConfirm(); } }, { signal: mc.signal });
};

const bindUser2fa = async (container, signal, onChanged) => {
  const row = container.querySelector("#acct-2fa-row");
  const badge = container.querySelector("#acct-2fa-badge");
  const desc = container.querySelector("#acct-2fa-desc");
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
        const rem = Number(info.recoveryRemaining || 0);
        badge.textContent = enabled ? (rem === 0 ? "已开启 · 恢复码已耗尽" : "已开启") : "未开启";
        badge.className = enabled ? (rem === 0 ? "qs-tag qs-tag--bad" : "qs-tag qs-tag--ok") : "qs-tag";
      }
      if (desc) {
        const rem = Number(info.recoveryRemaining || 0);
        desc.textContent = enabled
          ? `已启用动态验证保护 · 剩余备用恢复码 ${rem} / 8 组（手机丢失时可用于应急登录或解绑）。`
          : "支持本地离线生成二维码，使用 Google / Microsoft Authenticator、Apple 密码或 1Password 扫码绑定。";
      }
      onChanged?.();
      if (!ctrl) return;
      ctrl.innerHTML = enabled
        ? '<button type="button" id="acct-2fa-regen" class="qs-btn qs-btn--secondary qs-btn--sm">重置恢复码</button><button type="button" id="acct-2fa-disable" class="qs-btn qs-btn--danger-ghost qs-btn--sm">关闭 2FA</button>'
        : '<button type="button" id="acct-2fa-enable" class="qs-btn qs-btn--secondary qs-btn--sm">开启绑定</button>';

      ctrl.querySelector("#acct-2fa-enable")?.addEventListener("click", async () => {
        try {
          const res = await apiRequest("/api/user/2fa/setup", { method: "POST" });
          if (signal.aborted) return;
          open2faSetupModal({ ...res, username: info.username }, signal, reload2fa);
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });

      ctrl.querySelector("#acct-2fa-regen")?.addEventListener("click", async () => {
        const form = await openFormDialog({
          title: "重新生成 2FA 备用恢复码",
          description: "重新生成后将下发 8 组全新恢复码，旧恢复码会立即全部失效：",
          fields: [{ name: "code", label: "6 位动态验证码或 8 位备用恢复码", placeholder: "输入当前动态码或恢复码", required: true }],
          submitText: "验证并重新生成"
        });
        const code = String(form?.code || "").trim();
        if (!code || signal.aborted) return;
        try {
          const out = await apiRequest("/api/user/2fa/recovery-codes/regenerate", { method: "POST", body: JSON.stringify({ code }) });
          if (signal.aborted) return;
          await reload2fa();
          if (Array.isArray(out?.recoveryCodes) && out.recoveryCodes.length) {
            openRecoveryCodesModal(out.recoveryCodes, signal, info.username);
          }
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });

      ctrl.querySelector("#acct-2fa-disable")?.addEventListener("click", async () => {
        const form = await openFormDialog({
          title: "关闭两步验证（2FA）",
          description: "请输入当前验证器中的 6 位动态验证码（或 8 位备用恢复码）以确认关闭：",
          fields: [{ name: "code", label: "6 位动态验证码或备用恢复码", placeholder: "输入 6 位数字或 XXXX-XXXX", required: true }],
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

const openRecoveryKeyModal = (recoveryKey, signal, username = "") => {
  if (!recoveryKey) return;
  const textBlock = [
    `QuizSprint 离线账号恢复密钥（账号：${username || "当前账号"}）`,
    "用途：忘记密码时在登录页「忘记密码？」中自助重置登录密码（一次性有效，使用后自动作废）。",
    "",
    `恢复密钥：${recoveryKey}`
  ].join("\n");
  const { backdrop, close } = createModalBackdrop({
    signal,
    html: `
      <div class="modal-card modal-size-sm" style="max-width:440px;width:min(94vw,440px);">
        <div class="modal-head" style="margin-bottom:12px;">
          <h3 style="margin:0;font-size:1rem;">请立即保存离线账号恢复密钥</h3>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
        </div>
        <div class="recovery-tip-box" style="margin-bottom:12px;">
          <strong>明文仅展示这一次</strong>
          <p class="muted-text" style="margin:4px 0 0;font-size:0.78rem;line-height:1.5;">当您忘记登录密码时，可在登录页「忘记密码？」输入此密钥直接自助重置新密码，无需管理员介入。该密钥为一次性凭证，使用后立即作废。</p>
        </div>
        <code class="acct-rk-box">${escapeHtml(recoveryKey)}</code>
        <div class="row-gap" style="justify-content:space-between;gap:8px;margin-top:14px;flex-wrap:wrap;">
          <div class="row-gap" style="gap:6px;">
            <button type="button" id="qs-rk-copy" class="qs-btn qs-btn--secondary qs-btn--sm">复制密钥</button>
            <button type="button" id="qs-rk-dl" class="qs-btn qs-btn--secondary qs-btn--sm">下载 .txt 备份</button>
          </div>
          <button type="button" id="qs-rk-done" class="qs-btn qs-btn--primary qs-btn--sm">我已妥善保存</button>
        </div>
      </div>
    `
  });
  backdrop.querySelector("#qs-rk-copy")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(recoveryKey)
      .then(() => showToast("离线恢复密钥已复制", "ok"))
      .catch(() => showToast("复制失败，请手动记录或下载备份", "bad"));
  }, { signal });
  backdrop.querySelector("#qs-rk-dl")?.addEventListener("click", () => {
    const blob = new Blob([textBlock], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `quizsprint-recovery-key-${(username || "account").replace(/[^a-zA-Z0-9_-]/g, "")}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("恢复密钥备份文件已下载", "ok");
  }, { signal });
  backdrop.querySelector("#qs-rk-done")?.addEventListener("click", close, { signal });
};

const bindUserRecoveryKey = async (container, signal, onChanged) => {
  const badge = container.querySelector("#acct-rk-badge");
  const desc = container.querySelector("#acct-rk-desc");
  const ctrl = container.querySelector("#acct-rk-ctrl");
  if (!ctrl) return;
  const reload = async () => {
    try {
      const info = await apiRequest("/api/user/recovery-key", { fresh: true, signal });
      if (signal.aborted) return;
      const has = Boolean(info.hasRecoveryKey);
      if (badge) {
        badge.textContent = has ? "已配置" : "未配置";
        badge.className = has ? "qs-tag qs-tag--ok" : "qs-tag";
      }
      if (desc) {
        desc.textContent = has
          ? `已配置一次性离线恢复密钥${info.updatedAt ? `（更新于 ${info.updatedAt.slice(0, 16)}）` : ""}，忘记密码时可在登录页自助重置密码。`
          : "无需邮箱与管理员介入，忘记密码时可凭此一次性密钥在登录页 10 秒自助重置密码。";
      }
      onChanged?.();
      ctrl.innerHTML = `<button type="button" id="acct-rk-gen" class="qs-btn qs-btn--secondary qs-btn--sm">${has ? "重新生成" : "生成恢复密钥"}</button>`;
      ctrl.querySelector("#acct-rk-gen")?.addEventListener("click", async () => {
        let password = "";
        if (info.hasPassword !== false) {
          const form = await openFormDialog({
            title: has ? "重新生成离线恢复密钥" : "生成离线账号恢复密钥",
            description: has
              ? "重新生成后，旧的离线恢复密钥将立即失效。请输入当前登录密码完成身份核验："
              : "为保障账号安全，生成离线恢复密钥前请先验证当前登录密码：",
            fields: [{ name: "password", label: "当前登录密码", type: "password", required: true }],
            submitText: has ? "验证并重新生成" : "验证并生成"
          });
          if (!form || signal.aborted) return;
          password = form.password || "";
        } else if (has) {
          const ok = await openConfirmDialog({
            title: "重新生成离线恢复密钥",
            message: "重新生成后，旧的离线恢复密钥将立即失效。确定生成全新密钥吗？",
            confirmText: "确认重新生成"
          });
          if (!ok || signal.aborted) return;
        }
        try {
          const out = await apiRequest("/api/user/recovery-key", { method: "POST", body: JSON.stringify({ password }), signal });
          if (signal.aborted) return;
          await reload();
          openRecoveryKeyModal(out.recoveryKey, signal, info.username || "");
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });
    } catch {
      if (badge) badge.textContent = "不可用";
    }
  };
  await reload();
};

export const bindSecurityTab = (container, _user, _ctx, signal) => {
  const renderCheckup = () => {
    const box = container.querySelector("#acct-sec-checkup");
    if (!box) return;
    const hasPwd = _user?.hasPassword !== false;
    const hasRk = Boolean(container.querySelector("#acct-rk-badge")?.classList.contains("qs-tag--ok"));
    const has2fa = Boolean(container.querySelector("#acct-2fa-badge")?.classList.contains("qs-tag--ok") || _user?.totpEnabled);
    const hasPk = Boolean(container.querySelector("#acct-passkey-section .js-pk-del"));
    const checks = [
      { ok: hasPwd, label: hasPwd ? "已设本地密码" : "未设本地密码", target: "#acct-pwd" },
      { ok: hasRk, label: hasRk ? "已设恢复密钥" : "未设恢复密钥", target: "#acct-rk-row" },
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
    bindUserRecoveryKey(container, signal, renderCheckup),
    bindUser2fa(container, signal, renderCheckup),
    mountAccountAuthMethodsSection(container, signal, renderCheckup)
  ]).then(() => { if (!signal.aborted) renderCheckup(); });
};
