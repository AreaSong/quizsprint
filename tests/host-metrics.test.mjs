import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs } from "../lib/core/db.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { isAdminRequest } from "../lib/services/auth.mjs";
import {
  deleteCapacityHistoryItem,
  getCapacityBaseline,
  getHostMetricsSnapshot,
  recordHttpTraffic,
  saveCapacityBaseline
} from "../lib/services/host-metrics.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { parseBenchProgressLine, parseBenchStepLine } from "../lib/services/bench-runner.mjs";
import { renderMetricsSparklineHtml, toneForPct } from "../public/js/views/system/system-metrics-card.js";
import { percentile, summarizeStats } from "../scripts/load-test-runner.mjs";

const invokeExtraApi = async ({ method, urlPath, headers = {}, body = null, env }) => {
  let outStatus = 0;
  let outPayload = null;
  const req = { method, url: urlPath, headers, socket: { remoteAddress: "127.0.0.1" } };
  const res = {};
  const sendJson = (_r, status, payload) => { outStatus = status; outPayload = payload; };
  const url = new URL(urlPath, "http://127.0.0.1");
  const handled = await handleApiRoutes(req, res, url, {
    dataDir: env.dir,
    repoDir: process.cwd(),
    uploadsDir: path.join(env.dir, "uploads"),
    store: env.store,
    userStore: env.userStore,
    sendJson,
    readBody: async () => body,
    requireAdmin: (r, s) => {
      if (isAdminRequest(r, env.userStore.getApiKey(), env.userStore)) return true;
      sendJson(s, 401, { code: 401, msg: "需要管理员登录或有效 API Key" });
      return false;
    },
    requireGuestBrowse: () => true,
    audit: (action, target, detail) => env.audits.push({ action, target, detail })
  });
  assert.equal(handled, true);
  return { status: outStatus, payload: outPayload };
};

