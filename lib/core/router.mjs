/**
 * 零依赖后端声明式微型路由（Router）。
 * 支持 `:param` 路径参数自动解码、显式中间件门禁声明（返回 false 或写入响应后自动短路），
 * 与现有 server.mjs 的 `handleXxxRoutes(req, res, url, ctx) => boolean` 协议 100% 兼容。
 */
const compilePattern = (pattern) => {
  if (pattern instanceof RegExp) return { regex: pattern, keys: [] };
  const keys = [];
  const escaped = String(pattern || "")
    .replace(/[.+*?^${}()|[\]\\]/g, "\\$&")
    .replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, key) => {
      keys.push(key);
      return "([^/]+)";
    });
  return { regex: new RegExp(`^${escaped}$`), keys };
};

const extractParams = (match, keys) => {
  const params = {};
  for (let i = 0; i < keys.length; i += 1) {
    try { params[keys[i]] = decodeURIComponent(match[i + 1]); }
    catch { params[keys[i]] = match[i + 1]; }
  }
  return params;
};

export const createRouter = () => {
  const routes = [];

  const register = (method, pattern, ...fns) => {
    const flatFns = fns.flat().filter((fn) => typeof fn === "function");
    if (!flatFns.length) throw new Error(`Route ${method} ${pattern} requires at least one handler`);
    const { regex, keys } = compilePattern(pattern);
    routes.push({ method: String(method || "GET").toUpperCase(), pattern, regex, keys, handlers: flatFns });
    return api;
  };

  const handle = async (req, res, url, ctx) => {
    const method = String(req.method || "GET").toUpperCase();
    const pathname = url.pathname;
    for (const r of routes) {
      if (r.method !== "*" && r.method !== method) continue;
      const m = pathname.match(r.regex);
      if (!m) continue;
      const routeCtx = { ...ctx, req, res, url, params: extractParams(m, r.keys) };
      for (const fn of r.handlers) {
        const result = await fn(routeCtx);
        if (result === false || res.writableEnded || res.headersSent) return true;
      }
      return true;
    }
    return false;
  };

  const api = {
    get: (p, ...fns) => register("GET", p, ...fns),
    post: (p, ...fns) => register("POST", p, ...fns),
    put: (p, ...fns) => register("PUT", p, ...fns),
    patch: (p, ...fns) => register("PATCH", p, ...fns),
    delete: (p, ...fns) => register("DELETE", p, ...fns),
    all: (p, ...fns) => register("*", p, ...fns),
    handle,
    listRoutes: () => routes.map(({ method, pattern, regex, handlers }) => ({
      method, pattern, middleware: handlers.slice(0, -1),
      matchesPath: (pathname) => new RegExp(regex.source, regex.flags).test(pathname)
    }))
  };
  return api;
};

/** 常用声明式鉴权中间件（用于路由注册表显式声明门禁） */
export const requireSuperAdminMw = ({ req, res, requireAdmin }) => Boolean(requireAdmin(req, res));

export const requireUserMw = (getUserFromRequest) => (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  if (!user) {
    rc.sendJson(rc.res, 401, { code: 401, msg: "请先登录账号" });
    return false;
  }
  rc.user = user;
  return true;
};
