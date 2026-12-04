import { getDb } from "../core/db.mjs";
import { checkDevicePolicy, inspectClientTelemetry } from "./device-telemetry.mjs";
import { getClientIp } from "../core/http-guard.mjs";
import { classifyIpNetwork, getCachedGeo, isValidIpOrCidr, matchIpOrCidr } from "./ip-intel.mjs";
import { recordSecurityEvent } from "./security-policy.mjs";

const parseJsonArr = (raw) => {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

export const validateAllowedIps = (raw) => {
  const arr = (Array.isArray(raw) ? raw : String(raw || "").split(/[,，\n;\s]+/))
    .map((s) => String(s || "").trim())
    .filter(Boolean);
  const bad = arr.find((s) => !isValidIpOrCidr(s));
  if (bad) return { error: `考试允许 IP/CIDR 格式无效：${bad}` };
  return { ok: true, list: [...new Set(arr)].slice(0, 30) };
};

export const normalizeAllowedIps = (raw) => {
  const arr = Array.isArray(raw) ? raw : String(raw || "").split(/[,，\n;\s]+/);
  return [...new Set(arr.map((s) => String(s || "").trim()).filter((s) => isValidIpOrCidr(s)))].slice(0, 30);
};

export const normalizeAllowedDevices = (raw) => {
  const valid = new Set(["pc", "mobile", "tablet"]);
  const arr = Array.isArray(raw) ? raw : String(raw || "").split(/[,，\s]+/);
  return [...new Set(arr.map((s) => String(s || "").trim().toLowerCase()).filter((s) => valid.has(s)))];
};

/** 读取某场考试的附加安全字段 */
export const getExamSecurityMeta = (dataDir, examId) => {
  try {
    const row = getDb(dataDir).prepare("SELECT allowed_ips_json, allowed_devices_json, enable_watermark FROM exams WHERE id = ?").get(String(examId || ""));
    if (!row) return { allowedIps: [], allowedDevices: [], enableWatermark: false };
    return {
      allowedIps: parseJsonArr(row.allowed_ips_json),
      allowedDevices: parseJsonArr(row.allowed_devices_json),
      enableWatermark: Boolean(row.enable_watermark)
    };
  } catch {
    return { allowedIps: [], allowedDevices: [], enableWatermark: false };
  }
};

/** 写入某场考试的安全配置（IP 网段限制、允许设备形态、考场防泄密水印） */
export const saveExamSecurityMeta = (dataDir, examId, payload = {}, existing = null) => {
  const cur = existing || getExamSecurityMeta(dataDir, examId);
  const allowedIps = payload.allowedIps !== undefined ? normalizeAllowedIps(payload.allowedIps) : cur.allowedIps;
  const allowedDevices = payload.allowedDevices !== undefined ? normalizeAllowedDevices(payload.allowedDevices) : cur.allowedDevices;
  const enableWatermark = payload.enableWatermark !== undefined ? Boolean(payload.enableWatermark) : Boolean(cur.enableWatermark);
  getDb(dataDir).prepare(`
    UPDATE exams SET allowed_ips_json = ?, allowed_devices_json = ?, enable_watermark = ? WHERE id = ?
  `).run(JSON.stringify(allowedIps), JSON.stringify(allowedDevices), enableWatermark ? 1 : 0, String(examId || ""));
  return { allowedIps, allowedDevices, enableWatermark };
};

/** 校验考生当前网络与设备是否满足该场考试的准入限定 */
export const checkExamAccessSecurity = (dataDir, examId, req, { isAdmin = false } = {}) => {
  if (isAdmin) return { allowed: true };
  const meta = getExamSecurityMeta(dataDir, examId);
  const ip = getClientIp(req);
  if (meta.allowedIps.length && !meta.allowedIps.some((cidr) => matchIpOrCidr(ip, cidr))) {
    return { allowed: false, error: `当前 IP (${ip}) 不在本场考试允许的网段范围内` };
  }
  if (meta.allowedDevices.length) {
    const tel = inspectClientTelemetry(req);
    const check = checkDevicePolicy(tel, { allowedDeviceTypes: meta.allowedDevices });
    if (!check.allowed) return { allowed: false, error: check.reason };
  }
  return { allowed: true };
};

/** 记录开考会话的初始 IP 与设备画像 */
export const recordExamSessionClient = (dataDir, sessionId, req) => {
  if (!sessionId) return;
  try {
    const ip = getClientIp(req);
    const tel = inspectClientTelemetry(req);
    getDb(dataDir).prepare(`
      UPDATE exam_sessions SET start_ip = ?, device_id = ?, device_summary = ? WHERE id = ?
    `).run(ip, tel.deviceId, tel.deviceSummary, String(sessionId));
  } catch { /* ignore */ }
};

/** 交卷留痕：记录开考/交卷 IP、归属地、设备画像，并自动识别中途换 IP / 同 IP 多人交卷风险 */
export const recordExamSubmissionClient = (dataDir, { submissionId, examId, sessionId = "", userId = "", studentName = "", req }) => {
  if (!submissionId) return { riskFlags: [] };
  try {
    const db = getDb(dataDir);
    const submitIp = getClientIp(req);
    const netInfo = classifyIpNetwork(submitIp, req);
    const cachedGeo = netInfo.netType === "public" ? getCachedGeo(dataDir, submitIp) : null;
    const ipLocation = netInfo.localLabel || cachedGeo?.label || "公网 IP";
    const tel = inspectClientTelemetry(req);
    let startIp = submitIp;
    if (sessionId) {
      const ses = db.prepare("SELECT start_ip FROM exam_sessions WHERE id = ?").get(String(sessionId));
      if (ses?.start_ip) startIp = ses.start_ip;
    }

    const flags = [];
    if (startIp && submitIp && startIp !== submitIp) flags.push("考试中途切换IP");
    if (cachedGeo?.isProxy) flags.push("机房/代理IP");
    if (tel.isBot) flags.push("脚本客户端");

    if (submitIp && submitIp !== "unknown" && submitIp !== "127.0.0.1" && submitIp !== "::1") {
      const selfKey = String(userId || "").trim() || `name:${String(studentName || "").trim()}`;
      const sameIpRows = db.prepare(`
        SELECT id, user_id, student_name, risk_flags_json FROM exam_submissions
        WHERE exam_id = ? AND id != ? AND submit_ip = ?
      `).all(String(examId), String(submissionId), submitIp);
      const distinctOtherKeys = new Set();
      const otherRows = [];
      for (const r of sameIpRows) {
        const k = String(r.user_id || "").trim() || `name:${String(r.student_name || "").trim()}`;
        if (k && k !== selfKey) {
          distinctOtherKeys.add(k);
          otherRows.push(r);
        }
      }
      if (distinctOtherKeys.size > 0) {
        const totalDistinct = distinctOtherKeys.size + 1;
        flags.push(`同IP多人交卷(${totalDistinct}人)`);
        for (const other of otherRows) {
          const otherFlags = parseJsonArr(other.risk_flags_json).filter((f) => !f.startsWith("同IP多人交卷"));
          otherFlags.push(`同IP多人交卷(${totalDistinct}人)`);
          db.prepare("UPDATE exam_submissions SET risk_flags_json = ? WHERE id = ?").run(JSON.stringify(otherFlags), other.id);
        }
      }
    }

    db.prepare(`
      UPDATE exam_submissions
      SET start_ip = ?, submit_ip = ?, ip_location = ?, device_id = ?, device_summary = ?, risk_flags_json = ?
      WHERE id = ?
    `).run(startIp, submitIp, ipLocation, tel.deviceId, tel.deviceSummary, JSON.stringify(flags), String(submissionId));

    if (flags.length) {
      recordSecurityEvent(dataDir, {
        eventType: "exam_risk", severity: "warn", ip: submitIp, location: ipLocation, netType: netInfo.netType,
        username: studentName, deviceId: tel.deviceId, device: tel.deviceSummary,
        path: `/api/exams/${examId}/submit`,
        detail: `考场异常交卷风险：${flags.join("、")}`
      });
    }
    return { startIp, submitIp, ipLocation, deviceId: tel.deviceId, deviceSummary: tel.deviceSummary, riskFlags: flags };
  } catch {
    return { riskFlags: [] };
  }
};

/** 为交卷列表附加 IP、设备与风险标记字段 */
export const attachSubmissionsSecurityInfo = (dataDir, examId, submissions = []) => {
  try {
    const rows = getDb(dataDir).prepare(`
      SELECT id, start_ip, submit_ip, ip_location, device_id, device_summary, risk_flags_json
      FROM exam_submissions WHERE exam_id = ?
    `).all(String(examId || ""));
    const map = new Map(rows.map((r) => [r.id, r]));
    return submissions.map((s) => {
      const r = map.get(s.id);
      if (!r) return s;
      return {
        ...s,
        startIp: r.start_ip || "",
        submitIp: r.submit_ip || "",
        ipLocation: r.ip_location || "",
        deviceId: r.device_id || "",
        deviceSummary: r.device_summary || "",
        riskFlags: parseJsonArr(r.risk_flags_json)
      };
    });
  } catch {
    return submissions;
  }
};
