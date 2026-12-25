import fs from "node:fs";
import path from "node:path";
import {
  buildClearUserCookie,
  buildUserCookie,
  createUserToken,
  getUserFromRequest,
  getUserSessionIdFromRequest,
  isAdminRequest,
  safeEqualStr
} from "../services/auth.mjs";
import {
  buildExcelTemplateBuffer,
  exportBankToExcelBuffer,
  parseExcelBase64,
  parseWordBase64
} from "../services/doc-import.mjs";
import { buildCsvTemplateBuffer, buildDocxTemplateBuffer, buildTxtTemplateBuffer } from "../services/doc-templates.mjs";
import { saveDataUrlImage } from "../core/fs-utils.mjs";
import { createBackupBuffer, getDatabaseStats, getDb, maintainDatabase } from "../core/db.mjs";
import { applySecurityHeaders, isHttpsRequest, verifyProtectedSecret } from "../core/http-guard.mjs";
import { callPrimaryBench, isClusterWorker } from "../core/cluster-ipc.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { getScopedHotWrongQuestions } from "../stores/learning-crud.mjs";
import { getLatestLoginByUserMap } from "../services/login-log.mjs";
import { appendContentUpdate } from "../stores/site-store.mjs";
import { deleteCapacityHistoryItem, getCapacityHistoryDetail, getHostMetricsSnapshot, saveCapacityBaseline, selectCapacityHistoryItem } from "../services/host-metrics.mjs";
import { getWebBenchmarkState, startWebBenchmark, stopWebBenchmark } from "../services/bench-runner.mjs";
import { getActorContext, guardScopedUser, validateScopedUserOrgInput } from "../services/org-auth.mjs";
import { listOrgsTree } from "../stores/org-store.mjs";
import { fmtRegModeLabel, fmtRoleLabel, fmtUserTarget } from "../services/audit-formatter.mjs";
import {
  requireBankContentActorMw,
  requireGuestMw,
  requireLoggedInMw,
  requireLoggedInUser,
  requireOrgActorMw,
  requireSuperAdminMw,
  requireUserWithMsg
} from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { ensureTrackedSession, handleUserLoginWithSecurity, handleUserRegisterWithSecurity } from "../services/security-guard.mjs";
import { getSecurityPolicy, validatePasswordByPolicy } from "../services/security-policy.mjs";
import { revokeOtherUserSessions, revokeSession } from "../stores/session-store.mjs";
import { getPendingDeactivationMap, purgeExpiredDeactivations } from "../stores/deactivation-store.mjs";
import { buildPublicLeaderboard } from "../services/stats-detail.mjs";
import { shanghaiDayCompact } from "../core/shanghai-time.mjs";
import { checkRemoteUpdate, getSystemStatus, getUpdateProbeSnapshot, pullRemoteUpdate } from "../services/system-updater.mjs";
import { listUsersPaged } from "../stores/user-batch.mjs";
import { resolveEffectiveFeaturePolicy } from "../stores/feature-policy.mjs";
import { filterVisibleSubjects } from "../stores/course-access-store.mjs";

const requireProgressUser = requireUserWithMsg("未登录用户");

const router = createRouter();
export const listRoutes = router.listRoutes;

// 普通用户注册 / 登录 / 同步 / 统计
router.get("/api/user/me", (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const tracked = ensureTrackedSession(rc.dataDir, rc.req, rc.userStore);
  const featurePolicy = resolveEffectiveFeaturePolicy(rc.dataDir, {
    orgId: actor.user?.orgId || "",
    isAdmin: actor.isSuperAdmin
  });
  rc.sendJson(rc.res, 200, {
    code: 200,
    user: actor.user,
    featurePolicy,
    registrationMode: rc.userStore.getRegistrationPolicy().mode
  }, tracked.setCookie ? { "Set-Cookie": tracked.setCookie } : {});
});

router.post("/api/user/register", async (rc) => {
  await handleUserRegisterWithSecurity(rc.dataDir, rc.req, rc.res, await rc.readBody(rc.req), { userStore: rc.userStore, sendJson: rc.sendJson });
});

router.post("/api/user/login", async (rc) => {
  await handleUserLoginWithSecurity(rc.dataDir, rc.req, rc.res, await rc.readBody(rc.req), { userStore: rc.userStore, sendJson: rc.sendJson });
});

