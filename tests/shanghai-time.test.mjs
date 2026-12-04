import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getDb } from "../lib/core/db.mjs";
import {
  formatShanghaiDate,
  formatShanghaiDateTime,
  formatShanghaiIso,
  migrateStoredTimesToShanghai,
  shanghaiRecentDates
} from "../lib/core/shanghai-time.mjs";

test("东八区时间把 UTC 瞬时换算成 +08:00", () => {
  const instant = new Date("2026-11-28T11:18:20.391Z");
  assert.equal(formatShanghaiIso(instant), "2026-11-28T19:18:20.391+08:00");
  assert.equal(formatShanghaiDate(instant), "2026-11-28");
  assert.equal(formatShanghaiDateTime(instant), "2026-11-28 19:18:20");
});

test("北京时间 0 点到 8 点对应前一日的 UTC 日期", () => {
  const instant = new Date("2026-11-28T16:30:00.000Z");
  assert.equal(formatShanghaiDate(instant), "2026-11-29");
  assert.equal(formatShanghaiDateTime(instant), "2026-11-29 00:30:00");
});

test("最近日期按东八区日历倒推且包含当天", () => {
  const days = shanghaiRecentDates(3, new Date("2026-11-28T16:30:00.000Z"));
  assert.deepEqual(days, ["2026-11-27", "2026-11-28", "2026-11-29"]);
});

test("历史 UTC 时间戳改写成东八区后不会再加 8 小时", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-tz-"));
  const db = getDb(dir);
  db.prepare("DELETE FROM kv_store WHERE key = 'shanghai_time_v1'").run();
  db.prepare(`
    INSERT INTO users (id, username, nickname, role, salt, password_hash, created_at)
    VALUES ('u_tz', 'tzuser', 'tz', 'student', 's', 'h', '2026-11-28T11:18:20.391Z')
  `).run();
  db.prepare(`
    INSERT INTO kv_store (key, value_json) VALUES ('content_updates', ?)
  `).run(JSON.stringify([{ id: "cu_test", createdAt: "2026-11-28T16:30:00.000Z", date: "2026-11-28", title: "跨日" }]));

  migrateStoredTimesToShanghai(db);
  assert.equal(db.prepare("SELECT created_at FROM users WHERE id = 'u_tz'").get().created_at, "2026-11-28T19:18:20.391+08:00");
  const updates = JSON.parse(db.prepare("SELECT value_json FROM kv_store WHERE key = 'content_updates'").get().value_json);
  assert.equal(updates[0].createdAt, "2026-11-29T00:30:00.000+08:00");
  assert.equal(updates[0].date, "2026-11-29");

  db.prepare("DELETE FROM kv_store WHERE key = 'shanghai_time_v1'").run();
  migrateStoredTimesToShanghai(db);
  assert.equal(db.prepare("SELECT created_at FROM users WHERE id = 'u_tz'").get().created_at, "2026-11-28T19:18:20.391+08:00");
});
