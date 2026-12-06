import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";

const resolveAncestorIds = (db, orgId) => {
  const cleanId = String(orgId || "").trim();
  if (!cleanId) return [];
  const rows = db.prepare("SELECT id, parent_id FROM org_units").all();
  const parentMap = new Map(rows.map((r) => [String(r.id), String(r.parent_id || "")]));
  if (!parentMap.has(cleanId)) return [];
  const chain = [];
  const seen = new Set();
  let cur = cleanId;
  while (cur && parentMap.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    chain.unshift(cur);
    cur = parentMap.get(cur) || "";
  }
  return chain;
};

export const PROGRESS_TRANSFER_MODES = new Set(["self_signed", "export_only", "off"]);

export const DEFAULT_FEATURE_POLICY = Object.freeze({
  allowUserAi: true,
  allowUser2fa: false,
  progressTransferMode: "self_signed",
  allowUserBankReset: true,
  allowUserHideLeaderboard: true
});

const GLOBAL_KEY = "feature_policy_global";
const ORGS_KEY = "feature_policy_orgs";
const PROGRESS_SECRET_KEY = "progress_hmac_secret";

const readKvJson = (db, key, fallback) => {
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(key);
  if (!row) return fallback;
  try {
    const parsed = JSON.parse(row.value_json || "null");
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
};

const writeKvJson = (db, key, value) => {
  db.prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(key, JSON.stringify(value));
};

const normalizePolicyPatch = (raw = {}, { allowNull = false } = {}) => {
  const p = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const key of ["allowUserAi", "allowUser2fa", "allowUserBankReset", "allowUserHideLeaderboard"]) {
    if (p[key] === undefined) continue;
    if (allowNull && p[key] === null) out[key] = null;
    else out[key] = Boolean(p[key]);
  }
  if (p.progressTransferMode !== undefined) {
    if (allowNull && (p.progressTransferMode === null || p.progressTransferMode === "")) {
      out.progressTransferMode = null;
    } else if (PROGRESS_TRANSFER_MODES.has(String(p.progressTransferMode))) {
      out.progressTransferMode = String(p.progressTransferMode);
    }
  }
  return out;
};

export const getGlobalFeaturePolicy = (dataDir) => {
  const db = getDb(dataDir);
  const parsed = readKvJson(db, GLOBAL_KEY, {});
  const norm = normalizePolicyPatch(parsed, { allowNull: false });
  return { ...DEFAULT_FEATURE_POLICY, ...norm };
};

export const saveGlobalFeaturePolicy = (dataDir, patch = {}) => {
  const db = getDb(dataDir);
  const cur = getGlobalFeaturePolicy(dataDir);
  const next = { ...cur, ...normalizePolicyPatch(patch, { allowNull: false }) };
  writeKvJson(db, GLOBAL_KEY, next);
  return next;
};

export const getOrgPolicyOverridesMap = (dataDir) => {
  const db = getDb(dataDir);
  const raw = readKvJson(db, ORGS_KEY, {});
  const out = {};
  for (const [orgId, val] of Object.entries(raw)) {
    if (!orgId || !val || typeof val !== "object") continue;
    const norm = normalizePolicyPatch(val, { allowNull: false });
    if (Object.keys(norm).length) out[String(orgId)] = norm;
  }
  return out;
};

export const getOrgPolicyOverride = (dataDir, orgId) => {
  const clean = String(orgId || "").trim();
  if (!clean) return {};
  return getOrgPolicyOverridesMap(dataDir)[clean] || {};
};

export const saveOrgPolicyOverride = (dataDir, orgId, patch = {}) => {
  const clean = String(orgId || "").trim();
  const db = getDb(dataDir);
  const unit = db.prepare("SELECT id FROM org_units WHERE id = ?").get(clean);
  if (!unit) return { error: "组织节点不存在", notFound: true };
  const map = getOrgPolicyOverridesMap(dataDir);
  const nextOrg = { ...(map[clean] || {}) };
  const norm = normalizePolicyPatch(patch, { allowNull: true });
  for (const [k, v] of Object.entries(norm)) {
    if (v === null) delete nextOrg[k];
    else nextOrg[k] = v;
  }
  if (Object.keys(nextOrg).length) map[clean] = nextOrg;
  else delete map[clean];
  writeKvJson(db, ORGS_KEY, map);
  return {
    ok: true,
    orgId: clean,
    override: map[clean] || {},
    effective: resolveEffectiveFeaturePolicy(dataDir, { orgId: clean, isAdmin: false })
  };
};

