import crypto from "node:crypto";
import XLSX from "xlsx";
import { gradeInteractiveLab, parseLabSpec, resolveDfdChallenge } from "../../public/js/labs/lab-grader.js";
import { withTx } from "../core/db.mjs";
import { sanitizeId } from "../core/fs-utils.mjs";
import { formatShanghaiDateTime, formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";

const normText = (v) => String(v || "").trim().toLowerCase();
const round1 = (n) => Math.round((Number.isFinite(Number(n)) ? Number(n) : 0) * 10) / 10;

export const scoreQuestionAnswer = (q, userSelected, rules = {}) => {
  if (String(q.type) === "9") {
    const spec = parseLabSpec(q);
    if (!spec) return { correct: false, ratio: 0 };
    try {
      const g = gradeInteractiveLab(spec, userSelected);
      return { correct: Boolean(g.correct), ratio: Number(g.ratio || 0) };
    } catch {
      return { correct: false, ratio: 0 };
    }
  }
  const expected = (q.answers || []).map(normText).filter(Boolean);
  const actual = (Array.isArray(userSelected) ? userSelected : [userSelected]).map(normText).filter(Boolean);
  if (!expected.length || !actual.length) return { correct: false, ratio: 0 };
  if (q.type === "2" || q.type === "7") {
    const matched = expected.filter((ans, idx) => ans === actual[idx]).length;
    if (matched === expected.length && actual.length === expected.length) return { correct: true, ratio: 1 };
    if ((q.type === "7" || rules.fillPartialScore) && matched > 0) return { correct: false, ratio: matched / expected.length };
    return { correct: false, ratio: 0 };
  }
  const expSet = new Set(expected);
  const uniq = [...new Set(actual)];
  if ((q.type === "1" || q.type === "5") && rules.multiPartialScore) {
    if (uniq.some((a) => !expSet.has(a))) return { correct: false, ratio: 0 };
    if (uniq.length === expSet.size) return { correct: true, ratio: 1 };
    return { correct: false, ratio: uniq.length / expSet.size };
  }
  if (q.type === "8") {
    const matched = uniq.filter((item) => expSet.has(item)).length;
    if (matched === expSet.size && uniq.length === expSet.size) return { correct: true, ratio: 1 };
    return { correct: false, ratio: matched > 0 ? matched / expSet.size : 0 };
  }
  const allMatch = uniq.length === expSet.size && uniq.every((item) => expSet.has(item));
  return { correct: allMatch, ratio: allMatch ? 1 : 0 };
};

const buildStudentKey = (userId, studentName) =>
  (userId ? `u:${String(userId)}` : `n:${String(studentName || "").trim().toLowerCase()}`);

/** 开启或恢复服务端考试会话（BEGIN IMMEDIATE 原子防并发重开与篡改计时） */
export const startExamSession = (db, exam, { userId = "", studentName = "", studentNo = "" } = {}) => {
  const name = String(studentName || "").trim();
  const sKey = buildStudentKey(userId, name);
  if (!sKey || sKey === "n:") return { error: "请先填写考生姓名" };
  const nowDate = new Date();
  const now = formatShanghaiIso(nowDate);

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare(`
      SELECT * FROM exam_sessions WHERE exam_id = ? AND student_key = ? AND status = 'active'
      ORDER BY started_at DESC LIMIT 1
    `).get(exam.id, sKey);

    if (existing) {
      const expMs = Date.parse(existing.expires_at);
      if (Number.isFinite(expMs) && nowDate.getTime() > expMs + 60_000) {
        db.prepare("UPDATE exam_sessions SET status = 'expired', updated_at = ? WHERE id = ?").run(now, existing.id);
      } else {
        db.exec("COMMIT");
        const remainSeconds = Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - nowDate.getTime()) / 1000)) : exam.durationMinutes * 60;
        return {
          resumed: true,
          session: {
            id: existing.id,
            examId: existing.exam_id,
            studentName: existing.student_name,
            studentNo: existing.student_no,
            startedAt: existing.started_at,
            expiresAt: existing.expires_at,
            remainSeconds,
            tabSwitches: Number(existing.tab_switches || 0),
            draftAnswers: JSON.parse(existing.draft_answers_json || "{}")
          }
        };
      }
    }

    const id = `es_${crypto.randomUUID().slice(0, 10)}`;
    const expDate = new Date(nowDate.getTime() + exam.durationMinutes * 60 * 1000);
    const expiresAt = formatShanghaiIso(expDate);
    db.prepare(`
      INSERT INTO exam_sessions (id, exam_id, user_id, student_key, student_name, student_no, started_at, expires_at, draft_answers_json, tab_switches, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', 0, 'active', ?)
    `).run(id, exam.id, String(userId || ""), sKey, name, String(studentNo || "").trim(), now, expiresAt, now);
    db.exec("COMMIT");

    return {
      resumed: false,
      session: {
        id, examId: exam.id, studentName: name, studentNo: String(studentNo || "").trim(),
        startedAt: now, expiresAt, remainSeconds: exam.durationMinutes * 60, tabSwitches: 0, draftAnswers: {}
      }
    };
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
};

