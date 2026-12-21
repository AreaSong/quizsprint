import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrateLegacyJsonIfNeeded } from "./db-legacy-migrate.mjs";
import { initOrgSchema } from "../stores/org-schema.mjs";
import { cleanupSecurityTablesSql, initSecuritySchema } from "../stores/security-schema.mjs";
import { formatShanghaiIso, migrateStoredTimesToShanghai, shanghaiNowIso } from "./shanghai-time.mjs";

const dbCache = new Map();

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS subjects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  term TEXT NOT NULL DEFAULT '',
  exam_date TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_nodes (
  id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  code TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_catalog_parent ON catalog_nodes(parent_id, sort_order);

CREATE TABLE IF NOT EXISTS banks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT '默认分组',
  password TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  bank_id TEXT NOT NULL,
  no TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  norm_title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '0',
  options_json TEXT NOT NULL DEFAULT '[]',
  answers_json TEXT NOT NULL DEFAULT '[]',
  analysis TEXT NOT NULL DEFAULT '',
  chapter TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL DEFAULT '中等',
  images_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (bank_id) REFERENCES banks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_questions_bank ON questions(bank_id);
CREATE INDEX IF NOT EXISTS idx_questions_norm ON questions(bank_id, norm_title);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student',
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_progress (
  user_id TEXT NOT NULL,
  bank_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, bank_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_daily_stats (
  user_id TEXT NOT NULL,
  stat_date TEXT NOT NULL,
  answered INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, stat_date),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS exams (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  bank_id TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL,
  pass_score INTEGER NOT NULL,
  access_code TEXT NOT NULL DEFAULT '',
  max_tab_switches INTEGER NOT NULL DEFAULT 3,
  disable_copy INTEGER NOT NULL DEFAULT 0,
  multi_partial_score INTEGER NOT NULL DEFAULT 0,
  fill_partial_score INTEGER NOT NULL DEFAULT 0,
  question_ids_json TEXT NOT NULL,
  questions_snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_submissions (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  student_name TEXT NOT NULL,
  student_no TEXT NOT NULL DEFAULT '',
  score REAL NOT NULL,
  passed INTEGER NOT NULL,
  correct_count INTEGER NOT NULL,
  total_count INTEGER NOT NULL,
  tab_switches INTEGER NOT NULL DEFAULT 0,
  used_seconds INTEGER NOT NULL DEFAULT 0,
  submitted_at TEXT NOT NULL,
  details_json TEXT NOT NULL,
  FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_subs_exam ON exam_submissions(exam_id);

CREATE TABLE IF NOT EXISTS kv_store (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS question_wrong_stats (
  bank_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  wrong_count INTEGER NOT NULL DEFAULT 0,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (bank_id, question_id)
);
`;

export const withTx = (db, fn) => {
  // WAL 模式下使用 BEGIN IMMEDIATE 提前获取写锁并遵循 busy_timeout，避免并发读升写死锁直抛 SQLITE_BUSY
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
};

const POST_MIGRATION_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_banks_subject ON banks(subject_id);
CREATE INDEX IF NOT EXISTS idx_questions_bank_type_chap ON questions(bank_id, type, chapter);
CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username));
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_progress_bank ON user_progress(bank_id);
CREATE INDEX IF NOT EXISTS idx_user_daily_stats_date ON user_daily_stats(stat_date, user_id);
CREATE INDEX IF NOT EXISTS idx_subs_user ON exam_submissions(user_id);
CREATE INDEX IF NOT EXISTS idx_subs_exam_user ON exam_submissions(exam_id, user_id);
CREATE INDEX IF NOT EXISTS idx_subs_exam_time ON exam_submissions(exam_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_subs_user_time ON exam_submissions(user_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_exams_created ON exams(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wrong_stats_rank ON question_wrong_stats(wrong_count DESC);
CREATE INDEX IF NOT EXISTS idx_wrong_stats_rank_updated ON question_wrong_stats(wrong_count DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_wrong_stats_qid ON question_wrong_stats(question_id);
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  actor_role TEXT NOT NULL DEFAULT 'admin',
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
CREATE TABLE IF NOT EXISTS login_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  nickname TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'student',
  ip TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'success',
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_logs_created ON login_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_login_logs_user ON login_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_login_logs_user_status_time ON login_logs(user_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_login_logs_user_status ON login_logs(LOWER(username), status, created_at);
CREATE INDEX IF NOT EXISTS idx_login_logs_status_time ON login_logs(status, created_at);
CREATE TABLE IF NOT EXISTS exam_sessions (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  student_key TEXT NOT NULL,
  student_name TEXT NOT NULL DEFAULT '',
  student_no TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  draft_answers_json TEXT NOT NULL DEFAULT '{}',
  tab_switches INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_exam_sessions_lookup ON exam_sessions(exam_id, student_key, status);
CREATE INDEX IF NOT EXISTS idx_exam_sessions_user_status ON exam_sessions(user_id, status, updated_at DESC);
`;

export const getDb = (dataDir) => {
  const resolved = path.resolve(dataDir);
  if (dbCache.has(resolved)) return dbCache.get(resolved);
  fs.mkdirSync(resolved, { recursive: true });
  const dbPath = path.join(resolved, "question-bank.db");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 8000;");
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA temp_store = MEMORY;");
    db.exec("PRAGMA cache_size = -16384;");
    db.exec("PRAGMA wal_autocheckpoint = 1000;");
    db.exec("PRAGMA mmap_size = 67108864;");
  } catch { /* 外部工具占用或受限环境跳过可选调优 */ }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA_SQL);
  const migrations = [
    "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'student';",
    "ALTER TABLE exams ADD COLUMN start_time TEXT NOT NULL DEFAULT '';",
    "ALTER TABLE exams ADD COLUMN end_time TEXT NOT NULL DEFAULT '';",
    "ALTER TABLE exams ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE exams ADD COLUMN show_answer_after_submit INTEGER NOT NULL DEFAULT 1;",
    "ALTER TABLE exams ADD COLUMN question_scores_json TEXT NOT NULL DEFAULT '{}';",
    "ALTER TABLE exams ADD COLUMN total_score REAL NOT NULL DEFAULT 100;",
    "ALTER TABLE exam_submissions ADD COLUMN user_id TEXT NOT NULL DEFAULT '';",
    "ALTER TABLE exam_submissions ADD COLUMN manual_graded INTEGER NOT NULL DEFAULT 1;",
    "ALTER TABLE banks ADD COLUMN subject_id TEXT NOT NULL DEFAULT '';",
    "ALTER TABLE banks ADD COLUMN category TEXT NOT NULL DEFAULT 'theory';",
    "ALTER TABLE questions ADD COLUMN answer_images_json TEXT NOT NULL DEFAULT '[]';",
    "ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;",
    "ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE users ADD COLUMN hide_leaderboard INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE user_daily_stats ADD COLUMN practice_seconds INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE user_daily_stats ADD COLUMN recite_seconds INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE user_daily_stats ADD COLUMN exam_seconds INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE user_daily_stats ADD COLUMN search_seconds INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE user_daily_stats ADD COLUMN active_sessions INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE users ADD COLUMN exclude_from_ranking INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT '';",
    "ALTER TABLE users ADD COLUMN daily_goal_json TEXT NOT NULL DEFAULT '{}';",
    "ALTER TABLE users ADD COLUMN group_name TEXT NOT NULL DEFAULT '';",
    "ALTER TABLE user_progress ADD COLUMN study_seconds INTEGER NOT NULL DEFAULT 0;",
    "ALTER TABLE user_progress ADD COLUMN last_studied_at TEXT NOT NULL DEFAULT '';",
    "ALTER TABLE exams ADD COLUMN target_groups_json TEXT NOT NULL DEFAULT '[]';",
    "ALTER TABLE users ADD COLUMN preferences_json TEXT NOT NULL DEFAULT '{}';",
    "ALTER TABLE users ADD COLUMN eggs_json TEXT NOT NULL DEFAULT '{}';",
    "ALTER TABLE subjects ADD COLUMN catalog_node_id TEXT NOT NULL DEFAULT '';",
    "ALTER TABLE subjects ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public';"
  ];
  for (const sql of migrations) {
    try { db.exec(sql); } catch { /* 列已存在 */ }
  }
  db.exec(POST_MIGRATION_INDEXES_SQL);
  initSecuritySchema(db);
  initOrgSchema(db, withTx);
  // 一次性幂等升级：将登录轨迹与密钥审计时间索引统一为升序，使 ORDER BY created_at DESC, rowid DESC 直接逆序命中零临时排序
  if (!db.prepare("SELECT 1 FROM kv_store WHERE key = 'migration_asc_time_indexes_v1'").get()) {
    withTx(db, () => {
      db.exec(`
        DROP INDEX IF EXISTS idx_login_logs_created; CREATE INDEX idx_login_logs_created ON login_logs(created_at);
        DROP INDEX IF EXISTS idx_login_logs_user; CREATE INDEX idx_login_logs_user ON login_logs(user_id, created_at);
        DROP INDEX IF EXISTS idx_login_logs_user_status_time; CREATE INDEX idx_login_logs_user_status_time ON login_logs(user_id, status, created_at);
        DROP INDEX IF EXISTS idx_login_logs_user_status; CREATE INDEX idx_login_logs_user_status ON login_logs(LOWER(username), status, created_at);
        DROP INDEX IF EXISTS idx_login_logs_status_time; CREATE INDEX idx_login_logs_status_time ON login_logs(status, created_at);
        DROP INDEX IF EXISTS idx_login_logs_ip; CREATE INDEX idx_login_logs_ip ON login_logs(ip, created_at);
        DROP INDEX IF EXISTS idx_login_logs_dev; CREATE INDEX idx_login_logs_dev ON login_logs(device_id, created_at);
        DROP INDEX IF EXISTS idx_login_logs_session; CREATE INDEX idx_login_logs_session ON login_logs(session_id, created_at);
        DROP INDEX IF EXISTS idx_api_key_audit_time; CREATE INDEX idx_api_key_audit_time ON api_key_audit_logs(created_at);
        DROP INDEX IF EXISTS idx_api_key_audit_key; CREATE INDEX idx_api_key_audit_key ON api_key_audit_logs(key_id, created_at);
        DROP INDEX IF EXISTS idx_api_key_audit_owner_tier_time; CREATE INDEX idx_api_key_audit_owner_tier_time ON api_key_audit_logs(owner_user_id, key_tier, created_at);
      `);
      db.prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES ('migration_asc_time_indexes_v1', '1')").run();
    });
  }
  migrateLegacyJsonIfNeeded(db, resolved, withTx);
  migrateStoredTimesToShanghai(db);
  // 一次性将历史 data_json 中的 studySeconds 回填到独立数值列（完成后记入 kv_store 避免每次重启全表扫描）
  const studyMigrated = db.prepare("SELECT 1 FROM kv_store WHERE key = 'migration_study_seconds_v1'").get();
  if (!studyMigrated) {
    const legacyStudyRows = db.prepare("SELECT user_id, bank_id, data_json FROM user_progress WHERE study_seconds = 0 AND data_json LIKE '%studySeconds%'").all();
    withTx(db, () => {
      if (legacyStudyRows.length) {
        const syncStmt = db.prepare("UPDATE user_progress SET study_seconds = ?, last_studied_at = ? WHERE user_id = ? AND bank_id = ?");
        for (const r of legacyStudyRows) {
          try {
            const d = JSON.parse(r.data_json || "{}");
            const sec = Math.max(0, Math.trunc(Number(d.studySeconds || 0)));
            const last = String(d.lastStudiedAt || "");
            if (sec > 0 || last) syncStmt.run(sec, last, r.user_id, r.bank_id);
          } catch { /* ignore */ }
        }
      }
      db.prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES ('migration_study_seconds_v1', '1')").run();
    });
  }
  // AI 配置已改为仅保存在浏览器本地，启动时自动清除旧版本遗留的 ai_config
  db.prepare("DELETE FROM kv_store WHERE key = 'ai_config'").run();
  try { db.exec("PRAGMA user_version = 4;"); } catch { /* ignore */ }
  dbCache.set(resolved, db);
  return db;
};

/** 优雅关闭全部已打开的 SQLite 连接并执行 WAL 刷盘 */
export const closeAllDbs = () => {
  for (const [key, db] of dbCache.entries()) {
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignore */ }
    try { db.close(); } catch { /* ignore */ }
    dbCache.delete(key);
  }
};

const listUploadFiles = (uploadsDir) => {
  if (!uploadsDir || !fs.existsSync(uploadsDir)) return [];
  return fs.readdirSync(uploadsDir).filter((name) => {
    const full = path.join(uploadsDir, name);
    return fs.statSync(full).isFile();
  });
};

export const getDatabaseStats = (dataDir, uploadsDir = "") => {
  const db = getDb(dataDir);
  const resolved = path.resolve(dataDir);
  const dbPath = path.join(resolved, "question-bank.db");
  const dbSizeBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  const preRestorePath = path.join(resolved, "question-bank.pre-restore.db");
  let preRestoreSnapshot = null;
  try {
    const preSt = fs.lstatSync(preRestorePath, { throwIfNoEntry: false });
    if (preSt && !preSt.isSymbolicLink() && preSt.isFile()) {
      preRestoreSnapshot = { name: "question-bank.pre-restore.db", sizeBytes: preSt.size, createdAt: formatShanghaiIso(preSt.mtime) };
    }
  } catch { /* ignore */ }
  const modeRow = db.prepare("PRAGMA journal_mode;").get();
  const verRow = db.prepare("PRAGMA user_version;").get();
  const countOf = (tbl) => Number(db.prepare(`SELECT COUNT(*) AS cnt FROM ${tbl}`).get().cnt);
  return {
    dbSizeBytes,
    schemaVersion: Number(verRow?.user_version || 0),
    journalMode: String(modeRow?.journal_mode || "unknown").toUpperCase(),
    counts: {
      banks: countOf("banks"),
      questions: countOf("questions"),
      users: countOf("users"),
      exams: countOf("exams"),
      submissions: countOf("exam_submissions"),
      wrongStats: countOf("question_wrong_stats")
    },
    uploadCount: listUploadFiles(uploadsDir).length,
    preRestoreSnapshot
  };
};

export const createBackupBuffer = (dataDir) => {
  const db = getDb(dataDir);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "quizsprint-backup-"));
  const tmpFile = path.join(work, "snapshot.db");
  try {
    // 直接读取主文件可能漏掉尚在 WAL 中的已提交事务。
    db.prepare("VACUUM INTO ?").run(tmpFile);
    return fs.readFileSync(tmpFile);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
};

export const collectReferencedUploads = (db) => {
  const usedFiles = new Set();
  const collectUploadsFromText = (text) => {
    for (const m of String(text || "").matchAll(/\/uploads\/([^/?#"\s)'\\]+)/g)) {
      usedFiles.add(m[1]);
    }
  };
  for (const r of db.prepare("SELECT images_json, answer_images_json, options_json, title, analysis, answers_json FROM questions").all()) {
    collectUploadsFromText(`${r.images_json}\n${r.answer_images_json}\n${r.options_json}\n${r.title}\n${r.analysis}\n${r.answers_json}`);
  }
  for (const r of db.prepare("SELECT value_json FROM kv_store").all()) {
    collectUploadsFromText(r.value_json);
  }
  for (const r of db.prepare("SELECT questions_snapshot_json FROM exams").all()) {
    collectUploadsFromText(r.questions_snapshot_json);
  }
  for (const r of db.prepare("SELECT details_json FROM exam_submissions").all()) {
    collectUploadsFromText(r.details_json);
  }
  for (const r of db.prepare("SELECT avatar FROM users WHERE avatar != ''").all()) {
    collectUploadsFromText(r.avatar);
  }

  return usedFiles;
};

export const maintainDatabase = (dataDir, uploadsDir = "", { graceMs = process.env.NODE_ENV === "test" ? 0 : 60 * 60 * 1000 } = {}) => {
  const db = getDb(dataDir);
  const dbPath = path.join(path.resolve(dataDir), "question-bank.db");
  const beforeSizeBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;

  let removedProgress = 0;
  let removedWrongStats = 0;
  withTx(db, () => {
    removedProgress = db.prepare("DELETE FROM user_progress WHERE bank_id NOT IN (SELECT id FROM banks)").run().changes;
    removedWrongStats = db.prepare(`
      DELETE FROM question_wrong_stats
      WHERE bank_id NOT IN (SELECT id FROM banks)
         OR question_id NOT IN (SELECT id FROM questions)
    `).run().changes;
    cleanupSecurityTablesSql(db, shanghaiNowIso());
  });

  const usedFiles = collectReferencedUploads(db);

  let removedImages = 0;
  const recentGraceMs = graceMs > 0 ? Date.now() - graceMs : 0;
  for (const name of listUploadFiles(uploadsDir)) {
    if (!usedFiles.has(name)) {
      const full = path.join(uploadsDir, name);
      try {
        if (recentGraceMs > 0 && fs.statSync(full).mtimeMs > recentGraceMs) continue;
      } catch { continue; }
      fs.unlinkSync(full);
      removedImages += 1;
    }
  }

  try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignore */ }
  db.exec("VACUUM;");
  const stats = getDatabaseStats(dataDir, uploadsDir);
  return {
    beforeSizeBytes,
    afterSizeBytes: stats.dbSizeBytes,
    removedProgress,
    removedWrongStats,
    removedImages,
    stats
  };
};
