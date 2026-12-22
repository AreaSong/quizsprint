/**
 * 账号会话态、个人偏好、本地 AI 配置与刷题进度云端防抖同步队列。
 */
import { shanghaiToday } from "./shanghai-time.js";
import { apiRequest, clearApiCache, showToast } from "./http.js";
import { storageGetJson, storageRemove, storageSetJson } from "./storage.js";

const STORAGE_PREFIX = "as_qb_v2_";
const DEFAULT_FEATURE_POLICY = {
  allowUserAi: true,
  allowUser2fa: false,
  progressTransferMode: "self_signed",
  allowUserBankReset: true,
  allowUserHideLeaderboard: true,
  unrestricted: false
};
let currentCloudUser = null;
let currentFeaturePolicy = { ...DEFAULT_FEATURE_POLICY };
let cloudBanksCache = {};
const syncPendingMap = new Map();
let syncQueueTimer = null;
let syncQueueBusy = false;
let lastSyncWarnAt = 0;

const bankStorageKey = (bankId) => (currentCloudUser?.id ? `u_${currentCloudUser.id}_bank_${bankId}` : `guest_bank_${bankId}`);
const createEmptyBankState = () => ({ records: {}, wrongIds: [], wrongStreaks: {}, fuzzyIds: [], srs: {}, favoriteIds: [], questionTags: {}, masteredIds: [], notes: {}, mockHistory: [], lastIndex: 0 });
const normalizeBankState = (raw) => {
  const base = createEmptyBankState();
  if (!raw || typeof raw !== "object") return base;
  return {
    ...base,
    ...raw,
    records: raw.records && typeof raw.records === "object" ? raw.records : {},
    wrongIds: Array.isArray(raw.wrongIds) ? raw.wrongIds : [],
    wrongStreaks: raw.wrongStreaks && typeof raw.wrongStreaks === "object" ? raw.wrongStreaks : {},
    fuzzyIds: Array.isArray(raw.fuzzyIds) ? raw.fuzzyIds : [],
    srs: raw.srs && typeof raw.srs === "object" ? raw.srs : {},
    favoriteIds: Array.isArray(raw.favoriteIds) ? raw.favoriteIds : [],
    questionTags: raw.questionTags && typeof raw.questionTags === "object" && !Array.isArray(raw.questionTags) ? raw.questionTags : {},
    masteredIds: Array.isArray(raw.masteredIds) ? raw.masteredIds : [],
    notes: raw.notes && typeof raw.notes === "object" ? raw.notes : {},
    mockHistory: Array.isArray(raw.mockHistory) ? raw.mockHistory.slice(0, 30) : [],
    lastIndex: Number.isFinite(Number(raw.lastIndex)) ? Number(raw.lastIndex) : 0
  };
};
const readJsonStorage = (key, fallback) => storageGetJson(STORAGE_PREFIX + key, fallback);
const writeJsonStorage = (key, value) => { storageSetJson(STORAGE_PREFIX + key, value); };

export const setCloudSession = (user, progress = null, featurePolicy = null) => {
  const prevId = currentCloudUser?.id || "";
  const nextId = user?.id || "";
  if (prevId !== nextId) {
    clearApiCache();
    clearTimeout(syncQueueTimer);
    syncQueueTimer = null;
    syncPendingMap.clear();
  }
  currentCloudUser = user || null;
  if (featurePolicy && typeof featurePolicy === "object") {
    currentFeaturePolicy = { ...DEFAULT_FEATURE_POLICY, ...featurePolicy };
  } else if (!user) {
    currentFeaturePolicy = { ...DEFAULT_FEATURE_POLICY };
  }
  cloudBanksCache = progress?.banks || {};
};

export const getCloudUser = () => currentCloudUser;
export const getFeaturePolicy = () => ({ ...currentFeaturePolicy });

