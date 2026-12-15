import fs from "node:fs";
import path from "node:path";
import { getDb } from "../core/db.mjs";
import { detectImageExtByMagic } from "../core/fs-utils.mjs";
import { applySecurityHeaders } from "../core/http-guard.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { getTodoAssetsDir, SAFE_TODO_ASSET_NAME } from "../stores/todo-assets.mjs";
import { isAdminRequest } from "./auth.mjs";
import { fetchVerifiedTarget, resolveOutboundTarget } from "./outbound-http.mjs";

const KV_KEY = "todo_remote_source_v1";
const VALID_MODES = new Set(["local", "public", "lan"]);
const TODO_ASSET_RE = /todo-asset:(todo_[a-f0-9]{16,32}\.(?:png|jpg|jpeg|webp|gif))/gi;
const MAX_REMOTE_ASSET_BYTES = 5 * 1024 * 1024;
const MAX_REMOTE_PROXY_BYTES = 16 * 1024 * 1024;
const MAX_REMOTE_ASSET_COUNT = 50;
const SAFE_PROXY_MIME_RE = /^(?:application\/json|image\/(?:png|jpeg|webp|gif))(?:;|$)/i;
const isProdDeploy = () => process.env.PUBLIC_DEPLOY === "1" || process.env.NODE_ENV === "production";
const isLoopbackPeer = (req) => {
  if (process.env.NODE_ENV === "test") return true;
  if (req?.headers?.["x-forwarded-for"] || req?.headers?.["x-real-ip"] || req?.headers?.["cf-connecting-ip"]) return false;
  const ip = String(req?.socket?.remoteAddress || "");
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
};

const safeRemoteFetch = async (rawUrl, { method = "GET", headers = {}, body, timeoutMs = 12_000 } = {}) => {
  const parsed = new URL(rawUrl);
  const signal = AbortSignal.timeout(timeoutMs);
  const target = await resolveOutboundTarget(parsed, { allowPrivate: true, signal });
  return fetchVerifiedTarget(target, { method, headers, body, signal });
};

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
      autoSyncLocalFile: parsed.autoSyncLocalFile !== false,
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
    return { mode: isLan ? "lan" : "public", url: envUrl, apiKey: envKey, autoSyncLocalFile: true, updatedAt: "", source: "env" };
  }
  return { mode: "local", url: "", apiKey: "", autoSyncLocalFile: true, updatedAt: "", source: "default" };
};

/** 对外返回脱敏后的规划数据源配置（绝不回传 API Key 明文） */
export const getRemoteTodoConfigPublic = (dataDir) => {
  const cfg = resolveEffectiveRemoteConfig(dataDir);
  return {
    mode: cfg.mode,
    url: cfg.url,
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyMask: maskApiKey(cfg.apiKey),
    autoSyncLocalFile: cfg.autoSyncLocalFile !== false,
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
    const sameUrl = Boolean(prev.url && url === prev.url);
    apiKey = String(patch?.apiKey || "").trim() || (sameUrl ? prev.apiKey : "");
    if (!apiKey) return { error: "请填写远程节点的 API Key（推荐 L1 ak_dev_ 专用密钥）" };
  } else {
    url = String(patch?.url ?? prev.url).trim().replace(/\/+$/, "");
    const sameUrl = Boolean(prev.url && url === prev.url);
    apiKey = String(patch?.apiKey || "").trim() || (sameUrl ? prev.apiKey : "");
  }
  const autoSyncLocalFile = patch?.autoSyncLocalFile !== undefined ? Boolean(patch.autoSyncLocalFile) : prev.autoSyncLocalFile !== false;
  const payload = { mode, url, apiKey, autoSyncLocalFile, updatedAt: shanghaiNowIso() };
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(KV_KEY, JSON.stringify(payload));
  return { ok: true, config: getRemoteTodoConfigPublic(dataDir) };
};

