import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { buildOrgSelectOptions, mountCascadeOrgFilter } from "../../ui/org-picker.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderPaneHtml, renderTabsHtml } from "../../ui/surfaces.js";
import { mountLoginLogsPanel, renderNetPillHtml, renderRiskPillsHtml } from "./login-logs-panel.js";
import { mountOrgPanel } from "./org-panel.js";
import { mountSecurityCenterPanel } from "./security-center-panel.js";
import { mountSecurityInvitesPanel } from "./security-invites-panel.js";
import { mountSecuritySessionsPanel } from "./security-sessions-panel.js";
import { openUserHistoryModal } from "./user-history-modal.js";
import { openBatchCreateUsersModal, renderAccountsReceiptModal } from "./users-batch-modal.js";

const buildUsersShellHtml = (regPolicy, isSuperAdmin) => {
  const tabs = [
    { value: "accounts", label: "账号管理" },
    { value: "orgs", label: "组织架构" },
    ...(isSuperAdmin ? [{ value: "logs", label: "登录轨迹" }, { value: "sessions", label: "在线会话" }, { value: "security", label: "IP 与策略" }] : []),
    { value: "invites", label: "邀请码" }
  ];
  const headHtml = `
    <div class="row-gap" style="justify-content:space-between;width:100%;">
      <div class="row-gap">
        <h2 class="qs-pane-title">${iconSvg("settings", 15)}<span>${isSuperAdmin ? "组织、用户与门禁" : "组织与学员管理"}</span></h2>
        <div id="usr-stats" class="row-gap" style="gap:5px;"></div>
      </div>
      <div class="row-gap" style="gap:6px;">
        <button id="usr-batch-btn" type="button" class="qs-btn qs-btn--secondary qs-btn--sm">批量开号 / 花名册</button>
        <button id="usr-add-btn" type="button" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>新建账号</span></button>
      </div>
    </div>
    ${renderTabsHtml({ items: tabs, activeValue: "accounts", dataAttr: "tab", btnClass: "js-usr-tab", ariaLabel: "用户与安全模块切换" })}
  `;
  const bodyHtml = `
    <div id="usr-tab-accounts" style="display:flex;flex-direction:column;height:100%;min-height:0;">
      ${isSuperAdmin ? `
      <div class="qs-subpanel" style="flex:none;margin-bottom:10px;">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
          <div><strong>公网注册门禁</strong><span class="muted-text" style="font-size:0.75rem;margin-left:8px;">控制访客是否可自主注册学员账号</span></div>
          <div class="row-gap" style="flex-wrap:wrap;gap:6px;">
            <div class="exam-seg">
              ${[["open", "开放注册"], ["invite", "凭邀请码"], ["closed", "仅管理员开号"]].map(([v, lbl]) => `
                <label class="exam-seg-opt inline-field"><input type="radio" name="reg-mode-radio" value="${v}" ${regPolicy.mode === v ? "checked" : ""}><span>${lbl}</span></label>
              `).join("")}
            </div>
            <span id="reg-invite-wrap" class="row-gap" ${regPolicy.mode === "invite" ? "" : "hidden"}>
              <input id="reg-invite-code" value="${escapeHtml(regPolicy.inviteCode)}" placeholder="设置注册邀请码" style="width:136px;height:var(--qs-h-sm);padding:0 8px;">
              <button type="button" id="reg-copy-invite" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon" title="复制邀请码">${iconSvg("copy", 13)}</button>
              <button type="button" id="reg-gen-invite" class="qs-btn qs-btn--ghost qs-btn--sm">随机生成</button>
            </span>
            <button type="button" id="reg-save-btn" class="qs-btn qs-btn--primary qs-btn--sm">保存门禁</button>
          </div>
        </div>
      </div>` : ""}
      <div class="row-gap" style="flex:none;flex-wrap:wrap;margin-bottom:8px;">
        ${isSuperAdmin ? '<select id="usr-role-filter" style="height:var(--qs-h-sm);padding:0 8px;"><option value="">全部角色</option><option value="student">学员</option><option value="admin">超管</option></select>' : ""}
        <div id="usr-org-filter"></div>
        <input id="usr-kw" type="search" placeholder="搜索用户名、昵称或组织班级..." style="flex:1;min-width:180px;height:var(--qs-h-sm);padding:0 10px;">
        <select id="usr-page-size" title="每页显示条数" style="height:var(--qs-h-sm);padding:0 8px;"><option value="30" selected>30 条/页</option><option value="50">50 条/页</option><option value="100">100 条/页</option></select>
      </div>
      <div id="usr-batch-bar" class="row-gap" style="margin-bottom:8px;padding:7px 10px;border-radius:8px;background:var(--accent-soft);justify-content:space-between;flex-wrap:wrap;" hidden>
        <span id="usr-sel-count" style="font-size:0.8125rem;font-weight:700;">已选 0 个账号</span>
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="set_group">设班级</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="force_pwd">强制改密</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="reset_password">重置密码</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="disable">冻结</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="enable">解封</button>
          <button type="button" class="qs-btn qs-btn--danger qs-btn--sm js-ub-act" data-act="delete">批量删除</button>
          <button type="button" id="usr-sel-clear" class="qs-btn qs-btn--ghost qs-btn--sm">取消</button>
        </div>
      </div>
      <div class="admin-table-wrap view-scroll">
        <table class="data-table mobile-card-table">
          <thead><tr><th style="width:32px;"><input id="usr-check-all" type="checkbox" title="全选当前页"></th><th>用户名</th><th>昵称</th><th>所属组织 / 班级</th><th>角色与职责</th><th>最近登录（IP / 地区）</th><th>操作</th></tr></thead>
          <tbody id="usr-tbody"></tbody>
        </table>
      </div>
      <div id="usr-pager" class="row-gap" style="margin-top:8px;justify-content:flex-end;flex:none;"></div>
    </div>
    <div id="usr-tab-orgs" style="display:flex;flex-direction:column;height:100%;min-height:0;" hidden></div>
    <div id="usr-tab-logs" style="display:flex;flex-direction:column;height:100%;min-height:0;" hidden></div>
    <div id="usr-tab-sessions" style="display:flex;flex-direction:column;height:100%;min-height:0;" hidden></div>
    <div id="usr-tab-security" style="display:flex;flex-direction:column;height:100%;min-height:0;" hidden></div>
    <div id="usr-tab-invites" style="display:flex;flex-direction:column;height:100%;min-height:0;" hidden></div>
  `;
  return renderPaneHtml({ headClass: "qs-pane-head--stack", headHtml, bodyHtml });
};

