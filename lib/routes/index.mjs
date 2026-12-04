/**
 * 后端统一 API 路由注册总入口（新增业务路由模块只需在此按序挂载一行）。
 */
import { handleCoreRoutes } from "./core-routes.mjs";
import { handleExtraRoutes } from "./extra-routes.mjs";
import { handleOrgRoutes } from "./org-routes.mjs";

export const handleApiRoutes = async (req, res, url, ctx) => {
  if (await handleOrgRoutes(req, res, url, ctx)) return true;
  if (await handleExtraRoutes(req, res, url, ctx)) return true;
  if (await handleCoreRoutes(req, res, url, ctx)) return true;
  return false;
};
