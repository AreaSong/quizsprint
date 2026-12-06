import { initAiConfigModal } from "./features/ai/ai-modal.js";
import { apiRequest, escapeHtml, fetchBankQuestionsSafe, getCloudUser, getFeaturePolicy, getLocalAiConfig, setApiSessionIdentity, setCloudSession, showToast } from "./api.js";
import { applyAppearance, closeAppearanceDrawer, cycleTheme, initAppearanceControl, openAppearanceDrawer, refreshAppearanceMenu } from "./features/appearance/appearance.js";
import { openEasterCatalogModal } from "./features/easter/easter-catalog.js";
import { openDiagnosticsModal } from "./features/shell/diagnostics.js";
import { initClientTelemetry, syncRouteSecurityWatermark } from "./core/client-telemetry.js";
import { initGlobalModalDismiss } from "./ui/dialog.js";
import { initDiagnostics } from "./features/shell/diagnostics.js";
import { initEasterEggs } from "./features/easter/easter-eggs.js";
import { initNiceSelects } from "./ui/nice-select.js";
import { buildHashForRoute, initGlobalHelpers, parseHashLocation } from "./core/router-helper.js";
import { applySiteInfo, ensureForceChangePasswordModal, maybeOpenSetupWizard, openChangelogModal, renderAvatarCircle } from "./features/shell/site-shell.js";
import { createAdminUpdateWatcher, initSystemAndDisclaimerModals } from "./features/shell/system-modal.js";
import { maybeShowUnreadUpdatesModal, syncUpdateRedDots } from "./features/shell/update-notice.js";
import { initUserCloudSync, syncUserCloudStateOnAuth } from "./features/shell/user-sync.js";
import { appState, patchAppState, runBeforeLeaveGuard } from "./core/store.js";
import { cleanupActiveViewScope } from "./core/view-host.js";

/** 全站 13 个视图按需动态懒加载，普通学员访问首页不再下载管理后台与实验画布代码 */
const VIEW_LOADERS = {
  banks: () => import("./views/banks/banks-view.js").then((m) => m.renderBanksView),
  practice: () => import("./views/practice/practice-view.js").then((m) => m.renderPracticeView),
  exams: () => import("./views/exams/exams-view.js").then((m) => m.renderExamsView),
  search: () => import("./views/manage/search-view.js").then((m) => m.renderSearchView),
  learning: () => import("./views/stats/learning-view.js").then((m) => m.renderLearningView),
  stats: () => import("./views/stats/stats-view.js").then((m) => m.renderStatsView),
  ranking: () => import("./views/stats/ranking-view.js").then((m) => m.renderRankingView),
  account: () => import("./views/account/account-view.js").then((m) => m.renderAccountView),
  about: () => import("./views/account/about-view.js").then((m) => m.renderAboutView),
  manage: () => import("./views/manage/manage-view.js").then((m) => m.renderManageView),
  import: () => import("./views/manage/import-view.js").then((m) => m.renderImportView),
  users: () => import("./views/users/users-view.js").then((m) => m.renderUsersView),
  security: () => import("./views/users/security-view.js").then((m) => m.renderSecurityView),
  system: () => import("./views/system/system-view.js").then((m) => m.renderSystemView)
};
let routeRenderSeq = 0;

const ROUTE_TITLES = {
  banks: "题库中心", practice: "在线刷题", exams: "在线考试", search: "搜题中心",
  learning: "我的学习", stats: "学习统计", ranking: "学习排行榜", account: "个人中心",
  about: "关于我们",
  manage: "试题管理", import: "批量导题", users: "组织与学员", security: "安全中心", system: "系统与维护"
};
const ADMIN_ROUTES = new Set(["manage", "import", "users", "security", "system"]);

