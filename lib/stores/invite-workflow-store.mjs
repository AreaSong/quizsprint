/**
 * 身份学号绑定、万能邀请码老号兑换与双向组织权限审批核心存储。
 * 安全不变量：
 * 1. 万能邀请码派生管理权限（grantRole = org_manager）强制走「管理员审批」生效，防止邀请码泄露导致越权；
 * 2. 管理员定向选人邀请（kind = direct_invite）需「受邀人同意」后生效，权责明确；
 * 3. 分级管理员仅可在自身管辖范围（管理权限仅限严格下级）发起或审批。
 */
import crypto from "node:crypto";
import { getDb, withTx } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { enrollUserSubjects } from "./course-access-store.mjs";
import { createUserMessage } from "./message-store.mjs";
import { buildOrgPathInfo, loadOrgGraph } from "./org-store.mjs";
import { consumeInviteCode, verifyInviteCodeOnly } from "./session-store.mjs";

const STUDENT_NO_RE = /^[a-zA-Z0-9_-]{3,32}$/;

const notifySafe = (dataDir, payload) => {
  try { createUserMessage(dataDir, payload); } catch { /* 站内消息失败不影响主事务 */ }
};

/** 绑定或更新学号/工号（普通用户首次自助绑定后锁定防随意篡改；管理员可覆盖修正） */
export const updateUserStudentNo = (dataDir, userId, rawStudentNo, { isAdmin = false } = {}) => {
  const db = getDb(dataDir);
  const uid = String(userId || "");
  const clean = String(rawStudentNo || "").trim();
  const row = db.prepare("SELECT id, student_no FROM users WHERE id = ?").get(uid);
  if (!row) return { error: "账号不存在" };
  if (!isAdmin && row.student_no) {
    return { error: "学号/工号已绑定锁定，如需修改请联系管理员" };
  }
  if (!clean) {
    if (!isAdmin) return { error: "请输入有效的学号或工号（3-32 位字母/数字/下划线/短横线）" };
    db.prepare("UPDATE users SET student_no = '' WHERE id = ?").run(uid);
    return { ok: true, studentNo: "" };
  }
  if (!STUDENT_NO_RE.test(clean)) {
    return { error: "学号/工号仅支持 3-32 位字母、数字、下划线或短横线" };
  }
  const dup = db.prepare("SELECT id FROM users WHERE LOWER(student_no) = LOWER(?) AND id != ?").get(clean, uid);
  if (dup) return { error: "该学号/工号已被其他账号绑定，如有疑问请联系管理员" };
  db.prepare("UPDATE users SET student_no = ? WHERE id = ?").run(clean, uid);
  return { ok: true, studentNo: clean };
};

const enrichRequests = (db, rows) => {
  if (!rows.length) return [];
  const graph = loadOrgGraph(db);
  const userIds = [...new Set(rows.flatMap((r) => [r.requester_user_id, r.target_user_id, r.approver_user_id]).filter(Boolean))];
  const uMap = new Map();
  if (userIds.length) {
    const ph = userIds.map(() => "?").join(",");
    for (const u of db.prepare(`SELECT id, username, nickname, student_no, group_name FROM users WHERE id IN (${ph})`).all(...userIds)) {
      uMap.set(u.id, { id: u.id, username: u.username, nickname: u.nickname || u.username, studentNo: u.student_no || "", groupName: u.group_name || "" });
    }
  }
  return rows.map((r) => {
    const orgInfo = buildOrgPathInfo(graph, r.org_id);
    return {
      id: r.id,
      kind: r.kind,
      inviteId: r.invite_id || "",
      orgId: r.org_id || "",
      orgName: orgInfo?.name || "",
      orgPath: orgInfo?.pathLabel || "",
      grantRole: r.grant_role === "org_manager" ? "org_manager" : "member",
      requester: uMap.get(r.requester_user_id) || (r.requester_user_id ? { id: r.requester_user_id, username: "管理员", nickname: "系统管理员" } : null),
      target: uMap.get(r.target_user_id) || null,
      approver: uMap.get(r.approver_user_id) || null,
      status: r.status,
      note: r.note || "",
      reviewNote: r.review_note || "",
      createdAt: r.created_at,
      decidedAt: r.decided_at || ""
    };
  });
};

