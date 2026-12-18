import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { shanghaiNowIso, shanghaiToday } from "../core/shanghai-time.mjs";

const KV_TRASH = "todo_trash_v1";
const KV_ACTIVITY = "todo_activity_v1";
const KV_PREFS = "todo_prefs_v1";
const KV_VOTES = "todo_roadmap_votes_v1";
const KV_GITHUB = "todo_github_links_v1";
const MAX_TRASH = 40;
const MAX_ACTIVITY_PER_ITEM = 40;

const readKv = (dataDir, key, fallback) => {
  const row = getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = ?").get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value_json || "null") ?? fallback; } catch { return fallback; }
};

const writeKv = (dataDir, key, val) => {
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(key, JSON.stringify(val));
  return val;
};

/* ---------- 回收站（误删 5 秒撤销 / 随时恢复） ---------- */
export const listTodoTrash = (dataDir) => {
  const list = readKv(dataDir, KV_TRASH, []);
  return Array.isArray(list) ? list : [];
};

export const pushTodoTrash = (dataDir, { groupName, item }) => {
  const list = listTodoTrash(dataDir);
  const entry = {
    trashId: `tr_${crypto.randomUUID().slice(0, 8)}`,
    deletedAt: shanghaiNowIso(),
    groupName: String(groupName || "新需求规划"),
    item
  };
  list.unshift(entry);
  writeKv(dataDir, KV_TRASH, list.slice(0, MAX_TRASH));
  return entry;
};

export const popTodoTrash = (dataDir, trashId) => {
  const list = listTodoTrash(dataDir);
  const idx = list.findIndex((x) => x.trashId === String(trashId || ""));
  if (idx < 0) return null;
  const [entry] = list.splice(idx, 1);
  writeKv(dataDir, KV_TRASH, list);
  return entry;
};

export const clearTodoTrash = (dataDir) => {
  writeKv(dataDir, KV_TRASH, []);
};

