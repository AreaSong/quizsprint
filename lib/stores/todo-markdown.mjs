/**
 * 项目待办 Markdown 纯解析与序列化引擎（零外部依赖，向后 100% 兼容标准 TODO.md）。
 * 支持：
 * - 5 态工作流：[-] 想法池(backlog) / [ ] 近期计划(todo) / [/] 进行中(doing) / [?] 待验收(review) / [x] 已完成(done)
 * - 行内结构化元数据：#N 短编号、[P0~P2] 优先级、★ 今日焦点、[公开] 对外路线图、#标签、@里程碑、~工作量(XS/S/M/L)、due:YYYY-MM-DD
 * - 缩进子项：普通说明、可勾选子任务(- [ ] / - [x])、blocked-by: #N、relates: #N、截图 ![alt](todo-asset:...)
 */
export const MAX_TODO_MD_CHARS = 64000;
export const VALID_STATUS = new Set(["backlog", "todo", "doing", "review", "done"]);
export const VALID_PRI = new Set(["", "p0", "p1", "p2"]);
export const VALID_ESTIMATE = new Set(["", "xs", "s", "m", "l"]);
export const VALID_LABELS = new Set(["bug", "feat", "ui", "perf", "sec", "refactor", "ops", "docs"]);

export const DEFAULT_TODO_HEADER = [
  "# QuizSprint 项目待办清单（TODO）",
  "",
  "> 本文件为仓库单源头待办清单，由本地开发与 AI 协作维护，并在站点顶栏「规划」浮窗、独立工作台 `#todo` 与「版本与更新日志」中支持超管双向同步（**仅超级管理员可见**）。",
  "> 约定：`[-]` 想法池 · `[ ]` 近期计划 · `[/]` 进行中 · `[?]` 待验收 · `[x]` 已完成；可选 `#N` 编号、`[P0~P2]`、`#bug/#feat/#ui/#perf/#sec/#ops`、`@v2.0.0`、`~XS/S/M/L`、`due:YYYY-MM-DD`、`★`、`[公开]`。"
];

export const normalizeLineEndings = (raw) => String(raw || "").replace(/\r\n/g, "\n").slice(0, MAX_TODO_MD_CHARS);

export const cleanSingleLine = (raw, maxLen) =>
  String(raw || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);

export const sanitizeTitle = (raw) => cleanSingleLine(raw, 120).replace(/\*\*/g, "").trim();

export const sanitizeGroupName = (raw, fallback = "待办事项") => cleanSingleLine(raw, 40) || fallback;

export const normalizeStatus = (raw, fallbackDone = false) => {
  const s = String(raw || "").trim().toLowerCase();
  if (VALID_STATUS.has(s)) return s;
  return fallbackDone ? "done" : "todo";
};

export const normalizePriority = (raw) => {
  const p = String(raw || "").trim().toLowerCase();
  return VALID_PRI.has(p) ? p : "";
};

export const normalizeEstimate = (raw) => {
  const e = String(raw || "").trim().toLowerCase();
  return VALID_ESTIMATE.has(e) ? e : "";
};

