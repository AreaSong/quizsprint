/**
 * 账号自助找回、离线恢复密钥、2FA 自助解绑与超管人工核验队列路由。
 */
import { getDb } from "../core/db.mjs";
import { createRateLimiter, getClientIp } from "../core/http-guard.mjs";
import { requireLoggedInUser, requireSuperAdminMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { getUserFromRequest } from "../services/auth.mjs";
import { checkAuthCaptcha, createCaptchaChallenge, resolveEffectiveCaptchaMode } from "../services/captcha.mjs";
import { consumeRecoveryResetToken, evaluateRecoveryEvidence, issueRecoveryResetToken } from "../services/recovery-scorer.mjs";
import { getSecurityPolicy, recordSecurityEvent, validatePasswordByPolicy } from "../services/security-policy.mjs";
import { consumeUserTotpCode, disableUserTotp, getUserTotpInfo } from "../services/totp.mjs";
import { createUserMessage } from "../stores/message-store.mjs";
import {
  createRecoveryRequest,
  generateUserRecoveryKey,
  getUserRecoveryKeyInfo,
  listRecoveryRequests,
  lookupAccountRecoveryOptions,
  updateRecoveryRequestStatus,
  verifyAndConsumeRecoveryKey
} from "../stores/recovery-store.mjs";
import { kickUserSessions } from "../stores/session-store.mjs";

const router = createRouter();
const captchaLimiter = createRateLimiter({ max: 120, windowMs: 60 * 1000 });
const lookupLimiter = createRateLimiter({ max: 20, windowMs: 60 * 1000 });
const recoveryLimiter = createRateLimiter({ max: 5, windowMs: 10 * 60 * 1000 });
const selfResetLimiter = createRateLimiter({ max: 8, windowMs: 10 * 60 * 1000 });
export const listRoutes = router.listRoutes;

// 公开图形人机验证码签发（纯离线 SVG，单 IP 每分钟限 30 次）
router.get("/api/auth/captcha", (rc) => {
  const ip = getClientIp(rc.req);
  const rl = captchaLimiter.check(ip);
  if (!rl.allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: `刷新过于频繁，请 ${rl.retryAfterSec} 秒后再试` });
  const scene = String(rc.url.searchParams.get("scene") || "general").slice(0, 24);
  const mode = resolveEffectiveCaptchaMode(rc.dataDir);
  const out = createCaptchaChallenge({ scene });
  rc.sendJson(rc.res, 200, { code: 200, mode, ...out });
});

// 公开找回第 1 步：账号预检（单 IP 每分钟限 10 次 + 人机验证，仅返回匿名能力布尔值，不存在直接拦截）
router.post("/api/auth/recovery-lookup", async (rc) => {
  const ip = getClientIp(rc.req);
  const rl = lookupLimiter.check(ip);
  if (!rl.allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: `查询过于频繁，请 ${rl.retryAfterSec} 秒后再试` });
  const body = await rc.readBody(rc.req);
  const cap = checkAuthCaptcha(rc.dataDir, rc.req, body, { scene: "recovery" });
  if (!cap.ok) return rc.sendJson(rc.res, 400, { code: 400, needCaptcha: true, msg: cap.msg });
  const out = lookupAccountRecoveryOptions(rc.dataDir, body?.username);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  if (!out.exists) return rc.sendJson(rc.res, 404, { code: 404, msg: "未找到该账号，请检查用户名是否拼写正确" });
  if (out.disabled) return rc.sendJson(rc.res, 403, { code: 403, msg: "该账号已被管理员冻结，请联系管理员处理" });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// 个人离线账号恢复密钥（用于忘记密码时零邮件自助重置）
router.get("/api/user/recovery-key", requireLoggedInUser, (rc) => {
  const info = getUserRecoveryKeyInfo(rc.dataDir, rc.user.id);
  const row = getDb(rc.dataDir).prepare("SELECT password_hash FROM users WHERE id = ?").get(rc.user.id);
  rc.sendJson(rc.res, 200, { code: 200, ...info, hasPassword: Boolean(row?.password_hash), username: rc.user.username });
});

router.post("/api/user/recovery-key", requireLoggedInUser, async (rc) => {
  const row = getDb(rc.dataDir).prepare("SELECT password_hash FROM users WHERE id = ?").get(rc.user.id);
  if (row?.password_hash) {
    const body = await rc.readBody(rc.req).catch(() => ({}));
    const pwd = String(body?.password || "");
    if (!pwd) return rc.sendJson(rc.res, 400, { code: 400, msg: "请输入当前登录密码以确认生成或重置恢复密钥" });
    const auth = typeof rc.userStore.authenticateAsync === "function"
      ? await rc.userStore.authenticateAsync({ username: rc.user.username, password: pwd })
      : rc.userStore.authenticate({ username: rc.user.username, password: pwd });
    if (auth?.error) return rc.sendJson(rc.res, 403, { code: 403, msg: "当前登录密码不正确" });
  }
  const out = generateUserRecoveryKey(rc.dataDir, rc.user.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("security.recovery_key_gen", rc.user.username, "生成或重置离线账号恢复密钥");
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: "离线账号恢复密钥已生成（仅展示这一次，请妥善保存）" });
});

