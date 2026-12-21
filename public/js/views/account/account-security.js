import { apiRequest, escapeHtml, getFeaturePolicy, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openConfirmDialog, openFormDialog, renderQrCodeSvg, renderSegmentedHtml } from "../../ui/index.js";
import { mountAccountApiKeysSection } from "./account-api-keys.js";
import { mountAccountAuthMethodsSection } from "./account-auth-methods.js";

const fmtShort = (ts) => (formatShanghaiDateTime(ts) || "").slice(0, 16) || "-";
const fmtFull = (ts) => formatShanghaiDateTime(ts) || "-";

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
    <div id="acct-sec-alert" class="acct-sec-alert" hidden></div>
    <div class="acct-section acct-section--first">
      <span class="acct-group-lbl">账号安全</span>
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
      <div id="acct-2fa-setup-slot" hidden></div>
    </div>
    <div class="acct-section" id="acct-passkey-section"></div>
    <div class="acct-section" id="acct-oauth-section"></div>
    <div class="acct-section" id="acct-pat-section" hidden></div>
    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <div>
          <span class="acct-group-lbl">当前在线会话 <span id="acct-ses-count"></span></span>
          <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">发现陌生终端可立即强制下线</div>
        </div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <span id="acct-single-dev-tip" class="qs-tag" hidden>仅当前设备在线</span>
          <button type="button" id="acct-sec-refresh" class="qs-btn qs-btn--ghost qs-btn--sm">刷新</button>
          <button type="button" id="acct-revoke-others" class="qs-btn qs-btn--danger qs-btn--sm" hidden>退出其他全部设备</button>
        </div>
      </div>
      <div id="acct-ses-slot" class="muted-text" style="font-size:0.8125rem;">正在加载在线设备...</div>
    </div>
    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <div>
          <span class="acct-group-lbl">近期登录记录 <span id="acct-log-total"></span></span>
          <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">保留最近 30 条登录轨迹（时间、状态、来源 IP 与终端环境）</div>
        </div>
        <div id="acct-log-filter-slot" hidden>
          ${renderSegmentedHtml({
            items: [{ value: "all", label: "全部" }, { value: "fail", label: "仅失败" }],
            activeValue: "all", dataAttr: "log-filter", ariaLabel: "登录记录筛选"
          })}
        </div>
      </div>
      <div id="acct-log-slot" class="muted-text" style="font-size:0.8125rem;">正在加载登录轨迹...</div>
    </div>
  `;
};

const renderSessionsTableHtml = (sessions) => `
  <div class="table-wrap">
    <table class="data-table acct-sec-table mobile-card-table" style="margin-top:0;">
      <thead><tr><th>设备 / 系统</th><th>IP 与归属地</th><th style="width:136px;">最近活跃</th><th style="width:74px;">操作</th></tr></thead>
      <tbody>
        ${sessions.map((s) => `
          <tr>
            <td data-label="设备 / 系统">${escapeHtml(s.device || "常用设备")} ${s.isCurrent ? '<span class="qs-tag qs-tag--ok">当前设备</span>' : ""}</td>
            <td data-label="IP 与归属地"><code>${escapeHtml(s.ip || "-")}</code> <span class="muted-text">${escapeHtml(s.location || "未知")}</span></td>
            <td data-label="最近活跃" class="muted-text" style="white-space:nowrap;" title="最近活跃：${escapeHtml(fmtFull(s.lastSeenAt))}${s.createdAt ? `\n首次登录：${escapeHtml(fmtFull(s.createdAt))}` : ""}">${escapeHtml(fmtShort(s.lastSeenAt))}</td>
            <td data-label="操作">${s.isCurrent ? '<span class="muted-text">本机</span>' : `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-my-kick" data-sid="${escapeHtml(s.id)}">下线</button>`}</td>
          </tr>
        `).join("") || '<tr><td colspan="4" class="muted-text">暂无在线会话记录</td></tr>'}
      </tbody>
    </table>
  </div>
`;

const renderLoginLogsTableHtml = (logs, filter, expanded) => {
  const filtered = filter === "fail" ? logs.filter((l) => l.status !== "success") : logs;
  const visible = expanded ? filtered : filtered.slice(0, 10);
  const restCount = Math.max(0, filtered.length - 10);
  return `
    <div class="table-wrap">
      <table class="data-table acct-sec-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th style="width:136px;">时间</th><th style="width:62px;">状态</th><th>IP 与归属地</th><th>设备</th></tr></thead>
        <tbody>
          ${visible.map((l) => `
            <tr>
              <td data-label="时间" class="muted-text" style="white-space:nowrap;" title="${escapeHtml(fmtFull(l.createdAt))}">${escapeHtml(fmtShort(l.createdAt))}</td>
              <td data-label="状态"><span class="${l.status === "success" ? "acct-st-ok" : "acct-st-bad"}">${l.status === "success" ? "成功" : "失败"}</span></td>
              <td data-label="IP 与归属地"><code>${escapeHtml(l.ip || "-")}</code> <span class="muted-text">${escapeHtml(l.location || "")}</span></td>
              <td data-label="设备" class="muted-text">${escapeHtml(l.device || "-")}</td>
            </tr>
          `).join("") || '<tr><td colspan="4" class="muted-text">暂无匹配的登录记录</td></tr>'}
        </tbody>
      </table>
    </div>
    ${restCount > 0 ? `<div class="acct-log-more"><button type="button" id="acct-log-toggle" class="qs-btn qs-btn--ghost qs-btn--sm">${expanded ? "收起至最近 10 条" : `展开其余 ${restCount} 条（共 ${filtered.length} 条）`}</button></div>` : ""}
  `;
};

const render2faSetupHtml = (res) => {
  const qrSvg = renderQrCodeSvg(res.otpauthUri, { size: 168 });
  return `
    <div class="acct-2fa-box">
      <div class="acct-qr-frame">${qrSvg}</div>
      <div class="acct-2fa-steps">
        <div><strong>1. 使用验证器 App 扫描左侧二维码</strong></div>
        <div class="muted-text" style="font-size:0.75rem;">二维码完全在当前浏览器离线生成，密钥不会上传至任何第三方服务。</div>
        <div class="acct-2fa-secret-row">
          <span class="muted-text" style="font-size:0.75rem;">手动密钥：</span>
          <code>${escapeHtml(res.secret)}</code>
          <button type="button" id="acct-2fa-copy" class="qs-btn qs-btn--ghost qs-btn--sm">复制密钥</button>
        </div>
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;margin-top:4px;">
          <input id="acct-2fa-code" inputmode="numeric" autocomplete="one-time-code" placeholder="2. 输入 6 位动态验证码" maxlength="6" style="width:190px;letter-spacing:0.14em;font-variant-numeric:tabular-nums;">
          <button type="button" id="acct-2fa-confirm" class="qs-btn qs-btn--primary qs-btn--sm">验证并启用</button>
          <button type="button" id="acct-2fa-cancel" class="qs-btn qs-btn--ghost qs-btn--sm">取消</button>
        </div>
      </div>
    </div>
  `;
};

const bindUser2fa = async (container, signal) => {
  const row = container.querySelector("#acct-2fa-row");
  const badge = container.querySelector("#acct-2fa-badge");
  const ctrl = container.querySelector("#acct-2fa-ctrl");
  const setupSlot = container.querySelector("#acct-2fa-setup-slot");
  if (!row) return;

  const reload2fa = async () => {
    try {
      const info = await apiRequest("/api/user/2fa", { fresh: true });
      if (signal.aborted) return;
      const enabled = Boolean(info.enabled);
      const visible = Boolean(info.allowed || enabled);
      row.hidden = !visible;
      if (setupSlot) { setupSlot.hidden = true; setupSlot.innerHTML = ""; }
      if (!visible) return;
      if (badge) {
        badge.textContent = enabled ? "已开启" : "未开启";
        badge.className = enabled ? "qs-tag qs-tag--ok" : "qs-tag";
      }
      if (!ctrl) return;
      ctrl.innerHTML = enabled
        ? '<button type="button" id="acct-2fa-disable" class="qs-btn qs-btn--danger-ghost qs-btn--sm">关闭 2FA</button>'
        : '<button type="button" id="acct-2fa-enable" class="qs-btn qs-btn--secondary qs-btn--sm">开启绑定</button>';

      ctrl.querySelector("#acct-2fa-enable")?.addEventListener("click", async () => {
        try {
          const res = await apiRequest("/api/user/2fa/setup", { method: "POST" });
          if (signal.aborted || !setupSlot) return;
          setupSlot.hidden = false;
          setupSlot.innerHTML = render2faSetupHtml(res);
          const codeInput = setupSlot.querySelector("#acct-2fa-code");
          codeInput?.focus();
          codeInput?.addEventListener("input", () => {
            const digits = codeInput.value.replace(/\D+/g, "").slice(0, 6);
            if (codeInput.value !== digits) codeInput.value = digits;
          }, { signal });
          setupSlot.querySelector("#acct-2fa-copy")?.addEventListener("click", () => {
            navigator.clipboard?.writeText(res.secret)
              .then(() => showToast("密钥已复制", "ok"))
              .catch(() => showToast("复制失败，请手动选中密钥", "bad"));
          }, { signal });
          setupSlot.querySelector("#acct-2fa-cancel")?.addEventListener("click", () => {
            setupSlot.hidden = true; setupSlot.innerHTML = "";
          }, { signal });
          const submitConfirm = async () => {
            const code = codeInput?.value.trim() || "";
            if (!code) return showToast("请输入 6 位动态验证码", "bad");
            try {
              await apiRequest("/api/user/2fa/confirm", { method: "POST", body: JSON.stringify({ code }) });
              if (signal.aborted) return;
              showToast("2FA 双因素认证已启用", "ok");
              await reload2fa();
            } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
          };
          setupSlot.querySelector("#acct-2fa-confirm")?.addEventListener("click", submitConfirm, { signal });
          codeInput?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submitConfirm(); } }, { signal });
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
  let cachedLogs = [];
  let logFilter = "all";
  let logsExpanded = false;

  const syncFilterButtons = () => {
    container.querySelectorAll("[data-log-filter]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.logFilter === logFilter);
    });
  };

  const renderLogs = () => {
    const slot = container.querySelector("#acct-log-slot");
    if (!slot) return;
    slot.innerHTML = renderLoginLogsTableHtml(cachedLogs, logFilter, logsExpanded);
    slot.querySelector("#acct-log-toggle")?.addEventListener("click", () => {
      logsExpanded = !logsExpanded;
      renderLogs();
    }, { signal });
  };

  const renderSecurityAlert = (sessions, logs) => {
    const alertEl = container.querySelector("#acct-sec-alert");
    if (!alertEl) return;
    const failCount = logs.filter((l) => l.status !== "success").length;
    const otherCount = sessions.filter((s) => !s.isCurrent).length;
    if (!failCount && !otherCount) { alertEl.hidden = true; alertEl.innerHTML = ""; return; }
    const parts = [];
    if (failCount) parts.push(`近期检测到 ${failCount} 次登录失败尝试`);
    if (otherCount) parts.push(`当前另有 ${otherCount} 台其他设备保持在线`);
    alertEl.hidden = false;
    alertEl.innerHTML = `
      <span>${escapeHtml(parts.join("；"))}。如非本人操作，建议立即修改密码或踢下线。</span>
      ${failCount ? '<button type="button" id="acct-alert-view-fail" class="qs-btn qs-btn--ghost qs-btn--sm">查看失败记录</button>' : ""}
    `;
    alertEl.querySelector("#acct-alert-view-fail")?.addEventListener("click", () => {
      logFilter = "fail";
      logsExpanded = true;
      syncFilterButtons();
      renderLogs();
      container.querySelector("#acct-log-slot")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, { signal });
  };

  const loadSecurityData = async () => {
    const sesSlot = container.querySelector("#acct-ses-slot");
    const logSlot = container.querySelector("#acct-log-slot");
    if (!sesSlot || !logSlot) return;
    try {
      const [sesRes, logRes] = await Promise.all([
        apiRequest("/api/user/sessions", { fresh: true }),
        apiRequest("/api/user/login-history", { fresh: true })
      ]);
      if (signal.aborted) return;
      const sessions = sesRes.sessions || [];
      cachedLogs = (logRes.logs || []).slice(0, 30);
      const countEl = container.querySelector("#acct-ses-count");
      if (countEl) countEl.textContent = `(${sessions.length})`;
      const totalEl = container.querySelector("#acct-log-total");
      if (totalEl) totalEl.textContent = cachedLogs.length ? `(${cachedLogs.length})` : "";
      const hasOthers = sessions.some((s) => !s.isCurrent);
      const revokeBtn = container.querySelector("#acct-revoke-others");
      const singleTip = container.querySelector("#acct-single-dev-tip");
      if (revokeBtn) revokeBtn.hidden = !hasOthers;
      if (singleTip) singleTip.hidden = hasOthers || !sessions.length;
      sesSlot.innerHTML = renderSessionsTableHtml(sessions);
      sesSlot.querySelectorAll(".js-my-kick").forEach((btn) => btn.addEventListener("click", async () => {
        try {
          await apiRequest(`/api/user/sessions/${encodeURIComponent(btn.dataset.sid)}`, { method: "DELETE" });
          if (signal.aborted) return;
          showToast("已退出该设备", "ok");
          await loadSecurityData();
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal }));
      const hasFailed = cachedLogs.some((l) => l.status !== "success");
      const filterSlot = container.querySelector("#acct-log-filter-slot");
      if (filterSlot) filterSlot.hidden = !hasFailed;
      if (!hasFailed) logFilter = "all";
      syncFilterButtons();
      renderSecurityAlert(sessions, cachedLogs);
      renderLogs();
    } catch (err) {
      if (!signal.aborted) {
        sesSlot.textContent = err.message || "加载失败";
        logSlot.textContent = "";
      }
    }
  };

  container.querySelector("#acct-pwd")?.addEventListener("click", () => openChangePwdDialog(_user, signal, loadSecurityData), { signal });
  container.querySelector("#acct-sec-refresh")?.addEventListener("click", async () => {
    await loadSecurityData();
    if (!signal.aborted) showToast("已刷新设备与登录记录", "ok");
  }, { signal });
  container.querySelector("#acct-revoke-others")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "退出其他设备",
      message: "确定强制退出除当前设备外的其他全部已登录会话吗？",
      confirmText: "确认退出",
      danger: true
    });
    if (!ok || signal.aborted) return;
    try {
      const res = await apiRequest("/api/user/sessions/revoke-others", { method: "POST" });
      if (signal.aborted) return;
      showToast(res.msg || "已退出其他设备", "ok");
      await loadSecurityData();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });
  container.querySelectorAll("[data-log-filter]").forEach((btn) => btn.addEventListener("click", () => {
    logFilter = btn.dataset.logFilter || "all";
    logsExpanded = false;
    syncFilterButtons();
    renderLogs();
  }, { signal }));

  return Promise.all([
    loadSecurityData(),
    bindUser2fa(container, signal),
    mountAccountAuthMethodsSection(container, signal),
    mountAccountApiKeysSection(container, signal)
  ]);
};
