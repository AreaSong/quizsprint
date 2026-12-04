## 变更摘要

<!-- 简要说明本次 PR 解决了什么问题、做了哪些改动，以及关联的 Issue 编号（如 Closes #12） -->

## 变更类型

- [ ] 新功能（Feature）
- [ ] 问题修复（Bugfix）
- [ ] 安全加固 / 韧性优化（Security / Resilience）
- [ ] 重构 / 样式与体验优化（Refactor / UI）
- [ ] 文档 / 开源治理 / CI（Docs / Chore）

## 工程规范自检（提交前必核）

- [ ] 遵循 `AGENTS.md` 四层后端架构与前端轻内核规范，所有修改的源码/CSS 文件均 `≤ 500` 行
- [ ] 前端视图已正确使用 `mountViewScope`（消费 `{ signal, onCleanup }`），无原生 `alert/confirm/prompt` 与直调存储
- [ ] 涉及删除/修改核心数据时已核对 23 张表级联清理不变量与权限边界，时间计算统一东八区
- [ ] 已同步更新 `CHANGELOG.md`（带东八区精确时间戳，后台/安全/架构变更已标注 `[仅管理]`，无内部引擎/表字段敏感词）
- [ ] 若改动影响架构、接口、DOM 契约或用法，已同步更新 `docs/` 与 `.agents/skills/`

## 本地验证结果（请贴出真实执行结果）

```text
npm run check:
NODE_ENV=test npm test:
npm run e2e:
```
