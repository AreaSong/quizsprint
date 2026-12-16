/**
 * QuizSprint 压测核心引擎：高并发 HTTP 池、分位数统计与三大真实业务探顶场景。
 */
import { Agent, fetch as undiciFetch } from "undici";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 10) / 10;
};

export const createHttpPool = (connections = 2048) =>
  new Agent({
    connections,
    keepAliveTimeout: 30_000,
    connectTimeout: 5_000,
    headersTimeout: 10_000,
    bodyTimeout: 12_000
  });

const pickBaseUrl = (baseUrl, idx) => (Array.isArray(baseUrl) ? baseUrl[idx % baseUrl.length] : baseUrl);
const pickExamId = (examId, idx) => (Array.isArray(examId) ? examId[idx % examId.length] : examId);
const compactSample = (s) => ({ ok: s.ok, status: s.status, ms: s.ms, bytes: s.bytes });

export const fakeIpFor = (idx) => `10.20.${Math.floor(idx / 250) % 250}.${(idx % 250) + 1}`;

/** 发送单次 HTTP 请求并精确采集延迟、状态码与响应字节数 */
export const timedRequest = async (baseUrl, { method = "GET", path: urlPath, headers = {}, body = null, dispatcher }) => {
  const t0 = performance.now();
  try {
    const reqHeaders = { "accept-encoding": "br, gzip", ...headers };
    let payload = undefined;
    if (body !== null && body !== undefined) {
      payload = typeof body === "string" ? body : JSON.stringify(body);
      if (!reqHeaders["content-type"]) reqHeaders["content-type"] = "application/json";
    }
    const res = await undiciFetch(`${baseUrl}${urlPath}`, { method, headers: reqHeaders, body: payload, dispatcher });
    const buf = Buffer.from(await res.arrayBuffer());
    const wireBytes = Number(res.headers.get("content-length") || 0) || buf.length;
    const ms = performance.now() - t0;
    return { ok: res.ok || res.status === 304, status: res.status, ms, bytes: wireBytes, etag: res.headers.get("etag") || "", buf };
  } catch {
    return { ok: false, status: 0, ms: performance.now() - t0, bytes: 0, etag: "", buf: null };
  }
};

export const summarizeStats = (samples, elapsedSec) => {
  const latencies = samples.map((s) => s.ms).sort((a, b) => a - b);
  let ok = 0;
  let err5xx = 0;
  let err429 = 0;
  let errNet = 0;
  let errOther = 0;
  let hit304 = 0;
  let totalBytes = 0;
  for (const s of samples) {
    totalBytes += s.bytes;
    if (s.status === 304) { ok += 1; hit304 += 1; }
    else if (s.ok) ok += 1;
    else if (s.status === 429) err429 += 1;
    else if (s.status >= 500) err5xx += 1;
    else if (s.status === 0) errNet += 1;
    else errOther += 1;
  }
  const total = samples.length;
  const errors = total - ok;
  const errPct = total ? Math.round((errors / total) * 1000) / 10 : 0;
  const rps = elapsedSec > 0 ? Math.round((total / elapsedSec) * 10) / 10 : 0;
  const mbps = elapsedSec > 0 ? Math.round(((totalBytes * 8) / (elapsedSec * 1_000_000)) * 100) / 100 : 0;
  return {
    total, ok, errors, errPct, err5xx, err429, errNet, errOther, hit304,
    rps, mbps, totalBytes,
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    p99: percentile(latencies, 99),
    max: latencies.length ? Math.round(latencies[latencies.length - 1] * 10) / 10 : 0
  };
};

export const fetchServerMetrics = async (baseUrl, adminKey, dispatcher) => {
  const r = await timedRequest(baseUrl, {
    path: "/api/admin/system/metrics",
    headers: { "x-api-key": adminKey },
    dispatcher
  });
  if (!r.ok || !r.buf) return null;
  try { return JSON.parse(r.buf.toString("utf8")); } catch { return null; }
};

