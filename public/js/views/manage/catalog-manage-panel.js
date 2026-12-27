import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import {
  openBankConfigModal,
  openBankCreateModal,
  openSubjectManagersModal,
  openSubjectModal
} from "../banks/banks-modals.js";

const buildCatalogTree = (nodes = []) => {
  const roots = nodes.filter((n) => !n.parentId);
  const byParent = new Map();
  for (const n of nodes) {
    if (!n.parentId) continue;
    if (!byParent.has(n.parentId)) byParent.set(n.parentId, []);
    byParent.get(n.parentId).push(n);
  }
  return roots.map((r) => ({ ...r, children: byParent.get(r.id) || [] }));
};

const openCatalogNodeDialog = async ({ node = null, parentNode = null, roots = [], onSaved } = {}) => {
  const isEdit = Boolean(node);
  const fields = [
    { name: "name", label: "分类名称", required: true, value: node?.name || "", placeholder: parentNode ? "如：软件工程 / 计算机 408 / 大学英语四级" : "如：计算机与软件学院 / 考研 / 外语等级" },
    { name: "code", label: "编号前缀（选填，用于自动生成链式课程号如 CS-SE-001）", value: node?.code || "", placeholder: parentNode ? "如：SE / 408 / CET" : "如：CS / KY / LANG" },
    ...(isEdit && !roots.some((r) => r.id === node.id && r.children?.length) ? [{
      name: "parentId",
      label: "所属一级分类（留空为一级分类）",
      type: "select",
      value: node?.parentId || "",
      options: [
        { value: "", label: "（顶级 · 一级分类）" },
        ...roots.filter((r) => r.id !== node.id).map((r) => ({ value: r.id, label: r.code ? `[${r.code}] ${r.name}` : r.name }))
      ]
    }] : []),
    { name: "sortOrder", label: "排序权重（越小越靠前）", type: "number", value: node?.sortOrder ?? 0 }
  ];
  const title = isEdit
    ? `编辑分类「${node.name}」`
    : (parentNode ? `在「${parentNode.name}」下新建二级分类` : "新建一级分类");
  const form = await openFormDialog({ title, fields, submitText: isEdit ? "保存修改" : "创建分类" });
  if (!form || !form.name.trim()) return;
  try {
    const url = isEdit ? `/api/admin/catalog/${encodeURIComponent(node.id)}` : "/api/admin/catalog";
    const body = {
      name: form.name.trim(),
      code: (form.code || "").trim(),
      sortOrder: Number(form.sortOrder || 0),
      parentId: isEdit ? (form.parentId !== undefined ? form.parentId : node.parentId) : (parentNode?.id || "")
    };
    await apiRequest(url, { method: isEdit ? "PUT" : "POST", body: JSON.stringify(body) });
    showToast(isEdit ? "分类已更新" : "分类已创建", "ok");
    await onSaved?.();
  } catch (err) {
    showToast(err.message || "操作失败", "bad");
  }
};

