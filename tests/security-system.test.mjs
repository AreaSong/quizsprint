import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUserCookie, createSessionToken, createUserToken, isAdminRequest } from "../lib/services/auth.mjs";
import { createBackupBuffer, getDb } from "../lib/core/db.mjs";
import { restoreDatabaseFromBuffer } from "../lib/services/db-restore.mjs";
import { checkDevicePolicy, inspectClientTelemetry } from "../lib/services/device-telemetry.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { classifyIpNetwork, extractCloudflareGeoHint, isLikelyProxyIsp, isValidIpOrCidr, matchIpOrCidr, normalizeIspName } from "../lib/services/ip-intel.mjs";
import { aggregateLoginLogsByIp, listLoginLogs } from "../lib/services/login-log.mjs";
import { createOrgUnit, deleteOrgUnit, setOrgManagers } from "../lib/stores/org-store.mjs";
import { createAdminPasswordSession, enforceRequestSecurity } from "../lib/services/security-guard.mjs";
import { addIpRule, getSecurityPolicy, listIpRules, saveSecurityPolicy } from "../lib/services/security-policy.mjs";
import { listActiveSessions, listInviteCodes, revokeSession } from "../lib/stores/session-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { generateTotpCode } from "../lib/services/totp.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const makeCaller = ({ store, userStore, examStore, dataDir, uploadsDir }) => async (method, rawUrl, body = null, opts = {}) => {
  const url = new URL(rawUrl, "http://127.0.0.1:8787");
  let statusCode = 200;
  let respHeaders = {};
  let rawBody = "";
  const req = {
    method,
    url: rawUrl,
    socket: { remoteAddress: opts.remoteAddress || "127.0.0.1" },
    headers: {
      ...(opts.admin ? { "x-api-key": userStore.getApiKey() } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.headers || {})
    }
  };
  const res = {
    writeHead(st, h = {}) { statusCode = st; respHeaders = h; },
    end(chunk = "") { rawBody = Buffer.isBuffer(chunk) ? chunk : String(chunk || ""); }
  };
  const sendJson = (r, st, payload, extra = {}) => {
    r.writeHead(st, { "Content-Type": "application/json", ...extra });
    r.end(JSON.stringify(payload));
  };
  if (opts.runGuard) {
    const ok = enforceRequestSecurity(dataDir, req, res, url, { userStore, sendJson });
    if (!ok) return { status: statusCode, headers: respHeaders, payload: rawBody ? JSON.parse(rawBody) : null };
  }
  const handled = await handleApiRoutes(req, res, url, {
    store, userStore, examStore, dataDir, uploadsDir, repoDir: process.cwd(),
    readBody: async () => body || {},
    readRawBody: async () => Buffer.from(JSON.stringify(body || {})),
    sendJson,
    requireAdmin: (rq, rs) => {
      if (opts.admin === false) { sendJson(rs, 401, { code: 401, msg: "需要管理员权限" }); return false; }
      if (opts.admin) return true;
      const u = opts.cookie ? true : false;
      if (opts.expectAdminFromCookie && u) return true;
      sendJson(rs, 401, { code: 401, msg: "需要管理员权限" });
      return false;
    },
    requireGuestAllowed: () => true,
    audit: () => {}
  });
  assert.equal(handled, true, `Route not handled: ${method} ${rawUrl}`);
  const payload = typeof rawBody === "string" && rawBody.trim().startsWith("{") ? JSON.parse(rawBody) : rawBody;
  return { status: statusCode, headers: respHeaders, payload };
};