/* ---------- 任务活动时间线、进展评论与时间戳（按 itemKey 稳定绑定） ---------- */
const FORBIDDEN_DICT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isSafeDictKey = (key) => typeof key === "string" && key.length > 0 && !FORBIDDEN_DICT_KEYS.has(key);
const toNullProtoDict = (raw) => {
  const dict = Object.create(null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return dict;
  for (const [k, v] of Object.entries(raw)) {
    if (isSafeDictKey(k)) dict[k] = v;
  }
  return dict;
};

export const itemKeyOf = (title) => String(title || "").replace(/`/g, "").trim().toLowerCase();

export const readAllTodoActivity = (dataDir) => toNullProtoDict(readKv(dataDir, KV_ACTIVITY, {}));

export const ensureItemTimestamps = (dataDir, itemKey, { status = "todo" } = {}) => {
  if (!isSafeDictKey(itemKey)) return null;
  const all = readAllTodoActivity(dataDir);
  const now = shanghaiNowIso();
  const prev = Object.hasOwn(all, itemKey) && all[itemKey] && typeof all[itemKey] === "object" && !Array.isArray(all[itemKey])
    ? all[itemKey]
    : null;
  const rec = prev
    ? { ...prev, events: Array.isArray(prev.events) ? [...prev.events] : [] }
    : { createdAt: now, updatedAt: now, completedAt: status === "done" ? now : "", events: [] };
  rec.updatedAt = now;
  if (status === "done" && !rec.completedAt) rec.completedAt = now;
  if (status !== "done") rec.completedAt = "";
  all[itemKey] = rec;
  writeKv(dataDir, KV_ACTIVITY, all);
  return rec;
};

export const appendTodoEvent = (dataDir, itemKey, { type = "comment", text = "", actor = "超管", status = null } = {}) => {
  if (!isSafeDictKey(itemKey)) return null;
  const cleanText = String(text || "").trim().slice(0, 800);
  if (!cleanText) return null;
  const all = readAllTodoActivity(dataDir);
  const now = shanghaiNowIso();
  const prev = Object.hasOwn(all, itemKey) && all[itemKey] && typeof all[itemKey] === "object" && !Array.isArray(all[itemKey])
    ? all[itemKey]
    : null;
  const rec = prev
    ? { ...prev, events: Array.isArray(prev.events) ? [...prev.events] : [] }
    : { createdAt: now, updatedAt: now, completedAt: "", events: [] };
  rec.updatedAt = now;
  if (status === "done") rec.completedAt = now;
  else if (status && status !== "done") rec.completedAt = "";
  rec.events = [
    { id: `ev_${crypto.randomUUID().slice(0, 8)}`, type, text: cleanText, actor: String(actor || "超管").slice(0, 40), at: now },
    ...rec.events
  ].slice(0, MAX_ACTIVITY_PER_ITEM);
  all[itemKey] = rec;
  writeKv(dataDir, KV_ACTIVITY, all);
  return rec;
};

export const renameTodoActivityKey = (dataDir, oldKey, newKey) => {
  if (!isSafeDictKey(oldKey) || !isSafeDictKey(newKey) || oldKey === newKey) return;
  const all = readAllTodoActivity(dataDir);
  if (!Object.hasOwn(all, oldKey)) return;
  all[newKey] = all[oldKey];
  delete all[oldKey];
  writeKv(dataDir, KV_ACTIVITY, all);
};

/** 标题改名时同步迁移活动记录、公开路线图投票与 GitHub 关联键 */
export const renameTodoMetaKeys = (dataDir, oldKey, newKey) => {
  if (!isSafeDictKey(oldKey) || !isSafeDictKey(newKey) || oldKey === newKey) return;
  renameTodoActivityKey(dataDir, oldKey, newKey);
  const votes = readRoadmapVotesMap(dataDir);
  if (Object.hasOwn(votes, oldKey) && Array.isArray(votes[oldKey])) {
    const existingNew = Object.hasOwn(votes, newKey) && Array.isArray(votes[newKey]) ? votes[newKey] : [];
    votes[newKey] = [...new Set([...existingNew, ...votes[oldKey]])];
    delete votes[oldKey];
    writeKv(dataDir, KV_VOTES, votes);
  }
  const gh = readGithubLinks(dataDir);
  if (Object.hasOwn(gh, oldKey) && gh[oldKey]) {
    if (!Object.hasOwn(gh, newKey)) gh[newKey] = gh[oldKey];
    delete gh[oldKey];
    writeKv(dataDir, KV_GITHUB, gh);
  }
};

/* ---------- 规划偏好、保存视图、自动化规则与公开路线图开关 ---------- */
const DEFAULT_PREFS = {
  publicRoadmapEnabled: true,
  autoReviewOnSubtasksDone: true,
  autoNormalizeOnSync: false,
  staleDaysThreshold: 14,
  savedViews: [
    { id: "v_all", name: "全部规划", filter: { scope: "open" } },
    { id: "v_v200", name: "v2.0.0 必做", filter: { milestone: "v2.0.0" } },
    { id: "v_bug", name: "缺陷修复", filter: { label: "bug" } },
    { id: "v_review", name: "待我验收", filter: { scope: "review" } }
  ]
};

export const getTodoPrefs = (dataDir) => {
  const raw = readKv(dataDir, KV_PREFS, null);
  if (!raw || typeof raw !== "object") return { ...DEFAULT_PREFS, savedViews: [...DEFAULT_PREFS.savedViews] };
  return {
    publicRoadmapEnabled: raw.publicRoadmapEnabled !== false,
    autoReviewOnSubtasksDone: raw.autoReviewOnSubtasksDone !== false,
    autoNormalizeOnSync: Boolean(raw.autoNormalizeOnSync),
    staleDaysThreshold: Math.max(3, Math.min(90, Number(raw.staleDaysThreshold) || 14)),
    savedViews: Array.isArray(raw.savedViews) && raw.savedViews.length ? raw.savedViews.slice(0, 12) : [...DEFAULT_PREFS.savedViews]
  };
};

export const saveTodoPrefs = (dataDir, patch = {}) => {
  const cur = getTodoPrefs(dataDir);
  const next = {
    publicRoadmapEnabled: patch.publicRoadmapEnabled !== undefined ? Boolean(patch.publicRoadmapEnabled) : cur.publicRoadmapEnabled,
    autoReviewOnSubtasksDone: patch.autoReviewOnSubtasksDone !== undefined ? Boolean(patch.autoReviewOnSubtasksDone) : cur.autoReviewOnSubtasksDone,
    autoNormalizeOnSync: patch.autoNormalizeOnSync !== undefined ? Boolean(patch.autoNormalizeOnSync) : cur.autoNormalizeOnSync,
    staleDaysThreshold: patch.staleDaysThreshold !== undefined
      ? Math.max(3, Math.min(90, Math.round(Number(patch.staleDaysThreshold) || 14)))
      : cur.staleDaysThreshold,
    savedViews: Array.isArray(patch.savedViews)
      ? patch.savedViews.slice(0, 12).map((v) => ({
          id: String(v?.id || `v_${crypto.randomUUID().slice(0, 6)}`).slice(0, 24),
          name: String(v?.name || "自定义视图").trim().slice(0, 20) || "自定义视图",
          filter: toNullProtoDict(v?.filter)
        }))
      : cur.savedViews
  };
  return writeKv(dataDir, KV_PREFS, next);
};

/* ---------- 公开路线图学员点赞投票 ---------- */
export const readRoadmapVotesMap = (dataDir) => toNullProtoDict(readKv(dataDir, KV_VOTES, {}));

export const toggleRoadmapVote = (dataDir, itemKey, userId) => {
  if (!isSafeDictKey(itemKey) || !userId) return { error: "参数无效" };
  const map = readRoadmapVotesMap(dataDir);
  const voters = Object.hasOwn(map, itemKey) && Array.isArray(map[itemKey]) ? [...map[itemKey]] : [];
  const uid = String(userId);
  const idx = voters.indexOf(uid);
  let voted = false;
  if (idx >= 0) { voters.splice(idx, 1); voted = false; }
  else { voters.push(uid); voted = true; }
  map[itemKey] = voters;
  writeKv(dataDir, KV_VOTES, map);
  return { ok: true, voted, count: voters.length };
};

/* ---------- GitHub Issue 关联映射 ---------- */
export const readGithubLinks = (dataDir) => toNullProtoDict(readKv(dataDir, KV_GITHUB, {}));

export const saveGithubLink = (dataDir, itemKey, link) => {
  if (!isSafeDictKey(itemKey)) return null;
  const rawUrl = String(link?.url || "").trim();
  const safeUrl = /^https?:\/\/[^\s"'<>]+$/i.test(rawUrl) ? rawUrl : "";
  const map = readGithubLinks(dataDir);
  map[itemKey] = { number: Math.max(0, Math.trunc(Number(link?.number) || 0)), url: safeUrl, syncedAt: shanghaiNowIso(), day: shanghaiToday() };
  writeKv(dataDir, KV_GITHUB, map);
  return map[itemKey];
};
