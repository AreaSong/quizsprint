import { escapeHtml, getCloudUser, getFeaturePolicy, getLocalAiConfig } from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { bindFloatingDismiss } from "../../ui/floating.js";
import { iconSvg } from "../../ui/icons.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { notifyPopoverOpen } from "../../ui/surfaces.js";
import { openTodoFloatDirect, renderAvatarCircle } from "./site-shell.js";
import { initAdminWorkbenchTabs, syncAdminWorkbenchTabs } from "./admin-tabs.js";
import { syncUpdateRedDots } from "./update-notice.js";

const badgeState = { fb: 0, rec: 0 };
const paintAdminBadges = () => {
  const fbBadge = document.getElementById("admin-side-fb-badge");
  if (fbBadge) { fbBadge.textContent = badgeState.fb > 99 ? "99+" : String(badgeState.fb); fbBadge.hidden = badgeState.fb <= 0; }
  const recBadge = document.getElementById("admin-side-rec-badge");
  if (recBadge) { recBadge.textContent = badgeState.rec > 99 ? "99+" : String(badgeState.rec); recBadge.hidden = badgeState.rec <= 0; }
  const total = badgeState.fb + badgeState.rec;
  const railDot = document.getElementById("admin-rail-fb-dot");
  if (railDot) railDot.hidden = total <= 0;
  const peopleBtn = document.querySelector('.admin-rail-btn[data-domain="people"]');
  if (peopleBtn) peopleBtn.title = total > 0 ? `人员与工单（${total} 条待处理）` : "人员与工单";
};

/** 同步顶栏登录态标记与侧栏未读反馈/待审核找回角标 */
export const syncTopbarNavigation = ({ loggedIn, siteInfo, isAdmin }) => {
  document.body.classList.toggle("qs-guest-mode", !loggedIn);
  const todoBtn = document.getElementById("top-todo-btn");
  if (todoBtn) todoBtn.hidden = true;
  if (siteInfo || !isAdmin) {
    badgeState.fb = isAdmin ? Number(siteInfo?.unreadFeedbackCount || 0) : 0;
    badgeState.rec = isAdmin ? Number(siteInfo?.pendingRecoveryCount || 0) : 0;
    paintAdminBadges();
  }
};

const DOMAIN_META = {
  dashboard: { title: "总览", route: "dashboard", params: {} },
  content: { title: "教务与内容", route: "manage", params: {} },
  people: { title: "人员与工单", route: "users", params: {} },
  security: { title: "安全中心", route: "security", params: {} },
  system: { title: "系统与运维", route: "system", params: {} }
};
const domainLastTarget = {};
let suppressNextDomainFlip = false;
let currentSidebarDomain = "";

const resolveActiveDomain = (nextRoute, routeParams = {}) => {
  if (nextRoute === "dashboard" || nextRoute === "todo") return "dashboard";
  if (nextRoute === "users") return "people";
  if (nextRoute === "security") return "security";
  if (nextRoute === "system") return (routeParams?.tab === "feedback" || routeParams?.tab === "docs") ? "people" : "system";
  return "content";
};

