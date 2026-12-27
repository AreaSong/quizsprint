import { initAuthModal } from "./features/shell/auth-modal.js";
import { apiRequest, escapeHtml, fetchBankQuestionsSafe, getCloudUser, getGlobalSettings, setApiSessionIdentity, setCloudSession, showToast } from "./api.js";
import { applyAppearance, closeAppearanceDrawer, cycleTheme, initAppearanceControl, openAppearanceDrawer, refreshAppearanceMenu } from "./features/appearance/appearance.js";
import { initClientTelemetry, syncRouteSecurityWatermark } from "./core/client-telemetry.js";
import { initClientRum } from "./core/client-rum.js";
import { initGlobalModalDismiss } from "./ui/dialog.js";
import { bindFloatingDismiss } from "./ui/floating.js";
import { animateOutAndHide, showAnimated, triggerOneShotAnimation } from "./ui/motion.js";
import { initNativeControlEnhancers } from "./ui/native-controls.js";
import { applyContentReveal, crossFadeOutSkeleton, mountRouteSkeleton } from "./ui/skeleton.js";
import { notifyPopoverOpen, scrollActiveTabsIntoView } from "./ui/surfaces.js";
import { buildHashForRoute, initGlobalHelpers, parseHashLocation } from "./core/router-helper.js";
import { applySiteInfo, ensureForceChangePasswordModal, maybeOpenSetupWizard, openChangelogModal } from "./features/shell/site-shell.js";
import { initTopbarEnhancements, renderTopbarUserMenu, syncAdminSubbarMode, syncTopbarNavigation } from "./features/shell/topbar-shell.js";
import { initServiceUnavailableMonitor, maybeRenderMaintenanceGate } from "./features/shell/service-status-overlay.js";
import { createAdminUpdateWatcher, initSystemAndDisclaimerModals } from "./features/shell/system-modal.js";
import { maybeShowUnreadUpdatesModal, syncUpdateRedDots } from "./features/shell/update-notice.js";
import { initUserCloudSync, syncUserCloudStateOnAuth } from "./features/shell/user-sync.js";
import { initMobileTabbar } from "./features/shell/mobile-tabbar.js";
import { appState, patchAppState, runBeforeLeaveGuard } from "./core/store.js";
import { ADMIN_ROUTES, VALID_ROUTES, VIEW_LOADERS } from "./core/route-registry.js";
import { cleanupActiveViewScope } from "./core/view-host.js";
import { startSessionHeartbeat } from "./core/session-heartbeat.js";
import { buildRouteSkeletonParams, clearBootDatasetAttrs, fetchBootstrapPayload, hydrateBootstrapState, maybeAutoResumeActiveExam, saveShellBootHint, scheduleIdleTask } from "./core/bootstrap-client.js";

let routeRenderSeq = 0;
const navHistory = [];
let currentTrackedHash = "";
let poppingHistory = false;
const topBackBtn = document.getElementById("top-back-btn");
const syncTopBackBtn = () => {
  if (!topBackBtn) return;
  const canBack = navHistory.length > 0;
  topBackBtn.disabled = !canBack;
  topBackBtn.title = canBack ? "返回上一页" : "暂无上一页记录";
};

const appMain = document.getElementById("app-main");
const topAdminBtn = document.getElementById("top-admin-btn");
const adminSubbar = document.getElementById("admin-subbar");
const adminSidebar = document.getElementById("admin-sidebar");
const adminSubbarActions = document.getElementById("admin-subbar-actions");
const focusBarLeft = document.getElementById("focus-bar-left");
const focusTitleEl = document.getElementById("focus-title");
const focusBackBtn = document.getElementById("focus-back-btn");
const appearanceMenu = document.getElementById("appearance-menu");
const userMenuWrap = document.getElementById("user-menu-wrap");
const userModal = document.getElementById("user-modal");
const aiModal = document.getElementById("ai-modal");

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

