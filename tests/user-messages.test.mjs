import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import {
  createUserMessage,
  getUnreadMessageCount,
  listDmConversations,
  listDmThread,
  listUserMessages,
  markMessagesRead,
  searchMessagePeers,
  sendAdminMessages,
  sendStudentDm,
  setUserMessageBlock,
  setUserMessagePinned
} from "../lib/stores/message-store.mjs";
import { createOrgUnit } from "../lib/stores/org-store.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const makeEnv = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-messages-"));
  const userStore = createUserStore(dir);
  t.after(() => {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, userStore, db: getDb(dir) };
};

test("站内消息：系统通知、管理员定向发送、已读统计与删号级联清理", (t) => {
  const { dir, userStore, db } = makeEnv(t);
  const c1 = createOrgUnit(dir, { name: "计算机学院", type: "college" }).unit;
  const c2 = createOrgUnit(dir, { name: "经管学院", type: "college" }).unit;
  const u1 = userStore.register({ username: "m_u1", password: "Password123", nickname: "甲", orgId: c1.id }).user;
  const u2 = userStore.register({ username: "m_u2", password: "Password123", nickname: "乙", orgId: c2.id }).user;

  createUserMessage(dir, { userId: u1.id, kind: "system", title: "反馈回复", content: "已修复", actionRoute: "#account" });
  assert.equal(getUnreadMessageCount(dir, u1.id).notify, 1);

  // 分级管理员只能给管辖组织发送
  const orgActor = { isSuperAdmin: false, isOrgManager: true, user: u1, manageableSet: new Set([c1.id]) };
  assert.ok(sendAdminMessages(dir, { targetType: "orgs", targetOrgIds: [c2.id], title: "越权", content: "不应成功", actor: orgActor }).error);
  const okSend = sendAdminMessages(dir, { targetType: "orgs", targetOrgIds: [c1.id], title: "计科通知", content: "明早实验课", actor: orgActor });
  assert.equal(okSend.ok, true);
  assert.equal(okSend.sentCount, 1);
  assert.equal(getUnreadMessageCount(dir, u1.id).notify, 2);
  assert.equal(getUnreadMessageCount(dir, u2.id).notify, 0);

  // 全部标已读、单条标未读与置顶切换
  markMessagesRead(dir, u1.id, { all: true });
  assert.equal(getUnreadMessageCount(dir, u1.id).total, 0);
  const allMsgs = listUserMessages(dir, u1.id).items;
  assert.equal(allMsgs.length, 2);
  markMessagesRead(dir, u1.id, { ids: [allMsgs[0].id], unread: true });
  assert.equal(getUnreadMessageCount(dir, u1.id).notify, 1);
  assert.equal(setUserMessagePinned(dir, u1.id, allMsgs[0].id, true).pinned, true);
  assert.equal(listUserMessages(dir, u1.id).items.find((x) => x.id === allMsgs[0].id).meta.pinned, true);

  // 删号级联清理消息
  userStore.adminDeleteUser(u1.id);
  const left = db.prepare("SELECT COUNT(*) AS cnt FROM user_messages WHERE user_id = ?").get(u1.id).cnt;
  assert.equal(left, 0);
});

