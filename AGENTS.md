# QuizSprint 项目协作与开发规范

## 项目专属 AI 协作入口与架构地图
- **项目待办清单（单源头）**：[TODO.md](./TODO.md)（仓库开发与维护未完成事项，同步展示于顶栏超管「规划」浮窗与独立全页 `#todo`，仅超管可见）。
- **系统架构与数据模型速查**：[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)（24 张表、级联清理不变量、权限矩阵与 E2E DOM 契约）。
- **灾备与运维验证**：[docs/OPERATIONS.md](./docs/OPERATIONS.md)（备份告警、恢复核验、回滚与隔离演练）。
- **版本阶段与发布规范**：[docs/RELEASE_LIFECYCLE.md](./docs/RELEASE_LIFECYCLE.md)（`alpha` 内测 → `beta` 公测 → `rc` 候选 → `stable` 正式四阶段定义、晋级门槛与历史内测归档）。
- **项目级专属技能（`.agents/skills/`）**：
  - 功能迭代 / 页面改造：[.agents/skills/quizsprint-feature/SKILL.md](./.agents/skills/quizsprint-feature/SKILL.md)
  - 版本升级 / 发布校验：[.agents/skills/quizsprint-release/SKILL.md](./.agents/skills/quizsprint-release/SKILL.md)
- **多 Agent 入口**：根目录 [CLAUDE.md](./CLAUDE.md) 统一指向本文件与上述技能，确保不同 AI 工具遵循同一套工程规范。

## 技术栈与分层目录结构
- **运行环境**：Node.js `^22.13.0 || >=24.0.0`（使用内置 `node:sqlite`，零构建工具链，前端为原生 ES Modules SPA）。
- **后端分层（`server.mjs` + `lib/`）**：
  - [server.mjs](./server.mjs)：纯启动、HTTP 安全管道、静态资源与优雅退出装配入口。
  - `lib/core/`：基础设施底座（`db.mjs`、`router.mjs`、`route-guards.mjs`、`http-guard.mjs`、`http-etag.mjs`、`static-server.mjs`、`static-cache.mjs`、`shanghai-time.mjs`、`fs-utils.mjs`、`version.mjs`、`error-tracker.mjs`、`load-env.mjs`）。
  - `lib/routes/`：全部声明式 HTTP 路由模块，统一通过 [lib/routes/index.mjs](./lib/routes/index.mjs) 挂载。
  - `lib/stores/`：数据 Schema 与持久化存储层（`store.mjs`、`user-store.mjs`、`exam-store.mjs`、`org-store.mjs`、`site-store.mjs`、`session-store.mjs`、`feedback-store.mjs` 等）。
  - `lib/services/`：认证、安全风控、AI、文档解析、学情统计与灾备运维服务。
