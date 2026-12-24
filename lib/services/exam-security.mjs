import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { sanitizeId } from "../core/fs-utils.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { getUserFromRequest, isAdminRequest, safeEqualStr } from "./auth.mjs";
import { checkDevicePolicy, inspectClientTelemetry } from "./device-telemetry.mjs";
import { getClientIp } from "../core/http-guard.mjs";
import { classifyIpNetwork, getCachedGeo, isValidIpOrCidr, matchIpOrCidr } from "./ip-intel.mjs";
import { recordSecurityEvent } from "./security-policy.mjs";

const parseJsonArr = (raw) => { try { const v = JSON.parse(raw || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };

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

export const normalizeDeviceMode = (raw) => {
  const v = String(raw || "").trim().toLowerCase();
  return v === "lock_first" || v === "multi" ? v : "single_kick";
};
export const normalizeReviewPolicy = (raw, showAnswer = true) => {
  const v = String(raw || "").trim().toLowerCase();
  return (v === "full" || v === "hide_answer" || v === "score_only") ? v : (showAnswer === false ? "hide_answer" : "full");
};

/** 读取某场考试的附加安全字段 */
export const getExamSecurityMeta = (dataDir, examId) => {
  try {
    const eid = sanitizeId(examId) || String(examId || "");
    const row = getDb(dataDir).prepare("SELECT allowed_ips_json, allowed_devices_json, enable_watermark, require_fullscreen, device_mode, review_policy, allow_student_export, show_answer_after_submit FROM exams WHERE id = ?").get(eid);
    if (!row) return { allowedIps: [], allowedDevices: [], enableWatermark: false, requireFullscreen: false, deviceMode: "single_kick", reviewPolicy: "full", allowStudentExport: true };
    return {
      allowedIps: parseJsonArr(row.allowed_ips_json), allowedDevices: parseJsonArr(row.allowed_devices_json),
      enableWatermark: Boolean(row.enable_watermark), requireFullscreen: Boolean(row.require_fullscreen),
      deviceMode: normalizeDeviceMode(row.device_mode),
      reviewPolicy: normalizeReviewPolicy(row.review_policy, row.show_answer_after_submit !== 0),
      allowStudentExport: row.allow_student_export === undefined ? true : Boolean(row.allow_student_export)
    };
  } catch {
    return { allowedIps: [], allowedDevices: [], enableWatermark: false, requireFullscreen: false, deviceMode: "single_kick", reviewPolicy: "full", allowStudentExport: true, unavailable: true };
  }
};

/** 写入某场考试的安全配置（IP 网段限制、允许设备形态、考场防泄密水印、强制全屏、多端管控与考后保密策略） */
export const saveExamSecurityMeta = (dataDir, examId, payload = {}, existing = null) => {
  const cur = existing || getExamSecurityMeta(dataDir, examId);
  const allowedIps = payload.allowedIps !== undefined ? normalizeAllowedIps(payload.allowedIps) : cur.allowedIps;
  const allowedDevices = payload.allowedDevices !== undefined ? normalizeAllowedDevices(payload.allowedDevices) : cur.allowedDevices;
  const enableWatermark = payload.enableWatermark !== undefined ? Boolean(payload.enableWatermark) : Boolean(cur.enableWatermark);
  const requireFullscreen = payload.requireFullscreen !== undefined ? Boolean(payload.requireFullscreen) : Boolean(cur.requireFullscreen);
  const deviceMode = payload.deviceMode !== undefined ? normalizeDeviceMode(payload.deviceMode) : normalizeDeviceMode(cur.deviceMode);
  const reviewPolicy = payload.reviewPolicy !== undefined ? normalizeReviewPolicy(payload.reviewPolicy, payload.showAnswerAfterSubmit) : (payload.showAnswerAfterSubmit !== undefined ? normalizeReviewPolicy("", payload.showAnswerAfterSubmit) : normalizeReviewPolicy(cur.reviewPolicy));
  const allowStudentExport = payload.allowStudentExport !== undefined ? Boolean(payload.allowStudentExport) : (cur.allowStudentExport !== false);
  getDb(dataDir).prepare(`
    UPDATE exams SET allowed_ips_json = ?, allowed_devices_json = ?, enable_watermark = ?, require_fullscreen = ?, device_mode = ?, review_policy = ?, allow_student_export = ?, show_answer_after_submit = ? WHERE id = ?
  `).run(JSON.stringify(allowedIps), JSON.stringify(allowedDevices), enableWatermark ? 1 : 0, requireFullscreen ? 1 : 0, deviceMode, reviewPolicy, allowStudentExport ? 1 : 0, reviewPolicy === "full" ? 1 : 0, String(examId || ""));
  return { allowedIps, allowedDevices, enableWatermark, requireFullscreen, deviceMode, reviewPolicy, allowStudentExport };
};

/** 校验考生当前网络与设备是否满足该场考试的准入限定 */
export const checkExamAccessSecurity = (dataDir, examId, req, { isAdmin = false } = {}) => {
  if (isAdmin) return { allowed: true };
  const meta = getExamSecurityMeta(dataDir, examId);
  if (meta.unavailable) return { allowed: false, error: "考试安全策略读取异常，请稍后重试" };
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

/** 记录开考会话的初始 IP、设备画像并颁发当前终端租约令牌（支持单端接管挤掉旧端或严格锁死首台设备） */
export const recordExamSessionClient = (dataDir, sessionId, req, { examId = "", resumed = false, isAdmin = false } = {}) => {
  if (!sessionId) return { ok: true, clientToken: "", deviceMode: "single_kick", takenOver: false };
  try {
    const db = getDb(dataDir);
    const ip = getClientIp(req);
    const tel = inspectClientTelemetry(req);
    const row = db.prepare("SELECT exam_id, device_id, client_token FROM exam_sessions WHERE id = ?").get(String(sessionId));
    const secMeta = getExamSecurityMeta(dataDir, examId || row?.exam_id || "");
    if (secMeta.unavailable) return { ok: false, blocked: true, error: "考场设备锁策略读取异常，请稍后重试" };
    const firstDevId = String(row?.device_id || "");
    if (resumed && secMeta.deviceMode === "lock_first" && !isAdmin && firstDevId && tel.deviceId && firstDevId !== tel.deviceId) {
      return { ok: false, blocked: true, error: "本场考试已严格锁定首次开考设备，禁止更换其他设备进入" };
    }
    const clientToken = `ek_${crypto.randomUUID().slice(0, 12)}`;
    const activeDevice = tel.deviceSummary || "另一台设备";
    const now = shanghaiNowIso();
    const takenOver = Boolean(resumed && row?.client_token && secMeta.deviceMode === "single_kick");
    if (!firstDevId) {
      db.prepare(`
        UPDATE exam_sessions SET start_ip = ?, device_id = ?, device_summary = ?, client_token = ?, active_device = ?, takeover_at = ? WHERE id = ?
      `).run(ip, tel.deviceId, activeDevice, clientToken, activeDevice, now, String(sessionId));
    } else {
      db.prepare(`
        UPDATE exam_sessions SET client_token = ?, active_device = ?, takeover_at = ? WHERE id = ?
      `).run(clientToken, activeDevice, now, String(sessionId));
    }
    return { ok: true, clientToken, deviceMode: secMeta.deviceMode, takenOver, activeDevice };
  } catch {
    return { ok: false, blocked: true, error: "考场终端租约签发异常，请刷新页面重试" };
  }
};

/** 校验 lock_first 考试在拉题时是否已被本人的另一台设备锁定 */
export const checkExamActiveDeviceLock = (dataDir, examId, userId, req, { isAdmin = false } = {}) => {
  if (isAdmin || !dataDir || !examId || !userId) return { allowed: true };
  try {
    const secMeta = getExamSecurityMeta(dataDir, examId);
    if (secMeta.unavailable) return { allowed: false, error: "考场设备锁策略读取异常，请稍后重试" };
    if (secMeta.deviceMode !== "lock_first") return { allowed: true };
    const row = getDb(dataDir).prepare(`
      SELECT device_id, expires_at FROM exam_sessions
      WHERE exam_id = ? AND user_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 1
    `).get(String(examId), String(userId));
    if (!row || !row.device_id) return { allowed: true };
    const expMs = Date.parse(row.expires_at);
    if (Number.isFinite(expMs) && Date.now() > expMs + 60_000) return { allowed: true };
    const tel = inspectClientTelemetry(req);
    if (tel.deviceId && row.device_id !== tel.deviceId) {
      return { allowed: false, error: "本场考试已严格锁定首次开考设备，禁止更换其他设备进入" };
    }
  } catch {
    return { allowed: false, error: "考场设备锁校验异常，请刷新重试" };
  }
  return { allowed: true };
};

/** 校验当前终端是否仍持有该考场会话的有效租约（防跨用户探测、支持 lock_first 设备锁与单端挤出/已交卷通知） */
export const verifyExamSessionLease = (dataDir, examId, sessionId, clientToken = "", { userId = "", isAdmin = false, req = null } = {}) => {
  if (!dataDir || !examId) return { ok: true };
  try {
    const db = getDb(dataDir);
    const eid = sanitizeId(examId);
    const rawSid = String(sessionId || "").trim();
    const sid = sanitizeId(rawSid);
    if (!eid) return { ok: false, blocked: true, error: "考试标识无效" };
    if (rawSid && !sid && !isAdmin) return { ok: false, blocked: true, error: "考试会话标识无效" };
    const secMeta = getExamSecurityMeta(dataDir, eid);
    if (secMeta.unavailable) return { ok: false, blocked: true, error: "考场设备锁策略读取异常，请稍后重试" };
    const row = sid
      ? db.prepare("SELECT id, user_id, device_id, client_token, active_device, takeover_at, status FROM exam_sessions WHERE id = ? AND exam_id = ?").get(sid, eid)
      : (userId ? db.prepare("SELECT id, user_id, device_id, client_token, active_device, takeover_at, status FROM exam_sessions WHERE exam_id = ? AND user_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 1").get(eid, String(userId)) : null);
    if (!row) {
      return rawSid && !isAdmin ? { ok: false, blocked: true, error: "考试会话不存在或已失效" } : { ok: true };
    }
    if (!isAdmin && userId && row.user_id && String(row.user_id) !== String(userId)) return { ok: true };
    if (secMeta.deviceMode === "lock_first" && !isAdmin && req && row.device_id && row.status === "active") {
      const tel = inspectClientTelemetry(req);
      if (tel.deviceId && row.device_id !== tel.deviceId) {
        return { ok: false, blocked: true, error: "本场考试已严格锁定首次开考设备，禁止更换其他设备操作" };
      }
    }
    if (secMeta.deviceMode === "multi") return { ok: true };
    const tok = String(clientToken || "").trim();
    const dev = row.active_device || "另一台设备";
    if (row.status === "submitted") {
      const msg = row.client_token && tok && !safeEqualStr(tok, row.client_token)
        ? `您的账号已在「${dev}」接管并交卷，当前考场已结束`
        : "本场考试已在其他窗口完成交卷，当前考场已结束";
      return { ok: false, kickedOut: true, submitted: true, activeDevice: dev, takeoverAt: row.takeover_at || "", error: msg };
    }
    if (!isAdmin && row.status === "active" && row.client_token && !safeEqualStr(tok, row.client_token)) {
      return { ok: false, kickedOut: true, activeDevice: dev, takeoverAt: row.takeover_at || "", error: `您的账号已在「${dev}」接入本场考试，当前考场已失效` };
    }
    return { ok: true };
  } catch {
    return { ok: false, blocked: true, error: "考试会话校验异常，请刷新页面重试" };
  }
};

/** 查询当前登录用户正在进行中的未交卷考场，并评估当前终端是否允许接入 */
export const findUserActiveExamSession = (dataDir, examStore, user, req, { isAdmin = false, canManageFn = null } = {}) => {
  if (!dataDir || !user?.id) return null;
  try {
    const db = getDb(dataDir);
    const rows = db.prepare(`
      SELECT * FROM exam_sessions WHERE user_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 6
    `).all(String(user.id));
    const nowMs = Date.now();
    const tel = inspectClientTelemetry(req);
    for (const r of rows) {
      const expMs = Date.parse(r.expires_at);
      if (Number.isFinite(expMs) && nowMs > expMs + 60_000) {
        db.prepare("UPDATE exam_sessions SET status = 'expired', updated_at = ? WHERE id = ?").run(shanghaiNowIso(), r.id);
        continue;
      }
      const exam = examStore.getExam(r.exam_id);
      if (!exam) continue;
      const canMgr = Boolean(isAdmin || (typeof canManageFn === "function" && canManageFn(exam, db)));
      if (!canMgr) {
        const elig = examStore.checkExamEligibility(exam, user.id, "", user.groupName || "", user.orgId || "");
        if (elig.error) continue;
      }
      const secMeta = getExamSecurityMeta(dataDir, exam.id);
      const netGuard = checkExamAccessSecurity(dataDir, exam.id, req, { isAdmin: canMgr });
      let allowed = netGuard.allowed;
      let reason = netGuard.error || "";
      if (allowed && secMeta.deviceMode === "lock_first" && !canMgr && r.device_id && tel.deviceId && r.device_id !== tel.deviceId) {
        allowed = false;
        reason = "本场考试已锁定首次开考设备，请回到原设备继续作答";
      }
      const remainSeconds = Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - nowMs) / 1000)) : exam.durationMinutes * 60;
      return {
        examId: exam.id,
        examTitle: exam.title,
        sessionId: r.id,
        remainSeconds,
        allowed,
        reason,
        deviceMode: secMeta.deviceMode,
        requiresCode: Boolean(exam.accessCode && !canMgr)
      };
    }
  } catch {}
  return null;
};

