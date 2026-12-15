import { apiRequest, getCloudUser, getGlobalSettings, saveGlobalSettings } from "../../api.js";
import { applyServerEggsSnapshot, clearCloudEggsOnLogout, readEggStore } from "../easter/easter-catalog.js";

const PREF_SYNC_KEYS = [
  "theme", "accent", "customHue", "customSat", "ambient", "fontScale", "density", "eggMode",
  "autoPopupUpdates", "reciteMode", "reciteMask", "showAnalysis", "autoNext", "shuffleOptions", "strategy",
  "wrongClearStreak", "immersive", "asideCollapsed", "notesCollapsed", "asideWidth", "notesWidth"
];

let lastSyncedUserId = "";
let prefTimer = null;
let eggTimer = null;
let initialized = false;

/** 提取允许同步到云端档案的偏好字段 */
export const extractSyncablePrefs = (settings = {}) => {
  const out = {};
  for (const k of PREF_SYNC_KEYS) {
    if (settings[k] !== undefined) out[k] = settings[k];
  }
  return out;
};

const pushPreferencesToCloud = async (settings) => {
  if (!getCloudUser()) return;
  try {
    const res = await apiRequest("/api/user/profile", {
      method: "PUT",
      silent: true,
      body: JSON.stringify({ preferences: extractSyncablePrefs(settings) })
    });
    const cur = getCloudUser();
    if (cur && res?.user?.preferences) cur.preferences = res.user.preferences;
  } catch { /* 静默容错，不打扰正常操作 */ }
};

const pushEggsToCloud = async () => {
  const user = getCloudUser();
  if (!user) return;
  const local = readEggStore();
  if (local.ownerUserId && local.ownerUserId !== user.id) return;
  try {
    const res = await apiRequest("/api/user/eggs/sync", {
      method: "POST",
      silent: true,
      body: JSON.stringify({
        unlocked: local.unlocked,
        muyuCount: local.muyuCount,
        skinsUnlocked: local.skinsUnlocked,
        lastNightNotice: local.lastNightNotice
      })
    });
    if (res?.eggs) applyServerEggsSnapshot(res.eggs, user.id);
  } catch { /* ignore */ }
};

/** 初始化本地设置与彩蛋变更向云端的防抖同步监听器 */
export const initUserCloudSync = () => {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  window.addEventListener("qs-settings-saved", (e) => {
    if (!getCloudUser()) return;
    const next = e.detail || getGlobalSettings();
    clearTimeout(prefTimer);
    prefTimer = setTimeout(() => pushPreferencesToCloud(next), 450);
  });
  window.addEventListener("qs-eggs-changed", () => {
    if (!getCloudUser()) return;
    clearTimeout(eggTimer);
    eggTimer = setTimeout(pushEggsToCloud, 400);
  });
};

/** 登录或初始化鉴权完成后执行一次云端偏好与彩蛋并集同步 */
export const syncUserCloudStateOnAuth = async (user, { onAppearanceChanged, onEggsSynced } = {}) => {
  if (!user) {
    if (lastSyncedUserId) clearCloudEggsOnLogout();
    lastSyncedUserId = "";
    onEggsSynced?.();
    onAppearanceChanged?.();
    return;
  }
  if (lastSyncedUserId === user.id) return;
  lastSyncedUserId = user.id;

  // 1. 先同步彩蛋（决定隐藏/传奇皮肤是否已解锁）
  const localEggs = readEggStore();
  const canMergeLocal = !localEggs.ownerUserId || localEggs.ownerUserId === user.id;
  try {
    const res = canMergeLocal
      ? await apiRequest("/api/user/eggs/sync", {
          method: "POST",
          silent: true,
          body: JSON.stringify({
            unlocked: localEggs.unlocked,
            muyuCount: localEggs.muyuCount,
            skinsUnlocked: localEggs.skinsUnlocked,
            lastNightNotice: localEggs.lastNightNotice
          })
        })
      : await apiRequest("/api/user/eggs", { fresh: true, silent: true });
    if (res?.eggs) applyServerEggsSnapshot(res.eggs, user.id);
  } catch { /* ignore */ }
  onEggsSynced?.();

  // 2. 再同步外观与个人偏好设置
  const remotePrefs = user.preferences && typeof user.preferences === "object" ? user.preferences : {};
  if (Object.keys(remotePrefs).length > 0) {
    const merged = { ...getGlobalSettings(), ...remotePrefs };
    saveGlobalSettings(merged, { skipCloud: true });
    onAppearanceChanged?.();
  } else {
    await pushPreferencesToCloud(getGlobalSettings());
  }
};