/** 新用户注册使用管理权限码时自动挂起审批单（绝不直接授予管理权限） */
export const createPendingCodeApplyForNewUser = (dataDir, { user, invite }) => {
  if (!user?.id || !invite?.inviteId || !invite?.orgId) return null;
  const db = getDb(dataDir);
  const id = `opr_${crypto.randomUUID().slice(0, 10)}`;
  const now = shanghaiNowIso();
  db.prepare(`
    INSERT INTO org_permission_requests (id, kind, invite_id, org_id, grant_role, requester_user_id, target_user_id, status, note, created_at)
    VALUES (?, 'code_apply', ?, ?, 'org_manager', ?, ?, 'pending', '通过管理权限邀请码注册并申请', ?)
  `).run(id, invite.inviteId, invite.orgId, user.id, user.id, now);
  if (invite.createdBy && invite.createdBy !== "__admin__") {
    const orgInfo = buildOrgPathInfo(loadOrgGraph(db), invite.orgId);
    notifySafe(dataDir, {
      userId: invite.createdBy,
      category: "system",
      title: "新的组织管理权限审批申请",
      content: `用户「${user.nickname || user.username}」使用你创建的邀请码注册并申请成为【${orgInfo?.pathLabel || invite.orgId}】管理员，请前往「组织与学员 → 邀请码与门禁」审批。`,
      actionRoute: "#users?tab=invites"
    });
  }
  return id;
};

/** 新用户注册（普通/OAuth）成功后统一落实邀请码附带课程与管理权限待审批单 */
export const applyPostRegisterInviteEffects = (dataDir, user, invite) => {
  if (!user?.id || !invite) return;
  if (invite.subjectIds?.length) enrollUserSubjects(dataDir, user.id, invite.subjectIds, "invite");
  if (invite.grantRole === "org_manager") createPendingCodeApplyForNewUser(dataDir, { user, invite });
};

