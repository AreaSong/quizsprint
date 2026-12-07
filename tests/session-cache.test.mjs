import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { apiRequest, clearApiCache, setApiSessionIdentity, throwIfAborted } from "../public/js/core/http.js";

const json = (data = {}) => new Response(JSON.stringify(data), { status: 200 });

test("登录会话变更隔离缓存、在途读取与新会话的去重", async (t) => {
  const url = "/api/admin/backups";
  setApiSessionIdentity("session-a");
  const pending = [];
  t.mock.method(globalThis, "fetch", (input, options = {}) => input === url
    ? new Promise((resolve) => pending.push({ resolve, signal: options.signal })) : Promise.resolve(json()));
  const first = apiRequest(url);
  const joined = apiRequest(url);
  const retired = Promise.allSettled([first, joined]);
  assert.equal(pending.length, 1);
  await apiRequest("/api/auth/logout", { method: "POST" });
  setApiSessionIdentity("session-b");
  assert.equal(pending[0].signal.aborted, true);
  const second = apiRequest(url);
  assert.equal(pending.length, 2);
  pending[0].resolve(json({ session: "a" }));
  const results = await retired;
  assert.ok(results.every((out) => out.status === "rejected" && out.reason.name === "AbortError"));
  const newJoin = apiRequest(url, { fresh: true });
  assert.equal(pending.length, 2);
  pending[1].resolve(json({ session: "b" }));
  assert.deepEqual(await Promise.all([second, newJoin, apiRequest(url)]), Array(3).fill({ session: "b" }));
});

test("视图取消只中止自己的读取，旧请求不能在同会话缓存失效后回填", async (t) => {
  setApiSessionIdentity("session-c");
  const pending = [];
  const url = "/api/banks";
  t.mock.method(globalThis, "fetch", () => new Promise((resolve) => pending.push(resolve)));
  const view = new AbortController();
  const viewRead = apiRequest(url, { signal: view.signal });
  const rejected = assert.rejects(viewRead, { name: "AbortError" });
  const staleRead = apiRequest(url);
  clearApiCache(url);
  const freshRead = apiRequest(url);
  view.abort();
  pending[0](json({ scope: "view" }));
  pending[2](json({ scope: "new" }));
  assert.deepEqual(await freshRead, { scope: "new" });
  pending[1](json({ scope: "old" }));
  await staleRead;
  await rejected;
  assert.deepEqual(await apiRequest(url), { scope: "new" });
});

test("旧会话的后台缓存刷新不能覆盖新会话的数据", async (t) => {
  setApiSessionIdentity("background-a");
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const pending = [];
  const url = "/api/banks";
  t.mock.method(globalThis, "fetch", () => new Promise((resolve) => pending.push(resolve)));
  const initial = apiRequest(url);
  pending[0](json({ value: "old" }));
  await initial;
  now += 31000;
  assert.deepEqual(await apiRequest(url), { value: "old" });
  assert.equal(pending.length, 2);
  setApiSessionIdentity("background-b");
  const current = apiRequest(url);
  pending[1](json({ value: "obsolete" }));
  pending[2](json({ value: "current" }));
  assert.deepEqual(await current, { value: "current" });
  assert.deepEqual(await apiRequest(url), { value: "current" });
});

test("离线缓存限定为静态资源并清理旧的 QuizSprint 会话数据缓存", async () => {
  const listeners = {};
  const removed = [];
  const origin = "https://quizsprint.example";
  vm.runInNewContext(fs.readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    URL,
    self: { addEventListener: (event, handler) => { listeners[event] = handler; }, location: { origin }, clients: { claim: async () => {} } },
    caches: { keys: async () => ["quizsprint-shell-v3", "quizsprint-data-v1", "quizsprint-shell-v4", "other"], delete: async (key) => removed.push(key) }
  });
  let activation;
  listeners.activate({ waitUntil: (pending) => { activation = pending; } });
  await activation;
  assert.deepEqual(removed, ["quizsprint-shell-v3", "quizsprint-data-v1"]);
  for (const url of ["/api/banks", "/api/admin/backups", "/banks", "/questions", "/export.json", "/uploads/a.png"]) {
    listeners.fetch({ request: { method: "GET", url: origin + url }, respondWith: () => assert.fail(`响应不应进入离线缓存: ${url}`) });
  }
});

test("兼容缺少 AbortSignal.prototype.throwIfAborted 的旧版浏览器内核", async (t) => {
  assert.doesNotThrow(() => throwIfAborted(null));
  assert.doesNotThrow(() => throwIfAborted({ aborted: false }));
  assert.throws(() => throwIfAborted({ aborted: true }), { name: "AbortError" });
  const customReason = new Error("custom-abort");
  assert.throws(() => throwIfAborted({ aborted: true, reason: customReason }), (err) => err === customReason);

  const origThrowIfAborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "throwIfAborted");
  Object.defineProperty(AbortSignal.prototype, "throwIfAborted", { value: undefined, configurable: true, writable: true });
  t.after(() => {
    if (origThrowIfAborted) Object.defineProperty(AbortSignal.prototype, "throwIfAborted", origThrowIfAborted);
  });

  setApiSessionIdentity("legacy-browser-a");
  const pending = [];
  const url = "/api/auth/me";
  t.mock.method(globalThis, "fetch", (input) => input === url
    ? new Promise((resolve) => pending.push(resolve))
    : Promise.resolve(json({ ok: true })));

  const okRead = apiRequest(url);
  pending[0](json({ admin: false }));
  assert.deepEqual(await okRead, { admin: false });

  const abortedRead = apiRequest(url);
  const abortedAssertion = assert.rejects(abortedRead, { name: "AbortError" });
  setApiSessionIdentity("legacy-browser-b");
  pending[1](json({ admin: true }));
  await abortedAssertion;
});
