import { escapeHtml } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";
import { formatInlineMd, highlightHtml } from "./changelog-render.js";

export const TODO_STATUS_META = [
  { key: "backlog", label: "想法池", tone: "muted" },
  { key: "todo", label: "近期计划", tone: "warn" },
  { key: "doing", label: "进行中", tone: "accent" },
  { key: "review", label: "待验收", tone: "info" },
  { key: "done", label: "已完成", tone: "ok" }
];
export const TODO_STATUS_MAP = Object.fromEntries(TODO_STATUS_META.map((s) => [s.key, s]));

export const TODO_LABEL_META = [
  { key: "bug", label: "Bug", tone: "bad" },
  { key: "feat", label: "新功能", tone: "ok" },
  { key: "ui", label: "体验", tone: "accent" },
  { key: "perf", label: "性能", tone: "info" },
  { key: "sec", label: "安全", tone: "warn" },
  { key: "refactor", label: "重构", tone: "muted" },
  { key: "ops", label: "运维", tone: "muted" },
  { key: "docs", label: "文档", tone: "muted" }
];
export const TODO_LABEL_MAP = Object.fromEntries(TODO_LABEL_META.map((l) => [l.key, l]));

export const TODO_ESTIMATE_META = [
  { key: "", label: "未估算" },
  { key: "xs", label: "XS · 半小时" },
  { key: "s", label: "S · 半天" },
  { key: "m", label: "M · 1~2天" },
  { key: "l", label: "L · 多日" }
];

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

const VALID_LABELS = new Set(TODO_LABEL_META.map((l) => l.key));
const TODO_ASSET_TOKEN_RE = /!\[([^\]]*)\]\(todo-asset:(todo_[a-f0-9]{16,32}\.(?:png|jpg|jpeg|webp|gif))\)/g;

const boxToStatus = (ch) => {
  const c = String(ch || "").toLowerCase();
  if (c === "x") return "done";
  if (c === "/" || c === "~") return "doing";
  if (c === "?") return "review";
  if (c === "-") return "backlog";
  return "todo";
};

