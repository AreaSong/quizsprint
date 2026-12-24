import crypto from "node:crypto";
import { expandStoredAnswers, hasCompleteAnswers, normalizeAnswers, normalizeTitle } from "./question-record.mjs";
import { getDb, withTx } from "../core/db.mjs";
import { sanitizeId } from "../core/fs-utils.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { allocateSubjectCode, bindSubjectToOrgInTx, cleanupDeletedSubjectLinks } from "./course-access-store.mjs";
import {
  deduplicateBankQuestions,
  getSingleQuestion,
  moveOrCopyQuestions,
  previewImportQuestions,
  pruneProgressForRemovedQuestions,
  queryBankQuestionsPage
} from "./store-ops.mjs";

const VALID_CATEGORIES = new Set(["theory", "practice", "comprehensive", "exam", "notes"]);
const normalizeCategory = (cat) => (VALID_CATEGORIES.has(cat) ? cat : "theory");
const SAFE_Q_IMAGE_RE = /^(?:\/uploads\/[a-zA-Z0-9._-]+|https:\/\/[^\s"'<>]+)$/i;
const sanitizeQuestionImages = (list) => (
  Array.isArray(list) ? list.map((x) => String(x || "").trim()).filter((u) => u.length <= 512 && SAFE_Q_IMAGE_RE.test(u)).slice(0, 20) : []
);

const rowToSubject = (row) => (row ? {
  id: row.id, name: row.name, code: String(row.code || ""), term: row.term || "",
  examDate: row.exam_date || "", description: row.description || "",
  catalogNodeId: String(row.catalog_node_id || ""),
  visibility: row.visibility === "org" ? "org" : "public",
  sortOrder: Number(row.sort_order || 0), bankCount: Number(row.bank_count || 0),
  questionCount: Number(row.question_count || 0), createdAt: row.created_at, updatedAt: row.updated_at
} : null);

const rowToBank = (row) => (row ? {
  id: row.id,
  name: row.name,
  description: row.description,
  folder: row.folder,
  subjectId: row.subject_id || "",
  category: normalizeCategory(row.category),
  subjectName: row.subject_name || "",
  term: row.subject_term || "",
  examDate: row.subject_exam_date || "",
  password: row.password,
  questionCount: Number(row.question_count || 0),
  createdAt: row.created_at,
  updatedAt: row.updated_at
} : null);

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

export const createStore = (dataDir) => {
  const db = getDb(dataDir);

  const listSubjects = () => db.prepare(`
    SELECT s.*, COALESCE(agg.bank_count, 0) AS bank_count, COALESCE(agg.question_count, 0) AS question_count
    FROM subjects s
    LEFT JOIN (
      SELECT b.subject_id, COUNT(DISTINCT b.id) AS bank_count, COALESCE(SUM(COALESCE(qc.cnt, 0)), 0) AS question_count
      FROM banks b
      LEFT JOIN (SELECT bank_id, COUNT(*) AS cnt FROM questions GROUP BY bank_id) qc ON qc.bank_id = b.id
      WHERE b.subject_id != '' GROUP BY b.subject_id
    ) agg ON agg.subject_id = s.id
    ORDER BY s.term DESC, s.sort_order ASC, s.created_at DESC
  `).all().map(rowToSubject);

  const getSubject = (subjectId) => {
    const row = db.prepare(`
      SELECT s.*,
             (SELECT COUNT(*) FROM banks b WHERE b.subject_id = s.id) AS bank_count,
             (SELECT COUNT(*) FROM questions q JOIN banks b ON b.id = q.bank_id WHERE b.subject_id = s.id) AS question_count
      FROM subjects s
      WHERE s.id = ?
    `).get(sanitizeId(subjectId));
    return rowToSubject(row);
  };

  const createSubject = ({ name, code = "", term = "", examDate = "", description = "", orgId = "", catalogNodeId = "", visibility = "public" }) => {
    const trimmed = String(name || "").trim();
    if (!trimmed) return { error: "科目名称不能为空" };
    const cleanCat = String(catalogNodeId || "").trim();
    const cleanVis = visibility === "org" ? "org" : "public";
    const cleanCode = String(code || "").trim().slice(0, 32) || allocateSubjectCode(db, { catalogNodeId: cleanCat, orgId });
    if (db.prepare("SELECT 1 FROM subjects WHERE LOWER(code) = LOWER(?)").get(cleanCode)) return { error: `学科号「${cleanCode}」已被其他科目使用，请更换` };
    const now = shanghaiNowIso();
    const id = `sub_${crypto.randomUUID().slice(0, 8)}`;
    withTx(db, () => {
      db.prepare("INSERT INTO subjects (id, name, code, term, exam_date, description, catalog_node_id, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, trimmed, cleanCode, String(term || "").trim(), String(examDate || "").trim(), String(description || "").trim(), cleanCat, cleanVis, now, now);
      bindSubjectToOrgInTx(db, id, orgId, now);
    });
    return { subject: getSubject(id) };
  };

  const updateSubject = (subjectId, { name, code, term, examDate, description, catalogNodeId, visibility, regenerateCode }) => {
    const current = getSubject(subjectId);
    if (!current) return { error: "科目不存在" };
    const nextName = name !== undefined ? String(name).trim() : current.name;
    if (!nextName) return { error: "科目名称不能为空" };
    const nextCat = catalogNodeId !== undefined ? String(catalogNodeId || "").trim() : current.catalogNodeId;
    const nextVis = visibility !== undefined ? (visibility === "org" ? "org" : "public") : current.visibility;
    let nextCode = code !== undefined ? String(code).trim().slice(0, 32) : (current.code || "");
    if (regenerateCode || !nextCode) nextCode = allocateSubjectCode(db, { catalogNodeId: nextCat });
    if (nextCode && db.prepare("SELECT 1 FROM subjects WHERE LOWER(code) = LOWER(?) AND id != ?").get(nextCode, current.id)) {
      return { error: `学科号「${nextCode}」已被其他科目使用，请更换` };
    }
    const nextTerm = term !== undefined ? String(term).trim() : current.term;
    const nextDate = examDate !== undefined ? String(examDate).trim() : current.examDate;
    const nextDesc = description !== undefined ? String(description).trim() : current.description;
    const now = shanghaiNowIso();
    withTx(db, () => {
      db.prepare("UPDATE subjects SET name = ?, code = ?, term = ?, exam_date = ?, description = ?, catalog_node_id = ?, visibility = ?, updated_at = ? WHERE id = ?").run(nextName, nextCode, nextTerm, nextDate, nextDesc, nextCat, nextVis, now, current.id);
      if (nextName !== current.name) db.prepare("UPDATE banks SET folder = ? WHERE subject_id = ?").run(nextName, current.id);
    });
    return { subject: getSubject(current.id) };
  };

  const deleteSubject = (subjectId) => {
    const safeId = sanitizeId(subjectId);
    let changes = 0;
    withTx(db, () => {
      db.prepare("UPDATE banks SET subject_id = '', folder = '默认分组' WHERE subject_id = ?").run(safeId);
      cleanupDeletedSubjectLinks(db, safeId);
      changes = db.prepare("DELETE FROM subjects WHERE id = ?").run(safeId).changes;
    });
    if (!changes) return { error: "科目不存在" };
    return { ok: true };
  };

  const listBanks = () => db.prepare(`
    SELECT b.*, s.name AS subject_name, s.term AS subject_term, s.exam_date AS subject_exam_date, COALESCE(qc.cnt, 0) AS question_count
    FROM banks b
    LEFT JOIN subjects s ON s.id = b.subject_id
    LEFT JOIN (SELECT bank_id, COUNT(*) AS cnt FROM questions GROUP BY bank_id) qc ON qc.bank_id = b.id
    ORDER BY b.created_at DESC
  `).all().map(rowToBank);

  const getContentCounts = () => db.prepare(`
    SELECT (SELECT COUNT(*) FROM banks) AS bankCount,
           (SELECT COUNT(*) FROM questions WHERE bank_id IN (SELECT id FROM banks)) AS questionCount
  `).get();

  const getBank = (bankId) => {
    const row = db.prepare(`
      SELECT b.*, s.name AS subject_name, s.term AS subject_term, s.exam_date AS subject_exam_date,
             (SELECT COUNT(*) FROM questions q WHERE q.bank_id = b.id) AS question_count
      FROM banks b
      LEFT JOIN subjects s ON s.id = b.subject_id
      WHERE b.id = ?
    `).get(sanitizeId(bankId));
    return rowToBank(row);
  };

  const loadBankQuestions = (bankId) => {
    const rows = db.prepare("SELECT * FROM questions WHERE bank_id = ? ORDER BY rowid ASC").all(sanitizeId(bankId));
    return rows.map(rowToQuestion);
  };

  const resolveSubjectBinding = (subjectId, fallbackFolder) => {
    const cleanId = subjectId ? sanitizeId(subjectId) : "";
    const sub = cleanId ? getSubject(cleanId) : null;
    return {
      subjectId: sub ? sub.id : "",
      folder: sub ? sub.name : (String(fallbackFolder || "默认分组").trim() || "默认分组")
    };
  };

  const createBank = ({ name, description = "", folder = "默认分组", password = "", subjectId = "", category = "theory" }) => {
    const trimmed = String(name || "").trim();
    if (!trimmed) return { error: "题库名称不能为空" };
    const now = shanghaiNowIso();
    const id = `b_${crypto.randomUUID().slice(0, 8)}`;
    const binding = resolveSubjectBinding(subjectId, folder);
    db.prepare(`
      INSERT INTO banks (id, name, description, folder, password, subject_id, category, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, trimmed, String(description || "").trim(), binding.folder, String(password || "").trim(), binding.subjectId, normalizeCategory(category), now, now);
    return { bank: getBank(id) };
  };

  const updateBank = (bankId, { name, description, folder, password, subjectId, category }) => {
    const current = getBank(bankId);
    if (!current) return { error: "题库不存在" };
    const nextName = name !== undefined ? String(name).trim() : current.name;
    if (!nextName) return { error: "题库名称不能为空" };
    const nextDesc = description !== undefined ? String(description).trim() : current.description;
    const nextPwd = password !== undefined ? String(password).trim() : current.password;
    const nextCat = category !== undefined ? normalizeCategory(category) : current.category;
    let nextSubjectId = current.subjectId;
    let nextFolder = folder !== undefined ? (String(folder).trim() || "默认分组") : current.folder;
    if (subjectId !== undefined) {
      const binding = resolveSubjectBinding(subjectId, folder !== undefined ? folder : "默认分组");
      nextSubjectId = binding.subjectId;
      if (binding.subjectId) nextFolder = binding.folder;
      else if (current.subjectId && folder === undefined) nextFolder = "默认分组";
    }
    db.prepare(`
      UPDATE banks SET name = ?, description = ?, folder = ?, password = ?, subject_id = ?, category = ?, updated_at = ? WHERE id = ?
    `).run(nextName, nextDesc, nextFolder, nextPwd, nextSubjectId, nextCat, shanghaiNowIso(), current.id);
    return { bank: getBank(current.id) };
  };

  const deleteBank = (bankId) => {
    const safeId = sanitizeId(bankId);
    let changes = 0;
    withTx(db, () => {
      changes = db.prepare("DELETE FROM banks WHERE id = ?").run(safeId).changes;
      if (changes) {
        db.prepare("DELETE FROM user_progress WHERE bank_id = ?").run(safeId);
        db.prepare("DELETE FROM question_wrong_stats WHERE bank_id = ?").run(safeId);
      }
    });
    if (!changes) return { error: "题库不存在" };
    return { ok: true };
  };

  const ensureDefaultBank = () => {
    const existing = getBank("default");
    if (existing) return existing;
    const now = shanghaiNowIso();
    db.prepare(`
      INSERT OR IGNORE INTO banks (id, name, description, folder, password, created_at, updated_at)
      VALUES ('default', '默认题库', '本地与油猴脚本自动归档题库', '默认分组', '', ?, ?)
    `).run(now, now);
    return getBank("default");
  };

  const OPTIONS_TYPES = new Set(["0", "1", "3", "5", "9"]);
  const RAW_ANSWER_TYPES = new Set(["4", "6", "7", "8", "9"]);
  const resolveAnswers = (raw, options, typeCode) => (
    RAW_ANSWER_TYPES.has(String(typeCode || "")) ? normalizeAnswers(raw) : expandStoredAnswers(raw, options)
  );

  const stmtFindNorm = db.prepare("SELECT * FROM questions WHERE bank_id = ? AND norm_title = ? LIMIT 1");
  const stmtFindId = db.prepare("SELECT 1 FROM questions WHERE id = ?");
  const stmtUpdQ = db.prepare(`
    UPDATE questions
    SET no = ?, title = ?, type = ?, options_json = ?, answers_json = ?, analysis = ?, chapter = ?, difficulty = ?, images_json = ?, answer_images_json = ?, updated_at = ?
    WHERE id = ?
  `);
  const stmtInsQ = db.prepare(`
    INSERT INTO questions (id, bank_id, no, title, norm_title, type, options_json, answers_json, analysis, chapter, difficulty, images_json, answer_images_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const upsertOne = (bankId, body) => {
    const title = String(body.title || body.question || "").trim();
    const qType = body.type == null || body.type === "" ? "0" : String(body.type);
    const rawOptions = Array.isArray(body.options) ? body.options.map(String) : [];
    const options = OPTIONS_TYPES.has(qType) ? rawOptions : [];
    const answers = resolveAnswers(body.answers || body.answer, options, qType);
    if (!title || !answers.length) return { status: 400, wrote: false, created: false, skipped: false, msg: "title 和 answers 必填" };

    const norm = normalizeTitle(title);
    const existing = stmtFindNorm.get(bankId, norm);
    const skipIfExists = Boolean(body.skipIfExists);
    const now = shanghaiNowIso();

    if (existing) {
      const existingObj = rowToQuestion(existing);
      if (skipIfExists && hasCompleteAnswers(existingObj)) {
        return { status: 200, wrote: false, created: false, skipped: true, answers: normalizeAnswers(existingObj.answers) };
      }
      stmtUpdQ.run(
        body.no == null ? existingObj.no : String(body.no).trim(), title,
        body.type == null ? existingObj.type : qType, JSON.stringify(options), JSON.stringify(answers),
        String(body.analysis || "").trim() || existingObj.analysis || "",
        String(body.chapter || "").trim() || existingObj.chapter || "",
        String(body.difficulty || existingObj.difficulty || "中等").trim(),
        JSON.stringify(Array.isArray(body.images) ? sanitizeQuestionImages(body.images) : existingObj.images),
        JSON.stringify(Array.isArray(body.answerImages) ? sanitizeQuestionImages(body.answerImages) : existingObj.answerImages),
        now, existing.id
      );
      return { status: 200, wrote: true, created: false, skipped: false, answers };
    }

    let qId = body.id ? String(body.id) : crypto.randomUUID();
    if (body.id && stmtFindId.get(qId)) qId = crypto.randomUUID();
    stmtInsQ.run(
      qId, bankId, body.no == null ? "" : String(body.no).trim(), title, norm, qType,
      JSON.stringify(options), JSON.stringify(answers),
      body.analysis == null ? "" : String(body.analysis).trim(),
      body.chapter == null ? "" : String(body.chapter).trim(),
      body.difficulty == null ? "中等" : String(body.difficulty).trim(),
      JSON.stringify(sanitizeQuestionImages(body.images)),
      JSON.stringify(sanitizeQuestionImages(body.answerImages)), now
    );
    return { status: 200, wrote: true, created: true, skipped: false, answers };
  };

  const countQuestions = (bankId) =>
    Number(db.prepare("SELECT COUNT(*) AS cnt FROM questions WHERE bank_id = ?").get(bankId).cnt);

  const upsertQuestion = (bankId, body) => {
    const bank = getBank(bankId);
    if (!bank) return { status: 404, msg: "题库不存在" };
    const result = upsertOne(bank.id, body);
    if (result.wrote) {
      db.prepare("UPDATE banks SET updated_at = ? WHERE id = ?").run(shanghaiNowIso(), bank.id);
    }
    return { ...result, total: countQuestions(bank.id) };
  };

  const importQuestions = (bankId, items, skipIfExists = false) => {
    const bank = getBank(bankId);
    if (!bank) return { status: 404, msg: "题库不存在" };
    let created = 0;
    let updated = 0;
    let skipped = 0;
    withTx(db, () => {
      for (const item of items) {
        if (!item || typeof item !== "object") {
          skipped += 1;
          continue;
        }
        const res = upsertOne(bank.id, { ...item, skipIfExists: item.skipIfExists ?? skipIfExists });
        if (res.status !== 200 || res.skipped) skipped += 1;
        else if (res.created) created += 1;
        else updated += 1;
      }
      if (created > 0 || updated > 0) {
        db.prepare("UPDATE banks SET updated_at = ? WHERE id = ?").run(shanghaiNowIso(), bank.id);
      }
    });
    return { status: 200, created, updated, skipped, total: countQuestions(bank.id) };
  };

  const mergeBanks = ({ sourceIds = [], targetName, folder = "默认分组", subjectId = "", category = "theory", password }) => {
    const cleanIds = Array.isArray(sourceIds) ? [...new Set(sourceIds.map(sanitizeId))].filter((id) => getBank(id)) : [];
    if (cleanIds.length < 2) return { error: "请至少选择 2 个有效题库进行合并" };
    const inheritedPwd = password !== undefined
      ? String(password || "").trim()
      : (cleanIds.map((id) => getBank(id)?.password || "").find(Boolean) || "");
    const created = createBank({ name: targetName || "合并题库", folder, subjectId, category, password: inheritedPwd });
    if (created.error) return created;
    const allItems = cleanIds.flatMap((id) => loadBankQuestions(id).map(({ id: _qid, ...rest }) => rest));
    const imp = importQuestions(created.bank.id, allItems, true);
    return { bank: getBank(created.bank.id), inheritedPassword: Boolean(inheritedPwd), ...imp };
  };

  const updateQuestion = (bankId, questionId, body) => {
    const bank = getBank(bankId);
    if (!bank) return { status: 404, msg: "题库不存在" };
    const existing = db.prepare("SELECT * FROM questions WHERE id = ? AND bank_id = ?").get(questionId, bank.id);
    if (!existing) return { status: 404, msg: "试题不存在" };
    if (body?.expectedUpdatedAt && String(existing.updated_at || "") !== String(body.expectedUpdatedAt)) {
      return { status: 409, conflict: true, msg: "该试题已被其他管理员修改，请刷新后再保存" };
    }
    const cur = rowToQuestion(existing);
    const title = String(body.title || body.question || "").trim();
    const nextType = body.type == null || body.type === "" ? cur.type : String(body.type);
    const rawOptions = Array.isArray(body.options) ? body.options.map(String) : cur.options;
    const options = OPTIONS_TYPES.has(nextType) ? rawOptions : [];
    const answers = resolveAnswers(body.answers || body.answer, options, nextType);
    if (!title || !answers.length) return { status: 400, msg: "题干和答案必填" };
    const now = shanghaiNowIso();
    db.prepare(`
      UPDATE questions
      SET no = ?, title = ?, norm_title = ?, type = ?, options_json = ?, answers_json = ?, analysis = ?, chapter = ?, difficulty = ?, images_json = ?, answer_images_json = ?, updated_at = ?
      WHERE id = ? AND bank_id = ?
    `).run(
      body.no == null ? cur.no : String(body.no).trim(),
      title,
      normalizeTitle(title),
      nextType,
      JSON.stringify(options),
      JSON.stringify(answers),
      body.analysis == null ? cur.analysis : String(body.analysis).trim(),
      body.chapter == null ? cur.chapter : String(body.chapter).trim(),
      body.difficulty == null ? cur.difficulty : String(body.difficulty).trim(),
      JSON.stringify(Array.isArray(body.images) ? sanitizeQuestionImages(body.images) : cur.images),
      JSON.stringify(Array.isArray(body.answerImages) ? sanitizeQuestionImages(body.answerImages) : cur.answerImages),
      now,
      questionId,
      bank.id
    );
    db.prepare("UPDATE banks SET updated_at = ? WHERE id = ?").run(now, bank.id);
    const updatedRow = db.prepare("SELECT * FROM questions WHERE id = ?").get(questionId);
    return { status: 200, question: rowToQuestion(updatedRow), total: countQuestions(bank.id) };
  };

  const batchUpdateOrDelete = (bankId, { ids, action, type, chapter, difficulty, targetBankId }) => {
    const bank = getBank(bankId);
    if (!bank) return { status: 404, msg: "题库不存在" };
    if (action === "move" || action === "copy") {
      const moved = moveOrCopyQuestions(db, bank.id, targetBankId, ids, action);
      return moved.status === 200 ? { ...moved, total: countQuestions(bank.id) } : moved;
    }
    if (action !== "delete" && action !== "update") return { status: 400, msg: "不支持的批量操作" };
    const idList = Array.isArray(ids) ? ids.map(String) : [];
    if (!idList.length) return { status: 400, msg: "未选择试题" };
    const now = shanghaiNowIso();
    let affected = 0;

    withTx(db, () => {
      if (action === "delete") {
        const stmt = db.prepare("DELETE FROM questions WHERE id = ? AND bank_id = ?");
        const wrongStmt = db.prepare("DELETE FROM question_wrong_stats WHERE bank_id = ? AND question_id = ?");
        const removedIds = [];
        for (const qid of idList) {
          const ch = stmt.run(qid, bank.id).changes;
          if (ch) {
            affected += ch;
            removedIds.push(qid);
            wrongStmt.run(bank.id, qid);
          }
        }
        if (removedIds.length) pruneProgressForRemovedQuestions(db, bank.id, removedIds);
      } else {
        const selQ = db.prepare("SELECT type, options_json, chapter, difficulty FROM questions WHERE id = ? AND bank_id = ?");
        const updQ = db.prepare("UPDATE questions SET type = ?, options_json = ?, chapter = ?, difficulty = ?, updated_at = ? WHERE id = ? AND bank_id = ?");
        for (const qid of idList) {
          const row = selQ.get(qid, bank.id);
          if (!row) continue;
          const nextType = type !== undefined && type !== "" ? String(type) : row.type;
          const nextOpts = OPTIONS_TYPES.has(nextType) ? row.options_json : "[]";
          const nextChap = chapter !== undefined ? String(chapter).trim() : row.chapter;
          const nextDiff = difficulty !== undefined && difficulty !== "" ? String(difficulty).trim() : row.difficulty;
          affected += updQ.run(nextType, nextOpts, nextChap, nextDiff, now, qid, bank.id).changes;
        }
      }
      db.prepare("UPDATE banks SET updated_at = ? WHERE id = ?").run(now, bank.id);
    });

    return { status: 200, affected, total: countQuestions(bank.id) };
  };

  const deleteQuestion = (bankId, questionId) => {
    const res = batchUpdateOrDelete(bankId, { ids: [questionId], action: "delete" });
    if (res.status === 200 && res.affected === 0) return { status: 404, msg: "试题不存在" };
    return res;
  };

  const searchQuestionsPaged = ({ query = "", bankId = "", type = "", chapter = "", page = 1, pageSize = 50 } = {}) => {
    const keyword = String(query || "").trim().toLowerCase();
    const normKeyword = normalizeTitle(query);
    const clauses = ["b.password = ''"];
    const params = [];
    if (bankId) { clauses.push("q.bank_id = ?"); params.push(sanitizeId(bankId)); }
    if (type !== "") { clauses.push("q.type = ?"); params.push(String(type)); }
    if (chapter !== "") { clauses.push("q.chapter = ?"); params.push(String(chapter)); }
    if (keyword) {
      const qsCode = keyword.match(/^qs-([a-z0-9_-]{6,36})$/i);
      if (qsCode) {
        clauses.push("LOWER(q.id) LIKE ?");
        params.push(`${qsCode[1].toLowerCase()}%`);
      } else {
        const hay = "LOWER(q.title || ' ' || q.options_json || ' ' || q.answers_json || ' ' || q.analysis || ' ' || q.chapter)";
        const tokens = [...new Set(keyword.split(/\s+/).filter(Boolean))].slice(0, 6);
        if (tokens.length > 1) {
          const andSql = tokens.map(() => `${hay} LIKE ?`).join(" AND ");
          clauses.push(`((${andSql}) OR q.norm_title LIKE ?)`);
          for (const t of tokens) params.push(`%${t}%`);
          params.push(`%${normKeyword || keyword}%`);
        } else {
          clauses.push(`(${hay} LIKE ? OR q.norm_title LIKE ?)`);
          params.push(`%${keyword}%`, `%${normKeyword || keyword}%`);
        }
      }
    }
    const whereSql = clauses.join(" AND ");
    const total = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM questions q JOIN banks b ON b.id = q.bank_id WHERE ${whereSql}`).get(...params).cnt);
    const safeSize = Math.min(200, Math.max(1, Number(pageSize || 50)));
    const safePage = Math.max(1, Number(page || 1));
    const rows = db.prepare(`
      SELECT q.*, b.name AS bank_name FROM questions q JOIN banks b ON b.id = q.bank_id
      WHERE ${whereSql} ORDER BY q.rowid DESC LIMIT ? OFFSET ?
    `).all(...params, safeSize, (safePage - 1) * safeSize);
    return {
      total,
      page: safePage,
      pageSize: safeSize,
      items: rows.map((row) => ({ ...rowToQuestion(row), bankId: row.bank_id, bankName: row.bank_name }))
    };
  };

  const searchQuestions = (opts = {}) => searchQuestionsPaged({ ...opts, page: 1, pageSize: 200 }).items;

  return {
    listSubjects, getSubject, createSubject, updateSubject, deleteSubject,
    listBanks, getContentCounts, getBank, ensureDefaultBank, createBank, updateBank, deleteBank, mergeBanks,
    loadBankQuestions, upsertQuestion, importQuestions, updateQuestion, deleteQuestion,
    batchUpdateOrDelete, searchQuestions, searchQuestionsPaged,
    queryBankQuestionsPage: (bankId, filters) => queryBankQuestionsPage(db, bankId, filters),
    getSingleQuestion: (bankId, qId) => getSingleQuestion(db, bankId, qId),
    previewImport: (bankId, items, skipIfExists) => previewImportQuestions(db, bankId, items, skipIfExists),
    deduplicateBank: (bankId, opts) => deduplicateBankQuestions(db, bankId, opts)
  };
};
