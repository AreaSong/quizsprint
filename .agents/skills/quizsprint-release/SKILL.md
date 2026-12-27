---
name: quizsprint-release
description: 在 QuizSprint 升级版本号、整理发布更新日志、同步多处默认版本号或准备发版提交与 Git Tag 时使用。使用 scripts/bump-version.mjs 与 scripts/check-repo.mjs 保障版本号一致性、日志脱敏与全栈验证闭环。
---

# QuizSprint 版本升级与发布规范

## 1. 升级版本号（禁止手工漏改）
QuizSprint 采用四阶段发布生命周期（`alpha` 内测 → `beta` 公测 → `rc` 候选 → `stable` 正式，详见 [docs/RELEASE_LIFECYCLE.md](../../../docs/RELEASE_LIFECYCLE.md)）。使用仓库自带的一键脚本同步更新全站版本号引用与双更新日志（`package.json`、`README.md`、`docs/USER_GUIDE.md`、`CHANGELOG.md`、`docs/CHANGELOG_ADMIN.md`、`lib/core/version.mjs`、`public/index.html`、`public/js/features/shell/site-shell.js`、`public/js/views/system/system-view.js`、`public/js/views/account/about-view.js` 及配套文档清单）：

```bash
# 智能识别（读取上次 Tag 以来提交记录，支持 --dry-run 先预览）
npm run version:bump -- auto --dry-run
npm run version:bump -- auto

# 语义快捷递增 / 阶段晋级（alpha → beta.1 → rc.1 → stable）
npm run version:bump -- patch | minor | major | promote | minor-beta | major-alpha

# 手动指定精确版本号
npm run version:bump -- <新版本号，例如 1.0.0-beta.2 | 1.0.0-rc.1 | 1.0.0>
```

> 脚本会自动校验语义化阶段版本号格式（`x.y.z` 或 `x.y.z-(alpha|beta|rc).N`），在预发布期自动递增尾部序号避免跳空正式版，用东八区当前时间同时在 `CHANGELOG.md`（纯净用户版）与 `docs/CHANGELOG_ADMIN.md`（管理详版）顶部插入新版本区块，并同步全部回退版本号。GitHub `release.yml` 会自动将预发布 Tag 标记为 `Pre-release`（不覆盖 `Latest`），并拦截空说明或残留「待补充」占位符。

## 2. 审查双更新日志合规性
1. 每条变更带东八区时间戳 `[YYYY-MM-DD HH:MM:SS]`。
2. **根目录 `CHANGELOG.md`（纯净用户版）**：只写面向学员的功能新增、体验优化与问题修复，用自然人话表述，**严禁出现源码文件名、函数名、CSS 类名、API 路径或后台运维细节**，且绝对禁止写入 `SQLite` 字样。
3. **`docs/CHANGELOG_ADMIN.md`（管理员与运维详版）**：完整记录管理后台、安全风控、性能压测与工程架构变更（纯后台条目保留 `[仅管理]` 标记供弹窗高亮徽标）；普通用户接口物理级仅读取根目录 `CHANGELOG.md`。

## 3. 发布前全栈门禁（必须全部通过）
```bash
npm run check
NODE_ENV=test npm test
npm run e2e
```
确认 `check` 输出 `SYNTAX_OK`（含版本号 9 处一致性校验通过）、所有单测 100% 通过、`E2E_SMOKE_OK`，且 `git status` 根目录无残留 `.db` 或临时文件。

CI 和发布工作流还会执行 `npm audit --omit=dev --audit-level=high`。可在本地执行 `node scripts/release-notes.mjs` 预览同一份公开发布说明。标签提交需要包含 `.github/workflows/release.yml`，历史标签保留原指向。

## 4. 提交与打 Tag（必须获用户明确确认后再推送远端）
- 本地提交遵循清晰中文/双语提交信息，不提交 `data/` 运行期文件与用户未追踪的临时目录（如 `demo_work/`）。
- 执行 `git push` 或推送 `v<版本号>` Tag 前，必须向用户确认。
