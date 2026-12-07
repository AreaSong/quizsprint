import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs } from "../lib/core/db.mjs";
import { readTodoPreview } from "../lib/core/version.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createOrgUnit, setOrgManagers } from "../lib/stores/org-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { matchesTodoQuery, parseTodoDocument, renderTodoStageHtml } from "../public/js/features/shell/todo-render.js";

const SAMPLE_TODO = `
# 项目待办

## 近期发布
- [ ] [P0] **修复紧急问题**：确保线上稳定。
  - 补充单元测试。
- [ ] [P1] **发版收口**：同步打 tag。

## 历史已完成
- [x] **清理旧文档**：已移除 \`docs/DOCS_PORTAL_PLAN.md\`。
- [ ] <script>alert(1)</script>
`;

test("parseTodoDocument 正确解析分组、状态、优先级与子项，并支持搜索与转义渲染", () => {
  const doc = parseTodoDocument(SAMPLE_TODO);
  assert.equal(doc.totalCount, 4);
  assert.equal(doc.openCount, 3);
  assert.equal(doc.doneCount, 1);
  assert.equal(doc.groups.length, 2);
  assert.equal(doc.groups[0].name, "近期发布");
  assert.equal(doc.items[0].priority, "p0");
  assert.equal(doc.items[0].priorityLabel, "P0 紧急");
  assert.deepEqual(doc.items[0].details, ["确保线上稳定。", "补充单元测试。"]);
  assert.equal(doc.items[2].done, true);

  assert.equal(matchesTodoQuery(doc.items[0], "单元测试"), true);
  assert.equal(matchesTodoQuery(doc.items[1], "单元测试"), false);

  const openHtml = renderTodoStageHtml(doc, { todoFilter: "open", q: "", expandAll: false });
  assert.ok(openHtml.includes("修复紧急问题"));
  assert.ok(openHtml.includes("全部收起"));
  assert.equal(openHtml.includes("清理旧文档"), false);
  assert.equal(openHtml.includes("<script>"), false);
  assert.ok(openHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

  const doneHtml = renderTodoStageHtml(doc, { todoFilter: "done", q: "", expandAll: false });
  assert.ok(doneHtml.includes("清理旧文档"));
  assert.equal(doneHtml.includes("修复紧急问题"), false);

  const searchHtml = renderTodoStageHtml(doc, { todoFilter: "all", q: "tag", expandAll: false });
  assert.ok(searchHtml.includes('<mark class="cl-mark">tag</mark>'));

  // 待完成筛选下搜索仅存在于已完成归档的关键词时，应自动回落到全部视图展示命中结果
  const fallbackSearchHtml = renderTodoStageHtml(doc, { todoFilter: "open", q: "DOCS_PORTAL_PLAN", expandAll: false });
  assert.ok(fallbackSearchHtml.includes("清理旧文档"));
  assert.ok(fallbackSearchHtml.includes('<mark class="cl-mark">DOCS_PORTAL_PLAN</mark>'));
});

test("readTodoPreview 正确读取仓库 TODO.md 并在缺失时返回空串", () => {
  const curTodo = readTodoPreview(process.cwd());
  assert.ok(curTodo.includes("QuizSprint 项目待办清单"));
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-empty-"));
  try {
    assert.equal(readTodoPreview(emptyDir), "");
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("GET /api/site/info 严格隔离项目待办：访客、普通学员与分级管理员均不可见，仅超管返回", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-site-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = async (opts = {}) => {
      let result = null;
      const headers = {
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(opts.apiKey ? { "x-api-key": opts.apiKey } : {})
      };
      const req = { method: "GET", headers, socket: { remoteAddress: "127.0.0.1" } };
      const ctx = {
        store,
        userStore,
        examStore,
        dataDir: tmpDir,
        uploadsDir,
        repoDir: process.cwd(),
        template: {},
        readBody: async () => ({}),
        sendJson: (_r, status, payload) => { result = { status, payload }; }
      };
      await handleApiRoutes(req, {}, new URL("http://127.0.0.1:8787/api/site/info"), ctx);
      return result;
    };

    const guestRes = await call();
    assert.equal(guestRes.status, 200);
    assert.equal("todo" in guestRes.payload, false);

    const { user: stu } = userStore.register({ username: "todo_stu", password: "pass1234" });
    const stuCookie = buildUserCookie(createUserToken(stu), false).split(";")[0];
    const stuRes = await call({ cookie: stuCookie });
    assert.equal(stuRes.status, 200);
    assert.equal("todo" in stuRes.payload, false);

    const { unit: org } = createOrgUnit(tmpDir, { name: "计算机学院", type: "college" });
    const { user: orgMgr } = userStore.register({ username: "todo_mgr", password: "pass1234" });
    setOrgManagers(tmpDir, org.id, [orgMgr.id]);
    const mgrCookie = buildUserCookie(createUserToken(orgMgr), false).split(";")[0];
    const mgrRes = await call({ cookie: mgrCookie });
    assert.equal(mgrRes.status, 200);
    assert.equal("todo" in mgrRes.payload, false);

    const adminRes = await call({ apiKey: userStore.getApiKey() });
    assert.equal(adminRes.status, 200);
    assert.equal(typeof adminRes.payload.todo, "string");
    assert.ok(adminRes.payload.todo.includes("QuizSprint 项目待办清单"));
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
