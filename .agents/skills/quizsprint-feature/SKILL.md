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
   - 复用 `public/js/ui/` 单源头底座（推荐通过 `public/js/ui/index.js` 一站式聚合按需导入，涵盖全部控件、弹窗、浮层、Markdown、二维码与日期/联想/校验纯函数）与 `ui-controls.css` / `ui-popovers.css` / `ui-kit.css`，严禁在 `controls.js` 之外手写原生 `<input type="checkbox|radio">`（`[UI_RAW_CHECKBOX_RADIO]` 强拦截），严禁私造重复 checkbox/radio/switch/range/select/date/tooltip 样式，严禁使用 `accent-color`，严禁在 `ui-controls.css` 之外重复声明 `::-webkit-details-marker` 或 `range` 轨道/滑块伪元素，严禁在业务 CSS 编写未排除 `checkbox/radio/range` 的裸 `input`（含带容器前缀的 `.foo input`）样式；自定义弹窗与图片灯箱统一经 `dialog.js` 的 `createModalBackdrop` / `bindModalBackdropClose`（持久复用遮罩传 `reusable: true`，托管遮罩内的 `[data-modal-close]` 按钮已由全局关闭委托自动接管）与 `openImageLightbox` 接入全局栈顶 `Esc` 与防拖选误关（禁止私写 `._closeModal`（`[UI_RAW_MODAL_CLOSE]` 强拦截）、动态自建未托管 `.modal-backdrop`（`[UI_UNMANAGED_MODAL]` 强拦截）、`Escape` 与裸遮罩 `click`）；高优先级浮层/遮罩/水印层级统一引用 `ui-tokens.css` 的 `--qs-z-*` 令牌，严禁硬编码 `z-index >= 500`（`[CSS_Z_TOKEN_HIGH]` 强拦截）。
   - 严禁原生 `alert` / `confirm` / `prompt`；严禁直调 `localStorage` / `sessionStorage`（统一走 `public/js/core/storage.js`）；严禁绕过 `escapeHtml` 拼接未转义用户输入。
   - 纯图标 / 纯符号按钮必须带中文 `title`（或经 `renderIconBtnHtml` 传 `title`/`tip`）以与 `tooltip.js` 和 `aria-label` 联动（缺失 `title`/`data-qs-tip` 的 `.qs-btn--icon` 静态按钮会被 `npm run check` `[UI_ICON_BTN_TITLE]` 直接拦截）。
   - 样式必须适配全套浅色/护眼/深色底色（使用 CSS 变量 `--surface` / `--line` / `--ink` / `--accent` 等，避免写死纯白/纯黑）。