/** 交卷留痕：记录开考/交卷 IP、归属地、设备画像，并自动识别中途换 IP、同 IP 多人、离屏时长、复制粘贴与极速高分异常 */
export const recordExamSubmissionClient = (dataDir, {
  submissionId, examId, sessionId = "", userId = "", studentName = "", req, behavior = null, submission = null
}) => {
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
      const ses = db.prepare("SELECT start_ip FROM exam_sessions WHERE id = ?").get(sanitizeId(sessionId) || String(sessionId));
      if (ses?.start_ip) startIp = ses.start_ip;
    }

    const flags = [];
    if (startIp && submitIp && startIp !== submitIp) flags.push("考试中途切换IP");
    if (cachedGeo?.isProxy) flags.push("机房/代理IP");
    if (tel.isBot) flags.push("脚本客户端");
    if (Array.isArray(tel.hardwareAnomalies) && tel.hardwareAnomalies.length) flags.push(...tel.hardwareAnomalies);
    if (behavior && typeof behavior === "object") {
      const awaySec = Math.max(0, Math.trunc(Number(behavior.awaySeconds || 0)));
      const maxAway = Math.max(0, Math.trunc(Number(behavior.maxAwaySeconds || 0)));
      const copyCnt = Math.max(0, Math.trunc(Number(behavior.copyCount || 0)));
      const pasteCnt = Math.max(0, Math.trunc(Number(behavior.pasteCount || 0)));
      const offCnt = Math.max(0, Math.trunc(Number(behavior.offlineCount || 0)));
      if (awaySec >= 30 || maxAway >= 20) flags.push(`离屏失焦(${awaySec}秒${maxAway >= 20 ? `/最长${maxAway}秒` : ""})`);
      if (pasteCnt >= 2) flags.push(`考场粘贴(${pasteCnt}次)`);
      if (copyCnt >= 3) flags.push(`考场复制(${copyCnt}次)`);
      if (offCnt >= 2) flags.push(`考场断网(${offCnt}次)`);
    }
    if (submission && typeof submission === "object") {
      const totalCnt = Number(submission.totalCount || 0);
      const usedSec = Number(submission.usedSeconds || 0);
      const totalScore = Number(submission.totalScore || 0);
      const score = Number(submission.score || 0);
      const rate = totalScore > 0 ? score / totalScore : 0;
      if (totalCnt >= 5 && usedSec > 0 && usedSec / totalCnt < 3 && rate >= 0.8) {
        flags.push(`极速高分(${(usedSec / totalCnt).toFixed(1)}秒/题)`);
      }
    }

    if (submitIp && submitIp !== "unknown" && submitIp !== "127.0.0.1" && submitIp !== "::1") {
      const selfKey = String(userId || "").trim() || `name:${String(studentName || "").trim()}`;
      const cntRow = db.prepare(`
        SELECT COUNT(DISTINCT CASE WHEN user_id != '' THEN user_id ELSE 'name:' || student_name END) AS cnt
        FROM exam_submissions
        WHERE exam_id = ? AND id != ? AND submit_ip = ?
          AND (CASE WHEN user_id != '' THEN user_id ELSE 'name:' || student_name END) != ?
      `).get(String(examId), String(submissionId), submitIp, selfKey);
      const otherDistinct = Number(cntRow?.cnt || 0);
      if (otherDistinct > 0) {
        flags.push(`同IP多人交卷(${otherDistinct + 1}人)`);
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

/** 为考场入场会话签发唯一 12 位十六进制暗水印溯源编号并持久化完整终端/身份画像 */
export const createWatermarkTrace = (dataDir, { exam, sessionId = "", user = null, studentName = "", studentNo = "", req }) => {
  if (!dataDir) return { traceId: "", createdAt: shanghaiNowIso() };
  try {
    const db = getDb(dataDir);
    const traceId = crypto.randomBytes(6).toString("hex");
    const ip = getClientIp(req);
    const netInfo = classifyIpNetwork(ip, req);
    const cachedGeo = netInfo.netType === "public" ? getCachedGeo(dataDir, ip) : null;
    const ipLocation = netInfo.localLabel || cachedGeo?.label || "公网 IP";
    const tel = inspectClientTelemetry(req);
    let orgLabel = String(user?.groupName || "").trim();
    if (user?.orgId) {
      const orgRow = db.prepare("SELECT name FROM org_units WHERE id = ?").get(String(user.orgId));
      if (orgRow?.name) orgLabel = orgRow.name;
    }
    const createdAt = shanghaiNowIso();
    db.prepare(`
      INSERT INTO watermark_traces (
        trace_id, exam_id, exam_title, session_id, user_id, username, nickname,
        student_name, student_no, org_label, device_id, device_summary, ip, ip_location, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      traceId, String(exam?.id || ""), String(exam?.title || ""), String(sessionId || ""),
      String(user?.id || ""), String(user?.username || ""), String(user?.nickname || ""),
      String(studentName || user?.nickname || user?.username || ""), String(studentNo || ""),
      orgLabel, tel.deviceId || "", tel.deviceSummary || "", ip, ipLocation, createdAt
    );
    return { traceId, createdAt };
  } catch {
    return { traceId: "", createdAt: shanghaiNowIso() };
  }
};

const ADMIN_WATERMARK_PAGES = {
  manage: "管理后台 · 试题管理",
  import: "管理后台 · 批量导题",
  users: "管理后台 · 组织与学员",
  security: "管理后台 · 安全中心",
  system: "管理后台 · 系统与维护"
};

/** 为进入管理后台的管理员/分级管理员签发 12 位防泄密数字暗水印溯源编号并持久化取证档案 */
export const createAdminWatermarkTrace = (dataDir, { req, user, route = "", pageLabel = "", isSuperAdmin = false } = {}) => {
  if (!dataDir) return { traceId: "", createdAt: shanghaiNowIso(), pageLabel: "" };
  try {
    const db = getDb(dataDir);
    const safeRoute = ADMIN_WATERMARK_PAGES[route] ? route : "manage";
    const safeLabel = String(pageLabel || "").trim().slice(0, 80) || ADMIN_WATERMARK_PAGES[safeRoute];
    const traceId = crypto.randomBytes(6).toString("hex");
    const ip = getClientIp(req);
    const netInfo = classifyIpNetwork(ip, req);
    const cachedGeo = netInfo.netType === "public" ? getCachedGeo(dataDir, ip) : null;
    const ipLocation = netInfo.localLabel || cachedGeo?.label || "公网 IP";
    const tel = inspectClientTelemetry(req);
    let orgLabel = String(user?.groupName || "").trim();
    if (user?.orgId) {
      const orgRow = db.prepare("SELECT name FROM org_units WHERE id = ?").get(String(user.orgId));
      if (orgRow?.name) orgLabel = orgRow.name;
    }
    if (!orgLabel) orgLabel = isSuperAdmin ? "全站超管" : "分级管理范围";
    const createdAt = shanghaiNowIso();
    const roleTag = isSuperAdmin ? "超级管理员" : "分级管理员";
    db.prepare(`
      INSERT INTO watermark_traces (
        trace_id, exam_id, exam_title, session_id, user_id, username, nickname,
        student_name, student_no, org_label, device_id, device_summary, ip, ip_location, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      traceId, `admin:${safeRoute}`, safeLabel, "",
      String(user?.id || ""), String(user?.username || "admin"), String(user?.nickname || user?.username || "管理员"),
      String(user?.nickname || user?.username || "管理员"), roleTag,
      orgLabel, tel.deviceId || "", tel.deviceSummary || "", ip, ipLocation, createdAt
    );
    return { traceId, createdAt, pageLabel: safeLabel };
  } catch {
    return { traceId: "", createdAt: shanghaiNowIso(), pageLabel: "" };
  }
};

/** 管理员凭解码出的 12 位溯源编号查询暗水印完整考场取证档案 */
export const lookupWatermarkTrace = (dataDir, rawTraceId) => {
  const traceId = String(rawTraceId || "").toLowerCase().replace(/[^0-9a-f]/g, "").slice(0, 12);
  if (!dataDir || traceId.length !== 12) return null;
  try {
    const r = getDb(dataDir).prepare("SELECT * FROM watermark_traces WHERE trace_id = ?").get(traceId);
    if (!r) return null;
    return {
      traceId: r.trace_id,
      examId: r.exam_id,
      examTitle: r.exam_title,
      sessionId: r.session_id,
      userId: r.user_id,
      username: r.username,
      nickname: r.nickname,
      studentName: r.student_name,
      studentNo: r.student_no,
      orgLabel: r.org_label,
      deviceId: r.device_id,
      deviceSummary: r.device_summary,
      ip: r.ip,
      ipLocation: r.ip_location,
      createdAt: r.created_at
    };
  } catch {
    return null;
  }
};

/** 检查用户是否正处于未交卷且未过期的活跃考试会话中 */
export const hasActiveExamSession = (dataDir, userId) => {
  if (!dataDir || !userId) return false;
  try {
    const rows = getDb(dataDir).prepare("SELECT expires_at FROM exam_sessions WHERE user_id = ? AND status = 'active' ORDER BY updated_at DESC").all(String(userId));
    const nowMs = Date.now();
    return rows.some((r) => { const expMs = Date.parse(r.expires_at || ""); return !Number.isFinite(expMs) || nowMs <= expMs + 60_000; });
  } catch { return true; }
};

const EXAM_LOCK_LEGACY = new Set(["/banks", "/questions", "/search", "/probe", "/export", "/export.json"]);
const isBlockedDuringActiveExam = (p) => (
  p === "/api/banks" || p.startsWith("/api/banks/") || p === "/api/search"
  || p === "/api/user/learning-items" || p.startsWith("/api/user/learning-items/")
  || p === "/api/user/progress" || p.startsWith("/api/user/progress/")
  || p === "/api/user/submissions" || p.startsWith("/api/user/submissions/")
  || p.startsWith("/api/ai/") || p === "/api/labs/grade" || p === "/api/labs/solution"
  || EXAM_LOCK_LEGACY.has(p) || p.startsWith("/questions/")
);

/** 考场活跃会话锁：考生正式考试未交卷前，服务端强制拦截题库、搜题、进度/历史答卷、导出与 AI 接口 */
export const enforceActiveExamLock = (dataDir, req, res, pathname, { userStore, sendJson }) => {
  if (!dataDir || !isBlockedDuringActiveExam(pathname)) return true;
  if (isAdminRequest(req, userStore.getApiKey(), userStore)) return true;
  const user = getUserFromRequest(req, userStore);
  if (!user?.id || user.userRole === "admin") return true;
  if (!hasActiveExamSession(dataDir, user.id)) return true;
  sendJson(res, 403, { code: 403, examLocked: true, msg: "你当前正在进行正式考试，交卷前禁止访问题库、搜题、历史答卷或 AI 求解" });
  return false;
};

/** 为交卷列表附加 IP、设备与风险标记字段（支持按 users:pii 权限裁剪敏感画像，查询期线性聚合完整同 IP 人数） */
export const attachSubmissionsSecurityInfo = (dataDir, examId, submissions = [], { includePii = true } = {}) => {
  try {
    const rows = getDb(dataDir).prepare(`
      SELECT id, user_id, student_name, start_ip, submit_ip, ip_location, device_id, device_summary, risk_flags_json
      FROM exam_submissions WHERE exam_id = ?
    `).all(String(examId || ""));
    const map = new Map(rows.map((r) => [r.id, r]));
    const ipGroups = new Map();
    for (const r of rows) {
      const ip = String(r.submit_ip || "");
      if (!ip || ip === "unknown" || ip === "127.0.0.1" || ip === "::1") continue;
      const k = String(r.user_id || "").trim() || `name:${String(r.student_name || "").trim()}`;
      if (!ipGroups.has(ip)) ipGroups.set(ip, new Set());
      if (k) ipGroups.get(ip).add(k);
    }
    return submissions.map((s) => {
      const r = map.get(s.id);
      if (!r) return s;
      const sameCnt = ipGroups.get(String(r.submit_ip || ""))?.size || 0;
      const baseFlags = parseJsonArr(r.risk_flags_json).filter((f) => !f.startsWith("同IP多人交卷"));
      const riskFlags = sameCnt >= 2 ? [...baseFlags, `同IP多人交卷(${sameCnt}人)`] : baseFlags;
      if (!includePii) return { ...s, riskFlags };
      return {
        ...s,
        startIp: r.start_ip || "",
        submitIp: r.submit_ip || "",
        ipLocation: r.ip_location || "",
        deviceId: r.device_id || "",
        deviceSummary: r.device_summary || "",
        riskFlags
      };
    });
  } catch {
    return submissions;
  }
};
