import crypto from "node:crypto";
import { broadcastClusterEvent, onClusterEvent } from "../core/cluster-ipc.mjs";

const ADMIN_COOKIE = "as_qb_session";
const USER_COOKIE = "as_qb_user";
const DEVICE_BIND_COOKIE = "qs_dev_bind";
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEVICE_COOKIE_TTL_SEC = 365 * 24 * 60 * 60;

let persistedSecret = "";
let boundAuthDb = null;
let lastSecretReloadMs = 0;
const generatedSecret = crypto.randomBytes(32).toString("hex");
const generatedPassword = crypto.randomBytes(6).toString("base64url");

export const getAdminPassword = () => process.env.ADMIN_PASSWORD || generatedPassword;
export const isUsingGeneratedPassword = () => !process.env.ADMIN_PASSWORD || process.env.QS_ADMIN_PASSWORD_GENERATED === "1";
const getSecret = () => process.env.AUTH_SECRET || persistedSecret || generatedSecret;

export const hashPassword = (password, salt) => crypto.scryptSync(String(password), salt, 64).toString("hex");
/** 异步多核密码哈希：走 libuv 原生线程池并行计算，避免高并发登录阻塞 Node 主事件循环 */
export const hashPasswordAsync = (password, salt) => new Promise((resolve, reject) => {
  crypto.scrypt(String(password), salt, 64, (err, buf) => (err ? reject(err) : resolve(buf.toString("hex"))));
});

/** 从数据库重新加载签名密钥（用于 Cluster 跨进程轮换同步） */
export const reloadAuthSecret = (db = boundAuthDb) => {
  if (process.env.AUTH_SECRET || !db) return false;
  try {
    const row = db.prepare("SELECT value_json FROM kv_store WHERE key = 'auth_secret'").get();
    if (row?.value_json) {
      const val = JSON.parse(row.value_json);
      if (typeof val === "string" && val.length >= 32) {
        persistedSecret = val;
        lastSecretReloadMs = Date.now();
        return true;
      }
    }
  } catch { /* ignore */ }
  return false;
};

onClusterEvent("auth_secret_rotated", () => { reloadAuthSecret(); });

/** 服务启动时绑定持久化签名密钥（未设 AUTH_SECRET 时写入 kv_store，避免重启全员掉线） */
export const initAuthSecret = (db) => {
  if (db) boundAuthDb = db;
  if (process.env.AUTH_SECRET || !db) return;
  try {
    if (reloadAuthSecret(db)) return;
    const created = crypto.randomBytes(32).toString("hex");
    db.prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES ('auth_secret', ?)").run(JSON.stringify(created));
    persistedSecret = created;
    lastSecretReloadMs = Date.now();
  } catch { /* ignore */ }
};

const signPayload = (payloadB64) => crypto
  .createHmac("sha256", getSecret())
  .update(payloadB64)
  .digest("base64url");