// 公开自助：凭离线恢复密钥立即重置登录密码（保留 2FA 保护不被绕过）
router.post("/api/auth/recovery-reset-password", async (rc) => {
  const ip = getClientIp(rc.req);
  const body = await rc.readBody(rc.req);
  const username = String(body?.username || "").trim();
  const recoveryKey = String(body?.recoveryKey || "").trim();
  const newPassword = String(body?.newPassword || "");
  const rl = selfResetLimiter.check(`${ip}:pwd:${username.toLowerCase()}`);
  if (!rl.allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: `尝试过于频繁，请 ${rl.retryAfterSec} 秒后再试` });
  if (!username || !recoveryKey) return rc.sendJson(rc.res, 400, { code: 400, msg: "请填写用户名与离线恢复密钥" });
  const pwdChk = validatePasswordByPolicy(rc.dataDir, newPassword, username);
  if (pwdChk.error) return rc.sendJson(rc.res, 400, { code: 400, msg: pwdChk.error });

  const matched = verifyAndConsumeRecoveryKey(rc.dataDir, username, recoveryKey);
  if (!matched.ok) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "用户名或离线恢复密钥无效（或已被使用），请核对后重试" });
  }
  const resetOut = rc.userStore.adminResetPassword(matched.user.id, newPassword, false);
  if (resetOut.error) return rc.sendJson(rc.res, 400, { code: 400, msg: resetOut.error });
  kickUserSessions(rc.dataDir, matched.user.id);
  createUserMessage(rc.dataDir, {
    userId: matched.user.id,
    kind: "system",
    category: "security",
    title: "已通过离线恢复密钥重置密码",
    content: `您的账号于近期通过离线恢复密钥自助重置了登录密码（IP：${ip}），原恢复密钥已失效且旧会话已全部下线。建议尽快前往「个人中心 → 安全」重新生成新的恢复密钥。`,
    actionRoute: "#account?tab=security"
  });
  rc.audit?.("security.recovery_key_reset_pwd", `${matched.user.nickname || matched.user.username} (${matched.user.username})`, `用户凭离线恢复密钥自助重置密码 · IP ${ip}`);
  rc.sendJson(rc.res, 200, {
    code: 200,
    ok: true,
    msg: "密码已自助重置成功！原恢复密钥已自动失效，请使用新密码登录并在「个人中心 → 安全」重新生成恢复密钥。"
  });
});