/** 校验并结算考场会话：强制 HTTP 交卷非管理员必须持有效会话、严控超时冻结与租约原子性 */
export const resolveAndValidateExamSession = (db, exam, { userId = "", isAdmin = false, sessionId = "", clientToken = "", usedSeconds = 0, tabSwitches = 0, requireSession = false } = {}) => {
  const toNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  let effectiveUsed = Math.max(0, toNum(usedSeconds));
  let effectiveTabs = Math.max(0, toNum(tabSwitches));
  const cleanSid = sanitizeId(sessionId);
  const cleanToken = String(clientToken || "").trim();
  let sess = null;
  if (cleanSid) {
    sess = db.prepare("SELECT * FROM exam_sessions WHERE id = ? AND exam_id = ?").get(cleanSid, exam.id);
    if (!sess) return { error: "考试会话不存在或已失效" };
  } else if (!isAdmin && userId) {
    sess = db.prepare("SELECT * FROM exam_sessions WHERE exam_id = ? AND user_id = ? AND status = 'active' ORDER BY started_at DESC LIMIT 1").get(exam.id, String(userId)) || null;
  }
  if (!sess && requireSession && !isAdmin) {
    return { error: "未检测到有效考试会话，请从考场入口正式开考后再交卷" };
  }
  if (sess) {
    if (!isAdmin && (!userId || sess.user_id !== String(userId))) return { error: "考试会话与当前账号不匹配" };
    if (sess.status === "submitted") return { error: "该考试会话已提交，请勿重复交卷" };
    if (sess.status !== "active") return { error: "该考试会话已过期或结束，无法交卷" };
    const nowMs = Date.now();
    const expMs = Date.parse(sess.expires_at);
    if (!isAdmin && Number.isFinite(expMs) && nowMs > expMs + 60_000) {
      db.prepare("UPDATE exam_sessions SET status = 'expired', updated_at = ? WHERE id = ?").run(shanghaiNowIso(), sess.id);
      return { error: "考试作答时间已超时，无法提交新答卷" };
    }
    const startMs = Date.parse(sess.started_at);
    if (Number.isFinite(startMs)) {
      effectiveUsed = Math.max(1, Math.min(exam.durationMinutes * 60 + 60, Math.round((nowMs - startMs) / 1000)));
    }
    effectiveTabs = Math.max(effectiveTabs, Number(sess.tab_switches || 0));
    const inGracePeriod = Boolean(!isAdmin && Number.isFinite(expMs) && nowMs > expMs + 3000);
    const tabExceeded = Boolean(!isAdmin && Number(exam.maxTabSwitches || 0) > 0 && effectiveTabs > Number(exam.maxTabSwitches));
    let frozenAnswers = null;
    if (tabExceeded || inGracePeriod) {
      try {
        const parsed = JSON.parse(sess.draft_answers_json || "{}");
        frozenAnswers = parsed && typeof parsed === "object" ? parsed : {};
      } catch { frozenAnswers = {}; }
    }
    const devMode = String(db.prepare("SELECT device_mode FROM exams WHERE id = ?").get(exam.id)?.device_mode || "single_kick");
    const enforceLease = !isAdmin && devMode !== "multi" && Boolean(sess.client_token);
    const upd = enforceLease
      ? db.prepare("UPDATE exam_sessions SET status = 'submitted', tab_switches = ?, updated_at = ? WHERE id = ? AND status = 'active' AND client_token = ?")
          .run(effectiveTabs, shanghaiNowIso(), sess.id, cleanToken)
      : db.prepare("UPDATE exam_sessions SET status = 'submitted', tab_switches = ?, updated_at = ? WHERE id = ? AND status = 'active'")
          .run(effectiveTabs, shanghaiNowIso(), sess.id);
    if (!upd.changes) {
      return { error: enforceLease ? "当前考场会话已被其他设备接管或已结束，无法交卷" : "该考试会话已提交或已结束，请勿重复交卷", kickedOut: enforceLease };
    }
    return { effectiveUsed, effectiveTabs, sessionId: sess.id, frozenAnswers };
  }
  return { effectiveUsed, effectiveTabs, sessionId: sess?.id || cleanSid, frozenAnswers: null };
};