const parseNumList = (raw) =>
  String(raw || "").split(/[,\s]+/).map((s) => Number(s.replace(/^#/, "").trim())).filter((n) => Number.isInteger(n) && n > 0);

const consumeTodoMetaTokens = (raw, meta) => {
  let text = String(raw || "").trim();
  for (let guard = 0; guard < 16; guard += 1) {
    let matched = false;
    const numM = text.match(/^#(\d+)(?=\s|[：:]|$)/);
    if (numM && !meta.num) { meta.num = Number(numM[1]); text = text.slice(numM[0].length).trim(); matched = true; continue; }
    const priM = text.match(/^\[(P[0-2])\]/i);
    if (priM && !meta.priority) { meta.priority = priM[1].toLowerCase(); text = text.slice(priM[0].length).trim(); matched = true; continue; }
    if (text.startsWith("★")) { meta.starred = true; text = text.slice(1).trim(); matched = true; continue; }
    const pubM = text.match(/^\[公开\]/);
    if (pubM) { meta.isPublic = true; text = text.slice(pubM[0].length).trim(); matched = true; continue; }
    const lblM = text.match(/^#([a-z]{2,12})(?=\s|[：:]|$)/i);
    if (lblM && VALID_LABELS.has(lblM[1].toLowerCase())) {
      const l = lblM[1].toLowerCase();
      if (!meta.labels.includes(l)) meta.labels.push(l);
      text = text.slice(lblM[0].length).trim();
      matched = true;
      continue;
    }
    const msM = text.match(/^@([^\s*：:]+)(?=\s|[：:]|$)/);
    if (msM && !meta.milestone) { meta.milestone = msM[1].trim(); text = text.slice(msM[0].length).trim(); matched = true; continue; }
    const estM = text.match(/^~(XS|S|M|L)(?=\s|[：:]|$)/i);
    if (estM && !meta.estimate) { meta.estimate = estM[1].toLowerCase(); text = text.slice(estM[0].length).trim(); matched = true; continue; }
    const dueM = text.match(/^due:(\d{4}-\d{2}-\d{2})(?=\s|[：:]|$)/i);
    if (dueM && !meta.dueDate) { meta.dueDate = dueM[1]; text = text.slice(dueM[0].length).trim(); matched = true; continue; }
    if (!matched) break;
  }
  return text;
};

const parseTodoItemBody = (rawBody) => {
  const meta = { num: 0, priority: "", starred: false, isPublic: false, milestone: "", estimate: "", dueDate: "", labels: [] };
  const text = consumeTodoMetaTokens(rawBody, meta);
  const boldMatch = text.match(/^\*\*(.+?)\*\*(.*)$/);
  const rawTitle = (boldMatch ? boldMatch[1] : text).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  const title = rawTitle.replace(/`/g, "").trim() || rawTitle;
  let firstDetail = "";
  if (boldMatch) {
    const tail = consumeTodoMetaTokens(boldMatch[2] || "", meta);
    const colonM = tail.match(/^[：:]\s*(.*)$/);
    firstDetail = (colonM ? colonM[1] : tail).trim();
  }
  return {
    ...meta,
    priorityLabel: PRIORITY_META[meta.priority]?.label || "",
    rawTitle,
    title,
    details: firstDetail ? [firstDetail] : [],
    subtasks: [],
    blockedBy: [],
    relates: []
  };
};

/** 解析仓库 TODO.md 为完整 5 态结构化文档（与后端 flattenDocItems 100% 同序） */
export const parseTodoDocument = (rawText) => {
  const lines = String(rawText || "").trim().split(/\r?\n/);
  const groups = [];
  const items = [];
  let curGroup = null;
  let lastItem = null;

  const ensureGroup = (name) => {
    const clean = String(name || "待办事项").trim() || "待办事项";
    if (!curGroup || curGroup.name !== clean) {
      curGroup = groups.find((g) => g.name === clean) || null;
      if (!curGroup) { curGroup = { name: clean, items: [] }; groups.push(curGroup); }
    }
    return curGroup;
  };

  for (const line of lines) {
    if (line.startsWith("## ")) { curGroup = ensureGroup(line.slice(3)); lastItem = null; continue; }
    if (/^ {2,}- /.test(line) && lastItem) {
      const sub = line.replace(/^ +- /, "").trim();
      if (!sub) continue;
      const stM = sub.match(/^\[([ xX])\]\s+(.*)$/);
      if (stM) { lastItem.subtasks.push({ done: stM[1].toLowerCase() === "x", text: stM[2].trim() }); continue; }
      const blkM = sub.match(/^blocked-by\s*[:：]\s*(.+)$/i);
      if (blkM) { lastItem.blockedBy.push(...parseNumList(blkM[1])); continue; }
      const relM = sub.match(/^relates\s*[:：]\s*(.+)$/i);
      if (relM) { lastItem.relates.push(...parseNumList(relM[1])); continue; }
      lastItem.details.push(sub);
      continue;
    }
    const taskMatch = line.match(/^- \[([ xX\/~\?-])\]\s+(.*)$/);
    if (taskMatch || line.startsWith("- ")) {
      const status = taskMatch ? boxToStatus(taskMatch[1]) : "todo";
      const parsed = parseTodoItemBody(taskMatch ? taskMatch[2] : line.slice(2));
      if (!parsed.rawTitle) continue;
      const grp = curGroup || ensureGroup("待办事项");
      lastItem = { id: "", key: parsed.title.toLowerCase(), group: grp.name, status, done: status === "done", ...parsed };
      grp.items.push(lastItem);
    }
  }

  const nonEmptyGroups = groups.filter((g) => g.items.length > 0);
  let maxNum = 0;
  const used = new Set();
  for (const grp of nonEmptyGroups) {
    for (const it of grp.items) {
      if (it.num > 0 && !used.has(it.num)) { used.add(it.num); if (it.num > maxNum) maxNum = it.num; }
      else it.num = 0;
    }
  }
  for (const grp of nonEmptyGroups) {
    for (const it of grp.items) {
      if (!it.num) { maxNum += 1; it.num = maxNum; used.add(maxNum); }
      it.id = `todo_${items.length + 1}`;
      items.push(it);
    }
  }
  const doneCount = items.filter((it) => it.done).length;
  const doingCount = items.filter((it) => it.status === "doing").length;
  const reviewCount = items.filter((it) => it.status === "review").length;
  const backlogCount = items.filter((it) => it.status === "backlog").length;
  return {
    groups: nonEmptyGroups,
    items,
    openCount: items.length - doneCount,
    doingCount,
    reviewCount,
    backlogCount,
    doneCount,
    totalCount: items.length
  };
};

export const matchesTodoQuery = (it, ql) =>
  `#${it.num} ${it.title} ${it.group} ${it.priorityLabel} ${it.milestone} ${(it.labels || []).join(" ")} ${it.details.join(" ")} ${(it.subtasks || []).map((s) => s.text).join(" ")}`.toLowerCase().includes(ql);

export const extractTodoShots = (details) => {
  const shots = [];
  for (const d of details || []) {
    if (!String(d || "").includes("todo-asset:")) continue;
    for (const m of String(d).matchAll(TODO_ASSET_TOKEN_RE)) {
      shots.push({ alt: String(m[1] || "截图").trim() || "截图", name: m[2], url: `/api/admin/todo/assets/${encodeURIComponent(m[2])}`, mdToken: m[0] });
    }
  }
  return shots;
};

/** 渲染待办子项：普通文本走安全行内 Markdown，todo-asset 截图引用转为可点击灯箱缩略图 */
export const renderTodoDetailHtml = (raw, q = "") => {
  const src = String(raw || "");
  if (!src.includes("todo-asset:")) return formatInlineMd(src, q);
  const parts = [];
  let lastIdx = 0;
  for (const m of src.matchAll(TODO_ASSET_TOKEN_RE)) {
    const start = m.index ?? 0;
    const before = src.slice(lastIdx, start).trim();
    if (before) parts.push(`<span>${formatInlineMd(before, q)}</span>`);
    const alt = String(m[1] || "待办截图").trim() || "待办截图";
    const url = `/api/admin/todo/assets/${encodeURIComponent(m[2])}`;
    parts.push(`<span class="cl-todo-thumb-wrap"><img class="cl-todo-thumb" src="${url}" alt="${escapeHtml(alt)}" title="点击放大查看截图" loading="lazy" decoding="async"></span>`);
    lastIdx = start + m[0].length;
  }
  const tail = src.slice(lastIdx).trim();
  if (tail) parts.push(`<span>${formatInlineMd(tail, q)}</span>`);
  return parts.length ? `<span class="cl-todo-detail-flow">${parts.join("")}</span>` : formatInlineMd(src, q);
};

export const renderTodoItemHtml = (it, { isOpen, q, editable }) => {
  const isDoing = it.status === "doing";
  const isReview = it.status === "review";
  const boxCls = it.done ? "is-done" : (isDoing ? "is-doing" : (isReview ? "is-review" : ""));
  const boxMark = it.done ? "✓" : (isDoing ? "•" : (isReview ? "?" : ""));
  const checkHtml = editable
    ? `<button type="button" class="cl-todo-box js-todo-toggle ${boxCls}" data-todo-id="${escapeHtml(it.id)}" aria-pressed="${it.done ? "true" : "false"}" title="${it.done ? "标记为待完成" : "勾选为已完成"}" aria-label="${it.done ? "标记为待完成" : "勾选为已完成"}：${escapeHtml(it.title)}">${boxMark}</button>`
    : `<span class="cl-todo-box ${boxCls}" aria-hidden="true">${boxMark}</span>`;
  const titleHtml = highlightHtml(escapeHtml(it.title), q);
  const shotCount = extractTodoShots(it.details).length;
  const subDone = (it.subtasks || []).filter((s) => s.done).length;
  const subTotal = (it.subtasks || []).length;
  const editActions = editable
    ? `
      <span class="cl-todo-ops">
        <button type="button" class="cl-todo-op-btn js-todo-edit" data-todo-id="${escapeHtml(it.id)}" title="编辑待办" aria-label="编辑待办：${escapeHtml(it.title)}">编辑</button>
        <button type="button" class="cl-todo-op-btn is-bad js-todo-del" data-todo-id="${escapeHtml(it.id)}" title="删除待办" aria-label="删除待办：${escapeHtml(it.title)}">×</button>
      </span>
    `
    : "";
  const metaHtml = `
    <span class="cl-tl-meta">
      ${isDoing ? '<span class="cl-todo-doing-tag">进行中</span>' : ""}
      ${isReview ? '<span class="cl-todo-review-tag">待验收</span>' : ""}
      ${it.priority ? `<span class="cl-todo-pri is-${it.priority}">${escapeHtml(it.priorityLabel)}</span>` : ""}
      ${subTotal ? `<span class="cl-tl-cnt">☑ ${subDone}/${subTotal}</span>` : ""}
      ${shotCount > 0 ? `<span class="cl-todo-img-tag" title="含 ${shotCount} 张截图">图 ${shotCount}</span>` : ""}
      ${editActions}
    </span>
  `;

  if (!it.details.length && !subTotal) {
    return `
      <div class="cl-tl-item cl-tl-static cl-todo-item ${it.done ? "is-done" : ""}">
        <div class="cl-tl-sum">
          ${checkHtml}
          <span class="cl-tl-main"><span class="cl-tl-title"><span class="cl-todo-num">#${it.num}</span> ${titleHtml}</span>${metaHtml}</span>
        </div>
      </div>
    `;
  }
  return `
    <details class="cl-tl-item cl-todo-item ${it.done ? "is-done" : ""}" ${isOpen ? "open" : ""}>
      <summary class="cl-tl-sum">
        ${checkHtml}
        <span class="cl-tl-main"><span class="cl-tl-title"><span class="cl-todo-num">#${it.num}</span> ${titleHtml}</span>${metaHtml}</span>
        <span class="cl-acc-chev">${iconSvg("chevronRight", 14)}</span>
      </summary>
      <div class="cl-tl-body">
        ${it.details.length ? `<ul class="cl-tl-ul">${it.details.map((d) => `<li>${renderTodoDetailHtml(d, q)}</li>`).join("")}</ul>` : ""}
        ${subTotal ? `<ul class="cl-tl-ul">${it.subtasks.map((s) => `<li>${s.done ? "☑" : "☐"} ${formatInlineMd(s.text, q)}</li>`).join("")}</ul>` : ""}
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

export const renderSyncBannerHtml = (meta) => {
  if (!meta?.dirtyInDb) return "";
  const note = meta.hasBaseUpdate
    ? "网页端修改已存于站内数据库（已自动合并仓库最新 TODO.md），不影响生产一键更新。"
    : "网页端修改已存于站内数据库（尚未写回仓库 TODO.md，不影响生产一键更新）。";
  return `
    <div class="cl-todo-sync-bar">
      <span class="cl-todo-sync-txt">${note}</span>
      <div class="row-gap" style="gap:6px;flex:none;">
        ${meta.writable !== false ? `<button type="button" id="cl-todo-sync-file" class="qs-btn qs-btn--primary qs-btn--sm">写回 TODO.md</button>` : ""}
        <button type="button" id="cl-todo-discard" class="qs-btn qs-btn--ghost qs-btn--sm">还原仓库版</button>
      </div>
    </div>
  `;
};

const renderQuickAddFormHtml = (groups) => {
  const presetGroups = [...new Set([...groups.map((g) => g.name), "新需求规划", "性能与架构优化", "近期发布与测试治理"])];
  const defaultGroup = presetGroups.includes("新需求规划") ? "新需求规划" : (presetGroups[0] || "新需求规划");
  return `
    <form id="cl-todo-add-form" class="cl-cu-form cl-todo-add-form">
      <input id="cl-todo-group" list="cl-todo-groups-dl" value="${escapeHtml(defaultGroup)}" placeholder="分组" maxlength="40" class="cl-todo-in-group">
      <datalist id="cl-todo-groups-dl">${presetGroups.map((g) => `<option value="${escapeHtml(g)}"></option>`).join("")}</datalist>
      <select id="cl-todo-pri" class="manage-select-sm cl-todo-in-pri" aria-label="优先级">
        <option value="p1" selected>P1 高优</option>
        <option value="p0">P0 紧急</option>
        <option value="p2">P2 常规</option>
        <option value="">无标记</option>
      </select>
      <input id="cl-todo-title" placeholder="记录新想法、待修问题或优化项…" aria-label="待办标题" required maxlength="120" class="cl-todo-in-title">
      <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">添加待办</button>
    </form>
  `;
};

export const renderTodoStageHtml = (todoDoc, state, { editable = true, meta = null, hideHead = false, hideQuickAdd = false } = {}) => {
  const doc = todoDoc || { groups: [], items: [], openCount: 0, doneCount: 0, totalCount: 0 };
  const q = String(state.q || "").trim();
  const isSearching = Boolean(q);
  const routeTag = String(state.routeFilter || "").trim().toLowerCase();
  const priFilter = String(state.priority || "").trim().toLowerCase();
  let searched = isSearching ? doc.items.filter((it) => matchesTodoQuery(it, q.toLowerCase())) : doc.items;
  if (routeTag) searched = searched.filter((it) => matchesTodoQuery(it, routeTag));
  if (priFilter) searched = searched.filter((it) => it.priority === priFilter);
  const counts = {
    open: searched.filter((it) => !it.done).length,
    done: searched.filter((it) => it.done).length,
    all: searched.length
  };
  const rawFilter = FILTER_META.some((f) => f.key === state.todoFilter) ? state.todoFilter : "open";
  const filter = (isSearching || routeTag || priFilter) && counts[rawFilter] === 0 && counts.all > 0 ? "all" : rawFilter;
  const visible = filter === "all" ? searched : searched.filter((it) => (filter === "done" ? it.done : !it.done));
  const collapsible = visible.filter((it) => it.details.length > 0 || (it.subtasks || []).length > 0);
  const isItemOpen = () => Boolean(state.expandAll || isSearching);
  const allInitiallyOpen = collapsible.length > 0 && collapsible.every(isItemOpen);

  const headHtml = hideHead ? "" : `
    <div class="cl-stage-head">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        <strong>${isSearching ? `待办中搜索「${escapeHtml(q)}」` : "项目待办清单"}</strong>
        <span class="qs-tag ${doc.openCount ? "qs-tag--warn" : "qs-tag--ok"}">待完成 ${doc.openCount} / 共 ${doc.totalCount}</span>
        <span class="qs-tag">仅超管可见</span>
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        ${editable ? `<button type="button" id="cl-todo-copy" class="qs-btn qs-btn--ghost qs-btn--sm">复制 Markdown</button><button type="button" id="cl-todo-raw" class="qs-btn qs-btn--ghost qs-btn--sm">编辑原文</button>` : ""}
        ${collapsible.length > 0 ? `<button type="button" id="cl-expand-all" class="qs-btn qs-btn--ghost qs-btn--sm">${allInitiallyOpen ? "全部收起" : "全部展开"}</button>` : ""}
      </div>
    </div>
  `;
  const syncBannerHtml = editable ? renderSyncBannerHtml(meta) : "";
  const addFormHtml = editable && !hideQuickAdd ? renderQuickAddFormHtml(doc.groups) : "";
  const filterBarHtml = doc.totalCount ? `
    <div class="cl-cat-bar" role="group" aria-label="按待办状态筛选">
      ${FILTER_META.map((f) => `<button type="button" class="cl-cat-chip js-todo-filter ${filter === f.key ? "is-active" : ""}" data-todo-filter="${f.key}"><span>${f.label}</span><span class="cl-cat-num">${counts[f.key]}</span></button>`).join("")}
      ${hideHead && collapsible.length > 0 ? `<button type="button" id="cl-expand-all" class="qs-btn qs-btn--ghost qs-btn--sm" style="margin-left:auto;">${allInitiallyOpen ? "全部收起" : "全部展开"}</button>` : `<span class="cl-todo-src muted-text">${meta?.dirtyInDb ? "已保存至站内库 · 可一键写回" : "与仓库 <code>TODO.md</code> 双向同步"}</span>`}
    </div>
  ` : "";

  if (!visible.length) {
    const emptyMsg = !doc.totalCount ? "暂无待办条目，可在上方直接新增或编辑 TODO.md 原文。" : (isSearching ? "当前待办清单中没有匹配关键词的条目，按 Esc 或点右侧 × 可清空搜索。" : "该筛选条件下暂无待办条目。");
    return `${headHtml}${syncBannerHtml}${addFormHtml}${filterBarHtml}<div class="cl-empty muted-text">${emptyMsg}</div>`;
  }
  const bodyHtml = groupTodoItems(visible).map((g) => {
    const openInGroup = g.items.filter((it) => !it.done).length;
    return `
      <section class="cl-todo-sec">
        <div class="cl-todo-sec-head"><span class="cl-day-label">${escapeHtml(g.name)}</span><span class="cl-tl-cnt">${openInGroup > 0 ? `${openInGroup} 项待办` : `${g.items.length} 项已完成`}</span></div>
        <div class="cl-todo-list">${g.items.map((it) => renderTodoItemHtml(it, { isOpen: isItemOpen(it), q, editable })).join("")}</div>
      </section>
    `;
  }).join("");
  return `${headHtml}${syncBannerHtml}${addFormHtml}${filterBarHtml}<div class="cl-scroll-body">${bodyHtml}</div>`;
};
