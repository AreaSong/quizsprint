import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import {
  adminForceUnbindAuthMethod,
  deleteUserOAuthBinding,
  deleteUserPasskey,
  getAuthMethodsAdminView,
  getAuthMethodsConfig,
  getPublicAuthProviders,
  listUserOAuthBindings,
  listUserPasskeys,
  renameUserPasskey,
  saveAuthMethodsConfig
} from "../lib/stores/auth-methods-store.mjs";
import { listUsersPaged } from "../lib/stores/user-batch.mjs";
import { createInviteCode } from "../lib/stores/session-store.mjs";
import {
  beginOAuthFlow,
  beginPasskeyLogin,
  beginPasskeyRegistration,
  bindOAuthToExistingAccount,
  completeOAuthInviteRegister,
  confirmOAuthAccountMerge,
  finishPasskeyLogin,
  finishPasskeyRegistration,
  handleOAuthCallback
} from "../lib/services/auth-methods-service.mjs";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { toBase64Url } from "../lib/services/webauthn.mjs";

const makeTmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "qs-auth-methods-"));

const fakeReq = (host = "localhost:3000") => ({
  headers: { host, "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/125.0" },
  socket: { remoteAddress: "127.0.0.1" }
});

/** 构造精简 CBOR 编码（仅用于单测生成标准 WebAuthn attestationObject） */
const cborUint = (major, n) => {
  const m = major << 5;
  if (n < 24) return Buffer.from([m | n]);
  if (n < 256) return Buffer.from([m | 24, n]);
  const b = Buffer.alloc(3);
  b[0] = m | 25;
  b.writeUInt16BE(n, 1);
  return b;
};
const cborInt = (n) => (n >= 0 ? cborUint(0, n) : cborUint(1, -1 - n));
const cborBytes = (buf) => Buffer.concat([cborUint(2, buf.length), buf]);
const cborText = (str) => { const b = Buffer.from(str, "utf8"); return Buffer.concat([cborUint(3, b.length), b]); };
const cborMap = (entries) => Buffer.concat([cborUint(5, entries.length), ...entries.flat()]);

const buildMockPasskeyRegistration = ({ challenge, origin, rpId }) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  const coseKey = cborMap([
    [cborInt(1), cborInt(2)],
    [cborInt(3), cborInt(-7)],
    [cborInt(-1), cborInt(1)],
    [cborInt(-2), cborBytes(x)],
    [cborInt(-3), cborBytes(y)]
  ]);
  const credId = crypto.randomBytes(16);
  const rpIdHash = crypto.createHash("sha256").update(rpId).digest();
  const flags = Buffer.from([0x45]); // UP + UV + AT
  const signCount = Buffer.alloc(4);
  signCount.writeUInt32BE(1, 0);
  const aaguid = Buffer.alloc(16, 0);
  const credIdLen = Buffer.alloc(2);
  credIdLen.writeUInt16BE(credId.length, 0);
  const authData = Buffer.concat([rpIdHash, flags, signCount, aaguid, credIdLen, credId, coseKey]);
  const attObj = cborMap([
    [cborText("fmt"), cborText("none")],
    [cborText("authData"), cborBytes(authData)]
  ]);
  const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin }), "utf8");
  return {
    privateKey,
    credentialId: toBase64Url(credId),
    credential: {
      id: toBase64Url(credId),
      rawId: toBase64Url(credId),
      type: "public-key",
      response: {
        clientDataJSON: toBase64Url(clientData),
        attestationObject: toBase64Url(attObj),
        transports: ["internal"]
      }
    }
  };
};

const buildMockPasskeyAssertion = ({ privateKey, credentialId, challenge, origin, rpId, signCount = 2 }) => {
  const rpIdHash = crypto.createHash("sha256").update(rpId).digest();
  const flags = Buffer.from([0x05]); // UP + UV
  const cntBuf = Buffer.alloc(4);
  cntBuf.writeUInt32BE(signCount, 0);
  const authData = Buffer.concat([rpIdHash, flags, cntBuf]);
  const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin }), "utf8");
  const clientDataHash = crypto.createHash("sha256").update(clientData).digest();
  const sig = crypto.sign("sha256", Buffer.concat([authData, clientDataHash]), privateKey);
  return {
    id: credentialId,
    rawId: credentialId,
    type: "public-key",
    response: {
      clientDataJSON: toBase64Url(clientData),
      authenticatorData: toBase64Url(authData),
      signature: toBase64Url(sig)
    }
  };
};

