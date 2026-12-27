import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { bindActionMenus, buildOrgHierarchy, createModalBackdrop, openConfirmDialog, openFormDialog, ORG_TYPE_BADGE, renderActionMenuHtml, renderCheckboxHtml, renderSegmentedHtml } from "../../ui/index.js";
import { createOrgGraphState, mountOrgGraphView } from "./org-graph-canvas.js";
import { openOrgBatchModal, openOrgMembersModal, openScopedKeysModal } from "./org-modals.js";
import { openOrgPolicyModal } from "./org-policy-modal.js";

const NEXT_CHILD_TYPES = {
  school: [
    { value: "college", label: "学院" },
    { value: "major", label: "专业" },
    { value: "grade", label: "年级" },
    { value: "class", label: "班级" }
  ],
  college: [
    { value: "major", label: "专业" },
    { value: "grade", label: "年级" },
    { value: "class", label: "班级" }
  ],
  major: [
    { value: "grade", label: "年级" },
    { value: "class", label: "班级" }
  ],
  grade: [{ value: "class", label: "班级" }]
};

const openManagersModal = async (unit, candidates, onSaved) => {
  const { backdrop, close } = createModalBackdrop();
  const selected = new Set((unit.managers || []).map((m) => m.id));
  const merged = [...candidates];
  for (const m of (unit.managers || [])) {
    if (!merged.some((c) => c.id === m.id)) merged.push(m);
  }

  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:520px;">
      <div class="modal-head">
        <h3>指派管理员 · ${escapeHtml(unit.name)}</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="om-close">取消</button>
      </div>
      <div class="modal-body stack-form">
        <div class="muted-text" style="font-size:0.78rem;">路径：${escapeHtml(unit.pathLabel || unit.name)}（可不选、单选或多选；允许一人兼管多个组织）</div>
        <div class="row-gap">
          <input id="om-kw" type="search" placeholder="搜索用户名、昵称或班级..." style="flex:1;">
          <span class="qs-tag qs-tag--ok">已选 <span id="om-cnt">${selected.size}</span> 人</span>
        </div>
        <div id="om-list" class="org-picker-box" style="max-height:280px;"></div>
      </div>
      <div class="modal-foot">
        <button type="button" id="om-clear" class="qs-btn qs-btn--ghost qs-btn--sm">清空（不指定）</button>
        <div class="row-gap" style="gap:6px;">
          <button type="button" id="om-cancel" class="qs-btn qs-btn--ghost qs-btn--sm">取消</button>
          <button type="button" id="om-save" class="qs-btn qs-btn--primary qs-btn--sm">保存指派</button>
        </div>
      </div>
    </div>
  `;

  const listEl = backdrop.querySelector("#om-list");
  const cntEl = backdrop.querySelector("#om-cnt");
  const kwEl = backdrop.querySelector("#om-kw");
  let kwTimer = null;

  const renderList = () => {
    const q = String(kwEl?.value || "").trim().toLowerCase();
    const visible = merged.filter((u) => !q || `${u.username} ${u.nickname} ${u.groupName || ""}`.toLowerCase().includes(q));
    listEl.innerHTML = visible.length ? visible.map((u) => `
      <label class="org-picker-item">
        ${renderCheckboxHtml({ bare: true, inputClass: "manage-chk js-om-chk", value: u.id, checked: selected.has(u.id) })}
        <strong>${escapeHtml(u.nickname || u.username)}</strong>
        <code>${escapeHtml(u.username)}</code>
        ${u.groupName ? `<span class="qs-tag">${escapeHtml(u.groupName)}</span>` : ""}
        ${u.role === "admin" ? '<span class="qs-tag qs-tag--warn">超管</span>' : ""}
      </label>
    `).join("") : '<div class="muted-text" style="padding:10px;">无匹配账号</div>';
  };

  backdrop.querySelector("#om-close").addEventListener("click", close);
  backdrop.querySelector("#om-cancel").addEventListener("click", close);
  kwEl.addEventListener("input", () => {
    clearTimeout(kwTimer);
    kwTimer = setTimeout(renderList, 140);
  });
  listEl.addEventListener("change", (e) => {
    const chk = e.target.closest(".js-om-chk");
    if (!chk) return;
    if (chk.checked) selected.add(chk.value);
    else selected.delete(chk.value);
    if (cntEl) cntEl.textContent = String(selected.size);
  });
  backdrop.querySelector("#om-clear").addEventListener("click", () => {
    selected.clear();
    listEl.querySelectorAll(".js-om-chk").forEach((c) => { c.checked = false; });
    if (cntEl) cntEl.textContent = "0";
  });
  backdrop.querySelector("#om-save").addEventListener("click", async () => {
    try {
      await apiRequest(`/api/admin/orgs/${encodeURIComponent(unit.id)}/managers`, {
        method: "PUT",
        body: JSON.stringify({ userIds: [...selected] })
      });
      close();
      showToast("管理员指派已保存", "ok");
      await onSaved?.();
    } catch (err) { showToast(err.message, "bad"); }
  });
  renderList();
};

const renderOrgRowsHtml = (ordered) => {
  if (!ordered.length) {
    return '<tr><td colspan="5" class="muted-text">暂无组织节点，请点击右上角创建「学院」或「独立班级」</td></tr>';
  }
  return ordered.map((u) => {
    const mgrs = u.managers || [];
    const mgrHtml = !u.inScope
      ? '<span class="muted-text">上级节点</span>'
      : (mgrs.length
        ? mgrs.map((m) => `<span class="qs-tag qs-tag--ok">${escapeHtml(m.nickname || m.username)}</span>`).join(" ")
        : '<span class="muted-text">未指定</span>');
    const cntHtml = u.inScope ? `${u.totalMemberCount ?? 0} 人` : "-";
    return `
      <tr data-oid="${escapeHtml(u.id)}">
        <td data-label="组织名称">
          <div class="org-node-cell" style="padding-left:${u.depth * 20}px;">
            <span class="qs-tag ${u.type === "college" ? "qs-tag--warn" : ""}">${escapeHtml(ORG_TYPE_BADGE[u.type] || "班级")}</span>
            <strong>${escapeHtml(u.name)}</strong>
            ${u.code ? `<span class="qs-tag" title="组织代码（新建所属科目时自动作为学科号前缀）">${escapeHtml(u.code)}</span>` : ""}
            ${u.depth === 0 && u.type !== "college" ? '<span class="qs-tag">未归属学院</span>' : ""}
            ${u.policyOverrideCount > 0 ? `<span class="qs-tag qs-tag--warn" title="该节点配置了 ${u.policyOverrideCount} 项独立功能权限策略">独立策略 (${u.policyOverrideCount})</span>` : ""}
          </div>
        </td>
        <td data-label="完整路径" class="muted-text" style="font-size:0.78rem;">${escapeHtml(u.pathLabel || u.name)}</td>
        <td data-label="成员数">${cntHtml}</td>
        <td data-label="管理员（可多人）"><div class="row-gap" style="gap:4px;flex-wrap:wrap;">${mgrHtml}</div></td>
        <td data-label="操作">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            ${u.inScope ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-org-members">成员</button>' : ""}
            ${u.inScope ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-org-courses">课程包</button>' : ""}
            ${u.inScope ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-org-policy">功能策略</button>' : ""}
            ${u.canCreateChild ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-org-add-child">+ 下级</button>' : ""}
            ${u.canManageManagers ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-org-mgr">指派管理员</button>' : ""}
            ${u.canEdit ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-org-edit">编辑</button>' : ""}
            ${u.canDelete ? '<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-org-del">删除</button>' : ""}
          </div>
        </td>
      </tr>
    `;
  }).join("");
};

/** 挂载「组织架构（学校 → 学院 → 专业 → 年级 → 班级 + 多级管理员 + 无限画布架构图）」面板 */
export const mountOrgPanel = async (host, { onOrgChanged, signal, toolbarHost = null, statsHost = null, preloadedUnits = null, isSuperAdmin: preloadedSuper = false } = {}) => {
  if (!host) return;
  let units = Array.isArray(preloadedUnits) ? preloadedUnits : [];
  let isSuperAdmin = Boolean(preloadedSuper);
  let candidates = [];
  let displayMode = (typeof window !== "undefined" && window.innerWidth <= 860)
    ? "list"
    : (storageGet("qs_org_view_mode") === "graph" ? "graph" : "list");
  const graphState = createOrgGraphState();
  let cleanupGraph = null;
  if (signal) signal.addEventListener("abort", () => { cleanupGraph?.(); cleanupGraph = null; }, { once: true });

  const reload = async ({ usePreloaded = false } = {}) => {
    const [orgRes, candRes] = await Promise.all([
      usePreloaded && Array.isArray(preloadedUnits)
        ? Promise.resolve({ units: preloadedUnits, isSuperAdmin: preloadedSuper })
        : apiRequest("/api/admin/orgs", { fresh: true, signal }),
      apiRequest("/api/admin/orgs/candidates", { fresh: true, signal }).catch(() => ({ users: [] }))
    ]);
    if (signal?.aborted) return;
    units = orgRes.units || [];
    isSuperAdmin = Boolean(orgRes.isSuperAdmin ?? isSuperAdmin);
    candidates = candRes.users || [];
    render();
  };

  const createNode = async ({ title, type, parentId = "", typeOptions = null }) => {
    const fields = [
      ...(typeOptions ? [{ name: "type", label: "节点类型", type: "select", value: typeOptions[0].value, options: typeOptions }] : []),
      { name: "name", label: "名称", required: true, placeholder: "如：计算机学院 / 软件工程 / 2024级 / 1班" },
      { name: "code", label: "组织代码（选填，随时可修改，仅后台可见）", placeholder: "如：CS / SE / 2024 / 01" },
      { name: "sortOrder", label: "排序权重（数字越小越靠前）", type: "number", value: 0 }
    ];
    const form = await openFormDialog({ title, fields, submitText: "创建" });
    if (!form || !form.name.trim()) return;
    try {
      await apiRequest("/api/admin/orgs", {
        method: "POST",
        body: JSON.stringify({ name: form.name.trim(), code: (form.code || "").trim(), type: form.type || type, parentId, sortOrder: Number(form.sortOrder || 0) })
      });
      showToast("组织节点已创建", "ok");
      await reload();
      await onOrgChanged?.();
    } catch (err) { showToast(err.message, "bad"); }
  };

  const runNodeAction = async (act, unit) => {
    if (!unit) return;
    if (act === "members") return openOrgMembersModal(unit);
    if (act === "courses") {
      try {
        const res = await apiRequest(`/api/admin/orgs/${encodeURIComponent(unit.id)}/subjects`, { fresh: true, signal });
        if (signal?.aborted) return;
        const subs = res.allSubjects || [];
        if (!subs.length) return showToast("暂无课程/科目可绑定，请先在题库管理创建科目", "bad");
        const form = await openFormDialog({
          title: `配置「${unit.name}」课程包`,
          description: "勾选后的课程将成为该组织/班级的专属课程（下属所有班级自动继承）；未绑定任何组织的课程默认全站公共。",
          fields: [{ name: "subjectIds", label: "包含课程", type: "checkboxes", value: res.subjectIds || [], options: subs.map((s) => ({ value: s.id, label: s.code ? `[${s.code}] ${s.name}` : s.name })) }],
          submitText: "保存课程包"
        });
        if (!form || signal?.aborted) return;
        await apiRequest(`/api/admin/orgs/${encodeURIComponent(unit.id)}/subjects`, {
          method: "PUT", body: JSON.stringify({ subjectIds: form.subjectIds || [] }), signal
        });
        showToast("组织课程包已更新", "ok");
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (act === "policy") return openOrgPolicyModal(unit, { onSaved: reload });
    if (act === "add_child") {
      const opts = NEXT_CHILD_TYPES[unit.type] || [{ value: "class", label: "班级" }];
      return createNode({ title: `在「${unit.name}」下新建节点`, type: opts[0].value, parentId: unit.id, typeOptions: opts });
    }
    if (act === "mgr") {
      return openManagersModal(unit, candidates, async () => { await reload(); await onOrgChanged?.(); });
    }
    if (act === "edit") {
      const parents = units.filter((p) => p.id !== unit.id && p.inScope && (
        (unit.type === "college" && p.type === "school")
        || (unit.type === "major" && (p.type === "college" || p.type === "school"))
        || (unit.type === "grade" && (p.type === "major" || p.type === "college" || p.type === "school"))
        || (unit.type === "class" && p.type !== "class")
      ));
      const parentOpts = [
        ...(isSuperAdmin ? [{ value: "", label: "（无上级 / 顶级）" }] : []),
        ...parents.map((p) => ({ value: p.id, label: `${p.pathLabel || p.name}（${ORG_TYPE_BADGE[p.type]}）` }))
      ];
      const fields = [
        { name: "name", label: "名称", value: unit.name, required: true },
        { name: "code", label: "组织代码（选填，随时可修改，仅后台可见）", value: unit.code || "", placeholder: "如：GUAT / CS / SE / 2024 / 01" },
        ...(unit.type !== "school" && parentOpts.length ? [{ name: "parentId", label: "所属上级", type: "select", value: unit.parentId || "", options: parentOpts }] : []),
        { name: "sortOrder", label: "排序权重", type: "number", value: unit.sortOrder || 0 }
      ];
      const form = await openFormDialog({ title: `编辑「${unit.name}」`, fields, submitText: "保存" });
      if (!form || !form.name.trim()) return;
      try {
        await apiRequest(`/api/admin/orgs/${encodeURIComponent(unit.id)}`, {
          method: "PUT",
          body: JSON.stringify({
            name: form.name.trim(),
            code: (form.code || "").trim(),
            ...(form.parentId !== undefined ? { parentId: form.parentId } : {}),
            sortOrder: Number(form.sortOrder || 0)
          })
        });
        showToast("组织节点已更新", "ok");
        await reload();
        await onOrgChanged?.();
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (act === "del") {
      const ok = await openConfirmDialog({
        title: `删除「${unit.name}」`,
        message: `确定删除「${unit.pathLabel || unit.name}」及其所有下级节点吗？下属学员账号不会被删除，仅解除所属组织关联。`,
        confirmText: "确认删除",
        danger: true
      });
      if (!ok) return;
      try {
        await apiRequest(`/api/admin/orgs/${encodeURIComponent(unit.id)}`, { method: "DELETE" });
        showToast("已删除组织节点", "ok");
        await reload();
        await onOrgChanged?.();
      } catch (err) { showToast(err.message, "bad"); }
    }
  };

  const renderContent = () => {
    cleanupGraph?.();
    cleanupGraph = null;
    const { ordered } = buildOrgHierarchy(units);
    const contentSlot = host.querySelector("#org-content-slot");
    if (!contentSlot) return;
    contentSlot.innerHTML = displayMode === "graph"
      ? '<div id="org-graph-host" class="org-graph-host"></div>'
      : `<div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
          <table class="data-table mobile-card-table" style="margin-top:0;">
            <thead><tr><th>组织层级</th><th>完整路径</th><th>人数</th><th>管理员</th><th>操作</th></tr></thead>
            <tbody id="org-tbody">${renderOrgRowsHtml(ordered)}</tbody>
          </table>
        </div>`;
    if (displayMode === "graph") {
      cleanupGraph = mountOrgGraphView(contentSlot.querySelector("#org-graph-host"), {
        units,
        isSuperAdmin,
        state: graphState,
        onAction: runNodeAction,
        onCreateCollege: () => createNode({ title: "新建学院", type: "college" })
      });
      return;
    }
    contentSlot.querySelector("#org-tbody")?.addEventListener("click", (e) => {
      const oid = e.target.closest("tr")?.dataset.oid;
      const unit = units.find((x) => x.id === oid);
      if (!unit) return;
      if (e.target.closest(".js-org-members")) return runNodeAction("members", unit);
      if (e.target.closest(".js-org-courses")) return runNodeAction("courses", unit);
      if (e.target.closest(".js-org-policy")) return runNodeAction("policy", unit);
      if (e.target.closest(".js-org-add-child")) return runNodeAction("add_child", unit);
      if (e.target.closest(".js-org-mgr")) return runNodeAction("mgr", unit);
      if (e.target.closest(".js-org-edit")) return runNodeAction("edit", unit);
      if (e.target.closest(".js-org-del")) return runNodeAction("del", unit);
    });
  };

  const render = () => {
    const counts = { school: 0, college: 0, major: 0, grade: 0, class: 0 };
    for (const u of units) counts[u.type] = (counts[u.type] || 0) + 1;
    const statsPillsHtml = `
      ${counts.school ? `<span class="qs-tag qs-tag--accent">学校 ${counts.school}</span>` : ""}
      <span class="qs-tag qs-tag--warn">学院 ${counts.college}</span>
      <span class="qs-tag">专业 ${counts.major}</span>
      ${counts.grade ? `<span class="qs-tag">年级 ${counts.grade}</span>` : ""}
      ${counts.class ? `<span class="qs-tag qs-tag--ok">班级 ${counts.class}</span>` : ""}
    `;
    const canBatch = isSuperAdmin || units.some((u) => u.inScope && u.canCreateChild);
    const moreItems = [
      ...(canBatch ? [{ value: "batch", label: "批量建树", icon: "layers" }] : []),
      ...(isSuperAdmin ? [
        { value: "school", label: "新建学校（多校顶层）", icon: "plus" },
        { value: "root_class", label: "新建独立班级", icon: "plus" }
      ] : []),
      { type: "sep" },
      { value: "keys", label: "分级组织 API Key", icon: "key" }
    ];
    const barInnerHtml = `
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        ${renderSegmentedHtml({
          items: [{ value: "list", label: "列表" }, { value: "graph", label: "架构图" }],
          activeValue: displayMode, dataAttr: "view", btnClass: "js-org-view", ariaLabel: "组织架构展示模式"
        })}
        ${statsHost ? "" : statsPillsHtml}
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        ${renderActionMenuHtml({ menuId: "org-more-acts", label: "更多", variant: "secondary", size: "sm", align: "right", items: moreItems })}
        ${isSuperAdmin ? '<button type="button" id="org-add-college" class="qs-btn qs-btn--primary qs-btn--sm">+ 新建学院</button>' : ""}
      </div>
    `;
    if (statsHost) { statsHost.innerHTML = statsPillsHtml; statsHost.hidden = false; }
    const barRoot = toolbarHost || host;
    if (toolbarHost) {
      toolbarHost.innerHTML = barInnerHtml;
      toolbarHost.hidden = false;
      host.innerHTML = '<div id="org-content-slot" style="flex:1;min-height:0;display:flex;flex-direction:column;"></div>';
    } else {
      host.innerHTML = `
        <div class="sec-bar-card row-gap" style="justify-content:space-between;flex-wrap:wrap;margin-bottom:10px;">${barInnerHtml}</div>
        <div id="org-content-slot" style="flex:1;min-height:0;display:flex;flex-direction:column;"></div>
      `;
    }

    barRoot.querySelectorAll(".js-org-view").forEach((btn) => btn.addEventListener("click", () => {
      const next = btn.dataset.view === "graph" ? "graph" : "list";
      if (next === displayMode) return;
      displayMode = next;
      storageSet("qs_org_view_mode", displayMode);
      barRoot.querySelectorAll(".js-org-view").forEach((b) => {
        const on = (b.dataset.view || "") === displayMode;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      renderContent();
    }));

    barRoot.querySelector("#org-add-college")?.addEventListener("click", () => createNode({ title: "新建学院", type: "college" }));
    bindActionMenus(barRoot, {
      signal,
      onSelect: ({ menuId, value }) => {
        if (menuId !== "org-more-acts") return;
        if (value === "school") createNode({ title: "新建学校（多校顶层）", type: "school" });
        else if (value === "root_class") createNode({ title: "新建独立班级（暂不归属学院）", type: "class" });
        else if (value === "batch") openOrgBatchModal({ units, isSuperAdmin, onCreated: async () => { await reload(); await onOrgChanged?.(); } });
        else if (value === "keys") openScopedKeysModal(units);
      }
    });
    renderContent();
  };

  try { await reload({ usePreloaded: true }); }
  catch (err) { if (!signal?.aborted) host.innerHTML = `<p class="muted-text">${escapeHtml(err.message)}</p>`; }
};
