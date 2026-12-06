import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUserCookie, createUserToken, getUserFromRequest, isAdminRequest } from "../lib/services/auth.mjs";
import { closeAllDbs } from "../lib/core/db.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { handleLegacyRoutes } from "../lib/routes/legacy-routes.mjs";
import { getSiteConfig } from "../lib/stores/site-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { decodeBlindWatermarkFromRgba, encodeBlindWatermarkGrid, WM_GRID, WM_TILE_PX } from "../public/js/core/blind-watermark.js";

const synthExamScreenshot = (grid, { w, h, bg, scale = 1, offX = 0, offY = 0, noise = 0, textBars = false, gradient = false, noWm = false }) => {
  const rgba = new Uint8ClampedArray(w * h * 4);
  const period = WM_TILE_PX * scale;
  const isDark = bg[0] + bg[1] + bg[2] < 380;
  const alpha = isDark ? 0.011 : 0.012;
  const [sr, sg, sb] = isDark ? [0, 0, 255] : [255, 255, 0];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let [r, g, b] = bg;
      if (gradient) {
        const d = Math.hypot(x - w / 2, y - h / 2) / Math.max(w, h);
        r += d * 18; g += d * 24; b += d * 36;
      }
      if (textBars && (y % 28 < 10) && x > 20 && x < w - 20) { r = 240; g = 245; b = 250; }
      if (!noWm) {
        const gx = Math.floor((((x + offX) % period) / period) * WM_GRID);
        const gy = Math.floor((((y + offY) % period) / period) * WM_GRID);
        if (grid[gy * WM_GRID + gx]) {
          r = r * (1 - alpha) + sr * alpha;
          g = g * (1 - alpha) + sg * alpha;
          b = b * (1 - alpha) + sb * alpha;
        }
      }
      if (noise) {
        const dn = (((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1) * 2 - 1) * noise;
        r += dn; g += dn; b += dn;
      }
      const i = (y * w + x) * 4;
      rgba[i] = Math.round(r); rgba[i + 1] = Math.round(g); rgba[i + 2] = Math.round(b); rgba[i + 3] = 255;
    }
  }
  return rgba;
};

test("数字盲水印编解码：极小纯空白裁剪、纯白/深色、Retina 2x、非整数缩放与重文字遮挡均精准解出且无误报", () => {
  const traceId = "b7e4109f2a5c";
  const ts = Date.parse("2026-12-06T00:30:00+08:00");
  const grid = encodeBlindWatermarkGrid(traceId, ts);

  const positiveCases = [
    { name: "深色极小64x64空白裁剪", w: 64, h: 64, bg: [15, 23, 42], offX: 17, offY: 29 },
    { name: "浅色纯白80x80空白裁剪", w: 80, h: 80, bg: [255, 255, 255], offX: 31, offY: 13 },
    { name: "Mac Retina 2x 局部裁剪", w: 140, h: 140, bg: [15, 23, 42], scale: 2, offX: 53, offY: 71 },
    { name: "Win 1.25x 局部裁剪", w: 150, h: 150, bg: [248, 250, 252], scale: 1.25, offX: 23, offY: 41 },
    { name: "微信非整数缩放 1.37x", w: 220, h: 220, bg: [15, 23, 42], scale: 1.37, offX: 11, offY: 27 },
    { name: "重文字遮挡+渐变+噪点", w: 320, h: 240, bg: [15, 23, 42], scale: 2, offX: 37, offY: 59, gradient: true, textBars: true, noise: 1.5 }
  ];

  for (const c of positiveCases) {
    const res = decodeBlindWatermarkFromRgba(synthExamScreenshot(grid, c), c.w, c.h);
    assert.equal(res.ok, true, `${c.name} 应解码成功`);
    assert.equal(res.traceId, traceId, `${c.name} traceId 应一致`);
    assert.equal(res.timeText, "2026-12-06 00:30", `${c.name} 时间戳应一致`);
  }

  const clean = decodeBlindWatermarkFromRgba(
    synthExamScreenshot(grid, { w: 180, h: 180, bg: [15, 23, 42], gradient: true, textBars: true, noise: 1.5, noWm: true }),
    180, 180
  );
  assert.equal(clean.ok, false, "无水印图像不得误报");
});

