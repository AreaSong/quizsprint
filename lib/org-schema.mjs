import crypto from "node:crypto";
import { shanghaiNowIso } from "./shanghai-time.mjs";

const ORG_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS org_units (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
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
`;

const ORG_MIGRATIONS = [
  "ALTER TABLE users ADD COLUMN org_id TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE invite_codes ADD COLUMN org_id TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exams ADD COLUMN target_org_ids_json TEXT NOT NULL DEFAULT '[]';",
  "ALTER TABLE exams ADD COLUMN created_by TEXT NOT NULL DEFAULT '';",
  "CREATE INDEX IF NOT EXISTS idx_users_org ON users(org_id);"
];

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
};
