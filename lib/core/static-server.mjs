import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  COMPRESSIBLE_EXTS,
  compressBufferIfWorth,
  createCompressStream,
  mergeVaryHeader,
  MIN_COMPRESS_BYTES,
  pickResponseEncoding
} from "./http-compress.mjs";
import { applySecurityHeaders, isHttpsRequest } from "./http-guard.mjs";
import { createModulePreloadScanner, createStaticAssetCache } from "./static-cache.mjs";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif"
};

const CODE_EXTS = new Set([".html", ".css", ".js", ".mjs"]);
const CSS_LINK_RE = /<link\s+rel="stylesheet"\s+href="(\/css\/[^"]+\.css)">/g;
const SPA_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: http:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'";

const buildWeakEtag = (stat, salt = "") =>
  `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}${salt ? `-${salt}` : ""}"`;

const matchesIfNoneMatch = (reqHeader, etag) => {
  const raw = String(reqHeader || "").trim();
  if (!raw || !etag) return false;
  if (raw === "*") return true;
  const target = etag.replace(/^W\//i, "");
  return raw.split(",").some((s) => {
    const token = s.trim();
    return token === etag || token.replace(/^W\//i, "") === target;
  });
};

/** 零构建内存级 CSS 合并器：按 index.html 声明顺序将全部样式合并为单一 /css/app-bundle.css，mtime 变更自动失效 */
const createCssBundler = (absPublic, { appVersion = "", statTtlMs = process.env.NODE_ENV === "test" ? 0 : 1500 } = {}) => {
  let cached = null; // { sig, rawBuf, compressed, checkedAt }
  let cachedList = null;

  const readOrderedCssRelPaths = () => {
    const htmlPath = path.join(absPublic, "index.html");
    let htmlStat;
    try { htmlStat = fs.statSync(htmlPath); } catch { return []; }
    if (cachedList && cachedList.htmlMtime === htmlStat.mtimeMs) return cachedList.paths;
    const html = fs.readFileSync(htmlPath, "utf8");
    const paths = [];
    for (const m of html.matchAll(CSS_LINK_RE)) paths.push(m[1].replace(/^\/+/, ""));
    cachedList = { htmlMtime: htmlStat.mtimeMs, paths };
    return paths;
  };

  const getBundle = () => {
    if (cached && statTtlMs > 0 && Date.now() - cached.checkedAt < statTtlMs) return cached;
    const paths = readOrderedCssRelPaths();
    if (!paths.length) return null;
    const parts = [];
    const sigSrc = [];
    for (const rel of paths) {
      const full = path.resolve(absPublic, rel);
      if (!full.startsWith(absPublic + path.sep)) continue;
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      sigSrc.push(`${rel}:${st.size}:${Math.trunc(st.mtimeMs)}`);
      parts.push(full);
    }
    if (!parts.length) return null;
    const sig = crypto.createHash("sha1").update(sigSrc.join("|")).digest("hex").slice(0, 10);
    if (cached && cached.sig === sig) {
      cached.checkedAt = Date.now();
      return cached;
    }
    const combined = parts.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    cached = { sig, rawBuf: Buffer.from(combined, "utf8"), compressed: new Map(), checkedAt: Date.now() };
    return cached;
  };

  return {
    getSig: () => getBundle()?.sig || "",
    serve(req, res) {
      const b = getBundle();
      if (!b) return false;
      const etag = `W/"css-${b.sig}"`;
      const reqUrl = new URL(String(req?.url || "/css/app-bundle.css"), "http://127.0.0.1");
      const expectedV = appVersion ? `${appVersion}-${b.sig}` : b.sig;
      const exactImmutable = Boolean(expectedV && reqUrl.searchParams.get("v") === expectedV);
      const headers = applySecurityHeaders({
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": exactImmutable ? "public, max-age=31536000, immutable" : "no-cache",
        "CDN-Cache-Control": exactImmutable ? "public, max-age=31536000, immutable" : "no-cache",
        ETag: etag,
        Vary: "Accept-Encoding",
        ...(isHttpsRequest(req) ? { "Strict-Transport-Security": "max-age=15552000; includeSubDomains" } : {})
      });
      if (matchesIfNoneMatch(req?.headers?.["if-none-match"], etag)) {
        res.writeHead(304, headers);
        res.end();
        return true;
      }
      const acceptEncoding = req?.headers?.["accept-encoding"] || "";
      const enc = pickResponseEncoding(acceptEncoding);
      let body = b.rawBuf;
      let usedEnc = "";
      if (enc) {
        let hit = b.compressed.get(enc);
        if (!hit) {
          const out = compressBufferIfWorth(b.rawBuf, acceptEncoding);
          hit = { body: out.body, encoding: out.encoding };
          b.compressed.set(enc, hit);
        }
        body = hit.body;
        usedEnc = hit.encoding;
      }
      if (usedEnc) headers["Content-Encoding"] = usedEnc;
      headers["Content-Length"] = String(body.length);
      res.writeHead(200, headers);
      res.end(body);
      return true;
    }
  };
};

/** 校验目标文件是否在基准目录内（防止符号链接与路径穿越），对非符号链接静态路径做轻量实路径复用 */
const createSafePathResolver = () => {
  const realBaseCache = new Map();
  const safePathCache = new Map(); // resolved -> { absBase, realFile }

  const getRealBase = (absBase) => {
    let realBase = realBaseCache.get(absBase);
    if (!realBase) {
      realBase = fs.realpathSync(absBase);
      realBaseCache.set(absBase, realBase);
    }
    return realBase;
  };

  return (absBase, resolved) => {
    let lstat;
    try { lstat = fs.lstatSync(resolved); } catch { return { status: "missing" }; }
    const isLink = lstat.isSymbolicLink();
    if (!isLink) {
      if (lstat.isDirectory()) return { status: "dir" };
      const cached = safePathCache.get(resolved);
      if (cached && cached.absBase === absBase) {
        safePathCache.delete(resolved);
        safePathCache.set(resolved, cached);
        return { status: "ok", realFile: cached.realFile, stat: lstat };
      }
    }
    const stat = isLink ? fs.statSync(resolved) : lstat;
    if (stat.isDirectory()) return { status: "dir" };
    const realBase = getRealBase(absBase);
    const realFile = fs.realpathSync(resolved);
    if (!realFile.startsWith(realBase + path.sep) && realFile !== realBase) {
      return { status: "forbidden" };
    }
    if (!isLink) {
      if (safePathCache.has(resolved)) safePathCache.delete(resolved);
      safePathCache.set(resolved, { absBase, realFile });
      if (safePathCache.size > 400) safePathCache.delete(safePathCache.keys().next().value);
    }
    return { status: "ok", realFile, stat };
  };
};

/**
 * 安全静态文件服务：
 * - 校验 realpath 防止符号链接与路径穿越；
 * - 自动将 index.html 中全部 CSS 合并为 1 个内容哈希 /css/app-bundle.css，并自动注入核心启动模块 modulepreload；
 * - 为高频静态文本资源提供按 (path, mtimeMs, size, encoding) 失效的 LRU 内存压缩缓存；
 * - 代码静态资源采用 `Cache-Control: no-cache` + 弱 `ETag` 304 协商缓存；上传目录强制沙箱 CSP 隔离。
 */
export const createStaticFileHandler = ({ publicDir, uploadsDir, appVersion, sendJson }) => {
  const absPublic = path.resolve(publicDir);
  const absUploads = path.resolve(uploadsDir);
  const cssBundler = createCssBundler(absPublic, { appVersion });
  const assetCache = createStaticAssetCache();
  const preloadScanner = createModulePreloadScanner(absPublic);
  const resolveSafe = createSafePathResolver();
  const statTtlMs = process.env.NODE_ENV === "test" ? 0 : 1500;
  let bootJsMeta = null; // { sig, checkedAt }
  const htmlCache = new Map(); // key -> { rawBuf, encoded: Map<enc, { body, encoding }> }

  const getThemeBootSig = () => {
    if (bootJsMeta && statTtlMs > 0 && Date.now() - bootJsMeta.checkedAt < statTtlMs) return bootJsMeta.sig;
    try {
      const st = fs.statSync(path.join(absPublic, "theme-boot.js"));
      const sig = `${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}`;
      bootJsMeta = { sig, checkedAt: Date.now() };
      return sig;
    } catch {
      return "";
    }
  };

  const renderCachedPublicHtml = (realFile, stat, cssSig, preloadInfo, bootSig, acceptEncoding, maintLock = false) => {
    const preloadSig = preloadInfo?.sig || "";
    const key = `${realFile}:${Math.trunc(stat.mtimeMs)}:${stat.size}:${appVersion}:${cssSig}:${preloadSig}:${bootSig}:${maintLock ? "m1" : "m0"}`;
    let entry = htmlCache.get(key);
    if (!entry) {
      let html = fs.readFileSync(realFile, "utf8");
      if (maintLock) {
        html = html.replace(/<html\b/, '<html data-qs-maint="1"');
      }
      if (cssSig) {
        let injected = false;
        html = html.replace(CSS_LINK_RE, () => {
          if (injected) return "";
          injected = true;
          return `<link rel="stylesheet" href="/css/app-bundle.css?v=${appVersion}-${cssSig}">`;
        });
      } else {
        html = html.replace(/(href="\/css\/[^"]+\.css)(")/g, `$1?v=${appVersion}$2`);
      }
      if (bootSig) {
        html = html.replace(/(src="\/theme-boot\.js)(")/g, `$1?v=${appVersion}-${bootSig}$2`);
      }
      const preloadTags = preloadScanner.buildPreloadTags(appVersion, preloadInfo);
      if (preloadTags && html.includes("</head>")) {
        html = html.replace("</head>", `${preloadTags}\n</head>`);
      }
      html = html.replace(/(src="\/js\/app\.js)(")/g, `$1?v=${appVersion}$2`);
      if (htmlCache.size >= 4) htmlCache.clear();
      entry = { rawBuf: Buffer.from(html, "utf8"), encoded: new Map() };
      htmlCache.set(key, entry);
    }
    const enc = pickResponseEncoding(acceptEncoding);
    if (!enc) return { body: entry.rawBuf, encoding: "" };
    let hit = entry.encoded.get(enc);
    if (!hit) {
      hit = compressBufferIfWorth(entry.rawBuf, enc);
      entry.encoded.set(enc, hit);
    }
    return hit;
  };

  const handler = (baseDir, relPath, req, res) => {
    const absBase = path.resolve(baseDir);
    if (absBase === absPublic && relPath === "css/app-bundle.css") {
      return cssBundler.serve(req, res);
    }
    const resolved = path.resolve(absBase, relPath);
    if (!resolved.startsWith(absBase + path.sep) && resolved !== absBase) {
      return sendJson(res, 403, { code: 403, msg: "禁止访问" }), true;
    }

    const check = resolveSafe(absBase, resolved);
    if (check.status === "missing" || check.status === "dir") return false;
    if (check.status === "forbidden") {
      return sendJson(res, 403, { code: 403, msg: "禁止访问" }), true;
    }
    const { realFile, stat } = check;
    const ext = path.extname(realFile).toLowerCase();
    const isCodeAsset = CODE_EXTS.has(ext);
    const isCompressible = COMPRESSIBLE_EXTS.has(ext);
    const isPublicHtml = ext === ".html" && absBase === absPublic;
    const isSpaIndexHtml = isPublicHtml && path.basename(realFile) === "index.html";
    const isUpload = absBase === absUploads;
    if (isUpload && ![".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(ext)) {
      return sendJson(res, 403, { code: 403, msg: "附件目录仅允许访问图片资源" }), true;
    }

    const cssSig = isSpaIndexHtml ? cssBundler.getSig() : "";
    const preloadInfo = isSpaIndexHtml ? preloadScanner.getPreloadInfo() : null;
    const preloadSig = preloadInfo?.sig || "";
    const bootSig = isSpaIndexHtml ? getThemeBootSig() : "";
    const isImmutableBootJs = absBase === absPublic && relPath === "theme-boot.js" && (() => {
      const expected = `${appVersion}-${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}`;
      try { return new URL(String(req?.url || "/theme-boot.js"), "http://127.0.0.1").searchParams.get("v") === expected; }
      catch { return false; }
    })();
    const maintLock = isSpaIndexHtml && Boolean(req?._qsMaintLock);
    const etag = buildWeakEtag(stat, isSpaIndexHtml ? `${appVersion}-${cssSig}-${preloadSig}-${bootSig}-${maintLock ? "m1" : "m0"}` : "");
    const cacheCtrl = (isUpload || maintLock)
      ? "private, no-store"
      : (isImmutableBootJs ? "public, max-age=31536000, immutable" : (isCodeAsset ? "no-cache" : "public, max-age=300"));
    const STANDALONE_HTML_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'";
    const headers = applySecurityHeaders({
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": cacheCtrl,
      ETag: etag,
      ...(isCompressible ? { Vary: "Accept-Encoding" } : {}),
      ...((isUpload || maintLock) ? { "CDN-Cache-Control": "no-store" } : (isImmutableBootJs ? { "CDN-Cache-Control": "public, max-age=31536000, immutable" } : (isCodeAsset ? { "CDN-Cache-Control": "no-cache" } : {}))),
      ...(isUpload ? { "Content-Security-Policy": "default-src 'none'; sandbox" } : (isSpaIndexHtml ? { "Content-Security-Policy": SPA_CSP } : (isPublicHtml ? { "Content-Security-Policy": STANDALONE_HTML_CSP } : {}))),
      ...(isHttpsRequest(req) ? { "Strict-Transport-Security": "max-age=15552000; includeSubDomains" } : {})
    });

    if (!maintLock && matchesIfNoneMatch(req?.headers?.["if-none-match"], etag)) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }

    const acceptEncoding = req?.headers?.["accept-encoding"] || "";
    if (isSpaIndexHtml) {
      const { body, encoding } = renderCachedPublicHtml(realFile, stat, cssSig, preloadInfo, bootSig, acceptEncoding, maintLock);
      if (encoding) {
        headers["Content-Encoding"] = encoding;
        headers.Vary = mergeVaryHeader(headers.Vary, "Accept-Encoding");
      }
      headers["Content-Length"] = String(body.length);
      res.writeHead(200, headers);
      res.end(body);
      return true;
    }

    if (!isUpload) {
      const memHit = assetCache.getOrLoad(realFile, stat, ext, acceptEncoding);
      if (memHit) {
        if (memHit.encoding) {
          headers["Content-Encoding"] = memHit.encoding;
          headers.Vary = mergeVaryHeader(headers.Vary, "Accept-Encoding");
        }
        headers["Content-Length"] = String(memHit.body.length);
        res.writeHead(200, headers);
        res.end(memHit.body);
        return true;
      }
    }

    const encoding = isCompressible && stat.size >= MIN_COMPRESS_BYTES ? pickResponseEncoding(acceptEncoding) : "";
    const compressor = encoding ? createCompressStream(encoding) : null;
    if (compressor) {
      headers["Content-Encoding"] = encoding;
      headers.Vary = mergeVaryHeader(headers.Vary, "Accept-Encoding");
    } else {
      headers["Content-Length"] = String(stat.size);
    }
    res.writeHead(200, headers);
    const stream = fs.createReadStream(realFile);
    stream.on("error", () => { if (!res.writableEnded) res.destroy(); });
    if (compressor) {
      compressor.on("error", () => { if (!res.writableEnded) res.destroy(); });
      stream.pipe(compressor).pipe(res);
    } else {
      stream.pipe(res);
    }
    return true;
  };

  handler.getCacheStats = () => assetCache.getStats();
  handler.getPreloadModules = () => preloadScanner.getPreloadInfo().modules;
  return handler;
};
