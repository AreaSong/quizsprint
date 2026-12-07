import crypto from "node:crypto";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";

export const PRIORITY_ORDER = Object.freeze({ urgent: 4, important: 3, warn: 2, info: 1 });
export const VALID_PRIORITIES = new Set(Object.keys(PRIORITY_ORDER));
export const VALID_AUDIENCES = new Set(["all", "logged_in", "orgs", "admin"]);
export const SAFE_ACTION_ROUTES = new Set([
  "", "#banks", "#practice", "#exams", "#search", "#stats", "#learning", "#ranking", "#account", "#about", "#docs"
]);

const MAX_ANNOUNCEMENTS = 30;

const cleanIso = (val) => {
  const s = String(val || "").trim();
  if (!s) return "";
  const iso = formatShanghaiIso(s);
  return iso || "";
};

const cleanRoute = (val) => {
  const s = String(val || "").trim();
  return SAFE_ACTION_ROUTES.has(s) ? s : "";
};

const cleanId = (val) => String(val || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);

const stableFallbackId = (item, idx) => {
  const seed = `${idx}|${String(item?.title || "").trim()}|${String(item?.createdAt || "")}|${String(item?.content || "").trim().slice(0, 120)}`;
  return `ann_${crypto.createHash("sha256").update(seed).digest("hex").slice(0, 8)}`;
};