// 公开自助：凭密码 + 8 位备用恢复码一步解除 2FA 绑定
router.post("/api/auth/recovery-disable-2fa", async (rc) => {
  const ip = getClientIp(rc.req);
  const body = await rc.readBody(rc.req);
  const username = String(body?.username || "").trim();
  const password = String(body?.password || "");
  const recoveryCode = String(body?.recoveryCode || "").trim();
  const rl = selfResetLimiter.check(`${ip}:2fa:${username.toLowerCase()}`);
  if (!rl.allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: `尝试过于频繁，请 ${rl.retryAfterSec} 秒后再试` });
  if (!username || !password || !recoveryCode) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "请完整填写用户名、当前登录密码与 8 位备用恢复码" });
  }
  const auth = typeof rc.userStore.authenticateAsync === "function"
    ? await rc.userStore.authenticateAsync({ username, password })
    : rc.userStore.authenticate({ username, password });
  if (auth.error || !auth.user) {
    return rc.sendJson(rc.res, 401, { code: 401, msg: "用户名、密码或备用恢复码无效，请核对后重试" });
  }
  const info = getUserTotpInfo(rc.dataDir, auth.user.id);
  if (!info?.enabled) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "该账号当前未开启 2FA 两步验证，可直接返回登录" });
  }
  const chk = consumeUserTotpCode(rc.dataDir, auth.user.id, recoveryCode);
  if (!chk.ok) {
    return rc.sendJson(rc.res, 401, { code: 401, msg: "备用恢复码或动态验证码无效（或已被使用），请核对后重试" });
  }
  disableUserTotp(rc.dataDir, auth.user.id);
  kickUserSessions(rc.dataDir, auth.user.id);
  createUserMessage(rc.dataDir, {
    userId: auth.user.id,
    kind: "system",
    category: "security",
    title: "2FA 两步验证已通过备用恢复码自助解绑",
    content: `您的账号已通过备用恢复码自助解除了 2FA 绑定（IP：${ip}），旧会话已全部下线。请登录后尽快在「个人中心 → 安全」重新绑定新的验证器。`,
    actionRoute: "#account?tab=security"
  });
  rc.audit?.("security.recovery_2fa_self_disable", `${auth.user.nickname || auth.user.username} (${auth.user.username})`, `用户凭密码与备用恢复码自助解绑 2FA · IP ${ip}`);
  rc.sendJson(rc.res, 200, {
    code: 200,
    ok: true,
    msg: "2FA 两步验证已自助解除！现在可以直接返回登录页使用用户名和密码登录。"
  });
});

// 公开渐进式连锁核验探测：达标（可信设备 + 高分）立即签发一次性令牌放行，否则温和引导下一轮追问或转人工（绝不泄露单项命中防 oracle）
router.post("/api/auth/recovery-check-step", async (rc) => {
  const ip = getClientIp(rc.req);
  const body = await rc.readBody(rc.req);
  const uname = String(body?.username || "").trim();
  const rl = selfResetLimiter.check(`${ip}:step:${uname.toLowerCase()}`);
  if (!rl.allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: `核验过于频繁，请 ${rl.retryAfterSec} 秒后再试` });
  const db = getDb(rc.dataDir);
  const userRow = db.prepare("SELECT id, username, nickname, student_no, group_name, role, totp_enabled, disabled FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1").get(uname);
  if (!userRow) return rc.sendJson(rc.res, 404, { code: 404, msg: "未找到该账号，请检查用户名" });
  if (userRow.disabled) return rc.sendJson(rc.res, 403, { code: 403, msg: "该账号已被管理员冻结，请联系管理员处理" });

  const policy = getSecurityPolicy(rc.dataDir);
  const allowAutoReset = policy?.access?.allowTrustedRecoveryReset !== false;
  const kind = body?.kind === "reset_2fa" ? "reset_2fa" : "reset_password";
  const round = Number(body?.round || 1);
  const evidence = body?.evidence && typeof body.evidence === "object" ? body.evidence : {};
  const evalRes = evaluateRecoveryEvidence(rc.dataDir, { user: userRow, req: rc.req, ip, evidence, allowAutoReset });

  if (kind === "reset_password" && evalRes.eligibleAutoReset) {
    const resetToken = issueRecoveryResetToken({
      userId: userRow.id,
      username: userRow.username,
      score: evalRes.score,
      summaryText: evalRes.summaryText
    });
    return rc.sendJson(rc.res, 200, {
      code: 200,
      passed: true,
      resetToken,
      score: evalRes.score,
      msg: "身份交叉核验已达标，无需继续填写，请立即设置新密码！"
    });
  }
  const needMore = round < 2;
  const rejected = !needMore && evalRes.userEvidenceScore < 5;
  if (rejected) {
    recordSecurityEvent(rc.dataDir, {
      eventType: "recovery_low_score",
      severity: "warn",
      ip,
      username: userRow.username,
      path: "/api/auth/recovery-check-step",
      detail: `账号找回两轮核验全未命中（0分），已直接拦截`
    });
  }
  rc.sendJson(rc.res, 200, {
    code: 200,
    passed: false,
    rejected,
    needMore,
    sameDevice: evalRes.sameBoundDevice,
    msg: rejected
      ? "身份核验未通过：您填写的资料与该账号历史记录不匹配，请核对用户名或信息后重试"
      : (needMore
        ? (evalRes.sameBoundDevice ? "基础信息已记录，请再补充常用设备或刷题记忆以完成验证" : "未识别到历史常用设备，补充学习记忆后将交由管理员快速复核")
        : "当前为新设备或需管理员复核，请留下邮箱提交审核")
  });
});

