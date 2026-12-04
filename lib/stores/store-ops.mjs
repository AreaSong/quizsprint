import crypto from "node:crypto";
import { hasCompleteAnswers, normalizeTitle } from "./question-record.mjs";
import { withTx } from "../core/db.mjs";
import { sanitizeId } from "../core/fs-utils.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";

const rowToQuestion = (row) => ({
  id: row.id,
  no: row.no,
  title: row.title,
  type: row.type,
  options: JSON.parse(row.options_json || "[]"),
  answers: JSON.parse(row.answers_json || "[]"),
  analysis: row.analysis || "",
  chapter: row.chapter || "",
  difficulty: row.difficulty || "中等",
  images: JSON.parse(row.images_json || "[]"),
  answerImages: JSON.parse(row.answer_images_json || "[]"),
  updatedAt: row.updated_at
});

/** 利用 SQLite 索引下推题库分页、筛选与质量巡检查询 */
export const queryBankQuestionsPage = (db, bankId, filters = {}) => {
  const safeBank = sanitizeId(bankId);
  const clauses = ["bank_id = ?"];
  const params = [safeBank];
  const type = String(filters.type ?? "").trim();
  const chapter = String(filters.chapter ?? "").trim();
  const difficulty = String(filters.difficulty ?? "").trim();
  const quality = String(filters.quality ?? "").trim();
  const q = String(filters.q ?? "").trim().toLowerCase();

  if (type !== "") { clauses.push("type = ?"); params.push(type); }
  if (chapter !== "") { clauses.push("chapter = ?"); params.push(chapter); }
  if (difficulty !== "") { clauses.push("difficulty = ?"); params.push(difficulty); }
  if (quality === "no_analysis") clauses.push("TRIM(analysis) = ''");
  else if (quality === "no_chapter") clauses.push("TRIM(chapter) = ''");
  else if (quality === "has_image") clauses.push("(images_json != '[]' OR answer_images_json != '[]' OR title LIKE '%/uploads/%' OR analysis LIKE '%/uploads/%')");
  if (q) {
    clauses.push("LOWER(title || ' ' || options_json || ' ' || answers_json || ' ' || analysis || ' ' || chapter) LIKE ?");
    params.push(`%${q}%`);
  }
  const whereSql = clauses.join(" AND ");
  const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM questions WHERE ${whereSql}`).get(...params).cnt);
  const page = Number(filters.page || 0);
  const pageSize = Math.min(200, Math.max(1, Number(filters.pageSize || 50)));
  let sql = `SELECT * FROM questions WHERE ${whereSql} ORDER BY rowid ASC`;
  const runParams = [...params];
  if (page > 0) {
    sql += " LIMIT ? OFFSET ?";
    runParams.push(pageSize, (page - 1) * pageSize);
  }
  const questions = db.prepare(sql).all(...runParams).map(rowToQuestion);
  return { total, questions };
};

export const getSingleQuestion = (db, bankId, questionId) => {
  const row = db.prepare("SELECT * FROM questions WHERE id = ? AND bank_id = ?").get(String(questionId || ""), sanitizeId(bankId));
  return row ? rowToQuestion(row) : null;
};

/** 导题前 Dry-Run 查重预览：标记每题为 new / duplicate_skip / duplicate_update / invalid */
export const previewImportQuestions = (db, bankId, items = [], skipIfExists = false) => {
  const safeBank = sanitizeId(bankId);
  const existingRows = db.prepare("SELECT id, norm_title, title, type, answers_json FROM questions WHERE bank_id = ?").all(safeBank);
  const existMap = new Map();
  for (const r of existingRows) {
    existMap.set(r.norm_title, { id: r.id, title: r.title, type: r.type, answers: JSON.parse(r.answers_json || "[]") });
  }
  const seenInBatch = new Set();
  const report = [];
  const summary = { create: 0, update: 0, skip: 0, invalid: 0 };

  (Array.isArray(items) ? items : []).forEach((item, idx) => {
    const title = String(item?.title || item?.question || "").trim();
    const answers = Array.isArray(item?.answers) ? item.answers.filter(Boolean) : (item?.answer ? [item.answer] : []);
    if (!title || !answers.length) {
      summary.invalid += 1;
      report.push({ index: idx, status: "invalid", reason: !title ? "缺少题干" : "缺少答案", title: title || `第 ${idx + 1} 题` });
      return;
    }
    const norm = normalizeTitle(title);
    const existed = existMap.get(norm);
    if (existed) {
      if (skipIfExists && hasCompleteAnswers(existed)) {
        summary.skip += 1;
        report.push({ index: idx, status: "skip", reason: "目标题库已存在相同题干（跳过）", title, existingId: existed.id });
      } else {
        summary.update += 1;
        report.push({ index: idx, status: "update", reason: "目标题库已存在（将覆盖更新）", title, existingId: existed.id });
      }
      return;
    }
    if (seenInBatch.has(norm)) {
      summary.skip += 1;
      report.push({ index: idx, status: "skip", reason: "本次导入批次内题干重复", title });
      return;
    }
    seenInBatch.add(norm);
    summary.create += 1;
    report.push({ index: idx, status: "create", reason: "新增题目", title });
  });
  return { summary, items: report };
};

/** 清理被删除/移出/去重试题在 user_progress 中的孤儿引用，重算冗余统计计数列 */
export const pruneProgressForRemovedQuestions = (db, bankId, removedQids = []) => {
  const safeBank = sanitizeId(bankId);
  const dropSet = new Set((Array.isArray(removedQids) ? removedQids : []).map(String).filter(Boolean));
  if (!safeBank || !dropSet.size) return 0;
  const rows = db.prepare("SELECT user_id, data_json FROM user_progress WHERE bank_id = ?").all(safeBank);
  const upd = db.prepare("UPDATE user_progress SET data_json = ?, mastered_count = ?, wrong_count = ?, notes_count = ? WHERE user_id = ? AND bank_id = ?");
  let touched = 0;
  for (const r of rows) {
    let data;
    try { data = JSON.parse(r.data_json || "{}"); } catch { continue; }
    if (!data || typeof data !== "object") continue;
    let changed = false;
    for (const arrKey of ["wrongIds", "favoriteIds", "masteredIds", "fuzzyIds"]) {
      if (Array.isArray(data[arrKey])) {
        const next = data[arrKey].filter((id) => !dropSet.has(String(id)));
        if (next.length !== data[arrKey].length) { data[arrKey] = next; changed = true; }
      }
    }
    for (const objKey of ["records", "notes", "wrongStreaks", "srs"]) {
      if (data[objKey] && typeof data[objKey] === "object") {
        for (const qid of dropSet) {
          if (Object.prototype.hasOwnProperty.call(data[objKey], qid)) {
            delete data[objKey][qid];
            changed = true;
          }
        }
      }
    }
    if (!changed) continue;
    const mc = Array.isArray(data.masteredIds) ? data.masteredIds.length : 0;
    const wc = Array.isArray(data.wrongIds) ? data.wrongIds.length : 0;
    const nc = Object.values(data.notes || {}).filter((v) => String(v || "").trim()).length;
    upd.run(JSON.stringify(data), mc, wc, nc, r.user_id, safeBank);
    touched += 1;
  }
  return touched;
};

/** 批量跨题库移动或复制试题 */
export const moveOrCopyQuestions = (db, srcBankId, targetBankId, ids = [], mode = "move") => {
  const src = sanitizeId(srcBankId);
  const dst = sanitizeId(targetBankId);
  if (!dst || src === dst) return { status: 400, msg: "请选择不同的目标题库" };
  if (!db.prepare("SELECT 1 FROM banks WHERE id = ?").get(dst)) return { status: 404, msg: "目标题库不存在" };
  const idList = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))];
  if (!idList.length) return { status: 400, msg: "请先勾选试题" };

  const now = shanghaiNowIso();
  let affected = 0;
  const movedIds = [];
  withTx(db, () => {
    if (mode === "move") {
      const upd = db.prepare("UPDATE questions SET bank_id = ?, updated_at = ? WHERE id = ? AND bank_id = ?");
      const delWrong = db.prepare("DELETE FROM question_wrong_stats WHERE bank_id = ? AND question_id = ?");
      for (const qid of idList) {
        const ch = upd.run(dst, now, qid, src).changes;
        if (ch) { affected += ch; movedIds.push(qid); delWrong.run(src, qid); }
      }
      if (movedIds.length) pruneProgressForRemovedQuestions(db, src, movedIds);
    } else {
      const getStmt = db.prepare("SELECT * FROM questions WHERE id = ? AND bank_id = ?");
      const insStmt = db.prepare(`
        INSERT INTO questions (id, bank_id, no, title, norm_title, type, options_json, answers_json, analysis, chapter, difficulty, images_json, answer_images_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const qid of idList) {
        const row = getStmt.get(qid, src);
        if (!row) continue;
        insStmt.run(
          crypto.randomUUID(), dst, row.no, row.title, row.norm_title, row.type,
          row.options_json, row.answers_json, row.analysis, row.chapter, row.difficulty,
          row.images_json, row.answer_images_json, now
        );
        affected += 1;
      }
    }
    db.prepare("UPDATE banks SET updated_at = ? WHERE id IN (?, ?)").run(now, src, dst);
  });
  return { status: 200, affected, mode, targetBankId: dst };
};