- **前端分层（`public/js/` + `public/css/`）**：
  - 入口与聚合门面：[public/index.html](./public/index.html)、[public/js/app.js](./public/js/app.js)、[public/js/api.js](./public/js/api.js)。
  - `public/js/core/`：运行内核（`http.js`、`storage.js`、`store.js`、`bootstrap-client.js`、`view-host.js`、`route-registry.js`、`progress-sync.js`、`shanghai-time.js`、`router-helper.js`、`client-telemetry.js`、`client-rum.js`、`client-hardware.js`、`blind-watermark.js`、`session-heartbeat.js`）。
  - `public/js/ui/`：全站单源头公共 UI 组件与底座（可通过聚合出口 [index.js](./public/js/ui/index.js) 按需导入，也支持子模块直引）：
    - 浮层与接管底座：[floating.js](./public/js/ui/floating.js)（视口定位/翻转与统一收起）、[motion.js](./public/js/ui/motion.js)（全站单源头微动效进退场、方向向量、单次可打断动效与页签滑移增强）、[control-enhancer.js](./public/js/ui/control-enhancer.js)（原生控件接管公共底座）、[native-controls.js](./public/js/ui/native-controls.js)（启动统一挂载入口）；
    - 容器与声明式控件原语：[surfaces.js](./public/js/ui/surfaces.js)（`qs-pane` / `qs-tabs` / 浮层互斥）、[primitives.js](./public/js/ui/primitives.js)（`qs-seg` / `qs-stat-strip` / 空状态）、[skeleton.js](./public/js/ui/skeleton.js)（全站 17 路由逐页专属骨架屏、`renderDocsArticleSkeletonHtml`、`crossFadeOutSkeleton` 与 `mountWithSkeletonTransition` 平滑衔接）、[controls.js](./public/js/ui/controls.js)（开关/复选框/筛选胶囊/单选组/按钮/图标按钮/折叠块）、[menu.js](./public/js/ui/menu.js)、[dialog.js](./public/js/ui/dialog.js) & [modal-shell.js](./public/js/ui/modal-shell.js)（含 `renderModalShellHtml` 四档标准壳层、`enhanceModalBackdrop` 全站自动图标关闭与全屏放大增强、`createModalBackdrop` / `bindModalBackdropClose` / `openImageLightbox` 统一遮罩、灯箱与 `Esc` 收起）、[ticker.js](./public/js/ui/ticker.js)、[icons.js](./public/js/ui/icons.js)；
    - 增强交互与工具组件：[tooltip.js](./public/js/ui/tooltip.js)、[nice-select.js](./public/js/ui/nice-select.js)、[date-picker.js](./public/js/ui/date-picker.js)（纯算法 [date-picker-utils.js](./public/js/ui/date-picker-utils.js)）、[datalist-enhance.js](./public/js/ui/datalist-enhance.js)、[search-suggest.js](./public/js/ui/search-suggest.js)、[hover-card.js](./public/js/ui/hover-card.js)、[form-validation.js](./public/js/ui/form-validation.js)、[markdown.js](./public/js/ui/markdown.js)、[org-picker.js](./public/js/ui/org-picker.js)、[qrcode-svg.js](./public/js/ui/qrcode-svg.js)。
  - `public/js/features/`：横切独立功能（`ai/`、`appearance/`、`easter/`、`shell/`）。
  - `public/js/labs/`：交互实验题求解与渲染引擎。
  - `public/js/views/`：按业务领域拆分的懒加载页面模块（`banks/`、`practice/`、`exams/`、`stats/`、`manage/`、`users/`、`system/`、`account/`、`docs/`、`todo/`、`messages/`）。
  - 样式底座（严格层叠顺序，由 [scripts/repo-ui-checks.mjs](./scripts/repo-ui-checks.mjs) 强校验）：[main.css](./public/css/main.css) → [ui-tokens.css](./public/css/ui-tokens.css) → [ui-kit.css](./public/css/ui-kit.css) → [ui-surfaces.css](./public/css/ui-surfaces.css) → [ui-controls.css](./public/css/ui-controls.css) → [ui-popovers.css](./public/css/ui-popovers.css) → [ui-skeleton.css](./public/css/ui-skeleton.css) → [search-suggest.css](./public/css/search-suggest.css) → 业务样式 → [themes.css](./public/css/themes.css) → [mobile.css](./public/css/mobile.css) → [mobile-views.css](./public/css/mobile-views.css)。

## 新增功能开发蓝图（必循）
1. **新增后端功能**：
   - 数据读写放 `lib/stores/<domain>-store.mjs`；复杂逻辑放 `lib/services/<domain>.mjs`。
   - HTTP 路由新建 `lib/routes/<domain>-routes.mjs`，使用 `createRouter()` 和 `lib/core/route-guards.mjs` 显式声明鉴权中间件，导出 `handle` 与 `listRoutes` 并在 [lib/routes/index.mjs](./lib/routes/index.mjs) 的 `ROUTE_ENTRIES` 与 `apiModules` 同步注册。
   - **API 集成与审计动作中文映射单源头强约束**：后端注册的全部路由经 `listAllMountedRoutes()` + [lib/routes/route-catalog.mjs](./lib/routes/route-catalog.mjs) + `GET /api/admin/routes` 实时同步到「系统与维护 → API 集成 → 全量路由」；凡新增、改名或删除任意后端路由，**必须同步维护 [lib/routes/route-catalog.mjs](./lib/routes/route-catalog.mjs) 的中文注释、真实鉴权级别与示例参数**（高频外部接口同时更新 [public/js/views/system/system-api-examples.js](./public/js/views/system/system-api-examples.js) 的 `listExtendedApiExamples`）；凡新增 `rc.audit(...)` 审计动作，**必须同步在 [public/js/views/users/audit-logs-panel.js](./public/js/views/users/audit-logs-panel.js) 的 `AUDIT_ACTIONS` 中登记中文译名与级别（禁止裸露英文变量名）**，均由 [scripts/repo-route-checks.mjs](./scripts/repo-route-checks.mjs)（`[ROUTE_DOCS_SYNC]`、`[API_EXAMPLES_SYNC]`、`[AUDIT_ACTIONS_SYNC]`）强制校验。
   - 静态子路径路由（如 `/batch`、`/config`）必须注册在 `:param` 动态参数路由之前。
