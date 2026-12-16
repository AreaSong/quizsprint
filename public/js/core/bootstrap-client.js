/**
 * 前端首屏启动聚合与壳层预同步协调器。
 *
 * 职责：
 * - 维护 `as_qb_v2_shell_hint`（经 storage.js 写入），供 `theme-boot.js` 0ms 预同步管理子栏与专注态；
 * - 单次调用 `GET /api/bootstrap` 并行拉取全部启动核心载荷，回填 appState、云端会话与 SWR 缓存，
 *   彻底消除旧版 4 级串行瀑布（6~8 次请求 → 1 次请求）；异常时自动降级到原分接口。
 */
import { apiRequest, getGlobalSettings, primeApiCache, setApiSessionIdentity, setCloudSession } from "../api.js";
import { storageSet } from "./storage.js";
import { applySiteInfo } from "../features/shell/site-shell.js";
import { syncUserCloudStateOnAuth } from "../features/shell/user-sync.js";

const SHELL_HINT_KEY = "as_qb_v2_shell_hint";

/** 持久化非敏感壳层首帧提示（仅用于下次 F5 0ms 预留管理子栏/考场专注态，防布局跳动） */
export const saveShellBootHint = ({ loggedIn = false, canAccessAdmin = false } = {}) => {
  try {
    storageSet(SHELL_HINT_KEY, JSON.stringify({ loggedIn: Boolean(loggedIn), canAccessAdmin: Boolean(canAccessAdmin) }));
  } catch { /* ignore */ }
};

/** 清理首帧 CSS 预同步标记，交回正式路由与壳层类控制 */
export const clearBootDatasetAttrs = () => {
  if (typeof document === "undefined") return;
  const d = document.documentElement.dataset;
  delete d.bootRoute;
  delete d.bootLearning;
  delete d.bootImmersive;
  delete d.bootFocus;
  delete d.bootAdmin;
};

/** 判定初始路由是否处于刷题沉浸态（用于首帧专属骨架对齐 900px 无侧栏布局） */
export const isBootPracticeImmersive = (route) => {
  if (route !== "practice") return false;
  if (typeof document !== "undefined" && document.documentElement.dataset.bootImmersive === "1") return true;
  return Boolean(getGlobalSettings().immersive);
};

/** 将 `/api/bootstrap` 聚合响应灌入前端全局状态与 SWR 缓存 */
export const hydrateBootstrapState = async (boot, {
  appState,
  syncBankSelection,
  renderUserMenu,
  updateWatcher,
  onAppearanceChanged,
  onEggsSynced
}) => {
  const auth = boot.auth || {};
  const user = boot.user || null;
  const changed = setApiSessionIdentity(JSON.stringify([
    user?.id || "", Boolean(auth.admin), Boolean(auth.isOrgManager),
    [...(auth.directOrgIds || [])].sort(), [...(auth.manageableOrgIds || [])].sort()
  ]));
  appState.isAdmin = Boolean(auth.admin);
  appState.isOrgManager = Boolean(auth.isOrgManager);
  appState.canAccessAdmin = Boolean(auth.canAccessAdmin ?? auth.admin);
  appState.manageableOrgIds = auth.manageableOrgIds || [];
  appState.registrationMode = boot.registrationMode || "open";
  if (changed) setCloudSession(user, null, boot.featurePolicy || null);
  setCloudSession(user, boot.progress, boot.featurePolicy || null);
  if (boot.site) {
    appState.siteInfo = boot.site;
    applySiteInfo(boot.site, appState.isAdmin);
    primeApiCache("/api/site/info", boot.site);
  }

  if (Array.isArray(boot.banks)) {
    appState.banks = boot.banks;
    if (!boot.examLocked) primeApiCache("/api/banks", { code: 200, banks: boot.banks });
  }
  if (Array.isArray(boot.subjects)) {
    appState.subjects = boot.subjects;
    primeApiCache("/api/subjects", { code: 200, subjects: boot.subjects });
  }
  syncBankSelection();

  await syncUserCloudStateOnAuth(user, {
    preloadedEggs: boot.eggs,
    onAppearanceChanged,
    onEggsSynced
  });

  saveShellBootHint({
    loggedIn: Boolean(appState.isAdmin || user),
    canAccessAdmin: appState.canAccessAdmin
  });
  renderUserMenu();
  updateWatcher.sync(appState.isAdmin);
};

/** 单次聚合拉取首屏全部核心状态（异常自动回退分接口，确保向后兼容） */
export const fetchBootstrapPayload = async (fallbackRefresh) => {
  try {
    const boot = await apiRequest("/api/bootstrap", { silent: true });
    if (boot && boot.auth && boot.site) return { usedBootstrap: true, boot };
  } catch { /* 回退旧分接口链 */ }
  await fallbackRefresh();
  return { usedBootstrap: false, boot: null };
};
