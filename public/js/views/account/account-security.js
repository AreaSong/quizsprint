import { apiRequest, escapeHtml, getFeaturePolicy, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { bindModalBackdropClose, openConfirmDialog, openFormDialog, openStaticModal, renderQrCodeSvg, renderSegmentedHtml } from "../../ui/index.js";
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

/** 独立子页「设备与记录」（#account?tab=devices） */
export const renderDevicesTabHtml = () => `
    <div id="acct-sec-alert" class="acct-sec-alert" hidden></div>
    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <div>
          <span class="acct-group-lbl">${iconSvg("layers", 14)}<span>当前在线会话 <span id="acct-ses-count"></span></span></span>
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
          <span class="acct-group-lbl">${iconSvg("clock", 14)}<span>近期登录记录 <span id="acct-log-total"></span></span></span>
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
    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <div>
          <span class="acct-group-lbl">${iconSvg("copy", 14)}<span>我的数据导出与安全动态</span></span>
          <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">透明展示本账号最近 20 条数据导出与关键操作留痕（东八区时间）</div>
        </div>
      </div>
      <div id="acct-activity-slot" class="muted-text" style="font-size:0.8125rem;">正在加载个人操作动态...</div>
    </div>
`;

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

export const bindDevicesTab = (container, _user, _ctx, signal) => {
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
      if (!signal.aborted) { sesSlot.textContent = err.message || "加载失败"; logSlot.textContent = ""; }
    }
  };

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

  const ACT_LABELS = {
    "export.study_print": "打印/导出复习讲义 PDF", "export.study_md": "导出复习讲义 Markdown", "export.legal_pdf": "下载法务合规 PDF",
    "export.docs_print": "打印/导出使用文档 PDF", "export.submissions_xlsx": "导出个人成绩单 Excel", "export.progress_json": "导出个人学习进度备份",
    "export.bank_xlsx": "导出题库 Excel", "export.bank_json": "导出题库 JSON", "export.exam_xlsx": "导出考场成绩矩阵 Excel",
    "export.exam_csv": "导出考场成绩单 CSV", "export.audit_csv": "导出操作审计日志 CSV",
    "security.2fa_enable": "开启两步验证（2FA）", "security.2fa_disable": "关闭两步验证（2FA）",
    "user.auth_unbind": "解绑登录验证方式", "session.revoke": "强制踢出在线设备"
  };

  const loadMyActivity = async () => {
    const slot = container.querySelector("#acct-activity-slot");
    if (!slot) return;
    try {
      const res = await apiRequest("/api/user/activity-logs?limit=20", { fresh: true, signal });
      if (signal.aborted) return;
      const list = res.logs || [];
      slot.innerHTML = list.length ? `<div class="table-wrap"><table class="data-table acct-sec-table mobile-card-table" style="margin-top:0;"><thead><tr><th style="width:154px;">时间</th><th style="width:168px;">操作</th><th>对象与说明</th><th style="width:116px;">来源 IP</th></tr></thead><tbody>${list.map((it) => `<tr><td data-label="时间" class="muted-text" style="white-space:nowrap;">${escapeHtml(fmtFull(it.createdAt))}</td><td data-label="操作"><strong>${escapeHtml(ACT_LABELS[it.action] || it.action)}</strong></td><td data-label="对象与说明" class="muted-text">${escapeHtml([it.target, it.detail].filter(Boolean).join(" · ") || "-")}</td><td data-label="来源 IP"><code>${escapeHtml(it.ip || "-")}</code></td></tr>`).join("")}</tbody></table></div>` : '<div class="muted-text" style="padding:10px 0;">暂无敏感操作或数据导出记录。</div>';
    } catch { if (!signal.aborted) slot.textContent = "加载个人操作动态失败"; }
  };

  return Promise.all([loadSecurityData(), loadMyActivity()]);
};
