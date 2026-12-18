import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeAllDbs } from "../lib/core/db.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { generateTotpCode } from "../lib/services/totp.mjs";
import { createOrgUnit, deleteOrgUnit } from "../lib/stores/org-store.mjs";
import { getOrgPolicyOverridesMap, resolveEffectiveFeaturePolicy, saveGlobalFeaturePolicy, saveOrgPolicyOverride } from "../lib/stores/feature-policy.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { buildQrMatrix, renderQrCodeSvg } from "../public/js/ui/qrcode-svg.js";

const createHarness = (dataDir) => {
  const uploadsDir = path.join(dataDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  const store = createStore(dataDir);
  const userStore = createUserStore(dataDir);
  const examStore = createExamStore(dataDir);
  const req = async (method, urlPath, body = {}, { cookie = "", admin = false } = {}) => {
    let status = 0;
    let json = null;
    let text = "";
    let outHeaders = {};
    const headers = {
      ...(cookie ? { cookie } : {}),
      ...(admin ? { "x-api-key": userStore.getApiKey() } : {})
    };
    const fakeReq = { method, headers, socket: { remoteAddress: "127.0.0.1" } };
    const fakeRes = {
      writeHead(code, hdrs = {}) { status = code; outHeaders = hdrs; },
      end(chunk = "") {
        text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk || "");
        try { json = JSON.parse(text); } catch { /* raw */ }
      }
    };
    const sendJson = (_r, code, payload, extraHeaders = {}) => {
      status = code;
      json = payload;
      outHeaders = extraHeaders;
    };
    await handleApiRoutes(fakeReq, fakeRes, new URL(`http://127.0.0.1:8787${urlPath}`), {
      store,
      userStore,
      examStore,
      dataDir,
      uploadsDir,
      repoDir: process.cwd(),
      readBody: async () => body,
      sendJson,
      audit: () => {},
      pickLocalAiConfig: (b) => b?.aiConfig || {},
      requireAdmin: () => Boolean(admin),
      requireGuestAllowed: () => true
    });
    const rawSetCookie = outHeaders["Set-Cookie"] || outHeaders["set-cookie"] || "";
    const nextCookie = Array.isArray(rawSetCookie)
      ? rawSetCookie.map((c) => c.split(";")[0]).join("; ")
      : String(rawSetCookie).split(";")[0];
    return { status, json, text, cookie: nextCookie };
  };
  return { req, store, userStore };
};

test("离线 QR Code SVG 生成器覆盖 V1-V10 标准矩阵与 otpauth URI", () => {
  const shortUri = "otpauth://totp/QuizSprint%3Aadmin?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=QuizSprint&algorithm=SHA1&digits=6&period=30";
  const longUri = "otpauth://totp/QuizSprint%3Along_student_account_2026_01?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=QuizSprint&algorithm=SHA1&digits=6&period=30&extra=1234567890";
  const mat1 = buildQrMatrix(shortUri);
  const mat2 = buildQrMatrix(longUri);
  assert.ok(mat1.length >= 41 && (mat1.length - 17) % 4 === 0);
  assert.ok(mat2.length >= 45 && (mat2.length - 17) % 4 === 0);
  assert.equal(mat2[6][22], 1);
  assert.equal(mat2[22][6], 1);
  const svg = renderQrCodeSvg(shortUri, { size: 168 });
  assert.ok(svg.startsWith("<svg") && svg.includes('fill="#ffffff"') && svg.includes("<path"));
});

