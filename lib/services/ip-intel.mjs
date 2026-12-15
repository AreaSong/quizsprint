import net from "node:net";
import { getDb } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";

const GEO_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const inflightLookups = new Map();

export const normalizeIp = (raw = "") => String(raw || "").trim().replace(/^::ffff:/i, "");

const ipv4ToBigInt = (ip) => {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts.reduce((acc, n) => (acc << 8n) + BigInt(n), 0n);
};

const expandIpv6ToBigInt = (rawIp) => {
  let ip = String(rawIp || "").toLowerCase().trim();
  if (ip.includes(".")) {
    const lastColon = ip.lastIndexOf(":");
    const v4 = ipv4ToBigInt(ip.slice(lastColon + 1));
    if (v4 === null) return null;
    ip = `${ip.slice(0, lastColon)}:${Number((v4 >> 16n) & 0xffffn).toString(16)}:${Number(v4 & 0xffffn).toString(16)}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (left.length + right.length > 8) return null;
  const zeros = Array(8 - left.length - right.length).fill("0");
  const full = [...left, ...zeros, ...right];
  if (full.length !== 8) return null;
  let val = 0n;
  for (const h of full) {
    if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
    val = (val << 16n) + BigInt(parseInt(h, 16));
  }
  return val;
};

/** 校验单 IP 或 CIDR 网段格式 */
export const isValidIpOrCidr = (expr = "") => {
  const s = normalizeIp(expr);
  if (!s) return false;
  const parts = s.split("/");
  if (parts.length > 2) return false;
  const [addr, prefixRaw] = parts;
  const ver = net.isIP(addr);
  if (!ver) return false;
  if (prefixRaw === undefined) return true;
  if (!/^\d{1,3}$/.test(prefixRaw)) return false;
  const p = Number(prefixRaw);
  return ver === 4 ? (p >= 0 && p <= 32) : (p >= 0 && p <= 128);
};

/** 判断 IP 是否命中指定 IP / CIDR 规则 */
export const matchIpOrCidr = (rawIp = "", ruleExpr = "") => {
  const ip = normalizeIp(rawIp);
  const expr = normalizeIp(ruleExpr);
  if (!ip || !expr) return false;
  if (expr === "*" || expr === "all") return true;
  const parts = expr.split("/");
  if (parts.length > 2) return false;
  const [base, prefixRaw] = parts;
  const ipVer = net.isIP(ip);
  const baseVer = net.isIP(base);
  if (!ipVer || ipVer !== baseVer) return ip === expr;
  const bits = ipVer === 4 ? 32 : 128;
  const prefix = prefixRaw === undefined ? bits : Number(prefixRaw);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return false;
  if (prefix === 0) return true;
  const ipNum = ipVer === 4 ? ipv4ToBigInt(ip) : expandIpv6ToBigInt(ip);
  const baseNum = ipVer === 4 ? ipv4ToBigInt(base) : expandIpv6ToBigInt(base);
  if (ipNum === null || baseNum === null) return false;
  const shift = BigInt(bits - prefix);
  return (ipNum >> shift) === (baseNum >> shift);
};

const NET_LABELS = {
  loopback: "本机回环",
  private: "局域网私网",
  cgnat: "运营商内网",
  link_local: "链路本地",
  reserved: "保留地址",
  public: "公网",
  unknown: "未知网络"
};

/** 精细识别 IPv4/IPv6 与公网/私网/回环/CGNAT 属性 */
export const classifyIpNetwork = (rawIp = "", req = null) => {
  const ip = normalizeIp(rawIp);
  const ver = net.isIP(ip);
  const ipVersion = ver === 4 ? "IPv4" : (ver === 6 ? "IPv6" : "unknown");
  const xff = String(req?.headers?.["x-forwarded-for"] || "").split(",").map((s) => normalizeIp(s)).filter(Boolean);
  const hasCf = Boolean(req?.headers?.["cf-connecting-ip"]);
  const proxyChain = xff.length > 1 ? xff.slice(0, 4) : (hasCf ? [ip, "Cloudflare"] : []);

  let netType = "public";
  if (!ip || ip === "unknown" || !ver) {
    netType = ip === "localhost" ? "loopback" : "unknown";
  } else if (ip === "127.0.0.1" || ip === "::1") {
    netType = "loopback";
  } else if (ver === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 127) netType = "loopback";
    else if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) netType = "private";
    else if (a === 100 && b >= 64 && b <= 127) netType = "cgnat";
    else if (a === 169 && b === 254) netType = "link_local";
    else if (a === 0 || a >= 224) netType = "reserved";
  } else {
    const low = ip.toLowerCase();
    if (low === "::1") netType = "loopback";
    else if (low.startsWith("fc") || low.startsWith("fd")) netType = "private";
    else if (low.startsWith("fe80:")) netType = "link_local";
  }

  const netLabel = NET_LABELS[netType] || "公网";
  const localLabel = netType === "public" ? "" : `${netLabel} (${ipVersion === "unknown" ? "本地" : ipVersion})`;
  return { ip: ip || "unknown", ipVersion, netType, netLabel, localLabel, hasProxyHeader: Boolean(hasCf || xff.length), proxyChain };
};

const ISP_MAP = [
  [/china\s*mobile|cmcc|cmnet|移动/i, "中国移动"],
  [/china\s*unicom|cnc\s*group|china169|cucc|联通/i, "中国联通"],
  [/china\s*telecom|chinanet|chinatelecom|ctcc|电信/i, "中国电信"],
  [/cernet|education|教育网|大学/i, "教育网"],
  [/cbn|broadcast|广电/i, "中国广电"],
  [/tietong|铁通/i, "中国铁通"],
  [/dr\.peng|great\s*wall|长城宽带|鹏博士/i, "长城宽带"],
  [/alibaba|aliyun|阿里云/i, "阿里云"],
  [/tencent|腾讯云/i, "腾讯云"],
  [/huawei\s*cloud|华为云/i, "华为云"],
  [/cloudflare/i, "Cloudflare"],
  [/amazon|aws/i, "AWS 云"],
  [/google\s*cloud|google\s*llc/i, "Google 云"],
  [/microsoft|azure/i, "Azure 云"],
  [/digitalocean|vultr|linode|akamai|ovh|hetzner|choopa|oracle\s*cloud/i, "海外云机房"]
];

const PROXY_ISP_RE = /阿里云|腾讯云|华为云|Cloudflare|AWS|Google 云|Azure|海外云机房|hosting|datacenter|vps|proxy|vpn|server|cloud/i;

export const normalizeIspName = (raw = "") => {
  const s = String(raw || "").trim();
  if (!s) return "";
  for (const [re, cn] of ISP_MAP) {
    if (re.test(s)) return cn;
  }
  return s.slice(0, 28);
};

export const isLikelyProxyIsp = (isp = "", org = "", hostingFlag = false) =>
  Boolean(hostingFlag || PROXY_ISP_RE.test(`${isp} ${org}`));

export const formatGeoLabel = ({ country = "", region = "", city = "", isp = "" } = {}) => {
  const clean = (v) => String(v || "").replace(/^(中国|China)$/i, "中国").trim();
  const area = [clean(country), clean(region), clean(city)]
    .filter((x, i, arr) => x && x !== "0" && x !== "内网IP" && arr.indexOf(x) === i)
    .join(" ");
  const cnIsp = normalizeIspName(isp);
  if (area && cnIsp) return `${area} · ${cnIsp}`.slice(0, 88);
  return (area || cnIsp || "公网 IP").slice(0, 88);
};

/** 读取 Cloudflare 反代注入的地理头作为即时首帧兜底 */
export const extractCloudflareGeoHint = (req) => {
  const country = String(req?.headers?.["cf-ipcountry"] || "").trim();
  const region = String(req?.headers?.["cf-region"] || "").trim();
  const city = String(req?.headers?.["cf-ipcity"] || "").trim();
  if (!country || country === "XX" || country === "T1") return null;
  const cnCountry = country.toUpperCase() === "CN" ? "中国" : country.toUpperCase();
  return {
    country: cnCountry, region, city, isp: "", org: "", isProxy: false,
    label: formatGeoLabel({ country: cnCountry, region, city }),
    source: "cf-header"
  };
};

export const getCachedGeo = (dataDir, ip) => {
  const clean = normalizeIp(ip);
  if (!clean) return null;
  try {
    const row = getDb(dataDir).prepare("SELECT * FROM ip_geo_cache WHERE ip = ?").get(clean);
    if (!row || Number(row.expires_at || 0) <= Date.now()) return null;
    return {
      ip: row.ip, ipVersion: row.ip_version, netType: row.net_type,
      country: row.country, region: row.region, city: row.city,
      isp: row.isp, org: row.org, isProxy: Boolean(row.is_proxy),
      label: row.label, source: row.source
    };
  } catch {
    return null;
  }
};

const saveGeoCache = (dataDir, ip, info, netInfo) => {
  try {
    getDb(dataDir).prepare(`
      INSERT INTO ip_geo_cache (ip, ip_version, net_type, country, region, city, isp, org, is_proxy, label, source, updated_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ip) DO UPDATE SET
        ip_version = excluded.ip_version, net_type = excluded.net_type, country = excluded.country,
        region = excluded.region, city = excluded.city, isp = excluded.isp, org = excluded.org,
        is_proxy = excluded.is_proxy, label = excluded.label, source = excluded.source,
        updated_at = excluded.updated_at, expires_at = excluded.expires_at
    `).run(
      ip, netInfo.ipVersion, netInfo.netType,
      String(info.country || "").slice(0, 32), String(info.region || "").slice(0, 32),
      String(info.city || "").slice(0, 32), String(info.isp || "").slice(0, 40),
      String(info.org || "").slice(0, 60), info.isProxy ? 1 : 0,
      String(info.label || "公网 IP").slice(0, 88), String(info.source || ""),
      shanghaiNowIso(), Date.now() + GEO_CACHE_TTL_MS
    );
  } catch { /* ignore */ }
};

const fetchIp9 = async (ip) => {
  const r = await fetch(`https://ip9.com.cn/get?ip=${encodeURIComponent(ip)}`, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) return null;
  const j = await r.json();
  const d = j?.data;
  if (!d || (!d.country && !d.prov && !d.city)) return null;
  const isp = normalizeIspName(d.isp || "");
  return {
    country: d.country || "", region: d.prov || "", city: d.city || "",
    isp, org: d.isp || "", isProxy: isLikelyProxyIsp(isp, d.isp || ""),
    label: formatGeoLabel({ country: d.country, region: d.prov, city: d.city, isp }),
    source: "ip9"
  };
};

const fetchPconline = async (ip) => {
  if (net.isIP(ip) !== 4) return null;
  const r = await fetch(`https://whois.pconline.com.cn/ipJson.jsp?ip=${encodeURIComponent(ip)}&json=true`, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  let text = "";
  try { text = new TextDecoder("gbk").decode(buf); } catch { text = buf.toString("utf8"); }
  const d = JSON.parse(text.trim());
  if (!d || d.err) return null;
  const rawAddr = String(d.addr || "").trim();
  const ispPart = rawAddr.split(/\s+/).slice(-1)[0] || "";
  const isp = normalizeIspName(ispPart);
  const country = d.pro ? "中国" : "";
  return {
    country, region: d.pro || "", city: d.city || "",
    isp, org: rawAddr, isProxy: isLikelyProxyIsp(isp, rawAddr),
    label: formatGeoLabel({ country, region: d.pro, city: d.city, isp }),
    source: "pconline"
  };
};

const fetchIpApi = async (ip) => {
  const r = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?lang=zh-CN&fields=status,country,regionName,city,isp,org,hosting,proxy`, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) return null;
  const d = await r.json();
  if (!d || d.status !== "success") return null;
  const isp = normalizeIspName(d.isp || d.org || "");
  return {
    country: d.country || "", region: d.regionName || "", city: d.city || "",
    isp, org: d.org || d.isp || "",
    isProxy: isLikelyProxyIsp(isp, d.org || "", Boolean(d.hosting || d.proxy)),
    label: formatGeoLabel({ country: d.country, region: d.regionName, city: d.city, isp }),
    source: "ip-api"
  };
};

/** 多源融合在线查询（优先国内高精度源，自动回退） */
export const lookupIpGeoOnline = async (dataDir, rawIp) => {
  const netInfo = classifyIpNetwork(rawIp);
  if (netInfo.netType !== "public") {
    return { ...netInfo, label: netInfo.localLabel, isp: "", isProxy: false, source: "local" };
  }
  const cached = getCachedGeo(dataDir, netInfo.ip);
  if (cached) return cached;
  if (process.env.NODE_ENV === "test" || process.env.IP_GEO_DISABLED === "1") return null;
  if (inflightLookups.has(netInfo.ip)) return inflightLookups.get(netInfo.ip);

  const task = (async () => {
    for (const fn of [fetchIp9, fetchPconline, fetchIpApi]) {
      try {
        const res = await fn(netInfo.ip);
        if (res?.label && res.label !== "公网 IP") {
          saveGeoCache(dataDir, netInfo.ip, res, netInfo);
          return { ...netInfo, ...res };
        }
      } catch { /* 自动回退下一数据源 */ }
    }
    return null;
  })().finally(() => inflightLookups.delete(netInfo.ip));

  inflightLookups.set(netInfo.ip, task);
  return task;
};

/** 异步解析并回填登录日志与会话表中的归属地与代理标记 */
export const enrichIpGeoAsync = (dataDir, rawIp, { logRowId = "", sessionId = "", onEnriched = null } = {}) => {
  lookupIpGeoOnline(dataDir, rawIp).then((info) => {
    if (!info?.label) return;
    try {
      const db = getDb(dataDir);
      if (logRowId) {
        db.prepare("UPDATE login_logs SET location = ? WHERE id = ?").run(info.label, logRowId);
        if (info.isProxy) {
          const cur = db.prepare("SELECT risk_flags_json FROM login_logs WHERE id = ?").get(logRowId);
          const flags = JSON.parse(cur?.risk_flags_json || "[]");
          if (!flags.includes("机房/代理IP")) {
            flags.push("机房/代理IP");
            db.prepare("UPDATE login_logs SET risk_flags_json = ? WHERE id = ?").run(JSON.stringify(flags), logRowId);
          }
        }
      }
      if (sessionId) {
        db.prepare("UPDATE user_sessions SET location = ? WHERE id = ?").run(info.label, sessionId);
      }
      if (typeof onEnriched === "function") onEnriched(info);
    } catch { /* ignore */ }
  }).catch(() => {});
};

/** 一键补查历史记录中停留在“公网 IP / 未知”的 IP 归属地 */
export const backfillMissingIpGeo = async (dataDir, limit = 30) => {
  const db = getDb(dataDir);
  const rows = db.prepare(`
    SELECT DISTINCT ip FROM login_logs
    WHERE ip != '' AND (location = '' OR location = '公网 IP' OR location = '未知')
    ORDER BY created_at DESC LIMIT ?
  `).all(Math.min(60, Math.max(1, Number(limit || 30))));

  let resolved = 0;
  let updatedRows = 0;
  for (const r of rows) {
    const netInfo = classifyIpNetwork(r.ip);
    const label = netInfo.netType !== "public"
      ? netInfo.localLabel
      : (await lookupIpGeoOnline(dataDir, r.ip))?.label;
    if (label && label !== "公网 IP") {
      resolved += 1;
      const u = db.prepare("UPDATE login_logs SET location = ?, ip_version = ?, net_type = ? WHERE ip = ? AND (location = '' OR location = '公网 IP' OR location = '未知')")
        .run(label, netInfo.ipVersion, netInfo.netType, r.ip);
      updatedRows += Number(u.changes || 0);
      db.prepare("UPDATE user_sessions SET location = ? WHERE ip = ? AND (location = '' OR location = '公网 IP')").run(label, r.ip);
    }
  }
  return { ok: true, checkedIps: rows.length, resolvedIps: resolved, updatedRows };
};
