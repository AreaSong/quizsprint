#!/usr/bin/env node
/**
 * QuizSprint 真·崩盘死线压测套件（三段刻度：流畅上限 → 拥堵拐点 → 绝对崩盘死线，可选多核满载烤机）。
 *
 * 特点：
 * - 不因“开始变慢/单核 95%”就提前停机，而是记录拥堵拐点后继续加压，直到压出真正超时/错误率 >= 10%、
 *   P95 >= 10 秒彻底卡死、事件循环假死 >= 3 秒或整机内存 >= 96% 的绝对崩盘死线；
 * - 支持 `--multi-core` 拉起多实例隔离集群 + 多线程并行发压，直接把整机全部 CPU 核心压到近 100% 满载；
 * - 全程运行于独立临时目录（零污染正式 data/），随时可安全 SIGTERM 停止并清理全部子进程与临时文件。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetch as undiciFetch } from "undici";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { shanghaiNowIso } from "../lib/core/shanghai-time.mjs";
import { buildUserCookie, createUserToken, initAuthSecret } from "../lib/services/auth.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { runDistributedStep, spawnIsolatedCluster } from "./load-test-cluster.mjs";
import { createHttpPool, fetchServerMetrics, timedRequest } from "./load-test-runner.mjs";

const parseArgs = (argv) => {
  const out = {
    url: "",
    adminKey: "",
    allowRemote: false,
    saveUrl: "",
    saveKey: "",
    label: "本机极限压测",
    bandwidth: 5,
    duration: 8,
    quick: false,
    multiCore: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--quick") { out.quick = true; out.duration = 5; }
    else if (a === "--multi-core") out.multiCore = true;
    else if (a === "--allow-remote") out.allowRemote = true;
    else if (a === "--url" && argv[i + 1]) out.url = String(argv[++i]).replace(/\/+$/, "");
    else if (a === "--admin-key" && argv[i + 1]) out.adminKey = String(argv[++i]);
    else if (a === "--save-url" && argv[i + 1]) out.saveUrl = String(argv[++i]).replace(/\/+$/, "");
    else if (a === "--save-key" && argv[i + 1]) out.saveKey = String(argv[++i]);
    else if (a === "--label" && argv[i + 1]) out.label = String(argv[++i]);
    else if (a === "--bandwidth" && argv[i + 1]) out.bandwidth = Math.max(1, Number(argv[++i]) || 5);
    else if (a === "--duration" && argv[i + 1]) out.duration = Math.max(4, Number(argv[++i]) || 8);
  }
  return out;
};

const PWD = "BenchPass123";
const SHARED_SALT = crypto.randomBytes(16).toString("hex");
const SHARED_HASH = crypto.scryptSync(PWD, SHARED_SALT, 64).toString("hex");

const appendLocalUsersToDirs = (dataDirs, existingUsers, targetCount) => {
  if (existingUsers.length >= targetCount) return;
  const startIdx = existingUsers.length;
  const nowIso = shanghaiNowIso();
  const batch = [];
  for (let i = startIdx; i < targetCount; i += 1) {
    const id = `u_bench_${String(i + 1).padStart(5, "0")}`;
    const username = `bench_${String(i + 1).padStart(5, "0")}`;
    const nickname = `压测学员${i + 1}`;
    batch.push({ id, username, nickname });
  }
  for (let dIdx = 0; dIdx < dataDirs.length; dIdx += 1) {
    const db = getDb(dataDirs[dIdx]);
    initAuthSecret(db);
    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO users (id, username, nickname, role, salt, password_hash, created_at)
      VALUES (?, ?, ?, 'student', ?, ?, ?)
    `);
    db.exec("BEGIN IMMEDIATE;");
    try {
      for (const u of batch) {
        insertUser.run(u.id, u.username, u.nickname, SHARED_SALT, SHARED_HASH, nowIso);
        if (dIdx === 0) {
          const token = createUserToken({ id: u.id, username: u.username, nickname: u.nickname, role: "student" });
          const cookie = buildUserCookie(token).split(";")[0];
          existingUsers.push({ ...u, password: PWD, cookie });
        }
      }
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
  }
  closeAllDbs();
};

const seedIsolatedLocalData = (dataDir, initialUsers = 1000) => {
  const db = getDb(dataDir);
  initAuthSecret(db);
  const store = createStore(dataDir);
  const userStore = createUserStore(dataDir);
  const adminKey = userStore.getApiKey();

  const bankIds = [];
  for (let b = 0; b < 5; b += 1) {
    const { bank } = store.createBank({ name: `压测题库 ${b + 1}`, folder: "压测科目" });
    bankIds.push(bank.id);
    const items = [];
    for (let q = 0; q < 200; q += 1) {
      items.push({
        no: String(q + 1),
        title: `压测第 ${b + 1}-${q + 1} 题：关于操作系统、计算机网络与数据结构核心机制的综合考查？`,
        type: q % 5 === 4 ? "2" : "0",
        options: q % 5 === 4 ? [] : ["正确机制描述与关键结论", "干扰项 B 说明", "干扰项 C 说明", "干扰项 D 说明"],
        answers: q % 5 === 4 ? ["链地址法"] : ["正确机制描述与关键结论"],
        analysis: "这是用于模拟真实载荷体积与渲染解析开销的标准参考解析正文。",
        chapter: `第 ${(q % 8) + 1} 章`
      });
    }
    store.importQuestions(bank.id, items);
  }
  const users = [];
  appendLocalUsersToDirs([dataDir], users, initialUsers);
  return { adminKey, bankIds, users };
};

const createExamsAcrossCluster = async (baseUrls, adminKey, bankId, idx, dispatcher) =>
  Promise.all(baseUrls.map(async (u) => {
    const r = await timedRequest(u, {
      method: "POST",
      path: "/api/exams",
      headers: { "x-api-key": adminKey },
      body: {
        title: `极限突发考场 #${idx}`,
        bankId,
        questionCount: 50,
        durationMinutes: 60,
        passScore: 60,
        status: "published"
      },
      dispatcher
    });
    if (!r.ok || !r.buf) throw new Error(`创建压测考试失败 (${r.status})`);
    return JSON.parse(r.buf.toString("utf8")).exam?.id;
  }));

const fmtMetricsTag = (m) => {
  if (!m?.current) return "指标采集超时（服务已假死）";
  const c = m.current;
  return `整机CPU ${c.hostCpuPct}% | 单核 ${c.procCpuPct}% | 内存 ${c.hostMemPct}% (${Math.round(c.procRssBytes / 1048576)}MB) | Lag ${c.eventLoopLagP95Ms}ms`;
};

/** 判定拥堵拐点（开始变慢或算力饱和，但不断续，继续冲向崩盘死线） */
const checkCongestion = ({ errPct, p95, p95Limit, met, multiCore }) => {
  const c = met?.current || {};
  const reasons = [];
  if (errPct > 1) reasons.push(`错误率 ${errPct}%`);
  if (p95 > p95Limit) reasons.push(`P95 ${p95}ms`);
  if ((c.eventLoopLagP95Ms || 0) > 300) reasons.push(`Lag ${c.eventLoopLagP95Ms}ms`);
  if (!multiCore && (c.procCpuPct || 0) >= 95) reasons.push(`单核打满 ${c.procCpuPct}%`);
  if ((c.hostCpuPct || 0) >= 92) reasons.push(`整机CPU打满 ${c.hostCpuPct}%`);
  if ((c.hostMemPct || 0) >= 94) reasons.push(`内存告警 ${c.hostMemPct}%`);
  return reasons;
};

