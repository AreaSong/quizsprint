import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { createFullBackupBundleBuffer, recoverInterruptedRestore, restoreDatabaseFromBuffer } from "../lib/services/db-restore.mjs";
import { hasRestoreAttachmentJournal } from "../lib/services/restore-attachments.mjs";
import { createStore } from "../lib/stores/store.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTl0AAAAASUVORK5CYII=", "base64");
const image = (marker) => Buffer.concat([PNG, Buffer.from(marker)]);

const fixture = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qs-dr-rehearsal-"));
  t.after(() => { closeAllDbs(); fs.rmSync(root, { recursive: true, force: true }); });
  return root;
};

const seed = (dataDir, label, extraNames = []) => {
  const uploadsDir = path.join(dataDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  for (const name of ["a-cover.png", ...extraNames]) fs.writeFileSync(path.join(uploadsDir, name), image(label));
  const store = createStore(dataDir);
  const { bank } = store.createBank({ name: label });
  store.importQuestions(bank.id, [{ type: "0", title: label, options: ["A", "B"], answers: ["A"], images: ["/uploads/a-cover.png"] }]);
  return { uploadsDir, bankId: bank.id };
};

const startServer = async (t, dataDir) => {
  const reserve = net.createServer().listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const { port } = reserve.address();
  await new Promise((resolve) => reserve.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const apiKey = "rehearsal-fixture-admin-key";
  const child = spawn(process.execPath, ["server.mjs"], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, API_KEY: apiKey,
      ADMIN_PASSWORD: "rehearsal-fixture-password", NODE_ENV: "test", AUTO_UPDATE_CHECK_MINUTES: "0" },
    stdio: "ignore"
  });
  const stopped = once(child, "exit");
  t.after(async () => { child.kill("SIGTERM"); await stopped; });
  for (let i = 0; i < 120; i += 1) {
    if (child.exitCode !== null) break;
    try { if ((await fetch(`${origin}/health?probe=1`)).ok) return originForAdmin(origin, apiKey); } catch {}
    await delay(50);
  }
  throw new Error("隔离实例未就绪");
};

const originForAdmin = (origin, apiKey) => (route, options = {}) => fetch(`${origin}${route}`, {
  ...options, headers: { "X-API-Key": apiKey, ...options.headers }
});

const uploadBackup = (request, buffer) => request("/api/admin/db/restore", {
  method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: buffer
});

const verify = async (request, label, bankId) => {
  const list = await (await request("/api/banks")).json();
  assert.ok(list.banks.some((bank) => bank.id === bankId && bank.name === label));
  const detail = await (await request(`/api/banks/${bankId}/questions`)).json();
  assert.ok((detail.questions || detail.items).some((question) => question.title === label && question.images.includes("/uploads/a-cover.png")));
  const attachment = await request("/uploads/a-cover.png");
  assert.equal(attachment.status, 200);
  assert.match(attachment.headers.get("cache-control"), /no-store/);
  assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), image(label));
};

test("隔离演练：HTTP 全量导出、热恢复、核验题目与配图、使用恢复前备份回滚", async (t) => {
  const root = fixture(t);
  const target = path.join(root, "target");
  const source = path.join(root, "source");
  const old = seed(target, "演练原题库");
  const next = seed(source, "演练新题库");
  closeAllDbs();
  const request = await startServer(t, target);
  const exportResponse = await request("/api/admin/backup/full");
  assert.equal(exportResponse.status, 200);
  const before = Buffer.from(await exportResponse.arrayBuffer());
  const candidate = createFullBackupBundleBuffer(source, next.uploadsDir);
  await verify(request, "演练原题库", old.bankId);
  const restored = await uploadBackup(request, candidate);
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).restoredUploads, 1);
  await verify(request, "演练新题库", next.bankId);
  assert.ok(fs.existsSync(path.join(target, "question-bank.pre-restore.db")));
  const rolledBack = await uploadBackup(request, before);
  assert.equal(rolledBack.status, 200);
  await verify(request, "演练原题库", old.bankId);
  assert.equal(hasRestoreAttachmentJournal(target), false);
});

test("隔离演练：第二个附件发布失败后，已替换附件与数据库一同回滚", (t) => {
  const root = fixture(t);
  const target = path.join(root, "target");
  const source = path.join(root, "source");
  const old = seed(target, "原题库");
  const next = seed(source, "新题库", ["z-extra.png"]);
  const candidate = createFullBackupBundleBuffer(source, next.uploadsDir);
  const rename = fs.renameSync;
  let published = 0;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (String(from).includes(`${path.sep}incoming${path.sep}`) && ++published === 2) {
      throw Object.assign(new Error("模拟第二个附件写入失败"), { code: "EIO" });
    }
    rename(from, to);
  });
  const result = restoreDatabaseFromBuffer(target, candidate, old.uploadsDir);
  assert.match(result.error, /已保留原数据库与附件/);
  assert.equal(published, 2);
  assert.equal(createStore(target).getBank(old.bankId).name, "原题库");
  assert.equal(createStore(target).getBank(next.bankId), null);
  assert.deepEqual(fs.readFileSync(path.join(old.uploadsDir, "a-cover.png")), image("原题库"));
  assert.equal(fs.existsSync(path.join(old.uploadsDir, "z-extra.png")), false);
  assert.equal(hasRestoreAttachmentJournal(target), false);
});

