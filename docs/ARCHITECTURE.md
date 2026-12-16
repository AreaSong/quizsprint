# QuizSprint 系统架构与数据模型速查（AI / 开发者地图）

> 本文件是高频开发与 AI 协作的浓缩参考地图；开发纪律与强制门禁见 [AGENTS.md](../AGENTS.md)。

## 1. 运行时与零构建架构
- **后端**：Node.js `^22.13.0 || >=24.0.0` 原生 HTTP 服务 + 内置 `node:sqlite`（WAL 模式 + 并发 PRAGMA 调优，文档和表格解析使用 `mammoth` / `xlsx`，应用出站请求使用 `undici` 绑定已验证的连接地址）。
- **前端**：原生 ES Modules 单页应用（零打包），17 个视图经由 `public/js/core/route-registry.js` 的 `VIEW_LOADERS` 按需动态 `import()`；首屏经 `theme-boot.js`（内容哈希 `immutable` 缓存）0ms 壳层预同步与早于模块下载的预挂载骨架 + `GET /api/bootstrap` 单次精简聚合启动（完整历史更新日志按需走 `GET /api/site/changelog`）+ `public/js/ui/skeleton.js` 逐页专属骨架屏平滑衔接；静态资源由 `lib/core/static-server.mjs` + `lib/core/static-cache.mjs` 提供 320 项 LRU 内存压缩缓存、核心模块 `<link rel="modulepreload">` 自动注入与弱 `ETag` + `304 Not Modified` 协商缓存。
- **时间基准**：前后端统一东八区 `UTC+08:00`（`lib/core/shanghai-time.mjs` / `public/js/core/shanghai-time.js`）。

## 2. 后端请求管道与分层（`server.mjs` + `lib/`）

```text
HTTP Request
  → createRequestId + resolveCorsHeaders + attachRequestLogger
  → OPTIONS 204 短路
  → enforceRequestSecurity (IP 黑白名单 / 限流 / 维护模式 / 跨源写请求 CSRF / Bot 防护)
  → mustChangePassword 强制改密门禁（放行白名单 FORCE_PWD_ALLOW）
  → lib/routes/index.mjs 的 handleLegacyRoutes（油猴旧版兼容路由 /banks /questions /search /probe /export）
  → /api/* & /health → lib/routes/index.mjs
      ├── org-routes.mjs          (四级组织树与分级 API Key)
      ├── extra-routes.mjs        (用户账号/进度/彩蛋/导入导出/系统更新/科目)
      ├── stats-routes.mjs        (多维学情/学习时长/学习资产 CRUD/排行榜)
      ├── ai-exam-routes.mjs      (AI 解析/流式对话/考场会话/批量用户操作)
      ├── exam-routes.mjs         (考试 CRUD/交卷/成绩与阅卷)
      ├── security-routes.mjs     (安全策略/IP 规则/会话治理/邀请码/2FA)
      ├── device-profile-routes.mjs (设备机型档案库/AI 研判模板/批量导入与签名同步/按设备聚合)
      ├── telemetry-routes.mjs    (前端静默错误与性能 RUM 遥测上报与超管监控看板)
      ├── site-routes.mjs         (站点配置/4 级多通告/首装向导/反馈/审计/备份还原/路由清单)
      ├── todo-routes.mjs         (超管项目规划中台全套 CRUD/批量/评论/洞察/AI/GitHub 联动与公开脱敏路线图投票)
      ├── message-routes.mjs      (站内系统通知、定向发信、同学私信与考场静默锁/拉黑治理)
      ├── docs-routes.mjs         (内置三栏使用文档树、正文与深浅双主题配图三级权限隔离)
      ├── admin-crud-routes.mjs   (个人资料头像/用户状态与进度管理/库热恢复)
      └── core-routes.mjs         (/health, /api/auth/*, /api/search, /api/banks/* 题库题目 CRUD)
  → /uploads/* (受访客门禁约束) → static-server.mjs
  → /* 静态资源与 SPA index.html 回退 → static-server.mjs
```

容器与重启轮询使用 `/health?probe=1` 检测进程是否可响应。常规 `/health` 保留兼容的题库和试题总数字段。

