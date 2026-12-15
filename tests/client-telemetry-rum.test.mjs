import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../lib/core/shanghai-time.mjs";
import { handle as handleTelemetryRoutes } from "../lib/routes/telemetry-routes.mjs";
import {
  clearClientTelemetry,
  getClientTelemetryOverview,
  hydrateClientTelemetry,
  persistClientTelemetrySnapshot,
  recordClientTelemetryBeacon
} from "../lib/services/client-rum.mjs";
import { recordExamSubmissionClient } from "../lib/services/exam-security.mjs";
import {
  aggregateLoginLogsByDevice,
  backfillTravelRiskAfterGeo,
  evaluateLoginRisks,
  extractCnProvince
} from "../lib/services/login-log.mjs";
import { upsertDeviceProfile } from "../lib/stores/device-profile-store.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";

const mkTempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "qs-rum-test-"));

const mockReq = ({ method = "GET", url = "/", headers = {}, body = null, remoteAddress = "127.0.0.1" } = {}) => ({
  method,
  url,
  headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36", ...headers },
  socket: { remoteAddress },
  _body: body
});

const invokeRoute = async (handler, req, ctxExtra = {}) => {
  let status = 0;
  let payload = null;
  const res = {};
  const url = new URL(req.url, "http://127.0.0.1:8787");
  const handled = await handler(req, res, url, {
    readBody: async () => req._body || {},
    sendJson: (_res, s, p) => { status = s; payload = p; },
    requireAdmin: () => Boolean(ctxExtra.isAdmin),
    ...ctxExtra
  });
  return { handled, status, payload };
};