test("同学私信：同组织限制、考场静默锁防作弊、拉黑拦截与会话阅读", (t) => {
  const { dir, userStore, db } = makeEnv(t);
  const cls1 = createOrgUnit(dir, { name: "1班", type: "class" }).unit;
  const cls2 = createOrgUnit(dir, { name: "2班", type: "class" }).unit;
  const s1 = userStore.register({ username: "dm_s1", password: "Password123", nickname: "同学A", orgId: cls1.id }).user;
  const s2 = userStore.register({ username: "dm_s2", password: "Password123", nickname: "同学B", orgId: cls1.id }).user;
  const s3 = userStore.register({ username: "dm_s3", password: "Password123", nickname: "外班C", orgId: cls2.id }).user;

  // 默认 org 范围拦截跨班私信
  const crossDenied = sendStudentDm(dir, { senderUser: s1, recipientId: s3.id, content: "你好", siteConfig: { allowStudentDm: true, studentDmScope: "org" } });
  assert.equal(crossDenied.statusCode, 403);

  // 同班私信成功并生成双方会话
  const okDm = sendStudentDm(dir, { senderUser: s1, recipientId: s2.id, content: "这道题怎么做？", siteConfig: { allowStudentDm: true, studentDmScope: "org" } });
  assert.equal(okDm.ok, true);
  assert.equal(getUnreadMessageCount(dir, s2.id).dm, 1);
  assert.equal(listDmConversations(dir, s2.id).length, 1);

  // s2 打开会话自动标已读
  const thread = listDmThread(dir, s2.id, s1.id);
  assert.equal(thread.items.length, 1);
  assert.equal(getUnreadMessageCount(dir, s2.id).dm, 0);

  // 考场静默锁：s2 处于 active 正式考试会话时，禁止私信收发
  const bank = createStore(dir).createBank({ name: "考场静默测试库" }).bank;
  createStore(dir).importQuestions(bank.id, [{ title: "测试题", type: "0", options: ["A", "B"], answers: ["A"] }], false);
  const exam = createExamStore(dir).createExam({ title: "静默考试", bankId: bank.id, questionCount: 1 }, createStore(dir).loadBankQuestions(bank.id)).exam;
  db.prepare("INSERT INTO exam_sessions (id, exam_id, user_id, student_key, student_name, student_no, started_at, expires_at, draft_answers_json, tab_switches, status, updated_at) VALUES ('es_dm', ?, ?, ?, '同学B', '', '2026-12-13T17:00:00+08:00', '2099-01-01T00:00:00+08:00', '{}', 0, 'active', '2026-12-13T17:00:00+08:00')").run(exam.id, s2.id, s2.id);
  const examBlocked = sendStudentDm(dir, { senderUser: s1, recipientId: s2.id, content: "答案是A", siteConfig: { allowStudentDm: true, studentDmScope: "org" } });
  assert.equal(examBlocked.statusCode, 403);
  db.prepare("DELETE FROM exam_sessions WHERE id = 'es_dm'").run();

  // 拉黑后拦截私信
  setUserMessageBlock(dir, s2.id, s1.id, true);
  const blockDenied = sendStudentDm(dir, { senderUser: s1, recipientId: s2.id, content: "能看到吗", siteConfig: { allowStudentDm: true, studentDmScope: "org" } });
  assert.equal(blockDenied.statusCode, 403);

  // 管理员（getUserById 返回 userRole: 'admin'，或仅带 role: 'admin'）均可跨组织搜索与私信全站启用用户
  const admRow = userStore.register({ username: "dm_admin", password: "Password123", nickname: "老师" }).user;
  db.prepare("UPDATE users SET role = 'admin', org_id = '' WHERE id = ?").run(admRow.id);
  const admUser = userStore.getUserById(admRow.id);
  assert.equal(admUser.userRole, "admin");
  const admPeers = searchMessagePeers(dir, admUser, "", { allowStudentDm: false, studentDmScope: "org" });
  assert.ok(admPeers.some((p) => p.id === s1.id));
  assert.ok(admPeers.some((p) => p.id === s3.id));
  const admPeersByRole = searchMessagePeers(dir, { id: admUser.id, role: "admin", orgId: "" }, "", { allowStudentDm: false, studentDmScope: "org" });
  assert.ok(admPeersByRole.some((p) => p.id === s1.id));
  const admSend = sendStudentDm(dir, { senderUser: admUser, recipientId: s3.id, content: "请查收作业", siteConfig: { allowStudentDm: false, studentDmScope: "org" } });
  assert.equal(admSend.ok, true);

  // 未分配组织的学员在 org 范围内可搜到管理员与同为未分班的学员，但不可跨组搜到已分班学员
  const lone = userStore.register({ username: "dm_lone", password: "Password123", nickname: "未分班学员" }).user;
  const lone2 = userStore.register({ username: "dm_lone2", password: "Password123", nickname: "未分班学员2" }).user;
  const lonePeers = searchMessagePeers(dir, userStore.getUserById(lone.id), "", { allowStudentDm: true, studentDmScope: "org" });
  assert.ok(lonePeers.some((p) => p.id === admUser.id));
  assert.ok(lonePeers.some((p) => p.id === lone2.id));
  assert.ok(!lonePeers.some((p) => p.id === s1.id));
});