/** 已登录用户使用万能邀请码：支持纯课程码（仅接入指定课程）、普通入班码（跨班或显式需审走审批）及管理权限码（强制审批） */
export const redeemInviteCodeForUser = (dataDir, user, { code = "", note = "" } = {}) => {
  if (!user?.id) return { error: "请先登录账号" };
  const inv = verifyInviteCodeOnly(dataDir, code);
  if (inv.error) return inv;
  const hasSubjects = Array.isArray(inv.subjectIds) && inv.subjectIds.length > 0;
  if (!inv.orgId && !hasSubjects) {
    return { error: "该邀请码未绑定组织、班级或课程，仅适用于新账号注册" };
  }

  // 场景 A：纯课程邀请码（不加入任何班级，仅接入指定 1~N 门课程）
  if (!inv.orgId && hasSubjects) {
    const db = getDb(dataDir);
    let enrolled = { added: 0, subjectIds: [] };
    const ok = withTx(db, () => {
      if (!consumeInviteCode(dataDir, inv.inviteId)) return false;
      enrolled = enrollUserSubjects(dataDir, user.id, inv.subjectIds, "invite", { inTx: true });
      return true;
    });
    if (!ok) return { error: "该邀请码已达到使用次数上限或已失效" };
    return {
      ok: true,
      mode: "courses",
      addedCourses: enrolled.added,
      subjectIds: enrolled.subjectIds,
      msg: enrolled.added > 0 ? `已成功加入 ${enrolled.added} 门课程` : "该邀请码包含的课程你已全部拥有"
    };
  }

  const db = getDb(dataDir);
  const orgInfo = buildOrgPathInfo(loadOrgGraph(db), inv.orgId);
  if (!orgInfo) return { error: "该邀请码绑定的组织节点已不存在" };

  const curRow = db.prepare("SELECT id, username, nickname, org_id, role FROM users WHERE id = ?").get(user.id);
  if (!curRow) return { error: "账号不存在" };

  const needApproval = inv.grantRole === "org_manager"
    || inv.requireApproval
    || Boolean(curRow.org_id && curRow.org_id !== inv.orgId);

  if (inv.grantRole === "org_manager") {
    const alreadyMgr = db.prepare("SELECT 1 FROM org_managers WHERE org_id = ? AND user_id = ?").get(inv.orgId, user.id);
    if (alreadyMgr || curRow.role === "admin") return { error: "你已经拥有该组织的管理权限，无需重复申请" };
  } else if (curRow.org_id === inv.orgId) {
    return { error: `你当前已在「${orgInfo.pathLabel}」中，无需重复加入` };
  }

  if (needApproval) {
    const dup = db.prepare(`
      SELECT id FROM org_permission_requests
      WHERE kind = 'code_apply' AND target_user_id = ? AND org_id = ? AND grant_role = ? AND status = 'pending'
    `).get(user.id, inv.orgId, inv.grantRole);
    if (dup) return { error: "你已提交过相同的待审批申请，请耐心等待管理员审核" };

    const reqId = `opr_${crypto.randomUUID().slice(0, 10)}`;
    const now = shanghaiNowIso();
    const ok = withTx(db, () => {
      if (!consumeInviteCode(dataDir, inv.inviteId)) return false;
      db.prepare(`
        INSERT INTO org_permission_requests (id, kind, invite_id, org_id, grant_role, requester_user_id, target_user_id, status, note, created_at)
        VALUES (?, 'code_apply', ?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(reqId, inv.inviteId, inv.orgId, inv.grantRole, user.id, user.id, String(note || "").trim().slice(0, 120), now);
      return true;
    });
    if (!ok) return { error: "该邀请码已达到使用次数上限或已失效" };
    if (inv.createdBy && inv.createdBy !== "__admin__" && inv.createdBy !== user.id) {
      const roleTxt = inv.grantRole === "org_manager" ? "组织管理员权限" : "加入班级";
      notifySafe(dataDir, {
        userId: inv.createdBy,
        category: "system",
        title: `新的${roleTxt}审批申请`,
        content: `用户「${curRow.nickname || curRow.username}」通过邀请码申请【${orgInfo.pathLabel}】的${roleTxt}，请前往「组织与学员 → 邀请码与门禁」审批。`,
        actionRoute: "#users?tab=invites"
      });
    }
    return {
      ok: true,
      mode: "pending",
      requestId: reqId,
      grantRole: inv.grantRole,
      orgPath: orgInfo.pathLabel,
      msg: inv.grantRole === "org_manager"
        ? `已提交「${orgInfo.pathLabel}」管理权限申请，等待管理员审批后生效`
        : `已提交加入「${orgInfo.pathLabel}」的申请，等待管理员审批后生效`
    };
  }

  // 免审直通入班（若同时附带额外课程包一并接入）
  const ok = withTx(db, () => {
    if (!consumeInviteCode(dataDir, inv.inviteId)) return false;
    db.prepare("UPDATE users SET org_id = ?, group_name = ? WHERE id = ?").run(inv.orgId, orgInfo.name, user.id);
    if (hasSubjects) enrollUserSubjects(dataDir, user.id, inv.subjectIds, "invite", { inTx: true });
    return true;
  });
  if (!ok) return { error: "该邀请码已达到使用次数上限或已失效" };
  return {
    ok: true,
    mode: "joined",
    orgId: inv.orgId,
    orgPath: orgInfo.pathLabel,
    msg: `已成功加入「${orgInfo.pathLabel}」`
  };
};

/** 管理员定向选人发送组织管理权限邀请（需受邀人同意后才正式生效） */
export const sendDirectOrgManagerInvite = (dataDir, actor, { orgId = "", targetUserId = "", note = "" } = {}) => {
  const db = getDb(dataDir);
  const cleanOrgId = String(orgId || "").trim();
  const cleanTargetId = String(targetUserId || "").trim();
  if (!cleanOrgId || !cleanTargetId) return { error: "请选择目标组织节点与受邀账号" };

  const orgInfo = buildOrgPathInfo(loadOrgGraph(db), cleanOrgId);
  if (!orgInfo) return { error: "目标组织节点不存在" };
  if (!actor.isSuperAdmin) {
    const strictSet = new Set(actor.scope?.strictDescendantOrgIds || []);
    if (!strictSet.has(cleanOrgId)) return { error: "分级管理员仅可邀请下级组织节点的管理员" };
  }
  const target = db.prepare("SELECT id, username, nickname, disabled FROM users WHERE id = ?").get(cleanTargetId);
  if (!target || target.disabled) return { error: "受邀账号不存在或已被冻结" };
  if (db.prepare("SELECT 1 FROM org_managers WHERE org_id = ? AND user_id = ?").get(cleanOrgId, cleanTargetId)) {
    return { error: "该账号已是此组织节点的管理员" };
  }
  const dup = db.prepare(`
    SELECT id FROM org_permission_requests
    WHERE kind = 'direct_invite' AND org_id = ? AND target_user_id = ? AND status = 'pending'
  `).get(cleanOrgId, cleanTargetId);
  if (dup) return { error: "已向该账号发送过待确认的管理邀请，请勿重复发送" };

  const id = `opr_${crypto.randomUUID().slice(0, 10)}`;
  const now = shanghaiNowIso();
  const inviterId = actor.user?.id || "__admin__";
  const inviterName = actor.user?.nickname || actor.user?.username || "超级管理员";
  db.prepare(`
    INSERT INTO org_permission_requests (id, kind, org_id, grant_role, requester_user_id, target_user_id, status, note, created_at)
    VALUES (?, 'direct_invite', ?, 'org_manager', ?, ?, 'pending', ?, ?)
  `).run(id, cleanOrgId, inviterId, cleanTargetId, String(note || "").trim().slice(0, 120), now);

  notifySafe(dataDir, {
    userId: cleanTargetId,
    category: "system",
    senderId: actor.user?.id || "",
    senderName: inviterName,
    title: `管理权限邀请：${orgInfo.name}`,
    content: `${inviterName} 邀请你担任【${orgInfo.pathLabel}】的组织管理员${note ? `（留言：${note}）` : ""}。请前往「个人中心 → 资料与偏好」同意或拒绝。`,
    actionRoute: "#account"
  });
  return { ok: true, request: enrichRequests(db, [db.prepare("SELECT * FROM org_permission_requests WHERE id = ?").get(id)])[0] };
};

/** 受邀人同意或拒绝管理员发来的定向管理邀请 */
export const respondDirectOrgInvite = (dataDir, user, requestId, { accept = false, note = "" } = {}) => {
  const db = getDb(dataDir);
  const cleanId = String(requestId || "").trim();
  const out = withTx(db, () => {
    const row = db.prepare("SELECT * FROM org_permission_requests WHERE id = ? AND kind = 'direct_invite'").get(cleanId);
    if (!row) return { error: "邀请记录不存在" };
    if (row.target_user_id !== user.id) return { error: "无权操作他人的管理邀请" };
    if (row.status !== "pending") return { error: "该邀请已被处理或撤回" };
    const now = shanghaiNowIso();
    const nextStatus = accept ? "approved" : "rejected";
    db.prepare("UPDATE org_permission_requests SET status = ?, approver_user_id = ?, review_note = ?, decided_at = ? WHERE id = ?")
      .run(nextStatus, user.id, String(note || "").trim().slice(0, 120), now, cleanId);
    if (accept) {
      db.prepare("INSERT OR IGNORE INTO org_managers (org_id, user_id, created_at) VALUES (?, ?, ?)").run(row.org_id, user.id, now);
    }
    return { ok: true, status: nextStatus, row };
  });
  if (out.error) return out;
  const orgInfo = buildOrgPathInfo(loadOrgGraph(db), out.row.org_id);
  if (out.row.requester_user_id && out.row.requester_user_id !== "__admin__") {
    notifySafe(dataDir, {
      userId: out.row.requester_user_id,
      category: "system",
      title: `管理邀请已${accept ? "同意生效" : "被拒绝"}`,
      content: `用户「${user.nickname || user.username}」已${accept ? "同意担任" : "拒绝担任"}【${orgInfo?.pathLabel || out.row.org_id}】组织管理员。`,
      actionRoute: "#users?tab=orgs"
    });
  }
  return { ok: true, status: out.status, orgPath: orgInfo?.pathLabel || "" };
};

/** 查询当前登录用户的：待确认定向管理邀请 + 已提交的邀请码申请记录 */
export const listMyPermissionItems = (dataDir, userId) => {
  const db = getDb(dataDir);
  const incomingRows = db.prepare(`
    SELECT * FROM org_permission_requests
    WHERE kind = 'direct_invite' AND target_user_id = ? AND status = 'pending'
    ORDER BY created_at DESC LIMIT 20
  `).all(String(userId || ""));
  const myApplyRows = db.prepare(`
    SELECT * FROM org_permission_requests
    WHERE kind = 'code_apply' AND target_user_id = ?
    ORDER BY created_at DESC LIMIT 15
  `).all(String(userId || ""));
  return {
    incomingInvites: enrichRequests(db, incomingRows),
    myApplications: enrichRequests(db, myApplyRows)
  };
};

/** 管理员查询管辖范围内的待审批申请与近期审批记录 */
export const listAdminPermissionRequests = (dataDir, actor) => {
  const db = getDb(dataDir);
  const rows = db.prepare("SELECT * FROM org_permission_requests ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 100").all();
  const visible = actor.isSuperAdmin
    ? rows
    : rows.filter((r) => {
        if (r.grant_role === "org_manager") return actor.scope?.strictDescendantOrgIds?.includes(r.org_id);
        return actor.manageableSet?.has(r.org_id);
      });
  return enrichRequests(db, visible);
};

/** 管理员批准或驳回用户的邀请码申请单 */
export const reviewCodeApplyRequest = (dataDir, actor, requestId, { approve = false, reviewNote = "" } = {}) => {
  const db = getDb(dataDir);
  const cleanId = String(requestId || "").trim();
  const out = withTx(db, () => {
    const row = db.prepare("SELECT * FROM org_permission_requests WHERE id = ? AND kind = 'code_apply'").get(cleanId);
    if (!row) return { error: "申请记录不存在" };
    if (row.status !== "pending") return { error: "该申请已被处理" };
    if (!actor.isSuperAdmin) {
      const allowed = row.grant_role === "org_manager"
        ? new Set(actor.scope?.strictDescendantOrgIds || []).has(row.org_id)
        : actor.manageableSet?.has(row.org_id);
      if (!allowed) return { error: "无权审批该组织节点的申请" };
    }
    const orgInfo = buildOrgPathInfo(loadOrgGraph(db), row.org_id);
    if (approve && !orgInfo) return { error: "目标组织节点已不存在" };
    const now = shanghaiNowIso();
    const nextStatus = approve ? "approved" : "rejected";
    db.prepare("UPDATE org_permission_requests SET status = ?, approver_user_id = ?, review_note = ?, decided_at = ? WHERE id = ?")
      .run(nextStatus, actor.user?.id || "__admin__", String(reviewNote || "").trim().slice(0, 120), now, cleanId);
    if (approve) {
      if (row.grant_role === "org_manager") {
        db.prepare("INSERT OR IGNORE INTO org_managers (org_id, user_id, created_at) VALUES (?, ?, ?)").run(row.org_id, row.target_user_id, now);
      } else {
        db.prepare("UPDATE users SET org_id = ?, group_name = ? WHERE id = ?").run(row.org_id, orgInfo.name, row.target_user_id);
      }
    }
    return { ok: true, status: nextStatus, row, orgPath: orgInfo?.pathLabel || "" };
  });
  if (out.error) return out;
  const roleTxt = out.row.grant_role === "org_manager" ? "组织管理员权限" : "加入班级";
  notifySafe(dataDir, {
    userId: out.row.target_user_id,
    category: "system",
    title: `${roleTxt}申请已${approve ? "通过" : "被驳回"}`,
    content: `你申请【${out.orgPath || out.row.org_id}】的${roleTxt}已${approve ? "获批并立即生效" : "被管理员驳回"}${reviewNote ? `（说明：${reviewNote}）` : ""}。`,
    actionRoute: "#account"
  });
  return { ok: true, status: out.status, orgPath: out.orgPath, grantRole: out.row.grant_role, targetUserId: out.row.target_user_id };
};
