import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { attachSearchSuggest, bindActionMenus, openFormDialog, renderActionMenuHtml, renderSegmentedHtml, renderSwitchHtml } from "../../ui/index.js";
import { buildSessionSuggestItems } from "./security-search-helpers.js";
import { formatDetailedDeviceHtml, quickBanIpDialog, renderNetPillHtml } from "./login-logs-panel.js";
import {
  buildSessionSearchText,
  groupSessionsByUser,
  kickGroupSessions,
  openSessionGroupModal,
  summarizeDeviceName
} from "./session-group-modal.js";
import { attachSessionActivityTooltip, renderSeenCellHtml } from "./session-activity-card.js";
import { dedupeUnprofiledLogs, openBatchIdentifyModal } from "./device-profile-batch-modal.js";
import { openProfileReportForRecord } from "./device-profile-modal.js";
import { attachDeviceProfileHoverCard } from "./device-profile-report-modal.js";
import { openUserHistoryModal } from "./user-history-modal.js";

const renderUserNameHtml = (item) => {
  const canProfile = Boolean(item.userId && item.userId !== "__admin_password__");
  const codeHtml = `<code>${escapeHtml(item.username || "-")}</code>`;
  return canProfile
    ? `<button type="button" class="ll-pick-link js-ses-profile" data-uid="${escapeHtml(item.userId)}" data-uname="${escapeHtml(item.username || "")}" data-nick="${escapeHtml(item.nickname || "")}" title="点击查看账号安全画像">${codeHtml}</button>`
    : codeHtml;
};