router.post("/api/user/logout", (rc) => {
  const sid = getUserSessionIdFromRequest(rc.req);
  if (sid) revokeSession(rc.dataDir, sid);
  rc.sendJson(rc.res, 200, { code: 200, ok: true }, { "Set-Cookie": buildClearUserCookie() });
});

router.get("/api/user/progress", requireProgressUser, (rc) => {
  sendJsonCached(rc.req, rc.res, { code: 200, progress: rc.userStore.loadProgress(rc.user.id) }, {
    scopeKey: buildAuthEtagScope({ userId: rc.user.id, role: rc.user.userRole || "", apiKeyId: rc.req?._qsApiKey?.id || "", extra: "uprog" }),
    fallbackSendJson: rc.sendJson
  });
});

router.post("/api/user/progress", requireProgressUser, async (rc) => {
  const body = await rc.readBody(rc.req, 512 * 1024);
  const slim = rc.url.searchParams.get("slim") === "1" || Boolean(body?.slim);
  const out = rc.userStore.saveBankProgress(rc.user.id, body.bankId, body.bankData, body.dailyDelta, { skipReload: slim });
  rc.sendJson(rc.res, 200, slim ? { code: 200, ok: Boolean(out?.ok) } : { code: 200, progress: out });
});

router.get("/api/user/eggs", requireLoggedInUser, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, eggs: rc.userStore.getEggs(rc.user.id) });
});

router.post("/api/user/eggs/sync", requireLoggedInUser, async (rc) => {
  const out = rc.userStore.syncEggs(rc.user.id, await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/stats", requireGuestMw, (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  const revealAll = isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore);
  const orgId = rc.url.searchParams.get("orgId") || "";
  const { days, hotWrongQuestions } = rc.userStore.getStatsAndLeaderboard(user?.id || "", { revealAll, skipLeaderboard: true });
  const scopedHot = (orgId && rc.dataDir) ? getScopedHotWrongQuestions(rc.dataDir, { orgId }) : null;
  const leaderboard = buildPublicLeaderboard(rc.dataDir, user?.id || "", { revealAll, orgId });
  const scopeKey = buildAuthEtagScope({ userId: user?.id || "", role: user?.userRole || "", isSuperAdmin: revealAll, extra: `stats:${orgId}` });
  sendJsonCached(rc.req, rc.res, {
    code: 200,
    days,
    leaderboard,
    hotWrongQuestions: scopedHot ?? hotWrongQuestions,
    orgs: rc.dataDir ? listOrgsTree(rc.dataDir) : []
  }, { scopeKey, fallbackSendJson: rc.sendJson });
});

router.post("/api/user/password", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const pwdCheck = validatePasswordByPolicy(rc.dataDir, body?.newPassword, rc.user.username);
  if (pwdCheck.error) return rc.sendJson(rc.res, 400, { code: 400, msg: pwdCheck.error });
  const out = rc.userStore.changePassword(rc.user.id, body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  revokeOtherUserSessions(rc.dataDir, rc.user.id, rc.user.sessionId || "");
  const sesCfg = getSecurityPolicy(rc.dataDir).sessions;
  const ttlMs = Math.max(1, (out.user?.role === "admin" ? sesCfg.adminSessionHours : sesCfg.studentSessionHours)) * 3600 * 1000;
  const isHttps = isHttpsRequest(rc.req);
  const headers = out.user ? { "Set-Cookie": buildUserCookie(createUserToken(out.user, { sessionId: rc.user.sessionId || "", ttlMs }), isHttps, ttlMs) } : {};
  rc.sendJson(rc.res, 200, { code: 200, msg: "密码修改成功" }, headers);
});

router.get("/api/user/submissions", (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  if (!user) {
    if (isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore)) {
      return sendJsonCached(rc.req, rc.res, { code: 200, submissions: [] }, {
        scopeKey: buildAuthEtagScope({ isSuperAdmin: true, extra: "usubs" }),
        fallbackSendJson: rc.sendJson
      });
    }
    return rc.sendJson(rc.res, 401, { code: 401, msg: "请先登录账号" });
  }
  sendJsonCached(rc.req, rc.res, { code: 200, submissions: rc.examStore.getUserSubmissions(user.id) }, {
    scopeKey: buildAuthEtagScope({ userId: user.id, role: user.userRole || "", extra: "usubs" }),
    fallbackSendJson: rc.sendJson
  });
});

