import { escapeHtml } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";
import { formatInlineMd, highlightHtml } from "./changelog-render.js";

const PRIORITY_META = {
  p0: { kind: "p0", label: "P0 紧急" },
  p1: { kind: "p1", label: "P1 高优" },
  p2: { kind: "p2", label: "P2 常规" }
};

const FILTER_META = [
  { key: "open", label: "待完成" },
  { key: "done", label: "已完成" },
  { key: "all", label: "全部" }
];

const parseTodoItemBody = (rawBody) => {
  let text = String(rawBody || "").trim();
  let priority = "";
  const priMatch = text.match(/^\[(P[0-2])\]\s*/i);
  if (priMatch) {
    priority = priMatch[1].toLowerCase();
    text = text.slice(priMatch[0].length).trim();
  }
  const boldMatch = text.match(/^\*\*([^*]+)\*\*\s*(?:[：:]\s*(.*))?$/);
  const title = (boldMatch ? boldMatch[1] : text).replace(/`/g, "").trim();
  const firstDetail = boldMatch ? (boldMatch[2] || "").trim() : "";
  return {
    priority,
    priorityLabel: PRIORITY_META[priority]?.label || "",
    title,
    details: firstDetail ? [firstDetail] : []
  };
};

/** 解析仓库根目录 TODO.md 为分组待办结构 */
export const parseTodoDocument = (rawText) => {
  const lines = String(rawText || "").trim().split(/\r?\n/);
  const groups = [];
  const items = [];
  let curGroup = null;
  let lastItem = null;

  const ensureGroup = (name) => {
    if (!curGroup) {
      curGroup = { name: name || "待办事项", items: [] };
      groups.push(curGroup);
    }
    return curGroup;
  };

  for (const line of lines) {
    if (line.startsWith("## ")) {
      curGroup = { name: line.slice(3).trim() || "待办事项", items: [] };
      groups.push(curGroup);
      lastItem = null;
      continue;
    }
    if (/^ {2,}- /.test(line) && lastItem) {
      const sub = line.replace(/^ +- /, "").trim();
      if (sub) lastItem.details.push(sub);
      continue;
    }
    const taskMatch = line.match(/^- \[([ xX])\]\s+(.*)$/);
    if (taskMatch || line.startsWith("- ")) {
      const done = taskMatch ? taskMatch[1].toLowerCase() === "x" : false;
      const body = taskMatch ? taskMatch[2] : line.slice(2);
      const parsed = parseTodoItemBody(body);
      if (!parsed.title) continue;
      const grp = ensureGroup("待办事项");
      lastItem = { id: `todo_${items.length + 1}`, group: grp.name, done, ...parsed };
      grp.items.push(lastItem);
      items.push(lastItem);
    }
  }

  const nonEmptyGroups = groups.filter((g) => g.items.length > 0);
  const doneCount = items.filter((it) => it.done).length;
  return {
    groups: nonEmptyGroups,
    items,
    openCount: items.length - doneCount,
    doneCount,
    totalCount: items.length
  };
};

export const matchesTodoQuery = (it, ql) =>
  `${it.title} ${it.group} ${it.priorityLabel} ${it.details.join(" ")}`.toLowerCase().includes(ql);

const renderTodoItemHtml = (it, { isOpen, q }) => {
  const checkHtml = `<span class="cl-todo-box ${it.done ? "is-done" : ""}" aria-hidden="true">${it.done ? "✓" : ""}</span>`;
  const titleHtml = highlightHtml(escapeHtml(it.title), q);
  const metaHtml = `
    <span class="cl-tl-meta">
      ${it.priority ? `<span class="cl-todo-pri is-${it.priority}">${escapeHtml(it.priorityLabel)}</span>` : ""}
      ${it.details.length >= 2 ? `<span class="cl-tl-cnt">${it.details.length} 项</span>` : ""}
    </span>
  `;

  if (!it.details.length) {
    return `
      <div class="cl-tl-item cl-tl-static cl-todo-item ${it.done ? "is-done" : ""}">
        <div class="cl-tl-sum">
          ${checkHtml}
          <span class="cl-tl-main"><span class="cl-tl-title">${titleHtml}</span>${metaHtml}</span>
        </div>
      </div>
    `;
  }

  return `
    <details class="cl-tl-item cl-todo-item ${it.done ? "is-done" : ""}" ${isOpen ? "open" : ""}>
      <summary class="cl-tl-sum">
        ${checkHtml}
        <span class="cl-tl-main"><span class="cl-tl-title">${titleHtml}</span>${metaHtml}</span>
        <span class="cl-acc-chev">${iconSvg("chevronRight", 14)}</span>
      </summary>
      <div class="cl-tl-body">
        <ul class="cl-tl-ul">${it.details.map((d) => `<li>${formatInlineMd(d, q)}</li>`).join("")}</ul>
      </div>
    </details>
  `;
};

const groupTodoItems = (items) => {
  const grouped = [];
  for (const it of items) {
    const last = grouped[grouped.length - 1];
    if (!last || last.name !== it.group) grouped.push({ name: it.group, items: [it] });
    else last.items.push(it);
  }
  return grouped;
};

const renderTodoGroupHtml = (group, isItemOpen, q) => {
  const openInGroup = group.items.filter((it) => !it.done).length;
  const grpBadge = openInGroup > 0 ? `${openInGroup} 项待办` : `${group.items.length} 项已完成`;
  return `
    <section class="cl-todo-sec">
      <div class="cl-todo-sec-head">
        <span class="cl-day-label">${escapeHtml(group.name)}</span>
        <span class="cl-tl-cnt">${grpBadge}</span>
      </div>
      <div class="cl-todo-list">
        ${group.items.map((it) => renderTodoItemHtml(it, { isOpen: isItemOpen(it), q })).join("")}
      </div>
    </section>
  `;
};

const getTodoEmptyMessage = (doc, isSearching, filter) => {
  if (!doc.totalCount) return "仓库根目录尚未配置 TODO.md 或暂无待办条目。";
  if (isSearching) return "当前待办清单中没有匹配关键词的条目，按 Esc 或点右侧 × 可清空搜索。";
  return filter === "open" ? "当前所有待办均已完成，棒极了！" : "该筛选条件下暂无待办条目。";
};

export const renderTodoStageHtml = (todoDoc, state) => {
  const doc = todoDoc || { groups: [], items: [], openCount: 0, doneCount: 0, totalCount: 0 };
  const q = String(state.q || "").trim();
  const isSearching = Boolean(q);
  const searched = isSearching ? doc.items.filter((it) => matchesTodoQuery(it, q.toLowerCase())) : doc.items;
  const counts = {
    open: searched.filter((it) => !it.done).length,
    done: searched.filter((it) => it.done).length,
    all: searched.length
  };
  const rawFilter = FILTER_META.some((f) => f.key === state.todoFilter) ? state.todoFilter : "open";
  const filter = isSearching && counts[rawFilter] === 0 && counts.all > 0 ? "all" : rawFilter;
  const visible = filter === "all" ? searched : searched.filter((it) => (filter === "done" ? it.done : !it.done));
  const collapsible = visible.filter((it) => it.details.length > 0);
  const isItemOpen = (it) => Boolean(state.expandAll || isSearching || !it.done);
  const allInitiallyOpen = collapsible.length > 0 && collapsible.every(isItemOpen);

  const headHtml = `
    <div class="cl-stage-head">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        <strong>${isSearching ? `待办中搜索「${escapeHtml(q)}」` : "项目待办清单"}</strong>
        <span class="qs-tag ${doc.openCount ? "qs-tag--warn" : "qs-tag--ok"}">待完成 ${doc.openCount} / 共 ${doc.totalCount}</span>
        <span class="qs-tag">仅超管可见</span>
      </div>
      ${collapsible.length > 0 ? `<button type="button" id="cl-expand-all" class="qs-btn qs-btn--ghost qs-btn--sm">${allInitiallyOpen ? "全部收起" : "全部展开"}</button>` : ""}
    </div>
  `;

  const filterBarHtml = doc.totalCount
    ? `
      <div class="cl-cat-bar" role="group" aria-label="按待办状态筛选">
        ${FILTER_META.map((f) => `
          <button type="button" class="cl-cat-chip js-todo-filter ${filter === f.key ? "is-active" : ""}" data-todo-filter="${f.key}">
            <span>${f.label}</span><span class="cl-cat-num">${counts[f.key]}</span>
          </button>
        `).join("")}
        <span class="cl-todo-src muted-text">单源头同步自仓库 <code>TODO.md</code></span>
      </div>
    `
    : "";

  if (!visible.length) {
    return `${headHtml}${filterBarHtml}<div class="cl-empty muted-text">${getTodoEmptyMessage(doc, isSearching, filter)}</div>`;
  }
  const bodyHtml = groupTodoItems(visible).map((g) => renderTodoGroupHtml(g, isItemOpen, q)).join("");
  return `${headHtml}${filterBarHtml}<div class="cl-scroll-body">${bodyHtml}</div>`;
};
