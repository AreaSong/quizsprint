import "./lib/core/load-env.mjs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pickLocalAiConfig } from "./lib/services/ai.mjs";
import { enforceLayeredApiKey } from "./lib/services/api-key-guard.mjs";
import { recordAuditLog } from "./lib/services/audit.mjs";
import {
  getAdminPassword, getUserFromRequest, initAuthSecret, isAdminRequest, isUsingGeneratedPassword
} from "./lib/services/auth.mjs";
import { startAutoBackupScheduler } from "./lib/services/auto-backup.mjs";
import { startClientTelemetryPersistence } from "./lib/services/client-rum.mjs";
import { beginHttpRequest, recordHttpTraffic, startHostMetricsSampler } from "./lib/services/host-metrics.mjs";
import { stopWebBenchmark } from "./lib/services/bench-runner.mjs";
import { isRestoreRecoveryRequired, recoverInterruptedRestore } from "./lib/services/db-restore.mjs";
import { handleApiRoutes, handleLegacyRoutes } from "./lib/routes/index.mjs";
import { buildJsonTemplatePayload } from "./lib/services/doc-templates.mjs";
import { isClusterWorker, requestClusterRestart } from "./lib/core/cluster-ipc.mjs";
import { closeAllDbs, getDb } from "./lib/core/db.mjs";
import { createRequestId, recordServerError } from "./lib/core/error-tracker.mjs";
import { compressBufferIfWorth, mergeVaryHeader } from "./lib/core/http-compress.mjs";
import {
  applySecurityHeaders, attachRequestLogger, getClientIp,
  registerGracefulShutdown, resolveCorsHeaders
} from "./lib/core/http-guard.mjs";
import { createExamStore } from "./lib/stores/exam-store.mjs";
import { startRemoteTodoSyncScheduler, tryProxyRemoteTodo } from "./lib/services/remote-dev-proxy.mjs";
import { resolveScopedApiKeyFromReq } from "./lib/stores/scoped-key-store.mjs";
import { enforceRequestSecurity } from "./lib/services/security-guard.mjs";
import { enforceActiveExamLock } from "./lib/services/exam-security.mjs";
import { getSecurityPolicy, notifySecurityWebhook } from "./lib/services/security-policy.mjs";
import { ensureSetupToken, getSiteConfig, writeGeneratedAdminPasswordFile } from "./lib/stores/site-store.mjs";
import { createStaticFileHandler } from "./lib/core/static-server.mjs";
import { createStore } from "./lib/stores/store.mjs";
import { startUpdateProbeScheduler } from "./lib/services/system-updater.mjs";
import { createUserStore } from "./lib/stores/user-store.mjs";
import { APP_VERSION } from "./lib/core/version.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT) || 8787;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY_BYTES = 24 * 1024 * 1024;
const MAX_RAW_BODY_BYTES = 64 * 1024 * 1024;

recoverInterruptedRestore(DATA_DIR);
initAuthSecret(getDb(DATA_DIR));
const store = createStore(DATA_DIR);
const userStore = createUserStore(DATA_DIR);
const examStore = createExamStore(DATA_DIR);

const TEMPLATE = buildJsonTemplatePayload();

const sendJson = (res, status, payload, extraHeaders = {}) => {
  const rawBody = status === 204 ? Buffer.alloc(0) : Buffer.from(JSON.stringify(payload), "utf8");
  const baseHeaders = applySecurityHeaders({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(res._qsRequestId ? { "X-Request-Id": res._qsRequestId } : {}),
    ...(res._qsCors || {}),
    ...extraHeaders
  });
  const canCompress = status !== 204 && !baseHeaders["Content-Encoding"] && !baseHeaders["content-encoding"];
  const { body, encoding } = canCompress
    ? compressBufferIfWorth(rawBody, res._qsAcceptEncoding)
    : { body: rawBody, encoding: "" };
  if (encoding) {
    baseHeaders["Content-Encoding"] = encoding;
    baseHeaders.Vary = mergeVaryHeader(baseHeaders.Vary || baseHeaders.vary, "Accept-Encoding");
  }
  if (status !== 204) baseHeaders["Content-Length"] = String(body.length);
  res.writeHead(status, baseHeaders);
  res.end(body);
};

