/**
 * 多登录方式配置与凭证持久化存储（Passkey 通行密钥 + QQ / GitHub / Microsoft / 通用 OIDC）。
 * - OAuth Client Secret 采用独立主密钥 AES-256-GCM 加密存库（不与可轮换的会话签名密钥耦合）；
 * - 支持环境变量兜底覆盖；
 * - 提供一次性挑战（auth_challenges）、用户绑定 CRUD、自动建号及防锁死校验。
 */
import crypto from "node:crypto";
import { getDb, withTx } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { hashPassword } from "../services/auth.mjs";
import { resolveOrgAssignment } from "./org-store.mjs";
import { isValidUsername } from "./user-batch.mjs";

const CONFIG_KV_KEY = "auth_methods_config";
const ENC_KEY_KV_KEY = "auth_methods_enc_key";
const ENC_PREFIX = "enc:v1:";

export const OAUTH_PROVIDER_IDS = Object.freeze(["qq", "github", "microsoft", "oidc"]);
export const OAUTH_PROVIDER_LABELS = Object.freeze({
  qq: "QQ",
  github: "GitHub",
  microsoft: "Microsoft",
  oidc: "通用 OIDC"
});

const ENV_MAP = Object.freeze({
  qq: { id: "OAUTH_QQ_CLIENT_ID", secret: "OAUTH_QQ_CLIENT_SECRET" },
  github: { id: "OAUTH_GITHUB_CLIENT_ID", secret: "OAUTH_GITHUB_CLIENT_SECRET" },
  microsoft: { id: "OAUTH_MICROSOFT_CLIENT_ID", secret: "OAUTH_MICROSOFT_CLIENT_SECRET", tenant: "OAUTH_MICROSOFT_TENANT" },
  oidc: {
    id: "OAUTH_OIDC_CLIENT_ID",
    secret: "OAUTH_OIDC_CLIENT_SECRET",
    issuer: "OAUTH_OIDC_ISSUER",
    name: "OAUTH_OIDC_NAME"
  }
});

const DEFAULT_CONFIG = Object.freeze({
  passkey: { enabled: true, rpName: "QuizSprint", rpId: "", maxPerUser: 3 },
  oauth: {
    qq: { enabled: false, clientId: "", clientSecret: "" },
    github: { enabled: false, clientId: "", clientSecret: "" },
    microsoft: { enabled: false, clientId: "", clientSecret: "", tenant: "common" },
    oidc: {
      enabled: false, displayName: "企业 / 校园 SSO", clientId: "", clientSecret: "",
      issuer: "", authorizationUrl: "", tokenUrl: "", userInfoUrl: "", scopes: "openid profile email"
    }
  }
});

const getEncryptionKey = (db) => {
  const envKey = String(process.env.AUTH_METHODS_ENC_KEY || "").trim();
  if (envKey) return crypto.createHash("sha256").update(envKey, "utf8").digest();
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(ENC_KEY_KV_KEY);
  if (row?.value_json) {
    try {
      const hex = JSON.parse(row.value_json);
      if (typeof hex === "string" && hex.length >= 64) return Buffer.from(hex.slice(0, 64), "hex");
    } catch { /* fallback to regenerate */ }
  }
  const created = crypto.randomBytes(32).toString("hex");
  db.prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES (?, ?)").run(ENC_KEY_KV_KEY, JSON.stringify(created));
  return Buffer.from(created, "hex");
};

export const encryptSecret = (db, plain) => {
  const text = String(plain || "");
  if (!text) return "";
  if (text.startsWith(ENC_PREFIX)) return text;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(db), iv);
  const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
};