/** 场景 A：日常稳态并发刷题（不限人数，账号池安全循环复用，支持单实例与多核集群轮询） */
export const runPracticeStep = async ({
  baseUrl, users, count, durationSec, bankIds, dispatcher, idxOffset = 0, returnRaw = false
}) => {
  const samples = [];
  const endAt = performance.now() + durationSec * 1000;
  const etagMap = new Map();

  const worker = async (localIdx) => {
    const idx = localIdx + idxOffset;
    const targetUrl = pickBaseUrl(baseUrl, idx);
    const u = users[idx % users.length];
    const ip = fakeIpFor(idx);
    const baseHeaders = { cookie: u.cookie, "x-forwarded-for": ip };
    let tick = idx % 7;
    // 按稳态思考周期均匀分散首包到达时间，避免全部并发在首 1.5s 形成虚假脉冲尖峰
    await sleep(Math.random() * Math.min(durationSec * 920, 5800));
    while (performance.now() < endAt) {
      const bankId = bankIds[idx % bankIds.length];
      let res;
      const mod = tick % 6;
      if (mod === 0) {
        res = await timedRequest(targetUrl, {
          method: "POST",
          path: "/api/user/session-heartbeat",
          headers: baseHeaders,
          body: { mode: "practice", label: "刷题中", deltaSeconds: 10 },
          dispatcher
        });
      } else if (mod === 1 || mod === 3) {
        res = await timedRequest(targetUrl, {
          method: "POST",
          path: "/api/user/progress",
          headers: baseHeaders,
          body: { bankId, data: { idx: tick % 50, records: { [`q_${tick % 20}`]: { correct: true } } } },
          dispatcher
        });
      } else if (mod === 2) {
        res = await timedRequest(targetUrl, {
          method: "POST",
          path: "/api/user/study-time",
          headers: baseHeaders,
          body: { bankId, deltaSeconds: 12, mode: "practice" },
          dispatcher
        });
      } else if (mod === 4) {
        const prevEtag = etagMap.get(`${idx}:${bankId}`);
        res = await timedRequest(targetUrl, {
          method: "GET",
          path: `/api/banks/${encodeURIComponent(bankId)}/questions`,
          headers: { ...baseHeaders, ...(prevEtag ? { "if-none-match": prevEtag } : {}) },
          dispatcher
        });
        if (res.etag) etagMap.set(`${idx}:${bankId}`, res.etag);
      } else {
        res = await timedRequest(targetUrl, { method: "GET", path: "/api/stats", headers: baseHeaders, dispatcher });
      }
      samples.push(compactSample(res));
      tick += 1;
      const waitMs = 4500 + Math.random() * 3000;
      if (performance.now() + waitMs >= endAt) break;
      await sleep(waitMs);
    }
  };

  const t0 = performance.now();
  await Promise.all(Array.from({ length: count }, (_, idx) => worker(idx)));
  const elapsedSec = (performance.now() - t0) / 1000;
  if (returnRaw) return { count, elapsedSec, rawSamples: samples };
  return { count, elapsedSec: Math.round(elapsedSec * 100) / 100, ...summarizeStats(samples, elapsedSec) };
};

