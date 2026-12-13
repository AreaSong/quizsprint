import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { highlightHtml } from "../../features/shell/changelog-render.js";
import { copyTextSafe } from "../../features/shell/todo-actions.js";
import { extractTodoShots, TODO_LABEL_MAP, TODO_STATUS_MAP, TODO_STATUS_META } from "../../features/shell/todo-render.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";

const PRI_ORDER = { p0: 0, p1: 1, p2: 2, "": 3 };
const EST_ORDER = { xs: 0, s: 1, m: 2, l: 3, "": 4 };
const STATUS_ORDER = { doing: 0, review: 1, todo: 2, backlog: 3, done: 4 };

const sortTableItems = (items, sortBy, sortDir) => {
  const dir = sortDir === "desc" ? -1 : 1;
  return [...items].sort((a, b) => {
    let cmp = 0;
    if (sortBy === "num") cmp = a.num - b.num;
    else if (sortBy === "priority") cmp = (PRI_ORDER[a.priority] ?? 3) - (PRI_ORDER[b.priority] ?? 3);
    else if (sortBy === "status") cmp = (STATUS_ORDER[a.status] ?? 2) - (STATUS_ORDER[b.status] ?? 2);
    else if (sortBy === "estimate") cmp = (EST_ORDER[a.estimate] ?? 4) - (EST_ORDER[b.estimate] ?? 4);
    else if (sortBy === "dueDate") cmp = (a.dueDate || "9999-99-99").localeCompare(b.dueDate || "9999-99-99");
    return (cmp || (a.num - b.num)) * dir;
  });
};

const renderLabelPills = (labels) => (labels || []).map((l) => {
  const m = TODO_LABEL_MAP[l] || { label: l, tone: "muted" };
  return `<span class="qtb-lbl is-${m.tone}">${escapeHtml(m.label)}</span>`;
}).join("");