/** 将远程规划 Markdown 原子同步至本机 TODO.md，并补齐本地缺失的规划截图 */
const syncRemoteTodoToLocal = async (dataDir, repoDir, { todoMd, url, apiKey }) => {
  const cleanMd = `${String(todoMd || "").replace(/\r\n/g, "\n").trimEnd()}\n`;
  let updatedFile = false;
  if (repoDir && cleanMd.trim() && !isProdDeploy()) {
    const todoFile = path.join(path.resolve(repoDir), "TODO.md");
    const cur = fs.existsSync(todoFile) ? fs.readFileSync(todoFile, "utf8").replace(/\r\n/g, "\n") : "";
    if (cur.trimEnd() !== cleanMd.trimEnd()) {
      const tmp = `${todoFile}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(tmp, cleanMd, "utf8");
        fs.renameSync(tmp, todoFile);
        updatedFile = true;
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
  }
  const names = [...new Set([...cleanMd.matchAll(TODO_ASSET_RE)].map((m) => m[1]).filter((n) => SAFE_TODO_ASSET_NAME.test(n)))].slice(0, MAX_REMOTE_ASSET_COUNT);
  let downloadedAssets = 0;
  if (names.length && url && apiKey && dataDir) {
    const assetsDir = getTodoAssetsDir(dataDir);
    fs.mkdirSync(assetsDir, { recursive: true });
    for (const name of names) {
      const dest = path.join(assetsDir, name);
      if (fs.existsSync(dest)) continue;
      try {
        const res = await safeRemoteFetch(`${url}/api/admin/todo/assets/${encodeURIComponent(name)}`, {
          headers: { "X-API-Key": apiKey, "X-QuizSprint-Proxy-Hop": "1" },
          timeoutMs: 8000
        });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 0 && buf.length <= MAX_REMOTE_ASSET_BYTES && detectImageExtByMagic(buf)) {
            fs.writeFileSync(dest, buf);
            downloadedAssets += 1;
          }
        }
      } catch { /* 忽略单张截图下载失败，不影响正文同步 */ }
    }
  }
  return { updatedFile, totalAssets: names.length, downloadedAssets };
};

/** 手动一键从远程节点拉取最新规划与截图并同步回本地 TODO.md */
export const pullRemoteTodoToLocal = async (dataDir, repoDir, draft = {}, req = null) => {
  if (isProdDeploy()) return { error: "公网部署模式已禁用远程规划直连拉取" };
  const prev = resolveEffectiveRemoteConfig(dataDir);
  const chk = validateTargetUrl(draft?.url || prev.url, req?.headers?.host || "");
  if (chk.error) return chk;
  const sameUrl = prev.url && chk.url === prev.url;
  const apiKey = String(draft?.apiKey || "").trim() || (sameUrl ? prev.apiKey : "");
  if (!apiKey) return { error: "目标地址已变更或未配置密钥，请填写对应的远程 API Key" };
  try {
    const upstream = await safeRemoteFetch(`${chk.url}/api/admin/todo/workspace`, {
      method: "GET",
      headers: { "X-API-Key": apiKey, "X-QuizSprint-Proxy-Hop": "1" },
      timeoutMs: 12_000
    });
    if (!upstream.ok) {
      let msg = `远程返回 HTTP ${upstream.status}`;
      try { const j = await upstream.json(); if (j?.msg) msg = j.msg; } catch { /* ignore */ }
      return { error: `拉取失败：${msg}` };
    }
    const data = await upstream.json();
    const syncRes = await syncRemoteTodoToLocal(dataDir, repoDir, { todoMd: data?.todo || "", url: chk.url, apiKey });
    return { ok: true, ...syncRes, total: Number(data?.insights?.total || 0), open: Number(data?.insights?.open || 0) };
  } catch (err) {
    return { error: `拉取远程规划失败：${err?.message || "网络不可达"}` };
  }
};

/** 测试远程公网/内网规划节点连通性与 API Key 权限 */
export const testRemoteTodoConnection = async (dataDir, draft = {}, req = null) => {
  if (isProdDeploy()) return { error: "公网部署模式已禁用远程规划连接测试" };
  const prev = resolveEffectiveRemoteConfig(dataDir);
  const chk = validateTargetUrl(draft?.url || prev.url, req?.headers?.host || "");
  if (chk.error) return chk;
  const sameUrl = prev.url && chk.url === prev.url;
  const apiKey = String(draft?.apiKey || "").trim() || (sameUrl ? prev.apiKey : "");
  if (!apiKey) return { error: "目标地址已变更或未配置密钥，请填写对应的远程 API Key" };
  const start = Date.now();
  try {
    const upstream = await safeRemoteFetch(`${chk.url}/api/admin/todo/workspace`, {
      method: "GET",
      headers: { "X-API-Key": apiKey, "X-QuizSprint-Proxy-Hop": "1" },
      timeoutMs: 8000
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
export const tryProxyRemoteTodo = async (req, res, url, { dataDir, repoDir, userStore, readRawBody, sendJson }) => {
  if (isProdDeploy() || !isLoopbackPeer(req) || !isProxyableTodoPath(url.pathname)) return false;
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
    const upstream = await safeRemoteFetch(targetUrl, { method, headers, body, timeoutMs: 15_000 });
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > MAX_REMOTE_PROXY_BYTES) {
      sendJson(res, 502, { code: 502, msg: "远程节点响应体积超过 16MB 安全上限" });
      return true;
    }
    const rawCt = String(upstream.headers.get("content-type") || "application/json; charset=utf-8");
    const safeCt = SAFE_PROXY_MIME_RE.test(rawCt) ? rawCt : "application/octet-stream";
    const outHeaders = applySecurityHeaders({
      "Content-Type": safeCt,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, no-store",
      "X-QuizSprint-Remote-Proxy": cfg.mode,
      "Content-Length": String(buf.length)
    });
    res.writeHead(upstream.status, outHeaders);
    res.end(buf);
    if (cfg.autoSyncLocalFile && upstream.ok && (url.pathname === "/api/admin/todo/workspace" || url.pathname === "/api/admin/todo")) {
      try {
        const parsed = JSON.parse(buf.toString("utf8"));
        if (typeof parsed?.todo === "string" && parsed.todo.trim()) {
          void syncRemoteTodoToLocal(dataDir, repoDir, { todoMd: parsed.todo, url: cfg.url, apiKey: cfg.apiKey }).catch(() => {});
        }
      } catch { /* ignore */ }
    }
    return true;
  } catch (err) {
    sendJson(res, 502, {
      code: 502,
      msg: `直连远程规划失败（${cfg.url}）：${err?.message || "网络不可达"}`
    });
    return true;
  }
};

/** 本机开发态后台静默绑定调度器：绑定公网/内网规划且开启自动同步时，每 30 秒静默对齐本机 TODO.md 与截图 */
export const startRemoteTodoSyncScheduler = (dataDir, repoDir, { intervalMs = 30_000 } = {}) => {
  if (process.env.NODE_ENV === "test" || process.env.NODE_ENV === "production" || process.env.PUBLIC_DEPLOY === "1") {
    return () => {};
  }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    const cfg = resolveEffectiveRemoteConfig(dataDir);
    if (cfg.mode === "local" || !cfg.url || !cfg.apiKey || !cfg.autoSyncLocalFile) return;
    busy = true;
    try {
      const out = await pullRemoteTodoToLocal(dataDir, repoDir);
      if (out?.ok && (out.updatedFile || out.downloadedAssets > 0)) {
        console.log(`[todo-sync] 已自动绑定同步远程规划 -> TODO.md（待处理 ${out.open}/${out.total}，新截图 ${out.downloadedAssets} 张）`);
      }
    } catch { /* 静默容错，不影响本地开发 */ }
    finally { busy = false; }
  };
  const initTimer = setTimeout(tick, 3000);
  initTimer.unref?.();
  const loopTimer = setInterval(tick, Math.max(10_000, Number(intervalMs) || 30_000));
  loopTimer.unref?.();
  return () => {
    clearTimeout(initTimer);
    clearInterval(loopTimer);
  };
};
