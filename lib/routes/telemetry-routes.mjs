/**
 * 前端静默错误与性能遥测（RUM）HTTP 路由：
 * - POST /api/telemetry/beacon：无感上报入口（严格频控、只收脱敏指标）
 * - GET /api/admin/telemetry/overview：超管聚合看板
 * - DELETE /api/admin/telemetry/overview：超管清空内存缓冲
 */
import { createRouter } from "../core/router.mjs";
import { requireSuperAdminMw } from "../core/route-guards.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { getClientIp } from "../core/http-guard.mjs";
import { getUserFromRequest, isAdminRequest } from "../services/auth.mjs";
import { getSessionDeviceId } from "../stores/session-store.mjs";
import {
  clearClientTelemetry,
  getClientTelemetryOverview,
  recordClientTelemetryBeacon
} from "../services/client-rum.mjs";

const router = createRouter();
export const listRoutes = router.listRoutes;

const BEACON_WINDOW_MS = 60_000;
const BEACON_MAX_AUTH_PER_IP = 40;
const BEACON_MAX_GUEST_PER_IP = 8;
const ipHits = new Map();

const allowBeaconIp = (ip = "", isAuthed = false) => {
  const key = `${isAuthed ? "a" : "g"}:${String(ip || "unknown").slice(0, 64)}`;
  const max = isAuthed ? BEACON_MAX_AUTH_PER_IP : BEACON_MAX_GUEST_PER_IP;
  const now = Date.now();
  const prev = ipHits.get(key);
  if (!prev || now >= prev.resetAt) {
    if (ipHits.size > 4000) ipHits.clear();
    ipHits.set(key, { count: 1, resetAt: now + BEACON_WINDOW_MS });
    return true;
  }
  prev.count += 1;
  return prev.count <= max;
};

router.post("/api/telemetry/beacon", async (rc) => {
  const ip = getClientIp(rc.req);
  const user = rc.userStore ? getUserFromRequest(rc.req, rc.userStore) : null;
  const isAdmin = rc.userStore ? isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore) : false;
  const isAuthed = Boolean(user || isAdmin);
  if (!allowBeaconIp(ip, isAuthed)) {
    return rc.sendJson(rc.res, 429, { code: 429, msg: "遥测上报过于频繁" });
  }
  let body = null;
  try {
    body = await rc.readBody(rc.req, 24 * 1024);
  } catch {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "无效的遥测载荷" });
  }
  const boundDeviceId = user?.sessionId ? getSessionDeviceId(rc.dataDir, user.sessionId) : "";
  const out = recordClientTelemetryBeacon(body, {
    req: rc.req,
    user,
    isAdmin,
    boundDeviceId,
    userAgent: rc.req.headers["user-agent"] || ""
  });
  rc.sendJson(rc.res, 200, { code: 200, ok: true, accepted: out.accepted });
});

router.get("/api/admin/telemetry/overview", requireSuperAdminMw, (rc) => {
  const user = rc.url.searchParams.get("user") || "";
  const deviceId = rc.url.searchParams.get("deviceId") || "";
  sendJsonCached(rc.req, rc.res, { code: 200, overview: getClientTelemetryOverview({ user, deviceId }) }, {
    scopeKey: buildAuthEtagScope({ isSuperAdmin: true, apiKeyId: rc.req?._qsApiKey?.id || "", extra: `rum:${user}:${deviceId}` }),
    fallbackSendJson: rc.sendJson
  });
});

router.delete("/api/admin/telemetry/overview", requireSuperAdminMw, (rc) => {
  clearClientTelemetry(rc.dataDir);
  rc.audit?.("telemetry.clear", "ALL", "清空前端静默异常与性能遥测缓冲及持久化快照");
  rc.sendJson(rc.res, 200, { code: 200, msg: "已清空前端遥测缓冲" });
});

export const handle = (req, res, url, ctx) => router.handle(req, res, url, ctx);
