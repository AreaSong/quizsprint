import zlib from "node:zlib";

export const MIN_COMPRESS_BYTES = 1024;
export const COMPRESSIBLE_EXTS = new Set([".html", ".css", ".js", ".mjs", ".json", ".svg"]);

const parseQuality = (part) => {
  const match = part.match(/;\s*q\s*=\s*([0-9.]+)/i);
  if (!match) return 1;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : 0;
};

/** 按客户端 Accept-Encoding 协商响应压缩算法（优先 br，其次 gzip；HTTP_COMPRESSION=0 时关闭） */
export const pickResponseEncoding = (acceptEncodingHeader = "") => {
  if (process.env.HTTP_COMPRESSION === "0") return "";
  const raw = String(acceptEncodingHeader || "").toLowerCase();
  if (!raw) return "";
  let brQ = 0;
  let gzipQ = 0;
  for (const token of raw.split(",")) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const name = trimmed.split(";")[0].trim();
    const q = parseQuality(trimmed);
    if (name === "br") brQ = Math.max(brQ, q);
    else if (name === "gzip") gzipQ = Math.max(gzipQ, q);
  }
  if (brQ > 0 && brQ >= gzipQ) return "br";
  if (gzipQ > 0) return "gzip";
  if (brQ > 0) return "br";
  return "";
};

/** 合并 Vary 响应头，确保不覆盖既有 Origin 等字段且不重复 */
export const mergeVaryHeader = (existing = "", token = "Accept-Encoding") => {
  const items = String(existing || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!items.some((s) => s.toLowerCase() === token.toLowerCase())) items.push(token);
  return items.join(", ");
};

/** 对内存缓冲按协商算法执行压缩；小响应或压缩无收益时回退原文 */
export const compressBufferIfWorth = (rawBuf, acceptEncodingHeader = "") => {
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(String(rawBuf || ""), "utf8");
  const encoding = pickResponseEncoding(acceptEncodingHeader);
  if (!encoding || buf.length < MIN_COMPRESS_BYTES) {
    return { body: buf, encoding: "" };
  }
  const compressed = encoding === "br"
    ? zlib.brotliCompressSync(buf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 }
    })
    : zlib.gzipSync(buf, { level: 6 });
  if (compressed.length >= buf.length) {
    return { body: buf, encoding: "" };
  }
  return { body: compressed, encoding };
};

/** 为可压缩静态文本文件创建流式压缩转换器 */
export const createCompressStream = (encoding) => {
  if (encoding === "br") {
    return zlib.createBrotliCompress({
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 }
    });
  }
  if (encoding === "gzip") {
    return zlib.createGzip({ level: 6 });
  }
  return null;
};
