import dns from "node:dns/promises";
import net from "node:net";

export class AiError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "AiError";
    this.statusCode = statusCode;
  }
}

const BLOCKED_META_HOSTS = new Set(["metadata.google.internal", "metadata.goog", "0.0.0.0"]);

export const isPrivateOrMetaHost = (hostname) => {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return { meta: true, priv: true };
  if (BLOCKED_META_HOSTS.has(host)) return { meta: true, priv: true };
  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    const [a, b] = host.split(".").map(Number);
    if (a === 169 && b === 254) return { meta: true, priv: true };
    if (a === 100 && b >= 64 && b <= 127) return { meta: true, priv: true };
    const priv = a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    return { meta: false, priv };
  }
  if (ipVer === 6) {
    if (host.startsWith("::ffff:")) {
      const mapped = host.slice(7);
      if (net.isIP(mapped) === 4) return isPrivateOrMetaHost(mapped);
      const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        return isPrivateOrMetaHost(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
      }
    }
    if (/^fe[89ab][0-9a-f]?:/i.test(host) || host === "::" || host === "::1") {
      return { meta: /^fe[89ab]/i.test(host), priv: true };
    }
    if (host.startsWith("fc") || host.startsWith("fd")) return { meta: false, priv: true };
  }
  return { meta: false, priv: host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") };
};

export const resolveSafeAiUrl = async (baseUrl, suffix, allowPrivate = false) => {
  let parsed;
  try {
    parsed = new URL(`${String(baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, "")}${suffix}`);
  } catch {
    throw new AiError("AI Base URL 格式无效", 400);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new AiError("AI Base URL 仅支持 http/https 协议", 400);
  }
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, "");
  const checkHost = isPrivateOrMetaHost(cleanHost);
  if (checkHost.meta) throw new AiError("禁止访问云元数据或链路本地地址", 403);
  if (checkHost.priv && !allowPrivate) throw new AiError("普通账号禁止访问内网 AI 地址，请联系管理员或使用公网 HTTPS 接口", 403);
  if (!net.isIP(cleanHost)) {
    let records = [];
    try { records = await dns.lookup(cleanHost, { all: true }); } catch {
      throw new AiError("AI 服务域名解析失败，请检查 Base URL", 400);
    }
    for (const rec of records) {
      const resCheck = isPrivateOrMetaHost(rec.address);
      if (resCheck.meta) throw new AiError("目标域名解析至受限链路本地/元数据地址，已拦截", 403);
      if (resCheck.priv && !allowPrivate) throw new AiError("普通账号禁止解析至内网 AI 地址，已拦截", 403);
    }
  }
  return parsed.toString();
};

const combineSignal = (timeoutMs, externalSignal) => {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  return externalSignal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([timeoutSig, externalSignal])
    : (externalSignal || timeoutSig);
};

const handleUpstreamError = async (res, fallbackLabel) => {
  const data = await res.json().catch(() => ({}));
  const msg = data.error?.message || data.message || `${fallbackLabel} (${res.status})`;
  const status = res.status === 401 || res.status === 403 || res.status === 429 ? res.status : 502;
  throw new AiError(msg, status);
};

const callChatMessages = async (cfg, messages, { timeoutMs = 90000, signal = null } = {}) => {
  if (!cfg?.apiKey) throw new AiError("未配置 AI API Key，请先在个人中心或 AI 设置中配置", 400);
  const url = await resolveSafeAiUrl(cfg.baseUrl, "/chat/completions", Boolean(cfg.allowPrivate));
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: combineSignal(timeoutMs, signal),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model || "gpt-4o-mini", messages })
    });
  } catch (err) {
    if (err?.name === "TimeoutError") throw new AiError("AI 响应超时，请稍后重试或切换更快的模型", 504);
    if (err?.name === "AbortError") throw new AiError("AI 请求已取消", 499);
    throw new AiError(`无法连接 AI 接口：${err?.message || "网络异常"}`, 502);
  }
  if (!res.ok) await handleUpstreamError(res, "AI 请求失败");
  const data = await res.json().catch(() => ({}));
  return String(data.choices?.[0]?.message?.content || "").trim();
};

