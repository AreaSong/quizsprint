/**
 * 高频只读 JSON 接口的弱 ETag + If-None-Match (304) 协商缓存原语。
 *
 * 安全不变量：
 * - ETag 哈希必纳入鉴权/角色隔离键（scopeKey），且响应强制 `Cache-Control: private, no-cache` 与 `Vary`，
 *   严禁共享代理缓存或跨用户/跨权限串缓存；
 * - 携带 `Set-Cookie` 时自动跳过 304，确保会话 Cookie 永不丢失。
 */
import crypto from "node:crypto";
import http from "node:http";
import { compressBufferIfWorth, mergeVaryHeader } from "./http-compress.mjs";
import { applySecurityHeaders } from "./http-guard.mjs";

const DEFAULT_VARY = "Accept-Encoding, Cookie, Authorization, X-API-Key, X-Bank-Password";

export const matchesIfNoneMatch = (headerValue, etag) => {
  const raw = String(headerValue || "").trim();
  if (!raw || !etag) return false;
  if (raw === "*") return true;
  const target = etag.replace(/^W\//i, "");
  return raw.split(",").some((item) => {
    const token = item.trim();
    return token === etag || token.replace(/^W\//i, "") === target;
  });
};

export const computeWeakJsonEtag = (rawBuf, scopeKey = "") => {
  const hash = crypto.createHash("sha1")
    .update(String(scopeKey || ""))
    .update("\0")
    .update(rawBuf)
    .digest("hex")
    .slice(0, 16);
  return `W/"j-${hash}"`;
};

/** 构造严格按身份与凭证隔离的 ETag 作用域键，防止不同角色/API Key/密码解锁态复用同一 ETag */
export const buildAuthEtagScope = ({ userId = "", role = "", isSuperAdmin = false, isOrgManager = false, apiKeyId = "", extra = "" } = {}) =>
  [userId || "anon", role || "", isSuperAdmin ? "sa" : "", isOrgManager ? "om" : "", apiKeyId || "", extra || ""].join("|");

/**
 * 发送支持弱 ETag 304 协商缓存的 JSON 响应。
 * 当调用方在测试 mock res 环境中（无 writeHead 或需走自定义 sendJson）可自动兼容。
 */
export const sendJsonCached = (req, res, payload, {
  scopeKey = "",
  extraHeaders = {},
  vary = DEFAULT_VARY,
  cacheControl = "private, no-cache",
  fallbackSendJson = null
} = {}) => {
  const hasSetCookie = Boolean(extraHeaders["Set-Cookie"] || extraHeaders["set-cookie"]);
  const rawBuf = Buffer.from(JSON.stringify(payload), "utf8");
  const etag = computeWeakJsonEtag(rawBuf, scopeKey);

  // 合并 CORS / 调用方 / ETag 必需的 Vary 字段，防止对象展开顺序覆盖 Origin 或 Cookie
  const { Vary: extraVaryUpper, vary: extraVaryLower, ...cleanExtra } = extraHeaders;
  const corsHeaders = { ...(res._qsCors || {}) };
  const corsVary = corsHeaders.Vary || corsHeaders.vary || "";
  delete corsHeaders.Vary;
  delete corsHeaders.vary;
  const initialVary = [corsVary, extraVaryUpper, extraVaryLower].filter(Boolean).join(", ");
  const varyHeader = vary.split(",").reduce(
    (acc, token) => mergeVaryHeader(acc, token.trim()),
    initialVary
  );

  if (!hasSetCookie && matchesIfNoneMatch(req?.headers?.["if-none-match"], etag)) {
    const headers304 = applySecurityHeaders({
      "Cache-Control": cacheControl,
      ETag: etag,
      ...(res._qsRequestId ? { "X-Request-Id": res._qsRequestId } : {}),
      ...corsHeaders,
      ...cleanExtra,
      Vary: varyHeader
    });
    res.writeHead(304, headers304);
    res.end();
    return { status: 304, etag, bytes: 0 };
  }

  const mergedExtra = {
    "Cache-Control": cacheControl,
    ETag: etag,
    ...cleanExtra,
    Vary: varyHeader
  };

  // 真实 HTTP 响应（http.ServerResponse）直接复用已序列化的 rawBuf 并压缩，彻底消除二次 JSON.stringify 开销；
  // 单测纯对象 mock res 则继续透传给 fallbackSendJson 以兼容测试桩断言
  if (!(res instanceof http.ServerResponse) && typeof fallbackSendJson === "function") {
    fallbackSendJson(res, 200, payload, mergedExtra);
    return { status: 200, etag, bytes: rawBuf.length };
  }

  const headers = applySecurityHeaders({
    "Content-Type": "application/json; charset=utf-8",
    ...(res._qsRequestId ? { "X-Request-Id": res._qsRequestId } : {}),
    ...corsHeaders,
    ...mergedExtra
  });
  const canCompress = !headers["Content-Encoding"] && !headers["content-encoding"];
  const { body, encoding } = canCompress
    ? compressBufferIfWorth(rawBuf, res._qsAcceptEncoding || req?.headers?.["accept-encoding"] || "")
    : { body: rawBuf, encoding: "" };
  if (encoding) {
    headers["Content-Encoding"] = encoding;
    headers.Vary = mergeVaryHeader(headers.Vary, "Accept-Encoding");
  }
  headers["Content-Length"] = String(body.length);
  res.writeHead(200, headers);
  res.end(body);
  return { status: 200, etag, bytes: body.length };
};
