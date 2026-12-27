import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { buildHashForRoute } from "../../core/router-helper.js";
import { mountViewScope } from "../../core/view-host.js";
import { createModalBackdrop, openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { bindActionMenus } from "../../ui/menu.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { buildOrgSelectOptions, mountCascadeOrgFilter } from "../../ui/org-picker.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { attachSearchSuggest } from "../../ui/search-suggest.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { mountOrgPanel } from "./org-panel.js";
import { mountSecurityInvitesPanel } from "./security-invites-panel.js";
import { openDeactivationsModal } from "./deactivations-modal.js";
import { bindRecoveryBtn, runAdminReset2fa } from "./recovery-requests-modal.js";
import { openUserHistoryModal } from "./user-history-modal.js";
import { openBatchCreateUsersModal, renderAccountsReceiptModal } from "./users-batch-modal.js";
import { buildRegGateChipHtml, buildUsersRowsHtml, buildUsersShellHtml, buildUsersSubbarActionsHtml, openBatchSubjectsModal, runResetAllAvatars } from "./users-helpers.js";

const showResetReceipt = (res) => { const { backdrop, close } = createModalBackdrop(); renderAccountsReceiptModal(backdrop, res, close, "批量重置密码回执（请及时保存）"); };
const randomPwd8 = () => Array.from({ length: 8 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"[Math.floor(Math.random() * 57)]).join("");

export const renderUsersView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("users");
  const { isAdmin, isOrgManager, onRequireLogin, adminSubbarActions, routeParams } = ctx;
  const canAccess = Boolean(isAdmin || isOrgManager);
  if (!canAccess) {
    container.innerHTML = renderPaneHtml({
      bodyHtml: renderEmptyStateHtml({
        icon: "lock",
        title: "需要管理员或分级管理员权限",
        desc: "组织与学员管理仅对管理员或院系/专业/年级/班级管理员开放。",
        actionHtml: '<button id="u-go-admin" class="qs-btn qs-btn--primary qs-btn--sm">管理员账号登录</button>'
      })
    });
    container.querySelector("#u-go-admin")?.addEventListener("click", onRequireLogin, { signal });
    return;
  }

  let users = [];
  let orgUnits = [];
  let regPolicy = { mode: "open", inviteCode: "" };
  let totalMatched = 0;
  let totalPages = 1;
  let serverStats = { total: 0, adminCount: 0, studentCount: 0, disabledCount: 0 };
  const state = { keyword: "", role: "", auth: "", orgId: "", page: 1, pageSize: 30 };
  const selectedIds = new Set();

  const LEGACY_SEC_TABS = { logs: "logs", sessions: "sessions", security: "policy" };
  if (isAdmin && routeParams?.tab && LEGACY_SEC_TABS[routeParams.tab]) {
    ctx.onNavigate?.("security", { tab: LEGACY_SEC_TABS[routeParams.tab] });
    return;
  }

  const validTabs = ["accounts", "orgs", "invites"];
  let activeTab = validTabs.includes(routeParams?.tab) ? routeParams.tab : "accounts";

  const buildUsersUrl = () => {
    const p = new URLSearchParams({ paged: "1", page: String(state.page), pageSize: String(state.pageSize) });
    if (state.role) p.set("role", state.role);
    if (state.auth) p.set("auth", state.auth);
    if (state.orgId) p.set("orgId", state.orgId);
    if (state.keyword.trim()) p.set("kw", state.keyword.trim());
    return `/api/admin/users?${p.toString()}`;
  };

  const loadUsers = async ({ withMeta = true } = {}) => {
    const [uRes, oRes, pRes] = await Promise.all([
      apiRequest(buildUsersUrl(), { fresh: true, signal }),
      withMeta ? apiRequest("/api/admin/orgs", { fresh: true, signal }).catch(() => ({ units: [] })) : Promise.resolve(null),
      withMeta && isAdmin ? apiRequest("/api/admin/registration", { signal }).catch(() => ({ mode: "open", inviteCode: "" })) : Promise.resolve(null)
    ]);
    if (signal.aborted) return;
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

  const loadMetaOnly = async () => {
    const [oRes, pRes] = await Promise.all([
      apiRequest("/api/admin/orgs", { signal }).catch(() => ({ units: [] })),
      isAdmin ? apiRequest("/api/admin/registration", { signal }).catch(() => ({ mode: "open", inviteCode: "" })) : Promise.resolve(null)
    ]);
    if (signal.aborted) return;
    if (oRes) orgUnits = oRes.units || [];
    if (pRes) regPolicy = { mode: pRes.mode || "open", inviteCode: pRes.inviteCode || "" };
  };

  let accountsLoaded = activeTab === "accounts";
  try {
    if (accountsLoaded) await loadUsers();
    else await loadMetaOnly();
  } catch (err) {
    if (!signal.aborted) container.innerHTML = renderPaneHtml({ bodyHtml: `<p class="muted-text">${escapeHtml(err.message)}</p>` });
    return;
  }
  if (signal.aborted) return;

  const hasSubbarSlot = Boolean(adminSubbarActions);
  const stage = document.createElement("div");
  stage.innerHTML = buildUsersShellHtml(regPolicy, isAdmin, activeTab, hasSubbarSlot);
  if (hasSubbarSlot) {
    adminSubbarActions.innerHTML = buildUsersSubbarActionsHtml(isAdmin);
    onCleanup(() => { adminSubbarActions.innerHTML = ""; adminSubbarActions.hidden = false; });
  }
  const actionHost = hasSubbarSlot ? adminSubbarActions : stage;
  const statsEl = stage.querySelector("#usr-stats"); const orgStatsEl = stage.querySelector("#usr-org-stats"); const tabToolbarEl = stage.querySelector("#usr-tab-toolbar");
  const inlineActEl = stage.querySelector("#usr-inline-actions");
  const syncTabChrome = (tab) => {
    const isAcct = tab === "accounts";
    if (statsEl) statsEl.hidden = !isAcct;
    if (orgStatsEl) { orgStatsEl.hidden = tab !== "orgs"; if (tab !== "orgs") orgStatsEl.innerHTML = ""; }
    if (tabToolbarEl) { tabToolbarEl.hidden = tab !== "orgs"; if (tab !== "orgs") tabToolbarEl.innerHTML = ""; }
    if (hasSubbarSlot) adminSubbarActions.hidden = !isAcct;
    if (inlineActEl) inlineActEl.hidden = !isAcct;
  };
  const tbodyEl = stage.querySelector("#usr-tbody");
  const orgFilterEl = stage.querySelector("#usr-org-filter");
  const batchBarEl = stage.querySelector("#usr-batch-bar");
  const selCountEl = stage.querySelector("#usr-sel-count");
  const checkAllEl = stage.querySelector("#usr-check-all");
  const pagerEl = stage.querySelector("#usr-pager");
  const footEl = stage.querySelector("#usr-foot");
  const kwInput = stage.querySelector("#usr-kw");
  const regChipWrap = stage.querySelector("#usr-reg-chip-wrap");

  let currentPageIds = [];
  let kwTimer = null;
  onCleanup(() => clearTimeout(kwTimer));

  const reloadList = async () => {
    try { await loadUsers({ withMeta: false }); if (!signal.aborted) renderListPart(); }
    catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };

  const syncOrgFilterMount = () => {
    mountCascadeOrgFilter(orgFilterEl, orgUnits, {
      value: state.orgId,
      includeUnassigned: isAdmin,
      onChange: (nextOrgId) => { state.orgId = nextOrgId; state.page = 1; reloadList(); }
    });
  };
  syncOrgFilterMount();

  const syncBatchBar = (syncRows = false) => {
    if (syncRows) {
      tbodyEl.querySelectorAll(".js-usr-chk").forEach((chk) => { chk.checked = selectedIds.has(chk.value); });
    }
    const selOnPage = currentPageIds.filter((id) => selectedIds.has(id)).length;
    checkAllEl.checked = currentPageIds.length > 0 && selOnPage === currentPageIds.length;
    checkAllEl.indeterminate = selOnPage > 0 && selOnPage < currentPageIds.length;
    const showBatch = selectedIds.size > 0;
    if (showBatch) showAnimated(batchBarEl);
    else animateOutAndHide(batchBarEl, { timeoutMs: 120 });
    footEl?.classList.toggle("has-batch", showBatch);
    selCountEl.innerHTML = `已选 <strong>${selectedIds.size}</strong> 人`;
  };

  const renderListPart = () => {
    currentPageIds = users.map((u) => u.id);
    statsEl.innerHTML = `
      <span class="qs-tag">管辖 ${serverStats.total ?? 0}</span>
      ${isAdmin ? `<span class="qs-tag qs-tag--warn">超管 ${serverStats.adminCount ?? 0}</span>` : ""}
      <span class="qs-tag qs-tag--ok">学员 ${serverStats.studentCount ?? 0}</span>
      ${serverStats.disabledCount ? `<span class="qs-tag qs-tag--bad">已冻结 ${serverStats.disabledCount}</span>` : ""}
    `;
    tbodyEl.innerHTML = buildUsersRowsHtml(users, getCloudUser(), selectedIds, isAdmin);
    syncBatchBar(false);
    pagerEl.innerHTML = totalMatched > state.pageSize ? `
      <span class="muted-text" style="font-size:0.7813rem;">匹配 ${totalMatched} 人（第 ${state.page} / ${totalPages} 页）</span>
      <div class="row-gap" style="gap:4px;">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="usr-pg-prev" ${state.page <= 1 ? "disabled" : ""}>上一页</button>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="usr-pg-next" ${state.page >= totalPages ? "disabled" : ""}>下一页</button>
      </div>
    ` : `<span class="muted-text" style="font-size:0.7813rem;">共 ${totalMatched} 人</span>`;
  };

  const syncRegChip = () => {
    if (regChipWrap) regChipWrap.innerHTML = buildRegGateChipHtml(regPolicy);
  };

  const tabPanes = {
    accounts: stage.querySelector("#usr-tab-accounts"),
    orgs: stage.querySelector("#usr-tab-orgs"),
    invites: stage.querySelector("#usr-tab-invites")
  };
  let subTabAc = null;
  onCleanup(() => { subTabAc?.abort(); subTabAc = null; });

  const tabMount = {
    orgs: (el, tabSignal, preloadedOrgs = null) => mountOrgPanel(el, {
      signal: tabSignal, toolbarHost: tabToolbarEl, statsHost: orgStatsEl, preloadedUnits: preloadedOrgs, isSuperAdmin: isAdmin,
      onOrgChanged: async () => { await loadUsers(); if (!signal.aborted) { accountsLoaded = true; syncOrgFilterMount(); renderListPart(); } }
    }),
    invites: (el, tabSignal, preloadedOrgs = null) => mountSecurityInvitesPanel(el, {
      isSuperAdmin: isAdmin, regPolicy, preloadedUnits: preloadedOrgs,
      onRegPolicyChanged: (nextPol) => { regPolicy = nextPol; syncRegChip(); }, signal: tabSignal
    })
  };

  const switchTab = async (next, updateHash = true) => {
    if (!validTabs.includes(next)) return;
    subTabAc?.abort();
    subTabAc = new AbortController();
    activeTab = next;
    const scopeRoot = stage.isConnected ? stage : container;
    const titleEl = scopeRoot.querySelector("#usr-page-title");
    if (titleEl) titleEl.textContent = next === "orgs" ? "组织架构" : (next === "invites" ? "邀请码与门禁" : "账号管理");
    scopeRoot.querySelectorAll(".js-usr-tab").forEach((b) => {
      const on = b.dataset.tab === next;
      b.classList.toggle("is-active", on);
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    Object.entries(tabPanes).forEach(([k, el]) => { if (el) el.hidden = k !== next; });
    syncTabChrome(next);
    if (footEl) footEl.hidden = next !== "accounts";
    if (updateHash) {
      const h = buildHashForRoute("users", next === "accounts" ? {} : { tab: next });
      if (location.hash !== h) history.replaceState(null, "", h);
      window.dispatchEvent(new CustomEvent("qs:admin-nav-sync", { detail: { navKey: `users:${next}` } }));
    }
    if (next === "accounts" && !accountsLoaded) {
      await loadUsers({ withMeta: false }).catch(() => {});
      if (!signal.aborted) { accountsLoaded = true; renderListPart(); }
      return;
    }
    if (tabMount[next]) await tabMount[next](tabPanes[next], subTabAc.signal);
  };

  stage.querySelectorAll(".js-usr-tab").forEach((btn) => btn.addEventListener("click", () => { void switchTab(btn.dataset.tab); }, { signal }));
  regChipWrap?.addEventListener("click", (e) => { if (e.target.closest("#usr-reg-chip")) void switchTab("invites"); }, { signal });

  pagerEl.addEventListener("click", (e) => {
    if (e.target.closest("#usr-pg-prev") && state.page > 1) { state.page -= 1; reloadList(); }
    if (e.target.closest("#usr-pg-next") && state.page < totalPages) { state.page += 1; reloadList(); }
  }, { signal });
  stage.querySelector("#usr-refresh-btn")?.addEventListener("click", async () => {
    await loadUsers();
    if (!signal.aborted) { accountsLoaded = true; syncOrgFilterMount(); syncRegChip(); renderListPart(); showToast("账号列表已刷新", "ok"); }
  }, { signal });
  stage.querySelector("#usr-role-filter")?.addEventListener("change", (e) => { state.role = e.target.value; state.page = 1; reloadList(); }, { signal });
  stage.querySelector("#usr-auth-filter")?.addEventListener("change", (e) => { state.auth = e.target.value; state.page = 1; reloadList(); }, { signal });
  stage.querySelector("#usr-page-size")?.addEventListener("change", (e) => { state.pageSize = Number(e.target.value || 30); state.page = 1; reloadList(); }, { signal });
  const buildUserSuggestItems = () => {
    const out = [];
    for (const u of users) {
      out.push({
        value: u.username,
        label: u.username,
        category: u.role === "admin" ? "超管" : "学员",
        icon: "user",
        tone: u.disabled ? "bad" : (u.role === "admin" ? "warn" : "ok"),
        sub: `${u.nickname && u.nickname !== u.username ? `${u.nickname} · ` : ""}${u.orgPath || u.groupName || "未分配组织"}`,
        badge: u.disabled ? "已冻结" : "",
        hint: "回车定位",
        priority: u.role === "admin" ? 20 : 14,
        keywords: `${u.username} ${u.nickname || ""} ${u.orgPath || ""}`
      });
    }
    for (const o of orgUnits.slice(0, 40)) {
      out.push({
        value: o.name,
        label: o.name,
        category: "组织/班级",
        icon: "org",
        tone: "accent",
        sub: o.path || o.name,
        hint: "按班级筛选",
        priority: 10
      });
    }
    return out;
  };
  const applyUsrKwNow = (val) => {
    state.keyword = val; state.page = 1;
    clearTimeout(kwTimer); reloadList();
  };
  const usrSuggest = attachSearchSuggest(kwInput, {
    getItems: buildUserSuggestItems,
    onSelect: (it) => applyUsrKwNow(it.value),
    onClear: () => applyUsrKwNow(""),
    emptyTitle: "账号与组织班级快速定位",
    defaultHint: "回车检索",
    signal
  });
  kwInput?.addEventListener("input", (e) => {
    state.keyword = e.target.value; state.page = 1;
    clearTimeout(kwTimer); kwTimer = setTimeout(reloadList, 220);
  }, { signal });
  kwInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && kwInput.value) { e.preventDefault(); kwInput.value = ""; usrSuggest?.syncClear(); applyUsrKwNow(""); }
  }, { signal });
  document.addEventListener("keydown", (e) => {
    if (activeTab !== "accounts" || e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) return;
    e.preventDefault(); kwInput?.focus();
  }, { signal });

  checkAllEl.addEventListener("change", () => {
    for (const id of currentPageIds) { if (checkAllEl.checked) selectedIds.add(id); else selectedIds.delete(id); }
    syncBatchBar(true);
  }, { signal });
  stage.querySelector("#usr-sel-clear")?.addEventListener("click", () => { selectedIds.clear(); syncBatchBar(true); }, { signal });
  tbodyEl.addEventListener("change", (e) => {
    const chk = e.target.closest(".js-usr-chk");
    if (!chk) return;
    if (chk.checked) selectedIds.add(chk.value); else selectedIds.delete(chk.value);
    syncBatchBar(false);
  }, { signal });

  const orgFieldOptions = () => buildOrgSelectOptions(orgUnits, { emptyLabel: isAdmin ? "不指定组织/班级" : "", onlyManageable: !isAdmin });

  batchBarEl.addEventListener("click", async (e) => {
    const btn = e.target.closest(".js-ub-act");
    if (!btn || !selectedIds.size) return;
    const action = btn.dataset.act;
    const ids = [...selectedIds];
    if (action === "assign_subjects") return openBatchSubjectsModal(ids, { signal, onDone: () => { selectedIds.clear(); syncBatchBar(true); } });
    const body = { ids, action };
    if (action === "set_group") {
      const opts = orgFieldOptions();
      if (!opts.length) return showToast("请先在「组织架构」中创建管辖班级或节点", "bad");
      const form = await openFormDialog({
        title: `批量分配组织/班级（${ids.length} 人）`,
        fields: [{ name: "orgId", label: "选择目标组织 / 班级", type: "select", value: opts[0]?.value || "", options: opts }],
        submitText: "保存归属"
      });
      if (!form || signal.aborted) return;
      body.orgId = form.orgId || "";
    } else if (action === "delete" || action === "disable" || action === "reset_password") {
      const labels = { delete: "批量删除账号", disable: "批量冻结账号", reset_password: "批量随机重置密码" };
      const ok = await openConfirmDialog({ title: labels[action], message: `确定对已勾选的 ${ids.length} 个账号执行「${labels[action]}」吗？（会自动跳过当前登录账号与最后一个管理员）`, confirmText: "确认执行", danger: action !== "reset_password" });
      if (!ok || signal.aborted) return;
      if (action === "reset_password") { body.passwordMode = "random"; body.mustChangePassword = true; }
    }
    try {
      const res = await apiRequest("/api/admin/users/batch-action", { method: "POST", body: JSON.stringify(body), signal });
      if (signal.aborted) return;
      showToast(`批量操作完成：已影响 ${res.affected || 0} 个账号`, "ok");
      selectedIds.clear();
      await loadUsers();
      if (signal.aborted) return;
      syncOrgFilterMount(); renderListPart();
      if (res.accounts?.length) showResetReceipt(res);
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });

  bindRecoveryBtn(actionHost, signal, { onUserChanged: async () => { await loadUsers(); if (!signal.aborted) renderListPart(); } });
  bindActionMenus(actionHost, {
    signal,
    onSelect: ({ menuId, value }) => {
      if (menuId === "usr-more-acts" && value === "deact") openDeactivationsModal(signal);
      if (menuId === "usr-more-acts" && value === "reset-avatars") void runResetAllAvatars({ onDone: async () => { await loadUsers(); if (!signal.aborted) renderListPart(); await ctx.onAuthChanged?.(); }, signal });
    }
  });
  actionHost.querySelector("#usr-batch-btn")?.addEventListener("click", () => openBatchCreateUsersModal({
    isSuperAdmin: isAdmin, orgUnits,
    onCreated: async () => { await loadUsers(); if (!signal.aborted) { syncOrgFilterMount(); renderListPart(); } }
  }), { signal });

  actionHost.querySelector("#usr-add-btn")?.addEventListener("click", async () => {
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
    if (!form || signal.aborted) return;
    try {
      await apiRequest("/api/admin/users", { method: "POST", body: JSON.stringify(form), signal });
      if (signal.aborted) return;
      showToast("账号已创建", "ok");
      await loadUsers();
      if (!signal.aborted) { syncOrgFilterMount(); renderListPart(); }
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });

  const runUserAction = async (uid, act) => {
    const targetUser = users.find((x) => x.id === uid);
    if (!targetUser) return;
    if (act === "hist" && isAdmin) {
      return openUserHistoryModal(targetUser, { onChanged: async () => { await loadUsers(); if (!signal.aborted) renderListPart(); } });
    }
    if (act === "reset_2fa" && isAdmin) {
      return runAdminReset2fa(targetUser, { signal, onDone: async () => { await loadUsers(); if (!signal.aborted) renderListPart(); } });
    }
    if (act === "kick" && isAdmin) {
      if (!(await openConfirmDialog({ title: "强制下线", message: `确定强制踢出「${targetUser.username}」的全部在线设备吗？`, confirmText: "确认下线", danger: true })) || signal.aborted) return;
      try { const res = await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/kick`, { method: "POST", signal }); if (!signal.aborted) showToast(res.msg || "已强制下线", "ok"); }
      catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (act === "unlock" && isAdmin) {
      try { const res = await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/unlock`, { method: "POST", signal }); if (!signal.aborted) { showToast(res.msg || "已解除锁定", "ok"); await loadUsers(); if (!signal.aborted) renderListPart(); } }
      catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (act === "nick") {
      const form = await openFormDialog({
        title: "修改账号信息",
        fields: [
          { name: "username", label: "登录用户名（2-24 位）", value: targetUser.username || "", required: true },
          { name: "nickname", label: "显示昵称", value: targetUser.nickname || "", required: true },
          { name: "orgId", label: "所属组织 / 班级", type: "select", value: targetUser.orgId || "", options: orgFieldOptions() }
        ],
        submitText: "保存修改"
      });
      if (!form || !form.nickname.trim() || !form.username.trim() || signal.aborted) return;
      try {
        await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/profile`, { method: "PUT", body: JSON.stringify({ username: form.username.trim(), nickname: form.nickname.trim(), orgId: form.orgId || "" }), signal });
        if (signal.aborted) return;
        showToast("账号信息已更新", "ok");
        await loadUsers(); if (!signal.aborted) renderListPart(); await ctx.onAuthChanged?.();
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (act === "clr") {
      if (!(await openConfirmDialog({ title: "清空刷题进度", message: "确定清空该账号在所有题库的练习记录、笔记与学习统计吗？", confirmText: "确认清空", danger: true })) || signal.aborted) return;
      try { await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/progress`, { method: "DELETE", signal }); if (!signal.aborted) showToast("已清空该账号刷题进度", "ok"); }
      catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (act === "pwd") {
      const form = await openFormDialog({
        title: `重置密码 · ${targetUser.username || ""}`,
        fields: [
          { name: "newPassword", label: "新密码（已预填 8 位随机密码，可自行修改）", value: randomPwd8(), required: true },
          { name: "mustChangePassword", label: "要求下次登录时强制改密", type: "checkbox", value: true }
        ],
        submitText: "保存新密码"
      });
      if (!form || signal.aborted) return;
      try {
        await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/password`, { method: "POST", body: JSON.stringify({ newPassword: form.newPassword, mustChangePassword: Boolean(form.mustChangePassword) }), signal });
        if (signal.aborted) return;
        const replyText = `您的 QuizSprint 账号「${targetUser.username || ""}」密码已重置为临时密码：${form.newPassword}，请尽快登录并按提示修改为新密码。`;
        navigator.clipboard?.writeText(replyText).catch(() => {});
        showToast(`密码已重置为 ${form.newPassword}，已复制完整答复话术可直接发送给用户`, "ok");
        await loadUsers(); if (!signal.aborted) renderListPart();
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (act === "role" && isAdmin) {
      const nextRole = targetUser.role === "admin" ? "student" : "admin";
      try { await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/role`, { method: "PUT", body: JSON.stringify({ role: nextRole }), signal }); if (!signal.aborted) { showToast("角色已更新", "ok"); await loadUsers(); if (!signal.aborted) renderListPart(); } }
      catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (act === "status") {
      const nextDisabled = !targetUser.disabled;
      if (nextDisabled && (!(await openConfirmDialog({ title: "冻结账号", message: `确定冻结账号「${targetUser.username || uid}」吗？冻结后该账号所有已登录会话将立即失效并禁止登录。`, confirmText: "确认冻结", danger: true })) || signal.aborted)) return;
      try { await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/status`, { method: "PUT", body: JSON.stringify({ disabled: nextDisabled }), signal }); if (!signal.aborted) { showToast(nextDisabled ? "账号已冻结并踢下线" : "账号已解封", "ok"); await loadUsers(); if (!signal.aborted) renderListPart(); } }
      catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (act === "del") {
      if (!(await openConfirmDialog({ title: "删除账号", message: "确定删除该账号及其全部练习进度吗？", confirmText: "确认删除", danger: true })) || signal.aborted) return;
      try { await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}`, { method: "DELETE", signal }); if (!signal.aborted) { selectedIds.delete(uid); showToast("账号已删除", "ok"); await loadUsers(); if (!signal.aborted) renderListPart(); } }
      catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }
  };

  bindActionMenus(tbodyEl, { signal, onSelect: ({ menuId, value }) => { if (menuId.startsWith("usr-act:")) runUserAction(menuId.slice(8), value); } });

  tbodyEl.addEventListener("click", (e) => {
    const uid = e.target.closest("tr")?.dataset.uid;
    if (!uid) return;
    if (e.target.closest(".js-usr-hist")) return runUserAction(uid, "hist");
    if (e.target.closest(".js-usr-nick")) return runUserAction(uid, "nick");
    if (e.target.closest(".js-usr-unlock")) return runUserAction(uid, "unlock");
  }, { signal });

  if (accountsLoaded) renderListPart();
  syncTabChrome(activeTab);
  if (footEl) footEl.hidden = activeTab !== "accounts";
  if (activeTab !== "accounts" && tabMount[activeTab]) {
    subTabAc = new AbortController();
    await tabMount[activeTab](tabPanes[activeTab], subTabAc.signal, orgUnits);
    if (signal.aborted) return;
  }
  container.replaceChildren(...stage.children);
};
