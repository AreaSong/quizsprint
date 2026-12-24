import { escapeHtml, getCloudUser, getFeaturePolicy, getLocalAiConfig } from "../../api.js";
import { bindFloatingDismiss } from "../../ui/floating.js";
import { iconSvg } from "../../ui/icons.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { notifyPopoverOpen } from "../../ui/surfaces.js";
import { openTodoFloatDirect, renderAvatarCircle } from "./site-shell.js";
import { syncUpdateRedDots } from "./update-notice.js";

/** 同步顶栏登录态标记（固定 5 主 Tab 不跳动，仅右侧按身份变化） */
export const syncTopbarNavigation = ({ loggedIn }) => {
  document.body.classList.toggle("qs-guest-mode", !loggedIn);
  const todoBtn = document.getElementById("top-todo-btn");
  if (todoBtn) todoBtn.hidden = true;
};

/** 同步管理后台左侧分组导航与移动端工具栏（彻底取消「更多」折叠下拉） */
export const syncAdminSubbarMode = ({ adminSubbar, adminSidebar, isAdmin, isOrgManager, nextRoute, routeParams = {} }) => {
  const inCatalog = nextRoute === "manage" && routeParams?.tab === "catalog";
  const inAdminExams = nextRoute === "exams" && routeParams?.admin === "1";
  const inAdminRanking = nextRoute === "ranking" && routeParams?.admin === "1";
  const applyScope = (root) => {
    if (!root) return;
    root.querySelectorAll("[data-super-only]").forEach((el) => { el.hidden = !isAdmin; });
    root.querySelectorAll("[data-scoped-only]").forEach((el) => { el.hidden = isAdmin || !isOrgManager; });
    root.querySelectorAll("[data-admin-catalog]").forEach((el) => el.classList.toggle("active", inCatalog));
    root.querySelectorAll("[data-admin-exams]").forEach((el) => el.classList.toggle("active", inAdminExams));
    root.querySelectorAll("[data-admin-ranking]").forEach((el) => el.classList.toggle("active", inAdminRanking));
    root.querySelectorAll('[data-route="manage"]').forEach((el) => el.classList.toggle("active", nextRoute === "manage" && !inCatalog));
  };
  applyScope(adminSubbar);
  applyScope(adminSidebar);
  const roleEl = document.getElementById("admin-side-role");
  if (roleEl) roleEl.textContent = isAdmin ? "超级管理员" : "分级管理员";
};

/** 顶栏快捷键与后台「课程与目录」直达交互 */
export const initTopbarEnhancements = ({ onNavigate }) => {
  window.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (String(window.location.hash || "").startsWith("#search")) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable) return;
    e.preventDefault();
    onNavigate("search");
  });

  document.addEventListener("click", (e) => {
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
    topAdminBtn.dataset.route = appState.isAdmin ? "manage" : "users";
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
