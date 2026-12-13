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
import { applySecurityHeaders } from "./http-guard.mjs";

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

const buildWeakEtag = (stat, salt = "") =>
  `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}${salt ? `-${salt}` : ""}"`;

const matchesIfNoneMatch = (reqHeader, etag) => {
  const raw = String(reqHeader || "").trim();
  if (!raw) return false;
  if (raw === "*") return true;
  return raw.split(",").map((s) => s.trim()).includes(etag);
};

/**
 * 安全静态文件服务：
 * - 校验 realpath 防止符号链接与路径穿越；
 * - 代码静态资源改用 `Cache-Control: no-cache` + 弱 `ETag` 实现 304 协商缓存，兼顾刷新零旧缓存与零冗余流量；
 * - 上传目录强制追加沙箱 CSP 隔离。
 */
export const createStaticFileHandler = ({ publicDir, uploadsDir, appVersion, sendJson }) => {
  const absPublic = path.resolve(publicDir);
  const absUploads = path.resolve(uploadsDir);

  return (baseDir, relPath, req, res) => {
    const absBase = path.resolve(baseDir);
    const resolved = path.resolve(absBase, relPath);
    if (!resolved.startsWith(absBase + path.sep) && resolved !== absBase) {
      return sendJson(res, 403, { code: 403, msg: "禁止访问" }), true;
    }
    if (!fs.existsSync(resolved)) return false;
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) return false;

    const realBase = fs.realpathSync(absBase);
    const realFile = fs.realpathSync(resolved);
    if (!realFile.startsWith(realBase + path.sep) && realFile !== realBase) {
      return sendJson(res, 403, { code: 403, msg: "禁止访问" }), true;
    }

    const ext = path.extname(realFile).toLowerCase();
    const isCodeAsset = CODE_EXTS.has(ext);
    const isCompressible = COMPRESSIBLE_EXTS.has(ext);
    const isPublicHtml = ext === ".html" && absBase === absPublic;
    const isUpload = absBase === absUploads;
    const etag = buildWeakEtag(stat, isPublicHtml ? appVersion : "");
    const headers = applySecurityHeaders({
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": isUpload ? "private, no-store" : (isCodeAsset ? "no-cache" : "public, max-age=300"),
      ETag: etag,
      ...(isCompressible ? { Vary: "Accept-Encoding" } : {}),
      ...(isUpload ? { "CDN-Cache-Control": "no-store" } : (isCodeAsset ? { "CDN-Cache-Control": "no-cache" } : {})),
      ...(isUpload ? { "Content-Security-Policy": "default-src 'none'; sandbox" } : {})
    });

    if (matchesIfNoneMatch(req?.headers?.["if-none-match"], etag)) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }

    const acceptEncoding = req?.headers?.["accept-encoding"] || "";
    if (isPublicHtml) {
      const html = fs.readFileSync(realFile, "utf8")
        .replace(/(href="\/css\/[^"]+\.css)(")/g, `$1?v=${appVersion}$2`)
        .replace(/(src="\/js\/app\.js)(")/g, `$1?v=${appVersion}$2`);
      const { body, encoding } = compressBufferIfWorth(Buffer.from(html, "utf8"), acceptEncoding);
      if (encoding) {
        headers["Content-Encoding"] = encoding;
        headers.Vary = mergeVaryHeader(headers.Vary, "Accept-Encoding");
      }
      headers["Content-Length"] = String(body.length);
      res.writeHead(200, headers);
      res.end(body);
      return true;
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
};
