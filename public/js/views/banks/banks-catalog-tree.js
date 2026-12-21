import { escapeHtml } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";

const PUBLIC_COLLEGE_KEY = "__public__";

const getOrCreateCollege = (colleges, key, name, code, isPublic = false) => {
  if (!colleges.has(key)) {
    colleges.set(key, {
      nodeKey: `college:${key}`,
      id: key,
      name,
      code: code || (isPublic ? "PUB" : ""),
      isPublic,
      courseCount: 0,
      majors: new Map()
    });
  }
  return colleges.get(key);
};

const getOrCreateMajor = (college, key, name, code) => {
  if (!college.majors.has(key)) {
    college.majors.set(key, {
      nodeKey: `major:${key}`,
      id: key,
      name,
      code: code || "",
      courseCount: 0
    });
  }
  return college.majors.get(key);
};

/** 构建「学院 → 专业」两级展开目录树 */
export const buildCatalogTree = (subjects = [], banks = []) => {
  const banksBySub = new Map();
  for (const b of banks) {
    const sid = b.subjectId || "__none__";
    banksBySub.set(sid, (banksBySub.get(sid) || 0) + 1);
  }

  const colleges = new Map();
  let totalCourses = 0;

  for (const s of subjects) {
    if (!(banksBySub.get(s.id) > 0)) continue;
    totalCourses += 1;
    const hasCollege = Boolean(s.collegeName);
    const cKey = hasCollege ? (s.collegeId || s.collegeName) : PUBLIC_COLLEGE_KEY;
    const cName = hasCollege ? s.collegeName : "公共与通识";
    const cCode = hasCollege ? (s.collegeCode || "") : "PUB";
    const col = getOrCreateCollege(colleges, cKey, cName, cCode, !hasCollege);
    col.courseCount += 1;
    if (s.majorName) {
      const mKey = `${cKey}::${s.majorId || s.majorName}`;
      const maj = getOrCreateMajor(col, mKey, s.majorName, s.majorCode || "");
      maj.courseCount += 1;
    }
  }

  if (banksBySub.get("__none__") > 0) {
    totalCourses += 1;
    const col = getOrCreateCollege(colleges, PUBLIC_COLLEGE_KEY, "公共与通识", "PUB", true);
    col.courseCount += 1;
  }

  const list = [...colleges.values()]
    .sort((a, b) => Number(a.isPublic) - Number(b.isPublic))
    .map((c) => ({ ...c, majors: [...c.majors.values()] }));
  return { list, totalCourses };
};

/** 判断课程是否属于当前选中的「学院 / 专业」节点 */
export const matchCourseToCatalogNode = (course, activeNode) => {
  if (!activeNode || activeNode === "all") return true;
  if (activeNode.startsWith("college:")) {
    const cId = activeNode.slice(8);
    if (cId === PUBLIC_COLLEGE_KEY) return !course.collegeName;
    return (course.collegeId || course.collegeName) === cId;
  }
  if (activeNode.startsWith("major:")) {
    const mKey = activeNode.slice(6);
    if (!course.majorName) return false;
    const cKey = course.collegeName ? (course.collegeId || course.collegeName) : PUBLIC_COLLEGE_KEY;
    return `${cKey}::${course.majorId || course.majorName}` === mKey;
  }
  return true;
};

/** 计算当前选中节点的面包屑路径 */
export const getCatalogBreadcrumb = (activeNode, treeList = []) => {
  if (!activeNode || activeNode === "all") return [{ key: "all", label: "全部课程" }];
  for (const col of treeList) {
    if (col.nodeKey === activeNode) {
      return [{ key: "all", label: "全部课程" }, { key: col.nodeKey, label: col.name }];
    }
    for (const maj of col.majors) {
      if (maj.nodeKey === activeNode) {
        return [
          { key: "all", label: "全部课程" },
          { key: col.nodeKey, label: col.name },
          { key: maj.nodeKey, label: maj.name }
        ];
      }
    }
  }
  return [{ key: "all", label: "全部课程" }];
};

/** 渲染左侧「学院 → 专业」树形目录（中文左缘严格齐平，一二级清晰层级，编号轻置右侧） */
export const renderCatalogTreeHtml = ({ treeList = [], totalCourses = 0, activeNode = "all", expandedSet = new Set() }) => {
  const groupsHtml = treeList.map((col) => {
    const hasChildren = col.majors.length > 0;
    const isOpen = hasChildren && expandedSet.has(col.nodeKey);
    const hasActiveChild = col.majors.some((m) => m.nodeKey === activeNode);

    const majorsHtml = isOpen
      ? `<div class="cat-tree-children">${col.majors.map((maj) => `
          <button type="button" class="cat-tree-row is-depth-1 ${activeNode === maj.nodeKey ? "is-active" : ""}" data-tree-select="${escapeHtml(maj.nodeKey)}" title="${escapeHtml(`${maj.name}${maj.code ? ` · 编号 ${maj.code}` : ""}`)}">
            <span class="cat-tree-lbl">${escapeHtml(maj.name)}</span>
            <span class="cat-tree-cnt">${maj.courseCount}</span>
          </button>
        `).join("")}</div>`
      : "";

    return `
      <div class="cat-tree-group">
        <div class="cat-tree-row is-depth-0 ${activeNode === col.nodeKey ? "is-active" : ""} ${hasActiveChild ? "is-ancestor" : ""}">
          ${hasChildren
            ? `<button type="button" class="cat-tree-toggle ${isOpen ? "is-open" : ""}" data-tree-toggle="${escapeHtml(col.nodeKey)}" aria-label="展开或收起${escapeHtml(col.name)}">${iconSvg("chevronRight", 13)}</button>`
            : '<span class="cat-tree-spacer" aria-hidden="true"></span>'}
          <button type="button" class="cat-tree-pick" data-tree-select="${escapeHtml(col.nodeKey)}" title="${escapeHtml(`${col.name}${col.code ? ` · 编号 ${col.code}` : ""}`)}">
            <span class="cat-tree-lbl">${escapeHtml(col.name)}</span>
            <span class="cat-tree-cnt">${col.courseCount}</span>
          </button>
        </div>
        ${majorsHtml}
      </div>
    `;
  }).join("");

  return `
    <button type="button" class="cat-tree-row cat-tree-all ${activeNode === "all" ? "is-active" : ""}" data-tree-select="all">
      <span class="cat-tree-ico" aria-hidden="true">${iconSvg("layers", 14)}</span>
      <span class="cat-tree-lbl">全部学院</span>
      <span class="cat-tree-cnt">${totalCourses}</span>
    </button>
    <div class="cat-tree-divider" aria-hidden="true"></div>
    ${groupsHtml}
  `;
};
