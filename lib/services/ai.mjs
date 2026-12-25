import { fetchVerifiedTarget, OutboundAddressError, readBoundedJson, resolveOutboundTarget } from "./outbound-http.mjs";

const MAX_AI_ERROR_BYTES = 256 * 1024;
const MAX_AI_JSON_BYTES = 4 * 1024 * 1024;
const MAX_AI_STREAM_BYTES = 4 * 1024 * 1024;
const MAX_AI_LINE_CHARS = 256 * 1024;
const MAX_AI_TEXT_CHARS = 2 * 1024 * 1024;

export class AiError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "AiError";
    this.statusCode = statusCode;
  }
}

const resolveSafeAiTarget = async (baseUrl, suffix, { allowPrivate, signal } = {}) => {
  let url;
  try { url = new URL(`${String(baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, "")}${suffix}`); }
  catch { throw new AiError("AI Base URL 格式无效", 400); }
  try { return await resolveOutboundTarget(url, { allowPrivate, signal }); }
  catch (err) {
    if (!(err instanceof OutboundAddressError)) throw err;
    if (err.code === "metadata") throw new AiError("禁止访问云元数据或链路本地地址", 403);
    if (err.code === "private") throw new AiError("禁止访问内网 AI 地址（需管理员权限并开启 ALLOW_LOCAL_AI=1）", 403);
    if (err.code === "invalid_url") throw new AiError("AI Base URL 仅支持不包含凭据的 http/https 地址", 400);
    throw new AiError("AI 服务域名解析失败，请检查 Base URL", 400);
  }
};

export const resolveSafeAiUrl = async (baseUrl, suffix, allowPrivate = false) => {
  const target = await resolveSafeAiTarget(baseUrl, suffix, { allowPrivate, signal: AbortSignal.timeout(20000) });
  return target.url;
};

const combineSignal = (timeoutMs, externalSignal) => {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  return externalSignal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([timeoutSig, externalSignal])
    : (externalSignal || timeoutSig);
};

const formatFriendlyUpstreamError = (httpStatus, rawMsg, fallbackLabel) => {
  const low = String(rawMsg || "").toLowerCase();
  if (httpStatus === 401 || /invalid[\s_]*api[\s_]*key|authentication\s*fail|unauthorized|incorrect\s*api\s*key|invalid\s*token/.test(low)) {
    return "API Key 无效或已失效，请检查是否填写正确（注意不要包含多余空格）";
  }
  if (httpStatus === 402 || /insufficient[\s_]*(quota|balance|credit|fund)|quota\s*exceeded|billing|arrearage/.test(low)) {
    return "AI 账户余额不足或额度已用完，请前往对应服务商平台充值或更换密钥";
  }
  if (httpStatus === 403 || /permission|forbidden|unsupported_country|region|access\s*denied/.test(low)) {
    return "当前 API Key 无权访问该模型，或所在地区暂不支持访问该服务商";
  }
  if (httpStatus === 404 || /model[\s_]*not[\s_]*found|does\s*not\s*exist|not\s*found/.test(low)) {
    return "接口地址或模型名称不存在，请检查 Base URL 或重新拉取模型列表";
  }
  if (httpStatus === 429 || /rate[\s_]*limit|too\s*many\s*requests/.test(low)) {
    return "请求过于频繁触发服务商限流，请稍等几秒再试";
  }
  if (httpStatus === 400 && /context|token|length|too\s*long/.test(low)) {
    return "输入内容过长超出当前模型上下文限制，请缩短内容后重试";
  }
  if (httpStatus >= 500 || /overloaded|temporarily\s*unavailable|bad\s*gateway|service\s*unavailable/.test(low)) {
    return "AI 服务商暂时繁忙或不可用，请稍后重试";
  }
  if (rawMsg && /[\u4e00-\u9fa5]/.test(rawMsg)) return rawMsg;
  return `${fallbackLabel}（服务商返回 HTTP ${httpStatus}），请检查接口地址、模型名称与 API Key`;
};

const formatFriendlyNetworkError = (err, fallbackLabel) => {
  if (err?.name === "TimeoutError") return "连接 AI 接口超时，请检查网络或稍后重试";
  if (err?.name === "AbortError") return "AI 请求已取消";
  const code = String(err?.cause?.code || err?.code || err?.message || "").toLowerCase();
  if (/econnrefused|refused/.test(code)) return "AI 接口拒绝连接，请确认本地/目标服务已启动且端口正确";
  if (/enotfound|eai_again|dns/.test(code)) return "无法解析 AI 接口域名，请检查 Base URL 拼写或网络连接";
  if (/etimedout|timeout|und_err_connect_timeout/.test(code)) return "连接 AI 接口超时，请检查网络或代理设置";
  if (/cert|ssl|tls/.test(code)) return "AI 接口 HTTPS 证书校验失败，请检查目标地址";
  return `${fallbackLabel}：无法连接到 AI 接口，请检查 Base URL 与网络环境`;
};

const handleUpstreamError = async (res, fallbackLabel) => {
  const data = await readBoundedJson(res, MAX_AI_ERROR_BYTES).catch(() => ({}));
  const rawMsg = data.error?.message || data.message || "";
  const msg = formatFriendlyUpstreamError(res.status, rawMsg, fallbackLabel);
  const status = res.status === 401 || res.status === 402 || res.status === 403 || res.status === 404 || res.status === 429 ? res.status : 502;
  throw new AiError(msg, status);
};