// 图片上传 & 题库合并
router.post("/api/upload/image", requireBankContentActorMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const saved = saveDataUrlImage(rc.uploadsDir, body.dataUrl);
  if (saved.error) return rc.sendJson(rc.res, 400, { code: 400, msg: saved.error });
  rc.sendJson(rc.res, 200, { code: 200, url: saved.url });
});

router.post("/api/banks/merge", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = rc.store.mergeBanks(body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  if (out.bank) {
    appendContentUpdate(rc.dataDir, { category: "题库", title: `合并新建题库「${out.bank.name}」`, detail: `共收录 ${out.created || 0} 道题` });
    rc.audit?.("bank.merge", out.bank.id, `合并新建「${out.bank.name}」(${out.created || 0} 题)`);
  }
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// Word / Excel / CSV / TXT 模板下载与导入导出
router.get("/api/template.docx", (rc) => {
  const buf = buildDocxTemplateBuffer();
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("quizsprint-template.docx")}`
  }));
  rc.res.end(buf);
});

router.get("/api/template.xlsx", (rc) => {
  const buf = buildExcelTemplateBuffer();
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("quizsprint-template.xlsx")}`
  }));
  rc.res.end(buf);
});

router.get("/api/template.csv", (rc) => {
  const buf = buildCsvTemplateBuffer();
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("quizsprint-template.csv")}`
  }));
  rc.res.end(buf);
});

router.get("/api/template.txt", (rc) => {
  const buf = buildTxtTemplateBuffer();
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent("quizsprint-template.txt")}`
  }));
  rc.res.end(buf);
});

router.get("/api/banks/:bankId/export.xlsx", requireLoggedInMw, (rc) => {
  const bank = rc.store.getBank(rc.params.bankId);
  if (!bank) return rc.sendJson(rc.res, 404, { code: 404, msg: "题库不存在" });
  const bankPwd = rc.url.searchParams.get("pwd") || rc.req.headers["x-bank-password"] || "";
  if (bank.password && !isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore)) {
    const check = verifyProtectedSecret(rc.req, "bank_pwd", bank.id, bankPwd, bank.password);
    if (!check.ok) {
      if (check.limited) return rc.sendJson(rc.res, 429, { code: 429, msg: "题库访问密码错误次数过多，请 5 分钟后再试" });
      return rc.sendJson(rc.res, 403, { code: 403, locked: true, msg: "该题库已加密，请输入访问密码" });
    }
  }
  const qs = rc.store.loadBankQuestions(bank.id);
  rc.audit?.("export.bank_xlsx", `${bank.name} (${bank.id})`, `导出题库 Excel · 共 ${qs.length} 题`);
  rc.res.writeHead(200, applySecurityHeaders({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${bank.name}.xlsx`)}` }));
  rc.res.end(exportBankToExcelBuffer(qs));
});

router.post("/api/parse/word", requireBankContentActorMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const parsed = await parseWordBase64(body.base64, { chapter: body.chapter || "" }, { uploadsDir: rc.uploadsDir });
  rc.sendJson(rc.res, 200, { code: 200, ...parsed });
});

router.post("/api/parse/excel", requireBankContentActorMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const parsed = parseExcelBase64(body.base64, { chapter: body.chapter || "" });
  rc.sendJson(rc.res, 200, { code: 200, ...parsed });
});

// API Key 管理（供外部脚本直接 CRUD 调用）
router.get("/api/admin/apikey", requireSuperAdminMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, apiKey: rc.userStore.getApiKey() });
});

router.post("/api/admin/apikey", requireSuperAdminMw, (rc) => {
  const next = rc.userStore.rotateApiKey();
  if (next?.error) return rc.sendJson(rc.res, 400, { code: 400, msg: next.error });
  rc.audit?.("apikey.rotate", "api_key", "重置外部 CRUD API 密钥");
  rc.sendJson(rc.res, 200, { code: 200, apiKey: next });
});

// 管理员系统状态与 Git 在线更新
router.get("/api/admin/system/status", requireSuperAdminMw, async (rc) => {
  const st = await getSystemStatus(rc.repoDir);
  rc.sendJson(rc.res, 200, { code: 200, ...st, updateProbe: getUpdateProbeSnapshot(rc.repoDir) });
});

