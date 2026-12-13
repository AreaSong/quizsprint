import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { inspectBankQuality } from "../lib/services/bank-quality.mjs";
import { createStore } from "../lib/stores/store.mjs";

test("inspectBankQuality 准确识别缺答案、缺解析、失效图片与重复题", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-bank-quality-"));
  const uploadsDir = path.join(dir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  t.after(() => {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  fs.writeFileSync(path.join(uploadsDir, "ok.png"), Buffer.from("png"));
  const store = createStore(dir);
  const { bank } = store.createBank({ name: "体检测试库" });
  const db = getDb(dir);

  const insertQ = db.prepare(`
    INSERT INTO questions (id, bank_id, no, title, norm_title, type, options_json, answers_json, analysis, chapter, difficulty, images_json, answer_images_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '中等', ?, '[]', '2026-12-13 14:00:00')
  `);
  insertQ.run("q1", bank.id, 1, "正常题 ![图](/uploads/ok.png)", "正常题图uploadsokpng", "0", '["A","B"]', '["A"]', "完整解析", "第一章", '["/uploads/ok.png"]');
  insertQ.run("q2", bank.id, 2, "缺答案与缺解析的题", "缺答案与缺解析的题", "0", '["A","B"]', "[]", "", "第一章", "[]");
  insertQ.run("q3", bank.id, 3, "失效图片题 ![丢图](/uploads/missing-pic.png)", "失效图片题", "0", '["A","B"]', '["B"]', "有解析但图丢了", "第一章", '["/uploads/missing-pic.png"]');
  insertQ.run("q4", bank.id, 4, "重复题干", "重复题干", "0", '["A","B"]', '["A"]', "第一份", "第一章", "[]");
  insertQ.run("q5", bank.id, 5, "重复题干！", "重复题干", "0", '["A","B"]', '["A"]', "", "第一章", "[]");

  const report = inspectBankQuality(db, bank.id, uploadsDir);
  assert.equal(report.ok, true);
  assert.equal(report.total, 5);
  assert.equal(report.summary.missingAnswer, 1);
  assert.equal(report.summary.missingAnalysis, 2);
  assert.equal(report.summary.brokenImage, 1);
  assert.equal(report.summary.duplicateGroups, 1);
  assert.equal(report.summary.duplicateQuestions, 2);
  assert.equal(report.summary.removableDuplicates, 1);
  assert.ok(report.healthScore >= 0 && report.healthScore < 100);
  assert.deepEqual(report.samples.brokenImage[0].missingFiles, ["missing-pic.png"]);
});
