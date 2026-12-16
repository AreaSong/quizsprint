import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { listProjectUpdates, mergeUnreadUpdates } from "../public/js/features/shell/project-updates.js";

const SAMPLE = `
## [1.2.0] - 2026-11-28 19:12:00
### 体验优化与问题修复
- **[2026-11-30 21:40:24] 个人中心与排行榜姓名隐藏**：头像菜单收进个人中心。
- **没有时间戳的历史功能**：不应进入未读公告。
  - 子条目也不应单独成为一条更新。
### 新增功能
- **[2026-11-28 19:12:00] 画布工作台**：交互实验收口为原生题库。
`;

test("带时间戳的项目更新会进入公告，历史条目不会", () => {
  const items = listProjectUpdates(SAMPLE);
  assert.deepEqual(items.map((item) => item.title), ["个人中心与排行榜姓名隐藏", "画布工作台"]);
  assert.equal(items[0].category, "体验优化与问题修复");
  assert.equal(items[0].kind, "project");
  assert.equal(items[0].createdAt, "2026-11-30 21:40:24");
  assert.equal(items[0].detail, "头像菜单收进个人中心。");
  assert.notEqual(items[0].id, items[1].id);
});

test("未读公告同时保留项目更新和题库动态，并跳过已读", () => {
  const project = listProjectUpdates(SAMPLE);
  const merged = mergeUnreadUpdates(
    [{ id: "cu_1", category: "题库", title: "新建题库", createdAt: "2026-11-30T22:00:00.000+08:00" }],
    SAMPLE,
    [project[1].id]
  );
  assert.deepEqual(merged.map((item) => item.title), ["新建题库", "个人中心与排行榜姓名隐藏"]);
  assert.deepEqual(merged.map((item) => item.kind), ["content", "project"]);
});

test("当前更新日志里的项目更新能被识别", () => {
  const changelog = fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
  const titles = listProjectUpdates(changelog).map((item) => item.title);
  assert.ok(titles.some((t) => t.includes("正式开启公测阶段")));
  assert.ok(titles.some((t) => t.includes("全站弹窗视觉焕新")));
  assert.equal(titles.includes("连续编号 / 学号批量建号与首次改密门禁"), false);
  const adminChangelog = fs.readFileSync(new URL("../docs/CHANGELOG_ADMIN.md", import.meta.url), "utf8");
  const adminTitles = listProjectUpdates(adminChangelog).map((item) => item.title);
  assert.ok(adminTitles.includes("个人中心与排行榜姓名隐藏"));
});