### 前端 UI 控件选型与覆写速查表
| 场景 | 调用入口 / 类名 | 常用覆写参数 / 钩子 | 是否自动接管 |
|---|---|---|---|
| 通高三段面板 / 二级页签 | `surfaces.js`: `renderPaneHtml` / `renderTabsHtml`（`.qs-pane` / `.qs-tabs`） | `headClass`、`bodyClass`、`dataAttr`、`btnClass` | — |
| 分段切换 / 数据条 / 空状态 | `primitives.js`: `renderSegmentedHtml` / `renderStatStripHtml` / `renderEmptyStateHtml` | `id`、`scrollable`、`dataAttr`、`btnClass`、`wrapAttrs`、`item.btnClass`/`item.attrs`、`tone`、`actionHtml` | — |
| 逐页专属骨架屏与平滑衔接 | `skeleton.js`: `renderRouteSkeletonHtml` / `mountRouteSkeleton` / `mountWithSkeletonTransition` / `applyContentReveal`（`ui-skeleton.css`） | `route`、`params`（含 `immersive` / `examId`）、`delayMs`（默认 60ms 防闪烁）、`minShowMs`、`isStale` | 全站路由切换自动接管 |
| 滑动开关（行内 / 设置行 / 胶囊） | `controls.js`: `renderSwitchHtml`（`.qs-toggle` / `.switch-row` / `.qs-switch-chip`） | `variant` (`inline`/`row`/`chip`)、`size` (`sm`/`md`)、`desc`、`inputClass`、`attrs`、`wrapAttrs`、`renderLabel` | CSS 单源头 |
| 复选框 / 勾选筛选胶囊 | `controls.js`: `renderCheckboxHtml` / `renderCheckChipHtml`（`.qs-check` / `.qs-check-chip`） | `bare`、`size` (`sm`/`md`)、`--qs-check-size`、`inputClass`、`title`、`attrs`、`wrapAttrs`、`renderLabel` | CSS 单源头 |
| 单选组 | `controls.js`: `renderRadioGroupHtml`（`.qs-radio-group`） | `variant` (`list`/`chip`/`seg`)、`size`、`itemClass`、`wrapAttrs`、`renderLabel` | CSS 单源头 |
| 标准按钮 / 纯图标按钮 | `controls.js`: `renderBtnHtml` / `renderIconBtnHtml`（`.qs-btn` / `.qs-btn--icon`） | `variant`、`size`、`icon`、`symbol`、`title`/`tip`（图标按钮必填）、`attrs` | `tooltip.js` 自动接管 |
| 折叠块 | `controls.js`: `renderDisclosureHtml`（`<details>` / `.qs-disclosure`） | `open`、`summaryHtml`、`className`、`attrs` | CSS 自动旋转箭头 |
| 气泡操作菜单 | `menu.js`: `renderActionMenuHtml` + `bindActionMenus` | `align` (`left`/`right`)、`iconOnly`、`variant`、`items`、`signal` | `floating.js` 自动防溢出 |
| 确认 / 表单弹窗 / 标准壳层 / 模态遮罩 / 灯箱 | `dialog.js` & `modal-shell.js`: `openConfirmDialog` / `openFormDialog` / `renderModalShellHtml` / `createModalBackdrop` / `bindModalBackdropClose` / `openImageLightbox` | `size` (`sm`/`md`/`lg`/`xl`)、`maximizable`、`danger`、`threeState`、`fields`、`maxWidth`、`className`、`onClose`、`reusable`（静态持久遮罩）、`signal`（全套支持路由切换自动关闭）；**弹窗内局部刷新须复用已有 `.modal-card` 禁止整卡重写** | `enhanceModalBackdrop` 自动将纯文字关闭升为 `×` 图标键、为中大型弹窗注入全屏放大与双击顶栏全屏、打 `.is-settled` 防重播弹跳；遮罩点击、托管 `[data-modal-close]` 与栈顶 `Esc` 全局收起；灯箱白名单含 `/uploads/`、待办附件与 `/api/docs/asset/` |
| 下拉框 / 日期时间 / 联想输入 / 校验 | 原生 `<select>`、`<input type="date|datetime-local">`、`<input list>`、`<form>` | 跳过接管分别加 `data-native-select` / `data-native-date`；局部样式通过业务类名覆写 `:where(.qs-*-trigger)` | **`native-controls.js` 全站自动接管** |
| 即时提示 / 60ms 悬浮卡 / 搜索联想 | `title` 或 `data-qs-tip`、`hover-card.js` (`attachHoverCard`)、`search-suggest.js` (`attachSearchSuggest`) | 末尾 `(快捷键)` 自动渲染 `<kbd>`；`width`、`delayMs`、`placement`、`align`、`className`、`getItems`、`minWidth`、`signal` | `tooltip.js` 自动剥离原生 `title`；`.qs-hover-card` 单源头样式 |
| 自定义弹出层定位与收起 | `floating.js`: `computeFloatingPos` + `bindFloatingDismiss` + `applyFloatingMotion` | `placement` (`bottom`/`top`/`left`/`right`)、`align`、`gap`、`pad`、`maxHeight`、`isSamePopover`、`onResize`、`signal` | 统一 `qs:popover-open` 互斥与方向原点 |
| 全站微动效与竞态安全进退场 | `motion.js`: `showAnimated` / `animateOutAndHide` / `animateOutAndRemove` / `triggerOneShotAnimation` / `applyFloatingMotion`（`ui-tokens.css` + `motion.css`） | `leavingClass`、`timeoutMs`、`clearClasses`、`distance`、`onDone`；静态弹窗可直接用 `dialog.js` `openStaticModal` / `closeStaticModal` | 仅动 GPU 合成层、可随时打断、无障碍降级同步完成；`initTabMotionEnhancer` 经 `native-controls.js` 自动挂载 |
| 新增原生控件接管器 | `control-enhancer.js`: `createControlObserver` + `syncTriggerCommon` + `bindNativeProxyEvents` + `createTriggerCleanup` | `match`、`enhance`、`attributeFilter`、`styleKeys`、`canOpen`、`onFormReset` | 经 `native-controls.js` 挂载 |

