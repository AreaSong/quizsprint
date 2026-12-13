import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { formatShanghaiDateTime, shanghaiRecentDates, shanghaiToday } from "../core/shanghai-time.mjs";
import { getFeedbackById } from "../stores/feedback-store.mjs";
import {
  getTodoPrefs,
  itemKeyOf,
  readAllTodoActivity,
  readGithubLinks,
  readRoadmapVotesMap,
  saveGithubLink
} from "../stores/todo-meta-store.mjs";
import { normalizeEstimate, normalizeLabels, normalizePriority } from "../stores/todo-markdown.mjs";
import { flattenDocItems, getProjectTodoState, mutateProjectTodo, parseTodoMarkdown } from "../stores/todo-store.mjs";
import { AiError, callChat, extractJsonBlock } from "./ai.mjs";
import { getSystemStatus } from "./system-updater.mjs";

const execFileAsync = promisify(execFile);

const daysBetween = (ymdA, ymdB) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymdA) || !/^\d{4}-\d{2}-\d{2}$/.test(ymdB)) return 0;
  return Math.round((Date.parse(`${ymdB}T12:00:00Z`) - Date.parse(`${ymdA}T12:00:00Z`)) / 86400000);
};

/** 汇总研发效能洞察：状态/优先级/标签/模块/里程碑分布、近 14 天吞吐趋势、逾期与停滞预警 */
export const buildTodoInsights = (dataDir, repoDir) => {
  const { markdown } = getProjectTodoState(dataDir, repoDir);
  const doc = parseTodoMarkdown(markdown);
  const flat = flattenDocItems(doc);
  const activity = readAllTodoActivity(dataDir);
  const prefs = getTodoPrefs(dataDir);
  const today = shanghaiToday();

  const byStatus = { backlog: 0, todo: 0, doing: 0, review: 0, done: 0 };
  const byPriority = { p0: 0, p1: 0, p2: 0, none: 0 };
  const byLabel = {};
  const byGroup = [];
  const milestoneMap = new Map();
  const overdue = [];
  const stale = [];

  for (const g of doc.groups) {
    const open = g.items.filter((i) => !i.done).length;
    byGroup.push({ name: g.name, total: g.items.length, open, done: g.items.length - open });
  }

  for (const { seqId, group, item } of flat) {
    byStatus[item.status] = (byStatus[item.status] || 0) + 1;
    byPriority[item.priority || "none"] = (byPriority[item.priority || "none"] || 0) + 1;
    for (const l of item.labels || []) byLabel[l] = (byLabel[l] || 0) + 1;

    const ms = item.milestone || "未规划版本";
    if (!milestoneMap.has(ms)) milestoneMap.set(ms, { name: ms, total: 0, done: 0, doing: 0, open: 0 });
    const msRow = milestoneMap.get(ms);
    msRow.total += 1;
    if (item.done) msRow.done += 1;
    else {
      msRow.open += 1;
      if (item.status === "doing") msRow.doing += 1;
    }

    if (!item.done && item.dueDate && item.dueDate < today) {
      overdue.push({ id: seqId, num: item.num, title: item.title, dueDate: item.dueDate, group: group.name });
    }
    const rec = activity[itemKeyOf(item.title)];
    const lastDay = String(rec?.updatedAt || "").slice(0, 10);
    if (item.status === "doing" && lastDay && daysBetween(lastDay, today) >= prefs.staleDaysThreshold) {
      stale.push({ id: seqId, num: item.num, title: item.title, days: daysBetween(lastDay, today), group: group.name });
    }
  }

  const days = shanghaiRecentDates(14);
  const createdByDay = Object.fromEntries(days.map((d) => [d, 0]));
  const doneByDay = Object.fromEntries(days.map((d) => [d, 0]));
  for (const rec of Object.values(activity)) {
    const cDay = String(rec?.createdAt || "").slice(0, 10);
    const dDay = String(rec?.completedAt || "").slice(0, 10);
    if (cDay in createdByDay) createdByDay[cDay] += 1;
    if (dDay in doneByDay) doneByDay[dDay] += 1;
  }

  return {
    total: flat.length,
    open: flat.length - byStatus.done,
    done: byStatus.done,
    byStatus,
    byPriority,
    byLabel,
    byGroup,
    milestones: [...milestoneMap.values()],
    overdue,
    stale,
    trend: days.map((day) => ({ day, created: createdByDay[day], done: doneByDay[day] }))
  };
};

