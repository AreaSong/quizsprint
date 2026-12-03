import crypto from "node:crypto";
import { shanghaiNowIso } from "./shanghai-time.mjs";

const MAX_ERRORS = 100;
const errorRing = [];

const SECRET_RE = /(Bearer\s+[^\s"']+|sk-[A-Za-z0-9_-]{8,}|(?:api[_-]?key|token|password|secret)\s*[=:]\s*[^\s,&"']+)/gi;

const sanitizeErrorText = (raw, maxLen = 600) =>
  String(raw || "").replace(SECRET_RE, "[REDACTED]").slice(0, maxLen);

const compactStack = (stack) => String(stack || "")
  .split(/\r?\n/)
  .slice(0, 8)
  .map((line) => sanitizeErrorText(line, 240))
  .join("\n");

/** 生成短请求编号（写入 X-Request-Id，便于前后端错误关联排查） */
export const createRequestId = () => `req_${crypto.randomBytes(4).toString("hex")}`;

/** 将服务端异常写入内存环形缓冲（仅管理员排查接口可见，公网绝不直接暴露堆栈） */
export const recordServerError = ({ requestId = "", method = "", pathname = "", status = 500, error = null } = {}) => {
  const errObj = error instanceof Error ? error : null;
  const message = sanitizeErrorText(errObj ? errObj.message : String(error || "未知服务端错误"), 300);
  const entry = {
    requestId: String(requestId || createRequestId()),
    time: shanghaiNowIso(),
    method: String(method || "").toUpperCase(),
    pathname: sanitizeErrorText(pathname, 160),
    status: Number(status || 500),
    name: sanitizeErrorText(errObj?.name || "Error", 60),
    message,
    stack: compactStack(errObj?.stack || "")
  };
  errorRing.unshift(entry);
  if (errorRing.length > MAX_ERRORS) errorRing.length = MAX_ERRORS;
  return entry;
};

/** 管理员按错误编号或关键词查询最近服务端异常 */
export const listServerErrors = ({ requestId = "", q = "", limit = 50 } = {}) => {
  const rid = String(requestId || "").trim().toLowerCase();
  const kw = String(q || "").trim().toLowerCase();
  const max = Math.min(MAX_ERRORS, Math.max(1, Number(limit || 50)));
  return errorRing.filter((item) => {
    if (rid && !item.requestId.toLowerCase().includes(rid)) return false;
    if (kw && !`${item.requestId} ${item.pathname} ${item.message} ${item.stack}`.toLowerCase().includes(kw)) return false;
    return true;
  }).slice(0, max);
};

/** 清空服务端内存异常缓冲 */
export const clearServerErrors = () => {
  const removed = errorRing.length;
  errorRing.length = 0;
  return { ok: true, removed };
};