/** 定时云端保存考场作答草稿与切屏计数（heartbeat=true 时仅校验状态不覆盖草稿；宽限期冻结答案） */
export const saveExamDraft = (db, examId, sessionId, { userId = "", isAdmin = false, clientToken = "", answers = {}, tabSwitches = 0, heartbeat = false } = {}) => {
  const row = db.prepare("SELECT * FROM exam_sessions WHERE id = ? AND exam_id = ?").get(sanitizeId(sessionId), sanitizeId(examId));
  if (!row) return { error: "考试会话不存在", notFound: true };
  if (!isAdmin && (!userId || row.user_id !== String(userId))) return { error: "无权写入他人考试会话" };
  if (row.status !== "active") return { error: "该场考试会话已结束" };
  const nowMs = Date.now();
  const expMs = Date.parse(row.expires_at);
  if (Number.isFinite(expMs) && nowMs > expMs + 60_000) return { error: "考试会话已超时结束" };
  const examRow = db.prepare("SELECT max_tab_switches, device_mode FROM exams WHERE id = ?").get(row.exam_id);
  const maxTabs = Number(examRow?.max_tab_switches || 0);
  const devMode = String(examRow?.device_mode || "single_kick");
  const nextTabs = Math.max(Number(row.tab_switches || 0), Math.max(0, Math.trunc(Number(tabSwitches) || 0)));
  const tabLimitExceeded = Boolean(!isAdmin && maxTabs > 0 && nextTabs > maxTabs);
  const inGracePeriod = Boolean(!isAdmin && Number.isFinite(expMs) && nowMs > expMs);
  const enforceLease = !isAdmin && devMode !== "multi" && Boolean(row.client_token);
  const cleanToken = String(clientToken || "").trim();
  const leaseSql = enforceLease ? " AND status = 'active' AND client_token = ?" : " AND status = 'active'";
  const leaseParams = enforceLease ? [row.id, cleanToken] : [row.id];
  if (heartbeat) {
    if (nextTabs > Number(row.tab_switches || 0)) {
      const upd = db.prepare(`UPDATE exam_sessions SET tab_switches = ?, updated_at = ? WHERE id = ?${leaseSql}`)
        .run(nextTabs, shanghaiNowIso(), ...leaseParams);
      if (!upd.changes) return { error: "当前考场会话已被其他终端接管或已结束", kickedOut: enforceLease };
    }
  } else {
    const safeAnswers = answers && typeof answers === "object" ? answers : {};
    if (tabLimitExceeded || inGracePeriod) {
      const upd = db.prepare(`UPDATE exam_sessions SET tab_switches = ?, updated_at = ? WHERE id = ?${leaseSql}`)
        .run(nextTabs, shanghaiNowIso(), ...leaseParams);
      if (!upd.changes) return { error: "当前考场会话已被其他终端接管或已结束", kickedOut: enforceLease };
    } else {
      const upd = db.prepare(`UPDATE exam_sessions SET draft_answers_json = ?, tab_switches = ?, updated_at = ? WHERE id = ?${leaseSql}`)
        .run(JSON.stringify(safeAnswers), nextTabs, shanghaiNowIso(), ...leaseParams);
      if (!upd.changes) return { error: "当前考场会话已被其他终端接管或已结束", kickedOut: enforceLease };
    }
  }
  const remainSeconds = Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - nowMs) / 1000)) : 0;
  return { ok: true, tabSwitches: nextTabs, remainSeconds, tabLimitExceeded, graceFrozen: inGracePeriod };
};

