import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { handle as handleRecoveryRoutes } from "../lib/routes/recovery-routes.mjs";
import { handle as handleSecurityRoutes } from "../lib/routes/security-routes.mjs";
import { buildBoundDeviceCookie, buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { handleUserLoginWithSecurity } from "../lib/services/security-guard.mjs";
import { generateTotpCode, getUserTotpInfo } from "../lib/services/totp.mjs";
import { saveGlobalFeaturePolicy } from "../lib/stores/feature-policy.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const invoke = async (handler, method, urlPath, { userStore, dataDir, user = null, body = null, audits = [], extraCookie = "" }) => {
  const url = new URL(`http://127.0.0.1:8787${urlPath}`);
  const cookies = [user ? buildUserCookie(createUserToken(user)).split(";")[0] : "", extraCookie].filter(Boolean).join("; ");
  let status = 0;
  let payload = null;
  const mockRes = { setHeader: () => {}, writeHead: (c) => { status = c; }, end: () => {} };
  await handler(
    { method, url: urlPath, headers: { cookie: cookies, host: "127.0.0.1:8787" }, socket: { remoteAddress: "127.0.0.1" } },
    mockRes,
    url,
    {
      userStore,
      dataDir,
      requireAdmin: () => user?.role === "admin",
      readBody: async () => body,
      sendJson: (_res, code, data) => { status = code; payload = data; },
      audit: (action, target, detail) => audits.push({ action, target, detail })
    }
  );
  return { status, payload };
};