export const renderCatalogManagePanel = async (container, ctx, { signal, onSwitchToQuestions }) => {
  let nodes = [];
  let selectedId = "__all__";
  let kw = "";
  const collapsedRoots = new Set();

  const loadCatalog = async () => {
    const res = await apiRequest("/api/catalog", { fresh: true, signal });
    if (signal.aborted) return;
    nodes = Array.isArray(res?.nodes) ? res.nodes : [];
    if (selectedId !== "__all__" && selectedId !== "__public__" && !nodes.some((n) => n.id === selectedId)) {
      selectedId = "__all__";
    }
  };

  try {
    await loadCatalog();
    nodes.filter((n) => !n.parentId && Number(n.subjectCount || 0) === 0).forEach((n) => collapsedRoots.add(n.id));
  } catch (err) {
    if (!signal.aborted) showToast(err.message || "加载分类目录失败", "bad");
  }
  if (signal.aborted) return;

  const getFilteredSubjects = (banksBySub) => {
    const subjects = ctx.subjects || [];
    let list = subjects;
    if (selectedId === "__public__") list = subjects.filter((s) => !s.catalogNodeId);
    else if (selectedId !== "__all__") {
      const childIds = new Set(nodes.filter((n) => n.parentId === selectedId).map((n) => n.id));
      list = subjects.filter((s) => s.catalogNodeId === selectedId || childIds.has(s.catalogNodeId));
    }
    const q = kw.trim().toLowerCase();
    if (!q) return list;
    return list.filter((s) => {
      if (`${s.name || ""} ${s.code || ""} ${s.description || ""}`.toLowerCase().includes(q)) return true;
      return (banksBySub.get(s.id) || []).some((b) => String(b.name || "").toLowerCase().includes(q));
    });
  };

  const renderCoursesListHtml = (visibleSubs, banksBySub) => {
    if (!visibleSubs.length) {
      return renderEmptyStateHtml({
        icon: "book",
        title: kw.trim() ? "未找到匹配的课程或题库" : "当前分类下暂无课程",
        desc: kw.trim() ? "请尝试更换关键词，或清空搜索框查看全部课程。" : "新建课程即可直接归类到当前目录，并自动分配链式课程编号。",
        actionHtml: kw.trim() ? "" : `<button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-cat-empty-add="1">${iconSvg("plus", 13)}<span>在此分类新建课程</span></button>`
      });
    }
    return visibleSubs.map((sub) => {
      const subBanks = banksBySub.get(sub.id) || [];
      const isOrgOnly = sub.visibility === "org" || sub.isExclusive;
      const catPath = [sub.collegeName, sub.majorName].filter(Boolean).join(" / ") || "公共与通识";
      return `
        <div class="cat-sub-card">
          <div class="cat-sub-head">
            <div class="cat-sub-main">
              <div class="cat-sub-title-line">
                <strong>${escapeHtml(sub.name)}</strong>
                ${sub.code ? `<span class="cat-sub-code">${escapeHtml(sub.code)}</span>` : ""}
                <span class="qs-tag ${isOrgOnly ? "qs-tag--warn" : "qs-tag--ok"}">${isOrgOnly ? "仅限组织" : "广场公开"}</span>
              </div>
              <div class="cat-sub-meta">${escapeHtml(catPath)} · ${subBanks.length} 套题库 · ${sub.questionCount || 0} 题${sub.description ? ` · ${escapeHtml(sub.description)}` : ""}</div>
            </div>
            <div class="cat-sub-ops">
              <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" data-sub-act="add-bank" data-sid="${escapeHtml(sub.id)}">+ 题库</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-sub-act="edit" data-sid="${escapeHtml(sub.id)}">编辑</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-sub-act="mgr" data-sid="${escapeHtml(sub.id)}">管理员</button>
              <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm" data-sub-act="del" data-sid="${escapeHtml(sub.id)}">删除</button>
            </div>
          </div>
          ${subBanks.length ? `
            <div class="cat-sub-banks">
              ${subBanks.map((b, idx) => `
                <div class="cat-bank-chip">
                  <span class="cat-bank-name">${escapeHtml(b.name)}${sub.code ? ` <small>${escapeHtml(sub.code)}-${idx + 1}</small>` : ""}${(b.locked || b.hasPassword) ? ' <span class="qs-tag qs-tag--warn" style="margin-left:5px;font-size:0.68rem;">已加密</span>' : ""}</span>
                  <span class="cat-bank-cnt">${b.questionCount || 0} 题</span>
                  <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-bank-act="questions" data-bid="${escapeHtml(b.id)}">管试题</button>
                  <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-bank-act="config" data-bid="${escapeHtml(b.id)}">设置</button>
                </div>
              `).join("")}
            </div>
          ` : ""}
        </div>
      `;
    }).join("");
  };

  const render = () => {
    const tree = buildCatalogTree(nodes);
    const subjects = ctx.subjects || [];
    const banks = ctx.banks || [];
    const banksBySub = new Map();
    for (const b of banks) {
      const k = b.subjectId || "";
      if (!banksBySub.has(k)) banksBySub.set(k, []);
      banksBySub.get(k).push(b);
    }
    const uncatCount = subjects.filter((s) => !s.catalogNodeId).length;
    const selNode = nodes.find((n) => n.id === selectedId) || null;
    const visibleSubs = getFilteredSubjects(banksBySub);
    const headTitle = selectedId === "__all__"
      ? `全部课程 (${visibleSubs.length})`
      : (selectedId === "__public__" ? `公共与通识 (${visibleSubs.length})` : `${selNode?.pathLabel || ""} (${visibleSubs.length})`);

    const treeHtml = `
      <div class="cat-tree-list">
        <button type="button" class="cat-tree-row ${selectedId === "__all__" ? "is-active" : ""}" data-cat-sel="__all__">
          <span class="cat-tree-name">全部课程</span>
          <span class="cat-tree-cnt">${subjects.length}</span>
        </button>
        <button type="button" class="cat-tree-row ${selectedId === "__public__" ? "is-active" : ""}" data-cat-sel="__public__">
          <span class="cat-tree-name">公共与通识（未归类）</span>
          <span class="cat-tree-cnt">${uncatCount}</span>
        </button>
        ${tree.map((r) => {
          const isCollapsed = collapsedRoots.has(r.id);
          return `
          <div class="cat-tree-group">
            <div class="cat-tree-row ${selectedId === r.id ? "is-active" : ""}" data-cat-sel="${escapeHtml(r.id)}">
              ${r.children.length ? `<button type="button" class="cat-tree-chev ${isCollapsed ? "is-closed" : ""}" data-cat-toggle="${escapeHtml(r.id)}" title="${isCollapsed ? "展开子分类" : "收起子分类"}" aria-label="${isCollapsed ? "展开" : "收起"}">${iconSvg("chevronDown", 12)}</button>` : '<span class="cat-tree-chev-pad"></span>'}
              <span class="cat-tree-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
              ${r.code ? `<span class="cat-tree-code">${escapeHtml(r.code)}</span>` : ""}
              <span class="cat-tree-cnt">${r.subjectCount}</span>
              <span class="cat-tree-ops">
                <button type="button" class="cat-op-btn" data-cat-act="add-child" data-id="${escapeHtml(r.id)}" title="新建二级分类">${iconSvg("plus", 12)}</button>
                <button type="button" class="cat-op-btn" data-cat-act="edit" data-id="${escapeHtml(r.id)}" title="编辑分类">${iconSvg("note", 12)}</button>
                <button type="button" class="cat-op-btn is-danger" data-cat-act="del" data-id="${escapeHtml(r.id)}" title="删除分类">${iconSvg("x", 12)}</button>
              </span>
            </div>
            ${isCollapsed ? "" : r.children.map((ch) => `
              <div class="cat-tree-row is-child ${selectedId === ch.id ? "is-active" : ""}" data-cat-sel="${escapeHtml(ch.id)}">
                <span class="cat-tree-name" title="${escapeHtml(ch.name)}">${escapeHtml(ch.name)}</span>
                ${ch.code ? `<span class="cat-tree-code">${escapeHtml(ch.code)}</span>` : ""}
                <span class="cat-tree-cnt">${ch.subjectCount}</span>
                <span class="cat-tree-ops">
                  <button type="button" class="cat-op-btn" data-cat-act="edit" data-id="${escapeHtml(ch.id)}" title="编辑分类">${iconSvg("note", 12)}</button>
                  <button type="button" class="cat-op-btn is-danger" data-cat-act="del" data-id="${escapeHtml(ch.id)}" title="删除分类">${iconSvg("x", 12)}</button>
                </span>
              </div>
            `).join("")}
          </div>`;
        }).join("")}
      </div>
    `;

    const coursesHtml = renderCoursesListHtml(visibleSubs, banksBySub);

    container.innerHTML = `
      <div class="view-frame">
        ${renderPaneHtml({
          headClass: "cat-mgr-pane-head",
          headHtml: `
            <div class="learn-pane-heading">
              <h2 class="learn-pane-title">课程与目录</h2>
            </div>
            <div class="row-gap" style="gap:8px;">
              <button type="button" id="cat-add-root" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("plus", 13)}<span>新建一级分类</span></button>
              <button type="button" id="cat-add-sub" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 13)}<span>新建课程</span></button>
            </div>
          `,
          bodyClass: "qs-pane-body--flush",
          bodyHtml: `
            <div class="cat-mgr-split">
              <aside class="cat-mgr-left">
                <div class="cat-col-head"><span>广场分类目录</span></div>
                ${treeHtml}
              </aside>
              <section class="cat-mgr-right">
                <div class="cat-col-head cat-col-head-row">
                  <span id="cat-right-title">${escapeHtml(headTitle)}</span>
                  <input id="cat-kw" type="search" class="cat-kw-input" value="${escapeHtml(kw)}" placeholder="搜课程或题库名称…" aria-label="搜索课程或题库">
                </div>
                <div class="cat-sub-list" id="cat-sub-list">${coursesHtml}</div>
              </section>
            </div>
          `
        })}
      </div>
    `;
  };

  const refreshAll = async () => {
    const latest = await ctx.onRefreshBanksDataOnly?.();
    if (latest?.banks) ctx.banks = latest.banks;
    if (latest?.subjects) ctx.subjects = latest.subjects;
    await loadCatalog();
    if (!signal.aborted) render();
  };

  container.addEventListener("input", (e) => {
    if (e.target?.id !== "cat-kw") return;
    kw = e.target.value || "";
    const banksBySub = new Map();
    for (const b of (ctx.banks || [])) {
      const k = b.subjectId || "";
      if (!banksBySub.has(k)) banksBySub.set(k, []);
      banksBySub.get(k).push(b);
    }
    const visibleSubs = getFilteredSubjects(banksBySub);
    const listEl = container.querySelector("#cat-sub-list");
    const titleEl = container.querySelector("#cat-right-title");
    const selNode = nodes.find((n) => n.id === selectedId) || null;
    if (titleEl) {
      titleEl.textContent = selectedId === "__all__"
        ? `全部课程 (${visibleSubs.length})`
        : (selectedId === "__public__" ? `公共与通识 (${visibleSubs.length})` : `${selNode?.pathLabel || ""} (${visibleSubs.length})`);
    }
    if (listEl) listEl.innerHTML = renderCoursesListHtml(visibleSubs, banksBySub);
  }, { signal });

  container.addEventListener("click", async (e) => {
    if (e.target.closest("#cat-back-questions")) return onSwitchToQuestions?.();
    if (e.target.closest("#cat-add-root")) {
      return openCatalogNodeDialog({ onSaved: refreshAll });
    }
    if (e.target.closest("#cat-add-sub") || e.target.closest("[data-cat-empty-add]")) {
      const defCat = (selectedId !== "__all__" && selectedId !== "__public__") ? selectedId : "";
      return openSubjectModal({ defaultCatalogNodeId: defCat, onSaved: refreshAll });
    }

    const catActBtn = e.target.closest("[data-cat-act]");
    if (catActBtn) {
      e.stopPropagation();
      const act = catActBtn.dataset.catAct;
      const node = nodes.find((n) => n.id === catActBtn.dataset.id);
      if (!node) return;
      const roots = buildCatalogTree(nodes);
      if (act === "add-child") return openCatalogNodeDialog({ parentNode: node, onSaved: refreshAll });
      if (act === "edit") return openCatalogNodeDialog({ node, roots, onSaved: refreshAll });
      if (act === "del") {
        const ok = await openConfirmDialog({
          title: `删除分类「${node.name}」`,
          message: "删除后，下属子分类也会移除；关联的课程与题库不会被删除，会自动回落到「公共与通识」。",
          confirmText: "确认删除",
          danger: true
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/admin/catalog/${encodeURIComponent(node.id)}`, { method: "DELETE" });
          showToast("分类已删除", "ok");
          await refreshAll();
        } catch (err) { showToast(err.message || "删除失败", "bad"); }
      }
      return;
    }

    const toggleBtn = e.target.closest("[data-cat-toggle]");
    if (toggleBtn) {
      e.stopPropagation();
      const id = toggleBtn.dataset.catToggle;
      if (collapsedRoots.has(id)) collapsedRoots.delete(id);
      else collapsedRoots.add(id);
      render();
      return;
    }

    const selRow = e.target.closest("[data-cat-sel]");
    if (selRow) {
      const nextId = selRow.dataset.catSel;
      const hasChildren = nodes.some((n) => n.parentId === nextId);
      if (hasChildren) {
        if (collapsedRoots.has(nextId)) collapsedRoots.delete(nextId);
        else if (selectedId === nextId) collapsedRoots.add(nextId);
      }
      selectedId = nextId;
      render();
      return;
    }

    const subBtn = e.target.closest("[data-sub-act]");
    if (subBtn) {
      const act = subBtn.dataset.subAct;
      const sub = (ctx.subjects || []).find((s) => s.id === subBtn.dataset.sid);
      if (!sub) return;
      if (act === "add-bank") return openBankCreateModal({ subjects: ctx.subjects || [], defaultSubjectId: sub.id, onCreated: refreshAll });
      if (act === "edit") return openSubjectModal({ subject: sub, onSaved: refreshAll });
      if (act === "mgr") return openSubjectManagersModal({ subject: sub, onSaved: refreshAll });
      if (act === "del") {
        const ok = await openConfirmDialog({
          title: `删除课程「${sub.name}」`,
          message: "删除后该课程下的题库不会被删除，会自动转为未归类题库。",
          confirmText: "确认删除",
          danger: true
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/subjects/${encodeURIComponent(sub.id)}`, { method: "DELETE" });
          showToast("课程已删除", "ok");
          await refreshAll();
        } catch (err) { showToast(err.message || "删除失败", "bad"); }
      }
      return;
    }

    const bankBtn = e.target.closest("[data-bank-act]");
    if (bankBtn) {
      const act = bankBtn.dataset.bankAct;
      const bank = (ctx.banks || []).find((b) => b.id === bankBtn.dataset.bid);
      if (!bank) return;
      if (act === "questions") {
        ctx.onSelectBank?.(bank.id);
        return onSwitchToQuestions?.();
      }
      if (act === "config") return openBankConfigModal({ bank, subjects: ctx.subjects || [], onSaved: refreshAll });
    }
  }, { signal });

  render();
};
