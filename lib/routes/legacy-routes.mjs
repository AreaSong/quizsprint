import crypto from "node:crypto";
import { getUserFromRequest, isAdminRequest } from "../services/auth.mjs";
import { normalizeAnswers, normalizeTitle } from "../stores/question-record.mjs";
import { createRouter } from "../core/router.mjs";
import { verifyProtectedSecret } from "../core/http-guard.mjs";

const MATCH_THRESHOLD = 75;
const MAX_PROBE_QUESTIONS = 50;
const MAX_MATCH_TITLE_LEN = 500;

const safeEqual = (a, b) => {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
};

const TYPE_MAP = {
  "0": "0", "1": "1", "2": "2", "3": "3", "4": "4", "5": "5", "6": "6", "7": "7", "8": "8", "9": "9",
  单选题: "0", 单选: "0", 多选题: "1", 多选: "1", 填空题: "2", 填空: "2",
  判断题: "3", 判断: "3", 简答题: "4", 简答: "4", 不定项选择题: "5", 不定项: "5",
  实操题: "6", 编程题: "6", 编程实操题: "6", 排序题: "7", 排序拖动题: "7",
  配对题: "8", 拖拽配对题: "8", 交互实验题: "9", 实验题: "9"
};

const missPayload = (msg) => ({ code: 10003, data: { answer: [], num: "", usenum: "" }, msg });

const okPayload = (answers, total, extra = {}) => {
  const { msg, question, ...rest } = extra;
  return {
    code: 200,
    data: { answer: answers, num: String(total), usenum: "1", ...(question ? { question } : {}) },
    msg: msg || "ok",
    ...rest
  };
};

const levenshtein = (left, right) => {
  const distances = Array.from({ length: left.length + 1 }, (_, i) => i);
  for (let r = 0; r < right.length; r += 1) {
    let prev = distances[0];
    distances[0] = r + 1;
    for (let l = 0; l < left.length; l += 1) {
      const cur = distances[l + 1];
      distances[l + 1] = left[l] === right[r] ? prev : Math.min(prev, distances[l], cur) + 1;
      prev = cur;
    }
  }
  return distances[left.length];
};

const similarity = (left, right) => {
  if (!left || !right) return 0;
  if (left === right) return 100;
  const maxLen = Math.max(left.length, right.length);
  const minLen = Math.min(left.length, right.length);
  if (minLen / maxLen < 0.55) return 0;
  return Math.round((1 - levenshtein(Array.from(left), Array.from(right)) / maxLen) * 100);
};

export const scoreQuestionTitle = (needle, hay) => {
  if (hay === needle) return 100;
  if (needle.length >= 6 && (hay.includes(needle) || needle.includes(hay))) {
    const ratio = Math.min(hay.length, needle.length) / Math.max(hay.length, needle.length);
    return Math.round(80 * ratio + 15);
  }
  return similarity(hay, needle);
};

const isCrossOriginBrowserRequest = (req) => {
  const fetchSite = String(req.headers?.["sec-fetch-site"] || "").trim().toLowerCase();
  if (fetchSite === "cross-site") return true;
  const origin = String(req.headers?.origin || "").trim();
  if (!origin) return false;
  if (origin === "null") return true;
  const host = String(req.headers?.host || "").split(",")[0].trim().toLowerCase().replace(/:(80|443)$/, "");
  if (!host) return true;
  try { return new URL(origin).host.toLowerCase().replace(/:(80|443)$/, "") !== host; } catch { return true; }
};

const isLoopbackRequest = (req) => {
  if (process.env.DISABLE_LOOPBACK_WRITE === "1") return false;
  if (req.headers["x-forwarded-for"] || req.headers["x-real-ip"] || req.headers["cf-connecting-ip"]) return false;
  if (isCrossOriginBrowserRequest(req)) return false;
  const ip = String(req.socket?.remoteAddress || "");
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
};

const hasExplicitLegacyAuth = (req, body, apiKey, userStore) => {
  const envKey = process.env.QUESTION_BANK_KEY || "";
  const passedKey = String(body?.key || req.headers?.["x-api-key"] || "").trim();
  if (isAdminRequest(req, apiKey, userStore)) return true;
  if (envKey && safeEqual(passedKey, envKey)) return true;
  return Boolean(passedKey && apiKey && safeEqual(passedKey, apiKey));
};

const checkLegacyKey = (req, body, apiKey, userStore, requireWriteAuth = false) => {
  if (hasExplicitLegacyAuth(req, body, apiKey, userStore)) return true;
  if (process.env.QUESTION_BANK_KEY) return false;
  return requireWriteAuth ? isLoopbackRequest(req) : true;
};

