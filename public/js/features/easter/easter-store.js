/**
 * 彩蛋轻量状态存储与快照原语（供首屏外观与云同步模块按需引用，避免将整份图鉴 UI 拖入关键启动路径）。
 */
import { storageGetJson, storageSetJson } from "../../core/storage.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

export const EGG_STORE_KEY = "as_qb_v2_eggs";
export const SKIN_UNLOCK_THRESHOLD = 5;
export const COLLECTOR_EGG_ID = "egg_collector";
export const ALL_EGG_IDS = Object.freeze([
  "streak_10", "streak_25", "streak_50", "perfect_exam", "wrong_5", "wrong_10",
  "comeback", "wrong_cleared", "score_60", "logo_tap", "search_cipher",
  "konami_skin", "night_owl", "muyu_108", "early_bird", "streak_days_7",
  "notes_10", "theme_explorer", "kbd_master", COLLECTOR_EGG_ID
]);

const migrateEggUnlockTimesToShanghai = (unlocked) => {
  const next = { ...unlocked };
  for (const [k, v] of Object.entries(next)) {
    const text = String(v || "").trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(text)) {
      const converted = formatShanghaiDateTime(`${text.replace(" ", "T")}:00Z`).slice(0, 16);
      if (converted) next[k] = converted;
    }
  }
  return next;
};

export const emptyEggStore = () => ({
  ownerUserId: "",
  unlocked: {},
  tzVersion: 1,
  skinsUnlocked: false,
  muyuCount: 0,
  lastNightNotice: ""
});

export const writeEggStore = (data) => {
  storageSetJson(EGG_STORE_KEY, data);
};

export const emitEggsChanged = () => {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("qs-eggs-changed"));
  }
};

export const readEggStore = () => {
  const raw = storageGetJson(EGG_STORE_KEY, null);
  if (raw && typeof raw === "object") {
    let unlocked = raw.unlocked && typeof raw.unlocked === "object" ? raw.unlocked : {};
    let tzVersion = Number(raw.tzVersion || 0);
    if (tzVersion < 1 && Object.keys(unlocked).length) {
      unlocked = migrateEggUnlockTimesToShanghai(unlocked);
      tzVersion = 1;
      writeEggStore({ ...raw, unlocked, tzVersion });
    }
    return {
      ownerUserId: String(raw.ownerUserId || ""),
      unlocked,
      tzVersion: Math.max(1, tzVersion),
      skinsUnlocked: Boolean(raw.skinsUnlocked),
      muyuCount: Math.max(0, Number(raw.muyuCount || 0)),
      lastNightNotice: String(raw.lastNightNotice || "")
    };
  }
  return emptyEggStore();
};

/** 计算当前收藏家段位信息 */
export const getCollectorRank = (snap) => {
  const n = snap.unlockedCount;
  const total = snap.totalCount;
  if (snap.legendSkinUnlocked || n >= total) {
    return { tier: "legend", icon: "💎", label: "传奇收藏家", nextHint: "已达成全图鉴最高荣誉！" };
  }
  if (n >= 10) {
    return { tier: "senior", icon: "🏅", label: "资深收藏家", nextHint: `再收集 ${total - 1 - n} 枚普通彩蛋即可唤醒「传奇收藏家」` };
  }
  if (n >= 5) {
    return { tier: "hunter", icon: "🔍", label: "彩蛋猎人", nextHint: `再收集 ${10 - n} 枚晋升「资深收藏家」（可挂上榜勋章）` };
  }
  if (n >= 1) {
    return { tier: "explorer", icon: "🌱", label: "彩蛋探索者", nextHint: `再收集 ${SKIN_UNLOCK_THRESHOLD - n} 枚解锁隐藏皮肤并晋升「彩蛋猎人」` };
  }
  return { tier: "none", icon: "🧭", label: "尚未启程", nextHint: "刷题、模拟考或探索页面即可发现隐藏彩蛋" };
};

export const getEggSnapshot = () => {
  const store = readEggStore();
  const count = ALL_EGG_IDS.filter((id) => Boolean(store.unlocked[id])).length;
  const legendSkinUnlocked = Boolean(store.unlocked[COLLECTOR_EGG_ID]);
  const snap = {
    ...store,
    unlockedCount: count,
    totalCount: ALL_EGG_IDS.length,
    skinsUnlocked: store.skinsUnlocked || Boolean(store.unlocked.konami_skin) || count >= SKIN_UNLOCK_THRESHOLD,
    legendSkinUnlocked
  };
  return { ...snap, collector: getCollectorRank(snap) };
};

export const hasUnlockedHiddenSkins = () => getEggSnapshot().skinsUnlocked;
export const hasUnlockedLegendSkin = () => getEggSnapshot().legendSkinUnlocked;
export const getNightNoticeDate = () => readEggStore().lastNightNotice;

export const markNightNoticeDate = (dateStr) => {
  const store = readEggStore();
  store.lastNightNotice = String(dateStr || "");
  writeEggStore(store);
  emitEggsChanged();
};

export const incrementMuyuCount = () => {
  const store = readEggStore();
  store.muyuCount = Math.max(0, Number(store.muyuCount || 0)) + 1;
  writeEggStore(store);
  emitEggsChanged();
  return store.muyuCount;
};

let skinsUnlockedHook = null;
let collectorReadyHook = null;
export const setSkinsUnlockedHook = (fn) => { skinsUnlockedHook = fn; };
export const setCollectorReadyHook = (fn) => { collectorReadyHook = fn; };
export const triggerSkinsUnlockedHook = () => { skinsUnlockedHook?.(); };
export const triggerCollectorReadyHook = () => { collectorReadyHook?.(); };

/** 写入后端合并后的权威彩蛋快照到本地 */
export const applyServerEggsSnapshot = (serverEggs, ownerUserId = "") => {
  if (!serverEggs || typeof serverEggs !== "object") return;
  const prev = readEggStore();
  const nextUnlocked = serverEggs.unlocked && typeof serverEggs.unlocked === "object" ? serverEggs.unlocked : {};
  const next = {
    ownerUserId: String(ownerUserId || prev.ownerUserId || ""),
    unlocked: nextUnlocked,
    tzVersion: 1,
    skinsUnlocked: Boolean(serverEggs.skinsUnlocked),
    muyuCount: Math.max(0, Number(serverEggs.muyuCount || 0)),
    lastNightNotice: String(serverEggs.lastNightNotice || "")
  };
  writeEggStore(next);
  if (next.skinsUnlocked || nextUnlocked[COLLECTOR_EGG_ID]) skinsUnlockedHook?.();
};

/** 账号退出登录时清理归属于云端账号的本地彩蛋缓存，防共用电脑串号 */
export const clearCloudEggsOnLogout = () => {
  const cur = readEggStore();
  if (cur.ownerUserId) writeEggStore(emptyEggStore());
};