/** OpenAI 兼容流式对话调用（自动兼容非流式回退并响应客户端断开取消） */
export const callChatStream = async (cfg, messages, { onDelta, signal = null, timeoutMs = 120000 } = {}) => {
  if (!cfg?.apiKey) throw new AiError("未配置 AI API Key，请先在个人中心或 AI 设置中配置", 400);
  const url = await resolveSafeAiUrl(cfg.baseUrl, "/chat/completions", Boolean(cfg.allowPrivate));
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: combineSignal(timeoutMs, signal),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model || "gpt-4o-mini", messages, stream: true })
    });
  } catch (err) {
    if (err?.name === "TimeoutError") throw new AiError("AI 响应超时，请稍后重试", 504);
    if (err?.name === "AbortError") throw new AiError("AI 生成已停止", 499);
    throw new AiError(`无法连接 AI 接口：${err?.message || "网络异常"}`, 502);
  }
  if (!res.ok) await handleUpstreamError(res, "AI 流式请求失败");

  const ctype = String(res.headers.get("content-type") || "").toLowerCase();
  if (!ctype.includes("text/event-stream") || !res.body) {
    const data = await res.json().catch(() => ({}));
    const full = String(data.choices?.[0]?.message?.content || "").trim();
    if (full) onDelta?.(full);
    return full;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let fullText = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const parsed = JSON.parse(payload);
          const delta = parsed?.choices?.[0]?.delta?.content ?? parsed?.choices?.[0]?.message?.content ?? "";
          if (delta) {
            fullText += delta;
            onDelta?.(delta);
          }
        } catch { /* 忽略半包心跳 */ }
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  return fullText.trim();
};

const callChat = (cfg, systemPrompt, userPrompt, opts = {}) =>
  callChatMessages(cfg, [{ role: "system", content: systemPrompt }, { role: "user", content: userPrompt }], opts);

export const extractJsonBlock = (text) => {
  const src = String(text || "").trim();
  const candidates = [];
  const fenced = src.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1].trim());
  candidates.push(src);
  const arrStart = src.indexOf("[");
  const arrEnd = src.lastIndexOf("]");
  if (arrStart >= 0 && arrEnd > arrStart) candidates.push(src.slice(arrStart, arrEnd + 1));
  const objStart = src.indexOf("{");
  const objEnd = src.lastIndexOf("}");
  if (objStart >= 0 && objEnd > objStart) candidates.push(src.slice(objStart, objEnd + 1));
  for (const raw of candidates) {
    try { return JSON.parse(raw); } catch { /* 尝试去尾逗号 */ }
    try { return JSON.parse(raw.replace(/,\s*([}\]])/g, "$1")); } catch { /* next */ }
  }
  throw new AiError("AI 返回结果不是合法 JSON 格式，请重试或更换模型", 502);
};

export const buildExplainMessages = (q = {}) => {
  const sys = "你是严谨的考试辅导老师，请给出清晰、分步骤的题目深度解析（包含核心考点与易错点提醒）。";
  const opts = (q.options || []).map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join("\n");
  const userCtx = q.userSelected?.length ? `\n学员作答：${q.userSelected.join(" | ")}` : "";
  const prompt = `题干：${q.title || ""}\n${opts ? `选项：\n${opts}\n` : ""}参考答案：${(q.answers || []).join(" | ")}${userCtx}`;
  return [{ role: "system", content: sys }, { role: "user", content: prompt }];
};

export const buildQuestionChatMessages = (question = {}, messages = []) => {
  const q = question || {};
  const opts = (q.options || []).map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join("\n");
  const userSel = Array.isArray(q.userSelected) && q.userSelected.length ? `\n学员当前作答：${q.userSelected.join(" | ")}` : "";
  const userNote = String(q.userNote || "").trim() ? `\n学员个人笔记：${String(q.userNote).trim().slice(0, 600)}` : "";
  const sys = `你是贴心的 1对1 考试辅导助教，正在针对下面这道题回答学员的追问。请结合题目上下文与学员作答情况，用清晰易懂的中文直接解答，不要偏题。
【当前试题】
题干：${q.title || ""}
${opts ? `选项：\n${opts}` : ""}
参考答案：${(q.answers || []).join(" | ")}
${q.analysis ? `已有解析：${q.analysis}` : ""}${userSel}${userNote}`;
  const safeHistory = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && !m.isError && String(m.content || "").trim())
    .slice(-12)
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 2000) }));
  return [{ role: "system", content: sys }, ...safeHistory];
};