export const decryptSecret = (db, value) => {
  const raw = String(value || "");
  if (!raw) return "";
  if (!raw.startsWith(ENC_PREFIX)) return raw;
  const parts = raw.slice(ENC_PREFIX.length).split(".");
  if (parts.length !== 3) return "";
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", getEncryptionKey(db), Buffer.from(parts[0], "base64url"));
    decipher.setAuthTag(Buffer.from(parts[1], "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(parts[2], "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
};

const readStoredRaw = (db) => {
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(CONFIG_KV_KEY);
  if (!row?.value_json) return {};
  try { return JSON.parse(row.value_json) || {}; } catch { return {}; }
};

const mergeProvider = (db, id, stored = {}) => {
  const base = DEFAULT_CONFIG.oauth[id];
  const env = ENV_MAP[id];
  const envId = String(process.env[env.id] || "").trim();
  const envSecret = String(process.env[env.secret] || "").trim();
  const envLocked = Boolean(envId && envSecret);
  const clientId = envId || String(stored.clientId || "").trim();
  const clientSecret = envSecret || decryptSecret(db, stored.clientSecret || "");
  const enabled = stored.enabled === undefined ? envLocked : Boolean(stored.enabled);
  const extra = {};
  if (id === "microsoft") {
    extra.tenant = String(process.env[env.tenant] || stored.tenant || base.tenant || "common").trim() || "common";
  }
  if (id === "oidc") {
    extra.displayName = String(process.env[env.name] || stored.displayName || base.displayName).trim().slice(0, 32) || "通用 OIDC";
    extra.issuer = String(process.env[env.issuer] || stored.issuer || "").trim().replace(/\/+$/, "");
    extra.authorizationUrl = String(stored.authorizationUrl || "").trim();
    extra.tokenUrl = String(stored.tokenUrl || "").trim();
    extra.userInfoUrl = String(stored.userInfoUrl || "").trim();
    extra.scopes = String(stored.scopes || base.scopes).trim() || "openid profile email";
  }
  return { enabled, clientId, clientSecret, envLocked, ...extra };
};

/** 读取完整有效配置（含解密后 clientSecret，仅供后端内部使用） */
export const getAuthMethodsConfig = (dataDir) => {
  const db = getDb(dataDir);
  const raw = readStoredRaw(db);
  const pk = raw.passkey && typeof raw.passkey === "object" ? raw.passkey : {};
  const oauth = {};
  for (const id of OAUTH_PROVIDER_IDS) {
    oauth[id] = mergeProvider(db, id, raw.oauth?.[id]);
  }
  return {
    passkey: {
      enabled: pk.enabled === undefined ? DEFAULT_CONFIG.passkey.enabled : Boolean(pk.enabled),
      rpName: String(pk.rpName || DEFAULT_CONFIG.passkey.rpName).trim().slice(0, 48) || "QuizSprint",
      rpId: String(process.env.PASSKEY_RP_ID || pk.rpId || "").trim().toLowerCase(),
      maxPerUser: pk.maxPerUser === undefined ? 3 : Math.max(0, Math.min(20, Math.trunc(Number(pk.maxPerUser) || 0)))
    },
    oauth
  };
};

/** 面向超管后台的脱敏配置视图（不返回明文 secret，仅返回 hasSecret 标记） */
export const getAuthMethodsAdminView = (dataDir) => {
  const cfg = getAuthMethodsConfig(dataDir);
  const oauth = {};
  for (const id of OAUTH_PROVIDER_IDS) {
    const { clientSecret, ...rest } = cfg.oauth[id];
    oauth[id] = { ...rest, hasSecret: Boolean(clientSecret) };
  }
  return { passkey: cfg.passkey, oauth };
};

/** 面向公开登录页/首屏的可用登录方式清单（严格脱敏） */
export const getPublicAuthProviders = (dataDir) => {
  const cfg = getAuthMethodsConfig(dataDir);
  const oauth = [];
  for (const id of OAUTH_PROVIDER_IDS) {
    const p = cfg.oauth[id];
    const hasEndpoint = id !== "oidc" || Boolean(p.issuer || (p.authorizationUrl && p.tokenUrl && p.userInfoUrl));
    if (p.enabled && p.clientId && p.clientSecret && hasEndpoint) {
      oauth.push({
        id,
        name: id === "oidc" ? (p.displayName || "通用 OIDC") : OAUTH_PROVIDER_LABELS[id]
      });
    }
  }
  return { passkey: Boolean(cfg.passkey.enabled), oauth };
};

/** 保存超管提交的多登录方式配置（clientSecret 留空时保留旧密文，支持显式 clearSecret 清空） */
export const saveAuthMethodsConfig = (dataDir, input = {}) => {
  const db = getDb(dataDir);
  const prev = readStoredRaw(db);
  const nextPk = input.passkey && typeof input.passkey === "object" ? input.passkey : {};
  const nextOAuth = {};
  for (const id of OAUTH_PROVIDER_IDS) {
    const prevP = prev.oauth?.[id] || {};
    const inP = input.oauth?.[id] && typeof input.oauth[id] === "object" ? input.oauth[id] : {};
    let encSecret = prevP.clientSecret || "";
    if (inP.clearSecret) encSecret = "";
    else if (typeof inP.clientSecret === "string" && inP.clientSecret.trim()) {
      encSecret = encryptSecret(db, inP.clientSecret.trim());
    }
    const item = {
      enabled: inP.enabled === undefined ? Boolean(prevP.enabled) : Boolean(inP.enabled),
      clientId: inP.clientId === undefined ? String(prevP.clientId || "").trim() : String(inP.clientId || "").trim(),
      clientSecret: encSecret
    };
    if (id === "microsoft") {
      item.tenant = String(inP.tenant ?? prevP.tenant ?? "common").trim().slice(0, 64) || "common";
    }
    if (id === "oidc") {
      item.displayName = String(inP.displayName ?? prevP.displayName ?? "企业 / 校园 SSO").trim().slice(0, 32) || "通用 OIDC";
      item.issuer = String(inP.issuer ?? prevP.issuer ?? "").trim().replace(/\/+$/, "").slice(0, 240);
      item.authorizationUrl = String(inP.authorizationUrl ?? prevP.authorizationUrl ?? "").trim().slice(0, 240);
      item.tokenUrl = String(inP.tokenUrl ?? prevP.tokenUrl ?? "").trim().slice(0, 240);
      item.userInfoUrl = String(inP.userInfoUrl ?? prevP.userInfoUrl ?? "").trim().slice(0, 240);
      item.scopes = String(inP.scopes ?? prevP.scopes ?? "openid profile email").trim().slice(0, 160) || "openid profile email";
    }
    nextOAuth[id] = item;
  }
  const merged = {
    passkey: {
      enabled: nextPk.enabled === undefined ? (prev.passkey?.enabled ?? true) : Boolean(nextPk.enabled),
      rpName: String(nextPk.rpName ?? prev.passkey?.rpName ?? "QuizSprint").trim().slice(0, 48) || "QuizSprint",
      rpId: String(nextPk.rpId ?? prev.passkey?.rpId ?? "").trim().toLowerCase().slice(0, 120),
      maxPerUser: nextPk.maxPerUser === undefined ? (prev.passkey?.maxPerUser ?? 3) : Math.max(0, Math.min(20, Math.trunc(Number(nextPk.maxPerUser) || 0)))
    },
    oauth: nextOAuth
  };
  db.prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES (?, ?)").run(CONFIG_KV_KEY, JSON.stringify(merged));
  return getAuthMethodsAdminView(dataDir);
};

// ---------------- auth_challenges 一次性挑战/状态存储 ----------------

export const createAuthChallenge = (dataDir, { kind, userId = "", payload = {}, ttlMs = 5 * 60 * 1000 }) => {
  const db = getDb(dataDir);
  const nowMs = Date.now();
  const id = crypto.randomBytes(24).toString("base64url");
  db.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").run(nowMs);
  db.prepare("INSERT INTO auth_challenges (id, kind, user_id, payload_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, String(kind || ""), String(userId || ""), JSON.stringify(payload || {}), nowMs + Math.max(10_000, ttlMs), shanghaiNowIso());
  return id;
};

export const consumeAuthChallenge = (dataDir, id, expectedKind) => {
  const cleanId = String(id || "").trim();
  if (!cleanId) return null;
  const db = getDb(dataDir);
  const nowMs = Date.now();
  return withTx(db, () => {
    const row = db.prepare("SELECT * FROM auth_challenges WHERE id = ? AND kind = ?").get(cleanId, String(expectedKind || ""));
    if (!row) return null;
    db.prepare("DELETE FROM auth_challenges WHERE id = ?").run(cleanId);
    if (Number(row.expires_at) <= nowMs) return null;
    let payload = {};
    try { payload = JSON.parse(row.payload_json || "{}"); } catch { payload = {}; }
    return { id: row.id, kind: row.kind, userId: row.user_id, payload };
  });
};

// ---------------- Passkey 凭证 CRUD ----------------

const mapPasskeyRow = (r) => ({
  id: r.id,
  userId: r.user_id,
  credentialId: r.credential_id,
  alg: Number(r.alg || -7),
  signCount: Number(r.sign_count || 0),
  transports: (() => { try { return JSON.parse(r.transports_json || "[]"); } catch { return []; } })(),
  name: r.name || "通行密钥",
  aaguid: r.aaguid || "",
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at || ""
});

export const listUserPasskeys = (dataDir, userId) =>
  getDb(dataDir).prepare("SELECT * FROM user_passkeys WHERE user_id = ? ORDER BY created_at DESC").all(String(userId || "")).map(mapPasskeyRow);

export const findPasskeyByCredentialId = (dataDir, credentialId) => {
  const row = getDb(dataDir).prepare("SELECT * FROM user_passkeys WHERE credential_id = ?").get(String(credentialId || ""));
  return row ? { ...mapPasskeyRow(row), publicKeyPem: row.public_key_pem } : null;
};

export const insertUserPasskey = (dataDir, { userId, credentialId, publicKeyPem, alg = -7, signCount = 0, transports = [], name = "", aaguid = "" }) => {
  const db = getDb(dataDir);
  const id = `pk_${crypto.randomUUID().slice(0, 12)}`;
  const now = shanghaiNowIso();
  const safeName = String(name || "").trim().slice(0, 48) || "我的通行密钥";
  db.prepare(`
    INSERT INTO user_passkeys (id, user_id, credential_id, public_key_pem, alg, sign_count, transports_json, name, aaguid, created_at, last_used_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
  `).run(id, String(userId), String(credentialId), String(publicKeyPem), Number(alg), Math.max(0, Number(signCount || 0)), JSON.stringify(Array.isArray(transports) ? transports.slice(0, 6) : []), safeName, String(aaguid || ""), now);
  return mapPasskeyRow(db.prepare("SELECT * FROM user_passkeys WHERE id = ?").get(id));
};

export const updatePasskeyUsage = (dataDir, id, signCount) => {
  getDb(dataDir).prepare("UPDATE user_passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?")
    .run(Math.max(0, Number(signCount || 0)), shanghaiNowIso(), String(id));
};

export const renameUserPasskey = (dataDir, userId, id, name) => {
  const safeName = String(name || "").trim().slice(0, 48);
  if (!safeName) return { error: "名称不能为空" };
  const res = getDb(dataDir).prepare("UPDATE user_passkeys SET name = ? WHERE id = ? AND user_id = ?").run(safeName, String(id), String(userId));
  return res.changes ? { ok: true, name: safeName } : { error: "通行密钥不存在" };
};

// ---------------- OAuth 身份绑定 CRUD & 防锁死校验 ----------------

const mapOAuthRow = (r) => ({
  id: r.id,
  userId: r.user_id,
  provider: r.provider,
  providerLabel: OAUTH_PROVIDER_LABELS[r.provider] || r.provider,
  providerUid: r.provider_uid,
  providerUsername: r.provider_username || "",
  providerName: r.provider_name || "",
  providerEmail: r.provider_email || "",
  avatarUrl: r.avatar_url || "",
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at || ""
});

export const listUserOAuthBindings = (dataDir, userId) =>
  getDb(dataDir).prepare("SELECT * FROM user_oauth_identities WHERE user_id = ? ORDER BY created_at ASC").all(String(userId || "")).map(mapOAuthRow);

export const findOAuthIdentity = (dataDir, provider, providerUid) => {
  const row = getDb(dataDir).prepare("SELECT * FROM user_oauth_identities WHERE provider = ? AND provider_uid = ?")
    .get(String(provider || ""), String(providerUid || ""));
  return row ? mapOAuthRow(row) : null;
};

export const upsertOAuthIdentity = (dataDir, { userId, provider, providerUid, providerUsername = "", providerName = "", providerEmail = "", avatarUrl = "" }) => {
  const db = getDb(dataDir);
  const now = shanghaiNowIso();
  const existing = db.prepare("SELECT id, user_id FROM user_oauth_identities WHERE provider = ? AND provider_uid = ?").get(provider, providerUid);
  if (existing && existing.user_id !== userId) return { error: "该第三方账号已绑定其他本站账号，请先解绑后再试" };
  if (existing) {
    db.prepare("UPDATE user_oauth_identities SET provider_username = ?, provider_name = ?, provider_email = ?, avatar_url = ?, last_used_at = ? WHERE id = ?")
      .run(String(providerUsername || "").slice(0, 80), String(providerName || "").slice(0, 80), String(providerEmail || "").slice(0, 120), String(avatarUrl || "").slice(0, 300), now, existing.id);
    return { ok: true, binding: mapOAuthRow(db.prepare("SELECT * FROM user_oauth_identities WHERE id = ?").get(existing.id)) };
  }
  const sameProvider = db.prepare("SELECT id FROM user_oauth_identities WHERE user_id = ? AND provider = ?").get(userId, provider);
  if (sameProvider) return { error: `当前账号已绑定一个 ${OAUTH_PROVIDER_LABELS[provider] || provider} 账号，请先解绑` };
  const id = `oa_${crypto.randomUUID().slice(0, 12)}`;
  db.prepare(`
    INSERT INTO user_oauth_identities (id, user_id, provider, provider_uid, provider_username, provider_name, provider_email, avatar_url, created_at, last_used_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, provider, String(providerUid), String(providerUsername || "").slice(0, 80), String(providerName || "").slice(0, 80), String(providerEmail || "").slice(0, 120), String(avatarUrl || "").slice(0, 300), now, now);
  return { ok: true, binding: mapOAuthRow(db.prepare("SELECT * FROM user_oauth_identities WHERE id = ?").get(id)) };
};

export const touchOAuthIdentity = (dataDir, id) => {
  getDb(dataDir).prepare("UPDATE user_oauth_identities SET last_used_at = ? WHERE id = ?").run(shanghaiNowIso(), String(id));
};

/** 防锁死校验：用户至少保留一种可用登录方式（本地密码 / Passkey / OAuth） */
export const countUserAuthFactors = (dataDir, userId) => {
  const db = getDb(dataDir);
  const u = db.prepare("SELECT has_password FROM users WHERE id = ?").get(String(userId || ""));
  const hasPassword = u ? (u.has_password === undefined ? true : Boolean(u.has_password)) : false;
  const passkeys = Number(db.prepare("SELECT COUNT(*) AS cnt FROM user_passkeys WHERE user_id = ?").get(String(userId || ""))?.cnt || 0);
  const oauths = Number(db.prepare("SELECT COUNT(*) AS cnt FROM user_oauth_identities WHERE user_id = ?").get(String(userId || ""))?.cnt || 0);
  return { hasPassword, passkeys, oauths, total: (hasPassword ? 1 : 0) + passkeys + oauths };
};

export const deleteUserPasskey = (dataDir, userId, id) => {
  const db = getDb(dataDir);
  return withTx(db, () => {
    const factors = countUserAuthFactors(dataDir, userId);
    if (factors.total <= 1) return { error: "这是当前账号唯一的登录方式，请先设置登录密码或绑定其他方式后再删除" };
    const res = db.prepare("DELETE FROM user_passkeys WHERE id = ? AND user_id = ?").run(String(id), String(userId));
    return res.changes ? { ok: true } : { error: "通行密钥不存在" };
  });
};

export const deleteUserOAuthBinding = (dataDir, userId, provider) => {
  const db = getDb(dataDir);
  return withTx(db, () => {
    const factors = countUserAuthFactors(dataDir, userId);
    if (factors.total <= 1) return { error: "这是当前账号唯一的登录方式，请先设置登录密码或添加通行密钥后再解绑" };
    const res = db.prepare("DELETE FROM user_oauth_identities WHERE user_id = ? AND provider = ?").run(String(userId), String(provider));
    return res.changes ? { ok: true } : { error: "未绑定该第三方账号" };
  });
};

/** 超管强制解绑指定账号的 Passkey 或 OAuth（用于账号丢失/换绑应急处置） */
export const adminForceUnbindAuthMethod = (dataDir, userId, kind, targetId) => {
  const db = getDb(dataDir);
  if (kind === "passkey") {
    const res = db.prepare("DELETE FROM user_passkeys WHERE user_id = ? AND id = ?").run(String(userId), String(targetId));
    return res.changes ? { ok: true } : { error: "通行密钥不存在" };
  }
  if (kind === "oauth") {
    const res = db.prepare("DELETE FROM user_oauth_identities WHERE user_id = ? AND (provider = ? OR id = ?)").run(String(userId), String(targetId), String(targetId));
    return res.changes ? { ok: true } : { error: "第三方绑定不存在" };
  }
  return { error: "不支持的解绑类型" };
};

const pickUniqueUsername = (db, rawCandidate, provider) => {
  const cleaned = String(rawCandidate || "").replace(/[^a-zA-Z0-9_\u4e00-\u9fa5]/g, "").slice(0, 18);
  const base = cleaned.length >= 2 ? cleaned : `${provider}_u`;
  if (isValidUsername(base) && !db.prepare("SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)").get(base)) return base;
  for (let i = 0; i < 12; i += 1) {
    const suffix = crypto.randomBytes(2).toString("hex");
    const cand = `${base.slice(0, 19)}_${suffix}`;
    if (isValidUsername(cand) && !db.prepare("SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)").get(cand)) return cand;
  }
  return `${provider}_${crypto.randomBytes(4).toString("hex")}`.slice(0, 24);
};

/** 第三方首次登录自动建号并绑定（单事务，生成不可猜强随机密码并标记 has_password = 0） */
export const createOAuthUserWithBinding = (dataDir, { provider, profile, orgId = "", groupName = "" }) => {
  const db = getDb(dataDir);
  const orgRes = resolveOrgAssignment(db, { orgId, groupName });
  if (orgRes.error) return orgRes;
  return withTx(db, () => {
    const existed = db.prepare("SELECT user_id FROM user_oauth_identities WHERE provider = ? AND provider_uid = ?")
      .get(provider, String(profile.uid));
    if (existed) return { error: "该第三方账号已注册，请重新登录" };
    const username = pickUniqueUsername(db, profile.username || profile.name, provider);
    const nickname = String(profile.name || profile.username || username).trim().slice(0, 24) || username;
    const salt = crypto.randomBytes(16).toString("hex");
    const pwdHash = hashPassword(crypto.randomBytes(24).toString("base64url"), salt);
    const uid = `u_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = shanghaiNowIso();
    db.prepare(`
      INSERT INTO users (id, username, nickname, group_name, org_id, role, salt, password_hash, has_password, must_change_password, created_at)
      VALUES (?, ?, ?, ?, ?, 'student', ?, ?, 0, 0, ?)
    `).run(uid, username, nickname, orgRes.groupName, orgRes.orgId, salt, pwdHash, now);
    const bindId = `oa_${crypto.randomUUID().slice(0, 12)}`;
    db.prepare(`
      INSERT INTO user_oauth_identities (id, user_id, provider, provider_uid, provider_username, provider_name, provider_email, avatar_url, created_at, last_used_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(bindId, uid, provider, String(profile.uid), String(profile.username || "").slice(0, 80), String(profile.name || "").slice(0, 80), String(profile.email || "").slice(0, 120), String(profile.avatar || "").slice(0, 300), now, now);
    return {
      ok: true,
      user: {
        id: uid, username, nickname, groupName: orgRes.groupName, orgId: orgRes.orgId,
        role: "student", userRole: "student", tokenVersion: 1, mustChangePassword: false, hasPassword: false
      }
    };
  });
};