/** 判定绝对崩盘死线（真正大面积超时报错 / P95 >= 10s 卡死 / 事件循环假死 >= 3s / 不可达 / 内存防死机线） */
const checkCrashDeadline = ({ errPct, p95, met }) => {
  if (!met?.current) return ["服务无响应/健康探测超时"];
  const c = met.current;
  const reasons = [];
  if (errPct >= 10) reasons.push(`超时/失败率 ${errPct}%`);
  if (p95 >= 10_000) reasons.push(`P95 卡死 ${p95}ms`);
  if ((c.eventLoopLagP95Ms || 0) >= 3000) reasons.push(`事件循环假死 ${c.eventLoopLagP95Ms}ms`);
  if ((c.hostMemPct || 0) >= 96) reasons.push(`整机内存逼近耗尽 ${c.hostMemPct}%`);
  return reasons;
};

/** 轻松区 ×2 快速拉升，进入拥堵区后 ×1.6 快速冲向绝对崩盘死线 */
const nextStepCount = (cur, congested) =>
  Math.max(cur + 40, Math.round(cur * (congested ? 1.6 : 2)));

const fetchClusterPeakMetrics = async (baseUrls, adminKey, dispatcher) => {
  const list = await Promise.all(baseUrls.map((u) => fetchServerMetrics(u, adminKey, dispatcher)));
  const valid = list.filter((m) => m?.current);
  if (!valid.length) return null;
  const first = valid[0];
  return {
    ...first,
    current: {
      ...first.current,
      hostCpuPct: Math.max(...valid.map((m) => m.current.hostCpuPct || 0)),
      procCpuPct: Math.max(...valid.map((m) => m.current.procCpuPct || 0)),
      hostMemPct: Math.max(...valid.map((m) => m.current.hostMemPct || 0)),
      procRssBytes: valid.reduce((sum, m) => sum + (m.current.procRssBytes || 0), 0),
      eventLoopLagP95Ms: Math.max(...valid.map((m) => m.current.eventLoopLagP95Ms || 0))
    }
  };
};

