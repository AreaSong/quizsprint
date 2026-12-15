import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { requireLoggedInMw, requireOrgActorMw, requireSuperAdminMw } from "../lib/core/route-guards.mjs";
import { listAllMountedRoutes, mountedRouteModules } from "../lib/routes/index.mjs";
import { ROUTE_CATALOG } from "../lib/routes/route-catalog.mjs";
import { listExtendedApiExamples } from "../public/js/views/system/system-api-examples.js";

// 沿用现有目标账号与组织检查，这几条在处理函数内生成和校验角色上下文。
const inlineScopedRoutes = new Set([
  "POST /api/admin/users/:uid/password",
  "DELETE /api/admin/users/:uid",
  "PUT /api/admin/users/:targetId/ranking-exclude",
  "PUT /api/admin/users/:uid/profile",
  "DELETE /api/admin/users/:uid/progress",
  "PUT /api/admin/users/:uid/status"
]);

const hasAccessGuard = (url, middleware) => middleware.some((handler) => {
  if (handler === requireSuperAdminMw || handler?._qsAccessGuard) return true;
  if (url.startsWith("/api/ai/")) return handler === requireLoggedInMw;
  if (url.startsWith("/api/parse/")) return false;
  return handler === requireOrgActorMw
    || (url.startsWith("/api/admin/2fa") && handler.name === "requireAdminAccountMw")
    || (url === "/api/admin/invites/:id" && handler.name === "guardScopedInviteMw");
});

export const checkRouteOrder = (routes) => {
  const issues = [];
  const seen = new Map();
  const matchers = [];
  for (const route of routes) {
    const { method, pattern, moduleName } = route;
    const key = `${method} ${pattern}`;
    if (seen.has(key)) issues.push(`[ROUTE_DUPLICATE] ${moduleName}: ${key} also registered by ${seen.get(key)}`);
    seen.set(key, moduleName);
    const staticPath = typeof pattern === "string" && !pattern.includes(":");
    if (!staticPath) { matchers.push(route); continue; }
    const earlier = matchers.find((entry) => (entry.method === "*" || entry.method === method) && entry.matchesPath(pattern));
    if (earlier) issues.push(`[ROUTE_ORDER] ${moduleName}: ${key} is shadowed by ${earlier.method} ${earlier.pattern}`);
  }
  return issues;
};

const normalizePattern = (p) => String(p || "").replace(/:[^/]+/g, ":_");

/** 强校验前端「API 集成」精选范例与后端已挂载路由一一对应，且实时路由导出接口已注册 */
export const checkApiExamplesSync = (allRoutes) => {
  const issues = [];
  const hasRoutesEndpoint = allRoutes.some((r) => r.method === "GET" && r.pattern === "/api/admin/routes");
  if (!hasRoutesEndpoint) {
    issues.push("[API_EXAMPLES_SYNC] Missing GET /api/admin/routes for 1:1 live API catalog");
  }
  const liveCount = listAllMountedRoutes().length;
  if (liveCount !== allRoutes.length) {
    issues.push(`[API_EXAMPLES_SYNC] listAllMountedRoutes() returned ${liveCount} routes, expected ${allRoutes.length}; sync ROUTE_ENTRIES in lib/routes/index.mjs`);
  }
  const mountedKeys = new Set(allRoutes.map((r) => `${r.method} ${r.pattern}`));
  for (const key of mountedKeys) {
    const entry = ROUTE_CATALOG[key];
    if (!Array.isArray(entry) || !String(entry[0] || "").trim() || !String(entry[1] || "").trim()) {
      issues.push(`[ROUTE_DOCS_SYNC] lib/routes/route-catalog.mjs missing Chinese description/auth for "${key}"`);
    }
  }
  for (const key of Object.keys(ROUTE_CATALOG)) {
    if (!mountedKeys.has(key)) {
      issues.push(`[ROUTE_DOCS_SYNC] lib/routes/route-catalog.mjs contains stale route not mounted in backend: "${key}"`);
    }
  }
  for (const ex of listExtendedApiExamples("http://127.0.0.1:8787", "check")) {
    const cleanPath = String(ex.path || "").split("?")[0];
    const normEx = normalizePattern(cleanPath);
    const matched = allRoutes.some((r) =>
      (r.method === "*" || r.method === ex.method)
      && (normalizePattern(r.pattern) === normEx || r.matchesPath(cleanPath))
    );
    if (!matched) {
      issues.push(`[API_EXAMPLES_SYNC] system-api-examples.js example "${ex.method} ${ex.path}" has no matching backend route`);
    }
  }
  return issues;
};

