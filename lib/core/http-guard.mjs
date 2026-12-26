import crypto from "node:crypto";
import net from "node:net";
import { shanghaiNowIso } from "./shanghai-time.mjs";

const LEGACY_CORS_PATHS = new Set(["/search", "/probe", "/questions", "/questions/import", "/banks"]);
const RATE_LIMITED_PATHS = new Set(["/api/user/login", "/api/auth/login", "/api/user/register", "/api/setup", "/api/user/password", "/probe"]);

const normalizeIp = (ip) => String(ip || "").trim().replace(/^::ffff:/i, "");
const isValidIp = (ip) => Boolean(ip && net.isIP(ip));

const isLoopbackAddr = (ip) => {
  const clean = normalizeIp(ip);
  return clean === "127.0.0.1" || clean === "::1";
};

export const getClientIp = (req) => {
  const remote = normalizeIp(req.socket?.remoteAddress);
  const trustProxy = process.env.TRUST_PROXY === "1" || (process.env.TRUST_PROXY !== "0" && isLoopbackAddr(remote));
  if (trustProxy) {
    // 仅在显式声明部署于 Cloudflare 后（TRUST_CF_HEADER=1）才采信 CF-Connecting-IP，防止普通反代下伪造绕过封禁
    if (process.env.TRUST_CF_HEADER === "1") {
      const cfIp = normalizeIp(req.headers?.["cf-connecting-ip"]);
      if (isValidIp(cfIp)) return cfIp;
    }
    const xffList = String(req.headers?.["x-forwarded-for"] || "").split(",").map(normalizeIp).filter(isValidIp);
    if (xffList.length) return xffList[xffList.length - 1];
  }
  return remote || "unknown";
};

export const isHttpsRequest = (req) => {
  if (req?.socket?.encrypted) return true;
  const remote = normalizeIp(req?.socket?.remoteAddress);
  const trustProxy = process.env.TRUST_PROXY === "1" || (process.env.TRUST_PROXY !== "0" && isLoopbackAddr(remote));
  if (!trustProxy) return false;
  const proto = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https";
};

export const applySecurityHeaders = (headers = {}) => ({
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Accept-CH": "Sec-CH-UA-Platform, Sec-CH-UA-Platform-Version, Sec-CH-UA-Model, Sec-CH-UA-Mobile, Sec-CH-UA-Arch, Sec-CH-UA-Bitness, Sec-CH-UA-WoW64, Sec-CH-UA-Form-Factors, Sec-CH-UA-Full-Version-List, Sec-CH-Prefers-Color-Scheme, Sec-CH-Prefers-Reduced-Motion, Device-Memory, DPR, Viewport-Width, ECT, RTT, Downlink",
  ...headers
});

const LEGACY_CORS_READ_PATHS = new Set(["/search", "/probe", "/banks"]);

/** 为油猴脚本接口开放跨域，写接口要求显式凭据或配置 CORS_ORIGIN，防止任意网页跨站写入本机题库 */
export const resolveCorsHeaders = (req, pathname) => {
  const allowEnv = String(process.env.CORS_ORIGIN || "").trim();
  const method = String(req?.method || "GET").toUpperCase();
  const isLegacyRead = LEGACY_CORS_READ_PATHS.has(pathname) || (pathname === "/questions" && (method === "GET" || method === "HEAD"));
  const isLegacyWrite = pathname === "/questions" || pathname === "/questions/import" || pathname.startsWith("/questions/");
  const hasExplicitKey = Boolean(req?.headers?.["x-api-key"] || req?.headers?.authorization);
  const origin = (isLegacyRead || (isLegacyWrite && (method === "OPTIONS" || hasExplicitKey))) ? "*" : allowEnv;
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    ...(origin !== "*" ? { Vary: "Origin" } : {}),
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Bank-Password, X-Exam-Code, X-Client-Meta, referer, u, t",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS"
  };
};

/** 滑动窗口内存限流器，防护暴力破解与刷接口 */
export const createRateLimiter = ({
  max = Number(process.env.RATE_LIMIT_MAX || 25),
  windowMs = 5 * 60 * 1000
} = {}) => {
  const hits = new Map();
  return {
    peek(key) {
      if (process.env.RATE_LIMIT_DISABLED === "1") return { allowed: true };
      const now = Date.now();
      const cutoff = now - windowMs;
      const prev = (hits.get(key) || []).filter((ts) => ts > cutoff);
      if (prev.length >= max) {
        hits.set(key, prev);
        const retryAfterSec = Math.max(1, Math.ceil((prev[0] + windowMs - now) / 1000));
        return { allowed: false, retryAfterSec };
      }
      if (prev.length) hits.set(key, prev);
      else hits.delete(key);
      return { allowed: true };
    },
    reset(key) {
      hits.delete(key);
    },
    check(key) {
      if (process.env.RATE_LIMIT_DISABLED === "1") return { allowed: true };
      const now = Date.now();
      const cutoff = now - windowMs;
      const prev = (hits.get(key) || []).filter((ts) => ts > cutoff);
      if (prev.length >= max) {
        hits.set(key, prev);
        const retryAfterSec = Math.max(1, Math.ceil((prev[0] + windowMs - now) / 1000));
        return { allowed: false, retryAfterSec };
      }
      prev.push(now);
      hits.set(key, prev);
      if (hits.size > 5000) {
        for (const [k, arr] of hits.entries()) {
          if (!arr.length || arr[arr.length - 1] <= cutoff) hits.delete(k);
        }
      }
      return { allowed: true };
    }
  };
};