const createToken = (data, ttlMs = TOKEN_TTL_MS) => {
  const safeTtl = Math.max(60 * 1000, Number(ttlMs || TOKEN_TTL_MS));
  const payload = { ...data, exp: Date.now() + safeTtl };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${payloadB64}.${signPayload(payloadB64)}`;
};

/** 紧急轮换持久化签名密钥（使全站旧 Cookie 立即失效并广播至全部 Cluster Worker） */
export const rotateAuthSecret = (db) => {
  if (!db) return { ok: false };
  if (process.env.AUTH_SECRET) return { ok: false, reason: "env_locked" };
  boundAuthDb = db;
  const created = crypto.randomBytes(32).toString("hex");
  db.prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES ('auth_secret', ?)").run(JSON.stringify(created));
  persistedSecret = created;
  lastSecretReloadMs = Date.now();
  broadcastClusterEvent("auth_secret_rotated");
  return { ok: true };
};

const verifySig = (payloadB64, sig) => {
  const expectedSig = signPayload(payloadB64);
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
};

const verifyToken = (token) => {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  if (!verifySig(payloadB64, sig)) {
    // 若其他 Worker 刚轮换密钥且 IPC 存在微秒延迟，按 1s 节流重读一次数据库密钥兜底
    if (!process.env.AUTH_SECRET && boundAuthDb && Date.now() - lastSecretReloadMs > 1000) {
      reloadAuthSecret(boundAuthDb);
      if (!verifySig(payloadB64, sig)) return null;
    } else {
      return null;
    }
  }
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    return Number(payload.exp) > Date.now() ? payload : null;
  } catch {
    return null;
  }
};

export const createSessionToken = (ttlOrOpts = TOKEN_TTL_MS) => {
  const opts = typeof ttlOrOpts === "object" && ttlOrOpts !== null ? ttlOrOpts : { ttlMs: ttlOrOpts };
  return createToken({ role: "admin", ...(opts.sessionId ? { sid: String(opts.sessionId) } : {}) }, opts.ttlMs || TOKEN_TTL_MS);
};
export const createUserToken = (user, { sessionId = "", ttlMs = TOKEN_TTL_MS } = {}) =>
  createToken({
    role: "user",
    id: user.id,
    username: user.username,
    nickname: user.nickname,
    userRole: user.role || user.userRole || "student",
    tv: Number(user.tokenVersion ?? user.token_version ?? 1),
    ...(sessionId ? { sid: String(sessionId) } : {})
  }, ttlMs);

export const safeEqualStr = (a, b) => {
  const actualBuf = Buffer.from(String(a || ""), "utf8");
  const expectedBuf = Buffer.from(String(b || ""), "utf8");
  if (!expectedBuf.length || actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
};

export const verifyPassword = (input) => safeEqualStr(input, getAdminPassword());

const parseCookies = (cookieHeader) => {
  const result = {};
  for (const part of String(cookieHeader || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const rawVal = part.slice(idx + 1).trim();
    try {
      result[part.slice(0, idx).trim()] = decodeURIComponent(rawVal);
    } catch {
      result[part.slice(0, idx).trim()] = rawVal;
    }
  }
  return result;
};

export const getUserSessionIdFromRequest = (req) => {
  const cookies = parseCookies(req?.headers?.cookie);
  const uPayload = verifyToken(cookies[USER_COOKIE]);
  return uPayload?.role === "user" && uPayload.sid ? String(uPayload.sid) : "";
};

export const getAdminSessionIdFromRequest = (req) => {
  const cookies = parseCookies(req?.headers?.cookie);
  const aPayload = verifyToken(cookies[ADMIN_COOKIE]);
  return aPayload?.role === "admin" && aPayload.sid ? String(aPayload.sid) : "";
};

export const getSessionIdFromRequest = (req) => getUserSessionIdFromRequest(req) || getAdminSessionIdFromRequest(req);

export const getAllSessionIdsFromRequest = (req) => [...new Set([getUserSessionIdFromRequest(req), getAdminSessionIdFromRequest(req)].filter(Boolean))];

export const getAdminCookiePayload = (req) => {
  const cookies = parseCookies(req?.headers?.cookie);
  const payload = verifyToken(cookies[ADMIN_COOKIE]);
  return payload?.role === "admin" ? payload : null;
};

const reqUserCache = new WeakMap();
const reqAdminCache = new WeakMap();

export const getUserFromRequest = (req, userStore = null) => {
  if (req?._qsApiKeyUser) return req._qsApiKeyUser;
  const cookieHeader = String(req?.headers?.cookie || "");
  if (req && typeof req === "object") {
    const hit = reqUserCache.get(req);
    if (hit && hit.cookie === cookieHeader && hit.store === userStore) return hit.val;
  }
  const cookies = parseCookies(cookieHeader);
  const payload = verifyToken(cookies[USER_COOKIE]);
  let resolved = null;
  if (payload?.role === "user" && payload.id) {
    if (userStore?.getUserById) {
      const dbUser = userStore.getUserById(payload.id);
      if (dbUser && !dbUser.disabled && Number(payload.tv || 1) === Number(dbUser.tokenVersion || 1)) {
        const active = !payload.sid || typeof userStore.checkSessionActive !== "function"
          || userStore.checkSessionActive(payload.sid, dbUser.id, req);
        if (active) resolved = { ...dbUser, ...(payload.sid ? { sessionId: String(payload.sid) } : {}) };
      }
    } else {
      resolved = {
        id: payload.id,
        username: payload.username,
        nickname: payload.nickname,
        userRole: payload.userRole || "student",
        tokenVersion: Number(payload.tv || 1),
        ...(payload.sid ? { sessionId: String(payload.sid) } : {})
      };
    }
  }
  if (req && typeof req === "object") {
    reqUserCache.set(req, { cookie: cookieHeader, store: userStore, val: resolved });
  }
  return resolved;
};

const isValidAdminPayload = (payload, userStore, req) => {
  if (payload?.role !== "admin") return false;
  if (payload.sid && userStore?.checkSessionActive) {
    return Boolean(userStore.checkSessionActive(payload.sid, "__admin_password__", req));
  }
  return true;
};

export const isAdminRequest = (req, expectedApiKey = "", userStore = null) => {
  const cookieHeader = String(req?.headers?.cookie || "");
  const xApiKey = String(req?.headers?.["x-api-key"] || "").trim();
  const authHeader = String(req?.headers?.authorization || "");
  const cacheSig = `${cookieHeader}\0${xApiKey}\0${authHeader}\0${expectedApiKey || ""}\0${req?._qsApiKeyUser ? 1 : 0}`;
  if (req && typeof req === "object") {
    const hit = reqAdminCache.get(req);
    if (hit && hit.sig === cacheSig && hit.store === userStore) return hit.val;
  }
  let ok = false;
  const cookies = parseCookies(cookieHeader);
  const payload = verifyToken(cookies[ADMIN_COOKIE]);
  if (isValidAdminPayload(payload, userStore, req)) ok = true;
  else if (!req?._qsApiKeyUser && getUserFromRequest(req, userStore)?.userRole === "admin") ok = true;
  else if (expectedApiKey && xApiKey && safeEqualStr(xApiKey, expectedApiKey)) ok = true;
  else if (authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (isValidAdminPayload(verifyToken(bearer), userStore, req) || (expectedApiKey && safeEqualStr(bearer, expectedApiKey))) {
      ok = true;
    }
  }
  if (req && typeof req === "object") {
    reqAdminCache.set(req, { sig: cacheSig, store: userStore, val: ok });
  }
  return ok;
};

const buildCookie = (name, value, maxAge, secure) => {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`
  ];
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
};

