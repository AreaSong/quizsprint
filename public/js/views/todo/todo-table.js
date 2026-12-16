import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { highlightHtml } from "../../features/shell/changelog-render.js";
import { copyTextSafe } from "../../features/shell/todo-actions.js";
import { extractTodoShots, TODO_LABEL_MAP, TODO_STATUS_MAP } from "../../features/shell/todo-render.js";
import { renderCheckboxHtml } from "../../ui/controls.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";

const PRI_ORDER = { p0: 0, p1: 1, p2: 2, "": 3 };
const STATUS_ORDER = { doing: 0, review: 1, todo: 2, backlog: 3, done: 4 };

const sortItems = (items, sortBy, sortDir) => {
  const dir = sortDir === "desc" ? -1 : 1;
  return [...items].sort((a, b) => {
    let cmp = 0;
    if (sortBy === "num") cmp = a.num - b.num;
    else if (sortBy === "priority") cmp = (PRI_ORDER[a.priority] ?? 3) - (PRI_ORDER[b.priority] ?? 3);
    else if (sortBy === "status") cmp = (STATUS_ORDER[a.status] ?? 2) - (STATUS_ORDER[b.status] ?? 2);
    else if (sortBy === "dueDate") cmp = (a.dueDate || "9999-99-99").localeCompare(b.dueDate || "9999-99-99");
    return (cmp || (a.num - b.num)) * dir;
  });
};

const renderLabelPills = (labels) => (labels || []).slice(0, 3).map((l) => {
  const m = TODO_LABEL_MAP[l] || { label: l, tone: "muted" };
  return `<span class="qtb-lbl is-${m.tone}">${escapeHtml(m.label)}</span>`;
}).join("");

const renderBulkBarHtml = (selCount) => `
    <div class="qtt-bulk-bar" id="qtt-bulk-bar"${selCount > 0 ? "" : " hidden"}>
      <strong id="qtt-bulk-cnt">已选 ${selCount} 项</strong>
      <div class="qtt-bulk-grp">
        <button type="button" class="qtf-icon-btn js-bulk-st" data-st="todo">待办</button>
        <button type="button" class="qtf-icon-btn js-bulk-st" data-st="doing">进行中</button>
        <button type="button" class="qtf-icon-btn js-bulk-st" data-st="review">待验收</button>
        <button type="button" class="qtf-icon-btn js-bulk-st" data-st="done">已完成</button>
      </div>
      <div class="qtt-bulk-grp">
        <button type="button" class="qtf-icon-btn js-bulk-pri" data-pri="p0" title="批量设为 P0（最高优先）">P0</button>
        <button type="button" class="qtf-icon-btn js-bulk-pri" data-pri="p1" title="批量设为 P1（重要）">P1</button>
        <button type="button" class="qtf-icon-btn js-bulk-pri" data-pri="p2" title="批量设为 P2（常规）">P2</button>
      </div>
      <button type="button" id="qtt-bulk-ai" class="qs-btn qs-btn--ghost qs-btn--sm">复制给 AI</button>
      <button type="button" id="qtt-bulk-cl" class="qs-btn qs-btn--ghost qs-btn--sm">生成日志</button>
      <button type="button" id="qtt-bulk-del" class="qs-btn qs-btn--danger-ghost qs-btn--sm">删除</button>
      <button type="button" id="qtt-bulk-clear" class="qtf-icon-btn" style="margin-left:auto;">取消选择</button>
    </div>
  `;