const TOTP_RATE_PATHS = new Set(["/api/user/2fa/confirm", "/api/user/2fa", "/api/user/2fa/recovery-codes/regenerate", "/api/admin/2fa/confirm", "/api/admin/2fa", "/api/auth/recovery-lookup", "/api/auth/recovery-check-step", "/api/auth/recovery-reset-password", "/api/auth/recovery-disable-2fa", "/api/auth/recovery-complete-auto-reset"]);

const secretFailLimiter = createRateLimiter({ max: 15, windowMs: 5 * 60 * 1000 });
const secretAttemptKey = (req, scope, resourceId) => `${scope}:${getClientIp(req)}:${String(resourceId || "")}`;
const safeEqualSecretStr = (a, b) => {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
};

/** 对加密题库密码与考场口令的失败校验按 IP + 资源 ID 限流防爆破 */
export const checkSecretAttemptLimit = (req, scope, resourceId) => (
  secretFailLimiter.check(secretAttemptKey(req, scope, resourceId))
);
export const isSecretAttemptBlocked = (req, scope, resourceId) => (
  !secretFailLimiter.peek(secretAttemptKey(req, scope, resourceId)).allowed
);
export const resetSecretAttemptLimit = (req, scope, resourceId) => {
  secretFailLimiter.reset(secretAttemptKey(req, scope, resourceId));
};

/** 前置限流 + 恒定时间口令校验：超限后在比对前直接拒绝，防止继续爆破正确口令 */
export const verifyProtectedSecret = (req, scope, resourceId, submitted, expected) => {
  const key = secretAttemptKey(req, scope, resourceId);
  if (!secretFailLimiter.peek(key).allowed) return { ok: false, limited: true };
  if (safeEqualSecretStr(submitted, expected)) {
    secretFailLimiter.reset(key);
    return { ok: true, limited: false };
  }
  if (String(submitted || "").length > 0 && !secretFailLimiter.check(key).allowed) {
    return { ok: false, limited: true };
  }
  return { ok: false, limited: false };
};

export const isRateLimitedEndpoint = (method, pathname) => (
  (method === "POST" && RATE_LIMITED_PATHS.has(pathname))
  || ((method === "POST" || method === "DELETE") && TOTP_RATE_PATHS.has(pathname))
);

/** 高开销与搜题/AI/时长上报路由的分级限流档位 */
export const getRateLimitTier = (method, pathname) => {
  if (isRateLimitedEndpoint(method, pathname)) return "auth";
  if (method === "POST" && (pathname.startsWith("/api/ai/") || pathname === "/search" || pathname === "/api/user/avatar")) return "heavy";
  if (method === "GET" && pathname === "/api/search") return "heavy";
  if (method === "POST" && (pathname === "/api/user/study-time" || pathname === "/api/user/progress" || pathname === "/api/user/session-heartbeat")) return "study";
  return "";
};

/** 精简结构化访问与异常日志（默认记录错误/慢请求/关键写操作） */
export const attachRequestLogger = (req, res, pathname) => {
  if (process.env.NODE_ENV === "test") return;
  const start = Date.now();
  res.on("finish", () => {
    const ms = Date.now() - start;
    const status = res.statusCode || 200;
    const method = req.method || "GET";
    const isImportant = status >= 400 || ms >= 800 || (method !== "GET" && method !== "OPTIONS");
    const isSilentBeacon = pathname === "/api/telemetry/beacon" && status < 400;
    if (process.env.LOG_ALL === "1" || (isImportant && pathname !== "/health" && !isSilentBeacon)) {
      console.log(`[http] ${shanghaiNowIso()} ${getClientIp(req)} ${method} ${pathname} -> ${status} (${ms}ms)`);
    }
  });
};

export const registerGracefulShutdown = (server, onCleanup) => {
  let closing = false;
  let finished = false;
  const finalize = () => {
    if (finished) return;
    finished = true;
    try { onCleanup?.(); } finally { process.exit(0); }
  };
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    console.log(`[system] 收到 ${signal}，正在安全刷盘并停止服务...`);
    server.closeIdleConnections?.();
    server.close(finalize);
    setTimeout(finalize, 3000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
};