AI 和安全 Webhook 共用 `lib/services/outbound-http.mjs` 执行地址校验和绑定。HTTP 主机名仍用于 HTTPS 证书校验，出站请求不跟随重定向。

### 四层目录职责
| 目录 | 职责 | 典型模块 |
|---|---|---|
| `lib/core/` | 基础设施底座（其中 `route-guards.mjs` 为路由鉴权适配薄层） | `db.mjs`, `db-legacy-migrate.mjs`, `router.mjs`, `route-guards.mjs`, `http-guard.mjs`, `http-etag.mjs`, `static-server.mjs`, `static-cache.mjs`, `shanghai-time.mjs`, `version.mjs`, `error-tracker.mjs`, `fs-utils.mjs`, `load-env.mjs` |
| `lib/routes/` | 全部声明式 HTTP 路由（须与 `route-catalog.mjs` 1:1 双射） | `index.mjs`, `route-catalog.mjs`, `core-routes.mjs`, `extra-routes.mjs`, `stats-routes.mjs`, `exam-routes.mjs`, `ai-exam-routes.mjs`, `org-routes.mjs`, `security-routes.mjs`, `device-profile-routes.mjs`, `telemetry-routes.mjs`, `site-routes.mjs`, `todo-routes.mjs`, `message-routes.mjs`, `docs-routes.mjs`, `admin-crud-routes.mjs`, `legacy-routes.mjs` |
| `lib/stores/` | 数据持久化、Schema 与事务封装 | `store.mjs`, `store-ops.mjs`, `question-record.mjs`, `user-store.mjs`, `user-batch.mjs`, `user-eggs.mjs`, `exam-store.mjs`, `exam-list.mjs`, `org-store.mjs`, `org-schema.mjs`, `site-store.mjs`, `todo-store.mjs`, `todo-markdown.mjs`, `todo-meta-store.mjs`, `todo-assets.mjs`, `session-store.mjs`, `security-schema.mjs`, `device-profile-store.mjs`, `scoped-key-store.mjs`, `feedback-store.mjs`, `learning-crud.mjs`, `message-store.mjs` |
| `lib/services/` | 认证、权限计算、安全风控、AI、文档解析与运维（解析/判分复用同构引擎 `public/exam-parse.js`） | `auth.mjs`, `bootstrap.mjs`, `org-auth.mjs`, `security-guard.mjs`, `security-policy.mjs`, `security-ops.mjs`, `exam-security.mjs`, `exam-analytics.mjs`, `stats-detail.mjs`, `ai.mjs`, `todo-extras.mjs`, `doc-import.mjs`, `ip-intel.mjs`, `device-telemetry.mjs`, `device-intel.mjs`, `client-rum.mjs`, `client-rum-diagnose.mjs`, `totp.mjs`, `audit.mjs`, `login-log.mjs`, `auto-backup.mjs`, `db-restore.mjs`, `system-updater.mjs` |

## 3. 核心数据表清单与级联清理不变量
- **题库与内容**：`subjects`、`banks`、`questions`（支持 0~9 共 10 种题型，含实操答案图分离与交互实验脱敏）。
- **用户与学情**：`users`、`user_progress`（`study_seconds` 独立列防覆盖）、`user_daily_stats`、`question_wrong_stats`。
- **在线考试与隐形盲水印**：`exams`、`exam_sessions`（防作弊开考会话/单端租约/切屏/超时）、`exam_submissions`、`watermark_traces`（48px 隐形数字盲水印溯源档案）。
- **组织与分级权限**：`org_units`（4 级树：学院/专业/年级/班级）、`org_managers`（多对多兼管）、`scoped_api_keys`、`api_key_audit_logs`。
- **安全与会话**：`user_sessions`（支持即时吊销/踢下线与异步硬件回填）、`user_trusted_devices`、`device_profiles`（终端机型研判档案与双级硬件签名）、`invite_codes`、`ip_rules`、`ip_geo_cache`、`security_events`、`login_logs`、`audit_logs`。
- **站点、消息与反馈**：`kv_store`（站点配置、内容更新动态、项目待办覆写、已读游标、自动备份配置、安全策略等 JSON 键值）、`user_feedback`、`user_messages`、`user_message_blocks`。