router.post("/api/admin/system/check-update", requireSuperAdminMw, async (rc) => {
  try {
    const checked = await checkRemoteUpdate(rc.repoDir);
    rc.sendJson(rc.res, 200, { code: 200, ...checked, updateProbe: getUpdateProbeSnapshot(rc.repoDir) });
  } catch (err) {
    rc.sendJson(rc.res, 500, { code: 500, msg: err instanceof Error ? err.message : "检查更新失败" });
  }
});

router.post("/api/admin/system/update", requireSuperAdminMw, async (rc) => {
  try {
    const body = await rc.readBody(rc.req).catch(() => ({}));
    const out = await pullRemoteUpdate(rc.repoDir);
    if (out.error) return rc.sendJson(rc.res, 409, { code: 409, msg: out.error });
    const restarting = Boolean(out.updated && body?.autoRestart);
    if (restarting) {
      rc.audit?.("system.update", out.afterCommit || "", "拉取更新并自动重启");
      rc.sendJson(rc.res, 200, { code: 200, ...out, restarting: true });
      rc.onRequestRestart?.();
      return;
    }
    rc.sendJson(rc.res, 200, { code: 200, ...out, restarting: false });
  } catch (err) {
    rc.sendJson(rc.res, 500, { code: 500, msg: err instanceof Error ? err.message : "拉取更新失败" });
  }
});

router.post("/api/admin/system/restart", requireSuperAdminMw, (rc) => {
  rc.audit?.("system.restart", "server", "管理员手动触发优雅重启");
  rc.sendJson(rc.res, 200, { code: 200, restarting: true, msg: "正在优雅重启服务，请稍候..." });
  rc.onRequestRestart?.();
});

router.get("/api/admin/system/metrics", requireSuperAdminMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, ...getHostMetricsSnapshot(rc.dataDir) });
});

router.put("/api/admin/system/capacity-baseline", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req) || {};
  const out = saveCapacityBaseline(rc.dataDir, body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  const c = out.baseline.current;
  rc.audit?.("system.capacity_baseline", c.label, `刷题上限 ${c.maxPracticeUsers} 人 · 集中开考 ${c.maxExamBurst} 人 · 带宽 ${c.bandwidthMbps} Mbps`);
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: "已更新本机压测容量基准" });
});

router.get("/api/admin/system/capacity-baseline/:id", requireSuperAdminMw, (rc) => {
  const out = getCapacityHistoryDetail(rc.dataDir, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/system/capacity-baseline/:id/activate", requireSuperAdminMw, (rc) => {
  const out = selectCapacityHistoryItem(rc.dataDir, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("system.capacity_baseline", out.baseline.current?.label || rc.params.id, "切换历史压测基准为当前生效满刻度");
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: "已切换为当前满刻度基准" });
});

router.delete("/api/admin/system/capacity-baseline/:id", requireSuperAdminMw, (rc) => {
  const out = deleteCapacityHistoryItem(rc.dataDir, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("system.capacity_baseline", rc.params.id, "删除历史压测容量基准记录");
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/system/bench", requireSuperAdminMw, async (rc) => {
  const res = isClusterWorker() ? await callPrimaryBench("state") : { bench: getWebBenchmarkState() };
  rc.sendJson(rc.res, 200, { code: 200, bench: res?.bench || getWebBenchmarkState() });
});

router.post("/api/admin/system/bench/start", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req) || {};
  const payload = { label: body.label, bandwidth: body.bandwidth, quick: body.quick !== false, precision: body.precision, suite: body.suite, reservePct: body.reservePct, multiCore: body.multiCore !== false };
  const out = isClusterWorker() ? await callPrimaryBench("start", payload) : startWebBenchmark({ ...payload, dataDir: rc.dataDir, repoDir: rc.repoDir });
  if (out.error) return rc.sendJson(rc.res, 409, { code: 409, msg: out.error });
  const pLbl = out.state.precision === "ultra" ? "极致精测(±1.5%)" : (out.state.precision === "deep" ? "深度精测(±4%)" : "精准探顶(±8%)");
  rc.audit?.("system.bench_run", out.state.label, `${out.state.multiCore ? "多核集群" : "单核基准"} · ${pLbl} · ${out.state.suite === "mixed" ? "仅综合" : "全套含综合"} · 冗余 ${out.state.reservePct}% · 带宽 ${out.state.bandwidth} Mbps`);
  rc.sendJson(rc.res, 200, { code: 200, bench: out.state, msg: "已启动本机隔离极限压测，请稍候查看实时结果" });
});