/** 从选中的已完成/指定待办一键生成符合 QuizSprint 规范的 CHANGELOG.md 草稿 */
export const buildChangelogDraft = (dataDir, repoDir, { ids = [], adminOnly = true, heading = "" } = {}) => {
  const { markdown } = getProjectTodoState(dataDir, repoDir);
  const doc = parseTodoMarkdown(markdown);
  const flat = flattenDocItems(doc);
  const idSet = new Set((Array.isArray(ids) ? ids : []).map(String));
  const picked = idSet.size
    ? flat.filter((e) => idSet.has(e.seqId))
    : flat.filter((e) => e.item.done).slice(0, 8);
  if (!picked.length) return { error: "请先勾选至少一条待办（或先完成部分待办）" };

  const stamp = formatShanghaiDateTime(new Date());
  const tag = adminOnly ? "[仅管理] " : "";
  const title = String(heading || "").trim() || (picked.length === 1 ? picked[0].item.title : `完成 ${picked.length} 项阶段规划与优化`);
  const sanitizeNote = (s) => String(s || "").replace(/\bSQLite\b/gi, "站内数据库").replace(/!\[[^\]]*\]\(todo-asset:[^)]+\)/g, "").trim();
  const lines = [`- **[${stamp}] ${tag}${sanitizeNote(title)}**：`];
  for (const { item } of picked) {
    const detail = sanitizeNote(item.summary || item.subDetails?.[0] || "已完成研发落地与回归验证。");
    lines.push(`  - ${tag}**${sanitizeNote(item.title)}**：${detail}`);
  }
  return { ok: true, draft: lines.join("\n"), count: picked.length };
};

/** 从学员反馈收件箱一键转为规划 Bug 待办 */
export const createTodoFromFeedback = (dataDir, repoDir, { feedbackId, group = "近期发布与测试治理", priority = "p1" } = {}) => {
  const fb = getFeedbackById(dataDir, feedbackId);
  if (!fb) return { error: "未找到对应的用户反馈记录" };
  const details = [];
  if (fb.content) details.push(`用户反馈：${String(fb.content).replace(/\s+/g, " ").trim().slice(0, 260)}`);
  if (fb.route) details.push(`来源页面：${fb.route}`);
  const reqIds = fb.diagReqIds?.length ? fb.diagReqIds : (fb.diagnosticReport?.summary?.recentRequestIds || []);
  if (Array.isArray(reqIds) && reqIds.length) details.push(`关联追踪：${reqIds.slice(0, 5).join(", ")}`);
  const snippet = String(fb.content || "用户问题").replace(/\s+/g, " ").trim().slice(0, 56);
  const title = `处理反馈：${snippet}`;
  const isBug = fb.kind === "diagnostics" || fb.kind === "bug";
  return mutateProjectTodo(dataDir, repoDir, {
    action: "add",
    group,
    priority,
    status: "todo",
    labels: [isBug ? "bug" : "ui"],
    title,
    details: details.join("\n")
  });
};

/** 公开路线图脱敏输出（严格仅含 [公开] 标记的条目，零泄露内部细节/截图/Bug） */
export const buildPublicRoadmap = (dataDir, repoDir, viewerUserId = "") => {
  const prefs = getTodoPrefs(dataDir);
  if (!prefs.publicRoadmapEnabled) return { enabled: false, items: [] };
  const { markdown } = getProjectTodoState(dataDir, repoDir);
  const doc = parseTodoMarkdown(markdown);
  const votesMap = readRoadmapVotesMap(dataDir);
  const uid = String(viewerUserId || "");
  const items = [];

  for (const g of doc.groups) {
    for (const it of g.items) {
      if (!it.isPublic) continue;
      const key = itemKeyOf(it.title);
      const voters = Array.isArray(votesMap[key]) ? votesMap[key] : [];
      items.push({
        key,
        num: it.num,
        title: it.title,
        summary: String(it.summary || "").replace(/!\[[^\]]*\]\(todo-asset:[^)]+\)/g, "").trim().slice(0, 140),
        status: it.status,
        milestone: it.milestone || "",
        labels: (it.labels || []).filter((l) => l !== "sec" && l !== "ops"),
        group: g.name,
        voteCount: voters.length,
        voted: Boolean(uid && voters.includes(uid))
      });
    }
  }
  items.sort((a, b) => b.voteCount - a.voteCount || a.num - b.num);
  return { enabled: true, items };
};

