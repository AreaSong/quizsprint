import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { createModalBackdrop, openConfirmDialog } from "../../ui/dialog.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { formatDetailedDeviceHtml, quickBanIpDialog, renderNetPillHtml } from "./login-logs-panel.js";
import { openProfileReportForRecord } from "./device-profile-modal.js";
import { attachDeviceProfileHoverCard } from "./device-profile-report-modal.js";
import { openUserHistoryModal } from "./user-history-modal.js";

/** 拼接单条会话的可检索关键词文本 */
export const buildSessionSearchText = (s) => [
  s.username, s.nickname, s.ip, s.location, s.deviceModel,
  s.osDetail, s.browserDetail, s.deviceSummary, s.deviceId,
  s.deviceProfile?.primaryModel, s.deviceProfile?.brand, s.hardwareHash, s.clientMeta?.gpu
].filter(Boolean).join(" ").toLowerCase();

/** 生成简短设备摘要文本 */
export const summarizeDeviceName = (s) => {
  const parts = [s.deviceModel, s.osDetail].filter(Boolean);
  return parts.length ? parts.join(" · ") : (s.deviceSummary || s.device || "未知设备");
};

const compareSessionsDesc = (a, b) =>
  String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || ""))
  || String(b.createdAt || "").localeCompare(String(a.createdAt || ""));

/** 按账号聚合并按搜索词筛选在线会话 */
export const groupSessionsByUser = (sessions = [], keyword = "") => {
  const kw = String(keyword || "").trim().toLowerCase();
  const map = new Map();
  for (const s of sessions) {
    const key = s.userId || s.username || s.id;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(s);
  }
  const groups = [];
  for (const [key, list] of map.entries()) {
    const sorted = [...list].sort(compareSessionsDesc);
    const matchedIds = new Set();
    if (kw) {
      for (const item of sorted) {
        if (buildSessionSearchText(item).includes(kw)) matchedIds.add(item.id);
      }
      if (!matchedIds.size) continue;
    }
    const primary = sorted[0];
    const uniqueIps = [...new Set(sorted.map((item) => item.ip).filter((ip) => ip && ip !== "unknown"))];
    const earliestLoginAt = sorted.reduce(
      (min, item) => (!min || (item.createdAt && item.createdAt < min) ? item.createdAt : min),
      ""
    );
    groups.push({
      key,
      userId: primary.userId || "",
      username: primary.username || "-",
      nickname: primary.nickname || "",
      role: primary.role || "student",
      sessions: sorted,
      primary,
      others: sorted.slice(1),
      matchedIds,
      uniqueIps,
      hasCurrent: sorted.some((item) => item.isCurrent),
      latestSeenAt: primary.lastSeenAt || "",
      earliestLoginAt: earliestLoginAt || primary.createdAt || ""
    });
  }
  return groups.sort((a, b) => compareSessionsDesc(a.primary, b.primary));
};

/** 强制下线账号的全部会话或除本机以外的其他会话 */
export const kickGroupSessions = async (group, onDone) => {
  const otherList = group.sessions.filter((s) => !s.isCurrent);
  const canKickWholeUser = Boolean(!group.hasCurrent && group.userId && group.userId !== "__admin_password__");
  if (!canKickWholeUser && !otherList.length) return false;
  const ok = await openConfirmDialog({
    title: canKickWholeUser ? "强制全部下线" : "下线其他在线端",
    message: canKickWholeUser
      ? `确定强制下线「${group.username}」的全部 ${group.sessions.length} 台在线设备吗？`
      : `确定下线「${group.username}」除当前本机以外的其余 ${otherList.length} 台在线设备吗？`,
    confirmText: canKickWholeUser ? "确认全部下线" : "确认下线其他端",
    danger: true
  });
  if (!ok) return false;
  try {
    if (canKickWholeUser) {
      const res = await apiRequest(`/api/admin/users/${encodeURIComponent(group.userId)}/kick`, { method: "POST" });
      showToast(res.msg || "已强制全部下线", "ok");
    } else {
      await Promise.all(otherList.map((s) => apiRequest(`/api/admin/sessions/${encodeURIComponent(s.id)}`, { method: "DELETE" })));
      showToast(`已下线 ${otherList.length} 台其他设备`, "ok");
    }
    await onDone?.();
    return true;
  } catch (err) {
    showToast(err.message, "bad");
    return false;
  }
};

