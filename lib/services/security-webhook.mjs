/**
 * 安全告警 Webhook 出站校验与推送服务（带 SSRF 内网/云元数据地址拦截）。
 */
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { fetchVerifiedTarget, isPrivateOrMetaHost, OutboundAddressError, resolveOutboundTarget } from "./outbound-http.mjs";

export const isSafeWebhookUrl = (raw) => {
  try {
    const u = new URL(String(raw || "").trim());
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password) return false;
    const chk = isPrivateOrMetaHost(u.hostname);
    return !chk.meta && !chk.priv;
  } catch { return false; }
};

export const postWebhook = async (url, payload, timeoutMs) => {
  const signal = AbortSignal.timeout(timeoutMs);
  const target = await resolveOutboundTarget(new URL(url), { signal });
  const response = await fetchVerifiedTarget(target, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal
  });
  await response.body?.cancel();
  return response;
};

export const sendTestWebhook = async (url) => {
  const target = String(url || "").trim();
  if (!isSafeWebhookUrl(target)) return { error: "请填写有效的公网 http(s) Webhook 地址（禁止本机、内网与云元数据地址）" };
  if (process.env.NODE_ENV === "test") return { ok: true, status: 200, msg: "测试环境已模拟发送成功" };
  try {
    const text = `[QuizSprint 安全测试] Webhook 告警通道连通性测试成功（${shanghaiNowIso()}）`;
    const r = await postWebhook(target, { msg_type: "text", msgtype: "text", content: { text }, text: { content: text } }, 5000);
    return r.ok ? { ok: true, status: r.status, msg: `推送成功（HTTP ${r.status}）` } : { error: `远端返回 HTTP ${r.status}` };
  } catch (err) {
    if (err instanceof OutboundAddressError) return { error: "Webhook 域名解析失败或指向受限地址，已拦截" };
    return { error: `推送失败：${err?.message || "网络超时"}` };
  }
};
