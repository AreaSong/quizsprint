import assert from "node:assert/strict";
import test from "node:test";
import { listAllMountedRoutes } from "../lib/routes/index.mjs";
import { listApiCurlExamples, listExtendedApiExamples } from "../public/js/views/system/system-api-examples.js";

test("API 调用范例覆盖油猴与题库 REST 常用方法", () => {
  const items = listApiCurlExamples("http://127.0.0.1:8787", "test-key");
  const keys = items.map((item) => `${item.method} ${item.path}`);
  assert.deepEqual(keys, [
    "POST /search",
    "POST /probe",
    "POST /questions",
    "POST /api/banks/default/questions",
    "GET /api/banks/default/questions",
    "PATCH /api/banks/default/questions/:qid",
    "DELETE /api/banks/default/questions/:qid",
    "POST /api/banks/default/import",
    "GET /api/admin/orgs",
    "POST /api/admin/orgs",
    "PUT /api/admin/orgs/:orgId/managers",
    "PUT /api/admin/users/:uid/profile"
  ]);
  for (const item of items) {
    assert.match(item.curl, /X-API-Key: test-key/);
    assert.match(item.curl, /http:\/\/127\.0\.0\.1:8787/);
  }
  assert.match(items.find((i) => i.id === "tm-search").curl, /"question":"示例题目"/);
  assert.match(items.find((i) => i.id === "rest-import").curl, /skipIfExists/);
  assert.equal(items.filter((i) => i.group === "油猴兼容").length, 3);
  assert.equal(items.filter((i) => i.group === "题库 REST").length, 5);
  assert.equal(items.filter((i) => i.group === "组织与用户 API").length, 4);
});

test("扩展 API 精选范例与后端实时全量路由表一一对应", () => {
  const extended = listExtendedApiExamples("http://127.0.0.1:8787", "test-key");
  const mounted = listAllMountedRoutes();
  assert.ok(extended.length >= 30);
  assert.ok(mounted.length >= 180);
  assert.ok(mounted.some((r) => r.method === "GET" && r.path === "/api/admin/routes"));
  for (const r of mounted) {
    assert.ok(r.desc && r.desc.length >= 4, `路由缺少中文说明: ${r.method} ${r.path}`);
    assert.ok(r.auth, `路由缺少真实权限级别: ${r.method} ${r.path}`);
  }
  assert.equal(mounted.find((r) => r.method === "POST" && r.path === "/api/exams")?.auth, "分级管理");
  for (const ex of extended) {
    assert.match(ex.fetchSnippet, /"X-API-Key": "test-key"/);
  }
});
