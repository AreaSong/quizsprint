import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { cleanBrokenBankImages, inspectBankQuality } from "../lib/services/bank-quality.mjs";
import { extendExamSession, grantExamRetake } from "../lib/services/exam-accommodations.mjs";
import { cleanOrphanAssets, scanOrphanAssets } from "../lib/services/orphan-assets.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { mutateProjectTodo } from "../lib/stores/todo-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const setup = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-v21-feat-"));
  const uploadsDir = path.join(dir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  const store = createStore(dir);
  const userStore = createUserStore(dir);
  const examStore = createExamStore(dir);
  t.after(() => {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, uploadsDir, store, userStore, examStore, db: getDb(dir) };
};

test("正式考试单人加时与准予补考（保留原交卷记录）", (t) => {
  const { dir, store, userStore, examStore, db } = setup(t);
  const { bank } = store.createBank({ name: "考务库" });
  store.importQuestions(bank.id, [{ title: "测试题1", type: "0", options: ["A", "B"], answers: ["A"] }], false);
  const stu = userStore.register({ username: "stu_retake", password: "Password123", nickname: "补考同学" }).user;
  const { exam } = examStore.createExam({ title: "期中测试", bankId: bank.id, questionCount: 1, maxAttempts: 1, durationMinutes: 30 }, store.loadBankQuestions(bank.id));

  // 正常提交 1 份交卷记录，触发限考上限
  const q0 = store.loadBankQuestions(bank.id)[0];
  const sub = examStore.submitExam(exam.id, { userId: stu.id, studentName: "补考同学", answers: { [q0.id]: ["A"] }, usedSeconds: 60 });
  assert.ok(sub.submission?.id);
  const denied = examStore.checkExamEligibility(exam, stu.id, "补考同学", "", "");
  assert.ok(denied.error);

  // 管理员准予补考 +1
  const granted = grantExamRetake(db, exam.id, stu.id, 1);
  assert.equal(granted.ok, true);
  assert.equal(granted.extraAttempts, 1);
  const allowed = examStore.checkExamEligibility(exam, stu.id, "补考同学", "", "");
  assert.equal(allowed.ok, true);

  // 单人加时：将已超时会话延长 20 分钟并恢复 active
  db.prepare("INSERT INTO exam_sessions (id, exam_id, user_id, student_key, student_name, student_no, started_at, expires_at, draft_answers_json, tab_switches, status, updated_at) VALUES ('es1', ?, ?, ?, '补考同学', '', '2026-12-13T10:00:00+08:00', '2026-12-13T10:30:00+08:00', '{}', 0, 'expired', '2026-12-13T10:30:00+08:00')").run(exam.id, stu.id, stu.id);
  const ext = extendExamSession(db, exam.id, "es1", 20);
  assert.equal(ext.ok, true);
  const sess = db.prepare("SELECT status, expires_at FROM exam_sessions WHERE id = 'es1'").get();
  assert.equal(sess.status, "active");
  assert.ok(Date.parse(sess.expires_at) > Date.now() + 15 * 60 * 1000);
});

test("孤儿附件扫描与一键清理仅删除未引用图片", (t) => {
  const { dir, uploadsDir, store } = setup(t);
  fs.writeFileSync(path.join(uploadsDir, "used.png"), Buffer.from("used-img"));
  fs.writeFileSync(path.join(uploadsDir, "orphan.png"), Buffer.from("orphan-img-data"));
  const { bank } = store.createBank({ name: "图片库" });
  store.importQuestions(bank.id, [{ title: "带图题 ![图](/uploads/used.png)", type: "0", options: ["A", "B"], answers: ["A"], images: ["/uploads/used.png"] }], false);

  const scan = scanOrphanAssets(dir, uploadsDir, dir);
  assert.equal(scan.uploadsCount, 1);
  assert.equal(scan.totalCount, 1);

  const cleaned = cleanOrphanAssets(dir, uploadsDir, dir);
  assert.equal(cleaned.removedCount, 1);
  assert.equal(fs.existsSync(path.join(uploadsDir, "used.png")), true);
  assert.equal(fs.existsSync(path.join(uploadsDir, "orphan.png")), false);
});

test("乐观锁并发防覆盖：试题与规划传入过期 expectedUpdatedAt 返回 409", (t) => {
  const { dir, store } = setup(t);
  const { bank } = store.createBank({ name: "并发库" });
  store.importQuestions(bank.id, [{ title: "原题干", type: "0", options: ["A", "B"], answers: ["A"] }], false);
  const q = store.loadBankQuestions(bank.id)[0];
  const conflictQ = store.updateQuestion(bank.id, q.id, { title: "新题干", answers: ["A"], expectedUpdatedAt: "2020-01-01T00:00:00+08:00" });
  assert.equal(conflictQ.status, 409);
  assert.equal(conflictQ.conflict, true);

  fs.writeFileSync(path.join(dir, "TODO.md"), "# TODO\n\n## 测试\n\n- [ ] 任务一\n", "utf8");
  const first = mutateProjectTodo(dir, dir, { action: "add", title: "任务二", group: "测试" });
  assert.equal(first.ok, true);
  const conflictTodo = mutateProjectTodo(dir, dir, { action: "add", title: "任务三", group: "测试", expectedUpdatedAt: "2020-01-01T00:00:00+08:00" });
  assert.equal(conflictTodo.statusCode, 409);
  assert.equal(conflictTodo.conflict, true);
});

test("题库质量体检一键清理失效图片引用并保留正常图片", (t) => {
  const { uploadsDir, store, db } = setup(t);
  fs.writeFileSync(path.join(uploadsDir, "good.png"), Buffer.from("ok"));
  const { bank } = store.createBank({ name: "修图库" });
  store.importQuestions(bank.id, [{
    title: "混合图题 ![好图](/uploads/good.png) ![坏图](/uploads/bad.png)",
    type: "0",
    options: ["A", "B"],
    answers: ["A"],
    images: ["/uploads/good.png", "/uploads/bad.png"]
  }], false);

  assert.equal(inspectBankQuality(db, bank.id, uploadsDir).summary.brokenImage, 1);
  const cleaned = cleanBrokenBankImages(db, bank.id, uploadsDir);
  assert.equal(cleaned.cleanedQuestions, 1);
  assert.equal(cleaned.removedRefs, 1);
  assert.equal(inspectBankQuality(db, bank.id, uploadsDir).summary.brokenImage, 0);
  const after = store.loadBankQuestions(bank.id)[0];
  assert.deepEqual(after.images, ["/uploads/good.png"]);
});
