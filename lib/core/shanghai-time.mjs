const OFFSET_MS = 8 * 60 * 60 * 1000;
const UTC_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const TIME_COLUMNS = [
  ["subjects", "created_at"],
  ["subjects", "updated_at"],
  ["banks", "created_at"],
  ["banks", "updated_at"],
  ["questions", "updated_at"],
  ["users", "created_at"],
  ["user_progress", "updated_at"],
  ["exams", "created_at"],
  ["exams", "start_time"],
  ["exams", "end_time"],
  ["exam_sessions", "expires_at"],
  ["exam_submissions", "submitted_at"],
  ["invite_codes", "expires_at"],
  ["question_wrong_stats", "updated_at"],
  ["login_logs", "created_at"],
  ["audit_logs", "created_at"]
];

const asDate = (input) => (input instanceof Date ? input : new Date(input));

/** 固定 +08:00。中国自 1991 年起无夏令时，不依赖操作系统时区。空值保持空白，避免缺字段被显示成当前时间。 */
export const formatShanghaiIso = (input) => {
  if (input == null || input === "") return "";
  const date = asDate(input);
  if (Number.isNaN(date.getTime())) return "";
  const shifted = new Date(date.getTime() + OFFSET_MS).toISOString();
  return `${shifted.slice(0, -1)}+08:00`;
};

export const formatShanghaiDate = (input) => formatShanghaiIso(input).slice(0, 10);

export const formatShanghaiDateTime = (input) => {
  const iso = formatShanghaiIso(input);
  return iso ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}` : "";
};

export const formatShanghaiStamp = (input) => {
  const iso = formatShanghaiIso(input);
  if (!iso) return "";
  return `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 23).replace(/[:.]/g, "")}`;
};

export const shanghaiNowIso = () => formatShanghaiIso(new Date());
export const shanghaiToday = () => formatShanghaiDate(new Date());
export const shanghaiDayCompact = () => shanghaiToday().replace(/-/g, "");

export const shanghaiRecentDates = (count, end = new Date()) => {
  const noon = Date.parse(`${formatShanghaiDate(end)}T12:00:00+08:00`);
  const days = [];
  for (let i = count - 1; i >= 0; i -= 1) days.push(formatShanghaiDate(new Date(noon - i * 86400000)));
  return days;
};

export const toShanghaiInstant = (value) => {
  const text = String(value || "").trim();
  if (!UTC_INSTANT_RE.test(text)) return text;
  return formatShanghaiIso(text) || text;
};

const convertColumn = (db, table, column) => {
  const rows = db.prepare(`SELECT rowid AS rid, ${column} AS val FROM ${table} WHERE ${column} LIKE '%Z'`).all();
  const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
  for (const row of rows) {
    const next = toShanghaiInstant(row.val);
    if (next !== row.val) update.run(next, row.rid);
  }
};

const convertContentUpdates = (db) => {
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = 'content_updates'").get();
  if (!row) return;
  let items;
  try { items = JSON.parse(row.value_json); } catch { return; }
  if (!Array.isArray(items)) return;
  let changed = false;
  for (const item of items) {
    const next = toShanghaiInstant(item?.createdAt);
    if (!item || next === item.createdAt) continue;
    item.createdAt = next;
    item.date = formatShanghaiDate(next);
    changed = true;
  }
  if (changed) {
    db.prepare("UPDATE kv_store SET value_json = ? WHERE key = 'content_updates'").run(JSON.stringify(items));
  }
};

/** 把历史 UTC 瞬时改写成 +08:00。只跑一次，已是东八区的值不会再加 8 小时。 */
export const migrateStoredTimesToShanghai = (db) => {
  if (db.prepare("SELECT 1 AS ok FROM kv_store WHERE key = 'shanghai_time_v1'").get()) return;
  db.exec("BEGIN");
  try {
    for (const [table, column] of TIME_COLUMNS) convertColumn(db, table, column);
    convertContentUpdates(db);
    db.prepare("INSERT INTO kv_store (key, value_json) VALUES ('shanghai_time_v1', '1')").run();
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
};