2. **新增前端页面 / 功能**：
   - 页面模块放 `public/js/views/<domain>/`，在 [public/js/core/route-registry.js](./public/js/core/route-registry.js) 的 `VIEW_LOADERS` 以动态 `import()` 按需注册。
   - 视图入口首行**必须调用 `mountViewScope("<name>")`**，所有事件监听传 `{ signal }`，异步返回前校验 `signal.aborted`，定时器/副作用通过 `onCleanup` 注册。
   - **单源头 UI 控件与样式硬约束（必循，部分由 `npm run check` 静态门禁强拦截）**：
     - 新增表单、弹窗、工具栏、下拉菜单、日期选择或悬浮提示时，**必须复用 `public/js/ui/` 单源头原语（推荐经 `ui/index.js` 聚合导入）与 `ui-controls.css` / `ui-popovers.css` / `ui-kit.css` 样式变体**（开关/复选框/筛选胶囊/单选组/按钮/折叠块统一调用 `controls.js`，分段切换条统一调用 `primitives.js` 的 `renderSegmentedHtml`，禁止在 `controls.js` 之外手写 `<input type="checkbox|radio">`（`[UI_RAW_CHECKBOX_RADIO]` 强拦截）；自定义模态遮罩与图片放大灯箱统一调用 `dialog.js` 的 `createModalBackdrop` / `bindModalBackdropClose`（持久复用静态遮罩传 `{ reusable: true }`，托管遮罩内 `[data-modal-close]` 按钮已接入全局关闭委托）与 `openImageLightbox`（均支持 `signal`），严禁绕过直接赋值 `._closeModal`（`[UI_RAW_MODAL_CLOSE]` 强拦截）、动态自建未托管 `.modal-backdrop`（`[UI_UNMANAGED_MODAL]` 强拦截）、私写 `Escape` 监听或无 `mousedown` 校验的遮罩 `click`；浮层定位与收起统一复用 `floating.js`，高优先级浮层/遮罩/水印层级严格引用 `ui-tokens.css` 的 `--qs-z-*` 阶梯，严禁硬编码 `z-index >= 500`（`[CSS_Z_TOKEN_HIGH]` 强拦截））。
     - **严禁私造重复的 checkbox / radio / switch / range / select / date / tooltip 样式**，严禁使用 `accent-color`，严禁在 `ui-controls.css` 之外重复声明 `::-webkit-details-marker` 或滑动条轨道/滑块伪元素（`[CSS_DUPLICATE_RANGE]`），严禁在业务 CSS 中编写未排除 `:not([type="checkbox"]):not([type="radio"]):not([type="range"])` 的裸 `input` 样式规则（含带容器前缀的 `.foo input`）。
     - **纯图标 / 纯符号按钮必须携带中文 `title`（或经 `renderIconBtnHtml` 传入 `title`/`tip`）**，以自动接入 `tooltip.js` 即时气泡与读屏无障碍标签（静态 `.qs-btn--icon` 模板由 `repo-ui-checks.mjs` `[UI_ICON_BTN_TITLE]` 强制拦截）；原生 `<select>`、`<input type="date|datetime-local">`、`<input list>` 与表单校验已由 `native-controls.js` 自动接管，无需各页面重复实现。
     - **全站微动效与性能红线（单源头收口）**：时长与曲线统一引用 [ui-tokens.css](./public/css/ui-tokens.css) 令牌（`--qs-dur-instant` 90ms / `--qs-dur-fast` 140ms / `--qs-dur-base` 200ms / `--qs-dur-slow` 280ms；`--ease-smooth` / `--ease-out-expo` / `--ease-soft` / `--ease-spring`）与 [motion.css](./public/css/motion.css)；浮层、静态弹窗、抽屉与底栏的进退场统一调用 [motion.js](./public/js/ui/motion.js) 的 `showAnimated` / `animateOutAndHide` / `animateOutAndRemove` / `applyFloatingMotion` / `triggerOneShotAnimation`（或 `dialog.js` 的 `openStaticModal` / `closeStaticModal`，严禁手写退场定时器）；高频动效**仅动画 GPU 合成层属性（`transform` / `opacity`）**，禁止对布局几何属性做高频动画，严禁阻塞刷题切题/快捷键/搜索等极速操作，且必须完整尊重 `@media (prefers-reduced-motion: reduce)` 与外观抽屉「精简动效」开关（`html[data-reduced-motion="1"]`）无障碍同步降级。
   - 所有浏览器本地存储与会话存储读写**必须经由 [public/js/core/storage.js](./public/js/core/storage.js)**，禁止业务模块直调 `localStorage` / `sessionStorage`。