test("离线恢复密钥自助改密 + 2FA 备用恢复码登录与自助解绑 + 人工兜底防枚举与超管强解全闭环", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-recovery-"));
  const audits = [];
  try {
    const userStore = createUserStore(dataDir);
    saveGlobalFeaturePolicy(dataDir, { allowUser2fa: true });
    const admReg = await userStore.registerAsync({ username: "rootadm", password: "Password123!", nickname: "超管" });
    getDb(dataDir).prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admReg.user.id);
    const adminUser = { ...admReg.user, role: "admin" };

    const stuReg = await userStore.registerAsync({ username: "stu_rec", password: "Password123!", nickname: "找回学员" });
    const stuUser = stuReg.user;

    // 1. 生成离线恢复密钥（需校验当前登录密码，明文仅下发一次）
    const rkBefore = await invoke(handleRecoveryRoutes, "GET", "/api/user/recovery-key", { userStore, dataDir, user: stuUser });
    assert.equal(rkBefore.payload.hasRecoveryKey, false);
    assert.equal(rkBefore.payload.hasPassword, true);
    const rkBadPwd = await invoke(handleRecoveryRoutes, "POST", "/api/user/recovery-key", {
      userStore, dataDir, user: stuUser, body: { password: "WrongPassword!" }
    });
    assert.equal(rkBadPwd.status, 403);
    const rkGen = await invoke(handleRecoveryRoutes, "POST", "/api/user/recovery-key", {
      userStore, dataDir, user: stuUser, body: { password: "Password123!" }, audits
    });
    assert.equal(rkGen.status, 200);
    assert.match(rkGen.payload.recoveryKey, /^QSRK-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.ok(audits.some((a) => a.action === "security.recovery_key_gen"));

    // 2. 开启 2FA 并获取 8 组一次性备用恢复码
    const setup = await invoke(handleSecurityRoutes, "POST", "/api/user/2fa/setup", { userStore, dataDir, user: stuUser });
    const confirmed = await invoke(handleSecurityRoutes, "POST", "/api/user/2fa/confirm", {
      userStore, dataDir, user: stuUser, body: { code: generateTotpCode(setup.payload.secret) }, audits
    });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.payload.recoveryCodes.length, 8);

    // 2.5 账号预检接口：不存在返回 404，真实账号仅返回匿名能力布尔值（不泄露昵称/学号/IP）
    const lkGhost = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-lookup", {
      userStore, dataDir, body: { username: "ghost_nobody" }
    });
    assert.equal(lkGhost.status, 404);
    const lkReal = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-lookup", {
      userStore, dataDir, body: { username: "stu_rec" }
    });
    assert.equal(lkReal.status, 200);
    assert.equal(lkReal.payload.hasRecoveryKey, true);
    assert.equal(lkReal.payload.totpEnabled, true);
    assert.equal(lkReal.payload.nickname, undefined);

    // 3. 凭离线恢复密钥自助重置密码：自动解除锁定、作废旧密钥、且保留 2FA 保护不被绕过
    getDb(dataDir).prepare("UPDATE users SET locked_until = '2099-01-01T00:00:00+08:00' WHERE id = ?").run(stuUser.id);
    const selfPwd = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-reset-password", {
      userStore, dataDir, body: { username: "stu_rec", recoveryKey: rkGen.payload.recoveryKey, newPassword: "NewPassword999!" }, audits
    });
    assert.equal(selfPwd.status, 200);
    assert.equal(getDb(dataDir).prepare("SELECT locked_until FROM users WHERE id = ?").get(stuUser.id)?.locked_until, "");
    assert.equal(getUserTotpInfo(dataDir, stuUser.id).enabled, true);
    assert.ok(audits.some((a) => a.action === "security.recovery_key_reset_pwd"));

    // 重放同一恢复密钥必须被拒绝
    const replayRk = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-reset-password", {
      userStore, dataDir, body: { username: "stu_rec", recoveryKey: rkGen.payload.recoveryKey, newPassword: "AnotherPassword1!" }
    });
    assert.equal(replayRk.status, 400);

    // 4. 用新密码 + 第 1 组 2FA 备用恢复码登录成功，重放同一恢复码被拒
    const rec1 = confirmed.payload.recoveryCodes[0];
    let loginStatus = 0;
    let loginPayload = null;
    await handleUserLoginWithSecurity(
      dataDir,
      { method: "POST", url: "/api/user/login", headers: { "user-agent": "TestAgent/1.0" }, socket: { remoteAddress: "127.0.0.1" } },
      { setHeader: () => {} },
      { username: "stu_rec", password: "NewPassword999!", totpCode: rec1 },
      { userStore, sendJson: (_r, c, d) => { loginStatus = c; loginPayload = d; } }
    );
    assert.equal(loginStatus, 200);
    assert.match(loginPayload.recoveryWarning || "", /剩余 7 \/ 8 组/);

    // 5. 凭新密码 + 第 2 组 2FA 备用恢复码一步自助解绑 2FA
    const selfDisable2fa = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-disable-2fa", {
      userStore, dataDir, body: { username: "stu_rec", password: "NewPassword999!", recoveryCode: confirmed.payload.recoveryCodes[1] }, audits
    });
    assert.equal(selfDisable2fa.status, 200);
    assert.equal(getUserTotpInfo(dataDir, stuUser.id).enabled, false);
    assert.ok(audits.some((a) => a.action === "security.recovery_2fa_self_disable"));

    // 6. 人工兜底申请：联系方式必填；不存在账号直接拦截绝不入库防刷；同账号重复提交自动合并
    const noContact = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-request", {
      userStore, dataDir, body: { username: "stu_rec", kind: "reset_password", note: "测试非法邮箱被拦截", contact: "qq:12345" }
    });
    assert.equal(noContact.status, 400);

    const reqGhost = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-request", {
      userStore, dataDir, body: { username: "ghost_nobody", kind: "reset_password", note: "不存在账号防刷库测试", contact: "wx:ghost" }
    });
    assert.equal(reqGhost.status, 404);

    // 6.5 构造历史受信任设备 + 题库错题笔记记录：新设备申诉转超管并带评分；同设备高分申诉直接签发一次性 resetToken 自助改密
    const db = getDb(dataDir);
    const devId = "DEV-TRUSTED-01";
    const devCookie = buildBoundDeviceCookie(devId, false).split(";")[0];
    db.prepare("INSERT INTO banks (id, name, created_at, updated_at) VALUES ('b_net', '计算机网络期末库', '2026-12-01', '2026-12-01')").run();
    db.prepare("INSERT INTO user_progress (user_id, bank_id, data_json, updated_at) VALUES (?, 'b_net', ?, '2026-12-20')").run(
      stuUser.id,
      JSON.stringify({ notes: { q1: { text: "TCP三次握手与四次挥手必考" } }, wrong: ["q1"] })
    );
    db.prepare("INSERT INTO login_logs (id, user_id, username, status, ip, device_id, os_detail, created_at) VALUES ('ll_1', ?, 'stu_rec', 'success', '127.0.0.1', ?, 'macOS 15', '2026-12-20 10:00:00')").run(stuUser.id, devId);

    // 6.4 渐进式连锁核验探测：同设备第 1 轮答对昵称（40+15+15=70）即刻提前通关；陌生设备第 1 轮不通过并提示进入第 2 轮
    const stepEarlyPass = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-check-step", {
      userStore, dataDir, extraCookie: devCookie,
      body: { username: "stu_rec", kind: "reset_password", round: 1, evidence: { nickname: "找回学员" } }
    });
    assert.equal(stepEarlyPass.status, 200);
    assert.equal(stepEarlyPass.payload.passed, true);
    assert.ok(stepEarlyPass.payload.resetToken);

    const stepNewDev = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-check-step", {
      userStore, dataDir,
      body: { username: "stu_rec", kind: "reset_password", round: 1, evidence: { nickname: "找回学员" } }
    });
    assert.equal(stepNewDev.status, 200);
    assert.equal(stepNewDev.payload.passed, false);
    assert.equal(stepNewDev.payload.needMore, true);

    // 陌生新设备两轮全错（0分）应直接 rejected，绝不放行进人工队列
    const stepAllWrong = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-check-step", {
      userStore, dataDir,
      body: { username: "stu_rec", kind: "reset_password", round: 2, evidence: { nickname: "完全瞎填", studentNo: "9999999" } }
    });
    assert.equal(stepAllWrong.status, 200);
    assert.equal(stepAllWrong.payload.rejected, true);

    const reqAllWrong = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-request", {
      userStore, dataDir,
      body: { username: "stu_rec", kind: "reset_password", contact: "bad@example.com", evidence: { nickname: "完全瞎填" } }
    });
    assert.equal(reqAllWrong.status, 400);
    assert.equal(reqAllWrong.payload.rejected, true);

    const autoRes = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-request", {
      userStore, dataDir, extraCookie: devCookie,
      body: {
        username: "stu_rec", kind: "reset_password", contact: "qq:12345",
        evidence: { nickname: "找回学员", commonOs: "macOS", recentBank: "计算机网络", studyKeyword: "三次握手" }
      }
    });
    assert.equal(autoRes.status, 200);
    assert.equal(autoRes.payload.autoApproved, true);
    assert.ok(autoRes.payload.score >= 70);
    assert.ok(autoRes.payload.resetToken);

    const doneAuto = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-complete-auto-reset", {
      userStore, dataDir, body: { resetToken: autoRes.payload.resetToken, newPassword: "AutoResetPwd777!" }, audits
    });
    assert.equal(doneAuto.status, 200);
    assert.ok(audits.some((a) => a.action === "security.recovery_appeal_auto_reset"));
    assert.ok(db.prepare("SELECT 1 FROM security_events WHERE event_type = 'recovery_auto_reset' AND username = 'stu_rec'").get());

    // 同一 resetToken 重放必须被拒
    const replayTok = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-complete-auto-reset", {
      userStore, dataDir, body: { resetToken: autoRes.payload.resetToken, newPassword: "AnotherPwd888!" }
    });
    assert.equal(replayTok.status, 400);

    // 陌生新设备（无 devCookie）提交申诉：不自动改密，转入超管队列且附带评分
    const reqReal = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-request", {
      userStore, dataDir, body: { username: "stu_rec", kind: "reset_password", note: "恢复密钥丢失，我是找回学员", contact: "stu@example.com", evidence: { nickname: "找回学员", recentBank: "计算机网络" } }
    });
    const reqDup = await invoke(handleRecoveryRoutes, "POST", "/api/auth/recovery-request", {
      userStore, dataDir, body: { username: "stu_rec", kind: "reset_password", note: "补充学号 2024001", contact: "stu@example.com", evidence: { nickname: "找回学员", recentBank: "计算机网络" } }
    });
    assert.equal(reqReal.status, 200);
    assert.equal(reqReal.payload.autoApproved, false);
    assert.equal(reqDup.status, 200);

    const listRes = await invoke(handleRecoveryRoutes, "GET", "/api/admin/recovery-requests?status=pending", {
      userStore, dataDir, user: adminUser
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.payload.summary.pending, 1);
    assert.ok(listRes.payload.items[0].score > 0);
    const realItem = listRes.payload.items.find((x) => x.username === "stu_rec");
    assert.equal(realItem?.matchedUser?.id, stuUser.id);
    assert.match(realItem?.note || "", /2024001/);

    // 7. 超管禁止自解绑 2FA；标记处理写审计
    const selfResetRes = await invoke(handleRecoveryRoutes, "POST", `/api/admin/users/${adminUser.id}/2fa/reset`, {
      userStore, dataDir, user: adminUser, audits
    });
    assert.equal(selfResetRes.status, 400);

    const patchRes = await invoke(handleRecoveryRoutes, "PATCH", `/api/admin/recovery-requests/${realItem.id}`, {
      userStore, dataDir, user: adminUser, body: { status: "resolved", adminNote: "已核验并答复" }, audits
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.payload.request.status, "resolved");
    assert.ok(audits.some((a) => a.action === "security.recovery_handle"));
  } finally {
    closeAllDbs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