export const aiParseText = async (cfg, text, opts = {}) => {
  const sys = `你是专业的试题结构化助手。把用户粘贴的任意格式试题文本转为严格 JSON 数组。
每个元素字段：{"title":"题干","type":"0单选/1多选/2填空/3判断/4简答/5不定项/6实操/7排序/8配对","options":["选项1","选项2"],"answers":["正确答案正文"],"analysis":"解析","chapter":"章节","difficulty":"简单/中等/困难"}。
只输出 JSON 数组，不要多余解释。`;
  const content = await callChat(cfg, sys, String(text || "").slice(0, 14000), opts);
  const parsed = extractJsonBlock(content);
  return Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.questions) ? parsed.questions : []);
};

export const aiExplainQuestion = async (cfg, q, opts = {}) =>
  callChatMessages(cfg, buildExplainMessages(q), opts);

export const aiSolveQuestion = async (cfg, queryText, opts = {}) =>
  callChat(cfg, "你是全科搜题解答助手，请直接给出答案并附简明解析。", String(queryText || "").slice(0, 4000), opts);

export const aiGenerateQuestions = async (cfg, topic, count = 5, extra = {}) => {
  const safeCount = Math.min(20, Math.max(1, Number(count || 5)));
  const typeHint = String(extra.typeHint || "").trim() || "混合单选、多选、判断";
  const diffHint = String(extra.difficulty || "").trim() || "中等";
  const sourceText = String(extra.sourceText || "").trim().slice(0, 6000);
  const sys = `你是专业命题老师。围绕用户指定主题${sourceText ? "与给定资料" : ""}生成 ${safeCount} 道高质量试题（题型：${typeHint}，难度：${diffHint}），严格输出 JSON 数组。
格式：[{"title":"...","type":"0","options":["..."],"answers":["..."],"analysis":"...","chapter":"${topic}","difficulty":"${diffHint}"}]。只输出 JSON 数组。`;
  const prompt = sourceText ? `出题主题：${topic}\n参考资料：\n${sourceText}` : `出题主题：${topic}`;
  const content = await callChat(cfg, sys, prompt);
  const parsed = extractJsonBlock(content);
  return Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.questions) ? parsed.questions : []);
};

/** 管理员主观题 AI 辅助预判分（返回建议分与扣分评语） */
export const aiGradeSubjective = async (cfg, { title, expected = [], selected = [], maxScore = 10 } = {}) => {
  const sys = `你是严谨的阅卷老师。请对照参考答案给考生作答打分（满分 ${maxScore} 分，可保留 0.5 分），并给出简明扣分理由或鼓励评语。
严格输出 JSON 对象：{"score": 8.5, "comment": "答出了核心要点，但缺少..."}，不要输出其他内容。`;
  const prompt = `题目：${title || ""}\n参考答案：${(expected || []).join(" | ")}\n考生作答：${(selected || []).join(" | ") || "（未作答）"}\n满分：${maxScore}`;
  const content = await callChat(cfg, sys, prompt);
  const parsed = extractJsonBlock(content);
  const rawScore = Number(parsed?.score);
  const safeScore = Number.isFinite(rawScore) ? Math.min(Number(maxScore), Math.max(0, Math.round(rawScore * 10) / 10)) : 0;
  return { score: safeScore, comment: String(parsed?.comment || "").trim().slice(0, 300) };
};

export const aiListModels = async (cfg) => {
  if (!cfg?.apiKey) throw new AiError("请先填写 API Key 再拉取模型列表", 400);
  const url = await resolveSafeAiUrl(cfg.baseUrl, "/models", Boolean(cfg.allowPrivate));
  let res;
  try {
    res = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${cfg.apiKey}` }
    });
  } catch (err) {
    throw new AiError(`拉取模型失败：${err?.message || "网络异常"}`, 502);
  }
  if (!res.ok) await handleUpstreamError(res, "拉取模型失败");
  const data = await res.json().catch(() => ({}));
  const list = Array.isArray(data.data) ? data.data : (Array.isArray(data) ? data : []);
  return [...new Set(list.map((m) => String(m?.id || m || "").trim()).filter(Boolean))].sort();
};

export const aiChatWithQuestion = async (cfg, question, messages = [], opts = {}) =>
  callChatMessages(cfg, buildQuestionChatMessages(question, messages), opts);
