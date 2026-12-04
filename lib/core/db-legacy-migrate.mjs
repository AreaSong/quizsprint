import crypto from "node:crypto";
import path from "node:path";
import { normalizeTitle } from "../stores/question-record.mjs";
import { readJsonSafe, sanitizeId } from "./fs-utils.mjs";
import { shanghaiNowIso } from "./shanghai-time.mjs";

/** 将历史 JSON 存储目录一次性迁移至 SQLite 表 */
export const migrateLegacyJsonIfNeeded = (db, dataDir, withTx) => {
  const bankCount = db.prepare("SELECT COUNT(*) AS cnt FROM banks").get().cnt;
  if (bankCount > 0) return;

  const now = shanghaiNowIso();
  const insertBank = db.prepare(`
    INSERT OR IGNORE INTO banks (id, name, description, folder, password, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertQuestion = db.prepare(`
    INSERT OR IGNORE INTO questions (id, bank_id, no, title, norm_title, type, options_json, answers_json, analysis, chapter, difficulty, images_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  withTx(db, () => {
    const banks = readJsonSafe(path.join(dataDir, "banks.json"), null);
    if (Array.isArray(banks) && banks.length > 0) {
      for (const b of banks) {
        insertBank.run(
          sanitizeId(b.id), String(b.name || "未命名题库"), String(b.description || ""),
          String(b.folder || "默认分组"), String(b.password || ""), String(b.createdAt || now), String(b.updatedAt || now)
        );
        const list = readJsonSafe(path.join(dataDir, "banks", `${sanitizeId(b.id)}.json`), []);
        for (const q of Array.isArray(list) ? list : []) {
          insertQuestion.run(
            String(q.id || crypto.randomUUID()), sanitizeId(b.id), String(q.no || ""),
            String(q.title || ""), normalizeTitle(q.title || ""), String(q.type ?? "0"),
            JSON.stringify(Array.isArray(q.options) ? q.options : []),
            JSON.stringify(Array.isArray(q.answers) ? q.answers : []),
            String(q.analysis || ""), String(q.chapter || ""), String(q.difficulty || "中等"),
            JSON.stringify(Array.isArray(q.images) ? q.images : []), String(q.updatedAt || now)
          );
        }
      }
    } else {
      const legacyList = readJsonSafe(path.join(dataDir, "questions.json"), []);
      const bankDesc = Array.isArray(legacyList) && legacyList.length ? "自动从历史题库迁移的默认题库" : "系统初始化创建的默认题库";
      insertBank.run("default", "默认题库", bankDesc, "默认分组", "", now, now);
      for (const q of Array.isArray(legacyList) ? legacyList : []) {
        insertQuestion.run(
          String(q.id || crypto.randomUUID()), "default", String(q.no || ""),
          String(q.title || ""), normalizeTitle(q.title || ""), String(q.type ?? "0"),
          JSON.stringify(Array.isArray(q.options) ? q.options : []),
          JSON.stringify(Array.isArray(q.answers) ? q.answers : []),
          String(q.analysis || ""), String(q.chapter || ""), String(q.difficulty || "中等"),
          JSON.stringify(Array.isArray(q.images) ? q.images : []), String(q.updatedAt || now)
        );
      }
    }

    const users = readJsonSafe(path.join(dataDir, "users.json"), []);
    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO users (id, username, nickname, role, salt, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertProg = db.prepare(`
      INSERT OR IGNORE INTO user_progress (user_id, bank_id, data_json, updated_at)
      VALUES (?, ?, ?, ?)
    `);
    const insertDaily = db.prepare(`
      INSERT OR IGNORE INTO user_daily_stats (user_id, stat_date, answered, correct, seconds)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const u of Array.isArray(users) ? users : []) {
      const role = u.role === "admin" ? "admin" : "student";
      insertUser.run(u.id, u.username, u.nickname || u.username, role, u.salt, u.passwordHash, u.createdAt || now);
      const prog = readJsonSafe(path.join(dataDir, "user-progress", `${sanitizeId(u.id)}.json`), {});
      for (const [bid, bdata] of Object.entries(prog.banks || {})) {
        insertProg.run(u.id, sanitizeId(bid), JSON.stringify(bdata), now);
      }
      for (const [date, st] of Object.entries(prog.dailyStats || {})) {
        insertDaily.run(u.id, date, Number(st.answered || 0), Number(st.correct || 0), Number(st.seconds || 0));
      }
    }

    const exams = readJsonSafe(path.join(dataDir, "exams.json"), []);
    const insertExam = db.prepare(`
      INSERT OR IGNORE INTO exams (id, title, bank_id, bank_name, duration_minutes, pass_score, access_code, max_tab_switches, disable_copy, multi_partial_score, fill_partial_score, question_ids_json, questions_snapshot_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSub = db.prepare(`
      INSERT OR IGNORE INTO exam_submissions (id, exam_id, student_name, student_no, score, passed, correct_count, total_count, tab_switches, used_seconds, submitted_at, details_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const ex of Array.isArray(exams) ? exams : []) {
      insertExam.run(
        ex.id, ex.title, ex.bankId || "", ex.bankName || "",
        Number(ex.durationMinutes || 30), Number(ex.passScore || 60), ex.accessCode || "",
        Number(ex.maxTabSwitches ?? 3), ex.disableCopy ? 1 : 0, ex.multiPartialScore ? 1 : 0, ex.fillPartialScore ? 1 : 0,
        JSON.stringify(ex.questionIds || []), JSON.stringify(ex.questionsSnapshot || []), ex.createdAt || now
      );
      const subs = readJsonSafe(path.join(dataDir, "exam-submissions", `${sanitizeId(ex.id)}.json`), []);
      for (const s of Array.isArray(subs) ? subs : []) {
        insertSub.run(
          s.id, ex.id, s.studentName, s.studentNo || "",
          Number(s.score || 0), s.passed ? 1 : 0, Number(s.correctCount || 0), Number(s.totalCount || 0),
          Number(s.tabSwitches || 0), Number(s.usedSeconds || 0), s.submittedAt || now, JSON.stringify(s.details || [])
        );
      }
    }
  });
};
