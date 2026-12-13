import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { openFormDialog } from "../../ui/dialog.js";
import { formatDetailedDeviceHtml, quickBanIpDialog, renderNetPillHtml } from "./login-logs-panel.js";
import {
  buildSessionSearchText,
  groupSessionsByUser,
  kickGroupSessions,
  openSessionGroupModal,
  summarizeDeviceName
} from "./session-group-modal.js";
import { openUserHistoryModal } from "./user-history-modal.js";

const formatRelativeSeen = (iso) => {
  const ts = Date.parse(String(iso || ""));
  if (!Number.isFinite(ts)) return { label: "未知", tone: "is-idle" };
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 90) return { label: "刚刚活跃", tone: "is-live" };
  if (diffSec < 600) return { label: `${Math.floor(diffSec / 60)} 分钟前`, tone: "is-live" };
  if (diffSec < 3600) return { label: `${Math.floor(diffSec / 60)} 分钟前`, tone: "is-warm" };
  if (diffSec < 86400) return { label: `${Math.floor(diffSec / 3600)} 小时前`, tone: "is-idle" };
  return { label: `${Math.floor(diffSec / 86400)} 天前`, tone: "is-idle" };
};

const SCENE_NAMES = {
  practice: "刷题",
  recite: "背题",
  exam: "考试",
  search: "搜题",
  manage: "管理",
  browse: "浏览"
};

const formatDurationShort = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (s < 60) return `${s}秒`;
  if (s < 3600) return `${Math.floor(s / 60)}分`;
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m ? `${h}时${m}分` : `${h}小时`;
  }
  return `${Math.floor(s / 86400)}天`;
};

const formatDurationExact = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (s < 86400) return formatDurationShort(s);
  const d = Math.floor(s / 86400);
  const totalH = Math.floor(s / 3600);
  const remH = Math.floor((s % 86400) / 3600);
  const remM = Math.floor((s % 3600) / 60);
  return `${d}天 ${remH}小时${remM ? `${remM}分` : ""}（共 ${totalH}小时${remM ? `${remM}分` : ""}）`;
};