const samplePeakDuring = async (taskPromise, baseUrls, adminKey, dispatcher, intervalMs = 1800) => {
  let stopped = false;
  let timer = null;
  let peakMet = null;
  const mergeMet = (m) => {
    if (!m?.current) return;
    if (!peakMet) { peakMet = m; return; }
    peakMet = {
      ...m,
      current: {
        ...m.current,
        hostCpuPct: Math.max(peakMet.current.hostCpuPct || 0, m.current.hostCpuPct || 0),
        procCpuPct: Math.max(peakMet.current.procCpuPct || 0, m.current.procCpuPct || 0),
        hostMemPct: Math.max(peakMet.current.hostMemPct || 0, m.current.hostMemPct || 0),
        procRssBytes: Math.max(peakMet.current.procRssBytes || 0, m.current.procRssBytes || 0),
        eventLoopLagP95Ms: Math.max(peakMet.current.eventLoopLagP95Ms || 0, m.current.eventLoopLagP95Ms || 0)
      }
    };
  };
  const tick = async () => {
    if (stopped) return;
    mergeMet(await fetchClusterPeakMetrics(baseUrls, adminKey, dispatcher));
    if (!stopped) { timer = setTimeout(tick, intervalMs); timer.unref?.(); }
  };
  timer = setTimeout(tick, intervalMs);
  timer.unref?.();
  const result = await taskPromise;
  stopped = true;
  if (timer) clearTimeout(timer);
  const endMet = await fetchClusterPeakMetrics(baseUrls, adminKey, dispatcher);
  mergeMet(endMet);
  return { result, met: endMet ? peakMet : null };
};

