import { storageGet, storageSet } from "./storage.js";

/**
 * 全站轻状态中心与正式路由离场守卫（替代全局 window.__qsBeforeLeaveGuard 与散落状态）。
 */
export const appState = {
  route: "banks",
  routeParams: {},
  banks: [],
  subjects: [],
  activeBankId: storageGet("as_qb_active_bank", ""),
  isAdmin: false,
  isOrgManager: false,
  isSubjectManager: false,
  managedSubjectIds: [],
  canAccessAdmin: false,
  manageableOrgIds: [],
  registrationMode: "open",
  siteInfo: null
};

const listeners = new Set();
let beforeLeaveGuard = null;

export const subscribeAppState = (fn) => {
  if (typeof fn !== "function") return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export const patchAppState = (patch = {}) => {
  Object.assign(appState, patch);
  if (Object.prototype.hasOwnProperty.call(patch, "activeBankId")) {
    storageSet("as_qb_active_bank", appState.activeBankId || "");
  }
  for (const fn of listeners) {
    try { fn(appState, patch); } catch {}
  }
};

export const setBeforeLeaveGuard = (fn) => {
  beforeLeaveGuard = typeof fn === "function" ? fn : null;
};

export const clearBeforeLeaveGuard = (fn = null) => {
  if (!fn || beforeLeaveGuard === fn) beforeLeaveGuard = null;
};

export const runBeforeLeaveGuard = async (nextRoute, params = {}) => {
  if (typeof beforeLeaveGuard !== "function") return true;
  return Boolean(await beforeLeaveGuard(nextRoute, params));
};
