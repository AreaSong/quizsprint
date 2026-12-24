import crypto from "node:crypto";
import { getExtraExamAttempts } from "../services/exam-accommodations.mjs";
import { getDb, withTx } from "../core/db.mjs";
import {
  batchGradeByQuestion,
  buildExamAnalytics,
  exportExamSubmissionsXlsx,
  resolveAndValidateExamSession,
  sanitizeQuestionsForExam,
  saveExamDraft,
  scoreQuestionAnswer,
  startExamSession,
  syncSubmissionWrongToUser
} from "../services/exam-analytics.mjs";
import { sanitizeId } from "../core/fs-utils.mjs";
import { enrichExamTargetLabels, isUserEligibleForExam } from "../services/org-auth.mjs";
import { buildOrgPathInfo, loadOrgGraph } from "./org-store.mjs";
import { formatShanghaiDateTime, formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";

export { scoreQuestionAnswer };

const toFiniteNum = (v, fallback = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };
const round1 = (n) => Math.round(toFiniteNum(n, 0) * 10) / 10;

const fisherYatesShuffle = (arr) => {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

const normalizeTargetGroups = (raw) => {
  const list = Array.isArray(raw) ? raw : String(raw || "").split(/[,，\n]/);
  return [...new Set(list.map((s) => String(s || "").trim().slice(0, 32)).filter(Boolean))];
};
const normalizeTargetOrgIds = (raw) => [...new Set((Array.isArray(raw) ? raw : []).map((s) => String(s || "").trim()).filter(Boolean))];
const normalizeSelectedAnswer = (raw) => {
  if (Array.isArray(raw)) return raw.filter((v) => v != null).map((v) => (typeof v === "string" ? v : JSON.stringify(v))).filter(Boolean);
  if (raw == null || raw === "") return [];
  return [typeof raw === "string" ? raw : JSON.stringify(raw)];
};

const rowToExam = (row, graph = null) => {
  if (!row) return null;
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
    reviewPolicy: ["full", "hide_answer", "score_only"].includes(String(row.review_policy || "")) ? String(row.review_policy) : (row.show_answer_after_submit === 0 ? "hide_answer" : "full"),
    allowStudentExport: row.allow_student_export === undefined ? true : Boolean(row.allow_student_export),
    targetGroups: JSON.parse(row.target_groups_json || "[]"),
    targetOrgIds: JSON.parse(row.target_org_ids_json || "[]"),
    createdBy: String(row.created_by || ""),
    questionScores: JSON.parse(row.question_scores_json || "{}"),
    questionIds: JSON.parse(row.question_ids_json || "[]"),
    questionsSnapshot: JSON.parse(row.questions_snapshot_json || "[]"),
    createdAt: row.created_at
  };
  if (graph) ex.targetOrgLabels = enrichExamTargetLabels(ex, graph);
  return ex;
};

const rowToSubmission = (row) => ({
  id: row.id,
  examId: row.exam_id,
  userId: row.user_id || "",
  studentName: row.student_name,
  studentNo: row.student_no,
  score: Number(row.score),
  passed: Boolean(row.passed),
  correctCount: Number(row.correct_count),
  totalCount: Number(row.total_count),
  tabSwitches: Number(row.tab_switches),
  usedSeconds: Number(row.used_seconds),
  manualGraded: row.manual_graded === undefined ? true : Boolean(row.manual_graded),
  submittedAt: row.submitted_at,
  details: JSON.parse(row.details_json || "[]")
});

const pickQuestionsAndScores = (payload, pool) => {
  const scores = {};
  if (Array.isArray(payload.selectedQuestionIds) && payload.selectedQuestionIds.length) {
    const idSet = new Set(payload.selectedQuestionIds.map(String));
    const chosen = pool.filter((q) => idSet.has(q.id));
    const fallbackScore = chosen.length ? round1(100 / chosen.length) : 0;
    for (const q of chosen) {
      const custom = Number(payload.questionScores?.[q.id] ?? payload.typeScores?.[q.type]);
      scores[q.id] = custom > 0 ? custom : fallbackScore;
    }
    return { chosen, scores };
  }
  const typeCfg = payload.typeConfig && typeof payload.typeConfig === "object" ? payload.typeConfig : null;
  const hasTypeRules = typeCfg && Object.values(typeCfg).some((c) => Number(c?.count || 0) > 0);
  if (hasTypeRules) {
    const chosen = [];
    for (const [typeCode, cfg] of Object.entries(typeCfg)) {
      const need = Math.max(0, Number(cfg?.count || 0));
      if (!need) continue;
      const picked = fisherYatesShuffle(pool.filter((q) => String(q.type) === String(typeCode))).slice(0, need);
      const itemScore = Math.max(0.5, Number(cfg?.score || 2));
      for (const q of picked) {
        chosen.push(q);
        scores[q.id] = itemScore;
      }
    }
    return { chosen, scores };
  }
  const count = Math.min(pool.length, Math.max(1, Number(payload.questionCount || 20)));
  const chosen = fisherYatesShuffle(pool).slice(0, count);
  const per = round1(100 / chosen.length);
  for (const q of chosen) scores[q.id] = per;
  return { chosen, scores };
};

export const createExamStore = (dataDir) => {
  const db = getDb(dataDir);

  const listExams = () => {
    const graph = loadOrgGraph(db);
    return db.prepare("SELECT * FROM exams ORDER BY created_at DESC").all().map((r) => rowToExam(r, graph));
  };

  const getExam = (examId) =>
    rowToExam(db.prepare("SELECT * FROM exams WHERE id = ?").get(sanitizeId(examId)), loadOrgGraph(db));

  const createExam = (payload, questionsPool) => {
    const title = String(payload.title || "").trim();
    if (!title) return { error: "考试名称不能为空" };
    const { chosen, scores } = pickQuestionsAndScores(payload, questionsPool);
    if (!chosen.length) return { error: "未抽中任何有效试题，请检查抽题配置" };

    const sumScore = round1(chosen.reduce((s, q) => s + Number(scores[q.id] || 0), 0));
    const totalScore = sumScore > 0 ? sumScore : 100;
    const defaultPass = Math.round(totalScore * 0.6);
    const id = `ex_${crypto.randomUUID().slice(0, 8)}`;
    const now = shanghaiNowIso();
    const targetGroups = normalizeTargetGroups(payload.targetGroups);
    const targetOrgIds = normalizeTargetOrgIds(payload.targetOrgIds);

    db.prepare(`
      INSERT INTO exams (
        id, title, bank_id, bank_name, duration_minutes, pass_score, total_score, access_code,
        max_tab_switches, disable_copy, multi_partial_score, fill_partial_score,
        start_time, end_time, max_attempts, show_answer_after_submit, target_groups_json,
        target_org_ids_json, created_by, question_scores_json, question_ids_json, questions_snapshot_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, title, String(payload.bankId || ""), String(payload.bankName || ""),
      Math.max(1, toFiniteNum(payload.durationMinutes, 30)),
      Math.max(1, toFiniteNum(payload.passScore, defaultPass)),
      totalScore, String(payload.accessCode || "").trim(),
      Math.max(0, toFiniteNum(payload.maxTabSwitches, 3)), payload.disableCopy ? 1 : 0,
      payload.multiPartialScore ? 1 : 0, payload.fillPartialScore ? 1 : 0,
      String(payload.startTime || "").trim(), String(payload.endTime || "").trim(),
      Math.max(0, toFiniteNum(payload.maxAttempts, 0)),
      payload.showAnswerAfterSubmit === false ? 0 : 1,
      JSON.stringify(targetGroups), JSON.stringify(targetOrgIds), String(payload.createdBy || ""),
      JSON.stringify(scores), JSON.stringify(chosen.map((q) => q.id)),
      JSON.stringify(chosen), now
    );
    return { exam: getExam(id) };
  };

  const updateExam = (examId, payload = {}) => {
    const existing = getExam(examId);
    if (!existing) return { error: "考试不存在", notFound: true };
    const title = String(payload.title ?? existing.title).trim();
    if (!title) return { error: "考试名称不能为空" };
    const targetGroups = payload.targetGroups !== undefined ? normalizeTargetGroups(payload.targetGroups) : (existing.targetGroups || []);
    const targetOrgIds = payload.targetOrgIds !== undefined ? normalizeTargetOrgIds(payload.targetOrgIds) : (existing.targetOrgIds || []);

    db.prepare(`
      UPDATE exams SET
        title = ?, duration_minutes = ?, pass_score = ?, access_code = ?,
        max_tab_switches = ?, disable_copy = ?, multi_partial_score = ?, fill_partial_score = ?,
        start_time = ?, end_time = ?, max_attempts = ?, show_answer_after_submit = ?, target_groups_json = ?, target_org_ids_json = ?
      WHERE id = ?
    `).run(
      title,
      Math.max(1, toFiniteNum(payload.durationMinutes, existing.durationMinutes)),
      Math.max(1, toFiniteNum(payload.passScore, existing.passScore)),
      payload.accessCode !== undefined ? String(payload.accessCode || "").trim() : existing.accessCode,
      Math.max(0, toFiniteNum(payload.maxTabSwitches, existing.maxTabSwitches)),
      (payload.disableCopy !== undefined ? Boolean(payload.disableCopy) : existing.disableCopy) ? 1 : 0,
      (payload.multiPartialScore !== undefined ? Boolean(payload.multiPartialScore) : existing.multiPartialScore) ? 1 : 0,
      (payload.fillPartialScore !== undefined ? Boolean(payload.fillPartialScore) : existing.fillPartialScore) ? 1 : 0,
      payload.startTime !== undefined ? String(payload.startTime || "").trim() : existing.startTime,
      payload.endTime !== undefined ? String(payload.endTime || "").trim() : existing.endTime,
      Math.max(0, toFiniteNum(payload.maxAttempts, existing.maxAttempts)),
      (payload.showAnswerAfterSubmit !== undefined ? Boolean(payload.showAnswerAfterSubmit) : existing.showAnswerAfterSubmit) ? 1 : 0,
      JSON.stringify(targetGroups),
      JSON.stringify(targetOrgIds),
      existing.id
    );
    return { exam: getExam(existing.id) };
  };

  const deleteExam = (examId) => {
    const res = db.prepare("DELETE FROM exams WHERE id = ?").run(sanitizeId(examId));
    return res.changes ? { ok: true } : { error: "考试不存在" };
  };

  const attachOrgToSubmissions = (subs = []) => {
    const uids = [...new Set(subs.map((s) => s.userId).filter(Boolean))];
    const uMap = new Map();
    if (uids.length) {
      const graph = loadOrgGraph(db);
      const ph = uids.map(() => "?").join(",");
      for (const r of db.prepare(`SELECT id, org_id, group_name FROM users WHERE id IN (${ph})`).all(...uids)) {
        const info = buildOrgPathInfo(graph, r.org_id);
        uMap.set(r.id, { orgId: String(r.org_id || ""), orgPath: info?.pathLabel || "", groupName: info ? info.name : String(r.group_name || "") });
      }
    }
    return subs.map((s) => ({ ...s, ...(uMap.get(s.userId) || { orgId: "", orgPath: "", groupName: "" }) }));
  };

  const getSubmissions = (examId) => attachOrgToSubmissions(
    db.prepare("SELECT * FROM exam_submissions WHERE exam_id = ? ORDER BY submitted_at DESC")
      .all(sanitizeId(examId))
      .map(rowToSubmission)
  );

  const getSubmissionById = (submissionId) => {
    const row = db.prepare("SELECT * FROM exam_submissions WHERE id = ?").get(sanitizeId(submissionId));
    return row ? rowToSubmission(row) : null;
  };

  const maskSubmissionIfHidden = (exam, submission) => {
    const policy = exam.reviewPolicy || (exam.showAnswerAfterSubmit === false ? "hide_answer" : "full");
    if (policy === "score_only") return { ...submission, details: [], reviewHidden: true };
    if (policy === "full") return submission;
    return { ...submission, details: submission.details.map((d) => ({ ...d, expected: [], analysis: "", answerImages: [], answerHidden: true })) };
  };

  const getUserSubmissions = (userId) => {
    if (!userId) return [];
    const rows = db.prepare(`
      SELECT s.*, e.title AS exam_title, e.bank_id, e.total_score, e.pass_score, e.show_answer_after_submit, e.review_policy, e.allow_student_export
      FROM exam_submissions s
      JOIN exams e ON e.id = s.exam_id
      WHERE s.user_id = ?
      ORDER BY s.submitted_at DESC
    `).all(String(userId));
    return rows.map((r) => {
      const sub = rowToSubmission(r);
      const policy = ["full", "hide_answer", "score_only"].includes(String(r.review_policy || "")) ? String(r.review_policy) : (r.show_answer_after_submit === 0 ? "hide_answer" : "full");
      const showAns = policy === "full";
      const masked = maskSubmissionIfHidden({ reviewPolicy: policy, showAnswerAfterSubmit: showAns }, sub);
      return {
        ...masked,
        examId: r.exam_id, bankId: showAns ? (r.bank_id || "") : "", examTitle: r.exam_title,
        totalScore: Number(r.total_score || 100), passScore: Number(r.pass_score || 60),
        showAnswerAfterSubmit: showAns, reviewPolicy: policy, reviewHidden: policy === "score_only",
        allowStudentExport: r.allow_student_export === undefined ? true : Boolean(r.allow_student_export)
      };
    });
  };

  const checkExamEligibility = (exam, userId = "", studentName = "", userGroup = "", userOrgId = "") => {
    const nowMs = Date.now();
    if (exam.startTime && Number.isFinite(Date.parse(exam.startTime)) && nowMs < Date.parse(exam.startTime)) {
      return { error: `考试尚未开始（开考时间：${formatShanghaiDateTime(exam.startTime) || exam.startTime}）` };
    }
    if (exam.endTime && Number.isFinite(Date.parse(exam.endTime)) && nowMs > Date.parse(exam.endTime)) {
      return { error: `考试已截止（截止时间：${formatShanghaiDateTime(exam.endTime) || exam.endTime}）` };
    }
    const elig = isUserEligibleForExam(exam, userId, userGroup, userOrgId, db);
    if (elig.error) return elig;
    if (exam.maxAttempts > 0) {
      let used = 0;
      const graceCutoff = formatShanghaiIso(new Date(nowMs - 60_000));
      if (userId) {
        const subCnt = db.prepare("SELECT COUNT(*) AS cnt FROM exam_submissions WHERE exam_id = ? AND user_id = ?").get(exam.id, String(userId)).cnt;
        const expCnt = db.prepare("SELECT COUNT(*) AS cnt FROM exam_sessions WHERE exam_id = ? AND user_id = ? AND (status = 'expired' OR (status = 'active' AND expires_at != '' AND expires_at < ?))").get(exam.id, String(userId), graceCutoff).cnt;
        used = subCnt + expCnt;
      } else if (studentName) {
        const subCnt = db.prepare("SELECT COUNT(*) AS cnt FROM exam_submissions WHERE exam_id = ? AND student_name = ?").get(exam.id, String(studentName)).cnt;
        const expCnt = db.prepare("SELECT COUNT(*) AS cnt FROM exam_sessions WHERE exam_id = ? AND student_name = ? AND (status = 'expired' OR (status = 'active' AND expires_at != '' AND expires_at < ?))").get(exam.id, String(studentName), graceCutoff).cnt;
        used = subCnt + expCnt;
      }
      const limit = exam.maxAttempts + getExtraExamAttempts(db, exam.id, userId);
      if (used >= limit) {
        return { error: `本场考试最多允许参加 ${limit} 次，你已用完次数` };
      }
    }
    return { ok: true };
  };

  const submitExam = (examId, { userId = "", userGroup = "", userOrgId = "", isAdmin = false, studentName, studentNo = "", answers = {}, tabSwitches = 0, usedSeconds = 0, sessionId = "", clientToken = "", requireSession = false }) => {
    const exam = getExam(examId);
    if (!exam) return { error: "考试不存在" };
    const name = String(studentName || "").trim();
    if (!name) return { error: "请填写考生姓名" };

    return withTx(db, () => {
      if (!isAdmin) {
        const elig = checkExamEligibility(exam, userId, name, userGroup, userOrgId);
        if (elig.error) return elig;
      }
      const sessCheck = resolveAndValidateExamSession(db, exam, { userId, isAdmin, sessionId, clientToken, usedSeconds, tabSwitches, requireSession });
      if (sessCheck.error) return sessCheck;
      const { effectiveUsed, effectiveTabs, frozenAnswers } = sessCheck;
      const effectiveAnswers = (frozenAnswers && typeof frozenAnswers === "object") ? frozenAnswers : (answers && typeof answers === "object" ? answers : {});
      const bankAlive = exam.bankId ? Boolean(db.prepare("SELECT 1 FROM banks WHERE id = ?").get(exam.bankId)) : false;

      const questions = exam.questionsSnapshot || [];
      const fallbackPer = questions.length ? exam.totalScore / questions.length : 0;
      let totalEarned = 0;
      let correctCount = 0;
      let hasManual = false;
      const nowIso = shanghaiNowIso();

      const wrongStatStmt = bankAlive ? db.prepare(`
        INSERT INTO question_wrong_stats (bank_id, question_id, wrong_count, attempt_count, updated_at)
        VALUES (?, ?, ?, 1, ?)
        ON CONFLICT(bank_id, question_id) DO UPDATE SET
          wrong_count = wrong_count + excluded.wrong_count, attempt_count = attempt_count + 1, updated_at = excluded.updated_at
      `) : null;
      const details = questions.map((q) => {
        const selected = normalizeSelectedAnswer(effectiveAnswers[q.id]);
        const isSubjective = q.type === "4" || q.type === "6";
        const res = scoreQuestionAnswer(q, selected, { multiPartialScore: exam.multiPartialScore, fillPartialScore: exam.fillPartialScore });
        const maxScore = round1(Number(exam.questionScores?.[q.id]) || fallbackPer);
        const earnedScore = round1(maxScore * res.ratio);
        if (res.correct) correctCount += 1;
        if (isSubjective) hasManual = true;
        totalEarned += earnedScore;
        if (!isSubjective && wrongStatStmt) wrongStatStmt.run(exam.bankId, String(q.id), res.correct ? 0 : 1, nowIso);
        return {
          questionId: q.id, title: q.title, type: q.type,
          options: q.options || [], images: q.images || [],
          answerImages: q.answerImages || [], analysis: q.analysis || "",
          selected, expected: q.answers,
          correct: res.correct, ratio: res.ratio, maxScore, earnedScore,
          needManual: isSubjective, comment: ""
        };
      });

      const finalScore = round1(totalEarned);
      const submission = {
        id: `sub_${crypto.randomUUID().slice(0, 8)}`,
        examId: exam.id,
        userId: String(userId || ""),
        studentName: name,
        studentNo: String(studentNo || "").trim(),
        score: finalScore,
        passed: finalScore >= exam.passScore,
        correctCount,
        totalCount: questions.length,
        tabSwitches: effectiveTabs,
        usedSeconds: effectiveUsed,
        manualGraded: !hasManual,
        submittedAt: nowIso,
        details
      };

      db.prepare(`
        INSERT INTO exam_submissions (
          id, exam_id, user_id, student_name, student_no, score, passed, correct_count,
          total_count, tab_switches, used_seconds, manual_graded, submitted_at, details_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        submission.id, exam.id, submission.userId, submission.studentName, submission.studentNo,
        submission.score, submission.passed ? 1 : 0, submission.correctCount, submission.totalCount,
        submission.tabSwitches, submission.usedSeconds, submission.manualGraded ? 1 : 0,
        submission.submittedAt, JSON.stringify(submission.details)
      );
      return { submission: maskSubmissionIfHidden(exam, submission), resolvedSessionId: sessCheck.sessionId || "" };
    });
  };

  const gradeSubmission = (examId, submissionId, itemScores = {}, itemComments = {}) => {
    const exam = getExam(examId);
    if (!exam) return { error: "考试不存在" };
    const row = db.prepare("SELECT * FROM exam_submissions WHERE id = ? AND exam_id = ?").get(sanitizeId(submissionId), exam.id);
    if (!row) return { error: "交卷记录不存在" };

    const sub = rowToSubmission(row);
    let nextTotal = 0;
    let nextCorrect = 0;
    let stillNeedManual = false;
    const nextDetails = sub.details.map((d) => {
      const hasOverride = Object.prototype.hasOwnProperty.call(itemScores, d.questionId);
      const maxScore = Number(d.maxScore || 0);
      const earned = hasOverride ? Math.min(maxScore, Math.max(0, round1(itemScores[d.questionId]))) : Number(d.earnedScore || 0);
      const correct = maxScore > 0 ? earned >= maxScore : Boolean(d.correct);
      const nextNeedManual = hasOverride ? false : Boolean(d.needManual);
      const comment = Object.prototype.hasOwnProperty.call(itemComments, d.questionId)
        ? String(itemComments[d.questionId] || "").trim().slice(0, 300)
        : String(d.comment || "");
      if (nextNeedManual) stillNeedManual = true;
      if (correct) nextCorrect += 1;
      nextTotal += earned;
      return { ...d, earnedScore: earned, correct, needManual: nextNeedManual, comment };
    });

    const finalScore = round1(nextTotal);
    const passed = finalScore >= exam.passScore;
    db.prepare(`
      UPDATE exam_submissions SET score = ?, passed = ?, correct_count = ?, manual_graded = ?, details_json = ?
      WHERE id = ? AND exam_id = ?
    `).run(finalScore, passed ? 1 : 0, nextCorrect, stillNeedManual ? 0 : 1, JSON.stringify(nextDetails), sub.id, exam.id);

    return { submission: rowToSubmission(db.prepare("SELECT * FROM exam_submissions WHERE id = ?").get(sub.id)) };
  };

  const deleteSubmission = (examId, submissionId) => {
    const res = db.prepare("DELETE FROM exam_submissions WHERE id = ? AND exam_id = ?").run(sanitizeId(submissionId), sanitizeId(examId));
    return res.changes ? { ok: true } : { error: "交卷记录不存在" };
  };

  const clearSubmissions = (examId) => {
    const exam = getExam(examId);
    if (!exam) return { error: "考试不存在" };
    return withTx(db, () => {
      const res = db.prepare("DELETE FROM exam_submissions WHERE exam_id = ?").run(exam.id);
      db.prepare("DELETE FROM exam_sessions WHERE exam_id = ?").run(exam.id);
      return { ok: true, removed: Number(res.changes || 0) };
    });
  };

  const duplicateExam = (examId) => {
    const row = db.prepare("SELECT * FROM exams WHERE id = ?").get(sanitizeId(examId));
    if (!row) return { error: "考试不存在" };
    const nextId = `ex_${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(`
      INSERT INTO exams (
        id, title, bank_id, bank_name, duration_minutes, pass_score, total_score, access_code,
        max_tab_switches, disable_copy, multi_partial_score, fill_partial_score,
        start_time, end_time, max_attempts, show_answer_after_submit, target_groups_json, target_org_ids_json, created_by,
        question_scores_json, question_ids_json, questions_snapshot_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      nextId, `${row.title}（副本）`, row.bank_id, row.bank_name, row.duration_minutes,
      row.pass_score, row.total_score, row.access_code, row.max_tab_switches, row.disable_copy,
      row.multi_partial_score, row.fill_partial_score, row.start_time, row.end_time,
      row.max_attempts, row.show_answer_after_submit, row.target_groups_json || "[]",
      row.target_org_ids_json || "[]", row.created_by || "",
      row.question_scores_json, row.question_ids_json, row.questions_snapshot_json, shanghaiNowIso()
    );
    return { exam: getExam(nextId) };
  };

  const countSubmissionsMap = () => {
    const out = {};
    for (const r of db.prepare("SELECT exam_id, COUNT(*) AS cnt FROM exam_submissions GROUP BY exam_id").all()) {
      out[r.exam_id] = Number(r.cnt || 0);
    }
    return out;
  };

  return {
    listExams, getExam, createExam, updateExam, duplicateExam, deleteExam,
    countSubmissionsMap, sanitizeQuestionsForExam, getSubmissions, getSubmissionById,
    getUserSubmissions, checkExamEligibility, submitExam, gradeSubmission,
    deleteSubmission, clearSubmissions,
    startSession: (examId, opts) => {
      const ex = getExam(examId);
      return ex ? startExamSession(db, ex, opts) : { error: "考试不存在" };
    },
    saveDraft: (examId, sessionId, opts) => saveExamDraft(db, examId, sessionId, opts),
    batchGradeQuestion: (examId, questionId, grades) => {
      const ex = getExam(examId);
      return ex ? batchGradeByQuestion(db, ex, questionId, grades, rowToSubmission) : { error: "考试不存在" };
    },
    getAnalytics: (examId) => {
      const ex = getExam(examId);
      return ex ? buildExamAnalytics(ex, getSubmissions(examId)) : { error: "考试不存在" };
    },
    exportSubmissionsXlsx: (examId) => {
      const ex = getExam(examId);
      return ex ? { exam: ex, buffer: exportExamSubmissionsXlsx(ex, getSubmissions(examId)) } : { error: "考试不存在" };
    },
    syncWrongToUser: (userStore, userId, submissionId) => {
      const sub = getSubmissionById(submissionId);
      if (!sub || !sub.userId || sub.userId !== String(userId)) return { error: "交卷记录不存在" };
      const ex = getExam(sub.examId);
      if (!ex) return { error: "考试不存在" };
      return syncSubmissionWrongToUser(db, userStore, userId, sub, ex);
    }
  };
};
