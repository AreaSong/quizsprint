import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDb } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { readTodoPreview } from "../core/version.mjs";
import {
  cleanSingleLine,
  normalizeDueDate,
  normalizeEstimate,
  normalizeLabels,
  normalizeLineEndings,
  normalizeMilestone,
  normalizeNumList,
  normalizePriority,
  normalizeStatus,
  parseTodoMarkdown,
  sanitizeGroupName,
  sanitizeTitle,
  serializeTodoMarkdown,
  VALID_STATUS
} from "./todo-markdown.mjs";
import {
  appendTodoEvent,
  ensureItemTimestamps,
  getTodoPrefs,
  itemKeyOf,
  popTodoTrash,
  pushTodoTrash,
  renameTodoMetaKeys
} from "./todo-meta-store.mjs";

export { parseTodoMarkdown, serializeTodoMarkdown };

const KV_KEY = "project_todo_override";
const PRI_RANK = { p0: 0, p1: 1, p2: 2, "": 3 };
const STATUS_RANK = { doing: 0, review: 1, todo: 2, backlog: 3, done: 4 };

const hashText = (text) => crypto.createHash("sha256").update(String(text || "")).digest("hex");

const collectDocKeys = (markdown) => {
  const doc = parseTodoMarkdown(markdown);
  const keys = new Set();
  for (const g of doc.groups) {
    for (const it of g.items) keys.add(itemKeyOf(it.title));
  }
  return [...keys];
};

const cloneItem = (it) => ({
  ...it,
  labels: [...(it.labels || [])],
  subDetails: [...(it.subDetails || [])],
  subtasks: (it.subtasks || []).map((s) => ({ ...s })),
  blockedBy: [...(it.blockedBy || [])],
  relates: [...(it.relates || [])]
});

/** 三路合并：仅把仓库 TODO.md 相对分叉基线新增的条目并入网页改动，避免已删条目复生或改名条目重复 */
const mergeBaseAndOverride = (fileMd, overrideMd, baseKeys = null) => {
  const baseDoc = parseTodoMarkdown(fileMd);
  const overDoc = parseTodoMarkdown(overrideMd);
  const seen = new Set();
  for (const g of overDoc.groups) {
    for (const it of g.items) seen.add(itemKeyOf(it.title));
  }
  const knownAtFork = Array.isArray(baseKeys) ? new Set(baseKeys) : null;
  const merged = {
    headerLines: baseDoc.headerLines,
    groups: overDoc.groups.map((g) => ({ name: g.name, items: g.items.map(cloneItem) }))
  };
  const findOrAddGroup = (name) => {
    let target = merged.groups.find((g) => g.name === name);
    if (!target) { target = { name, items: [] }; merged.groups.push(target); }
    return target;
  };
  for (const bg of baseDoc.groups) {
    for (const bit of bg.items) {
      const k = itemKeyOf(bit.title);
      if (seen.has(k) || knownAtFork?.has(k)) continue;
      seen.add(k);
      findOrAddGroup(bg.name).items.push(cloneItem(bit));
    }
  }
  return serializeTodoMarkdown(merged);
};

const readOverrideRow = (dataDir) => {
  const row = getDb(dataDir).prepare("SELECT value_json FROM kv_store WHERE key = ?").get(KV_KEY);
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value_json || "null");
    if (!parsed || typeof parsed.markdown !== "string") return null;
    return parsed;
  } catch { return null; }
};

const writeOverrideRow = (dataDir, { markdown, baseHash, baseKeys }) => {
  const now = shanghaiNowIso();
  const payload = {
    markdown: normalizeLineEndings(markdown),
    baseHash: String(baseHash || ""),
    baseKeys: Array.isArray(baseKeys) ? baseKeys : [],
    updatedAt: now
  };
  getDb(dataDir).prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(KV_KEY, JSON.stringify(payload));
  return payload;
};

const clearOverrideRow = (dataDir) => {
  getDb(dataDir).prepare("DELETE FROM kv_store WHERE key = ?").run(KV_KEY);
};

