/**
 * 内置三栏使用文档中心后端路由：
 * - GET /api/docs/tree：按当前角色三级权限（public / scoped_admin / super_admin）返回过滤后的目录树与搜索索引
 * - GET /api/docs/page：白名单校验 + 路径穿越防护 + 角色强隔离读取单篇 Markdown 文档
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRouter } from "../core/router.mjs";
import { requireSuperAdminMw } from "../core/route-guards.mjs";
import { getDb, withTx } from "../core/db.mjs";
import { applySecurityHeaders, createRateLimiter, getClientIp } from "../core/http-guard.mjs";
import { buildAuthEtagScope, matchesIfNoneMatch, sendJsonCached } from "../core/http-etag.mjs";
import { formatShanghaiDateTime } from "../core/shanghai-time.mjs";
import { getActorContext } from "../services/org-auth.mjs";

const DEFAULT_MANUAL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/manual");
const VALID_ROLES = new Set(["public", "scoped_admin", "super_admin"]);
const SLUG_RE = /^[a-z0-9][a-z0-9/_-]{0,120}$/;
const ASSET_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,80}\.(?:webp|png|jpg)$/;
const ASSET_MIME = { ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg" };

const canAccessRole = (role, actor) => {
  if (role === "public") return true;
  if (role === "scoped_admin") return Boolean(actor?.isSuperAdmin || actor?.isOrgManager);
  if (role === "super_admin") return Boolean(actor?.isSuperAdmin);
  return false;
};

const getActorRoleTier = (actor) => {
  if (actor?.isSuperAdmin) return "super_admin";
  if (actor?.isOrgManager) return "scoped_admin";
  return "public";
};

const stripMarkdownForIndex = (md) => String(md || "")
  .replace(/```[\s\S]*?```/g, " ")
  .replace(/`([^`]+)`/g, "$1")
  .replace(/^::shot\[[^\]]+\]\s*$/gim, " ")
  .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
  .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
  .replace(/^>\s*\[!(?:TIP|NOTE|IMPORTANT|WARNING|CAUTION)\]\s*/gim, "")
  .replace(/^[#>*\-\d.\s|]+/gm, " ")
  .replace(/\*\*([^*]+)\*\*/g, "$1")
  .replace(/\s+/g, " ")
  .trim();

const extractHeadings = (md) => {
  const out = [];
  let inCode = false;
  for (const line of String(md || "").split(/\r?\n/)) {
    if (line.trim().startsWith("```")) { inCode = !inCode; continue; }
    if (inCode) continue;
    const m = line.match(/^(#{2,3})\s+(.+)$/);
    if (m) out.push(m[2].replace(/[`*]/g, "").trim());
  }
  return out;
};

const manifestCache = new Map(); // manifestPath -> { sig, parsed }

const loadManifest = (baseDir) => {
  const manifestPath = path.join(baseDir, "manifest.json");
  let st;
  try { st = fs.statSync(manifestPath); } catch { return { sections: [], pages: new Map(), assets: new Map() }; }
  const sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;
  const hit = manifestCache.get(manifestPath);
  if (hit && hit.sig === sig) return hit.parsed;
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const sections = [];
  const pages = new Map();
  const assets = new Map();
  for (const [id, roleVal] of Object.entries(raw.assets || {})) {
    const cleanId = String(id || "").trim();
    if (/^[a-z0-9][a-z0-9_-]{0,80}$/.test(cleanId)) {
      assets.set(cleanId, VALID_ROLES.has(roleVal) ? roleVal : "public");
    }
  }
  for (const sec of Array.isArray(raw.sections) ? raw.sections : []) {
    const secRole = VALID_ROLES.has(sec.role) ? sec.role : "public";
    const secPages = [];
    for (const pg of Array.isArray(sec.pages) ? sec.pages : []) {
      const slug = String(pg.slug || "").trim();
      const file = String(pg.file || "").trim();
      if (!SLUG_RE.test(slug) || !file || file.includes("..")) continue;
      const role = VALID_ROLES.has(pg.role) ? pg.role : secRole;
      const entry = {
        slug,
        title: String(pg.title || slug),
        summary: String(pg.summary || ""),
        file,
        role,
        sectionId: String(sec.id || ""),
        sectionTitle: String(sec.title || "")
      };
      secPages.push(entry);
      pages.set(slug, entry);
    }
    sections.push({
      id: String(sec.id || ""),
      title: String(sec.title || ""),
      badge: String(sec.badge || ""),
      role: secRole,
      pages: secPages
    });
  }
  const parsed = { sections, pages, assets };
  if (manifestCache.size > 16) manifestCache.delete(manifestCache.keys().next().value);
  manifestCache.set(manifestPath, { sig, parsed });
  return parsed;
};

const docFileCache = new Map(); // abs -> { sig, content, updatedAt, wordCount, readMinutes }

const readDocFileSafe = (baseDir, entry) => {
  const resolvedBase = path.resolve(baseDir);
  const abs = path.resolve(resolvedBase, entry.file);
  if (!abs.startsWith(`${resolvedBase}${path.sep}`)) return null;
  let stat;
  try { stat = fs.statSync(abs); } catch { return null; }
  if (!stat.isFile()) return null;
  const sig = `${Math.trunc(stat.mtimeMs)}:${stat.size}`;
  const hit = docFileCache.get(abs);
  if (hit && hit.sig === sig) return hit;
  const content = fs.readFileSync(abs, "utf8");
  const plain = stripMarkdownForIndex(content);
  const wordCount = plain.length;
  const parsed = {
    sig,
    content,
    updatedAt: formatShanghaiDateTime(stat.mtime),
    wordCount,
    readMinutes: Math.max(1, Math.round(wordCount / 380))
  };
  if (docFileCache.size > 128) docFileCache.delete(docFileCache.keys().next().value);
  docFileCache.set(abs, parsed);
  return parsed;
};

const buildDocPageObj = (baseDir, entry, orderedPages) => {
  const fileData = readDocFileSafe(baseDir, entry);
  if (!fileData) return null;
  const idx = orderedPages.findIndex((p) => p.slug === entry.slug);
  const prev = idx > 0 ? { slug: orderedPages[idx - 1].slug, title: orderedPages[idx - 1].title, sectionTitle: orderedPages[idx - 1].sectionTitle } : null;
  const next = idx >= 0 && idx < orderedPages.length - 1 ? { slug: orderedPages[idx + 1].slug, title: orderedPages[idx + 1].title, sectionTitle: orderedPages[idx + 1].sectionTitle } : null;
  return {
    slug: entry.slug,
    title: entry.title,
    summary: entry.summary,
    sectionId: entry.sectionId,
    sectionTitle: entry.sectionTitle,
    role: entry.role,
    updatedAt: fileData.updatedAt,
    wordCount: fileData.wordCount,
    readMinutes: fileData.readMinutes,
    content: fileData.content,
    prev,
    next
  };
};

const buildVisibleState = (baseDir, actor) => {
  const { sections, pages } = loadManifest(baseDir);
  const visibleSections = [];
  const orderedPages = [];
  for (const sec of sections) {
    const allowedPages = sec.pages.filter((p) => canAccessRole(p.role, actor));
    if (!allowedPages.length) continue;
    visibleSections.push({
      id: sec.id,
      title: sec.title,
      badge: sec.badge,
      role: sec.role,
      pages: allowedPages.map(({ slug, title, summary, role }) => ({ slug, title, summary, role }))
    });
    orderedPages.push(...allowedPages);
  }
  return { pages, visibleSections, orderedPages };
};

const router = createRouter();

const docsTreeCache = new Map(); // `${baseDir}|${roleTier}` -> { sig, checkedAt, payload, defaultPage }
const DOCS_TREE_STAT_TTL = () => (process.env.NODE_ENV === "test" ? 0 : 1500);

const buildDocsTreeCached = (baseDir, actor, { withDefault = false } = {}) => {
  const roleTier = getActorRoleTier(actor);
  const resolvedBase = path.resolve(baseDir);
  const cacheKey = `${resolvedBase}|${roleTier}`;
  const hit = docsTreeCache.get(cacheKey);
  const ttl = DOCS_TREE_STAT_TTL();
  if (hit && ttl > 0 && Date.now() - hit.checkedAt < ttl) {
    return { roleTier, payload: withDefault && hit.defaultPage ? { ...hit.payload, defaultPage: hit.defaultPage } : hit.payload };
  }
  const manifestPath = path.join(resolvedBase, "manifest.json");
  const manifestMtime = fs.existsSync(manifestPath) ? Math.trunc(fs.statSync(manifestPath).mtimeMs) : 0;
  const { visibleSections, orderedPages } = buildVisibleState(resolvedBase, actor);
  const sigParts = [roleTier, manifestMtime];
  for (const entry of orderedPages) {
    const abs = path.resolve(resolvedBase, entry.file);
    if (abs.startsWith(`${resolvedBase}${path.sep}`) && fs.existsSync(abs)) {
      const st = fs.statSync(abs);
      sigParts.push(`${entry.slug}:${st.size}:${Math.trunc(st.mtimeMs)}`);
    }
  }
  const sig = sigParts.join("|");
  if (hit && hit.sig === sig) {
    hit.checkedAt = Date.now();
    return { roleTier, payload: withDefault && hit.defaultPage ? { ...hit.payload, defaultPage: hit.defaultPage } : hit.payload };
  }
  const searchIndex = orderedPages.map((entry) => {
    const fileData = readDocFileSafe(resolvedBase, entry);
    const content = fileData?.content || "";
    return {
      slug: entry.slug,
      title: entry.title,
      sectionTitle: entry.sectionTitle,
      role: entry.role,
      summary: entry.summary,
      headings: extractHeadings(content),
      plainText: stripMarkdownForIndex(content).slice(0, 6000)
    };
  });
  const defaultEntry = orderedPages[0] || null;
  const defaultPage = defaultEntry ? buildDocPageObj(resolvedBase, defaultEntry, orderedPages) : null;
  const payload = {
    code: 0,
    roleTier,
    defaultSlug: defaultEntry?.slug || "",
    sections: visibleSections,
    searchIndex
  };
  docsTreeCache.set(cacheKey, { sig, checkedAt: Date.now(), payload, defaultPage });
  return { roleTier, payload: withDefault && defaultPage ? { ...payload, defaultPage } : payload };
};

const readDocsVotesMap = (dataDir) => {
  try {
    const row = getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = 'docs_votes'").get();
    const parsed = row?.value_json ? JSON.parse(row.value_json) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
};

const mutateDocsVote = (dataDir, slug, vote, prevVote) => {
  const db = getDb(dataDir);
  return withTx(db, () => {
    const map = readDocsVotesMap(dataDir);
    const cur = map[slug] && typeof map[slug] === "object" ? map[slug] : { up: 0, down: 0 };
    const next = { up: Math.max(0, Number(cur.up) || 0), down: Math.max(0, Number(cur.down) || 0) };
    if (prevVote === "up" && vote !== "up") next.up = Math.max(0, next.up - 1);
    if (prevVote === "down" && vote !== "down") next.down = Math.max(0, next.down - 1);
    if (prevVote !== vote) {
      if (vote === "up") next.up += 1;
      else if (vote === "down") next.down += 1;
    }
    map[slug] = next;
    db.prepare(`
      INSERT INTO kv_store (key, value_json) VALUES ('docs_votes', ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
    `).run(JSON.stringify(map));
    return next;
  });
};

const docsVoteLimiter = createRateLimiter({ max: 20, windowMs: 60 * 1000 });

router.get("/api/docs/tree", (rc) => {
  const baseDir = rc.docsDir || DEFAULT_MANUAL_DIR;
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const withDefault = rc.url.searchParams.get("withDefault") === "1";
  const { roleTier, payload } = buildDocsTreeCached(baseDir, actor, { withDefault });
  const isAdmin = Boolean(actor?.isSuperAdmin || actor?.isOrgManager);
  if (isAdmin && withDefault && payload.defaultPage) {
    const votes = readDocsVotesMap(rc.dataDir);
    const st = votes[payload.defaultPage.slug] || { up: 0, down: 0 };
    return rc.sendJson(rc.res, 200, { ...payload, defaultPage: { ...payload.defaultPage, voteStats: { up: Number(st.up) || 0, down: Number(st.down) || 0 } } });
  }
  const scopeKey = buildAuthEtagScope({ role: roleTier, isSuperAdmin: actor.isSuperAdmin, isOrgManager: actor.isOrgManager, extra: `docs:tree:${withDefault ? 1 : 0}` });
  sendJsonCached(rc.req, rc.res, payload, { scopeKey, fallbackSendJson: rc.sendJson });
});

router.get("/api/docs/page", (rc) => {
  const baseDir = rc.docsDir || DEFAULT_MANUAL_DIR;
  const slug = String(rc.url.searchParams.get("slug") || "").trim();
  if (!slug || !SLUG_RE.test(slug) || slug.includes("..")) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "无效的文档路径参数" });
  }
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const roleTier = getActorRoleTier(actor);
  const { pages, orderedPages } = buildVisibleState(baseDir, actor);
  const entry = pages.get(slug);
  if (!entry) {
    return rc.sendJson(rc.res, 404, { code: 404, msg: "未找到对应文档章节" });
  }
  if (!canAccessRole(entry.role, actor)) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "当前账号权限不足，无法查阅该管理或内部技术文档" });
  }
  const page = buildDocPageObj(baseDir, entry, orderedPages);
  if (!page) {
    return rc.sendJson(rc.res, 404, { code: 404, msg: "文档内容暂不可用" });
  }
  const isAdmin = Boolean(actor?.isSuperAdmin || actor?.isOrgManager);
  if (isAdmin) {
    const st = readDocsVotesMap(rc.dataDir)[slug] || { up: 0, down: 0 };
    return rc.sendJson(rc.res, 200, { code: 0, page: { ...page, voteStats: { up: Number(st.up) || 0, down: Number(st.down) || 0 } } });
  }
  const payload = { code: 0, page };
  const scopeKey = buildAuthEtagScope({ role: roleTier, isSuperAdmin: actor.isSuperAdmin, isOrgManager: actor.isOrgManager, extra: `docs:page:${slug}` });
  sendJsonCached(rc.req, rc.res, payload, { scopeKey, fallbackSendJson: rc.sendJson });
});

router.post("/api/docs/vote", async (rc) => {
  const ip = getClientIp(rc.req);
  if (!docsVoteLimiter.check(ip).allowed) return rc.sendJson(rc.res, 429, { code: 429, msg: "操作过于频繁，请稍后再试" });
  const body = await rc.readBody(rc.req);
  const slug = String(body?.slug || "").trim();
  const vote = body?.vote === "up" ? "up" : (body?.vote === "down" ? "down" : "");
  const prevVote = body?.prevVote === "up" ? "up" : (body?.prevVote === "down" ? "down" : "");
  if (!slug || !SLUG_RE.test(slug) || !vote) return rc.sendJson(rc.res, 400, { code: 400, msg: "无效的评价参数" });
  const baseDir = rc.docsDir || DEFAULT_MANUAL_DIR;
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  const entry = loadManifest(baseDir).pages.get(slug);
  if (!entry || !canAccessRole(entry.role, actor)) return rc.sendJson(rc.res, 404, { code: 404, msg: "未找到对应文档" });
  const stats = mutateDocsVote(rc.dataDir, slug, vote, prevVote);
  const isAdmin = Boolean(actor?.isSuperAdmin || actor?.isOrgManager);
  rc.sendJson(rc.res, 200, { code: 0, ok: true, ...(isAdmin ? { stats } : {}) });
});

router.get("/api/admin/docs/stats", requireSuperAdminMw, (rc) => {
  const baseDir = rc.docsDir || DEFAULT_MANUAL_DIR;
  const { sections } = loadManifest(baseDir);
  const votes = readDocsVotesMap(rc.dataDir);
  const items = [];
  let totalUp = 0;
  let totalDown = 0;
  for (const sec of sections) {
    for (const pg of sec.pages) {
      const st = votes[pg.slug] || { up: 0, down: 0 };
      const up = Math.max(0, Number(st.up) || 0);
      const down = Math.max(0, Number(st.down) || 0);
      const total = up + down;
      const rate = total ? Math.round((up / total) * 100) : null;
      totalUp += up;
      totalDown += down;
      const fileData = readDocFileSafe(baseDir, pg);
      items.push({
        slug: pg.slug,
        title: pg.title,
        sectionTitle: sec.title,
        role: pg.role,
        up,
        down,
        total,
        rate,
        updatedAt: fileData?.updatedAt || ""
      });
    }
  }
  items.sort((a, b) => (b.down - a.down) || ((a.rate ?? 101) - (b.rate ?? 101)) || (b.total - a.total));
  const totalVotes = totalUp + totalDown;
  rc.sendJson(rc.res, 200, {
    code: 0,
    summary: {
      totalDocs: items.length,
      totalUp,
      totalDown,
      avgRate: totalVotes ? Math.round((totalUp / totalVotes) * 100) : null
    },
    items
  });
});

router.post("/api/admin/docs/votes/reset", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const slug = String(body?.slug || "").trim();
  const db = getDb(rc.dataDir);
  withTx(db, () => {
    const map = slug && slug !== "*" ? readDocsVotesMap(rc.dataDir) : {};
    if (slug && slug !== "*") delete map[slug];
    db.prepare(`
      INSERT INTO kv_store (key, value_json) VALUES ('docs_votes', ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
    `).run(JSON.stringify(map));
  });
  rc.audit?.("docs.votes_reset", slug && slug !== "*" ? slug : "全部文档", slug && slug !== "*" ? `重置单篇文档满意度计数 (${slug})` : "清空全部使用文档满意度计数");
  rc.sendJson(rc.res, 200, { code: 0, ok: true });
});

const docAssetRealBaseCache = new Map();

router.get("/api/docs/asset/:theme/:name", (rc) => {
  const baseDir = rc.docsDir || DEFAULT_MANUAL_DIR;
  const theme = String(rc.params.theme || "").trim();
  const name = String(rc.params.name || "").trim();
  if ((theme !== "light" && theme !== "dark") || !ASSET_NAME_RE.test(name)) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "无效的文档配图路径" });
  }
  const { assets } = loadManifest(baseDir);
  const id = name.replace(/\.(?:webp|png|jpg)$/, "");
  const role = assets.get(id);
  if (!role) return rc.sendJson(rc.res, 404, { code: 404, msg: "未找到对应文档配图" });
  const actor = getActorContext(rc.req, rc.userStore, rc.dataDir);
  if (!canAccessRole(role, actor)) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "当前账号权限不足，无法查看该管理文档配图" });
  }
  const resolvedAssets = path.resolve(baseDir, "assets", theme);
  const abs = path.resolve(resolvedAssets, name);
  if (!abs.startsWith(`${resolvedAssets}${path.sep}`)) {
    return rc.sendJson(rc.res, 404, { code: 404, msg: "文档配图文件暂不可用" });
  }
  let stat;
  try { stat = fs.lstatSync(abs); } catch { return rc.sendJson(rc.res, 404, { code: 404, msg: "文档配图文件暂不可用" }); }
  let realBase = docAssetRealBaseCache.get(resolvedAssets);
  if (!realBase) {
    realBase = fs.realpathSync(resolvedAssets);
    if (docAssetRealBaseCache.size > 16) docAssetRealBaseCache.delete(docAssetRealBaseCache.keys().next().value);
    docAssetRealBaseCache.set(resolvedAssets, realBase);
  }
  let realAbs;
  let fileStat;
  try {
    realAbs = stat.isSymbolicLink() ? fs.realpathSync(abs) : path.join(realBase, name);
    fileStat = stat.isSymbolicLink() ? fs.statSync(realAbs) : stat;
  } catch {
    return rc.sendJson(rc.res, 404, { code: 404, msg: "文档配图文件暂不可用" });
  }
  if (!realAbs.startsWith(`${realBase}${path.sep}`)) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "禁止访问越界路径" });
  }
  const isPublic = role === "public";
  const etag = isPublic ? `W/"da-${fileStat.size.toString(16)}-${Math.trunc(fileStat.mtimeMs).toString(16)}"` : "";
  const ext = path.extname(name).toLowerCase();
  const baseHeaders = applySecurityHeaders({
    "Content-Type": ASSET_MIME[ext] || "image/webp",
    "Cache-Control": isPublic ? "public, max-age=600" : "private, no-store",
    ...(etag ? { ETag: etag } : {}),
    Vary: "Cookie, Authorization, X-API-Key",
    "Content-Security-Policy": "default-src 'none'; sandbox"
  });
  if (etag && matchesIfNoneMatch(rc.req?.headers?.["if-none-match"], etag)) {
    rc.res.writeHead(304, baseHeaders);
    rc.res.end();
    return;
  }
  const buf = fs.readFileSync(realAbs);
  rc.res.writeHead(200, { ...baseHeaders, "Content-Length": String(buf.length) });
  rc.res.end(buf);
});

export const listRoutes = () => router.listRoutes();
export const handle = (req, res, url, ctx) => router.handle(req, res, url, ctx);
