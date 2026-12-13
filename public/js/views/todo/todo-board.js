import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { highlightHtml } from "../../features/shell/changelog-render.js";
import { shanghaiToday } from "../../core/shanghai-time.js";
import { extractTodoShots, matchesTodoQuery, TODO_LABEL_MAP, TODO_STATUS_META } from "../../features/shell/todo-render.js";
import { bindTableEvents, renderMilestonesViewHtml, renderTableViewHtml } from "./todo-table.js";

const PRI_LABELS = { p0: "P0", p1: "P1", p2: "P2" };

export const buildWorkspaceSidebarHtml = (todoDoc, state, meta, trashCount = 0) => {
  const pct = todoDoc.totalCount ? Math.round((todoDoc.doneCount / todoDoc.totalCount) * 100) : 100;
  const priCount = todoDoc.items.filter((i) => !i.done && (i.priority === "p0" || i.priority === "p1")).length;
  const starCount = todoDoc.items.filter((i) => !i.done && i.starred).length;
  const navItems = [
    { key: "open", label: "全部未完成", count: todoDoc.openCount, dot: "warn" },
    { key: "starred", label: "今日焦点 ★", count: starCount, dot: "warn" },
    { key: "doing", label: "进行中", count: todoDoc.doingCount || 0, dot: "accent" },
    { key: "review", label: "待验收", count: todoDoc.reviewCount || 0, dot: "info" },
    { key: "priority", label: "高优重点 (P0/P1)", count: priCount, dot: "bad" },
    { key: "backlog", label: "想法池", count: todoDoc.backlogCount || 0, dot: "muted" },
    { key: "all", label: "全部事项", count: todoDoc.totalCount, dot: "muted" },
    { key: "done", label: "已完成", count: todoDoc.doneCount, dot: "ok" }
  ];
  const groupHtml = todoDoc.groups.map((g) => {
    const openN = g.items.filter((it) => !it.done).length;
    return `
      <button type="button" class="qtp-nav-item js-qtp-grp ${state.group === g.name ? "is-active" : ""}" data-grp="${escapeHtml(g.name)}">
        <span class="qtp-nav-lbl">${escapeHtml(g.name)}</span>
        <span class="qtp-nav-cnt">${openN || g.items.length}</span>
      </button>
    `;
  }).join("");

  return `
    <div class="qtp-side-head">
      <div class="qtp-side-title">
        <strong>项目规划</strong>
        <span class="qs-tag qs-tag--ok">超管</span>
      </div>
      <div class="qtp-prog-meta">
        <span>已完成 ${todoDoc.doneCount} / ${todoDoc.totalCount}</span>
        <strong>${pct}%</strong>
      </div>
      <div class="qtp-prog-track" aria-hidden="true"><span class="qtp-prog-fill" style="width:${pct}%"></span></div>
    </div>
    <div class="qtp-side-scroll">
      <div class="qtp-side-sec">
        <div class="qtp-side-sec-lbl">视图</div>
        ${navItems.map((n) => `
          <button type="button" class="qtp-nav-item js-qtp-scope ${!state.group && state.scope === n.key ? "is-active" : ""}" data-scope="${n.key}">
            <span class="qtp-dot is-${n.dot}" aria-hidden="true"></span>
            <span class="qtp-nav-lbl">${n.label}</span>
            <span class="qtp-nav-cnt">${n.count}</span>
          </button>
        `).join("")}
      </div>
      <div class="qtp-side-sec">
        <div class="qtp-side-sec-lbl">分组</div>
        <button type="button" class="qtp-nav-item js-qtp-grp ${!state.group ? "is-active" : ""}" data-grp="">
          <span class="qtp-nav-lbl">全部分组</span>
          <span class="qtp-nav-cnt">${todoDoc.groups.length}</span>
        </button>
        ${groupHtml}
      </div>
    </div>
    <div class="qtp-side-foot">
      ${meta?.dirtyInDb ? `
        <div class="qtp-dirty-card">
          <div class="qtp-dirty-tip">有网页改动存于站内库</div>
          <div class="qtp-foot-row">
            ${meta.writable !== false ? `<button type="button" id="cl-todo-sync-file" class="qs-btn qs-btn--primary qs-btn--sm" style="flex:1;">写回 TODO.md</button>` : ""}
            <button type="button" id="cl-todo-discard" class="qs-btn qs-btn--ghost qs-btn--sm">还原</button>
          </div>
        </div>
      ` : `<div class="qtp-sync-clean">已与仓库 <code>TODO.md</code> 同步${trashCount ? ` · 回收站 ${trashCount}` : ""}</div>`}
      <div class="qtp-foot-grid">
        <button type="button" id="qtp-to-float" class="qtp-foot-btn">切回浮窗</button>
        <button type="button" id="qtp-copy-md" class="qtp-foot-btn" title="复制最新 TODO.md">复制 MD</button>
        <button type="button" id="qtp-edit-raw" class="qtp-foot-btn" title="编辑 TODO.md 原文">编辑原文</button>
      </div>
    </div>
  `;
};

