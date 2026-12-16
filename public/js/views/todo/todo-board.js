import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { shanghaiToday } from "../../core/shanghai-time.js";
import { highlightHtml } from "../../features/shell/changelog-render.js";
import { extractTodoShots, matchesTodoQuery, TODO_LABEL_MAP, TODO_STATUS_META } from "../../features/shell/todo-render.js";
import { bindUnifiedListEvents, renderUnifiedListHtml } from "./todo-table.js";

const PRI_LABELS = { p0: "P0", p1: "P1", p2: "P2" };

/** 精简去重后的左侧导航栏（5 个不重叠视角 + 模块分组 + 同步底栏） */
export const buildWorkspaceSidebarHtml = (todoDoc, state, meta, trashCount = 0) => {
  const pct = todoDoc.totalCount ? Math.round((todoDoc.doneCount / todoDoc.totalCount) * 100) : 100;
  const priCount = todoDoc.items.filter((i) => !i.done && (i.priority === "p0" || i.priority === "p1")).length;
  const starCount = todoDoc.items.filter((i) => !i.done && i.starred).length;
  const scopes = [
    { id: "open", label: "待处理", count: todoDoc.openCount, dot: "accent" },
    { id: "starred", label: "今日焦点 ★", count: starCount, dot: "warn" },
    { id: "priority", label: "高优重点", count: priCount, dot: "bad" },
    { id: "done", label: "已完成", count: todoDoc.doneCount, dot: "ok" },
    { id: "all", label: "全部事项", count: todoDoc.totalCount, dot: "muted" }
  ];

  const syncBlock = (meta?.dirtyInDb && meta?.writable)
    ? `
      <div class="qtp-dirty-card">
        <div class="qtp-dirty-tip">${meta.hasBaseUpdate ? "仓库有更新 · 已自动合并" : "站内改动尚未写回仓库"}</div>
        <div class="qtp-foot-row">
          <button type="button" id="cl-todo-sync-file" class="qs-btn qs-btn--primary qs-btn--sm" style="flex:1;">写回 TODO.md</button>
          <button type="button" id="cl-todo-discard" class="qs-btn qs-btn--ghost qs-btn--sm">还原</button>
        </div>
      </div>
    `
    : (meta?.dirtyInDb && !meta?.writable
      ? `<div class="qtp-sync-clean">公网规划已实时存库${trashCount ? ` · 回收站 ${trashCount}` : ""} <button type="button" id="cl-todo-discard" class="qs-btn qs-btn--ghost qs-btn--sm" style="padding:1px 6px;font-size:0.7rem;margin-left:4px;" title="清空数据库覆写并还原为仓库基线">重置</button></div>`
      : `<div class="qtp-sync-clean">已与仓库 <code>TODO.md</code> 同步${trashCount ? ` · 回收站 ${trashCount}` : ""}</div>`);

  return `
    <div class="qtp-side-head">
      <div class="qtp-side-title"><strong>项目规划</strong><span class="qs-tag qs-tag--ok">超管</span></div>
      <div class="qtp-prog-meta"><span>已完成 ${todoDoc.doneCount} / ${todoDoc.totalCount}</span><strong>${pct}%</strong></div>
      <div class="qtp-prog-track"><span class="qtp-prog-fill" style="width:${pct}%"></span></div>
    </div>
    <div class="qtp-side-scroll">
      <div class="qtp-side-sec">
        <div class="qtp-side-sec-lbl">视角</div>
        ${scopes.map((s) => `
          <button type="button" class="qtp-nav-item js-qtp-scope ${!state.group && state.scope === s.id ? "is-active" : ""}" data-scope="${s.id}">
            <span class="qtp-dot is-${s.dot}" aria-hidden="true"></span>
            <span class="qtp-nav-lbl">${s.label}</span>
            <span class="qtp-nav-cnt">${s.count}</span>
          </button>
        `).join("")}
      </div>
      <div class="qtp-side-sec">
        <div class="qtp-side-sec-lbl">模块分组</div>
        <button type="button" class="qtp-nav-item js-qtp-grp ${!state.group ? "is-active" : ""}" data-grp="">
          <span class="qtp-nav-lbl">全部分组</span>
          <span class="qtp-nav-cnt">${todoDoc.groups.length}</span>
        </button>
        ${todoDoc.groups.map((g) => {
          const openN = g.items.filter((i) => !i.done).length;
          return `
            <button type="button" class="qtp-nav-item js-qtp-grp ${state.group === g.name ? "is-active" : ""}" data-grp="${escapeHtml(g.name)}">
              <span class="qtp-nav-lbl">${escapeHtml(g.name)}</span>
              <span class="qtp-nav-cnt">${openN || g.items.length}</span>
            </button>
          `;
        }).join("")}
      </div>
    </div>
    <div class="qtp-side-foot">
      ${syncBlock}
      <div class="qtp-foot-grid">
        <button type="button" id="qtp-to-float" class="qtp-foot-btn">切回浮窗</button>
        <button type="button" id="qtp-copy-md" class="qtp-foot-btn">复制 MD</button>
        <button type="button" id="qtp-edit-raw" class="qtp-foot-btn">编辑原文</button>
      </div>
    </div>
  `;
};