router.post("/api/admin/system/bench/stop", requireSuperAdminMw, async (rc) => {
  const out = isClusterWorker() ? await callPrimaryBench("stop") : stopWebBenchmark();
  const st = isClusterWorker() ? (await callPrimaryBench("state"))?.bench : getWebBenchmarkState();
  rc.sendJson(rc.res, 200, { code: 200, ...out, bench: st || out.state, msg: out.stopped ? "已发送停止信号" : "当前无运行中的压测任务" });
});

router.get("/api/admin/backup.db", requireSuperAdminMw, (rc) => {
  const dbPath = path.join(rc.dataDir || "", "question-bank.db");
  if (!fs.existsSync(dbPath)) return rc.sendJson(rc.res, 404, { code: 404, msg: "数据库文件不存在" });
  const day = shanghaiDayCompact();
  const buf = createBackupBuffer(rc.dataDir);
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="quizsprint-backup-${day}.db"`
  }));
  rc.res.end(buf);
});

router.get("/api/admin/db/stats", requireSuperAdminMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, ...getDatabaseStats(rc.dataDir, rc.uploadsDir) });
});

router.post("/api/admin/db/maintain", requireSuperAdminMw, (rc) => {
  const out = maintainDatabase(rc.dataDir, rc.uploadsDir);
  rc.audit?.("db.maintain", "question-bank.db", `清理图片 ${out.removedImages}，孤立进度 ${out.removedProgress}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/registration", requireSuperAdminMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, ...rc.userStore.getRegistrationPolicy() });
});

