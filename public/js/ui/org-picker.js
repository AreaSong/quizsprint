import { apiRequest, escapeHtml } from "../api.js";

export const ORG_TYPE_BADGE = { college: "学院", major: "专业", grade: "年级", class: "班级" };

export const fetchOrgsTree = async ({ admin = false, fresh = false } = {}) => {
  const url = admin ? "/api/admin/orgs" : "/api/orgs";
  return apiRequest(url, { fresh }).catch(() => ({ units: [] }));
};

export const buildOrgHierarchy = (units = []) => {
  const byId = new Map();
  const childrenMap = new Map();
  for (const u of units) {
    byId.set(u.id, u);
    const pid = String(u.parentId || "");
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid).push(u);
  }
  const roots = childrenMap.get("") || [];
  const ordered = [];
  const walk = (pid, depth) => {
    for (const node of (childrenMap.get(pid) || [])) {
      ordered.push({ ...node, depth });
      walk(node.id, depth + 1);
    }
  };
  walk("", 0);
  return { byId, childrenMap, roots, ordered };
};

export const buildOrgSelectOptions = (units = [], { emptyLabel = "不指定组织/班级", onlyManageable = false } = {}) => {
  const { ordered } = buildOrgHierarchy(units);
  const filtered = onlyManageable ? ordered.filter((u) => u.inScope !== false) : ordered;
  const opts = emptyLabel ? [{ value: "", label: emptyLabel }] : [];
  for (const u of filtered) {
    opts.push({ value: u.id, label: `${u.pathLabel || u.name}（${ORG_TYPE_BADGE[u.type] || u.typeLabel || "班级"}）` });
  }
  return opts;
};

export const collectSubtreeOrgIds = (units = [], rootId = "") => {
  const { childrenMap } = buildOrgHierarchy(units);
  const clean = String(rootId || "");
  if (!clean) return new Set();
  const out = new Set([clean]);
  const q = [clean];
  while (q.length) {
    const cur = q.shift();
    for (const ch of (childrenMap.get(cur) || [])) {
      if (!out.has(ch.id)) { out.add(ch.id); q.push(ch.id); }
    }
  }
  return out;
};

export const buildOrgSelectOptionsHtml = (units = [], selectedId = "", opts = {}) =>
  buildOrgSelectOptions(units, opts)
    .map((o) => `<option value="${escapeHtml(o.value)}" ${String(o.value) === String(selectedId || "") ? "selected" : ""}>${escapeHtml(o.label)}</option>`)
    .join("");

