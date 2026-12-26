/**
 * 账号找回多维证据交叉核验评分引擎（复用已有 HttpOnly 设备指纹、登录轨迹、机型档案、个人资料与错题/题库行为）。
 */
import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { getBoundDeviceIdFromRequest } from "./auth.mjs";
import { inspectClientTelemetry } from "./device-telemetry.mjs";

const RESET_TOKEN_TTL_MS = 5 * 60 * 1000;
const MAX_RESET_TOKENS = 2000;
const resetTokens = new Map();

const norm = (s) => String(s || "").trim().toLowerCase();
const compact = (s) => norm(s).replace(/\s+/g, "");

/** 计算短字符串编辑距离（用于学号少打/错打 1 位的合理容错） */
const editDistanceLe1 = (a, b) => {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; let j = 0; let diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return true;
};

/** 顺序子序列匹配（如简称「软工」命中「软件工程」） */
const isOrderedSubseq = (needle, haystack) => {
  if (needle.length < 2 || needle.length > haystack.length) return false;
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i++) {
    if (haystack[i] === needle[j]) j++;
  }
  return j === needle.length;
};

const scoreNickname = (sub, real) => {
  const a = compact(sub);
  const b = compact(real);
  if (!a || !b) return 0;
  if (a === b) return 15;
  if (a.length >= 2 && (b.includes(a) || a.includes(b))) return 10;
  return 0;
};

const scoreStudentNo = (sub, real) => {
  const a = compact(sub);
  const b = compact(real);
  if (!a || !b) return 0;
  if (a === b) return 15;
  if (a.length >= 4 && (b.includes(a) || editDistanceLe1(a, b))) return 10;
  return 0;
};

const scoreGroupName = (sub, real) => {
  const a = compact(sub);
  const b = compact(real);
  if (a.length < 2 || !b) return 0;
  return (b.includes(a) || a.includes(b)) ? 10 : 0;
};

const pruneTokens = (now) => {
  for (const [k, v] of resetTokens.entries()) {
    if (v.expiresAt <= now) resetTokens.delete(k);
  }
  if (resetTokens.size > MAX_RESET_TOKENS) {
    let i = 0;
    const excess = resetTokens.size - MAX_RESET_TOKENS;
    for (const k of resetTokens.keys()) {
      resetTokens.delete(k);
      if (++i >= excess) break;
    }
  }
};

/** 签发一次性高分自助改密令牌（5 分钟有效） */
export const issueRecoveryResetToken = ({ userId, username, score, summaryText }) => {
  const now = Date.now();
  pruneTokens(now);
  const token = `rst_${crypto.randomBytes(18).toString("hex")}`;
  resetTokens.set(token, {
    userId: String(userId),
    username: String(username),
    score: Number(score || 0),
    summaryText: String(summaryText || ""),
    expiresAt: now + RESET_TOKEN_TTL_MS
  });
  return token;
};

/** 一次性校验并消费高分自助改密令牌 */
export const consumeRecoveryResetToken = (token) => {
  const t = String(token || "").trim();
  if (!t) return null;
  const entry = resetTokens.get(t);
  resetTokens.delete(t);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return entry;
};

const matchStudyProgress = (db, userId, { recentBank = "", studyKeyword = "" }) => {
  const wantBank = norm(recentBank);
  const wantKw = norm(studyKeyword);
  if (!wantBank && wantKw.length < 2) return { bankMatched: false, memoryMatched: false };

  const rows = db.prepare(`
    SELECT up.bank_id, up.data_json, b.name AS bank_name
    FROM user_progress up
    LEFT JOIN banks b ON b.id = up.bank_id
    WHERE up.user_id = ?
    ORDER BY up.updated_at DESC
    LIMIT 20
  `).all(String(userId));

  let bankMatched = false;
  let memoryMatched = false;
  const candidateQIds = new Set();

  for (const r of rows) {
    const bName = compact(r.bank_name);
    const wBank = compact(wantBank);
    if (wBank.length >= 2 && bName && (bName.includes(wBank) || isOrderedSubseq(wBank, bName))) bankMatched = true;
    if (wantKw.length >= 2 && !memoryMatched) {
      let data = null;
      try { data = JSON.parse(r.data_json || "{}"); } catch { data = {}; }
      const notes = data?.notes && typeof data.notes === "object" ? Object.values(data.notes) : [];
      if (notes.some((n) => norm(typeof n === "string" ? n : n?.text || n?.content).includes(wantKw))) {
        memoryMatched = true;
      } else {
        const wrongIds = Array.isArray(data?.wrong) ? data.wrong : Object.keys(data?.wrong || {});
        const favIds = Array.isArray(data?.fav) ? data.fav : Object.keys(data?.fav || {});
        for (const qid of [...wrongIds, ...favIds].slice(0, 60)) candidateQIds.add(String(qid));
      }
    }
  }

  if (wantKw.length >= 2 && !memoryMatched && candidateQIds.size > 0) {
    const ids = [...candidateQIds].slice(0, 80);
    const ph = ids.map(() => "?").join(",");
    const qRows = db.prepare(`SELECT title FROM questions WHERE id IN (${ph})`).all(...ids);
    if (qRows.some((q) => norm(q.title).includes(wantKw))) memoryMatched = true;
  }

  return { bankMatched, memoryMatched };
};