export const isTodoFileWritable = (repoDir) => {
  const dir = path.resolve(repoDir || process.cwd());
  const file = path.join(dir, "TODO.md");
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    if (fs.existsSync(file)) fs.accessSync(file, fs.constants.W_OK);
    return true;
  } catch { return false; }
};

/** 读取合并后的项目待办正文及同步元信息（仅超管调用） */
export const getProjectTodoState = (dataDir, repoDir) => {
  const fileMd = normalizeLineEndings(readTodoPreview(repoDir));
  const fileHash = hashText(fileMd);
  const override = readOverrideRow(dataDir);
  const writable = isTodoFileWritable(repoDir);

  if (!override) {
    return { markdown: fileMd, meta: { dirtyInDb: false, hasBaseUpdate: false, writable, updatedAt: "" } };
  }
  const hasBaseUpdate = Boolean(override.baseHash && override.baseHash !== fileHash);
  const effectiveMd = hasBaseUpdate ? mergeBaseAndOverride(fileMd, override.markdown, override.baseKeys) : override.markdown;
  const dirtyInDb = effectiveMd.trim() !== fileMd.trim();
  return {
    markdown: effectiveMd,
    meta: { dirtyInDb, hasBaseUpdate: dirtyInDb && hasBaseUpdate, writable, updatedAt: override.updatedAt || "" }
  };
};

export const flattenDocItems = (doc) => {
  const list = [];
  for (const group of doc.groups) {
    for (let idx = 0; idx < group.items.length; idx += 1) {
      list.push({ group, idx, item: group.items[idx], seqId: `todo_${list.length + 1}` });
    }
  }
  return list;
};

const parseDetailPayload = (rawDetails, fallbackSubtasks = null, fallbackBlocked = null, fallbackRelates = null) => {
  const lines = String(rawDetails || "").replace(/\r\n/g, "\n").split("\n").map((s) => s.trim()).filter(Boolean);
  const plain = [];
  const subtasks = Array.isArray(fallbackSubtasks) ? fallbackSubtasks.map((s) => ({ done: Boolean(s.done), text: cleanSingleLine(s.text, 240) })).filter((s) => s.text) : [];
  let blockedBy = fallbackBlocked !== null ? normalizeNumList(fallbackBlocked) : [];
  let relates = fallbackRelates !== null ? normalizeNumList(fallbackRelates) : [];

  for (const ln of lines) {
    const stM = ln.match(/^(?:-\s*)?\[([ xX])\]\s+(.*)$/);
    if (stM && fallbackSubtasks === null) {
      const t = cleanSingleLine(stM[2], 240);
      if (t) subtasks.push({ done: stM[1].toLowerCase() === "x", text: t });
      continue;
    }
    const blkM = ln.match(/^(?:-\s*)?blocked-by\s*[:：]\s*(.+)$/i);
    if (blkM && fallbackBlocked === null) { blockedBy = normalizeNumList([...blockedBy, ...blkM[1].split(/[,\s]+/)]); continue; }
    const relM = ln.match(/^(?:-\s*)?relates\s*[:：]\s*(.+)$/i);
    if (relM && fallbackRelates === null) { relates = normalizeNumList([...relates, ...relM[1].split(/[,\s]+/)]); continue; }
    plain.push(ln);
  }
  return { summary: plain[0] || "", subDetails: plain.slice(1, 30), subtasks, blockedBy, relates };
};

const ensureGroupInDoc = (doc, name) => {
  const clean = sanitizeGroupName(name, "新需求规划");
  let grp = doc.groups.find((g) => g.name === clean);
  if (!grp) { grp = { name: clean, items: [] }; doc.groups.push(grp); }
  return grp;
};