const appMain = document.getElementById("app-main");
const topAdminBtn = document.getElementById("top-admin-btn");
const adminSubbar = document.getElementById("admin-subbar");
const adminSubbarActions = document.getElementById("admin-subbar-actions");
const focusBarLeft = document.getElementById("focus-bar-left");
const focusTitleEl = document.getElementById("focus-title");
const focusBackBtn = document.getElementById("focus-back-btn");
const appearanceMenu = document.getElementById("appearance-menu");
const userMenuWrap = document.getElementById("user-menu-wrap");
const userModal = document.getElementById("user-modal");
const aiModal = document.getElementById("ai-modal");

let userRegisterMode = false;
let requireAdminPrompt = false;
let userDropdownOpen = false;
let focusBackTarget = "banks";
const updateWatcher = createAdminUpdateWatcher();

const syncBankSelection = () => {
  if (!appState.banks.length) {
    patchAppState({ activeBankId: "" });
    return;
  }
  if (!appState.banks.some((b) => b.id === appState.activeBankId)) {
    patchAppState({ activeBankId: appState.banks[0].id });
  }
};

const renderUserMenu = () => {
  const user = getCloudUser();
  const loggedIn = Boolean(user || appState.isAdmin);
  const hasAiKey = Boolean(getLocalAiConfig().apiKey);
  if (topAdminBtn) {
    topAdminBtn.hidden = !appState.canAccessAdmin;
    topAdminBtn.dataset.route = appState.isAdmin ? "manage" : "users";
  }

  if (!loggedIn) {
    userMenuWrap.innerHTML = `
      <div class="row-gap">
        <button type="button" class="btn ghost tiny js-open-ai-cfg">${hasAiKey ? "AI 已配置" : "AI 设置"}</button>
        <button type="button" id="user-login-btn" class="btn primary tiny">账号登录</button>
      </div>
    `;
    userMenuWrap.querySelector("#user-login-btn").addEventListener("click", () => openAccountModal(false));
    userMenuWrap.querySelector(".js-open-ai-cfg").addEventListener("click", openAiModal);
    return;
  }

  const displayName = user ? (user.nickname || user.username) : "管理员";
  const canAi = appState.isAdmin || getFeaturePolicy().allowUserAi !== false;
  userMenuWrap.innerHTML = `
    <button type="button" id="user-avatar-btn" class="avatar-btn">
      ${renderAvatarCircle(user, { fallbackName: displayName })}
      <span>${escapeHtml(displayName)}${appState.isAdmin ? " · 超管" : (appState.isOrgManager ? " · 分级管理" : "")}</span>
      <span class="muted-text">▾</span>
    </button>
    <div id="user-dropdown" class="dropdown-menu" ${userDropdownOpen ? "" : "hidden"}>
      ${user ? `<button type="button" class="dropdown-item js-menu-account">个人中心</button>` : ""}
      ${canAi ? `<button type="button" class="dropdown-item js-menu-ai">${hasAiKey ? "AI 设置（已配置）" : "AI 设置"}</button>` : ""}
      <button type="button" class="dropdown-item mobile-only-menu-item js-menu-eggs">彩蛋图鉴</button>
      <div class="dropdown-sep mobile-only-menu-item"></div>
      <button type="button" class="dropdown-item mobile-only-menu-item js-open-changelog">版本与更新日志</button>
      <button type="button" class="dropdown-item mobile-only-menu-item js-menu-diag">问题诊断</button>
      <button type="button" class="dropdown-item mobile-only-menu-item" data-route="about">关于我们</button>
      <div class="dropdown-sep"></div>
      <button type="button" class="dropdown-item danger js-menu-logout">退出登录</button>
    </div>
  `;

  const setUserDropdown = (open) => {
    userDropdownOpen = Boolean(open);
    const dd = document.getElementById("user-dropdown");
    if (dd) dd.hidden = !userDropdownOpen;
  };

  userMenuWrap.querySelector("#user-avatar-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    setUserDropdown(!userDropdownOpen);
  });
  userMenuWrap.querySelector(".js-menu-account")?.addEventListener("click", () => { setUserDropdown(false); navigate("account"); });
  userMenuWrap.querySelector(".js-menu-ai")?.addEventListener("click", () => { setUserDropdown(false); openAiModal(); });
  userMenuWrap.querySelector(".js-menu-eggs")?.addEventListener("click", () => { setUserDropdown(false); openEasterCatalogModal(); });
  userMenuWrap.querySelector(".js-open-changelog")?.addEventListener("click", () => setUserDropdown(false));
  userMenuWrap.querySelector(".js-menu-diag")?.addEventListener("click", () => { setUserDropdown(false); openDiagnosticsModal(); });
  userMenuWrap.querySelector(".js-menu-logout").addEventListener("click", doLogout);
  syncUpdateRedDots(appState.siteInfo, getCloudUser());
};