/** 挂载四级级联筛选器（学院 -> 专业 -> 年级 -> 班级），支持从任意层级筛选 */
export const mountCascadeOrgFilter = (host, units = [], { value = "", includeUnassigned = false, onChange } = {}) => {
  if (!host) return { getValue: () => "", setValue: () => {} };
  const { byId, childrenMap } = buildOrgHierarchy(units);
  const unattachedClasses = (childrenMap.get("") || []).filter((u) => u.type !== "college");

  const state = { college: "", major: "", grade: "", class: "", special: "" };
  const syncStateFromId = (orgId) => {
    state.college = ""; state.major = ""; state.grade = ""; state.class = ""; state.special = "";
    if (orgId === "__NONE__") { state.special = "__NONE__"; return; }
    const node = byId.get(String(orgId || ""));
    if (!node) return;
    if (node.collegeId) state.college = node.collegeId;
    if (node.majorId) state.major = node.majorId;
    if (node.gradeId) state.grade = node.gradeId;
    if (node.classId) state.class = node.classId;
  };
  syncStateFromId(value);

  const getDeepest = () => state.special || state.class || state.grade || state.major || state.college || "";

  const getChildOptions = (type, parentIds) => {
    const out = [];
    for (const pid of parentIds) {
      for (const ch of (childrenMap.get(pid) || [])) {
        if (ch.type === type) out.push(ch);
      }
    }
    return out;
  };

  const render = () => {
    const colleges = (childrenMap.get("") || []).filter((u) => u.type === "college");
    const majors = state.college ? getChildOptions("major", [state.college]) : units.filter((u) => u.type === "major" && !u.parentId);
    const gradeParent = state.major || state.college;
    const grades = gradeParent
      ? getChildOptions("grade", [gradeParent])
      : units.filter((u) => u.type === "grade" && !u.parentId);
    const classParent = state.grade || state.major || state.college;
    const classes = classParent
      ? getChildOptions("class", [classParent])
      : unattachedClasses;

    const selHtml = (lvl, placeholder, list, curVal, extra = "") => `
      <select class="js-org-lvl" data-lvl="${lvl}" style="min-width:110px;max-width:180px;">
        <option value="">${escapeHtml(placeholder)}</option>
        ${extra}
        ${list.map((u) => `<option value="${escapeHtml(u.id)}" ${curVal === u.id ? "selected" : ""}>${escapeHtml(u.name)}</option>`).join("")}
      </select>
    `;
    const noneOpt = includeUnassigned ? `<option value="__NONE__" ${state.special === "__NONE__" ? "selected" : ""}>未分配组织/班级</option>` : "";
    host.innerHTML = `<div class="cascade-org-bar">
      ${colleges.length || includeUnassigned ? selHtml("college", "全部学院", colleges, state.college || state.special, noneOpt) : ""}
      ${majors.length ? selHtml("major", "全部专业", majors, state.major) : ""}
      ${grades.length ? selHtml("grade", "全部年级", grades, state.grade) : ""}
      ${classes.length ? selHtml("class", "全部班级", classes, state.class) : ""}
    </div>`;

    host.querySelectorAll("select.js-org-lvl").forEach((sel) => sel.addEventListener("change", (e) => {
      const lvl = sel.dataset.lvl;
      const val = e.target.value;
      if (val === "__NONE__") {
        syncStateFromId("__NONE__");
      } else {
        state.special = "";
        state[lvl] = val;
        if (lvl === "college") { state.major = ""; state.grade = ""; state.class = ""; }
        if (lvl === "major") { state.grade = ""; state.class = ""; }
        if (lvl === "grade") { state.class = ""; }
      }
      render();
      onChange?.(getDeepest());
    }));
  };

  render();
  return {
    getValue: getDeepest,
    setValue: (id) => { syncStateFromId(id); render(); }
  };
};

/** 挂载多选组织树控件（用于考试定向发布勾选学院/专业/年级/班级） */
export const mountOrgTreeMultiPicker = (host, units = [], { selectedIds = [], onlyManageable = false } = {}) => {
  if (!host) return { getSelectedIds: () => [] };
  const { ordered } = buildOrgHierarchy(units);
  const selected = new Set((Array.isArray(selectedIds) ? selectedIds : []).map(String));
  const list = onlyManageable ? ordered.filter((u) => u.inScope !== false) : ordered;

  if (!list.length) {
    host.innerHTML = '<div class="muted-text" style="font-size:0.75rem;padding:8px;">暂无可选组织节点（可留空全员可见，或在「用户与门禁 → 组织架构」中创建）</div>';
    return { getSelectedIds: () => [] };
  }

  host.innerHTML = `
    <div class="org-picker-box">
      ${list.map((u) => `
        <label class="org-picker-item" style="padding-left:${8 + u.depth * 16}px;">
          <input type="checkbox" class="js-org-pick" value="${escapeHtml(u.id)}" ${selected.has(u.id) ? "checked" : ""}>
          <span class="badge">${escapeHtml(ORG_TYPE_BADGE[u.type] || "班级")}</span>
          <span>${escapeHtml(u.name)}</span>
          ${u.depth === 0 && u.pathLabel && u.pathLabel !== u.name ? `<span class="muted-text" style="font-size:0.72rem;">(${escapeHtml(u.pathLabel)})</span>` : ""}
        </label>
      `).join("")}
    </div>
  `;

  host.addEventListener("change", (e) => {
    const chk = e.target.closest(".js-org-pick");
    if (!chk) return;
    if (chk.checked) selected.add(chk.value);
    else selected.delete(chk.value);
  });

  return { getSelectedIds: () => [...selected] };
};