const sendDownload = (res, filename, payload) => {
  const safeName = encodeURIComponent(filename);
  res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename*=UTF-8''${safeName}`,
    ...(res._qsRequestId ? { "X-Request-Id": res._qsRequestId } : {}),
    ...(res._qsCors || {})
  }));
  res.end(`${JSON.stringify(payload, null, 2)}\n`);
};

const serveSafeFile = createStaticFileHandler({
  publicDir: PUBLIC_DIR,
  uploadsDir: UPLOADS_DIR,
  appVersion: APP_VERSION,
  sendJson
});

const readRawBody = (req, limit = MAX_RAW_BODY_BYTES) => new Promise((resolve, reject) => {
  let size = 0;
  const chunks = [];
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > limit) {
      reject(Object.assign(new Error(`请求体过大（超过 ${Math.round(limit / 1024 / 1024)}MB）`), { statusCode: 413 }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => resolve(Buffer.concat(chunks)));
  req.on("error", reject);
});

const readBody = async (req, limit = MAX_BODY_BYTES) => {
  const cap = Math.min(MAX_BODY_BYTES, Math.max(1024, Number(limit) || MAX_BODY_BYTES));
  const buf = await readRawBody(req, cap);
  const text = buf.toString("utf8").trim();
  if (!text) return {};
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    throw Object.assign(new Error("JSON 格式无效"), { statusCode: 400 });
  }
  if (parsed === null || typeof parsed !== "object") {
    throw Object.assign(new Error("请求体必须为 JSON 对象或数组"), { statusCode: 400 });
  }
  return parsed;
};

const requireAdmin = (req, res) => {
  if (isAdminRequest(req, userStore.getApiKey(), userStore)) return true;
  if (getUserFromRequest(req, userStore) || resolveScopedApiKeyFromReq(req, DATA_DIR)) {
    sendJson(res, 403, { code: 403, msg: "当前账号权限不足，仅限超级管理员操作" });
    return false;
  }
  sendJson(res, 401, { code: 401, msg: "需要管理员登录或有效 X-API-Key" });
  return false;
};

const requireGuestAllowed = (req, res) => {
  if (getSiteConfig(DATA_DIR).allowGuestBrowse !== false) return true;
  if (getUserFromRequest(req, userStore) || isAdminRequest(req, userStore.getApiKey(), userStore) || resolveScopedApiKeyFromReq(req, DATA_DIR)) return true;
  sendJson(res, 401, { code: 401, msg: "站点已关闭访客浏览，请先登录账号" });
  return false;
};

const FORCE_PWD_ALLOW = new Set(["/health", "/api/bootstrap", "/api/auth/me", "/api/site/info", "/api/user/me", "/api/user/login", "/api/user/register", "/api/user/password", "/api/user/logout", "/api/auth/logout", "/api/telemetry/beacon"]);
const isProtectedByForcePwd = (p) => p.startsWith("/api/") || p.startsWith("/uploads/") || ["/banks", "/questions", "/questions/import", "/export", "/export.json", "/search", "/probe"].includes(p);

const createAuditLogger = (req) => (action, target = "", detail = "") => {
  const u = getUserFromRequest(req, userStore);
  const sk = req._qsApiKey || (u ? null : resolveScopedApiKeyFromReq(req, DATA_DIR));
  const actor = sk
    ? `Key[${sk.tier || "org"}]: ${sk.name} (${sk.id}${sk.createdBy ? ` · by ${sk.createdBy}` : ""})`
    : (req._qsRootApiKey ? "Key[root]: 超级管理员根密钥 (L0)" : (u ? `${u.nickname || u.username} (${u.username})` : "管理员"));
  const ip = getClientIp(req);
  recordAuditLog(DATA_DIR, { actor, actorRole: sk ? `api_key_${sk.tier || "org"}` : (req._qsRootApiKey ? "api_key_root" : (u?.userRole || "admin")), action, target, detail, ip });
  if (/delete|clear|restore|kick_all|2fa|policy|rotate/i.test(action)) {
    notifySecurityWebhook(DATA_DIR, { eventType: "high_audit", severity: "high", ip, username: actor, detail: `${action} ${target} ${detail}`.trim() });
  }
};

const scheduleGracefulRestart = () => {
  if (isClusterWorker()) {
    setTimeout(() => { requestClusterRestart(); }, 250);
    return;
  }
  setTimeout(() => {
    let exited = false;
    const finish = () => { if (exited) return; exited = true; try { closeAllDbs(); } catch { /* ignore */ } process.exit(0); };
    try { stopAutoBackup(); stopUpdateProbe(); stopRemoteTodoSync(); stopTelemetryPersist(); stopHostMetrics(); stopWebBenchmark(); } catch { /* ignore */ }
    server.closeIdleConnections?.();
    server.close(finish);
    setTimeout(finish, 1500);
  }, 400);
};

const handleApi = async (req, res, url) => {
  if (await tryProxyRemoteTodo(req, res, url, { dataDir: DATA_DIR, repoDir: __dirname, userStore, readRawBody, sendJson })) return;
  const apiCtx = {
    store, userStore, examStore, uploadsDir: UPLOADS_DIR, dataDir: DATA_DIR, repoDir: __dirname,
    template: TEMPLATE, readBody, readRawBody, sendJson, sendDownload, requireAdmin, requireGuestAllowed,
    pickLocalAiConfig: (body) => pickLocalAiConfig(body, { allowPrivate: isAdminRequest(req, userStore.getApiKey(), userStore) && process.env.ALLOW_LOCAL_AI === "1" }),
    audit: createAuditLogger(req), onRequestRestart: scheduleGracefulRestart
  };
  if (await handleApiRoutes(req, res, url, apiCtx)) return;
  sendJson(res, 404, { code: 404, msg: "接口不存在" });
};

const server = http.createServer(async (req, res) => {
  const requestId = createRequestId();
  res._qsRequestId = requestId;
  res._qsAcceptEncoding = req.headers?.["accept-encoding"] || "";
  const reqStartNs = process.hrtime.bigint();
  const bytesAtStart = req.socket?.bytesWritten || 0;
  const bytesInAtStart = req.socket?.bytesRead || 0;
  beginHttpRequest();
  let reqMetricDone = false;
  const finishHttpMetric = () => {
    if (reqMetricDone) return;
    reqMetricDone = true;
    const ms = Number(process.hrtime.bigint() - reqStartNs) / 1e6;
    const outDelta = Math.max(0, (req.socket?.bytesWritten || 0) - bytesAtStart);
    const inDelta = Math.max(0, (req.socket?.bytesRead || 0) - bytesInAtStart);
    recordHttpTraffic({
      bytesOut: outDelta || Number(res.getHeader?.("Content-Length") || 0),
      bytesIn: inDelta || Number(req.headers?.["content-length"] || 0),
      status: res.statusCode || 200,
      ms,
      finish: true
    });
  };
  res.once("finish", finishHttpMetric);
  res.once("close", finishHttpMetric);
  let reqPathname = "";
  try {
    let url;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host || `${HOST}:${PORT}`}`);
    } catch {
      throw Object.assign(new Error("请求地址或 Host 请求头格式非法"), { statusCode: 400 });
    }
    reqPathname = url.pathname;
    res._qsCors = resolveCorsHeaders(req, url.pathname);
    attachRequestLogger(req, res, url.pathname);
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }
    if (isRestoreRecoveryRequired(DATA_DIR)) {
      sendJson(res, 503, { code: 503, msg: "附件恢复未结束，服务暂不可用" });
      return;
    }
    if (!enforceRequestSecurity(DATA_DIR, req, res, url, { userStore, sendJson })) return;
    if (!enforceLayeredApiKey(req, res, { dataDir: DATA_DIR, userStore, pathname: url.pathname, method: req.method, sendJson })) return;
    if (!enforceActiveExamLock(DATA_DIR, req, res, url.pathname, { userStore, sendJson })) return;
    if (isProtectedByForcePwd(url.pathname) && !FORCE_PWD_ALLOW.has(url.pathname) && getUserFromRequest(req, userStore)?.mustChangePassword) {
      sendJson(res, 403, { code: 403, mustChangePassword: true, msg: "首次登录请先修改初始密码" });
      return;
    }
    const handledLegacy = await handleLegacyRoutes(req, res, url, {
      store, userStore, readBody, sendJson, sendDownload, requireGuestAllowed, template: TEMPLATE
    });
    if (handledLegacy) return;
    if (url.pathname.startsWith("/api/") || url.pathname === "/health") {
      await handleApi(req, res, url);
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/uploads/")) {
      if (!requireGuestAllowed(req, res)) return;
      if (serveSafeFile(UPLOADS_DIR, url.pathname.slice(9), req, res)) return;
      sendJson(res, 404, { code: 404, msg: "附件不存在" });
      return;
    }
    if (req.method === "GET") {
      const rel = url.pathname === "/" || url.pathname === "/admin" ? "index.html" : url.pathname.replace(/^\/+/, "");
      req._qsMaintLock = Boolean(getSecurityPolicy(DATA_DIR).maintenance?.enabled && !isAdminRequest(req, userStore.getApiKey(), userStore));
      if (serveSafeFile(PUBLIC_DIR, rel, req, res)) return;
      serveSafeFile(PUBLIC_DIR, "index.html", req, res);
      return;
    }
    sendJson(res, 404, { code: 404, msg: "资源不存在" });
  } catch (error) {
    const status = Number(error?.statusCode);
    const isClient = status >= 400 && status < 500;
    if (!isClient) {
      recordServerError({ requestId, method: req.method, pathname: reqPathname, status: 500, error });
      console.error(`[server][${requestId}]`, error);
    }
    if (!res.headersSent) {
      sendJson(res, isClient ? status : 500, {
        code: isClient ? status : 500,
        requestId,
        msg: isClient ? error.message : `服务内部错误（错误编号：${requestId}）`
      });
    }
  }
});