test("组织权限继承、进度 HMAC 防跨号与防篡改、AI/重置/匿名/自助 2FA 治理全链路", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-policy-2fa-"));
  const { req, userStore } = createHarness(tmpDir);
  try {
    const college = createOrgUnit(tmpDir, { name: "计算机学院", type: "college" }).unit;
    const cls = createOrgUnit(tmpDir, { name: "软件1班", type: "class", parentId: college.id }).unit;

    const regA = await req("POST", "/api/user/register", { username: "stu_a", password: "Password123!", nickname: "甲同学" });
    assert.equal(regA.status, 200);
    userStore.adminUpdateUser(regA.json.user.id, { orgId: cls.id });
    const cookieA = regA.cookie;
    const regB = await req("POST", "/api/user/register", { username: "stu_b", password: "Password123!", nickname: "乙同学" });
    assert.equal(regB.status, 200);
    userStore.adminUpdateUser(regB.json.user.id, { orgId: cls.id });
    const cookieB = regB.cookie;

    const bkRes = await req("POST", "/api/banks", { name: "策略测试库" }, { admin: true });
    const bankId = bkRes.json.bank.id;
    await req("POST", "/api/user/progress", {
      bankId,
      bankData: { wrongIds: ["q1"], masteredIds: ["q2"], records: { q2: { correct: true } } },
      dailyDelta: { answered: 2, correct: 1, seconds: 120 }
    }, { cookie: cookieA });

    const expA = await req("GET", "/api/user/progress/export", null, { cookie: cookieA });
    assert.equal(expA.status, 200);
    assert.equal(expA.json.format, "quizsprint-progress-v2");
    assert.ok(expA.json.signature && expA.json.ownerUserId);

    // 跨账号导入被拒绝
    const crossImp = await req("POST", "/api/user/progress/import", expA.json, { cookie: cookieB });
    assert.equal(crossImp.status, 400);
    assert.match(crossImp.json.msg, /不属于当前登录账号/);

    // 篡改 JSON 内容验签失败
    const tampered = structuredClone(expA.json);
    tampered.dailyStats["2026-01-01"] = { answered: 999, correct: 999, seconds: 9999 };
    const tamperImp = await req("POST", "/api/user/progress/import", tampered, { cookie: cookieA });
    assert.equal(tamperImp.status, 400);
    assert.match(tamperImp.json.msg, /校验失败|篡改/);

    // 无签名 JSON 禁止导入
    const unsignedImp = await req("POST", "/api/user/progress/import", { banks: expA.json.banks, dailyStats: {} }, { cookie: cookieA });
    assert.equal(unsignedImp.status, 400);
    assert.match(unsignedImp.json.msg, /签名/);

    // 本账号有效签名备份可正常恢复
    const okImp = await req("POST", "/api/user/progress/import", expA.json, { cookie: cookieA });
    assert.equal(okImp.status, 200);
    assert.equal(okImp.json.ok, true);

    // 组织策略继承与覆写
    saveGlobalFeaturePolicy(tmpDir, { allowUserAi: true, allowUser2fa: false, progressTransferMode: "self_signed" });
    saveOrgPolicyOverride(tmpDir, college.id, { allowUserAi: false, allowUserBankReset: false, allowUserHideLeaderboard: false });
    saveOrgPolicyOverride(tmpDir, cls.id, { allowUser2fa: true, progressTransferMode: "export_only" });

    const eff = resolveEffectiveFeaturePolicy(tmpDir, { orgId: cls.id, isAdmin: false });
    assert.equal(eff.allowUserAi, false);
    assert.equal(eff.allowUserBankReset, false);
    assert.equal(eff.allowUserHideLeaderboard, false);
    assert.equal(eff.allowUser2fa, true);
    assert.equal(eff.progressTransferMode, "export_only");

    const meA = await req("GET", "/api/user/me", null, { cookie: cookieA });
    assert.equal(meA.json.featurePolicy.allowUserAi, false);
    assert.equal(meA.json.featurePolicy.allowUser2fa, true);
    assert.equal(meA.json.featurePolicy.progressTransferMode, "export_only");

    // 服务端强制拦截 AI / 重置 / 匿名 / 导入
    assert.equal((await req("POST", "/api/ai/explain", { question: { stem: "1+1" } }, { cookie: cookieA })).status, 403);
    assert.equal((await req("POST", `/api/user/banks/${bankId}/reset`, { keepNotes: true }, { cookie: cookieA })).status, 403);
    assert.equal((await req("PUT", "/api/user/profile", { hideLeaderboard: true }, { cookie: cookieA })).status, 403);
    assert.equal((await req("POST", "/api/user/progress/import", expA.json, { cookie: cookieA })).status, 403);
    assert.equal((await req("GET", "/api/user/progress/export", null, { cookie: cookieA })).status, 200);

    // 组织开放 2FA：自助绑定 -> 登录校验 -> 策略关闭后未开启者禁开但已开启者仍可关闭
    const setup2fa = await req("POST", "/api/user/2fa/setup", {}, { cookie: cookieA });
    assert.equal(setup2fa.status, 200);
    const secret = setup2fa.json.secret;
    assert.ok(secret && setup2fa.json.otpauthUri.startsWith("otpauth://totp/"));

    const nowMs = Date.now();
    assert.equal((await req("POST", "/api/user/2fa/confirm", { code: generateTotpCode(secret, { timeMs: nowMs - 30_000 }) }, { cookie: cookieA })).status, 200);

    const loginNoCode = await req("POST", "/api/user/login", { username: "stu_a", password: "Password123!" });
    assert.equal(loginNoCode.status, 401);
    assert.equal(loginNoCode.json.needTotp, true);
    assert.equal((await req("POST", "/api/user/login", { username: "stu_a", password: "Password123!", totpCode: generateTotpCode(secret, { timeMs: nowMs }) })).status, 200);

    saveOrgPolicyOverride(tmpDir, cls.id, { allowUser2fa: false });
    assert.equal((await req("POST", "/api/user/2fa/setup", {}, { cookie: cookieB })).status, 403);
    assert.equal((await req("DELETE", "/api/user/2fa", { code: generateTotpCode(secret, { timeMs: nowMs + 30_000 }) }, { cookie: cookieA })).status, 200);

    // 删除组织自动级联清理策略覆写
    deleteOrgUnit(tmpDir, cls.id);
    assert.equal(cls.id in getOrgPolicyOverridesMap(tmpDir), false);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