### 必须维持的数据级联不变量
1. 删题库 / 删题 / 跨库移动 / 智能去重 → 同步清理 `user_progress` 孤儿题号与 `question_wrong_stats`。
2. 删用户 / 批量删用户 → 同步清理 `user_sessions`、`exam_sessions`、`org_managers`、`user_progress` 与未读公告记录。
3. 删组织节点 → 同步解绑学员归属、停用关联 `invite_codes` 并清理失效 `scoped_api_keys`。
4. 删考试或清空交卷 → 同步清理关联 `exam_sessions`。
5. 改密 / 重置密码 / 冻结账号 → 即时吊销对应会话（`revokeOtherUserSessions` / `kickUserSessions`）。

`.qsbak` 热恢复在数据目录中暂存改动附件及其旧版本。数据库事务提交时写入附件恢复标记，启动阶段按标记决定保留提交结果或恢复旧附件。定时备份状态独立保存，恢复旧快照时保留当前实例的备份告警。隔离演练、恢复与回滚流程见 [运维手册](./OPERATIONS.md)。

## 4. 权限角色与共享中间件（`lib/core/route-guards.mjs`）
| 角色 / 凭据 | 解析入口 | 典型路由中间件 |
|---|---|---|
| 访客 | `getSiteConfig().allowGuestBrowse` | `requireGuestMw` |
| 已登录普通学员 / 管理员 | Cookie `as_qb_user` + `user_sessions` 活性校验 | `requireLoggedInUser` / `requireLoggedInMw` |
| 分级组织管理员 / 分级 API Key | `getActorContext`（计算 `manageableSet` 与 `strictDescSet`） | `requireOrgActorMw` + `guardScopedUser` / `guardScopedExam` |
| 超级管理员 / 全局 `X-API-Key` | `isAdminRequest`（管理员账号、口令会话或全局 API Key） | `requireSuperAdminMw` |

## 5. 前端运行内核与分层（`public/js/` + `public/css/`）
- **核心入口**：`public/js/app.js`（Hash 路由 + 动态 `import()` 懒加载 + `routeRenderSeq` 竞态防抖）、`public/js/api.js`（薄门面 re-export）。
- **内核层 `public/js/core/`**：
  - `http.js`（`apiRequest`、`primeApiCache`、会话范围内的 SWR 分级内存缓存、顶栏加载条、`showToast`、`escapeHtml`）。账号或管理范围切换后取消旧读取，凭据变更通知同源标签页刷新。离线缓存仅保存静态资源，会话保护的附件响应禁止缓存。
  - `bootstrap-client.js`（单次 `/api/bootstrap` 聚合启动协调、SWR 预热与 `as_qb_v2_shell_hint` 壳层预同步）
  - `progress-sync.js`（云端会话、全局设置、本地 AI 配置、刷题进度防抖云同步队列）
  - `storage.js`（全站唯一允许触碰 `localStorage` / `sessionStorage` 的安全封装层）
  - `store.js`（全局状态与正式离场路由守卫 `setBeforeLeaveGuard`）
  - `route-registry.js` / `router-helper.js`（17 个懒加载视图注册表与 Hash 参数编解码）
  - `view-host.js`（`mountViewScope`：切换路由自动 `AbortController.abort()` 并执行 `onCleanup`）
  - `client-rum.js` / `client-telemetry.js` / `client-hardware.js` / `blind-watermark.js` / `session-heartbeat.js`（静默异常与性能 RUM 上报、设备硬件特征、明暗防泄密水印与会话心跳）
- **组件层 `public/js/ui/`**：由浮层/接管原语、声明式控件原语与全局自动接管器三层构成（详见下方 5.1 节）。
- **样式层叠顺序**（由 `scripts/repo-ui-checks.mjs` 的 `[UI_CSS_LOAD_ORDER]` 强校验）：`main.css` → `ui-tokens.css` → `ui-kit.css` → `ui-surfaces.css` → `ui-controls.css` → `ui-popovers.css` → `ui-skeleton.css` → `search-suggest.css` → `layout.css` / `views.css` / 业务模块样式（`subjects.css` / `practice-extra.css` / `se-lab.css` / `admin.css` / `system.css` / `appearance-drawer.css` / `motion.css` / `stats.css` / `security.css` / `device-profiles.css` / `security-ops.css` / `org-graph.css` / `easter.css` / `about.css` / `docs.css` / `todo-float.css` / `todo-workspace.css`）→ `themes.css`（18 套双色主题 + 360° 环形色轮）→ `mobile.css` → `mobile-views.css`（始终位于层叠最末以保证窄屏覆写生效）。