const refreshBanks = async (fresh = false) => {
  const [bankData, subData] = await Promise.all([
    apiRequest("/api/banks", { fresh }).catch(() => ({ banks: [] })),
    apiRequest("/api/subjects", { fresh }).catch(() => ({ subjects: [] }))
  ]);
  appState.banks = bankData.banks || [];
  appState.subjects = subData.subjects || [];
  syncBankSelection();
};

const prefetchActiveBank = () => {
  if (!(appState.isAdmin || getCloudUser())) return;
  const bank = appState.banks.find((b) => b.id === appState.activeBankId);
  if (!bank || bank.locked) return;
  setTimeout(() => {
    if (appState.route === "banks") fetchBankQuestionsSafe(bank.id, { silent: true }).catch(() => {});
  }, 320);
};

const refreshSiteInfo = async (fresh = false) => {
  const info = await apiRequest("/api/site/info", { fresh }).catch(() => null);
  if (info) {
    appState.siteInfo = info;
    applySiteInfo(info, appState.isAdmin);
  }
};

const refreshAuth = async (reloadSite = false) => {
  const [adminRes, userRes] = await Promise.all([apiRequest("/api/auth/me"), apiRequest("/api/user/me")]);
  const changed = setApiSessionIdentity(JSON.stringify([
    userRes.user?.id || "", Boolean(adminRes.admin), Boolean(adminRes.isOrgManager),
    [...(adminRes.directOrgIds || [])].sort(), [...(adminRes.manageableOrgIds || [])].sort()
  ]));
  if (changed) appState.siteInfo = null;
  appState.isAdmin = Boolean(adminRes.admin);
  appState.isOrgManager = Boolean(adminRes.isOrgManager);
  appState.canAccessAdmin = Boolean(adminRes.canAccessAdmin ?? adminRes.admin);
  appState.manageableOrgIds = adminRes.manageableOrgIds || [];
  appState.registrationMode = userRes.registrationMode || "open";
  applySiteInfo(appState.siteInfo, appState.isAdmin);
  if (changed) setCloudSession(userRes.user || null, null, userRes.featurePolicy || null);
  const [progress, siteInfo] = await Promise.all([
    userRes.user ? apiRequest("/api/user/progress").catch((err) => {
      if (err.name === "AbortError") throw err;
      return null;
    }) : null,
    (reloadSite || changed) ? apiRequest("/api/site/info", { fresh: true }).catch(() => null) : null
  ]);
  setCloudSession(userRes.user || null, progress?.progress, userRes.featurePolicy || null);
  if (siteInfo) {
    appState.siteInfo = siteInfo;
    applySiteInfo(siteInfo, appState.isAdmin);
  }
  await syncUserCloudStateOnAuth(userRes.user || null, {
    onAppearanceChanged: () => applyAppearance(false, appearanceMenu),
    onEggsSynced: () => refreshAppearanceMenu(appearanceMenu)
  });
  renderUserMenu();
  updateWatcher.sync(appState.isAdmin);
};

const openAccountModal = (requireAdmin = false) => {
  userRegisterMode = false;
  requireAdminPrompt = requireAdmin;
  syncUserModalMode();
  document.getElementById("u-pass").value = "";
  document.getElementById("u-invite").value = "";
  const totpWrap = document.getElementById("u-totp-wrap");
  if (totpWrap) { totpWrap.hidden = true; document.getElementById("u-totp").value = ""; }
  userModal.hidden = false;
  document.getElementById("u-name").focus();
};