const renderSingleActionsHtml = (s) => {
  const canProfile = Boolean(s.userId && s.userId !== "__admin_password__");
  if (s.isCurrent) {
    return `
      <div class="row-gap" style="gap:4px;">
        ${canProfile ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ses-profile" data-uid="${escapeHtml(s.userId)}" data-uname="${escapeHtml(s.username || "")}" data-nick="${escapeHtml(s.nickname || "")}">安全画像</button>` : '<span class="muted-text" style="font-size:0.75rem;">本机当前</span>'}
      </div>
    `;
  }
  return `
    <div class="row-gap" style="gap:4px;">
      <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ses-kick" data-sid="${escapeHtml(s.id)}">踢下线</button>
      ${s.ip && s.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ses-ban" data-ip="${escapeHtml(s.ip)}">封 IP</button>` : ""}
    </div>
  `;
};

const renderFlatSessionRowsHtml = (sessions) => {
  if (!sessions.length) return '<tr class="inv-empty-row"><td colspan="5" class="muted-text" style="text-align:center;padding:24px;">暂无匹配的在线会话</td></tr>';
  return sessions.map((s) => `
    <tr>
      <td data-label="账号与角色">
        <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
          ${renderUserNameHtml(s)}
          ${s.nickname ? `<span class="muted-text">(${escapeHtml(s.nickname)})</span>` : ""}
          ${s.role === "admin" ? '<span class="qs-tag qs-tag--warn">管理</span>' : ""}
          ${s.isCurrent ? '<span class="qs-tag qs-tag--ok">本机当前</span>' : ""}
        </div>
      </td>
      <td data-label="设备 / 机型 / 系统" class="mobile-card-full">${formatDetailedDeviceHtml(s)}</td>
      <td data-label="IP 与归属地">
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <code>${escapeHtml(s.ip || "-")}</code>
          ${renderNetPillHtml(s.netType)}
        </div>
        <div class="dev-meta-line">${escapeHtml(s.location || "未知")}</div>
      </td>
      <td data-label="活跃状态" style="white-space:nowrap;">${renderSeenCellHtml(s, "", `s:${s.id}`)}</td>
      <td data-label="操作">${renderSingleActionsHtml(s)}</td>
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
  if (g.sessions.length === 1) return renderSingleActionsHtml(g.primary);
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
  if (!groups.length) return '<tr class="inv-empty-row"><td colspan="5" class="muted-text" style="text-align:center;padding:24px;">暂无匹配的在线会话</td></tr>';
  return groups.map((g) => {
    const p = g.primary;
    const isMulti = g.sessions.length > 1;
    return `
      <tr>
        <td data-label="账号与角色">
          <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
            ${renderUserNameHtml(g)}
            ${g.nickname ? `<span class="muted-text">(${escapeHtml(g.nickname)})</span>` : ""}
            ${g.role === "admin" ? '<span class="qs-tag qs-tag--warn">管理</span>' : ""}
            ${g.hasCurrent ? '<span class="qs-tag qs-tag--ok">本机当前</span>' : ""}
            ${isMulti ? `<button type="button" class="ses-multi-btn js-ses-open-group" data-gkey="${escapeHtml(g.key)}" title="点击查看全部 ${g.sessions.length} 个在线端">${g.sessions.length} 端在线</button>` : ""}
            ${g.uniqueIps.length > 1 ? `<span class="qs-tag">${g.uniqueIps.length} 个 IP</span>` : ""}
          </div>
        </td>
        <td data-label="设备 / 机型 / 系统" class="mobile-card-full">${renderGroupedDeviceCell(g)}</td>
        <td data-label="IP 与归属地">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <code>${escapeHtml(p.ip || "-")}</code>
            ${renderNetPillHtml(p.netType)}
          </div>
          <div class="dev-meta-line">${escapeHtml(p.location || "未知")}${g.uniqueIps.length > 1 ? ` · 共 ${g.uniqueIps.length} 个 IP` : ""}</div>
        </td>
        <td data-label="活跃状态" style="white-space:nowrap;">${renderSeenCellHtml(p, g.latestSeenAt, `g:${g.key}`)}</td>
        <td data-label="操作">${renderGroupedActionsCell(g)}</td>
      </tr>
    `;
  }).join("");
};

const isMobileDevice = (s) => s.deviceType === "mobile" || s.deviceType === "tablet";

/** 挂载「安全中心 → 在线会话与设备监控」面板（可点击快筛、活跃状态微点、15s 自动轮询与安全画像直达） */
export const mountSecuritySessionsPanel = async (host, { signal } = {}) => {
  if (!host) return;
  let mode = storageGet("qs_sec_sessions_mode") === "flat" ? "flat" : "grouped";
  host.innerHTML = `
    <div class="ll-toolbar">
      <div class="row-gap" style="flex-wrap:wrap;gap:8px;">
        ${renderSegmentedHtml({
          items: [{ value: "grouped", label: "按账号聚合" }, { value: "flat", label: "全部会话平铺" }],
          activeValue: mode, dataAttr: "mode", btnClass: "js-ses-mode", ariaLabel: "在线会话展示模式"
        })}
        <div id="ses-stats" class="row-gap" style="flex-wrap:wrap;gap:5px;"></div>
      </div>
      <div class="row-gap" style="flex-wrap:wrap;gap:6px;">
        <input id="ses-kw" type="search" placeholder="筛选账号 / IP / 机型 / 设备ID…" style="min-width:210px;height:32px;font-size:0.8125rem;">
        ${renderSwitchHtml({ id: "ses-auto", label: "15秒自动刷新", variant: "chip", title: "每 15 秒自动静默刷新在线会话", className: "tm-switch-chip" })}
        <button type="button" id="ses-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
        ${renderActionMenuHtml({
          menuId: "ses-more-acts",
          label: "更多",
          variant: "secondary",
          size: "sm",
          align: "right",
          items: [
            { value: "batch-id", label: "批量研判未建档设备", icon: "sparkles" },
            { type: "sep" },
            { value: "kick-all", label: "全员应急下线", icon: "logout", danger: true }
          ]
        })}
      </div>
    </div>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th>账号与角色</th><th>设备 / 机型 / 系统</th><th>IP 与归属地</th><th>活跃状态</th><th>操作</th></tr></thead>
        <tbody id="ses-tbody"><tr><td colspan="5" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  let quickFilter = "all"; // all | multi | mobile | admin | unprofiled
  let allSessions = [];
  let visibleGroups = [];
  let pollTimer = null;

  const kwInput = host.querySelector("#ses-kw");
  const batchBtn = host.querySelector("#ses-batch-btn");
  const autoChk = host.querySelector("#ses-auto");
  const statsEl = host.querySelector("#ses-stats");
  const kickAllBtn = host.querySelector("#ses-kick-all");
  const tbody = host.querySelector("#ses-tbody");
  const sesSuggest = attachSearchSuggest(kwInput, {
    getItems: () => buildSessionSuggestItems(allSessions),
    onSelect: () => draw(),
    onClear: () => draw(),
    emptyTitle: "当前在线账号 / 机型 / IP",
    defaultHint: "回车筛选",
    signal
  });

  attachSessionActivityTooltip(tbody, (tipKey) => {
    if (tipKey.startsWith("g:")) {
      const g = visibleGroups.find((x) => x.key === tipKey.slice(2));
      return g ? { session: g.primary, latestSeenAt: g.latestSeenAt } : null;
    }
    const sid = tipKey.startsWith("s:") ? tipKey.slice(2) : tipKey;
    const s = allSessions.find((x) => x.id === sid);
    return s ? { session: s, latestSeenAt: s.lastSeenAt } : null;
  }, { signal });
  attachDeviceProfileHoverCard(tbody, (key) => allSessions.find((s) => s.id === key || s.deviceId === key), { signal });

  let kwTimer = null;
  const stopPoll = () => {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (kwTimer) { clearTimeout(kwTimer); kwTimer = null; }
  };
  signal?.addEventListener("abort", stopPoll, { once: true });

  const draw = () => {
    const kw = kwInput.value.trim().toLowerCase();
    const allGroups = groupSessionsByUser(allSessions, "");
    const multiUsers = allGroups.filter((g) => g.sessions.length > 1).length;
    const uniqIps = new Set(allSessions.map((s) => s.ip).filter(Boolean)).size;
    const mobileCnt = allSessions.filter(isMobileDevice).length;
    const adminCnt = allGroups.filter((g) => g.role === "admin").length;
    const unprofCnt = allSessions.filter((s) => !s.deviceProfile).length;
    const uniqUnprofDevs = dedupeUnprofiledLogs(allSessions).length;
    if (batchBtn) {
      batchBtn.textContent = uniqUnprofDevs ? `批量研判 (${uniqUnprofDevs}台)` : "批量研判";
    }
    const otherCnt = allSessions.filter((s) => !s.isCurrent).length;
    const multiKeySet = new Set(allGroups.filter((g) => g.sessions.length > 1).map((g) => g.key));
    if (kickAllBtn) {
      kickAllBtn.disabled = otherCnt === 0;
      kickAllBtn.textContent = otherCnt > 0 ? `全员应急下线 (${otherCnt})` : "全员应急下线";
      kickAllBtn.title = otherCnt > 0 ? `强制下线除本机外的其余 ${otherCnt} 个在线会话` : "当前仅有本机在线，无其他会话可下线";
    }

    statsEl.innerHTML = `
      <button type="button" class="ll-stat-btn is-ok ${quickFilter === "all" ? "is-active" : ""}" data-sf="all">在线 ${allSessions.length}（${allGroups.length} 人）</button>
      ${(multiUsers > 0 || quickFilter === "multi") ? `<button type="button" class="ll-stat-btn ${multiUsers ? "is-warn" : ""} ${quickFilter === "multi" ? "is-active" : ""}" data-sf="multi">多端 ${multiUsers}</button>` : ""}
      ${(mobileCnt > 0 || quickFilter === "mobile") ? `<button type="button" class="ll-stat-btn ${quickFilter === "mobile" ? "is-active" : ""}" data-sf="mobile">移动端 ${mobileCnt}</button>` : ""}
      ${(adminCnt > 0 || quickFilter === "admin") ? `<button type="button" class="ll-stat-btn ${quickFilter === "admin" ? "is-active" : ""}" data-sf="admin">管理员 ${adminCnt}</button>` : ""}
      ${(unprofCnt > 0 || quickFilter === "unprofiled") ? `<button type="button" class="ll-stat-btn ${unprofCnt ? "is-warn" : ""} ${quickFilter === "unprofiled" ? "is-active" : ""}" data-sf="unprofiled">未建档 ${unprofCnt}</button>` : ""}
      <span class="qs-tag">独立 IP ${uniqIps}</span>
    `;

    if (mode === "grouped") {
      visibleGroups = groupSessionsByUser(allSessions, kw).filter((g) => {
        if (quickFilter === "multi") return g.sessions.length > 1;
        if (quickFilter === "mobile") return g.sessions.some(isMobileDevice);
        if (quickFilter === "admin") return g.role === "admin";
        if (quickFilter === "unprofiled") return g.sessions.some((s) => !s.deviceProfile);
        return true;
      });
      tbody.innerHTML = renderGroupedRowsHtml(visibleGroups);
      return;
    }

    const filtered = allSessions.filter((s) => {
      if (kw && !buildSessionSearchText(s).includes(kw)) return false;
      if (quickFilter === "multi") return multiKeySet.has(s.userId || s.username || s.id);
      if (quickFilter === "mobile") return isMobileDevice(s);
      if (quickFilter === "admin") return s.role === "admin";
      if (quickFilter === "unprofiled") return !s.deviceProfile;
      return true;
    });
    tbody.innerHTML = renderFlatSessionRowsHtml(filtered);
  };

  const reload = async (silent = false) => {
    try {
      const res = await apiRequest("/api/admin/sessions", { fresh: true, signal });
      if (signal?.aborted) return;
      allSessions = res.sessions || [];
      draw();
    } catch (err) {
      if (!signal?.aborted && !silent) showToast(err.message, "bad");
    }
  };

  host.querySelectorAll(".js-ses-mode").forEach((btn) => btn.addEventListener("click", () => {
    mode = btn.dataset.mode;
    storageSet("qs_sec_sessions_mode", mode);
    host.querySelectorAll(".js-ses-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === mode));
    draw();
  }, { signal }));

  statsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-sf]");
    if (!btn) return;
    quickFilter = btn.dataset.sf;
    draw();
  }, { signal });

  kwInput.addEventListener("input", () => {
    clearTimeout(kwTimer);
    kwTimer = setTimeout(draw, 120);
  }, { signal });
  kwInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && kwInput.value) { e.preventDefault(); clearTimeout(kwTimer); kwInput.value = ""; sesSuggest?.syncClear(); draw(); }
  }, { signal });
  autoChk.addEventListener("change", () => {
    stopPoll();
    if (autoChk.checked) {
      pollTimer = setInterval(() => { if (!document.hidden && !signal?.aborted) reload(true); }, 15000);
      showToast("已开启每 15 秒自动刷新", "ok");
    }
  }, { signal });
  host.querySelector("#ses-refresh").addEventListener("click", () => reload(false), { signal });
  const runKickAll = async () => {
    const otherCnt = allSessions.filter((s) => !s.isCurrent).length;
    if (!otherCnt) return showToast("当前仅有本机在线，无其他会话可下线");
    const vals = await openFormDialog({
      title: "全员应急下线",
      description: `将立即强制下线除你当前本机会话以外的全部 ${otherCnt} 个在线会话，其他用户均需重新登录。`,
      submitText: "确认全员下线",
      danger: true,
      fields: [
        {
          name: "rotateSecret",
          label: "同时轮换服务端签名密钥（令历史签发的全部旧令牌永久失效；若通过环境变量固定 AUTH_SECRET 则需改环境变量）",
          type: "checkbox",
          value: false
        }
      ]
    });
    if (!vals || signal?.aborted) return;
    try {
      const res = await apiRequest("/api/admin/security/kick-all", {
        method: "POST",
        body: JSON.stringify({ keepSelf: true, rotateSecret: Boolean(vals.rotateSecret) }),
        signal
      });
      if (!signal?.aborted) { showToast(res.msg || "已完成全员下线", "ok"); await reload(false); }
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  };
  bindActionMenus(host, {
    signal,
    onSelect: ({ menuId, value }) => {
      if (menuId !== "ses-more-acts") return;
      if (value === "batch-id") openBatchIdentifyModal(allSessions, { onSaved: () => reload(false) });
      else if (value === "kick-all") void runKickAll();
    }
  });

  tbody.addEventListener("click", async (e) => {
    const viewBtn = e.target.closest(".js-dp-view");
    if (viewBtn) {
      e.stopPropagation();
      const key = viewBtn.dataset.dpTipKey || viewBtn.dataset.lid || "";
      const target = allSessions.find((s) => s.id === key || s.deviceId === key);
      if (target) openProfileReportForRecord(target, { onChanged: () => reload(false), signal });
      return;
    }
    const profBtn = e.target.closest(".js-ses-profile");
    if (profBtn) {
      openUserHistoryModal(
        { id: profBtn.dataset.uid, username: profBtn.dataset.uname, nickname: profBtn.dataset.nick },
        { onChanged: () => reload(true) }
      );
      return;
    }
    const openBtn = e.target.closest(".js-ses-open-group");
    if (openBtn) {
      const group = visibleGroups.find((g) => g.key === openBtn.dataset.gkey);
      if (group) openSessionGroupModal({ group, keyword: kwInput.value, getAllSessions: () => allSessions, reloadParent: () => reload(false) });
      return;
    }
    const kickGroupBtn = e.target.closest(".js-ses-kick-group");
    if (kickGroupBtn) {
      const group = visibleGroups.find((g) => g.key === kickGroupBtn.dataset.gkey);
      if (group) await kickGroupSessions(group, () => reload(false));
      return;
    }
    const kickBtn = e.target.closest(".js-ses-kick");
    if (kickBtn) {
      try {
        await apiRequest(`/api/admin/sessions/${encodeURIComponent(kickBtn.dataset.sid)}`, { method: "DELETE", signal });
        if (!signal?.aborted) { showToast("已强制下线该设备", "ok"); await reload(false); }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
      return;
    }
    const banBtn = e.target.closest(".js-ses-ban");
    if (banBtn) quickBanIpDialog(banBtn.dataset.ip, () => reload(false));
  }, { signal });

  await reload(false);
};