/** 按题目流水线批量阅卷（一次给多份试卷的同一主观题赋分与写评语） */
export const batchGradeByQuestion = (db, exam, questionId, grades = [], rowToSubmission) => {
  const qid = String(questionId || "").trim();
  if (!qid || !Array.isArray(grades) || !grades.length) return { error: "请提供有效的题号与评分明细" };
  let updatedCount = 0;
  withTx(db, () => {
    for (const g of grades) {
      const subId = sanitizeId(g?.submissionId);
      if (!subId) continue;
      const row = db.prepare("SELECT * FROM exam_submissions WHERE id = ? AND exam_id = ?").get(subId, exam.id);
      if (!row) continue;
      const sub = rowToSubmission(row);
      let touched = false;
      let nextTotal = 0;
      let nextCorrect = 0;
      let stillNeedManual = false;
      const nextDetails = sub.details.map((d) => {
        const maxScore = Number(d.maxScore || 0);
        if (String(d.questionId) === qid) {
          touched = true;
          const earned = Math.min(maxScore, Math.max(0, round1(g.score)));
          const correct = maxScore > 0 ? earned >= maxScore : Boolean(d.correct);
          if (correct) nextCorrect += 1;
          nextTotal += earned;
          const comment = g.comment !== undefined ? String(g.comment || "").trim().slice(0, 300) : String(d.comment || "");
          return { ...d, earnedScore: earned, correct, needManual: false, comment };
        }
        if (d.needManual) stillNeedManual = true;
        if (d.correct) nextCorrect += 1;
        nextTotal += Number(d.earnedScore || 0);
        return d;
      });
      if (!touched) continue;
      const finalScore = round1(nextTotal);
      const passed = finalScore >= exam.passScore;
      db.prepare(`
        UPDATE exam_submissions SET score = ?, passed = ?, correct_count = ?, manual_graded = ?, details_json = ?
        WHERE id = ? AND exam_id = ?
      `).run(finalScore, passed ? 1 : 0, nextCorrect, stillNeedManual ? 0 : 1, JSON.stringify(nextDetails), sub.id, exam.id);
      updatedCount += 1;
    }
  });
  return { ok: true, updatedCount };
};