// 公开交叉核验申请：系统自动计算 0~100 可信度评分；可信老设备高分直通自助改密，否则附打分报告转超管核验
router.post("/api/auth/recovery-request", async (rc) => {
  const ip = getClientIp(rc.req);
  const body = await rc.readBody(rc.req);
  const uname = String(body?.username || "").trim();
  const rl = recoveryLimiter.check(`${ip}:${uname.toLowerCase()}`);
  if (!rl.allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: `提交过于频繁，请 ${rl.retryAfterSec} 秒后再试` });
  const db = getDb(rc.dataDir);
  const userRow = db.prepare("SELECT id, username, nickname, student_no, group_name, role, totp_enabled, disabled FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1").get(uname);
  if (!userRow) return rc.sendJson(rc.res, 404, { code: 404, msg: "未找到该账号，请检查用户名是否拼写正确" });
  if (userRow.disabled) return rc.sendJson(rc.res, 403, { code: 403, msg: "该账号已被管理员冻结，请联系管理员处理" });

  const policy = getSecurityPolicy(rc.dataDir);
  const allowAutoReset = policy?.access?.allowTrustedRecoveryReset !== false;
  const kind = body?.kind === "reset_2fa" ? "reset_2fa" : "reset_password";
  const evidence = body?.evidence && typeof body.evidence === "object" ? body.evidence : {};
  const evalRes = evaluateRecoveryEvidence(rc.dataDir, { user: userRow, req: rc.req, ip, evidence, allowAutoReset });

  if (kind === "reset_password" && evalRes.eligibleAutoReset) {
    const resetToken = issueRecoveryResetToken({
      userId: userRow.id,
      username: userRow.username,
      score: evalRes.score,
      summaryText: evalRes.summaryText
    });
    return rc.sendJson(rc.res, 200, {
      code: 200,
      ok: true,
      autoApproved: true,
      resetToken,
      score: evalRes.score,
      msg: `身份交叉核验通过（可信度 ${evalRes.score} 分），请立即设置新密码`
    });
  }

  if (evalRes.userEvidenceScore < 5) {
    recordSecurityEvent(rc.dataDir, {
      eventType: "recovery_low_score",
      severity: "warn",
      ip,
      username: userRow.username,
      path: "/api/auth/recovery-request",
      detail: `0 分全错找回申请被直接拦截拒绝入库`
    });
    return rc.sendJson(rc.res, 400, {
      code: 400,
      rejected: true,
      msg: "身份核验未通过：您提供的资料与该账号历史记录不匹配，暂无法提交人工复核"
    });
  }

  const out = createRecoveryRequest(rc.dataDir, {
    username: userRow.username,
    kind,
    note: body?.note,
    contact: body?.contact,
    ip,
    evidence,
    score: evalRes.score,
    scoreChecks: evalRes.checks
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  if (evalRes.score < 20) {
    recordSecurityEvent(rc.dataDir, {
      eventType: "recovery_low_score",
      severity: "warn",
      ip,
      username: userRow.username,
      path: "/api/auth/recovery-request",
      detail: `低分账号找回申诉（${evalRes.summaryText}），已拦截自动改密并转超管人工核验`
    });
  }
  rc.sendJson(rc.res, 200, {
    code: 200,
    ok: true,
    autoApproved: false,
    score: evalRes.score,
    msg: "核验申请已送达管理员队列，管理员审核完成后将直接发送邮件至您的邮箱"
  });
});

// 公开高分自助改密收尾：凭一次性 resetToken 设置新密码并写入三层安全留痕
router.post("/api/auth/recovery-complete-auto-reset", async (rc) => {
  const ip = getClientIp(rc.req);
  const body = await rc.readBody(rc.req);
  const rl = selfResetLimiter.check(`${ip}:auto-reset`);
  if (!rl.allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: `尝试过于频繁，请 ${rl.retryAfterSec} 秒后再试` });
  const entry = consumeRecoveryResetToken(body?.resetToken);
  if (!entry) return rc.sendJson(rc.res, 400, { code: 400, msg: "自助重置凭证已失效或过期，请重新提交核验" });
  const newPassword = String(body?.newPassword || "");
  const pwdChk = validatePasswordByPolicy(rc.dataDir, newPassword, entry.username);
  if (pwdChk.error) return rc.sendJson(rc.res, 400, { code: 400, msg: pwdChk.error });
  const resetOut = rc.userStore.adminResetPassword(entry.userId, newPassword, false);
  if (resetOut.error) return rc.sendJson(rc.res, 400, { code: 400, msg: resetOut.error });
  kickUserSessions(rc.dataDir, entry.userId);
  createUserMessage(rc.dataDir, {
    userId: entry.userId,
    kind: "system",
    category: "security",
    title: "已通过可信设备交叉核验自助重置密码",
    content: `您的账号于近期在历史受信任设备上通过身份交叉核验自助重置了登录密码（${entry.summaryText} · IP：${ip}），历史会话已全部下线。如非本人操作，请立即修改密码并开启 2FA。`,
    actionRoute: "#account?tab=security"
  });
  recordSecurityEvent(rc.dataDir, {
    eventType: "recovery_auto_reset",
    severity: "high",
    ip,
    username: entry.username,
    path: "/api/auth/recovery-complete-auto-reset",
    detail: `可信设备高分申诉自助改密成功 · ${entry.summaryText}`
  });
  rc.audit?.("security.recovery_appeal_auto_reset", entry.username, `可信设备高分交叉核验自助改密 · ${entry.summaryText} · IP ${ip}`);
  rc.sendJson(rc.res, 200, {
    code: 200,
    ok: true,
    msg: "密码已自助重置成功！历史设备已全部下线，请使用新密码立即登录。"
  });
});

