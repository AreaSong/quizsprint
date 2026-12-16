import crypto from "node:crypto";
import { getDb, withTx } from "../core/db.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../core/shanghai-time.mjs";
import { expandOrgSubtreeSet } from "../services/org-auth.mjs";

const dmRateMap = new Map();
const SAFE_ROUTE_RE = /^#?[a-z0-9/_=?&.-]{0,120}$/i;
const isAdminUser = (u) => Boolean(u && (u.userRole === "admin" || u.role === "admin"));

const sanitizeRoute = (raw) => {
  const s = String(raw || "").trim();
  return SAFE_ROUTE_RE.test(s) ? s : "";
};

const parseMeta = (raw) => {
  try { return JSON.parse(raw || "{}"); } catch { return {}; }
};

const hydrateMsg = (r) => ({
  id: r.id,
  userId: r.user_id,
  kind: r.kind || "system",
  category: r.category || "general",
  title: r.title || "",
  content: r.content || "",
  senderId: r.sender_id || "",
  senderName: r.sender_name || "",
  peerId: r.peer_id || "",
  actionRoute: r.action_route || "",
  meta: parseMeta(r.meta_json),
  isRead: Boolean(r.is_read),
  createdAt: r.created_at
});

const hasActiveExamSession = (db, userId) => {
  if (!userId) return false;
  const cutoff = formatShanghaiIso(new Date(Date.now() - 60_000));
  const row = db.prepare(`
    SELECT id FROM exam_sessions
    WHERE user_id = ? AND status = 'active' AND (expires_at = '' OR expires_at >= ?)
    LIMIT 1
  `).get(String(userId), cutoff);
  return Boolean(row);
};

const checkDmRateLimit = (userId) => {
  const now = Date.now();
  const cutoff = now - 60_000;
  const arr = (dmRateMap.get(userId) || []).filter((ts) => ts > cutoff);
  if (arr.length >= 20) return false;
  arr.push(now);
  dmRateMap.set(userId, arr);
  return true;
};