const buildLastLoginHtml = (ll, isSuperAdmin = false) => {
  if (!isSuperAdmin) return '<span class="muted-text" style="font-size:0.75rem;">仅超管可见</span>';
  if (!ll) return '<button type="button" class="usr-login-trigger js-usr-hist"><span class="muted-text" style="font-size:0.75rem;">暂无登录记录（点击查详情）</span></button>';
  const timeText = formatShanghaiDateTime(ll.createdAt) || "-";
  const devText = [ll.deviceModel, ll.osDetail, ll.browserDetail].filter(Boolean).join(" · ") || ll.device || "";
  const riskHtml = (ll.riskFlags || []).length ? `<div style="margin-top:2px;">${renderRiskPillsHtml(ll.riskFlags)}</div>` : "";
  return `
    <button type="button" class="usr-login-trigger js-usr-hist" title="点击查看该账号完整登录轨迹与信任设备">
      <div style="font-size:0.75rem;line-height:1.45;">
        <code>${escapeHtml(ll.ip)}</code> ${renderNetPillHtml(ll.netType, ll.ipVersion)} <span>${escapeHtml(ll.location || "未知")}</span>
        <div class="muted-text">${escapeHtml(devText)}${ll.deviceId ? ` · ${escapeHtml(ll.deviceId)}` : ""} · ${escapeHtml(timeText)}</div>
        ${riskHtml}
      </div>
    </button>
  `;
};

