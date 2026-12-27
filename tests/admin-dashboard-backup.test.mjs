import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { handle as handleAdminCrudRoutes } from "../lib/routes/admin-crud-routes.mjs";
import { handle as handleCatalogRoutes } from "../lib/routes/catalog-routes.mjs";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { createFullBackupBundleBuffer, restoreDatabaseFromBuffer } from "../lib/services/db-restore.mjs";
import { getFeedbackAssetsDir, readFeedbackAsset, saveFeedbackImage } from "../lib/stores/feedback-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const PNG_1X1_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=";

const invoke = async (handler, method, urlPath, { store, userStore, dataDir, user = null, body = null, audits = [] }) => {
  const url = new URL(`http://127.0.0.1:8787${urlPath}`);
  const cookie = user ? buildUserCookie(createUserToken(user)).split(";")[0] : "";
  let status = 0;
  let payload = null;
  const mockRes = { setHeader: () => {}, writeHead: (c) => { status = c; }, end: () => {} };
  await handler(
    { method, url: urlPath, headers: { cookie, host: "127.0.0.1:8787" }, socket: { remoteAddress: "127.0.0.1" } },
    mockRes,
    url,
    {
      store,
      userStore,
      dataDir,
      repoDir: process.cwd(),
      requireAdmin: () => {
        if (!user) { status = 401; payload = { code: 401, msg: "未登录" }; return false; }
        if (user.role !== "admin") { status = 403; payload = { code: 403, msg: "无权限" }; return false; }
        return true;
      },
      readBody: async () => body,
      sendJson: (_res, code, data) => { status = code; payload = data; },
      audit: (action, target, detail) => audits.push({ action, target, detail })
    }
  );
  return { status, payload };
};

test("管理总览聚合接口鉴权与数据契约 + 题库分类审计可读化（防 [object Object]）", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-dash-audit-"));
  const audits = [];
  try {
    const store = createStore(dataDir);
    const userStore = createUserStore(dataDir);
    const admReg = await userStore.registerAsync({ username: "dash_adm", password: "Password123!", nickname: "超管" });
    getDb(dataDir).prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admReg.user.id);
    const adminUser = { ...admReg.user, role: "admin" };
    const stuReg = await userStore.registerAsync({ username: "dash_stu", password: "Password123!", nickname: "学员" });

    // 1. 鉴权隔离：未登录 401，普通学员 403，超管 200
    const r401 = await invoke(handleAdminCrudRoutes, "GET", "/api/admin/dashboard", { store, userStore, dataDir });
    assert.equal(r401.status, 401);
    const r403 = await invoke(handleAdminCrudRoutes, "GET", "/api/admin/dashboard", { store, userStore, dataDir, user: stuReg.user });
    assert.equal(r403.status, 403);
    const r200 = await invoke(handleAdminCrudRoutes, "GET", "/api/admin/dashboard", { store, userStore, dataDir, user: adminUser });
    assert.equal(r200.status, 200);
    assert.equal(r200.payload.counts.users, 2);
    assert.equal(r200.payload.counts.admins, 1);
    assert.equal(r200.payload.counts.students, 1);
    assert.equal(Array.isArray(r200.payload.trend7d), true);
    assert.equal(r200.payload.trend7d.length, 7);
    assert.equal(typeof r200.payload.posture.baselineScore, "number");

    // 2. 题库分类增改删审计日志：target 必须为可读字符串，绝不出现 [object Object]
    const created = await invoke(handleCatalogRoutes, "POST", "/api/admin/catalog", {
      store, userStore, dataDir, user: adminUser, audits,
      body: { name: "计算机学院", type: "college", code: "CS" }
    });
    assert.equal(created.status, 201);
    const nodeId = created.payload.node.id;

    const updated = await invoke(handleCatalogRoutes, "PUT", `/api/admin/catalog/${nodeId}`, {
      store, userStore, dataDir, user: adminUser, audits,
      body: { name: "计算机与软件学院", code: "CSSE" }
    });
    assert.equal(updated.status, 200);

    const deleted = await invoke(handleCatalogRoutes, "DELETE", `/api/admin/catalog/${nodeId}`, {
      store, userStore, dataDir, user: adminUser, audits
    });
    assert.equal(deleted.status, 200);

    assert.equal(audits.length, 3);
    for (const entry of audits) {
      assert.equal(typeof entry.target, "string");
      assert.equal(entry.target.includes("[object Object]"), false);
      assert.ok(entry.detail && entry.detail.length > 0);
    }
    assert.ok(audits[0].target.includes("计算机学院"));
    assert.ok(audits[1].target.includes("计算机与软件学院"));
    assert.ok(audits[2].target.includes("计算机与软件学院"));
  } finally {
    closeAllDbs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test(".qsbak 全量备份与原子热恢复完整包含并还原 data/feedback-assets/ 反馈附图", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-bak-fb-"));
  const uploadsDir = path.join(dataDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    createStore(dataDir);
    const saved = saveFeedbackImage(dataDir, PNG_1X1_DATA_URL);
    assert.equal(saved.ok, true);
    const origAsset = readFeedbackAsset(dataDir, saved.file);
    assert.ok(origAsset && origAsset.buf.length > 0);

    const bundleBuf = createFullBackupBundleBuffer(dataDir, uploadsDir);
    assert.ok(Buffer.isBuffer(bundleBuf) && bundleBuf.length > 128);

    // 模拟灾备重建：删除 feedback-assets 目录后热恢复
    fs.rmSync(getFeedbackAssetsDir(dataDir), { recursive: true, force: true });
    assert.equal(readFeedbackAsset(dataDir, saved.file), null);

    const restored = restoreDatabaseFromBuffer(dataDir, bundleBuf, uploadsDir);
    assert.equal(restored.error, undefined);
    const after = readFeedbackAsset(dataDir, saved.file);
    assert.ok(after && Buffer.compare(after.buf, origAsset.buf) === 0);
  } finally {
    closeAllDbs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
