/**
 * 考试列表轻量化单查询投影（单源头）：
 * - 供 `GET /api/exams` 与 `GET /api/bootstrap` 共享，保证权限过滤、安全元数据与脱敏边界 100% 一致；
 * - 在 SQL 侧直接用 `json_array_length(questions_snapshot_json)` 计数并连带读取安全配置列，
 *   彻底消除全量试题快照反序列化与逐场 `getExamSecurityMeta` N+1 查询。
 */
import { getDb } from "../core/db.mjs";
import { getClientIp } from "../core/http-guard.mjs";
import { normalizeDeviceMode, normalizeReviewPolicy } from "../services/exam-security.mjs";
import { canManageExam, enrichExamTargetLabels, isUserEligibleForExam } from "../services/org-auth.mjs";
import { findMatchingIpRule, getSecurityPolicy } from "../services/security-policy.mjs";
import { getAncestorOrgIds, loadOrgGraph } from "./org-store.mjs";

const parseJsonSafe = (raw, fallback) => {
  try {
    const v = JSON.parse(raw || "");
    return v ?? fallback;
  } catch {
    return fallback;
  }
};

const queryExamMetaRows = (db, graph) => {
  const rows = db.prepare(`
    SELECT id, title, bank_id, bank_name, duration_minutes, pass_score, total_score, access_code,
           max_tab_switches, disable_copy, multi_partial_score, fill_partial_score,
           start_time, end_time, max_attempts, show_answer_after_submit,
           target_groups_json, target_org_ids_json, created_by,
           question_scores_json, question_ids_json,
           COALESCE(json_array_length(NULLIF(questions_snapshot_json, '')), 0) AS question_count,
           allowed_ips_json, allowed_devices_json, enable_watermark, require_fullscreen, device_mode,
           review_policy, allow_student_export,
           created_at
    FROM exams
    ORDER BY created_at DESC
  `).all();
  return rows.map((row) => {
    const questionIds = parseJsonSafe(row.question_ids_json, []);
    const ex = {
      id: row.id,
      title: row.title,
      bankId: row.bank_id,
      bankName: row.bank_name,
      durationMinutes: Number(row.duration_minutes),
      passScore: Number(row.pass_score),
      totalScore: Number(row.total_score || 100),
      accessCode: row.access_code,
      maxTabSwitches: Number(row.max_tab_switches),
      disableCopy: Boolean(row.disable_copy),
      multiPartialScore: Boolean(row.multi_partial_score),
      fillPartialScore: Boolean(row.fill_partial_score),
      startTime: row.start_time || "",
      endTime: row.end_time || "",
      maxAttempts: Number(row.max_attempts || 0),
      showAnswerAfterSubmit: row.show_answer_after_submit === undefined ? true : Boolean(row.show_answer_after_submit),
      targetGroups: parseJsonSafe(row.target_groups_json, []),
      targetOrgIds: parseJsonSafe(row.target_org_ids_json, []),
      createdBy: String(row.created_by || ""),
      questionScores: parseJsonSafe(row.question_scores_json, {}),
      questionIds,
      questionCount: Number(row.question_count || questionIds.length || 0),
      allowedIps: parseJsonSafe(row.allowed_ips_json, []),
      allowedDevices: parseJsonSafe(row.allowed_devices_json, []),
      enableWatermark: Boolean(row.enable_watermark),
      requireFullscreen: Boolean(row.require_fullscreen),
      deviceMode: normalizeDeviceMode(row.device_mode),
      reviewPolicy: normalizeReviewPolicy(row.review_policy, row.show_answer_after_submit === undefined ? true : Boolean(row.show_answer_after_submit)),
      allowStudentExport: row.allow_student_export === undefined ? true : Boolean(row.allow_student_export),
      createdAt: row.created_at
    };
    ex.targetOrgLabels = enrichExamTargetLabels(ex, graph);
    return ex;
  });
};

/** 构造当前请求者可见的脱敏考试列表与管理员 IP 白名单判定态 */
export const buildVisibleExamsList = ({ req, examStore, dataDir = "", actor, preloadedSecPolicy = null }) => {
  const db = dataDir ? getDb(dataDir) : null;
  const counts = examStore?.countSubmissionsMap ? examStore.countSubmissionsMap() : {};
  const policy = preloadedSecPolicy || (dataDir ? getSecurityPolicy(dataDir) : null);
  const reqIp = getClientIp(req);
  const adminIpOk = !policy?.access?.adminIpWhitelistOnly
    || Boolean(findMatchingIpRule(dataDir, reqIp, "whitelist") || findMatchingIpRule(dataDir, reqIp, "admin_whitelist"));

  const graph = db ? loadOrgGraph(db) : null;
  const rawExams = db
    ? queryExamMetaRows(db, graph)
    : (examStore?.listExams?.() || []).map((ex) => ({
      ...ex,
      questionCount: ex.questionsSnapshot?.length || ex.questionIds?.length || 0,
      allowedIps: [],
      allowedDevices: [],
      enableWatermark: false,
      requireFullscreen: false,
      deviceMode: "single_kick"
    }));
  const userOrgId = String(actor.user?.orgId || "").trim();
  const userAncestors = (graph && userOrgId) ? getAncestorOrgIds(graph, userOrgId, true) : null;

  const exams = [];
  for (const raw of rawExams) {
    const canManage = canManageExam(actor, raw, db, graph);
    const eligible = actor.isSuperAdmin
      || canManage
      || isUserEligibleForExam(raw, actor.user?.id || "", actor.user?.groupName || "", userOrgId, db, graph, userAncestors).ok;
    if (!eligible) continue;
    const {
      questionsSnapshot: _snap,
      accessCode,
      questionIds,
      questionScores,
      bankName,
      allowedIps,
      allowedDevices,
      enableWatermark,
      requireFullscreen,
      deviceMode,
      questionCount,
      ...meta
    } = raw;
    const revealAdminMeta = canManage && adminIpOk;
    exams.push({
      ...meta,
      ...(canManage ? { bankName } : { bankId: "" }),
      canManage,
      enableWatermark: Boolean(enableWatermark),
      requireFullscreen: Boolean(requireFullscreen),
      deviceMode: deviceMode || "single_kick",
      ...(revealAdminMeta ? { accessCode, questionIds, questionScores, allowedIps, allowedDevices } : {}),
      hasAccessCode: Boolean(accessCode),
      questionCount: Number(questionCount || 0),
      submissionCount: counts[meta.id] || 0
    });
  }
  return { exams, adminIpOk };
};
