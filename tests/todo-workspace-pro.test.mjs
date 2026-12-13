import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs } from "../lib/core/db.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { buildUserCookie, createUserToken, getUserFromRequest, isAdminRequest } from "../lib/services/auth.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createFeedback } from "../lib/stores/feedback-store.mjs";
import { createOrgUnit, setOrgManagers } from "../lib/stores/org-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { parseTodoMarkdown, serializeTodoMarkdown } from "../lib/stores/todo-markdown.mjs";
import { listTodoTrash } from "../lib/stores/todo-meta-store.mjs";
import { mutateProjectTodo } from "../lib/stores/todo-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { parseTodoDocument } from "../public/js/features/shell/todo-render.js";

const RICH_MD = `# 项目待办

## 核心迭代

- [-] #1 [P2] **低优想法池条目** #ui @v2.2.0 ~XS：先记录下来。
- [ ] #2 [P0] ★ **高优公开路线图功能** #feat #perf #sec @v2.1.0 ~L due:2026-12-31 [公开]：这是给学员展示的一句话简介。
  - [ ] 子任务一
  - [x] 子任务二
  - blocked-by: #1
  - relates: #3
  - 内部排障细节不应泄露 ![图](todo-asset:todo_0123456789abcdef0123.png)
- [/] #3 [P1] **正在进行中的内部安全治理** #sec #ops @v2.0.0 ~M：仅超管可见。
- [?] #4 [P1] **待验收条目** #bug @v2.0.0 ~S：等待验证。
- [x] #5 **已完成条目** #feat @v2.0.0 ~S：已发布上线。
`;

test("五态与完整元数据解析/序列化在前后端往返一致", () => {
  const bDoc = parseTodoMarkdown(RICH_MD);
  const fDoc = parseTodoDocument(RICH_MD);

  assert.equal(bDoc.groups[0].items.length, 5);
  assert.equal(fDoc.totalCount, 5);
  assert.equal(fDoc.backlogCount, 1);
  assert.equal(fDoc.openCount, 4);
  assert.equal(fDoc.doingCount, 1);
  assert.equal(fDoc.reviewCount, 1);
  assert.equal(fDoc.doneCount, 1);

  const it2 = fDoc.items[1];
  assert.equal(it2.num, 2);
  assert.equal(it2.status, "todo");
  assert.equal(it2.priority, "p0");
  assert.equal(it2.starred, true);
  assert.equal(it2.isPublic, true);
  assert.equal(it2.milestone, "v2.1.0");
  assert.equal(it2.estimate, "l");
  assert.equal(it2.dueDate, "2026-12-31");
  assert.deepEqual(it2.labels, ["feat", "perf", "sec"]);
  assert.deepEqual(it2.blockedBy, [1]);
  assert.deepEqual(it2.relates, [3]);
  assert.equal(it2.subtasks.length, 2);
  assert.equal(it2.subtasks[0].done, false);
  assert.equal(it2.subtasks[1].done, true);

  const roundTripped = serializeTodoMarkdown(bDoc);
  const reparsed = parseTodoDocument(roundTripped);
  assert.equal(reparsed.items[1].num, 2);
  assert.equal(reparsed.items[1].starred, true);
  assert.equal(reparsed.items[1].isPublic, true);
  assert.equal(reparsed.items[1].milestone, "v2.1.0");
  assert.equal(reparsed.items[1].estimate, "l");
  assert.equal(reparsed.items[1].dueDate, "2026-12-31");
  assert.deepEqual(reparsed.items[1].blockedBy, [1]);
  assert.deepEqual(reparsed.items[1].relates, [3]);
  assert.equal(reparsed.items[1].subtasks.length, 2);
});

