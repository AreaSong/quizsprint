import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUserCookie, createUserToken, getUserFromRequest, isAdminRequest } from "../lib/services/auth.mjs";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { handleAiExamRoutes } from "../lib/routes/ai-exam-routes.mjs";
import { handleExamRoutes } from "../lib/routes/exam-routes.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { handleOrgRoutes } from "../lib/routes/org-routes.mjs";
import { createOrgUnit, deleteOrgUnit, listOrgsTree, setOrgManagers, updateOrgUnit } from "../lib/stores/org-store.mjs";
import { getSiteConfig } from "../lib/stores/site-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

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
    const requireLoggedIn = (_r, res) => {
      const u = getUserFromRequest(req, userStore);
      if (u) return u;
      sendJson(res, 401, { code: 401, msg: "请先登录" });
      return null;
    };
    const ctx = {
      store, userStore, examStore, dataDir, uploadsDir,
      readBody: async () => body,
      sendJson, requireAdmin, requireGuestAllowed, audit: () => {}
    };
    const url = new URL(`http://127.0.0.1:8787${urlPath}`);
    if (await handleOrgRoutes(req, {}, url, ctx)) return result;
    if (await handleExamRoutes(req, {}, url, ctx, { requireLoggedIn })) return result;
    if (await handleAiExamRoutes(req, {}, url, ctx, { requireLoggedIn })) return result;
    if (await handleApiRoutes(req, {}, url, ctx)) return result;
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

    // 7. 定向考试引用组织时禁止删除该组织或上级；仅管理员 X-API-Key 可直接通过 API 绑定用户组织
    assert.equal((await call("DELETE", `/api/admin/orgs/${grdA.id}`, {}, { cookie: deanCookie })).status, 400);
    const apiKey = userStore.getApiKey();
    assert.equal((await call("GET", "/api/admin/orgs", {}, { headers: { "x-api-key": apiKey } })).status, 200);
    const apiBind = await call("PUT", `/api/admin/users/${stuB1.id}/profile`, { orgId: "", groupName: "高三复读班" }, { headers: { "x-api-key": apiKey } });
    assert.equal(apiBind.status, 200);
    assert.equal(apiBind.payload.user.groupName, "高三复读班");
    assert.ok(apiBind.payload.user.orgId);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("分级API Key、批量建树、花名册斜杠路径、服务端分页、学情分组织统计与考试报表增强", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-org-opt-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeServerCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    const su = userStore.register({ username: "su2", password: "pw1234", nickname: "超管2", role: "admin" }).user;
    const suCookie = await loginAsCookie(call, "su2", "pw1234");
    const mgr = userStore.register({ username: "col_mgr", password: "pw1234", nickname: "院管" }).user;
    const mgrCookie = await loginAsCookie(call, "col_mgr", "pw1234");

    // 1. 批量四级组织建树 + 幂等复用
    const b1 = await call("POST", "/api/admin/orgs/batch", {
      paths: [
        "智能学院/软件工程/2024级/1班",
        "智能学院/软件工程/2024级/2班",
        "材料学院/金属材料/2024级/1班"
      ]
    }, { cookie: suCookie });
    assert.equal(b1.status, 200);
    assert.equal(b1.payload.createdCount, 9);
    const b2 = await call("POST", "/api/admin/orgs/batch", {
      paths: ["智能学院/软件工程/2024级/1班", "智能学院/软件工程/2024级/3班"]
    }, { cookie: suCookie });
    assert.equal(b2.payload.createdCount, 1);
    assert.equal(b2.payload.reusedCount, 7);

    const orgList = (await call("GET", "/api/admin/orgs", {}, { cookie: suCookie })).payload.units;
    const findOrg = (name, parentId = null) => orgList.find((u) => u.name === name && (parentId === null || u.parentId === parentId));
    const aiCollege = findOrg("智能学院", "");
    const matCollege = findOrg("材料学院", "");
    const aiMajor = findOrg("软件工程", aiCollege.id);
    const aiGrade = findOrg("2024级", aiMajor.id);
    const aiCls1 = findOrg("1班", aiGrade.id);
    const matCls1 = orgList.find((u) => u.name === "1班" && u.pathLabel.startsWith("材料学院"));
    assert.ok(aiCollege && matCollege && aiCls1 && matCls1);

    // 2. 花名册斜杠路径导入 + 越权拦截
    await call("PUT", `/api/admin/orgs/${aiCollege.id}/managers`, { userIds: [mgr.id] }, { cookie: suCookie });
    const rosOk = await call("POST", "/api/admin/users/roster", {
      entries: [
        { username: "s_ai_1", nickname: "李一", groupName: "智能学院/软件工程/2024级/1班" },
        { username: "s_ai_2", nickname: "李二", groupName: "智能学院/软件工程/2024级/2班" },
        { username: "s_mat_denied", nickname: "外院生", groupName: "材料学院/金属材料/2024级/1班" }
      ]
    }, { cookie: mgrCookie });
    assert.equal(rosOk.status, 200);
    assert.equal(rosOk.payload.createdCount, 2);
    assert.equal(rosOk.payload.invalidCount, 1);
    const sMat = userStore.register({ username: "s_mat_1", password: "pw1234", nickname: "王材", orgId: matCls1.id }).user;
    assert.equal(sMat.orgId, matCls1.id);

    // 3. 分级 API Key：散列落库、层级单调衰减（跨院越权拦截）、禁止 Key 签发 Key、越权 403、停用与删除
    const outScopeKey = await call("POST", "/api/admin/scoped-keys", { name: "跨院越权尝试", scopeOrgIds: [matCollege.id] }, { cookie: mgrCookie });
    assert.equal(outScopeKey.status, 400);
    const devDenyKey = await call("POST", "/api/admin/scoped-keys", { name: "越权签发dev", tier: "dev", scopes: ["todo:read"] }, { cookie: mgrCookie });
    assert.equal(devDenyKey.status, 400);
    const skCreate = await call("POST", "/api/admin/scoped-keys", { name: "智能学院同步Key", scopeOrgIds: [aiCollege.id] }, { cookie: suCookie });
    assert.equal(skCreate.status, 200);
    assert.ok(skCreate.payload.rawKey.startsWith("ak_org_"));
    const dbKeyRow = getDb(tmpDir).prepare("SELECT key_hash FROM scoped_api_keys WHERE id = ?").get(skCreate.payload.key.id);
    assert.ok(dbKeyRow && dbKeyRow.key_hash !== skCreate.payload.rawKey);

    const keyHeaders = { "x-api-key": skCreate.payload.rawKey };
    const memInScope = await call("GET", `/api/admin/orgs/${aiCollege.id}/members`, {}, { headers: keyHeaders });
    assert.equal(memInScope.status, 200);
    assert.ok(memInScope.payload.members.some((m) => m.username === "s_ai_1"));
    const memOutScope = await call("GET", `/api/admin/orgs/${matCollege.id}/members`, {}, { headers: keyHeaders });
    assert.equal(memOutScope.status, 403);

    const pagedUsers = await call("GET", "/api/admin/users?paged=1&page=1&pageSize=1&kw=李", {}, { headers: keyHeaders });
    assert.equal(pagedUsers.status, 200);
    assert.equal(pagedUsers.payload.total, 2);
    assert.equal(pagedUsers.payload.totalPages, 2);
    assert.equal(pagedUsers.payload.users.length, 1);
    assert.equal(pagedUsers.payload.stats.total, 2);

    await call("PUT", `/api/admin/scoped-keys/${skCreate.payload.key.id}`, { enabled: false }, { cookie: suCookie });
    const disabledAttempt = await call("GET", `/api/admin/orgs/${aiCollege.id}/members`, {}, { headers: keyHeaders });
    assert.equal(disabledAttempt.status, 401);
    await call("DELETE", `/api/admin/scoped-keys/${skCreate.payload.key.id}`, {}, { cookie: suCookie });

    // 4. SQL 预聚合排行榜（mastered_count / notes_count）与按组织过滤高频错题
    const bank = store.createBank({ name: "组织测试题库" }).bank;
    store.importQuestions(bank.id, [
      { type: "1", title: "软件测试核心题", options: ["A", "B"], answers: ["A"] },
      { type: "1", title: "材料力学核心题", options: ["C", "D"], answers: ["C"] }
    ]);
    const [q1, q2] = store.loadBankQuestions(bank.id);
    assert.ok(q1 && q2);
    const sAi1 = userStore.listUsers().find((u) => u.username === "s_ai_1");
    userStore.saveBankProgress(sAi1.id, bank.id, {
      doneIds: [q1.id], wrongIds: [q1.id], masteredIds: [q1.id], favorites: [], notes: { [q1.id]: "复习重点" }, answers: { [q1.id]: "B" }
    }, { answered: 1, correct: 0, seconds: 12, questionId: q1.id });
    userStore.saveBankProgress(sMat.id, bank.id, {
      doneIds: [q2.id], wrongIds: [q2.id], masteredIds: [], favorites: [], notes: {}, answers: { [q2.id]: "D" }
    }, { answered: 1, correct: 0, seconds: 10, questionId: q2.id });

    const rankRes = await call("GET", "/api/ranking", {}, { cookie: suCookie });
    assert.equal(rankRes.status, 200);
    const aiRankRow = rankRes.payload.leaderboard.find((r) => r.id === sAi1.id);
    assert.equal(aiRankRow.masteredCount, 1);
    assert.equal(aiRankRow.notesCount, 1);
    assert.ok(aiRankRow.orgPath.includes("智能学院"));

    const statsAi = await call("GET", `/api/stats?orgId=${aiCollege.id}`, {}, { cookie: suCookie });
    assert.equal(statsAi.status, 200);
    assert.deepEqual(statsAi.payload.hotWrongQuestions.map((x) => x.questionId), [q1.id]);
    const statsMat = await call("GET", `/api/stats?orgId=${matCollege.id}`, {}, { cookie: suCookie });
    assert.deepEqual(statsMat.payload.hotWrongQuestions.map((x) => x.questionId), [q2.id]);

    // 5. 考试成绩单所属组织、orgBreakdown、Excel 列与组织删除引用保护
    const exRes = await call("POST", "/api/exams", {
      title: "学院联合测试",
      bankId: bank.id,
      durationMinutes: 20,
      targetOrgIds: [aiCollege.id, matCollege.id]
    }, { cookie: suCookie });
    assert.equal(exRes.status, 200);
    const exId = exRes.payload.exam.id;

    // 组织节点仍被考试关联时拒绝删除 (400)
    const delBlocked = await call("DELETE", `/api/admin/orgs/${aiCollege.id}`, {}, { cookie: suCookie });
    assert.equal(delBlocked.status, 400);
    assert.ok(delBlocked.payload.msg.includes("定向关联"));

    const sub1 = examStore.submitExam(exId, { userId: sAi1.id, userOrgId: sAi1.orgId, studentName: sAi1.nickname, studentNo: sAi1.username, answers: { [q1.id]: "A", [q2.id]: "C" } });
    const sub2 = examStore.submitExam(exId, { userId: sMat.id, userOrgId: sMat.orgId, studentName: sMat.nickname, studentNo: sMat.username, answers: { [q1.id]: "B", [q2.id]: "D" } });
    assert.ok(sub1.submission && sub2.submission);

    const subsRes = await call("GET", `/api/exams/${exId}/submissions`, {}, { cookie: suCookie });
    assert.equal(subsRes.status, 200);
    assert.ok(subsRes.payload.submissions.find((s) => s.userId === sAi1.id).orgPath.includes("智能学院"));

    const anaRes = await call("GET", `/api/exams/${exId}/analytics`, {}, { cookie: suCookie });
    assert.equal(anaRes.status, 200);
    assert.equal(anaRes.payload.orgBreakdown.length, 2);
    const xlsxOut = examStore.exportSubmissionsXlsx(exId);
    assert.ok(Buffer.isBuffer(xlsxOut?.buffer) && xlsxOut.buffer.length > 100);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
