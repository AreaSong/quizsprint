import crypto from "node:crypto";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";

const ORG_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS org_units (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'class',
  parent_id TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_org_units_parent ON org_units(parent_id, sort_order, name);
CREATE INDEX IF NOT EXISTS idx_org_units_type ON org_units(type);

CREATE TABLE IF NOT EXISTS org_managers (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id),
  FOREIGN KEY (org_id) REFERENCES org_units(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_org_managers_user ON org_managers(user_id);

CREATE TABLE IF NOT EXISTS scoped_api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL DEFAULT '',
  scope_org_ids_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_scoped_keys_hash ON scoped_api_keys(key_hash);

CREATE TABLE IF NOT EXISTS user_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'system',
  category TEXT NOT NULL DEFAULT 'general',
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  sender_id TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  peer_id TEXT NOT NULL DEFAULT '',
  action_route TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_messages_inbox ON user_messages(user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_messages_user_time ON user_messages(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_messages_unread_kind ON user_messages(user_id, is_read, kind);
CREATE INDEX IF NOT EXISTS idx_user_messages_peer ON user_messages(user_id, peer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_message_blocks (
  blocker_id TEXT NOT NULL,
  blocked_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS api_key_audit_logs (
  id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL DEFAULT '',
  key_name TEXT NOT NULL DEFAULT '',
  key_tier TEXT NOT NULL DEFAULT '',
  key_prefix TEXT NOT NULL DEFAULT '',
  owner_user_id TEXT NOT NULL DEFAULT '',
  actor_identity TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  action_label TEXT NOT NULL DEFAULT '',
  status_code INTEGER NOT NULL DEFAULT 200,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  ip TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_key_audit_time ON api_key_audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_api_key_audit_key ON api_key_audit_logs(key_id, created_at);
CREATE INDEX IF NOT EXISTS idx_api_key_audit_owner_tier_time ON api_key_audit_logs(owner_user_id, key_tier, created_at);
CREATE INDEX IF NOT EXISTS idx_org_units_name ON org_units(name);
`;

const ORG_MIGRATIONS = [
  "ALTER TABLE org_units ADD COLUMN code TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE users ADD COLUMN org_id TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE invite_codes ADD COLUMN org_id TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exams ADD COLUMN target_org_ids_json TEXT NOT NULL DEFAULT '[]';",
  "ALTER TABLE exams ADD COLUMN created_by TEXT NOT NULL DEFAULT '';",
  "CREATE INDEX IF NOT EXISTS idx_users_org ON users(org_id);",
  "CREATE INDEX IF NOT EXISTS idx_users_org_created ON users(org_id, created_at DESC);",
  "ALTER TABLE user_progress ADD COLUMN mastered_count INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE user_progress ADD COLUMN wrong_count INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE user_progress ADD COLUMN notes_count INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE user_progress ADD COLUMN counts_synced INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE scoped_api_keys ADD COLUMN key_tier TEXT NOT NULL DEFAULT 'org';",
  "ALTER TABLE scoped_api_keys ADD COLUMN scopes_json TEXT NOT NULL DEFAULT '[]';",
  "ALTER TABLE scoped_api_keys ADD COLUMN allowed_methods_json TEXT NOT NULL DEFAULT '[\"*\"]';",
  "ALTER TABLE scoped_api_keys ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE scoped_api_keys ADD COLUMN created_by TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE scoped_api_keys ADD COLUMN expires_at TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE scoped_api_keys ADD COLUMN ip_allowlist_json TEXT NOT NULL DEFAULT '[]';",
  "ALTER TABLE scoped_api_keys ADD COLUMN rate_limit_rpm INTEGER NOT NULL DEFAULT 120;",
  "ALTER TABLE scoped_api_keys ADD COLUMN env_tag TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE scoped_api_keys ADD COLUMN rotated_from_hash TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE scoped_api_keys ADD COLUMN grace_until TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE scoped_api_keys ADD COLUMN hit_count INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE scoped_api_keys ADD COLUMN deny_403_count INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE scoped_api_keys ADD COLUMN last_status INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE scoped_api_keys ADD COLUMN last_route TEXT NOT NULL DEFAULT '';",
  "CREATE INDEX IF NOT EXISTS idx_scoped_keys_owner ON scoped_api_keys(owner_user_id);",
  "CREATE INDEX IF NOT EXISTS idx_scoped_keys_prev_hash ON scoped_api_keys(rotated_from_hash);",
  "ALTER TABLE user_sessions ADD COLUMN active_seconds INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE user_sessions ADD COLUMN last_activity TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE user_sessions ADD COLUMN last_activity_label TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE user_sessions ADD COLUMN activity_stats_json TEXT NOT NULL DEFAULT '{}';"
];

export const computeProgressCounts = (data = {}) => {
  const masteredCount = Array.isArray(data?.masteredIds) ? data.masteredIds.length : 0;
  const wrongCount = Array.isArray(data?.wrongIds) ? data.wrongIds.length : 0;
  const notesCount = data?.notes && typeof data.notes === "object"
    ? Object.values(data.notes).filter((v) => String(v || "").trim()).length
    : 0;
  return { masteredCount, wrongCount, notesCount };
};

export const ensureClassByName = (db, rawName, now = shanghaiNowIso()) => {
  const clean = String(rawName || "").trim().slice(0, 40);
  if (!clean) return "";
  const existing = db.prepare(
    "SELECT id FROM org_units WHERE name = ? AND type = 'class' ORDER BY CASE WHEN parent_id = '' THEN 0 ELSE 1 END, created_at ASC LIMIT 1"
  ).get(clean);
  if (existing) return existing.id;
  const anyMatch = db.prepare("SELECT id FROM org_units WHERE name = ? ORDER BY created_at ASC LIMIT 1").get(clean);
  if (anyMatch) return anyMatch.id;
  const id = `org_${crypto.randomUUID().slice(0, 8)}`;
  db.prepare(`
    INSERT INTO org_units (id, name, type, parent_id, sort_order, created_at, updated_at)
    VALUES (?, ?, 'class', '', 0, ?, ?)
  `).run(id, clean, now, now);
  return id;
};

/** 初始化组织架构表结构并自动迁移历史纯文本班级字段 */
export const initOrgSchema = (db, withTx) => {
  db.exec(ORG_SCHEMA_SQL);
  for (const sql of ORG_MIGRATIONS) {
    try { db.exec(sql); } catch { /* 列或索引已存在 */ }
  }
  if (db.prepare("SELECT 1 FROM kv_store WHERE key = 'migration_org_legacy_v1'").get()) return;
  const now = shanghaiNowIso();
  const pendingUsers = db.prepare("SELECT DISTINCT group_name FROM users WHERE org_id = '' AND group_name != ''").all();
  const pendingInvites = db.prepare("SELECT DISTINCT group_name FROM invite_codes WHERE org_id = '' AND group_name != ''").all();
  const names = [...new Set([...pendingUsers, ...pendingInvites].map((r) => String(r.group_name || "").trim()).filter(Boolean))];
  if (names.length) {
    withTx(db, () => {
      for (const name of names) {
        const orgId = ensureClassByName(db, name, now);
        db.prepare("UPDATE users SET org_id = ? WHERE org_id = '' AND group_name = ?").run(orgId, name);
        db.prepare("UPDATE invite_codes SET org_id = ? WHERE org_id = '' AND group_name = ?").run(orgId, name);
      }
    });
  }
  const legacyExams = db.prepare("SELECT id, target_groups_json FROM exams WHERE target_groups_json != '[]' AND target_org_ids_json = '[]'").all();
  if (legacyExams.length) {
    withTx(db, () => {
      for (const ex of legacyExams) {
        let groups = [];
        try { groups = JSON.parse(ex.target_groups_json || "[]"); } catch { groups = []; }
        const orgIds = groups.map((g) => ensureClassByName(db, g, now)).filter(Boolean);
        if (orgIds.length) {
          db.prepare("UPDATE exams SET target_org_ids_json = ? WHERE id = ?").run(JSON.stringify([...new Set(orgIds)]), ex.id);
        }
      }
    });
  }
  const unsyncedProg = db.prepare("SELECT user_id, bank_id, data_json FROM user_progress WHERE counts_synced = 0").all();
  if (unsyncedProg.length) {
    const upd = db.prepare("UPDATE user_progress SET mastered_count = ?, wrong_count = ?, notes_count = ?, counts_synced = 1 WHERE user_id = ? AND bank_id = ?");
    withTx(db, () => {
      for (const r of unsyncedProg) {
        let parsed = {};
        try { parsed = JSON.parse(r.data_json || "{}"); } catch { parsed = {}; }
        const c = computeProgressCounts(parsed);
        upd.run(c.masteredCount, c.wrongCount, c.notesCount, r.user_id, r.bank_id);
      }
    });
  }
  db.prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES ('migration_org_legacy_v1', '1')").run();
};
