---
name: quizsprint-feature
description: 在 QuizSprint 仓库中新增产品功能、后端接口、前端页面/面板或优化现有交互与布局时使用。严格落实四层后端架构、声明式路由、前端轻内核、单源头 UI 组件、数据级联清理、更新日志规范与全量验证闭环。不用于纯版本号发版（改用 quizsprint-release）或纯只读问答。
---

# QuizSprint 功能迭代与页面开发规范

在动手修改前，先快速查阅 [AGENTS.md](../../../AGENTS.md) 与 [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md)，定位改动所属的准确分层，再按以下清单实施。

先确定业务归属，将同一功能的规则和状态收在所属模块。页面、路由、服务和存储按职责协作。新增跨层接口时记录其调用方，并为正常路径和失败路径补回归。

## 1. 后端新增功能标准流程
1. **数据存储与 Schema**：放 `lib/stores/<domain>-store.mjs`（建表/迁移放 `lib/core/db.mjs` 或专属 `*-schema.mjs`，多表写操作必须包 `withTx(db, ...)`）。
2. **领域服务逻辑**：认证、安全风控、解析、统计汇总等逻辑放 `lib/services/<domain>.mjs`。
3. **声明式 HTTP 路由**：
   - 放 `lib/routes/<domain>-routes.mjs`，**必须使用 `createRouter()`（`lib/core/router.mjs`）+ 共享中间件（`lib/core/route-guards.mjs`）**，严禁手写 `if (method === ...)`。
   - **路由顺序硬规则**：静态子路径（如 `/batch`、`/config`、`/revoke-others`）必须注册在 `:param` 动态参数路由之前。
   - 模块导出 `handle` 与 `listRoutes`，在 `lib/routes/index.mjs` 导入并按序加入 `ROUTE_ENTRIES` 与 `apiModules`。门禁按挂载顺序核验重复路由、静态路径遮蔽、管理/AI/解析路由访问中间件以及 `listAllMountedRoutes()` 全量一致性。
4. **API 集成一一对应强契约（后端有什么、API 集成就有什么，且必带中文注释与真实权限）**：
   - `lib/routes/index.mjs` 的 `ROUTE_ENTRIES` 与 `lib/routes/route-catalog.mjs` 的 `ROUTE_CATALOG` 是「系统与维护 → API 集成 → 全量路由（`GET /api/admin/routes`）」的唯一事实源；**任何新增、改路径或删除的后端路由都必须同步更新 `ROUTE_CATALOG` 的 `[中文说明, 真实权限级别, 可选参数示例]`**，`npm run check` 的 `[ROUTE_DOCS_SYNC]` 门禁会强制校验全量双射（缺注释或残留废弃路由均直接阻断）。
   - 涉及对外高频集成接口（油猴兼容、题库/试题、考试、组织/学员、安全/溯源、系统/灾备）时，同时更新 `public/js/views/system/system-api-examples.js` 的 `listExtendedApiExamples`，由 `[API_EXAMPLES_SYNC]` 自动校验。
5. **安全与权限边界核对**：
   - 访客可见只读接口挂 `requireGuestMw`；普通用户写接口挂 `requireLoggedInUser`；分级管理接口挂 `requireOrgActorMw` 并校验 `guardScopedUser` / `guardScopedExam`；超管接口挂 `requireSuperAdminMw`。
   - 写操作涉及删除/变更重要资源时：同步调用 `rc.audit?.(...)`，并**必须同步将新增的审计动作名登记到 `public/js/views/users/audit-logs-panel.js` 的 `AUDIT_ACTIONS` 中文词典及对应 `ACTION_GROUPS` 分组**（严禁界面裸露英文 `xxx.yyy` 变量名，由 `npm run check` 的 `[AUDIT_ACTIONS_SYNC]` 强制校验），同时检查关联表（`user_progress`、`exam_sessions`、`org_managers`、`invite_codes`、`scoped_api_keys`）的级联清理，避免孤儿数据。
   - 新增考试/题库公开列表或题库预览时，确认脱敏敏感字段（`password`、`accessCode`、`answerImages`、`answers`）。