export const normalizeLabels = (raw) => {
  const arr = Array.isArray(raw) ? raw : String(raw || "").split(/[,\s]+/);
  const out = [];
  for (const x of arr) {
    const clean = String(x || "").replace(/^#/, "").trim().toLowerCase();
    if (clean && VALID_LABELS.has(clean) && !out.includes(clean)) out.push(clean);
  }
  return out.slice(0, 6);
};

export const normalizeMilestone = (raw) => {
  const m = cleanSingleLine(String(raw || "").replace(/^@/, ""), 32).replace(/\s+/g, "-");
  return m;
};

export const normalizeDueDate = (raw) => {
  const d = String(raw || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : "";
};

export const normalizeNumList = (raw) => {
  const arr = Array.isArray(raw) ? raw : String(raw || "").split(/[,\s]+/);
  const out = [];
  for (const x of arr) {
    const n = Number(String(x || "").replace(/^#/, "").trim());
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out.slice(0, 12);
};

export const boxToStatus = (ch) => {
  const c = String(ch || "").toLowerCase();
  if (c === "x") return "done";
  if (c === "/" || c === "~") return "doing";
  if (c === "?") return "review";
  if (c === "-") return "backlog";
  return "todo";
};

export const statusToBox = (status, done = false) => {
  const s = normalizeStatus(status, done);
  if (s === "done") return "[x]";
  if (s === "doing") return "[/]";
  if (s === "review") return "[?]";
  if (s === "backlog") return "[-]";
  return "[ ]";
};

const consumeMetaTokens = (raw, meta) => {
  let text = String(raw || "").trim();
  for (let guard = 0; guard < 16; guard += 1) {
    let matched = false;
    const numM = text.match(/^#(\d+)(?=\s|[：:]|$)/);
    if (numM && !meta.num) { meta.num = Number(numM[1]); meta.explicitNum = true; text = text.slice(numM[0].length).trim(); matched = true; continue; }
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
    if (msM && !meta.milestone) { meta.milestone = normalizeMilestone(msM[1]); text = text.slice(msM[0].length).trim(); matched = true; continue; }
    const estM = text.match(/^~(XS|S|M|L)(?=\s|[：:]|$)/i);
    if (estM && !meta.estimate) { meta.estimate = estM[1].toLowerCase(); text = text.slice(estM[0].length).trim(); matched = true; continue; }
    const dueM = text.match(/^due:(\d{4}-\d{2}-\d{2})(?=\s|[：:]|$)/i);
    if (dueM && !meta.dueDate) { meta.dueDate = dueM[1]; text = text.slice(dueM[0].length).trim(); matched = true; continue; }
    if (!matched) break;
  }
  return text;
};

const parseInlineTokens = (rawBody) => {
  const meta = {
    num: 0,
    explicitNum: false,
    priority: "",
    starred: false,
    isPublic: false,
    milestone: "",
    estimate: "",
    dueDate: "",
    labels: []
  };
  const text = consumeMetaTokens(rawBody, meta);
  const boldMatch = text.match(/^\*\*(.+?)\*\*(.*)$/);
  let title = cleanSingleLine(boldMatch ? boldMatch[1] : text, 160);
  let summary = "";
  if (boldMatch) {
    const tail = consumeMetaTokens(boldMatch[2] || "", meta);
    const colonM = tail.match(/^[：:]\s*(.*)$/);
    summary = cleanSingleLine(colonM ? colonM[1] : tail, 400);
  }
  return {
    ...meta,
    title,
    summary,
    subDetails: [],
    subtasks: [],
    blockedBy: [],
    relates: []
  };
};

/** 解析 TODO.md 为完整结构化文档（并自动补全缺失的稳定短编号 #N） */
export const parseTodoMarkdown = (rawText) => {
  const lines = normalizeLineEndings(rawText).split("\n");
  const headerLines = [];
  const groups = [];
  let curGroup = null;
  let lastItem = null;
  let startedBody = false;

  const ensureGroup = (name) => {
    const clean = sanitizeGroupName(name, "待办事项");
    const found = groups.find((g) => g.name === clean);
    if (found) return found;
    const created = { name: clean, items: [] };
    groups.push(created);
    return created;
  };

  for (const line of lines) {
    if (line.startsWith("## ")) {
      startedBody = true;
      curGroup = ensureGroup(line.slice(3));
      lastItem = null;
      continue;
    }
    if (/^ {2,}- /.test(line) && lastItem) {
      const sub = line.replace(/^ +- /, "").trim();
      if (!sub) continue;
      const subTaskM = sub.match(/^\[([ xX])\]\s+(.*)$/);
      if (subTaskM) {
        const subText = cleanSingleLine(subTaskM[2], 240);
        if (subText) lastItem.subtasks.push({ done: subTaskM[1].toLowerCase() === "x", text: subText });
        continue;
      }
      const blkM = sub.match(/^blocked-by\s*[:：]\s*(.+)$/i);
      if (blkM) {
        lastItem.blockedBy = normalizeNumList([...lastItem.blockedBy, ...blkM[1].split(/[,\s]+/)]);
        continue;
      }
      const relM = sub.match(/^relates\s*[:：]\s*(.+)$/i);
      if (relM) {
        lastItem.relates = normalizeNumList([...lastItem.relates, ...relM[1].split(/[,\s]+/)]);
        continue;
      }
      lastItem.subDetails.push(sub);
      continue;
    }
    const taskMatch = line.match(/^- \[([ xX\/~\?-])\]\s+(.*)$/);
    if (taskMatch || line.startsWith("- ")) {
      startedBody = true;
      const status = taskMatch ? boxToStatus(taskMatch[1]) : "todo";
      const parsed = parseInlineTokens(taskMatch ? taskMatch[2] : line.slice(2));
      if (!parsed.title) continue;
      if (!curGroup) curGroup = ensureGroup("待办事项");
      lastItem = { status, done: status === "done", ...parsed };
      curGroup.items.push(lastItem);
      continue;
    }
    if (!startedBody) headerLines.push(line);
  }

  while (headerLines.length && !headerLines[headerLines.length - 1].trim()) headerLines.pop();
  const nonEmptyGroups = groups.filter((g) => g.items.length > 0);
  // 确保所有条目都有唯一正整数短编号（已有编号保留，无编号按最大号递增补齐）
  let maxNum = 0;
  const usedNums = new Set();
  for (const g of nonEmptyGroups) {
    for (const it of g.items) {
      if (it.num > 0 && !usedNums.has(it.num)) {
        usedNums.add(it.num);
        if (it.num > maxNum) maxNum = it.num;
      } else {
        it.num = 0;
      }
    }
  }
  for (const g of nonEmptyGroups) {
    for (const it of g.items) {
      if (!it.num) { maxNum += 1; it.num = maxNum; usedNums.add(maxNum); }
    }
  }
  return {
    headerLines: headerLines.length ? headerLines : [...DEFAULT_TODO_HEADER],
    groups: nonEmptyGroups,
    maxNum
  };
};

/** 将结构化待办文档序列化回规范、易读的 TODO.md */
export const serializeTodoMarkdown = (doc, { includeNums = false } = {}) => {
  const header = Array.isArray(doc?.headerLines) && doc.headerLines.length ? doc.headerLines : DEFAULT_TODO_HEADER;
  const out = [...header];
  const groups = Array.isArray(doc?.groups) ? doc.groups.filter((g) => g.items?.length) : [];
  for (const group of groups) {
    out.push("", `## ${sanitizeGroupName(group.name, "待办事项")}`, "");
    for (const item of group.items) {
      const box = statusToBox(item.status, item.done);
      const tokens = [];
      if ((includeNums || item.explicitNum) && item.num > 0) tokens.push(`#${item.num}`);
      if (item.starred) tokens.push("★");
      if (item.priority) tokens.push(`[${String(item.priority).toUpperCase()}]`);
      if (item.isPublic) tokens.push("[公开]");
      for (const l of normalizeLabels(item.labels)) tokens.push(`#${l}`);
      if (item.milestone) tokens.push(`@${normalizeMilestone(item.milestone)}`);
      if (item.estimate) tokens.push(`~${String(item.estimate).toUpperCase()}`);
      if (item.dueDate) tokens.push(`due:${normalizeDueDate(item.dueDate)}`);
      const title = sanitizeTitle(item.title);
      if (!title) continue;
      const prefix = tokens.length ? `${tokens.join(" ")} ` : "";
      const summary = cleanSingleLine(item.summary || "", 400);
      out.push(summary ? `- ${box} ${prefix}**${title}**：${summary}` : `- ${box} ${prefix}**${title}**`);
      for (const sub of item.subDetails || []) {
        const cleanSub = cleanSingleLine(sub, 400);
        if (cleanSub) out.push(`  - ${cleanSub}`);
      }
      for (const st of item.subtasks || []) {
        const t = cleanSingleLine(st?.text, 240);
        if (t) out.push(`  - [${st.done ? "x" : " "}] ${t}`);
      }
      const blk = normalizeNumList(item.blockedBy);
      if (blk.length) out.push(`  - blocked-by: ${blk.map((n) => `#${n}`).join(", ")}`);
      const rel = normalizeNumList(item.relates);
      if (rel.length) out.push(`  - relates: ${rel.map((n) => `#${n}`).join(", ")}`);
    }
  }
  return `${out.join("\n").trimEnd()}\n`;
};