const applyBatchMutation = (doc, dataDir, payload) => {
  const ids = Array.isArray(payload?.ids) ? payload.ids.map(String) : [];
  if (!ids.length) return { error: "请先选择要批量操作的待办" };
  const flat = flattenDocItems(doc);
  const targets = flat.filter((e) => ids.includes(e.seqId));
  if (!targets.length) return { error: "未找到选中的待办条目" };
  const op = String(payload?.op || "").trim();

  if (op === "delete") {
    for (const t of targets) pushTodoTrash(dataDir, { groupName: t.group.name, item: cloneItem(t.item) });
    const delSet = new Set(targets.map((t) => t.item));
    for (const g of doc.groups) g.items = g.items.filter((it) => !delSet.has(it));
    doc.groups = doc.groups.filter((g) => g.items.length > 0);
    return { ok: true, desc: `批量删除 ${targets.length} 条待办` };
  }
  for (const t of targets) {
    if (payload.status !== undefined && VALID_STATUS.has(String(payload.status).toLowerCase())) {
      const nextSt = normalizeStatus(payload.status);
      t.item.status = nextSt;
      t.item.done = nextSt === "done";
      ensureItemTimestamps(dataDir, itemKeyOf(t.item.title), { status: nextSt });
    }
    if (payload.priority !== undefined) t.item.priority = normalizePriority(payload.priority);
    if (payload.milestone !== undefined) t.item.milestone = normalizeMilestone(payload.milestone);
    if (payload.addLabel) t.item.labels = normalizeLabels([...(t.item.labels || []), payload.addLabel]);
    if (payload.targetGroup) {
      const dest = ensureGroupInDoc(doc, payload.targetGroup);
      if (dest !== t.group) {
        const idx = t.group.items.indexOf(t.item);
        if (idx >= 0) t.group.items.splice(idx, 1);
        dest.items.push(t.item);
      }
    }
  }
  doc.groups = doc.groups.filter((g) => g.items.length > 0);
  return { ok: true, desc: `批量更新 ${targets.length} 条待办` };
};