test("IP 智能解析：IPv4/IPv6 CIDR 匹配、公私网分类、运营商中文归一化与代理识别", () => {
  assert.equal(isValidIpOrCidr("117.148.152.4"), true);
  assert.equal(isValidIpOrCidr("117.148.0.0/16"), true);
  assert.equal(isValidIpOrCidr("240a:42ca::/32"), true);
  assert.equal(isValidIpOrCidr("117.148.0.0/33"), false);
  assert.equal(isValidIpOrCidr("not-an-ip"), false);

  assert.equal(matchIpOrCidr("117.148.152.4", "117.148.0.0/16"), true);
  assert.equal(matchIpOrCidr("117.149.1.1", "117.148.0.0/16"), false);
  assert.equal(matchIpOrCidr("240a:42ca:6608:48b::8aa8", "240a:42ca::/32"), true);
  assert.equal(matchIpOrCidr("240e:1234::1", "240a:42ca::/32"), false);

  const pub = classifyIpNetwork("117.148.152.4", { headers: { "cf-connecting-ip": "117.148.152.4" } });
  assert.equal(pub.ipVersion, "IPv4");
  assert.equal(pub.netType, "public");
  assert.equal(pub.hasProxyHeader, true);

  assert.equal(classifyIpNetwork("192.168.1.5").netType, "private");
  assert.equal(classifyIpNetwork("100.64.10.2").netType, "cgnat");
  assert.equal(classifyIpNetwork("::1").netType, "loopback");
  assert.equal(classifyIpNetwork("240a:42ca::1").ipVersion, "IPv6");

  assert.equal(normalizeIspName("China Mobile communications corporation"), "中国移动");
  assert.equal(normalizeIspName("CNC Group CHINA169 Guangxi Province Network"), "中国联通");
  assert.equal(normalizeIspName("Alibaba Cloud LLC"), "阿里云");
  assert.equal(isLikelyProxyIsp("阿里云", "Alibaba Cloud"), true);
  assert.equal(isLikelyProxyIsp("中国移动", "CMCC"), false);

  const cf = extractCloudflareGeoHint({ headers: { "cf-ipcountry": "CN", "cf-region": "Guangxi", "cf-ipcity": "Nanning" } });
  assert.equal(cf.country, "中国");
  assert.ok(cf.label.includes("Nanning"));
});

test("深度终端画像：Client Hints 识别 Win11/Android 具体型号/微信内置与设备准入策略", () => {
  const win11 = inspectClientTelemetry({
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      "sec-ch-ua-platform": '"Windows"',
      "sec-ch-ua-platform-version": '"15.0.0"',
      "sec-ch-ua-arch": '"x86"',
      "x-client-meta": Buffer.from(JSON.stringify({ deviceId: "DEV-WIN11A", screen: "2560x1440", dpr: 1.5, gpu: "RTX 4060", timezone: "Asia/Shanghai" })).toString("base64")
    }
  });
  assert.equal(win11.deviceType, "pc");
  assert.ok(win11.osDetail.includes("Windows 11"));
  assert.equal(win11.browserDetail, "Edge 131");
  assert.equal(win11.deviceId, "DEV-WIN11A");
  assert.equal(win11.clientMeta.gpu, "RTX 4060");

  const phone = inspectClientTelemetry({
    headers: {
      "user-agent": "Mozilla/5.0 (Linux; Android 14; 23116PN5BC) AppleWebKit/537.36 Mobile Safari/537.36 MicroMessenger/8.0.50",
      "sec-ch-ua-platform": '"Android"',
      "sec-ch-ua-platform-version": '"14.0.0"',
      "sec-ch-ua-model": '"Xiaomi 23116PN5BC"',
      "sec-ch-ua-mobile": "?1"
    }
  });
  assert.equal(phone.deviceType, "mobile");
  assert.equal(phone.deviceModel, "Xiaomi 23116PN5BC");
  assert.equal(phone.osDetail, "Android 14");
  assert.ok(phone.browserDetail.includes("微信内置"));

  assert.equal(checkDevicePolicy(phone, { allowedDeviceTypes: ["pc"] }).allowed, false);
  assert.equal(checkDevicePolicy(win11, { allowedDeviceTypes: ["pc"] }).allowed, true);

  const bot = inspectClientTelemetry({ headers: { "user-agent": "curl/8.4.0" } });
  assert.equal(bot.isBot, true);
  assert.equal(checkDevicePolicy(bot, { blockBots: true }).allowed, false);
});

