import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import test from "node:test";
import { callChatStream } from "../lib/services/ai.mjs";
import { createVerifiedLookup, fetchVerifiedTarget, resolveOutboundTarget } from "../lib/services/outbound-http.mjs";

const callLookup = (lookup, name, options) => new Promise((resolve, reject) =>
  lookup(name, options, (error, addresses) => error ? reject(error) : resolve(addresses)));

test("出站连接只接收已验证的本次解析地址，域名或地址族发生变化时拒绝", async () => {
  const url = new URL("https://resolver.example/v1/models");
  let called = 0;
  const lookup = async () => {
    called += 1;
    return [{ address: "8.8.8.8", family: 4 }, { address: "2001:4860:4860::8888", family: 6 }];
  };
  const target = await resolveOutboundTarget(url, { lookup });
  const pinned = createVerifiedLookup(target);
  assert.equal(target.url, String(url));
  assert.deepEqual(await callLookup(pinned, url.hostname, { all: true, family: 6 }), [{ address: "2001:4860:4860::8888", family: 6 }]);
  await assert.rejects(() => callLookup(pinned, "different.example", { all: true }), { code: "ENOTFOUND" });
  assert.equal(called, 1);
  await assert.rejects(() => resolveOutboundTarget(url, {
    lookup: async () => [{ address: "8.8.8.8", family: 4 }, { address: "127.0.0.1", family: 4 }]
  }), { code: "private" });
});

test("受控出站保留主机名与 AI 流式响应，禁止自动跟随重定向", async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push([req.url, req.headers.host]);
    if (req.url === "/redirect") { res.writeHead(302, { Location: "/unexpected" }).end(); return; }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end('data: {"choices":[{"delta":{"content":"隔离流式响应"}}]}\n\ndata: [DONE]\n\n');
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const target = await resolveOutboundTarget(new URL(`http://fixture.local:${port}/redirect`), {
    allowPrivate: true, lookup: async () => [{ address: "127.0.0.1", family: 4 }]
  });
  await assert.rejects(() => fetchVerifiedTarget(target, { signal: AbortSignal.timeout(3000) }));
  const chunks = [];
  assert.equal(await callChatStream({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "test-only", allowPrivate: true }, [], {
    timeoutMs: 3000, onDelta: (delta) => chunks.push(delta)
  }), "隔离流式响应");
  assert.deepEqual(chunks, ["隔离流式响应"]);
  assert.deepEqual(seen, [["/redirect", `fixture.local:${port}`], ["/v1/chat/completions", `127.0.0.1:${port}`]]);
});