/** 写入单条系统/管理员站内消息（供业务事件触发调用） */
export const createUserMessage = (dataDir, {
  userId, kind = "system", category = "general", title = "", content = "",
  senderId = "", senderName = "系统通知", peerId = "", actionRoute = "", meta = {}, isRead = false
} = {}) => {
  const uid = String(userId || "").trim();
  if (!uid) return null;
  const db = getDb(dataDir);
  const exists = db.prepare("SELECT id FROM users WHERE id = ?").get(uid);
  if (!exists) return null;
  const id = `msg_${crypto.randomUUID().slice(0, 12)}`;
  const now = shanghaiNowIso();
  db.prepare(`
    INSERT INTO user_messages (id, user_id, kind, category, title, content, sender_id, sender_name, peer_id, action_route, meta_json, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, uid, String(kind || "system").slice(0, 20), String(category || "general").slice(0, 24),
    String(title || "").trim().slice(0, 120), String(content || "").trim().slice(0, 2000),
    String(senderId || ""), String(senderName || "系统通知").slice(0, 60),
    String(peerId || ""), sanitizeRoute(actionRoute), JSON.stringify(meta || {}),
    isRead ? 1 : 0, now
  );
  return id;
};

/** 管理员定向发送站内通知（支持单人 / 指定组织 / 全站；分级管理员严格限定在管辖组织内） */
export const sendAdminMessages = (dataDir, {
  targetType = "all", targetUserIds = [], targetOrgIds = [],
  title = "", content = "", actionRoute = "", priority = "info", senderName = "管理员", actor = null
} = {}) => {
  const cleanTitle = String(title || "").trim().slice(0, 120);
  const cleanContent = String(content || "").trim().slice(0, 2000);
  if (!cleanTitle || !cleanContent) return { error: "消息标题和正文不能为空" };

  const db = getDb(dataDir);
  const isSuper = !actor || actor.isSuperAdmin;
  let recipientIds = [];

  if (targetType === "users") {
    const rawIds = [...new Set((Array.isArray(targetUserIds) ? targetUserIds : []).map((x) => String(x || "").trim()).filter(Boolean))];
    if (!rawIds.length) return { error: "请至少选择 1 位接收学员" };
    const ph = rawIds.map(() => "?").join(",");
    const rows = db.prepare(`SELECT id, org_id FROM users WHERE COALESCE(disabled, 0) = 0 AND id IN (${ph})`).all(...rawIds);
    recipientIds = isSuper
      ? rows.map((r) => r.id)
      : rows.filter((r) => r.org_id && actor.manageableSet?.has(r.org_id)).map((r) => r.id);
  } else if (targetType === "orgs") {
    const rawOrgs = [...new Set((Array.isArray(targetOrgIds) ? targetOrgIds : []).map((x) => String(x || "").trim()).filter(Boolean))];
    if (!rawOrgs.length) return { error: "请至少选择 1 个目标组织或班级" };
    if (!isSuper && rawOrgs.some((id) => !actor.manageableSet?.has(id))) {
      return { error: "越权拒绝：所选组织超出您当前的管辖范围" };
    }
    const expanded = [...expandOrgSubtreeSet(dataDir, rawOrgs)];
    if (!expanded.length) return { error: "所选组织下暂无有效节点" };
    const ph = expanded.map(() => "?").join(",");
    recipientIds = db.prepare(`SELECT id FROM users WHERE COALESCE(disabled, 0) = 0 AND org_id IN (${ph})`).all(...expanded).map((r) => r.id);
  } else {
    if (!isSuper) return { error: "仅超级管理员可向全站全体学员发送通知" };
    recipientIds = db.prepare("SELECT id FROM users WHERE COALESCE(disabled, 0) = 0").all().map((r) => r.id);
  }

  if (!recipientIds.length) return { error: "未找到符合条件的有效接收账号" };
  const now = shanghaiNowIso();
  const safeRoute = sanitizeRoute(actionRoute);
  const safePriority = ["urgent", "important", "warn", "info"].includes(priority) ? priority : "info";
  const metaJson = JSON.stringify({ priority: safePriority });
  const senderId = actor?.user?.id || "";
  withTx(db, () => {
    const stmt = db.prepare(`
      INSERT INTO user_messages (id, user_id, kind, category, title, content, sender_id, sender_name, peer_id, action_route, meta_json, is_read, created_at)
      VALUES (?, ?, 'admin', 'notice', ?, ?, ?, ?, '', ?, ?, 0, ?)
    `);
    for (const uid of recipientIds) {
      stmt.run(`msg_${crypto.randomUUID().slice(0, 12)}`, uid, cleanTitle, cleanContent, senderId, String(senderName || "管理员").slice(0, 60), safeRoute, metaJson, now);
    }
  });
  return { ok: true, sentCount: recipientIds.length };
};

/** 发送同学私信（内置考场静默锁、同组织校验、拉黑拦截与频率限制） */
export const sendStudentDm = (dataDir, { senderUser, recipientId, content = "", siteConfig = {} } = {}) => {
  if (!senderUser?.id) return { error: "请先登录", statusCode: 401 };
  if (siteConfig.allowStudentDm === false && !isAdminUser(senderUser)) {
    return { error: "站点已关闭同学私信功能", statusCode: 403 };
  }
  const toId = String(recipientId || "").trim();
  if (!toId || toId === senderUser.id) return { error: "请选择有效的聊天对象" };
  const cleanText = String(content || "").trim().slice(0, 500);
  if (!cleanText) return { error: "消息内容不能为空" };
  if (!checkDmRateLimit(senderUser.id)) return { error: "发送消息过于频繁，请稍后再试", statusCode: 429 };

  const db = getDb(dataDir);
  const recipient = db.prepare("SELECT id, username, nickname, org_id, role, disabled FROM users WHERE id = ?").get(toId);
  if (!recipient || recipient.disabled) return { error: "对方账号不存在或已停用", statusCode: 404 };

  // 考场绝对静默锁：任一方在正式考场作答中均禁止私信收发
  if (hasActiveExamSession(db, senderUser.id) || hasActiveExamSession(db, recipient.id)) {
    return { error: "正式考试进行中，站内私信已自动静默（防作弊保护）", statusCode: 403 };
  }

  // 拉黑双向校验
  const blocked = db.prepare(`
    SELECT 1 FROM user_message_blocks
    WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
    LIMIT 1
  `).get(recipient.id, senderUser.id, senderUser.id, recipient.id);
  if (blocked) return { error: "由于屏蔽设置，暂时无法向对方发送消息", statusCode: 403 };

  // 同组织范围校验（管理员可跨组织联系学员；同为未分班默认组也可互聊，跨班严格拦截）
  const isAdm = isAdminUser(senderUser) || recipient.role === "admin";
  if (!isAdm && (siteConfig.studentDmScope || "org") === "org") {
    const hasOrgs = Boolean(db.prepare("SELECT 1 FROM org_units LIMIT 1").get());
    const sameOrg = String(senderUser.orgId || "") === String(recipient.org_id || "");
    if (hasOrgs && !sameOrg) {
      return { error: "站点当前仅允许同班/同组织成员之间互相私信", statusCode: 403 };
    }
  }

  const now = shanghaiNowIso();
  const senderLabel = senderUser.nickname || senderUser.username;
  const recipientLabel = recipient.nickname || recipient.username;
  const metaJson = JSON.stringify({ peerName: recipientLabel });
  const recvMetaJson = JSON.stringify({ peerName: senderLabel });
  const senderMsgId = `msg_${crypto.randomUUID().slice(0, 12)}`;
  const recvMsgId = `msg_${crypto.randomUUID().slice(0, 12)}`;

  withTx(db, () => {
    const stmt = db.prepare(`
      INSERT INTO user_messages (id, user_id, kind, category, title, content, sender_id, sender_name, peer_id, action_route, meta_json, is_read, created_at)
      VALUES (?, ?, 'dm', 'dm', '', ?, ?, ?, ?, '', ?, ?, ?)
    `);
    // 写入发件人会话记录（已读）与收件人会话记录（未读）
    stmt.run(senderMsgId, senderUser.id, cleanText, senderUser.id, senderLabel, recipient.id, metaJson, 1, now);
    stmt.run(recvMsgId, recipient.id, cleanText, senderUser.id, senderLabel, senderUser.id, recvMetaJson, 0, now);
  });

  return {
    ok: true,
    message: {
      id: senderMsgId,
      userId: senderUser.id,
      kind: "dm",
      content: cleanText,
      senderId: senderUser.id,
      senderName: senderLabel,
      peerId: recipient.id,
      isRead: true,
      createdAt: now
    }
  };
};

export const getUnreadMessageCount = (dataDir, userId) => {
  if (!userId) return { total: 0, notify: 0, dm: 0 };
  const db = getDb(dataDir);
  const rows = db.prepare("SELECT kind, COUNT(*) AS cnt FROM user_messages WHERE user_id = ? AND is_read = 0 GROUP BY kind").all(String(userId));
  let notify = 0;
  let dm = 0;
  for (const r of rows) {
    if (r.kind === "dm") dm += Number(r.cnt || 0);
    else notify += Number(r.cnt || 0);
  }
  return { total: notify + dm, notify, dm };
};

export const listUserMessages = (dataDir, userId, { kind = "", onlyUnread = false, limit = 60 } = {}) => {
  const db = getDb(dataDir);
  const clauses = ["user_id = ?"];
  const params = [String(userId)];
  if (kind === "notify") clauses.push("kind != 'dm'");
  else if (kind && ["system", "admin", "dm"].includes(kind)) { clauses.push("kind = ?"); params.push(kind); }
  if (onlyUnread) clauses.push("is_read = 0");
  const lim = Math.max(1, Math.min(200, Number(limit || 60)));
  const rows = db.prepare(`SELECT * FROM user_messages WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?`).all(...params, lim);
  return { items: rows.map(hydrateMsg), unread: getUnreadMessageCount(dataDir, userId) };
};

export const listDmConversations = (dataDir, userId) => {
  const db = getDb(dataDir);
  const rows = db.prepare(`
    SELECT * FROM user_messages
    WHERE user_id = ? AND kind = 'dm' AND peer_id != ''
    ORDER BY created_at DESC LIMIT 300
  `).all(String(userId));
  const peerIds = [...new Set(rows.map((r) => r.peer_id).filter(Boolean))];
  const peerMap = new Map();
  if (peerIds.length) {
    const ph = peerIds.map(() => "?").join(",");
    for (const u of db.prepare(`SELECT id, username, nickname FROM users WHERE id IN (${ph})`).all(...peerIds)) {
      peerMap.set(u.id, u);
    }
  }
  const convMap = new Map();
  for (const r of rows) {
    const pid = r.peer_id;
    if (!convMap.has(pid)) {
      const peer = peerMap.get(pid);
      convMap.set(pid, {
        peerId: pid,
        peerName: peer ? (peer.nickname || peer.username) : (parseMeta(r.meta_json).peerName || "未知用户"),
        peerUsername: peer?.username || "",
        lastContent: r.content,
        lastAt: r.created_at,
        unread: 0
      });
    }
    if (!r.is_read) convMap.get(pid).unread += 1;
  }
  return [...convMap.values()];
};

export const listDmThread = (dataDir, userId, peerId, limit = 80) => {
  const db = getDb(dataDir);
  const uid = String(userId);
  const pid = String(peerId || "").trim();
  if (!pid) return { items: [], peer: null };
  db.prepare("UPDATE user_messages SET is_read = 1 WHERE user_id = ? AND kind = 'dm' AND peer_id = ? AND is_read = 0").run(uid, pid);
  const rows = db.prepare(`
    SELECT * FROM user_messages
    WHERE user_id = ? AND kind = 'dm' AND peer_id = ?
    ORDER BY created_at DESC LIMIT ?
  `).all(uid, pid, Math.max(1, Math.min(200, Number(limit || 80)))).reverse();
  const me = db.prepare("SELECT id, role, org_id, group_name FROM users WHERE id = ?").get(uid);
  const peer = db.prepare("SELECT id, username, nickname, role, org_id, group_name FROM users WHERE id = ?").get(pid);
  const canRevealPeer = Boolean(peer && (
    rows.length > 0 || me?.role === "admin" || peer.role === "admin"
    || (me?.org_id && peer.org_id && String(me.org_id) === String(peer.org_id))
    || (!me?.org_id && !peer.org_id && me?.group_name && peer.group_name && me.group_name === peer.group_name)
  ));
  const blockedByMe = Boolean(db.prepare("SELECT 1 FROM user_message_blocks WHERE blocker_id = ? AND blocked_id = ?").get(uid, pid));
  return {
    items: rows.map(hydrateMsg),
    peer: canRevealPeer ? { id: peer.id, username: peer.username, nickname: peer.nickname || peer.username } : { id: pid, username: "", nickname: "未知用户" },
    blockedByMe
  };
};

export const searchMessagePeers = (dataDir, user, keyword = "", siteConfig = {}) => {
  if (!user?.id) return [];
  const isAdm = isAdminUser(user);
  if (siteConfig.allowStudentDm === false && !isAdm) return [];
  const db = getDb(dataDir);
  const kw = String(keyword || "").trim().toLowerCase();
  const sameOrgOnly = !isAdm && (siteConfig.studentDmScope || "org") === "org";
  const hasOrgs = sameOrgOnly ? Boolean(db.prepare("SELECT 1 FROM org_units LIMIT 1").get()) : false;
  let rows;
  if (sameOrgOnly && hasOrgs) {
    rows = db.prepare("SELECT id, username, nickname, role FROM users WHERE COALESCE(disabled,0)=0 AND id != ? AND (COALESCE(org_id,'') = ? OR role = 'admin') ORDER BY nickname ASC LIMIT 50").all(user.id, String(user.orgId || ""));
  } else {
    rows = db.prepare("SELECT id, username, nickname, role FROM users WHERE COALESCE(disabled,0)=0 AND id != ? ORDER BY nickname ASC LIMIT 100").all(user.id);
  }
  const filtered = kw
    ? rows.filter((r) => `${r.nickname || ""} ${r.username || ""}`.toLowerCase().includes(kw))
    : rows;
  return filtered.slice(0, 20).map((r) => ({ id: r.id, username: r.username, nickname: r.nickname || r.username, role: r.role }));
};

export const markMessagesRead = (dataDir, userId, { ids = [], all = false, kind = "", unread = false } = {}) => {
  const db = getDb(dataDir);
  const uid = String(userId);
  const nextVal = unread ? 0 : 1;
  if (all && !unread) {
    if (kind === "notify") db.prepare("UPDATE user_messages SET is_read = 1 WHERE user_id = ? AND kind != 'dm' AND is_read = 0").run(uid);
    else if (kind === "dm") db.prepare("UPDATE user_messages SET is_read = 1 WHERE user_id = ? AND kind = 'dm' AND is_read = 0").run(uid);
    else db.prepare("UPDATE user_messages SET is_read = 1 WHERE user_id = ? AND is_read = 0").run(uid);
  } else if (Array.isArray(ids) && ids.length) {
    const clean = ids.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 200);
    if (clean.length) {
      const ph = clean.map(() => "?").join(",");
      db.prepare(`UPDATE user_messages SET is_read = ? WHERE user_id = ? AND id IN (${ph})`).run(nextVal, uid, ...clean);
    }
  }
  return { ok: true, unread: getUnreadMessageCount(dataDir, uid) };
};

export const setUserMessagePinned = (dataDir, userId, msgId, pinned = true) => {
  const db = getDb(dataDir);
  const uid = String(userId || "");
  const mid = String(msgId || "").trim();
  const row = db.prepare("SELECT id, meta_json FROM user_messages WHERE id = ? AND user_id = ?").get(mid, uid);
  if (!row) return { error: "消息不存在", statusCode: 404 };
  const meta = parseMeta(row.meta_json);
  meta.pinned = Boolean(pinned);
  db.prepare("UPDATE user_messages SET meta_json = ? WHERE id = ? AND user_id = ?").run(JSON.stringify(meta), mid, uid);
  return { ok: true, pinned: meta.pinned };
};

export const deleteUserMessage = (dataDir, userId, msgId) => {
  const res = getDb(dataDir).prepare("DELETE FROM user_messages WHERE id = ? AND user_id = ?").run(String(msgId || ""), String(userId));
  return res.changes ? { ok: true } : { error: "消息不存在", statusCode: 404 };
};

export const setUserMessageBlock = (dataDir, blockerId, blockedId, blocked = true) => {
  const db = getDb(dataDir);
  if (!blockerId || !blockedId || blockerId === blockedId) return { error: "无效操作" };
  if (blocked) {
    db.prepare("INSERT OR IGNORE INTO user_message_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)").run(String(blockerId), String(blockedId), shanghaiNowIso());
  } else {
    db.prepare("DELETE FROM user_message_blocks WHERE blocker_id = ? AND blocked_id = ?").run(String(blockerId), String(blockedId));
  }
  return { ok: true, blocked: Boolean(blocked) };
};
