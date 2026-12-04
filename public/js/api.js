import { getClientMetaHeaderValue } from "./client-telemetry.js";
import { openFormDialog } from "./dialog.js";
import { shanghaiToday } from "./shanghai-time.js";

export const BANK_CATEGORIES = {
  theory: "理论",
  notes: "课本重点",
  practice: "实践",
  comprehensive: "综合",
  exam: "真题"
};

export const buildBankOptionsHtml = (banks, selectedId = "", opts = {}) => {
  const { includeAllLabel = "", prefix = "", showCount = false } = opts;
  const groupOrder = [];
  const groups = new Map();
  for (const b of banks || []) {
    const key = b.subjectName ? `${b.term ? `[${b.term}] ` : ""}${b.subjectName}` : "未分类题库";
    if (!groups.has(key)) { groups.set(key, []); groupOrder.push(key); }
    groups.get(key).push(b);
  }
  const useOptgroup = groupOrder.length > 1 || (groupOrder.length === 1 && groupOrder[0] !== "未分类题库");
  const optHtml = (b) => {
    const countPart = showCount ? ` (${b.questionCount || 0})` : "";
    return `<option value="${escapeHtml(b.id)}" ${b.id === selectedId ? "selected" : ""}>${escapeHtml(`${prefix}${b.name}${countPart}`)}</option>`;
  };
  const body = useOptgroup
    ? groupOrder.map((g) => `<optgroup label="${escapeHtml(g)}">${groups.get(g).map(optHtml).join("")}</optgroup>`).join("")
    : (banks || []).map(optHtml).join("");
  return (includeAllLabel ? `<option value="">${escapeHtml(includeAllLabel)}</option>` : "") + body;
};

export const TYPE_LABELS = {
  "0": "单选题",
  "1": "多选题",
  "2": "填空题",
  "3": "判断题",
  "4": "简答题",
  "5": "不定项选择题",
  "6": "实操题",
  "7": "排序题",
  "8": "配对题",
  "9": "交互实验题"
};

export const parseMatchPair = (raw) => {
  const s = String(raw || "");
  const m = s.match(/^(.*?)\s*(?:=>|->|::)\s*(.+)$/);
  if (!m) return { left: s.trim(), right: "" };
  return { left: m[1].trim(), right: m[2].trim() };
};

export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

export const showToast = (msg, kind = "") => {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${kind}`.trim();
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.classList.add("toast-out"), 2400);
  setTimeout(() => el.remove(), 2640);
};

const getCacheRules = [
  [/^\/api\/banks\/[^/]+\/questions$/, 45000, 600000],
  [/^\/api\/banks$/, 30000, 300000],
  [/^\/api\/subjects$/, 60000, 300000],
  [/^\/api\/exams$/, 30000, 300000],
  [/^\/api\/stats$/, 20000, 180000],
  [/^\/api\/user\/submissions$/, 30000, 300000],
  [/^\/api\/site\/info$/, 20000, 180000],
  [/^\/api\/admin\/(users|registration|apikey|backups|system\/status|db\/stats)$/, 20000, 180000],
  [/^\/api\/admin\/audit-logs(\?.*)?$/, 20000, 180000],
  [/^\/api\/admin\/login-logs(\?.*)?$/, 15000, 120000]
];
const apiGetCache = new Map();
const inflightGets = new Map();
let fgLoadingCount = 0;
let loadShowTimer = null;
let loadDoneTimer = null;

const cloneJsonData = (val) => {
  try { return typeof structuredClone === "function" ? structuredClone(val) : JSON.parse(JSON.stringify(val)); }
  catch { return val; }
};

const matchCacheRule = (url) => getCacheRules.find(([re]) => re.test(url)) || null;

export const clearApiCache = (prefix = "") => {
  if (!prefix) { apiGetCache.clear(); return; }
  for (const k of apiGetCache.keys()) {
    if (k.startsWith(prefix)) apiGetCache.delete(k);
  }
};

const invalidateCacheOnWrite = (url) => {
  const pathOnly = String(url || "").split("?")[0];
  if (pathOnly.startsWith("/api/ai/")) return;
  if (pathOnly === "/api/user/progress" || pathOnly === "/api/user/study-time") { clearApiCache("/api/stats"); return; }
  clearApiCache();
};

const syncLoadBar = (delta) => {
  const bar = typeof document !== "undefined" ? document.getElementById("top-load-bar") : null;
  fgLoadingCount = Math.max(0, fgLoadingCount + delta);
  if (!bar) return;
  if (fgLoadingCount > 0) {
    clearTimeout(loadDoneTimer);
    if (!bar.classList.contains("is-loading") && !loadShowTimer) {
      loadShowTimer = setTimeout(() => {
        loadShowTimer = null;
        if (fgLoadingCount > 0) { bar.classList.remove("is-done"); bar.classList.add("is-loading"); }
      }, 90);
    }
    return;
  }
  clearTimeout(loadShowTimer);
  loadShowTimer = null;
  if (bar.classList.contains("is-loading")) {
    bar.classList.remove("is-loading");
    bar.classList.add("is-done");
    loadDoneTimer = setTimeout(() => bar.classList.remove("is-done"), 260);
  }
};

const rawFetchJson = async (url, fetchOpts, silent) => {
  if (!silent) syncLoadBar(1);
  try {
    const body = fetchOpts.body && typeof fetchOpts.body === "object"
      && !(fetchOpts.body instanceof FormData) && !(fetchOpts.body instanceof Blob)
      && !(fetchOpts.body instanceof URLSearchParams) && !(fetchOpts.body instanceof ArrayBuffer)
      ? JSON.stringify(fetchOpts.body)
      : fetchOpts.body;
    const clientMeta = getClientMetaHeaderValue();
    const res = await fetch(url, {
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(clientMeta ? { "X-Client-Meta": clientMeta } : {}),
        ...(fetchOpts.headers || {})
      },
      ...fetchOpts,
      ...(body !== undefined ? { body } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.msg || `请求失败 (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  } finally {
    if (!silent) syncLoadBar(-1);
  }
};