const VALID_ROUTES = new Set(Object.keys(ROUTE_TITLES));

const setFocusMode = (enabled, label = "", backRoute = "banks") => {
  document.body.classList.toggle("focus-mode", Boolean(enabled));
  if (focusBarLeft) focusBarLeft.hidden = !enabled;
  if (focusTitleEl && label) focusTitleEl.textContent = label;
  focusBackTarget = backRoute;
};

const syncShellMode = (nextRoute, params = {}) => {
  const loggedIn = Boolean(appState.isAdmin || getCloudUser());
  if (adminSubbar) {
    adminSubbar.hidden = !(appState.canAccessAdmin && ADMIN_ROUTES.has(nextRoute));
    adminSubbar.querySelectorAll("[data-super-only]").forEach((el) => { el.hidden = !appState.isAdmin; });
    adminSubbar.querySelectorAll("[data-scoped-only]").forEach((el) => { el.hidden = appState.isAdmin || !appState.isOrgManager; });
  }
  if (topAdminBtn) topAdminBtn.classList.toggle("active", ADMIN_ROUTES.has(nextRoute));
  if (nextRoute === "exams" && params.examId && loggedIn) setFocusMode(true, "在线考场", "exams");
  else setFocusMode(false);
};

let hasNavigatedOnce = false;
const preSyncRouteFromHash = () => {
  const { route: r } = parseHashLocation(location.hash, VALID_ROUTES);
  appMain.classList.toggle("practice-full", r === "practice");
  document.querySelectorAll("[data-route]").forEach((btn) => btn.classList.toggle("active", btn.dataset.route === r));
};
preSyncRouteFromHash();

const navigate = async (route, params = {}, { fromHash = false } = {}) => {
  const nextRoute = VALID_ROUTES.has(route) ? route : "banks";
  if (!(await runBeforeLeaveGuard(nextRoute, params))) {
    if (fromHash) {
      const stayHash = buildHashForRoute(appState.route, appState.routeParams);
      if (location.hash !== stayHash) history.replaceState(null, "", stayHash);
    }
    return;
  }
  if (params.bankId && appState.banks.some((b) => b.id === params.bankId)) {
    patchAppState({ activeBankId: params.bankId });
  }
  if (hasNavigatedOnce && nextRoute === appState.route && !Object.keys(params).length && !Object.keys(appState.routeParams || {}).length) {
    return;
  }
  const prevRoute = appState.route;
  const prevParamsKey = JSON.stringify(appState.routeParams || {});
  const nextParamsKey = JSON.stringify(params || {});
  hasNavigatedOnce = true;
  appState.route = nextRoute;
  appState.routeParams = params;
  appMain.classList.toggle("practice-full", nextRoute === "practice");
  if (nextRoute !== "practice") { cleanupActiveViewScope(); document.body.classList.remove("immersive-mode"); }
  if (!fromHash) {
    const targetHash = buildHashForRoute(nextRoute, { ...params, ...(nextRoute === "practice" && !params.bankId ? { bankId: appState.activeBankId } : {}) });
    if (location.hash !== targetHash) {
      if ((prevRoute !== nextRoute || prevParamsKey !== nextParamsKey) && hasNavigatedOnce) history.pushState(null, "", targetHash);
      else history.replaceState(null, "", targetHash);
    }
  }
  document.querySelectorAll("[data-route]").forEach((btn) => btn.classList.toggle("active", btn.dataset.route === nextRoute));
  const inLearningHub = ["learning", "stats", "ranking"].includes(nextRoute);
  document.getElementById("learning-nav-btn")?.classList.toggle("active", inLearningHub);
  document.getElementById("mobile-learning-tab")?.classList.toggle("active", inLearningHub);
  renderCurrentView();
};

