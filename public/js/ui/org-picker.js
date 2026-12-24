/**
 * 全站单源头四级组织架构筛选与多选树组件（Org Picker）。
 *
 * 定位与职责：
 * - 提供组织树读取（`fetchOrgsTree`）、层级展开与子树汇总（`buildOrgHierarchy` / `collectSubtreeOrgIds`）；
 * - 提供标准下拉选项生成（`buildOrgSelectOptions` / `buildOrgSelectOptionsHtml`）、
 *   四级级联下拉筛选条（`mountCascadeOrgFilter`，自动经 `nice-select.js` 接管）与多选组织树（`mountOrgTreeMultiPicker`）。
 *
 * 使用示例：
 * ```js
 * import { mountCascadeOrgFilter, mountOrgTreeMultiPicker } from "/js/ui/org-picker.js";
 * const picker = mountCascadeOrgFilter(hostEl, units, { value: currentOrgId, onChange: (id) => reload(id) });
 * ```
 */
import { apiRequest, escapeHtml } from "../api.js";
import { renderCheckboxHtml } from "./controls.js";

/** 五级组织节点类型的中文展示徽章映射（学校为可选顶层） */
export const ORG_TYPE_BADGE = { school: "学校", college: "学院", major: "专业", grade: "年级", class: "班级" };

/**
 * 拉取组织架构节点列表（自动捕获网络失败并回退空数组）。
 *
 * @param {object} [opts]
 * @param {boolean} [opts.admin=false] - 为 `true` 时走管理端 `/api/admin/orgs` 接口
 * @param {boolean} [opts.fresh=false] - 是否跳过 SWR 缓存强制拉取最新数据
 * @returns {Promise<{ units: Array<object> }>}
 */
export const fetchOrgsTree = async ({ admin = false, fresh = false } = {}) => {
  const url = admin ? "/api/admin/orgs" : "/api/orgs";
  return apiRequest(url, { fresh }).catch(() => ({ units: [] }));
};

/**
 * 将扁平组织节点列表构造成索引表、父子映射与先序深度遍历序列。
 *
 * @param {Array<object>} [units=[]] - 组织节点数组
 * @returns {{ byId: Map<string, object>, childrenMap: Map<string, Array<object>>, roots: Array<object>, ordered: Array<object> }}
 */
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

/**
 * 生成供 `<select>` 或弹窗下拉框使用的组织节点选项数组。
 *
 * @param {Array<object>} [units=[]] - 组织节点数组
 * @param {object} [opts]
 * @param {string} [opts.emptyLabel="不指定组织/班级"] - 首项空值文案（传空串时不插入空项）
 * @param {boolean} [opts.onlyManageable=false] - 是否仅保留当前管理员有权限管理的节点
 * @returns {Array<{ value: string, label: string }>}
 */
export const buildOrgSelectOptions = (units = [], { emptyLabel = "不指定组织/班级", onlyManageable = false } = {}) => {
  const { ordered } = buildOrgHierarchy(units);
  const filtered = onlyManageable ? ordered.filter((u) => u.inScope !== false) : ordered;
  const opts = emptyLabel ? [{ value: "", label: emptyLabel }] : [];
  for (const u of filtered) {
    opts.push({ value: u.id, label: `${u.pathLabel || u.name}（${ORG_TYPE_BADGE[u.type] || u.typeLabel || "班级"}）` });
  }
  return opts;
};

/**
 * 广度优先收集指定组织节点及其全部后代节点 ID 集合。
 *
 * @param {Array<object>} [units=[]] - 组织节点数组
 * @param {string} [rootId=""] - 起始节点 ID
 * @returns {Set<string>} 包含自身及子树的节点 ID 集合
 */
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

/**
 * 生成已安全转义的 `<option>` HTML 字符串片段（配合 `<select>` 由 `nice-select.js` 自动接管）。
 *
 * @param {Array<object>} [units=[]] - 组织节点数组
 * @param {string} [selectedId=""] - 当前选中组织 ID
 * @param {object} [opts] - 透传给 `buildOrgSelectOptions` 的配置项
 * @returns {string} `<option>` HTML 片段
 */
export const buildOrgSelectOptionsHtml = (units = [], selectedId = "", opts = {}) =>
  buildOrgSelectOptions(units, opts)
    .map((o) => `<option value="${escapeHtml(o.value)}" ${String(o.value) === String(selectedId || "") ? "selected" : ""}>${escapeHtml(o.label)}</option>`)
    .join("");

const renderCascadeLevelSelect = (lvl, placeholder, list, curVal, extra = "") => `
  <select class="js-org-lvl" data-lvl="${lvl}" style="min-width:110px;max-width:180px;">
    <option value="">${escapeHtml(placeholder)}</option>
    ${extra}
    ${list.map((u) => `<option value="${escapeHtml(u.id)}" ${curVal === u.id ? "selected" : ""}>${escapeHtml(u.name)}</option>`).join("")}
  </select>
`;

const resolveCascadeLists = (units, childrenMap, state) => {
  const getChildren = (type, pid) => (childrenMap.get(pid) || []).filter((ch) => ch.type === type);
  const roots = childrenMap.get("") || [];
  const schools = roots.filter((u) => u.type === "school");
  const colleges = state.school ? getChildren("college", state.school) : roots.filter((u) => u.type === "college");
  const majorParent = state.college || state.school;
  const majors = majorParent ? getChildren("major", majorParent) : roots.filter((u) => u.type === "major");
  const gradeParent = state.major || state.college || state.school;
  const grades = gradeParent ? getChildren("grade", gradeParent) : roots.filter((u) => u.type === "grade");
  const classParent = state.grade || state.major || state.college || state.school;
  const classes = classParent ? getChildren("class", classParent) : roots.filter((u) => u.type === "class");
  return { schools, colleges, majors, grades, classes };
};