const renderUserMenu = () => renderTopbarUserMenu({
  userMenuWrap,
  topAdminBtn,
  appState,
  getDropdownOpen: () => userDropdownOpen,
  setDropdownOpen: (v) => { userDropdownOpen = Boolean(v); },
  onOpenAccount: (adminOnly) => openAccountModal(adminOnly),
  onOpenAi: openAiModal,
  onJoinByCode: async () => {
    const { buildCourseItems, openJoinByCodeDialog } = await import("./views/banks/banks-square-actions.js");
    const allCourses = buildCourseItems(appState.subjects || [], appState.banks || []);
    openJoinByCodeDialog({ allCourses, isLoggedIn: Boolean(appState.isAdmin || getCloudUser()), onRequireUserLogin: () => openAccountModal(false), onRefreshBanks: async () => { await refreshBanks(true); renderCurrentView(); } });
  },
  onNavigate: navigate,
  onOpenDiagnostics: openDiagnosticsLazy,
  onLogout: doLogout
});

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
  const [adminRes, userRes, prefetchedSite] = await Promise.all([
    apiRequest("/api/auth/me"),
    apiRequest("/api/user/me"),
    reloadSite ? apiRequest("/api/site/info", { fresh: true }).catch(() => null) : null
  ]);
  const changed = setApiSessionIdentity(JSON.stringify([
    userRes.user?.id || "", Boolean(adminRes.admin), Boolean(adminRes.isOrgManager),
    [...(adminRes.directOrgIds || [])].sort(), [...(adminRes.manageableOrgIds || [])].sort()
  ]));
  if (changed) appState.siteInfo = null;
  appState.isAdmin = Boolean(adminRes.admin);
  appState.isOrgManager = Boolean(adminRes.isOrgManager);
  appState.isSubjectManager = Boolean(adminRes.isSubjectManager);
  appState.managedSubjectIds = adminRes.managedSubjectIds || [];
  appState.canAccessAdmin = Boolean(adminRes.canAccessAdmin ?? adminRes.admin);
  appState.manageableOrgIds = adminRes.manageableOrgIds || [];
  appState.registrationMode = userRes.registrationMode || "open";
  if (prefetchedSite && !changed) appState.siteInfo = prefetchedSite;
  applySiteInfo(appState.siteInfo, appState.isAdmin);
  if (changed) setCloudSession(userRes.user || null, null, userRes.featurePolicy || null);
  const [progress, siteInfo] = await Promise.all([
    userRes.user ? apiRequest("/api/user/progress").catch((err) => {
      if (err.name === "AbortError") throw err;
      return null;
    }) : null,
    ((reloadSite && !prefetchedSite) || changed) ? apiRequest("/api/site/info", { fresh: true }).catch(() => null) : null,
    syncUserCloudStateOnAuth(userRes.user || null, {
      onAppearanceChanged: () => applyAppearance(false, appearanceMenu),
      onEggsSynced: () => refreshAppearanceMenu(appearanceMenu)
    })
  ]);
  setCloudSession(userRes.user || null, progress?.progress, userRes.featurePolicy || null);
  if (siteInfo) {
    appState.siteInfo = siteInfo;
    applySiteInfo(siteInfo, appState.isAdmin);
  }
  saveShellBootHint({
    loggedIn: Boolean(appState.isAdmin || userRes.user),
    canAccessAdmin: appState.canAccessAdmin,
    isAdmin: appState.isAdmin
  });
  renderUserMenu();
  updateWatcher.sync(appState.isAdmin);
};

const setFocusMode = (enabled, label = "", backRoute = "banks") => {
  document.body.classList.toggle("focus-mode", Boolean(enabled));
  if (focusBarLeft) focusBarLeft.hidden = !enabled;
  if (focusTitleEl && label) focusTitleEl.textContent = label;
  focusBackTarget = backRoute;
};