const renderModalSessionRows = (group) => group.sessions.map((s, idx) => {
  const isHit = group.matchedIds.has(s.id);
  return `
    <tr class="${isHit ? "ses-row-hit" : ""}">
      <td data-label="终端状态">
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <span class="qs-tag ${idx === 0 ? "qs-tag--ok" : ""}">${idx === 0 ? "最近活跃" : `终端 #${idx + 1}`}</span>
          ${s.isCurrent ? '<span class="qs-tag qs-tag--ok">本机当前</span>' : ""}
          ${isHit ? '<span class="ses-hit-pill">命中筛选</span>' : ""}
        </div>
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
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-sg-kick" data-sid="${escapeHtml(s.id)}" ${s.isCurrent ? 'disabled title="不能直接踢出当前本机会话"' : ""}>踢下线</button>
          ${s.ip && s.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-sg-ban" data-ip="${escapeHtml(s.ip)}">封 IP</button>` : ""}
        </div>
      </td>
    </tr>
  `;
}).join("");

/** 打开单账号多端在线会话管理弹窗 */
export const openSessionGroupModal = ({ group, keyword = "", getAllSessions, reloadParent }) => {
  let currentGroup = group;
  const ac = new AbortController();
  const { backdrop, close } = createModalBackdrop({ onClose: () => ac.abort() });
  attachDeviceProfileHoverCard(backdrop, (key) => currentGroup.sessions.find((s) => s.id === key || s.deviceId === key), { signal: ac.signal });

  const draw = () => {
    const g = currentGroup;
    const otherCount = g.sessions.filter((s) => !s.isCurrent).length;
    const canKickAll = Boolean(!g.hasCurrent && g.userId && g.userId !== "__admin_password__");
    const canViewHistory = Boolean(g.userId && g.userId !== "__admin_password__");
    const kickLabel = canKickAll ? `全部下线 (${g.sessions.length})` : `下线其他端 (${otherCount})`;
    const innerHtml = `
        <div class="modal-head">
          <div>
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <h3 style="margin:0;">多端在线会话 · <code>${escapeHtml(g.username)}</code></h3>
              ${g.nickname ? `<span class="muted-text">(${escapeHtml(g.nickname)})</span>` : ""}
              ${g.role === "admin" ? '<span class="qs-tag qs-tag--warn">管理</span>' : ""}
              <span class="qs-tag ${g.sessions.length > 1 ? "qs-tag--warn" : "qs-tag--ok"}">${g.sessions.length} 端在线</span>
              ${g.uniqueIps.length > 1 ? `<span class="qs-tag">${g.uniqueIps.length} 个独立 IP</span>` : ""}
            </div>
            <div class="dev-meta-line">
              最近活跃：${escapeHtml(formatShanghaiDateTime(g.latestSeenAt) || "-")} · 最早登录：${escapeHtml(formatShanghaiDateTime(g.earliestLoginAt) || "-")}
            </div>
          </div>
          <div class="row-gap" style="flex-wrap:wrap;gap:6px;">
            ${canViewHistory ? '<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-sg-history">账号安全画像</button>' : ""}
            ${otherCount > 0 ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-sg-kick-all">${kickLabel}</button>` : ""}
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-sg-close" data-modal-close>关闭</button>
          </div>
        </div>
        <div class="modal-body" style="padding-top:10px;">
          <div class="table-wrap" style="max-height:62vh;overflow-y:auto;">
            <table class="data-table mobile-card-table" style="margin-top:0;">
              <thead><tr><th>终端状态</th><th>设备 / 机型 / 系统</th><th>IP 与归属地</th><th>登录 / 最近活跃</th><th>操作</th></tr></thead>
              <tbody>${renderModalSessionRows(g)}</tbody>
            </table>
          </div>
        </div>
    `;
    const card = backdrop.querySelector(":scope > .modal-card");
    if (card) {
      card.innerHTML = innerHtml;
      delete card.dataset.qsModalEnhanced;
    } else {
      backdrop.innerHTML = `<div class="modal-card modal-shell modal-size-lg">${innerHtml}</div>`;
    }
    bindModalEvents();
  };

  const refreshGroup = async () => {
    await reloadParent?.();
    const latest = groupSessionsByUser(getAllSessions?.() || [], keyword).find((item) => item.key === currentGroup.key);
    if (!latest || !latest.sessions.length) return close();
    currentGroup = latest;
    draw();
  };

  const bindModalEvents = () => {
    backdrop.querySelector(".js-sg-close")?.addEventListener("click", close);
    backdrop.querySelector(".js-sg-history")?.addEventListener("click", () => {
      openUserHistoryModal({ id: currentGroup.userId, username: currentGroup.username, nickname: currentGroup.nickname }, { onChanged: refreshGroup });
    });
    backdrop.querySelector(".js-sg-kick-all")?.addEventListener("click", async () => {
      const done = await kickGroupSessions(currentGroup, reloadParent);
      if (done) close();
    });
    backdrop.querySelectorAll(".js-sg-kick").forEach((btn) => btn.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/admin/sessions/${encodeURIComponent(btn.dataset.sid)}`, { method: "DELETE" });
        showToast("已强制下线该设备", "ok");
        await refreshGroup();
      } catch (err) { showToast(err.message, "bad"); }
    }));
    backdrop.querySelectorAll(".js-dp-view").forEach((btn) => btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const key = btn.dataset.dpTipKey || btn.dataset.lid || "";
      const target = currentGroup.sessions.find((s) => s.id === key || s.deviceId === key);
      if (target) openProfileReportForRecord(target, { onChanged: refreshGroup, signal: ac.signal });
    }));
    backdrop.querySelectorAll(".js-sg-ban").forEach((btn) => btn.addEventListener("click", () => quickBanIpDialog(btn.dataset.ip, refreshGroup)));
  };

  draw();
};
