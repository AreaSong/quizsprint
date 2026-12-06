import { apiRequest, escapeHtml, getCloudUser, getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { getEggSnapshot, openEasterCatalogModal } from "../../features/easter/easter-catalog.js";
import { iconSvg } from "../../ui/icons.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { exportMyProgressJson, renderAvatarCircle, triggerImportMyProgress } from "../../features/shell/site-shell.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { openMySubmissionsModal } from "../exams/exam-submissions-modal.js";

const renderGuestHtml = () => renderPaneHtml({
  bodyHtml: renderEmptyStateHtml({
    icon: "lock",
    title: "登录后使用个人中心",
    desc: "昵称、密码、成绩单、学习进度、登录设备与安全轨迹都在这里。",
    actionHtml: '<button type="button" id="acct-login" class="qs-btn qs-btn--primary qs-btn--sm">立即登录</button>'
  })
});

const renderCollectorSectionHtml = () => {
  const snap = getEggSnapshot();
  const rank = snap.collector;
  return `
    <div class="qs-subpanel">
      <div class="egg-collector-card">
        <div>
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <span class="egg-rank-pill is-${escapeHtml(rank.tier)}">${escapeHtml(rank.icon)} ${escapeHtml(rank.label)}</span>
            <span class="qs-tag qs-tag--ok">${snap.unlockedCount} / ${snap.totalCount} 枚</span>
            ${snap.muyuCount > 0 ? `<span class="qs-tag">木鱼功德 ${snap.muyuCount}</span>` : ""}
          </div>
          <div class="dev-meta-line" style="margin-top:6px;">${escapeHtml(rank.nextHint)}（云端同步）</div>
        </div>
        <button type="button" id="acct-open-eggs" class="qs-btn qs-btn--secondary qs-btn--sm">彩蛋图鉴</button>
      </div>
    </div>
  `;
};

const renderAccountHtml = (user) => {
  const autoPopupUpdates = Boolean(getGlobalSettings().autoPopupUpdates);
  const leftHeadHtml = `
    <div>
      <h2 class="qs-pane-title">${iconSvg("settings", 15)}<span>个人中心与偏好</span></h2>
      <div class="muted-text" style="font-size:0.7813rem;margin-top:2px;">${escapeHtml(user.nickname || user.username)} · ${escapeHtml(user.username)}${user.orgPath || user.groupName ? ` · ${escapeHtml(user.orgPath || user.groupName)}` : ""}</div>
    </div>
    ${user.isOrgManager && user.directOrgs?.length ? `<div class="row-gap" style="gap:4px;">${user.directOrgs.map((o) => `<span class="qs-tag qs-tag--ok">${escapeHtml(o.pathLabel || o.name)}</span>`).join("")}</div>` : ""}
  `;
  const leftBodyHtml = `
    <div class="acct-avatar-bar">
      ${renderAvatarCircle(user, { cls: "avatar-circle acct-avatar-lg", fallbackName: user.nickname || user.username })}
      <div class="acct-avatar-meta">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <button type="button" id="acct-avatar-pick" class="qs-btn qs-btn--primary qs-btn--sm">${user.avatar ? "更换头像" : "上传头像"}</button>
          ${user.avatar ? '<button type="button" id="acct-avatar-reset" class="qs-btn qs-btn--ghost qs-btn--sm">恢复默认</button>' : ""}
          <input id="acct-avatar-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
        </div>
        <span class="muted-text" style="font-size:0.75rem;">支持 PNG / JPG / WEBP / GIF（≤ 5MB），自动居中裁剪为正方形。</span>
      </div>
    </div>
    <div class="acct-action-groups">
      <div class="acct-action-group">
        <span class="acct-group-lbl">账号与安全</span>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <button type="button" id="acct-nick" class="qs-btn qs-btn--secondary qs-btn--sm">修改昵称</button>
          <button type="button" id="acct-pwd" class="qs-btn qs-btn--secondary qs-btn--sm">修改密码</button>
        </div>
      </div>
      <div class="acct-action-group">
        <span class="acct-group-lbl">学习数据与工具</span>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <button type="button" id="acct-scores" class="qs-btn qs-btn--secondary qs-btn--sm">我的成绩单</button>
          <button type="button" id="acct-exp" class="qs-btn qs-btn--ghost qs-btn--sm">导出进度</button>
          <button type="button" id="acct-imp" class="qs-btn qs-btn--ghost qs-btn--sm">导入进度</button>
          <button type="button" id="acct-ai" class="qs-btn qs-btn--soft qs-btn--sm">AI 模型设置</button>
        </div>
      </div>
    </div>
    ${renderCollectorSectionHtml()}
    <div class="qs-subpanel" style="display:flex;flex-direction:column;gap:8px;">
      <strong style="font-size:0.8438rem;">通知与隐私偏好</strong>
      <label class="switch-row">
        <span>有版本或题目更新时自动弹出提示</span>
        <input id="acct-auto-updates" type="checkbox" ${autoPopupUpdates ? "checked" : ""}>
      </label>
      <span class="muted-text" style="font-size:0.75rem;margin-top:-4px;">默认关闭（仅页脚版本号红点提醒）；开启后有新内容会自动弹窗。</span>
      <label class="switch-row">
        <span>排行榜隐藏我的姓名</span>
        <input id="acct-hide" type="checkbox" ${user.hideLeaderboard ? "checked" : ""}>
      </label>
      <span class="muted-text" style="font-size:0.75rem;margin-top:-4px;">开启后他人看到的为匿名代号，你自己的视角仍显示真名。</span>
    </div>
  `;
  const rightHeadHtml = `
    <div>
      <h3 class="qs-pane-title">${iconSvg("lock", 15)}<span>登录设备与安全轨迹</span></h3>
      <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">查看当前在线终端、IP/归属地与近期登录记录</div>
    </div>
    <button type="button" id="acct-revoke-others" class="qs-btn qs-btn--danger qs-btn--sm">退出其他全部设备</button>
  `;
  return `
    <div class="qs-split qs-split--balanced" style="flex:1;min-height:0;align-items:stretch;">
      ${renderPaneHtml({ headHtml: leftHeadHtml, bodyClass: "qs-pane-body--flex", bodyHtml: leftBodyHtml })}
      ${renderPaneHtml({
        headHtml: rightHeadHtml,
        bodyHtml: '<div id="acct-sec-body" class="muted-text" style="font-size:0.8125rem;">正在加载设备与安全轨迹...</div>'
      })}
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

const loadMySecurityBox = async (container, signal) => {
  const box = container.querySelector("#acct-sec-body");
  if (!box) return;
  try {
    const [sesRes, logRes] = await Promise.all([
      apiRequest("/api/user/sessions", { fresh: true }),
      apiRequest("/api/user/login-history", { fresh: true })
    ]);
    if (signal?.aborted) return;
    const sessions = sesRes.sessions || [];
    const logs = (logRes.logs || []).slice(0, 10);
    box.innerHTML = `
      <div style="margin-bottom:14px;">
        <strong style="font-size:0.8125rem;">当前在线会话 (${sessions.length})</strong>
        <div class="table-wrap" style="margin-top:6px;">
          <table class="data-table" style="margin-top:0;">
            <thead><tr><th>设备 / 系统</th><th>IP 与归属地</th><th>最近活跃</th><th>操作</th></tr></thead>
            <tbody>
              ${sessions.map((s) => `
                <tr>
                  <td>${escapeHtml(s.device || "常用设备")} ${s.isCurrent ? '<span class="qs-tag qs-tag--ok">当前设备</span>' : ""}</td>
                  <td><code>${escapeHtml(s.ip || "-")}</code><div class="dev-meta-line">${escapeHtml(s.location || "未知")}</div></td>
                  <td class="muted-text">${escapeHtml(formatShanghaiDateTime(s.lastSeenAt) || "-")}</td>
                  <td>${s.isCurrent ? '<span class="muted-text">本机</span>' : `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-my-kick" data-sid="${escapeHtml(s.id)}">下线</button>`}</td>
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
                  <td><span class="qs-tag ${l.status === "success" ? "qs-tag--ok" : "qs-tag--bad"}">${l.status === "success" ? "成功" : "失败"}</span></td>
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
        if (signal?.aborted) return;
        showToast("已退出该设备", "ok");
        await loadMySecurityBox(container, signal);
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
    }, { signal }));
  } catch (err) {
    if (!signal?.aborted) box.textContent = err.message || "加载失败";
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

const openChangePwdDialog = async (container, signal) => {
  const form = await openFormDialog({
    title: "修改登录密码",
    fields: [
      { name: "oldPassword", label: "当前密码", type: "password", required: true },
      { name: "newPassword", label: "新密码（至少 4 位）", type: "password", required: true },
      { name: "confirmPassword", label: "确认新密码", type: "password", required: true }
    ],
    submitText: "确认修改"
  });
  if (!form || signal?.aborted) return;
  if (form.newPassword !== form.confirmPassword) return showToast("两次输入的新密码不一致", "bad");
  try {
    await apiRequest("/api/user/password", { method: "POST", body: JSON.stringify({ oldPassword: form.oldPassword, newPassword: form.newPassword }) });
    if (signal?.aborted) return;
    showToast("密码修改成功，其他设备已自动退出登录", "ok");
    if (container) await loadMySecurityBox(container, signal);
  } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
};

const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ""));
  reader.onerror = () => reject(new Error("读取图片失败"));
  reader.readAsDataURL(file);
});