test("子任务自动流转待验收、星标、批量变更、排序与回收站撤销", () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-pro-data-"));
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-pro-repo-"));
  fs.writeFileSync(path.join(tmpRepo, "TODO.md"), RICH_MD, "utf8");
  try {
    createStore(tmpData);

    // 勾选唯一未完成的子任务 0 -> 自动触发 autoReviewOnSubtasksDone 将 #2 转为 review
    const rSub = mutateProjectTodo(tmpData, tmpRepo, { action: "toggle_subtask", id: "todo_2", subtaskIndex: 0 });
    assert.equal(rSub.ok, true);
    const d1 = parseTodoDocument(rSub.markdown);
    assert.equal(d1.items[1].subtasks[0].done, true);
    assert.equal(d1.items[1].status, "review");

    // 切换星标
    const rStar = mutateProjectTodo(tmpData, tmpRepo, { action: "toggle_star", id: "todo_1" });
    assert.equal(rStar.ok, true);
    assert.equal(parseTodoDocument(rStar.markdown).items[0].starred, true);

    // 批量修改优先级与里程碑
    const rBatch = mutateProjectTodo(tmpData, tmpRepo, {
      action: "batch",
      ids: ["todo_1", "todo_4"],
      priority: "p0",
      milestone: "v2.5.0"
    });
    assert.equal(rBatch.ok, true);
    const d2 = parseTodoDocument(rBatch.markdown);
    assert.equal(d2.items[0].priority, "p0");
    assert.equal(d2.items[0].milestone, "v2.5.0");
    assert.equal(d2.items[3].priority, "p0");
    assert.equal(d2.items[3].milestone, "v2.5.0");

    // 按状态与优先级排序分组：进行中（doing）排在最前，已完成排在最后
    const rSort = mutateProjectTodo(tmpData, tmpRepo, { action: "sort_group", group: "核心迭代" });
    assert.equal(rSort.ok, true);
    const sortedItems = parseTodoDocument(rSort.markdown).items;
    assert.equal(sortedItems[0].status, "doing");
    assert.equal(sortedItems[sortedItems.length - 1].status, "done");

    // 删除进入回收站 + 撤销恢复
    const targetTitle = parseTodoDocument(rSort.markdown).items[0].title;
    const rDel = mutateProjectTodo(tmpData, tmpRepo, { action: "delete", id: "todo_1" });
    assert.equal(rDel.ok, true);
    assert.ok(rDel.trashId);
    assert.equal(parseTodoDocument(rDel.markdown).items.some((i) => i.title === targetTitle), false);
    assert.equal(listTodoTrash(tmpData).length, 1);

    const rRest = mutateProjectTodo(tmpData, tmpRepo, { action: "restore_trash", trashId: rDel.trashId });
    assert.equal(rRest.ok, true);
    assert.equal(parseTodoDocument(rRest.markdown).items.some((i) => i.title === targetTitle), true);
    assert.equal(listTodoTrash(tmpData).length, 0);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("规划中台全套路由：洞察、评论、反馈转待办、更新日志草稿、脱敏公开路线图投票与严密权限隔离", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-pro-route-"));
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-pro-rrepo-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(path.join(tmpRepo, "TODO.md"), RICH_MD, "utf8");
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = async (method, urlPath, body = {}, opts = {}) => {
      let result = null;
      const headers = {
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(opts.apiKey ? { "x-api-key": opts.apiKey } : {})
      };
      const req = { method, headers, socket: { remoteAddress: "127.0.0.1" } };
      const ctx = {
        store,
        userStore,
        examStore,
        dataDir: tmpDir,
        uploadsDir,
        repoDir: tmpRepo,
        template: {},
        readBody: async () => body,
        sendJson: (_r, status, payload) => { result = { status, payload }; },
        requireAdmin: (r) => {
          if (isAdminRequest(r, userStore.getApiKey(), userStore)) return true;
          if (getUserFromRequest(r, userStore)) {
            result = { status: 403, payload: { code: 403, msg: "仅限超级管理员操作" } };
            return false;
          }
          result = { status: 401, payload: { code: 401, msg: "需要管理员登录" } };
          return false;
        }
      };
      await handleApiRoutes(req, {}, new URL(`http://127.0.0.1:8787${urlPath}`), ctx);
      return result;
    };

    const { user: stu } = userStore.register({ username: "rm_stu", password: "pass1234" });
    const stuCookie = buildUserCookie(createUserToken(stu), false).split(";")[0];
    const { unit: org } = createOrgUnit(tmpDir, { name: "软件学院", type: "college" });
    const { user: mgr } = userStore.register({ username: "rm_mgr", password: "pass1234" });
    setOrgManagers(tmpDir, org.id, [mgr.id]);
    const mgrCookie = buildUserCookie(createUserToken(mgr), false).split(";")[0];
    const apiKey = userStore.getApiKey();

    // 1. 全量超管路由强隔离（访客 401，学员与分级管理员 403）
    const adminProbes = [
      ["GET", "/api/admin/todo/workspace"],
      ["POST", "/api/admin/todo/comments"],
      ["PUT", "/api/admin/todo/prefs"],
      ["DELETE", "/api/admin/todo/trash"],
      ["POST", "/api/admin/todo/from-feedback"],
      ["POST", "/api/admin/todo/changelog-draft"],
      ["POST", "/api/admin/todo/ai-assist"],
      ["GET", "/api/admin/todo/github"],
      ["POST", "/api/admin/todo/github/push"]
    ];
    for (const [m, p] of adminProbes) {
      assert.equal((await call(m, p, {})).status, 401, `guest should get 401 on ${m} ${p}`);
      assert.equal((await call(m, p, {}, { cookie: stuCookie })).status, 403, `student should get 403 on ${m} ${p}`);
      assert.equal((await call(m, p, {}, { cookie: mgrCookie })).status, 403, `orgMgr should get 403 on ${m} ${p}`);
    }

    // 2. 超管拉取聚合工作台
    const ws = await call("GET", "/api/admin/todo/workspace", {}, { apiKey });
    assert.equal(ws.status, 200);
    assert.equal(ws.payload.insights.total, 5);
    assert.equal(ws.payload.insights.byStatus.doing, 1);

    // 3. 评论写入并体现在活动记录中
    const pubKey = parseTodoDocument(ws.payload.todo).items[1].key;
    const privKey = parseTodoDocument(ws.payload.todo).items[2].key;
    const cRes = await call("POST", "/api/admin/todo/comments", { itemKey: pubKey, text: "已确认排期" }, { apiKey });
    assert.equal(cRes.status, 200);
    assert.ok(cRes.payload.record.events.some((e) => e.type === "comment" && e.text === "已确认排期"));

    // 4. 反馈收件箱一键转为规划待办
    const fbRes = createFeedback(tmpDir, { userId: stu.id, username: stu.username, kind: "bug", route: "practice", content: "刷题页快捷键偶尔失效" });
    const f2t = await call("POST", "/api/admin/todo/from-feedback", { feedbackId: fbRes.item.id }, { apiKey });
    assert.equal(f2t.status, 200);
    assert.ok(f2t.payload.todo.includes("刷题页快捷键偶尔失效"));
    assert.ok(f2t.payload.todo.includes("#bug"));

    // 5. 一键生成 CHANGELOG 草稿
    const clRes = await call("POST", "/api/admin/todo/changelog-draft", {}, { apiKey });
    assert.equal(clRes.status, 200);
    assert.ok(clRes.payload.draft.includes("已完成条目"));
    assert.ok(clRes.payload.draft.includes("[仅管理]"));

    // 6. 公开脱敏路线图：仅返回 [公开] 条目，剥离内部详情/截图与 #sec 标签
    const rmGuest = await call("GET", "/api/roadmap");
    assert.equal(rmGuest.status, 200);
    assert.equal(rmGuest.payload.enabled, true);
    assert.equal(rmGuest.payload.items.length, 1);
    const pubItem = rmGuest.payload.items[0];
    assert.equal(pubItem.title, "高优公开路线图功能");
    assert.equal(pubItem.summary, "这是给学员展示的一句话简介。");
    assert.equal(JSON.stringify(pubItem).includes("todo-asset"), false);
    assert.equal(JSON.stringify(pubItem).includes("内部排障细节"), false);
    assert.equal(pubItem.labels.includes("sec"), false);
    assert.deepEqual(pubItem.labels, ["feat", "perf"]);

    // 7. 学员投票：未登录 401，非公开条目 404，公开条目可幂等切换点赞/取消
    assert.equal((await call("POST", "/api/roadmap/vote", { key: pubKey })).status, 401);
    assert.equal((await call("POST", "/api/roadmap/vote", { key: privKey }, { cookie: stuCookie })).status, 404);

    const v1 = await call("POST", "/api/roadmap/vote", { key: pubKey }, { cookie: stuCookie });
    assert.equal(v1.status, 200);
    assert.equal(v1.payload.voted, true);
    assert.equal(v1.payload.count, 1);

    const rmStu = await call("GET", "/api/roadmap", {}, { cookie: stuCookie });
    assert.equal(rmStu.payload.items[0].voteCount, 1);
    assert.equal(rmStu.payload.items[0].voted, true);

    // 7b. 改名 [公开] 条目并勾选全部子任务：保留显式 #2 编号、投票无损迁移，且自动触发待验收流转
    const renPub = await call("PUT", "/api/admin/todo", {
      action: "update",
      id: "todo_2",
      title: "高优公开路线图功能（改名后）",
      subtasks: [{ done: true, text: "子任务一" }, { done: true, text: "子任务二" }]
    }, { apiKey });
    assert.equal(renPub.status, 200);
    assert.ok(renPub.payload.todo.includes("#2"));
    assert.equal(parseTodoDocument(renPub.payload.todo).items[1].status, "review");
    const rmAfterRen = await call("GET", "/api/roadmap", {}, { cookie: stuCookie });
    assert.equal(rmAfterRen.payload.items[0].title, "高优公开路线图功能（改名后）");
    assert.equal(rmAfterRen.payload.items[0].voteCount, 1);
    const newPubKey = rmAfterRen.payload.items[0].key;

    const v2 = await call("POST", "/api/roadmap/vote", { key: newPubKey }, { cookie: stuCookie });
    assert.equal(v2.status, 200);
    assert.equal(v2.payload.voted, false);
    assert.equal(v2.payload.count, 0);

    // 8. 关闭公开路线图开关后 GET /api/roadmap 返回空数组
    const prefOff = await call("PUT", "/api/admin/todo/prefs", { publicRoadmapEnabled: false }, { apiKey });
    assert.equal(prefOff.status, 200);
    const rmOff = await call("GET", "/api/roadmap");
    assert.equal(rmOff.payload.enabled, false);
    assert.equal(rmOff.payload.items.length, 0);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});
