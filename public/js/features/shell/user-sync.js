import { apiRequest, getCloudUser, getGlobalSettings, saveGlobalSettings } from "../../api.js";
import { applyServerEggsSnapshot, clearCloudEggsOnLogout, readEggStore } from "../easter/easter-store.js";

const PREF_SYNC_KEYS = [
  "theme", "accent", "customHue", "customSat", "ambient", "fontScale", "density", "eggMode", "reducedMotion",
  "autoPopupUpdates", "showUpdateDot", "reciteMode", "reciteMask", "showAnalysis", "autoNext", "shuffleOptions", "strategy",
  "wrongClearStreak", "immersive", "asideCollapsed", "notesCollapsed", "asideWidth", "notesWidth", "joinedBankIds", "squareLeftPct", "squareMidPct"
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

const hasUnsyncedLocalEggs = (local, remote) => {
  if (!local || typeof local !== "object") return false;
  const rUnl = remote?.unlocked && typeof remote.unlocked === "object" ? remote.unlocked : {};
  const lUnl = local.unlocked && typeof local.unlocked === "object" ? local.unlocked : {};
  for (const k of Object.keys(lUnl)) {
    if (!rUnl[k]) return true;
  }
  const rSkins = new Set(Array.isArray(remote?.skinsUnlocked) ? remote.skinsUnlocked : []);
  if (Array.isArray(local.skinsUnlocked) && local.skinsUnlocked.some((s) => !rSkins.has(s))) return true;
  return Number(local.muyuCount || 0) > Number(remote?.muyuCount || 0);
};

/** 登录或初始化鉴权完成后执行一次云端偏好与彩蛋并集同步（支持复用 /api/bootstrap 预载彩蛋，零额外阻塞） */
export const syncUserCloudStateOnAuth = async (user, { onAppearanceChanged, onEggsSynced, preloadedEggs = undefined } = {}) => {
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
  if (preloadedEggs !== undefined && preloadedEggs !== null) {
    const needsMergePush = canMergeLocal && hasUnsyncedLocalEggs(localEggs, preloadedEggs);
    applyServerEggsSnapshot(preloadedEggs, user.id);
    if (needsMergePush) {
      // 将本地增量在后台合并上报，不阻塞首屏渲染
      void apiRequest("/api/user/eggs/sync", {
        method: "POST",
        silent: true,
        body: JSON.stringify({
          unlocked: localEggs.unlocked,
          muyuCount: localEggs.muyuCount,
          skinsUnlocked: localEggs.skinsUnlocked,
          lastNightNotice: localEggs.lastNightNotice
        })
      }).then((res) => {
        if (res?.eggs) {
          applyServerEggsSnapshot(res.eggs, user.id);
          onEggsSynced?.();
        }
      }).catch(() => {});
    }
  } else {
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
  }
  onEggsSynced?.();

  // 2. 再同步外观与个人偏好设置（远端为空时异步回写，不阻塞首屏）
  const remotePrefs = user.preferences && typeof user.preferences === "object" ? user.preferences : {};
  if (Object.keys(remotePrefs).length > 0) {
    const merged = { ...getGlobalSettings(), ...remotePrefs };
    saveGlobalSettings(merged, { skipCloud: true });
    onAppearanceChanged?.();
  } else {
    void pushPreferencesToCloud(getGlobalSettings());
  }
};