test("数字盲水印全链路：开考签发 12 位溯源编号，管理员扫码查出考生与主机档案且普通学员无权访问", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-wm-trace-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = async (method, urlPath, body = {}, opts = {}) => {
      let result = null;
      const req = { method, headers: { ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.headers || {}) }, socket: { remoteAddress: "127.0.0.1" } };
      const sendJson = (_r, status, payload) => { result = { status, payload }; };
      const ctx = {
        store, userStore, examStore, dataDir: tmpDir, uploadsDir, repoDir: process.cwd(), template: {},
        readBody: async () => body, sendJson, sendDownload: () => {},
        requireGuestAllowed: () => getSiteConfig(tmpDir).allowGuestBrowse !== false || Boolean(getUserFromRequest(req, userStore)),
        requireAdmin: () => {
          if (opts.admin === true || isAdminRequest(req, userStore.getApiKey(), userStore)) return true;
          sendJson({}, 401, { code: 401, msg: "需要管理员权限" });
          return false;
        }
      };
      const u = new URL(`http://127.0.0.1:8787${urlPath}`);
      if (await handleLegacyRoutes(req, {}, u, ctx)) return result;
      await handleApiRoutes(req, {}, u, ctx);
      return result;
    };

    const { bank } = store.createBank({ name: "溯源测试库" });
    store.upsertQuestion(bank.id, { type: "0", title: "测试题", options: ["A. 1", "B. 2"], answers: ["A. 1"] });
    const qid = store.loadBankQuestions(bank.id)[0].id;
    const { user } = userStore.register({ username: "leakuser", password: "Password123", nickname: "测试考生" });
    const stuCookie = buildUserCookie(createUserToken(user), false).split(";")[0];

    const created = await call("POST", "/api/exams", {
      title: "保密期中考试", bankId: bank.id, durationMinutes: 30, passScore: 1,
      selectedQuestionIds: [qid], questionScores: { [qid]: 2 }
    }, { admin: true });
    const examId = created.payload.exam.id;

    const startRes = await call("POST", `/api/exams/${examId}/start`, { studentName: "测试考生", studentNo: "20249999" }, {
      cookie: stuCookie,
      headers: {
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36",
        "x-client-meta": JSON.stringify({ deviceId: "DEV-HOST99", platform: "macOS", mobile: false })
      }
    });
    assert.equal(startRes.status, 200);
    const traceId = startRes.payload.session.watermarkTraceId;
    assert.match(traceId, /^[0-9a-f]{12}$/);

    // 模拟只截了一块 96×96 的纯空白区域并本地解码
    const grid = encodeBlindWatermarkGrid(traceId, Date.parse(startRes.payload.session.watermarkCreatedAt));
    const decoded = decodeBlindWatermarkFromRgba(synthExamScreenshot(grid, { w: 96, h: 96, bg: [14, 21, 37], offX: 19, offY: 33 }), 96, 96);
    assert.equal(decoded.ok, true);
    assert.equal(decoded.traceId, traceId);

    // 普通学员不得访问管理员溯源查证接口
    const stuDeny = await call("GET", `/api/admin/watermark-traces/${decoded.traceId}`, {}, { cookie: stuCookie });
    assert.ok(stuDeny.status === 401 || stuDeny.status === 403);

    // 管理员凭解码出的 traceId 查出完整考生、主机、设备指纹与考试档案
    const adminLookup = await call("GET", `/api/admin/watermark-traces/${decoded.traceId}`, {}, { admin: true });
    assert.equal(adminLookup.status, 200);
    assert.equal(adminLookup.payload.trace.username, "leakuser");
    assert.equal(adminLookup.payload.trace.studentName, "测试考生");
    assert.equal(adminLookup.payload.trace.deviceId, "DEV-HOST99");
    assert.equal(adminLookup.payload.trace.examTitle, "保密期中考试");
    assert.match(adminLookup.payload.trace.deviceSummary, /Chrome/);

    // 管理后台防泄密暗水印：分级管理员与超管进入后台均签发溯源编号，仅超管可反查 admin:* 档案
    const { user: scopedMgr } = userStore.register({ username: "orgmgr1", password: "Password123", nickname: "年级管理员" });
    const orgRes = await call("POST", "/api/admin/orgs", { name: "计算机学院", level: "college" }, { admin: true });
    assert.equal(orgRes.status, 200);
    const assignRes = await call("PUT", `/api/admin/orgs/${orgRes.payload.unit.id}/managers`, { userIds: [scopedMgr.id] }, { admin: true });
    assert.equal(assignRes.status, 200);
    const mgrCookie = buildUserCookie(createUserToken(scopedMgr), false).split(";")[0];

    // 普通学员无法签发后台水印
    const stuIssueDeny = await call("POST", "/api/admin/watermark-traces/issue", { route: "manage" }, { cookie: stuCookie });
    assert.ok(stuIssueDeny.status === 401 || stuIssueDeny.status === 403);

    // 分级管理员进入组织与学员管理页签发后台隐形盲水印
    const mgrIssue = await call("POST", "/api/admin/watermark-traces/issue", { route: "users" }, {
      cookie: mgrCookie,
      headers: {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edge/131.0.0.0",
        "x-client-meta": JSON.stringify({ deviceId: "DEV-ADM007", platform: "Windows", mobile: false })
      }
    });
    assert.equal(mgrIssue.status, 200);
    assert.match(mgrIssue.payload.traceId, /^[0-9a-f]{12}$/);
    const admGrid = encodeBlindWatermarkGrid(mgrIssue.payload.traceId, Date.parse(mgrIssue.payload.createdAt));
    const admDec = decodeBlindWatermarkFromRgba(synthExamScreenshot(admGrid, { w: 96, h: 96, bg: [15, 23, 42], offX: 13, offY: 21 }), 96, 96);
    assert.equal(admDec.ok, true);
    assert.equal(admDec.traceId, mgrIssue.payload.traceId);

    // 分级管理员无权反查 admin:* 后台溯源档案（防越权窥探其他管理员 IP/设备）
    const mgrLookupDeny = await call("GET", `/api/admin/watermark-traces/${admDec.traceId}`, {}, { cookie: mgrCookie });
    assert.equal(mgrLookupDeny.status, 403);

    // 超级管理员可反查完整后台溯源档案（含管理员账号、页面、设备与精确时间）
    const superLookup = await call("GET", `/api/admin/watermark-traces/${admDec.traceId}`, {}, { admin: true });
    assert.equal(superLookup.status, 200);
    assert.equal(superLookup.payload.trace.examId, "admin:users");
    assert.equal(superLookup.payload.trace.examTitle, "管理后台 · 组织与学员");
    assert.equal(superLookup.payload.trace.username, "orgmgr1");
    assert.equal(superLookup.payload.trace.studentNo, "分级管理员");
    assert.equal(superLookup.payload.trace.deviceId, "DEV-ADM007");
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
