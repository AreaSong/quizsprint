import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUserCookie, createUserToken, getUserFromRequest, isAdminRequest } from "./lib/auth.mjs";
import { closeAllDbs, getDb } from "./lib/db.mjs";
import { createExamStore } from "./lib/exam-store.mjs";
import { handleExtraRoutes } from "./lib/extra-routes.mjs";
import { handleOrgRoutes } from "./lib/org-routes.mjs";
import { createOrgUnit, deleteOrgUnit, listOrgsTree, setOrgManagers, updateOrgUnit } from "./lib/org-store.mjs";
import { getSiteConfig } from "./lib/site-store.mjs";
import { createStore } from "./lib/store.mjs";
import { createUserStore } from "./lib/user-store.mjs";

const makeServerCaller = ({ store, userStore, examStore, dataDir, uploadsDir }) =>
  async (method, urlPath, body = {}, opts = {}) => {
    let result = null;
    const headers = { ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.headers || {}) };
    const req = { method, headers, socket: { remoteAddress: "127.0.0.1" } };
    const sendJson = (_r, status, payload, extraHeaders = {}) => { result = { status, payload, headers: extraHeaders }; };
    const requireAdmin = (_r, res) => {
      if (isAdminRequest(req, userStore.getApiKey(), userStore)) return true;
      sendJson(res, 401, { code: 401, msg: "需要超级管理员权限" });
      return false;
    };
    const requireGuestAllowed = (_r, res) => {
      if (getSiteConfig(dataDir).allowGuestBrowse !== false) return true;
      if (getUserFromRequest(req, userStore) || isAdminRequest(req, userStore.getApiKey(), userStore)) return true;
      sendJson(res, 401, { code: 401, msg: "请先登录" });
      return false;
    };
    const ctx = {
      store, userStore, examStore, dataDir, uploadsDir,
      readBody: async () => body,
      sendJson, requireAdmin, requireGuestAllowed, audit: () => {}
    };
    const url = new URL(`http://127.0.0.1:8787${urlPath}`);
    if (await handleOrgRoutes(req, {}, url, ctx)) return result;
    if (await handleExtraRoutes(req, {}, url, ctx)) return result;
    return result;
  };

const loginAsCookie = async (call, username, password) => {
  const res = await call("POST", "/api/user/login", { username, password });
  assert.equal(res.status, 200);
  return String(res.headers["Set-Cookie"] || "").split(";")[0];
};