const loadAllPublicQuestions = (store, preferBankId = "") => {
  const banks = store.listBanks().filter((b) => !b.password);
  banks.sort((a, b) => {
    if (preferBankId && a.id === preferBankId) return -1;
    if (preferBankId && b.id === preferBankId) return 1;
    return a.id === "default" ? -1 : (b.id === "default" ? 1 : 0);
  });
  return banks.flatMap((b) => store.loadBankQuestions(b.id).map((q) => ({ ...q, _norm: normalizeTitle(q.title) })));
};

const findBestMatch = (questions, rawTitle, rawType) => {
  const needle = normalizeTitle(String(rawTitle || "").slice(0, MAX_MATCH_TITLE_LEN));
  const normType = TYPE_MAP[String(rawType ?? "").trim()] || "";
  if (!needle) return { item: null, score: -1 };
  let best = null;
  let bestScore = -1;
  for (const item of questions) {
    const hay = item._norm || normalizeTitle(item.title);
    if (!hay) continue;
    let score = scoreQuestionTitle(needle, hay);
    if (normType && String(item.type) === normType && score >= MATCH_THRESHOLD) score = Math.min(100, score + 3);
    if (score > bestScore) {
      best = item;
      bestScore = score;
      if (bestScore === 100) break;
    }
  }
  return { item: best, score: bestScore };
};

const resolveTargetBank = (store, rawBankId) => {
  const clean = String(rawBankId || "").trim();
  if (clean) {
    const found = store.getBank(clean);
    if (found) return found;
  }
  return store.ensureDefaultBank();
};

const router = createRouter();
export const listRoutes = router.listRoutes;

router.get("/template.json", (rc) => rc.sendDownload(rc.res, "quizsprint-question-template.json", rc.template));

router.get("/banks", (rc) => {
  const { req, res, store, userStore, apiKey, requireGuestAllowed, sendJson } = rc;
  const authed = hasExplicitLegacyAuth(req, {}, apiKey, userStore);
  if (!authed && requireGuestAllowed && !requireGuestAllowed(req, res)) return;
  const banks = store.listBanks()
    .filter((b) => !b.password || authed)
    .map((b) => ({ id: b.id, name: b.name, folder: b.folder, questionCount: b.questionCount || 0, locked: Boolean(b.password) }));
  sendJson(res, 200, { code: 200, banks });
});

router.get("/questions", (rc) => {
  const { req, res, url, store, userStore, apiKey, requireGuestAllowed, sendJson } = rc;
  const authed = hasExplicitLegacyAuth(req, {}, apiKey, userStore);
  if (!authed && requireGuestAllowed && !requireGuestAllowed(req, res)) return;
  const target = resolveTargetBank(store, url.searchParams.get("bankId"));
  const pwd = String(url.searchParams.get("pwd") || req.headers?.["x-bank-password"] || "").trim();
  if (target.password && !authed) {
    const check = verifyProtectedSecret(req, "bank_pwd", target.id, pwd, target.password);
    if (!check.ok) {
      if (check.limited) return sendJson(res, 429, missPayload("题库密码错误次数过多，请 5 分钟后再试"));
      return sendJson(res, 403, missPayload("目标题库已加密"));
    }
  }
  sendJson(res, 200, store.loadBankQuestions(target.id));
});

const handleExport = (rc) => {
  const { req, res, url, store, userStore, apiKey, sendJson, sendDownload } = rc;
  const authed = hasExplicitLegacyAuth(req, {}, apiKey, userStore);
  if (!getUserFromRequest(req, userStore) && !authed) return sendJson(res, 401, missPayload("请先登录账号后再导出题库"));
  const target = resolveTargetBank(store, url.searchParams.get("bankId"));
  const pwd = String(url.searchParams.get("pwd") || req.headers?.["x-bank-password"] || "").trim();
  if (target.password && !authed) {
    const check = verifyProtectedSecret(req, "bank_pwd", target.id, pwd, target.password);
    if (!check.ok) {
      if (check.limited) return sendJson(res, 429, missPayload("题库密码错误次数过多，请 5 分钟后再试"));
      return sendJson(res, 403, missPayload("目标题库已加密"));
    }
  }
  const qs = store.loadBankQuestions(target.id);
  rc.audit?.("export.bank_json", `${target.name} (${target.id})`, `油猴兼容导出题库 JSON · 共 ${qs.length} 题`);
  sendDownload(res, "quizsprint-questions.json", qs);
};
router.get("/export", handleExport);
router.get("/export.json", handleExport);