/** AI 赋能：需求拆解 / 智能打标查重 / 今日建议与开发周报 */
export const runTodoAiAssist = async (cfg, { mode = "decompose", title = "", details = "", items = [] } = {}) => {
  if (!cfg?.apiKey) throw new AiError("请先在全局 AI 设置中配置可用的 API Key", 400);
  if (mode === "decompose") {
    const sys = `你是资深软件架构师。请把用户的产品/研发需求拆解为 3~6 条精简可执行子任务，并推荐标签（仅限 bug/feat/ui/perf/sec/refactor/ops/docs）与工作量（xs/s/m/l）。
严格输出 JSON：{"subtasks":["..."],"labels":["feat"],"estimate":"m","priority":"p1"}，不要输出多余说明。`;
    const raw = await callChat(cfg, sys, `需求标题：${title}\n补充说明：${details || "无"}`);
    const parsed = extractJsonBlock(raw) || {};
    return {
      subtasks: Array.isArray(parsed.subtasks) ? parsed.subtasks.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 8) : [],
      labels: normalizeLabels(parsed.labels),
      estimate: normalizeEstimate(parsed.estimate),
      priority: normalizePriority(parsed.priority)
    };
  }
  if (mode === "triage") {
    const existingList = (items || []).slice(0, 40).map((it) => `#${it.num} ${it.title}`).join("\n");
    const sys = `你是研发经理。分析新待办的合理标签（仅限 bug/feat/ui/perf/sec/refactor/ops/docs）、优先级（p0/p1/p2）、工作量（xs/s/m/l），并从已有列表中找出可能重复或强关联的编号。
严格输出 JSON：{"labels":["ui"],"priority":"p1","estimate":"s","similarNums":[3],"reason":"一句话说明"}。`;
    const raw = await callChat(cfg, sys, `新待办：${title}\n说明：${details || "无"}\n\n已有待办：\n${existingList || "无"}`);
    const parsed = extractJsonBlock(raw) || {};
    return {
      labels: normalizeLabels(parsed.labels),
      priority: normalizePriority(parsed.priority) || "p1",
      estimate: normalizeEstimate(parsed.estimate),
      similarNums: Array.isArray(parsed.similarNums) ? parsed.similarNums.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 8) : [],
      reason: String(parsed.reason || "").trim().slice(0, 200)
    };
  }
  const summaryLines = (items || []).slice(0, 50).map((it) => `#${it.num} [${it.status}] [${it.priority || "-"}] ${it.title}`).join("\n");
  const sys = "你是高效研发教练。根据当前项目待办清单，输出一份简洁 Markdown 简报：包含「今日最建议推进的 3 件事（附理由）」和「阶段进展与风险提示」，控制在 350 字以内。";
  const text = await callChat(cfg, sys, `当前待办清单：\n${summaryLines || "暂无"}`);
  return { report: text };
};

/** 读取本地 Git 状态与远端 GitHub Open Issues / PRs（gh 不可用时优雅降级） */
export const getTodoGithubOverview = async (dataDir, repoDir) => {
  const git = await getSystemStatus(repoDir);
  const links = readGithubLinks(dataDir);
  const base = { git, links, ghAvailable: false, issues: [], prs: [], message: "" };
  if (!git.isGitRepo) return { ...base, message: "当前目录不是 Git 仓库" };
  try {
    const [issOut, prOut] = await Promise.all([
      execFileAsync("gh", ["issue", "list", "--limit", "15", "--json", "number,title,state,url,labels"], { cwd: repoDir, timeout: 12000 }),
      execFileAsync("gh", ["pr", "list", "--limit", "15", "--json", "number,title,state,url,headRefName"], { cwd: repoDir, timeout: 12000 })
    ]);
    return {
      ...base,
      ghAvailable: true,
      issues: JSON.parse(issOut.stdout || "[]"),
      prs: JSON.parse(prOut.stdout || "[]")
    };
  } catch (err) {
    return { ...base, message: `未检测到已登录的 GitHub CLI (gh)，仅展示本地 Git 状态（${err?.code === "ENOENT" ? "未安装 gh" : "离线或未认证"}）` };
  }
};

/** 将某条待办一键推送为 GitHub Issue（严格使用 execFile 参数数组防命令注入） */
export const pushTodoToGithubIssue = async (dataDir, repoDir, itemId) => {
  const { markdown } = getProjectTodoState(dataDir, repoDir);
  const doc = parseTodoMarkdown(markdown);
  const entry = flattenDocItems(doc).find((e) => e.seqId === String(itemId || ""));
  if (!entry) return { error: "未找到对应的待办条目" };
  const it = entry.item;
  const bodyLines = [
    `> 来自 QuizSprint 规划待办 \`#${it.num}\`（分组：${entry.group.name}）`,
    "",
    ...(it.summary ? [it.summary, ""] : []),
    ...(it.subDetails || []).filter((s) => !String(s).includes("todo-asset:")).map((s) => `- ${s}`),
    ...(it.subtasks || []).map((st) => `- [${st.done ? "x" : " "}] ${st.text}`)
  ];
  try {
    const titleArg = String(it.title || "").slice(0, 200);
    const bodyArg = (bodyLines.join("\n").trim() || titleArg).slice(0, 8000);
    const { stdout } = await execFileAsync(
      "gh",
      ["issue", "create", `--title=${titleArg}`, `--body=${bodyArg}`],
      { cwd: repoDir, timeout: 15000, maxBuffer: 1024 * 1024 }
    );
    const url = String(stdout || "").trim().split(/\r?\n/).pop() || "";
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(url)) {
      return { error: "推送 GitHub Issue 后未返回有效链接" };
    }
    const numMatch = url.match(/\/issues\/(\d+)$/);
    const link = saveGithubLink(dataDir, itemKeyOf(it.title), { number: numMatch ? Number(numMatch[1]) : 0, url });
    return { ok: true, link };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || "请确认本机已安装并登录 gh CLI").trim().slice(0, 260);
    return { error: `推送 GitHub Issue 失败：${msg}` };
  }
};