const syncShellMode = (nextRoute, params = {}) => {
  const loggedIn = Boolean(appState.isAdmin || getCloudUser());
  syncTopbarNavigation({ loggedIn, route: nextRoute, siteInfo: appState.siteInfo, isAdmin: appState.isAdmin });
  const curHash = location.hash || buildHashForRoute(nextRoute, params);
  if (!poppingHistory && currentTrackedHash && currentTrackedHash !== curHash) {
    navHistory.push(currentTrackedHash);
    if (navHistory.length > 30) navHistory.shift();
  }
  poppingHistory = false;
  currentTrackedHash = curHash;
  syncTopBackBtn();
  const inAdminShell = Boolean(appState.canAccessAdmin && (ADMIN_ROUTES.has(nextRoute) || ((nextRoute === "exams" || nextRoute === "ranking") && params.admin === "1") || nextRoute === "todo"));
  document.body.classList.toggle("qs-admin-shell", inAdminShell);
  if (adminSidebar) adminSidebar.hidden = !inAdminShell;
  if (adminSubbar) {
    adminSubbar.hidden = !inAdminShell;
    syncAdminSubbarMode({
      adminSubbar,
      adminSidebar,
      isAdmin: appState.isAdmin,
      isOrgManager: appState.isOrgManager,
      isSubjectManager: appState.isSubjectManager,
      nextRoute,
      routeParams: params
    });
  }
  if (topAdminBtn) topAdminBtn.classList.toggle("active", inAdminShell);
  if (nextRoute === "exams" && params.examId && loggedIn) setFocusMode(true, "在线考场", "exams");
  else setFocusMode(false);
};

let hasNavigatedOnce = false;
const preSyncRouteFromHash = () => {
  if (document.documentElement.dataset.qsMaint === "1") return;
  const { route: r, params } = parseHashLocation(location.hash, VALID_ROUTES);
  appMain.classList.toggle("practice-full", r === "practice");
  document.querySelectorAll("[data-route]").forEach((btn) => btn.classList.toggle("active", btn.dataset.route === r));
  const inLearningHub = ["learning", "exams", "stats", "ranking"].includes(r);
  document.getElementById("learning-nav-btn")?.classList.toggle("active", inLearningHub);
  document.getElementById("mobile-learning-tab")?.classList.toggle("active", inLearningHub);
  if (!appMain.children.length) {
    mountRouteSkeleton(appMain, r, buildRouteSkeletonParams(r, params, { isBoot: true }));
  }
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
  const inLearningHub = ["learning", "stats"].includes(nextRoute) || ((nextRoute === "exams" || nextRoute === "ranking") && params.admin !== "1");
  document.getElementById("learning-nav-btn")?.classList.toggle("active", inLearningHub);
  document.getElementById("mobile-learning-tab")?.classList.toggle("active", inLearningHub);
  window.dispatchEvent(new CustomEvent("qs:route-changed", { detail: { route: nextRoute, params } }));
  renderCurrentView();
};

const issueAdminWmTrace = (body) => apiRequest("/api/admin/watermark-traces/issue", { method: "POST", body: JSON.stringify(body), silent: true });
const syncCurrentWatermark = () => syncRouteSecurityWatermark({ siteInfo: appState.siteInfo, user: getCloudUser(), route: appState.route, canAccessAdmin: appState.canAccessAdmin, issueAdminTrace: issueAdminWmTrace });

