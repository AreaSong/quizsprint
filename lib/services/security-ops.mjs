/**
 * 安全中心态势总览、安全基线自检、2 跳关联排查（账号 ↔ 设备 ↔ IP）与一键风控处置服务。
 */
import { getDb } from "../core/db.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";
import { getAutoBackupConfig, getAutoBackupStatus } from "./auto-backup.mjs";
import { isUsingGeneratedPassword } from "./auth.mjs";
import { getClientTelemetryOverview } from "./client-rum.mjs";
import { getSecurityPolicy } from "./security-policy.mjs";
import { attachDeviceProfilesToRows, updateDeviceGovernance } from "../stores/device-profile-store.mjs";
import { kickUserSessions } from "../stores/session-store.mjs";

const safeJson = (raw, fb) => {
  try { return JSON.parse(raw || ""); } catch { return fb; }
};

/** 计算 24 小时安全态势摘要与 6 项站点安全基线自检 */
export const getSecurityPostureSummary = (dataDir) => {
  const db = getDb(dataDir);
  const now = shanghaiNowIso();
  const since24h = formatShanghaiIso(new Date(Date.now() - 24 * 3600 * 1000));

  const sessRow = db.prepare(`
    SELECT COUNT(*) AS sess_cnt, COUNT(DISTINCT user_id) AS user_cnt
    FROM user_sessions WHERE revoked = 0 AND expires_at > ?
  `).get(now);

  const log24 = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS fail_cnt,
      SUM(CASE WHEN risk_flags_json != '[]' AND risk_flags_json != '' THEN 1 ELSE 0 END) AS risk_cnt
    FROM login_logs WHERE created_at >= ?
  `).get(since24h);

  const devRows = db.prepare(`
    SELECT DISTINCT device_id FROM login_logs WHERE device_id != '' AND created_at >= ? LIMIT 500
  `).all(since24h);
  const profiledSet = new Set(
    db.prepare("SELECT device_id FROM device_profiles WHERE primary_model != ''").all().map((r) => r.device_id)
  );
  const unprofiledDevices24h = devRows.filter((r) => !profiledSet.has(r.device_id)).length;
  const highRiskDevices = Number(
    db.prepare("SELECT COUNT(*) AS cnt FROM device_profiles WHERE trust_level = 'high_risk'").get()?.cnt || 0
  );
  const sharedLabDevices = Number(
    db.prepare("SELECT COUNT(*) AS cnt FROM device_profiles WHERE trust_level = 'shared_lab'").get()?.cnt || 0
  );

  const evRow = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN severity = 'high' THEN 1 ELSE 0 END) AS high_cnt,
      SUM(CASE WHEN event_type = 'exam_risk' THEN 1 ELSE 0 END) AS exam_risk_cnt
    FROM security_events WHERE created_at >= ?
  `).get(since24h);

  const rum = getClientTelemetryOverview();
  const policy = getSecurityPolicy(dataDir);
  const backupCfg = getAutoBackupConfig(dataDir)?.config || {};
  const backupStatus = getAutoBackupStatus(dataDir);
  const admin2faCnt = Number(
    db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND disabled = 0 AND totp_enabled = 1").get()?.cnt || 0
  );
  const pendingPwdCnt = Number(
    db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE must_change_password = 1 AND disabled = 0").get()?.cnt || 0
  );
  const fixedPwdOk = !isUsingGeneratedPassword();
  const bruteOk = Boolean(policy?.bruteForce?.enabled);
  const wmOk = Boolean(policy?.watermark?.enabled);
  const backupHasErr = Boolean(backupStatus?.errorCode || Number(backupStatus?.consecutiveFailures || 0) > 0);
  const backupOk = Boolean(backupCfg.enabled) && !backupHasErr;

  const baseline = [
    {
      id: "admin_password",
      title: "固定超级管理员兜底口令",
      ok: fixedPwdOk,
      severity: fixedPwdOk ? "ok" : "warn",
      detail: fixedPwdOk ? "已通过环境变量 ADMIN_PASSWORD 固定" : "当前使用启动随机密码，建议在 .env 固定 ADMIN_PASSWORD",
      targetTab: "policy"
    },
    {
      id: "admin_2fa",
      title: "超级管理员两步验证 (2FA)",
      ok: admin2faCnt > 0,
      severity: admin2faCnt > 0 ? "ok" : "warn",
      detail: admin2faCnt > 0 ? `已有 ${admin2faCnt} 名超管开启 TOTP 2FA` : "尚未有超管开启 2FA，建议在「IP 与策略」绑定动态口令",
      targetTab: "policy"
    },
    {
      id: "brute_force",
      title: "登录防爆破自动封禁",
      ok: bruteOk,
      severity: bruteOk ? "ok" : "bad",
      detail: bruteOk ? `已开启（${policy.bruteForce.maxIpFails || 15} 次 IP / ${policy.bruteForce.maxUserFails || 5} 次账号失败触发防护）` : "防爆破未开启，存在密码撞库风险",
      targetTab: "policy"
    },
    {
      id: "watermark",
      title: "全站明示防截屏水印",
      ok: wmOk,
      severity: wmOk ? "ok" : "info",
      detail: wmOk ? `已覆盖 ${(policy.watermark.scenes || []).length} 个场景（另含考场/后台 48px 盲水印）` : "未开启明示斜纹水印（考场与后台仍自动铺设隐形盲水印）",
      targetTab: "policy"
    },
    {
      id: "auto_backup",
      title: "定时自动备份健康度",
      ok: backupOk,
      severity: backupOk ? "ok" : "warn",
      detail: backupOk ? `定时备份运行正常（每 ${backupCfg.intervalHours || 24}h）` : (backupHasErr ? `最近备份异常：${backupStatus.errorMessage || backupStatus.errorCode}` : "尚未启用定时自动备份，建议前往「系统与维护」开启"),
      targetRoute: "system"
    },
    {
      id: "pending_pwd",
      title: "待改密初始账号巡检",
      ok: pendingPwdCnt === 0,
      severity: pendingPwdCnt > 10 ? "warn" : "ok",
      detail: pendingPwdCnt === 0 ? "所有启用账号均已完成初始密码修改" : `当前有 ${pendingPwdCnt} 个账号仍处于初始密码待修改状态`,
      targetRoute: "users"
    }
  ];

  const passScore = Math.round((baseline.filter((b) => b.ok).length / baseline.length) * 100);

  return {
    generatedAt: now,
    summary: {
      onlineSessions: Number(sessRow?.sess_cnt || 0),
      onlineUsers: Number(sessRow?.user_cnt || 0),
      logins24h: Number(log24?.total || 0),
      failedLogins24h: Number(log24?.fail_cnt || 0),
      riskLogins24h: Number(log24?.risk_cnt || 0),
      unprofiledDevices24h,
      highRiskDevices,
      sharedLabDevices,
      securityEvents24h: Number(evRow?.total || 0),
      highEvents24h: Number(evRow?.high_cnt || 0),
      examRiskEvents24h: Number(evRow?.exam_risk_cnt || 0),
      frontendErrors: Number(rum?.summary?.totalErrorEvents || 0),
      apiErrorRate: Number(rum?.summary?.apiErrorRate || 0)
    },
    baseline: { score: passScore, items: baseline }
  };
};

