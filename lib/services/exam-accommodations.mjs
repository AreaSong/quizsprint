import { sanitizeId } from "../core/fs-utils.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";

const KV_KEY = "exam_extra_attempts_v1";

const readExtraMap = (db) => {
  try {
    const row = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(KV_KEY);
    const parsed = row ? JSON.parse(row.value_json || "{}") : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

const writeExtraMap = (db, map) => {
  db.prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(KV_KEY, JSON.stringify(map));
};

/** 读取指定考生在指定考试中获批的额外补考次数 */
export const getExtraExamAttempts = (db, examId, userId) => {
  if (!examId || !userId) return 0;
  const map = readExtraMap(db);
  return Math.max(0, Number(map[`${sanitizeId(examId)}:${String(userId)}`] || 0));
};

/** 管理员为指定考生额外授予补考次数（保留原交卷记录留痕） */
export const grantExamRetake = (db, examId, userId, delta = 1) => {
  const safeExam = sanitizeId(examId);
  const uid = String(userId || "").trim();
  if (!safeExam || !uid) return { error: "缺少考试 ID 或考生 ID" };
  const exam = db.prepare("SELECT id, title, max_attempts FROM exams WHERE id = ?").get(safeExam);
  if (!exam) return { error: "考试不存在", statusCode: 404 };
  const user = db.prepare("SELECT id, username, nickname FROM users WHERE id = ?").get(uid);
  if (!user) return { error: "考生账号不存在", statusCode: 404 };
  const add = Math.max(1, Math.min(10, Math.trunc(Number(delta || 1))));
  const map = readExtraMap(db);
  const key = `${safeExam}:${uid}`;
  const next = Math.max(0, Number(map[key] || 0)) + add;
  map[key] = next;
  writeExtraMap(db, map);
  return {
    ok: true,
    examId: safeExam,
    userId: uid,
    username: user.username,
    extraAttempts: next,
    effectiveMaxAttempts: Number(exam.max_attempts || 0) > 0 ? Number(exam.max_attempts) + next : 0
  };
};

/** 管理员为指定考场会话单人加时（支持延长进行中或刚超时的会话并恢复 active） */
export const extendExamSession = (db, examId, sessionId, extraMinutes = 15) => {
  const safeExam = sanitizeId(examId);
  const safeSid = sanitizeId(sessionId);
  const row = db.prepare("SELECT * FROM exam_sessions WHERE id = ? AND exam_id = ?").get(safeSid, safeExam);
  if (!row) return { error: "考场会话不存在", statusCode: 404 };
  if (row.status === "submitted") return { error: "该考生已交卷，无法加时（如需重考请使用「准予补考」）", statusCode: 400 };
  const mins = Math.max(1, Math.min(240, Math.trunc(Number(extraMinutes || 15))));
  const baseMs = Math.max(Date.now(), Date.parse(row.expires_at) || Date.now());
  const nextExpiresAt = formatShanghaiIso(baseMs + mins * 60 * 1000);
  db.prepare("UPDATE exam_sessions SET expires_at = ?, status = 'active', updated_at = ? WHERE id = ?")
    .run(nextExpiresAt, shanghaiNowIso(), row.id);
  return { ok: true, sessionId: row.id, examId: safeExam, addedMinutes: mins, expiresAt: nextExpiresAt };
};