const readAvatarDataUrl = async (file) => {
  if (!file) throw new Error("请选择图片文件");
  if (file.size > 5 * 1024 * 1024) throw new Error("头像图片不能超过 5MB");
  const rawUrl = await readFileAsDataUrl(file);
  if (file.type === "image/gif" && file.size <= 2 * 1024 * 1024) return rawUrl;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const size = Math.min(img.width, img.height);
      const sx = Math.max(0, Math.floor((img.width - size) / 2));
      const sy = Math.max(0, Math.floor((img.height - size) / 2));
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 256;
      canvas.getContext("2d").drawImage(img, sx, sy, size, size, 0, 0, 256, 256);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
};

const bindAccountActions = (container, ctx, signal) => {
  const avatarFile = container.querySelector("#acct-avatar-file");
  container.querySelector("#acct-avatar-pick")?.addEventListener("click", () => avatarFile?.click(), { signal });
  avatarFile?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await readAvatarDataUrl(file);
      await apiRequest("/api/user/avatar", { method: "POST", body: JSON.stringify({ dataUrl }) });
      if (signal.aborted) return;
      await ctx.onAuthChanged?.();
      showToast("个人头像已更新", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message || "头像上传失败", "bad"); }
  }, { signal });
  container.querySelector("#acct-avatar-reset")?.addEventListener("click", async () => {
    try {
      await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ avatar: "" }) });
      if (signal.aborted) return;
      await ctx.onAuthChanged?.();
      showToast("已恢复默认首字母头像", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });
  container.querySelector("#acct-nick")?.addEventListener("click", () => openChangeNickDialog(ctx), { signal });
  container.querySelector("#acct-pwd")?.addEventListener("click", () => openChangePwdDialog(container, signal), { signal });
  container.querySelector("#acct-scores")?.addEventListener("click", () => {
    openMySubmissionsModal(container.querySelector("#acct-modal")).catch((err) => showToast(err.message, "bad"));
  }, { signal });
  container.querySelector("#acct-open-eggs")?.addEventListener("click", openEasterCatalogModal, { signal });
  container.querySelector("#acct-exp")?.addEventListener("click", () => exportMyProgressJson(), { signal });
  container.querySelector("#acct-imp")?.addEventListener("click", () => {
    triggerImportMyProgress(async () => { await ctx.onAuthChanged?.(); });
  }, { signal });
  container.querySelector("#acct-ai")?.addEventListener("click", () => ctx.onOpenAi?.(), { signal });
  container.querySelector("#acct-auto-updates")?.addEventListener("change", (e) => {
    const s = getGlobalSettings();
    s.autoPopupUpdates = Boolean(e.target.checked);
    saveGlobalSettings(s);
    showToast(s.autoPopupUpdates ? "已开启：有新更新时将自动弹出提示" : "已关闭：有新更新时仅显示红点提醒", "ok");
  }, { signal });
  container.querySelector("#acct-hide")?.addEventListener("change", (e) => saveHideLeaderboard(e.target, ctx), { signal });
  container.querySelector("#acct-revoke-others")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "退出其他设备", message: "确定强制退出除当前设备外的其他全部已登录会话吗？", confirmText: "确认退出", danger: true });
    if (!ok || signal.aborted) return;
    try {
      const res = await apiRequest("/api/user/sessions/revoke-others", { method: "POST" });
      if (signal.aborted) return;
      showToast(res.msg || "已退出其他设备", "ok");
      await loadMySecurityBox(container, signal);
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });
  loadMySecurityBox(container, signal);
};

export const renderAccountView = (container, ctx = {}) => {
  const { signal } = mountViewScope("account");
  const user = getCloudUser();
  if (!user) {
    container.innerHTML = renderGuestHtml();
    container.querySelector("#acct-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.(), { signal });
    return;
  }
  container.innerHTML = renderAccountHtml(user);
  bindAccountActions(container, ctx, signal);
};