### 5.1 前端单源头 UI 控件底座与接管机制

```text
public/js/app.js 启动
  → initNativeControlEnhancers() [native-controls.js]
      ├── nice-select.js        ──┐
      ├── date-picker.js        ──┼── 复用 control-enhancer.js（样式/无障碍同步、原型劫持、MutationObserver）
      ├── datalist-enhance.js   ──┘     + floating.js（visualViewport 防溢出定位、自动翻转、统一收起/互斥）
      ├── tooltip.js            ──── 复用 floating.js + motion.js（剥离原生 title、自动回填 aria-label、禁用态坐标命中与方向淡入淡出）
      ├── form-validation.js    ──── 捕获 invalid、中文提示、自动展开 <details> 与触发器聚焦红框轻抖
      └── motion.js             ──── 挂载 initTabMotionEnhancer（零 DOM 污染的 GPU 页签滑移指示）与全站竞态安全进退场原语

业务视图按需调用（零重复手写，支持经 `public/js/ui/index.js` 统一聚合导入）：
  ├── surfaces.js   (qs-pane / qs-tabs / notifyPopoverOpen / onOtherPopoverOpen)
  ├── primitives.js (qs-seg / qs-stat-strip / empty-state)
  ├── controls.js   (Switch / Checkbox / CheckChip / RadioGroup / Btn / IconBtn / Disclosure)
  ├── menu.js / dialog.js (含 createModalBackdrop / bindModalBackdropClose) / hover-card.js / search-suggest.js / ticker.js / org-picker.js / markdown.js
  └── 样式单源头：ui-tokens.css (含 --qs-z-* 层级阶梯) → ui-kit.css → ui-surfaces.css → ui-controls.css → ui-popovers.css
```

