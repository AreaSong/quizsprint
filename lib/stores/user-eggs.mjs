import fs from "node:fs";
import path from "node:path";
import { getDb } from "../core/db.mjs";
import { formatShanghaiDateTime } from "../core/shanghai-time.mjs";

export const BASE_EGG_IDS = [
  "streak_10",
  "streak_25",
  "streak_50",
  "perfect_exam",
  "wrong_5",
  "wrong_10",
  "comeback",
  "wrong_cleared",
  "score_60",
  "logo_tap",
  "search_cipher",
  "konami_skin",
  "night_owl",
  "muyu_108",
  "early_bird",
  "streak_days_7",
  "notes_10",
  "theme_explorer",
  "kbd_master"
];

export const COLLECTOR_EGG_ID = "egg_collector";
export const ALL_EGG_IDS = [...BASE_EGG_IDS, COLLECTOR_EGG_ID];
const VALID_EGG_SET = new Set(ALL_EGG_IDS);
const SKIN_UNLOCK_THRESHOLD = 5;

const ALLOWED_THEMES = new Set([
  "auto", "light", "bay", "leaf", "coral", "emerald", "plum", "brick", "citrus", "peacock",
  "mist", "paper", "sage", "midnight", "deep-emerald", "dark", "chalkboard", "terminal", "gilded"
]);
const ALLOWED_ACCENTS = new Set([
  "theme", "indigo", "cyan", "emerald", "amber", "rose", "violet", "crimson", "slate", "custom"
]);
const ALLOWED_AMBIENTS = new Set(["soft", "flat"]);
const ALLOWED_SCALES = new Set(["compact", "normal", "large"]);
const ALLOWED_DENSITIES = new Set(["compact", "normal", "relaxed"]);
const ALLOWED_EGG_MODES = new Set(["full", "visual", "off"]);

const safeJsonParse = (raw, fallback = {}) => {
  if (raw && typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(String(raw || ""));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
};

const nowMinute = () => formatShanghaiDateTime(new Date()).slice(0, 16);

const normalizeEggMinute = (val) => {
  const s = String(val || "").trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) return s;
  return nowMinute();
};

/** 依据解锁数计算收藏家段位 */
export const getCollectorRankMeta = (unlockedCount, totalCount = ALL_EGG_IDS.length, hasCollector = false) => {
  if (hasCollector || unlockedCount >= totalCount) {
    return { tier: "legend", icon: "💎", label: "传奇收藏家", unlockedCount, totalCount };
  }
  if (unlockedCount >= 10) {
    return { tier: "senior", icon: "🏅", label: "资深收藏家", unlockedCount, totalCount };
  }
  if (unlockedCount >= 5) {
    return { tier: "hunter", icon: "🔍", label: "彩蛋猎人", unlockedCount, totalCount };
  }
  if (unlockedCount >= 1) {
    return { tier: "explorer", icon: "🌱", label: "彩蛋探索者", unlockedCount, totalCount };
  }
  return { tier: "none", icon: "🧭", label: "尚未启程", unlockedCount: 0, totalCount };
};

/** 归一化并校验用户彩蛋收集档案 */
export const sanitizeEggsState = (raw) => {
  const src = safeJsonParse(raw, {});
  const rawUnlocked = src.unlocked && typeof src.unlocked === "object" ? src.unlocked : {};
  const unlocked = {};
  for (const id of ALL_EGG_IDS) {
    if (rawUnlocked[id]) unlocked[id] = normalizeEggMinute(rawUnlocked[id]);
  }
  const muyuCount = Math.min(9999999, Math.max(0, Math.trunc(Number(src.muyuCount || 0) || 0)));
  if (muyuCount >= 108 && !unlocked.muyu_108) {
    unlocked.muyu_108 = nowMinute();
  }
  const baseDone = BASE_EGG_IDS.every((id) => Boolean(unlocked[id]));
  if (baseDone && !unlocked[COLLECTOR_EGG_ID]) {
    unlocked[COLLECTOR_EGG_ID] = nowMinute();
  }
  const unlockedCount = ALL_EGG_IDS.filter((id) => Boolean(unlocked[id])).length;
  const skinsUnlocked = Boolean(src.skinsUnlocked) || Boolean(unlocked.konami_skin) || unlockedCount >= SKIN_UNLOCK_THRESHOLD;
  const legendSkinUnlocked = Boolean(unlocked[COLLECTOR_EGG_ID]);
  const lastNightNotice = /^\d{4}-\d{2}-\d{2}$/.test(String(src.lastNightNotice || "")) ? String(src.lastNightNotice) : "";
  const collector = getCollectorRankMeta(unlockedCount, ALL_EGG_IDS.length, legendSkinUnlocked);
  return {
    unlocked,
    muyuCount,
    skinsUnlocked,
    legendSkinUnlocked,
    lastNightNotice,
    unlockedCount,
    totalCount: ALL_EGG_IDS.length,
    collector
  };
};

