import { apiRequest, escapeHtml, getCloudUser, getGlobalSettings, saveGlobalSettings, showToast } from "../api.js";
import { openConfirmDialog, openFormDialog } from "../dialog.js";
import { formatShanghaiDateTime } from "../shanghai-time.js";
import { exportMyProgressJson, triggerImportMyProgress } from "../site-shell.js";
import { openMySubmissionsModal } from "./exam-submissions-modal.js";

const renderGuestHtml = () => `
  <div class="panel empty-state">
    <strong style="font-size:1rem;">登录后使用个人中心</strong>
    <p class="muted-text" style="margin:0;">昵称、密码、成绩单、学习进度、登录设备与安全轨迹都在这里。</p>
    <button type="button" id="acct-login" class="btn primary tiny">立即登录</button>
  </div>
`;

const renderAccountHtml = (user) => {
  const autoPopupUpdates = Boolean(getGlobalSettings().autoPopupUpdates);
  return `
  <div class="panel view-frame">
    <div class="view-head">
      <h2 style="margin:0;">个人中心</h2>
      <p class="muted-text" style="margin:6px 0 0;">${escapeHtml(user.nickname || user.username)} · ${escapeHtml(user.username)}${user.orgPath || user.groupName ? ` · ${escapeHtml(user.orgPath || user.groupName)}` : ""}</p>
      ${user.isOrgManager && user.directOrgs?.length ? `<div class="row-gap" style="margin-top:8px;gap:6px;flex-wrap:wrap;"><span class="muted-text" style="font-size:0.75rem;">担任管理员：</span>${user.directOrgs.map((o) => `<span class="badge ok">${escapeHtml(o.pathLabel || o.name)}</span>`).join("")}</div>` : ""}
    </div>
    <div class="view-scroll" style="display:flex;flex-direction:column;gap:12px;">
      <section class="panel" style="margin:0;">
        <h3 style="margin:0 0 10px;font-size:1rem;">账号与成绩</h3>
        <div class="row-gap">
          <button type="button" id="acct-nick" class="btn ghost tiny">修改昵称</button>
          <button type="button" id="acct-pwd" class="btn ghost tiny">修改密码</button>
          <button type="button" id="acct-scores" class="btn ghost tiny">我的成绩单</button>
        </div>
      </section>
      <section class="panel" style="margin:0;">
        <h3 style="margin:0 0 10px;font-size:1rem;">学习进度</h3>
        <div class="row-gap">
          <button type="button" id="acct-exp" class="btn ghost tiny">导出学习进度</button>
          <button type="button" id="acct-imp" class="btn ghost tiny">导入学习进度</button>
        </div>
      </section>
      <section class="panel" style="margin:0;">
        <h3 style="margin:0 0 10px;font-size:1rem;">AI、通知与排行榜</h3>
        <div class="row-gap" style="margin-bottom:10px;">
          <button type="button" id="acct-ai" class="btn ghost tiny">AI 模型设置</button>
        </div>
        <label class="switch-row">
          <span>有版本或题目更新时自动弹出提示</span>
          <input id="acct-auto-updates" type="checkbox" ${autoPopupUpdates ? "checked" : ""}>
        </label>
        <p class="muted-text" style="margin:6px 0 10px;">默认关闭（有新更新时仅在页脚版本号显示红点提醒）；开启后有新内容会自动弹窗。</p>
        <label class="switch-row">
          <span>排行榜隐藏我的姓名</span>
          <input id="acct-hide" type="checkbox" ${user.hideLeaderboard ? "checked" : ""}>
        </label>
        <p class="muted-text" style="margin:8px 0 0;">打开后，其他同学看到的是「甲同学」「乙同学」。你自己的榜单仍显示真名。</p>
      </section>
      <section class="panel" style="margin:0;">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;font-size:1rem;">我的登录设备与近期轨迹</h3>
            <span class="muted-text" style="font-size:0.75rem;">查看当前在线终端、IP/归属地与近期登录记录，发现异常可一键退出其他设备</span>
          </div>
          <button type="button" id="acct-revoke-others" class="btn ghost-danger tiny">退出其他全部设备</button>
        </div>
        <div id="acct-sec-body" class="muted-text" style="font-size:0.8125rem;">正在加载设备与安全轨迹...</div>
      </section>
    </div>
  </div>
  <div id="acct-modal" class="modal-backdrop" hidden></div>
`;
};

const saveHideLeaderboard = async (input, ctx) => {
  const next = input.checked;
  try {
    await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ hideLeaderboard: next }) });
    await ctx.onAuthChanged?.();
    showToast(next ? "已在排行榜隐藏姓名" : "排行榜已恢复显示姓名", "ok");
  } catch (err) {
    input.checked = !next;
    showToast(err.message, "bad");
  }
};

