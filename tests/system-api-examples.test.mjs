import assert from "node:assert/strict";
import test from "node:test";
import { listApiCurlExamples } from "../public/js/views/system/system-api-examples.js";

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