/** 渲染 GitHub Projects 风格高密度表格视图（列头排序 + 多选批量编辑/复制给 AI/生成 CHANGELOG） */
export const renderTableViewHtml = (list, state, voteCounts = {}) => {
  const sorted = sortTableItems(list, state.sortBy || "priority", state.sortDir || "asc");
  const selSet = state.checkedIds || new Set();
  const selCount = sorted.filter((it) => selSet.has(it.id)).length;
  const allChecked = sorted.length > 0 && selCount === sorted.length;
  const thSort = (col, lbl) => {
    const active = (state.sortBy || "priority") === col;
    const arrow = active ? (state.sortDir === "desc" ? " ↓" : " ↑") : "";
    return `<button type="button" class="qtt-th-btn js-qtt-sort ${active ? "is-active" : ""}" data-sort="${col}">${lbl}${arrow}</button>`;
  };

  const bulkBar = selCount > 0
    ? `
      <div class="qtt-bulk-bar">
        <strong>已选 ${selCount} 项</strong>
        <select id="qtt-bulk-status" class="manage-select-sm" style="height:26px;font-size:0.74rem;">
          <option value="">批量改状态…</option>
          ${TODO_STATUS_META.map((s) => `<option value="${s.key}">${s.label}</option>`).join("")}
        </select>
        <select id="qtt-bulk-pri" class="manage-select-sm" style="height:26px;font-size:0.74rem;">
          <option value="__none__">批量改优先级…</option>
          <option value="p0">P0 紧急</option><option value="p1">P1 高优</option><option value="p2">P2 常规</option><option value="">清除优先级</option>
        </select>
        <input id="qtt-bulk-ms" type="text" placeholder="批量设里程碑 (如 v2.1.0)" style="height:26px;width:155px;padding:0 8px;font-size:0.74rem;">
        <button type="button" id="qtt-bulk-apply" class="qs-btn qs-btn--primary qs-btn--sm">应用</button>
        <button type="button" id="qtt-bulk-ai" class="qs-btn qs-btn--ghost qs-btn--sm">打包复制给 AI</button>
        <button type="button" id="qtt-bulk-cl" class="qs-btn qs-btn--ghost qs-btn--sm">生成 CHANGELOG</button>
        <button type="button" id="qtt-bulk-del" class="qs-btn qs-btn--danger-ghost qs-btn--sm">批量删除</button>
      </div>
    `
    : "";

  return `
    ${bulkBar}
    <div class="qtt-wrap">
      <table class="qtt-table">
        <thead>
          <tr>
            <th style="width:32px;"><input type="checkbox" id="qtt-check-all" ${allChecked ? "checked" : ""} aria-label="全选"></th>
            <th style="width:54px;">${thSort("num", "#")}</th>
            <th style="width:88px;">${thSort("status", "状态")}</th>
            <th style="width:70px;">${thSort("priority", "优先级")}</th>
            <th>标题与标签</th>
            <th style="width:128px;">分组</th>
            <th style="width:94px;">里程碑</th>
            <th style="width:68px;">${thSort("estimate", "规模")}</th>
            <th style="width:92px;">${thSort("dueDate", "截止日")}</th>
            <th style="width:68px;">进度/票</th>
          </tr>
        </thead>
        <tbody>
          ${sorted.map((it) => {
            const st = TODO_STATUS_MAP[it.status] || TODO_STATUS_MAP.todo;
            const subDone = (it.subtasks || []).filter((s) => s.done).length;
            const subTot = (it.subtasks || []).length;
            const shots = extractTodoShots(it.details).length;
            const votes = voteCounts[it.key] || 0;
            const selected = state.selectedId === it.id;
            return `
              <tr class="qtt-tr ${it.done ? "is-done" : ""} ${selected ? "is-selected" : ""}" data-card-id="${escapeHtml(it.id)}">
                <td><input type="checkbox" class="js-qtt-chk" data-id="${escapeHtml(it.id)}" ${selSet.has(it.id) ? "checked" : ""} aria-label="选择 #${it.num}"></td>
                <td class="qtt-num">#${it.num}</td>
                <td><span class="qtt-st-pill is-${st.tone}">${st.label}</span></td>
                <td>${it.priority ? `<span class="cl-todo-pri is-${it.priority}">${it.priority.toUpperCase()}</span>` : '<span class="muted-text">-</span>'}</td>
                <td class="qtt-title-cell">
                  <button type="button" class="qtt-star js-star-btn ${it.starred ? "is-on" : ""}" data-id="${escapeHtml(it.id)}" title="今日焦点置顶">${it.starred ? "★" : "☆"}</button>
                  <span class="qtt-title-txt">${highlightHtml(escapeHtml(it.title), state.q || "")}</span>
                  ${it.isPublic ? '<span class="qtb-pub-pill">公开</span>' : ""}
                  ${renderLabelPills(it.labels)}
                </td>
                <td><span class="qtb-grp-pill">${escapeHtml(it.group)}</span></td>
                <td>${it.milestone ? `<span class="qtb-ms-pill">@${escapeHtml(it.milestone)}</span>` : '<span class="muted-text">-</span>'}</td>
                <td>${it.estimate ? `<span class="qtb-est-pill">${it.estimate.toUpperCase()}</span>` : '<span class="muted-text">-</span>'}</td>
                <td class="qtt-due">${it.dueDate ? escapeHtml(it.dueDate.slice(5)) : '<span class="muted-text">-</span>'}</td>
                <td class="qtt-extra">
                  ${subTot ? `<span>☑${subDone}/${subTot}</span>` : ""}
                  ${shots ? `<span>图${shots}</span>` : ""}
                  ${votes ? `<span>👍${votes}</span>` : ""}
                </td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    </div>
  `;
};

/** 渲染按版本里程碑分组的路线图视图（含发版燃尽进度条） */
export const renderMilestonesViewHtml = (list, state) => {
  const map = new Map();
  for (const it of list) {
    const ms = it.milestone || "未指定版本（想法与常态池）";
    if (!map.has(ms)) map.set(ms, []);
    map.get(ms).push(it);
  }
  const entries = [...map.entries()].sort((a, b) => (a[0].startsWith("未指定") ? 1 : (b[0].startsWith("未指定") ? -1 : a[0].localeCompare(b[0]))));
  return `
    <div class="qtm-grid">
      ${entries.map(([name, items]) => {
        const doneN = items.filter((i) => i.done).length;
        const pct = items.length ? Math.round((doneN / items.length) * 100) : 0;
        return `
          <section class="qtm-card">
            <div class="qtm-head">
              <div class="row-gap" style="gap:8px;"><strong>${escapeHtml(name)}</strong><span class="qs-tag ${pct === 100 ? "qs-tag--ok" : "qs-tag--warn"}">${doneN}/${items.length} · ${pct}%</span></div>
            </div>
            <div class="qtp-prog-track"><span class="qtp-prog-fill" style="width:${pct}%"></span></div>
            <div class="qtm-items">
              ${items.map((it) => {
                const st = TODO_STATUS_MAP[it.status] || TODO_STATUS_MAP.todo;
                return `
                  <div class="qtp-row ${it.priority ? `is-pri-${it.priority}` : ""} ${it.done ? "is-done" : ""} ${state.selectedId === it.id ? "is-selected" : ""}" data-card-id="${escapeHtml(it.id)}" tabindex="0">
                    <span class="qtt-st-pill is-${st.tone}">${st.label}</span>
                    <span class="qtp-row-title"><span class="cl-todo-num">#${it.num}</span> ${highlightHtml(escapeHtml(it.title), state.q || "")}</span>
                    <span class="qtp-row-meta">
                      ${it.priority ? `<span class="cl-todo-pri is-${it.priority}">${it.priority.toUpperCase()}</span>` : ""}
                      ${renderLabelPills(it.labels)}
                      ${it.dueDate ? `<span class="qtb-note-cnt">${escapeHtml(it.dueDate.slice(5))}</span>` : ""}
                    </span>
                  </div>
                `;
              }).join("")}
            </div>
          </section>
        `;
      }).join("")}
    </div>
  `;
};

/** 绑定表格视图排序、多选与批量操作事件 */
export const bindTableEvents = ({ scrollEl, todoDoc, state, signal, onRerender, onWorkspacePayload }) => {
  const selSet = state.checkedIds;
  scrollEl.querySelectorAll(".js-qtt-sort").forEach((btn) => btn.addEventListener("click", () => {
    const col = btn.dataset.sort;
    if (state.sortBy === col) state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
    else { state.sortBy = col; state.sortDir = "asc"; }
    onRerender?.();
  }, { signal }));

  scrollEl.querySelector("#qtt-check-all")?.addEventListener("change", (e) => {
    const chks = [...scrollEl.querySelectorAll(".js-qtt-chk")];
    for (const c of chks) {
      if (e.target.checked) selSet.add(c.dataset.id);
      else selSet.delete(c.dataset.id);
    }
    onRerender?.();
  }, { signal });

  scrollEl.querySelectorAll(".js-qtt-chk").forEach((chk) => {
    chk.addEventListener("click", (e) => e.stopPropagation(), { signal });
    chk.addEventListener("change", () => {
      if (chk.checked) selSet.add(chk.dataset.id);
      else selSet.delete(chk.dataset.id);
      onRerender?.();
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

  scrollEl.querySelector("#qtt-bulk-apply")?.addEventListener("click", () => {
    const ids = getVisibleSelectedIds();
    const status = scrollEl.querySelector("#qtt-bulk-status")?.value || "";
    const pri = scrollEl.querySelector("#qtt-bulk-pri")?.value;
    const milestone = scrollEl.querySelector("#qtt-bulk-ms")?.value.trim();
    const patch = {};
    if (status) patch.status = status;
    if (pri !== "__none__") patch.priority = pri;
    if (milestone) patch.milestone = milestone;
    if (!Object.keys(patch).length) return showToast("请先选择要批量修改的字段", "bad");
    runBatch(patch, `已批量更新 ${ids.length} 项待办`);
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
