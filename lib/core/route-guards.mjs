/**
 * 后端声明式路由共享鉴权与门禁中间件（集中收口，避免在各路由模块重复定义）。
 */
import { getUserFromRequest, isAdminRequest } from "../services/auth.mjs";
import { requireBankContentAdmin, requireOrgAdminOrSuper } from "../services/org-auth.mjs";
import { requireSuperAdminMw, requireUserMw } from "./router.mjs";

export { requireSuperAdminMw, requireUserMw };

export const requireLoggedInUser = requireUserMw(getUserFromRequest);

export const requireUserWithMsg = (msg) => (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  if (!user) {
    rc.sendJson(rc.res, 401, { code: 401, msg });
    return false;
  }
  rc.user = user;
  return true;
};

export const requireGuestMw = (rc) => !rc.requireGuestAllowed || Boolean(rc.requireGuestAllowed(rc.req, rc.res));

export const requireLoggedInMw = (rc) => {
  if (typeof rc.requireLoggedIn === "function") return Boolean(rc.requireLoggedIn());
  if (getUserFromRequest(rc.req, rc.userStore) || isAdminRequest(rc.req, rc.userStore.getApiKey(), rc.userStore)) return true;
  rc.sendJson(rc.res, 401, { code: 401, msg: "请先登录账号后再进行操作" });
  return false;
};

export const requireOrgActorMw = (rc) => {
  const actor = requireOrgAdminOrSuper(rc.req, rc.res, rc);
  if (!actor) return false;
  rc.actor = actor;
  return true;
};

/** 题库内容维护守卫：放行超管或已指派的学科管理员（后续业务路由再逐库校验 canManageBank） */
export const requireBankContentActorMw = (rc) => {
  const actor = requireBankContentAdmin(rc.req, rc.res, rc);
  if (!actor) return false;
  rc.actor = actor;
  return true;
};
requireBankContentActorMw._qsAccessGuard = true;

/** 细粒度能力守卫：超管直接放行，分层 Key（如 ak_dev_）具备指定 capability 时放行 */
export const requireCapabilityMw = (capability) => {
  const mw = (rc) => {
    const key = rc.req?._qsApiKey;
    if (key && Array.isArray(key.scopes) && key.scopes.includes(capability)) {
      return true;
    }
    return Boolean(rc.requireAdmin(rc.req, rc.res));
  };
  mw._qsAccessGuard = true;
  mw._qsCapability = String(capability || "");
  return mw;
};

/** 显式拒绝分层 API Key 调用的元控制守卫（禁止用 Key 签发/修改/吊销 Key 或执行高危个人安全操作） */
export const rejectLayeredApiKeyMw = (rc) => {
  if (rc.req?._qsApiKey) {
    rc.sendJson(rc.res, 403, { code: 403, msg: "安全策略限制：该接口仅限真人登录操作，禁止通过分层 API Key 调用" });
    return false;
  }
  return true;
};
