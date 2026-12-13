import { getDb } from "../core/db.mjs";
import { applySecurityHeaders } from "../core/http-guard.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { isAdminRequest } from "./auth.mjs";

const KV_KEY = "todo_remote_source_v1";
const VALID_MODES = new Set(["local", "public", "lan"]);

const maskApiKey = (raw = "") => {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.length <= 12) return `${s.slice(0, 4)}****`;
  return `${s.slice(0, 10)}…${s.slice(-4)}`;
};

const readStoredRemoteConfig = (dataDir) => {
  if (!dataDir) return null;
  try {
    const row = getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = ?").get(KV_KEY);
    if (!row) return null;
    const parsed = JSON.parse(row.value_json || "null");
    if (!parsed || typeof parsed !== "object") return null;
    return {
      mode: VALID_MODES.has(parsed.mode) ? parsed.mode : "local",
      url: String(parsed.url || "").trim().replace(/\/+$/, ""),
      apiKey: String(parsed.apiKey || "").trim(),
      updatedAt: String(parsed.updatedAt || "")
    };
  } catch {
    return null;
  }
};

const resolveEffectiveRemoteConfig = (dataDir) => {
  const stored = readStoredRemoteConfig(dataDir);
  if (stored) return { ...stored, source: "db" };
  const envUrl = String(process.env.REMOTE_URL || "").trim().replace(/\/+$/, "");
  const envKey = String(process.env.REMOTE_API_KEY || "").trim();
  if (envUrl && envKey && /^https?:\/\//i.test(envUrl)) {
    const isLan = /^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(envUrl);
    return { mode: isLan ? "lan" : "public", url: envUrl, apiKey: envKey, updatedAt: "", source: "env" };
  }
  return { mode: "local", url: "", apiKey: "", updatedAt: "", source: "default" };
};

/** 对外返回脱敏后的规划数据源配置（绝不回传 API Key 明文） */
export const getRemoteTodoConfigPublic = (dataDir) => {
  const cfg = resolveEffectiveRemoteConfig(dataDir);
  return {
    mode: cfg.mode,
    url: cfg.url,
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyMask: maskApiKey(cfg.apiKey),
    active: cfg.mode !== "local" && Boolean(cfg.url && cfg.apiKey),
    source: cfg.source,
    updatedAt: cfg.updatedAt
  };
};

const validateTargetUrl = (rawUrl, reqHost = "") => {
  const clean = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return { error: "请填写远程节点地址（如 https://quiz.example.com 或 http://192.168.1.10:8787）" };
  let parsed;
  try { parsed = new URL(clean); } catch { return { error: "远程地址格式无效，请以 http:// 或 https:// 开头" }; }
  if (!["http:", "https:"].includes(parsed.protocol)) return { error: "仅支持 http:// 或 https:// 协议" };
  if (reqHost && parsed.host.toLowerCase() === String(reqHost).trim().toLowerCase()) {
    return { error: "远程地址不能指向当前本机服务自身（防止代理死循环）" };
  }
  return { url: `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}` };
};

/** 保存本地规划数据源配置（仅存本地 kv_store，不入 Git、不进灾备包，立即生效无需重启） */
export const saveRemoteTodoConfig = (dataDir, patch = {}, req = null) => {
  const mode = VALID_MODES.has(patch?.mode) ? patch.mode : "local";
  const prev = resolveEffectiveRemoteConfig(dataDir);
  let url = "";
  let apiKey = "";
  if (mode !== "local") {
    const chk = validateTargetUrl(patch?.url ?? prev.url, req?.headers?.host || "");
    if (chk.error) return chk;
    url = chk.url;
    apiKey = String(patch?.apiKey || "").trim() || prev.apiKey;
    if (!apiKey) return { error: "请填写远程节点的 API Key（推荐 L1 ak_dev_ 专用密钥）" };
  } else {
    url = String(patch?.url ?? prev.url).trim().replace(/\/+$/, "");
    apiKey = String(patch?.apiKey || "").trim() || prev.apiKey;
  }
  const payload = { mode, url, apiKey, updatedAt: shanghaiNowIso() };
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(KV_KEY, JSON.stringify(payload));
  return { ok: true, config: getRemoteTodoConfigPublic(dataDir) };
};

