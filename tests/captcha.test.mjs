import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs } from "../lib/core/db.mjs";
import { handle as handleRecoveryRoutes } from "../lib/routes/recovery-routes.mjs";
import { clearCaptchaRuntimeState, createCaptchaChallenge, verifyCaptchaChallenge } from "../lib/services/captcha.mjs";
import { handleUserLoginWithSecurity, handleUserRegisterWithSecurity } from "../lib/services/security-guard.mjs";
import { saveSecurityPolicy } from "../lib/services/security-policy.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

test("离线 SVG 图形人机验证：一次性防重放 + 注册/找回必验 + 登录错 2 次智能触发 + 策略关闭", async () => {
  const prevEnforce = process.env.QS_ENFORCE_CAPTCHA;
  process.env.QS_ENFORCE_CAPTCHA = "1";
  clearCaptchaRuntimeState();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-captcha-"));
  try {
    const userStore = createUserStore(dataDir);

    // 1. 挑战生成 SVG、大小写不敏感校验通过，且二次重放被拒绝
    const ch = createCaptchaChallenge({ scene: "register" });
    assert.match(ch.svg, /^<svg /);
    assert.equal(ch._testAnswer.length, 4);
    assert.equal(verifyCaptchaChallenge(ch.captchaId, ch._testAnswer.toLowerCase(), { scene: "register" }).ok, true);
    assert.equal(verifyCaptchaChallenge(ch.captchaId, ch._testAnswer, { scene: "register" }).ok, false);

    const mockReq = (urlPath) => ({
      method: "POST",
      url: urlPath,
      headers: { "user-agent": "TestAgent/1.0", host: "127.0.0.1:8787" },
      socket: { remoteAddress: "127.0.0.1" }
    });
    const callAuth = async (fn, urlPath, body) => {
      let status = 0;
      let payload = null;
      await fn(dataDir, mockReq(urlPath), { setHeader: () => {} }, body, {
        userStore,
        sendJson: (_r, c, d) => { status = c; payload = d; }
      });
      return { status, payload };
    };

    // 2. 智能模式下：注册无验证码应被拦截（400 needCaptcha），带有效验证码通过
    const regNoCap = await callAuth(handleUserRegisterWithSecurity, "/api/user/register", {
      username: "cap_stu", password: "Password123!"
    });
    assert.equal(regNoCap.status, 400);
    assert.equal(regNoCap.payload.needCaptcha, true);

    const regCh = createCaptchaChallenge({ scene: "register" });
    const regOk = await callAuth(handleUserRegisterWithSecurity, "/api/user/register", {
      username: "cap_stu", password: "Password123!", captchaId: regCh.captchaId, captchaCode: regCh._testAnswer
    });
    assert.equal(regOk.status, 200);

    // 3. 智能模式下：登录第 1、2 次密码错误不强制验证码；第 3 次起必须提供图形验证码
    const f1 = await callAuth(handleUserLoginWithSecurity, "/api/user/login", { username: "cap_stu", password: "Wrong1!" });
    const f2 = await callAuth(handleUserLoginWithSecurity, "/api/user/login", { username: "cap_stu", password: "Wrong2!" });
    assert.equal(f1.status, 401);
    assert.equal(f2.status, 401);

    const f3NoCap = await callAuth(handleUserLoginWithSecurity, "/api/user/login", { username: "cap_stu", password: "Password123!" });
    assert.equal(f3NoCap.status, 400);
    assert.equal(f3NoCap.payload.needCaptcha, true);

    const loginCh = createCaptchaChallenge({ scene: "login" });
    const loginOk = await callAuth(handleUserLoginWithSecurity, "/api/user/login", {
      username: "cap_stu", password: "Password123!", captchaId: loginCh.captchaId, captchaCode: loginCh._testAnswer
    });
    assert.equal(loginOk.status, 200);

    // 4. 账号找回预检在智能模式下必须通过图形验证码
    let lkStatus = 0;
    let lkPayload = null;
    await handleRecoveryRoutes(
      mockReq("/api/auth/recovery-lookup"),
      { setHeader: () => {} },
      new URL("http://127.0.0.1:8787/api/auth/recovery-lookup"),
      {
        userStore, dataDir,
        readBody: async () => ({ username: "cap_stu" }),
        sendJson: (_r, c, d) => { lkStatus = c; lkPayload = d; }
      }
    );
    assert.equal(lkStatus, 400);
    assert.equal(lkPayload.needCaptcha, true);

    // 5. 安全中心关闭人机验证（captchaMode: "off"）后，注册不再拦截
    saveSecurityPolicy(dataDir, { access: { captchaMode: "off" } });
    const regOff = await callAuth(handleUserRegisterWithSecurity, "/api/user/register", {
      username: "cap_stu2", password: "Password123!"
    });
    assert.equal(regOff.status, 200);
  } finally {
    if (prevEnforce === undefined) delete process.env.QS_ENFORCE_CAPTCHA;
    else process.env.QS_ENFORCE_CAPTCHA = prevEnforce;
    clearCaptchaRuntimeState();
    closeAllDbs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
