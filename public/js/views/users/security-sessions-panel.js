import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { formatDetailedDeviceHtml, quickBanIpDialog, renderNetPillHtml } from "./login-logs-panel.js";
import {
  buildSessionSearchText,
  groupSessionsByUser,
  kickGroupSessions,
  openSessionGroupModal,
  summarizeDeviceName
} from "./session-group-modal.js";

const renderFlatSessionRowsHtml = (sessions) => {
  if (!sessions.length) return '<tr><td colspan="5" class="muted-text">当前暂无活跃在线会话</td></tr>';
  return sessions.map((s) => `
    <tr>
      <td data-label="账号与角色">
        <code>${escapeHtml(s.username)}</code>
        ${s.nickname ? `<span class="muted-text" style="margin-left:4px;">(${escapeHtml(s.nickname)})</span>` : ""}
        ${s.role === "admin" ? '<span class="qs-tag qs-tag--warn" style="margin-left:4px;">管理</span>' : ""}
        ${s.isCurrent ? '<span class="qs-tag qs-tag--ok" style="margin-left:4px;">本机当前</span>' : ""}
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
        <div class="row-gap" style="gap:4px;">
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ses-kick" data-sid="${escapeHtml(s.id)}" ${s.isCurrent ? 'disabled title="不能直接踢出当前本机会话"' : ""}>踢下线</button>
          ${s.ip && s.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ses-ban" data-ip="${escapeHtml(s.ip)}">封 IP</button>` : ""}
        </div>
      </td>
    </tr>
  `).join("");
};

const renderGroupedDeviceCell = (g) => {
  const baseHtml = formatDetailedDeviceHtml(g.primary);
  if (!g.others.length) return baseHtml;
  const hitOther = g.others.find((s) => g.matchedIds.has(s.id));
  if (hitOther && !g.matchedIds.has(g.primary.id)) {
    return `${baseHtml}<div class="dev-meta-line"><span class="ses-hit-pill">命中终端</span> ${escapeHtml(summarizeDeviceName(hitOther))}${hitOther.ip ? ` · ${escapeHtml(hitOther.ip)}` : ""}</div>`;
  }
  const preview = g.others.slice(0, 2).map(summarizeDeviceName).join("、");
  const suffix = g.others.length > 2 ? " 等" : "";
  return `${baseHtml}<div class="dev-meta-line">另有 ${g.others.length} 端在线：${escapeHtml(preview + suffix)}</div>`;
};

const renderGroupedActionsCell = (g) => {
  if (g.sessions.length === 1) {
    const s = g.primary;
    return `
      <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
        <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ses-kick" data-sid="${escapeHtml(s.id)}" ${s.isCurrent ? 'disabled title="不能直接踢出当前本机会话"' : ""}>踢下线</button>
        ${s.ip && s.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ses-ban" data-ip="${escapeHtml(s.ip)}">封 IP</button>` : ""}
      </div>
    `;
  }
  const otherCount = g.sessions.filter((s) => !s.isCurrent).length;
  const canKickAll = Boolean(!g.hasCurrent && g.userId && g.userId !== "__admin_password__");
  return `
    <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
      <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-ses-open-group" data-gkey="${escapeHtml(g.key)}">查看多端 (${g.sessions.length})</button>
      ${otherCount > 0 ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ses-kick-group" data-gkey="${escapeHtml(g.key)}">${canKickAll ? "全部下线" : "下线其他端"}</button>` : ""}
    </div>
  `;
};

const renderGroupedRowsHtml = (groups) => {
  if (!groups.length) return '<tr><td colspan="5" class="muted-text">当前暂无活跃在线会话</td></tr>';
  return groups.map((g) => {
    const p = g.primary;
    const isMulti = g.sessions.length > 1;
    return `
      <tr>
        <td data-label="账号与角色">
          <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
            <code>${escapeHtml(g.username)}</code>
            ${g.nickname ? `<span class="muted-text">(${escapeHtml(g.nickname)})</span>` : ""}
            ${g.role === "admin" ? '<span class="qs-tag qs-tag--warn">管理</span>' : ""}
            ${g.hasCurrent ? '<span class="qs-tag qs-tag--ok">本机当前</span>' : ""}
            ${isMulti ? `<button type="button" class="ses-multi-btn js-ses-open-group" data-gkey="${escapeHtml(g.key)}" title="点击查看全部 ${g.sessions.length} 个在线端">${g.sessions.length} 端在线</button>` : ""}
            ${g.uniqueIps.length > 1 ? `<span class="qs-tag">${g.uniqueIps.length} 个 IP</span>` : ""}
          </div>
        </td>
        <td data-label="设备 / 机型 / 系统">${renderGroupedDeviceCell(g)}</td>
        <td data-label="IP 与归属地">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <code>${escapeHtml(p.ip || "-")}</code>
            ${renderNetPillHtml(p.netType)}
          </div>
          <div class="dev-meta-line">${escapeHtml(p.location || "未知")}${g.uniqueIps.length > 1 ? ` · 共 ${g.uniqueIps.length} 个 IP` : ""}</div>
        </td>
        <td data-label="登录 / 最近活跃" class="muted-text" style="font-size:0.75rem;white-space:nowrap;">
          <div>登录：${escapeHtml(formatShanghaiDateTime(p.createdAt) || "-")}</div>
          <div>活跃：${escapeHtml(formatShanghaiDateTime(g.latestSeenAt) || "-")}</div>
        </td>
        <td data-label="操作">${renderGroupedActionsCell(g)}</td>
      </tr>
    `;
  }).join("");
};

/** 挂载管理后台「在线会话与设备监控」面板 */
export const mountSecuritySessionsPanel = async (host) => {
  if (!host) return;
  host.innerHTML = `
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;margin-bottom:10px;">
      <div class="row-gap" style="flex-wrap:wrap;gap:8px;">
        <div class="qs-seg">
          <button type="button" class="qs-seg-btn is-active js-ses-mode" data-mode="grouped">按账号聚合</button>
          <button type="button" class="qs-seg-btn js-ses-mode" data-mode="flat">全部会话平铺</button>
        </div>
        <div id="ses-stats" class="row-gap" style="flex-wrap:wrap;gap:5px;"></div>
      </div>
      <div class="row-gap" style="flex-wrap:wrap;gap:6px;">
        <input id="ses-kw" type="search" placeholder="筛选账号 / IP / 机型 / 设备ID..." style="min-width:190px;height:32px;padding:0 10px;font-size:0.8125rem;">
        <button type="button" id="ses-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新在线</button>
        <button type="button" id="ses-kick-all" class="qs-btn qs-btn--danger-ghost qs-btn--sm">全员应急下线</button>
      </div>
    </div>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th>账号与角色</th><th>设备 / 机型 / 系统</th><th>IP 与归属地</th><th>登录 / 最近活跃</th><th>操作</th></tr></thead>
        <tbody id="ses-tbody"><tr><td colspan="5" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  let mode = "grouped";
  let allSessions = [];
  let visibleGroups = [];
  const kwInput = host.querySelector("#ses-kw");
  const statsEl = host.querySelector("#ses-stats");
  const tbody = host.querySelector("#ses-tbody");

  const draw = () => {
    const kw = kwInput.value.trim().toLowerCase();
    const allGroups = groupSessionsByUser(allSessions, "");
    const multiUsers = allGroups.filter((g) => g.sessions.length > 1).length;
    const uniqIps = new Set(allSessions.map((s) => s.ip).filter(Boolean)).size;
    const mobileCnt = allSessions.filter((s) => s.deviceType === "mobile" || s.deviceType === "tablet").length;
    statsEl.innerHTML = `
      <span class="qs-tag qs-tag--ok">在线会话 ${allSessions.length}</span>
      <span class="qs-tag">在线人数 ${allGroups.length}</span>
      ${multiUsers ? `<span class="qs-tag qs-tag--warn">多端账号 ${multiUsers}</span>` : ""}
      <span class="qs-tag">独立 IP ${uniqIps}</span>
      <span class="qs-tag">移动端 ${mobileCnt}</span>
    `;
    if (mode === "grouped") {
      visibleGroups = groupSessionsByUser(allSessions, kw);
      tbody.innerHTML = renderGroupedRowsHtml(visibleGroups);
      return;
    }
    const filtered = kw ? allSessions.filter((s) => buildSessionSearchText(s).includes(kw)) : allSessions;
    tbody.innerHTML = renderFlatSessionRowsHtml(filtered);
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

  host.querySelectorAll(".js-ses-mode").forEach((btn) => btn.addEventListener("click", () => {
    mode = btn.dataset.mode;
    host.querySelectorAll(".js-ses-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === mode));
    draw();
  }));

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
    const openBtn = e.target.closest(".js-ses-open-group");
    if (openBtn) {
      const group = visibleGroups.find((g) => g.key === openBtn.dataset.gkey);
      if (group) openSessionGroupModal({ group, keyword: kwInput.value, getAllSessions: () => allSessions, reloadParent: reload });
      return;
    }
    const kickGroupBtn = e.target.closest(".js-ses-kick-group");
    if (kickGroupBtn) {
      const group = visibleGroups.find((g) => g.key === kickGroupBtn.dataset.gkey);
      if (group) await kickGroupSessions(group, reload);
      return;
    }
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