/** 账号 / 设备 / IP 2 跳轻量关系反查：专治代考、账号共享与交叉登录排查 */
export const querySecurityRelationGraph = (dataDir, { type = "device", value = "", hours = 168 } = {}) => {
  const db = getDb(dataDir);
  const cleanVal = String(value || "").trim().slice(0, 80);
  const cleanType = ["user", "device", "ip"].includes(type) ? type : "device";
  if (!cleanVal) return { error: "请提供需要反查的账号、设备指纹或 IP" };

  const hrs = Math.min(720, Math.max(1, Number(hours || 168)));
  const since = formatShanghaiIso(new Date(Date.now() - hrs * 3600 * 1000));

  let hop1Rows = [];
  if (cleanType === "device") {
    hop1Rows = db.prepare(`
      SELECT * FROM login_logs WHERE device_id = ? AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 400
    `).all(cleanVal, since);
  } else if (cleanType === "ip") {
    hop1Rows = db.prepare(`
      SELECT * FROM login_logs WHERE ip = ? AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 400
    `).all(cleanVal, since);
  } else {
    hop1Rows = db.prepare(`
      SELECT * FROM login_logs WHERE (user_id = ? OR username = ?) AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 400
    `).all(cleanVal, cleanVal, since);
  }

  const userMap = new Map();
  const deviceMap = new Map();
  const ipMap = new Map();

  const collectRow = (r, hop = 1) => {
    if (r.username || r.user_id) {
      const uk = r.user_id || r.username;
      const cur = userMap.get(uk) || { userId: r.user_id || "", username: r.username || uk, nickname: r.nickname || "", role: r.role || "student", count: 0, failCount: 0, hop, lastAt: r.created_at, devices: new Set(), ips: new Set() };
      cur.count += 1;
      if (r.status !== "success") cur.failCount += 1;
      if (r.device_id) cur.devices.add(r.device_id);
      if (r.ip) cur.ips.add(r.ip);
      if (hop < cur.hop) cur.hop = hop;
      userMap.set(uk, cur);
    }
    if (r.device_id) {
      const cur = deviceMap.get(r.device_id) || {
        deviceId: r.device_id, device: r.device || "", deviceModel: r.device_model || "", osDetail: r.os_detail || "",
        browserDetail: r.browser_detail || "", clientMeta: safeJson(r.client_meta_json, {}), count: 0, hop, lastAt: r.created_at,
        users: new Set(), ips: new Set()
      };
      cur.count += 1;
      if (r.username) cur.users.add(r.username);
      if (r.ip) cur.ips.add(r.ip);
      if (hop < cur.hop) cur.hop = hop;
      deviceMap.set(r.device_id, cur);
    }
    if (r.ip && r.ip !== "unknown") {
      const cur = ipMap.get(r.ip) || { ip: r.ip, netType: r.net_type || "", location: r.location || "未知", count: 0, hop, lastAt: r.created_at, users: new Set(), devices: new Set() };
      cur.count += 1;
      if (r.username) cur.users.add(r.username);
      if (r.device_id) cur.devices.add(r.device_id);
      if (hop < cur.hop) cur.hop = hop;
      ipMap.set(r.ip, cur);
    }
  };

  for (const r of hop1Rows) collectRow(r, 1);

  // 2 跳扩展：从 1 跳发现的设备或用户再外扩一层，发现隐藏关联团伙
  const seedDevIds = [...deviceMap.keys()].slice(0, 8);
  const seedUserIds = [...userMap.values()].map((u) => u.userId).filter(Boolean).slice(0, 12);
  if (cleanType === "user" && seedDevIds.length) {
    const ph = seedDevIds.map(() => "?").join(",");
    const hop2 = db.prepare(`SELECT * FROM login_logs WHERE device_id IN (${ph}) AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 300`).all(...seedDevIds, since);
    for (const r of hop2) collectRow(r, 2);
  } else if ((cleanType === "device" || cleanType === "ip") && seedUserIds.length) {
    const ph = seedUserIds.map(() => "?").join(",");
    const hop2 = db.prepare(`SELECT * FROM login_logs WHERE user_id IN (${ph}) AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 300`).all(...seedUserIds, since);
    for (const r of hop2) collectRow(r, 2);
  }

  const enrichedDevs = attachDeviceProfilesToRows(dataDir, [...deviceMap.values()].map((d) => ({
    ...d,
    users: [...d.users].slice(0, 10),
    ips: [...d.ips].slice(0, 6)
  })));

  // 查询中心设备的在线会话数
  const now = shanghaiNowIso();
  const activeSessionsOnDev = cleanType === "device"
    ? Number(db.prepare("SELECT COUNT(*) AS cnt FROM user_sessions WHERE device_id = ? AND revoked = 0 AND expires_at > ?").get(cleanVal, now)?.cnt || 0)
    : 0;

  return {
    ok: true,
    center: { type: cleanType, value: cleanVal, hours: hrs, matchedLogs: hop1Rows.length, activeSessionsOnDev },
    users: [...userMap.values()].map((u) => ({
      userId: u.userId, username: u.username, nickname: u.nickname, role: u.role,
      count: u.count, failCount: u.failCount, hop: u.hop, lastAt: u.lastAt,
      deviceCount: u.devices.size, ipCount: u.ips.size
    })).sort((a, b) => a.hop - b.hop || b.count - a.count).slice(0, 30),
    devices: enrichedDevs.sort((a, b) => a.hop - b.hop || b.count - a.count).slice(0, 20),
    ips: [...ipMap.values()].map((x) => ({
      ip: x.ip, netType: x.netType, location: x.location, count: x.count, hop: x.hop, lastAt: x.lastAt,
      userCount: x.users.size, deviceCount: x.devices.size
    })).sort((a, b) => a.hop - b.hop || b.count - a.count).slice(0, 20)
  };
};