export const callChatMessages = async (cfg, messages, { timeoutMs = 90000, signal = null } = {}) => {
  if (!cfg?.apiKey) throw new AiError("未配置 AI API Key，请先在个人中心或 AI 设置中配置", 400);
  const requestSignal = combineSignal(timeoutMs, signal);
  let res;
  try {
    const target = await resolveSafeAiTarget(cfg.baseUrl, "/chat/completions", { allowPrivate: Boolean(cfg.allowPrivate), signal: requestSignal });
    res = await fetchVerifiedTarget(target, {
      method: "POST",
      signal: requestSignal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model || "gpt-4o-mini", messages })
    });
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (err?.name === "TimeoutError") throw new AiError("AI 响应超时，请稍后重试或切换更快的模型", 504);
    if (err?.name === "AbortError") throw new AiError("AI 请求已取消", 499);
    throw new AiError(formatFriendlyNetworkError(err, "AI 请求失败"), 502);
  }
  if (!res.ok) await handleUpstreamError(res, "AI 请求失败");
  const data = await readBoundedJson(res, MAX_AI_JSON_BYTES).catch((err) => {
    if (err instanceof OutboundAddressError && err.code === "body_too_large") throw new AiError("AI 返回内容超过体积上限，请缩短输入或换用精简输出", 502);
    return {};
  });
  return String(data.choices?.[0]?.message?.content || "").trim();
};

/** OpenAI 兼容流式对话调用（自动兼容非流式回退并响应客户端断开取消） */
export const callChatStream = async (cfg, messages, { onDelta, signal = null, timeoutMs = 120000 } = {}) => {
  if (!cfg?.apiKey) throw new AiError("未配置 AI API Key，请先在个人中心或 AI 设置中配置", 400);
  const requestSignal = combineSignal(timeoutMs, signal);
  let res;
  try {
    const target = await resolveSafeAiTarget(cfg.baseUrl, "/chat/completions", { allowPrivate: Boolean(cfg.allowPrivate), signal: requestSignal });
    res = await fetchVerifiedTarget(target, {
      method: "POST",
      signal: requestSignal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.model || "gpt-4o-mini", messages, stream: true })
    });
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (err?.name === "TimeoutError") throw new AiError("AI 响应超时，请稍后重试", 504);
    if (err?.name === "AbortError") throw new AiError("AI 生成已停止", 499);
    throw new AiError(formatFriendlyNetworkError(err, "AI 流式请求失败"), 502);
  }
  if (!res.ok) await handleUpstreamError(res, "AI 流式请求失败");

  const ctype = String(res.headers.get("content-type") || "").toLowerCase();
  if (!ctype.includes("text/event-stream") || !res.body) {
    const data = await readBoundedJson(res, MAX_AI_JSON_BYTES).catch((err) => {
      if (err instanceof OutboundAddressError && err.code === "body_too_large") throw new AiError("AI 返回内容超过体积上限", 502);
      return {};
    });
    const full = String(data.choices?.[0]?.message?.content || "").trim();
    if (full) await onDelta?.(full);
    return full;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let fullText = "";
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value?.byteLength || 0;
      if (totalBytes > MAX_AI_STREAM_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new AiError("AI 流式响应超过体积上限，已主动中止", 502);
      }
      buf += decoder.decode(value, { stream: true });
      if (buf.length > MAX_AI_LINE_CHARS) {
        try { await reader.cancel(); } catch {}
        throw new AiError("AI 流式单行数据过长，已主动中止", 502);
      }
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
            if (fullText.length + delta.length > MAX_AI_TEXT_CHARS) {
              try { await reader.cancel(); } catch {}
              throw new AiError("AI 生成内容超过长度上限，已主动中止", 502);
            }
            fullText += delta;
            await onDelta?.(delta);
          }
        } catch (err) {
          if (err instanceof AiError) throw err;
        }
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  return fullText.trim();
};

export const callChat = (cfg, systemPrompt, userPrompt, opts = {}) =>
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

export const pickLocalAiConfig = (body, { allowPrivate = false } = {}) => {
  const cfg = body?.aiConfig || {};
  return {
    baseUrl: String(cfg.baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, ""),
    apiKey: String(cfg.apiKey || "").trim(),
    model: String(cfg.model || "gpt-4o-mini").trim(),
    allowPrivate: Boolean(allowPrivate)
  };
};

export const aiListModels = async (cfg) => {
  if (!cfg?.apiKey) throw new AiError("请先填写 API Key 再拉取模型列表", 400);
  const signal = AbortSignal.timeout(20000);
  let res;
  try {
    const target = await resolveSafeAiTarget(cfg.baseUrl, "/models", { allowPrivate: Boolean(cfg.allowPrivate), signal });
    res = await fetchVerifiedTarget(target, {
      signal,
      headers: { Authorization: `Bearer ${cfg.apiKey}` }
    });
  } catch (err) {
    if (err instanceof AiError) throw err;
    throw new AiError(formatFriendlyNetworkError(err, "拉取模型失败"), 502);
  }
  if (!res.ok) await handleUpstreamError(res, "拉取模型失败");
  const data = await readBoundedJson(res, MAX_AI_JSON_BYTES).catch((err) => {
    if (err instanceof OutboundAddressError && err.code === "body_too_large") throw new AiError("AI 模型列表响应超过体积上限", 502);
    return {};
  });
  const list = Array.isArray(data.data) ? data.data : (Array.isArray(data) ? data : []);
  return [...new Set(list.map((m) => String(m?.id || m || "").trim()).filter(Boolean))].sort();
};

export const aiChatWithQuestion = async (cfg, question, messages = [], opts = {}) =>
  callChatMessages(cfg, buildQuestionChatMessages(question, messages), opts);