test("四级组织树CRUD、历史班级自动迁移与级联删除解绑正常", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-org-tree-"));
  try {
    const userStore = createUserStore(tmpDir);
    const legacy = userStore.register({ username: "old_stu", password: "pw1234", groupName: "计科2301" });
    assert.ok(legacy.user.orgId);

    const col = createOrgUnit(tmpDir, { name: "计算机学院", type: "college" });
    assert.ok(col.ok);
    const maj = createOrgUnit(tmpDir, { name: "软件工程", type: "major", parentId: col.unit.id });
    assert.ok(maj.ok);
    const grd = createOrgUnit(tmpDir, { name: "2024级", type: "grade", parentId: maj.unit.id });
    assert.ok(grd.ok);
    const cls = createOrgUnit(tmpDir, { name: "1班", type: "class", parentId: grd.unit.id });
    assert.ok(cls.ok);
    assert.equal(cls.unit.pathLabel, "计算机学院 / 软件工程 / 2024级 / 1班");

    // 校验非法上下级：学院不能挂在专业下，专业不能挂在班级下
    assert.ok(createOrgUnit(tmpDir, { name: "错位学院", type: "college", parentId: maj.unit.id }).error);
    assert.ok(createOrgUnit(tmpDir, { name: "错位专业", type: "major", parentId: cls.unit.id }).error);

    // 改名同步用户 groupName
    const stu = userStore.register({ username: "stu2401", password: "pw1234", orgId: cls.unit.id });
    assert.equal(stu.user.groupName, "1班");
    updateOrgUnit(tmpDir, cls.unit.id, { name: "卓越1班" });
    assert.equal(userStore.getUserById(stu.user.id).groupName, "卓越1班");

    // 删除级联释放成员 orgId 而不删除账号
    const delRes = deleteOrgUnit(tmpDir, maj.unit.id);
    assert.equal(delRes.removedIds.length, 3);
    assert.equal(userStore.getUserById(stu.user.id).orgId, "");
    assert.ok(listOrgsTree(tmpDir).some((u) => u.name === "计科2301"));
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("多对多分级管理员权限继承、兼管多班、考试/邀请码/排行榜隔离与越权拦截正常", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-org-rbac-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeServerCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    const superAdm = userStore.register({ username: "rootadm", password: "pw1234", role: "admin" }).user;
    const superCookie = `as_qb_user=${encodeURIComponent(createUserToken(superAdm))}`;

    // 构建两个平行学院：A院 -> 软件工程 -> 2024级 -> A1班 / A2班；B院 -> 1班
    const colA = createOrgUnit(tmpDir, { name: "计算机学院", type: "college" }).unit;
    const majA = createOrgUnit(tmpDir, { name: "软件工程", type: "major", parentId: colA.id }).unit;
    const grdA = createOrgUnit(tmpDir, { name: "2024级", type: "grade", parentId: majA.id }).unit;
    const clsA1 = createOrgUnit(tmpDir, { name: "1班", type: "class", parentId: grdA.id }).unit;
    const clsA2 = createOrgUnit(tmpDir, { name: "2班", type: "class", parentId: grdA.id }).unit;
    const colB = createOrgUnit(tmpDir, { name: "外国语学院", type: "college" }).unit;
    const clsB1 = createOrgUnit(tmpDir, { name: "英语1班", type: "class", parentId: colB.id }).unit;

    // 账号准备：学院管理员(2人共管A院)、双班班长(同时兼管 A1班 与 B1班)、A1/A2/B1学员
    const dean1 = userStore.register({ username: "dean1", password: "pw1234", nickname: "张院长", orgId: colA.id }).user;
    const dean2 = userStore.register({ username: "dean2", password: "pw1234", nickname: "李书记", orgId: colA.id }).user;
    const monitor = userStore.register({ username: "mon12", password: "pw1234", nickname: "王班长", orgId: clsA1.id }).user;
    const stuA1 = userStore.register({ username: "stua1", password: "pw1234", nickname: "A1同学", orgId: clsA1.id }).user;
    const stuA2 = userStore.register({ username: "stua2", password: "pw1234", nickname: "A2同学", orgId: clsA2.id }).user;
    const stuB1 = userStore.register({ username: "stub1", password: "pw1234", nickname: "B1同学", orgId: clsB1.id }).user;

    setOrgManagers(tmpDir, colA.id, [dean1.id, dean2.id]);
    setOrgManagers(tmpDir, clsA1.id, [monitor.id]);
    setOrgManagers(tmpDir, clsB1.id, [monitor.id]);

    const deanCookie = await loginAsCookie(call, "dean1", "pw1234");
    const monCookie = await loginAsCookie(call, "mon12", "pw1234");
    const stuA2Cookie = await loginAsCookie(call, "stua2", "pw1234");
    const stuB1Cookie = await loginAsCookie(call, "stub1", "pw1234");

    // 1. 登录态返回管理员作用域，且允许任意节点不指定管理员
    const meDean = await call("GET", "/api/user/me", {}, { cookie: deanCookie });
    assert.equal(meDean.payload.user.isOrgManager, true);
    assert.ok(meDean.payload.user.manageableOrgIds.includes(clsA1.id));
    assert.ok(!meDean.payload.user.manageableOrgIds.includes(clsB1.id));
    assert.equal(listOrgsTree(tmpDir, { includeManagers: true }).find((x) => x.id === colA.id).managers.length, 2);
    assert.equal(listOrgsTree(tmpDir, { includeManagers: true }).find((x) => x.id === grdA.id).managers.length, 0);

    // 2. 学院管理员能看本院用户、创建本院班级并指派下级管理员，但不能动外院/全局超管/系统备份
    const deanUsers = await call("GET", "/api/admin/users", {}, { cookie: deanCookie });
    assert.ok(deanUsers.payload.users.some((u) => u.id === stuA1.id));
    assert.ok(!deanUsers.payload.users.some((u) => u.id === stuB1.id));
    assert.equal((await call("PUT", `/api/admin/orgs/${clsA2.id}/managers`, { userIds: [stuA2.id] }, { cookie: deanCookie })).status, 200);
    // 禁止指派管辖范围外的账号或超管担任下级管理员
    assert.equal((await call("PUT", `/api/admin/orgs/${clsA2.id}/managers`, { userIds: [stuB1.id] }, { cookie: deanCookie })).status, 403);
    assert.equal((await call("PUT", `/api/admin/orgs/${clsA2.id}/managers`, { userIds: [superAdm.id] }, { cookie: deanCookie })).status, 403);
    assert.equal((await call("PUT", `/api/admin/orgs/${colA.id}/managers`, { userIds: [dean1.id] }, { cookie: deanCookie })).status, 403);
    assert.equal((await call("PUT", `/api/admin/orgs/${clsB1.id}/managers`, { userIds: [stuB1.id] }, { cookie: deanCookie })).status, 403);
    assert.equal((await call("PUT", `/api/admin/users/${stuA1.id}/role`, { role: "admin" }, { cookie: deanCookie })).status, 401);
    assert.equal((await call("GET", "/api/admin/db/stats", {}, { cookie: deanCookie })).status, 401);
    assert.equal((await call("POST", `/api/admin/users/${stuB1.id}/password`, { newPassword: "hack123" }, { cookie: deanCookie })).status, 403);

    // 3. 兼管多班的班长可跨学院管 A1 和 B1 两个班，但不能管 A2，也不能改自身班级管理员
    const monUsers = await call("GET", "/api/admin/users", {}, { cookie: monCookie });
    assert.ok(monUsers.payload.users.some((u) => u.id === stuA1.id));
    assert.ok(monUsers.payload.users.some((u) => u.id === stuB1.id));
    assert.ok(!monUsers.payload.users.some((u) => u.id === stuA2.id));
    assert.equal((await call("PUT", `/api/admin/orgs/${clsA1.id}/managers`, { userIds: [] }, { cookie: monCookie })).status, 403);

    // 4. 邀请码按组织绑定与注册自动入班
    assert.equal((await call("POST", "/api/admin/invites", { code: "BADGLOBAL" }, { cookie: deanCookie })).status, 403);
    const invRes = await call("POST", "/api/admin/invites", { code: "CSA2_2026", orgId: clsA2.id }, { cookie: deanCookie });
    assert.equal(invRes.status, 200);
    const regRes = await call("POST", "/api/user/register", { username: "new_a2", password: "Password1", nickname: "新生A2", inviteCode: "CSA2_2026" });
    assert.equal(regRes.status, 200);
    assert.equal(regRes.payload.user.orgId, clsA2.id);

    // 5. 考试按上级组织（如年级/学院）定向发布，下属班级自动可考，外院拦截；分级管理员只能发自己管辖范围的考试
    const { bank } = store.createBank({ name: "数据结构" });
    store.importQuestions(bank.id, [{ title: "栈的特点是？", type: "0", options: ["先进后出", "先进先出"], answers: ["先进后出"] }]);
    // 全局系统与安全策略端点仍仅限超管
    assert.equal((await call("POST", "/api/admin/db/maintain", {}, { cookie: deanCookie })).status, 401);
    // 院长不能发全员考试（空 targetOrgIds）
    assert.equal((await call("POST", "/api/exams", { title: "全校统考", bankId: bank.id, questionCount: 1 }, { cookie: deanCookie })).status, 403);
    // 院长发布面向 2024级（grdA）的考试，即使伪造 targetGroups 指向外院也会被清洗剥离
    const exRes = await call("POST", "/api/exams", { title: "2024级期中", bankId: bank.id, questionCount: 1, targetOrgIds: [grdA.id], targetGroups: ["英语1班"] }, { cookie: deanCookie });
    assert.equal(exRes.status, 200);
    assert.deepEqual(exRes.payload.exam.targetGroups, []);
    const examId = exRes.payload.exam.id;

    // 加密题库未带访问密码时，分级管理员不得直接组卷套题
    const { bank: lockedBank } = store.createBank({ name: "机密题库", password: "vip888" });
    store.importQuestions(lockedBank.id, [{ title: "保密题", type: "0", options: ["A", "B"], answers: ["A"] }]);
    assert.equal((await call("POST", "/api/exams", { title: "盗卷测试", bankId: lockedBank.id, questionCount: 1, targetOrgIds: [grdA.id] }, { cookie: deanCookie })).status, 403);
    assert.equal((await call("POST", "/api/exams", { title: "授权测验", bankId: lockedBank.id, questionCount: 1, targetOrgIds: [grdA.id], bankPassword: "vip888" }, { cookie: deanCookie })).status, 200);

    // A2同学可见且能进考场，B1同学不可见且无法拉题，兼管 A1+B1 的班长因未管整个 grdA 也不能编辑该场考试
    const listA2 = await call("GET", "/api/exams", {}, { cookie: stuA2Cookie });
    assert.ok(listA2.payload.exams.some((e) => e.id === examId));
    const listB1 = await call("GET", "/api/exams", {}, { cookie: stuB1Cookie });
    assert.ok(!listB1.payload.exams.some((e) => e.id === examId));
    assert.equal((await call("GET", `/api/exams/${examId}`, {}, { cookie: stuB1Cookie })).status, 403);
    assert.equal((await call("PUT", `/api/exams/${examId}`, { title: "篡改" }, { cookie: monCookie })).status, 403);
    assert.equal((await call("PUT", `/api/exams/${examId}`, { title: "2024级期中修订" }, { cookie: deanCookie })).status, 200);

    // 6. 排行榜支持按学院/年级级联筛选，且分级管理员仅可屏蔽本管辖范围内学员
    userStore.saveBankProgress(stuA1.id, bank.id, {}, { answered: 10, correct: 9, seconds: 60 });
    userStore.saveBankProgress(stuB1.id, bank.id, {}, { answered: 8, correct: 7, seconds: 50 });
    const rankColA = await call("GET", `/api/ranking?orgId=${colA.id}`, {}, { cookie: superCookie });
    assert.ok(rankColA.payload.leaderboard.some((r) => r.id === stuA1.id));
    assert.ok(!rankColA.payload.leaderboard.some((r) => r.id === stuB1.id));
    assert.equal((await call("PUT", `/api/admin/users/${stuA1.id}/ranking-exclude`, { excluded: true }, { cookie: monCookie })).status, 200);
    assert.equal((await call("PUT", `/api/admin/users/${stuA2.id}/ranking-exclude`, { excluded: true }, { cookie: monCookie })).status, 403);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
