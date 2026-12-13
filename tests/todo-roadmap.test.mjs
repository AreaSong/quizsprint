import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs } from "../lib/core/db.mjs";
import { readTodoPreview } from "../lib/core/version.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { buildUserCookie, createUserToken, getUserFromRequest, isAdminRequest } from "../lib/services/auth.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createOrgUnit, setOrgManagers } from "../lib/stores/org-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { resolveTodoAssetFile, saveTodoAssetFromDataUrl } from "../lib/stores/todo-assets.mjs";
import { getProjectTodoState, mutateProjectTodo, syncProjectTodoToFile } from "../lib/stores/todo-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { matchesTodoQuery, parseTodoDocument, renderTodoDetailHtml, renderTodoStageHtml } from "../public/js/features/shell/todo-render.js";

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

test("parseTodoDocument 正确解析分组、状态、优先级与子项，并支持搜索回落与转义渲染", () => {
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

  const openHtml = renderTodoStageHtml(doc, { todoFilter: "open", q: "", expandAll: false }, { editable: true, meta: { dirtyInDb: true, writable: true } });
  assert.ok(openHtml.includes("修复紧急问题"));
  assert.ok(openHtml.includes("全部展开"));
  assert.equal(openHtml.includes("<details class=\"cl-tl-item cl-todo-item \" open>"), false);
  assert.ok(openHtml.includes("写回 TODO.md"));
  assert.ok(openHtml.includes("js-todo-toggle"));
  assert.equal(openHtml.includes("清理旧文档"), false);
  assert.equal(openHtml.includes("<script>"), false);
  assert.ok(openHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

  const priHtml = renderTodoStageHtml(doc, { todoFilter: "open", q: "", priority: "p0", expandAll: false });
  assert.ok(priHtml.includes("修复紧急问题"));
  assert.equal(priHtml.includes("发版收口"), false);

  const doneHtml = renderTodoStageHtml(doc, { todoFilter: "done", q: "", expandAll: false });
  assert.ok(doneHtml.includes("清理旧文档"));
  assert.equal(doneHtml.includes("修复紧急问题"), false);

  const searchHtml = renderTodoStageHtml(doc, { todoFilter: "all", q: "tag", expandAll: false });
  assert.ok(searchHtml.includes('<mark class="cl-mark">tag</mark>'));

  const fallbackSearchHtml = renderTodoStageHtml(doc, { todoFilter: "open", q: "DOCS_PORTAL_PLAN", expandAll: false });
  assert.ok(fallbackSearchHtml.includes("清理旧文档"));
  assert.ok(fallbackSearchHtml.includes('<mark class="cl-mark">DOCS_PORTAL_PLAN</mark>'));

  // 交错同名分组：前端分配的 todo_1..N 必须按归集分组序（与后端 flattenItems 一致），且保留 rawTitle 反引号
  const interleaved = "## A\n- [ ] **条目 `A1`**：一\n## B\n- [ ] **条目 B1**：二\n## A\n- [ ] **条目 A2**：三\n";
  const interDoc = parseTodoDocument(interleaved);
  assert.deepEqual(interDoc.items.map((x) => [x.id, x.rawTitle]), [
    ["todo_1", "条目 `A1`"],
    ["todo_2", "条目 A2"],
    ["todo_3", "条目 B1"]
  ]);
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

test("混合待办存储：网页增删改勾选存入数据库不污染磁盘、仓库更新自动合并、支持写回与还原", () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-data-"));
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-repo-"));
  const todoFile = path.join(tmpRepo, "TODO.md");
  fs.writeFileSync(todoFile, "# 测试待办\n\n## 功能规划\n\n- [ ] [P1] **原条目一**：基线说明\n", "utf8");
  try {
    createStore(tmpData);
    const s0 = getProjectTodoState(tmpData, tmpRepo);
    assert.equal(s0.meta.dirtyInDb, false);
    assert.ok(s0.markdown.includes("原条目一"));

    // 1. 网页新增与勾选：只落库，磁盘 TODO.md 保持原样（不脏 Git）
    const rAdd = mutateProjectTodo(tmpData, tmpRepo, { action: "add", group: "功能规划", priority: "p0", title: "网页新增任务", details: "第一行说明\n第二行子项" });
    assert.equal(rAdd.ok, true);
    assert.equal(rAdd.meta.dirtyInDb, true);
    assert.ok(rAdd.markdown.includes("[P0] **网页新增任务**：第一行说明"));
    assert.ok(rAdd.markdown.includes("  - 第二行子项"));
    assert.equal(fs.readFileSync(todoFile, "utf8").includes("网页新增任务"), false);

    const rTog = mutateProjectTodo(tmpData, tmpRepo, { action: "toggle", id: "todo_1" });
    assert.equal(rTog.ok, true);
    assert.ok(rTog.markdown.includes("- [x] [P1] **原条目一**：基线说明"));

    // 2. 编辑条目并跨分组移动，再测试 [/] 进行中状态与 move 拖拽插队排序
    const rUpd = mutateProjectTodo(tmpData, tmpRepo, { action: "update", id: "todo_2", group: "近期优先", priority: "p2", status: "doing", title: "网页改名任务", details: "新说明" });
    assert.equal(rUpd.ok, true);
    assert.ok(rUpd.markdown.includes("## 近期优先"));
    assert.ok(rUpd.markdown.includes("- [/] [P2] **网页改名任务**：新说明"));
    const doingDoc = parseTodoDocument(rUpd.markdown);
    assert.equal(doingDoc.doingCount, 1);

    const rMove = mutateProjectTodo(tmpData, tmpRepo, { action: "move", id: "todo_2", targetGroup: "功能规划", targetStatus: "todo", beforeId: "todo_1" });
    assert.equal(rMove.ok, true);
    const movedDoc = parseTodoDocument(rMove.markdown);
    assert.equal(movedDoc.items[0].title, "网页改名任务");
    assert.equal(movedDoc.items[0].group, "功能规划");
    assert.equal(movedDoc.items[0].status, "todo");
    assert.equal(movedDoc.items[1].title, "原条目一");

    // 3. 模拟本地 IDE / AI 同时往仓库 TODO.md 新增了条目：自动合并且保留两边改动
    fs.writeFileSync(todoFile, "# 测试待办\n\n## 功能规划\n\n- [ ] [P1] **原条目一**：基线说明\n- [ ] [P1] **IDE 新增条目**：来自仓库\n", "utf8");
    const sMerged = getProjectTodoState(tmpData, tmpRepo);
    assert.equal(sMerged.meta.dirtyInDb, true);
    assert.equal(sMerged.meta.hasBaseUpdate, true);
    assert.ok(sMerged.markdown.includes("网页改名任务"));
    assert.ok(sMerged.markdown.includes("IDE 新增条目"));
    assert.ok(sMerged.markdown.includes("- [x] [P1] **原条目一**"));

    // 4. 一键写回 TODO.md：原子落盘且清空数据库覆写标记
    const rSync = syncProjectTodoToFile(tmpData, tmpRepo);
    assert.equal(rSync.ok, true);
    assert.equal(rSync.meta.dirtyInDb, false);
    const diskAfter = fs.readFileSync(todoFile, "utf8");
    assert.ok(diskAfter.includes("网页改名任务"));
    assert.ok(diskAfter.includes("IDE 新增条目"));

    // 5. 网页删除后点击「还原仓库版」可无损撤回
    const origOneId = parseTodoDocument(diskAfter).items.find((x) => x.title === "原条目一")?.id;
    const rDel = mutateProjectTodo(tmpData, tmpRepo, { action: "delete", id: origOneId });
    assert.equal(rDel.ok, true);
    assert.equal(rDel.meta.dirtyInDb, true);
    assert.equal(rDel.markdown.includes("原条目一"), false);
    const rDiscard = mutateProjectTodo(tmpData, tmpRepo, { action: "discard" });
    assert.equal(rDiscard.ok, true);
    assert.equal(rDiscard.meta.dirtyInDb, false);
    assert.ok(rDiscard.markdown.includes("原条目一"));

    // 6. 边界：特殊字符（* / ** / 反引号 / 分组换行注入）往返不损坏、三路合并删改不复生、save_raw 与只读目录写回保护
    const rSpec = mutateProjectTodo(tmpData, tmpRepo, {
      action: "add",
      group: "分组A\n- [ ] 注入条目",
      priority: "p1",
      title: "支持 2 * 3 与 **粗体** 和 `v2.0.0`",
      details: "主说明保持完整"
    });
    assert.equal(rSpec.ok, true);
    assert.equal(rSpec.markdown.includes("\n- [ ] 注入条目"), false);
    const specParsed = parseTodoDocument(rSpec.markdown);
    const specItem = specParsed.items.find((x) => x.rawTitle.includes("2 * 3"));
    assert.ok(specItem);
    assert.ok(specItem.rawTitle.includes("`v2.0.0`"));
    assert.deepEqual(specItem.details, ["主说明保持完整"]);

    // 三路合并：网页删除原条目一并改名 IDE 新增条目后，仓库再追加新条目三 -> 已删不复生、改名不重复、新增被保留
    const origOneId2 = parseTodoDocument(rSpec.markdown).items.find((x) => x.title === "原条目一")?.id;
    const delRes = mutateProjectTodo(tmpData, tmpRepo, { action: "delete", id: origOneId2 });
    assert.equal(delRes.ok, true);
    const curParsed = parseTodoDocument(delRes.markdown);
    const ideTarget = curParsed.items.find((x) => x.title === "IDE 新增条目");
    const renRes = mutateProjectTodo(tmpData, tmpRepo, { action: "update", id: ideTarget.id, group: ideTarget.group, priority: "p1", title: "IDE 改名后条目", details: "已改名", done: false });
    assert.equal(renRes.ok, true);
    fs.writeFileSync(todoFile, `${diskAfter.trimEnd()}\n- [ ] [P2] **仓库后续新增**：来自本地\n`, "utf8");
    const triMerged = getProjectTodoState(tmpData, tmpRepo);
    assert.equal(triMerged.markdown.includes("原条目一"), false);
    assert.equal(triMerged.markdown.includes("IDE 新增条目"), false);
    assert.ok(triMerged.markdown.includes("IDE 改名后条目"));
    assert.ok(triMerged.markdown.includes("仓库后续新增"));

    assert.ok(mutateProjectTodo(tmpData, tmpRepo, { action: "save_raw", markdown: "   " }).error);
    const rawOk = mutateProjectTodo(tmpData, tmpRepo, { action: "save_raw", markdown: "# 原文保存\n\n## 组1\n\n- [ ] **原文条目**\n" });
    assert.equal(rawOk.ok, true);
    assert.ok(rawOk.markdown.includes("原文条目"));

    // 只读目录写回失败时不误清数据库覆写，且不残留临时文件
    const roDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-ro-"));
    try {
      fs.chmodSync(roDir, 0o555);
      const failSync = syncProjectTodoToFile(tmpData, roDir);
      if (process.getuid?.() !== 0) {
        assert.ok(failSync.error);
        assert.equal(fs.readdirSync(roDir).length, 0);
        assert.ok(getProjectTodoState(tmpData, tmpRepo).markdown.includes("原文条目"));
      }
    } finally {
      fs.chmodSync(roDir, 0o755);
      fs.rmSync(roDir, { recursive: true, force: true });
    }
  } finally {
    closeAllDbs();
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("项目待办接口权限强隔离：访客、普通学员与分级管理员均不可见/不可写，仅超管可读写与同步", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-site-"));
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "qb-todo-route-repo-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(path.join(tmpRepo, "TODO.md"), "# 仓库待办\n\n## 测试组\n\n- [ ] [P1] **初始任务**：测试\n", "utf8");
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
        requireAdmin: (r, res) => {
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

    const guestRes = await call("GET", "/api/site/info");
    assert.equal(guestRes.status, 200);
    assert.equal("todo" in guestRes.payload, false);
    assert.equal("todoMeta" in guestRes.payload, false);
    assert.equal((await call("PUT", "/api/admin/todo", { action: "add", title: "越权" })).status, 401);
    assert.equal((await call("POST", "/api/admin/todo/sync-file")).status, 401);

    const { user: stu } = userStore.register({ username: "todo_stu", password: "pass1234" });
    const stuCookie = buildUserCookie(createUserToken(stu), false).split(";")[0];
    const stuRes = await call("GET", "/api/site/info", {}, { cookie: stuCookie });
    assert.equal("todo" in stuRes.payload, false);
    assert.equal((await call("PUT", "/api/admin/todo", { action: "add", title: "越权" }, { cookie: stuCookie })).status, 403);
    assert.equal((await call("POST", "/api/admin/todo/sync-file", {}, { cookie: stuCookie })).status, 403);

    const { unit: org } = createOrgUnit(tmpDir, { name: "计算机学院", type: "college" });
    const { user: orgMgr } = userStore.register({ username: "todo_mgr", password: "pass1234" });
    setOrgManagers(tmpDir, org.id, [orgMgr.id]);
    const mgrCookie = buildUserCookie(createUserToken(orgMgr), false).split(";")[0];
    const mgrRes = await call("GET", "/api/site/info", {}, { cookie: mgrCookie });
    assert.equal("todo" in mgrRes.payload, false);
    assert.equal((await call("PUT", "/api/admin/todo", { action: "add", title: "越权" }, { cookie: mgrCookie })).status, 403);
    assert.equal((await call("POST", "/api/admin/todo/sync-file", {}, { cookie: mgrCookie })).status, 403);

    const apiKey = userStore.getApiKey();
    const adminInfo = await call("GET", "/api/site/info", {}, { apiKey });
    assert.equal(adminInfo.status, 200);
    assert.ok(adminInfo.payload.todo.includes("初始任务"));
    assert.equal(adminInfo.payload.todoMeta.dirtyInDb, false);

    const putRes = await call("PUT", "/api/admin/todo", { action: "add", group: "测试组", priority: "p0", title: "接口新增" }, { apiKey });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.payload.todoMeta.dirtyInDb, true);
    assert.ok(putRes.payload.todo.includes("接口新增"));

    const syncRes = await call("POST", "/api/admin/todo/sync-file", {}, { apiKey });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.payload.syncedToFile, true);
    assert.equal(syncRes.payload.todoMeta.dirtyInDb, false);
    assert.ok(fs.readFileSync(path.join(tmpRepo, "TODO.md"), "utf8").includes("接口新增"));

    // 截图上传与读取：严格仅超管可访问，且校验真实 PNG 魔数与防路径穿越
    const png1x1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
    assert.equal((await call("POST", "/api/admin/todo/assets", { dataUrl: png1x1 })).status, 401);
    assert.equal((await call("POST", "/api/admin/todo/assets", { dataUrl: png1x1 }, { cookie: stuCookie })).status, 403);
    assert.equal((await call("POST", "/api/admin/todo/assets", { dataUrl: png1x1 }, { cookie: mgrCookie })).status, 403);

    const upRes = await call("POST", "/api/admin/todo/assets", { dataUrl: png1x1 }, { apiKey });
    assert.equal(upRes.status, 200);
    assert.match(upRes.payload.name, /^todo_[a-f0-9]{20}\.png$/);
    assert.equal(upRes.payload.mdToken, `![截图](todo-asset:${upRes.payload.name})`);

    // 缩略图渲染与恶意路径过滤
    const thumbHtml = renderTodoDetailHtml(`附带截图 ${upRes.payload.mdToken}`);
    assert.ok(thumbHtml.includes(`src="/api/admin/todo/assets/${upRes.payload.name}"`));
    assert.ok(thumbHtml.includes('class="cl-todo-thumb"'));
    assert.equal(renderTodoDetailHtml("![bad](todo-asset:../../etc/passwd)").includes("<img"), false);

    // 物理文件校验、伪造 PNG 魔数拦截、符号链接逃逸拦截与超管 200 安全响应头
    assert.ok(resolveTodoAssetFile(tmpDir, upRes.payload.name));
    assert.equal(resolveTodoAssetFile(tmpDir, "../secret.png"), null);
    assert.ok(saveTodoAssetFromDataUrl(tmpDir, "data:text/html;base64,PHNjcmlwdD4=").error);
    assert.equal((await call("POST", "/api/admin/todo/assets", { dataUrl: "data:image/png;base64,bm90LWEtcG5nLWZpbGUtYnl0ZXM=" }, { apiKey })).status, 400);

    const outsideFile = path.join(tmpDir, "secret.txt");
    fs.writeFileSync(outsideFile, "secret", "utf8");
    const fakeLinkName = "todo_0123456789abcdef0123.png";
    fs.symlinkSync(outsideFile, path.join(tmpDir, "todo-assets", fakeLinkName));
    assert.equal(resolveTodoAssetFile(tmpDir, fakeLinkName), null);

    // 访客/学员/分级管理员读取截图均被拦截；超管读取返回 200 + private, no-store + 沙箱 CSP
    assert.equal((await call("GET", upRes.payload.url)).status, 401);
    assert.equal((await call("GET", upRes.payload.url, {}, { cookie: stuCookie })).status, 403);
    assert.equal((await call("GET", upRes.payload.url, {}, { cookie: mgrCookie })).status, 403);

    const streamCapture = { status: 0, headers: {}, chunks: [] };
    const { Writable } = await import("node:stream");
    const mockRes = new Writable({
      write(chunk, _enc, cb) { streamCapture.chunks.push(Buffer.from(chunk)); cb(); }
    });
    mockRes.writeHead = (st, hdrs) => { streamCapture.status = st; streamCapture.headers = hdrs || {}; };
    await new Promise((resolve) => {
      mockRes.on("finish", resolve);
      handleApiRoutes(
        { method: "GET", headers: { "x-api-key": apiKey }, socket: { remoteAddress: "127.0.0.1" } },
        mockRes,
        new URL(`http://127.0.0.1:8787${upRes.payload.url}`),
        {
          store, userStore, examStore, dataDir: tmpDir, uploadsDir, repoDir: tmpRepo, template: {},
          readBody: async () => ({}),
          sendJson: (_r, st, p) => { streamCapture.status = st; streamCapture.payload = p; resolve(); },
          requireAdmin: () => true
        }
      );
    });
    assert.equal(streamCapture.status, 200);
    assert.equal(streamCapture.headers["Content-Type"], "image/png");
    assert.equal(streamCapture.headers["Cache-Control"], "private, no-store");
    assert.equal(streamCapture.headers["Content-Security-Policy"], "default-src 'none'; sandbox");
    assert.ok(Buffer.concat(streamCapture.chunks).length > 12);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});
