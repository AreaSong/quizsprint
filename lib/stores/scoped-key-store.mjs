import crypto from "node:crypto";
import {
  DEV_KEY_ALLOWED_SCOPES,
  KEY_TIERS,
  LEGACY_ORG_DEFAULT_SCOPES,
  ORG_MANAGER_ALLOWED_SCOPES,
  USER_PAT_ALLOWED_SCOPES
} from "../core/api-key-policy.mjs";
import { getDb } from "../core/db.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";
import { buildOrgPathInfo, loadOrgGraph } from "./org-store.mjs";

export const hashApiKey = (raw) => crypto.createHash("sha256").update(String(raw || "")).digest("hex");

export const extractBearerOrApiKey = (req) => {
  const xKey = String(req?.headers?.["x-api-key"] || "").trim();
  if (xKey) return xKey;
  const auth = String(req?.headers?.authorization || "").trim();
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  return "";
};

const parseJsonArr = (raw, fallback = []) => {
  try {
    const arr = JSON.parse(raw || "[]");
    return Array.isArray(arr) ? arr : fallback;
  } catch {
    return fallback;
  }
};

const computeExpiresAt = (ttlDays) => {
  const days = Number(ttlDays || 0);
  if (!Number.isFinite(days) || days <= 0) return "";
  return formatShanghaiIso(Date.now() + Math.min(3650, days) * 86400 * 1000);
};

const hydrateKeyRow = (r, graph) => {
  const tier = KEY_TIERS[r.key_tier] ? r.key_tier : "org";
  const scopeOrgIds = parseJsonArr(r.scope_org_ids_json);
  const rawScopes = parseJsonArr(r.scopes_json);
  const scopes = rawScopes.length ? rawScopes : (tier === "org" ? [...LEGACY_ORG_DEFAULT_SCOPES] : []);
  const allowedMethods = parseJsonArr(r.allowed_methods_json, ["*"]);
  const ipAllowlist = parseJsonArr(r.ip_allowlist_json);
  const scopeLabels = scopeOrgIds.map((id) => buildOrgPathInfo(graph, id)?.pathLabel || id).filter(Boolean);
  const nowStr = shanghaiNowIso();
  const expired = Boolean(r.expires_at && r.expires_at < nowStr);
  return {
    id: r.id,
    name: r.name,
    tier,
    tierLabel: KEY_TIERS[tier]?.label || tier,
    keyPrefix: r.key_prefix,
    scopeOrgIds,
    scopeLabels,
    scopes,
    allowedMethods: allowedMethods.length ? allowedMethods : ["*"],
    ownerUserId: r.owner_user_id || "",
    createdBy: r.created_by || "",
    expiresAt: r.expires_at || "",
    expired,
    ipAllowlist,
    rateLimitRpm: Number(r.rate_limit_rpm || 120),
    envTag: r.env_tag || "",
    graceUntil: r.grace_until || "",
    hitCount: Number(r.hit_count || 0),
    deny403Count: Number(r.deny_403_count || 0),
    lastStatus: Number(r.last_status || 0),
    lastRoute: r.last_route || "",
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at || ""
  };
};

/** 列出当前操作者有权查看的密钥（超管看全站；分级管理员看自己签发及管辖子组织；学员看本人 PAT） */
export const listScopedApiKeys = (dataDir, actor = null) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const rows = db.prepare("SELECT * FROM scoped_api_keys ORDER BY created_at DESC").all();
  const all = rows.map((r) => hydrateKeyRow(r, graph));
  if (!actor || actor.isSuperAdmin) return all;
  if (actor.isOrgManager) {
    const allowedSet = actor.manageableSet || new Set();
    const uid = actor.user?.id || "";
    return all.filter((k) => k.tier === "org" && (
      (uid && k.ownerUserId === uid)
      || (k.scopeOrgIds.length > 0 && k.scopeOrgIds.every((id) => allowedSet.has(id)))
    ));
  }
  const uid = actor.user?.id || "";
  return uid ? all.filter((k) => k.tier === "user" && k.ownerUserId === uid) : [];
};

const normalizeMethods = (raw) => {
  const list = Array.isArray(raw) ? raw.map((x) => String(x || "").trim().toUpperCase()).filter(Boolean) : ["*"];
  if (!list.length || list.includes("*")) return ["*"];
  const valid = list.filter((m) => ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(m));
  return valid.length ? [...new Set(valid)] : ["GET", "HEAD"];
};

const normalizeIpList = (raw) => {
  const arr = Array.isArray(raw) ? raw : String(raw || "").split(/[\n,;]+/);
  return [...new Set(arr.map((s) => String(s || "").trim()).filter(Boolean))].slice(0, 20);
};