| 层级 | 模块 / 样式文件 | 核心职责 | 可覆写 / 扩展约定 |
|---|---|---|---|
| 浮层定位原语 | `public/js/ui/floating.js` | `getViewportRect`、`computeFloatingPos`、`bindFloatingDismiss`、`applyFloatingMotion` | `placement`/`align`/`gap`/`pad`/`maxHeight`/`flipRequireFit`/`isSamePopover`/`onResize`/`onScroll`/`signal` |
| 微动效原语 | `public/js/ui/motion.js` + `public/css/motion.css` | `prefersReducedMotion`、`resolveFloatingMotionVars`、`applyFloatingMotion`、`resolveTabSlideMetrics`、`cancelPendingMotion`、`showAnimated`、`animateOutAndHide`、`animateOutAndRemove`、`triggerOneShotAnimation`、`initTabMotionEnhancer` | 时长令牌 `--qs-dur-instant(90ms)/fast(140ms)/base(200ms)/slow(280ms)` 与缓动 `--ease-smooth/out-expo/soft/spring`；严格仅动 GPU 合成层、不阻塞高频快捷键、自动降级 `prefers-reduced-motion: reduce` 与外观「精简动效」开关（`html[data-reduced-motion="1"]`） |
| 控件接管底座 | `public/js/ui/control-enhancer.js` | `syncTriggerCommon`、`hideNativeControl`、`ensureTriggerMounted`、`bindNativeProxyEvents`、`createTriggerCleanup`、`patchPrototypeProperty`、`createControlObserver` | `match`/`enhance`/`attributeFilter`/`styleKeys`/`canOpen`/`onMutations`/`onFormReset` |
| 声明式控件原语 | `public/js/ui/controls.js` | `renderSwitchHtml`、`renderCheckboxHtml`、`renderCheckChipHtml`、`renderRadioGroupHtml`、`renderBtnHtml`、`renderIconBtnHtml`、`renderDisclosureHtml`、`buildHtmlAttrs` | `variant`/`size`/`className`/`inputClass`/`attrs`/`wrapAttrs`/`renderLabel`；图标按钮强校验 `title`/`tip` |
| 容器与展示原语 | `surfaces.js`、`primitives.js`、`skeleton.js`、`menu.js`、`dialog.js`、`ticker.js`、`icons.js`（及全量聚合出口 `index.js`） | 三段面板、页签、分段条、数据条、逐页专属骨架屏与平滑衔接、气泡菜单、模态确认/表单弹窗、`createModalBackdrop`/`bindModalBackdropClose`、`openImageLightbox`、跑马灯、SVG 图标（`index.js` 同步聚合导出 Markdown/QR/日期/联想/校验纯函数） | 通过 `className`、`variant`、`size`、`items`、`onClose`、`signal` 按需覆写 |
| 全局自动接管器 | `native-controls.js` 挂载 `nice-select.js`、`date-picker.js`（纯算法拆至 `date-picker-utils.js`）、`datalist-enhance.js`、`tooltip.js`、`form-validation.js` | 自动消除浏览器原生 select/date/datalist/title/校验气泡差异，保持原生 DOM 与事件 100% 兼容 | `data-native-select` / `data-native-date` 跳过接管；`data-qs-tip` 自定义提示 |
| 静态防退化门禁 | `scripts/repo-ui-checks.mjs`（接入 `npm run check`，11 道零误报护栏） | 自动拦截 `accent-color`、业务 CSS 重复 `appearance: none` 复选/单选、重复 `range` 轨道/滑块伪元素（`[CSS_DUPLICATE_RANGE]`）、重复 `::-webkit-details-marker`、未排除非文本控件的裸 `input`（含带容器前缀的 `.foo input`）、样式表层叠顺序错乱或遗漏 `ui-*.css` 引入、缺失 `title`/`data-qs-tip` 的 `.qs-btn--icon` 按钮、`controls.js` 之外手写 `<input type="checkbox\|radio">`（`[UI_RAW_CHECKBOX_RADIO]`）、`dialog.js` 之外私写 `._closeModal =`（`[UI_RAW_MODAL_CLOSE]`）、动态创建未托管 `.modal-backdrop`（`[UI_UNMANAGED_MODAL]`），以及 `ui-tokens.css` 之外硬编码 `z-index >= 500` 魔数（`[CSS_Z_TOKEN_HIGH]`） | `controls.js` / `menu.js` / `dialog.js` / `ui-tokens.css` 单源头模块分别豁免对应规则，其余前端视图与实验模块零豁免强制校验 |
| 交互增强组件 | `hover-card.js`（样式收口至 `.qs-hover-card`）、`search-suggest.js`（含触屏指针防 `blur` 抢关保护）、`org-picker.js`（多选树重复挂载自动防重监听）、`markdown.js`、`qrcode-svg.js` | 60ms 悬浮详情卡（支持 `placement`/`align`/`className` 覆写）、Spotlight 联想搜索、四级组织筛选树、安全 Markdown/数学公式、二维码 SVG | 均支持 `signal` 随视图销毁自动清理 |
| 基础样式底座 | `ui-tokens.css` + `ui-controls.css` + `ui-popovers.css` | 几何/密度/`--qs-z-*` 层级阶梯 + checkbox/radio/switch/check-chip/range/details/autofill/invalid + select/date/dl/hover-card/tooltip 浮层 | 基础控件用 `:where(...)` 低权重与 `--qs-check-size` 变量；层级令牌 `menu(54) < popover-panel(960) < lock(980) < modal(1000) < lightbox(1200) < menu-fixed(1315) < select(1320) < picker(1325) < hover-card(1350) < suggest(1380) < tooltip(1420) < toast(1450) < watermark(9990/9995)` |

## 6. E2E 回归强依赖 DOM 契约（`scripts/e2e-smoke.mjs`）
修改相关页面时严禁破坏以下选择器与行为：
- 题库中心顶部公告与考场跳转：`#banks-upcoming-exams #banks-go-exams`
- 安全中心在线会话面板：`.js-sec-tab[data-tab='sessions']`、`#ses-tbody .js-ses-open-group`、`.js-sg-kick`、`.js-sg-close`、`.js-ses-mode[data-mode='flat']`
- 组织层级切换：`.js-org-lvl`
- 系统维护切换路由：`#sys-refresh-btn` 的延迟响应不能覆盖新的 `#about-open-log` 视图。
- 个人中心彩蛋图鉴入口：`#acct-open-eggs`
- 学习统计页签：`.stats-tab-btn`
