/**
 * 班级课程包继承（org_subjects）与个人按课选修/退课/退班（user_subjects）核心存储。
 * 可见性公式：用户可见课程 = 全站公共课程（未绑组织）∪ 所在班级及上级祖先继承课程 ∪ 个人独立选修课程。
 * 数据保护红线：退班或退课仅收回课程入口，绝不删除 user_progress / 错题 / 笔记历史数据。
 */
import { getDb, withTx } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { buildOrgPathInfo, loadOrgGraph } from "./org-store.mjs";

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
  const boundBySubject = new Map();
  for (const r of allOrgSubRows) {
    if (!boundBySubject.has(r.subject_id)) boundBySubject.set(r.subject_id, new Set());
    boundBySubject.get(r.subject_id).add(r.org_id);
  }
  const inheritedSet = new Set();
  const directSet = new Set();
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
  }
  return { isSuperAdmin: Boolean(isSuperAdmin), boundBySubject, inheritedSet, directSet };
};

export const isSubjectVisible = (access, subjectId) => {
  if (!subjectId || access.isSuperAdmin) return true;
  const boundOrgs = access.boundBySubject.get(subjectId);
  if (!boundOrgs || boundOrgs.size === 0) return true; // 未绑定任何组织的课程默认全站公共
  return access.inheritedSet.has(subjectId) || access.directSet.has(subjectId);
};

export const filterVisibleSubjects = (dataDir, subjects = [], viewer = {}) => {
  const access = resolveCourseAccess(dataDir, viewer);
  return subjects
    .filter((s) => isSubjectVisible(access, s.id))
    .map((s) => {
      const bound = access.boundBySubject.get(s.id);
      const isPublic = !bound || bound.size === 0;
      const accessSource = isPublic
        ? "public"
        : (access.inheritedSet.has(s.id) ? "inherited" : (access.directSet.has(s.id) ? "direct" : "admin"));
      return { ...s, accessSource, isExclusive: !isPublic };
    });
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