const main = async () => {
  const opts = parseArgs(process.argv.slice(2));
  const isRemote = Boolean(opts.url);
  if (isRemote && !opts.allowRemote) {
    console.error("安全拦截：压测指定 --url 时必须同时传入 --allow-remote。");
    process.exit(2);
  }
  if (isRemote && !opts.adminKey) {
    console.error("错误：远程压测模式必须提供 --admin-key。");
    process.exit(2);
  }

  const cores = Math.max(1, os.cpus()?.length || 1);
  const serverCount = !isRemote && opts.multiCore ? Math.max(2, Math.min(Math.round(cores * 0.6), 8)) : 1;
  const clientWorkers = opts.multiCore
    ? Math.max(2, Math.min(Math.max(2, cores - serverCount), 5))
    : Math.min(2, cores);

  let tmpDir = "";
  let cluster = null;
  let baseUrls = isRemote ? [opts.url] : [];
  let adminKey = opts.adminKey;
  let bankIds = [];
  let users = [];
  const dispatcher = createHttpPool(2048);

  const cleanupAll = () => {
    try { cluster?.cleanup(); } catch {}
    if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} }
  };
  process.on("SIGTERM", () => { cleanupAll(); process.exit(143); });
  process.on("SIGINT", () => { cleanupAll(); process.exit(130); });

  try {
    if (!isRemote) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-bench-"));
      const modeDesc = opts.multiCore
        ? `多核满载烤机集群（${serverCount} 实例 × ${clientWorkers} 发压线程，冲刺整机 ${cores} 核 100%）`
        : `单服务真崩盘压测（直压超时/报错 ≥ 10% 或 P95 ≥ 10 秒死线）`;
      console.log(`\n[1/4] 正在临时隔离目录构建压测底盘 · ${modeDesc} ...`);
      const seeded = seedIsolatedLocalData(tmpDir, 1000);
      adminKey = seeded.adminKey;
      bankIds = seeded.bankIds;
      users = seeded.users;
      cluster = await spawnIsolatedCluster(tmpDir, serverCount);
      baseUrls = cluster.baseUrls;
      console.log(`      隔离实例已就绪：${baseUrls.length} 节点（${baseUrls[0]}${baseUrls.length > 1 ? ` 等` : ""}，零污染正式 data/）`);
    } else {
      console.log(`\n[1/4] 正在连接远程隔离压测实例：${opts.url} ...`);
      const bRes = await timedRequest(opts.url, { path: "/api/banks", headers: { "x-api-key": adminKey }, dispatcher });
      const bData = bRes.ok && bRes.buf ? JSON.parse(bRes.buf.toString("utf8")) : {};
      bankIds = (bData.banks || []).slice(0, 5).map((b) => b.id);
      if (!bankIds.length) throw new Error("目标实例尚无可用题库");
      const batchRes = await timedRequest(opts.url, {
        method: "POST",
        path: "/api/admin/users/batch-create",
        headers: { "x-api-key": adminKey },
        body: { prefix: `b_${Date.now().toString(36).slice(-4)}_`, start: 1, count: 300, password: PWD },
        dispatcher
      });
      if (!batchRes.ok) throw new Error(`远程创建压测学员失败 (${batchRes.status})`);
      const created = JSON.parse(batchRes.buf.toString("utf8")).created || [];
      for (let i = 0; i < created.length; i += 1) {
        const u = created[i];
        const lRes = await undiciFetch(`${opts.url}/api/user/login`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `10.20.1.${(i % 250) + 1}` },
          body: JSON.stringify({ username: u.username, password: u.password || PWD }),
          dispatcher
        });
        const cookie = (lRes.headers.get("set-cookie") || "").split(";")[0];
        if (cookie) users.push({ username: u.username, nickname: u.username, password: u.password || PWD, cookie });
      }
      if (!users.length) throw new Error("未能成功登录压测学员账号");
    }

    const crashReasons = [];
    let peakRps = 0;
    let peakMbps = 0;
    let peakProcCpu = 0;
    let peakHostCpu = 0;
    let peakLag = 0;
    const trackPeak = (met, rps = 0, mbps = 0) => {
      peakRps = Math.max(peakRps, rps);
      peakMbps = Math.max(peakMbps, mbps);
      if (met?.current) {
        peakProcCpu = Math.max(peakProcCpu, met.current.procCpuPct || 0);
        peakHostCpu = Math.max(peakHostCpu, met.current.hostCpuPct || 0);
        peakLag = Math.max(peakLag, met.current.eventLoopLagP95Ms || 0);
      }
    };

    // 环节 1：集中登录密码哈希（流畅 → 拥堵 → 崩盘死线）
    console.log("\n[2/4] 环节 B0 · 集中登录密码哈希（持续加压直到超时/失败 ≥ 10% 或 P95 ≥ 10s 真崩盘）");
    let safeLogin = 0, breakLogin = 0, crashLogin = 0;
    for (let n = opts.multiCore ? 80 : 20, round = 0; round < 14 && n <= 20000; round += 1) {
      const { result: r, met } = await samplePeakDuring(
        runDistributedStep({ mode: "login", baseUrls, users, count: n, workerCount: clientWorkers, dispatcher }),
        baseUrls, adminKey, dispatcher, 1200
      );
      trackPeak(met, r.rps, r.mbps);
      const crash = checkCrashDeadline({ errPct: r.errPct, p95: r.p95, met });
      const cong = checkCongestion({ errPct: r.errPct, p95: r.p95, p95Limit: 1500, met, multiCore: opts.multiCore });
      const tag = crash.length ? "崩盘死线" : (cong.length ? "拥堵承压" : "PASS");
      console.log(`  登录 ${String(n).padStart(6)} 人 | 耗时 ${String(r.elapsedSec).padStart(5)}s | RPS ${String(r.rps).padStart(6)} | 错误 ${String(r.errPct).padStart(4)}% | P95 ${String(r.p95).padStart(7)}ms | ${tag.padEnd(4)} | ${fmtMetricsTag(met)}`);
      if (!cong.length && !crash.length) safeLogin = n;
      else if (!breakLogin) breakLogin = n;
      if (crash.length) {
        crashLogin = n;
        crashReasons.push(`登录 ${n} 人崩盘（${crash.join(" / ")}）`);
        break;
      }
      n = nextStepCount(n, Boolean(breakLogin));
    }

    // 环节 2：日常稳态并发刷题（流畅 → 拥堵 → 崩盘死线）
    console.log(`\n[3/4] 环节 A · 日常稳态并发刷题（每档 ${opts.duration}s，持续加压直到真崩盘死线）`);
    let safePractice = 0, breakPractice = 0, crashPractice = 0, mbpsPer100Users = 0;
    for (let n = opts.multiCore ? 1600 : 400, round = 0; round < 14 && n <= 160000; round += 1) {
      const { result: r, met } = await samplePeakDuring(
        runDistributedStep({
          mode: "practice", baseUrls, users, count: n, durationSec: opts.duration, bankIds, workerCount: clientWorkers, dispatcher
        }),
        baseUrls, adminKey, dispatcher
      );
      trackPeak(met, r.rps, r.mbps);
      if (r.mbps > 0 && !breakPractice) mbpsPer100Users = (r.mbps / n) * 100;
      const crash = checkCrashDeadline({ errPct: r.errPct, p95: r.p95, met });
      const cong = checkCongestion({ errPct: r.errPct, p95: r.p95, p95Limit: 800, met, multiCore: opts.multiCore });
      const tag = crash.length ? "崩盘死线" : (cong.length ? "拥堵承压" : "PASS");
      console.log(`  在线 ${String(n).padStart(6)} 人 | RPS ${String(r.rps).padStart(7)} | 错误 ${String(r.errPct).padStart(4)}% | P50 ${String(r.p50).padStart(6)}ms | P95 ${String(r.p95).padStart(7)}ms | 出网 ${String(r.mbps).padStart(5)}Mbps | ${tag.padEnd(4)} | ${fmtMetricsTag(met)}`);
      if (!cong.length && !crash.length) safePractice = n;
      else if (!breakPractice) breakPractice = n;
      if (crash.length) {
        crashPractice = n;
        crashReasons.push(`刷题 ${n} 人崩盘（${crash.join(" / ")}）`);
        break;
      }
      n = nextStepCount(n, Boolean(breakPractice));
    }

    // 环节 3：集中开考 + 草稿 + 集中交卷写尖峰（流畅 → 拥堵 → 崩盘死线）
    console.log("\n[4/4] 环节 B · 集中开考 / 草稿 / 集中交卷写尖峰（持续加压直到真崩盘死线）");
    let safeExam = 0, breakExam = 0, crashExam = 0;
    for (let n = opts.multiCore ? 300 : 120, round = 0; round < 12 && n <= 40000; round += 1) {
      if (!isRemote && users.length < n) appendLocalUsersToDirs(cluster.dataDirs, users, n);
      if (isRemote && n > users.length) break;
      const examIds = await createExamsAcrossCluster(baseUrls, adminKey, bankIds[0], round + 1, dispatcher);
      const { result: r, met } = await samplePeakDuring(
        runDistributedStep({ mode: "exam", baseUrls, users, count: n, examIds, workerCount: clientWorkers, dispatcher }),
        baseUrls, adminKey, dispatcher, 1500
      );
      trackPeak(met, Math.max(r.start.rps, r.submit.rps), Math.max(r.start.mbps, r.submit.mbps));
      const maxErr = Math.max(r.start.errPct, r.draft.errPct, r.submit.errPct);
      const maxP95 = Math.max(r.start.p95, r.draft.p95, r.submit.p95);
      const crash = checkCrashDeadline({ errPct: maxErr, p95: maxP95, met });
      const cong = checkCongestion({ errPct: maxErr, p95: maxP95, p95Limit: 1200, met, multiCore: opts.multiCore });
      const tag = crash.length ? "崩盘死线" : (cong.length ? "拥堵承压" : "PASS");
      console.log(`  考生 ${String(n).padStart(6)} 人 | 开考P95 ${String(r.start.p95).padStart(7)}ms | 草稿P95 ${String(r.draft.p95).padStart(7)}ms | 交卷P95 ${String(r.submit.p95).padStart(7)}ms | 错误 ${String(maxErr).padStart(4)}% | ${tag.padEnd(4)} | ${fmtMetricsTag(met)}`);
      if (!cong.length && !crash.length) safeExam = n;
      else if (!breakExam) breakExam = n;
      if (crash.length) {
        crashExam = n;
        crashReasons.push(`开考交卷 ${n} 人崩盘（${crash.join(" / ")}）`);
        break;
      }
      n = nextStepCount(n, Boolean(breakExam));
    }

    const finalMet = await fetchClusterPeakMetrics(baseUrls, adminKey, dispatcher);
    const hostSummary = finalMet?.host
      ? `${finalMet.host.cores}C · ${(finalMet.host.totalMemBytes / (1024 ** 3)).toFixed(1)}G · ${finalMet.host.platform}${opts.multiCore ? ` (${serverCount}实例多核)` : ""}`
      : `${cores}C · ${(os.totalmem() / (1024 ** 3)).toFixed(1)}G`;
    const bwCap = mbpsPer100Users > 0 ? Math.floor((opts.bandwidth * 0.85 / mbpsPer100Users) * 100) : 0;
    const bottleneck = crashReasons.slice(0, 2).join("；") || `峰值整机CPU ${peakHostCpu}% / 单核 ${peakProcCpu}% / ${peakRps} RPS`;

    const baselinePayload = {
      label: opts.label,
      multiCore: opts.multiCore,
      maxPracticeUsers: safePractice || 400,
      breakPracticeUsers: breakPractice || safePractice || 400,
      crashPracticeUsers: crashPractice || breakPractice || safePractice || 400,
      maxExamBurst: safeExam || 120,
      breakExamBurst: breakExam || safeExam || 120,
      crashExamBurst: crashExam || breakExam || safeExam || 120,
      maxLoginBurst: safeLogin || 20,
      breakLoginBurst: breakLogin || safeLogin || 20,
      crashLoginBurst: crashLogin || breakLogin || safeLogin || 20,
      bandwidthMbps: opts.bandwidth,
      peakRps: Math.round(peakRps * 10) / 10,
      peakMbps: Math.round(peakMbps * 100) / 100,
      peakProcCpu: Math.round(peakProcCpu * 10) / 10,
      peakHostCpu: Math.round(peakHostCpu * 10) / 10,
      peakLagMs: Math.round(peakLag * 10) / 10,
      bottleneck,
      hostSummary,
      measuredAt: shanghaiNowIso()
    };

    console.log("\n==================== 极限探顶压测总结 ====================");
    console.log(`压测模式         : ${opts.multiCore ? `多核满载集群（${serverCount} 实例 × ${clientWorkers} 发压线程）` : "单服务真崩盘极限探顶"}`);
    console.log(`主机规格         : ${hostSummary}`);
    console.log(`日常刷题三段极限 : 流畅 ${safePractice} 人 → 拥堵 ${breakPractice || "-"} 人 → 崩盘 ${crashPractice || "-"} 人`);
    console.log(`集中开考三段极限 : 流畅 ${safeExam} 人 → 拥堵 ${breakExam || "-"} 人 → 崩盘 ${crashExam || "-"} 人`);
    console.log(`集中登录三段极限 : 流畅 ${safeLogin} 人 → 拥堵 ${breakLogin || "-"} 人 → 崩盘 ${crashLogin || "-"} 人`);
    console.log(`硬件极限峰值     : 吞吐 ${baselinePayload.peakRps} RPS | 整机CPU ${baselinePayload.peakHostCpu}% | 单核 ${baselinePayload.peakProcCpu}% | Lag ${baselinePayload.peakLagMs}ms | 出网 ${baselinePayload.peakMbps}Mbps`);
    if (bwCap > 0) console.log(`公网带宽折算参考 : 按 ${opts.bandwidth}Mbps 出口带宽折算，日常刷题约 ${bwCap} 人`);
    console.log(`崩盘死线归因     : ${bottleneck}`);
    console.log(JSON.stringify(baselinePayload));
    console.log("==========================================================\n");

    if (opts.saveUrl && opts.saveKey) {
      const saveRes = await timedRequest(opts.saveUrl, {
        method: "PUT",
        path: "/api/admin/system/capacity-baseline",
        headers: { "x-api-key": opts.saveKey },
        body: baselinePayload,
        dispatcher
      });
      console.log(saveRes.ok ? `已自动回写容量基准到 ${opts.saveUrl}` : `自动回写基准失败 (${saveRes.status})`);
    }
  } finally {
    await dispatcher.close().catch(() => {});
    cleanupAll();
  }
};

main().catch((err) => {
  console.error("压测执行失败:", err?.message || err);
  process.exit(1);
});