const renderCurrentView = () => {
  syncShellMode(appState.route, appState.routeParams);
  if (appState.route === "practice") {
    const canImm = Boolean((appState.isAdmin || getCloudUser()) && appState.routeParams?.mode !== "exam" && getGlobalSettings().immersive);
    document.body.classList.toggle("immersive-mode", canImm);
  }
  clearBootDatasetAttrs();
  syncCurrentWatermark();
  const ctx = {
    banks: appState.banks,
    subjects: appState.subjects,
    activeBankId: appState.activeBankId,
    isAdmin: appState.isAdmin,
    isOrgManager: appState.isOrgManager,
    isSubjectManager: appState.isSubjectManager,
    managedSubjectIds: appState.managedSubjectIds,
    canAccessAdmin: appState.canAccessAdmin,
    manageableOrgIds: appState.manageableOrgIds,
    isLoggedIn: Boolean(appState.isAdmin || getCloudUser()),
    siteInfo: appState.siteInfo,
    routeParams: appState.routeParams,
    onSelectBank: (id) => patchAppState({ activeBankId: id }),
    onNavigate: navigate,
    setFocusMode,
    onRefreshBanks: async () => { await refreshBanks(true); renderCurrentView(); },
    onRefreshBanksDataOnly: async () => { await refreshBanks(true); return { banks: appState.banks, subjects: appState.subjects }; },
    onAuthChanged: async () => { await refreshAuth(); renderCurrentView(); },
    onSiteUpdated: (cfg) => { if (appState.siteInfo) { appState.siteInfo.siteConfig = cfg; applySiteInfo(appState.siteInfo); } },
    onRequireLogin: () => openAccountModal(true),
    onRequireUserLogin: () => openAccountModal(false),
    onOpenAi: openAiModal,
    onToggleTheme: () => { if (!appearanceMenu) return cycleTheme(); if (appearanceMenu.hidden || appearanceMenu.classList.contains("is-leaving")) openAppearanceDrawer(appearanceMenu); else closeAppearanceDrawer(appearanceMenu); },
    adminSubbarActions: null,
    onUpdateProbeChanged: (probe) => updateWatcher.setProbe(probe)
  };

  cleanupActiveViewScope();
  if (adminSubbarActions) adminSubbarActions.innerHTML = "";
  const seq = ++routeRenderSeq;
  if (maybeRenderMaintenanceGate(appMain, appState, { onAdminLogin: () => openAccountModal(true), onRecovered: async () => { await refreshAuth(true); await refreshBanks(true); renderCurrentView(); } })) return;
  if (appState.siteInfo?.siteConfig?.allowGuestBrowse === false && !ctx.isLoggedIn && !["about", "docs", "legal"].includes(appState.route)) {
    appMain.innerHTML = `<div class="panel empty-state"><strong style="font-size:1rem;">站点已开启仅登录访问</strong><p class="muted-text" style="margin:0;">管理员关闭了访客浏览，请先登录账号后查看题库与练习。</p><button type="button" id="guest-go-login" class="btn primary tiny">立即登录</button></div>`;
    appMain.querySelector("#guest-go-login")?.addEventListener("click", () => openAccountModal(false));
    return;
  }

  const targetRoute = appState.route;
  const skParams = buildRouteSkeletonParams(targetRoute, appState.routeParams);
  appMain.querySelectorAll(":scope > .qs-sk-stage.is-leaving-overlay").forEach((n) => n.remove());
  let activeSkStage = appMain.querySelector(":scope > .qs-sk-stage:not(.is-leaving-overlay)");
  if (activeSkStage && activeSkStage.dataset.qsSkeleton !== targetRoute) {
    activeSkStage = mountRouteSkeleton(appMain, targetRoute, skParams);
  }
  let showedSkeleton = Boolean(activeSkStage);
  const staleMarker = `stale-${seq}`;
  if (!showedSkeleton && appMain.firstElementChild) {
    appMain.firstElementChild.dataset.qsStaleSeq = staleMarker;
  }
  const canShowDelayedSkeleton = () => {
    if (seq !== routeRenderSeq) return false;
    if (!appMain.firstElementChild) return true;
    return appMain.firstElementChild.dataset.qsStaleSeq === staleMarker;
  };
  let skTimer = showedSkeleton ? null : setTimeout(() => {
    skTimer = null;
    if (!canShowDelayedSkeleton()) return;
    showedSkeleton = true;
    activeSkStage = mountRouteSkeleton(appMain, targetRoute, skParams);
  }, 60);
  const clearSkTimer = () => { if (skTimer) { clearTimeout(skTimer); skTimer = null; } };

  const loader = VIEW_LOADERS[targetRoute] || VIEW_LOADERS.banks;
  loader()
    .then((renderFn) => {
      if (seq !== routeRenderSeq) { clearSkTimer(); return; }
      const ret = renderFn(appMain, ctx);
      const paintedSync = !canShowDelayedSkeleton() && !appMain.querySelector(":scope > .qs-sk-stage:not(.is-leaving-overlay)");
      if (paintedSync) clearSkTimer();
      return Promise.resolve(ret).finally(() => {
        clearSkTimer();
        if (seq !== routeRenderSeq) return;
        scrollActiveTabsIntoView(document);
        if (showedSkeleton && !appMain.querySelector(":scope > .qs-sk-stage:not(.is-leaving-overlay)")) {
          if (activeSkStage) crossFadeOutSkeleton(appMain, activeSkStage);
          else applyContentReveal(appMain);
        } else if (!showedSkeleton && appMain.firstElementChild) {
          triggerOneShotAnimation(appMain.firstElementChild, "qs-route-soft-in", { timeoutMs: 150 });
        }
      });
    })
    .catch((err) => {
      clearSkTimer();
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
  const authOnlyRoutes = new Set(["account", "learning", "stats", "ranking", "messages", "todo", ...ADMIN_ROUTES]);
  if (authOnlyRoutes.has(appState.route)) navigate("home");
  else renderCurrentView();
};

let aiModalCtrl = null;
const openAiModal = () => {
  if (aiModalCtrl) { aiModalCtrl.openAiModal(); return; }
  void import("./features/ai/ai-modal.js").then(({ initAiConfigModal }) => {
    if (!aiModalCtrl) aiModalCtrl = initAiConfigModal({ aiModal, onUpdated: renderUserMenu });
    aiModalCtrl.openAiModal();
  });
};
const openDiagnosticsLazy = () => { void import("./features/shell/diagnostics.js").then((m) => { m.initDiagnostics(); m.openDiagnosticsModal(); }); };

const closeUserDropdown = () => { userDropdownOpen = false; animateOutAndHide(document.getElementById("user-dropdown"), { timeoutMs: 120 }); };

document.addEventListener("click", (e) => {
  if (e.target.closest("#top-msg-btn") && !getCloudUser()) {
    e.stopPropagation();
    showToast("请先登录账号查看站内消息", "info");
    return openAccountModal(false);
  }
  if (e.target.closest("#top-back-btn")) {
    const prevHash = navHistory.pop();
    if (!prevHash) return;
    closeUserDropdown(); closeAppearanceDrawer(appearanceMenu);
    poppingHistory = true;
    syncTopBackBtn();
    const { route: prevR, params: prevP } = parseHashLocation(prevHash, VALID_ROUTES);
    return navigate(prevR, prevP);
  }
  const stabBtn = e.target.closest("[data-stats-tab]");
  if (stabBtn) { closeUserDropdown(); return navigate("stats", { tab: stabBtn.dataset.statsTab }); }
  const ltabBtn = e.target.closest("[data-learning-tab]");
  if (ltabBtn) { closeUserDropdown(); return navigate("learning", { tab: ltabBtn.dataset.learningTab }); }
  const routeBtn = e.target.closest("[data-route]");
  if (routeBtn) { closeUserDropdown(); closeAppearanceDrawer(appearanceMenu); navigate(routeBtn.dataset.route); }
  if (e.target.closest(".qs-tab-btn, .learn-top-tab, .admin-sub-btn")) scrollActiveTabsIntoView(document);
});
bindFloatingDismiss({
  isOpen: () => userDropdownOpen,
  getPopover: () => document.getElementById("user-dropdown"),
  getAnchor: () => userMenuWrap,
  onClose: closeUserDropdown,
  scroll: false, resize: false
});
bindFloatingDismiss({
  isOpen: () => Boolean(appearanceMenu && !appearanceMenu.hidden && !appearanceMenu.classList.contains("is-leaving")),
  getPopover: () => appearanceMenu,
  isInside: (t) => Boolean(t instanceof Element && (t.closest("#appearance-btn") || t.closest("#btn-imm-theme"))),
  onClose: () => closeAppearanceDrawer(appearanceMenu),
  scroll: false, resize: false
});
const goHomeEl = document.getElementById("go-home");
goHomeEl.addEventListener("click", () => navigate("home"));
goHomeEl.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate("home"); } });
focusBackBtn?.addEventListener("click", () => navigate(focusBackTarget));
document.getElementById("appearance-btn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  closeUserDropdown();
  if (!appearanceMenu) return;
  if (appearanceMenu.hidden || appearanceMenu.classList.contains("is-leaving")) openAppearanceDrawer(appearanceMenu);
  else closeAppearanceDrawer(appearanceMenu);
});