const cleanOrgIds = (arr) => (Array.isArray(arr)
  ? [...new Set(arr.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 60)
  : []);

const CONTENT_KEYS = [
  "title", "content", "priority", "audience", "popup", "pinned",
  "enabled", "startsAt", "expiresAt", "actionLabel", "actionRoute", "notifyVersion"
];

const hasAnnChanged = (prev, next) => {
  if (!prev) return true;
  if (CONTENT_KEYS.some((k) => prev[k] !== next[k])) return true;
  return JSON.stringify(prev.targetOrgIds || []) !== JSON.stringify(next.targetOrgIds || []);
};

const normalizeOneAnnouncement = (item, idx, { prevMap, now, preserveTimestamps }) => {
  const rawId = cleanId(item?.id);
  const id = rawId || (preserveTimestamps ? stableFallbackId(item, idx) : `ann_${crypto.randomBytes(4).toString("hex")}`);
  const prev = prevMap.get(id);
  const title = String(item?.title || "").trim().slice(0, 80);
  if (!title) return null;
  const priority = VALID_PRIORITIES.has(String(item?.priority)) ? String(item.priority) : "info";
  const audience = VALID_AUDIENCES.has(String(item?.audience)) ? String(item.audience) : "all";
  const targetOrgIds = audience === "orgs" ? cleanOrgIds(item?.targetOrgIds) : [];
  const prevVer = Math.max(1, Math.trunc(Number(prev?.notifyVersion ?? item?.notifyVersion ?? 1)) || 1);
  const notifyVersion = item?.bumpNotifyVersion ? prevVer + 1 : prevVer;
  const pinned = priority === "urgent" ? true : Boolean(item?.pinned);
  const popup = priority === "urgent" ? (item?.popup !== false) : Boolean(item?.popup);
  const base = {
    id,
    title,
    content: String(item?.content || "").trim().slice(0, 2000),
    priority,
    audience,
    targetOrgIds,
    popup,
    pinned,
    enabled: item?.enabled !== false,
    startsAt: cleanIso(item?.startsAt),
    expiresAt: cleanIso(item?.expiresAt),
    actionLabel: String(item?.actionLabel || "").trim().slice(0, 24),
    actionRoute: cleanRoute(item?.actionRoute),
    notifyVersion
  };
  const createdAt = cleanIso(prev?.createdAt) || cleanIso(item?.createdAt) || (preserveTimestamps ? "" : now);
  const itemUpdated = cleanIso(item?.updatedAt);
  const prevUpdated = cleanIso(prev?.updatedAt);
  // 读库只做结构归一化不得改写 updatedAt；写库时仅实际修改或重推的通告刷新 updatedAt
  const updatedAt = preserveTimestamps
    ? (itemUpdated || createdAt)
    : (prev && !item?.bumpNotifyVersion && !hasAnnChanged(prev, base)
        ? (prevUpdated || itemUpdated || createdAt || now)
        : now);
  return { ...base, createdAt, updatedAt };
};

/** 归一化多条优先级通告：校验字段、处理静默修改/重推版本并按优先级倒序排列 */
export const normalizeAnnouncements = (raw, existing = [], { preserveTimestamps = false } = {}) => {
  if (!Array.isArray(raw)) return [];
  const prevMap = new Map((Array.isArray(existing) ? existing : []).map((x) => [String(x?.id || ""), x]));
  const now = shanghaiNowIso();
  const list = raw
    .slice(0, MAX_ANNOUNCEMENTS)
    .map((item, idx) => normalizeOneAnnouncement(item, idx, { prevMap, now, preserveTimestamps }))
    .filter(Boolean);

  return list.sort((a, b) => {
    const pDiff = (PRIORITY_ORDER[b.priority] || 0) - (PRIORITY_ORDER[a.priority] || 0);
    if (pDiff !== 0) return pDiff;
    return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
  });
};

const isWithinWindow = (item, nowMs) => {
  if (item.startsAt) {
    const sMs = Date.parse(item.startsAt);
    if (Number.isFinite(sMs) && nowMs < sMs) return false;
  }
  if (item.expiresAt) {
    const eMs = Date.parse(item.expiresAt);
    if (Number.isFinite(eMs) && nowMs > eMs) return false;
  }
  return true;
};

const resolveUserOrgChain = (db, orgId) => {
  const clean = String(orgId || "").trim();
  if (!clean || !db) return new Set();
  const rows = db.prepare("SELECT id, parent_id FROM org_units").all();
  const parentMap = new Map(rows.map((r) => [String(r.id), String(r.parent_id || "")]));
  const chain = new Set();
  let cur = clean;
  while (cur && parentMap.has(cur) && !chain.has(cur)) {
    chain.add(cur);
    cur = parentMap.get(cur) || "";
  }
  return chain;
};

/** 服务端按当前访问者身份、所属组织树与时间窗过滤生效通告（绝不向普通用户泄露管理/草稿/异组织通告） */
export const filterAnnouncementsForViewer = (announcements = [], { user = null, isAdmin = false, db = null, legacyText = "", nowMs = Date.now() } = {}) => {
  const list = Array.isArray(announcements) ? announcements : [];
  let orgChain = null;
  const active = list.filter((item) => {
    if (!item || item.enabled === false || !isWithinWindow(item, nowMs)) return false;
    if (item.audience === "admin") return Boolean(isAdmin);
    if (item.audience === "logged_in") return Boolean(user || isAdmin);
    if (item.audience === "orgs") {
      if (isAdmin) return true;
      if (!user?.orgId || !item.targetOrgIds?.length) return false;
      if (!orgChain) orgChain = resolveUserOrgChain(db, user.orgId);
      return item.targetOrgIds.some((tid) => orgChain.has(String(tid)));
    }
    return true;
  });

  if (active.length) return active;
  const cleanLegacy = String(legacyText || "").trim();
  if (!cleanLegacy) return [];
  return [{
    id: "legacy_ann",
    title: cleanLegacy,
    content: "",
    priority: "info",
    audience: "all",
    targetOrgIds: [],
    popup: false,
    pinned: false,
    enabled: true,
    startsAt: "",
    expiresAt: "",
    actionLabel: "",
    actionRoute: "",
    notifyVersion: 1,
    createdAt: "",
    updatedAt: ""
  }];
};

/** 同步旧版单字段 announcement：取最高优先级的当前生效全站通告标题 */
export const pickLegacyAnnouncementText = (announcements = [], nowMs = Date.now()) => {
  const hit = (Array.isArray(announcements) ? announcements : []).find(
    (item) => item && item.enabled !== false && item.audience === "all" && isWithinWindow(item, nowMs)
  );
  return hit ? hit.title : "";
};
