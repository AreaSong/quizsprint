import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { buildOrgHierarchy, ORG_TYPE_BADGE } from "../../ui/org-picker.js";
import { openOrgBatchModal, openOrgMembersModal, openScopedKeysModal } from "./org-modals.js";

const NEXT_CHILD_TYPES = {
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
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  const selected = new Set((unit.managers || []).map((m) => m.id));
  const merged = [...candidates];
  for (const m of (unit.managers || [])) {
    if (!merged.some((c) => c.id === m.id)) merged.push(m);
  }
  let kw = "";

  const renderBody = () => {
    const q = kw.trim().toLowerCase();
    const visible = merged.filter((u) => !q || `${u.username} ${u.nickname} ${u.groupName || ""}`.toLowerCase().includes(q));
    backdrop.innerHTML = `
      <div class="modal-card modal-shell" style="max-width:520px;">
        <div class="modal-head">
          <h3>指派管理员 · ${escapeHtml(unit.name)}</h3>
          <button type="button" class="btn ghost tiny" id="om-close">取消</button>
        </div>
        <div class="modal-body stack-form">
          <div class="muted-text" style="font-size:0.78rem;">路径：${escapeHtml(unit.pathLabel || unit.name)}（可不选、单选或多选；允许一人兼管多个组织）</div>
          <div class="row-gap">
            <input id="om-kw" type="search" value="${escapeHtml(kw)}" placeholder="搜索用户名、昵称或班级..." style="flex:1;">
            <span class="badge ok">已选 <span id="om-cnt">${selected.size}</span> 人</span>
          </div>
          <div id="om-list" class="org-picker-box" style="max-height:280px;">
            ${visible.length ? visible.map((u) => `
              <label class="org-picker-item">
                <input type="checkbox" class="js-om-chk" value="${escapeHtml(u.id)}" ${selected.has(u.id) ? "checked" : ""}>
                <strong>${escapeHtml(u.nickname || u.username)}</strong>
                <code>${escapeHtml(u.username)}</code>
                ${u.groupName ? `<span class="badge">${escapeHtml(u.groupName)}</span>` : ""}
                ${u.role === "admin" ? '<span class="badge warn">超管</span>' : ""}
              </label>
            `).join("") : '<div class="muted-text" style="padding:10px;">无匹配账号</div>'}
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" id="om-clear" class="btn ghost tiny">清空（不指定）</button>
          <div class="row-gap">
            <button type="button" id="om-cancel" class="btn ghost">取消</button>
            <button type="button" id="om-save" class="btn primary">保存指派</button>
          </div>
        </div>
      </div>
    `;
    const close = () => backdrop.remove();
    backdrop._closeModal = close;
    backdrop.querySelector("#om-close").addEventListener("click", close);
    backdrop.querySelector("#om-cancel").addEventListener("click", close);
    backdrop.querySelector("#om-kw").addEventListener("input", (e) => {
      kw = e.target.value;
      const pos = e.target.selectionStart || kw.length;
      renderBody();
      const inp = backdrop.querySelector("#om-kw");
      if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
    });
    backdrop.querySelectorAll(".js-om-chk").forEach((chk) => chk.addEventListener("change", () => {
      if (chk.checked) selected.add(chk.value);
      else selected.delete(chk.value);
      const cntEl = backdrop.querySelector("#om-cnt");
      if (cntEl) cntEl.textContent = String(selected.size);
    }));
    backdrop.querySelector("#om-clear").addEventListener("click", () => {
      selected.clear();
      backdrop.querySelectorAll(".js-om-chk").forEach((c) => { c.checked = false; });
      const cntEl = backdrop.querySelector("#om-cnt");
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
  };
  document.body.appendChild(backdrop);
  renderBody();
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
        ? mgrs.map((m) => `<span class="badge ok">${escapeHtml(m.nickname || m.username)}</span>`).join(" ")
        : '<span class="muted-text">未指定</span>');
    const cntHtml = u.inScope ? `${u.totalMemberCount ?? 0} 人` : "-";
    return `
      <tr data-oid="${escapeHtml(u.id)}">
        <td data-label="组织名称">
          <div class="org-node-cell" style="padding-left:${u.depth * 20}px;">
            <span class="badge ${u.type === "college" ? "warn" : ""}">${escapeHtml(ORG_TYPE_BADGE[u.type] || "班级")}</span>
            <strong>${escapeHtml(u.name)}</strong>
            ${u.depth === 0 && u.type !== "college" ? '<span class="badge">未归属学院</span>' : ""}
          </div>
        </td>
        <td data-label="完整路径" class="muted-text" style="font-size:0.78rem;">${escapeHtml(u.pathLabel || u.name)}</td>
        <td data-label="成员数">${cntHtml}</td>
        <td data-label="管理员（可多人）"><div class="row-gap" style="gap:4px;flex-wrap:wrap;">${mgrHtml}</div></td>
        <td data-label="操作">
          <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
            ${u.inScope ? '<button type="button" class="btn ghost tiny js-org-members">成员</button>' : ""}
            ${u.canCreateChild ? '<button type="button" class="btn ghost tiny js-org-add-child">+ 下级</button>' : ""}
            ${u.canManageManagers ? '<button type="button" class="btn ghost tiny js-org-mgr">指派管理员</button>' : ""}
            ${u.canEdit ? '<button type="button" class="btn ghost tiny js-org-edit">编辑</button>' : ""}
            ${u.canDelete ? '<button type="button" class="btn ghost-danger tiny js-org-del">删除</button>' : ""}
          </div>
        </td>
      </tr>
    `;
  }).join("");
};

