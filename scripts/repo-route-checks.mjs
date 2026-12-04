import path from "node:path";
import { pathToFileURL } from "node:url";
import { requireLoggedInMw, requireOrgActorMw, requireSuperAdminMw } from "../lib/core/route-guards.mjs";
import { mountedRouteModules } from "../lib/routes/index.mjs";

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
  if (handler === requireSuperAdminMw) return true;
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
  issues.push(...checkRouteOrder(mountedRouteModules.flatMap((module) => registries.get(module) || [])));
  return issues;
};
