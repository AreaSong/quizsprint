/**
 * 静态资源 LRU 内存压缩缓存与零构建 ES Module 启动关键路径 modulepreload 扫描器。
 *
 * 职责：
 * - 按 (realFile, mtimeMs, size, encoding) 缓存已压缩静态文本缓冲，消除重复磁盘读与实时 Brotli 压缩；
 * - 递归解析 public/js/app.js 静态导入图（不追踪动态 import()），生成精确的 modulepreload 列表并随 mtime 自动失效。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { compressBufferIfWorth, MIN_COMPRESS_BYTES, pickResponseEncoding } from "./http-compress.mjs";

const MAX_CACHE_ENTRIES = 320;
const MAX_CACHE_FILE_BYTES = 512 * 1024;
const CACHEABLE_EXTS = new Set([".js", ".mjs", ".css", ".svg", ".html", ".json"]);
const STATIC_IMPORT_RE = /(?:^|[\n;])\s*(?:import|export)\s+(?:[^;]*?\s+from\s+)?["'](\.\.?\/[^"']+\.m?js)["']/g;

const stripJsComments = (src) => String(src || "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

/** 有界 LRU 静态文本内存与压缩缓存 */
export const createStaticAssetCache = ({ maxEntries = MAX_CACHE_ENTRIES, maxFileBytes = MAX_CACHE_FILE_BYTES } = {}) => {
  const entries = new Map(); // realFile -> { mtimeMs, size, rawBuf, encoded: Map<enc, { body, encoding }> }
  let stats = { hits: 0, misses: 0 };

  const touchLru = (key, entry) => {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };

  const getOrLoad = (realFile, stat, ext, acceptEncoding) => {
    if (!CACHEABLE_EXTS.has(ext) || stat.size > maxFileBytes) return null;
    const mtimeMs = Math.trunc(stat.mtimeMs);
    let entry = entries.get(realFile);
    if (entry && entry.mtimeMs === mtimeMs && entry.size === stat.size) {
      stats.hits += 1;
      touchLru(realFile, entry);
    } else {
      stats.misses += 1;
      const rawBuf = fs.readFileSync(realFile);
      entry = { mtimeMs, size: stat.size, rawBuf, encoded: new Map() };
      touchLru(realFile, entry);
    }
    const enc = stat.size >= MIN_COMPRESS_BYTES ? pickResponseEncoding(acceptEncoding) : "";
    if (!enc) return { body: entry.rawBuf, encoding: "" };
    let hit = entry.encoded.get(enc);
    if (!hit) {
      hit = compressBufferIfWorth(entry.rawBuf, enc);
      entry.encoded.set(enc, hit);
    }
    return hit;
  };

  return {
    getOrLoad,
    clear: () => { entries.clear(); stats = { hits: 0, misses: 0 }; },
    getStats: () => ({ ...stats, size: entries.size })
  };
};

/** 扫描 public/js/app.js 启动链静态依赖，返回去重后的相对 URL（如 "/js/api.js"）与变更签名 */
export const createModulePreloadScanner = (absPublic, entryRel = "js/app.js", maxDepth = 4, { statTtlMs = process.env.NODE_ENV === "test" ? 0 : 1500 } = {}) => {
  let cached = null; // { sig, modules: string[], files: Array<{ abs, mtimeMs, size }>, checkedAt }

  const isStillFresh = () => {
    if (!cached) return false;
    if (statTtlMs > 0 && Date.now() - cached.checkedAt < statTtlMs) return true;
    for (const f of cached.files) {
      try {
        const st = fs.statSync(f.abs);
        if (Math.trunc(st.mtimeMs) !== f.mtimeMs || st.size !== f.size) return false;
      } catch {
        return false;
      }
    }
    cached.checkedAt = Date.now();
    return true;
  };

  const scan = () => {
    if (isStillFresh()) return cached;
    const startAbs = path.resolve(absPublic, entryRel);
    if (!startAbs.startsWith(absPublic + path.sep)) {
      cached = { sig: "", modules: [], files: [], checkedAt: Date.now() };
      return cached;
    }
    try { fs.statSync(startAbs); } catch {
      cached = { sig: "", modules: [], files: [], checkedAt: Date.now() };
      return cached;
    }

    const visited = new Set([startAbs]);
    const queue = [{ abs: startAbs, depth: 0 }];
    const files = [];
    const modules = [];
    const sigParts = [];

    while (queue.length) {
      const { abs, depth } = queue.shift();
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      const mtimeMs = Math.trunc(st.mtimeMs);
      files.push({ abs, mtimeMs, size: st.size });
      const relUrl = "/" + path.relative(absPublic, abs).split(path.sep).join("/");
      sigParts.push(`${relUrl}:${st.size}:${mtimeMs}`);
      if (abs !== startAbs) modules.push(relUrl);
      if (depth >= maxDepth) continue;

      let code = "";
      try { code = stripJsComments(fs.readFileSync(abs, "utf8")); } catch { continue; }
      STATIC_IMPORT_RE.lastIndex = 0;
      const dir = path.dirname(abs);
      for (const m of code.matchAll(STATIC_IMPORT_RE)) {
        const target = path.resolve(dir, m[1]);
        if (!target.startsWith(absPublic + path.sep) || visited.has(target)) continue;
        visited.add(target);
        queue.push({ abs: target, depth: depth + 1 });
      }
    }

    const sig = crypto.createHash("sha1").update(sigParts.join("|")).digest("hex").slice(0, 10);
    cached = { sig, modules, files, checkedAt: Date.now() };
    return cached;
  };

  return {
    getPreloadInfo: () => scan(),
    buildPreloadTags: (appVersion, precomputedInfo = null) => {
      const info = precomputedInfo || scan();
      const lines = [`  <link rel="modulepreload" href="/js/app.js?v=${appVersion}">`];
      for (const href of info.modules) {
        lines.push(`  <link rel="modulepreload" href="${href}">`);
      }
      return lines.join("\n");
    }
  };
};
