#!/usr/bin/env node
/**
 * QuizSprint 三段精准极限压测套件（指数快探定界 + 双边界二分精测，可选多核满载集群）。
 *
 * 三段清晰区间：
 * - 绝对流畅（≤ S 人）：P95 达标、错误率 ≤ 1%、事件循环无卡顿、算力未打满；
 * - 轻微卡顿（S ~ H 人）：算力吃紧或响应变慢，但仍能顶住不崩盘；
 * - 绝对红线（≥ C 人）：触发超时/失败率 ≥ 10%、P95 ≥ 10 秒卡死或事件循环假死 ≥ 3 秒。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetch as undiciFetch } from "undici";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { shanghaiNowIso } from "../lib/core/shanghai-time.mjs";
import { buildUserCookie, createUserToken, initAuthSecret } from "../lib/services/auth.mjs";
import { readAvailableMemBytes } from "../lib/services/host-metrics-collectors.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { runDistributedStep, spawnIsolatedCluster } from "./load-test-cluster.mjs";
import { createHttpPool, fetchServerMetrics, timedRequest } from "./load-test-runner.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const parseArgs = (argv) => {
  const out = {
    url: "",
    adminKey: "",
    allowRemote: false,
    saveUrl: "",
    saveKey: "",
    label: "本机多核精准压测",
    bandwidth: 5,
    duration: 8,
    quick: false,
    precision: "deep", // quick (±8%) | deep (±4%) | ultra (±1.5% + 15s 稳态复核)
    suite: "full", // full (登录+刷题+开考+综合) | mixed (仅综合混合并发)
    reservePct: 5, // 强制至少保留 5% 宿主机 CPU/内存冗余，防止低配主机 Swap 颠簸卡死
    multiCore: true
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--quick") { out.quick = true; out.precision = "quick"; out.duration = 5; }
    else if (a === "--reserve-pct" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n)) out.reservePct = Math.max(5, Math.min(30, Math.round(n)));
    } else if (a === "--precision" && argv[i + 1]) {
      const p = String(argv[++i]).trim().toLowerCase();
      if (p === "quick" || p === "deep" || p === "ultra") {
        out.precision = p;
        out.quick = p === "quick";
        out.duration = p === "quick" ? 5 : (p === "ultra" ? 12 : 8);
      }
    } else if (a === "--suite" && argv[i + 1]) {
      const s = String(argv[++i]).trim().toLowerCase();
      if (s === "full" || s === "mixed") out.suite = s;
    } else if (a === "--multi-core") out.multiCore = true;
    else if (a === "--single-core") out.multiCore = false;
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
  const nowIso = shanghaiNowIso();
  const batch = [];
  for (let i = existingUsers.length; i < targetCount; i += 1) {
    const num = String(i + 1).padStart(5, "0");
    batch.push({ id: `u_bench_${num}`, username: `bench_${num}`, nickname: `压测学员${i + 1}` });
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
          existingUsers.push({ ...u, password: PWD, cookie: buildUserCookie(token).split(";")[0] });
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
      body: { title: `极限考场 #${idx}`, bankId, questionCount: 50, durationMinutes: 60, passScore: 60, status: "published" },
      dispatcher
    });
    if (!r.ok || !r.buf) throw new Error(`创建压测考试失败 (${r.status})`);
    return JSON.parse(r.buf.toString("utf8")).exam?.id;
  }));

const fmtMetricsTag = (m) => {
  if (!m?.current) return "指标采集超时（服务已假死）";
  const c = m.current;
  const w = m.host?.clusterWorkers || 1;
  const procTag = w > 1 ? `集群CPU ${c.procCpuPct}% (最热核 ${c.maxWorkerCpuPct ?? c.procCpuPct}%)` : `单核 ${c.procCpuPct}%`;
  return `整机CPU ${c.hostCpuPct}% | ${procTag} | 内存 ${c.hostMemPct}% (${Math.round(c.procRssBytes / 1048576)}MB) | Lag ${c.eventLoopLagP95Ms}ms`;
};

const readLocalHostMemPct = () => {
  const total = os.totalmem() || 1;
  const avail = readAvailableMemBytes();
  return Math.round(((total - avail) / total) * 1000) / 10;
};

const checkCongestion = ({ errPct, p95, p95Limit, met, multiCore, reservePct = 5 }) => {
  const c = met?.current || {};
  const maxSafePct = 100 - Math.max(5, reservePct);
  const warnPct = Math.max(70, maxSafePct - 5);
  const reasons = [];
  if (errPct > 1) reasons.push(`错误率 ${errPct}%`);
  if (p95 > p95Limit) reasons.push(`P95 ${p95}ms`);
  if ((c.eventLoopLagP95Ms || 0) > 280) reasons.push(`Lag ${c.eventLoopLagP95Ms}ms`);
  if (!multiCore && (c.procCpuPct || 0) >= warnPct) reasons.push(`单核饱和 ${c.procCpuPct}%`);
  if ((c.hostCpuPct || 0) >= warnPct) reasons.push(`整机CPU饱和 ${c.hostCpuPct}%`);
  if ((c.hostMemPct || 0) >= warnPct) reasons.push(`内存告警 ${c.hostMemPct}%`);
  return reasons;
};

const checkCrashDeadline = ({ errPct, p95, met, reservePct = 5 }) => {
  const maxSafePct = 100 - Math.max(5, reservePct);
  const localMemPct = readLocalHostMemPct();
  if (!met?.current) return ["服务无响应/健康探测超时"];
  const c = met.current;
  const effectiveMemPct = Math.max(c.hostMemPct || 0, localMemPct);
  const reasons = [];
  if (errPct >= 10) reasons.push(`超时/失败率 ${errPct}%`);
  if (p95 >= 10_000) reasons.push(`P95 卡死 ${p95}ms`);
  if ((c.eventLoopLagP95Ms || 0) >= 3000) reasons.push(`事件循环假死 ${c.eventLoopLagP95Ms}ms`);
  if (effectiveMemPct >= maxSafePct) reasons.push(`触发${reservePct}%宿主机内存冗余保护 (${effectiveMemPct}% >= ${maxSafePct}%)`);
  if ((c.hostCpuPct || 0) >= maxSafePct && (p95 >= 2500 || (c.eventLoopLagP95Ms || 0) >= 600)) {
    reasons.push(`触发${reservePct}%宿主机CPU冗余保护 (${c.hostCpuPct}% >= ${maxSafePct}%)`);
  }
  return reasons;
};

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

/** 通用三阶段精准探顶：1) 指数快探定界 -> 2) 二分精测绝对流畅上限 -> 3) 二分精测绝对红线 -> 4) 可选极致稳态保持复核 */
const runPrecisionPhase = async ({
  startN, maxN, minGap, relTol, maxSmoothRefine, maxCrashRefine, steadySec = 0, p95Limit, multiCore, runAt
}) => {
  let smoothLo = 0;
  let smoothHi = 0;
  let crashLo = 0;
  let crashHi = 0;
  let crashReason = "";
  const tested = new Set();

  const evalN = async (n, tagNote = "", overrideDurSec = 0) => {
    const cleanN = Math.max(1, Math.round(n));
    tested.add(cleanN);
    const out = await runAt(cleanN, tagNote, overrideDurSec);
    // 崩盘后等待 3s 让操作系统回收短连接队列与端口，普通拥堵短冷却 1.2s
    if (out.verdict === "crash") await sleep(3000);
    else if (out.verdict !== "pass") await sleep(1200);
    return out;
  };

  // 阶段 1：指数倍增快速锁定「流畅边界」与「绝对红线」粗区间（首次触红线自动复核一次防瞬时抖动误判）
  let n = startN;
  for (let round = 0; round < 14 && n <= maxN; round += 1) {
    let out = await evalN(n);
    if (out.verdict === "crash") {
      // 抗抖动复核：避免偶发后台抖动把尚可承受的档位提前锁死为红线
      const recheck = await evalN(n, "[复核红线]");
      out = recheck;
    }
    if (out.verdict === "pass") {
      smoothLo = n;
      crashLo = n;
    } else if (out.verdict === "warn") {
      if (!smoothHi) smoothHi = n;
      crashLo = Math.max(crashLo, n);
    } else {
      if (!smoothHi) smoothHi = n;
      crashHi = n;
      crashReason = out.crashReasons.join(" / ");
      break;
    }
    const mult = smoothHi ? 1.6 : 2;
    const next = Math.max(n + minGap, Math.round(n * mult));
    if (next > maxN) break;
    n = next;
  }

  // 阶段 2：二分精测「绝对流畅上限」（在 smoothLo 与 smoothHi 之间收敛到 ±relTol）
  if (smoothHi > smoothLo) {
    let lo = smoothLo;
    let hi = smoothHi;
    for (let r = 0; r < maxSmoothRefine; r += 1) {
      if (hi - lo <= minGap || (lo > 0 && (hi - lo) / lo <= relTol)) break;
      const mid = Math.round((lo + hi) / 2);
      if (mid <= lo || mid >= hi || tested.has(mid)) break;
      const out = await evalN(mid, "[精测流畅]");
      if (out.verdict === "pass") {
        lo = mid;
        smoothLo = Math.max(smoothLo, mid);
        crashLo = Math.max(crashLo, mid);
      } else {
        hi = mid;
        smoothHi = Math.min(smoothHi, mid);
        if (out.verdict === "crash") {
          // 严守单调不变量：仅当 mid > 已确认未崩盘的 crashLo 时才收紧 crashHi，避免残留端口抖动倒挂
          if (mid > crashLo && (!crashHi || mid < crashHi)) {
            crashHi = mid;
            crashReason = out.crashReasons.join(" / ");
          }
        } else {
          crashLo = Math.max(crashLo, mid);
        }
      }
    }
  }

  // 阶段 3：二分精测「绝对红线（崩盘边界）」（在 crashLo 与 crashHi 之间收敛到 ±relTol）
  if (crashHi > crashLo && crashLo > 0) {
    let lo = crashLo;
    let hi = crashHi;
    for (let r = 0; r < maxCrashRefine; r += 1) {
      if (hi - lo <= minGap || (hi - lo) / lo <= relTol) break;
      const mid = Math.round((lo + hi) / 2);
      if (mid <= lo || mid >= hi || tested.has(mid)) break;
      const out = await evalN(mid, "[精测红线]");
      if (out.verdict === "crash") {
        hi = mid;
        crashHi = mid;
        crashReason = out.crashReasons.join(" / ");
      } else {
        lo = mid;
        crashLo = Math.max(crashLo, mid);
        if (out.verdict === "pass") smoothLo = Math.max(smoothLo, mid);
      }
    }
  }

  // 阶段 4（极致精测）：对最终流畅上限做 steadySec 秒稳态持续复核，未达标则下调 5% 再核验
  if (steadySec > 0 && smoothLo > 0) {
    let candidate = smoothLo;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await sleep(1500);
      const out = await evalN(candidate, "[稳态复核]", steadySec);
      if (out.verdict === "pass") {
        smoothLo = candidate;
        break;
      }
      candidate = Math.max(1, Math.floor(candidate * 0.95));
      smoothLo = candidate;
    }
  }

  const smooth = smoothLo || startN;
  const warnMax = Math.max(smooth, crashLo || smoothHi || startN);
  const crash = Math.max(warnMax, crashHi || warnMax);
  return { smooth, warnMax, crash, crashReason };
};