/** 场景 C：真实高峰综合混合并发（60% 刷题 + 25% 考场答题/交卷 + 10% 登录首屏 + 5% 搜题统计） */
export const runMixedStep = async ({
  baseUrl, users, count, durationSec, bankIds, examIds, dispatcher, idxOffset = 0, returnRaw = false
}) => {
  const samples = [];
  const endAt = performance.now() + durationSec * 1000;
  const pickExamId = (idx) => (Array.isArray(examIds) ? examIds[idx % examIds.length] : examIds);

  const worker = async (localIdx) => {
    const idx = localIdx + idxOffset;
    const targetUrl = pickBaseUrl(baseUrl, idx);
    const u = users[idx % users.length];
    const ip = fakeIpFor(idx);
    const baseHeaders = { cookie: u.cookie, "x-forwarded-for": ip };
    const slot = idx % 20;
    await sleep(Math.random() * Math.min(durationSec * 850, 5000));
    let tick = idx % 5;

    while (performance.now() < endAt) {
      if (slot < 12) {
        // 60% 日常刷题（进度写 + 心跳 + 题库拉取）
        const bankId = bankIds[idx % bankIds.length];
        const mod = tick % 3;
        const res = mod === 0
          ? await timedRequest(targetUrl, {
            method: "POST", path: "/api/user/progress?slim=1", headers: baseHeaders,
            body: { bankId, data: { idx: tick % 40, records: { [`q_${tick % 15}`]: { correct: true } } } }, dispatcher
          })
          : (mod === 1
            ? await timedRequest(targetUrl, {
              method: "POST", path: "/api/user/session-heartbeat", headers: baseHeaders,
              body: { mode: "practice", label: "综合刷题", deltaSeconds: 8 }, dispatcher
            })
            : await timedRequest(targetUrl, { method: "GET", path: `/api/banks/${encodeURIComponent(bankId)}/questions`, headers: baseHeaders, dispatcher }));
        samples.push(compactSample(res));
      } else if (slot < 17) {
        // 25% 考场答题/存草稿/交卷写尖峰
        const examId = pickExamId(idx);
        const startRes = await timedRequest(targetUrl, { method: "POST", path: `/api/exams/${encodeURIComponent(examId)}/start`, headers: baseHeaders, body: {}, dispatcher });
        samples.push(compactSample(startRes));
        if (performance.now() < endAt) {
          const draftRes = await timedRequest(targetUrl, {
            method: "PUT", path: `/api/exams/${encodeURIComponent(examId)}/draft`, headers: baseHeaders,
            body: { answers: { q1: ["A"], q2: ["B"] }, blurCount: 0 }, dispatcher
          });
          samples.push(compactSample(draftRes));
        }
        if (performance.now() < endAt && tick % 2 === 0) {
          const subRes = await timedRequest(targetUrl, {
            method: "POST", path: `/api/exams/${encodeURIComponent(examId)}/submit`, headers: baseHeaders,
            body: { answers: { q1: ["A"], q2: ["B"] }, blurCount: 0 }, dispatcher
          });
          samples.push(compactSample(subRes));
        }
      } else if (slot < 19) {
        // 10% 集中登录密码哈希 + 首屏聚合
        const loginRes = await timedRequest(targetUrl, {
          method: "POST", path: "/api/user/login", headers: { "x-forwarded-for": ip },
          body: { username: u.username, password: u.password }, dispatcher
        });
        samples.push(compactSample(loginRes));
        if (performance.now() < endAt) {
          const bootRes = await timedRequest(targetUrl, { method: "GET", path: "/api/bootstrap", headers: baseHeaders, dispatcher });
          samples.push(compactSample(bootRes));
        }
      } else {
        // 5% 全站搜题与统计只读检索
        const pathUrl = tick % 2 === 0 ? "/api/search?q=%E7%B3%BB%E7%BB%9F" : "/api/stats";
        const res = await timedRequest(targetUrl, { method: "GET", path: pathUrl, headers: baseHeaders, dispatcher });
        samples.push(compactSample(res));
      }
      tick += 1;
      const waitMs = 3800 + Math.random() * 2600;
      if (performance.now() + waitMs >= endAt) break;
      await sleep(waitMs);
    }
  };

  const t0 = performance.now();
  await Promise.all(Array.from({ length: count }, (_, idx) => worker(idx)));
  const elapsedSec = (performance.now() - t0) / 1000;
  if (returnRaw) return { count, elapsedSec, rawSamples: samples };
  return { count, elapsedSec: Math.round(elapsedSec * 100) / 100, ...summarizeStats(samples, elapsedSec) };
};