const scoreQuestionRichness = (q) =>
  (String(q.analysis || "").trim().length > 0 ? 10 : 0)
  + (JSON.parse(q.images_json || "[]").length * 4)
  + (JSON.parse(q.answer_images_json || "[]").length * 4)
  + (String(q.chapter || "").trim().length > 0 ? 2 : 0)
  + (String(q.analysis || "").trim().length > 20 ? 3 : 0);

/** 扫描题库重复题组，并支持一键保留信息最完整的一条自动清理其余副本 */
export const deduplicateBankQuestions = (db, bankId, { dryRun = false } = {}) => {
  const safeBank = sanitizeId(bankId);
  const rows = db.prepare("SELECT * FROM questions WHERE bank_id = ? ORDER BY updated_at DESC, rowid DESC").all(safeBank);
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.type}\0${r.norm_title || normalizeTitle(r.title)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const dupGroups = [];
  const removeIds = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => scoreQuestionRichness(b) - scoreQuestionRichness(a));
    const keep = sorted[0];
    const drops = sorted.slice(1);
    drops.forEach((d) => removeIds.push(d.id));
    dupGroups.push({
      keepId: keep.id,
      title: keep.title,
      type: keep.type,
      count: list.length,
      dropIds: drops.map((d) => d.id)
    });
  }
  if (!dryRun && removeIds.length) {
    withTx(db, () => {
      const delQ = db.prepare("DELETE FROM questions WHERE id = ? AND bank_id = ?");
      const delW = db.prepare("DELETE FROM question_wrong_stats WHERE bank_id = ? AND question_id = ?");
      for (const qid of removeIds) { delQ.run(qid, safeBank); delW.run(safeBank, qid); }
      pruneProgressForRemovedQuestions(db, safeBank, removeIds);
      db.prepare("UPDATE banks SET updated_at = ? WHERE id = ?").run(shanghaiNowIso(), safeBank);
    });
  }
  return { ok: true, groupCount: dupGroups.length, removed: dryRun ? 0 : removeIds.length, removableCount: removeIds.length, groups: dupGroups };
};
