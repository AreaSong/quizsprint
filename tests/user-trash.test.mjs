import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { archiveBankResetSnapshot, clearUserTrash, deleteUserTrashItem, listUserTrash, restoreUserTrashItem } from "../lib/stores/trash-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { resetUserBankProgress } from "../lib/stores/learning-crud.mjs";

test("个人学习回收站：误删个人笔记自动归档恢复 + 单题库重置快照恢复 + 彻底删除与清空", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-trash-"));
  try {
    const store = createStore(dataDir);
    const userStore = createUserStore(dataDir);
    const created = store.createBank({ name: "回收站测试题库" });
    const bank = created.bank || created;
    store.importQuestions(bank.id, [
      { title: "TCP 三次握手的第一步是什么？", type: "0", options: ["SYN", "ACK"], answers: ["SYN"] }
    ]);
    const qid = getDb(dataDir).prepare("SELECT id FROM questions WHERE bank_id = ? LIMIT 1").get(bank.id).id;
    const stu = await userStore.registerAsync({ username: "stu_trash", password: "Password123!", nickname: "测试学员" });

    // 1. 保存笔记后删除该笔记 → 自动进入个人回收站
    userStore.saveBankProgress(stu.user.id, bank.id, {
      answers: { [qid]: ["SYN"] },
      notes: { [qid]: "客户端先发送 SYN=1, seq=x" },
      favorites: { [qid]: true },
      mastered: { [qid]: true },
      wrong: {}
    });
    userStore.saveBankProgress(stu.user.id, bank.id, {
      answers: { [qid]: ["SYN"] },
      notes: {},
      favorites: { [qid]: true },
      mastered: { [qid]: true },
      wrong: {}
    });
    const t1 = listUserTrash(dataDir, stu.user.id, { kind: "note" });
    assert.equal(t1.items.length, 1);
    assert.match(t1.items[0].preview, /SYN=1/);

    // 2. 一键恢复笔记 → 笔记回到原题并从回收站移除
    const resNote = restoreUserTrashItem(dataDir, userStore, stu.user.id, t1.items[0].id);
    assert.equal(resNote.ok, true);
    const prog1 = userStore.loadProgress(stu.user.id);
    assert.equal(prog1.banks[bank.id].notes[qid], "客户端先发送 SYN=1, seq=x");
    assert.equal(listUserTrash(dataDir, stu.user.id).counts.all, 0);

    // 3. 重置单个题库前自动留存快照 → 重置后可一键恢复完整进度
    const snap = archiveBankResetSnapshot(dataDir, stu.user.id, bank.id);
    assert.ok(snap?.id);
    resetUserBankProgress(dataDir, stu.user.id, bank.id, { keepNotes: false, keepFavorites: false });
    const afterReset = userStore.loadProgress(stu.user.id);
    assert.equal(Object.keys(afterReset.banks[bank.id]?.answers || {}).length, 0);
    const resBank = restoreUserTrashItem(dataDir, userStore, stu.user.id, snap.id);
    assert.equal(resBank.ok, true);
    const restored = userStore.loadProgress(stu.user.id);
    assert.deepEqual(restored.banks[bank.id].answers[qid], ["SYN"]);
    assert.equal(restored.banks[bank.id].mastered[qid], true);

    // 4. 单条彻底删除与清空回收站
    const snap2 = archiveBankResetSnapshot(dataDir, stu.user.id, bank.id);
    assert.equal(deleteUserTrashItem(dataDir, stu.user.id, snap2.id).ok, true);
    archiveBankResetSnapshot(dataDir, stu.user.id, bank.id);
    assert.equal(clearUserTrash(dataDir, stu.user.id).removed, 1);
    assert.equal(listUserTrash(dataDir, stu.user.id).counts.all, 0);
  } finally {
    closeAllDbs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
