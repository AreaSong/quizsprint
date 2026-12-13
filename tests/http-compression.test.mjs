import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import {
  compressBufferIfWorth,
  mergeVaryHeader,
  pickResponseEncoding
} from "../lib/core/http-compress.mjs";
import { createStaticFileHandler } from "../lib/core/static-server.mjs";

test("pickResponseEncoding 正确协商 br / gzip 与 q=0 拒绝", () => {
  assert.equal(pickResponseEncoding("gzip, deflate, br"), "br");
  assert.equal(pickResponseEncoding("gzip, deflate"), "gzip");
  assert.equal(pickResponseEncoding("br;q=0, gzip;q=1"), "gzip");
  assert.equal(pickResponseEncoding("gzip;q=0.5, br;q=0.8"), "br");
  assert.equal(pickResponseEncoding("gzip;q=0.9, br;q=0.4"), "gzip");
  assert.equal(pickResponseEncoding(""), "");
});

test("mergeVaryHeader 去重合并 Vary 头", () => {
  assert.equal(mergeVaryHeader("", "Accept-Encoding"), "Accept-Encoding");
  assert.equal(mergeVaryHeader("Origin", "Accept-Encoding"), "Origin, Accept-Encoding");
  assert.equal(mergeVaryHeader("Origin, Accept-Encoding", "Accept-Encoding"), "Origin, Accept-Encoding");
});

test("compressBufferIfWorth 对小负载不压缩，对大文本按 br/gzip 压缩并可无损还原", () => {
  const small = Buffer.from('{"ok":true}');
  const rSmall = compressBufferIfWorth(small, "br, gzip");
  assert.equal(rSmall.encoding, "");
  assert.deepEqual(rSmall.body, small);

  const big = Buffer.from(JSON.stringify({ items: Array.from({ length: 80 }, (_, i) => ({ id: i, text: "QuizSprint 题库压缩测试内容" })) }));
  const rBr = compressBufferIfWorth(big, "gzip, br");
  assert.equal(rBr.encoding, "br");
  assert.ok(rBr.body.length < big.length);
  assert.deepEqual(zlib.brotliDecompressSync(rBr.body), big);

  const rGz = compressBufferIfWorth(big, "gzip");
  assert.equal(rGz.encoding, "gzip");
  assert.ok(rGz.body.length < big.length);
  assert.deepEqual(zlib.gunzipSync(rGz.body), big);
});

test("static-server 按 Accept-Encoding 压缩大 JS 文件并保留 304 协商缓存", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-static-comp-"));
  const pubDir = path.join(dir, "public");
  const upDir = path.join(dir, "uploads");
  fs.mkdirSync(pubDir, { recursive: true });
  fs.mkdirSync(upDir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const jsContent = `export const data = ${JSON.stringify(Array.from({ length: 120 }, (_, i) => `item-${i}-quizsprint`))};\n`;
  fs.writeFileSync(path.join(pubDir, "bundle.js"), jsContent, "utf8");

  const serve = createStaticFileHandler({
    publicDir: pubDir,
    uploadsDir: upDir,
    appVersion: "2.0.0",
    sendJson: (res, code, payload) => { res.writeHead(code); res.end(JSON.stringify(payload)); }
  });

  const server = http.createServer((req, res) => {
    if (!serve(pubDir, req.url.replace(/^\/+/, ""), req, res)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const reqRaw = (headers = {}) => new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/bundle.js", headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
  });

  const brRes = await reqRaw({ "Accept-Encoding": "br, gzip" });
  assert.equal(brRes.status, 200);
  assert.equal(brRes.headers["content-encoding"], "br");
  assert.match(String(brRes.headers.vary || ""), /Accept-Encoding/i);
  assert.equal(zlib.brotliDecompressSync(brRes.body).toString("utf8"), jsContent);

  const gzRes = await reqRaw({ "Accept-Encoding": "gzip" });
  assert.equal(gzRes.status, 200);
  assert.equal(gzRes.headers["content-encoding"], "gzip");
  assert.equal(zlib.gunzipSync(gzRes.body).toString("utf8"), jsContent);

  const notMod = await reqRaw({ "Accept-Encoding": "br", "If-None-Match": brRes.headers.etag });
  assert.equal(notMod.status, 304);
});