router.put("/api/admin/registration", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = rc.userStore.setRegistrationPolicy(body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("registration.update", fmtRegModeLabel(out.mode), out.inviteCode ? `默认邀请码已配置` : "更新站点注册门禁模式");
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

// 用户管理
router.get("/api/admin/users", requireOrgActorMw, (rc) => {
  const { actor } = rc;
  purgeExpiredDeactivations(rc.dataDir, rc.userStore);
  const deactMap = getPendingDeactivationMap(rc.dataDir);
  const attachDeact = (list) => list.map((u) => ({ ...u, deactivationScheduledAt: deactMap.get(u.id)?.scheduledAt || "" }));
  const lastMap = actor.isSuperAdmin ? getLatestLoginByUserMap(rc.dataDir) : {};
  const scopeKey = buildAuthEtagScope({
    userId: actor.user?.id || "",
    isSuperAdmin: actor.isSuperAdmin,
    isOrgManager: actor.isOrgManager,
    apiKeyId: rc.req?._qsApiKey?.id || "",
    extra: `ausers:${rc.url.search}:${[...(actor.manageableOrgIds || actor.scope?.manageableOrgIds || [])].sort().join(",")}`
  });
  if (rc.url.searchParams.has("page") || rc.url.searchParams.has("paged")) {
    const paged = listUsersPaged(getDb(rc.dataDir), {
      page: rc.url.searchParams.get("page") || 1,
      pageSize: rc.url.searchParams.get("pageSize") || 30,
      role: rc.url.searchParams.get("role") || "",
      orgId: rc.url.searchParams.get("orgId") || "",
      keyword: rc.url.searchParams.get("kw") || "",
      authFilter: rc.url.searchParams.get("auth") || "",
      allowedOrgSet: actor.isSuperAdmin ? null : actor.manageableSet,
      lastMap
    });
    return sendJsonCached(rc.req, rc.res, { code: 200, ...paged, users: attachDeact(paged.users || []) }, { scopeKey, fallbackSendJson: rc.sendJson });
  }
  const allUsers = rc.userStore.listUsers();
  const visible = actor.isSuperAdmin ? allUsers : allUsers.filter((u) => u.role !== "admin" && u.orgId && actor.manageableSet.has(u.orgId));
  const users = attachDeact(visible.map((u) => ({ ...u, lastLogin: lastMap[u.id] || null })));
  sendJsonCached(rc.req, rc.res, { code: 200, users }, { scopeKey, fallbackSendJson: rc.sendJson });
});

router.post("/api/admin/users", requireOrgActorMw, async (rc) => {
  const { actor } = rc;
  const body = await rc.readBody(rc.req);
  const orgChk = validateScopedUserOrgInput(actor, rc.dataDir, body);
  if (orgChk.error) return rc.sendJson(rc.res, 403, { code: 403, msg: orgChk.error });
  const out = rc.userStore.register({
    username: body.username,
    password: body.password,
    nickname: body.nickname,
    ...(body.orgId !== undefined ? { orgId: body.orgId } : { groupName: body.groupName || "" }),
    role: actor.isSuperAdmin && body.role === "admin" ? "admin" : "student",
    mustChangePassword: body.mustChangePassword !== false
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.create", fmtUserTarget(out.user), `角色：${fmtRoleLabel(out.user.role)}${out.user.groupName ? ` · ${out.user.groupName}` : ""}`);
  rc.sendJson(rc.res, 200, { code: 200, user: out.user });
});

router.post("/api/admin/users/:uid/password", async (rc) => {
  const { uid } = rc.params;
  if (!guardScopedUser(rc.req, rc.res, rc, uid)) return;
  const snap = rc.userStore.getUserById(uid);
  const body = await rc.readBody(rc.req);
  const out = rc.userStore.adminResetPassword(uid, body.newPassword, Boolean(body.mustChangePassword));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.password_reset", fmtUserTarget(snap, uid), body.mustChangePassword ? "强制下次登录改密（已吊销旧会话与密钥）" : "管理员直接重置密码（已吊销旧会话与密钥）");
  rc.sendJson(rc.res, 200, { code: 200, msg: "密码已重置" });
});

router.put("/api/admin/users/:uid/role", requireSuperAdminMw, async (rc) => {
  const { uid } = rc.params;
  const snap = rc.userStore.getUserById(uid);
  const body = await rc.readBody(rc.req);
  const out = rc.userStore.adminUpdateRole(uid, body.role);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("user.role", fmtUserTarget(snap, uid), `角色变更为：${fmtRoleLabel(out.role)}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/admin/users/:uid", (rc) => {
  const { uid } = rc.params;
  const actor = guardScopedUser(rc.req, rc.res, rc, uid);
  if (!actor) return;
  const snap = rc.userStore.getUserById(uid);
  const out = rc.userStore.adminDeleteUser(uid, actor.user?.id || "");
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  const detail = snap ? `原角色：${fmtRoleLabel(snap.userRole)}${snap.groupName ? ` · 所属：${snap.groupName}` : ""} · ID：${uid}` : "";
  rc.audit?.("user.delete", fmtUserTarget(snap, uid), detail);
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

// 科目管理接口
router.get("/api/subjects", requireGuestMw, (rc) => {
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const subjects = filterVisibleSubjects(rc.dataDir, rc.store.listSubjects(), { user: actor.user, isSuperAdmin: actor.isSuperAdmin, manageableOrgIds: actor.scope.manageableOrgIds });
  const scopeKey = buildAuthEtagScope({ userId: actor.user?.id || "", role: actor.user?.userRole || "", isSuperAdmin: actor.isSuperAdmin, extra: `subjects:${actor.user?.orgId || ""}` });
  sendJsonCached(rc.req, rc.res, { code: 200, subjects }, { scopeKey, fallbackSendJson: rc.sendJson });
});

router.post("/api/subjects", requireSuperAdminMw, async (rc) => {
  const out = rc.store.createSubject(await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, subject: out.subject });
});

router.put("/api/subjects/:subjectId", requireSuperAdminMw, async (rc) => {
  const out = rc.store.updateSubject(rc.params.subjectId, await rc.readBody(rc.req));
  if (out.error) {
    const st = out.error.includes("不存在") ? 404 : 400;
    return rc.sendJson(rc.res, st, { code: st, msg: out.error });
  }
  rc.sendJson(rc.res, 200, { code: 200, subject: out.subject });
});

router.delete("/api/subjects/:subjectId", requireSuperAdminMw, (rc) => {
  const out = rc.store.deleteSubject(rc.params.subjectId);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true });
});

export const handleExtraRoutes = router.handle;

export { handleExtraRoutes as handle };
