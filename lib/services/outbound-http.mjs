import { lookup as systemLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

const META_HOSTS = new Set(["metadata.google.internal", "metadata.goog", "0.0.0.0", "fd00:ec2::254"]);
const cleanHostname = (value) => String(value || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");

export const isPrivateOrMetaHost = (hostname) => {
  let host = cleanHostname(hostname);
  const version = isIP(host);
  if (version === 6) host = cleanHostname(new URL(`http://[${host.split("%")[0]}]`).hostname);
  if (!host || META_HOSTS.has(host)) return { meta: true, priv: true };
  if (version === 4) {
    const [a, b, c] = host.split(".").map(Number);
    const meta = (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
    const priv = a === 0 || a === 10 || a === 127 || a >= 224 || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 168 || (b === 0 && c === 0))) || (a === 198 && (b === 18 || b === 19));
    return { meta, priv: meta || priv };
  }
  if (version === 6) {
    const mapped = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mapped) {
      const hi = parseInt(mapped[1], 16);
      const lo = parseInt(mapped[2], 16);
      return isPrivateOrMetaHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const meta = /^fe[89ab][0-9a-f]:/.test(host);
    return { meta, priv: !/^[23][0-9a-f]{3}:/.test(host) };
  }
  return { meta: false, priv: host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") };
};

export class OutboundAddressError extends Error {
  constructor(code, message = "") {
    super(message || code);
    this.code = code;
  }
}

const assertAddressAllowed = (host, allowPrivate) => {
  const { meta, priv } = isPrivateOrMetaHost(host);
  if (meta || (priv && !allowPrivate)) throw new OutboundAddressError(meta ? "metadata" : "private");
};

const lookupWithSignal = async (host, lookup, signal) => {
  signal?.throwIfAborted();
  if (!signal) return lookup(host, { all: true });
  let interrupt;
  const cancelled = new Promise((_, reject) => { interrupt = () => reject(signal.reason); });
  signal.addEventListener("abort", interrupt, { once: true });
  try { return await Promise.race([lookup(host, { all: true }), cancelled]); }
  finally { signal.removeEventListener("abort", interrupt); }
};

export const resolveOutboundTarget = async (url, { allowPrivate = false, signal, lookup = systemLookup } = {}) => {
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new OutboundAddressError("invalid_url");
  }
  const host = cleanHostname(url.hostname);
  assertAddressAllowed(host, allowPrivate);
  const family = isIP(host);
  let records;
  try { records = family ? [{ address: host, family }] : await lookupWithSignal(host, lookup, signal); }
  catch { signal?.throwIfAborted(); throw new OutboundAddressError("dns"); }
  signal?.throwIfAborted();
  if (!records?.length || records.some((record) => !isIP(record.address) || record.family !== isIP(record.address))) {
    throw new OutboundAddressError("dns");
  }
  for (const { address } of records) assertAddressAllowed(address, allowPrivate);
  return { url: url.href, host, addresses: records.map(({ address, family }) => ({ address, family })) };
};

export const createVerifiedLookup = ({ host, addresses }) => (hostname, options, callback) => {
  const family = Number(options?.family) || 0;
  const allowed = cleanHostname(hostname) === host ? addresses.filter((entry) => !family || entry.family === family) : [];
  // Node.js net/tls.connect 要求自定义 lookup 异步触发回调，避免底层 socket 在挂载 error 监听前同步抛出 EADDRNOTAVAIL 崩溃
  process.nextTick(() => {
    if (!allowed.length) {
      callback(Object.assign(new Error("No verified address for outbound connection"), { code: "ENOTFOUND" }));
    } else if (options?.all) {
      callback(null, allowed);
    } else {
      callback(null, allowed[0].address, allowed[0].family);
    }
  });
};

export const fetchVerifiedTarget = async (target, init) => {
  // 保留 URL 主机名用于 HTTP Host 与 HTTPS 证书校验，实际连接只使用本次已检查地址。
  // 与 Agent 同源使用 undici 的 fetch，避免 undici 主版本与 Node 内置 fetch dispatcher 协议不匹配。
  const dispatcher = new Agent({ connect: { lookup: createVerifiedLookup(target) } });
  try {
    const response = await undiciFetch(target.url, { ...init, redirect: "error", dispatcher });
    void dispatcher.close().catch(() => {});
    return response;
  } catch (error) {
    await dispatcher.destroy().catch(() => {});
    throw error;
  }
};

/** 有界流式读取响应体，超限立即取消上游流，防止超大响应打爆进程内存 */
export const readBoundedBuffer = async (res, maxBytes = 2 * 1024 * 1024) => {
  const limit = Math.max(1024, Number(maxBytes) || 2 * 1024 * 1024);
  const cl = Number(res?.headers?.get?.("content-length") || 0);
  if (Number.isFinite(cl) && cl > limit) {
    try { await res.body?.cancel?.(); } catch {}
    throw new OutboundAddressError("body_too_large", `上游响应体超过上限 (${limit} bytes)`);
  }
  if (!res?.body || typeof res.body.getReader !== "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > limit) throw new OutboundAddressError("body_too_large", `上游响应体超过上限 (${limit} bytes)`);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        try { await reader.cancel(); } catch {}
        throw new OutboundAddressError("body_too_large", `上游响应体超过上限 (${limit} bytes)`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks, total);
};

export const readBoundedJson = async (res, maxBytes = 2 * 1024 * 1024) => {
  const buf = await readBoundedBuffer(res, maxBytes);
  return JSON.parse(buf.toString("utf8"));
};
