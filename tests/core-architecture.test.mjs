import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { createRouter, requireSuperAdminMw } from "../lib/core/router.mjs";
import { createStaticFileHandler } from "../lib/core/static-server.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { cleanupActiveViewScope, mountViewScope } from "../public/js/core/view-host.js";

const createMockRes = () => {
  const chunks = [];
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  const res = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      cb();
    }
  });
  res.statusCode = 0;
  res.headers = {};
  res.headersSent = false;
  res.writeHead = (code, headers = {}) => {
    res.statusCode = code;
    res.headers = { ...headers };
    res.headersSent = true;
  };
  res.on("finish", () => resolveDone());
  res.done = done;
  res.text = () => Buffer.concat(chunks).toString("utf8");
  return res;
};

test("健康探针跳过统计查询，旧接口响应保留题库和试题总数", async () => {
  const call = async (query, store) => {
    let payload;
    const url = new URL(`http://localhost/health${query}`);
    const handled = await handleApiRoutes({ method: "GET" }, {}, url, {
      store, sendJson: (_res, code, body) => { assert.equal(code, 200); payload = body; }
    });
    assert.ok(handled);
    return payload;
  };
  const probe = await call("?probe=1", { getContentCounts: () => assert.fail("探针不应读取题库") });
  assert.equal(probe.ok, true);
  assert.equal(typeof probe.uptimeSeconds, "number");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-health-counts-"));
  try {
    const store = createStore(dir);
    const initialBankCount = store.listBanks().length;
    const { bank } = store.createBank({ name: "健康探针测试题库" });
    store.upsertQuestion(bank.id, { title: "测试题", type: "3", answers: ["正确"] });
    const { count, bankCount, questionCount } = await call("", store);
    assert.deepEqual([count, bankCount, questionCount], [1, initialBankCount + 1, 1]);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite WAL 抗压底层 PRAGMA 调优参数全部生效", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-pragma-"));
  try {
    const db = getDb(dir);
    assert.equal(String(db.prepare("PRAGMA journal_mode;").get().journal_mode).toLowerCase(), "wal");
    assert.ok(Number(db.prepare("PRAGMA busy_timeout;").get().timeout) >= 8000);
    assert.equal(Number(db.prepare("PRAGMA synchronous;").get().synchronous), 1);
    assert.equal(Number(db.prepare("PRAGMA temp_store;").get().temp_store), 2);
    assert.ok(Number(db.prepare("PRAGMA cache_size;").get().cache_size) <= -16384);
    assert.equal(Number(db.prepare("PRAGMA wal_autocheckpoint;").get().wal_autocheckpoint), 1000);
    assert.equal(Number(db.prepare("PRAGMA foreign_keys;").get().foreign_keys), 1);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("静态资源 ETag 304 协商缓存与文件修改后自动失效正常", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qs-static-"));
  const pubDir = path.join(root, "public");
  const upDir = path.join(root, "uploads");
  fs.mkdirSync(pubDir, { recursive: true });
  fs.mkdirSync(upDir, { recursive: true });
  const jsFile = path.join(pubDir, "demo.js");
  fs.writeFileSync(jsFile, "export const v = 1;\n", "utf8");

  const sendJson = (res, code, payload) => { res.writeHead(code); res.end(JSON.stringify(payload)); };
  const serve = createStaticFileHandler({ publicDir: pubDir, uploadsDir: upDir, appVersion: "1.4.0", sendJson });

  try {
    // 1. 首次请求返回 200 + ETag + no-cache
    const res1 = createMockRes();
    const ok1 = serve(pubDir, "demo.js", { headers: {} }, res1);
    assert.equal(ok1, true);
    await res1.done;
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.headers["Cache-Control"], "no-cache");
    const etag1 = res1.headers.ETag;
    assert.ok(etag1 && etag1.startsWith('W/"'));
    assert.ok(res1.text().includes("export const v = 1;"));

    // 2. 携带相同 If-None-Match 命中 304 且无正文
    const res2 = createMockRes();
    serve(pubDir, "demo.js", { headers: { "if-none-match": etag1 } }, res2);
    await res2.done;
    assert.equal(res2.statusCode, 304);
    assert.equal(res2.text(), "");

    // 3. 文件修改后 ETag 自动变更，带旧 ETag 重新返回 200
    fs.writeFileSync(jsFile, "export const v = 2; // updated\n", "utf8");
    const res3 = createMockRes();
    serve(pubDir, "demo.js", { headers: { "if-none-match": etag1 } }, res3);
    await res3.done;
    assert.equal(res3.statusCode, 200);
    assert.notEqual(res3.headers.ETag, etag1);

    // 4. 路径穿越拦截
    const res4 = createMockRes();
    serve(pubDir, "../secret.txt", { headers: {} }, res4);
    assert.equal(res4.statusCode, 403);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("声明式微型路由支持路径参数自动解码与中间件门禁短路", async () => {
  const router = createRouter();
  let captured = null;
  router.put("/api/admin/items/:id/tag/:tag", requireSuperAdminMw, (rc) => {
    captured = rc.params;
    rc.sendJson(rc.res, 200, { ok: true, params: rc.params });
  });

  // 1. 鉴权失败被中间件短路
  const resDenied = createMockRes();
  const h1 = await router.handle(
    { method: "PUT" },
    resDenied,
    new URL("http://localhost/api/admin/items/a%201/tag/%E6%93%8D%E4%BD%9C"),
    {
      requireAdmin: (_req, res) => { res.writeHead(401); res.end("denied"); return false; },
      sendJson: (res, c, p) => { res.writeHead(c); res.end(JSON.stringify(p)); }
    }
  );
  assert.equal(h1, true);
  assert.equal(resDenied.statusCode, 401);
  assert.equal(captured, null);

  // 2. 鉴权通过后准确解码参数
  const resOk = createMockRes();
  const h2 = await router.handle(
    { method: "PUT" },
    resOk,
    new URL("http://localhost/api/admin/items/a%201/tag/%E6%93%8D%E4%BD%9C"),
    {
      requireAdmin: () => true,
      sendJson: (res, c, p) => { res.writeHead(c); res.end(JSON.stringify(p)); }
    }
  );
  assert.equal(h2, true);
  assert.equal(resOk.statusCode, 200);
  assert.deepEqual(captured, { id: "a 1", tag: "操作" });

  // 3. 未匹配路径返回 false
  const h3 = await router.handle({ method: "GET" }, createMockRes(), new URL("http://localhost/api/unknown"), {});
  assert.equal(h3, false);
});

test("前端 ViewHost 切换路由自动中止旧 AbortController 并执行清理钩子", () => {
  let cleaned = 0;
  const s1 = mountViewScope("banks");
  s1.onCleanup(() => { cleaned += 1; });
  assert.equal(s1.signal.aborted, false);

  const s2 = mountViewScope("practice");
  assert.equal(s1.signal.aborted, true);
  assert.equal(cleaned, 1);
  assert.equal(s2.signal.aborted, false);

  cleanupActiveViewScope();
  assert.equal(s2.signal.aborted, true);
});