/** 聚合单场考试的成绩概览、分数段分布与逐题得分率排行 */
export const buildExamAnalytics = (exam, submissions = []) => {
  const totalSubs = submissions.length;
  const totalScore = Number(exam.totalScore || 100);
  const scores = submissions.map((s) => Number(s.score || 0));
  const avgScore = totalSubs ? round1(scores.reduce((a, b) => a + b, 0) / totalSubs) : 0;
  const maxScore = totalSubs ? Math.max(...scores) : 0;
  const minScore = totalSubs ? Math.min(...scores) : 0;
  const passCount = submissions.filter((s) => s.passed).length;
  const pendingManualCount = submissions.filter((s) => !s.manualGraded).length;
  const avgUsedSeconds = totalSubs ? Math.round(submissions.reduce((a, s) => a + Number(s.usedSeconds || 0), 0) / totalSubs) : 0;

  const buckets = [
    { label: "<60%", min: 0, max: 0.6, count: 0 },
    { label: "60-69%", min: 0.6, max: 0.7, count: 0 },
    { label: "70-79%", min: 0.7, max: 0.8, count: 0 },
    { label: "80-89%", min: 0.8, max: 0.9, count: 0 },
    { label: "90-100%", min: 0.9, max: 1.01, count: 0 }
  ];
  for (const sc of scores) {
    const r = totalScore > 0 ? sc / totalScore : 0;
    const b = buckets.find((x) => r >= x.min && r < x.max) || buckets[buckets.length - 1];
    b.count += 1;
  }

  const qMap = new Map();
  (exam.questionsSnapshot || []).forEach((q, idx) => {
    qMap.set(q.id, {
      index: idx + 1, questionId: q.id, title: q.title, type: q.type,
      maxScore: Number(exam.questionScores?.[q.id] || 0),
      attempts: 0, correctCount: 0, earnedSum: 0, maxSum: 0
    });
  });
  for (const sub of submissions) {
    for (const d of sub.details || []) {
      const cur = qMap.get(d.questionId) || {
        index: qMap.size + 1, questionId: d.questionId, title: d.title, type: d.type,
        maxScore: Number(d.maxScore || 0), attempts: 0, correctCount: 0, earnedSum: 0, maxSum: 0
      };
      cur.attempts += 1;
      if (d.correct) cur.correctCount += 1;
      cur.earnedSum += Number(d.earnedScore || 0);
      cur.maxSum += Number(d.maxScore || cur.maxScore || 0);
      qMap.set(d.questionId, cur);
    }
  }
  const questionStats = [...qMap.values()].map((q) => ({
    ...q,
    accuracy: q.attempts ? Math.round((q.correctCount / q.attempts) * 100) : 0,
    scoreRate: q.maxSum > 0 ? Math.round((q.earnedSum / q.maxSum) * 100) : 0,
    avgEarned: q.attempts ? round1(q.earnedSum / q.attempts) : 0
  })).sort((a, b) => a.scoreRate - b.scoreRate);

  const orgMap = new Map();
  for (const s of submissions) {
    const key = s.orgId || s.groupName || "__UNASSIGNED__";
    const label = s.orgPath || s.groupName || "未分班 / 游客";
    const cur = orgMap.get(key) || { orgId: s.orgId || "", orgLabel: label, scores: [], passCount: 0 };
    cur.scores.push(Number(s.score || 0));
    if (s.passed) cur.passCount += 1;
    orgMap.set(key, cur);
  }
  const orgBreakdown = [...orgMap.values()].map((o) => ({
    orgId: o.orgId,
    orgLabel: o.orgLabel,
    total: o.scores.length,
    passCount: o.passCount,
    passRate: o.scores.length ? Math.round((o.passCount / o.scores.length) * 100) : 0,
    avgScore: o.scores.length ? round1(o.scores.reduce((a, b) => a + b, 0) / o.scores.length) : 0,
    maxScore: o.scores.length ? Math.max(...o.scores) : 0,
    minScore: o.scores.length ? Math.min(...o.scores) : 0
  })).sort((a, b) => b.avgScore - a.avgScore);

  return {
    summary: {
      totalSubs, passCount, passRate: totalSubs ? Math.round((passCount / totalSubs) * 100) : 0,
      avgScore, maxScore, minScore, totalScore, pendingManualCount, avgUsedSeconds
    },
    buckets: buckets.map(({ label, count }) => ({ label, count })),
    questionStats,
    orgBreakdown
  };
};

