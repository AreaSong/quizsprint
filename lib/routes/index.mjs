/**
 * 后端统一 API 路由注册总入口（新增业务路由模块只需在此按序挂载一行）。
 */
import * as adminCrud from "./admin-crud-routes.mjs";
import * as aiExam from "./ai-exam-routes.mjs";
import * as core from "./core-routes.mjs";
import * as exam from "./exam-routes.mjs";
import * as extra from "./extra-routes.mjs";
import * as legacy from "./legacy-routes.mjs";
import * as org from "./org-routes.mjs";
import * as security from "./security-routes.mjs";
import * as site from "./site-routes.mjs";
import * as stats from "./stats-routes.mjs";

// 与历史分发优先级一致，兼容路由仍走独立管道。
const apiModules = [org, extra, stats, aiExam, exam, security, site, adminCrud, core];
export const mountedRouteModules = Object.freeze([legacy, ...apiModules]);
export const handleLegacyRoutes = legacy.handle;

export const handleApiRoutes = async (req, res, url, ctx) => {
  for (const { handle } of apiModules) {
    if (await handle(req, res, url, ctx)) return true;
  }
  return false;
};