const applyStructuredMutation = (doc, dataDir, payload) => {
  const action = String(payload?.action || "").trim();
  const flat = flattenDocItems(doc);
  const actor = String(payload?.actor || "超管");

  if (action === "batch") return applyBatchMutation(doc, dataDir, payload);

  if (action === "sort_group") {
    const targetGroups = payload?.group ? doc.groups.filter((g) => g.name === payload.group) : doc.groups;
    for (const g of targetGroups) {
      g.items.sort((a, b) => (STATUS_RANK[a.status] ?? 2) - (STATUS_RANK[b.status] ?? 2) || (PRI_RANK[a.priority] ?? 3) - (PRI_RANK[b.priority] ?? 3));
    }
    return { ok: true, desc: payload?.group ? `按优先级整理分组：${payload.group}` : "按状态与优先级整理全部分组" };
  }

  if (action === "restore_trash") {
    const entry = popTodoTrash(dataDir, payload?.trashId);
    if (!entry) return { error: "回收站中未找到该条目" };
    const grp = ensureGroupInDoc(doc, entry.groupName);
    grp.items.unshift(cloneItem(entry.item));
    return { ok: true, desc: `从回收站恢复：${entry.item.title}` };
  }

  if (action === "add") {
    const title = sanitizeTitle(payload?.title);
    if (!title) return { error: "待办标题不能为空" };
    const status = payload?.status !== undefined ? normalizeStatus(payload.status, payload?.done) : (payload?.done ? "done" : "todo");
    const parsedDet = parseDetailPayload(
      payload?.details,
      Array.isArray(payload?.subtasks) ? payload.subtasks : null,
      payload?.blockedBy !== undefined ? payload.blockedBy : null,
      payload?.relates !== undefined ? payload.relates : null
    );
    const grp = ensureGroupInDoc(doc, payload?.group || "新需求规划");
    const docUsesExplicitNums = flat.some((e) => e.item.explicitNum);
    const newItem = {
      num: (doc.maxNum || 0) + 1,
      explicitNum: docUsesExplicitNums,
      status,
      done: status === "done",
      priority: normalizePriority(payload?.priority),
      starred: Boolean(payload?.starred),
      isPublic: Boolean(payload?.isPublic),
      labels: normalizeLabels(payload?.labels),
      milestone: normalizeMilestone(payload?.milestone),
      estimate: normalizeEstimate(payload?.estimate),
      dueDate: normalizeDueDate(payload?.dueDate),
      title,
      ...parsedDet
    };
    doc.maxNum = newItem.num;
    grp.items.push(newItem);
    appendTodoEvent(dataDir, itemKeyOf(title), { type: "status", text: `创建任务（${grp.name}）`, actor, status });
    return { ok: true, desc: `新增待办：${title}` };
  }

  const target = flat.find((entry) => entry.seqId === String(payload?.id || "") || (Number(payload?.num) > 0 && entry.item.num === Number(payload.num)));
  if (!target) return { error: "未找到对应的待办条目，请刷新后重试" };

  if (action === "toggle") {
    const nextStatus = payload?.status !== undefined
      ? normalizeStatus(payload.status)
      : (payload?.done !== undefined ? (payload.done ? "done" : "todo") : (target.item.done ? "todo" : "done"));
    target.item.status = nextStatus;
    target.item.done = nextStatus === "done";
    appendTodoEvent(dataDir, itemKeyOf(target.item.title), { type: "status", text: `状态变更为 ${nextStatus}`, actor, status: nextStatus });
    return { ok: true, desc: `变更待办状态：${target.item.title}` };
  }

  if (action === "toggle_star") {
    target.item.starred = payload?.starred !== undefined ? Boolean(payload.starred) : !target.item.starred;
    return { ok: true, desc: `${target.item.starred ? "置顶焦点" : "取消焦点"}：${target.item.title}` };
  }

  if (action === "toggle_subtask") {
    const sIdx = Number(payload?.subtaskIndex);
    if (!Number.isInteger(sIdx) || !target.item.subtasks?.[sIdx]) return { error: "子任务不存在" };
    target.item.subtasks[sIdx].done = !target.item.subtasks[sIdx].done;
    const allSubDone = target.item.subtasks.length > 0 && target.item.subtasks.every((s) => s.done);
    if (allSubDone && !target.item.done && target.item.status !== "review" && getTodoPrefs(dataDir).autoReviewOnSubtasksDone) {
      target.item.status = "review";
      appendTodoEvent(dataDir, itemKeyOf(target.item.title), { type: "auto", text: "全部子任务已完成，自动流转至「待验收」", actor: "系统规则", status: "review" });
    }
    return { ok: true, desc: `更新子任务：${target.item.title}` };
  }

  if (action === "delete") {
    const trash = pushTodoTrash(dataDir, { groupName: target.group.name, item: cloneItem(target.item) });
    target.group.items.splice(target.idx, 1);
    doc.groups = doc.groups.filter((g) => g.items.length > 0);
    return { ok: true, desc: `删除待办：${target.item.title}`, trashId: trash.trashId };
  }

  if (action === "move") {
    const nextGroupName = payload?.targetGroup ? sanitizeGroupName(payload.targetGroup, target.group.name) : target.group.name;
    if (payload?.targetStatus !== undefined && VALID_STATUS.has(String(payload.targetStatus).toLowerCase())) {
      const nextStatus = normalizeStatus(payload.targetStatus);
      if (target.item.status !== nextStatus) {
        target.item.status = nextStatus;
        target.item.done = nextStatus === "done";
        appendTodoEvent(dataDir, itemKeyOf(target.item.title), { type: "status", text: `拖拽流转至 ${nextStatus}`, actor, status: nextStatus });
      }
    }
    const beforeId = String(payload?.beforeId || "").trim();
    if (beforeId && beforeId === target.seqId) return { ok: true, desc: `调整待办：${target.item.title}` };
    const beforeEntry = beforeId ? flat.find((entry) => entry.seqId === beforeId) : null;
    const moved = target.item;
    target.group.items.splice(target.idx, 1);
    const dest = ensureGroupInDoc(doc, nextGroupName);
    const insertIdx = beforeEntry && beforeEntry.group.name === dest.name ? dest.items.indexOf(beforeEntry.item) : -1;
    if (insertIdx >= 0) dest.items.splice(insertIdx, 0, moved);
    else dest.items.push(moved);
    doc.groups = doc.groups.filter((g) => g.items.length > 0);
    return { ok: true, desc: `移动待办：${moved.title}` };
  }

  if (action === "update") {
    const oldKey = itemKeyOf(target.item.title);
    const title = sanitizeTitle(payload?.title ?? target.item.title);
    if (!title) return { error: "待办标题不能为空" };
    const nextGroupName = sanitizeGroupName(payload?.group, target.group.name);
    let nextStatus = payload?.status !== undefined
      ? normalizeStatus(payload.status)
      : (payload?.done !== undefined ? (payload.done ? "done" : (target.item.status === "done" ? "todo" : target.item.status)) : target.item.status);
    const parsedDet = payload?.details !== undefined
      ? parseDetailPayload(
          payload.details,
          Array.isArray(payload?.subtasks) ? payload.subtasks : null,
          payload?.blockedBy !== undefined ? payload.blockedBy : null,
          payload?.relates !== undefined ? payload.relates : null
        )
      : {
          summary: target.item.summary,
          subDetails: target.item.subDetails,
          subtasks: Array.isArray(payload?.subtasks) ? payload.subtasks : target.item.subtasks,
          blockedBy: payload?.blockedBy !== undefined ? normalizeNumList(payload.blockedBy) : target.item.blockedBy,
          relates: payload?.relates !== undefined ? normalizeNumList(payload.relates) : target.item.relates
        };
    // 自动化规则：未手动改状态且子任务从“未全勾”变为“全勾选”时，自动流转至待验收
    const prevSubs = target.item.subtasks || [];
    const nextSubs = parsedDet.subtasks || [];
    const wasAllDone = prevSubs.length > 0 && prevSubs.every((s) => s.done);
    const isNowAllDone = nextSubs.length > 0 && nextSubs.every((s) => s.done);
    if (nextStatus === target.item.status && !wasAllDone && isNowAllDone && nextStatus !== "done" && nextStatus !== "review" && getTodoPrefs(dataDir).autoReviewOnSubtasksDone) {
      nextStatus = "review";
    }
    const updatedItem = {
      num: target.item.num,
      explicitNum: Boolean(target.item.explicitNum),
      status: nextStatus,
      done: nextStatus === "done",
      priority: payload?.priority !== undefined ? normalizePriority(payload.priority) : target.item.priority,
      starred: payload?.starred !== undefined ? Boolean(payload.starred) : Boolean(target.item.starred),
      isPublic: payload?.isPublic !== undefined ? Boolean(payload.isPublic) : Boolean(target.item.isPublic),
      labels: payload?.labels !== undefined ? normalizeLabels(payload.labels) : (target.item.labels || []),
      milestone: payload?.milestone !== undefined ? normalizeMilestone(payload.milestone) : (target.item.milestone || ""),
      estimate: payload?.estimate !== undefined ? normalizeEstimate(payload.estimate) : (target.item.estimate || ""),
      dueDate: payload?.dueDate !== undefined ? normalizeDueDate(payload.dueDate) : (target.item.dueDate || ""),
      title,
      ...parsedDet
    };
    const newKey = itemKeyOf(title);
    if (oldKey !== newKey) renameTodoMetaKeys(dataDir, oldKey, newKey);
    if (target.item.status !== nextStatus) {
      appendTodoEvent(dataDir, newKey, { type: "status", text: `状态变更为 ${nextStatus}`, actor, status: nextStatus });
    } else {
      ensureItemTimestamps(dataDir, newKey, { status: nextStatus });
    }
    if (nextGroupName === target.group.name) {
      target.group.items[target.idx] = updatedItem;
    } else {
      target.group.items.splice(target.idx, 1);
      doc.groups = doc.groups.filter((g) => g.items.length > 0);
      ensureGroupInDoc(doc, nextGroupName).items.push(updatedItem);
    }
    return { ok: true, desc: `编辑待办：${title}` };
  }
  return { error: "不支持的待办操作类型" };
};