test("IP 黑白名单、自动防爆破、账号锁定解锁、在线会话并发限制与设备锁全链路正常", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-sec-sys-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    const { user: stu } = userStore.register({ username: "sec_stu", password: "Password1", nickname: "安全学员" });

    // 1. IP 黑名单与全局白名单优先级
    addIpRule(tmpDir, { ruleType: "blacklist", cidr: "203.0.113.0/24", reason: "测试封网段" });
    const blkRes = await call("GET", "/api/site/info", null, { runGuard: true, headers: { "x-forwarded-for": "203.0.113.45" } });
    assert.equal(blkRes.status, 403);
    addIpRule(tmpDir, { ruleType: "whitelist", cidr: "203.0.113.45", reason: "特例放行" });
    const wlRes = await call("GET", "/api/site/info", null, { runGuard: true, headers: { "x-forwarded-for": "203.0.113.45" } });
    assert.equal(wlRes.status, 200);

    // 2. 开启自动防爆破（3 次失败锁定账号与封 IP）
    saveSecurityPolicy(tmpDir, {
      bruteForce: { enabled: true, maxIpFails: 3, maxUserFails: 3, windowMinutes: 10, ipBanMinutes: 15, userLockMinutes: 15 }
    });
    for (let i = 0; i < 3; i += 1) {
      const r = await call("POST", "/api/user/login", { username: "sec_stu", password: "wrong" }, {
        runGuard: true, headers: { "x-forwarded-for": "198.51.100.8" }
      });
      assert.equal(r.status, 401);
    }
    // 同一 IP 第 4 次被自动黑名单拦截 403
    const ipAutoBanned = await call("POST", "/api/user/login", { username: "sec_stu", password: "Password1" }, {
      runGuard: true, headers: { "x-forwarded-for": "198.51.100.8" }
    });
    assert.equal(ipAutoBanned.status, 403);
    // 换 IP 仍因账号被自动锁定返回 423
    const accLocked = await call("POST", "/api/user/login", { username: "sec_stu", password: "Password1" }, {
      runGuard: true, headers: { "x-forwarded-for": "198.51.100.9" }
    });
    assert.equal(accLocked.status, 423);
    // 管理员一键解锁
    const unlk = await call("POST", `/api/admin/users/${stu.id}/unlock`, {}, { admin: true });
    assert.equal(unlk.status, 200);

    // 3. 在线会话并发上限（限 1 台）+ 设备锁（限 1 台设备）
    saveSecurityPolicy(tmpDir, {
      bruteForce: { enabled: false },
      sessions: { maxConcurrentPerUser: 1, deviceLockEnabled: true, maxTrustedDevices: 1 }
    });
    const devA = Buffer.from(JSON.stringify({ deviceId: "DEV-AAAA01", timezone: "Asia/Shanghai" })).toString("base64");
    const devB = Buffer.from(JSON.stringify({ deviceId: "DEV-BBBB02", timezone: "Asia/Shanghai" })).toString("base64");

    const loginA1 = await call("POST", "/api/user/login", { username: "sec_stu", password: "Password1" }, {
      headers: { "x-forwarded-for": "198.51.100.10", "x-client-meta": devA }
    });
    assert.equal(loginA1.status, 200);
    const cookiesA1 = Array.isArray(loginA1.headers["Set-Cookie"]) ? loginA1.headers["Set-Cookie"] : [loginA1.headers["Set-Cookie"]];
    const cookieA1 = String(cookiesA1.find((c) => String(c).startsWith("as_qb_user=")) || cookiesA1[0] || "").split(";")[0];
    const devCookieA = String(cookiesA1.find((c) => String(c).startsWith("qs_dev_bind=")) || "").split(";")[0];

    // 设备 B 未授权被设备锁拦截
    const loginB = await call("POST", "/api/user/login", { username: "sec_stu", password: "Password1" }, {
      headers: { "x-forwarded-for": "198.51.100.11", "x-client-meta": devB }
    });
    assert.equal(loginB.status, 403);
    assert.equal(loginB.payload.deviceLocked, true);

    // 同设备 A（携带服务端签发 HttpOnly 设备绑定 Cookie）再次登录 → 触发 maxConcurrentPerUser=1 挤掉旧会话 cookieA1
    const loginA2 = await call("POST", "/api/user/login", { username: "sec_stu", password: "Password1" }, {
      cookie: devCookieA,
      headers: { "x-forwarded-for": "198.51.100.10", "x-client-meta": devA }
    });
    assert.equal(loginA2.status, 200);
    const cookiesA2 = Array.isArray(loginA2.headers["Set-Cookie"]) ? loginA2.headers["Set-Cookie"] : [loginA2.headers["Set-Cookie"]];
    const cookieA2 = String(cookiesA2.find((c) => String(c).startsWith("as_qb_user=")) || cookiesA2[0] || "").split(";")[0];

    const meOld = await call("GET", "/api/user/me", null, { cookie: cookieA1 });
    assert.equal(meOld.payload.user, null);
    const meNew = await call("GET", "/api/user/me", null, { cookie: cookieA2 });
    assert.equal(meNew.payload.user.username, "sec_stu");

    // 管理员强制下线该账号
    const kickRes = await call("POST", `/api/admin/users/${stu.id}/kick`, {}, { admin: true });
    assert.equal(kickRes.status, 200);
    const meAfterKick = await call("GET", "/api/user/me", null, { cookie: cookieA2 });
    assert.equal(meAfterKick.payload.user, null);

    // 按 IP 聚合排查与历史记录查询
    const agg = aggregateLoginLogsByIp(tmpDir);
    assert.ok(agg.length >= 2);
    const hist = await call("GET", `/api/admin/users/${stu.id}/login-history`, null, { admin: true });
    assert.equal(hist.status, 200);
    assert.ok(hist.payload.devices.length === 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("多邀请码绑班、密码强度、2FA TOTP 与考试 IP/设备限制及同 IP 交卷预警正常", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-sec-p2p3-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    // 1. 多邀请码自动绑班 + 限次 + 密码策略
    userStore.setRegistrationPolicy({ mode: "invite", inviteCode: "FALLBACK" });
    saveSecurityPolicy(tmpDir, { password: { minLength: 6, requireLetterAndNumber: true, forbidSameAsUsername: true } });
    const invRes = await call("POST", "/api/admin/invites", { code: "CS26A", groupName: "计科2601", maxUses: 1 }, { admin: true });
    assert.equal(invRes.status, 200);

    const weakPwd = await call("POST", "/api/user/register", { username: "new_u1", password: "123456", inviteCode: "CS26A" });
    assert.equal(weakPwd.status, 400);
    const regOk = await call("POST", "/api/user/register", { username: "new_u1", password: "Pass123", inviteCode: "CS26A" });
    assert.equal(regOk.status, 200);
    assert.equal(regOk.payload.user.groupName, "计科2601");
    // 次数用尽后被拦截
    const regExhausted = await call("POST", "/api/user/register", { username: "new_u2", password: "Pass123", inviteCode: "CS26A" });
    assert.equal(regExhausted.status, 403);

    // 2. 管理员 2FA (TOTP) 绑定、登录校验与关闭
    const { user: adm } = userStore.register({ username: "adm2fa", password: "Admin123", role: "admin" });
    const admCookie = buildUserCookie(createUserToken(adm)).split(";")[0];
    const setup2fa = await call("POST", "/api/admin/2fa/setup", {}, { admin: true, cookie: admCookie });
    assert.equal(setup2fa.status, 200);
    assert.ok(setup2fa.payload.secret.length >= 16);
    const nowMs = Date.now();
    const codePrev = generateTotpCode(setup2fa.payload.secret, { timeMs: nowMs - 30_000 });
    const codeCurr = generateTotpCode(setup2fa.payload.secret, { timeMs: nowMs });
    const codeNext = generateTotpCode(setup2fa.payload.secret, { timeMs: nowMs + 30_000 });
    const conf2fa = await call("POST", "/api/admin/2fa/confirm", { code: codePrev }, { admin: true, cookie: admCookie });
    assert.equal(conf2fa.status, 200);

    const noCodeLogin = await call("POST", "/api/user/login", { username: "adm2fa", password: "Admin123" });
    assert.equal(noCodeLogin.status, 401);
    assert.equal(noCodeLogin.payload.needTotp, true);

    const replayLogin = await call("POST", "/api/user/login", { username: "adm2fa", password: "Admin123", totpCode: codePrev });
    assert.equal(replayLogin.status, 401);

    const okCodeLogin = await call("POST", "/api/user/login", { username: "adm2fa", password: "Admin123", totpCode: codeCurr });
    assert.equal(okCodeLogin.status, 200);

    const dis2faNoCode = await call("DELETE", "/api/admin/2fa", null, { admin: true, cookie: admCookie });
    assert.equal(dis2faNoCode.status, 400);
    const dis2fa = await call("DELETE", "/api/admin/2fa", { code: codeNext }, { admin: true, cookie: admCookie });
    assert.equal(dis2fa.status, 200);

    // 3. 考试限定 IP 网段 + 仅限 PC + 交卷同 IP 多人预警
    const bank = store.createBank({ name: "安全测试题库" }).bank;
    store.importQuestions(bank.id, [{ title: "1+1=?", type: "0", options: ["1", "2"], answers: ["2"] }]);
    const createEx = await call("POST", "/api/exams", {
      title: "机房安全考",
      bankId: bank.id,
      durationMinutes: 20,
      passScore: 1,
      typeConfig: { "0": { count: 1, score: 2 } },
      allowedIps: ["198.51.100.0/24"],
      allowedDevices: ["pc"],
      enableWatermark: true
    }, { admin: true });
    assert.equal(createEx.status, 200);
    const examId = createEx.payload.exam.id;
    assert.equal(createEx.payload.exam.enableWatermark, true);

    const { user: s1 } = userStore.register({ username: "exam_s1", password: "Pass123" });
    const { user: s2 } = userStore.register({ username: "exam_s2", password: "Pass123" });
    const c1 = buildUserCookie(createUserToken(s1)).split(";")[0];
    const c2 = buildUserCookie(createUserToken(s2)).split(";")[0];

    // 非允许 IP 进入考试 → 403
    const badIpEx = await call("GET", `/api/exams/${examId}`, null, { cookie: c1, headers: { "x-forwarded-for": "203.0.113.9" } });
    assert.equal(badIpEx.status, 403);
    // 允许 IP 但手机端进入考试 → 403
    const mobileEx = await call("GET", `/api/exams/${examId}`, null, {
      cookie: c1, headers: { "x-forwarded-for": "198.51.100.55", "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1" }
    });
    assert.equal(mobileEx.status, 403);

    // 两名考生在同一公网 IP 用 PC 交卷 → 自动标红同 IP 多人交卷
    const pcHeaders = { "x-forwarded-for": "198.51.100.55", "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0" };
    const st1 = await call("POST", `/api/exams/${examId}/start`, { studentName: "甲生" }, { cookie: c1, headers: pcHeaders });
    const st2 = await call("POST", `/api/exams/${examId}/start`, { studentName: "乙生" }, { cookie: c2, headers: pcHeaders });
    const sub1 = await call("POST", `/api/exams/${examId}/submit`, { studentName: "甲生", sessionId: st1.payload.session.id, clientToken: st1.payload.session.clientToken, answers: {} }, { cookie: c1, headers: pcHeaders });
    const sub2 = await call("POST", `/api/exams/${examId}/submit`, { studentName: "乙生", sessionId: st2.payload.session.id, clientToken: st2.payload.session.clientToken, answers: {} }, { cookie: c2, headers: pcHeaders });
    assert.equal(sub1.status, 200);
    assert.equal(sub2.status, 200);

    const subsRes = await call("GET", `/api/exams/${examId}/submissions`, null, { admin: true });
    assert.equal(subsRes.payload.submissions.length, 2);
    assert.ok(subsRes.payload.submissions.every((s) => s.submitIp === "198.51.100.55"));
    assert.ok(subsRes.payload.submissions.every((s) => (s.riskFlags || []).some((f) => f.includes("同IP多人交卷"))));

    // 4. 紧急维护模式拦截普通用户、放行管理员
    saveSecurityPolicy(tmpDir, { maintenance: { enabled: true, message: "临时维护" } });
    const maintStu = await call("GET", "/api/banks", null, { runGuard: true, cookie: c1 });
    assert.equal(maintStu.status, 503);
    const maintAdm = await call("GET", "/api/admin/security/policy", null, { runGuard: true, admin: true });
    assert.equal(maintAdm.status, 200);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("安全边界回归：改资料保留 sid、防管理员自锁、注册防越权绑班、邀请码失败不扣次、2FA 防误关与 IPv6/考场校验", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-sec-reg-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    // IPv6 等价单地址与非法多斜杠
    assert.equal(isValidIpOrCidr("10.0.0.1/24/extra"), false);
    assert.equal(matchIpOrCidr("2001:0db8::1", "2001:db8::1"), true);

    // 1. 管理员防自锁：未加白时禁止开启后台 IP 白名单、禁止拉黑自身 IP
    const selfLock1 = await call("PUT", "/api/admin/security/policy", { access: { adminIpWhitelistOnly: true } }, {
      admin: true, headers: { "x-forwarded-for": "198.51.100.20" }
    });
    assert.equal(selfLock1.status, 400);
    const selfBan = await call("POST", "/api/admin/ip-rules", { ruleType: "blacklist", cidr: "198.51.100.0/24" }, {
      admin: true, headers: { "x-forwarded-for": "198.51.100.20" }
    });
    assert.equal(selfBan.status, 400);
    const addWl = await call("POST", "/api/admin/ip-rules", { ruleType: "admin_whitelist", cidr: "198.51.100.20" }, {
      admin: true, headers: { "x-forwarded-for": "198.51.100.20" }
    });
    assert.equal(addWl.status, 200);
    const enableWl = await call("PUT", "/api/admin/security/policy", { access: { adminIpWhitelistOnly: true } }, {
      admin: true, headers: { "x-forwarded-for": "198.51.100.20" }
    });
    assert.equal(enableWl.status, 200);
    const delLastWl = await call("DELETE", `/api/admin/ip-rules/${addWl.payload.id}`, null, {
      admin: true, headers: { "x-forwarded-for": "198.51.100.20" }
    });
    assert.equal(delLastWl.status, 400);

    // 2. 开放注册忽略客户端自传 groupName，重名失败不耗尽邀请码次数
    const regSelfGrp = await call("POST", "/api/user/register", { username: "reg_u1", password: "Pass123", groupName: "高危VIP班" });
    assert.equal(regSelfGrp.status, 200);
    assert.equal(regSelfGrp.payload.user.groupName, "");
    userStore.setRegistrationPolicy({ mode: "invite", inviteCode: "FALLBACK" });
    await call("POST", "/api/admin/invites", { code: "ONCE1", groupName: "一班", maxUses: 1 }, { admin: true });
    const dupFail = await call("POST", "/api/user/register", { username: "reg_u1", password: "Pass123", inviteCode: "ONCE1" });
    assert.equal(dupFail.status, 400);
    const regAfterDup = await call("POST", "/api/user/register", { username: "reg_u2", password: "Pass123", inviteCode: "ONCE1" });
    assert.equal(regAfterDup.status, 200);
    assert.equal(regAfterDup.payload.user.groupName, "一班");

    // 3. 改昵称保留 sid，无法借此逃逸单会话踢下线
    const loginRes = await call("POST", "/api/user/login", { username: "reg_u2", password: "Pass123" });
    const cOrig = String(loginRes.headers["Set-Cookie"] || "").split(";")[0];
    const sid = loginRes.payload.user.sessionId;
    const profRes = await call("PUT", "/api/user/profile", { nickname: "改名同学" }, { cookie: cOrig });
    const cAfterProf = String(profRes.headers["Set-Cookie"] || "").split(";")[0];
    await call("DELETE", `/api/admin/sessions/${sid}`, null, { admin: true });
    const meRevoked = await call("GET", "/api/user/me", null, { cookie: cAfterProf });
    assert.equal(meRevoked.payload.user, null);

    // 4. 2FA 启用后禁止重复 setup 静默关闭
    const { user: adm2 } = userStore.register({ username: "adm2fa_b", password: "Admin123", role: "admin" });
    const adm2Cookie = buildUserCookie(createUserToken(adm2)).split(";")[0];
    const s1 = await call("POST", "/api/admin/2fa/setup", {}, { admin: true, cookie: adm2Cookie });
    await call("POST", "/api/admin/2fa/confirm", { code: generateTotpCode(s1.payload.secret) }, { admin: true, cookie: adm2Cookie });
    const reSetup = await call("POST", "/api/admin/2fa/setup", {}, { admin: true, cookie: adm2Cookie });
    assert.equal(reSetup.status, 400);

    // 5. 考场非法 CIDR 直接报错，复制考试继承安全配置
    const bank = store.createBank({ name: "考场回归库" }).bank;
    store.importQuestions(bank.id, [{ title: "2+2=?", type: "0", options: ["3", "4"], answers: ["4"] }]);
    const badExam = await call("POST", "/api/exams", {
      title: "非法网段考", bankId: bank.id, durationMinutes: 10, passScore: 1,
      typeConfig: { "0": { count: 1, score: 2 } }, allowedIps: ["192.168.1.*"]
    }, { admin: true });
    assert.equal(badExam.status, 400);
    const okExam = await call("POST", "/api/exams", {
      title: "合法网段考", bankId: bank.id, durationMinutes: 10, passScore: 1,
      typeConfig: { "0": { count: 1, score: 2 } }, allowedIps: ["10.0.0.0/8"], allowedDevices: ["pc"], enableWatermark: true
    }, { admin: true });
    assert.equal(okExam.status, 200);
    const dupExam = await call("POST", `/api/exams/${okExam.payload.exam.id}/duplicate`, {}, { admin: true });
    assert.equal(dupExam.status, 200);
    assert.deepEqual(dupExam.payload.exam.allowedIps, ["10.0.0.0/8"]);
    assert.deepEqual(dupExam.payload.exam.allowedDevices, ["pc"]);
    assert.equal(dupExam.payload.exam.enableWatermark, true);

    // 6. 可见性隔离：普通用户看不到 [仅管理] 更新日志、风控标签、设备指纹、GPU 与考场网段/交卷风险
    const stuInfo = await call("GET", "/api/site/info", null, { cookie: cAfterProf, admin: false });
    assert.equal(stuInfo.payload.changelog.includes("IP 防护"), false);
    assert.equal(stuInfo.payload.changelog.includes("设备锁"), false);
    assert.equal(stuInfo.payload.changelog.includes("补查归属地"), false);
    assert.equal(stuInfo.payload.changelog.includes("Webhook"), false);
    assert.equal(stuInfo.payload.changelog.includes("[仅管理]"), false);
    assert.equal("clientIp" in (stuInfo.payload.securityPublic || {}), false);

    const admInfo = await call("GET", "/api/site/info", null, { admin: true });
    assert.equal(admInfo.payload.changelog.includes("IP 防护"), true);
    assert.equal(admInfo.payload.changelog.includes("[仅管理]"), false);

    const freshLogin = await call("POST", "/api/user/login", { username: "reg_u2", password: "Pass123" }, {
      headers: {
        "x-forwarded-for": "10.0.0.88",
        "x-client-meta": Buffer.from(JSON.stringify({ deviceId: "DEV-PRIV99", gpu: "RTX 4090", timezone: "America/New_York" })).toString("base64")
      }
    });
    const stuCookie2 = String(freshLogin.headers["Set-Cookie"] || "").split(";")[0];
    const mySes = await call("GET", "/api/user/sessions", null, { cookie: stuCookie2 });
    assert.equal("devices" in mySes.payload, false);
    assert.equal("deviceId" in (mySes.payload.sessions[0] || {}), false);
    assert.equal("clientMeta" in (mySes.payload.sessions[0] || {}), false);
    assert.equal("netType" in (mySes.payload.sessions[0] || {}), false);

    const myHist = await call("GET", "/api/user/login-history", null, { cookie: stuCookie2 });
    assert.equal("riskFlags" in (myHist.payload.logs[0] || {}), false);
    assert.equal("deviceId" in (myHist.payload.logs[0] || {}), false);
    assert.equal("clientMeta" in (myHist.payload.logs[0] || {}), false);

    const stuExams = await call("GET", "/api/exams", null, { cookie: stuCookie2 });
    const targetEx = stuExams.payload.exams.find((e) => e.id === okExam.payload.exam.id);
    assert.equal("allowedIps" in targetEx, false);
    assert.equal("allowedDevices" in targetEx, false);

    const stuStart = await call("POST", `/api/exams/${okExam.payload.exam.id}/start`, { studentName: "普通生" }, {
      cookie: stuCookie2, headers: { "x-forwarded-for": "10.0.0.88", "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0" }
    });
    const stuSub = await call("POST", `/api/exams/${okExam.payload.exam.id}/submit`, { studentName: "普通生", sessionId: stuStart.payload.session.id, clientToken: stuStart.payload.session.clientToken, answers: {} }, {
      cookie: stuCookie2, headers: { "x-forwarded-for": "10.0.0.88", "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0" }
    });
    assert.equal(stuSub.status, 200);
    assert.equal("submitIp" in stuSub.payload.submission, false);
    assert.equal("deviceId" in stuSub.payload.submission, false);
    assert.equal("riskFlags" in stuSub.payload.submission, false);

    // 7. 升级前遗留旧 Cookie（不含 sid）访问 /api/admin/sessions 或 /api/user/me 自动无感补登记并显示为本机当前
    const { user: legAdm } = userStore.register({ username: "legacy_adm", password: "Pass123", role: "admin" });
    const legacyCookie = buildUserCookie(createUserToken(legAdm)).split(";")[0];
    const sesAuto = await call("GET", "/api/admin/sessions", null, {
      admin: true, cookie: legacyCookie, headers: { "x-forwarded-for": "10.0.0.77", "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605.1" }
    });
    assert.equal(sesAuto.status, 200);
    assert.ok(String(sesAuto.headers["Set-Cookie"] || "").includes("as_qb_user="));
    const mine = sesAuto.payload.sessions.find((s) => s.username === "legacy_adm");
    assert.ok(mine);
    assert.equal(mine.isCurrent, true);
    assert.equal(mine.ip, "10.0.0.77");

    const setCookiePair = String(sesAuto.headers["Set-Cookie"] || "").split(";")[0];
    const admHist = await call("GET", `/api/admin/users/${legAdm.id}/login-history`, null, { admin: true, cookie: setCookiePair });
    assert.equal(admHist.status, 200);
    assert.equal(admHist.payload.sessions.some((s) => s.id === mine.id && s.isCurrent === true), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("全局巡检回归：纵向越权拦截、旧Cookie并发幂等、门禁全路由、Bearer吊销、僵尸会话与热恢复", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-global-audit-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    // 1. P0-1：班级管理员不能操作归属于该班级的上级学院管理员或同级管理员
    const col = createOrgUnit(tmpDir, { name: "信工学院", type: "college" }).unit;
    const maj = createOrgUnit(tmpDir, { name: "软件工程", type: "major", parentId: col.id }).unit;
    const grd = createOrgUnit(tmpDir, { name: "2026级", type: "grade", parentId: maj.id }).unit;
    const cls = createOrgUnit(tmpDir, { name: "软工1班", type: "class", parentId: grd.id }).unit;
    const { user: dean } = userStore.register({ username: "dean_u", password: "Pass123", orgId: cls.id });
    const { user: clsMgr } = userStore.register({ username: "clsmgr_u", password: "Pass123", orgId: cls.id });
    const { user: stu } = userStore.register({ username: "stu_u", password: "Pass123", orgId: cls.id });
    setOrgManagers(tmpDir, col.id, [dean.id]);
    setOrgManagers(tmpDir, cls.id, [clsMgr.id]);
    const clsCookie = buildUserCookie(createUserToken(clsMgr)).split(";")[0];

    const hijackDean = await call("POST", `/api/admin/users/${dean.id}/password`, { newPassword: "Hacked123" }, { cookie: clsCookie, admin: false });
    assert.equal(hijackDean.status, 403);
    const batchHijack = await call("POST", "/api/admin/users/batch-action", { ids: [dean.id, clsMgr.id, stu.id], action: "disable" }, { cookie: clsCookie, admin: false });
    assert.equal(batchHijack.status, 200);
    assert.equal(batchHijack.payload.affected, 1);

    // 2. P0-2：并发补登幂等防重（maxConcurrentPerUser=1 也不自踢）
    saveSecurityPolicy(tmpDir, { sessions: { maxConcurrentPerUser: 1 } });
    const legDeanCookie = buildUserCookie(createUserToken(dean)).split(";")[0];
    const [m1, m2] = await Promise.all([
      call("GET", "/api/user/me", null, { cookie: legDeanCookie, headers: { "x-forwarded-for": "10.0.0.21" } }),
      call("GET", "/api/user/me", null, { cookie: legDeanCookie, headers: { "x-forwarded-for": "10.0.0.21" } })
    ]);
    assert.equal(m1.status, 200);
    assert.equal(m2.status, 200);
    const deanSes = listActiveSessions(tmpDir, { userId: dean.id });
    assert.equal(deanSes.length, 1);

    // 3. P0-4：后台 IP 白名单覆盖 /api/banks 与 /questions 写接口，维护模式覆盖油猴路由
    addIpRule(tmpDir, { ruleType: "admin_whitelist", cidr: "10.0.0.1" });
    saveSecurityPolicy(tmpDir, { access: { adminIpWhitelistOnly: true }, maintenance: { enabled: true, message: "维护中" } });
    const blkBankWrite = await call("POST", "/api/banks", { name: "越权建库" }, { runGuard: true, admin: true, headers: { "x-forwarded-for": "198.51.100.77" } });
    assert.equal(blkBankWrite.status, 403);
    const blkLegacyMaint = await call("POST", "/questions", { title: "维护写题" }, { runGuard: true, headers: { "x-forwarded-for": "10.0.0.1" } });
    assert.equal(blkLegacyMaint.status, 503);
    saveSecurityPolicy(tmpDir, { access: { adminIpWhitelistOnly: false }, maintenance: { enabled: false } });

    // 4. P0-5：Bearer 管理口令 Token 被吊销后立即失效
    const admSes = createAdminPasswordSession(tmpDir, { headers: {}, socket: { remoteAddress: "127.0.0.1" } });
    const bearerTok = createSessionToken({ sessionId: admSes.sessionId, ttlMs: 3600_000 });
    assert.equal(isAdminRequest({ headers: { authorization: `Bearer ${bearerTok}` } }, "", userStore), true);
    revokeSession(tmpDir, admSes.sessionId);
    assert.equal(isAdminRequest({ headers: { authorization: `Bearer ${bearerTok}` } }, "", userStore), false);

    // 5. P1：冻结/删号清除僵尸会话、删组织清空邀请码 group_name、热恢复保留安全表
    userStore.adminSetDisabled(dean.id, true);
    assert.equal(listActiveSessions(tmpDir, { userId: dean.id }).length, 0);
    const inv = await call("POST", "/api/admin/invites", { code: "CLS01", orgId: cls.id }, { admin: true });
    assert.equal(inv.status, 200);
    const bakBuf = createBackupBuffer(tmpDir);
    deleteOrgUnit(tmpDir, cls.id);
    const afterDelInv = listInviteCodes(tmpDir).find((x) => x.code === "CLS01");
    assert.equal(afterDelInv.orgId, "");
    assert.equal(afterDelInv.groupName, "");

    // 恢复备份后应完整还原邀请码、IP 规则与安全策略
    saveSecurityPolicy(tmpDir, { password: { minLength: 12 } });
    const rest = restoreDatabaseFromBuffer(tmpDir, bakBuf, uploadsDir);
    assert.equal(rest.ok, true);
    assert.ok(listInviteCodes(tmpDir).some((x) => x.code === "CLS01" && x.orgId === cls.id));
    assert.ok(listIpRules(tmpDir, { ruleType: "admin_whitelist" }).some((r) => r.cidr === "10.0.0.1"));
    assert.equal(getSecurityPolicy(tmpDir).password.minLength, 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
