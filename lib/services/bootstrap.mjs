/**
 * 站点元信息与首屏启动聚合服务（单源头）。
 *
 * 职责：
 * - `buildSiteInfoPayload` 供 `GET /api/site/info` 与 `GET /api/bootstrap` 共享，保证脱敏与权限分级 100% 一致；
 * - `buildBootstrapPayload` 将原启动链（auth/me + user/me + site/info + progress + eggs + banks + subjects）
 *   合并为单次请求，严格保持强改密门禁、访客门禁、维护模式与活跃考场防作弊锁零绕过。
 */
import { getDb } from "../core/db.mjs";
import { getClientIp } from "../core/http-guard.mjs";
import { APP_VERSION, APP_VERSION_META, readAdminChangelogMarkers, readChangelogBootSummary, readChangelogPreview } from "../core/version.mjs";
import { filterAnnouncementsForViewer } from "../stores/announcement-store.mjs";
import { buildVisibleExamsList } from "../stores/exam-list.mjs";
import { resolveEffectiveFeaturePolicy } from "../stores/feature-policy.mjs";
import { countUnreadFeedback } from "../stores/feedback-store.mjs";
import { countPendingRecoveryRequests } from "../stores/recovery-store.mjs";
import { getUnreadMessageCount } from "../stores/message-store.mjs";
import {
  getSiteConfig,
  getUserSeenUpdateIds,
  listContentUpdates,
  needsInitialSetup
} from "../stores/site-store.mjs";
import { getProjectTodoState } from "../stores/todo-store.mjs";
import { isUsingGeneratedPassword } from "./auth.mjs";
import { hasActiveExamSession } from "./exam-security.mjs";
import { getActorContext } from "./org-auth.mjs";
import { filterVisibleBanks, filterVisibleSubjects } from "../stores/course-access-store.mjs";
import { getPublicAuthProviders } from "../stores/auth-methods-store.mjs";
import { ensureTrackedSession } from "./security-guard.mjs";
import { getSecurityPolicy } from "./security-policy.mjs";

/** 构建站点配置、公告、更新日志、待办（仅超管）与安全公开状态载荷 */
export const buildSiteInfoPayload = ({
  req, userStore, dataDir, repoDir, actor,
  compactChangelog = false,
  preloadedSiteConfig = null,
  preloadedSecPolicy = null
}) => {
  const rawSiteConfig = preloadedSiteConfig || getSiteConfig(dataDir);
  const curUser = actor.user || null;
  const admin = Boolean(actor.isSuperAdmin);
  const adminUnlocked = admin && !curUser?.mustChangePassword;
  const hasAccess = rawSiteConfig.allowGuestBrowse !== false || Boolean(curUser) || admin || Boolean(req?._qsApiKey);
  const fullCurUser = curUser && curUser.orgId !== undefined ? curUser : (curUser ? userStore.getUserById(curUser.id) : null);
  const activeAnnouncements = hasAccess
    ? filterAnnouncementsForViewer(rawSiteConfig.announcements, {
        user: fullCurUser || curUser,
        isAdmin: adminUnlocked,
        db: getDb(dataDir),
        legacyText: rawSiteConfig.announcement
      })
    : [];
  const { announcements: _rawAnns, ...publicBaseCfg } = rawSiteConfig;
  const siteConfig = hasAccess
    ? (adminUnlocked ? rawSiteConfig : publicBaseCfg)
    : { ...publicBaseCfg, announcement: "", examNotices: [] };
  const secPolicy = preloadedSecPolicy || getSecurityPolicy(dataDir);
  const showWm = Boolean(secPolicy.watermark?.enabled || adminUnlocked);
  const showMaint = Boolean(secPolicy.maintenance?.enabled || secPolicy.maintenance?.readonly || adminUnlocked);
  const todoState = adminUnlocked ? getProjectTodoState(dataDir, repoDir) : null;
  const changelog = compactChangelog
    ? readChangelogBootSummary(repoDir, { isAdmin: adminUnlocked })
    : readChangelogPreview(repoDir, { isAdmin: adminUnlocked });
  return {
    code: 200,
    version: APP_VERSION,
    versionStage: APP_VERSION_META.stage,
    versionStageLabel: APP_VERSION_META.stageLabel,
    needsSetup: actor.user?.userRole === "admin" ? false : needsInitialSetup(dataDir),
    siteConfig,
    authProviders: getPublicAuthProviders(dataDir),
    announcements: activeAnnouncements,
    securityPublic: {
      ...(showWm ? { watermark: secPolicy.watermark, clientIp: getClientIp(req) } : {}),
      ...(showMaint ? { maintenance: secPolicy.maintenance } : {})
    },
    contentUpdates: hasAccess ? listContentUpdates(dataDir, 30) : [],
    seenUpdateIds: curUser ? getUserSeenUpdateIds(dataDir, curUser.id) : [],
    ...(adminUnlocked ? {
      unreadFeedbackCount: countUnreadFeedback(dataDir),
      pendingRecoveryCount: countPendingRecoveryRequests(dataDir),
      todo: todoState.markdown,
      todoMeta: todoState.meta,
      ...(compactChangelog ? {} : { changelogAdminMarkers: readAdminChangelogMarkers(repoDir) })
    } : {}),
    ...(compactChangelog ? { changelogTruncated: true } : {}),
    changelog
  };
};