/** 导出单场考试成绩汇总 + 每题得分明细矩阵 Excel */
export const exportExamSubmissionsXlsx = (exam, submissions = []) => {
  const wb = XLSX.utils.book_new();
  const summaryRows = submissions.map((s, i) => ({
    序号: i + 1,
    姓名: s.studentName,
    学号: s.studentNo || "",
    所属组织班级: s.orgPath || s.groupName || "",
    得分: s.score,
    满分: exam.totalScore || 100,
    是否及格: s.passed ? "及格" : "未及格",
    阅卷状态: s.manualGraded ? "已完成" : "待阅主观题",
    答对题数: `${s.correctCount}/${s.totalCount}`,
    用时秒数: s.usedSeconds,
    切屏次数: s.tabSwitches,
    交卷时间: formatShanghaiDateTime(s.submittedAt)
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows.length ? summaryRows : [{ 提示: "暂无交卷记录" }]), "成绩汇总");

  const qs = exam.questionsSnapshot || [];
  const matrixRows = submissions.map((s) => {
    const row = { 姓名: s.studentName, 学号: s.studentNo || "", 所属组织班级: s.orgPath || s.groupName || "", 总分: s.score };
    const dMap = new Map((s.details || []).map((d) => [d.questionId, d]));
    qs.forEach((q, idx) => {
      const d = dMap.get(q.id);
      row[`Q${idx + 1}(${Number(d?.maxScore || exam.questionScores?.[q.id] || 0)}分)`] = d ? d.earnedScore : 0;
    });
    return row;
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(matrixRows.length ? matrixRows : [{ 提示: "暂无明细" }]), "逐题得分矩阵");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
};

/** 将考后错题一键同步回流至学员个人错题本（校验原题库与原题存在，防止写入孤儿记录） */
export const syncSubmissionWrongToUser = (db, userStore, userId, submission, exam) => {
  if (!userId || !exam?.bankId) return { error: "无法定位所属题库" };
  const bankRow = db.prepare("SELECT id FROM banks WHERE id = ?").get(exam.bankId);
  if (!bankRow) return { error: "该考试所属题库已被删除，无法同步至错题本" };
  const rawWrongQids = (submission.details || []).filter((d) => !d.correct && d.questionId).map((d) => String(d.questionId));
  if (!rawWrongQids.length) return { ok: true, added: 0, totalWrong: 0 };
  const validSet = new Set(db.prepare("SELECT id FROM questions WHERE bank_id = ?").all(exam.bankId).map((r) => String(r.id)));
  const wrongQids = rawWrongQids.filter((id) => validSet.has(id));
  if (!wrongQids.length) return { error: "本次错题对应的原题均已从题库移除，无需同步" };
  const prog = userStore.loadProgress(userId);
  const cur = prog.banks?.[exam.bankId] || { records: {}, wrongIds: [], wrongStreaks: {}, favoriteIds: [], masteredIds: [], notes: {}, lastIndex: 0 };
  const wrongSet = new Set(Array.isArray(cur.wrongIds) ? cur.wrongIds : []);
  const before = wrongSet.size;
  for (const qid of wrongQids) wrongSet.add(qid);
  const nextData = { ...cur, wrongIds: [...wrongSet] };
  userStore.saveBankProgress(userId, exam.bankId, nextData, null);
  return { ok: true, added: wrongSet.size - before, totalWrong: wrongSet.size, bankId: exam.bankId };
};

const shuffleDistinct = (arr) => {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  if (copy.length >= 2 && copy.every((v, idx) => v === arr[idx])) [copy[0], copy[1]] = [copy[1], copy[0]];
  return copy;
};

const sanitizeLabOptionsForExam = (options = []) => {
  if (!Array.isArray(options) || !options.length) return options;
  try {
    const spec = typeof options[0] === "string" ? JSON.parse(options[0]) : structuredClone(options[0]);
    if (!spec || typeof spec !== "object") return options;
    const clean = { ...spec, examSafe: true };
    delete clean.solution;
    delete clean.expected;
    delete clean.answers;
    delete clean.answer;
    delete clean.faults;
    if (clean.kind === "dfd" && clean.challengeId && !clean.challenge) {
      const resolved = resolveDfdChallenge(clean);
      if (resolved) {
        const { faults: rFaults, ...restResolved } = resolved;
        clean.challenge = {
          ...restResolved,
          ...(rFaults && typeof rFaults === "object" ? { faultCount: Object.keys(rFaults).length } : {})
        };
      }
      delete clean.challengeId;
    }
    if (clean.challenge && typeof clean.challenge === "object") {
      const { faults, ...restCh } = clean.challenge;
      clean.challenge = {
        ...restCh,
        ...(faults && typeof faults === "object" ? { faultCount: Object.keys(faults).length } : {})
      };
    }
    if (clean.caseDef && typeof clean.caseDef === "object") {
      const { solution, expected, answers, answer, ...restCase } = clean.caseDef;
      clean.caseDef = restCase;
    }
    return [JSON.stringify(clean), ...options.slice(1)];
  } catch {
    return options;
  }
};

/** 开考下发题目严格脱敏：移除标准答案、解析、答案配图及实验题判分答案，防止漏题 */
export const sanitizeQuestionsForExam = (questions = []) => questions.map(({ answers, analysis, answerImages, ...q }) => {
  if (String(q.type) === "7") return { ...q, orderItems: shuffleDistinct((answers || []).map(String).filter(Boolean)) };
  if (String(q.type) === "8") {
    const pairs = (answers || []).map((line) => {
      const s = String(line || "");
      const idx = s.includes("=>") ? s.indexOf("=>") : (s.includes("->") ? s.indexOf("->") : -1);
      return idx < 0 ? null : { left: s.slice(0, idx).trim(), right: s.slice(idx + 2).trim() };
    }).filter((p) => p?.left && p?.right);
    return { ...q, matchLefts: pairs.map((p) => p.left), matchRights: shuffleDistinct(pairs.map((p) => p.right)) };
  }
  if (String(q.type) === "9") return { ...q, options: sanitizeLabOptionsForExam(q.options) };
  return q;
});

const fmtExamCode = (id = "") => {
  const clean = String(id || "").trim().replace(/^(?:seed_exam_|seed_|exam_|ex_)/i, "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase();
  return clean ? `EX-${clean}` : "";
};

const calcColWch = (val) => [...String(val ?? "")].reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 2 : 1), 0);

/** 导出个人历史考试成绩单 Excel（自动计算列宽、数值/文本分离防日期误解析） */
export const exportUserSubmissionsXlsx = (submissions = [], { filter = "all", examTitle = "" } = {}) => {
  const list = (submissions || []).filter((s) => {
    if (s.allowStudentExport === false) return false;
    if (examTitle && s.examTitle !== examTitle) return false;
    if (filter === "passed") return Boolean(s.passed);
    if (filter === "failed") return !s.passed;
    if (filter === "pending") return !s.manualGraded;
    return true;
  });
  if (!list.length) return { error: "当前筛选下暂无允许导出的成绩记录" };
  const header = ["考试编号", "考试名称", "得分", "满分", "答对题数", "总题数", "正确率", "结果", "阅卷状态", "用时", "切屏次数", "交卷时间"];
  const rows = list.map((s) => {
    const totalQ = Number(s.totalCount || 0);
    const correctQ = Number(s.correctCount || 0);
    const acc = totalQ ? `${Math.round((correctQ / totalQ) * 100)}%` : "—";
    const sec = Math.max(0, Math.round(Number(s.usedSeconds || 0)));
    const used = sec < 60 ? `${sec} 秒` : `${Math.round(sec / 60)} 分钟`;
    const dt = (formatShanghaiDateTime(s.submittedAt) || String(s.submittedAt || "")).slice(0, 16);
    return [
      fmtExamCode(s.examId), String(s.examTitle || ""), Number(s.score || 0), Number(s.totalScore || 100),
      correctQ, totalQ, acc, s.passed ? "及格" : "不及格", s.manualGraded ? "已阅卷" : "待阅卷",
      used, Number(s.tabSwitches || 0), dt
    ];
  });
  const aoa = [header, ...rows];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = header.map((_, ci) => ({
    wch: Math.min(54, Math.max(10, Math.max(...aoa.map((r) => calcColWch(r[ci]))) + 4))
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "考试成绩单");
  return { buffer: XLSX.write(wb, { type: "buffer", bookType: "xlsx" }), count: rows.length };
};
