/**
 * 班级课程包继承（org_subjects）与个人按课选修/退课/退班（user_subjects）核心存储。
 * 可见性公式：用户可见课程 = 全站公共课程（未绑组织）∪ 所在班级及上级祖先继承课程 ∪ 个人独立选修课程。
 * 数据保护红线：退班或退课仅收回课程入口，绝不删除 user_progress / 错题 / 笔记历史数据。
 */
import crypto from "node:crypto";
import { getDb, withTx } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { buildOrgPathInfo, loadOrgGraph } from "./org-store.mjs";
import { loadCatalogMap, resolveCatalogCodePrefix, resolveSubjectCatalogNodeMeta } from "./catalog-store.mjs";

/** 沿组织树向上收集非空组织号，形成连锁编码前缀（如学院 CS + 专业 SE -> CS-SE-；单级组织号保留 SE；公共课 PUB） */
const resolveOrgCodePrefix = (db, orgId = "") => {
  const cleanOrg = String(orgId || "").trim();
  if (!cleanOrg) return "PUB";
  let cur = cleanOrg;
  const seen = new Set();
  const codes = [];
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const row = db.prepare("SELECT parent_id, code FROM org_units WHERE id = ?").get(cur);
    if (!row) break;
    const raw = String(row.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").replace(/[-_]+$/, "");
    if (raw) codes.unshift(raw.slice(0, 10));
    cur = String(row.parent_id || "");
  }
  if (codes.length >= 2) return `${codes.slice(0, 3).join("-")}-`;
  if (codes.length === 1) return codes[0];
  return "PRO";
};

