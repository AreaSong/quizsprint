import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { rejectLayeredApiKeyMw, requireLoggedInUser, requireOrgActorMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import {
  deleteUserMessage,
  getUnreadMessageCount,
  listDmConversations,
  listDmThread,
  listUserMessages,
  markMessagesRead,
  searchMessagePeers,
  sendAdminMessages,
  sendStudentDm,
  setUserMessageBlock,
  setUserMessagePinned
} from "../stores/message-store.mjs";
import { getSiteConfig } from "../stores/site-store.mjs";

const router = createRouter();
const isAdminUser = (u) => Boolean(u && (u.userRole === "admin" || u.role === "admin"));

router.get("/api/messages/unread-count", requireLoggedInUser, (rc) => {
  sendJsonCached(rc.req, rc.res, { code: 200, unread: getUnreadMessageCount(rc.dataDir, rc.user.id) }, {
    scopeKey: buildAuthEtagScope({ userId: rc.user.id, role: rc.user.userRole || "", extra: "msg:unread" }),
    fallbackSendJson: rc.sendJson
  });
});

router.get("/api/messages/conversations", requireLoggedInUser, (rc) => {
  const cfg = getSiteConfig(rc.dataDir);
  sendJsonCached(rc.req, rc.res, {
    code: 200,
    allowStudentDm: cfg.allowStudentDm !== false || isAdminUser(rc.user),
    studentDmScope: cfg.studentDmScope || "org",
    conversations: listDmConversations(rc.dataDir, rc.user.id)
  }, {
    scopeKey: buildAuthEtagScope({ userId: rc.user.id, role: rc.user.userRole || "", extra: "msg:conv" }),
    fallbackSendJson: rc.sendJson
  });
});

router.get("/api/messages/peers", requireLoggedInUser, (rc) => {
  const q = rc.url.searchParams.get("q") || "";
  const cfg = getSiteConfig(rc.dataDir);
  rc.sendJson(rc.res, 200, { code: 200, peers: searchMessagePeers(rc.dataDir, rc.user, q, cfg) });
});

router.get("/api/messages/thread/:peerId", requireLoggedInUser, (rc) => {
  const limit = Number(rc.url.searchParams.get("limit") || 80);
  const out = listDmThread(rc.dataDir, rc.user.id, rc.params.peerId, limit);
  sendJsonCached(rc.req, rc.res, { code: 200, ...out, unread: getUnreadMessageCount(rc.dataDir, rc.user.id) }, {
    scopeKey: buildAuthEtagScope({ userId: rc.user.id, role: rc.user.userRole || "", extra: `msg:th:${rc.params.peerId}:${limit}` }),
    fallbackSendJson: rc.sendJson
  });
});

router.post("/api/messages/dm", requireLoggedInUser, rejectLayeredApiKeyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const cfg = getSiteConfig(rc.dataDir);
  const out = sendStudentDm(rc.dataDir, {
    senderUser: rc.user,
    recipientId: body?.recipientId,
    content: body?.content,
    siteConfig: cfg
  });
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 400, { code: out.statusCode || 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/messages/read", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = markMessagesRead(rc.dataDir, rc.user.id, body || {});
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/messages/pin", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = setUserMessagePinned(rc.dataDir, rc.user.id, body?.id, body?.pinned !== false);
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 404, { code: out.statusCode || 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/messages/blocks", requireLoggedInUser, rejectLayeredApiKeyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = setUserMessageBlock(rc.dataDir, rc.user.id, body?.userId, body?.blocked !== false);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/messages", requireLoggedInUser, (rc) => {
  const kind = rc.url.searchParams.get("kind") || "";
  const onlyUnread = rc.url.searchParams.get("onlyUnread") === "1";
  const limit = Number(rc.url.searchParams.get("limit") || 60);
  const cfg = getSiteConfig(rc.dataDir);
  const out = listUserMessages(rc.dataDir, rc.user.id, { kind, onlyUnread, limit });
  sendJsonCached(rc.req, rc.res, {
    code: 200,
    ...out,
    allowStudentDm: cfg.allowStudentDm !== false || isAdminUser(rc.user),
    studentDmScope: cfg.studentDmScope || "org"
  }, {
    scopeKey: buildAuthEtagScope({ userId: rc.user.id, role: rc.user.userRole || "", extra: `msg:${rc.url.search}` }),
    fallbackSendJson: rc.sendJson
  });
});

router.delete("/api/messages/:msgId", requireLoggedInUser, (rc) => {
  const out = deleteUserMessage(rc.dataDir, rc.user.id, rc.params.msgId);
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 404, { code: out.statusCode || 404, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ok: true, unread: getUnreadMessageCount(rc.dataDir, rc.user.id) });
});

router.post("/api/admin/messages/send", requireOrgActorMw, rejectLayeredApiKeyMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const senderName = rc.actor.user ? (rc.actor.user.nickname || rc.actor.user.username) : "超级管理员";
  const out = sendAdminMessages(rc.dataDir, { ...body, senderName, actor: rc.actor });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("message.admin_send", `${body?.targetType || "all"}`, `${body?.title || ""}（${out.sentCount}人）`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

export const handle = (req, res, url, ctx) => router.handle(req, res, url, ctx);
export const listRoutes = () => router.listRoutes();