for (const commit of [false, true]) {
  test(`隔离演练：进程在数据库${commit ? "提交后" : "提交前"}中断，服务启动时按标记恢复`, async (t) => {
    const dir = fixture(t);
    const { bankId, uploadsDir } = seed(dir, "原始版本");
    closeAllDbs();
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
      const { getDb } = await import(${JSON.stringify(new URL("../lib/core/db.mjs", import.meta.url).href)});
      const { stageRestoreAttachments, publishRestoreAttachments } = await import(${JSON.stringify(new URL("../lib/services/restore-attachments.mjs", import.meta.url).href)});
      const [dir, uploads, bank, data, mode] = process.argv.slice(1);
      const db = getDb(dir);
      db.exec("PRAGMA synchronous = FULL; BEGIN IMMEDIATE");
      const journal = stageRestoreAttachments(dir, uploads, [{ name: "a-cover.png", base64: data }]);
      db.prepare("UPDATE banks SET name = ? WHERE id = ?").run("提交版本", bank);
      publishRestoreAttachments(db, dir, journal);
      if (mode === "true") db.exec("COMMIT");
      process.kill(process.pid, "SIGKILL");
    `, dir, uploadsDir, bankId, image("提交版本").toString("base64"), String(commit)], { encoding: "utf8" });
    assert.equal(result.signal, "SIGKILL", result.stderr);
    assert.equal(hasRestoreAttachmentJournal(dir), true);
    const request = await startServer(t, dir);
    recoverInterruptedRestore(dir);
    const expected = commit ? "提交版本" : "原始版本";
    const { banks } = await (await request("/api/banks")).json();
    assert.equal(banks.find((bank) => bank.id === bankId).name, expected);
    const attachment = await request("/uploads/a-cover.png");
    assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), image(expected));
    assert.equal(hasRestoreAttachmentJournal(dir), false);
  });
}

test("隔离演练：备份目录故障产生管理员告警，重试成功后告警解除", async (t) => {
  const dir = fixture(t);
  seed(dir, "告警演练");
  const backupDir = path.join(dir, "backups");
  fs.writeFileSync(backupDir, "模拟路径不是目录");
  const request = await startServer(t, dir);
  const failed = await request("/api/admin/backups/run", { method: "POST" });
  assert.equal(failed.status, 500);
  const out = await (await request("/api/admin/backups")).json();
  assert.equal(out.status.consecutiveFailures, 1);
  assert.ok(out.status.lastFailedAt && out.status.errorCode);
  assert.deepEqual(out.backups, []);
  fs.unlinkSync(backupDir);
  assert.equal((await request("/api/admin/backups/run", { method: "POST" })).status, 200);
  const ok = await (await request("/api/admin/backups")).json();
  assert.equal(ok.status.consecutiveFailures, 0);
  assert.equal(ok.status.errorCode, "");
  assert.ok(ok.status.lastSucceededAt);
  assert.equal(ok.backups.length, 1);
  const uploads = path.join(dir, "uploads");
  fs.renameSync(uploads, path.join(dir, "detached-uploads"));
  assert.equal((await request("/api/admin/backups/run", { method: "POST" })).status, 500);
  const detached = await (await request("/api/admin/backups")).json();
  assert.equal(detached.status.errorCode, "BACKUP_UPLOADS_MISSING");
  assert.equal(detached.backups.length, 1);
  assert.equal(getDb(dir).prepare("SELECT 1 AS ready").get().ready, 1);
});

test("隔离演练：.qsbak 全量备份同步打包并热恢复 data/todo-assets 截图", async (t) => {
  const srcDir = fixture(t);
  seed(srcDir, "含规划截图");
  const todoDir = path.join(srcDir, "todo-assets");
  fs.mkdirSync(todoDir, { recursive: true });
  const assetName = "todo_0123456789abcdef0123.png";
  const assetBuf = image("规划截图内容");
  fs.writeFileSync(path.join(todoDir, assetName), assetBuf);

  const bundle = createFullBackupBundleBuffer(srcDir, path.join(srcDir, "uploads"));

  const dstDir = fixture(t);
  seed(dstDir, "待覆盖目标");
  const res = restoreDatabaseFromBuffer(dstDir, bundle, path.join(dstDir, "uploads"));
  assert.equal(res.ok, true);
  assert.equal(res.restoredTodoAssets, 1);
  const restoredPath = path.join(dstDir, "todo-assets", assetName);
  assert.equal(fs.existsSync(restoredPath), true);
  assert.deepEqual(fs.readFileSync(restoredPath), assetBuf);
});