const { openAccountModal } = initAuthModal({
  userModal,
  onAfterLogin: async () => {
    await refreshAuth(true); await refreshBanks(true);
    showToast(appState.isAdmin ? "管理员登录成功" : "登录成功，已启用云端同步", "ok");
    if (!(await maybeAutoResumeActiveExam(navigate))) {
      renderCurrentView();
      checkUnreadUpdates(); prefetchActiveBank();
    }
  }
});

const syncRouteFromHash = () => { const { route, params } = parseHashLocation(location.hash, VALID_ROUTES, "home"); navigate(route, params, { fromHash: true }); };

const bootstrap = async () => {
  window.addEventListener("qs-auth-session-changed", () => location.reload());
  initClientTelemetry(); initClientRum(); startSessionHeartbeat(); initSystemAndDisclaimerModals(); initGlobalModalDismiss(); initGlobalHelpers(); initNativeControlEnhancers(); initTopbarEnhancements({ onNavigate: navigate });
  initServiceUnavailableMonitor({
    getState: () => appState,
    onMaintenanceTriggered: (d) => {
      if (!appState.siteInfo) appState.siteInfo = { securityPublic: {} };
      appState.siteInfo.securityPublic = { ...(appState.siteInfo.securityPublic || {}), maintenance: { enabled: true, readonly: false, title: d?.title || "系统正在升级维护", message: d?.msg || "系统正在维护升级，请稍后再试", eta: d?.eta || "", startedAt: d?.startedAt || "" } };
      applySiteInfo(appState.siteInfo, appState.isAdmin); renderCurrentView();
    },
    onRecovered: async ({ upgraded } = {}) => { if (upgraded && !document.body.classList.contains("focus-mode")) return location.reload(); await refreshSiteInfo(true); renderCurrentView(); }
  });
  initMobileTabbar({ onSelectRoute: (route) => navigate(route) });
  initUserCloudSync();
  initAppearanceControl(appearanceMenu);
  const diagBtn = document.getElementById("app-diag-btn");
  if (diagBtn) diagBtn.onclick = openDiagnosticsLazy;
  scheduleIdleTask(() => {
    void import("./features/shell/diagnostics.js").then((m) => m.initDiagnostics()).catch(() => {});
    void import("./features/easter/easter-eggs.js").then((m) => m.initEasterEggs({ onSkinsUnlocked: () => refreshAppearanceMenu(appearanceMenu), onApplyTheme: () => applyAppearance(true, appearanceMenu) })).catch(() => {});
  }, 300);

  const { route: initialRoute } = parseHashLocation(location.hash, VALID_ROUTES, "home");
  // 首屏视图模块按需加载与 /api/bootstrap 单次聚合请求完全并行，彻底消除 4 级串行启动瀑布
  const preloadView = (VIEW_LOADERS[initialRoute] || VIEW_LOADERS.banks)().catch(() => {});
  const bootTask = fetchBootstrapPayload(async () => {
    await refreshAuth(true);
    await refreshBanks();
  });
  const [{ usedBootstrap, boot }] = await Promise.all([bootTask, preloadView]);
  if (usedBootstrap && boot) {
    await hydrateBootstrapState(boot, {
      appState,
      syncBankSelection,
      renderUserMenu,
      updateWatcher,
      onAppearanceChanged: () => applyAppearance(false, appearanceMenu),
      onEggsSynced: () => refreshAppearanceMenu(appearanceMenu)
    });
  }
  window.addEventListener("qs-site-info-refresh", async () => { await refreshSiteInfo(true); syncCurrentWatermark(); });
  window.addEventListener("hashchange", syncRouteFromHash);
  if (hasNavigatedOnce) renderCurrentView();
  else syncRouteFromHash();
  prefetchActiveBank();
  maybeOpenSetupWizard(appState.siteInfo, async () => { await refreshAuth(true); await refreshBanks(true); renderCurrentView(); });
  checkUnreadUpdates();
};

bootstrap().catch((err) => {
  clearBootDatasetAttrs();
  window.dispatchEvent(new CustomEvent("qs:service-unavailable", { detail: { status: Number(err?.status || 503), data: { msg: err?.message || "服务暂时不可用，正在自动重试连接…" } } }));
  appMain.innerHTML = `<div class="panel"><p class="muted-text">初始化失败：${escapeHtml(err.message)}</p></div>`;
});