export const pruneDeletedOrgPolicies = (db, removedIds = []) => {
  if (!Array.isArray(removedIds) || !removedIds.length) return;
  const raw = readKvJson(db, ORGS_KEY, {});
  let changed = false;
  for (const id of removedIds) {
    if (id in raw) {
      delete raw[id];
      changed = true;
    }
  }
  if (changed) writeKvJson(db, ORGS_KEY, raw);
};

export const resolveEffectiveFeaturePolicy = (dataDir, { orgId = "", isAdmin = false } = {}) => {
  if (isAdmin) {
    return {
      allowUserAi: true,
      allowUser2fa: true,
      progressTransferMode: "self_signed",
      allowUserBankReset: true,
      allowUserHideLeaderboard: true,
      unrestricted: true
    };
  }
  const effective = { ...getGlobalFeaturePolicy(dataDir) };
  const cleanOrgId = String(orgId || "").trim();
  if (cleanOrgId) {
    const db = getDb(dataDir);
    const overrides = getOrgPolicyOverridesMap(dataDir);
    for (const aid of resolveAncestorIds(db, cleanOrgId)) {
      const ov = overrides[aid];
      if (ov) Object.assign(effective, ov);
    }
  }
  return { ...effective, unrestricted: false };
};

const getOrCreateProgressHmacSecret = (dataDir) => {
  const db = getDb(dataDir);
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(PROGRESS_SECRET_KEY);
  if (row?.value_json) {
    try {
      const val = JSON.parse(row.value_json);
      if (typeof val === "string" && val.length >= 32) return val;
    } catch { /* 重新生成密钥 */ }
  }
  const secret = crypto.randomBytes(32).toString("hex");
  writeKvJson(db, PROGRESS_SECRET_KEY, secret);
  return secret;
};

const canonicalJson = (val) => {
  if (val === null || typeof val !== "object") return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(",")}}`;
};

const computeProgressSignature = (secret, { ownerUserId, banks, dailyStats }) => {
  const body = canonicalJson({
    format: "quizsprint-progress-v2",
    ownerUserId: String(ownerUserId || ""),
    banks: banks || {},
    dailyStats: dailyStats || {}
  });
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
};

export const signProgressBundle = (dataDir, { ownerUserId, banks, dailyStats }) => {
  const secret = getOrCreateProgressHmacSecret(dataDir);
  return computeProgressSignature(secret, { ownerUserId, banks, dailyStats });
};

export const verifyProgressBundleSignature = (dataDir, user, payload, { requireSignature = false, isAdmin = false } = {}) => {
  const ownerId = String(payload?.ownerUserId || "");
  const sig = String(payload?.signature || "");
  if (!sig) {
    if (requireSignature && !isAdmin) {
      return { error: "备份文件缺少防篡改签名，请使用本系统导出的最新备份文件" };
    }
    if (ownerId && !isAdmin && ownerId !== String(user.id)) {
      return { error: "该学习进度备份不属于当前登录账号，禁止跨账号导入" };
    }
    return { ok: true, verified: false };
  }
  if (!ownerId) return { error: "备份文件缺少归属账号信息" };
  if (!isAdmin && ownerId !== String(user.id)) {
    return { error: "该学习进度备份不属于当前登录账号，禁止跨账号导入" };
  }
  const secret = getOrCreateProgressHmacSecret(dataDir);
  const expected = computeProgressSignature(secret, {
    ownerUserId: ownerId,
    banks: payload.banks || {},
    dailyStats: payload.dailyStats || {}
  });
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { error: "学习进度备份校验失败：文件已被篡改或非当前站点签发" };
  }
  return { ok: true, verified: true };
};