/** 只增不减并集式合并两端彩蛋进度，并返回本次新解锁的 ID 列表 */
export const mergeEggsState = (serverRaw, patchRaw) => {
  const server = sanitizeEggsState(serverRaw);
  const patch = safeJsonParse(patchRaw, {});
  const patchUnlocked = patch.unlocked && typeof patch.unlocked === "object" ? patch.unlocked : {};
  const mergedUnlocked = { ...server.unlocked };
  for (const [id, ts] of Object.entries(patchUnlocked)) {
    if (!VALID_EGG_SET.has(id) || !ts) continue;
    const cleanTs = normalizeEggMinute(ts);
    if (!mergedUnlocked[id] || cleanTs < mergedUnlocked[id]) mergedUnlocked[id] = cleanTs;
  }
  const patchMuyu = Math.min(9999999, Math.max(0, Math.trunc(Number(patch.muyuCount || 0) || 0)));
  const muyuCount = Math.max(server.muyuCount, patchMuyu);
  const patchNight = /^\d{4}-\d{2}-\d{2}$/.test(String(patch.lastNightNotice || "")) ? String(patch.lastNightNotice) : "";
  const lastNightNotice = patchNight > server.lastNightNotice ? patchNight : server.lastNightNotice;
  const next = sanitizeEggsState({
    unlocked: mergedUnlocked,
    muyuCount,
    skinsUnlocked: server.skinsUnlocked || Boolean(patch.skinsUnlocked),
    lastNightNotice
  });
  const newlyUnlocked = ALL_EGG_IDS.filter((id) => Boolean(next.unlocked[id]) && !server.unlocked[id]);
  return { state: next, newlyUnlocked };
};

/** 供排行榜展示的收藏家徽章（仅资深/传奇藏家对外展示） */
export const getPublicCollectorBadge = (raw) => {
  const st = sanitizeEggsState(raw);
  if (st.collector.tier !== "senior" && st.collector.tier !== "legend") return null;
  return st.collector;
};