const loadMySecurityBox = async (container) => {
  const box = container.querySelector("#acct-sec-body");
  if (!box) return;
  try {
    const [sesRes, logRes] = await Promise.all([
      apiRequest("/api/user/sessions", { fresh: true }),
      apiRequest("/api/user/login-history", { fresh: true })
    ]);
    const sessions = sesRes.sessions || [];
    const logs = (logRes.logs || []).slice(0, 10);
    box.innerHTML = `
      <div style="margin-bottom:10px;">
        <strong style="font-size:0.8125rem;">当前在线会话 (${sessions.length})</strong>
        <div class="table-wrap" style="margin-top:6px;">
          <table class="data-table" style="margin-top:0;">
            <thead><tr><th>设备 / 系统</th><th>IP 与归属地</th><th>最近活跃</th><th>操作</th></tr></thead>
            <tbody>
              ${sessions.map((s) => `
                <tr>
                  <td>${escapeHtml(s.device || "常用设备")} ${s.isCurrent ? '<span class="badge ok">当前设备</span>' : ""}</td>
                  <td><code>${escapeHtml(s.ip || "-")}</code><div class="dev-meta-line">${escapeHtml(s.location || "未知")}</div></td>
                  <td class="muted-text">${escapeHtml(formatShanghaiDateTime(s.lastSeenAt) || "-")}</td>
                  <td>${s.isCurrent ? '<span class="muted-text">本机</span>' : `<button type="button" class="btn ghost-danger tiny js-my-kick" data-sid="${escapeHtml(s.id)}">下线</button>`}</td>
                </tr>
              `).join("") || '<tr><td colspan="4" class="muted-text">暂无在线会话记录</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
      <div>
        <strong style="font-size:0.8125rem;">近期登录记录（最近 10 条）</strong>
        <div class="table-wrap" style="margin-top:6px;">
          <table class="data-table" style="margin-top:0;">
            <thead><tr><th>时间</th><th>状态</th><th>IP 与归属地</th><th>设备</th></tr></thead>
            <tbody>
              ${logs.map((l) => `
                <tr>
                  <td class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(l.createdAt) || "-")}</td>
                  <td><span class="badge ${l.status === "success" ? "ok" : "bad"}">${l.status === "success" ? "成功" : "失败"}</span></td>
                  <td><code>${escapeHtml(l.ip || "-")}</code> <span class="muted-text">${escapeHtml(l.location || "")}</span></td>
                  <td class="muted-text">${escapeHtml(l.device || "-")}</td>
                </tr>
              `).join("") || '<tr><td colspan="4" class="muted-text">暂无登录记录</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
    box.querySelectorAll(".js-my-kick").forEach((btn) => btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/user/sessions/${encodeURIComponent(btn.dataset.sid)}`, { method: "DELETE" });
        showToast("已退出该设备", "ok");
        await loadMySecurityBox(container);
      } catch (err) { showToast(err.message, "bad"); }
    }));
  } catch (err) {
    box.textContent = err.message || "加载失败";
  }
};

const openChangeNickDialog = async (ctx) => {
  const user = getCloudUser();
  const form = await openFormDialog({
    title: "修改个人昵称",
    fields: [{ name: "nickname", label: "新昵称（1-24 个字符）", value: user?.nickname || "", required: true }],
    submitText: "保存昵称"
  });
  if (!form || !form.nickname.trim()) return;
  try {
    await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ nickname: form.nickname.trim() }) });
    await ctx.onAuthChanged?.();
    showToast("昵称修改成功", "ok");
  } catch (err) { showToast(err.message, "bad"); }
};

const openChangePwdDialog = async () => {
  const form = await openFormDialog({
    title: "修改登录密码",
    fields: [
      { name: "oldPassword", label: "当前密码", type: "password", required: true },
      { name: "newPassword", label: "新密码（至少 4 位）", type: "password", required: true }
    ],
    submitText: "确认修改"
  });
  if (!form) return;
  try {
    await apiRequest("/api/user/password", { method: "POST", body: JSON.stringify(form) });
    showToast("密码修改成功", "ok");
  } catch (err) { showToast(err.message, "bad"); }
};

const bindAccountActions = (container, ctx) => {
  container.querySelector("#acct-nick")?.addEventListener("click", () => openChangeNickDialog(ctx));
  container.querySelector("#acct-pwd")?.addEventListener("click", () => openChangePwdDialog());
  container.querySelector("#acct-scores")?.addEventListener("click", () => {
    openMySubmissionsModal(container.querySelector("#acct-modal")).catch((err) => showToast(err.message, "bad"));
  });
  container.querySelector("#acct-exp")?.addEventListener("click", () => exportMyProgressJson());
  container.querySelector("#acct-imp")?.addEventListener("click", () => {
    triggerImportMyProgress(async () => { await ctx.onAuthChanged?.(); });
  });
  container.querySelector("#acct-ai")?.addEventListener("click", () => ctx.onOpenAi?.());
  container.querySelector("#acct-auto-updates")?.addEventListener("change", (e) => {
    const s = getGlobalSettings();
    s.autoPopupUpdates = Boolean(e.target.checked);
    saveGlobalSettings(s);
    showToast(s.autoPopupUpdates ? "已开启：有新更新时将自动弹出提示" : "已关闭：有新更新时仅显示红点提醒", "ok");
  });
  container.querySelector("#acct-hide")?.addEventListener("change", (e) => saveHideLeaderboard(e.target, ctx));
  container.querySelector("#acct-revoke-others")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "退出其他设备", message: "确定强制退出除当前设备外的其他全部已登录会话吗？", confirmText: "确认退出", danger: true });
    if (!ok) return;
    try {
      const res = await apiRequest("/api/user/sessions/revoke-others", { method: "POST" });
      showToast(res.msg || "已退出其他设备", "ok");
      await loadMySecurityBox(container);
    } catch (err) { showToast(err.message, "bad"); }
  });
  loadMySecurityBox(container);
};

export const renderAccountView = (container, ctx = {}) => {
  const user = getCloudUser();
  if (!user) {
    container.innerHTML = renderGuestHtml();
    container.querySelector("#acct-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.());
    return;
  }
  container.innerHTML = renderAccountHtml(user);
  bindAccountActions(container, ctx);
};