router.post("/search", async (rc) => {
  const { req, res, store, userStore, apiKey, readBody, requireGuestAllowed, sendJson } = rc;
  const body = await readBody(req);
  if (!checkLegacyKey(req, body, apiKey, userStore, false)) return sendJson(res, 401, missPayload("题库密钥错误"));
  if (!hasExplicitLegacyAuth(req, body, apiKey, userStore) && requireGuestAllowed && !requireGuestAllowed(req, res)) return;
  const pool = loadAllPublicQuestions(store, String(body.bankId || "").trim());
  const { item, score } = findBestMatch(pool, body.question || body.title || "", body.type);
  const answers = normalizeAnswers(item?.answers);
  if (!item || score < MATCH_THRESHOLD || !answers.length) return sendJson(res, 200, missPayload("未找到匹配题目"));
  const { _norm, ...cleanItem } = item;
  sendJson(res, 200, okPayload(answers, pool.length, { score, question: cleanItem }));
});

router.post("/probe", async (rc) => {
  const { req, res, store, userStore, apiKey, readBody, requireGuestAllowed, sendJson } = rc;
  const body = await readBody(req);
  if (!checkLegacyKey(req, body, apiKey, userStore, false)) return sendJson(res, 401, missPayload("题库密钥错误"));
  if (!hasExplicitLegacyAuth(req, body, apiKey, userStore) && requireGuestAllowed && !requireGuestAllowed(req, res)) return;
  const list = Array.isArray(body.questions) ? body.questions : [body];
  if (list.length > MAX_PROBE_QUESTIONS) return sendJson(res, 400, missPayload(`单次最多检测 ${MAX_PROBE_QUESTIONS} 道题目`));
  const pool = loadAllPublicQuestions(store, String(body.bankId || "").trim());
  const items = list.map((q) => {
    const { item, score } = findBestMatch(pool, q?.question || q?.title || "", q?.type);
    const answers = normalizeAnswers(item?.answers);
    const hit = Boolean(item && score >= MATCH_THRESHOLD && answers.length);
    return { hit, score: Math.max(0, score), answers: hit ? answers : [], matchedTitle: hit ? item.title : "" };
  });
  sendJson(res, 200, { code: 200, total: items.length, hitCount: items.filter((i) => i.hit).length, items });
});

router.post("/questions", async (rc) => {
  const { req, res, store, userStore, apiKey, readBody, sendJson } = rc;
  const body = await readBody(req);
  if (!checkLegacyKey(req, body, apiKey, userStore, true)) return sendJson(res, 401, missPayload("需要管理员权限、有效密钥或本机访问"));
  const target = resolveTargetBank(store, body.bankId);
  if (target.password && !hasExplicitLegacyAuth(req, body, apiKey, userStore)) {
    return sendJson(res, 403, missPayload("写入加密题库需要管理员登录或有效 API Key"));
  }
  const normType = TYPE_MAP[String(body.type ?? "").trim()];
  const result = store.upsertQuestion(target.id, normType ? { ...body, type: normType } : body);
  if (result.status !== 200) return sendJson(res, result.status, missPayload(result.msg || "写入失败"));
  sendJson(res, 200, okPayload(result.answers, result.total, {
    bankId: target.id, wrote: result.wrote, created: result.created, skipped: result.skipped, total: result.total
  }));
});

router.post("/questions/import", async (rc) => {
  const { req, res, store, userStore, apiKey, readBody, sendJson } = rc;
  const body = await readBody(req);
  if (!checkLegacyKey(req, body, apiKey, userStore, true)) return sendJson(res, 401, missPayload("需要管理员权限或有效密钥"));
  const items = Array.isArray(body) ? body : (Array.isArray(body.questions) ? body.questions : []);
  if (!items.length) return sendJson(res, 400, missPayload("没有可导入的题目"));
  const target = resolveTargetBank(store, body.bankId);
  if (target.password && !hasExplicitLegacyAuth(req, body, apiKey, userStore)) {
    return sendJson(res, 403, missPayload("写入加密题库需要管理员登录或有效 API Key"));
  }
  const resImp = store.importQuestions(target.id, items, Boolean(body.skipIfExists));
  sendJson(res, 200, { code: 200, bankId: target.id, ...resImp, msg: "ok" });
});

export const handleLegacyRoutes = (req, res, url, ctx) =>
  router.handle(req, res, url, { ...ctx, apiKey: ctx.userStore.getApiKey() });

export { handleLegacyRoutes as handle };
