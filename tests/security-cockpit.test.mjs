import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { shanghaiNowIso } from "../lib/core/shanghai-time.mjs";
import { handle as handleDeviceProfileRoutes } from "../lib/routes/device-profile-routes.mjs";
import { evaluateLoginRisks } from "../lib/services/login-log.mjs";
import {
  executeRiskQuickAction,
  getSecurityPostureSummary,
  querySecurityRelationGraph
} from "../lib/services/security-ops.mjs";
import { updateDeviceGovernance } from "../lib/stores/device-profile-store.mjs";
import { createUserSession } from "../lib/stores/session-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const mkTempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "qs-sec-cockpit-"));

const invoke = async (req, ctxExtra = {}) => {
  let status = 0;
  let payload = null;
  const url = new URL(req.url, "http://127.0.0.1:8787");
  const handled = await handleDeviceProfileRoutes(req, {}, url, {
    readBody: async () => req._body || {},
    sendJson: (_r, s, p) => { status = s; payload = p; },
    requireAdmin: () => Boolean(ctxExtra.isAdmin),
    ...ctxExtra
  });
  return { handled, status, payload };
};

test("device governance labels: shared_lab suppresses multi-account noise while high_risk flags login", () => {
  const dir = mkTempDir();
  try {
    const db = getDb(dir);
    const now = shanghaiNowIso();
    db.prepare(`
      INSERT INTO login_logs (id, user_id, username, nickname, role, status, reason, ip, location, user_agent, device, device_id, net_type, ip_version, risk_flags_json, client_meta_json, created_at)
      VALUES ('lg1', 'u1', 'stu1', '学生1', 'student', 'success', '', '10.1.1.1', '局域网', 'Mozilla/5.0', 'PC · Chrome', 'DEV-LAB01', 'private', 'IPv4', '[]', '{}', ?)
    `).run(now);

    // 未标公共机房时，同设备第二个账号登录应报「同设备多号」
    const beforeFlags = evaluateLoginRisks(dir, {
      userId: "u2", ip: "10.1.1.1", location: "局域网",
      telemetry: { deviceId: "DEV-LAB01", clientMeta: {} }
    });
    assert.ok(beforeFlags.some((f) => f.startsWith("同设备多号(")));

    // 标为公共机房后，自动免除同设备多号告警
    const govOut = updateDeviceGovernance(dir, "DEV-LAB01", { trustLevel: "shared_lab", adminNote: "计算机楼 302-12号机", recordedBy: "admin" });
    assert.equal(govOut.ok, true);
    const labFlags = evaluateLoginRisks(dir, {
      userId: "u2", ip: "10.1.1.1", location: "局域网",
      telemetry: { deviceId: "DEV-LAB01", clientMeta: {} }
    });
    assert.equal(labFlags.some((f) => f.startsWith("同设备多号")), false);

    // 标为高危关注后，登录自动写入「高危关注设备」风险标签
    updateDeviceGovernance(dir, "DEV-LAB01", { trustLevel: "high_risk", adminNote: "疑似代考主机", recordedBy: "admin" });
    const riskFlags = evaluateLoginRisks(dir, {
      userId: "u2", ip: "10.1.1.1", location: "局域网",
      telemetry: { deviceId: "DEV-LAB01", clientMeta: {} }
    });
    assert.ok(riskFlags.some((f) => f.includes("高危关注设备(疑似代考主机)")));
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("security posture, 2-hop relation graph and quick actions work end-to-end with audit", async () => {
  const dir = mkTempDir();
  try {
    const userStore = createUserStore(dir);
    const u1 = userStore.register({ username: "alice01", password: "Password1!", nickname: "Alice" }).user;
    const u2 = userStore.register({ username: "bob02", password: "Password1!", nickname: "Bob" }).user;
    const u3 = userStore.register({ username: "carol03", password: "Password1!", nickname: "Carol" }).user;
    const db = getDb(dir);
    const now = shanghaiNowIso();

    // 交叉关系：alice01 & bob02 共用 DEV-A；bob02 & carol03 共用 DEV-B（从 DEV-A 应 2 跳查出 DEV-B 和 carol03）
    const ins = db.prepare(`
      INSERT INTO login_logs (id, user_id, username, nickname, role, status, reason, ip, location, user_agent, device, device_id, net_type, ip_version, risk_flags_json, client_meta_json, created_at)
      VALUES (?, ?, ?, ?, 'student', 'success', '', ?, '中国 上海', 'Mozilla/5.0', 'PC · Chrome', ?, 'public', 'IPv4', '[]', '{}', ?)
    `);
    ins.run("r1", u1.id, u1.username, u1.nickname, "114.80.1.1", "DEV-A", now);
    ins.run("r2", u2.id, u2.username, u2.nickname, "114.80.1.1", "DEV-A", now);
    ins.run("r3", u2.id, u2.username, u2.nickname, "114.80.1.2", "DEV-B", now);
    ins.run("r4", u3.id, u3.username, u3.nickname, "114.80.1.2", "DEV-B", now);

    createUserSession(dir, { user: u1, ip: "114.80.1.1", telemetry: { deviceId: "DEV-A", deviceSummary: "PC" } });
    createUserSession(dir, { user: u2, ip: "114.80.1.1", telemetry: { deviceId: "DEV-A", deviceSummary: "PC" } });

    const posture = getSecurityPostureSummary(dir);
    assert.equal(posture.summary.onlineSessions, 2);
    assert.equal(posture.baseline.items.length, 6);

    const graph = querySecurityRelationGraph(dir, { type: "device", value: "DEV-A", hours: 24 });
    assert.equal(graph.ok, true);
    assert.equal(graph.center.activeSessionsOnDev, 2);
    assert.ok(graph.users.some((u) => u.username === "alice01" && u.hop === 1));
    assert.ok(graph.users.some((u) => u.username === "bob02" && u.hop === 1));
    assert.ok(graph.devices.some((d) => d.deviceId === "DEV-B" && d.hop === 2));

    // 一键踢出设备会话 + 一键强制涉事账号改密
    const kickOut = executeRiskQuickAction(dir, userStore, { action: "kick_device", deviceId: "DEV-A" });
    assert.equal(kickOut.revokedSessions, 2);

    const pwdOut = executeRiskQuickAction(dir, userStore, { action: "force_pwd_users", userIds: [u1.id, u2.id] });
    assert.equal(pwdOut.affectedUsers, 2);
    assert.equal(db.prepare("SELECT must_change_password FROM users WHERE id = ?").get(u1.id).must_change_password, 1);

    // 路由鉴权 + 审计日志验证
    const audits = [];
    const govRes = await invoke(
      { method: "PUT", url: "/api/admin/device-profiles/DEV-A/governance", headers: {}, _body: { trustLevel: "shared_lab", adminNote: "机房A" } },
      { isAdmin: true, dataDir: dir, userStore, audit: (a, t, d) => audits.push({ a, t, d }) }
    );
    assert.equal(govRes.status, 200);
    assert.equal(audits[0].a, "device_profile.governance");

    const qaRes = await invoke(
      { method: "POST", url: "/api/admin/security/quick-action", headers: {}, _body: { action: "kick_device", deviceId: "DEV-A" } },
      { isAdmin: true, dataDir: dir, userStore, audit: (a, t, d) => audits.push({ a, t, d }) }
    );
    assert.equal(qaRes.status, 200);
    assert.equal(audits[1].a, "security.quick_action");
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