export const getGlobalSettings = () => {
  const s = readJsonStorage("settings", {
    reciteMode: false,
    reciteMask: false,
    showAnalysis: true,
    autoNext: true,
    shuffleOptions: false,
    eyeCare: false,
    theme: "",
    accent: "",
    ambient: "soft",
    fontScale: "normal",
    density: "normal",
    immersive: false,
    asideCollapsed: false,
    notesCollapsed: null,
    strategy: "default",
    wrongClearStreak: 1,
    eggMode: "full",
    autoPopupUpdates: false,
    showUpdateDot: false,
    reducedMotion: false
  });
  if (!s.theme) s.theme = s.eyeCare ? "paper" : "light";
  if (!s.accent) s.accent = "theme";
  if (!s.ambient) s.ambient = "soft";
  if (!s.fontScale) s.fontScale = "normal";
  if (!s.density) s.density = "normal";
  if (!s.eggMode) s.eggMode = "full";
  else if (s.eggMode === "quiet") s.eggMode = "visual";
  s.autoPopupUpdates = Boolean(s.autoPopupUpdates);
  s.showUpdateDot = Boolean(s.showUpdateDot);
  s.reducedMotion = Boolean(s.reducedMotion);
  s.joinedBankIds = Array.isArray(s.joinedBankIds) ? s.joinedBankIds.filter((id) => typeof id === "string" && id.trim()) : [];
  if (s.showAnalysis === undefined) s.showAnalysis = true;
  return s;
};

export const getJoinedBankIds = () => [...getGlobalSettings().joinedBankIds];

export const toggleJoinedBankId = (bankId) => {
  const id = String(bankId || "").trim();
  if (!id) return false;
  const settings = getGlobalSettings();
  const set = new Set(settings.joinedBankIds || []);
  const joined = !set.has(id);
  if (joined) set.add(id);
  else set.delete(id);
  saveGlobalSettings({ ...settings, joinedBankIds: [...set] });
  return joined;
};

export const saveGlobalSettings = (next, opts = {}) => {
  writeJsonStorage("settings", next);
  if (!opts.skipCloud && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("qs-settings-saved", { detail: next }));
  }
};

export const getLocalAiConfig = () => readJsonStorage("ai_config", {
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  models: []
});

export const saveLocalAiConfig = (cfg) => {
  const next = {
    baseUrl: String(cfg.baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, ""),
    apiKey: String(cfg.apiKey || "").trim(),
    model: String(cfg.model || "gpt-4o-mini").trim(),
    models: Array.isArray(cfg.models) ? cfg.models.map((m) => String(m || "").trim()).filter(Boolean) : []
  };
  writeJsonStorage("ai_config", next);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("qs-ai-config-changed", { detail: next }));
};

export const clearLocalAiConfig = () => {
  storageRemove(`${STORAGE_PREFIX}ai_config`);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("qs-ai-config-changed", { detail: null }));
};

export const aiRequest = async (url, payload = {}) => {
  const aiConfig = getLocalAiConfig();
  if (!aiConfig.apiKey) {
    throw new Error("请先在右上角菜单或个人中心「AI 设置」填入你自己的 API Key（仅保存在你本地）");
  }
  return apiRequest(url, {
    method: "POST",
    body: JSON.stringify({ ...payload, aiConfig })
  });
};

export const getBankPracticeState = (bankId) => {
  if (currentCloudUser) {
    // 兼容仅由学时心跳或历史接口创建的残缺进度记录（缺少 records 等字段）
    const normalized = normalizeBankState(cloudBanksCache[bankId]);
    cloudBanksCache[bankId] = normalized;
    return normalized;
  }
  return normalizeBankState(readJsonStorage(bankStorageKey(bankId), null));
};

const recordLocalDailyDelta = (dailyDelta) => {
  if (!dailyDelta || (!dailyDelta.answered && !dailyDelta.seconds && !dailyDelta.newSession)) return;
  const stats = readJsonStorage("daily_stats", {});
  const today = shanghaiToday();
  const cur = stats[today] || { answered: 0, correct: 0, seconds: 0, practiceSeconds: 0, reciteSeconds: 0, examSeconds: 0, searchSeconds: 0, sessions: 0 };
  const sec = Number(dailyDelta.seconds || 0);
  const modeKey = { recite: "reciteSeconds", exam: "examSeconds", search: "searchSeconds" }[dailyDelta.mode] || "practiceSeconds";
  stats[today] = {
    answered: cur.answered + Number(dailyDelta.answered || 0),
    correct: cur.correct + Number(dailyDelta.correct || 0),
    seconds: cur.seconds + sec,
    practiceSeconds: (cur.practiceSeconds || 0) + (modeKey === "practiceSeconds" ? sec : 0),
    reciteSeconds: (cur.reciteSeconds || 0) + (modeKey === "reciteSeconds" ? sec : 0),
    examSeconds: (cur.examSeconds || 0) + (modeKey === "examSeconds" ? sec : 0),
    searchSeconds: (cur.searchSeconds || 0) + (modeKey === "searchSeconds" ? sec : 0),
    sessions: (cur.sessions || 0) + (dailyDelta.newSession ? 1 : 0)
  };
  writeJsonStorage("daily_stats", stats);
};