/** 执行待办变更并持久化到数据库（不污染生产 Git 工作区） */
export const mutateProjectTodo = (dataDir, repoDir, payload = {}) => {
  const action = String(payload?.action || "").trim();
  const expectedAt = String(payload?.expectedUpdatedAt || "").trim();
  if (expectedAt && action !== "discard") {
    const curUpdatedAt = String(readOverrideRow(dataDir)?.updatedAt || "");
    if (curUpdatedAt && curUpdatedAt !== expectedAt) {
      return { error: "远端规划已被其他终端修改，请刷新后再保存", statusCode: 409, conflict: true };
    }
  }
  if (action === "discard") {
    clearOverrideRow(dataDir);
    return { ok: true, desc: "还原为仓库 TODO.md 版本", ...getProjectTodoState(dataDir, repoDir) };
  }

  const fileMd = normalizeLineEndings(readTodoPreview(repoDir));
  const fileHash = hashText(fileMd);
  const baseKeys = collectDocKeys(fileMd);

  if (action === "save_raw") {
    const raw = normalizeLineEndings(payload?.markdown || "");
    if (!raw.trim()) return { error: "待办 Markdown 内容不能为空" };
    if (raw.trim() === fileMd.trim()) clearOverrideRow(dataDir);
    else writeOverrideRow(dataDir, { markdown: `${raw.trimEnd()}\n`, baseHash: fileHash, baseKeys });
    return { ok: true, desc: "保存待办 Markdown 原文", ...getProjectTodoState(dataDir, repoDir) };
  }

  const cur = getProjectTodoState(dataDir, repoDir);
  const doc = parseTodoMarkdown(cur.markdown);
  const res = applyStructuredMutation(doc, dataDir, payload);
  if (res.error) return res;

  const nextMd = serializeTodoMarkdown(doc);
  if (nextMd.trim() === fileMd.trim()) clearOverrideRow(dataDir);
  else writeOverrideRow(dataDir, { markdown: nextMd, baseHash: fileHash, baseKeys });

  return { ok: true, desc: res.desc, ...(res.trashId ? { trashId: res.trashId } : {}), ...getProjectTodoState(dataDir, repoDir) };
};