const issueAdminWmTrace = (body) => apiRequest("/api/admin/watermark-traces/issue", { method: "POST", body: JSON.stringify(body), silent: true });
const syncCurrentWatermark = () => syncRouteSecurityWatermark({ siteInfo: appState.siteInfo, user: getCloudUser(), route: appState.route, canAccessAdmin: appState.canAccessAdmin, issueAdminTrace: issueAdminWmTrace });

const renderCurrentView = () => {
  syncShellMode(appState.route, appState.routeParams);
  syncCurrentWatermark();
  const ctx = {
    banks: appState.banks,
    subjects: appState.subjects,
    activeBankId: appState.activeBankId,
    isAdmin: appState.isAdmin,
    isOrgManager: appState.isOrgManager,
    canAccessAdmin: appState.canAccessAdmin,
    manageableOrgIds: appState.manageableOrgIds,
    isLoggedIn: Boolean(appState.isAdmin || getCloudUser()),
    siteInfo: appState.siteInfo,
    routeParams: appState.routeParams,
    onSelectBank: (id) => patchAppState({ activeBankId: id }),
    onNavigate: navigate,
    setFocusMode,
    onRefreshBanks: async () => { await refreshBanks(true); renderCurrentView(); },
    onRefreshBanksDataOnly: async () => { await refreshBanks(true); },
    onAuthChanged: async () => { await refreshAuth(); renderCurrentView(); },
    onSiteUpdated: (cfg) => { if (appState.siteInfo) { appState.siteInfo.siteConfig = cfg; applySiteInfo(appState.siteInfo); } },
    onRequireLogin: () => openAccountModal(true),
    onRequireUserLogin: () => openAccountModal(false),
    onOpenAi: openAiModal,
    onToggleTheme: () => { if (!appearanceMenu) return cycleTheme(); if (appearanceMenu.hidden) openAppearanceDrawer(appearanceMenu); else closeAppearanceDrawer(appearanceMenu); },
    adminSubbarActions,
    onUpdateProbeChanged: (probe) => updateWatcher.setProbe(probe)
  };

  cleanupActiveViewScope();
  if (adminSubbarActions) adminSubbarActions.innerHTML = "";
  const seq = ++routeRenderSeq;
  if (appState.siteInfo?.siteConfig?.allowGuestBrowse === false && !ctx.isLoggedIn && appState.route !== "about") {
    appMain.innerHTML = `<div class="panel empty-state"><strong style="font-size:1rem;">站点已开启仅登录访问</strong><p class="muted-text" style="margin:0;">管理员关闭了访客浏览，请先登录账号后查看题库与练习。</p><button type="button" id="guest-go-login" class="btn primary tiny">立即登录</button></div>`;
    appMain.querySelector("#guest-go-login")?.addEventListener("click", () => openAccountModal(false));
    return;
  }

  const loader = VIEW_LOADERS[appState.route] || VIEW_LOADERS.banks;
  loader()
    .then((renderFn) => {
      if (seq !== routeRenderSeq) return;
      renderFn(appMain, ctx);
    })
    .catch((err) => {
      if (seq !== routeRenderSeq) return;
      appMain.innerHTML = `<div class="qs-pane"><div class="qs-pane-body"><div class="empty-state"><strong>页面模块加载失败</strong><p class="muted-text" style="margin:0;">${escapeHtml(err?.message || "请检查网络后刷新重试")}</p></div></div></div>`;
    });
  ensureForceChangePasswordModal(getCloudUser(), {
    onChanged: async () => { await refreshAuth(true); renderCurrentView(); checkUnreadUpdates(); },
    onLogout: doLogout
  });
  syncUpdateRedDots(appState.siteInfo, getCloudUser());
};

const checkUnreadUpdates = () => maybeShowUnreadUpdatesModal(appState.siteInfo, getCloudUser(), {
  onOpenChangelog: () => openChangelogModal(appState.siteInfo, appState.isAdmin)
});