export const apiRequest = async (url, options = {}) => {
  const { fresh = false, silent = false, ...fetchOpts } = options;
  const method = String(fetchOpts.method || "GET").toUpperCase();
  const rule = method === "GET" ? matchCacheRule(url) : null;
  const pwdHeader = String(fetchOpts.headers?.["x-bank-password"] || "");
  const cacheKey = rule ? `${url}\0${pwdHeader}` : "";

  if (rule && !fresh) {
    const entry = apiGetCache.get(cacheKey);
    if (entry) {
      const age = Date.now() - entry.ts;
      if (age <= rule[1]) return cloneJsonData(entry.data);
      if (age <= rule[2]) {
        if (!inflightGets.has(cacheKey)) {
          const bg = rawFetchJson(url, fetchOpts, true)
            .then((d) => { apiGetCache.set(cacheKey, { data: d, ts: Date.now() }); return d; })
            .catch(() => {})
            .finally(() => inflightGets.delete(cacheKey));
          inflightGets.set(cacheKey, bg);
        }
        return cloneJsonData(entry.data);
      }
    }
  }

  if (rule) {
    if (inflightGets.has(cacheKey)) return cloneJsonData(await inflightGets.get(cacheKey));
    const p = rawFetchJson(url, fetchOpts, silent)
      .then((d) => { apiGetCache.set(cacheKey, { data: d, ts: Date.now() }); return d; })
      .finally(() => inflightGets.delete(cacheKey));
    inflightGets.set(cacheKey, p);
    return cloneJsonData(await p);
  }

  const out = await rawFetchJson(url, fetchOpts, silent);
  if (method !== "GET") invalidateCacheOnWrite(url);
  return out;
};

const STORAGE_PREFIX = "as_qb_v2_";
let currentCloudUser = null;
let cloudBanksCache = {};
const syncPendingMap = new Map();
let syncQueueTimer = null;
let syncQueueBusy = false;
let lastSyncWarnAt = 0;
const bankStorageKey = (bankId) => (currentCloudUser?.id ? `u_${currentCloudUser.id}_bank_${bankId}` : `guest_bank_${bankId}`);
const createEmptyBankState = () => ({ records: {}, wrongIds: [], wrongStreaks: {}, fuzzyIds: [], srs: {}, favoriteIds: [], masteredIds: [], notes: {}, lastIndex: 0 });

export const setCloudSession = (user, progress = null) => {
  const prevId = currentCloudUser?.id || "";
  const nextId = user?.id || "";
  if (prevId !== nextId) {
    clearApiCache();
    clearTimeout(syncQueueTimer);
    syncQueueTimer = null;
    syncPendingMap.clear();
  }
  currentCloudUser = user || null;
  cloudBanksCache = progress?.banks || {};
};

export const getCloudUser = () => currentCloudUser;

const readJsonStorage = (key, fallback) => {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

const writeJsonStorage = (key, value) => {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
  } catch {
    // 忽略配额异常
  }
};