test("evaluateLoginRisks detects impossible travel and multi-account same device + aggregateLoginLogsByDevice", () => {
  const dir = mkTempDir();
  try {
    const db = getDb(dir);
    const tenMinAgo = formatShanghaiIso(new Date(Date.now() - 10 * 60 * 1000));
    const fiveMinAgo = formatShanghaiIso(new Date(Date.now() - 5 * 60 * 1000));
    db.prepare(`
      INSERT INTO login_logs (id, user_id, username, nickname, role, status, reason, ip, location, user_agent, device, device_id, net_type, ip_version, risk_flags_json, client_meta_json, created_at)
      VALUES (?, ?, ?, ?, ?, 'success', '', ?, ?, 'Mozilla/5.0', 'Mac · Chrome', ?, 'public', 'IPv4', '[]', '{}', ?)
    `).run("l1", "u1", "alice", "Alice", "student", "114.80.1.10", "中国 上海市 · 电信", "DEV-SHARED1", tenMinAgo);
    db.prepare(`
      INSERT INTO login_logs (id, user_id, username, nickname, role, status, reason, ip, location, user_agent, device, device_id, net_type, ip_version, risk_flags_json, client_meta_json, created_at)
      VALUES (?, ?, ?, ?, ?, 'success', '', ?, ?, 'Mozilla/5.0', 'Mac · Chrome', ?, 'public', 'IPv4', '[]', '{}', ?)
    `).run("l2", "u2", "bob", "Bob", "student", "114.80.1.11", "中国 上海市 · 电信", "DEV-SHARED1", fiveMinAgo);

    upsertDeviceProfile(dir, {
      deviceId: "DEV-SHARED1",
      primaryModel: "Apple MacBook Pro 14 2024",
      confidence: "高",
      source: "manual",
      recordedBy: "admin"
    });

    const flags = evaluateLoginRisks(dir, {
      userId: "u1",
      ip: "220.181.1.20",
      location: "中国 北京市 · 联通",
      telemetry: { deviceId: "DEV-SHARED1", clientMeta: { timezone: "Asia/Shanghai" } }
    });
    assert.ok(flags.some((f) => f.startsWith("高速异地闪现(上海→北京")), `expected impossible travel flag, got ${flags}`);
    assert.ok(flags.some((f) => f.startsWith("同设备多号(")), `expected multi-account same device flag, got ${flags}`);

    // Province normalization: no-space and suffix variants match same province without false positive
    assert.equal(extractCnProvince("中国广西 南宁 · 中国电信"), "广西");
    assert.equal(extractCnProvince("中国 广西壮族自治区 桂林 · 联通"), "广西");
    assert.equal(extractCnProvince("中国 上海市 · 电信"), "上海");
    const sameProvFlags = evaluateLoginRisks(dir, {
      userId: "u1",
      ip: "114.80.1.99",
      location: "中国上海 · 联通",
      telemetry: { deviceId: "DEV-SHARED1", clientMeta: { timezone: "Asia/Shanghai" } }
    });
    assert.equal(sameProvFlags.some((f) => f.includes("异地")), false);

    // Async geo backfill should retroactively append impossible-travel risk
    const twoMinAgo = formatShanghaiIso(new Date(Date.now() - 2 * 60 * 1000));
    db.prepare(`
      INSERT INTO login_logs (id, user_id, username, nickname, role, status, reason, ip, location, user_agent, device, device_id, net_type, ip_version, risk_flags_json, client_meta_json, created_at)
      VALUES ('l3', 'u1', 'alice', 'Alice', 'student', 'success', '', '180.138.1.9', '公网 IP', 'Mozilla/5.0', 'Mac · Chrome', 'DEV-SHARED1', 'public', 'IPv4', '[]', '{}', ?)
    `).run(twoMinAgo);
    const backfilled = backfillTravelRiskAfterGeo(dir, "l3", "中国广西 南宁 · 中国电信");
    assert.ok(backfilled.startsWith("高速异地闪现(上海→广西"), `expected async backfill travel risk, got ${backfilled}`);
    const l3Row = db.prepare("SELECT risk_flags_json FROM login_logs WHERE id = 'l3'").get();
    assert.ok(JSON.parse(l3Row.risk_flags_json).some((f) => f.startsWith("高速异地闪现(上海→广西")));

    const groups = aggregateLoginLogsByDevice(dir, { limit: 20, sinceHours: 24 });
    assert.equal(groups.length, 1);
    assert.equal(groups[0].deviceId, "DEV-SHARED1");
    assert.equal(groups[0].uniqueUsers, 2);
    assert.equal(groups[0].uniqueIps, 3);
    assert.equal(groups[0].deviceProfile?.primaryModel, "Apple MacBook Pro 14 2024");
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("recordExamSubmissionClient flags away duration, paste/copy, offline and ultra-fast high score", () => {
  const dir = mkTempDir();
  try {
    createExamStore(dir);
    const db = getDb(dir);
    const now = shanghaiNowIso();
    db.prepare(`
      INSERT INTO exams (id, title, bank_id, bank_name, duration_minutes, pass_score, question_ids_json, questions_snapshot_json, created_at)
      VALUES ('exam_1', '测试考试', 'bank_1', '默认题库', 60, 60, '[]', '[]', ?)
    `).run(now);
    db.prepare(`
      INSERT INTO exam_submissions (id, exam_id, user_id, student_name, student_no, score, passed, correct_count, total_count, tab_switches, used_seconds, submitted_at, details_json)
      VALUES ('sub_1', 'exam_1', 'u1', '张三', '2024001', 96, 1, 10, 10, 2, 18, ?, '[]')
    `).run(now);

    const out = recordExamSubmissionClient(dir, {
      submissionId: "sub_1",
      examId: "exam_1",
      userId: "u1",
      studentName: "张三",
      req: mockReq(),
      behavior: { awaySeconds: 45, maxAwaySeconds: 28, pasteCount: 2, copyCount: 3, offlineCount: 2 },
      submission: { score: 96, totalScore: 100, usedSeconds: 18, totalCount: 10 }
    });

    assert.ok(out.riskFlags.some((f) => f.includes("离屏失焦")));
    assert.ok(out.riskFlags.some((f) => f.includes("考场粘贴")));
    assert.ok(out.riskFlags.some((f) => f.includes("考场复制")));
    assert.ok(out.riskFlags.some((f) => f.includes("考场断网")));
    assert.ok(out.riskFlags.some((f) => f.includes("极速高分")));
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("telemetry beacon strips PII/query strings, computes RUM stats and enforces super-admin gate", async () => {
  clearClientTelemetry();
  const auditCalls = [];

  // 1. Public beacon ingest
  const postRes = await invokeRoute(
    handleTelemetryRoutes,
    mockReq({
      method: "POST",
      url: "/api/telemetry/beacon",
      body: {
        net: "4g",
        offlineCount: 2,
        perf: { route: "banks", ttfb: 55, fcp: 240, lcp: 620, domReady: 310, loadMs: 780 },
        errors: [
          { kind: "js", message: "Cannot read properties of null", route: "practice", source: "https://example.com/js/app.js?token=secret123", line: 42, col: 9 },
          { kind: "js", message: "Cannot read properties of null", route: "practice", source: "https://example.com/js/app.js?token=other", line: 42, col: 9 }
        ],
        apis: [
          { path: "/api/banks/bank_12345/questions?pw=abc", status: 200, ms: 120 },
          { path: "/api/banks/bank_99999/questions", status: 500, ms: 940 },
          { path: "/api/banks/bank_88888/questions", status: 0, ms: 310 }
        ],
        routes: [{ route: "banks", ms: 42 }, { route: "practice", ms: 260 }],
        longTasks: [{ route: "practice", ms: 280 }]
      }
    })
  );
  assert.equal(postRes.handled, true);
  assert.equal(postRes.status, 200);
  assert.equal(postRes.payload.ok, true);

  // 2. Non-admin blocked from reading overview
  const unauthRes = await invokeRoute(
    handleTelemetryRoutes,
    mockReq({ method: "GET", url: "/api/admin/telemetry/overview" }),
    { isAdmin: false }
  );
  assert.equal(unauthRes.handled, true);
  assert.equal(unauthRes.status, 0); // requireAdmin returned false without sending in minimal mock

  // 3. Super admin reads aggregated RUM + deduplicated sanitized errors + routes + longTasks + network failure
  const adminRes = await invokeRoute(
    handleTelemetryRoutes,
    mockReq({ method: "GET", url: "/api/admin/telemetry/overview" }),
    { isAdmin: true }
  );
  assert.equal(adminRes.status, 200);
  const ov = adminRes.payload.overview;
  assert.equal(ov.summary.navSamples, 1);
  assert.equal(ov.summary.totalOfflineEvents, 2);
  assert.equal(ov.summary.totalErrorEvents, 2);
  assert.equal(ov.summary.networkFailCount, 1);
  assert.equal(ov.summary.routeSamples, 2);
  assert.equal(ov.summary.longTaskCount, 1);
  assert.equal(ov.errors.length, 1);
  assert.equal(ov.errors[0].count, 2);
  assert.equal(ov.errors[0].source, "/js/app.js"); // query string & host stripped
  assert.equal(ov.vitals.ttfb.p50, 55);
  assert.equal(ov.vitals.lcp.p95, 620);
  assert.equal(ov.slowApis.length, 1);
  assert.equal(ov.slowApis[0].path, "/api/banks/:id/questions");
  assert.equal(ov.slowApis[0].failCount, 2);
  assert.equal(ov.slowApis[0].netFailCount, 1);
  assert.equal(ov.slowRoutes[0].route, "practice");
  assert.equal(ov.slowRoutes[0].longTaskCount, 1);

  // 3b. Snapshot persistence across restarts
  const dir = mkTempDir();
  try {
    getDb(dir);
    assert.equal(persistClientTelemetrySnapshot(dir, { force: true }), true);
    clearClientTelemetry();
    assert.equal(getClientTelemetryOverview().summary.totalErrorEvents, 0);
    assert.equal(hydrateClientTelemetry(dir), true);
    const restored = getClientTelemetryOverview();
    assert.equal(restored.summary.totalErrorEvents, 2);
    assert.equal(restored.summary.longTaskCount, 1);

    // 4. Super admin clears buffer + snapshot and emits telemetry.clear audit
    const delRes = await invokeRoute(
      handleTelemetryRoutes,
      mockReq({ method: "DELETE", url: "/api/admin/telemetry/overview" }),
      {
        isAdmin: true,
        dataDir: dir,
        audit: (action, target, detail) => auditCalls.push({ action, target, detail })
      }
    );
    assert.equal(delRes.status, 200);
    assert.equal(auditCalls.length, 1);
    assert.equal(auditCalls[0].action, "telemetry.clear");
    assert.equal(getClientTelemetryOverview().summary.totalErrorEvents, 0);
    assert.equal(hydrateClientTelemetry(dir), false);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Direct service helper smoke check + personal vs global lag diagnosis
  clearClientTelemetry();
  for (let i = 0; i < 4; i++) {
    recordClientTelemetryBeacon(
      { net: "4g", perf: { route: "banks", ttfb: 30, fcp: 150, lcp: 320 }, apis: [{ path: "/api/banks", status: 200, ms: 25 }] },
      { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36", user: { id: `ok_${i}`, username: `fast_${i}`, nickname: `Fast${i}` } }
    );
  }
  recordClientTelemetryBeacon(
    {
      net: "3g",
      offlineCount: 1,
      perf: { route: "banks", ttfb: 480, fcp: 1400, lcp: 3600 },
      apis: [{ path: "/api/banks", status: 200, ms: 620 }],
      longTasks: [
        { route: "banks", ms: 320 },
        { route: "banks", ms: 290 },
        { route: "banks", ms: 280 }
      ],
      errors: [{ kind: "js", message: "Render freeze error", route: "banks" }]
    },
    { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36", user: { id: "u_lag", username: "lag_user", nickname: "卡顿同学" } }
  );

  const globalSnap = getClientTelemetryOverview();
  assert.ok(globalSnap.activeUsers.some((u) => u.username === "lag_user" && u.isSlow === true));
  const personalSnap = getClientTelemetryOverview({ user: "lag_user" });
  assert.equal(personalSnap.scope.mode, "user");
  assert.equal(personalSnap.diagnosis.tone, "bad");
  assert.ok(personalSnap.diagnosis.reasons.some((r) => r.category === "network"));
  assert.ok(personalSnap.diagnosis.reasons.some((r) => r.category === "render"));
  assert.ok(personalSnap.diagnosis.reasons.some((r) => r.category === "errors"));
  assert.ok(personalSnap.vitals.ttfb.p50 === 480 && personalSnap.globalBaseline.vitals.ttfb.p50 < 100);
  clearClientTelemetry();
});