/**
 * 挂载五级级联组织筛选条（学校 → 学院 → 专业 → 年级 → 班级），支持从任意层级筛选并自动接入 `nice-select.js`。
 *
 * @param {Element|null} host - 挂载容器
 * @param {Array<object>} [units=[]] - 组织节点数组
 * @param {object} [opts]
 * @param {string} [opts.value=""] - 初始选中组织 ID（或 `"__NONE__"` 表示未分配）
 * @param {boolean} [opts.includeUnassigned=false] - 是否在顶层插入「未分配组织/班级」选项
 * @param {(orgId: string) => void} [opts.onChange] - 层级变更回调（传入最深层级组织 ID）
 * @returns {{ getValue: () => string, setValue: (id: string) => void }} 控制器句柄
 */
export const mountCascadeOrgFilter = (host, units = [], { value = "", includeUnassigned = false, onChange } = {}) => {
  if (!host) return { getValue: () => "", setValue: () => {} };
  const { byId, childrenMap } = buildOrgHierarchy(units);
  const state = { school: "", college: "", major: "", grade: "", class: "", special: "" };
  const syncStateFromId = (orgId) => {
    state.school = ""; state.college = ""; state.major = ""; state.grade = ""; state.class = ""; state.special = "";
    if (orgId === "__NONE__") { state.special = "__NONE__"; return; }
    let cur = byId.get(String(orgId || ""));
    while (cur) {
      if (cur.type && state[cur.type] !== undefined) state[cur.type] = cur.id;
      cur = cur.parentId ? byId.get(String(cur.parentId)) : null;
    }
  };
  syncStateFromId(value);
  const getDeepest = () => state.special || state.class || state.grade || state.major || state.college || state.school || "";

  const render = () => {
    const { schools, colleges, majors, grades, classes } = resolveCascadeLists(units, childrenMap, state);
    const noneOpt = includeUnassigned ? `<option value="__NONE__" ${state.special === "__NONE__" ? "selected" : ""}>未分配组织/班级</option>` : "";
    const noneOnSchool = Boolean(schools.length);
    host.innerHTML = `<div class="cascade-org-bar">
      ${schools.length ? renderCascadeLevelSelect("school", "全部学校", schools, state.school || (noneOnSchool ? state.special : ""), noneOnSchool ? noneOpt : "") : ""}
      ${colleges.length || (!noneOnSchool && includeUnassigned) ? renderCascadeLevelSelect("college", "全部学院", colleges, state.college || (!noneOnSchool ? state.special : ""), !noneOnSchool ? noneOpt : "") : ""}
      ${majors.length ? renderCascadeLevelSelect("major", "全部专业", majors, state.major) : ""}
      ${grades.length ? renderCascadeLevelSelect("grade", "全部年级", grades, state.grade) : ""}
      ${classes.length ? renderCascadeLevelSelect("class", "全部班级", classes, state.class) : ""}
    </div>`;
    host.querySelectorAll("select.js-org-lvl").forEach((sel) => sel.addEventListener("change", (e) => {
      const lvl = sel.dataset.lvl;
      const val = e.target.value;
      if (val === "__NONE__") syncStateFromId("__NONE__");
      else {
        state.special = "";
        state[lvl] = val;
        if (lvl === "school") { state.college = ""; state.major = ""; state.grade = ""; state.class = ""; }
        if (lvl === "college") { state.major = ""; state.grade = ""; state.class = ""; }
        if (lvl === "major") { state.grade = ""; state.class = ""; }
        if (lvl === "grade") { state.class = ""; }
      }
      render();
      onChange?.(getDeepest());
    }));
  };

  render();
  return { getValue: getDeepest, setValue: (id) => { syncStateFromId(id); render(); } };
};

/**
 * 挂载多选组织树控件（用于考试定向发布等场景勾选学院/专业/年级/班级）。
 *
 * @param {Element|null} host - 挂载容器
 * @param {Array<object>} [units=[]] - 组织节点数组
 * @param {object} [opts]
 * @param {string[]} [opts.selectedIds=[]] - 初始已选节点 ID 列表
 * @param {boolean} [opts.onlyManageable=false] - 是否仅显示当前管理员权限范围内的节点
 * @param {AbortSignal} [opts.signal] - 可选视图生命周期信号（重复挂载自动中止旧监听防累积）
 * @returns {{ getSelectedIds: () => string[] }} 控制器句柄
 */
export const mountOrgTreeMultiPicker = (host, units = [], { selectedIds = [], onlyManageable = false, signal } = {}) => {
  if (!host) return { getSelectedIds: () => [] };
  // WHY: 同一容器重复挂载时先中止旧监听，避免 change 回调累积重复触发
  host._qsOrgPickAc?.abort();
  const ac = new AbortController();
  host._qsOrgPickAc = ac;
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener("abort", () => ac.abort(), { once: true });
  }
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
          ${renderCheckboxHtml({ bare: true, inputClass: "js-org-pick", value: u.id, checked: selected.has(u.id) })}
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
  }, { signal: ac.signal });

  return { getSelectedIds: () => [...selected] };
};