export const getGlobalSettings = () => {
  const s = readJsonStorage("settings", {
    reciteMode: false,
    autoNext: true,
    shuffleOptions: false,
    eyeCare: false,
    theme: "",
    accent: "indigo",
    ambient: "soft",
    fontScale: "normal",
    immersive: false,
    asideCollapsed: false,
    notesCollapsed: null,
    strategy: "default",
    wrongClearStreak: 1,
    eggMode: "full",
    autoPopupUpdates: false
  });
  if (!s.theme) s.theme = s.eyeCare ? "paper" : "light";
  if (!s.accent) s.accent = "indigo";
  if (!s.ambient) s.ambient = "soft";
  if (!s.fontScale) s.fontScale = "normal";
  if (!s.eggMode) s.eggMode = "full";
  s.autoPopupUpdates = Boolean(s.autoPopupUpdates);
  return s;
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

export const saveLocalAiConfig = (cfg) => writeJsonStorage("ai_config", {
  baseUrl: String(cfg.baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, ""),
  apiKey: String(cfg.apiKey || "").trim(),
  model: String(cfg.model || "gpt-4o-mini").trim(),
  models: Array.isArray(cfg.models) ? cfg.models.map((m) => String(m || "").trim()).filter(Boolean) : []
});

export const clearLocalAiConfig = () => {
  try { localStorage.removeItem(`${STORAGE_PREFIX}ai_config`); } catch { /* ignore */ }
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
    if (!cloudBanksCache[bankId]) cloudBanksCache[bankId] = createEmptyBankState();
    return { wrongStreaks: {}, fuzzyIds: [], srs: {}, ...cloudBanksCache[bankId] };
  }
  return readJsonStorage(bankStorageKey(bankId), createEmptyBankState());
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
      await apiRequest("/api/user/progress", {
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

export const getBankPassword = (bankId) => sessionStorage.getItem(`as_qb_pwd_${bankId}`) || "";
export const setBankPassword = (bankId, pwd) => sessionStorage.setItem(`as_qb_pwd_${bankId}`, pwd);

export const fetchBankQuestionsSafe = async (bankId, opts = {}) => {
  const pwd = getBankPassword(bankId);
  const headers = pwd ? { "x-bank-password": pwd } : {};
  const reqOpts = { headers, fresh: Boolean(opts.fresh), silent: Boolean(opts.silent) };
  try {
    return await apiRequest(`/api/banks/${encodeURIComponent(bankId)}/questions`, reqOpts);
  } catch (err) {
    if (!opts.silent && err.status === 403 && err.data?.locked) {
      const form = await openFormDialog({
        title: "题库访问验证",
        description: "该题库已加密，请输入访问密码：",
        fields: [{ name: "password", label: "访问密码", type: "password", required: true }]
      });
      if (!form) throw err;
      const out = await apiRequest(`/api/banks/${encodeURIComponent(bankId)}/questions`, {
        headers: { "x-bank-password": form.password },
        fresh: Boolean(opts.fresh)
      });
      setBankPassword(bankId, form.password);
      return out;
    }
    throw err;
  }
};

export const downloadBankFileSafe = async (bank, format = "xlsx") => {
  const suffix = format === "xlsx" ? "export.xlsx" : "export";
  const ext = format === "xlsx" ? ".xlsx" : ".json";
  const tryFetch = async (pwd) => {
    const headers = pwd ? { "x-bank-password": pwd } : {};
    return fetch(`/api/banks/${encodeURIComponent(bank.id)}/${suffix}`, {
      credentials: "same-origin",
      headers
    });
  };

  let res = await tryFetch(getBankPassword(bank.id));
  if (res.status === 403) {
    const data = await res.json().catch(() => ({}));
    if (data.locked) {
      const form = await openFormDialog({
        title: "导出加密题库",
        description: "该题库已加密，请输入访问密码后再导出：",
        fields: [{ name: "password", label: "访问密码", type: "password", required: true }]
      });
      if (!form) return;
      setBankPassword(bank.id, form.password);
      res = await tryFetch(form.password);
    }
  }
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.msg || `导出失败 (${res.status})`);
  }
  const blob = await res.blob();
  const a = document.createElement("a");
  const objectUrl = URL.createObjectURL(blob);
  a.href = objectUrl;
  a.download = `${bank.name || "题库导出"}${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
};

export const printQuestionsDocument = (title, questions, withAnswers = true, opts = {}) => {
  import("./api-ext.js")
    .then(({ printQuestionsDocumentRich }) => printQuestionsDocumentRich(title, questions, withAnswers, opts))
    .catch(() => showToast("打印组件加载失败，请刷新重试", "bad"));
};
