import { apiRequest, escapeHtml, showToast } from "../api.js";
import { openConfirmDialog } from "../dialog.js";
import { formatShanghaiDateTime } from "../shanghai-time.js";
import { formatDetailedDeviceHtml, quickBanIpDialog, renderNetPillHtml } from "./login-logs-panel.js";

const renderSessionRowsHtml = (sessions) => {
  if (!sessions.length) return '<tr><td colspan="5" class="muted-text">当前暂无活跃在线会话</td></tr>';
  return sessions.map((s) => `
    <tr>
      <td data-label="账号与角色">
        <code>${escapeHtml(s.username)}</code>
        ${s.nickname ? `<span class="muted-text" style="margin-left:4px;">(${escapeHtml(s.nickname)})</span>` : ""}
        ${s.role === "admin" ? '<span class="badge warn" style="margin-left:4px;">管理</span>' : ""}
        ${s.isCurrent ? '<span class="badge ok" style="margin-left:4px;">本机当前</span>' : ""}
      </td>
      <td data-label="设备 / 机型 / 系统">${formatDetailedDeviceHtml(s)}</td>
      <td data-label="IP 与归属地">
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <code>${escapeHtml(s.ip || "-")}</code>
          ${renderNetPillHtml(s.netType)}
        </div>
        <div class="dev-meta-line">${escapeHtml(s.location || "未知")}</div>
      </td>
      <td data-label="登录 / 最近活跃" class="muted-text" style="font-size:0.75rem;white-space:nowrap;">
        <div>登录：${escapeHtml(formatShanghaiDateTime(s.createdAt) || "-")}</div>
        <div>活跃：${escapeHtml(formatShanghaiDateTime(s.lastSeenAt) || "-")}</div>
      </td>
      <td data-label="操作">
        <div class="row-gap" style="gap:5px;">
          <button type="button" class="btn ghost-danger tiny js-ses-kick" data-sid="${escapeHtml(s.id)}" ${s.isCurrent ? 'disabled title="不能直接踢出当前本机会话"' : ""}>踢下线</button>
          ${s.ip && s.ip !== "unknown" ? `<button type="button" class="btn ghost tiny js-ses-ban" data-ip="${escapeHtml(s.ip)}">封 IP</button>` : ""}
        </div>
      </td>
    </tr>
  `).join("");
};

/** 挂载管理后台「在线会话与设备监控」面板 */
export const mountSecuritySessionsPanel = async (host) => {
  if (!host) return;
  host.innerHTML = `
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;margin-bottom:10px;">
      <div id="ses-stats" class="row-gap"></div>
      <div class="row-gap" style="flex-wrap:wrap;">
        <input id="ses-kw" type="search" placeholder="筛选账号 / IP / 机型 / 设备ID..." style="min-width:180px;">
        <button type="button" id="ses-refresh" class="btn ghost tiny">刷新在线</button>
        <button type="button" id="ses-kick-all" class="btn ghost-danger tiny">全员应急下线</button>
      </div>
    </div>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th>账号与角色</th><th>设备 / 机型 / 系统</th><th>IP 与归属地</th><th>登录 / 最近活跃</th><th>操作</th></tr></thead>
        <tbody id="ses-tbody"><tr><td colspan="5" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  let allSessions = [];
  const kwInput = host.querySelector("#ses-kw");
  const statsEl = host.querySelector("#ses-stats");
  const tbody = host.querySelector("#ses-tbody");

  const draw = () => {
    const kw = kwInput.value.trim().toLowerCase();
    const filtered = kw
      ? allSessions.filter((s) => `${s.username} ${s.nickname} ${s.ip} ${s.location} ${s.deviceModel} ${s.osDetail} ${s.deviceId}`.toLowerCase().includes(kw))
      : allSessions;
    const uniqUsers = new Set(allSessions.map((s) => s.userId)).size;
    const uniqIps = new Set(allSessions.map((s) => s.ip).filter(Boolean)).size;
    const mobileCnt = allSessions.filter((s) => s.deviceType === "mobile" || s.deviceType === "tablet").length;
    statsEl.innerHTML = `
      <span class="badge ok">在线会话 ${allSessions.length}</span>
      <span class="badge">在线人数 ${uniqUsers}</span>
      <span class="badge">独立 IP ${uniqIps}</span>
      <span class="badge">移动端 ${mobileCnt}</span>
    `;
    tbody.innerHTML = renderSessionRowsHtml(filtered);
  };

  const reload = async () => {
    try {
      const res = await apiRequest("/api/admin/sessions", { fresh: true });
      allSessions = res.sessions || [];
      draw();
    } catch (err) {
      showToast(err.message, "bad");
    }
  };

  kwInput.addEventListener("input", draw);
  host.querySelector("#ses-refresh").addEventListener("click", reload);
  host.querySelector("#ses-kick-all").addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "全员应急下线",
      message: "确定强制下线除你当前本机会话以外的所有在线用户吗？所有其他用户需要重新登录。",
      confirmText: "确认全员下线",
      danger: true
    });
    if (!ok) return;
    try {
      const res = await apiRequest("/api/admin/security/kick-all", {
        method: "POST",
        body: JSON.stringify({ keepSelf: true, rotateSecret: false })
      });
      showToast(res.msg || "已完成全员下线", "ok");
      await reload();
    } catch (err) { showToast(err.message, "bad"); }
  });

  tbody.addEventListener("click", async (e) => {
    const kickBtn = e.target.closest(".js-ses-kick");
    if (kickBtn) {
      try {
        await apiRequest(`/api/admin/sessions/${encodeURIComponent(kickBtn.dataset.sid)}`, { method: "DELETE" });
        showToast("已强制下线该设备", "ok");
        await reload();
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    const banBtn = e.target.closest(".js-ses-ban");
    if (banBtn) quickBanIpDialog(banBtn.dataset.ip, reload);
  });

  await reload();
};
