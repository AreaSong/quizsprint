---
name: quizsprint-release
description: 在 QuizSprint 升级版本号、整理发布更新日志、同步多处默认版本号或准备发版提交与 Git Tag 时使用。使用 scripts/bump-version.mjs 与 scripts/check-repo.mjs 保障版本号一致性、日志脱敏与全栈验证闭环。
---

# QuizSprint 版本升级与发布规范

## 1. 升级版本号（禁止手工漏改）
QuizSprint 采用四阶段发布生命周期（`alpha` 内测 → `beta` 公测 → `rc` 候选 → `stable` 正式，详见 [docs/RELEASE_LIFECYCLE.md](../../../docs/RELEASE_LIFECYCLE.md)）。使用仓库自带的一键脚本同步更新全部版本号引用（`package.json`、`README.md`、`docs/USER_GUIDE.md`、`CHANGELOG.md`、`lib/core/version.mjs`、`public/index.html`、`public/js/features/shell/site-shell.js`、`public/js/views/system/system-view.js`、`public/js/views/account/about-view.js` 及配套文档清单）：

```bash
npm run version:bump -- <新版本号，例如 1.0.0-beta.2 | 1.0.0-rc.1 | 1.0.0>
```

> 脚本会自动校验语义化阶段版本号格式（`x.y.z` 或 `x.y.z-(alpha|beta|rc).N`），用东八区当前时间在 `CHANGELOG.md` 顶部插入新版本区块，并同步全部回退版本号。

## 2. 审查 `CHANGELOG.md` 合规性
1. 每条变更带东八区时间戳 `[YYYY-MM-DD HH:MM:SS]`。
2. 凡涉及管理后台、安全风控、IP/2FA/会话治理、组织与分级管理员、批量建号/导题运维、`X-API-Key` 或后端内部实现的条目，**必须添加 `[仅管理]` 标记**（`filterChangelogForRole` 会据此对普通学员自动隐藏）。
3. **绝对禁止**在 `CHANGELOG.md` 任何位置写入 `SQLite` 字样（由 `scripts/check-repo.mjs` 与 `tests/security-hardening.test.mjs` 双重拦截）。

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