/** 测试远程公网/内网规划节点连通性与 API Key 权限 */
export const testRemoteTodoConnection = async (dataDir, draft = {}, req = null) => {
  const prev = resolveEffectiveRemoteConfig(dataDir);
  const chk = validateTargetUrl(draft?.url || prev.url, req?.headers?.host || "");
  if (chk.error) return chk;
  const apiKey = String(draft?.apiKey || "").trim() || prev.apiKey;
  if (!apiKey) return { error: "请先填写远程 API Key" };
  const start = Date.now();
  try {
    const upstream = await fetch(`${chk.url}/api/admin/todo/workspace`, {
      method: "GET",
      headers: { "X-API-Key": apiKey, "X-QuizSprint-Proxy-Hop": "1" },
      redirect: "error",
      signal: AbortSignal.timeout(8000)
    });
    const ms = Date.now() - start;
    if (!upstream.ok) {
      let msg = `远程返回 HTTP ${upstream.status}`;
      try { const j = await upstream.json(); if (j?.msg) msg = j.msg; } catch { /* ignore */ }
      return { error: `连通失败（${ms}ms）：${msg}` };
    }
    const data = await upstream.json();
    const total = Number(data?.insights?.total || 0);
    const open = Number(data?.insights?.open || 0);
    return { ok: true, latencyMs: ms, total, open, url: chk.url };
  } catch (err) {
    return { error: `无法连接 ${chk.url}：${err?.message || "网络超时或不可达"}` };
  }
};

const isProxyableTodoPath = (pathname) => {
  if (pathname === "/api/admin/todo/remote-config" || pathname.startsWith("/api/admin/todo/remote-config/")) return false;
  return pathname === "/api/admin/todo" || pathname.startsWith("/api/admin/todo/");
};

/**
 * 本地开发态「远程规划直连」代理：
 * - 支持在 #todo「工具」页动态切换本地 / 公网 / 内网，或通过 .env REMOTE_URL + REMOTE_API_KEY 启用；
 * - 仅代理 /api/admin/todo*（排除 remote-config 自身，随时可切回本地），防多跳死循环。
 */
export const tryProxyRemoteTodo = async (req, res, url, { dataDir, userStore, readRawBody, sendJson }) => {
  if (!isProxyableTodoPath(url.pathname)) return false;
  if (req.headers?.["x-quizsprint-proxy-hop"]) return false;
  const cfg = resolveEffectiveRemoteConfig(dataDir);
  if (cfg.mode === "local" || !cfg.url || !cfg.apiKey) return false;
  if (!isAdminRequest(req, userStore.getApiKey(), userStore)) {
    sendJson(res, 401, { code: 401, msg: "直连远程规划需要本地超级管理员登录" });
    return true;
  }

  const targetUrl = `${cfg.url}${url.pathname}${url.search || ""}`;
  const method = String(req.method || "GET").toUpperCase();
  const headers = { "X-API-Key": cfg.apiKey, "X-QuizSprint-Proxy-Hop": "1" };
  if (req.headers["content-type"]) headers["Content-Type"] = String(req.headers["content-type"]);

  let body;
  if (method !== "GET" && method !== "HEAD") {
    body = await readRawBody(req, 16 * 1024 * 1024);
  }

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(15_000)
    });
    const buf = Buffer.from(await upstream.arrayBuffer());
    const outHeaders = applySecurityHeaders({
      "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-QuizSprint-Remote-Proxy": cfg.mode,
      "Content-Length": String(buf.length)
    });
    res.writeHead(upstream.status, outHeaders);
    res.end(buf);
    return true;
  } catch (err) {
    sendJson(res, 502, {
      code: 502,
      msg: `直连远程规划失败（${cfg.url}）：${err?.message || "网络不可达"}`
    });
    return true;
  }
};