/**
 * 构建首屏启动聚合载荷（GET /api/bootstrap）。
 * 返回 `{ payload, setCookie, actor, hasAccess, examLocked }`。
 */
export const buildBootstrapPayload = ({ req, store, userStore, examStore = null, dataDir, repoDir }) => {
  const actor = getActorContext(req, userStore, dataDir);
  const tracked = ensureTrackedSession(dataDir, req, userStore, actor.user);
  const featurePolicy = resolveEffectiveFeaturePolicy(dataDir, {
    orgId: actor.user?.orgId || "",
    isAdmin: actor.isSuperAdmin
  });
  const rawSiteConfig = getSiteConfig(dataDir);
  const secPolicy = getSecurityPolicy(dataDir);
  const site = buildSiteInfoPayload({
    req, userStore, dataDir, repoDir, actor,
    compactChangelog: true,
    preloadedSiteConfig: rawSiteConfig,
    preloadedSecPolicy: secPolicy
  });
  const mustChangePwd = Boolean(actor.user?.mustChangePassword);
  const inMaintLock = Boolean(secPolicy.maintenance?.enabled && !actor.isSuperAdmin);
  const hasAccess = rawSiteConfig.allowGuestBrowse !== false
    || Boolean(actor.user)
    || actor.isSuperAdmin
    || Boolean(req?._qsApiKey);
  const examLocked = Boolean(
    actor.user?.id
    && !actor.isSuperAdmin
    && actor.user.userRole !== "admin"
    && hasActiveExamSession(dataDir, actor.user.id)
  );

  const allowBusinessData = hasAccess && !mustChangePwd && !inMaintLock;
  const courseViewer = { user: actor.user, isSuperAdmin: actor.isSuperAdmin, manageableOrgIds: actor.scope.manageableOrgIds };
  const banks = allowBusinessData && !examLocked
    ? filterVisibleBanks(dataDir, store.listBanks().map(({ password, ...rest }) => ({ ...rest, locked: Boolean(password) })), courseViewer)
    : [];
  const subjects = allowBusinessData ? filterVisibleSubjects(dataDir, store.listSubjects(), courseViewer) : [];
  const progress = (actor.user?.id && !mustChangePwd && !inMaintLock && !examLocked)
    ? userStore.loadProgress(actor.user.id)
    : null;
  const eggs = (actor.user?.id && !mustChangePwd && !inMaintLock)
    ? userStore.getEggs(actor.user.id)
    : null;
  const unreadMessages = (actor.user?.id && !mustChangePwd && !inMaintLock)
    ? getUnreadMessageCount(dataDir, actor.user.id)
    : null;
  const exams = (allowBusinessData && !examLocked && examStore && (actor.user || actor.isSuperAdmin))
    ? buildVisibleExamsList({ req, examStore, dataDir, actor, preloadedSecPolicy: secPolicy }).exams
    : null;

  const payload = {
    code: 200,
    auth: {
      admin: actor.isSuperAdmin,
      isOrgManager: actor.isOrgManager,
      isSubjectManager: actor.isSubjectManager,
      managedSubjectIds: actor.managedSubjectIds,
      canAccessAdmin: actor.canAccessAdmin,
      canManageBankContent: actor.canManageBankContent,
      directOrgIds: actor.scope.directOrgIds,
      manageableOrgIds: actor.scope.manageableOrgIds,
      strictDescendantOrgIds: actor.scope.strictDescendantOrgIds,
      usingGeneratedPassword: actor.isSuperAdmin ? isUsingGeneratedPassword() : false
    },
    user: actor.user,
    featurePolicy,
    registrationMode: userStore.getRegistrationPolicy().mode,
    site,
    progress,
    eggs,
    unreadMessages,
    banks,
    subjects,
    ...(exams ? { exams } : {}),
    examLocked
  };

  return { payload, setCookie: tracked.setCookie || "", actor, hasAccess, examLocked };
};
