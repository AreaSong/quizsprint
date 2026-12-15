import { evaluateKeyRouteAccess } from "../core/api-key-policy.mjs";
import { getDb } from "../core/db.mjs";
import { getClientIp } from "../core/http-guard.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { recordApiKeyAudit } from "../stores/api-key-audit.mjs";
import { getUserOrgScope } from "../stores/org-store.mjs";
import { extractBearerOrApiKey, resolveScopedApiKeyFromReq } from "../stores/scoped-key-store.mjs";
import { getSiteConfig } from "../stores/site-store.mjs";
import { safeEqualStr } from "./auth.mjs";
import { matchIpOrCidr } from "./ip-intel.mjs";
import { recordSecurityEvent } from "./security-policy.mjs";

const keyRateHits = new Map();
const keyDenyStreak = new Map();
const DENY_FREEZE_THRESHOLD = 8;
const DENY_WINDOW_MS = 5 * 60 * 1000;

export const clearApiKeyGuardRuntimeCache = () => {
  keyRateHits.clear();
  keyDenyStreak.clear();
};

const isLayeredKeyRaw = (raw) =>
  raw.startsWith("ak_dev_") || raw.startsWith("ak_org_") || raw.startsWith("ak_usr_");

const checkKeyRateLimit = (keyId, maxRpm) => {
  const now = Date.now();
  const cutoff = now - 60 * 1000;
  const arr = (keyRateHits.get(keyId) || []).filter((ts) => ts > cutoff);
  if (arr.length >= maxRpm) {
    keyRateHits.set(keyId, arr);
    const retryAfterSec = Math.max(1, Math.ceil((arr[0] + 60 * 1000 - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  arr.push(now);
  keyRateHits.set(keyId, arr);
  return { allowed: true };
};

const recordKeyDeny = (dataDir, key, ip, pathname, reason) => {
  try {
    getDb(dataDir).prepare(`
      UPDATE scoped_api_keys
      SET deny_403_count = deny_403_count + 1, last_status = 403, last_route = ?, last_used_at = ?
      WHERE id = ?
    `).run(pathname.slice(0, 120), shanghaiNowIso(), key.id);
  } catch { /* ignore */ }

  const now = Date.now();
  const cutoff = now - DENY_WINDOW_MS;
  const arr = (keyDenyStreak.get(key.id) || []).filter((ts) => ts > cutoff);
  arr.push(now);
  keyDenyStreak.set(key.id, arr);

  if (arr.length >= DENY_FREEZE_THRESHOLD) {
    keyDenyStreak.delete(key.id);
    try {
      getDb(dataDir).prepare("UPDATE scoped_api_keys SET enabled = 0 WHERE id = ?").run(key.id);
    } catch { /* ignore */ }
    const detail = `密钥 ${key.name} (${key.id}) 5 分钟内连续 ${arr.length} 次越权探测（末次：${pathname} - ${reason}），已自动冻结`;
    recordSecurityEvent(dataDir, {
      eventType: "api_key_probe_freeze",
      severity: "high",
      ip,
      username: key.createdBy || key.name,
      path: pathname,
      detail
    });
  }
};

const recordKeyHit = (dataDir, keyId, pathname) => {
  try {
    getDb(dataDir).prepare(`
      UPDATE scoped_api_keys
      SET hit_count = hit_count + 1, last_status = 200, last_route = ?, last_used_at = ?
      WHERE id = ?
    `).run(pathname.slice(0, 120), shanghaiNowIso(), keyId);
  } catch { /* ignore */ }
};

/** 校验归属管理员/学员账号是否仍然有效；若为分级管理员签发的 org Key，动态取当前有效管辖交集 */
const verifyOwnerAndIntersectScope = (dataDir, userStore, key) => {
  if (!key.ownerUserId) return { ok: true, effectiveOrgIds: key.scopeOrgIds, ownerUser: null };
  const owner = userStore?.getUserById?.(key.ownerUserId);
  if (!owner || owner.disabled) {
    return { ok: false, reason: "该密钥所属账号已被停用或删除，密钥已自动失效" };
  }
  if (key.tier === "dev" && owner.userRole !== "admin") {
    return { ok: false, reason: "密钥签发人已不再具备超级管理员权限，密钥已自动失效" };
  }
  if (key.tier === "user") {
    return { ok: true, effectiveOrgIds: [], ownerUser: owner };
  }
  if (key.tier === "org" && owner.userRole !== "admin") {
    const ownerScope = getUserOrgScope(dataDir, owner.id, owner.orgId || "");
    const allowedSet = new Set(ownerScope.manageableOrgIds || []);
    const intersected = (key.scopeOrgIds || []).filter((id) => allowedSet.has(id));
    if (!intersected.length) {
      return { ok: false, reason: "密钥签发人已失去对应组织管理权限，密钥已自动失效" };
    }
    return { ok: true, effectiveOrgIds: intersected, ownerUser: owner };
  }
  return { ok: true, effectiveOrgIds: key.scopeOrgIds, ownerUser: owner };
};

const formatKeyIdentity = (key, ownerUser = null) => {
  if (key.tier === "user") {
    const label = ownerUser ? `${ownerUser.nickname || ownerUser.username} (${ownerUser.username})` : (key.createdBy || "学员");
    return `L3 学员个人 · ${label}`;
  }
  if (key.tier === "dev") return `L1 研发协作 · ${key.createdBy || "超管"}`;
  return `L2 组织分级 · ${key.createdBy || "管理员"}`;
};

const attachAuditOnFinish = (res, dataDir, baseEntry, startedAt) => {
  if (typeof res?.once === "function") {
    res.once("finish", () => {
      recordApiKeyAudit(dataDir, {
        ...baseEntry,
        statusCode: Number(res.statusCode || 200),
        durationMs: Math.max(0, Date.now() - startedAt)
      });
    });
  } else {
    recordApiKeyAudit(dataDir, { ...baseEntry, statusCode: 200, durationMs: 0 });
  }
};

/**
 * 入口统一分层 API Key 守卫：
 * - L0 根 Key：放行并在响应结束时记录调用审计日志；
 * - 分层 Key（ak_dev_ / ak_org_ / ak_usr_）：依次校验存在性、TTL、IP 白名单、归属人状态、按 Key 限流与路由策略，全量写入调用审计日志。
 */
export const enforceLayeredApiKey = (req, res, { dataDir, userStore, pathname, method, sendJson }) => {
  const raw = extractBearerOrApiKey(req);
  if (!raw) return true;
  const ip = getClientIp(req);
  const startedAt = Date.now();

  if (!isLayeredKeyRaw(raw)) {
    const rootKey = userStore?.getApiKey?.();
    if (rootKey && safeEqualStr(raw, rootKey)) {
      req._qsRootApiKey = true;
      attachAuditOnFinish(res, dataDir, {
        keyId: "root",
        keyName: "超级管理员根密钥",
        keyTier: "root",
        keyPrefix: raw.slice(0, 10),
        actorIdentity: "L0 超级管理员 (根密钥)",
        method,
        path: pathname,
        ip
      }, startedAt);
    }
    return true;
  }

  const key = resolveScopedApiKeyFromReq(req, dataDir);
  if (!key) {
    recordApiKeyAudit(dataDir, {
      keyId: "",
      keyName: "无效/已过期密钥",
      keyTier: raw.startsWith("ak_dev_") ? "dev" : (raw.startsWith("ak_usr_") ? "user" : "org"),
      keyPrefix: raw.slice(0, 12),
      actorIdentity: "未通过鉴权",
      method,
      path: pathname,
      statusCode: 401,
      ip,
      detail: "API Key 无效、已停用或已过期"
    });
    sendJson(res, 401, { code: 401, msg: "API Key 无效、已停用或已过期" });
    return false;
  }

  const baseAudit = {
    keyId: key.id,
    keyName: key.name,
    keyTier: key.tier,
    keyPrefix: key.keyPrefix || raw.slice(0, 12),
    ownerUserId: key.ownerUserId || "",
    actorIdentity: formatKeyIdentity(key),
    method,
    path: pathname,
    ip
  };

  if (Array.isArray(key.ipAllowlist) && key.ipAllowlist.length) {
    const matched = key.ipAllowlist.some((rule) => matchIpOrCidr(ip, rule));
    if (!matched) {
      const reason = `来源 IP (${ip}) 不在白名单内`;
      recordKeyDeny(dataDir, key, ip, pathname, reason);
      recordApiKeyAudit(dataDir, { ...baseAudit, statusCode: 403, detail: reason });
      sendJson(res, 403, { code: 403, msg: "当前来源 IP 未在该 API Key 允许的白名单范围内" });
      return false;
    }
  }

  const ownerCheck = verifyOwnerAndIntersectScope(dataDir, userStore, key);
  if (!ownerCheck.ok) {
    recordApiKeyAudit(dataDir, { ...baseAudit, statusCode: 401, detail: ownerCheck.reason });
    sendJson(res, 401, { code: 401, msg: ownerCheck.reason });
    return false;
  }
  if (key.tier === "user" && !getSiteConfig(dataDir).allowUserApiKeys) {
    recordApiKeyAudit(dataDir, { ...baseAudit, statusCode: 403, detail: "站点已关闭个人 API Key 功能" });
    sendJson(res, 403, { code: 403, msg: "管理员已全局关闭个人 API Key 功能，当前密钥已暂停放行" });
    return false;
  }
  baseAudit.actorIdentity = formatKeyIdentity(key, ownerCheck.ownerUser);

  const rl = checkKeyRateLimit(key.id, key.rateLimitRpm || 120);
  if (!rl.allowed) {
    recordApiKeyAudit(dataDir, { ...baseAudit, statusCode: 429, detail: `超过限流阈值 (${key.rateLimitRpm || 120}/min)` });
    sendJson(res, 429, { code: 429, msg: `该 API Key 请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` }, {
      "Retry-After": String(rl.retryAfterSec)
    });
    return false;
  }

  const decision = evaluateKeyRouteAccess(key, method, pathname);
  if (!decision.allowed) {
    recordKeyDeny(dataDir, key, ip, pathname, decision.reason);
    recordApiKeyAudit(dataDir, { ...baseAudit, statusCode: 403, detail: decision.reason || "无权访问该接口" });
    sendJson(res, 403, { code: 403, msg: decision.reason || "当前 API Key 无权访问该接口" });
    return false;
  }

  const effectiveKey = { ...key, scopeOrgIds: ownerCheck.effectiveOrgIds, requiredScope: decision.requiredScope };
  req._qsApiKey = effectiveKey;
  if (effectiveKey.tier === "user" && ownerCheck.ownerUser) {
    req._qsApiKeyUser = ownerCheck.ownerUser;
  }
  recordKeyHit(dataDir, effectiveKey.id, pathname);
  attachAuditOnFinish(res, dataDir, baseAudit, startedAt);
  return true;
};
