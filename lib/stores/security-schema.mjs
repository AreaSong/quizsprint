/** 安全治理、IP 智能解析、活跃会话、设备锁与多邀请码数据库结构初始化 */

const SECURITY_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS ip_geo_cache (
  ip TEXT PRIMARY KEY,
  ip_version TEXT NOT NULL DEFAULT '',
  net_type TEXT NOT NULL DEFAULT 'public',
  country TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  isp TEXT NOT NULL DEFAULT '',
  org TEXT NOT NULL DEFAULT '',
  is_proxy INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ip_rules (
  id TEXT PRIMARY KEY,
  rule_type TEXT NOT NULL DEFAULT 'blacklist',
  cidr TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  hit_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ip_rules_type ON ip_rules(rule_type, created_at DESC);

CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warn',
  ip TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  net_type TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  device_id TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sec_events_created ON security_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sec_events_type ON security_events(event_type, created_at DESC);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'student',
  device_id TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  device_model TEXT NOT NULL DEFAULT '',
  os_detail TEXT NOT NULL DEFAULT '',
  browser_detail TEXT NOT NULL DEFAULT '',
  device_summary TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  net_type TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  client_meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id, revoked, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS user_trusted_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  os_detail TEXT NOT NULL DEFAULT '',
  last_ip TEXT NOT NULL DEFAULT '',
  trusted INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE(user_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_trusted_dev_user ON user_trusted_devices(user_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS invite_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  group_name TEXT NOT NULL DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 0,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invite_codes_created ON invite_codes(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invite_codes_lower ON invite_codes(LOWER(code));

CREATE TABLE IF NOT EXISTS watermark_traces (
  trace_id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL DEFAULT '',
  exam_title TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  nickname TEXT NOT NULL DEFAULT '',
  student_name TEXT NOT NULL DEFAULT '',
  student_no TEXT NOT NULL DEFAULT '',
  org_label TEXT NOT NULL DEFAULT '',
  device_id TEXT NOT NULL DEFAULT '',
  device_summary TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  ip_location TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wm_traces_exam ON watermark_traces(exam_id, created_at DESC);

CREATE TABLE IF NOT EXISTS device_profiles (
  device_id TEXT PRIMARY KEY,
  hardware_hash TEXT NOT NULL DEFAULT '',
  similar_hash TEXT NOT NULL DEFAULT '',
  primary_model TEXT NOT NULL DEFAULT '',
  brand TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  confidence TEXT NOT NULL DEFAULT '中',
  candidates_json TEXT NOT NULL DEFAULT '[]',
  specs_json TEXT NOT NULL DEFAULT '{}',
  risk_note TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'ai_paste',
  hardware_snapshot_json TEXT NOT NULL DEFAULT '{}',
  recorded_by TEXT NOT NULL DEFAULT '',
  trust_level TEXT NOT NULL DEFAULT '',
  admin_note TEXT NOT NULL DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 0,
  verified_by TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL DEFAULT '',
  prompt_version TEXT NOT NULL DEFAULT '',
  history_json TEXT NOT NULL DEFAULT '[]',
  recorded_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dev_profiles_hw ON device_profiles(hardware_hash, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_dev_profiles_sim ON device_profiles(similar_hash, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_dev_profiles_updated ON device_profiles(updated_at DESC);

CREATE TABLE IF NOT EXISTS user_passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key_pem TEXT NOT NULL,
  alg INTEGER NOT NULL DEFAULT -7,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports_json TEXT NOT NULL DEFAULT '[]',
  name TEXT NOT NULL DEFAULT '',
  aaguid TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_passkeys_user ON user_passkeys(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_oauth_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_uid TEXT NOT NULL,
  provider_username TEXT NOT NULL DEFAULT '',
  provider_name TEXT NOT NULL DEFAULT '',
  provider_email TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL DEFAULT '',
  UNIQUE(provider, provider_uid)
);
CREATE INDEX IF NOT EXISTS idx_oauth_id_user ON user_oauth_identities(user_id, provider);
CREATE INDEX IF NOT EXISTS idx_oauth_id_email ON user_oauth_identities(LOWER(provider_email));
CREATE INDEX IF NOT EXISTS idx_oauth_id_uname ON user_oauth_identities(LOWER(provider_username));

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_challenges_exp ON auth_challenges(expires_at);

CREATE TABLE IF NOT EXISTS org_permission_requests (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  invite_id TEXT NOT NULL DEFAULT '',
  org_id TEXT NOT NULL DEFAULT '',
  grant_role TEXT NOT NULL DEFAULT 'member',
  requester_user_id TEXT NOT NULL DEFAULT '',
  target_user_id TEXT NOT NULL,
  approver_user_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT NOT NULL DEFAULT '',
  review_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  decided_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_org_perm_req_status ON org_permission_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_org_perm_req_target ON org_permission_requests(target_user_id, status);
CREATE INDEX IF NOT EXISTS idx_org_perm_req_org ON org_permission_requests(org_id, status);

CREATE TABLE IF NOT EXISTS org_subjects (
  org_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_org_subjects_sub ON org_subjects(subject_id);

CREATE TABLE IF NOT EXISTS user_subjects (
  user_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'invite',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, subject_id)
);
CREATE INDEX IF NOT EXISTS idx_user_subjects_sub ON user_subjects(subject_id);

CREATE TABLE IF NOT EXISTS subject_managers (
  subject_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (subject_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_subject_managers_user ON subject_managers(user_id);
`;

const SECURITY_COLUMN_MIGRATIONS = [
  "ALTER TABLE login_logs ADD COLUMN ip_version TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE login_logs ADD COLUMN net_type TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE login_logs ADD COLUMN device_type TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE login_logs ADD COLUMN device_model TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE login_logs ADD COLUMN os_detail TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE login_logs ADD COLUMN browser_detail TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE login_logs ADD COLUMN device_id TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE login_logs ADD COLUMN client_meta_json TEXT NOT NULL DEFAULT '{}';",
  "ALTER TABLE login_logs ADD COLUMN risk_flags_json TEXT NOT NULL DEFAULT '[]';",
  "ALTER TABLE login_logs ADD COLUMN session_id TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE users ADD COLUMN locked_until TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE users ADD COLUMN totp_secret TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT -1;",
  "ALTER TABLE users ADD COLUMN has_password INTEGER NOT NULL DEFAULT 1;",
  "ALTER TABLE users ADD COLUMN student_no TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE invite_codes ADD COLUMN grant_role TEXT NOT NULL DEFAULT 'member';",
  "ALTER TABLE invite_codes ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE invite_codes ADD COLUMN subject_ids_json TEXT NOT NULL DEFAULT '[]';",
  "ALTER TABLE invite_codes ADD COLUMN created_by TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE subjects ADD COLUMN code TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exams ADD COLUMN allowed_ips_json TEXT NOT NULL DEFAULT '[]';",
  "ALTER TABLE exams ADD COLUMN allowed_devices_json TEXT NOT NULL DEFAULT '[]';",
  "ALTER TABLE exams ADD COLUMN enable_watermark INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE exams ADD COLUMN require_fullscreen INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE exams ADD COLUMN device_mode TEXT NOT NULL DEFAULT 'single_kick';",
  "ALTER TABLE exams ADD COLUMN review_policy TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exams ADD COLUMN allow_student_export INTEGER NOT NULL DEFAULT 1;",
  "ALTER TABLE exam_sessions ADD COLUMN start_ip TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_sessions ADD COLUMN device_id TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_sessions ADD COLUMN device_summary TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_sessions ADD COLUMN client_token TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_sessions ADD COLUMN active_device TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_sessions ADD COLUMN takeover_at TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_submissions ADD COLUMN start_ip TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_submissions ADD COLUMN submit_ip TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_submissions ADD COLUMN ip_location TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_submissions ADD COLUMN device_id TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_submissions ADD COLUMN device_summary TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE exam_submissions ADD COLUMN risk_flags_json TEXT NOT NULL DEFAULT '[]';",
  "ALTER TABLE device_profiles ADD COLUMN trust_level TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE device_profiles ADD COLUMN admin_note TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE device_profiles ADD COLUMN verified INTEGER NOT NULL DEFAULT 0;",
  "ALTER TABLE device_profiles ADD COLUMN verified_by TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE device_profiles ADD COLUMN verified_at TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE device_profiles ADD COLUMN prompt_version TEXT NOT NULL DEFAULT '';",
  "ALTER TABLE device_profiles ADD COLUMN history_json TEXT NOT NULL DEFAULT '[]';"
];

export const initSecuritySchema = (db) => {
  db.exec(SECURITY_TABLES_SQL);
  for (const sql of SECURITY_COLUMN_MIGRATIONS) {
    try { db.exec(sql); } catch { /* 列已存在 */ }
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_login_logs_ip ON login_logs(ip, created_at);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_login_logs_dev ON login_logs(device_id, created_at);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_login_logs_session ON login_logs(session_id, created_at);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_user_sessions_active ON user_sessions(revoked, last_seen_at DESC);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at, revoked, user_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_user_sessions_device ON user_sessions(device_id, revoked, last_seen_at DESC);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_subs_exam_ip ON exam_submissions(exam_id, submit_ip);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_dev_profiles_trust ON device_profiles(trust_level);");
  try {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_sessions_active_key ON exam_sessions(exam_id, student_key) WHERE status = 'active';");
  } catch { /* 旧库若残留重复 active 行则跳过，待后续自然结束 */ }
  try {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_student_no ON users(LOWER(student_no)) WHERE student_no != '';");
  } catch { /* 旧库若残留重复学号则跳过 */ }
  try {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_subjects_code ON subjects(LOWER(code)) WHERE code != '';");
  } catch { /* 旧库若残留重复学科号则跳过 */ }
};

export const cleanupSecurityTablesSql = (db, nowIso, nowMs = Date.now()) => {
  try {
    db.prepare(`
      DELETE FROM user_sessions
      WHERE revoked = 1 OR expires_at <= ?
         OR (user_id != '__admin_password__' AND user_id NOT IN (SELECT id FROM users))
    `).run(nowIso);
    db.prepare("DELETE FROM ip_rules WHERE expires_at != '' AND expires_at <= ?").run(nowIso);
    db.prepare("DELETE FROM ip_geo_cache WHERE expires_at > 0 AND expires_at <= ?").run(nowMs);
    db.prepare("DELETE FROM user_trusted_devices WHERE user_id NOT IN (SELECT id FROM users)").run();
    db.prepare("DELETE FROM user_passkeys WHERE user_id NOT IN (SELECT id FROM users)").run();
    db.prepare("DELETE FROM user_oauth_identities WHERE user_id NOT IN (SELECT id FROM users)").run();
    db.prepare("DELETE FROM auth_challenges WHERE expires_at <= ?").run(nowMs);
    db.prepare("DELETE FROM org_permission_requests WHERE target_user_id NOT IN (SELECT id FROM users)").run();
    db.prepare("DELETE FROM user_subjects WHERE user_id NOT IN (SELECT id FROM users)").run();
    db.prepare("DELETE FROM org_subjects WHERE org_id NOT IN (SELECT id FROM org_units)").run();
    db.prepare("DELETE FROM subject_managers WHERE user_id NOT IN (SELECT id FROM users) OR subject_id NOT IN (SELECT id FROM subjects)").run();
  } catch { /* ignore */ }
};