4. **交付前 UI 专项自检**：确认无新增浏览器原生控件残留、无业务代码手写 `<input type="checkbox|radio">`、纯图标/纯符号按钮均带中文 `title`/`tip`、自定义弹窗均走 `createModalBackdrop`/`bindModalBackdropClose` 托管、浮层与表单控件均复用上述单源头模块而非重复造轮子；新增微动效仅引用 `--qs-dur-*` / `--ease-*` 令牌与 `motion.js` 原语（只动合成层、不阻塞快捷键、完整降级 `prefers-reduced-motion`）。
5. **E2E 关键 DOM 契约**：修改题库中心、个人中心、学习统计、组织与会话管理页面时，保留 `docs/ARCHITECTURE.md` 中列出的 E2E 核心选择器。

## 3. 结构上限、使用手册与更新日志
- 单个源码/CSS 文件**严禁超过 500 行**（接近 450 行即应主动拆分子模块）；单函数尽量 `≤ 50` 行、嵌套 `≤ 3` 层。
- **使用手册与内置文档中心同步（必做）**：凡新增产品功能、交互入口、管理治理能力或核心行为变更，**必须按三级角色隔离同步更新**：
  - 内置三栏使用文档中心 `docs/manual/` 对应章节（学员功能写 `getting-started/` 或 `user/`，分级管理写 `admin/org-and-users.md` / `exam-governance.md`，超管功能写 `admin/banks-and-import.md` / `security-center.md` / `system-and-ops.md`，架构或核心表变更同步 `docs/ARCHITECTURE.md` / `docs/manual/architecture/`），并同步更新 `docs/manual/manifest.json` 对应页面的 `summary`；
  - 同步补充 `docs/USER_GUIDE.md` 对应小节，确保站内使用文档与仓库手册描述一致，严禁把超管/后台内部功能泄露进 `public` 公开章节。
- 每次功能新增、体验优化或问题修复**必须按双日志物理分离规范同步更新**（详见 [docs/RELEASE_LIFECYCLE.md](../../../docs/RELEASE_LIFECYCLE.md)）：
  - 使用东八区精确到秒时间戳 `TZ=Asia/Shanghai date "+%Y-%m-%d %H:%M:%S"`；
  - **根目录 `CHANGELOG.md`（纯净用户版）**：仅当改动对普通学员/访客可感知时写入，必须用简洁自然的人话说明功能与体验变化，**严禁出现源码文件名、函数名、CSS 类名、API 路径、像素参数、后台运维细节或 `SQLite` 字样**，同类连续微调合并为 1 条；
  - **`docs/CHANGELOG_ADMIN.md`（管理员与运维详版）**：完整记录管理后台、安全治理、性能压测、工程架构与排障细节（纯后台条目保留 `[仅管理]` 标记供弹窗高亮徽标）；纯后台/内部重构仅写此文件，不写入根目录 `CHANGELOG.md`。

## 4. 交付前强制验证闭环
新增后端接口或核心状态逻辑时，必须在 `tests/` 补充对应回归测试，然后按序执行并全部通过：
```bash
npm run check
NODE_ENV=test npm test
npm run e2e
```
