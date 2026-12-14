import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatShanghaiDate, shanghaiNowIso } from "../../lib/core/shanghai-time.mjs";
import { parseTodoMarkdown } from "../../lib/stores/todo-markdown.mjs";
import { appendTodoEvent, itemKeyOf, pushTodoTrash } from "../../lib/stores/todo-meta-store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

// 最小合法 1x1 蓝色 PNG（用于 #todo 截图灯箱预览与孤儿附件扫描）
const SAMPLE_PNG_BUF = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

const offsetDate = (days) => formatShanghaiDate(new Date(Date.now() + days * 86400000));

/** 为 #todo 超管规划中台与 #about 公开路线图写入完整 5 态看板、公开路线图投票(string[])、截图附件、GitHub 链接与回收站 */
export const seedTodoAndRoadmapMeta = (db, dataDir) => {
  const todoAssetsDir = path.join(dataDir, "todo-assets");
  fs.mkdirSync(todoAssetsDir, { recursive: true });
  const refAssetName = "todo_112233445566778899aa.png";
  const orphanAssetName = "todo_aabbccddeeff00112233.png";
  fs.writeFileSync(path.join(todoAssetsDir, refAssetName), SAMPLE_PNG_BUF);
  fs.writeFileSync(path.join(todoAssetsDir, orphanAssetName), SAMPLE_PNG_BUF);

  const todoPath = path.join(REPO_ROOT, "TODO.md");
  const baseMd = fs.existsSync(todoPath) ? fs.readFileSync(todoPath, "utf8") : "# 项目待办规划\n";
  const baseHash = crypto.createHash("sha256").update(baseMd).digest("hex");
  const baseDoc = parseTodoMarkdown(baseMd);
  const baseKeys = [];
  for (const g of baseDoc.groups || []) {
    for (const it of g.items || []) baseKeys.push(itemKeyOf(it.title));
  }

  // 在数据库 override 中补充覆盖全部 5 态(backlog/todo/doing/review/done)、[公开]、P0/P1/P2、8 标签、★、due、子任务、依赖与截图
  const demoSection = `
## 本地全功能规划演示组（5 态看板 + 公开路线图）
- [/] ★ [P0] [公开] **移动端手势与 iPad 防作弊考场拖拽体验优化** #bug #ui ~M @v2.1 due:${offsetDate(3)}
  - 解决平板横屏下排序拖动题偶发滚动穿透问题。
  - 截图参考：todo-asset:${refAssetName}
  - [x] 复现 iPadOS Safari 触摸事件穿透根因
  - [ ] 接入 touch-action 锁定与窄屏拖拽热区优化
- [?] [P0] [公开] **学习统计页新增按科目 14 天正确率对比曲线** #feat #perf ~S @v2.1 due:${offsetDate(-1)} relates:#1
  - 响应学员反馈，支持按科目叠加展示正确率与刷题时长走势。
  - [x] 完成后端按科目聚合查询接口
  - [x] 完成前端双折线图渲染与暗色模式适配
- [ ] [P1] [公开] **题库智能去重支持跨科目相似度阈值调节** #refactor #ops ~M @v2.2 due:${offsetDate(12)} blocked-by:#1
  - 允许管理员自定义余弦/编辑距离阈值并预览合并差异。
- [-] [P2] [公开] **AI 助教接入离线错题本知识图谱薄弱点推荐** #feat #docs #sec ~L @v2.3
  - 结合艾宾浩斯遗忘曲线与章节正确率，自动生成考前冲刺清单。
- [x] [P1] [公开] **全站暗水印溯源与 5 层 API Key 权限治理体系** #sec #ops ~L @v2.0
  - 已完成全链路单测、审计日志留痕与生产验收闭环。
`;

  const overrideMd = `${baseMd.trimEnd()}\n${demoSection}`;
  const now = shanghaiNowIso();
  db.prepare(`
    INSERT INTO kv_store (key, value_json) VALUES ('project_todo_override', ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(JSON.stringify({
    markdown: overrideMd,
    baseHash,
    baseKeys,
    updatedAt: now
  }));

  db.prepare("DELETE FROM kv_store WHERE key IN ('todo_activity_v1', 'todo_trash_v1', 'todo_roadmap_votes_v1', 'todo_github_links_v1', 'todo_prefs_v1')").run();

  const overDoc = parseTodoMarkdown(overrideMd);
  const allItems = [];
  for (const g of overDoc.groups || []) {
    for (const it of g.items || []) allItems.push({ groupName: g.name, item: it });
  }

  // 修复 todo_roadmap_votes_v1 格式：严格写入 string[]（投票者 userId 数组），公开路线图立刻显示真实票数！
  const votesMap = {};
  const ghLinks = {};
  const publicItems = allItems.filter((x) => x.item.isPublic);
  for (let i = 0; i < publicItems.length; i += 1) {
    const { item } = publicItems[i];
    const key = itemKeyOf(item.title);
    if (!key) continue;
    const voteCount = Math.max(4, 24 - i * 4);
    votesMap[key] = Array.from({ length: voteCount }, (_, idx) => `u_seed_voter_${idx + 1}`);
    if (i < 3) {
      ghLinks[key] = {
        repo: "AreaSong/QuizSprint",
        number: 108 + i,
        url: `https://github.com/AreaSong/QuizSprint/issues/${108 + i}`,
        state: i === 2 ? "closed" : "open",
        syncedAt: now
      };
    }
    appendTodoEvent(dataDir, key, { type: "create", text: "创建规划条目并纳入迭代看板", actor: "系统超管", status: "todo" });
    appendTodoEvent(dataDir, key, { type: "status", text: `流转状态至 ${item.status || "doing"}`, actor: "系统超管", status: item.status || "doing" });
    appendTodoEvent(dataDir, key, {
      type: "comment",
      text: i === 0 ? "已完成 iPad 真机复现与方案评审，正在做触摸边界单测。" : "教研组与学员代表反馈呼声很高，建议优先推进验收。",
      actor: i === 1 ? "李院长（计院）" : "系统超管",
      status: item.status || "todo"
    });
  }

  const writeKv = (k, v) => db.prepare(`
    INSERT INTO kv_store (key, value_json) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(k, JSON.stringify(v));

  writeKv("todo_roadmap_votes_v1", votesMap);
  writeKv("todo_github_links_v1", ghLinks);
  writeKv("todo_prefs_v1", {
    defaultView: "board",
    wipLimit: 5,
    savedViews: [
      { id: "sv_p0_focus", name: "P0 高优与今日焦点", filters: { priority: "p0", starredOnly: false } },
      { id: "sv_public", name: "公开路线图待办", filters: { publicOnly: true } }
    ]
  });

  pushTodoTrash(dataDir, {
    groupName: "待归档样例",
    item: {
      title: "示例误删规划项（可在回收站一键恢复）",
      status: "todo",
      priority: "p2",
      labels: ["docs"],
      note: "本条目用于本地演示 #todo 回收站恢复与彻底清空功能。"
    }
  });
};