const showDomainPane = (sidebar, domain, isAdmin) => {
  if (!sidebar || !isAdmin) return;
  currentSidebarDomain = domain;
  sidebar.querySelectorAll(".admin-rail-btn[data-domain]").forEach((b) => {
    const on = b.dataset.domain === domain;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  sidebar.querySelectorAll(".admin-domain-pane[data-domain-pane]").forEach((p) => {
    p.hidden = p.dataset.domainPane !== domain;
  });
  const titleEl = document.getElementById("admin-domain-title");
  if (titleEl) titleEl.textContent = DOMAIN_META[domain]?.title || "管理后台";
};

/** 同步管理后台双栏联动导航高亮与角色视野 */
export const syncAdminSubbarMode = ({ adminSubbar, adminSidebar, isAdmin, isOrgManager, isSubjectManager, nextRoute, routeParams = {} }) => {
  const inCatalog = nextRoute === "manage" && routeParams?.tab === "catalog";
  const inAdminExams = nextRoute === "exams" && routeParams?.admin === "1";
  const inAdminRanking = nextRoute === "ranking" && routeParams?.admin === "1";
  const rawTab = String(routeParams?.tab || "");
  const usrTab = nextRoute === "users" ? (rawTab || "accounts") : "";
  const secTab = nextRoute === "security" ? (rawTab === "telemetry" ? "" : (rawTab || "sessions")) : "";
  const sysTab = nextRoute === "system" ? (rawTab === "docs" ? "feedback" : (rawTab || "service")) : "";
  const activeNavKey = nextRoute === "users" ? `users:${usrTab}`
    : (nextRoute === "security" && secTab ? `security:${secTab}` : (nextRoute === "system" ? `system:${sysTab}` : ""));
  const domain = resolveActiveDomain(nextRoute, routeParams);
  if (isAdmin && ["manage", "import", "exams", "ranking", "users", "security", "system", "todo"].includes(nextRoute)) {
    domainLastTarget[domain] = { route: nextRoute, params: { ...(routeParams || {}) } };
  }

  const applyScope = (root) => {
    if (!root) return;
    root.querySelectorAll("[data-super-only]").forEach((el) => { el.hidden = !isAdmin; });
    root.querySelectorAll("[data-scoped-only]").forEach((el) => { el.hidden = isAdmin || !isOrgManager; });
    root.querySelectorAll("[data-subject-only]").forEach((el) => { el.hidden = isAdmin || !isSubjectManager; });
    root.querySelectorAll("[data-admin-catalog]").forEach((el) => el.classList.toggle("active", inCatalog));
    root.querySelectorAll("[data-admin-exams]").forEach((el) => el.classList.toggle("active", inAdminExams));
    root.querySelectorAll("[data-admin-ranking]").forEach((el) => el.classList.toggle("active", inAdminRanking));
    root.querySelectorAll('[data-route="manage"]').forEach((el) => el.classList.toggle("active", nextRoute === "manage" && !inCatalog));
    root.querySelectorAll("[data-admin-nav]").forEach((el) => el.classList.toggle("active", el.dataset.adminNav === activeNavKey));
  };
  applyScope(adminSubbar);
  applyScope(adminSidebar);
  if (adminSidebar) {
    adminSidebar.classList.toggle("is-single-role", !isAdmin);
    if (isAdmin) {
      const targetDomain = (suppressNextDomainFlip && currentSidebarDomain) ? currentSidebarDomain : domain;
      suppressNextDomainFlip = false;
      showDomainPane(adminSidebar, targetDomain, true);
    } else {
      const titleEl = document.getElementById("admin-domain-title");
      if (titleEl) titleEl.textContent = isOrgManager ? "班组管理" : "学科维护";
    }
  }
  const roleEl = document.getElementById("admin-side-role");
  if (roleEl) roleEl.textContent = isAdmin ? "超级管理员" : (isOrgManager ? "分级管理员" : "学科管理员");
  const inAdminShell = Boolean(adminSidebar && !adminSidebar.hidden);
  syncAdminWorkbenchTabs({ inAdminShell, isAdmin, route: nextRoute, params: routeParams });
};

/** 顶栏快捷键、双栏域切换、一键折叠与后台快捷路由交互 */
export const initTopbarEnhancements = ({ onNavigate }) => {
  initAdminWorkbenchTabs({ onNavigate });
  const sidebar = document.getElementById("admin-sidebar");
  const toggleBtn = document.getElementById("admin-side-collapse");
  const syncCollapsed = (collapsed) => {
    if (!sidebar) return;
    sidebar.classList.toggle("is-collapsed", collapsed);
    if (toggleBtn) toggleBtn.title = collapsed ? "展开子菜单" : "收起子菜单";
  };
  syncCollapsed(storageGet("qs_admin_side_collapsed") === "1");
  toggleBtn?.addEventListener("click", () => {
    const next = !sidebar?.classList.contains("is-collapsed");
    syncCollapsed(next);
    storageSet("qs_admin_side_collapsed", next ? "1" : "0");
  });
  window.addEventListener("qs:admin-tab-nav", () => { suppressNextDomainFlip = true; });
  window.addEventListener("qs:admin-nav-sync", (e) => {
    const key = e.detail?.navKey || "";
    if (!sidebar || !key) return;
    sidebar.querySelectorAll("[data-admin-nav]").forEach((el) => el.classList.toggle("active", el.dataset.adminNav === key));
    const [r, t] = key.split(":");
    if (r) {
      const dom = resolveActiveDomain(r, t ? { tab: t } : {});
      domainLastTarget[dom] = { route: r, params: t && t !== "accounts" ? { tab: t } : {} };
      syncAdminWorkbenchTabs({ inAdminShell: Boolean(sidebar && !sidebar.hidden), isAdmin: !sidebar?.classList.contains("is-single-role"), route: r, params: t && t !== "accounts" ? { tab: t } : {} });
    }
  });
  window.addEventListener("qs:admin-badges-sync", (e) => {
    if (typeof e.detail?.unreadFeedbackCount === "number") badgeState.fb = Math.max(0, e.detail.unreadFeedbackCount);
    if (typeof e.detail?.pendingRecoveryCount === "number") badgeState.rec = Math.max(0, e.detail.pendingRecoveryCount);
    paintAdminBadges();
  });
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (String(window.location.hash || "").startsWith("#search")) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable) return;
    e.preventDefault();
    onNavigate("search");
  });

  document.addEventListener("click", (e) => {
    const railBtn = e.target.closest(".admin-rail-btn[data-domain]");
    if (railBtn) {
      const domain = railBtn.dataset.domain;
      const meta = DOMAIN_META[domain];
      if (!meta) return;
      const target = domainLastTarget[domain] || meta;
      if (railBtn.classList.contains("active")) {
        const hasActiveChild = Boolean(sidebar?.querySelector(`.admin-domain-pane[data-domain-pane="${domain}"] .admin-side-btn.active`));
        if (!hasActiveChild) {
          onNavigate(target.route, target.params);
          return;
        }
        const next = !sidebar?.classList.contains("is-collapsed");
        syncCollapsed(next);
        storageSet("qs_admin_side_collapsed", next ? "1" : "0");
        return;
      }
      if (sidebar?.classList.contains("is-collapsed")) {
        syncCollapsed(false);
        storageSet("qs_admin_side_collapsed", "0");
      }
      showDomainPane(sidebar, domain, true);
      onNavigate(target.route, target.params);
      return;
    }
    const navBtn = e.target.closest("[data-admin-nav]");
    if (navBtn) {
      const [route, tab] = String(navBtn.dataset.adminNav || "").split(":");
      if (route) onNavigate(route, tab && tab !== "accounts" ? { tab } : {});
      return;
    }
    if (e.target.closest("[data-admin-catalog]")) {
      onNavigate("manage", { tab: "catalog" });
    } else if (e.target.closest("[data-admin-exams]")) {
      onNavigate("exams", { admin: "1" });
    } else if (e.target.closest("[data-admin-ranking]")) {
      onNavigate("ranking", { admin: "1" });
    }
  });
};