/** 为未手填学科号的新科目自动分配全局唯一短码（优先按独立分类目录前缀如 CS-SE-001，其次按组织号，公共课 PUB001） */
export const allocateSubjectCode = (db, { catalogNodeId = "", orgId = "" } = {}) => {
  const prefix = resolveCatalogCodePrefix(db, catalogNodeId) || resolveOrgCodePrefix(db, orgId);
  const used = new Set(db.prepare("SELECT LOWER(code) AS c FROM subjects WHERE code != ''").all().map((r) => r.c));
  for (let n = 1; n <= 9999; n += 1) {
    const cand = `${prefix}${String(n).padStart(3, "0")}`;
    if (!used.has(cand.toLowerCase())) return cand;
  }
  return `${prefix}${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
};

/** 新建科目时若指定了所属组织/专业，在同事务内同步加入该组织课程包 */
export const bindSubjectToOrgInTx = (db, subjectId, orgId, now) => {
  const cleanOrg = String(orgId || "").trim();
  if (!cleanOrg || !db.prepare("SELECT 1 FROM org_units WHERE id = ?").get(cleanOrg)) return false;
  db.prepare("INSERT OR IGNORE INTO org_subjects (org_id, subject_id, created_at) VALUES (?, ?, ?)").run(cleanOrg, subjectId, now);
  return true;
};

/** 科目删除时的关联表级联清理（组织课程包、个人选修、学科管理员） */
export const cleanupDeletedSubjectLinks = (db, subjectId) => {
  for (const tbl of ["org_subjects", "user_subjects", "subject_managers"]) {
    try { db.prepare(`DELETE FROM ${tbl} WHERE subject_id = ?`).run(subjectId); } catch { /* ignore */ }
  }
};

const getAncestorOrgIds = (graph, orgId) => {
  const out = [];
  let cur = String(orgId || "");
  const seen = new Set();
  while (cur && !seen.has(cur) && graph.byId.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = String(graph.byId.get(cur)?.parentId || "");
  }
  return out;
};

/** 查询某个组织节点直接绑定的课程 ID 列表 */
export const listOrgDirectSubjectIds = (dataDir, orgId) =>
  getDb(dataDir).prepare("SELECT subject_id FROM org_subjects WHERE org_id = ? ORDER BY created_at ASC").all(String(orgId || "")).map((r) => r.subject_id);

/** 批量设置某个组织节点的课程包（事务替换） */
export const setOrgSubjectIds = (dataDir, orgId, subjectIds = []) => {
  const db = getDb(dataDir);
  const cleanOrg = String(orgId || "").trim();
  if (!db.prepare("SELECT 1 FROM org_units WHERE id = ?").get(cleanOrg)) {
    return { error: "目标组织节点不存在" };
  }
  const cleanIds = [...new Set((Array.isArray(subjectIds) ? subjectIds : []).map((s) => String(s || "").trim()).filter(Boolean))];
  const validSet = new Set(db.prepare("SELECT id FROM subjects").all().map((r) => r.id));
  const finalIds = cleanIds.filter((id) => validSet.has(id));
  const now = shanghaiNowIso();
  withTx(db, () => {
    db.prepare("DELETE FROM org_subjects WHERE org_id = ?").run(cleanOrg);
    const stmt = db.prepare("INSERT OR IGNORE INTO org_subjects (org_id, subject_id, created_at) VALUES (?, ?, ?)");
    for (const sid of finalIds) stmt.run(cleanOrg, sid, now);
  });
  return { ok: true, orgId: cleanOrg, subjectIds: finalIds };
};

/** 为用户独立添加 1~N 门课程（幂等；支持由外层事务调用时传入 inTx: true 避免嵌套事务） */
export const enrollUserSubjects = (dataDir, userId, subjectIds = [], source = "invite", { inTx = false } = {}) => {
  const db = getDb(dataDir);
  const uid = String(userId || "").trim();
  if (!uid) return { added: 0, subjectIds: [] };
  const validSet = new Set(db.prepare("SELECT id FROM subjects").all().map((r) => r.id));
  const cleanIds = [...new Set((Array.isArray(subjectIds) ? subjectIds : []).map((s) => String(s || "").trim()).filter((id) => validSet.has(id)))];
  if (!cleanIds.length) return { added: 0, subjectIds: [] };
  const now = shanghaiNowIso();
  let added = 0;
  const runInsert = () => {
    const stmt = db.prepare("INSERT OR IGNORE INTO user_subjects (user_id, subject_id, source, created_at) VALUES (?, ?, ?, ?)");
    for (const sid of cleanIds) {
      const res = stmt.run(uid, sid, String(source || "invite").slice(0, 24), now);
      if (res.changes) added += 1;
    }
  };
  if (inTx) runInsert();
  else withTx(db, runInsert);
  return { added, subjectIds: cleanIds };
};

/** 退出单门独立选修课程（不删除任何刷题进度、错题与笔记） */
export const leaveUserSubject = (dataDir, userId, subjectId) => {
  const db = getDb(dataDir);
  const uid = String(userId || "").trim();
  const sid = String(subjectId || "").trim();
  const res = db.prepare("DELETE FROM user_subjects WHERE user_id = ? AND subject_id = ?").run(uid, sid);
  if (!res.changes) return { error: "未单独加入该课程（若为班级继承课程，请通过退出班级收回）" };
  return { ok: true, subjectId: sid };
};

/** 退出当前所在班级（收回全部班级继承课程，但保留历史刷题记录与个人独立选修课程） */
export const leaveUserOrg = (dataDir, userId) => {
  const db = getDb(dataDir);
  const uid = String(userId || "").trim();
  const row = db.prepare("SELECT id, org_id, group_name FROM users WHERE id = ?").get(uid);
  if (!row) return { error: "账号不存在" };
  if (!row.org_id && !row.group_name) return { error: "当前未加入任何组织或班级" };
  db.prepare("UPDATE users SET org_id = '', group_name = '' WHERE id = ?").run(uid);
  return { ok: true };
};

/** 计算某位观察者（访客/学员/分级管理员/超管）的课程访问权限集合 */
export const resolveCourseAccess = (dataDir, { user = null, isSuperAdmin = false, manageableOrgIds = [] } = {}) => {
  const db = getDb(dataDir);
  const allOrgSubRows = db.prepare("SELECT org_id, subject_id FROM org_subjects").all();
  const subMetaRows = db.prepare("SELECT id, catalog_node_id, visibility FROM subjects").all();
  const subjectVisMap = new Map(subMetaRows.map((r) => [r.id, { catalogNodeId: String(r.catalog_node_id || ""), visibility: r.visibility === "org" ? "org" : "public" }]));
  const boundBySubject = new Map();
  for (const r of allOrgSubRows) {
    if (!boundBySubject.has(r.subject_id)) boundBySubject.set(r.subject_id, new Set());
    boundBySubject.get(r.subject_id).add(r.org_id);
  }
  const inheritedSet = new Set();
  const directSet = new Set();
  const managedSet = new Set();
  if (user?.id) {
    const graph = loadOrgGraph(db);
    const orgScope = new Set([
      ...getAncestorOrgIds(graph, user.orgId || ""),
      ...(Array.isArray(manageableOrgIds) ? manageableOrgIds : [])
    ]);
    for (const r of allOrgSubRows) {
      if (orgScope.has(r.org_id)) inheritedSet.add(r.subject_id);
    }
    for (const r of db.prepare("SELECT subject_id FROM user_subjects WHERE user_id = ?").all(user.id)) {
      directSet.add(r.subject_id);
    }
    for (const r of db.prepare("SELECT subject_id FROM subject_managers WHERE user_id = ?").all(user.id)) {
      managedSet.add(r.subject_id);
    }
  }
  return { isSuperAdmin: Boolean(isSuperAdmin), boundBySubject, subjectVisMap, inheritedSet, directSet, managedSet };
};

const isSubjectRestrictedToOrg = (access, subjectId) => {
  const meta = access.subjectVisMap?.get(subjectId);
  if (meta?.visibility === "org") return true;
  if (meta?.catalogNodeId) return false; // 挂在公开题库目录且 visibility=public 的课程对所有人可见
  const boundOrgs = access.boundBySubject.get(subjectId);
  return Boolean(boundOrgs && boundOrgs.size > 0);
};

export const isSubjectVisible = (access, subjectId) => {
  if (!subjectId || access.isSuperAdmin) return true;
  if (!isSubjectRestrictedToOrg(access, subjectId)) return true;
  return access.inheritedSet.has(subjectId) || access.directSet.has(subjectId) || Boolean(access.managedSet?.has(subjectId));
};

const resolveSubjectCatalogMeta = (graph, boundOrgIds) => {
  if (!boundOrgIds || boundOrgIds.size === 0) {
    return { collegeId: "", collegeName: "", collegeCode: "", majorId: "", majorName: "", majorCode: "" };
  }
  for (const orgId of boundOrgIds) {
    const info = buildOrgPathInfo(graph, orgId);
    if (!info) continue;
    const byId = graph.byId;
    const collegeId = info.collegeId || info.schoolId || "";
    const collegeNode = collegeId ? byId.get(collegeId) : null;
    const majorId = info.majorId || (!collegeId ? info.id : "");
    const majorNode = majorId ? byId.get(majorId) : null;
    if (collegeNode?.name || majorNode?.name) {
      return {
        collegeId,
        collegeName: collegeNode?.name || "",
        collegeCode: collegeNode?.code || "",
        majorId,
        majorName: majorNode?.name || "",
        majorCode: majorNode?.code || ""
      };
    }
  }
  return { collegeId: "", collegeName: "", collegeCode: "", majorId: "", majorName: "", majorCode: "" };
};

export const filterVisibleSubjects = (dataDir, subjects = [], viewer = {}) => {
  const access = resolveCourseAccess(dataDir, viewer);
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const { byId: catalogById } = loadCatalogMap(db);
  return subjects
    .filter((s) => isSubjectVisible(access, s.id))
    .map((s) => {
      const bound = access.boundBySubject.get(s.id);
      const isPublic = !isSubjectRestrictedToOrg(access, s.id);
      const accessSource = isPublic
        ? "public"
        : (access.managedSet?.has(s.id) ? "manager"
          : (access.inheritedSet.has(s.id) ? "inherited" : (access.directSet.has(s.id) ? "direct" : "admin")));
      const enrolled = access.directSet.has(s.id) || access.inheritedSet.has(s.id);
      const enrollSource = access.inheritedSet.has(s.id) ? "inherited" : (access.directSet.has(s.id) ? "direct" : "");
      const catalog = resolveSubjectCatalogNodeMeta(catalogById, s.catalogNodeId) || resolveSubjectCatalogMeta(graph, bound);
      return { ...s, ...catalog, accessSource, isExclusive: !isPublic, enrolled, enrollSource };
    });
};

/** 学员自助按课程 ID 或课程编号加入「我的学习」（仅允许公开课或本人有权限的课程） */
export const joinUserSubject = (dataDir, { user, isSuperAdmin = false, subjectId = "", code = "" } = {}) => {
  if (!user?.id) return { error: "请先登录账号" };
  const db = getDb(dataDir);
  const cleanId = String(subjectId || "").trim();
  const cleanCode = String(code || "").trim();
  if (!cleanId && !cleanCode) return { error: "请提供课程 ID 或课程编号" };
  const row = cleanId
    ? db.prepare("SELECT id, name, code FROM subjects WHERE id = ?").get(cleanId)
    : db.prepare("SELECT id, name, code FROM subjects WHERE LOWER(code) = LOWER(?)").get(cleanCode);
  if (!row) return { error: cleanCode ? `未找到编号为「${cleanCode}」的课程` : "目标课程不存在" };
  const access = resolveCourseAccess(dataDir, { user, isSuperAdmin });
  if (!isSubjectVisible(access, row.id)) {
    return { error: "该课程为指定班级专属课程，请通过班级或课程邀请链接加入" };
  }
  const out = enrollUserSubjects(dataDir, user.id, [row.id], cleanCode ? "code" : "square");
  return { ok: true, added: out.added, subject: { id: row.id, name: row.name, code: row.code || "" } };
};

export const filterVisibleBanks = (dataDir, banks = [], viewer = {}) => {
  const access = resolveCourseAccess(dataDir, viewer);
  if (access.isSuperAdmin) return banks;
  return banks.filter((b) => !b.subjectId || isSubjectVisible(access, b.subjectId));
};

/** 个人中心「我的班级与课程」完整视图数据 */
export const getMyCoursesSummary = (dataDir, user) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  const orgInfo = user?.orgId ? buildOrgPathInfo(graph, user.orgId) : null;
  const allSubjects = db.prepare("SELECT id, name, term, exam_date FROM subjects ORDER BY sort_order ASC, created_at ASC").all();
  const subById = new Map(allSubjects.map((s) => [s.id, { id: s.id, name: s.name, term: s.term || "", examDate: s.exam_date || "" }]));

  const access = resolveCourseAccess(dataDir, { user, isSuperAdmin: false });
  const inheritedCourses = [...access.inheritedSet].map((sid) => subById.get(sid)).filter(Boolean);
  const directRows = db.prepare("SELECT subject_id, source, created_at FROM user_subjects WHERE user_id = ? ORDER BY created_at DESC").all(user.id);
  const directCourses = directRows
    .map((r) => {
      const sub = subById.get(r.subject_id);
      return sub ? { ...sub, source: r.source, enrolledAt: r.created_at, alsoInherited: access.inheritedSet.has(r.subject_id) } : null;
    })
    .filter(Boolean);

  return {
    org: orgInfo ? { id: orgInfo.id, name: orgInfo.name, pathLabel: orgInfo.pathLabel } : (user?.groupName ? { id: "", name: user.groupName, pathLabel: user.groupName } : null),
    inheritedCourses,
    directCourses
  };
};

/** 查询某位用户担任学科管理员的全部科目 ID 列表 */
export const listManagedSubjectIds = (dataDir, userId) => {
  const uid = String(userId || "").trim();
  if (!uid) return [];
  return getDb(dataDir).prepare("SELECT subject_id FROM subject_managers WHERE user_id = ? ORDER BY created_at ASC").all(uid).map((r) => r.subject_id);
};

/** 查询某个科目已指派的学科管理员列表 */
export const listSubjectManagers = (dataDir, subjectId) => {
  const sid = String(subjectId || "").trim();
  if (!sid) return [];
  return getDb(dataDir).prepare(`
    SELECT u.id, u.username, u.nickname, u.student_no, u.group_name, sm.created_at
    FROM subject_managers sm
    JOIN users u ON u.id = sm.user_id
    WHERE sm.subject_id = ?
    ORDER BY sm.created_at ASC
  `).all(sid).map((r) => ({
    id: r.id,
    username: r.username,
    displayName: r.nickname || r.username,
    studentNo: r.student_no || "",
    groupName: r.group_name || "",
    assignedAt: r.created_at
  }));
};

/** 批量设置某个科目的学科管理员（事务替换，仅允许有效非禁用账号） */
export const setSubjectManagers = (dataDir, subjectId, userIds = []) => {
  const db = getDb(dataDir);
  const sid = String(subjectId || "").trim();
  if (!db.prepare("SELECT 1 FROM subjects WHERE id = ?").get(sid)) return { error: "目标科目不存在" };
  const cleanIds = [...new Set((Array.isArray(userIds) ? userIds : []).map((x) => String(x || "").trim()).filter(Boolean))];
  const validIds = [];
  if (cleanIds.length) {
    const ph = cleanIds.map(() => "?").join(",");
    const rows = db.prepare(`SELECT id FROM users WHERE id IN (${ph}) AND disabled = 0`).all(...cleanIds);
    const okSet = new Set(rows.map((r) => r.id));
    for (const id of cleanIds) if (okSet.has(id)) validIds.push(id);
  }
  const now = shanghaiNowIso();
  withTx(db, () => {
    db.prepare("DELETE FROM subject_managers WHERE subject_id = ?").run(sid);
    const stmt = db.prepare("INSERT OR IGNORE INTO subject_managers (subject_id, user_id, created_at) VALUES (?, ?, ?)");
    for (const uid of validIds) stmt.run(sid, uid, now);
  });
  return { ok: true, subjectId: sid, managers: listSubjectManagers(dataDir, sid) };
};

/** 供后台管理端使用的科目目录（含学科号、题库数、题数、已指派学科管理员） */
export const listSubjectsAdminCatalog = (dataDir, store) => {
  const db = getDb(dataDir);
  const subjects = store.listSubjects();
  const mgrRows = db.prepare(`
    SELECT sm.subject_id, u.id, u.username, u.nickname, u.student_no
    FROM subject_managers sm
    JOIN users u ON u.id = sm.user_id
    ORDER BY sm.created_at ASC
  `).all();
  const bySub = new Map();
  for (const r of mgrRows) {
    if (!bySub.has(r.subject_id)) bySub.set(r.subject_id, []);
    bySub.get(r.subject_id).push({
      id: r.id,
      username: r.username,
      displayName: r.nickname || r.username,
      studentNo: r.student_no || ""
    });
  }
  return subjects.map((s) => ({ ...s, managers: bySub.get(s.id) || [] }));
};

/**
 * 批量给用户追加或移除独立课程（支持传 subjectIds 与/或 subjectCodes，学科号不区分大小写）。
 * 仅操作 user_subjects，绝不删除历史刷题进度与错题记录。
 */
export const batchAssignUsersSubjects = (dataDir, { userIds = [], subjectIds = [], subjectCodes = [], mode = "add" } = {}) => {
  const db = getDb(dataDir);
  const cleanUsers = [...new Set((Array.isArray(userIds) ? userIds : []).map((x) => String(x || "").trim()).filter(Boolean))];
  if (!cleanUsers.length) return { error: "请至少选择 1 位目标用户" };
  const allSubs = db.prepare("SELECT id, code FROM subjects").all();
  const idSet = new Set(allSubs.map((s) => s.id));
  const codeMap = new Map(allSubs.filter((s) => s.code).map((s) => [String(s.code).toLowerCase(), s.id]));
  const targetSubIds = new Set();
  for (const id of (Array.isArray(subjectIds) ? subjectIds : [])) {
    const clean = String(id || "").trim();
    if (idSet.has(clean)) targetSubIds.add(clean);
  }
  const unknownCodes = [];
  for (const code of (Array.isArray(subjectCodes) ? subjectCodes : [])) {
    const clean = String(code || "").trim();
    if (!clean) continue;
    const hit = codeMap.get(clean.toLowerCase());
    if (hit) targetSubIds.add(hit);
    else unknownCodes.push(clean);
  }
  if (unknownCodes.length) return { error: `未找到以下学科号：${unknownCodes.join("、")}` };
  const finalSubIds = [...targetSubIds];
  if (!finalSubIds.length) return { error: "请至少选择或输入 1 门有效课程/学科号" };

  const act = mode === "remove" ? "remove" : "add";
  const now = shanghaiNowIso();
  let affected = 0;
  withTx(db, () => {
    const ph = cleanUsers.map(() => "?").join(",");
    const validUsers = db.prepare(`SELECT id FROM users WHERE id IN (${ph})`).all(...cleanUsers).map((r) => r.id);
    if (act === "add") {
      const stmt = db.prepare("INSERT OR IGNORE INTO user_subjects (user_id, subject_id, source, created_at) VALUES (?, ?, 'admin', ?)");
      for (const uid of validUsers) {
        for (const sid of finalSubIds) affected += stmt.run(uid, sid, now).changes;
      }
    } else {
      const stmt = db.prepare("DELETE FROM user_subjects WHERE user_id = ? AND subject_id = ?");
      for (const uid of validUsers) {
        for (const sid of finalSubIds) affected += stmt.run(uid, sid).changes;
      }
    }
  });
  return { ok: true, mode: act, userCount: cleanUsers.length, subjectIds: finalSubIds, affected };
};
