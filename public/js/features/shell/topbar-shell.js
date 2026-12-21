import { escapeHtml, getCloudUser, getFeaturePolicy, getLocalAiConfig } from "../../api.js";
import { bindFloatingDismiss } from "../../ui/floating.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { notifyPopoverOpen } from "../../ui/surfaces.js";
import { openTodoFloatDirect, renderAvatarCircle } from "./site-shell.js";
import { syncUpdateRedDots } from "./update-notice.js";

const ADMIN_MORE_ROUTES = new Set(["users", "security", "todo"]);

/** 同步顶栏登录态标记（固定 5 主 Tab 不跳动，仅右侧按身份变化） */
export const syncTopbarNavigation = ({ loggedIn }) => {
  document.body.classList.toggle("qs-guest-mode", !loggedIn);
  const todoBtn = document.getElementById("top-todo-btn");
  if (todoBtn) todoBtn.hidden = true;
};

/** 同步管理后台子栏（高频 4 项平铺 + 更多下拉收纳低频项） */
export const syncAdminSubbarMode = ({ adminSubbar, isAdmin, isOrgManager, nextRoute }) => {
  if (!adminSubbar) return;
  adminSubbar.querySelectorAll("[data-super-only]").forEach((el) => { el.hidden = !isAdmin; });
  adminSubbar.querySelectorAll("[data-scoped-only]").forEach((el) => { el.hidden = isAdmin || !isOrgManager; });
  const moreBtn = adminSubbar.querySelector("#admin-more-btn");
  if (moreBtn) moreBtn.classList.toggle("active", ADMIN_MORE_ROUTES.has(nextRoute));
};

/** 顶栏快捷键与后台「更多」下拉交互 */
export const initTopbarEnhancements = ({ onNavigate }) => {
  window.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    if (String(window.location.hash || "").startsWith("#search")) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable) return;
    e.preventDefault();
    onNavigate("search");
  });

  const moreBtn = document.getElementById("admin-more-btn");
  const moreMenu = document.getElementById("admin-more-menu");
  if (!moreBtn || !moreMenu) return;
  let open = false;
  const setOpen = (next) => {
    open = Boolean(next);
    moreBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) { notifyPopoverOpen(moreMenu, moreBtn); showAnimated(moreMenu); }
    else animateOutAndHide(moreMenu, { timeoutMs: 120 });
  };
  moreBtn.addEventListener("click", (e) => { e.stopPropagation(); setOpen(!open); });
  moreMenu.addEventListener("click", () => setOpen(false));
  bindFloatingDismiss({
    isOpen: () => open,
    getPopover: () => moreMenu,
    getAnchor: () => moreBtn,
    onClose: () => setOpen(false),
    scroll: false,
    resize: false
  });
};

/** 渲染顶栏右侧用户菜单并同步双态导航 */
export const renderTopbarUserMenu = ({
  userMenuWrap, topAdminBtn, appState, getDropdownOpen, setDropdownOpen,
  onOpenAccount, onOpenAi, onNavigate, onOpenDiagnostics, onLogout
}) => {
  const user = getCloudUser();
  const loggedIn = Boolean(user || appState.isAdmin);
  const hasAiKey = Boolean(getLocalAiConfig().apiKey);
  const adminSep = document.getElementById("topbar-admin-sep");
  if (topAdminBtn) {
    topAdminBtn.hidden = !appState.canAccessAdmin;
    topAdminBtn.dataset.route = appState.isAdmin ? "manage" : "users";
  }
  if (adminSep) adminSep.hidden = !appState.canAccessAdmin;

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
    <button type="button" id="user-avatar-btn" class="avatar-btn">
      ${renderAvatarCircle(user, { fallbackName: displayName })}
      <span class="avatar-name">${escapeHtml(displayName)}</span>
      <span class="muted-text">▾</span>
    </button>
    <div id="user-dropdown" class="dropdown-menu" ${getDropdownOpen() ? "" : "hidden"}>
      <div class="dropdown-user-head">
        <strong>${escapeHtml(displayName)}</strong>
        <span class="muted-text">${escapeHtml(roleLabel)}</span>
      </div>
      <div class="dropdown-sep"></div>
      ${user ? `<button type="button" class="dropdown-item js-menu-account">个人中心</button>` : ""}
      ${canAi ? `<button type="button" class="dropdown-item js-menu-ai">${hasAiKey ? "AI 设置（已配置）" : "AI 设置"}</button>` : ""}
      ${appState.isAdmin ? `<button type="button" class="dropdown-item js-menu-todo">项目规划 (Alt+T)</button>` : ""}
      <button type="button" class="dropdown-item" data-route="exams">在线考试</button>
      <button type="button" class="dropdown-item" data-route="home">产品首页</button>
      <button type="button" class="dropdown-item" data-route="docs">帮助文档</button>
      <button type="button" class="dropdown-item mobile-only-menu-item js-menu-eggs">彩蛋图鉴</button>
      <div class="dropdown-sep mobile-only-menu-item"></div>
      <button type="button" class="dropdown-item mobile-only-menu-item js-open-changelog">版本与更新日志</button>
      <button type="button" class="dropdown-item mobile-only-menu-item js-menu-diag">问题诊断</button>
      <button type="button" class="dropdown-item mobile-only-menu-item" data-route="about">关于我们</button>
      <div class="dropdown-sep"></div>
      <button type="button" class="dropdown-item danger js-menu-logout">退出登录</button>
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
  userMenuWrap.querySelector(".js-menu-ai")?.addEventListener("click", () => { toggleMenu(false); onOpenAi(); });
  userMenuWrap.querySelector(".js-menu-todo")?.addEventListener("click", () => { toggleMenu(false); openTodoFloatDirect(); });
  userMenuWrap.querySelector(".js-menu-eggs")?.addEventListener("click", () => { toggleMenu(false); void import("../easter/easter-catalog.js").then((m) => m.openEasterCatalogModal()); });
  userMenuWrap.querySelector(".js-open-changelog")?.addEventListener("click", () => toggleMenu(false));
  userMenuWrap.querySelector(".js-menu-diag")?.addEventListener("click", () => { toggleMenu(false); onOpenDiagnostics(); });
  userMenuWrap.querySelector(".js-menu-logout").addEventListener("click", onLogout);
  syncTopbarNavigation({ loggedIn: true, route: appState.route });
  syncUpdateRedDots(appState.siteInfo, getCloudUser());
};