/** 渲染顶栏右侧用户菜单并同步双态导航 */
export const renderTopbarUserMenu = ({
  userMenuWrap, topAdminBtn, appState, getDropdownOpen, setDropdownOpen,
  onOpenAccount, onOpenAi, onJoinByCode, onNavigate, onOpenDiagnostics, onLogout
}) => {
  const user = getCloudUser();
  const loggedIn = Boolean(user || appState.isAdmin);
  const hasAiKey = Boolean(getLocalAiConfig().apiKey);
  if (topAdminBtn) {
    topAdminBtn.hidden = !appState.canAccessAdmin;
    topAdminBtn.dataset.route = appState.isAdmin ? "dashboard" : (appState.isSubjectManager ? "manage" : "users");
  }

  if (!loggedIn) {
    userMenuWrap.innerHTML = `<button type="button" id="user-login-btn" class="btn primary tiny topbar-login-btn">登录 / 注册</button>`;
    userMenuWrap.querySelector("#user-login-btn").addEventListener("click", () => onOpenAccount(false));
    syncTopbarNavigation({ loggedIn: false, route: appState.route });
    return;
  }

  const displayName = user ? (user.nickname || user.username) : "管理员";
  const roleLabel = appState.isAdmin ? "超级管理员" : (appState.isOrgManager ? "分级管理员" : (appState.isSubjectManager ? "学科管理员" : "注册学员"));
  const canAi = appState.isAdmin || getFeaturePolicy().allowUserAi !== false;
  userMenuWrap.innerHTML = `
    <button type="button" id="user-avatar-btn" class="avatar-btn" title="${escapeHtml(displayName)}">
      ${renderAvatarCircle(user, { fallbackName: displayName })}
      <span class="avatar-name">${escapeHtml(displayName)}</span>
      <span class="muted-text">▾</span>
    </button>
    <div id="user-dropdown" class="dropdown-menu user-dropdown-compact" ${getDropdownOpen() ? "" : "hidden"}>
      <div class="dropdown-user-head">
        <strong>${escapeHtml(displayName)}</strong>
        <span class="muted-text">${escapeHtml(roleLabel)}</span>
      </div>
      <div class="dropdown-sep"></div>
      ${user ? `<button type="button" class="dropdown-item dd-item-row js-menu-account"><span class="dd-ico">${iconSvg("user", 15)}</span><span>个人中心</span></button>` : ""}
      ${user ? `<button type="button" class="dropdown-item dd-item-row js-menu-join-code"><span class="dd-ico">${iconSvg("plus", 15)}</span><span>按号加入</span></button>` : ""}
      ${canAi ? `<button type="button" class="dropdown-item dd-item-row js-menu-ai"><span class="dd-ico">${iconSvg("sparkles", 15)}</span><span>AI 设置</span>${hasAiKey ? '<span class="dd-ai-dot" title="已配置本地 AI 密钥" aria-label="已配置"></span>' : ""}</button>` : ""}
      <div class="dropdown-sep"></div>
      <button type="button" class="dropdown-item dd-item-row danger js-menu-logout"><span class="dd-ico">${iconSvg("logout", 15)}</span><span>退出登录</span></button>
    </div>
  `;

  const toggleMenu = (open) => {
    setDropdownOpen(open);
    const dd = document.getElementById("user-dropdown");
    if (open) { notifyPopoverOpen(dd, document.getElementById("user-avatar-btn")); showAnimated(dd); }
    else animateOutAndHide(dd, { timeoutMs: 120 });
  };

  userMenuWrap.querySelector("#user-avatar-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu(!getDropdownOpen());
  });
  userMenuWrap.querySelector(".js-menu-account")?.addEventListener("click", () => { toggleMenu(false); onNavigate("account"); });
  userMenuWrap.querySelector(".js-menu-join-code")?.addEventListener("click", () => { toggleMenu(false); onJoinByCode?.(); });
  userMenuWrap.querySelector(".js-menu-ai")?.addEventListener("click", () => { toggleMenu(false); onOpenAi(); });
  userMenuWrap.querySelector(".js-menu-todo")?.addEventListener("click", () => { toggleMenu(false); openTodoFloatDirect(); });
  userMenuWrap.querySelector(".js-menu-eggs")?.addEventListener("click", () => { toggleMenu(false); void import("../easter/easter-catalog.js").then((m) => m.openEasterCatalogModal()); });
  userMenuWrap.querySelector(".js-open-changelog")?.addEventListener("click", () => toggleMenu(false));
  userMenuWrap.querySelector(".js-menu-diag")?.addEventListener("click", () => { toggleMenu(false); onOpenDiagnostics(); });
  userMenuWrap.querySelector(".js-menu-logout").addEventListener("click", onLogout);
  syncTopbarNavigation({ loggedIn: true, route: appState.route });
  syncUpdateRedDots(appState.siteInfo, getCloudUser());
};