const clampInt = (val, min, max, fallback) => {
  const n = Math.round(Number(val));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** 归一化用户外观与学习偏好配置（支持增量合并） */
export const sanitizeUserPreferences = (patchRaw, baseRaw = {}) => {
  const base = safeJsonParse(baseRaw, {});
  const patch = safeJsonParse(patchRaw, {});
  const merged = { ...base, ...patch };
  const out = {};
  if (ALLOWED_THEMES.has(merged.theme)) out.theme = merged.theme;
  if (ALLOWED_ACCENTS.has(merged.accent)) out.accent = merged.accent;
  if (merged.customHue !== undefined) out.customHue = clampInt(merged.customHue, 0, 359, 224);
  if (merged.customSat !== undefined) out.customSat = clampInt(merged.customSat, 30, 100, 80);
  if (ALLOWED_AMBIENTS.has(merged.ambient)) out.ambient = merged.ambient;
  if (ALLOWED_SCALES.has(merged.fontScale)) out.fontScale = merged.fontScale;
  if (ALLOWED_DENSITIES.has(merged.density)) out.density = merged.density;
  const normalizedEggMode = merged.eggMode === "quiet" ? "visual" : merged.eggMode;
  if (ALLOWED_EGG_MODES.has(normalizedEggMode)) out.eggMode = normalizedEggMode;
  for (const boolKey of ["autoPopupUpdates", "showUpdateDot", "reciteMode", "reciteMask", "showAnalysis", "autoNext", "shuffleOptions", "immersive", "asideCollapsed", "reducedMotion"]) {
    if (merged[boolKey] !== undefined) out[boolKey] = Boolean(merged[boolKey]);
  }
  if (merged.notesCollapsed !== undefined) {
    out.notesCollapsed = merged.notesCollapsed === null ? null : Boolean(merged.notesCollapsed);
  }
  if (merged.bio !== undefined) {
    out.bio = String(merged.bio || "").replace(/[\r\n]+/g, " ").trim().slice(0, 80);
  }
  if (merged.avatarFrame !== undefined) {
    const f = String(merged.avatarFrame || "").trim();
    out.avatarFrame = ["star", "jade", "gilded"].includes(f) ? f : "";
  }
  if (merged.equippedTitle !== undefined) {
    const t = String(merged.equippedTitle || "").trim();
    out.equippedTitle = VALID_EGG_SET.has(t) ? t : "";
  }
  if (typeof merged.strategy === "string" && merged.strategy.trim()) {
    out.strategy = merged.strategy.trim().slice(0, 24);
  }
  if (merged.wrongClearStreak !== undefined) out.wrongClearStreak = clampInt(merged.wrongClearStreak, 1, 5, 1);
  if (merged.asideWidth !== undefined) out.asideWidth = clampInt(merged.asideWidth, 240, 760, 332);
  if (merged.notesWidth !== undefined) out.notesWidth = clampInt(merged.notesWidth, 200, 620, 272);
  if (merged.squareLeftPct !== undefined) out.squareLeftPct = clampInt(merged.squareLeftPct, 12, 32, 16);
  if (merged.squareMidPct !== undefined) out.squareMidPct = clampInt(merged.squareMidPct, 15, 38, 20);
  if (Array.isArray(merged.joinedBankIds)) {
    const uniq = new Set();
    for (const rawId of merged.joinedBankIds) {
      const id = String(rawId || "").trim().slice(0, 80);
      if (id) uniq.add(id);
      if (uniq.size >= 200) break;
    }
    out.joinedBankIds = [...uniq];
  }
  return out;
};

/** 从 users 行记录中解析偏好与彩蛋状态 */
export const readUserExtras = (row) => {
  const eggs = sanitizeEggsState(row?.eggs_json);
  return {
    preferences: sanitizeUserPreferences(row?.preferences_json),
    eggs,
    collector: eggs.collector
  };
};

/** 读取指定用户的彩蛋状态 */
export const getUserEggsInDb = (db, userId) => {
  const row = db.prepare("SELECT eggs_json FROM users WHERE id = ?").get(String(userId || ""));
  return row ? sanitizeEggsState(row.eggs_json) : null;
};

/** 在数据库中并发安全地合并并保存用户彩蛋档案 */
export const syncUserEggsInDb = (db, userId, patch = {}) => {
  const row = db.prepare("SELECT id, eggs_json FROM users WHERE id = ?").get(String(userId || ""));
  if (!row) return { error: "账号不存在" };
  const { state, newlyUnlocked } = mergeEggsState(row.eggs_json, patch);
  const stored = JSON.stringify({
    unlocked: state.unlocked,
    muyuCount: state.muyuCount,
    skinsUnlocked: state.skinsUnlocked,
    lastNightNotice: state.lastNightNotice
  });
  db.prepare("UPDATE users SET eggs_json = ? WHERE id = ?").run(stored, row.id);
  return { eggs: state, newlyUnlocked };
};

/** 超级管理员：清空全站所有用户自定义头像并安全删除对应上传文件 */
export const resetAllUserAvatars = (dataDir, uploadsDir) => {
  const db = getDb(dataDir);
  const rows = db.prepare("SELECT id, avatar FROM users WHERE avatar != ''").all();
  const clearedUsers = rows.length;
  if (clearedUsers > 0) db.prepare("UPDATE users SET avatar = '' WHERE avatar != ''").run();
  const files = new Set();
  for (const row of rows) {
    const m = String(row.avatar || "").trim().match(/^\/uploads\/([a-zA-Z0-9._-]+)$/);
    if (m) files.add(m[1]);
  }
  let deletedFiles = 0;
  if (uploadsDir && files.size > 0) {
    for (const name of files) {
      const fullPath = path.join(uploadsDir, path.basename(name));
      try {
        if (fs.existsSync(fullPath)) { fs.unlinkSync(fullPath); deletedFiles += 1; }
      } catch { /* ignore unlink race */ }
    }
  }
  return { clearedUsers, deletedFiles };
};
