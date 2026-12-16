import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { inspectClientTelemetry } from "./device-telemetry.mjs";
import { getClientIp } from "../core/http-guard.mjs";
import {
  classifyIpNetwork,
  enrichIpGeoAsync,
  extractCloudflareGeoHint,
  getCachedGeo
} from "./ip-intel.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";
import { attachDeviceProfilesToRows, getDeviceGovernance } from "../stores/device-profile-store.mjs";
import { notifySecurityWebhook } from "./security-policy.mjs";

const MAX_LOGIN_ROWS = 4000;

const safeParseJson = (raw, fallback) => {
  try { return JSON.parse(raw || ""); } catch { return fallback; }
};

export const parseUserAgent = (ua = "") => {
  const s = String(ua || "");
  if (!s) return "未知设备";
  let os = "其他系统";
  if (/iPhone|iPad|iPod/i.test(s)) os = "iOS";
  else if (/HarmonyOS/i.test(s)) os = "HarmonyOS";
  else if (/Android/i.test(s)) os = "Android";
  else if (/Mac OS X|Macintosh/i.test(s)) os = "macOS";
  else if (/Windows NT/i.test(s)) os = "Windows";
  else if (/Linux/i.test(s)) os = "Linux";

  let browser = "浏览器";
  if (/MicroMessenger/i.test(s)) browser = "微信";
  else if (/EdgA?\//i.test(s)) browser = "Edge";
  else if (/Firefox\//i.test(s)) browser = "Firefox";
  else if (/Chrome\//i.test(s) && !/EdgA?\//i.test(s)) browser = "Chrome";
  else if (/Safari\//i.test(s) && !/Chrome\//i.test(s)) browser = "Safari";
  else if (/curl|node|python|Tampermonkey/i.test(s)) browser = "脚本/接口";
  return `${os} · ${browser}`;
};

export const classifyIpLocal = (rawIp = "") => {
  const info = classifyIpNetwork(rawIp);
  if (info.netType === "unknown") return "未知来源";
  if (info.netType === "loopback") return "本机回环";
  if (info.netType === "private") return "局域网 / 内网";
  if (info.netType === "cgnat") return "运营商内网";
  if (info.netType === "link_local") return "链路本地";
  if (info.netType === "reserved") return "保留地址";
  return "";
};

/** 归一化国内归属地省份名：兼容无空格（中国广西）与不同行政后缀（广西壮族自治区 / 上海市），防漏判与同省误判 */
export const extractCnProvince = (loc = "") => {
  const s = String(loc || "").trim();
  const m = s.match(/中国\s*([^\s·,，]+)/);
  if (!m) return "";
  return m[1].replace(/(?:壮族|回族|维吾尔)?自治区$|特别行政区$|[省市]$/u, "");
};

const computeTravelRiskFlag = (db, { userId = "", location = "", excludeLogId = "", referenceTimeMs = Date.now(), preloadedLast = undefined } = {}) => {
  if (!userId) return "";
  const pCur = extractCnProvince(location);
  if (!pCur) return "";
  const last = preloadedLast !== undefined
    ? preloadedLast
    : (excludeLogId
      ? db.prepare("SELECT location, created_at FROM login_logs WHERE user_id = ? AND status = 'success' AND id != ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(String(userId), String(excludeLogId))
      : db.prepare("SELECT location, created_at FROM login_logs WHERE user_id = ? AND status = 'success' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(String(userId)));
  if (!last) return "";
  const pPrev = extractCnProvince(last.location);
  if (!pPrev || pPrev === pCur) return "";
  const lastMs = Date.parse(last.created_at || "");
  const diffMin = Number.isFinite(lastMs) ? Math.max(0, Math.round((referenceTimeMs - lastMs) / 60000)) : 9999;
  if (diffMin <= 120) return `高速异地闪现(${pPrev}→${pCur}·${Math.max(1, diffMin)}分)`;
  return `异地登录(${pPrev}→${pCur})`;
};

/** 异步 IP 归属地回填完成后补算异地登录/高速异地闪现，避免首次陌生公网 IP 漏判 */
export const backfillTravelRiskAfterGeo = (dataDir, logRowId, location) => {
  if (!logRowId || !location) return "";
  try {
    const db = getDb(dataDir);
    const row = db.prepare("SELECT user_id, status, risk_flags_json, created_at FROM login_logs WHERE id = ?").get(String(logRowId));
    if (!row || row.status !== "success" || !row.user_id) return "";
    const flags = safeParseJson(row.risk_flags_json, []);
    if (flags.some((f) => String(f).startsWith("异地登录") || String(f).startsWith("高速异地闪现"))) return "";
    const refMs = Date.parse(row.created_at || "") || Date.now();
    const flag = computeTravelRiskFlag(db, { userId: row.user_id, location, excludeLogId: logRowId, referenceTimeMs: refMs });
    if (!flag) return "";
    flags.push(flag);
    db.prepare("UPDATE login_logs SET risk_flags_json = ? WHERE id = ?").run(JSON.stringify([...new Set(flags)]), String(logRowId));
    return flag;
  } catch {
    return "";
  }
};

/** 计算登录风险标记（异地/高速异地闪现、新设备、时区不符、机房代理、同设备多号、同 IP 多账号） */
export const evaluateLoginRisks = (dataDir, { userId = "", ip = "", location = "", isProxy = false, telemetry = null } = {}) => {
  const flags = [];
  if (isProxy) flags.push("机房/代理IP");
  if (telemetry?.isBot) flags.push("脚本/无头客户端");
  if (Array.isArray(telemetry?.hardwareAnomalies) && telemetry.hardwareAnomalies.length) {
    flags.push(...telemetry.hardwareAnomalies);
  }
  const tz = String(telemetry?.clientMeta?.timezone || "");
  if (tz && location.includes("中国") && !/Asia\/(Shanghai|Chongqing|Harbin|Urumqi|Hong_Kong|Macau|Taipei)/i.test(tz)) {
    flags.push("时区与归属地不符");
  }
  try {
    const db = getDb(dataDir);
    if (userId) {
      const prevRows = db.prepare(`
        SELECT ip, location, device_id, created_at FROM login_logs
        WHERE user_id = ? AND status = 'success' ORDER BY created_at DESC, rowid DESC LIMIT 20
      `).all(String(userId));
      if (prevRows.length > 0) {
        const knownDev = prevRows.some((r) => r.device_id && r.device_id === telemetry?.deviceId);
        if (telemetry?.deviceId && prevRows.some((r) => r.device_id) && !knownDev) {
          flags.push("新设备登录");
        }
        const travelFlag = computeTravelRiskFlag(db, { userId, location, preloadedLast: prevRows[0] });
        if (travelFlag) flags.push(travelFlag);
      }
    }
    if (telemetry?.deviceId && userId) {
      const gov = getDeviceGovernance(dataDir, telemetry.deviceId);
      if (gov?.trustLevel === "high_risk") {
        flags.push(gov.adminNote ? `高危关注设备(${gov.adminNote.slice(0, 20)})` : "高危关注设备");
      }
      if (gov?.trustLevel !== "shared_lab") {
        const since = formatShanghaiIso(new Date(Date.now() - 24 * 60 * 60 * 1000));
        const otherDevUsers = db.prepare(`
          SELECT COUNT(DISTINCT user_id) AS cnt FROM login_logs
          WHERE device_id = ? AND status = 'success' AND user_id != '' AND user_id != ? AND created_at >= ?
        `).get(String(telemetry.deviceId), String(userId), since);
        if (Number(otherDevUsers?.cnt || 0) >= 1) {
          flags.push(`同设备多号(${Number(otherDevUsers.cnt) + 1}人)`);
        }
      }
    }
    if (ip && ip !== "unknown" && ip !== "127.0.0.1" && ip !== "::1") {
      const since = formatShanghaiIso(new Date(Date.now() - 24 * 60 * 60 * 1000));
      const otherUsers = db.prepare(`
        SELECT COUNT(DISTINCT user_id) AS cnt FROM login_logs
        WHERE ip = ? AND status = 'success' AND user_id != '' AND user_id != ? AND created_at >= ?
      `).get(ip, String(userId || ""), since);
      if (Number(otherUsers?.cnt || 0) >= 2) {
        flags.push(`同IP多号(${Number(otherUsers.cnt) + 1}人)`);
      }
    }
  } catch { /* ignore */ }
  return [...new Set(flags)];
};

/** 记录用户登录成功/失败轨迹（含精细 IP、公私网、深度设备画像与风控标记） */
let loginInsertCount = 0;

export const recordLoginEvent = (dataDir, req, {
  userId = "", username = "", nickname = "", role = "student",
  status = "success", reason = "", sessionId = "", extraRiskFlags = []
} = {}) => {
  try {
    const ip = getClientIp(req);
    const netInfo = classifyIpNetwork(ip, req);
    const telemetry = inspectClientTelemetry(req);
    const cached = netInfo.netType === "public" ? getCachedGeo(dataDir, ip) : null;
    const cfHint = netInfo.netType === "public" && !cached ? extractCloudflareGeoHint(req) : null;
    const localLoc = classifyIpLocal(ip);
    const initLoc = localLoc || cached?.label || cfHint?.label || "公网 IP";
    const isProxy = Boolean(cached?.isProxy);
    const riskFlags = [
      ...new Set([
        ...(status === "success" ? evaluateLoginRisks(dataDir, { userId, ip, location: initLoc, isProxy, telemetry }) : []),
        ...(Array.isArray(extraRiskFlags) ? extraRiskFlags : [])
      ])
    ];
    const clientMeta = { ...telemetry.clientMeta, ...(netInfo.proxyChain.length ? { proxyChain: netInfo.proxyChain } : {}) };
    const id = `log_${crypto.randomUUID().slice(0, 8)}`;
    const db = getDb(dataDir);
    db.prepare(`
      INSERT INTO login_logs (
        id, user_id, username, nickname, role, ip, ip_version, net_type, location,
        device, device_type, device_model, os_detail, browser_detail, device_id,
        user_agent, client_meta_json, risk_flags_json, session_id, status, reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, String(userId || ""), String(username || "").slice(0, 64), String(nickname || "").slice(0, 64),
      String(role || "student"), ip, netInfo.ipVersion, netInfo.netType, initLoc,
      parseUserAgent(telemetry.ua), telemetry.deviceType, telemetry.deviceModel,
      telemetry.osDetail, telemetry.browserDetail, telemetry.deviceId,
      telemetry.ua, JSON.stringify(clientMeta), JSON.stringify(riskFlags), String(sessionId || ""),
      status === "failed" ? "failed" : "success", String(reason || "").slice(0, 140),
      shanghaiNowIso()
    );
    loginInsertCount += 1;
    if (loginInsertCount % 25 === 0) {
      db.prepare("DELETE FROM login_logs WHERE id NOT IN (SELECT id FROM login_logs ORDER BY created_at DESC, rowid DESC LIMIT ?)").run(MAX_LOGIN_ROWS);
    }
    if (netInfo.netType === "public" && !cached) {
      enrichIpGeoAsync(dataDir, ip, {
        logRowId: id,
        sessionId,
        onEnriched: (info) => backfillTravelRiskAfterGeo(dataDir, id, info?.label)
      });
    }
    if (status === "success" && riskFlags.some((f) => String(f).startsWith("高危关注设备"))) {
      notifySecurityWebhook(dataDir, {
        eventType: "exam_risk",
        severity: "high",
        ip,
        username: username || userId,
        detail: `高危关注设备登录：${telemetry.deviceId} (${riskFlags.join("、")})`
      });
    }
    return { id, ip, netInfo, location: initLoc, telemetry, riskFlags };
  } catch {
    return null;
  }
};

const formatLogRow = (r) => ({
  id: r.id,
  userId: r.user_id,
  username: r.username,
  nickname: r.nickname,
  role: r.role,
  ip: r.ip,
  ipVersion: r.ip_version || "",
  netType: r.net_type || "",
  location: r.location,
  device: r.device,
  deviceType: r.device_type || "",
  deviceModel: r.device_model || "",
  osDetail: r.os_detail || "",
  browserDetail: r.browser_detail || "",
  deviceId: r.device_id || "",
  userAgent: r.user_agent || "",
  clientMeta: safeParseJson(r.client_meta_json, {}),
  riskFlags: safeParseJson(r.risk_flags_json, []),
  sessionId: r.session_id || "",
  status: r.status,
  reason: r.reason,
  createdAt: r.created_at
});

const buildLogSearchHaystack = (row) => {
  const m = row.clientMeta || {};
  const d = row.hardwareDecoded || {};
  const p = row.deviceProfile || {};
  const cands = Array.isArray(p.candidates) ? p.candidates.map((c) => c.model || "").join(" ") : "";
  return [
    row.username, row.nickname, row.ip, row.location, row.device, row.deviceModel,
    row.osDetail, row.browserDetail, row.deviceId, row.hardwareHash,
    m.screen, d.physicalScreen, d.aspectRatio, m.refreshHz ? `${m.refreshHz}hz` : "",
    typeof m.touchPoints === "number" && m.touchPoints > 0 ? "触屏 触控" : "",
    m.gpu, d.gpuLabel, d.gpuPciId, m.webgpu, m.model, m.arch,
    p.primaryModel, p.brand, p.category, cands, p.summary
  ].filter(Boolean).join(" ").toLowerCase();
};

export const listLoginLogs = (dataDir, { limit = 120, keyword = "", status = "", userId = "", riskOnly = false, ip = "", sinceHours = 0, profileState = "" } = {}) => {
  const db = getDb(dataDir);
  const clauses = ["1=1"];
  const params = [];
  if (status === "success" || status === "failed") { clauses.push("status = ?"); params.push(status); }
  if (userId) { clauses.push("user_id = ?"); params.push(String(userId)); }
  if (ip) { clauses.push("ip = ?"); params.push(String(ip).trim()); }
  if (riskOnly) { clauses.push("risk_flags_json != '[]' AND risk_flags_json != ''"); }
  const hrs = Number(sinceHours || 0);
  if (Number.isFinite(hrs) && hrs > 0) {
    clauses.push("created_at >= ?");
    params.push(formatShanghaiIso(new Date(Date.now() - hrs * 3600 * 1000)));
  }
  const kw = String(keyword || "").trim().toLowerCase();
  const safeLimit = Math.min(500, Math.max(1, Number(limit || 120)));
  const needPostFilter = Boolean(kw || profileState === "unprofiled" || profileState === "profiled");
  const sqlLimit = needPostFilter ? Math.max(safeLimit * 3, 900) : safeLimit;
  const rawRows = db.prepare(`
    SELECT * FROM login_logs WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, rowid DESC LIMIT ?
  `).all(...params, sqlLimit).map(formatLogRow);
  let enriched = attachDeviceProfilesToRows(dataDir, rawRows);
  if (profileState === "unprofiled") enriched = enriched.filter((r) => !r.deviceProfile);
  else if (profileState === "profiled") enriched = enriched.filter((r) => Boolean(r.deviceProfile));
  if (kw) {
    const tokens = kw.split(/\s+/).filter(Boolean);
    enriched = enriched.filter((r) => {
      const hay = buildLogSearchHaystack(r);
      return tokens.every((t) => hay.includes(t));
    });
  }
  return enriched.slice(0, safeLimit);
};

export const getLatestLoginByUserMap = (dataDir) => {
  const db = getDb(dataDir);
  const rows = db.prepare(`
    SELECT user_id, ip, ip_version, net_type, location, device, device_type, device_model, os_detail, browser_detail, device_id, risk_flags_json, created_at
    FROM login_logs WHERE user_id != '' AND status = 'success'
    ORDER BY created_at DESC, rowid DESC LIMIT 2000
  `).all();
  const map = {};
  for (const r of rows) {
    if (!map[r.user_id]) {
      map[r.user_id] = {
        ip: r.ip, ipVersion: r.ip_version || "", netType: r.net_type || "",
        location: r.location, device: r.device, deviceType: r.device_type || "",
        deviceModel: r.device_model || "", osDetail: r.os_detail || "",
        browserDetail: r.browser_detail || "", deviceId: r.device_id || "",
        riskFlags: safeParseJson(r.risk_flags_json, []), createdAt: r.created_at
      };
    }
  }
  return map;
};

/** 按 IP 聚合排查：识别同 IP 多账号、高频失败与设备分布（支持可选时间范围） */
export const aggregateLoginLogsByIp = (dataDir, { limit = 100, sinceHours = 0 } = {}) => {
  const db = getDb(dataDir);
  const hrs = Number(sinceHours || 0);
  const hasSince = Number.isFinite(hrs) && hrs > 0;
  const rows = hasSince
    ? db.prepare(`
        SELECT ip, ip_version, net_type, location, username, user_id, device_id, device, status, risk_flags_json, created_at
        FROM login_logs WHERE ip != '' AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 2000
      `).all(formatShanghaiIso(new Date(Date.now() - hrs * 3600 * 1000)))
    : db.prepare(`
        SELECT ip, ip_version, net_type, location, username, user_id, device_id, device, status, risk_flags_json, created_at
        FROM login_logs WHERE ip != '' ORDER BY created_at DESC, rowid DESC LIMIT 2000
      `).all();
  const map = new Map();
  for (const r of rows) {
    let item = map.get(r.ip);
    if (!item) {
      item = {
        ip: r.ip, ipVersion: r.ip_version || "", netType: r.net_type || "",
        location: r.location || "未知", total: 0, successCount: 0, failCount: 0,
        users: new Set(), devices: new Set(), riskCount: 0, lastAt: r.created_at
      };
      map.set(r.ip, item);
    }
    item.total += 1;
    if (r.status === "success") item.successCount += 1; else item.failCount += 1;
    if (r.username) item.users.add(r.username);
    if (r.device_id) item.devices.add(r.device_id);
    if (r.risk_flags_json && r.risk_flags_json !== "[]") item.riskCount += 1;
    if ((!item.location || item.location === "公网 IP") && r.location && r.location !== "公网 IP") item.location = r.location;
  }
  return [...map.values()]
    .map((x) => ({
      ip: x.ip, ipVersion: x.ipVersion, netType: x.netType, location: x.location,
      total: x.total, successCount: x.successCount, failCount: x.failCount,
      uniqueUsers: x.users.size, usernames: [...x.users].slice(0, 8),
      uniqueDevices: x.devices.size, riskCount: x.riskCount, lastAt: x.lastAt
    }))
    .sort((a, b) => (b.uniqueUsers - a.uniqueUsers) || (b.failCount - a.failCount) || (b.total - a.total))
    .slice(0, Math.min(200, Math.max(1, Number(limit || 100))));
};

/** 按设备指纹聚合排查：识别同设备登录多个账号（共享账号/代考）、高频失败与机型关联 */
export const aggregateLoginLogsByDevice = (dataDir, { limit = 100, sinceHours = 0 } = {}) => {
  const db = getDb(dataDir);
  const hrs = Number(sinceHours || 0);
  const hasSince = Number.isFinite(hrs) && hrs > 0;
  const rows = hasSince
    ? db.prepare(`
        SELECT * FROM login_logs WHERE device_id != '' AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 2000
      `).all(formatShanghaiIso(new Date(Date.now() - hrs * 3600 * 1000)))
    : db.prepare(`
        SELECT * FROM login_logs WHERE device_id != '' ORDER BY created_at DESC, rowid DESC LIMIT 2000
      `).all();
  const map = new Map();
  for (const r of rows) {
    let item = map.get(r.device_id);
    if (!item) {
      item = {
        id: r.id,
        deviceId: r.device_id,
        device: r.device || "",
        deviceType: r.device_type || "",
        deviceModel: r.device_model || "",
        osDetail: r.os_detail || "",
        browserDetail: r.browser_detail || "",
        userAgent: r.user_agent || "",
        clientMeta: safeParseJson(r.client_meta_json, {}),
        total: 0,
        successCount: 0,
        failCount: 0,
        users: new Set(),
        ips: new Set(),
        locations: new Set(),
        riskCount: 0,
        lastAt: r.created_at
      };
      map.set(r.device_id, item);
    }
    item.total += 1;
    if (r.status === "success") item.successCount += 1; else item.failCount += 1;
    if (r.username) item.users.add(r.username);
    if (r.ip && r.ip !== "unknown") item.ips.add(r.ip);
    if (r.location && r.location !== "公网 IP") item.locations.add(r.location);
    if (r.risk_flags_json && r.risk_flags_json !== "[]") item.riskCount += 1;
  }
  const grouped = [...map.values()]
    .map((x) => ({
      id: x.id,
      deviceId: x.deviceId,
      device: x.device,
      deviceType: x.deviceType,
      deviceModel: x.deviceModel,
      osDetail: x.osDetail,
      browserDetail: x.browserDetail,
      userAgent: x.userAgent,
      clientMeta: x.clientMeta,
      total: x.total,
      successCount: x.successCount,
      failCount: x.failCount,
      uniqueUsers: x.users.size,
      usernames: [...x.users].slice(0, 8),
      uniqueIps: x.ips.size,
      ips: [...x.ips].slice(0, 4),
      location: [...x.locations][0] || "未知",
      riskCount: x.riskCount,
      lastAt: x.lastAt
    }))
    .sort((a, b) => (b.uniqueUsers - a.uniqueUsers) || (b.failCount - a.failCount) || (b.total - a.total))
    .slice(0, Math.min(200, Math.max(1, Number(limit || 100))));
  return attachDeviceProfilesToRows(dataDir, grouped);
};

export const clearLoginLogs = (dataDir) => {
  const res = getDb(dataDir).prepare("DELETE FROM login_logs").run();
  return { ok: true, removed: Number(res.changes || 0) };
};