export const filterWorkspaceItems = (todoDoc, state) => {
  const q = String(state.q || "").trim();
  const isSearching = Boolean(q);
  let list = isSearching ? todoDoc.items.filter((it) => matchesTodoQuery(it, q.toLowerCase())) : todoDoc.items;
  if (state.group) list = list.filter((it) => it.group === state.group);
  if (state.label) list = list.filter((it) => (it.labels || []).includes(state.label));
  if (state.milestone) list = list.filter((it) => it.milestone === state.milestone);
  const skipScope = state.mode === "board" && state.boardBy === "status";
  if (!skipScope) {
    if (state.scope === "open") list = list.filter((it) => !it.done);
    else if (state.scope === "starred") list = list.filter((it) => !it.done && it.starred);
    else if (state.scope === "doing") list = list.filter((it) => it.status === "doing");
    else if (state.scope === "review") list = list.filter((it) => it.status === "review");
    else if (state.scope === "backlog") list = list.filter((it) => it.status === "backlog");
    else if (state.scope === "done") list = list.filter((it) => it.done);
    else if (state.scope === "priority") list = list.filter((it) => !it.done && (it.priority === "p0" || it.priority === "p1"));
  }
  return { list, q, isSearching };
};

const renderCardHtml = (it, { q, selectedId, showGroupTag, voteCount = 0, today }) => {
  const isDoing = it.status === "doing";
  const isReview = it.status === "review";
  const boxCls = it.done ? "is-done" : (isDoing ? "is-doing" : (isReview ? "is-review" : ""));
  const boxMark = it.done ? "✓" : (isDoing ? "•" : (isReview ? "?" : ""));
  const priCls = it.priority ? `is-pri-${it.priority}` : "";
  const shots = extractTodoShots(it.details);
  const subDone = (it.subtasks || []).filter((s) => s.done).length;
  const subTot = (it.subtasks || []).length;
  const overdue = !it.done && it.dueDate && it.dueDate < today;
  const labelsHtml = (it.labels || []).slice(0, 3).map((l) => {
    const m = TODO_LABEL_MAP[l] || { label: l, tone: "muted" };
    return `<span class="qtb-lbl is-${m.tone}">${escapeHtml(m.label)}</span>`;
  }).join("");

  return `
    <article class="qtb-card ${priCls} ${it.done ? "is-done" : ""} ${selectedId === it.id ? "is-selected" : ""}" draggable="true" data-card-id="${escapeHtml(it.id)}" data-card-group="${escapeHtml(it.group)}" data-card-status="${escapeHtml(it.status || "todo")}" tabindex="0">
      <div class="qtb-card-top">
        <button type="button" class="cl-todo-box js-card-toggle ${boxCls}" data-card-id="${escapeHtml(it.id)}" aria-pressed="${it.done ? "true" : "false"}" title="${it.done ? "标为待办" : "勾选完成"}">${boxMark}</button>
        <span class="qtb-card-title"><span class="cl-todo-num">#${it.num}</span> ${highlightHtml(escapeHtml(it.title), q)}</span>
        <button type="button" class="qtt-star js-star-btn ${it.starred ? "is-on" : ""}" data-id="${escapeHtml(it.id)}" title="置顶到今日焦点">${it.starred ? "★" : "☆"}</button>
      </div>
      <div class="qtb-card-meta">
        ${it.priority ? `<span class="cl-todo-pri is-${it.priority}">${PRI_LABELS[it.priority]}</span>` : ""}
        ${labelsHtml}
        ${it.milestone ? `<span class="qtb-ms-pill">@${escapeHtml(it.milestone)}</span>` : ""}
        ${it.estimate ? `<span class="qtb-est-pill">${it.estimate.toUpperCase()}</span>` : ""}
        ${it.dueDate ? `<span class="qtb-due-pill ${overdue ? "is-over" : ""}">${escapeHtml(it.dueDate.slice(5))}</span>` : ""}
        ${showGroupTag ? `<span class="qtb-grp-pill">${escapeHtml(it.group)}</span>` : ""}
        ${subTot ? `<span class="qtb-sub-pill">☑ ${subDone}/${subTot}</span>` : ""}
        ${(it.blockedBy || []).length ? `<span class="qtb-blk-pill" title="阻塞前置">阻 #${it.blockedBy[0]}</span>` : ""}
        ${it.isPublic ? `<span class="qtb-pub-pill">公开${voteCount ? ` · 👍${voteCount}` : ""}</span>` : ""}
        ${shots.length ? `<span class="cl-todo-img-tag">图 ${shots.length}</span>` : ""}
      </div>
    </article>
  `;
};

const renderColQuickAddHtml = ({ colGroup, colStatus }) => `
  <form class="qtb-col-add js-col-add-form" data-col-group="${escapeHtml(colGroup || "")}" data-col-status="${escapeHtml(colStatus || "todo")}">
    <input type="text" class="qtb-col-add-in" placeholder="+ 快速添加到此列（回车）…" maxlength="120" autocomplete="off">
  </form>
`;

const renderBoardColumnsHtml = (todoDoc, list, { q, selectedId, boardBy, voteCounts }) => {
  const today = shanghaiToday();
  if (boardBy === "status") {
    return `
      <div class="qtb-board is-status-board">
        ${TODO_STATUS_META.map((col) => {
          const items = list.filter((it) => (it.status || (it.done ? "done" : "todo")) === col.key);
          return `
            <section class="qtb-col is-tone-${col.tone}" data-drop-status="${col.key}">
              <div class="qtb-col-head">
                <span class="qtb-col-title"><span class="qtp-dot is-${col.tone}" aria-hidden="true"></span><strong>${col.label}</strong></span>
                <span class="qtb-col-cnt">${items.length}</span>
              </div>
              <div class="qtb-col-body">
                ${items.length ? items.map((it) => renderCardHtml(it, { q, selectedId, showGroupTag: true, voteCount: voteCounts?.[it.key] || 0, today })).join("") : '<div class="qtb-col-empty">拖入卡片至此列</div>'}
              </div>
              ${renderColQuickAddHtml({ colGroup: "新需求规划", colStatus: col.key })}
            </section>
          `;
        }).join("")}
      </div>
    `;
  }

  const groupNames = [];
  for (const it of list) { if (!groupNames.includes(it.group)) groupNames.push(it.group); }
  if (!groupNames.length) for (const g of todoDoc.groups) groupNames.push(g.name);
  return `
    <div class="qtb-board">
      ${groupNames.map((gName) => {
        const items = list.filter((it) => it.group === gName);
        const openN = items.filter((it) => !it.done).length;
        return `
          <section class="qtb-col" data-drop-group="${escapeHtml(gName)}">
            <div class="qtb-col-head">
              <strong class="qtb-col-name">${escapeHtml(gName)}</strong>
              <span class="row-gap" style="gap:5px;">
                <button type="button" class="qtb-sort-btn js-sort-grp" data-grp="${escapeHtml(gName)}" title="按状态与优先级整理本列">排序</button>
                <span class="qtb-col-cnt">${openN ? `${openN} 待办` : `${items.length} 完成`}</span>
              </span>
            </div>
            <div class="qtb-col-body">
              ${items.length ? items.map((it) => renderCardHtml(it, { q, selectedId, showGroupTag: false, voteCount: voteCounts?.[it.key] || 0, today })).join("") : '<div class="qtb-col-empty">拖入卡片至此分组</div>'}
            </div>
            ${renderColQuickAddHtml({ colGroup: gName, colStatus: "todo" })}
          </section>
        `;
      }).join("")}
    </div>
  `;
};

const renderFlatListHtml = (list, { q, selectedId }) => {
  const groups = [];
  for (const it of list) {
    const last = groups[groups.length - 1];
    if (!last || last.name !== it.group) groups.push({ name: it.group, items: [it] });
    else last.items.push(it);
  }
  return `
    <div class="qtp-flat-list">
      ${groups.map((g) => {
        const openN = g.items.filter((it) => !it.done).length;
        return `
          <section class="qtp-group-block">
            <div class="qtp-group-head">
              <span class="qtp-group-name">${escapeHtml(g.name)}</span>
              <span class="qtp-group-line" aria-hidden="true"></span>
              <span class="qtp-group-cnt">${openN ? `${openN} 待办` : `${g.items.length} 已完成`}</span>
            </div>
            <div class="qtp-rows">
              ${g.items.map((it) => {
                const isDoing = it.status === "doing";
                const isReview = it.status === "review";
                const boxCls = it.done ? "is-done" : (isDoing ? "is-doing" : (isReview ? "is-review" : ""));
                const shots = extractTodoShots(it.details).length;
                const subDone = (it.subtasks || []).filter((s) => s.done).length;
                const subTot = (it.subtasks || []).length;
                return `
                  <div class="qtp-row ${it.priority ? `is-pri-${it.priority}` : ""} ${it.done ? "is-done" : ""} ${selectedId === it.id ? "is-selected" : ""}" data-card-id="${escapeHtml(it.id)}" tabindex="0">
                    <button type="button" class="cl-todo-box js-card-toggle ${boxCls}" data-card-id="${escapeHtml(it.id)}" aria-pressed="${it.done ? "true" : "false"}">${it.done ? "✓" : (isDoing ? "•" : (isReview ? "?" : ""))}</button>
                    <button type="button" class="qtt-star js-star-btn ${it.starred ? "is-on" : ""}" data-id="${escapeHtml(it.id)}" title="今日焦点">${it.starred ? "★" : "☆"}</button>
                    <span class="qtp-row-title"><span class="cl-todo-num">#${it.num}</span> ${highlightHtml(escapeHtml(it.title), q)}</span>
                    <span class="qtp-row-meta">
                      ${isDoing ? '<span class="cl-todo-doing-tag">进行中</span>' : ""}
                      ${isReview ? '<span class="cl-todo-review-tag">待验收</span>' : ""}
                      ${it.priority ? `<span class="cl-todo-pri is-${it.priority}">${PRI_LABELS[it.priority]}</span>` : ""}
                      ${(it.labels || []).slice(0, 2).map((l) => `<span class="qtb-lbl is-${(TODO_LABEL_MAP[l] || { tone: "muted" }).tone}">${escapeHtml((TODO_LABEL_MAP[l] || { label: l }).label)}</span>`).join("")}
                      ${it.milestone ? `<span class="qtb-ms-pill">@${escapeHtml(it.milestone)}</span>` : ""}
                      ${subTot ? `<span class="qtb-sub-pill">☑${subDone}/${subTot}</span>` : ""}
                      ${shots ? `<span class="cl-todo-img-tag">图${shots}</span>` : ""}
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

/** 渲染工作区 4 大任务视图（看板 / 表格 / 列表 / 里程碑） */
export const renderWorkspaceStageHtml = (todoDoc, state, voteCounts = {}) => {
  const effectiveState = state.mode === "milestones" ? { ...state, scope: "all" } : state;
  const { list, q, isSearching } = filterWorkspaceItems(todoDoc, effectiveState);
  if (!list.length && !(state.mode === "board" && state.boardBy === "status")) {
    const empty = !todoDoc.totalCount ? "暂无待办条目，在上方输入一条按回车即可添加。" : (isSearching ? "没有匹配关键词的待办条目，按 × 可清空搜索。" : "当前筛选下暂无待办条目。");
    return { html: `<div class="cl-empty muted-text" style="margin:24px;">${empty}</div>`, count: 0 };
  }
  let html = "";
  if (state.mode === "table") html = renderTableViewHtml(list, state, voteCounts);
  else if (state.mode === "milestones") html = renderMilestonesViewHtml(list, state);
  else if (state.mode === "list") html = renderFlatListHtml(list, { q, selectedId: state.selectedId });
  else html = renderBoardColumnsHtml(todoDoc, list, { q, selectedId: state.selectedId, boardBy: state.boardBy, voteCounts });
  return { html, count: list.length };
};

/** 绑定看板/表格/列表/里程碑全部交互事件 */
export const bindWorkspaceStageEvents = ({ scrollEl, todoDoc, state, signal, onSelectItem, onRerender, onWorkspacePayload }) => {
  let busy = false;
  let draggingId = "";
  const clearDropHints = () => scrollEl.querySelectorAll(".is-drop-over, .is-drop-before, .is-dragging-card").forEach((n) => n.classList.remove("is-drop-over", "is-drop-before", "is-dragging-card"));

  const runAction = async (payload, msg = "") => {
    if (busy) return;
    busy = true;
    try {
      const res = await apiRequest("/api/admin/todo", { method: "PUT", body: JSON.stringify(payload), signal });
      if (signal.aborted) return;
      if (msg) showToast(msg, "ok");
      onWorkspacePayload?.(res);
    } catch (err) { if (!signal.aborted) showToast(err.message || "操作失败", "bad"); }
    finally { busy = false; }
  };

  scrollEl.querySelectorAll(".js-card-toggle").forEach((btn) => btn.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    if (btn.dataset.cardId) runAction({ action: "toggle", id: btn.dataset.cardId });
  }, { signal }));

  scrollEl.querySelectorAll(".js-star-btn").forEach((btn) => btn.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    if (btn.dataset.id) runAction({ action: "toggle_star", id: btn.dataset.id });
  }, { signal }));

  scrollEl.querySelectorAll(".js-sort-grp").forEach((btn) => btn.addEventListener("click", () => {
    runAction({ action: "sort_group", group: btn.dataset.grp || "" }, "已按状态与优先级整理");
  }, { signal }));

  scrollEl.querySelectorAll("[data-card-id]").forEach((el) => {
    if (el.classList.contains("js-card-toggle")) return;
    const open = (e) => { if (!e.target.closest("button, input, a")) onSelectItem?.(el.dataset.cardId || ""); };
    el.addEventListener("click", open, { signal });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter") open(e); }, { signal });
  });

  scrollEl.querySelectorAll(".js-col-add-form").forEach((form) => form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = form.querySelector(".qtb-col-add-in");
    const title = input?.value.trim();
    if (!title) return;
    await runAction({ action: "add", group: form.dataset.colGroup || "新需求规划", status: form.dataset.colStatus || "todo", priority: "p1", title }, "已添加到当前列");
    if (input) input.value = "";
  }, { signal }));

  scrollEl.querySelectorAll(".qtb-card[draggable='true']").forEach((card) => {
    card.addEventListener("dragstart", (e) => {
      draggingId = card.dataset.cardId || "";
      card.classList.add("is-dragging-card");
      e.dataTransfer?.setData("text/plain", draggingId);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    }, { signal });
    card.addEventListener("dragend", () => { draggingId = ""; clearDropHints(); }, { signal });
    card.addEventListener("dragover", (e) => {
      if (!draggingId || draggingId === card.dataset.cardId) return;
      e.preventDefault();
      scrollEl.querySelectorAll(".is-drop-before").forEach((n) => n.classList.remove("is-drop-before"));
      card.classList.add("is-drop-before");
    }, { signal });
  });

  scrollEl.querySelectorAll(".qtb-col").forEach((col) => {
    col.addEventListener("dragover", (e) => { if (draggingId) { e.preventDefault(); col.classList.add("is-drop-over"); } }, { signal });
    col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove("is-drop-over"); }, { signal });
    col.addEventListener("drop", (e) => {
      e.preventDefault();
      const id = draggingId || e.dataTransfer?.getData("text/plain") || "";
      const beforeCard = e.target.closest?.(".qtb-card[data-card-id]");
      const droppedOnSelf = Boolean(beforeCard && beforeCard.dataset.cardId === id);
      const beforeId = beforeCard && !droppedOnSelf ? beforeCard.dataset.cardId : "";
      const targetGroup = col.dataset.dropGroup || "";
      const targetStatus = col.dataset.dropStatus || "";
      clearDropHints();
      draggingId = "";
      if (!id) return;
      const curItem = todoDoc.items.find((x) => x.id === id);
      if (droppedOnSelf && (!targetStatus || curItem?.status === targetStatus) && (!targetGroup || curItem?.group === targetGroup)) return;
      const beforeItem = beforeId ? todoDoc.items.find((x) => x.id === beforeId) : null;
      const effectiveBefore = beforeId && (!targetStatus || (beforeItem && curItem && beforeItem.group === curItem.group)) ? beforeId : "";
      if (!effectiveBefore && (!targetStatus || curItem?.status === targetStatus) && (!targetGroup || curItem?.group === targetGroup)) return;
      runAction({ action: "move", id, ...(targetGroup ? { targetGroup } : {}), ...(targetStatus ? { targetStatus } : {}), ...(effectiveBefore ? { beforeId: effectiveBefore } : {}) });
    }, { signal });
  });

  if (state.mode === "table") {
    bindTableEvents({ scrollEl, todoDoc, state, signal, onRerender, onWorkspacePayload });
  }
};