test("主机实时负载采样与压测容量基准：超管权限隔离、多服务历史演进对比与回退", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-host-metrics-"));
  const store = createStore(dir);
  const userStore = createUserStore(dir);
  const audits = [];
  t.after(() => {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const env = { dir, store, userStore, audits };
  const adminKey = userStore.getApiKey();

  // 1. 严格超管隔离：未登录访问 /api/admin/system/metrics 与 /bench* 返回 401
  assert.equal((await invokeExtraApi({ method: "GET", urlPath: "/api/admin/system/metrics", env })).status, 401);
  assert.equal((await invokeExtraApi({ method: "PUT", urlPath: "/api/admin/system/capacity-baseline", body: { maxPracticeUsers: 500 }, env })).status, 401);
  assert.equal((await invokeExtraApi({ method: "GET", urlPath: "/api/admin/system/bench", env })).status, 401);
  assert.equal((await invokeExtraApi({ method: "POST", urlPath: "/api/admin/system/bench/start", body: {}, env })).status, 401);
  assert.equal((await invokeExtraApi({ method: "POST", urlPath: "/api/admin/system/bench/stop", env })).status, 401);
  const benchIdle = await invokeExtraApi({ method: "GET", urlPath: "/api/admin/system/bench", headers: { "x-api-key": adminKey }, env });
  assert.equal(benchIdle.status, 200);
  assert.equal(benchIdle.payload.bench.running, false);

  // 2. 初始读取主机指标快照包含整机/进程 CPU、内存、磁盘存储、HTTP 健康与业务/硬件解耦水位
  recordHttpTraffic({ bytesOut: 4096, bytesIn: 512, status: 200, ms: 18, finish: false });
  recordHttpTraffic({ bytesOut: 1024, bytesIn: 256, status: 500, ms: 95, finish: false });
  const m1 = await invokeExtraApi({ method: "GET", urlPath: "/api/admin/system/metrics", headers: { "x-api-key": adminKey }, env });
  assert.equal(m1.status, 200);
  assert.ok(m1.payload.host.cores >= 1);
  assert.ok(m1.payload.host.clusterWorkers >= 1);
  assert.ok(m1.payload.host.totalMemBytes > 0);

  // 2.5. 验证异步多核密码注册与登录鉴权（不阻塞主事件循环）
  const asyncReg = await userStore.registerAsync({ username: "async_stu", password: "Pass1234", nickname: "异步学员" });
  assert.equal(asyncReg.user.username, "async_stu");
  const asyncAuthOk = await userStore.authenticateAsync({ username: "async_stu", password: "Pass1234" });
  assert.equal(asyncAuthOk.user.id, asyncReg.user.id);
  const asyncAuthBad = await userStore.authenticateAsync({ username: "async_stu", password: "WrongPwd" });
  assert.ok(asyncAuthBad.error);
  assert.equal(typeof m1.payload.current.hostCpuPct, "number");
  assert.equal(typeof m1.payload.current.procCpuPct, "number");
  assert.ok(Array.isArray(m1.payload.current.corePcts));
  assert.equal(m1.payload.current.corePcts.length, m1.payload.host.cores);
  assert.equal(typeof m1.payload.current.loadAvg5m, "number");
  assert.equal(typeof m1.payload.current.procHeapPct, "number");
  assert.equal(typeof m1.payload.current.ingressMbps, "number");
  assert.ok(m1.payload.current.httpP95Ms >= 18);
  assert.ok(m1.payload.current.httpErr5xxPct > 0);
  assert.ok(m1.payload.storage.diskTotalBytes > 0);
  assert.ok(m1.payload.storage.dbBytes > 0);
  assert.ok(m1.payload.current.procHeapLimitBytes > 0);
  assert.equal(typeof m1.payload.gauges.diskPct, "number");
  assert.equal(typeof m1.payload.gauges.diskWarn, "boolean");
  assert.equal(typeof m1.payload.gauges.businessPct, "number");
  assert.equal(typeof m1.payload.gauges.hardwarePct, "number");
  assert.equal(typeof m1.payload.gauges.overallPct, "number");
  assert.equal(m1.payload.baseline.current, null);

  // 3. 异常参数拦截（刷题与开考上限均过低）
  const bad = await invokeExtraApi({
    method: "PUT",
    urlPath: "/api/admin/system/capacity-baseline",
    headers: { "x-api-key": adminKey },
    body: { label: "无效", maxPracticeUsers: 2, maxExamBurst: 1 },
    env
  });
  assert.equal(bad.status, 400);

  // 4. 连续两次保存压测基准（模拟初始单服务 -> 多部署一个服务后复测），历史按新到旧排列并留痕审计
  const b1 = await invokeExtraApi({
    method: "PUT",
    urlPath: "/api/admin/system/capacity-baseline",
    headers: { "x-api-key": adminKey },
    body: {
      label: "初始单服务",
      multiCore: true,
      maxPracticeUsers: 800,
      breakPracticeUsers: 1200,
      crashPracticeUsers: 2400,
      maxExamBurst: 180,
      breakExamBurst: 260,
      crashExamBurst: 520,
      maxLoginBurst: 120,
      breakLoginBurst: 180,
      crashLoginBurst: 480,
      peakRps: 640.5,
      peakProcCpu: 98.2,
      peakHostCpu: 96.4,
      peakLagMs: 342.4,
      bandwidthMbps: 5,
      bottleneck: "5Mbps 出口带宽",
      steps: [
        { phase: "login", users: 80, rps: 180, errPct: 0, p95: 420, hostCpu: 60, procCpu: 220, memPct: 72, lagMs: 12, verdict: "pass", label: "PASS", refine: "" },
        { phase: "practice", users: 1600, rps: 320, errPct: 0, p95: 18, hostCpu: 45, procCpu: 160, memPct: 73, lagMs: 22, verdict: "pass", label: "PASS", refine: "流畅精测" }
      ],
      logs: ["[1/4] 准备底盘", "  在线 1600 人 | PASS"]
    },
    env
  });
  assert.equal(b1.status, 200);
  assert.equal(b1.payload.baseline.current.multiCore, true);
  assert.equal(b1.payload.baseline.current.maxPracticeUsers, 800);
  assert.equal(b1.payload.baseline.current.breakPracticeUsers, 1200);
  assert.equal(b1.payload.baseline.current.crashPracticeUsers, 2400);
  assert.equal(b1.payload.baseline.current.breakExamBurst, 260);
  assert.equal(b1.payload.baseline.current.crashExamBurst, 520);
  assert.equal(b1.payload.baseline.current.peakProcCpu, 98.2);
  assert.equal(b1.payload.baseline.current.peakHostCpu, 96.4);
  assert.equal(b1.payload.baseline.current.peakLagMs, 342.4);
  // 列表/轮询接口自动剥离大体积 steps/logs，仅留轻量计数
  assert.equal(b1.payload.baseline.current.steps, undefined);
  assert.equal(b1.payload.baseline.current.stepCount, 2);
  assert.equal(b1.payload.baseline.current.hasDetails, true);
  assert.equal(audits.at(-1)?.action, "system.capacity_baseline");

  // 按需读取单条历史记录完整逐档曲线与日志详情（未登录拦截 401，超管放行 200）
  const detailUnauth = await invokeExtraApi({ method: "GET", urlPath: `/api/admin/system/capacity-baseline/${b1.payload.baseline.current.id}`, env });
  assert.equal(detailUnauth.status, 401);
  const detailRes = await invokeExtraApi({
    method: "GET",
    urlPath: `/api/admin/system/capacity-baseline/${b1.payload.baseline.current.id}`,
    headers: { "x-api-key": adminKey },
    env
  });
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.payload.item.steps.length, 2);
  assert.equal(detailRes.payload.item.steps[1].refine, "流畅精测");
  assert.equal(detailRes.payload.item.logs.length, 2);

  const b2 = await invokeExtraApi({
    method: "PUT",
    urlPath: "/api/admin/system/capacity-baseline",
    headers: { "x-api-key": adminKey },
    body: { label: "新增博客与数据库后", maxPracticeUsers: 520, maxExamBurst: 110, maxLoginBurst: 80, bandwidthMbps: 5, bottleneck: "整机内存与单核 CPU" },
    env
  });
  assert.equal(b2.status, 200);
  assert.equal(b2.payload.baseline.history.length, 2);
  assert.equal(b2.payload.baseline.current.label, "新增博客与数据库后");

  // 4.5. 支持一键将历史基准重新切换为当前生效满刻度
  const actRes = await invokeExtraApi({
    method: "POST",
    urlPath: `/api/admin/system/capacity-baseline/${b1.payload.baseline.current.id}/activate`,
    headers: { "x-api-key": adminKey },
    env
  });
  assert.equal(actRes.status, 200);
  assert.equal(actRes.payload.baseline.current.label, "初始单服务");
  assert.equal(actRes.payload.baseline.history.length, 2);

  // 切回 b2 再测删除回退
  await invokeExtraApi({
    method: "POST",
    urlPath: `/api/admin/system/capacity-baseline/${b2.payload.baseline.current.id}/activate`,
    headers: { "x-api-key": adminKey },
    env
  });

  // 5. 删除当前最新一条历史后自动回退到上一条压测基准
  const delRes = await invokeExtraApi({
    method: "DELETE",
    urlPath: `/api/admin/system/capacity-baseline/${b2.payload.baseline.current.id}`,
    headers: { "x-api-key": adminKey },
    env
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.payload.baseline.history.length, 1);
  assert.equal(delRes.payload.baseline.current.label, "初始单服务");
  assert.equal(getCapacityBaseline(dir).current.maxPracticeUsers, 800);

  // 6. 删除不存在的记录返回错误
  assert.ok(deleteCapacityHistoryItem(dir, "cap_missing").error);
  const snap = getHostMetricsSnapshot(dir);
  assert.equal(snap.gauges.bandwidthLimitMbps, 5);
  assert.equal(typeof snap.gauges.userCapPct, "number");
});

test("压测统计引擎与仪表盘前端纯函数准确无误", () => {
  assert.equal(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 95), 100);
  assert.equal(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 50), 50);
  const s = summarizeStats([
    { ok: true, status: 200, ms: 12, bytes: 1000 },
    { ok: true, status: 304, ms: 5, bytes: 0 },
    { ok: false, status: 503, ms: 80, bytes: 100 },
    { ok: false, status: 429, ms: 3, bytes: 80 }
  ], 2);
  assert.equal(s.total, 4);
  assert.equal(s.ok, 2);
  assert.equal(s.hit304, 1);
  assert.equal(s.err5xx, 1);
  assert.equal(s.err429, 1);
  assert.equal(s.errPct, 50);
  assert.equal(s.rps, 2);

  assert.equal(toneForPct(20), "ok");
  assert.equal(toneForPct(60), "warn");
  assert.equal(toneForPct(85), "bad");
  const svg = renderMetricsSparklineHtml([{ hostCpuPct: 12, hostMemPct: 40 }, { hostCpuPct: 35, hostMemPct: 45 }]);
  assert.match(svg, /<svg[\s\S]*is-mem[\s\S]*is-cpu/);
  const httpSvg = renderMetricsSparklineHtml([{ rps: 20, httpP95Ms: 45 }, { rps: 120, httpP95Ms: 180 }], "http");
  assert.match(httpSvg, /<svg[\s\S]*is-mem[\s\S]*is-cpu/);
  const netSvg = renderMetricsSparklineHtml([{ egressMbps: 0.4, ingressMbps: 0.1 }, { egressMbps: 2.8, ingressMbps: 0.9 }], "net");
  assert.match(netSvg, /<svg[\s\S]*is-mem[\s\S]*is-cpu/);

  assert.equal(parseBenchProgressLine("[2/4] 环节 B0")?.progressPct, 22);
  assert.equal(parseBenchProgressLine("[4/4] 环节 B")?.phaseIdx, 4);
  assert.equal(parseBenchProgressLine("==================== 极限探顶压测总结 ====================")?.progressPct, 96);
  const stepLogin = parseBenchStepLine("  登录    100 人 | 耗时  2.31s | RPS   43.2 | 错误    0% | P95  2159.5ms | 轻微卡顿 [精测流畅] | 整机CPU 21.6% | 单核 98% | 内存 78.5% (133MB) | Lag 2239.8ms");
  assert.equal(stepLogin?.phase, "login");
  assert.equal(stepLogin?.users, 100);
  assert.equal(stepLogin?.p95, 2159.5);
  assert.equal(stepLogin?.procCpu, 98);
  assert.equal(stepLogin?.verdict, "warn");
  assert.equal(stepLogin?.refine, "流畅精测");
  const stepExam = parseBenchStepLine("  考生   5200 人 | 开考P95  3938.1ms | 草稿P95   638.3ms | 交卷P95  4949.7ms | 错误 12.5% | 绝对红线 [精测红线] | 整机CPU 25.2% | 单核 98.4% | 内存 76.4% (394MB) | Lag 6912.2ms");
  assert.equal(stepExam?.phase, "exam");
  assert.equal(stepExam?.p95, 4949.7);
  assert.equal(stepExam?.errPct, 12.5);
  assert.equal(stepExam?.verdict, "crash");
  assert.equal(stepExam?.refine, "红线精测");
  const stepRecheck = parseBenchStepLine("  登录    328 人 | 耗时  7.1s | RPS   46.2 | 错误 14.0% | P95  6900ms | 绝对红线 [复核红线] | 整机CPU 85.2% | 集群CPU 520% (最热核 95%) | 内存 76% (420MB) | Lag 35ms");
  assert.equal(stepRecheck?.refine, "红线复核");
  assert.equal(stepRecheck?.procCpu, 520);
  const parsedJson = parseBenchProgressLine('{"label":"测试","maxPracticeUsers":900,"breakPracticeUsers":1400,"maxExamBurst":220}');
  assert.equal(parsedJson?.baselineJson?.maxPracticeUsers, 900);
  assert.equal(parsedJson?.baselineJson?.breakPracticeUsers, 1400);
});