const main = async () => {
  const opts = parseArgs(process.argv.slice(2));
  const isRemote = Boolean(opts.url);
  if (isRemote && !opts.allowRemote) { console.error("安全拦截：压测指定 --url 时必须同时传入 --allow-remote。"); process.exit(2); }
  if (isRemote && !opts.adminKey) { console.error("错误：远程压测模式必须提供 --admin-key。"); process.exit(2); }

  const cores = Math.max(1, os.cpus()?.length || 1);
  const reservePct = Math.max(5, Math.min(30, Number(opts.reservePct) || 5));
  const maxSafePct = 100 - reservePct;
  const totalMemMb = Math.floor((os.totalmem() || 0) / 1048576);
  const availMemMb = Math.floor(readAvailableMemBytes() / 1048576);
  const initMemPct = readLocalHostMemPct();
  if (!isRemote && initMemPct >= maxSafePct) {
    throw new Error(`宿主机当前内存占用已达 ${initMemPct}%（突破 ${reservePct}% 安全冗余线 ${maxSafePct}%），已拒绝启动压测以保护线上服务`);
  }
  // 按宿主机可用内存自适应限制隔离集群与发压线程数，避免低配云主机叠罗汉进入 Swap 颠簸
  const lowMemHost = !isRemote && (totalMemMb <= 4200 || availMemMb < 1600);
  const memAllowedWorkers = Math.max(1, Math.floor(Math.max(256, availMemMb - totalMemMb * (reservePct / 100) - 320) / 260));
  const effectiveMulti = opts.multiCore && (!lowMemHost || memAllowedWorkers >= 2);
  const serverWorkers = !isRemote && effectiveMulti ? Math.max(2, Math.min(cores, 8, memAllowedWorkers)) : 1;
  const clientWorkers = effectiveMulti
    ? Math.max(1, Math.min(Math.max(2, Math.ceil(cores / 2)), 6, Math.max(1, Math.floor(availMemMb / 450))))
    : 1;
  const isUltra = opts.precision === "ultra";
  const isQuick = opts.precision === "quick";
  const relTol = isQuick ? 0.08 : (isUltra ? 0.015 : 0.04);
  const maxSmoothRefine = isQuick ? 3 : (isUltra ? 8 : 4);
  const maxCrashRefine = isQuick ? 2 : (isUltra ? 6 : 4);
  const steadySec = isUltra ? 15 : 0;
  const tolPctText = isUltra ? "1.5" : String(Math.round(relTol * 100));
  const totalSteps = opts.suite === "mixed" ? 2 : 5;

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
      const modeDesc = effectiveMulti
        ? `真实多核集群精准探顶（单端口 ${serverWorkers} Worker × ${clientWorkers} 发压线程 · 精度 ±${tolPctText}%${isUltra ? " + 15s稳态复核" : ""} · 宿主机冗余 ${reservePct}%）`
        : `单核安全模式精准探顶（1 Worker · 精度 ±${tolPctText}%${isUltra ? " + 15s稳态复核" : ""} · 宿主机冗余 ${reservePct}%${opts.multiCore ? ` · 可用内存 ${availMemMb}MB 已自动降档防卡死` : ""}）`;
      console.log(`\n[1/${totalSteps}] 正在临时隔离目录构建压测底盘 · ${modeDesc} ...`);
      const seeded = seedIsolatedLocalData(tmpDir, lowMemHost ? 400 : 1000);
      adminKey = seeded.adminKey;
      bankIds = seeded.bankIds;
      users = seeded.users;
      cluster = await spawnIsolatedCluster(tmpDir, { multiCore: effectiveMulti, workers: serverWorkers });
      baseUrls = cluster.baseUrls;
      console.log(`      隔离实例已就绪：${baseUrls[0]}（${serverWorkers} 核 Worker，零污染正式 data/）`);
    } else {
      console.log(`\n[1/4] 正在连接远程隔离压测实例：${opts.url} ...`);
      const bRes = await timedRequest(opts.url, { path: "/api/banks", headers: { "x-api-key": adminKey }, dispatcher });
      bankIds = ((bRes.ok && bRes.buf ? JSON.parse(bRes.buf.toString("utf8")).banks : []) || []).slice(0, 5).map((b) => b.id);
      if (!bankIds.length) throw new Error("目标实例尚无可用题库");
      const batchRes = await timedRequest(opts.url, {
        method: "POST", path: "/api/admin/users/batch-create", headers: { "x-api-key": adminKey },
        body: { prefix: `b_${Date.now().toString(36).slice(-4)}_`, start: 1, count: 300, password: PWD }, dispatcher
      });
      if (!batchRes.ok) throw new Error(`远程创建压测学员失败 (${batchRes.status})`);
      const created = JSON.parse(batchRes.buf.toString("utf8")).created || [];
      for (let i = 0; i < created.length; i += 1) {
        const u = created[i];
        const lRes = await undiciFetch(`${opts.url}/api/user/login`, {
          method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `10.20.1.${(i % 250) + 1}` },
          body: JSON.stringify({ username: u.username, password: u.password || PWD }), dispatcher
        });
        const cookie = (lRes.headers.get("set-cookie") || "").split(";")[0];
        if (cookie) users.push({ username: u.username, nickname: u.username, password: u.password || PWD, cookie });
      }
      if (!users.length) throw new Error("未能成功登录压测学员账号");
    }

    let peakRps = 0, peakMbps = 0, peakProcCpu = 0, peakHostCpu = 0, peakLag = 0, mbpsPer100Users = 0;
    const trackPeak = (met, rps = 0, mbps = 0) => {
      peakRps = Math.max(peakRps, rps);
      peakMbps = Math.max(peakMbps, mbps);
      if (met?.current) {
        peakProcCpu = Math.max(peakProcCpu, met.current.procCpuPct || 0);
        peakHostCpu = Math.max(peakHostCpu, met.current.hostCpuPct || 0);
        peakLag = Math.max(peakLag, met.current.eventLoopLagP95Ms || 0);
      }
    };

    const classify = (errPct, p95, p95Limit, met) => {
      const crashReasons = checkCrashDeadline({ errPct, p95, met, reservePct });
      const congReasons = checkCongestion({ errPct, p95, p95Limit, met, multiCore: effectiveMulti, reservePct });
      const verdict = crashReasons.length ? "crash" : (congReasons.length ? "warn" : "pass");
      const label = verdict === "crash" ? "绝对红线" : (verdict === "warn" ? "轻微卡顿" : "PASS");
      return { verdict, label, crashReasons };
    };

    const emptyPhase = { smooth: 0, warnMax: 0, crash: 0, crashReason: "" };
    let loginRes = emptyPhase;
    let pracRes = emptyPhase;
    let examRes = emptyPhase;
    let examSeq = 0;

    if (opts.suite === "full") {
      console.log(`\n[2/${totalSteps}] 环节 B0 · 集中登录密码哈希（指数定界 + 双边界二分精测）`);
      loginRes = await runPrecisionPhase({
        startN: lowMemHost ? 16 : (effectiveMulti ? 80 : 20), maxN: lowMemHost ? 2000 : 20000, minGap: isUltra ? 2 : 10, relTol, maxSmoothRefine, maxCrashRefine,
        steadySec: 0, p95Limit: 1500, multiCore: effectiveMulti,
        runAt: async (n, note) => {
          const { result: r, met } = await samplePeakDuring(
            runDistributedStep({ mode: "login", baseUrls, users, count: n, workerCount: clientWorkers, dispatcher }),
            baseUrls, adminKey, dispatcher, 1200
          );
          trackPeak(met, r.rps, r.mbps);
          const cls = classify(r.errPct, r.p95, 1500, met);
          console.log(`  登录 ${String(n).padStart(6)} 人 | 耗时 ${String(r.elapsedSec).padStart(5)}s | RPS ${String(r.rps).padStart(6)} | 错误 ${String(r.errPct).padStart(4)}% | P95 ${String(r.p95).padStart(7)}ms | ${cls.label}${note ? ` ${note}` : ""} | ${fmtMetricsTag(met)}`);
          return cls;
        }
      });

      console.log(`\n[3/${totalSteps}] 环节 A · 日常稳态并发刷题（每档 ${opts.duration}s，指数定界 + 双边界二分精测）`);
      pracRes = await runPrecisionPhase({
        startN: lowMemHost ? 150 : (effectiveMulti ? 1600 : 400), maxN: lowMemHost ? 8000 : 160000, minGap: isUltra ? 20 : 100, relTol, maxSmoothRefine, maxCrashRefine,
        steadySec, p95Limit: 800, multiCore: effectiveMulti,
        runAt: async (n, note, durOverride) => {
          const runDur = durOverride || opts.duration;
          const { result: r, met } = await samplePeakDuring(
            runDistributedStep({ mode: "practice", baseUrls, users, count: n, durationSec: runDur, bankIds, workerCount: clientWorkers, dispatcher }),
            baseUrls, adminKey, dispatcher
          );
          trackPeak(met, r.rps, r.mbps);
          const cls = classify(r.errPct, r.p95, 800, met);
          if (r.mbps > 0 && cls.verdict === "pass") mbpsPer100Users = (r.mbps / n) * 100;
          console.log(`  在线 ${String(n).padStart(6)} 人 | RPS ${String(r.rps).padStart(7)} | 错误 ${String(r.errPct).padStart(4)}% | P50 ${String(r.p50).padStart(6)}ms | P95 ${String(r.p95).padStart(7)}ms | 出网 ${String(r.mbps).padStart(5)}Mbps | ${cls.label}${note ? ` ${note}` : ""} | ${fmtMetricsTag(met)}`);
          return cls;
        }
      });

      console.log(`\n[4/${totalSteps}] 环节 B · 集中开考 / 草稿 / 集中交卷（指数定界 + 双边界二分精测）`);
      examRes = await runPrecisionPhase({
        startN: lowMemHost ? 60 : (effectiveMulti ? 300 : 120), maxN: isRemote ? users.length : (lowMemHost ? 3000 : 40000), minGap: isUltra ? 10 : 50, relTol, maxSmoothRefine, maxCrashRefine,
        steadySec: 0, p95Limit: 1200, multiCore: effectiveMulti,
        runAt: async (n, note) => {
          if (!isRemote && users.length < n) appendLocalUsersToDirs(cluster.dataDirs, users, n);
          examSeq += 1;
          const examIds = await createExamsAcrossCluster(baseUrls, adminKey, bankIds[0], examSeq, dispatcher);
          const { result: r, met } = await samplePeakDuring(
            runDistributedStep({ mode: "exam", baseUrls, users, count: n, examIds, workerCount: clientWorkers, dispatcher }),
            baseUrls, adminKey, dispatcher, 1500
          );
          trackPeak(met, Math.max(r.start.rps, r.submit.rps), Math.max(r.start.mbps, r.submit.mbps));
          const maxErr = Math.max(r.start.errPct, r.draft.errPct, r.submit.errPct);
          const maxP95 = Math.max(r.start.p95, r.draft.p95, r.submit.p95);
          const cls = classify(maxErr, maxP95, 1200, met);
          console.log(`  考生 ${String(n).padStart(6)} 人 | 开考P95 ${String(r.start.p95).padStart(7)}ms | 草稿P95 ${String(r.draft.p95).padStart(7)}ms | 交卷P95 ${String(r.submit.p95).padStart(7)}ms | 错误 ${String(maxErr).padStart(4)}% | ${cls.label}${note ? ` ${note}` : ""} | ${fmtMetricsTag(met)}`);
          return cls;
        }
      });
    }

    const mixedStepIdx = opts.suite === "mixed" ? 2 : 5;
    console.log(`\n[${mixedStepIdx}/${totalSteps}] 环节 C · 综合混合并发（60% 刷题 + 25% 考场 + 10% 登录 + 5% 搜题，每档 ${opts.duration}s）`);
    const mixedRes = await runPrecisionPhase({
      startN: lowMemHost ? 80 : (effectiveMulti ? 400 : 120), maxN: isRemote ? users.length : (lowMemHost ? 4000 : 60000), minGap: isUltra ? 10 : 40, relTol, maxSmoothRefine, maxCrashRefine,
      steadySec, p95Limit: 1000, multiCore: effectiveMulti,
      runAt: async (n, note, durOverride) => {
        if (!isRemote && users.length < Math.min(n, 4000)) appendLocalUsersToDirs(cluster.dataDirs, users, Math.min(n, 4000));
        examSeq += 1;
        const examIds = await createExamsAcrossCluster(baseUrls, adminKey, bankIds[0], examSeq, dispatcher);
        const runDur = durOverride || opts.duration;
        const { result: r, met } = await samplePeakDuring(
          runDistributedStep({ mode: "mixed", baseUrls, users, count: n, durationSec: runDur, bankIds, examIds, workerCount: clientWorkers, dispatcher }),
          baseUrls, adminKey, dispatcher
        );
        trackPeak(met, r.rps, r.mbps);
        const cls = classify(r.errPct, r.p95, 1000, met);
        if (opts.suite === "mixed" && r.mbps > 0 && cls.verdict === "pass") mbpsPer100Users = (r.mbps / n) * 100;
        console.log(`  综合 ${String(n).padStart(6)} 人 | RPS ${String(r.rps).padStart(7)} | 错误 ${String(r.errPct).padStart(4)}% | P50 ${String(r.p50).padStart(6)}ms | P95 ${String(r.p95).padStart(7)}ms | 出网 ${String(r.mbps).padStart(5)}Mbps | ${cls.label}${note ? ` ${note}` : ""} | ${fmtMetricsTag(met)}`);
        return cls;
      }
    });

    const finalMet = await fetchClusterPeakMetrics(baseUrls, adminKey, dispatcher);
    const hostSummary = finalMet?.host
      ? `${finalMet.host.cores}C · ${(finalMet.host.totalMemBytes / (1024 ** 3)).toFixed(1)}G · ${finalMet.host.platform}${opts.multiCore ? ` (${serverWorkers}核集群)` : " (单核)"}`
      : `${cores}C · ${(os.totalmem() / (1024 ** 3)).toFixed(1)}G`;
    const bwCap = mbpsPer100Users > 0 ? Math.floor((opts.bandwidth * 0.85 / mbpsPer100Users) * 100) : 0;
    const reasons = [
      mixedRes.crashReason ? `综合 ${mixedRes.crash} 人触红线（${mixedRes.crashReason}）` : "",
      pracRes.crashReason ? `刷题 ${pracRes.crash} 人触红线（${pracRes.crashReason}）` : "",
      examRes.crashReason ? `开考 ${examRes.crash} 人触红线（${examRes.crashReason}）` : "",
      loginRes.crashReason ? `登录 ${loginRes.crash} 人触红线（${loginRes.crashReason}）` : ""
    ].filter(Boolean);
    const bottleneck = reasons.slice(0, 2).join("；") || `峰值整机CPU ${peakHostCpu}% / 服务CPU ${peakProcCpu}% / ${peakRps} RPS`;

    const baselinePayload = {
      label: opts.label,
      multiCore: effectiveMulti,
      precision: opts.precision,
      suite: opts.suite,
      reservePct,
      maxPracticeUsers: pracRes.smooth || mixedRes.smooth,
      breakPracticeUsers: pracRes.warnMax || mixedRes.warnMax,
      crashPracticeUsers: pracRes.crash || mixedRes.crash,
      maxExamBurst: examRes.smooth,
      breakExamBurst: examRes.warnMax,
      crashExamBurst: examRes.crash,
      maxLoginBurst: loginRes.smooth,
      breakLoginBurst: loginRes.warnMax,
      crashLoginBurst: loginRes.crash,
      maxMixedUsers: mixedRes.smooth,
      breakMixedUsers: mixedRes.warnMax,
      crashMixedUsers: mixedRes.crash,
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
    console.log(`压测模式         : ${opts.multiCore ? `真实多核集群（${serverWorkers} Worker × ${clientWorkers} 线程）` : "单核进程基准"}（收敛误差 ±${tolPctText}%${isUltra ? " · 15s稳态复核" : ""} · ${opts.suite === "mixed" ? "仅综合混合" : "全套含综合"}）`);
    console.log(`主机规格         : ${hostSummary}`);
    if (opts.suite === "full") {
      console.log(`日常刷题三段区间 : 绝对流畅 ≤${pracRes.smooth} 人 | 轻微卡顿 ${pracRes.smooth}~${pracRes.warnMax} 人 | 绝对红线 ≥${pracRes.crash} 人`);
      console.log(`集中开考三段区间 : 绝对流畅 ≤${examRes.smooth} 人 | 轻微卡顿 ${examRes.smooth}~${examRes.warnMax} 人 | 绝对红线 ≥${examRes.crash} 人`);
      console.log(`集中登录三段区间 : 绝对流畅 ≤${loginRes.smooth} 人 | 轻微卡顿 ${loginRes.smooth}~${loginRes.warnMax} 人 | 绝对红线 ≥${loginRes.crash} 人`);
    }
    console.log(`综合混合三段区间 : 绝对流畅 ≤${mixedRes.smooth} 人 | 轻微卡顿 ${mixedRes.smooth}~${mixedRes.warnMax} 人 | 绝对红线 ≥${mixedRes.crash} 人`);
    console.log(`硬件极限峰值     : 吞吐 ${baselinePayload.peakRps} RPS | 整机CPU ${baselinePayload.peakHostCpu}% | 单核 ${baselinePayload.peakProcCpu}% | Lag ${baselinePayload.peakLagMs}ms | 出网 ${baselinePayload.peakMbps}Mbps`);
    if (bwCap > 0) console.log(`公网带宽折算参考 : 按 ${opts.bandwidth}Mbps 出口带宽折算，日常刷题约 ${bwCap} 人`);
    console.log(`绝对红线归因     : ${bottleneck}`);
    console.log(JSON.stringify(baselinePayload));
    console.log("==========================================================\n");

    if (opts.saveUrl && opts.saveKey) {
      const saveRes = await timedRequest(opts.saveUrl, {
        method: "PUT", path: "/api/admin/system/capacity-baseline", headers: { "x-api-key": opts.saveKey }, body: baselinePayload, dispatcher
      });
      console.log(saveRes.ok ? `已自动回写容量基准到 ${opts.saveUrl}` : `自动回写基准失败 (${saveRes.status})`);
    }
  } finally {
    await dispatcher.close().catch(() => {});
    cleanupAll();
  }
};

main().catch((err) => { console.error("压测执行失败:", err?.message || err); process.exit(1); });
