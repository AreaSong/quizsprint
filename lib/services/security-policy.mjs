import crypto from "node:crypto";
import path from "node:path";
import { broadcastClusterEvent, onClusterEvent } from "../core/cluster-ipc.mjs";
import { fetchVerifiedTarget, isPrivateOrMetaHost, OutboundAddressError, resolveOutboundTarget } from "./outbound-http.mjs";
import { getDb } from "../core/db.mjs";
import { isValidIpOrCidr, matchIpOrCidr, normalizeIp } from "./ip-intel.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";

const MAX_SECURITY_EVENTS = 2000;
const bruteForceResetAt = new Map();
let secEventWriteCounter = 0;
export const clearBruteForceRuntimeCache = () => { bruteForceResetAt.clear(); secPolicyCache.clear(); ipRulesCache.clear(); };
onClusterEvent("security_cache_invalidate", clearBruteForceRuntimeCache);
const setBruteForceReset = (dataDir, key, iso) => {
  bruteForceResetAt.set(`${resolveDataKey(dataDir)}|${key}`, { ts: Date.now(), val: iso });
  try { getDb(dataDir).prepare("INSERT INTO kv_store (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json").run(`bf_reset:${key}`, JSON.stringify(iso)); } catch {}
  broadcastClusterEvent("security_cache_invalidate");
};
const getBruteForceReset = (dataDir, key) => {
  const ck = `${resolveDataKey(dataDir)}|${key}`;
  const hit = bruteForceResetAt.get(ck);
  if (hit && Date.now() - hit.ts < 1500) return hit.val;
  try {
    const val = JSON.parse(getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = ?").get(`bf_reset:${key}`)?.value_json || "null");
    if (typeof val === "string") { bruteForceResetAt.set(ck, { ts: Date.now(), val }); return val; }
  } catch {}
  return "";
};
const VALID_RULE_TYPES = new Set(["blacklist", "whitelist", "admin_whitelist"]);
const VALID_WATERMARK_SCENES = new Set(["practice", "exam", "search", "banks", "admin"]);
const VALID_DEVICE_TYPES = new Set(["pc", "mobile", "tablet"]);
const VALID_CAPTCHA_MODES = new Set(["smart", "always", "off"]);
const VALID_WEBHOOK_EVENTS = new Set([
  "brute_force_ban", "account_locked", "admin_login", "ip_blocked", "device_blocked", "high_audit", "exam_risk"
]);

export const DEFAULT_SECURITY_POLICY = {
  bruteForce: {
    enabled: false,
    maxIpFails: 10,
    windowMinutes: 10,
    ipBanMinutes: 15,
    maxUserFails: 6,
    userLockMinutes: 15
  },
  access: {
    adminIpWhitelistOnly: false,
    privateNetOnly: false,
    blockProxyIp: false,
    blockBots: false,
    captchaMode: "smart",
    allowTrustedRecoveryReset: true,
    allowedDeviceTypes: []
  },
  sessions: {
    maxConcurrentPerUser: 0,
    deviceLockEnabled: false,
    maxTrustedDevices: 2,
    studentSessionHours: 168,
    adminSessionHours: 24
  },
  password: {
    minLength: 4,
    requireLetterAndNumber: false,
    forbidSameAsUsername: false
  },
  rateLimit: {
    authMax: 25,
    heavyMax: 60,
    studyMax: 120,
    windowMinutes: 5
  },
  watermark: {
    enabled: false,
    scenes: ["practice", "exam", "search"],
    customText: ""
  },
  maintenance: {
    enabled: false,
    readonly: false,
    title: "系统正在升级维护",
    message: "系统正在维护升级，请稍后再试",
    eta: "",
    startedAt: ""
  },
  webhook: {
    enabled: false,
    url: "",
    events: ["brute_force_ban", "admin_login", "high_audit"]
  }
};

const clampInt = (v, min, max, def) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

const mergeSecurityPolicy = (raw = {}) => {
  const bf = raw.bruteForce || {};
  const acc = raw.access || {};
  const ses = raw.sessions || {};
  const pwd = raw.password || {};
  const rl = raw.rateLimit || {};
  const wm = raw.watermark || {};
  const mt = raw.maintenance || {};
  const wh = raw.webhook || {};
  const d = DEFAULT_SECURITY_POLICY;
  return {
    bruteForce: {
      enabled: Boolean(bf.enabled),
      maxIpFails: clampInt(bf.maxIpFails, 3, 200, d.bruteForce.maxIpFails),
      windowMinutes: clampInt(bf.windowMinutes, 1, 120, d.bruteForce.windowMinutes),
      ipBanMinutes: clampInt(bf.ipBanMinutes, 1, 10080, d.bruteForce.ipBanMinutes),
      maxUserFails: clampInt(bf.maxUserFails, 3, 50, d.bruteForce.maxUserFails),
      userLockMinutes: clampInt(bf.userLockMinutes, 1, 1440, d.bruteForce.userLockMinutes)
    },
    access: {
      adminIpWhitelistOnly: Boolean(acc.adminIpWhitelistOnly),
      privateNetOnly: Boolean(acc.privateNetOnly),
      blockProxyIp: Boolean(acc.blockProxyIp),
      blockBots: Boolean(acc.blockBots),
      captchaMode: VALID_CAPTCHA_MODES.has(acc.captchaMode) ? acc.captchaMode : d.access.captchaMode,
      allowTrustedRecoveryReset: acc.allowTrustedRecoveryReset !== false,
      allowedDeviceTypes: Array.isArray(acc.allowedDeviceTypes)
        ? [...new Set(acc.allowedDeviceTypes.filter((x) => VALID_DEVICE_TYPES.has(x)))]
        : []
    },
    sessions: {
      maxConcurrentPerUser: clampInt(ses.maxConcurrentPerUser, 0, 20, d.sessions.maxConcurrentPerUser),
      deviceLockEnabled: Boolean(ses.deviceLockEnabled),
      maxTrustedDevices: clampInt(ses.maxTrustedDevices, 1, 10, d.sessions.maxTrustedDevices),
      studentSessionHours: clampInt(ses.studentSessionHours, 1, 720, d.sessions.studentSessionHours),
      adminSessionHours: clampInt(ses.adminSessionHours, 1, 168, d.sessions.adminSessionHours)
    },
    password: {
      minLength: clampInt(pwd.minLength, 4, 32, d.password.minLength),
      requireLetterAndNumber: Boolean(pwd.requireLetterAndNumber),
      forbidSameAsUsername: Boolean(pwd.forbidSameAsUsername)
    },
    rateLimit: {
      authMax: clampInt(rl.authMax, 5, 500, d.rateLimit.authMax),
      heavyMax: clampInt(rl.heavyMax, 10, 1000, d.rateLimit.heavyMax),
      studyMax: clampInt(rl.studyMax, 20, 2000, d.rateLimit.studyMax),
      windowMinutes: clampInt(rl.windowMinutes, 1, 60, d.rateLimit.windowMinutes)
    },
    watermark: {
      enabled: Boolean(wm.enabled),
      scenes: Array.isArray(wm.scenes)
        ? [...new Set(wm.scenes.filter((s) => VALID_WATERMARK_SCENES.has(s)))]
        : [...d.watermark.scenes],
      customText: String(wm.customText || "").trim().slice(0, 60)
    },
    maintenance: {
      enabled: Boolean(mt.enabled),
      readonly: Boolean(mt.readonly),
      title: String(mt.title || d.maintenance.title).trim().slice(0, 60) || d.maintenance.title,
      message: String(mt.message || d.maintenance.message).trim().slice(0, 200) || d.maintenance.message,
      eta: String(mt.eta || "").trim().slice(0, 40),
      startedAt: String(mt.startedAt || "").trim().slice(0, 40)
    },
    webhook: {
      enabled: Boolean(wh.enabled),
      url: String(wh.url || "").trim().slice(0, 300),
      events: Array.isArray(wh.events)
        ? [...new Set(wh.events.filter((e) => VALID_WEBHOOK_EVENTS.has(e)))]
        : [...d.webhook.events]
    }
  };
};

const secPolicyCache = new Map(); // resolvedDir -> { ts, policy }
const ipRulesCache = new Map(); // resolvedDir -> { ts, rows }
const SEC_MEMO_TTL_MS = () => (process.env.NODE_ENV === "test" ? 0 : 1500);
const resolveDataKey = (dataDir) => (dataDir ? path.resolve(String(dataDir)) : "");
const invalidateSecPolicyCache = (dataDir) => {
  secPolicyCache.delete(resolveDataKey(dataDir));
  broadcastClusterEvent("security_cache_invalidate");
};
const invalidateIpRulesCache = (dataDir) => {
  ipRulesCache.delete(resolveDataKey(dataDir));
  broadcastClusterEvent("security_cache_invalidate");
};

export const getSecurityPolicy = (dataDir) => {
  const ttl = SEC_MEMO_TTL_MS();
  const key = resolveDataKey(dataDir);
  if (ttl > 0) {
    const hit = secPolicyCache.get(key);
    if (hit && Date.now() - hit.ts < ttl) return hit.policy;
  }
  let policy;
  try {
    const row = getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = 'security_policy'").get();
    policy = row ? mergeSecurityPolicy(JSON.parse(row.value_json || "{}")) : mergeSecurityPolicy({});
  } catch {
    policy = mergeSecurityPolicy({});
  }
  if (ttl > 0) {
    if (secPolicyCache.size > 32) secPolicyCache.delete(secPolicyCache.keys().next().value);
    secPolicyCache.set(key, { ts: Date.now(), policy });
  }
  return policy;
};

export const saveSecurityPolicy = (dataDir, patch = {}) => {
  const cur = getSecurityPolicy(dataDir);
  const curMaintActive = Boolean(cur.maintenance.enabled || cur.maintenance.readonly);
  const rawNextMaint = { ...cur.maintenance, ...(patch.maintenance || {}) };
  const nextMaintActive = Boolean(rawNextMaint.enabled || rawNextMaint.readonly);
  if (nextMaintActive && !curMaintActive) rawNextMaint.startedAt = shanghaiNowIso();
  else if (!nextMaintActive) rawNextMaint.startedAt = "";
  const next = mergeSecurityPolicy({
    bruteForce: { ...cur.bruteForce, ...(patch.bruteForce || {}) },
    access: { ...cur.access, ...(patch.access || {}) },
    sessions: { ...cur.sessions, ...(patch.sessions || {}) },
    password: { ...cur.password, ...(patch.password || {}) },
    rateLimit: { ...cur.rateLimit, ...(patch.rateLimit || {}) },
    watermark: { ...cur.watermark, ...(patch.watermark || {}) },
    maintenance: rawNextMaint,
    webhook: { ...cur.webhook, ...(patch.webhook || {}) }
  });
  if (next.webhook.url && !isSafeWebhookUrl(next.webhook.url)) {
    return { error: "请填写有效的公网 http(s) Webhook 地址（禁止本机、内网与云元数据地址）" };
  }
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES ('security_policy', ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(JSON.stringify(next));
  invalidateSecPolicyCache(dataDir);
  return { ok: true, policy: next };
};

export const validatePasswordByPolicy = (dataDir, password, username = "") => {
  const pwd = String(password || "");
  const policy = getSecurityPolicy(dataDir).password;
  if (pwd.length < policy.minLength) {
    return { error: `密码长度不能少于 ${policy.minLength} 位` };
  }
  if (policy.requireLetterAndNumber && !(/[a-zA-Z]/.test(pwd) && /\d/.test(pwd))) {
    return { error: "密码必须同时包含字母和数字" };
  }
  if (policy.forbidSameAsUsername && username && pwd.toLowerCase() === String(username).trim().toLowerCase()) {
    return { error: "密码不能与用户名相同" };
  }
  return { ok: true };
};

export const listIpRules = (dataDir, { ruleType = "", includeExpired = false } = {}) => {
  const ttl = SEC_MEMO_TTL_MS();
  const key = resolveDataKey(dataDir);
  let rows = null;
  if (ttl > 0 && !includeExpired) {
    const hit = ipRulesCache.get(key);
    if (hit && Date.now() - hit.ts < ttl) rows = hit.rows;
  }
  const db = getDb(dataDir);
  if (!rows) {
    rows = db.prepare("SELECT * FROM ip_rules ORDER BY created_at DESC").all();
    if (ttl > 0) {
      if (ipRulesCache.size > 32) ipRulesCache.delete(ipRulesCache.keys().next().value);
      ipRulesCache.set(key, { ts: Date.now(), rows });
    }
  }
  const filteredRows = VALID_RULE_TYPES.has(ruleType) ? rows.filter((r) => r.rule_type === ruleType) : rows;
  const nowMs = Date.now();
  const expiredIds = [];
  const mapped = filteredRows.map((r) => {
    const expMs = r.expires_at ? Date.parse(r.expires_at) : 0;
    const expired = Boolean(expMs && Number.isFinite(expMs) && expMs <= nowMs);
    if (expired && r.source === "auto") expiredIds.push(r.id);
    return {
      id: r.id, ruleType: r.rule_type, cidr: r.cidr, reason: r.reason, source: r.source,
      hitCount: Number(r.hit_count || 0), expiresAt: r.expires_at || "", expired,
      createdBy: r.created_by || "", createdAt: r.created_at
    };
  });
  if (expiredIds.length >= 10) {
    try {
      const ph = expiredIds.map(() => "?").join(",");
      db.prepare(`DELETE FROM ip_rules WHERE id IN (${ph})`).run(...expiredIds);
      invalidateIpRulesCache(dataDir);
    } catch { /* ignore */ }
  }
  return includeExpired ? mapped : mapped.filter((r) => !r.expired);
};

export const addIpRule = (dataDir, {
  ruleType = "blacklist", cidr = "", reason = "", durationMinutes = 0,
  source = "manual", createdBy = "admin"
} = {}) => {
  if (!VALID_RULE_TYPES.has(ruleType)) return { error: "不支持的规则类型" };
  const cleanCidr = normalizeIp(cidr);
  if (!isValidIpOrCidr(cleanCidr)) return { error: "IP 或 CIDR 网段格式无效（例：1.2.3.4 或 10.0.0.0/24）" };
  const mins = Math.max(0, Math.trunc(Number(durationMinutes || 0)));
  const expiresAt = mins > 0 ? formatShanghaiIso(new Date(Date.now() + mins * 60 * 1000)) : "";
  const db = getDb(dataDir);
  const existing = db.prepare("SELECT id FROM ip_rules WHERE rule_type = ? AND cidr = ?").get(ruleType, cleanCidr);
  if (existing) {
    db.prepare("UPDATE ip_rules SET reason = ?, expires_at = ?, source = ?, created_at = ? WHERE id = ?")
      .run(String(reason || "").slice(0, 140), expiresAt, source, shanghaiNowIso(), existing.id);
    invalidateIpRulesCache(dataDir);
    return { ok: true, id: existing.id, cidr: cleanCidr, ruleType, expiresAt, updated: true };
  }
  const id = `ipr_${crypto.randomUUID().slice(0, 8)}`;
  db.prepare(`
    INSERT INTO ip_rules (id, rule_type, cidr, reason, source, hit_count, expires_at, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
  `).run(id, ruleType, cleanCidr, String(reason || "").slice(0, 140), source, expiresAt, String(createdBy || "").slice(0, 64), shanghaiNowIso());
  invalidateIpRulesCache(dataDir);
  return { ok: true, id, cidr: cleanCidr, ruleType, expiresAt };
};

export const deleteIpRule = (dataDir, id) => {
  const db = getDb(dataDir);
  const row = db.prepare("SELECT rule_type, cidr FROM ip_rules WHERE id = ?").get(String(id || ""));
  const res = db.prepare("DELETE FROM ip_rules WHERE id = ?").run(String(id || ""));
  if (res.changes) invalidateIpRulesCache(dataDir);
  if (res.changes && row?.rule_type === "blacklist" && row.cidr) {
    setBruteForceReset(dataDir, `ip:${row.cidr}`, shanghaiNowIso());
  }
  return res.changes ? { ok: true } : { error: "规则不存在" };
};

export const findMatchingIpRule = (dataDir, rawIp, ruleType) => {
  const rules = listIpRules(dataDir, { ruleType });
  for (const r of rules) {
    if (matchIpOrCidr(rawIp, r.cidr)) return r;
  }
  return null;
};

export const incrementIpRuleHit = (dataDir, ruleId) => {
  try {
    getDb(dataDir).prepare("UPDATE ip_rules SET hit_count = hit_count + 1 WHERE id = ?").run(String(ruleId || ""));
  } catch { /* ignore */ }
};

/** 写入安全拦截/风控事件日志，并在命中配置时异步推送 Webhook */
export const recordSecurityEvent = (dataDir, {
  eventType = "security", severity = "warn", ip = "", location = "", netType = "",
  username = "", deviceId = "", device = "", path = "", detail = ""
} = {}) => {
  try {
    const db = getDb(dataDir);
    const id = `sec_${crypto.randomUUID().slice(0, 8)}`;
    const now = shanghaiNowIso();
    db.prepare(`
      INSERT INTO security_events (id, event_type, severity, ip, location, net_type, username, device_id, device, path, detail, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, String(eventType).slice(0, 40), String(severity || "warn").slice(0, 16),
      String(ip || "").slice(0, 64), String(location || "").slice(0, 88), String(netType || "").slice(0, 24),
      String(username || "").slice(0, 64), String(deviceId || "").slice(0, 32), String(device || "").slice(0, 96),
      String(path || "").slice(0, 140), String(detail || "").slice(0, 240), now
    );
    secEventWriteCounter += 1;
    if (secEventWriteCounter % 20 === 0) {
      db.prepare("DELETE FROM security_events WHERE id NOT IN (SELECT id FROM security_events ORDER BY created_at DESC LIMIT ?)").run(MAX_SECURITY_EVENTS);
    }
    notifySecurityWebhook(dataDir, { eventType, severity, ip, location, username, device, detail, createdAt: now });
    return { id };
  } catch {
    return null;
  }
};

export const listSecurityEvents = (dataDir, { limit = 100, eventType = "", keyword = "" } = {}) => {
  const db = getDb(dataDir);
  const clauses = ["1=1"];
  const params = [];
  if (eventType) { clauses.push("event_type = ?"); params.push(String(eventType)); }
  const kw = String(keyword || "").trim().toLowerCase();
  if (kw) {
    clauses.push("LOWER(ip || ' ' || username || ' ' || detail || ' ' || device || ' ' || location) LIKE ?");
    params.push(`%${kw}%`);
  }
  return db.prepare(`
    SELECT id, event_type AS eventType, severity, ip, location, net_type AS netType,
           username, device_id AS deviceId, device, path, detail, created_at AS createdAt
    FROM security_events WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?
  `).all(...params, Math.min(300, Math.max(1, Number(limit || 100))));
};

export const clearSecurityEvents = (dataDir) => {
  const res = getDb(dataDir).prepare("DELETE FROM security_events").run();
  return { ok: true, removed: Number(res.changes || 0) };
};

export const isSafeWebhookUrl = (raw) => {
  try {
    const u = new URL(String(raw || "").trim());
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return false;
    const chk = isPrivateOrMetaHost(u.hostname);
    return !chk.meta && !chk.priv;
  } catch { return false; }
};

const postWebhook = async (url, payload, timeoutMs) => {
  const signal = AbortSignal.timeout(timeoutMs);
  const target = await resolveOutboundTarget(new URL(url), { signal });
  const response = await fetchVerifiedTarget(target, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal
  });
  await response.body?.cancel();
  return response;
};

export const notifySecurityWebhook = (dataDir, payload = {}) => {
  if (process.env.NODE_ENV === "test") return;
  const wh = getSecurityPolicy(dataDir).webhook;
  if (!wh.enabled || !isSafeWebhookUrl(wh.url) || !wh.events.includes(payload.eventType)) return;
  const text = `[QuizSprint 安全告警] ${payload.eventType} | 账号: ${payload.username || "-"} | IP: ${payload.ip || "-"} (${payload.location || "-"}) | ${payload.detail || ""}`;
  void postWebhook(wh.url, { msg_type: "text", msgtype: "text", content: { text }, text: { content: text }, quizsprint: payload }, 4000).catch(() => {});
};

export const sendTestWebhook = async (url) => {
  const target = String(url || "").trim();
  if (!isSafeWebhookUrl(target)) return { error: "请填写有效的公网 http(s) Webhook 地址（禁止本机、内网与云元数据地址）" };
  if (process.env.NODE_ENV === "test") return { ok: true, status: 200, msg: "测试环境已模拟发送成功" };
  try {
    const text = `[QuizSprint 安全测试] Webhook 告警通道连通性测试成功（${shanghaiNowIso()}）`;
    const r = await postWebhook(target, { msg_type: "text", msgtype: "text", content: { text }, text: { content: text } }, 5000);
    return r.ok ? { ok: true, status: r.status, msg: `推送成功（HTTP ${r.status}）` } : { error: `远端返回 HTTP ${r.status}` };
  } catch (err) {
    if (err instanceof OutboundAddressError) return { error: "Webhook 域名解析失败或指向受限地址，已拦截" };
    return { error: `推送失败：${err?.message || "网络超时"}` };
  }
};

/** 账号临时锁定状态检查与解锁 */
export const checkUserLocked = (dataDir, username = "") => {
  const clean = String(username || "").trim();
  if (!clean) return { locked: false };
  const row = getDb(dataDir).prepare("SELECT id, locked_until FROM users WHERE LOWER(username) = LOWER(?)").get(clean);
  if (!row?.locked_until) return { locked: false };
  const exp = Date.parse(row.locked_until);
  if (!Number.isFinite(exp) || exp <= Date.now()) {
    try { getDb(dataDir).prepare("UPDATE users SET locked_until = '' WHERE id = ?").run(row.id); } catch { /* ignore */ }
    return { locked: false };
  }
  return { locked: true, lockedUntil: row.locked_until, remainMinutes: Math.max(1, Math.ceil((exp - Date.now()) / 60000)) };
};

export const unlockUserAccount = (dataDir, userId) => {
  const db = getDb(dataDir);
  const row = db.prepare("SELECT id, username FROM users WHERE id = ?").get(String(userId || ""));
  if (!row) return { error: "账号不存在" };
  db.prepare("UPDATE users SET locked_until = '' WHERE id = ?").run(row.id);
  setBruteForceReset(dataDir, `u:${row.username.toLowerCase()}`, shanghaiNowIso());
  return { ok: true };
};

/** 统计登录失败窗口并在开启防爆破时自动封禁 IP 或临时锁定账号 */
export const evaluateBruteForceAfterFail = (dataDir, { ip = "", username = "", location = "", netType = "", device = "", deviceId = "" } = {}) => {
  const bf = getSecurityPolicy(dataDir).bruteForce;
  if (!bf.enabled) return { ipBanned: false, userLocked: false };
  const db = getDb(dataDir);
  const sinceIso = formatShanghaiIso(new Date(Date.now() - bf.windowMinutes * 60 * 1000));
  const maxIso = (...vals) => vals.filter(Boolean).sort().slice(-1)[0] || sinceIso;
  let ipBanned = false;
  let userLocked = false;

  if (ip && ip !== "unknown" && !findMatchingIpRule(dataDir, ip, "whitelist")) {
    const ipSince = maxIso(sinceIso, getBruteForceReset(dataDir, `ip:${ip}`));
    const cnt = Number(db.prepare("SELECT COUNT(*) AS cnt FROM login_logs WHERE ip = ? AND status = 'failed' AND created_at > ?").get(ip, ipSince)?.cnt || 0);
    if (cnt >= bf.maxIpFails) {
      addIpRule(dataDir, {
        ruleType: "blacklist", cidr: ip, durationMinutes: bf.ipBanMinutes,
        source: "auto", createdBy: "auto-guard",
        reason: `${bf.windowMinutes} 分钟内连续登录失败 ${cnt} 次，自动临时封禁 ${bf.ipBanMinutes} 分钟`
      });
      recordSecurityEvent(dataDir, {
        eventType: "brute_force_ban", severity: "high", ip, location, netType, username, device, deviceId,
        path: "/api/user/login", detail: `IP 触发防爆破自动封禁 ${bf.ipBanMinutes} 分钟（失败 ${cnt} 次）`
      });
      ipBanned = true;
    }
  }
  if (username) {
    const uRow = db.prepare("SELECT id, username FROM users WHERE LOWER(username) = LOWER(?)").get(String(username).trim());
    if (uRow) {
      const lastOk = db.prepare("SELECT created_at FROM login_logs WHERE LOWER(username) = LOWER(?) AND status = 'success' ORDER BY created_at DESC LIMIT 1").get(uRow.username)?.created_at || "";
      const uSince = maxIso(sinceIso, lastOk, getBruteForceReset(dataDir, `u:${uRow.username.toLowerCase()}`));
      const cnt = Number(db.prepare("SELECT COUNT(*) AS cnt FROM login_logs WHERE LOWER(username) = LOWER(?) AND status = 'failed' AND created_at > ?").get(uRow.username, uSince)?.cnt || 0);
      if (cnt >= bf.maxUserFails) {
        const until = formatShanghaiIso(new Date(Date.now() + bf.userLockMinutes * 60 * 1000));
        db.prepare("UPDATE users SET locked_until = ? WHERE id = ?").run(until, uRow.id);
        recordSecurityEvent(dataDir, {
          eventType: "account_locked", severity: "high", ip, location, netType, username: uRow.username, device, deviceId,
          path: "/api/user/login", detail: `账号连续输错密码 ${cnt} 次，已自动锁定至 ${until}`
        });
        userLocked = true;
      }
    }
  }
  return { ipBanned, userLocked };
};