/** 综合评估账号找回多维证据并计算 0~100 可信度得分 */
export const evaluateRecoveryEvidence = (dataDir, { user, req, ip = "", evidence = {}, allowAutoReset = true } = {}) => {
  const db = getDb(dataDir);
  const uid = String(user?.id || "");
  const boundCookieId = req ? getBoundDeviceIdFromRequest(req) : "";
  const telemetry = req ? inspectClientTelemetry(req) : null;
  const curDevId = boundCookieId || telemetry?.deviceId || "";

  const histLogs = db.prepare(`
    SELECT ip, device_id, device, os_detail, browser_detail, device_model
    FROM login_logs
    WHERE user_id = ? AND status = 'success'
    ORDER BY created_at DESC
    LIMIT 50
  `).all(uid);

  let trustedRows = [];
  try {
    trustedRows = db.prepare("SELECT device_id, device_name FROM trusted_devices WHERE user_id = ?").all(uid);
  } catch {}

  const histDevIds = new Set([
    ...histLogs.map((l) => String(l.device_id || "")).filter(Boolean),
    ...trustedRows.map((d) => String(d.device_id || "")).filter(Boolean)
  ]);
  const histIps = new Set(histLogs.map((l) => String(l.ip || "")).filter(Boolean));
  const sameBoundDevice = Boolean(boundCookieId && histDevIds.has(boundCookieId));
  const sameDevice = Boolean(curDevId && histDevIds.has(curDevId));
  const sameIp = Boolean(ip && histIps.has(String(ip)));

  const ev = evidence && typeof evidence === "object" ? evidence : {};
  const nickScore = scoreNickname(ev.nickname, user?.nickname);
  const stuNoScore = scoreStudentNo(ev.studentNo, user?.student_no);
  const groupScore = scoreGroupName(ev.groupName, user?.group_name);
  const subOs = norm(ev.commonOs);
  const osOk = Boolean(subOs && histLogs.some((l) => {
    const blob = norm(`${l.os_detail || ""} ${l.device || ""} ${l.device_model || ""}`);
    if (subOs === "macos") return blob.includes("mac") || blob.includes("darwin");
    if (subOs === "iphone") return blob.includes("iphone") || blob.includes("ios");
    return blob.includes(subOs);
  }));

  const studyRes = matchStudyProgress(db, uid, {
    recentBank: ev.recentBank || "",
    studyKeyword: ev.studyKeyword || ""
  });

  const checks = [
    { key: "device", label: "同历史受信任设备", matched: sameDevice, score: sameDevice ? 40 : 0, maxScore: 40 },
    { key: "ip", label: "同历史登录 IP", matched: sameIp, score: sameIp ? 15 : 0, maxScore: 15 },
    { key: "nickname", label: nickScore === 15 ? "昵称完全匹配" : "昵称模糊命中", matched: nickScore > 0, score: nickScore, maxScore: 15 },
    { key: "studentNo", label: stuNoScore === 15 ? "学号完全匹配" : "学号部分/容错命中", matched: stuNoScore > 0, score: stuNoScore, maxScore: 15 },
    { key: "groupName", label: "班级/组织匹配", matched: groupScore > 0, score: groupScore, maxScore: 10 },
    { key: "commonOs", label: "常用设备系统匹配", matched: osOk, score: osOk ? 5 : 0, maxScore: 5 },
    { key: "recentBank", label: "最近刷题题库命中", matched: studyRes.bankMatched, score: studyRes.bankMatched ? 10 : 0, maxScore: 10 },
    { key: "studyMemory", label: "错题/收藏/笔记记忆命中", matched: studyRes.memoryMatched, score: studyRes.memoryMatched ? 15 : 0, maxScore: 15 }
  ];

  const rawScore = checks.reduce((sum, c) => sum + c.score, 0);
  const userEvidenceScore = checks.filter((c) => c.key !== "device" && c.key !== "ip").reduce((sum, c) => sum + c.score, 0);
  const score = Math.min(100, rawScore);
  const matchedLabels = checks.filter((c) => c.matched).map((c) => c.label);
  const eligibleAutoReset = Boolean(
    allowAutoReset
    && user?.role !== "admin"
    && !user?.totp_enabled
    && sameBoundDevice
    && userEvidenceScore >= 10
    && score >= 70
  );

  return {
    score,
    userEvidenceScore,
    sameDevice,
    sameBoundDevice,
    checks,
    eligibleAutoReset,
    summaryText: matchedLabels.length ? `${score}分（命中：${matchedLabels.join("、")}）` : `${score}分（暂无命中项）`
  };
};

export const clearRecoveryTokenRuntimeCache = () => resetTokens.clear();