const walkMjsFiles = (dir) => {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkMjsFiles(full));
    else if (ent.name.endsWith(".mjs")) out.push(full);
  }
  return out;
};

/** 强制校验全仓所有后端审计动作均已在 audit-logs-panel.js 配置中文译名，防止界面裸露英文变量名 */
const checkAuditActionsSync = (root) => {
  const issues = [];
  const panelPath = path.join(root, "public", "js", "views", "users", "audit-logs-panel.js");
  if (!fs.existsSync(panelPath)) return issues;
  const panelSrc = fs.readFileSync(panelPath, "utf8");
  const mapped = new Set([...panelSrc.matchAll(/"([a-z0-9_]+\.[a-z0-9_]+)"\s*:\s*\[/g)].map((m) => m[1]));
  const targets = [path.join(root, "server.mjs"), ...walkMjsFiles(path.join(root, "lib"))];
  const seenMissing = new Set();
  for (const file of targets) {
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, "utf8");
    const matches = [
      ...src.matchAll(/\b(?:rc\.)?audit\??\.\s*\(\s*["']([a-z0-9_]+\.[a-z0-9_]+)["']/g),
      ...src.matchAll(/\baction\s*:\s*["']([a-z0-9_]+\.[a-z0-9_]+)["']/g)
    ];
    for (const m of matches) {
      const act = m[1];
      if (!mapped.has(act) && !seenMissing.has(act)) {
        seenMissing.add(act);
        issues.push(`[AUDIT_ACTIONS_SYNC] ${path.relative(root, file)}: 审计动作 "${act}" 缺少中文映射，请同步登记至 public/js/views/users/audit-logs-panel.js 的 AUDIT_ACTIONS`);
      }
    }
  }
  return issues;
};

export const checkMountedRoutes = async (root, files) => {
  const issues = [];
  const registries = new Map();
  for (const file of files) {
    const routeModule = await import(pathToFileURL(file).href);
    const name = path.relative(root, file);
    const routes = routeModule.listRoutes?.();
    if (!mountedRouteModules.includes(routeModule) || typeof routeModule.handle !== "function" || !routes?.length) {
      issues.push(`[ROUTE_MOUNT] ${name} must register a non-empty router in lib/routes/index.mjs`);
      continue;
    }
    registries.set(routeModule, routes.map((route) => ({ ...route, moduleName: name })));
    for (const { method, pattern, middleware } of routes) {
      const key = `${method} ${pattern}`;
      const protectedPath = typeof pattern === "string" && /^\/api\/(?:admin|ai|parse)\//.test(pattern);
      if (protectedPath && !hasAccessGuard(pattern, middleware) && !inlineScopedRoutes.has(key)) {
        issues.push(`[ROUTE_GUARD] ${name}: ${key} requires declared access middleware`);
      }
    }
  }
  if (mountedRouteModules.some((module) => !registries.has(module))) {
    issues.push("[ROUTE_MOUNT] Registry contains a module outside lib/routes/*-routes.mjs or without route definitions");
  }
  const allRoutes = mountedRouteModules.flatMap((module) => registries.get(module) || []);
  issues.push(...checkRouteOrder(allRoutes));
  issues.push(...checkApiExamplesSync(allRoutes));
  issues.push(...checkAuditActionsSync(root));
  return issues;
};