export const getLocalDailyStats = () => readJsonStorage("daily_stats", {});

export const recordStudyTime = ({ mode = "practice", bankId = "", seconds = 0, newSession = false } = {}, opts = {}) => {
  const sec = Math.min(300, Math.max(0, Math.trunc(Number(seconds) || 0)));
  if (!sec && !newSession) return;
  recordLocalDailyDelta({ seconds: sec, mode, newSession });
  if (!currentCloudUser) return;
  if (bankId && cloudBanksCache[bankId] && sec > 0) {
    cloudBanksCache[bankId].studySeconds = Number(cloudBanksCache[bankId].studySeconds || 0) + sec;
  }
  clearApiCache("/api/stats");
  fetch("/api/user/study-time", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode, bankId, seconds: sec, newSession }),
    keepalive: Boolean(opts.keepalive)
  }).catch(() => {});
};

export const replaceLocalBankCache = (bankId, state) => {
  syncPendingMap.delete(bankId);
  writeJsonStorage(bankStorageKey(bankId), state);
  if (currentCloudUser) cloudBanksCache[bankId] = state;
  clearApiCache("/api/stats");
};

const mergeSyncDelta = (a, b) => (!a ? (b || null) : (!b ? a : {
  answered: Number(a.answered || 0) + Number(b.answered || 0),
  correct: Number(a.correct || 0) + Number(b.correct || 0),
  seconds: Number(a.seconds || 0) + Number(b.seconds || 0),
  mode: b.mode || a.mode,
  questionId: b.questionId || a.questionId
}));

const flushProgressQueue = async () => {
  if (syncQueueBusy || !syncPendingMap.size || !currentCloudUser) return;
  syncQueueBusy = true;
  const ownerId = currentCloudUser.id;
  const entries = [...syncPendingMap.entries()];
  syncPendingMap.clear();
  for (const [bid, item] of entries) {
    if (currentCloudUser?.id !== ownerId) break;
    try {
      await apiRequest("/api/user/progress?slim=1", {
        method: "POST",
        silent: true,
        body: JSON.stringify({ bankId: bid, bankData: item.state, dailyDelta: item.dailyDelta })
      });
    } catch (err) {
      if (currentCloudUser?.id !== ownerId) break;
      const newer = syncPendingMap.get(bid);
      syncPendingMap.set(bid, { state: newer ? newer.state : item.state, dailyDelta: mergeSyncDelta(item.dailyDelta, newer?.dailyDelta) });
      if (Date.now() - lastSyncWarnAt > 15000 && err?.status !== 401) {
        lastSyncWarnAt = Date.now();
        showToast("云端进度同步暂未成功，已保存在本地稍后自动重试", "bad");
      }
    }
  }
  syncQueueBusy = false;
  if (currentCloudUser?.id === ownerId && syncPendingMap.size && !syncQueueTimer) {
    syncQueueTimer = setTimeout(() => { syncQueueTimer = null; flushProgressQueue(); }, 2000);
  }
};

export const saveBankPracticeState = (bankId, state, dailyDelta = null) => {
  writeJsonStorage(bankStorageKey(bankId), state);
  recordLocalDailyDelta(dailyDelta);
  if (currentCloudUser) {
    cloudBanksCache[bankId] = state;
    const prev = syncPendingMap.get(bankId);
    syncPendingMap.set(bankId, { state, dailyDelta: mergeSyncDelta(prev?.dailyDelta, dailyDelta) });
    clearTimeout(syncQueueTimer);
    const delay = dailyDelta && (dailyDelta.answered || dailyDelta.seconds) ? 100 : 400;
    syncQueueTimer = setTimeout(() => { syncQueueTimer = null; flushProgressQueue(); }, delay);
  }
};
