#!/usr/bin/env node
/**
 * QuizSprint 极限探顶压测套件（零外部依赖，支持本地隔离自测与线上隔离端口压测）。
 *
 * 用法示例：
 *   npm run bench                                                # 本机隔离临时目录自动探顶压测
 *   npm run bench -- --quick                                     # 快速摸底模式（缩短单档时长）
 *   npm run bench -- --label "部署新服务后" --bandwidth 5        # 带备注与出口带宽折算
 *   npm run bench -- --url http://127.0.0.1:8788 --admin-key KEY --allow-remote  # 压指定隔离实例
 *   npm run bench -- --save-url http://127.0.0.1:8787 --save-key KEY             # 压完自动写入仪表盘基准
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fetch as undiciFetch } from "undici";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { shanghaiNowIso } from "../lib/core/shanghai-time.mjs";
import { buildUserCookie, createUserToken, initAuthSecret } from "../lib/services/auth.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import {
  createHttpPool,
  fetchServerMetrics,
  runExamBurstStep,
  runLoginBurstStep,
  runPracticeStep,
  timedRequest
} from "./load-test-runner.mjs";

const parseArgs = (argv) => {
  const out = {
    url: "",
    adminKey: "",
    allowRemote: false,
    saveUrl: "",
    saveKey: "",
    label: "本机极限压测",
    bandwidth: 5,
    duration: 10,
    quick: false,
    maxPractice: 2400,
    maxExam: 600,
    maxLogin: 320
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--quick") { out.quick = true; out.duration = 6; }
    else if (a === "--allow-remote") out.allowRemote = true;
    else if (a === "--url" && argv[i + 1]) out.url = String(argv[++i]).replace(/\/+$/, "");
    else if (a === "--admin-key" && argv[i + 1]) out.adminKey = String(argv[++i]);
    else if (a === "--save-url" && argv[i + 1]) out.saveUrl = String(argv[++i]).replace(/\/+$/, "");
    else if (a === "--save-key" && argv[i + 1]) out.saveKey = String(argv[++i]);
    else if (a === "--label" && argv[i + 1]) out.label = String(argv[++i]);
    else if (a === "--bandwidth" && argv[i + 1]) out.bandwidth = Math.max(1, Number(argv[++i]) || 5);
    else if (a === "--duration" && argv[i + 1]) out.duration = Math.max(4, Number(argv[++i]) || 10);
    else if (a === "--max-practice" && argv[i + 1]) out.maxPractice = Math.max(50, Number(argv[++i]) || 2400);
    else if (a === "--max-exam" && argv[i + 1]) out.maxExam = Math.max(20, Number(argv[++i]) || 600);
    else if (a === "--max-login" && argv[i + 1]) out.maxLogin = Math.max(20, Number(argv[++i]) || 320);
  }
  return out;
};

const getFreePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => {
    const port = srv.address().port;
    srv.close(() => resolve(port));
  });
  srv.on("error", reject);
});

/** 预埋贴近真实教学规模的隔离底盘（5 题库 1000 题 + 正式考试 + 共享 scrypt 哈希的 N 名学员） */
const seedIsolatedLocalData = (dataDir, userCount) => {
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

  const pwd = "BenchPass123";
  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = crypto.scryptSync(pwd, salt, 64).toString("hex");
  const nowIso = shanghaiNowIso();
  const insertUser = db.prepare(`
    INSERT INTO users (id, username, nickname, role, salt, password_hash, created_at)
    VALUES (?, ?, ?, 'student', ?, ?, ?)
  `);
  const users = [];
  db.exec("BEGIN IMMEDIATE;");
  try {
    for (let i = 0; i < userCount; i += 1) {
      const id = `u_bench_${String(i + 1).padStart(4, "0")}`;
      const username = `bench_${String(i + 1).padStart(4, "0")}`;
      const nickname = `压测学员${i + 1}`;
      insertUser.run(id, username, nickname, salt, passwordHash, nowIso);
      const token = createUserToken({ id, username, nickname, role: "student" });
      const rawCookie = buildUserCookie(token).split(";")[0];
      users.push({ id, username, nickname, password: pwd, cookie: rawCookie });
    }
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }

  closeAllDbs();
  return { adminKey, bankIds, users };
};