/** 场景 B0：集中登录密码哈希尖峰（支持任意突发并发与多核集群轮询） */
export const runLoginBurstStep = async ({ baseUrl, users, count, dispatcher, idxOffset = 0, returnRaw = false }) => {
  const t0 = performance.now();
  const samples = await Promise.all(Array.from({ length: count }, async (_, localIdx) => {
    const i = localIdx + idxOffset;
    const u = users[i % users.length];
    const r = await timedRequest(pickBaseUrl(baseUrl, i), {
      method: "POST",
      path: "/api/user/login",
      headers: { "x-forwarded-for": fakeIpFor(i) },
      body: { username: u.username, password: u.password },
      dispatcher
    });
    return compactSample(r);
  }));
  const elapsedSec = (performance.now() - t0) / 1000;
  if (returnRaw) return { count, elapsedSec, rawSamples: samples };
  return { count, elapsedSec: Math.round(elapsedSec * 100) / 100, ...summarizeStats(samples, elapsedSec) };
};

/** 场景 B：集中开考 + 草稿 + 集中交卷写尖峰（支持多核集群每实例独立考场） */
export const runExamBurstStep = async ({
  baseUrl, users, count, examId, spreadMs = 2500, dispatcher, idxOffset = 0, returnRaw = false
}) => {
  const active = users.slice(0, count);
  const startSamples = [];
  const draftSamples = [];
  const submitSamples = [];
  const sessionList = [];

  const tStart0 = performance.now();
  await Promise.all(active.map(async (u, localIdx) => {
    const i = localIdx + idxOffset;
    const targetUrl = pickBaseUrl(baseUrl, i);
    const targetExamId = pickExamId(examId, i);
    await sleep(Math.random() * spreadMs);
    const headers = { cookie: u.cookie, "x-forwarded-for": fakeIpFor(i) };
    const r = await timedRequest(targetUrl, {
      method: "POST",
      path: `/api/exams/${encodeURIComponent(targetExamId)}/start`,
      headers,
      body: { studentName: u.nickname, studentNo: u.username },
      dispatcher
    });
    startSamples.push(compactSample(r));
    if (r.ok && r.buf) {
      try {
        const d = JSON.parse(r.buf.toString("utf8"));
        const qList = d.questionsSnapshot || d.questions || d.exam?.questions || [];
        const answers = {};
        for (const q of qList.slice(0, 15)) answers[q.id] = q.options?.[0] || "A";
        sessionList.push({
          u, i, targetUrl, targetExamId, headers,
          sessionId: d.session?.id || "",
          clientToken: d.session?.clientToken || "",
          answers
        });
      } catch {}
    }
  }));
  const startSec = (performance.now() - tStart0) / 1000;

  const tDraft0 = performance.now();
  await Promise.all(sessionList.map(async (s) => {
    await sleep(Math.random() * Math.min(1500, spreadMs));
    const r = await timedRequest(s.targetUrl, {
      method: "PUT",
      path: `/api/exams/${encodeURIComponent(s.targetExamId)}/draft`,
      headers: s.headers,
      body: { sessionId: s.sessionId, clientToken: s.clientToken, answers: s.answers, tabSwitches: 0 },
      dispatcher
    });
    draftSamples.push(compactSample(r));
  }));
  const draftSec = (performance.now() - tDraft0) / 1000;

  const tSub0 = performance.now();
  await Promise.all(sessionList.map(async (s) => {
    await sleep(Math.random() * spreadMs);
    const r = await timedRequest(s.targetUrl, {
      method: "POST",
      path: `/api/exams/${encodeURIComponent(s.targetExamId)}/submit`,
      headers: s.headers,
      body: {
        sessionId: s.sessionId,
        clientToken: s.clientToken,
        studentName: s.u.nickname,
        studentNo: s.u.username,
        answers: s.answers,
        usedSeconds: 180
      },
      dispatcher
    });
    submitSamples.push(compactSample(r));
  }));
  const submitSec = (performance.now() - tSub0) / 1000;

  if (returnRaw) return { startSamples, draftSamples, submitSamples, startSec, draftSec, submitSec };
  return {
    count: active.length,
    start: summarizeStats(startSamples, startSec),
    draft: summarizeStats(draftSamples, draftSec),
    submit: summarizeStats(submitSamples, submitSec)
  };
};
