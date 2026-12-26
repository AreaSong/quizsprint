/**
 * 后端统一 API 路由注册总入口（新增业务路由模块只需在此按序挂载一行）。
 * 同时作为「系统与维护 → API 集成」全量路由表的单一事实源（Single Source of Truth）。
 */
import * as adminCrud from "./admin-crud-routes.mjs";
import * as aiExam from "./ai-exam-routes.mjs";
import * as authMethods from "./auth-methods-routes.mjs";
import * as catalog from "./catalog-routes.mjs";
import * as core from "./core-routes.mjs";
import * as deviceProfiles from "./device-profile-routes.mjs";
import * as docs from "./docs-routes.mjs";
import * as exam from "./exam-routes.mjs";
import * as extra from "./extra-routes.mjs";
import * as inviteWorkflow from "./invite-workflow-routes.mjs";
import * as legacy from "./legacy-routes.mjs";
import * as messages from "./message-routes.mjs";
import * as org from "./org-routes.mjs";
import * as recovery from "./recovery-routes.mjs";
import { ROUTE_CATALOG } from "./route-catalog.mjs";
import * as security from "./security-routes.mjs";
import * as site from "./site-routes.mjs";
import * as stats from "./stats-routes.mjs";
import * as telemetry from "./telemetry-routes.mjs";
import * as todo from "./todo-routes.mjs";

const ROUTE_ENTRIES = Object.freeze([
  { id: "legacy", group: "油猴兼容", mod: legacy },
  { id: "org", group: "组织与分级权限", mod: org },
  { id: "inviteWorkflow", group: "身份学号与权限审批", mod: inviteWorkflow },
  { id: "authMethods", group: "多方式登录与通行密钥", mod: authMethods },
  { id: "extra", group: "账号、文档与系统", mod: extra },
  { id: "stats", group: "学情统计与排行", mod: stats },
  { id: "aiExam", group: "AI 与考务增强", mod: aiExam },
  { id: "exam", group: "在线考试与水印", mod: exam },
  { id: "security", group: "安全、会话与风控", mod: security },
  { id: "recovery", group: "账号找回与恢复密钥", mod: recovery },
  { id: "deviceProfiles", group: "设备机型档案", mod: deviceProfiles },
  { id: "telemetry", group: "前端与性能遥测", mod: telemetry },
  { id: "site", group: "站点、反馈与灾备", mod: site },
  { id: "todo", group: "项目规划与路线图", mod: todo },
  { id: "messages", group: "站内消息与私信", mod: messages },
  { id: "docs", group: "使用文档中心", mod: docs },
  { id: "adminCrud", group: "批量管理与恢复", mod: adminCrud },
  { id: "catalog", group: "题库广场分类目录", mod: catalog },
  { id: "core", group: "题库、试题与基础", mod: core }
]);

// 与历史分发优先级一致，兼容路由仍走独立管道。
const apiModules = [org, inviteWorkflow, authMethods, extra, stats, aiExam, exam, security, recovery, deviceProfiles, telemetry, site, todo, messages, docs, adminCrud, catalog, core];
export const mountedRouteModules = Object.freeze([legacy, ...apiModules]);
export const handleLegacyRoutes = legacy.handle;

const inferAuthLevel = (middleware = [], pattern = "") => {
  const capFn = middleware.find((fn) => fn?._qsCapability);
  if (capFn?._qsCapability) return `超管或 ${capFn._qsCapability}`;
  const names = middleware.map((fn) => String(fn?.name || ""));
  if (names.includes("requireSuperAdminMw")) return "超管";
  if (names.includes("requireBankContentActorMw")) return "超管或学科管理员";
  if (names.includes("requireOrgActorMw") || names.includes("guardScopedInviteMw")) return "分级管理";
  if (names.includes("requireAdminAccountMw")) return "管理员账号";
  if (names.includes("requireLoggedInUser") || names.includes("requireLoggedInMw") || names.includes("requireProgressUser")) return "需登录";
  if (names.includes("requireGuestMw")) return "公开/访客";
  if (String(pattern).startsWith("/api/admin/")) return "管理鉴权";
  return "公开/兼容";
};

/** 实时导出后端已挂载的全部 HTTP 路由（附带单源头中文注释、真实鉴权级别与守卫元数据） */
export const listAllMountedRoutes = () => ROUTE_ENTRIES.flatMap(({ id, group, mod }) =>
  (mod.listRoutes?.() || []).map((r) => {
    const meta = ROUTE_CATALOG[`${r.method} ${r.pattern}`];
    const mws = Array.isArray(r.middleware) ? r.middleware : [];
    const mwNames = mws.map((fn) => String(fn?.name || ""));
    const capability = String(mws.find((fn) => fn?._qsCapability)?._qsCapability || "");
    const rejectLayeredKey = mwNames.includes("rejectLayeredApiKeyMw");
    const superAdminOnly = mwNames.includes("requireSuperAdminMw") && !capability;
    return {
      method: r.method,
      path: r.pattern,
      module: id,
      group,
      desc: meta?.[0] || "",
      auth: capability ? `超管或 ${capability}` : (meta?.[1] || inferAuthLevel(mws, r.pattern)),
      sample: meta?.[2] || "",
      ...(capability ? { capability } : {}),
      ...(rejectLayeredKey ? { rejectLayeredKey: true } : {}),
      ...(superAdminOnly ? { superAdminOnly: true } : {})
    };
  })
);

export const handleApiRoutes = async (req, res, url, ctx) => {
  const enrichedCtx = ctx?.listMountedRoutes ? ctx : { ...ctx, listMountedRoutes: listAllMountedRoutes };
  for (const { handle } of apiModules) {
    if (await handle(req, res, url, enrichedCtx)) return true;
  }
  return false;
};