const doLogout = async () => {
  if (!(await runBeforeLeaveGuard("banks", {}))) return;
  userDropdownOpen = false;
  await Promise.all([
    apiRequest("/api/user/logout", { method: "POST" }).catch(() => {}),
    apiRequest("/api/auth/logout", { method: "POST" }).catch(() => {})
  ]);
  await refreshAuth(true);
  await refreshBanks(true);
  showToast("已退出账号");
  renderCurrentView();
};

const { openAiModal } = initAiConfigModal({ aiModal, onUpdated: renderUserMenu });

const syncUserModalMode = () => {
  const regMode = appState.registrationMode || "open";
  if (regMode === "closed") userRegisterMode = false;
  document.getElementById("user-modal-title").textContent = userRegisterMode
    ? "注册学员账号"
    : (requireAdminPrompt ? "管理员账号登录" : "账号登录");
  document.getElementById("user-modal-desc").textContent = requireAdminPrompt && !userRegisterMode
    ? "当前操作需要管理员权限，请使用管理员账号（如 admin）登录。"
    : "访客仅支持查看题库与搜题；登录后可刷题、考试与云端同步，管理员账号自动解锁建库、导题与发考权限。";
  document.getElementById("u-nick-wrap").hidden = !userRegisterMode;
  const needInvite = userRegisterMode && regMode === "invite";
  document.getElementById("u-invite-wrap").hidden = !needInvite;
  document.getElementById("u-invite").required = needInvite;
  document.getElementById("u-reg-closed-tip").hidden = regMode !== "closed";
  document.getElementById("u-toggle-mode").hidden = regMode === "closed";
  const regDisc = document.getElementById("u-reg-disclaimer");
  if (regDisc) regDisc.hidden = !userRegisterMode;
  document.getElementById("u-submit-btn").textContent = userRegisterMode ? "注册并登录" : "登录";
  document.getElementById("u-toggle-mode").textContent = userRegisterMode ? "已有账号？去登录" : "没有账号？去注册";
};

document.addEventListener("click", (e) => {
  const stabBtn = e.target.closest("[data-stats-tab]");
  if (stabBtn) {
    userDropdownOpen = false;
    const dd = document.getElementById("user-dropdown");
    if (dd) dd.hidden = true;
    return navigate("stats", { tab: stabBtn.dataset.statsTab });
  }
  const ltabBtn = e.target.closest("[data-learning-tab]");
  if (ltabBtn) {
    userDropdownOpen = false;
    const dd = document.getElementById("user-dropdown");
    if (dd) dd.hidden = true;
    return navigate("learning", { tab: ltabBtn.dataset.learningTab });
  }
  if (userDropdownOpen && !e.target.closest("#user-menu-wrap")) {
    userDropdownOpen = false;
    const dd = document.getElementById("user-dropdown");
    if (dd) dd.hidden = true;
  }
  if (appearanceMenu && !appearanceMenu.hidden && !e.target.closest("#appearance-menu") && !e.target.closest("#appearance-btn") && !e.target.closest("#btn-imm-theme")) {
    closeAppearanceDrawer(appearanceMenu);
  }
  const routeBtn = e.target.closest("[data-route]");
  if (routeBtn) {
    userDropdownOpen = false;
    const dd = document.getElementById("user-dropdown");
    if (dd) dd.hidden = true;
    closeAppearanceDrawer(appearanceMenu);
    navigate(routeBtn.dataset.route);
  }
});
const goHomeEl = document.getElementById("go-home");
goHomeEl.addEventListener("click", () => navigate("banks"));
goHomeEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate("banks"); }
});
focusBackBtn?.addEventListener("click", () => navigate(focusBackTarget));
document.getElementById("appearance-btn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  userDropdownOpen = false;
  const dd = document.getElementById("user-dropdown");
  if (dd) dd.hidden = true;
  if (!appearanceMenu) return;
  if (appearanceMenu.hidden) openAppearanceDrawer(appearanceMenu);
  else closeAppearanceDrawer(appearanceMenu);
});