const buildUsersRowsHtml = (pageUsers, me, selectedIds, isSuperAdmin) => {
  if (!pageUsers.length) return '<tr><td colspan="7" class="muted-text">没有匹配的账号</td></tr>';
  return pageUsers.map((u) => {
    const isMe = Boolean(me && (u.id === me.id || u.username === me.username));
    const checked = selectedIds.has(u.id) ? "checked" : "";
    const orgText = u.orgPath || u.groupName || "";
    const mgrPills = (u.managedOrgs || []).map((m) => `<span class="badge ok" title="${escapeHtml(m.pathLabel)}">管·${escapeHtml(m.name)}</span>`).join(" ");
    return `
      <tr data-uid="${escapeHtml(u.id)}">
        <td data-label="选择"><input type="checkbox" class="js-usr-chk" value="${escapeHtml(u.id)}" ${checked}></td>
        <td data-label="用户名"><code>${escapeHtml(u.username)}</code> ${isMe ? '<span class="badge">当前</span>' : ""} ${u.totpEnabled ? '<span class="badge ok">2FA</span>' : ""} ${u.mustChangePassword ? '<span class="badge warn">待改密</span>' : ""} ${u.lockedUntil ? '<span class="badge bad">已锁定</span>' : ""} ${u.disabled ? '<span class="badge bad">已冻结</span>' : ""}</td>
        <td data-label="昵称">${escapeHtml(u.nickname)}</td>
        <td data-label="所属组织 / 班级">${orgText ? `<span class="badge" title="${escapeHtml(orgText)}">${escapeHtml(orgText)}</span>` : '<span class="muted-text">-</span>'}</td>
        <td data-label="角色与职责">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <span class="badge ${u.role === "admin" ? "warn" : ""}">${u.role === "admin" ? "超管" : "学员"}</span>
            ${mgrPills}
          </div>
        </td>
        <td data-label="最近登录">${buildLastLoginHtml(u.lastLogin, isSuperAdmin)}</td>
        <td data-label="操作" class="mobile-card-actions">
          <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
            <button type="button" class="btn ghost tiny js-usr-nick">改信息</button>
            <button type="button" class="btn ghost tiny js-usr-pwd">重置密码</button>
            ${isSuperAdmin ? `
              <button type="button" class="btn ghost tiny js-usr-kick" ${isMe ? 'disabled title="不能踢出当前自己"' : ""}>下线</button>
              ${u.lockedUntil ? '<button type="button" class="btn ok tiny js-usr-unlock">解锁</button>' : ""}
              <button type="button" class="btn ghost tiny js-usr-role" data-next="${u.role === "admin" ? "student" : "admin"}" ${isMe ? 'disabled title="不能降级当前登录账号"' : ""}>${u.role === "admin" ? "设为学员" : "设为超管"}</button>
            ` : ""}
            <button type="button" class="btn ghost tiny js-usr-clr">清进度</button>
            <button type="button" class="btn ghost tiny js-usr-status" ${isMe ? 'disabled title="不能冻结当前登录账号"' : ""}>${u.disabled ? "解封" : "冻结"}</button>
            <button type="button" class="btn ghost-danger tiny js-usr-del" ${isMe ? 'disabled title="不能删除当前登录账号"' : ""}>删除</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
};

const showResetReceipt = (res) => {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  document.body.appendChild(backdrop);
  const close = () => backdrop.remove();
  backdrop._closeModal = close;
  renderAccountsReceiptModal(backdrop, res, close, "批量重置密码回执（请及时保存）");
};

const randomPwd6 = () => {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
};

export const renderUsersView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("users");
  const { isAdmin, isOrgManager, onRequireLogin } = ctx;
  const canAccess = Boolean(isAdmin || isOrgManager);
  if (!canAccess) {
    container.innerHTML = `
      <div class="panel empty-state">
        <div class="empty-state-icon">${iconSvg("lock", 22)}</div>
        <strong style="font-size:1rem;">需要管理员或分级管理员权限</strong>
        <p class="muted-text" style="margin:0;">组织与用户管理仅对管理员或院系/专业/年级/班级管理员开放。</p>
        <button id="u-go-admin" class="btn primary tiny">管理员账号登录</button>
      </div>
    `;
    container.querySelector("#u-go-admin")?.addEventListener("click", onRequireLogin, { signal });
    return;
  }

  let users = [];
  let orgUnits = [];
  let regPolicy = { mode: "open", inviteCode: "" };
  let totalMatched = 0;
  let totalPages = 1;
  let serverStats = { total: 0, adminCount: 0, studentCount: 0, disabledCount: 0 };
  const state = { keyword: "", role: "", orgId: "", page: 1, pageSize: 30 };
  const selectedIds = new Set();

  const buildUsersUrl = () => {
    const p = new URLSearchParams({ paged: "1", page: String(state.page), pageSize: String(state.pageSize) });
    if (state.role) p.set("role", state.role);
    if (state.orgId) p.set("orgId", state.orgId);
    if (state.keyword.trim()) p.set("kw", state.keyword.trim());
    return `/api/admin/users?${p.toString()}`;
  };

  const loadUsers = async ({ withMeta = true } = {}) => {
    const [uRes, oRes, pRes] = await Promise.all([
      apiRequest(buildUsersUrl(), { fresh: true }),
      withMeta ? apiRequest("/api/admin/orgs", { fresh: true }).catch(() => ({ units: [] })) : Promise.resolve(null),
      withMeta && isAdmin ? apiRequest("/api/admin/registration").catch(() => ({ mode: "open", inviteCode: "" })) : Promise.resolve(null)
    ]);
    users = uRes.users || [];
    totalMatched = Number(uRes.total ?? users.length);
    state.page = Number(uRes.page || state.page || 1);
    totalPages = Math.max(1, Number(uRes.totalPages || 1));
    serverStats = uRes.stats || {
      total: totalMatched,
      adminCount: users.filter((u) => u.role === "admin").length,
      studentCount: users.filter((u) => u.role !== "admin").length,
      disabledCount: users.filter((u) => u.disabled).length
    };
    if (oRes) orgUnits = oRes.units || [];
    if (pRes) regPolicy = { mode: pRes.mode || "open", inviteCode: pRes.inviteCode || "" };
  };

  try { await loadUsers(); }
  catch (err) { if (!signal.aborted) container.innerHTML = `<div class="panel"><p class="muted-text">${escapeHtml(err.message)}</p></div>`; return; }
  if (signal.aborted) return;

  container.innerHTML = buildUsersShellHtml(regPolicy, isAdmin);
  const statsEl = container.querySelector("#usr-stats");
  const tbodyEl = container.querySelector("#usr-tbody");
  const orgFilterEl = container.querySelector("#usr-org-filter");
  const batchBarEl = container.querySelector("#usr-batch-bar");
  const selCountEl = container.querySelector("#usr-sel-count");
  const checkAllEl = container.querySelector("#usr-check-all");
  const pagerEl = container.querySelector("#usr-pager");
  const regInviteWrap = container.querySelector("#reg-invite-wrap");
  const regInviteInput = container.querySelector("#reg-invite-code");
  const getSelectedRegMode = () => container.querySelector('input[name="reg-mode-radio"]:checked')?.value || "open";

  let currentPageIds = [];
  let orgFilterCtrl = null;
  let kwTimer = null;
  onCleanup(() => clearTimeout(kwTimer));
  const reloadList = async () => {
    try { await loadUsers({ withMeta: false }); if (!signal.aborted) renderListPart(); }
    catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };
  const syncOrgFilterMount = () => {
    orgFilterCtrl = mountCascadeOrgFilter(orgFilterEl, orgUnits, {
      value: state.orgId,
      includeUnassigned: isAdmin,
      onChange: (nextOrgId) => { state.orgId = nextOrgId; state.page = 1; reloadList(); }
    });
  };
  syncOrgFilterMount();

  const syncBatchBar = () => {
    batchBarEl.hidden = selectedIds.size === 0;
    selCountEl.textContent = `已选 ${selectedIds.size} 个账号`;
    checkAllEl.checked = currentPageIds.length > 0 && currentPageIds.every((id) => selectedIds.has(id));
  };

  const renderListPart = () => {
    currentPageIds = users.map((u) => u.id);
    statsEl.innerHTML = `
      <span class="badge">管辖账号 ${serverStats.total ?? 0}</span>
      ${isAdmin ? `<span class="badge warn">超管 ${serverStats.adminCount ?? 0}</span>` : ""}
      <span class="badge ok">学员 ${serverStats.studentCount ?? 0}</span>
      ${serverStats.disabledCount ? `<span class="badge bad">已冻结 ${serverStats.disabledCount}</span>` : ""}
    `;
    tbodyEl.innerHTML = buildUsersRowsHtml(users, getCloudUser(), selectedIds, isAdmin);
    syncBatchBar();
    pagerEl.innerHTML = totalMatched > state.pageSize ? `
      <span class="muted-text" style="font-size:0.75rem;">匹配 ${totalMatched} 人 · 第 ${state.page}/${totalPages} 页</span>
      <button type="button" class="btn ghost tiny" id="usr-pg-prev" ${state.page <= 1 ? "disabled" : ""}>上一页</button>
      <button type="button" class="btn ghost tiny" id="usr-pg-next" ${state.page >= totalPages ? "disabled" : ""}>下一页</button>
    ` : `<span class="muted-text" style="font-size:0.75rem;">共 ${totalMatched} 人</span>`;
  };

  pagerEl.addEventListener("click", (e) => {
    if (e.target.closest("#usr-pg-prev") && state.page > 1) { state.page -= 1; reloadList(); }
    if (e.target.closest("#usr-pg-next") && state.page < totalPages) { state.page += 1; reloadList(); }
  });
  container.querySelector("#usr-role-filter")?.addEventListener("change", (e) => { state.role = e.target.value; state.page = 1; reloadList(); });
  container.querySelector("#usr-page-size").addEventListener("change", (e) => { state.pageSize = Number(e.target.value || 30); state.page = 1; reloadList(); });
  container.querySelector("#usr-kw").addEventListener("input", (e) => {
    state.keyword = e.target.value;
    state.page = 1;
    clearTimeout(kwTimer);
    kwTimer = setTimeout(reloadList, 220);
  });

  checkAllEl.addEventListener("change", () => {
    for (const id of currentPageIds) { if (checkAllEl.checked) selectedIds.add(id); else selectedIds.delete(id); }
    renderListPart();
  });
  container.querySelector("#usr-sel-clear").addEventListener("click", () => { selectedIds.clear(); renderListPart(); });
  tbodyEl.addEventListener("change", (e) => {
    const chk = e.target.closest(".js-usr-chk");
    if (!chk) return;
    if (chk.checked) selectedIds.add(chk.value); else selectedIds.delete(chk.value);
    syncBatchBar();
  });

  const orgFieldOptions = () => buildOrgSelectOptions(orgUnits, { emptyLabel: isAdmin ? "不指定组织/班级" : "", onlyManageable: !isAdmin });

  batchBarEl.addEventListener("click", async (e) => {
    const btn = e.target.closest(".js-ub-act");
    if (!btn || !selectedIds.size) return;
    const action = btn.dataset.act;
    const ids = [...selectedIds];
    const body = { ids, action };
    if (action === "set_group") {
      const opts = orgFieldOptions();
      if (!opts.length) return showToast("请先在「组织架构」中创建管辖班级或节点", "bad");
      const form = await openFormDialog({
        title: `批量分配组织/班级（${ids.length} 人）`,
        fields: [{ name: "orgId", label: "选择目标组织 / 班级", type: "select", value: opts[0]?.value || "", options: opts }],
        submitText: "保存归属"
      });
      if (!form) return;
      body.orgId = form.orgId || "";
    } else if (action === "delete" || action === "disable" || action === "reset_password") {
      const labels = { delete: "批量删除账号", disable: "批量冻结账号", reset_password: "批量随机重置密码" };
      const ok = await openConfirmDialog({ title: labels[action], message: `确定对已勾选的 ${ids.length} 个账号执行「${labels[action]}」吗？（会自动跳过当前登录账号与最后一个管理员）`, confirmText: "确认执行", danger: action !== "reset_password" });
      if (!ok) return;
      if (action === "reset_password") { body.passwordMode = "random"; body.mustChangePassword = true; }
    }
    try {
      const res = await apiRequest("/api/admin/users/batch-action", { method: "POST", body: JSON.stringify(body) });
      showToast(`批量操作完成：已影响 ${res.affected || 0} 个账号`, "ok");
      selectedIds.clear();
      await loadUsers();
      syncOrgFilterMount();
      renderListPart();
      if (res.accounts?.length) showResetReceipt(res);
    } catch (err) { showToast(err.message, "bad"); }
  });

  const tabPanes = {
    accounts: container.querySelector("#usr-tab-accounts"),
    orgs: container.querySelector("#usr-tab-orgs"),
    logs: container.querySelector("#usr-tab-logs"),
    sessions: container.querySelector("#usr-tab-sessions"),
    security: container.querySelector("#usr-tab-security"),
    invites: container.querySelector("#usr-tab-invites")
  };
  const tabMount = {
    orgs: (el) => mountOrgPanel(el, { onOrgChanged: async () => { await loadUsers(); syncOrgFilterMount(); renderListPart(); } }),
    logs: (el) => mountLoginLogsPanel(el, { signal }),
    sessions: mountSecuritySessionsPanel,
    security: mountSecurityCenterPanel,
    invites: mountSecurityInvitesPanel
  };
  container.querySelectorAll(".js-usr-tab").forEach((btn) => btn.addEventListener("click", () => {
    const next = btn.dataset.tab;
    container.querySelectorAll(".js-usr-tab").forEach((b) => { const on = b === btn; b.classList.toggle("is-active", on); b.classList.toggle("active", on); b.setAttribute("aria-selected", on ? "true" : "false"); });
    Object.entries(tabPanes).forEach(([k, el]) => { if (el) el.hidden = k !== next; });
    if (tabMount[next]) tabMount[next](tabPanes[next]);
  }));
  container.querySelectorAll('input[name="reg-mode-radio"]').forEach((r) => r.addEventListener("change", () => { if (regInviteWrap) regInviteWrap.hidden = getSelectedRegMode() !== "invite"; }));
  container.querySelector("#reg-copy-invite")?.addEventListener("click", () => {
    const code = regInviteInput.value.trim();
    if (!code) return showToast("请先输入或生成邀请码", "bad");
    navigator.clipboard?.writeText(code).then(() => showToast("已复制邀请码", "ok")).catch(() => {});
  });
  container.querySelector("#reg-gen-invite")?.addEventListener("click", () => { regInviteInput.value = Math.random().toString(36).slice(2, 10).toUpperCase(); });
  container.querySelector("#reg-save-btn")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/admin/registration", { method: "PUT", body: JSON.stringify({ mode: getSelectedRegMode(), inviteCode: regInviteInput.value.trim() }) });
      regPolicy = { mode: res.mode, inviteCode: res.inviteCode || "" };
      showToast("注册门禁设置已保存", "ok");
    } catch (err) { showToast(err.message, "bad"); }
  });

  container.querySelector("#usr-batch-btn").addEventListener("click", () => openBatchCreateUsersModal({
    isSuperAdmin: isAdmin,
    orgUnits,
    onCreated: async () => { await loadUsers(); syncOrgFilterMount(); renderListPart(); }
  }));
  container.querySelector("#usr-add-btn").addEventListener("click", async () => {
    const opts = orgFieldOptions();
    if (!isAdmin && !opts.length) return showToast("请先在「组织架构」中拥有或创建管辖班级后再建号", "bad");
    const fields = [
      { name: "username", label: "用户名", required: true, placeholder: "2-24位中英文、数字或下划线" },
      { name: "nickname", label: "昵称（可选）", placeholder: "排行榜展示昵称" },
      { name: "orgId", label: "所属组织 / 班级", type: "select", value: opts[0]?.value || "", options: opts },
      { name: "password", label: "初始密码（至少 4 位）", type: "password", required: true },
      ...(isAdmin ? [{ name: "role", label: "账号角色", type: "select", value: "student", options: [{ value: "student", label: "学员" }, { value: "admin", label: "超管" }] }] : []),
      { name: "mustChangePassword", label: "首次登录要求修改初始密码", type: "checkbox", value: true }
    ];
    const form = await openFormDialog({ title: "新建用户账号", fields, submitText: "创建账号" });
    if (!form) return;
    try { await apiRequest("/api/admin/users", { method: "POST", body: JSON.stringify(form) }); showToast("账号已创建", "ok"); await loadUsers(); syncOrgFilterMount(); renderListPart(); }
    catch (err) { showToast(err.message, "bad"); }
  });

  tbodyEl.addEventListener("click", async (e) => {
    const uid = e.target.closest("tr")?.dataset.uid;
    if (!uid) return;
    const targetUser = users.find((x) => x.id === uid);
    if (e.target.closest(".js-usr-hist") && targetUser && isAdmin) {
      openUserHistoryModal(targetUser, { onChanged: async () => { await loadUsers(); renderListPart(); } });
      return;
    }
    if (e.target.closest(".js-usr-kick") && targetUser && isAdmin) {
      const ok = await openConfirmDialog({ title: "强制下线", message: `确定强制踢出「${targetUser.username}」的全部在线设备吗？`, confirmText: "确认下线", danger: true });
      if (!ok) return;
      try { const res = await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/kick`, { method: "POST" }); showToast(res.msg || "已强制下线", "ok"); }
      catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest(".js-usr-unlock") && targetUser && isAdmin) {
      try { const res = await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/unlock`, { method: "POST" }); showToast(res.msg || "已解除锁定", "ok"); await loadUsers(); renderListPart(); }
      catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest(".js-usr-nick")) {
      const opts = orgFieldOptions();
      const form = await openFormDialog({
        title: "修改账号信息",
        fields: [
          { name: "username", label: "登录用户名（2-24 位）", value: targetUser?.username || "", required: true },
          { name: "nickname", label: "显示昵称", value: targetUser?.nickname || "", required: true },
          { name: "orgId", label: "所属组织 / 班级", type: "select", value: targetUser?.orgId || "", options: opts }
        ],
        submitText: "保存修改"
      });
      if (!form || !form.nickname.trim() || !form.username.trim()) return;
      try {
        await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/profile`, {
          method: "PUT",
          body: JSON.stringify({ username: form.username.trim(), nickname: form.nickname.trim(), orgId: form.orgId || "" })
        });
        showToast("账号信息已更新", "ok");
        await loadUsers(); renderListPart(); await ctx.onAuthChanged?.();
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest(".js-usr-clr")) {
      const ok = await openConfirmDialog({ title: "清空刷题进度", message: "确定清空该账号在所有题库的练习记录、笔记与学习统计吗？", confirmText: "确认清空", danger: true });
      if (!ok) return;
      try { await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/progress`, { method: "DELETE" }); showToast("已清空该账号刷题进度", "ok"); }
      catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest(".js-usr-pwd")) {
      const gen = randomPwd6();
      const form = await openFormDialog({
        title: `重置密码 · ${targetUser?.username || ""}`,
        fields: [
          { name: "newPassword", label: "新密码（已预填 6 位随机密码，可自行修改）", value: gen, required: true },
          { name: "mustChangePassword", label: "要求下次登录时强制改密", type: "checkbox", value: true }
        ],
        submitText: "保存新密码"
      });
      if (!form) return;
      try {
        await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/password`, {
          method: "POST",
          body: JSON.stringify({ newPassword: form.newPassword, mustChangePassword: Boolean(form.mustChangePassword) })
        });
        navigator.clipboard?.writeText(`${targetUser?.username || ""}\t${form.newPassword}`).catch(() => {});
        showToast(`密码已重置为 ${form.newPassword}（已尝试复制）`, "ok");
        await loadUsers(); renderListPart();
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    const roleBtn = e.target.closest(".js-usr-role");
    if (roleBtn) {
      try { await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/role`, { method: "PUT", body: JSON.stringify({ role: roleBtn.dataset.next }) }); showToast("角色已更新", "ok"); await loadUsers(); renderListPart(); }
      catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest(".js-usr-status")) {
      const nextDisabled = !targetUser?.disabled;
      if (nextDisabled) {
        const ok = await openConfirmDialog({ title: "冻结账号", message: `确定冻结账号「${targetUser?.username || uid}」吗？冻结后该账号所有已登录会话将立即失效并禁止登录。`, confirmText: "确认冻结", danger: true });
        if (!ok) return;
      }
      try { await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/status`, { method: "PUT", body: JSON.stringify({ disabled: nextDisabled }) }); showToast(nextDisabled ? "账号已冻结并踢下线" : "账号已解封", "ok"); await loadUsers(); renderListPart(); }
      catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest(".js-usr-del")) {
      const ok = await openConfirmDialog({ title: "删除账号", message: "确定删除该账号及其全部练习进度吗？", confirmText: "确认删除", danger: true });
      if (!ok) return;
      try { await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}`, { method: "DELETE" }); showToast("账号已删除", "ok"); await loadUsers(); renderListPart(); }
      catch (err) { showToast(err.message, "bad"); }
    }
  });

  renderListPart();
};