export const buildSessionCookie = (token, secure = false, ttlMs = TOKEN_TTL_MS) =>
  buildCookie(ADMIN_COOKIE, token, Math.max(60, Math.floor((ttlMs || TOKEN_TTL_MS) / 1000)), secure);
export const buildClearSessionCookie = () => buildCookie(ADMIN_COOKIE, "", 0, false);

export const buildUserCookie = (token, secure = false, ttlMs = TOKEN_TTL_MS) =>
  buildCookie(USER_COOKIE, token, Math.max(60, Math.floor((ttlMs || TOKEN_TTL_MS) / 1000)), secure);
export const buildClearUserCookie = () => buildCookie(USER_COOKIE, "", 0, false);

/** 生成不可预测的服务端设备绑定标识，防止跨设备复制前端 localStorage 克隆 Cookie */
export const generateServerDeviceId = () => `DEV-S${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

/** 服务端签发不可篡改的 HttpOnly 设备绑定 Cookie，加固考场 lock_first 与账号设备锁 */
export const buildBoundDeviceCookie = (deviceId, secure = false) => {
  const clean = String(deviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
  if (!clean) return "";
  const token = createToken({ kind: "dev", did: clean }, DEVICE_COOKIE_TTL_SEC * 1000);
  return buildCookie(DEVICE_BIND_COOKIE, token, DEVICE_COOKIE_TTL_SEC, secure);
};

export const getBoundDeviceIdFromRequest = (req) => {
  if (typeof req?._qsBoundDeviceId === "string" && req._qsBoundDeviceId.length >= 4) {
    return req._qsBoundDeviceId.slice(0, 32);
  }
  const cookies = parseCookies(req?.headers?.cookie);
  const payload = verifyToken(cookies[DEVICE_BIND_COOKIE]);
  if (payload?.kind === "dev" && typeof payload.did === "string" && payload.did.length >= 4) {
    return payload.did.slice(0, 32);
  }
  return "";
};