/** 将当前合并后的最新待办原子写回仓库根目录 TODO.md，并清理已合入的数据库覆写 */
export const syncProjectTodoToFile = (dataDir, repoDir) => {
  const dir = path.resolve(repoDir || process.cwd());
  const targetFile = path.join(dir, "TODO.md");
  const cur = getProjectTodoState(dataDir, repoDir);
  let content = `${normalizeLineEndings(cur.markdown).trimEnd()}\n`;
  if (getTodoPrefs(dataDir).autoNormalizeOnSync) {
    const doc = parseTodoMarkdown(content);
    for (const g of doc.groups) {
      g.items.sort((a, b) => (STATUS_RANK[a.status] ?? 2) - (STATUS_RANK[b.status] ?? 2) || (PRI_RANK[a.priority] ?? 3) - (PRI_RANK[b.priority] ?? 3));
    }
    content = serializeTodoMarkdown(doc);
  }
  const tmpFile = path.join(dir, `.TODO.md.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}`);
  try {
    fs.writeFileSync(tmpFile, content, "utf8");
    fs.renameSync(tmpFile, targetFile);
  } catch (err) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch { /* ignore */ }
    return { error: `写回 TODO.md 失败（目录可能为只读）：${err instanceof Error ? err.message : "权限不足"}` };
  }
  clearOverrideRow(dataDir);
  return { ok: true, syncedToFile: true, ...getProjectTodoState(dataDir, repoDir) };
};
