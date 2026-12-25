/**
 * 个人学习回收站持久化存储（30 天保留期）。
 *
 * 收纳范围（仅高价值个人学习资产，严禁收纳安全凭据）：
 * - `note`：在刷题页、笔记讲义或批量操作中被删除/清空的个人题目笔记；
 * - `bank_reset`：执行「重置单个题库进度」前自动留存的完整题库进度快照。
 */
import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { sanitizeId } from "../core/fs-utils.mjs";
import { formatShanghaiDateTime } from "../core/shanghai-time.mjs";

export const TRASH_RETENTION_DAYS = 30;
const MAX_TRASH_PER_USER = 120;
const ensuredDbs = new WeakSet();

const ensureTable = (db) => {
  if (ensuredDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_trash (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      bank_id TEXT NOT NULL DEFAULT '',
      bank_name TEXT NOT NULL DEFAULT '',
      question_id TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      preview TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      deleted_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_trash_user_del ON user_trash(user_id, deleted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_user_trash_exp ON user_trash(expires_at);
  `);
  ensuredDbs.add(db);
};

const extractNotePlainText = (raw) => {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.startsWith("{") && s.includes('"items"')) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed.items)) {
        return parsed.items.map((x) => String(x?.text || "").trim()).filter(Boolean).join("\n");
      }
    } catch { /* fall through */ }
  }
  return s;
};

const purgeExpiredAndTrim = (db, userId) => {
  const nowStr = formatShanghaiDateTime(new Date());
  db.prepare("DELETE FROM user_trash WHERE expires_at <= ?").run(nowStr);
  if (!userId) return;
  const cnt = Number(db.prepare("SELECT COUNT(*) AS cnt FROM user_trash WHERE user_id = ?").get(userId)?.cnt || 0);
  if (cnt > MAX_TRASH_PER_USER) {
    db.prepare(`
      DELETE FROM user_trash
      WHERE user_id = ? AND id NOT IN (
        SELECT id FROM user_trash WHERE user_id = ? ORDER BY deleted_at DESC LIMIT ?
      )
    `).run(userId, userId, MAX_TRASH_PER_USER);
  }
};

const getBankProgressRaw = (db, userId, bankId) => {
  const row = db.prepare("SELECT data_json FROM user_progress WHERE user_id = ? AND bank_id = ?").get(userId, bankId);
  if (!row?.data_json) return null;
  try { return JSON.parse(row.data_json); } catch { return null; }
};

/** 对比旧进度与新笔记集合，自动将被删除/清空的个人题目笔记归档进个人回收站 */
export const archiveDeletedNotes = (dataDir, userId, bankId, nextNotes = {}) => {
  const uid = String(userId || "").trim();
  const safeBid = sanitizeId(bankId);
  if (!uid || !safeBid) return 0;
  const db = getDb(dataDir);
  ensureTable(db);
  const prev = getBankProgressRaw(db, uid, safeBid);
  const prevNotes = prev?.notes && typeof prev.notes === "object" ? prev.notes : null;
  if (!prevNotes) return 0;
  const nextMap = nextNotes && typeof nextNotes === "object" ? nextNotes : {};
  const removedQids = Object.keys(prevNotes).filter((qid) => {
    const oldVal = extractNotePlainText(prevNotes[qid]);
    const newVal = extractNotePlainText(nextMap[qid]);
    return Boolean(oldVal) && !newVal;
  });
  if (!removedQids.length) return 0;

  const bankRow = db.prepare("SELECT name FROM banks WHERE id = ?").get(safeBid);
  const bankName = bankRow?.name || safeBid;
  const nowMs = Date.now();
  const deletedAt = formatShanghaiDateTime(new Date(nowMs));
  const expiresAt = formatShanghaiDateTime(new Date(nowMs + TRASH_RETENTION_DAYS * 86400_000));
  const qStmt = db.prepare("SELECT title FROM questions WHERE bank_id = ? AND id = ? LIMIT 1");
  const ins = db.prepare(`
    INSERT INTO user_trash (id, user_id, kind, bank_id, bank_name, question_id, title, preview, payload_json, deleted_at, expires_at)
    VALUES (?, ?, 'note', ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const qid of removedQids.slice(0, 30)) {
    const rawNote = String(prevNotes[qid] || "");
    const plain = extractNotePlainText(rawNote);
    const qRow = qStmt.get(safeBid, qid);
    const qTitle = String(qRow?.title || `题目 ${qid}`).replace(/\s+/g, " ").trim().slice(0, 120);
    ins.run(
      `tr_${crypto.randomBytes(6).toString("hex")}`,
      uid, safeBid, bankName, qid, qTitle, plain.slice(0, 220),
      JSON.stringify({ noteRaw: rawNote }),
      deletedAt, expiresAt
    );
  }
  purgeExpiredAndTrim(db, uid);
  return removedQids.length;
};

/** 在单题库重置前自动留存进度快照至个人回收站 */
export const archiveBankResetSnapshot = (dataDir, userId, bankId) => {
  const uid = String(userId || "").trim();
  const safeBid = sanitizeId(bankId);
  if (!uid || !safeBid) return null;
  const db = getDb(dataDir);
  ensureTable(db);
  const prev = getBankProgressRaw(db, uid, safeBid);
  if (!prev || typeof prev !== "object") return null;
  const ansCnt = Object.keys(prev.answers || {}).length;
  const wrongCnt = Object.keys(prev.wrong || {}).length;
  const masteredCnt = Object.keys(prev.mastered || {}).length;
  const favCnt = Object.keys(prev.favorites || {}).length;
  const noteCnt = Object.keys(prev.notes || {}).length;
  if (!ansCnt && !wrongCnt && !masteredCnt && !favCnt && !noteCnt) return null;

  const bankRow = db.prepare("SELECT name FROM banks WHERE id = ?").get(safeBid);
  const bankName = bankRow?.name || safeBid;
  const nowMs = Date.now();
  const deletedAt = formatShanghaiDateTime(new Date(nowMs));
  const expiresAt = formatShanghaiDateTime(new Date(nowMs + TRASH_RETENTION_DAYS * 86400_000));
  const id = `tr_${crypto.randomBytes(6).toString("hex")}`;
  const preview = `重置前快照：已答 ${ansCnt} 题 · 斩题 ${masteredCnt} · 错题 ${wrongCnt} · 收藏 ${favCnt} · 笔记 ${noteCnt}`;
  db.prepare(`
    INSERT INTO user_trash (id, user_id, kind, bank_id, bank_name, question_id, title, preview, payload_json, deleted_at, expires_at)
    VALUES (?, ?, 'bank_reset', ?, ?, '', ?, ?, ?, ?, ?)
  `).run(id, uid, safeBid, bankName, `${bankName}（重置前进度快照）`, preview, JSON.stringify({ bankData: prev }), deletedAt, expiresAt);
  purgeExpiredAndTrim(db, uid);
  return { id, bankName, preview, expiresAt };
};

export const listUserTrash = (dataDir, userId, { kind = "all" } = {}) => {
  const uid = String(userId || "").trim();
  if (!uid) return { items: [], counts: { all: 0, note: 0, bank_reset: 0 }, retentionDays: TRASH_RETENTION_DAYS };
  const db = getDb(dataDir);
  ensureTable(db);
  purgeExpiredAndTrim(db, uid);
  const allRows = db.prepare("SELECT id, kind, bank_id, bank_name, question_id, title, preview, deleted_at, expires_at FROM user_trash WHERE user_id = ? ORDER BY deleted_at DESC").all(uid);
  const counts = { all: allRows.length, note: 0, bank_reset: 0 };
  for (const r of allRows) { if (r.kind in counts) counts[r.kind]++; }
  const filtered = kind === "note" || kind === "bank_reset" ? allRows.filter((r) => r.kind === kind) : allRows;
  return {
    items: filtered.map((r) => ({
      id: r.id, kind: r.kind, bankId: r.bank_id, bankName: r.bank_name,
      questionId: r.question_id, title: r.title, preview: r.preview,
      deletedAt: r.deleted_at, expiresAt: r.expires_at
    })),
    counts,
    retentionDays: TRASH_RETENTION_DAYS
  };
};

export const restoreUserTrashItem = (dataDir, userStore, userId, trashId) => {
  const uid = String(userId || "").trim();
  const db = getDb(dataDir);
  ensureTable(db);
  const row = db.prepare("SELECT * FROM user_trash WHERE id = ? AND user_id = ?").get(String(trashId || ""), uid);
  if (!row) return { error: "回收站记录不存在或已过期" };
  let payload = {};
  try { payload = JSON.parse(row.payload_json || "{}"); } catch { payload = {}; }
  const bankExists = db.prepare("SELECT id FROM banks WHERE id = ?").get(row.bank_id);
  if (!bankExists) return { error: "原所属题库已被管理员删除，无法恢复到原题库" };

  if (row.kind === "note") {
    const cur = getBankProgressRaw(db, uid, row.bank_id) || {};
    const nextNotes = { ...(cur.notes && typeof cur.notes === "object" ? cur.notes : {}) };
    nextNotes[row.question_id] = String(payload.noteRaw || row.preview || "");
    const nextData = { ...cur, notes: nextNotes };
    userStore.saveBankProgress(uid, row.bank_id, nextData, null, { skipReload: true });
    db.prepare("DELETE FROM user_trash WHERE id = ? AND user_id = ?").run(row.id, uid);
    return { ok: true, kind: "note", bankId: row.bank_id, bankData: nextData, msg: "个人笔记已恢复到原题" };
  }
  if (row.kind === "bank_reset" && payload.bankData && typeof payload.bankData === "object") {
    userStore.saveBankProgress(uid, row.bank_id, payload.bankData, null, { skipReload: true });
    db.prepare("DELETE FROM user_trash WHERE id = ? AND user_id = ?").run(row.id, uid);
    return { ok: true, kind: "bank_reset", bankId: row.bank_id, bankData: payload.bankData, msg: `已恢复题库「${row.bank_name}」重置前的学习进度` };
  }
  return { error: "不支持的回收站记录类型" };
};

export const deleteUserTrashItem = (dataDir, userId, trashId) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const res = db.prepare("DELETE FROM user_trash WHERE id = ? AND user_id = ?").run(String(trashId || ""), String(userId || ""));
  if (!res.changes) return { error: "回收站记录不存在" };
  return { ok: true };
};

export const clearUserTrash = (dataDir, userId) => {
  const db = getDb(dataDir);
  ensureTable(db);
  const res = db.prepare("DELETE FROM user_trash WHERE user_id = ?").run(String(userId || ""));
  return { ok: true, removed: Number(res.changes || 0) };
};