/** 风险一键处置：踢出设备全部会话 / 涉事账号强制改密并下线 / 快速打治理标签 */
export const executeRiskQuickAction = (dataDir, userStore, { action = "", deviceId = "", userIds = [], trustLevel = "", adminNote = "", actor = "admin" } = {}) => {
  const db = getDb(dataDir);
  if (action === "kick_device") {
    const cleanDev = String(deviceId || "").trim();
    if (!cleanDev) return { error: "缺少设备指纹 ID" };
    const res = db.prepare("UPDATE user_sessions SET revoked = 1 WHERE device_id = ? AND revoked = 0").run(cleanDev);
    return { ok: true, revokedSessions: Number(res.changes || 0), msg: `已踢出设备 ${cleanDev} 的 ${res.changes || 0} 条在线会话` };
  }
  if (action === "force_pwd_users") {
    const ids = [...new Set((Array.isArray(userIds) ? userIds : []).map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 30);
    if (!ids.length) return { error: "请至少选择一个涉事账号" };
    let affected = 0;
    for (const uid of ids) {
      const u = db.prepare("SELECT id, role FROM users WHERE id = ?").get(uid);
      if (!u || u.role === "admin") continue;
      db.prepare("UPDATE users SET must_change_password = 1 WHERE id = ?").run(uid);
      kickUserSessions(dataDir, uid);
      affected += 1;
    }
    return { ok: true, affectedUsers: affected, msg: `已将 ${affected} 个非超管涉事账号设为「下次登录强制改密」并强制下线` };
  }
  if (action === "mark_device") {
    return updateDeviceGovernance(dataDir, deviceId, { trustLevel, adminNote, recordedBy: actor });
  }
  return { error: "不支持的快捷处置动作" };
};