export const filterWorkspaceItems = (todoDoc, state) => {
  const q = String(state.q || "").trim();
  const ql = q.toLowerCase();
  let list = todoDoc.items;
  if (state.group) list = list.filter((it) => it.group === state.group);
  else if (state.scope === "open") list = list.filter((it) => !it.done);
  else if (state.scope === "starred") list = list.filter((it) => !it.done && it.starred);
  else if (state.scope === "priority") list = list.filter((it) => !it.done && (it.priority === "p0" || it.priority === "p1"));
  else if (state.scope === "done") list = list.filter((it) => it.done);
  if (state.label) list = list.filter((it) => (it.labels || []).includes(state.label));
  if (state.milestone) list = list.filter((it) => it.milestone === state.milestone);
  if (ql) list = list.filter((it) => matchesTodoQuery(it, ql));
  return { list, q, isSearching: Boolean(ql) };
};

const renderBoardCardHtml = (it, { q, selectedId, voteCount = 0, today = "", compactDone = false }) => {
  const isDoing = it.status === "doing";
  const isReview = it.status === "review";
  const boxCls = it.done ? "is-done" : (isDoing ? "is-doing" : (isReview ? "is-review" : ""));
  const boxGlyph = it.done ? "✓" : (isDoing ? "•" : (isReview ? "?" : ""));
  const selCls = selectedId === it.id ? "is-selected" : "";

  if (compactDone && it.done) {
    return `
      <article class="qtb-card is-done is-compact-done ${selCls}" draggable="true" data-card-id="${escapeHtml(it.id)}" tabindex="0">
        <div class="qtb-card-top">
          <button type="button" class="cl-todo-box js-card-toggle is-done" data-card-id="${escapeHtml(it.id)}" title="取消完成" aria-pressed="true">✓</button>
          <span class="qtb-card-title"><span class="cl-todo-num">#${it.num}</span> ${highlightHtml(escapeHtml(it.title), q)}</span>
          ${it.milestone ? `<span class="qtb-ms-pill">@${escapeHtml(it.milestone)}</span>` : ""}
        </div>
      </article>
    `;
  }

  const shots = extractTodoShots(it.details).length;
  const subDone = (it.subtasks || []).filter((s) => s.done).length;
  const subTot = (it.subtasks || []).length;
  const isOverdue = !it.done && it.dueDate && today && it.dueDate < today;
  const labelPills = (it.labels || []).slice(0, 2).map((l) => {
    const m = TODO_LABEL_MAP[l] || { label: l, tone: "muted" };
    return `<span class="qtb-lbl is-${m.tone}">${escapeHtml(m.label)}</span>`;
  }).join("");
  const priCls = it.priority ? `is-pri-${it.priority}` : "";

  return `
    <article class="qtb-card ${priCls} ${it.done ? "is-done" : ""} ${selCls}" draggable="true" data-card-id="${escapeHtml(it.id)}" tabindex="0">
      <div class="qtb-card-top">
        <button type="button" class="cl-todo-box js-card-toggle ${boxCls}" data-card-id="${escapeHtml(it.id)}" title="${it.done ? "取消完成" : "勾选完成"}" aria-pressed="${it.done ? "true" : "false"}">${boxGlyph}</button>
        <span class="qtb-card-title"><span class="cl-todo-num">#${it.num}</span> ${highlightHtml(escapeHtml(it.title), q)}</span>
        <button type="button" class="qtt-star js-star-btn ${it.starred ? "is-on" : ""}" data-id="${escapeHtml(it.id)}" title="${it.starred ? "取消今日焦点" : "设为今日焦点"}">${it.starred ? "★" : "☆"}</button>
      </div>
      <div class="qtb-card-meta">
        ${it.priority ? `<span class="cl-todo-pri is-${it.priority}">${PRI_LABELS[it.priority]}</span>` : ""}
        ${labelPills}
        ${it.milestone ? `<span class="qtb-ms-pill">@${escapeHtml(it.milestone)}</span>` : ""}
        ${subTot ? `<span class="qtb-sub-pill">☑ ${subDone}/${subTot}</span>` : ""}
        ${it.dueDate ? `<span class="qtb-due-pill ${isOverdue ? "is-over" : ""}">${escapeHtml(it.dueDate.slice(5))}</span>` : ""}
        ${(it.blockedBy || []).length ? `<span class="qtb-blk-pill">阻 #${it.blockedBy[0]}</span>` : ""}
        ${shots ? `<span class="cl-todo-img-tag">图${shots}</span>` : ""}
        ${it.isPublic ? `<span class="qtb-pub-pill">公开${voteCount ? ` ▲${voteCount}` : ""}</span>` : ""}
      </div>
    </article>
  `;
};

const renderColQuickAddHtml = ({ colGroup = "", colStatus = "" }) => `
  <form class="qtb-col-add js-col-add" data-col-group="${escapeHtml(colGroup)}" data-col-status="${escapeHtml(colStatus)}">
    <input type="text" class="qtb-col-add-in" placeholder="+ 快速添加（回车）" maxlength="120" autocomplete="off">
  </form>
`;

const isColCollapsed = (colKey, count, state) => {
  if (state.collapsedCols?.has(colKey)) return true;
  if (state.expandedCols?.has(colKey)) return false;
  return count === 0;
};

const renderBoardColumnsHtml = (todoDoc, list, state, { q, voteCounts }) => {
  const today = shanghaiToday();
  if (state.boardBy === "status") {
    let base = todoDoc.items;
    if (state.group) base = base.filter((it) => it.group === state.group);
    if (state.label) base = base.filter((it) => (it.labels || []).includes(state.label));
    if (state.milestone) base = base.filter((it) => it.milestone === state.milestone);
    if (q) base = base.filter((it) => matchesTodoQuery(it, q.toLowerCase()));

    return {
      count: base.length,
      html: `
        <div class="qtb-board">
          ${TODO_STATUS_META.map((col) => {
            const items = base.filter((it) => it.status === col.key);
            const colKey = `st:${col.key}`;
            const collapsed = isColCollapsed(colKey, items.length, state);
            if (collapsed) {
              return `
                <section class="qtb-col is-collapsed" data-drop-status="${col.key}" data-col-key="${colKey}" title="点击展开「${col.label}」，也可直接拖入卡片">
                  <button type="button" class="qtb-col-strip js-toggle-col" data-col-key="${colKey}" data-col-empty="${items.length === 0 ? "1" : "0"}">
                    <span class="qtp-dot is-${col.tone}" aria-hidden="true"></span>
                    <span class="qtb-strip-cnt">${items.length}</span>
                    <span class="qtb-strip-lbl">${col.label}</span>
                  </button>
                </section>
              `;
            }
            return `
              <section class="qtb-col" data-drop-status="${col.key}" data-col-key="${colKey}">
                <div class="qtb-col-head">
                  <span class="qtb-col-title"><span class="qtp-dot is-${col.tone}"></span><strong>${col.label}</strong><span class="qtb-col-cnt">${items.length}</span></span>
                  <button type="button" class="qtb-sort-btn js-toggle-col" data-col-key="${colKey}" data-col-empty="${items.length === 0 ? "1" : "0"}" title="折叠此列" aria-label="折叠此列">−</button>
                </div>
                <div class="qtb-col-body">
                  ${items.length
                    ? items.map((it) => renderBoardCardHtml(it, { q, selectedId: state.selectedId, voteCount: voteCounts?.[it.key] || 0, today, compactDone: col.key === "done" })).join("")
                    : '<div class="qtb-col-empty">拖入卡片至此列</div>'}
                </div>
                ${renderColQuickAddHtml({ colGroup: state.group || (col.key === "backlog" ? "产品演进想法池" : "工程治理与发布收口"), colStatus: col.key })}
              </section>
            `;
          }).join("")}
        </div>
      `
    };
  }

  const groupNames = [];
  for (const it of list) { if (!groupNames.includes(it.group)) groupNames.push(it.group); }
  if (!groupNames.length) for (const g of todoDoc.groups) groupNames.push(g.name);
  return {
    count: list.length,
    html: `
      <div class="qtb-board">
        ${groupNames.map((gName) => {
          const items = list.filter((it) => it.group === gName);
          const openN = items.filter((it) => !it.done).length;
          const colKey = `grp:${gName}`;
          const collapsed = isColCollapsed(colKey, items.length, state);
          if (collapsed) {
            return `
              <section class="qtb-col is-collapsed" data-drop-group="${escapeHtml(gName)}" data-col-key="${escapeHtml(colKey)}" title="点击展开「${escapeHtml(gName)}」">
                <button type="button" class="qtb-col-strip js-toggle-col" data-col-key="${escapeHtml(colKey)}" data-col-empty="${items.length === 0 ? "1" : "0"}">
                  <span class="qtb-strip-cnt">${items.length}</span>
                  <span class="qtb-strip-lbl">${escapeHtml(gName)}</span>
                </button>
              </section>
            `;
          }
          return `
            <section class="qtb-col" data-drop-group="${escapeHtml(gName)}" data-col-key="${escapeHtml(colKey)}">
              <div class="qtb-col-head">
                <strong class="qtb-col-name">${escapeHtml(gName)}</strong>
                <span class="row-gap" style="gap:5px;">
                  <button type="button" class="qtb-sort-btn js-sort-grp" data-grp="${escapeHtml(gName)}" title="按状态与优先级整理">排序</button>
                  <span class="qtb-col-cnt">${openN || items.length}</span>
                  <button type="button" class="qtb-sort-btn js-toggle-col" data-col-key="${escapeHtml(colKey)}" data-col-empty="${items.length === 0 ? "1" : "0"}" title="折叠此列" aria-label="折叠此列">−</button>
                </span>
              </div>
              <div class="qtb-col-body">
                ${items.length
                  ? items.map((it) => renderBoardCardHtml(it, { q, selectedId: state.selectedId, voteCount: voteCounts?.[it.key] || 0, today, compactDone: openN === 0 })).join("")
                  : '<div class="qtb-col-empty">拖入卡片至此分组</div>'}
              </div>
              ${renderColQuickAddHtml({ colGroup: gName, colStatus: "todo" })}
            </section>
          `;
        }).join("")}
      </div>
    `
  };
};

/** 渲染工作区核心任务视图（看板 / 统一全宽清单） */
export const renderWorkspaceStageHtml = (todoDoc, state, voteCounts = {}) => {
  const effectiveState = state.mode === "list" && state.listBy === "milestone" ? { ...state, scope: "all" } : state;
  const { list, q, isSearching } = filterWorkspaceItems(todoDoc, effectiveState);
  if (state.mode === "board") {
    return renderBoardColumnsHtml(todoDoc, list, state, { q, voteCounts });
  }
  if (!list.length) {
    const empty = !todoDoc.totalCount ? "暂无待办条目，点右上角「+ 新建」或按 C 即可添加。" : (isSearching ? "没有匹配关键词的待办条目，按 × 可清空搜索。" : "当前筛选下暂无待办条目。");
    return { html: `<div class="cl-empty muted-text" style="margin:24px;">${empty}</div>`, count: 0 };
  }
  return { html: renderUnifiedListHtml(list, state, voteCounts), count: list.length };
};

export const bindWorkspaceStageEvents = ({ scrollEl, todoDoc, state, signal, onSelectItem, onRerender, onPersistPref, onWorkspacePayload }) => {
  const runAction = async (payload, okMsg = "") => {
    try {
      const res = await apiRequest("/api/admin/todo", { method: "PUT", body: JSON.stringify(payload), signal });
      if (signal.aborted) return;
      if (okMsg) showToast(okMsg, "ok");
      onWorkspacePayload?.(res);
    } catch (err) { if (!signal.aborted) showToast(err.message || "操作失败", "bad"); }
  };

  scrollEl.querySelectorAll(".js-toggle-col").forEach((btn) => btn.addEventListener("click", () => {
    const key = btn.dataset.colKey;
    const isEmpty = btn.dataset.colEmpty === "1";
    const currentlyCollapsed = isColCollapsed(key, isEmpty ? 0 : 1, state);
    if (currentlyCollapsed) {
      state.collapsedCols.delete(key);
      state.expandedCols.add(key);
    } else {
      state.expandedCols.delete(key);
      state.collapsedCols.add(key);
    }
    onPersistPref?.();
    onRerender?.();
  }, { signal }));

  scrollEl.querySelectorAll(".js-card-toggle").forEach((btn) => btn.addEventListener("click", (e) => {
    e.stopPropagation();
    runAction({ action: "toggle", id: btn.dataset.cardId });
  }, { signal }));

  scrollEl.querySelectorAll(".js-star-btn").forEach((btn) => btn.addEventListener("click", (e) => {
    e.stopPropagation();
    runAction({ action: "toggle_star", id: btn.dataset.id });
  }, { signal }));

  scrollEl.querySelectorAll(".js-sort-grp").forEach((btn) => btn.addEventListener("click", () => {
    runAction({ action: "sort_group", group: btn.dataset.grp }, `已整理「${btn.dataset.grp}」`);
  }, { signal }));

  scrollEl.querySelectorAll(".qtb-card, .qtp-row, .qtt-tr").forEach((el) => {
    const id = el.dataset.cardId;
    el.addEventListener("click", (e) => {
      if (e.target.closest("button, input, a, label")) return;
      onSelectItem?.(id);
    }, { signal });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectItem?.(id); }
    }, { signal });
  });

  scrollEl.querySelectorAll(".js-col-add").forEach((form) => form.addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = form.querySelector("input");
    const title = inp?.value.trim();
    if (!title) return;
    inp.value = "";
    runAction({
      action: "add",
      group: form.dataset.colGroup || state.group || "工程治理与发布收口",
      status: form.dataset.colStatus || "todo",
      priority: "p1",
      title
    }, "已添加到本列");
  }, { signal }));

  let draggingId = "";
  const clearDropHints = () => {
    scrollEl.querySelectorAll(".is-drop-over, .is-drop-before, .is-dragging-card").forEach((n) => {
      n.classList.remove("is-drop-over", "is-drop-before", "is-dragging-card");
    });
  };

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
      // 拖入已折叠列时自动展开，方便立刻看到卡片落点
      if (col.dataset.colKey) { state.collapsedCols.delete(col.dataset.colKey); state.expandedCols.add(col.dataset.colKey); onPersistPref?.(); }
      runAction({ action: "move", id, ...(targetGroup ? { targetGroup } : {}), ...(targetStatus ? { targetStatus } : {}), ...(effectiveBefore ? { beforeId: effectiveBefore } : {}) });
    }, { signal });
  });

  if (state.mode === "list") {
    bindUnifiedListEvents({ scrollEl, todoDoc, state, signal, onRerender, onWorkspacePayload });
  }
};