// 超管审核队列与强制解绑 2FA
router.get("/api/admin/recovery-requests", requireSuperAdminMw, (rc) => {
  const status = String(rc.url.searchParams.get("status") || "all");
  rc.sendJson(rc.res, 200, { code: 200, ...listRecoveryRequests(rc.dataDir, { status }) });
});

router.patch("/api/admin/recovery-requests/:id", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const actor = getUserFromRequest(rc.req, rc.userStore);
  const out = updateRecoveryRequestStatus(rc.dataDir, rc.params.id, {
    status: body?.status,
    adminNote: body?.adminNote,
    handledBy: actor?.username || "admin"
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("security.recovery_handle", out.request.username, `${out.request.status === "resolved" ? "已处理" : "已驳回"}账号找回申请${out.request.adminNote ? `：${out.request.adminNote}` : ""}`);
  rc.sendJson(rc.res, 200, { code: 200, ok: true, request: out.request, msg: "已更新找回申请状态" });
});

router.post("/api/admin/users/:uid/2fa/reset", requireSuperAdminMw, (rc) => {
  const target = rc.userStore.getUserById(rc.params.uid);
  if (!target) return rc.sendJson(rc.res, 404, { code: 404, msg: "账号不存在" });
  const actor = getUserFromRequest(rc.req, rc.userStore);
  if (actor && actor.id === target.id) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "请前往「个人中心 → 安全」使用动态码或备用恢复码关闭本人 2FA" });
  }
  const out = disableUserTotp(rc.dataDir, target.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  const kicked = kickUserSessions(rc.dataDir, target.id);
  createUserMessage(rc.dataDir, {
    userId: target.id,
    kind: "system",
    category: "security",
    title: "2FA 两步验证已被管理员重置",
    content: "超级管理员已为您强制解除两步验证（2FA）绑定并清空旧备用恢复码，同时下线了全部历史会话。如非本人申请，请立即修改登录密码并重新绑定 2FA。",
    actionRoute: "#account?tab=security"
  });
  rc.audit?.("security.2fa_admin_reset", `${target.nickname || target.username} (${target.username})`, `超管强制解绑 2FA 并踢出 ${kicked.revokedSessions || 0} 个会话`);
  rc.sendJson(rc.res, 200, { code: 200, ok: true, revokedSessions: kicked.revokedSessions || 0, msg: `已强制解除 ${target.username} 的 2FA 绑定并下线其全部会话` });
});

export const handleRecoveryRoutes = (req, res, url, ctx) => router.handle(req, res, url, ctx);
export { handleRecoveryRoutes as handle };
