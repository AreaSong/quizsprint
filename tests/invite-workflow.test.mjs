import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { createOrgUnit } from "../lib/stores/org-store.mjs";
import { createInviteCode } from "../lib/stores/session-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { listUsersPaged } from "../lib/stores/user-batch.mjs";
import {
  listAdminPermissionRequests,
  listMyPermissionItems,
  redeemInviteCodeForUser,
  respondDirectOrgInvite,
  reviewCodeApplyRequest,
  sendDirectOrgManagerInvite,
  updateUserStudentNo
} from "../lib/stores/invite-workflow-store.mjs";
import { listUserMessages } from "../lib/stores/message-store.mjs";

const makeTmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "qs-invite-wf-"));

test("StudentNo binding uniqueness, self-lockout protection, admin override and paged search", () => {
  const dir = makeTmpDir();
  try {
    const userStore = createUserStore(dir);
    const u1 = userStore.register({ username: "stu_a", password: "Password123", nickname: "甲同学" }).user;
    const u2 = userStore.register({ username: "stu_b", password: "Password123", nickname: "乙同学" }).user;

    // 首次自助绑定学号成功
    const bind1 = updateUserStudentNo(dir, u1.id, "20240101");
    assert.equal(bind1.ok, true);
    assert.equal(userStore.getUserById(u1.id).studentNo, "20240101");

    // 绑定后普通用户不可擅自更改
    const selfChange = updateUserStudentNo(dir, u1.id, "20240999");
    assert.ok(selfChange.error && selfChange.error.includes("锁定"));

    // 另一账号不可冒用已绑定的学号
    const dupBind = updateUserStudentNo(dir, u2.id, "20240101");
    assert.ok(dupBind.error && dupBind.error.includes("已被其他账号绑定"));

    // 账号管理搜索支持按学号精确反查
    const searched = listUsersPaged(getDb(dir), { keyword: "20240101" });
    assert.equal(searched.users.length, 1);
    assert.equal(searched.users[0].id, u1.id);

    // 管理员可覆盖修正
    const adminFix = updateUserStudentNo(dir, u1.id, "20240108", { isAdmin: true });
    assert.equal(adminFix.ok, true);
    assert.equal(userStore.getUserById(u1.id).studentNo, "20240108");
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Versatile invite codes: direct join, cross-class approval, and mandatory admin approval for org_manager", () => {
  const dir = makeTmpDir();
  try {
    const userStore = createUserStore(dir);
    const admin = userStore.register({ username: "super_a", password: "Password123", role: "admin", nickname: "超管" }).user;
    const stu = userStore.register({ username: "stu_join", password: "Password123", nickname: "待入班学员" }).user;
    const teacher = userStore.register({ username: "teacher_1", password: "Password123", nickname: "张老师" }).user;

    const college = createOrgUnit(dir, { name: "计算机学院", type: "college" }).unit;
    const cls1 = createOrgUnit(dir, { name: "软件1班", type: "class", parentId: college.id }).unit;
    const cls2 = createOrgUnit(dir, { name: "软件2班", type: "class", parentId: college.id }).unit;

    const superActor = { isSuperAdmin: true, user: admin, manageableSet: new Set([college.id, cls1.id, cls2.id]), scope: { strictDescendantOrgIds: [cls1.id, cls2.id] } };

    // 1. 无班级老账号填普通免审入班码 -> 即时入班
    const invCls1 = createInviteCode(dir, { code: "CLS1FREE", orgId: cls1.id, grantRole: "member", requireApproval: false, createdBy: admin.id }).invite;
    const r1 = redeemInviteCodeForUser(dir, stu, { code: invCls1.code });
    assert.equal(r1.ok, true);
    assert.equal(r1.mode, "joined");
    assert.equal(userStore.getUserById(stu.id).orgId, cls1.id);

    // 2. 已有班级的老账号填另一班级普通码 -> 强制走管理员审批防乱串班
    const invCls2 = createInviteCode(dir, { code: "CLS2CODE", orgId: cls2.id, grantRole: "member", requireApproval: false, createdBy: admin.id }).invite;
    const r2 = redeemInviteCodeForUser(dir, stu, { code: invCls2.code, note: "申请转班" });
    assert.equal(r2.ok, true);
    assert.equal(r2.mode, "pending");
    assert.equal(userStore.getUserById(stu.id).orgId, cls1.id); // 审批前仍在原班

    // 3. 管理权限邀请码强制 requireApproval = true，填码不直接赋权，须管理员批准后生效
    const invMgr = createInviteCode(dir, { code: "MGR2026", orgId: college.id, grantRole: "org_manager", requireApproval: false, createdBy: admin.id }).invite;
    assert.equal(invMgr.requireApproval, true);
    const rMgr = redeemInviteCodeForUser(dir, teacher, { code: invMgr.code, note: "计算机学院张老师" });
    assert.equal(rMgr.ok, true);
    assert.equal(rMgr.mode, "pending");
    assert.equal(Boolean(getDb(dir).prepare("SELECT 1 FROM org_managers WHERE org_id = ? AND user_id = ?").get(college.id, teacher.id)), false);

    // 管理员审批通过后写入 org_managers 并推送站内通知
    const pendingList = listAdminPermissionRequests(dir, superActor);
    const mgrReq = pendingList.find((x) => x.id === rMgr.requestId);
    assert.ok(mgrReq && mgrReq.status === "pending");
    const reviewed = reviewCodeApplyRequest(dir, superActor, mgrReq.id, { approve: true, reviewNote: "核实通过" });
    assert.equal(reviewed.ok, true);
    assert.equal(Boolean(getDb(dir).prepare("SELECT 1 FROM org_managers WHERE org_id = ? AND user_id = ?").get(college.id, teacher.id)), true);
    assert.ok((listUserMessages(dir, teacher.id).items || []).some((m) => m.title.includes("组织管理员权限")));
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Direct org manager invite requires recipient consent and enforces strict descendant scope", () => {
  const dir = makeTmpDir();
  try {
    const userStore = createUserStore(dir);
    const admin = userStore.register({ username: "root_mgr", password: "Password123", role: "admin", nickname: "超管" }).user;
    const dean = userStore.register({ username: "dean_1", password: "Password123", nickname: "院长" }).user;
    const teacher = userStore.register({ username: "teacher_2", password: "Password123", nickname: "李老师" }).user;

    const college = createOrgUnit(dir, { name: "信工学院", type: "college" }).unit;
    const major = createOrgUnit(dir, { name: "人工智能", type: "major", parentId: college.id }).unit;

    // 分级管理员（仅管辖 college，严格下级只有 major）不能邀请平级 college 管理员
    const scopedActor = { isSuperAdmin: false, user: dean, manageableSet: new Set([college.id, major.id]), scope: { strictDescendantOrgIds: [major.id] } };
    const blocked = sendDirectOrgManagerInvite(dir, scopedActor, { orgId: college.id, targetUserId: teacher.id });
    assert.ok(blocked.error && blocked.error.includes("下级"));

    // 邀请下级 major 管理员成功 -> 受邀人同意前不生效
    const sent = sendDirectOrgManagerInvite(dir, scopedActor, { orgId: major.id, targetUserId: teacher.id, note: "请协助管理本专业" });
    assert.equal(sent.ok, true);
    assert.equal(Boolean(getDb(dir).prepare("SELECT 1 FROM org_managers WHERE org_id = ? AND user_id = ?").get(major.id, teacher.id)), false);

    // 受邀人个人中心可见待确认邀请，同意后正式生效并通知邀请人
    const myItems = listMyPermissionItems(dir, teacher.id);
    assert.equal(myItems.incomingInvites.length, 1);
    const accepted = respondDirectOrgInvite(dir, teacher, myItems.incomingInvites[0].id, { accept: true });
    assert.equal(accepted.ok, true);
    assert.equal(Boolean(getDb(dir).prepare("SELECT 1 FROM org_managers WHERE org_id = ? AND user_id = ?").get(major.id, teacher.id)), true);
    assert.ok((listUserMessages(dir, dean.id).items || []).some((m) => m.title.includes("同意生效")));
    assert.ok(admin.id);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2: Org course inheritance, direct course invite, leave org/course while preserving progress", async () => {
  const { createStore } = await import("../lib/stores/store.mjs");
  const {
    filterVisibleBanks,
    filterVisibleSubjects,
    getMyCoursesSummary,
    leaveUserOrg,
    leaveUserSubject,
    setOrgSubjectIds
  } = await import("../lib/stores/course-access-store.mjs");
  const dir = makeTmpDir();
  try {
    const qStore = createStore(dir);
    const userStore = createUserStore(dir);
    const stu = userStore.register({ username: "course_stu", password: "Password123", nickname: "选课学员" }).user;
    const major = createOrgUnit(dir, { name: "软件工程", type: "major" }).unit;
    const cls = createOrgUnit(dir, { name: "软工2401", type: "class", parentId: major.id }).unit;

    const subPub = qStore.createSubject({ name: "公共思政" }).subject;
    const subMajor = qStore.createSubject({ name: "专业数据结构" }).subject;
    const subElective = qStore.createSubject({ name: "跨专业选修AI" }).subject;
    const bankPub = qStore.createBank({ name: "思政题库", subjectId: subPub.id }).bank;
    const bankMajor = qStore.createBank({ name: "数据结构题库", subjectId: subMajor.id }).bank;
    const bankElective = qStore.createBank({ name: "AI选修题库", subjectId: subElective.id }).bank;

    // 绑定专属课程：subMajor 归属 major，subElective 归属另一未加入组织（先挂到 major 的另一分支或单独组织）
    const otherOrg = createOrgUnit(dir, { name: "人工智能学院", type: "college" }).unit;
    assert.equal(setOrgSubjectIds(dir, major.id, [subMajor.id]).ok, true);
    assert.equal(setOrgSubjectIds(dir, otherOrg.id, [subElective.id]).ok, true);

    const allSubs = qStore.listSubjects();
    const allBanks = qStore.listBanks();

    // 1. 未入班、未选课时：只看见公共课，看不见两个专属课
    let visSubs = filterVisibleSubjects(dir, allSubs, { user: userStore.getUserById(stu.id) }).map((s) => s.id);
    assert.ok(visSubs.includes(subPub.id));
    assert.ok(!visSubs.includes(subMajor.id));
    assert.ok(!visSubs.includes(subElective.id));
    let visBanks = filterVisibleBanks(dir, allBanks, { user: userStore.getUserById(stu.id) }).map((b) => b.id);
    assert.ok(visBanks.includes(bankPub.id) && !visBanks.includes(bankMajor.id) && !visBanks.includes(bankElective.id));

    // 2. 通过纯课程邀请码单独接入 subElective（不入班）
    const invCourseOnly = createInviteCode(dir, { code: "AI_ONLY", orgId: "", subjectIds: [subElective.id] }).invite;
    const rCourse = redeemInviteCodeForUser(dir, stu, { code: invCourseOnly.code });
    assert.equal(rCourse.ok, true);
    assert.equal(rCourse.mode, "courses");
    assert.equal(userStore.getUserById(stu.id).orgId, ""); // 依然未入班
    visSubs = filterVisibleSubjects(dir, allSubs, { user: userStore.getUserById(stu.id) }).map((s) => s.id);
    assert.ok(visSubs.includes(subElective.id) && !visSubs.includes(subMajor.id));

    // 3. 加入班级 cls -> 自动继承上级 major 的课程 subMajor
    const invCls = createInviteCode(dir, { code: "JOIN_CLS", orgId: cls.id }).invite;
    assert.equal(redeemInviteCodeForUser(dir, stu, { code: invCls.code }).mode, "joined");
    visSubs = filterVisibleSubjects(dir, allSubs, { user: userStore.getUserById(stu.id) }).map((s) => s.id);
    assert.ok(visSubs.includes(subMajor.id) && visSubs.includes(subElective.id));

    // 写入真实题目与刷题历史记录，验证退班/退课绝不删历史数据
    qStore.upsertQuestion(bankMajor.id, { title: "栈的特点是？", type: "0", options: ["LIFO", "FIFO"], answers: ["LIFO"] });
    const q1 = qStore.loadBankQuestions(bankMajor.id)[0];
    userStore.saveBankProgress(stu.id, bankMajor.id, { masteredIds: [q1.id], notes: { [q1.id]: "核心笔记" } });
    const summaryBefore = getMyCoursesSummary(dir, userStore.getUserById(stu.id));
    assert.equal(summaryBefore.inheritedCourses.length, 1);
    assert.equal(summaryBefore.directCourses.length, 1);

    // 4. 退出班级 -> 继承课程 subMajor 自动收回，但独立选修课 subElective 与历史刷题记录均保留
    assert.equal(leaveUserOrg(dir, stu.id).ok, true);
    visSubs = filterVisibleSubjects(dir, allSubs, { user: userStore.getUserById(stu.id) }).map((s) => s.id);
    assert.ok(!visSubs.includes(subMajor.id));
    assert.ok(visSubs.includes(subElective.id));
    assert.deepEqual(userStore.loadProgress(stu.id).banks[bankMajor.id].masteredIds, [q1.id]);

    // 5. 退出独立选修课程 subElective -> 该课收回
    assert.equal(leaveUserSubject(dir, stu.id, subElective.id).ok, true);
    visSubs = filterVisibleSubjects(dir, allSubs, { user: userStore.getUserById(stu.id) }).map((s) => s.id);
    assert.ok(!visSubs.includes(subElective.id));
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