const renderSeenCellHtml = (session, latestSeenOverride = "") => {
  const createdAt = session?.createdAt || "";
  const lastSeenAt = latestSeenOverride || session?.lastSeenAt || createdAt;
  const rel = formatRelativeSeen(lastSeenAt || createdAt);
  const fullSeen = formatShanghaiDateTime(lastSeenAt) || "-";
  const fullLogin = formatShanghaiDateTime(createdAt) || "-";
  const aliveSec = Number.isFinite(Number(session?.aliveSeconds))
    ? Number(session.aliveSeconds)
    : Math.max(0, Math.floor((Date.now() - Date.parse(createdAt || "")) / 1000) || 0);
  const activeSec = Math.max(0, Number(session?.activeSeconds || 0));
  const ratio = aliveSec > 0 ? Math.min(100, Math.round((activeSec / aliveSec) * 100)) : 0;
  const sceneLabel = session?.lastActivityLabel || SCENE_NAMES[session?.lastActivity] || "";
  const stats = session?.activityStats && typeof session.activityStats === "object" ? session.activityStats : {};
  const breakdown = Object.entries(stats)
    .filter(([, v]) => Number(v) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 3)
    .map(([k, v]) => `${SCENE_NAMES[k] || k} ${formatDurationShort(v)}`)
    .join(" · ");
  const hoverTip = `登录：${fullLogin}\n最近活跃：${fullSeen}\n会话存活：${formatDurationExact(aliveSec)}\n累计活跃：${formatDurationExact(activeSec)} (${ratio}%)${breakdown ? `\n场景分布：${breakdown}` : ""}`;
  return `
    <div class="ses-seen-live" title="${escapeHtml(hoverTip)}">
      <span class="ses-dot ${rel.tone}" aria-hidden="true"></span>
      <strong>${escapeHtml(rel.label)}</strong>
      ${sceneLabel ? `<span class="qs-tag" style="font-size:0.68rem;padding:1px 6px;">${escapeHtml(sceneLabel)}</span>` : ""}
    </div>
    <div class="dev-meta-line" title="${escapeHtml(hoverTip)}">存活 ${escapeHtml(formatDurationShort(aliveSec))}${activeSec > 0 ? ` · 活跃 ${escapeHtml(formatDurationShort(activeSec))} (${ratio}%)` : ""}</div>
    ${breakdown ? `<div class="dev-meta-line" style="color:var(--ink-2);">${escapeHtml(breakdown)}</div>` : `<div class="dev-meta-line" title="登录时间：${escapeHtml(fullLogin)}">登录：${escapeHtml(fullLogin)}</div>`}
  `;
};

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
      <td data-label="活跃状态" style="white-space:nowrap;">${renderSeenCellHtml(s)}</td>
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
        <td data-label="活跃状态" style="white-space:nowrap;">${renderSeenCellHtml(p, g.latestSeenAt)}</td>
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
        <div class="qs-seg">
          <button type="button" class="qs-seg-btn ${mode === "grouped" ? "is-active" : ""} js-ses-mode" data-mode="grouped">按账号聚合</button>
          <button type="button" class="qs-seg-btn ${mode === "flat" ? "is-active" : ""} js-ses-mode" data-mode="flat">全部会话平铺</button>
        </div>
        <div id="ses-stats" class="row-gap" style="flex-wrap:wrap;gap:5px;"></div>
      </div>
      <div class="row-gap" style="flex-wrap:wrap;gap:6px;">
        <input id="ses-kw" type="search" placeholder="筛选账号 / IP / 机型 / 设备ID…" style="min-width:188px;height:32px;padding:0 10px;font-size:0.8125rem;">
        <label class="sec-check-chip" title="每 15 秒自动静默刷新在线会话"><input id="ses-auto" type="checkbox"><span>自动刷新</span></label>
        <button type="button" id="ses-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
        <button type="button" id="ses-kick-all" class="qs-btn qs-btn--danger-ghost qs-btn--sm">全员应急下线</button>
      </div>
    </div>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th>账号与角色</th><th>设备 / 机型 / 系统</th><th>IP 与归属地</th><th>活跃状态</th><th>操作</th></tr></thead>
        <tbody id="ses-tbody"><tr><td colspan="5" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  let quickFilter = "all"; // all | multi | mobile | admin
  let allSessions = [];
  let visibleGroups = [];
  let pollTimer = null;

  const kwInput = host.querySelector("#ses-kw");
  const autoChk = host.querySelector("#ses-auto");
  const statsEl = host.querySelector("#ses-stats");
  const kickAllBtn = host.querySelector("#ses-kick-all");
  const tbody = host.querySelector("#ses-tbody");

  const stopPoll = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
  signal?.addEventListener("abort", stopPoll, { once: true });

  const draw = () => {
    const kw = kwInput.value.trim().toLowerCase();
    const allGroups = groupSessionsByUser(allSessions, "");
    const multiUsers = allGroups.filter((g) => g.sessions.length > 1).length;
    const uniqIps = new Set(allSessions.map((s) => s.ip).filter(Boolean)).size;
    const mobileCnt = allSessions.filter(isMobileDevice).length;
    const adminCnt = allGroups.filter((g) => g.role === "admin").length;
    const otherCnt = allSessions.filter((s) => !s.isCurrent).length;
    const multiKeySet = new Set(allGroups.filter((g) => g.sessions.length > 1).map((g) => g.key));
    if (kickAllBtn) {
      kickAllBtn.disabled = otherCnt === 0;
      kickAllBtn.textContent = otherCnt > 0 ? `全员应急下线 (${otherCnt})` : "全员应急下线";
      kickAllBtn.title = otherCnt > 0 ? `强制下线除本机外的其余 ${otherCnt} 个在线会话` : "当前仅有本机在线，无其他会话可下线";
    }

    statsEl.innerHTML = `
      <button type="button" class="ll-stat-btn is-ok ${quickFilter === "all" ? "is-active" : ""}" data-sf="all">在线 ${allSessions.length}（${allGroups.length} 人）</button>
      <button type="button" class="ll-stat-btn ${multiUsers ? "is-warn" : ""} ${quickFilter === "multi" ? "is-active" : ""}" data-sf="multi">多端账号 ${multiUsers}</button>
      <button type="button" class="ll-stat-btn ${quickFilter === "mobile" ? "is-active" : ""}" data-sf="mobile">移动端 ${mobileCnt}</button>
      <button type="button" class="ll-stat-btn ${quickFilter === "admin" ? "is-active" : ""}" data-sf="admin">管理员 ${adminCnt}</button>
      <span class="qs-tag">独立 IP ${uniqIps}</span>
    `;

    if (mode === "grouped") {
      visibleGroups = groupSessionsByUser(allSessions, kw).filter((g) => {
        if (quickFilter === "multi") return g.sessions.length > 1;
        if (quickFilter === "mobile") return g.sessions.some(isMobileDevice);
        if (quickFilter === "admin") return g.role === "admin";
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

  kwInput.addEventListener("input", draw, { signal });
  kwInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && kwInput.value) { e.preventDefault(); kwInput.value = ""; draw(); }
  }, { signal });
  autoChk.addEventListener("change", () => {
    stopPoll();
    if (autoChk.checked) {
      pollTimer = setInterval(() => { if (!document.hidden && !signal?.aborted) reload(true); }, 15000);
      showToast("已开启每 15 秒自动刷新", "ok");
    }
  }, { signal });
  host.querySelector("#ses-refresh").addEventListener("click", () => reload(false), { signal });
  host.querySelector("#ses-kick-all").addEventListener("click", async () => {
    const vals = await openFormDialog({
      title: "全员应急下线",
      description: "将立即强制下线除你当前本机会话以外的所有在线用户，其他用户均需重新登录。",
      confirmText: "确认全员下线",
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
  }, { signal });

  tbody.addEventListener("click", async (e) => {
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