const spawnIsolatedServer = async (dataDir, port) => {
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      TRUST_PROXY: "1",
      AUTO_UPDATE_CHECK_MINUTES: "0",
      TZ: "Asia/Shanghai"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health?probe=1`);
      if (r.ok) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!ready) {
    child.kill("SIGKILL");
    throw new Error("隔离压测服务启动超时");
  }
  return child;
};

const createRemoteExam = async (baseUrl, adminKey, bankId, idx, dispatcher) => {
  const r = await timedRequest(baseUrl, {
    method: "POST",
    path: "/api/exams",
    headers: { "x-api-key": adminKey },
    body: {
      title: `压测突发考场 #${idx}`,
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
};

const fmtMetricsTag = (m) => {
  if (!m?.current) return "";
  const c = m.current;
  return `整机CPU ${c.hostCpuPct}% | Node单核 ${c.procCpuPct}% | 内存 ${c.hostMemPct}% (${Math.round(c.procRssBytes / 1048576)}MB) | Lag ${c.eventLoopLagP95Ms}ms`;
};

const main = async () => {
  const opts = parseArgs(process.argv.slice(2));
  const isRemote = Boolean(opts.url);
  if (isRemote && !opts.allowRemote) {
    console.error("安全拦截：压测指定 --url 时必须同时传入 --allow-remote（且务必指向隔离测试端口/副本，严禁直压生产库）。");
    process.exit(2);
  }
  if (isRemote && !opts.adminKey) {
    console.error("错误：远程压测模式必须提供 --admin-key。");
    process.exit(2);
  }

  const maxUsersNeeded = Math.max(opts.maxPractice, opts.maxExam, opts.maxLogin);
  let tmpDir = "";
  let child = null;
  let baseUrl = opts.url;
  let adminKey = opts.adminKey;
  let bankIds = [];
  let users = [];
  const dispatcher = createHttpPool(512);

  try {
    if (!isRemote) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-bench-"));
      console.log(`\n[1/4] 正在临时隔离目录构建压测底盘（5 题库 1000 题 + ${maxUsersNeeded} 名学员）...`);
      const seeded = seedIsolatedLocalData(tmpDir, maxUsersNeeded);
      adminKey = seeded.adminKey;
      bankIds = seeded.bankIds;
      users = seeded.users;
      const port = await getFreePort();
      baseUrl = `http://127.0.0.1:${port}`;
      child = await spawnIsolatedServer(tmpDir, port);
      console.log(`      隔离压测实例已就绪：${baseUrl}（零污染正式 data/ 目录）`);
    } else {
      console.log(`\n[1/4] 正在连接远程隔离压测实例：${baseUrl} ...`);
      const bRes = await timedRequest(baseUrl, { path: "/api/banks", headers: { "x-api-key": adminKey }, dispatcher });
      const bData = bRes.ok && bRes.buf ? JSON.parse(bRes.buf.toString("utf8")) : {};
      bankIds = (bData.banks || []).slice(0, 5).map((b) => b.id);
      if (!bankIds.length) throw new Error("目标实例尚无可用题库，请先在隔离实例导入题库后再压测");
      const batchRes = await timedRequest(baseUrl, {
        method: "POST",
        path: "/api/admin/users/batch-create",
        headers: { "x-api-key": adminKey },
        body: { prefix: `b_${Date.now().toString(36).slice(-4)}_`, start: 1, count: Math.min(300, maxUsersNeeded), password: "BenchPass123" },
        dispatcher
      });
      if (!batchRes.ok) throw new Error(`远程创建压测学员失败 (${batchRes.status})`);
      const created = JSON.parse(batchRes.buf.toString("utf8")).created || [];
      for (let i = 0; i < created.length; i += 1) {
        const u = created[i];
        const lRes = await undiciFetch(`${baseUrl}/api/user/login`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `10.20.1.${(i % 250) + 1}` },
          body: JSON.stringify({ username: u.username, password: u.password || "BenchPass123" }),
          dispatcher
        });
        const rawCookie = (lRes.headers.get("set-cookie") || "").split(";")[0];
        if (rawCookie) users.push({ username: u.username, nickname: u.username, password: u.password || "BenchPass123", cookie: rawCookie });
      }
      if (!users.length) throw new Error("未能成功登录压测学员账号");
    }

    const bottleneckReasons = [];

    // 环节 1：集中登录峰值探顶
    console.log("\n[2/4] 环节 B0 · 集中登录密码哈希尖峰探顶（单核 scrypt CPU 极限）");
    const loginSteps = [20, 40, 80, 140, 220, 320].filter((n) => n <= Math.min(opts.maxLogin, users.length));
    let safeLogin = 0;
    for (const n of loginSteps) {
      const r = await runLoginBurstStep({ baseUrl, users, count: n, dispatcher });
      const met = await fetchServerMetrics(baseUrl, adminKey, dispatcher);
      const pass = r.errPct <= 1 && r.p95 <= 1500;
      console.log(`  登录 ${String(n).padStart(4)} 人 | 耗时 ${String(r.elapsedSec).padStart(5)}s | RPS ${String(r.rps).padStart(6)} | 错误 ${r.errPct}% | P95 ${String(r.p95).padStart(6)}ms | ${pass ? "PASS" : "LIMIT"} | ${fmtMetricsTag(met)}`);
      if (pass) safeLogin = n;
      else { bottleneckReasons.push(`集中登录 ${n} 人触达 P95=${r.p95}ms/错误=${r.errPct}%`); break; }
    }

    // 环节 2：日常稳态并发刷题极限探顶
    console.log(`\n[3/4] 环节 A · 日常稳态并发刷题极限探顶（每档 ${opts.duration}s，心跳+进度+学时+ETag 304 拉题）`);
    const pracSteps = [100, 250, 500, 800, 1200, 1600, 2200, 3000].filter((n) => n <= Math.min(opts.maxPractice, users.length));
    let safePractice = 0;
    let peakRps = 0;
    let peakMbps = 0;
    let mbpsPer100Users = 0;
    for (const n of pracSteps) {
      const r = await runPracticeStep({ baseUrl, users, count: n, durationSec: opts.duration, bankIds, dispatcher });
      const met = await fetchServerMetrics(baseUrl, adminKey, dispatcher);
      peakRps = Math.max(peakRps, r.rps);
      peakMbps = Math.max(peakMbps, r.mbps);
      if (n >= 100 && r.mbps > 0) mbpsPer100Users = (r.mbps / n) * 100;
      const lag = met?.current?.eventLoopLagP95Ms || 0;
      const pass = r.errPct <= 1 && r.p95 <= 500 && lag <= 250;
      console.log(`  在线 ${String(n).padStart(4)} 人 | RPS ${String(r.rps).padStart(6)} | 错误 ${r.errPct}% | P50 ${String(r.p50).padStart(5)}ms | P95 ${String(r.p95).padStart(6)}ms | 304:${r.hit304} | 出网 ${r.mbps}Mbps | ${pass ? "PASS" : "LIMIT"} | ${fmtMetricsTag(met)}`);
      if (pass) safePractice = n;
      else { bottleneckReasons.push(`日常刷题 ${n} 人触达拐点 (P95=${r.p95}ms, Lag=${lag}ms, Err=${r.errPct}%)`); break; }
    }

    // 环节 3：集中开考 + 草稿 + 集中交卷写尖峰探顶
    console.log("\n[4/4] 环节 B · 集中开考 / 草稿 / 集中交卷写尖峰探顶（并发抽题+判分+写锁）");
    const examSteps = [30, 70, 120, 200, 300, 450, 600].filter((n) => n <= Math.min(opts.maxExam, users.length));
    let safeExam = 0;
    for (let idx = 0; idx < examSteps.length; idx += 1) {
      const n = examSteps[idx];
      const examId = await createRemoteExam(baseUrl, adminKey, bankIds[0], idx + 1, dispatcher);
      const r = await runExamBurstStep({ baseUrl, users, count: n, examId, dispatcher });
      const met = await fetchServerMetrics(baseUrl, adminKey, dispatcher);
      peakMbps = Math.max(peakMbps, r.start.mbps, r.submit.mbps);
      const maxErr = Math.max(r.start.errPct, r.draft.errPct, r.submit.errPct);
      const maxP95 = Math.max(r.start.p95, r.draft.p95, r.submit.p95);
      const pass = maxErr <= 1 && maxP95 <= 1200;
      console.log(`  考生 ${String(n).padStart(4)} 人 | 开考P95 ${String(r.start.p95).padStart(6)}ms | 草稿P95 ${String(r.draft.p95).padStart(6)}ms | 交卷P95 ${String(r.submit.p95).padStart(6)}ms | 错误 ${maxErr}% | 出网 ${r.start.mbps}Mbps | ${pass ? "PASS" : "LIMIT"} | ${fmtMetricsTag(met)}`);
      if (pass) safeExam = n;
      else { bottleneckReasons.push(`集中开考/交卷 ${n} 人触达拐点 (P95=${maxP95}ms, Err=${maxErr}%)`); break; }
    }

    const finalMet = await fetchServerMetrics(baseUrl, adminKey, dispatcher);
    const hostSummary = finalMet?.host
      ? `${finalMet.host.cores}C · ${(finalMet.host.totalMemBytes / (1024 ** 3)).toFixed(1)}G · ${finalMet.host.platform}`
      : `${os.cpus().length}C · ${(os.totalmem() / (1024 ** 3)).toFixed(1)}G`;
    const bwEstimateUsers = mbpsPer100Users > 0 ? Math.floor((opts.bandwidth * 0.85 / mbpsPer100Users) * 100) : safePractice;
    const effectivePractice = Math.max(10, Math.min(safePractice || bwEstimateUsers, bwEstimateUsers || safePractice));
    const bottleneck = bwEstimateUsers < safePractice
      ? `出口带宽 ${opts.bandwidth}Mbps 优先受限（算力上限约 ${safePractice} 人）`
      : (bottleneckReasons[0] || `测至上限档位全绿（当前实测稳态 ${safePractice} 人）`);

    const baselinePayload = {
      label: opts.label,
      maxPracticeUsers: effectivePractice,
      maxExamBurst: safeExam || examSteps[0] || 30,
      maxLoginBurst: safeLogin || loginSteps[0] || 20,
      bandwidthMbps: opts.bandwidth,
      peakRps: Math.round(peakRps * 10) / 10,
      peakMbps: Math.round(peakMbps * 100) / 100,
      bottleneck,
      hostSummary,
      measuredAt: shanghaiNowIso()
    };

    console.log("\n==================== 极限压测容量体检总结 ====================");
    console.log(`主机规格       : ${hostSummary}`);
    console.log(`算力日常刷题上限: 约 ${safePractice} 人同时在线（零错误 & P95 <= 500ms）`);
    console.log(`集中开考/交卷上限: 单波突发约 ${safeExam} 人（3 秒突发开考/交卷）`);
    console.log(`集中登录密码峰值: 单波突发约 ${safeLogin} 人`);
    if (mbpsPer100Users > 0) {
      const cap3 = Math.floor((3 * 0.85 / mbpsPer100Users) * 100);
      const cap5 = Math.floor((5 * 0.85 / mbpsPer100Users) * 100);
      const cap10 = Math.floor((10 * 0.85 / mbpsPer100Users) * 100);
      console.log(`出口带宽折算上限: 3Mbps≈${cap3}人 | 5Mbps≈${cap5}人 | 10Mbps≈${cap10}人（按 ${opts.bandwidth}Mbps 综合推荐 ${effectivePractice} 人）`);
    }
    console.log(`首个瓶颈判定   : ${bottleneck}`);
    console.log("\n以下 JSON 可直接粘贴到后台「系统与维护 → 主机仪表盘 → 导入/校准压测基准」：");
    console.log(JSON.stringify(baselinePayload));
    console.log("==============================================================\n");

    if (opts.saveUrl && opts.saveKey) {
      const saveRes = await timedRequest(opts.saveUrl, {
        method: "PUT",
        path: "/api/admin/system/capacity-baseline",
        headers: { "x-api-key": opts.saveKey },
        body: baselinePayload,
        dispatcher
      });
      console.log(saveRes.ok ? `已自动回写容量基准到 ${opts.saveUrl} 仪表盘！` : `自动回写基准失败 (${saveRes.status})`);
    }
  } finally {
    await dispatcher.close().catch(() => {});
    if (child) child.kill("SIGTERM");
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};

main().catch((err) => {
  console.error("压测执行失败:", err?.message || err);
  process.exit(1);
});