## 质量门槛与结构上限
- 全仓非打包源码文件（`server.mjs`、`lib/**/*.mjs`、`public/exam-parse.js`、`public/js/**/*.js`、`public/css/**/*.css`）单个文件**严禁超过 `500` 行**，超出时主动拆分为高内聚子模块（由 [scripts/check-repo.mjs](./scripts/check-repo.mjs) 递归自动强校验）。
- 单函数/方法尽量保持 **`≤ 50` 行**，嵌套不超过 `3` 层。
- 严禁使用原生 `alert` / `confirm` / `prompt`，统一使用 [public/js/ui/dialog.js](./public/js/ui/dialog.js) 与 `showToast`。
- **全站统一东八区（北京时间 `UTC+08:00`）**：前后端所有业务时间、展示时间、导出文件名与日期计算统一复用 [lib/core/shanghai-time.mjs](./lib/core/shanghai-time.mjs) 与 [public/js/core/shanghai-time.js](./public/js/core/shanghai-time.js)，禁止直接用 `new Date().toISOString()`、`toLocaleDateString()`、`getHours()`/`getDay()` 等拼接或换算业务展示时间。

## 强制更新日志与使用手册规范（必做）
1. **双日志物理分离（用户版 vs 管理员详版）**：
   - **[CHANGELOG.md](./CHANGELOG.md)（纯净用户版，面向全体学员与公开展示）**：**只写用户可感知的功能新增、体验优化与问题修复**；必须用简洁自然的人话表达，**严禁出现源码文件名、函数名、CSS 类名、API 路径、像素参数或后台运维细节**，同类连续微调合并为 1 条精炼说明。
   - **[docs/CHANGELOG_ADMIN.md](./docs/CHANGELOG_ADMIN.md)（管理员与运维详版，仅管理员可见）**：完整记录管理后台功能、安全风控、多核性能、压测、工程架构与内部排障变更（纯后台条目仍保留 `[仅管理]` 标记供弹窗高亮徽标）；管理员在「版本与更新日志」弹窗内可一键切换「管理详版 / 用户版」实时预览。
   - 每次变更均需附东八区精确到秒时间戳 `[YYYY-MM-DD HH:MM:SS]`。
2. **功能变更同步更新使用手册（内置文档中心 + 指南）**：凡新增产品功能、交互入口、管理治理或核心行为变更，**必须按三级角色隔离同步更新内置文档中心 [docs/manual/](./docs/manual/manifest.json) 对应页面与摘要（公共功能入 `getting-started/` / `user/`，分级管理入 `admin/org-and-users.md` / `exam-governance.md`，超管功能入 `admin/security-center.md` / `system-and-ops.md` / `banks-and-import.md`，严禁把后台管理功能写进 `public` 公开文档）及 [docs/USER_GUIDE.md](./docs/USER_GUIDE.md)**。
3. **管理员专属日志兜底隔离（严禁泄露给普通用户）**：
   - 系统后端（[lib/core/version.mjs](./lib/core/version.mjs)）对普通用户与访客物理仅读取 [CHANGELOG.md](./CHANGELOG.md) 并叠加 `filterChangelogForRole` 二次过滤，对管理员读取 [docs/CHANGELOG_ADMIN.md](./docs/CHANGELOG_ADMIN.md) 并额外透出 `publicChangelog` 供预览切换。
4. **版本号同步**：升级版本号或切换发布阶段时，**必须使用 `npm run version:bump -- <x.y.z|x.y.z-(alpha|beta|rc).N>`** 自动同步更新全站版本引用（[package.json](./package.json)、[README.md](./README.md)、[docs/USER_GUIDE.md](./docs/USER_GUIDE.md)、[CHANGELOG.md](./CHANGELOG.md)、`lib/core/version.mjs`、`public/index.html`、`public/js/features/shell/site-shell.js`、`public/js/views/system/system-view.js`、`public/js/views/account/about-view.js` 及 `changelog-render.js` / `diagnostics.js` / `docs/manual/manifest.json`，由 [scripts/check-repo.mjs](./scripts/check-repo.mjs) 强制校验一致性；版本阶段细则见 [docs/RELEASE_LIFECYCLE.md](./docs/RELEASE_LIFECYCLE.md)）。
5. **运行期题库/题目更新动态**：管理员通过接口创建题库、录题、批量导题或发布考试时，系统会自动调用 `appendContentUpdate` 写入 `content_updates`；人工整理或导入重要题库后也可在页脚版本号弹窗内的「题库与内容更新动态」补充说明。

## 改动后强制验证命令与本地提交钩子
首次克隆或切换环境建议执行 `npm run hooks:install` 启用 `.githooks/pre-commit`，提交时自动运行 `npm run check`。每次提交或交付前必须运行并全部通过：
```bash
npm run check
NODE_ENV=test npm test
npm run e2e
```