6. **时间统一**：所有时间戳与日期计算统一使用 `lib/core/shanghai-time.mjs`（`UTC+08:00`）。

## 2. 前端新增页面 / 组件标准流程
1. **目录归属**：
   - 新页面放 `public/js/views/<domain>/<name>-view.js`，在 `public/js/core/route-registry.js` 的 `VIEW_LOADERS` 以动态 `import()` 懒加载注册。
   - 跨页面复用功能放 `public/js/features/<feature>/`；通用 UI 控件放 `public/js/ui/`；底层原语放 `public/js/core/`。
2. **视图生命周期**：
   - 视图入口首行从 `mountViewScope("<name>")` 解构 `signal`，有需要释放的副作用时同时解构 `onCleanup`。
   - 复用容器和全局监听传 `{ signal }`，异步完成后先确认视图仍有效再渲染或触发回调，定时器和外部控制器随视图释放。静态门禁检查 `signal` 捕获，快切回归验证旧响应无法覆盖当前页面。
3. **UI 单源头与存储红线（门禁强校验）**：
   - 复用 `public/js/ui/surfaces.js`（`renderPaneHtml` / `renderTabsHtml`）、`primitives.js`（`renderSegmentedHtml`）、`menu.js`（`bindActionMenus`）、`dialog.js`（`openConfirmDialog` / `openFormDialog`）与 `.qs-pane` / `.qs-btn` / `.qs-seg` / `.qs-tabs` / `.qs-bar`。
   - 严禁原生 `alert` / `confirm` / `prompt`；严禁直调 `localStorage` / `sessionStorage`（统一走 `public/js/core/storage.js`）；严禁绕过 `escapeHtml` 拼接未转义用户输入。
   - 样式必须适配全套浅色/护眼/深色底色（使用 CSS 变量 `--surface` / `--line` / `--ink` / `--accent` 等，避免写死纯白/纯黑）。
4. **E2E 关键 DOM 契约**：修改题库中心、个人中心、学习统计、组织与会话管理页面时，保留 `docs/ARCHITECTURE.md` 中列出的 E2E 核心选择器。

## 3. 结构上限、使用手册与更新日志
- 单个源码/CSS 文件**严禁超过 500 行**（接近 450 行即应主动拆分子模块）；单函数尽量 `≤ 50` 行、嵌套 `≤ 3` 层。
- **使用手册与内置文档中心同步（必做）**：凡新增产品功能、交互入口、管理治理能力或核心行为变更，**必须按三级角色隔离同步更新**：
  - 内置三栏使用文档中心 `docs/manual/` 对应章节（学员功能写 `getting-started/` 或 `user/`，分级管理写 `admin/org-and-users.md` / `exam-governance.md`，超管功能写 `admin/banks-and-import.md` / `security-center.md` / `system-and-ops.md`，架构或核心表变更同步 `docs/ARCHITECTURE.md` / `docs/manual/architecture/`），并同步更新 `docs/manual/manifest.json` 对应页面的 `summary`；
  - 同步补充 `docs/USER_GUIDE.md` 对应小节，确保站内使用文档与仓库手册描述一致，严禁把超管/后台内部功能泄露进 `public` 公开章节。
- 每次功能新增或问题修复**必须同步更新 `CHANGELOG.md`**：
  - 使用东八区精确到秒时间戳 `TZ=Asia/Shanghai date "+%Y-%m-%d %H:%M:%S"`；
  - 后台管理、安全治理、组织分级、运维排障与底层架构改动**必须标注 `[仅管理]`**；
  - **严禁在 `CHANGELOG.md` 任何位置出现 `SQLite` 字样**（安全回归测试强拦截）。

## 4. 交付前强制验证闭环
新增后端接口或核心状态逻辑时，必须在 `tests/` 补充对应回归测试，然后按序执行并全部通过：
```bash
npm run check
NODE_ENV=test npm test
npm run e2e
```