const renderListRowHtml = (it, { q, selectedId, selSet, voteCounts, showGroup = false, showMs = true }) => {
  const st = TODO_STATUS_MAP[it.status] || TODO_STATUS_MAP.todo;
  const subDone = (it.subtasks || []).filter((s) => s.done).length;
  const subTot = (it.subtasks || []).length;
  const shots = extractTodoShots(it.details).length;
  const votes = voteCounts?.[it.key] || 0;
  const checked = selSet.has(it.id);
  const priCls = it.priority ? `is-pri-${it.priority}` : "";
  return `
    <div class="qtp-row ${priCls} ${it.done ? "is-done" : ""} ${selectedId === it.id ? "is-selected" : ""} ${checked ? "is-checked" : ""}" data-card-id="${escapeHtml(it.id)}" tabindex="0">
      ${renderCheckboxHtml({ bare: true, inputClass: "qtp-chk js-qtt-chk", checked, ariaLabel: `选择 #${it.num}`, attrs: { "data-id": it.id } })}
      <button type="button" class="qtt-star js-star-btn ${it.starred ? "is-on" : ""}" data-id="${escapeHtml(it.id)}" title="今日焦点">${it.starred ? "★" : "☆"}</button>
      <span class="qtt-st-pill is-${st.tone}">${st.label}</span>
      <span class="qtp-row-title"><span class="cl-todo-num">#${it.num}</span> ${highlightHtml(escapeHtml(it.title), q)}</span>
      <span class="qtp-row-meta">
        ${it.priority ? `<span class="cl-todo-pri is-${it.priority}">${it.priority.toUpperCase()}</span>` : ""}
        ${renderLabelPills(it.labels)}
        ${showGroup ? `<span class="qtb-grp-pill">${escapeHtml(it.group)}</span>` : ""}
        ${showMs && it.milestone ? `<span class="qtb-ms-pill">@${escapeHtml(it.milestone)}</span>` : ""}
        ${subTot ? `<span class="qtb-sub-pill">☑ ${subDone}/${subTot}</span>` : ""}
        ${shots ? `<span class="cl-todo-img-tag">图${shots}</span>` : ""}
        ${it.isPublic ? `<span class="qtb-pub-pill">公开${votes ? ` ▲${votes}` : ""}</span>` : ""}
      </span>
    </div>
  `;
};

/** 统一全宽「清单」视图（合并原列表 + 表格 + 版本里程碑，铺满 100% 宽度，无右侧黑洞） */
export const renderUnifiedListHtml = (list, state, voteCounts = {}) => {
  const selSet = state.checkedIds || new Set();
  const selCount = list.filter((it) => selSet.has(it.id)).length;
  const q = state.q || "";
  const bulkBar = renderBulkBarHtml(selCount);

  if (state.listBy === "milestone") {
    const map = new Map();
    for (const it of list) {
      const k = it.milestone || "未规划版本";
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(it);
    }
    const cards = [...map.entries()].sort((a, b) => (a[0] === "未规划版本" ? 1 : (b[0] === "未规划版本" ? -1 : a[0].localeCompare(b[0])))).map(([name, items]) => {
      const doneN = items.filter((i) => i.done).length;
      const pct = items.length ? Math.round((doneN / items.length) * 100) : 0;
      return `
        <section class="qtm-card">
          <div class="qtm-head">
            <div class="row-gap" style="gap:8px;">
              <strong>${escapeHtml(name)}</strong>
              <span class="qs-tag ${pct === 100 ? "qs-tag--ok" : "qs-tag--warn"}">${doneN}/${items.length} · ${pct}%</span>
            </div>
            <span class="muted-text" style="font-size:0.74rem;">待办 ${items.length - doneN} 项</span>
          </div>
          <div class="qtp-prog-track"><span class="qtp-prog-fill" style="width:${pct}%"></span></div>
          <div class="qtm-items">
            ${items.map((it) => renderListRowHtml(it, { q, selectedId: state.selectedId, selSet, voteCounts, showGroup: true, showMs: false })).join("")}
          </div>
        </section>
      `;
    }).join("");
    return `<div class="qtp-list-wrap">${bulkBar}<div class="qtm-grid">${cards}</div></div>`;
  }

  if (state.listBy === "priority") {
    const sorted = sortItems(list, state.sortBy || "priority", state.sortDir || "asc");
    const allChecked = sorted.length > 0 && selCount === sorted.length;
    const thSort = (col, lbl) => {
      const active = (state.sortBy || "priority") === col;
      const arrow = active ? (state.sortDir === "desc" ? " ↓" : " ↑") : "";
      return `<button type="button" class="qtt-th-btn js-qtt-sort ${active ? "is-active" : ""}" data-sort="${col}">${lbl}${arrow}</button>`;
    };
    return `
      <div class="qtp-list-wrap">
        ${bulkBar}
        <div class="qtt-wrap">
          <table class="qtt-table">
            <thead>
              <tr>
                <th style="width:34px;">${renderCheckboxHtml({ bare: true, id: "qtt-all", inputClass: "qtp-chk", checked: allChecked, ariaLabel: "全选" })}</th>
                <th style="width:54px;">${thSort("num", "#")}</th>
                <th style="width:86px;">${thSort("status", "状态")}</th>
                <th style="width:68px;">${thSort("priority", "优先级")}</th>
                <th>标题与标签</th>
                <th style="width:140px;">分组</th>
                <th style="width:92px;">版本</th>
                <th style="width:84px;">进度</th>
              </tr>
            </thead>
            <tbody>
              ${sorted.map((it) => {
                const st = TODO_STATUS_MAP[it.status] || TODO_STATUS_MAP.todo;
                const subDone = (it.subtasks || []).filter((s) => s.done).length;
                const subTot = (it.subtasks || []).length;
                const votes = voteCounts?.[it.key] || 0;
                return `
                  <tr class="qtt-tr ${it.done ? "is-done" : ""} ${state.selectedId === it.id ? "is-selected" : ""}" data-card-id="${escapeHtml(it.id)}">
                    <td>${renderCheckboxHtml({ bare: true, inputClass: "qtp-chk js-qtt-chk", checked: selSet.has(it.id), ariaLabel: `选择 #${it.num}`, attrs: { "data-id": it.id } })}</td>
                    <td class="qtt-num">#${it.num}</td>
                    <td><span class="qtt-st-pill is-${st.tone}">${st.label}</span></td>
                    <td>${it.priority ? `<span class="cl-todo-pri is-${it.priority}">${it.priority.toUpperCase()}</span>` : '<span class="muted-text">-</span>'}</td>
                    <td>
                      <div class="qtt-title-cell">
                        <button type="button" class="qtt-star js-star-btn ${it.starred ? "is-on" : ""}" data-id="${escapeHtml(it.id)}" title="今日焦点">${it.starred ? "★" : "☆"}</button>
                        <span class="qtt-title-txt">${highlightHtml(escapeHtml(it.title), q)}</span>
                        ${it.isPublic ? '<span class="qtb-pub-pill">公开</span>' : ""}
                        ${renderLabelPills(it.labels)}
                      </div>
                    </td>
                    <td><span class="qtb-grp-pill">${escapeHtml(it.group)}</span></td>
                    <td>${it.milestone ? `<span class="qtb-ms-pill">@${escapeHtml(it.milestone)}</span>` : '<span class="muted-text">-</span>'}</td>
                    <td class="qtt-extra">${subTot ? `☑${subDone}/${subTot}` : ""}${votes ? ` ▲${votes}` : ""}${!subTot && !votes ? "-" : ""}</td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // 默认：按分组全宽清爽列表
  const groups = [];
  for (const it of list) {
    const last = groups[groups.length - 1];
    if (!last || last.name !== it.group) groups.push({ name: it.group, items: [it] });
    else last.items.push(it);
  }
  return `
    <div class="qtp-list-wrap">
      ${bulkBar}
      <div class="qtp-flat-list">
        ${groups.map((g) => {
          const openN = g.items.filter((it) => !it.done).length;
          return `
            <section class="qtp-group-block">
              <div class="qtp-group-head">
                <span class="qtp-group-name">${escapeHtml(g.name)}</span>
                <span class="qtp-group-line" aria-hidden="true"></span>
                <span class="qtp-group-cnt">${openN ? `${openN} 项待办` : `${g.items.length} 项已完成`}</span>
              </div>
              <div class="qtp-rows">
                ${g.items.map((it) => renderListRowHtml(it, { q, selectedId: state.selectedId, selSet, voteCounts, showGroup: false, showMs: true })).join("")}
              </div>
            </section>
          `;
        }).join("")}
      </div>
    </div>
  `;
};

export const bindUnifiedListEvents = ({ scrollEl, todoDoc, state, signal, onRerender, onWorkspacePayload }) => {
  const selSet = state.checkedIds;

  scrollEl.querySelectorAll(".js-qtt-sort").forEach((btn) => btn.addEventListener("click", () => {
    const col = btn.dataset.sort;
    if (state.sortBy === col) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
    else { state.sortBy = col; state.sortDir = "asc"; }
    onRerender?.();
  }, { signal }));

  const allChecks = [...scrollEl.querySelectorAll(".js-qtt-chk")];
  const bulkBar = scrollEl.querySelector("#qtt-bulk-bar");
  const bulkCntEl = scrollEl.querySelector("#qtt-bulk-cnt");
  const qttAll = scrollEl.querySelector("#qtt-all");

  const syncSelectionUi = () => {
    let selCount = 0;
    for (const c of allChecks) {
      const checked = selSet.has(c.dataset.id);
      if (c.checked !== checked) c.checked = checked;
      if (checked) selCount += 1;
      c.closest(".qtp-row, .qtt-tr")?.classList.toggle("is-checked", checked);
    }
    if (qttAll) {
      qttAll.checked = allChecks.length > 0 && selCount === allChecks.length;
      qttAll.indeterminate = selCount > 0 && selCount < allChecks.length;
    }
    if (bulkCntEl) bulkCntEl.textContent = `已选 ${selCount} 项`;
    if (bulkBar) {
      if (selCount > 0) {
        if (bulkBar.hidden || bulkBar.classList.contains("is-leaving")) showAnimated(bulkBar);
      } else {
        animateOutAndHide(bulkBar, { timeoutMs: 120 });
      }
    }
  };

  if (qttAll) {
    const selCount = allChecks.filter((c) => selSet.has(c.dataset.id)).length;
    qttAll.indeterminate = selCount > 0 && selCount < allChecks.length;
    qttAll.addEventListener("change", (e) => {
      const chk = Boolean(e.target.checked);
      allChecks.forEach((c) => {
        if (chk) selSet.add(c.dataset.id);
        else selSet.delete(c.dataset.id);
      });
      syncSelectionUi();
    }, { signal });
  }

  allChecks.forEach((chk) => {
    chk.addEventListener("click", (e) => e.stopPropagation(), { signal });
    chk.addEventListener("change", () => {
      if (chk.checked) selSet.add(chk.dataset.id);
      else selSet.delete(chk.dataset.id);
      syncSelectionUi();
    }, { signal });
  });

  const getVisibleSelectedIds = () => [...scrollEl.querySelectorAll(".js-qtt-chk")]
    .map((c) => c.dataset.id)
    .filter((id) => id && selSet.has(id));

  const runBatch = async (payload, msg) => {
    const ids = getVisibleSelectedIds();
    if (!ids.length) return;
    try {
      const res = await apiRequest("/api/admin/todo", { method: "PUT", body: JSON.stringify({ action: "batch", ids, ...payload }), signal });
      if (signal.aborted) return;
      selSet.clear();
      showToast(msg, "ok");
      onWorkspacePayload?.(res);
    } catch (err) { if (!signal.aborted) showToast(err.message || "批量操作失败", "bad"); }
  };

  scrollEl.querySelectorAll(".js-bulk-st").forEach((b) => b.addEventListener("click", () => {
    const ids = getVisibleSelectedIds();
    runBatch({ status: b.dataset.st }, `已批量更新 ${ids.length} 项状态`);
  }, { signal }));

  scrollEl.querySelectorAll(".js-bulk-pri").forEach((b) => b.addEventListener("click", () => {
    const ids = getVisibleSelectedIds();
    runBatch({ priority: b.dataset.pri }, `已批量更新 ${ids.length} 项优先级`);
  }, { signal }));

  scrollEl.querySelector("#qtt-bulk-clear")?.addEventListener("click", () => {
    selSet.clear();
    syncSelectionUi();
  }, { signal });

  scrollEl.querySelector("#qtt-bulk-del")?.addEventListener("click", async () => {
    const ids = getVisibleSelectedIds();
    if (!ids.length) return;
    const ok = await openConfirmDialog({ title: `批量删除 ${ids.length} 项待办`, message: "删除后将自动移入回收站，随时可恢复。确定继续吗？", confirmText: "确认删除", danger: true });
    if (ok && !signal.aborted) runBatch({ op: "delete" }, "已批量移入回收站");
  }, { signal });

  scrollEl.querySelector("#qtt-bulk-ai")?.addEventListener("click", async () => {
    const visSet = new Set(getVisibleSelectedIds());
    const picked = (todoDoc?.items || []).filter((it) => visSet.has(it.id));
    if (!picked.length) return;
    const text = [
      `请帮我按顺序完成以下 ${picked.length} 项 QuizSprint 待办：`,
      ...picked.map((it) => {
        const shots = extractTodoShots(it.details).map((s) => `data/todo-assets/${s.name}`);
        return `\n### #${it.num} ${it.rawTitle || it.title}（${it.group} / ${it.priority?.toUpperCase() || "常规"}）\n${it.details.map((d) => `- ${d}`).join("\n")}${shots.length ? `\n- 截图文件：${shots.join(", ")}` : ""}`;
      })
    ].join("\n");
    try {
      await copyTextSafe(text);
      if (!signal.aborted) showToast(`已打包复制 ${picked.length} 项任务给 AI`, "ok");
    } catch { if (!signal.aborted) showToast("复制失败，请手动复制", "bad"); }
  }, { signal });

  scrollEl.querySelector("#qtt-bulk-cl")?.addEventListener("click", async () => {
    const ids = getVisibleSelectedIds();
    if (!ids.length) return;
    try {
      const res = await apiRequest("/api/admin/todo/changelog-draft", { method: "POST", body: JSON.stringify({ ids, adminOnly: true }), signal });
      if (signal.aborted) return;
      const vals = await openFormDialog({
        title: `CHANGELOG 草稿（${res.count} 项）`,
        submitText: "一键复制",
        maxWidth: 660,
        fields: [{ name: "draft", label: "Markdown 草稿", type: "textarea", rows: 10, mono: true, value: res.draft }]
      });
      if (vals?.draft && !signal.aborted) {
        await copyTextSafe(vals.draft);
        if (!signal.aborted) showToast("已复制 CHANGELOG 草稿", "ok");
      }
    } catch (err) { if (!signal.aborted) showToast(err.message || "生成失败", "bad"); }
  }, { signal });
};