test("Auth methods config encrypts secrets at rest and redacts admin/public views", () => {
  const dir = makeTmpDir();
  try {
    const saved = saveAuthMethodsConfig(dir, {
      passkey: { enabled: true, rpName: "测试题库", rpId: "quiz.local" },
      oauth: {
        github: { enabled: true, clientId: "gh_cid_1", clientSecret: "gh_super_secret" },
        qq: { enabled: true, clientId: "qq_cid_1", clientSecret: "qq_super_secret" },
        microsoft: { enabled: false, clientId: "ms_cid_1", clientSecret: "ms_secret", tenant: "consumers" },
        oidc: { enabled: true, displayName: "校园统一认证", clientId: "oidc_1", clientSecret: "oidc_sec", issuer: "https://sso.example.edu" }
      }
    });

    // 管理视图不含明文 secret，仅标记 hasSecret
    assert.equal(saved.oauth.github.hasSecret, true);
    assert.equal(saved.oauth.github.clientSecret, undefined);

    // 数据库 kv_store 中存储的应为 enc:v1: 密文，绝无明文
    const rawRow = getDb(dir).prepare("SELECT value_json FROM kv_store WHERE key = 'auth_methods_config'").get();
    assert.ok(rawRow.value_json.includes("enc:v1:"));
    assert.ok(!rawRow.value_json.includes("gh_super_secret"));
    assert.ok(!rawRow.value_json.includes("qq_super_secret"));

    // 内部读取自动解密
    const full = getAuthMethodsConfig(dir);
    assert.equal(full.oauth.github.clientSecret, "gh_super_secret");
    assert.equal(full.oauth.microsoft.tenant, "consumers");

    // 公开清单仅返回已启用且配置完整的提供商
    const pub = getPublicAuthProviders(dir);
    assert.equal(pub.passkey, true);
    assert.deepEqual(pub.oauth.map((p) => p.id), ["qq", "github", "oidc"]);
    assert.equal(pub.oauth.find((p) => p.id === "oidc").name, "校园统一认证");

    // 留空 clientSecret 保存不覆盖旧密文；clearSecret=true 可清空
    saveAuthMethodsConfig(dir, { oauth: { github: { enabled: true, clientId: "gh_cid_1", clientSecret: "" } } });
    assert.equal(getAuthMethodsConfig(dir).oauth.github.clientSecret, "gh_super_secret");
    saveAuthMethodsConfig(dir, { oauth: { github: { clearSecret: true } } });
    assert.equal(getAuthMethodsAdminView(dir).oauth.github.hasSecret, false);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Passkey registration, login verification, replay protection, rename and cascade delete", () => {
  const dir = makeTmpDir();
  try {
    const userStore = createUserStore(dir);
    const { user } = userStore.register({ username: "pk_user", password: "Password123", nickname: "通行测试" });
    const req = fakeReq("localhost:3000");

    // 1. 发起注册 & 验签保存
    const regStart = beginPasskeyRegistration(dir, req, user);
    assert.equal(regStart.ok, true);
    const mock = buildMockPasskeyRegistration({
      challenge: regStart.options.challenge,
      origin: "http://localhost:3000",
      rpId: "localhost"
    });
    const regDone = finishPasskeyRegistration(dir, user, {
      challengeId: regStart.challengeId,
      credential: mock.credential,
      name: "Mac 触控 ID"
    });
    assert.equal(regDone.ok, true);
    assert.equal(listUserPasskeys(dir, user.id).length, 1);

    // 2. 重命名
    const ren = renameUserPasskey(dir, user.id, regDone.passkey.id, "主力电脑指纹");
    assert.equal(ren.ok, true);
    assert.equal(listUserPasskeys(dir, user.id)[0].name, "主力电脑指纹");

    // 3. 免密登录验签成功（signCount = 2 > 1）
    const loginStart = beginPasskeyLogin(dir, req);
    const assertion = buildMockPasskeyAssertion({
      privateKey: mock.privateKey,
      credentialId: mock.credentialId,
      challenge: loginStart.options.challenge,
      origin: "http://localhost:3000",
      rpId: "localhost",
      signCount: 2
    });
    const loginDone = finishPasskeyLogin(dir, req, userStore, {
      challengeId: loginStart.challengeId,
      credential: assertion
    });
    assert.equal(loginDone.ok, true);
    assert.equal(loginDone.user.username, "pk_user");
    assert.ok(loginDone.setCookie);

    // 4. 计数器回退/重放攻击必须拒绝（signCount = 2 <= 2）
    const replayStart = beginPasskeyLogin(dir, req);
    const replayAssertion = buildMockPasskeyAssertion({
      privateKey: mock.privateKey,
      credentialId: mock.credentialId,
      challenge: replayStart.options.challenge,
      origin: "http://localhost:3000",
      rpId: "localhost",
      signCount: 2
    });
    const replayRes = finishPasskeyLogin(dir, req, userStore, {
      challengeId: replayStart.challengeId,
      credential: replayAssertion
    });
    assert.ok(replayRes.error && replayRes.error.includes("重放"));

    // 5. 删除用户级联清理 Passkey
    userStore.adminDeleteUser(user.id);
    assert.equal(listUserPasskeys(dir, user.id).length, 0);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("OAuth open/invite/closed flows, anti-lockout guard and first-time password setup", async () => {
  const dir = makeTmpDir();
  try {
    const userStore = createUserStore(dir);
    saveAuthMethodsConfig(dir, {
      oauth: {
        github: { enabled: true, clientId: "gh_id", clientSecret: "gh_sec" }
      }
    });
    const req = fakeReq("localhost:3000");

    const mockGithubFetch = (uid, login, name) => async (url) => {
      if (url.includes("access_token")) {
        return { ok: true, status: 200, text: JSON.stringify({ access_token: "tok_123" }), json: () => ({ access_token: "tok_123" }) };
      }
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({ id: uid, login, name, email: `${login}@example.com`, avatar_url: "" }),
        json: () => ({ id: uid, login, name, email: `${login}@example.com`, avatar_url: "" })
      };
    };

    // A. 开放注册模式：回调进入 onboarding 二选一引导 -> 选择创建新号并标记 hasPassword = false
    const start1 = await beginOAuthFlow(dir, req, { provider: "github", mode: "login" });
    assert.equal(start1.ok, true);
    const cb1 = await handleOAuthCallback(dir, req, userStore, {
      provider: "github",
      code: "code_1",
      state: start1.state,
      httpFetch: mockGithubFetch("10001", "octocat", "章鱼猫")
    });
    assert.equal(cb1.status, "onboarding");
    assert.equal(cb1.regMode, "open");
    assert.ok(cb1.pendingToken);
    const fin1 = completeOAuthInviteRegister(dir, req, userStore, { pendingToken: cb1.pendingToken });
    assert.equal(fin1.ok, true);
    assert.ok(fin1.setCookie);
    const createdUser = userStore.listUsers().find((u) => u.username === "octocat");
    assert.ok(createdUser);
    assert.equal(userStore.getUserById(createdUser.id).hasPassword, false);

    // 验证多维联合反查（按账号 ID、第三方邮箱、第三方用户名、第三方 UID）与筛选
    const db = getDb(dir);
    assert.equal(listUsersPaged(db, { keyword: createdUser.id }).users[0]?.id, createdUser.id);
    assert.equal(listUsersPaged(db, { keyword: "octocat@example.com" }).users[0]?.id, createdUser.id);
    assert.equal(listUsersPaged(db, { keyword: "10001" }).users[0]?.id, createdUser.id);
    const noPwdList = listUsersPaged(db, { authFilter: "no_password" });
    assert.equal(noPwdList.users[0]?.authSummary?.oauthProviders?.[0], "github");

    // 防锁死校验：尚未设置本地密码时禁止解绑唯一的第三方登录
    const unbindBlocked = deleteUserOAuthBinding(dir, createdUser.id, "github");
    assert.ok(unbindBlocked.error && unbindBlocked.error.includes("唯一"));

    // 首次设置本地密码（免旧密码）后允许解绑
    const setPwd = userStore.changePassword(createdUser.id, { oldPassword: "", newPassword: "NewPassword123" });
    assert.equal(setPwd.ok, true);
    assert.equal(userStore.getUserById(createdUser.id).hasPassword, true);
    const unbindOk = deleteUserOAuthBinding(dir, createdUser.id, "github");
    assert.equal(unbindOk.ok, true);
    assert.equal(listUserOAuthBindings(dir, createdUser.id).length, 0);

    // B. 邀请码模式：先建邀请码再切模式，回调进入 onboarding(invite)，补填邀请码后自动入班建号
    const inv = createInviteCode(dir, { code: "INV2026", groupName: "软件2401", maxUses: 2 });
    assert.ok(inv.invite?.code);
    const policyRes = userStore.setRegistrationPolicy({ mode: "invite" });
    assert.equal(policyRes.mode, "invite");
    const start2 = await beginOAuthFlow(dir, req, { provider: "github", mode: "login" });
    const cb2 = await handleOAuthCallback(dir, req, userStore, {
      provider: "github",
      code: "code_2",
      state: start2.state,
      httpFetch: mockGithubFetch("10002", "invite_stu", "邀请学员")
    });
    assert.equal(cb2.status, "onboarding");
    assert.equal(cb2.regMode, "invite");
    assert.ok(cb2.pendingToken);
    const fin2 = completeOAuthInviteRegister(dir, req, userStore, {
      pendingToken: cb2.pendingToken,
      inviteCode: "INV2026"
    });
    assert.equal(fin2.ok, true);
    assert.equal(fin2.user.groupName, "软件2401");

    // C. 关闭注册模式：回调进入 onboarding(closed)，不可新建号，但可直接选择绑定已有学校账号
    userStore.setRegistrationPolicy({ mode: "closed" });
    const schoolAcc = userStore.register({ username: "2024001", password: "SchoolPwd123", nickname: "学校正式号" }).user;
    const start3 = await beginOAuthFlow(dir, req, { provider: "github", mode: "login" });
    const cb3 = await handleOAuthCallback(dir, req, userStore, {
      provider: "github",
      code: "code_3",
      state: start3.state,
      httpFetch: mockGithubFetch("10003", "school_gh", "学校GitHub")
    });
    assert.equal(cb3.status, "onboarding");
    assert.equal(cb3.regMode, "closed");
    const blockedCreate = completeOAuthInviteRegister(dir, req, userStore, { pendingToken: cb3.pendingToken });
    assert.ok(blockedCreate.error && blockedCreate.error.includes("已关闭自主注册"));
    const bindExisting = await bindOAuthToExistingAccount(dir, req, userStore, {
      pendingToken: cb3.pendingToken,
      username: "2024001",
      password: "SchoolPwd123"
    });
    assert.equal(bindExisting.ok, true);
    assert.equal(bindExisting.user.id, schoolAcc.id);
    assert.equal(listUserOAuthBindings(dir, schoolAcc.id).length, 1);

    // D. 双号安全换绑 + 进度/笔记合并（把 fin2 的旧临时号合并进新学校号 targetStu）
    const targetStu = userStore.register({ username: "2024002", password: "TargetPwd123", nickname: "正式学号2" }).user;
    db.prepare("INSERT INTO user_progress (user_id, bank_id, data_json, mastered_count, wrong_count, notes_count, counts_synced, study_seconds, last_studied_at, updated_at) VALUES (?, 'b1', ?, 1, 1, 1, 1, 120, '2026-12-19', '2026-12-19')")
      .run(fin2.user.id, JSON.stringify({ masteredIds: ["q1"], wrongIds: ["q2"], notes: { q1: "旧号笔记" }, studySeconds: 120 }));
    const cookieHeader = buildUserCookie(createUserToken(targetStu), false, 3600_000).split(";")[0];
    const reqTarget = { ...req, headers: { ...req.headers, cookie: cookieHeader } };
    const startMerge = await beginOAuthFlow(dir, reqTarget, { provider: "github", mode: "bind", userId: targetStu.id });
    const cbMerge = await handleOAuthCallback(dir, reqTarget, userStore, {
      provider: "github",
      code: "code_merge",
      state: startMerge.state,
      httpFetch: mockGithubFetch("10002", "invite_stu", "邀请学员")
    });
    assert.equal(cbMerge.status, "merge_offer");
    assert.equal(cbMerge.sourceSummary.bankCount, 1);
    const merged = confirmOAuthAccountMerge(dir, targetStu, { mergeToken: cbMerge.mergeToken });
    assert.equal(merged.ok, true);
    assert.equal(merged.mergedBanks, 1);
    assert.equal(userStore.getUserById(fin2.user.id), null); // 旧号已清理
    assert.equal(listUserOAuthBindings(dir, targetStu.id)[0]?.providerUid, "10002");
    const targetProg = userStore.loadProgress(targetStu.id);
    assert.deepEqual(targetProg.banks.b1.masteredIds, ["q1"]);
    assert.equal(targetProg.banks.b1.notes.q1, "旧号笔记");

    // E. 超管强制解绑
    const forceRes = adminForceUnbindAuthMethod(dir, targetStu.id, "oauth", "github");
    assert.equal(forceRes.ok, true);
    assert.equal(listUserOAuthBindings(dir, targetStu.id).length, 0);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Anti-lockout prevents deleting the only passkey when user has no password", () => {
  const dir = makeTmpDir();
  try {
    const userStore = createUserStore(dir);
    const { user } = userStore.register({ username: "only_pk", password: "Password123" });
    const req = fakeReq("localhost:3000");
    const regStart = beginPasskeyRegistration(dir, req, user);
    const mock = buildMockPasskeyRegistration({
      challenge: regStart.options.challenge,
      origin: "http://localhost:3000",
      rpId: "localhost"
    });
    const regDone = finishPasskeyRegistration(dir, user, { challengeId: regStart.challengeId, credential: mock.credential, name: "唯一密钥" });
    assert.equal(regDone.ok, true);
    // 模拟无本地密码账号
    getDb(dir).prepare("UPDATE users SET has_password = 0 WHERE id = ?").run(user.id);
    const delRes = deleteUserPasskey(dir, user.id, regDone.passkey.id);
    assert.ok(delRes.error && delRes.error.includes("唯一"));
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