/** 创建分层 API Key（严格校验层级衰减：分级管理员不可越权，学员仅限 self-only 且限数量与 TTL） */
export const createScopedApiKey = (dataDir, opts = {}, actor = null) => {
  const cleanName = String(opts.name || "").trim().slice(0, 40);
  if (!cleanName) return { error: "密钥名称不能为空" };
  const tier = KEY_TIERS[opts.tier] ? opts.tier : "org";
  const isSuper = !actor || actor.isSuperAdmin;
  const isOrgMgr = Boolean(actor?.isOrgManager);
  const uid = actor?.user?.id || "";
  const actorName = actor?.user ? `${actor.user.nickname || actor.user.username} (${actor.user.username})` : "超级管理员";

  if (tier === "dev" && !isSuper) return { error: "仅超级管理员可签发研发协作 Key" };
  if (tier === "org" && !isSuper && !isOrgMgr) return { error: "仅管理员可签发组织分级 Key" };
  if (tier === "user" && !uid) return { error: "请先登录账号后再创建个人 API Key" };

  const db = getDb(dataDir);
  let scopeOrgIds = [];
  if (tier === "org") {
    const ids = [...new Set((Array.isArray(opts.scopeOrgIds) ? opts.scopeOrgIds : []).map((x) => String(x || "").trim()).filter(Boolean))];
    if (!ids.length) return { error: "请至少选择 1 个授权组织或班级节点" };
    if (!isSuper && ids.some((id) => !actor.manageableSet?.has(id))) {
      return { error: "越权拒绝：所选组织节点超出您当前的管辖范围" };
    }
    const ph = ids.map(() => "?").join(",");
    scopeOrgIds = db.prepare(`SELECT id FROM org_units WHERE id IN (${ph})`).all(...ids).map((r) => r.id);
    if (!scopeOrgIds.length) return { error: "所选组织节点不存在" };
  }

  const allowedPool = tier === "user"
    ? USER_PAT_ALLOWED_SCOPES
    : (tier === "dev" ? DEV_KEY_ALLOWED_SCOPES : ORG_MANAGER_ALLOWED_SCOPES);
  const rawScopes = Array.isArray(opts.scopes) && opts.scopes.length
    ? opts.scopes
    : (tier === "org" ? LEGACY_ORG_DEFAULT_SCOPES : (tier === "user" ? ["self:read"] : ["todo:read"]));
  const scopes = [...new Set(rawScopes.map((s) => String(s || "").trim()).filter((s) => allowedPool.has(s)))];
  if (!scopes.length) return { error: "请至少选择 1 项当前层级允许的能力权限" };

  let ttlDays = Number(opts.ttlDays || 0);
  if (tier === "user") {
    const curCount = Number(db.prepare("SELECT COUNT(*) AS cnt FROM scoped_api_keys WHERE key_tier = 'user' AND owner_user_id = ?").get(uid)?.cnt || 0);
    if (curCount >= 3) return { error: "每人最多创建 3 把个人 API Key，请先吊销不再使用的旧密钥" };
    if (!Number.isFinite(ttlDays) || ttlDays <= 0 || ttlDays > 90) ttlDays = 90;
  }

  const allowedMethods = normalizeMethods(opts.allowedMethods);
  const ipAllowlist = tier === "user" ? [] : normalizeIpList(opts.ipAllowlist);
  const rateLimitRpm = Math.max(10, Math.min(600, Number(opts.rateLimitRpm || (tier === "user" ? 60 : 120))));
  const envTag = String(opts.envTag || (tier === "user" ? "personal" : "")).trim().slice(0, 24);
  const prefix = KEY_TIERS[tier].prefix;
  const rawKey = `${prefix}${crypto.randomBytes(18).toString("hex")}`;
  const id = `skey_${crypto.randomUUID().slice(0, 8)}`;
  const now = shanghaiNowIso();
  const expiresAt = computeExpiresAt(ttlDays);

  db.prepare(`
    INSERT INTO scoped_api_keys (
      id, name, key_hash, key_prefix, scope_org_ids_json, enabled, created_at,
      key_tier, scopes_json, allowed_methods_json, owner_user_id, created_by,
      expires_at, ip_allowlist_json, rate_limit_rpm, env_tag
    ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, cleanName, hashApiKey(rawKey), rawKey.slice(0, 15), JSON.stringify(scopeOrgIds), now,
    tier, JSON.stringify(scopes), JSON.stringify(allowedMethods), uid, actorName,
    expiresAt, JSON.stringify(ipAllowlist), rateLimitRpm, envTag
  );

  const key = listScopedApiKeys(dataDir, null).find((k) => k.id === id);
  return { ok: true, rawKey, key };
};

const canActorManageKey = (keyRow, actor) => {
  if (!keyRow) return false;
  if (!actor || actor.isSuperAdmin) return true;
  if (actor.isOrgManager) {
    if (keyRow.tier !== "org") return false;
    if (actor.user?.id && keyRow.ownerUserId === actor.user.id) return true;
    return keyRow.scopeOrgIds.length > 0 && keyRow.scopeOrgIds.every((id) => actor.manageableSet?.has(id));
  }
  return Boolean(actor.user?.id && keyRow.tier === "user" && keyRow.ownerUserId === actor.user.id);
};

export const toggleScopedApiKey = (dataDir, id, enabled, actor = null) => {
  const target = listScopedApiKeys(dataDir, null).find((k) => k.id === String(id || ""));
  if (!target) return { error: "密钥不存在", statusCode: 404 };
  if (!canActorManageKey(target, actor)) return { error: "无权管理该密钥", statusCode: 403 };
  getDb(dataDir).prepare("UPDATE scoped_api_keys SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, target.id);
  return { ok: true, key: listScopedApiKeys(dataDir, null).find((k) => k.id === target.id) };
};

/** 一键平滑轮换密钥：签发新密钥并允许旧密钥在 graceMinutes 分钟内平滑过渡 */
export const rotateScopedApiKey = (dataDir, id, { graceMinutes = 10 } = {}, actor = null) => {
  const db = getDb(dataDir);
  const rawRow = db.prepare("SELECT * FROM scoped_api_keys WHERE id = ?").get(String(id || ""));
  if (!rawRow) return { error: "密钥不存在", statusCode: 404 };
  const target = hydrateKeyRow(rawRow, loadOrgGraph(db));
  if (!canActorManageKey(target, actor)) return { error: "无权轮换该密钥", statusCode: 403 };

  const prefix = KEY_TIERS[target.tier]?.prefix || "ak_org_";
  const newRawKey = `${prefix}${crypto.randomBytes(18).toString("hex")}`;
  const mins = Math.max(0, Math.min(1440, Number(graceMinutes ?? 10)));
  const graceUntil = mins > 0 ? formatShanghaiIso(Date.now() + mins * 60 * 1000) : "";
  db.prepare(`
    UPDATE scoped_api_keys
    SET key_hash = ?, key_prefix = ?, rotated_from_hash = ?, grace_until = ?, enabled = 1
    WHERE id = ?
  `).run(hashApiKey(newRawKey), newRawKey.slice(0, 15), mins > 0 ? rawRow.key_hash : "", graceUntil, target.id);

  return { ok: true, rawKey: newRawKey, graceUntil, key: listScopedApiKeys(dataDir, null).find((k) => k.id === target.id) };
};

export const deleteScopedApiKey = (dataDir, id, actor = null) => {
  const target = listScopedApiKeys(dataDir, null).find((k) => k.id === String(id || ""));
  if (!target) return { error: "密钥不存在", statusCode: 404 };
  if (!canActorManageKey(target, actor)) return { error: "无权吊销该密钥", statusCode: 403 };
  getDb(dataDir).prepare("DELETE FROM scoped_api_keys WHERE id = ?").run(target.id);
  return { ok: true };
};

/** 账号改密/冻结/删号时级联吊销该用户签发的个人 Key（可选同时停用其签发的组织 Key） */
export const revokeApiKeysForOwner = (dataDir, userId, { includeOrgKeys = false, remove = false } = {}) => {
  const uid = String(userId || "").trim();
  if (!uid) return 0;
  const db = getDb(dataDir);
  const tierSql = includeOrgKeys ? "key_tier IN ('user', 'org')" : "key_tier = 'user'";
  const sql = remove
    ? `DELETE FROM scoped_api_keys WHERE owner_user_id = ? AND ${tierSql}`
    : `UPDATE scoped_api_keys SET enabled = 0 WHERE owner_user_id = ? AND ${tierSql} AND enabled = 1`;
  return Number(db.prepare(sql).run(uid).changes || 0);
};

/** 兼容入口：仅从请求解析有效分级密钥摘要（详细策略、限流与熔断由 api-key-guard.mjs 执行） */
export const resolveScopedApiKeyFromReq = (req, dataDir) => {
  if (!dataDir) return null;
  const raw = extractBearerOrApiKey(req);
  if (!raw || (!raw.startsWith("ak_org_") && !raw.startsWith("ak_dev_") && !raw.startsWith("ak_usr_"))) return null;
  const db = getDb(dataDir);
  const h = hashApiKey(raw);
  const nowStr = shanghaiNowIso();
  const row = db.prepare(`
    SELECT * FROM scoped_api_keys
    WHERE key_hash = ? OR (rotated_from_hash = ? AND grace_until != '' AND grace_until >= ?)
    LIMIT 1
  `).get(h, h, nowStr);
  if (!row || !row.enabled) return null;
  const key = hydrateKeyRow(row, loadOrgGraph(db));
  if (key.expired) return null;
  return key;
};