/** 挂载「组织架构（学院 → 专业 → 年级 → 班级 + 多级管理员）」面板 */
export const mountOrgPanel = async (host, { onOrgChanged } = {}) => {
  if (!host) return;
  let units = [];
  let isSuperAdmin = false;
  let candidates = [];

  const reload = async () => {
    const [orgRes, candRes] = await Promise.all([
      apiRequest("/api/admin/orgs", { fresh: true }),
      apiRequest("/api/admin/orgs/candidates", { fresh: true }).catch(() => ({ users: [] }))
    ]);
    units = orgRes.units || [];
    isSuperAdmin = Boolean(orgRes.isSuperAdmin);
    candidates = candRes.users || [];
    render();
  };

  const render = () => {
    const { ordered } = buildOrgHierarchy(units);
    const counts = { college: 0, major: 0, grade: 0, class: 0 };
    for (const u of units) counts[u.type] = (counts[u.type] || 0) + 1;
    host.innerHTML = `
      <div class="sec-bar-card row-gap" style="justify-content:space-between;flex-wrap:wrap;margin-bottom:10px;">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <span class="badge warn">学院 ${counts.college}</span>
          <span class="badge">专业 ${counts.major}</span>
          <span class="badge">年级 ${counts.grade}</span>
          <span class="badge ok">班级 ${counts.class}</span>
          <span class="muted-text" style="font-size:0.75rem;">上级管理员自动继承管辖所有下级；同级可指定多个或 0 个管理员</span>
        </div>
        <div class="row-gap">
          ${(isSuperAdmin || units.some((u) => u.inScope && u.canCreateChild)) ? '<button type="button" id="org-batch-btn" class="btn ghost tiny">+ 批量建树</button>' : ""}
          ${isSuperAdmin ? `
            <button type="button" id="org-scoped-keys-btn" class="btn ghost tiny">分级 API Key</button>
            <button type="button" id="org-add-college" class="btn primary tiny">+ 新建学院</button>
            <button type="button" id="org-add-root-class" class="btn ghost tiny">+ 新建独立班级</button>
          ` : ""}
        </div>
      </div>
      <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
        <table class="data-table mobile-card-table" style="margin-top:0;">
          <thead><tr><th>组织层级</th><th>完整路径</th><th>人数</th><th>管理员</th><th>操作</th></tr></thead>
          <tbody id="org-tbody">${renderOrgRowsHtml(ordered)}</tbody>
        </table>
      </div>
    `;

    const createNode = async ({ title, type, parentId = "", typeOptions = null }) => {
      const fields = [
        ...(typeOptions ? [{ name: "type", label: "节点类型", type: "select", value: typeOptions[0].value, options: typeOptions }] : []),
        { name: "name", label: "名称", required: true, placeholder: "如：计算机学院 / 软件工程 / 2024级 / 1班" },
        { name: "sortOrder", label: "排序权重（数字越小越靠前）", type: "number", value: 0 }
      ];
      const form = await openFormDialog({ title, fields, submitText: "创建" });
      if (!form || !form.name.trim()) return;
      try {
        await apiRequest("/api/admin/orgs", {
          method: "POST",
          body: JSON.stringify({ name: form.name.trim(), type: form.type || type, parentId, sortOrder: Number(form.sortOrder || 0) })
        });
        showToast("组织节点已创建", "ok");
        await reload();
        await onOrgChanged?.();
      } catch (err) { showToast(err.message, "bad"); }
    };

    host.querySelector("#org-add-college")?.addEventListener("click", () => createNode({ title: "新建学院", type: "college" }));
    host.querySelector("#org-add-root-class")?.addEventListener("click", () => createNode({ title: "新建独立班级（暂不归属学院）", type: "class" }));
    host.querySelector("#org-batch-btn")?.addEventListener("click", () => openOrgBatchModal({ units, isSuperAdmin, onCreated: async () => { await reload(); await onOrgChanged?.(); } }));
    host.querySelector("#org-scoped-keys-btn")?.addEventListener("click", () => openScopedKeysModal(units));

    host.querySelector("#org-tbody")?.addEventListener("click", async (e) => {
      const oid = e.target.closest("tr")?.dataset.oid;
      const unit = units.find((x) => x.id === oid);
      if (!unit) return;
      if (e.target.closest(".js-org-members")) return openOrgMembersModal(unit);
      if (e.target.closest(".js-org-add-child")) {
        const opts = NEXT_CHILD_TYPES[unit.type] || [{ value: "class", label: "班级" }];
        return createNode({ title: `在「${unit.name}」下新建节点`, type: opts[0].value, parentId: unit.id, typeOptions: opts });
      }
      if (e.target.closest(".js-org-mgr")) {
        return openManagersModal(unit, candidates, async () => { await reload(); await onOrgChanged?.(); });
      }
      if (e.target.closest(".js-org-edit")) {
        const parents = units.filter((p) => p.id !== unit.id && p.inScope && (
          (unit.type === "major" && p.type === "college")
          || (unit.type === "grade" && (p.type === "major" || p.type === "college"))
          || (unit.type === "class" && p.type !== "class")
        ));
        const parentOpts = [
          ...(isSuperAdmin ? [{ value: "", label: "（无上级 / 顶级）" }] : []),
          ...parents.map((p) => ({ value: p.id, label: `${p.pathLabel || p.name}（${ORG_TYPE_BADGE[p.type]}）` }))
        ];
        const fields = [
          { name: "name", label: "名称", value: unit.name, required: true },
          ...(unit.type !== "college" && parentOpts.length ? [{ name: "parentId", label: "所属上级", type: "select", value: unit.parentId || "", options: parentOpts }] : []),
          { name: "sortOrder", label: "排序权重", type: "number", value: unit.sortOrder || 0 }
        ];
        const form = await openFormDialog({ title: `编辑「${unit.name}」`, fields, submitText: "保存" });
        if (!form || !form.name.trim()) return;
        try {
          await apiRequest(`/api/admin/orgs/${encodeURIComponent(unit.id)}`, {
            method: "PUT",
            body: JSON.stringify({
              name: form.name.trim(),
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
      if (e.target.closest(".js-org-del")) {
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
    });
  };

  try { await reload(); }
  catch (err) { host.innerHTML = `<p class="muted-text">${escapeHtml(err.message)}</p>`; }
};