document.getElementById("user-close").addEventListener("click", () => { userModal.hidden = true; });
document.getElementById("u-toggle-mode").addEventListener("click", () => {
  userRegisterMode = !userRegisterMode;
  if (userRegisterMode) requireAdminPrompt = false;
  syncUserModalMode();
});
const maybeAutoResumeActiveExam = async () => {
  try {
    const res = await apiRequest("/api/exams/active-session", { fresh: true, silent: true });
    const act = res?.activeSession;
    if (!act) return false;
    if (act.allowed) {
      showToast(`检测到进行中的考试「${act.examTitle}」，正在直达考场...`, "ok");
      await navigate("exams", { examId: act.examId, autoResume: !act.requiresCode });
      return true;
    }
    if (act.reason) showToast(`进行中的考试「${act.examTitle}」：${act.reason}`, "bad");
  } catch {}
  return false;
};

document.getElementById("user-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const submitBtn = document.getElementById("u-submit-btn");
  if (submitBtn?.disabled) return;
  if (submitBtn) submitBtn.disabled = true;
  const username = document.getElementById("u-name").value.trim();
  const password = document.getElementById("u-pass").value;
  try {
    if (userRegisterMode) {
      await apiRequest("/api/user/register", {
        method: "POST",
        body: JSON.stringify({ username, password, nickname: document.getElementById("u-nick").value.trim(), inviteCode: document.getElementById("u-invite").value.trim() })
      });
    } else {
      const totpCode = document.getElementById("u-totp")?.value.trim() || "";
      try {
        await apiRequest("/api/user/login", { method: "POST", body: JSON.stringify({ username, password, ...(totpCode ? { totpCode } : {}) }) });
      } catch (loginErr) {
        if (loginErr.data?.needTotp) { document.getElementById("u-totp-wrap").hidden = false; document.getElementById("u-totp")?.focus(); throw loginErr; }
        if (loginErr.status === 401 && username.toLowerCase() === "admin") await apiRequest("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) });
        else throw loginErr;
      }
    }
    await refreshAuth(true);
    await refreshBanks(true);
    userModal.hidden = true;
    showToast(appState.isAdmin ? "管理员登录成功" : "登录成功，已启用云端同步", "ok");
    if (!(await maybeAutoResumeActiveExam())) {
      renderCurrentView();
      checkUnreadUpdates();
      prefetchActiveBank();
    }
  } catch (err) { showToast(err.message, "bad"); }
  finally { if (submitBtn) submitBtn.disabled = false; }
});

const syncRouteFromHash = () => { const { route, params } = parseHashLocation(location.hash, VALID_ROUTES); navigate(route, params, { fromHash: true }); };

const bootstrap = async () => {
  window.addEventListener("qs-auth-session-changed", () => location.reload());
  initClientTelemetry(); initDiagnostics(); initSystemAndDisclaimerModals(); initGlobalModalDismiss(); initGlobalHelpers(); initNiceSelects();
  initUserCloudSync();
  initAppearanceControl(appearanceMenu); applyAppearance();
  initEasterEggs({ onSkinsUnlocked: () => refreshAppearanceMenu(appearanceMenu), onApplyTheme: () => applyAppearance(true, appearanceMenu) });
  const { route: initialRoute } = parseHashLocation(location.hash, VALID_ROUTES);
  const preloadView = (VIEW_LOADERS[initialRoute] || VIEW_LOADERS.banks)().catch(() => {});
  await refreshAuth(true);
  await refreshBanks();
  await preloadView;
  window.addEventListener("qs-site-info-refresh", async () => { await refreshSiteInfo(true); syncCurrentWatermark(); });
  window.addEventListener("hashchange", syncRouteFromHash);
  if (hasNavigatedOnce) renderCurrentView();
  else syncRouteFromHash();
  prefetchActiveBank();
  maybeOpenSetupWizard(appState.siteInfo, async () => { await refreshAuth(true); await refreshBanks(true); renderCurrentView(); });
  checkUnreadUpdates();
};

bootstrap().catch((err) => { appMain.innerHTML = `<div class="panel"><p class="muted-text">初始化失败：${escapeHtml(err.message)}</p></div>`; });