// 显式对齐反代长连接与 AI SSE / 64MB 备份上传超时，避免 Node 默认 5s keep-alive 触发反代 502
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 180_000;

const workerMode = isClusterWorker();
const stopAutoBackup = workerMode ? () => {} : startAutoBackupScheduler(DATA_DIR, UPLOADS_DIR);
const stopUpdateProbe = workerMode ? () => {} : startUpdateProbeScheduler(__dirname);
const stopRemoteTodoSync = workerMode ? () => {} : startRemoteTodoSyncScheduler(DATA_DIR, __dirname);
const stopTelemetryPersist = startClientTelemetryPersistence(DATA_DIR);
const stopHostMetrics = startHostMetricsSampler();
registerGracefulShutdown(server, () => {
  stopAutoBackup();
  stopUpdateProbe();
  stopRemoteTodoSync();
  stopTelemetryPersist();
  stopHostMetrics();
  stopWebBenchmark();
  closeAllDbs();
});

server.listen(PORT, HOST, () => {
  if (workerMode) return;
  console.log(`QuizSprint v${APP_VERSION} 已启动：http://${HOST}:${PORT}`);
  console.log(`数据目录：${DATA_DIR}`);
  const setupTokenPath = ensureSetupToken(DATA_DIR);
  if (setupTokenPath) {
    console.log(`检测到空库待初始化，一次性部署凭据已写入受保护文件：${setupTokenPath}（0600 权限，完成初始化后自动销毁）`);
  }
  if (isUsingGeneratedPassword()) {
    const pwdFile = writeGeneratedAdminPasswordFile(DATA_DIR, getAdminPassword());
    console.log(`未设置 ADMIN_PASSWORD，本次随机兜底管理密码已写入受保护文件：${pwdFile}（0600 权限，禁止在日志中明文输出）`);
  } else {
    console.log("已启用环境变量 ADMIN_PASSWORD 管理鉴权");
  }
});
