/**
 * 后端声明式路由共享鉴权与门禁中间件（集中收口，避免在各路由模块重复定义）。
 */
import { getUserFromRequest } from "../services/auth.mjs";
import { requireOrgAdminOrSuper } from "../services/org-auth.mjs";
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

export const requireLoggedInMw = (rc) => Boolean(rc.requireLoggedIn());

export const requireOrgActorMw = (rc) => {
  const actor = requireOrgAdminOrSuper(rc.req, rc.res, rc);
  if (!actor) return false;
  rc.actor = actor;
  return true;
};
