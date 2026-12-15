# QuizSprint 系统架构与数据模型速查（AI / 开发者地图）

> 本文件是高频开发与 AI 协作的浓缩参考地图；开发纪律与强制门禁见 [AGENTS.md](../AGENTS.md)。

## 1. 运行时与零构建架构
- **后端**：Node.js `^22.13.0 || >=24.0.0` 原生 HTTP 服务 + 内置 `node:sqlite`（WAL 模式 + 并发 PRAGMA 调优，文档和表格解析使用 `mammoth` / `xlsx`，应用出站请求使用 `undici` 绑定已验证的连接地址）。
- **前端**：原生 ES Modules 单页应用（零打包），16 个视图经由 `public/js/core/route-registry.js` 的 `VIEW_LOADERS` 按需动态 `import()`；静态资源由 `lib/core/static-server.mjs` 提供弱 `ETag` + `Cache-Control: no-cache` + `304 Not Modified` 协商缓存。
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
| `lib/core/` | 基础设施底座（其中 `route-guards.mjs` 为路由鉴权适配薄层） | `db.mjs`, `db-legacy-migrate.mjs`, `router.mjs`, `route-guards.mjs`, `http-guard.mjs`, `static-server.mjs`, `shanghai-time.mjs`, `version.mjs`, `error-tracker.mjs`, `fs-utils.mjs`, `load-env.mjs` |
| `lib/routes/` | 全部声明式 HTTP 路由（须与 `route-catalog.mjs` 1:1 双射） | `index.mjs`, `route-catalog.mjs`, `core-routes.mjs`, `extra-routes.mjs`, `stats-routes.mjs`, `exam-routes.mjs`, `ai-exam-routes.mjs`, `org-routes.mjs`, `security-routes.mjs`, `device-profile-routes.mjs`, `telemetry-routes.mjs`, `site-routes.mjs`, `todo-routes.mjs`, `message-routes.mjs`, `docs-routes.mjs`, `admin-crud-routes.mjs`, `legacy-routes.mjs` |
| `lib/stores/` | 数据持久化、Schema 与事务封装 | `store.mjs`, `store-ops.mjs`, `question-record.mjs`, `user-store.mjs`, `user-batch.mjs`, `user-eggs.mjs`, `exam-store.mjs`, `org-store.mjs`, `org-schema.mjs`, `site-store.mjs`, `todo-store.mjs`, `todo-markdown.mjs`, `todo-meta-store.mjs`, `todo-assets.mjs`, `session-store.mjs`, `security-schema.mjs`, `device-profile-store.mjs`, `scoped-key-store.mjs`, `feedback-store.mjs`, `learning-crud.mjs`, `message-store.mjs` |
| `lib/services/` | 认证、权限计算、安全风控、AI、文档解析与运维（解析/判分复用同构引擎 `public/exam-parse.js`） | `auth.mjs`, `org-auth.mjs`, `security-guard.mjs`, `security-policy.mjs`, `security-ops.mjs`, `exam-security.mjs`, `exam-analytics.mjs`, `stats-detail.mjs`, `ai.mjs`, `todo-extras.mjs`, `doc-import.mjs`, `ip-intel.mjs`, `device-telemetry.mjs`, `device-intel.mjs`, `client-rum.mjs`, `client-rum-diagnose.mjs`, `totp.mjs`, `audit.mjs`, `login-log.mjs`, `auto-backup.mjs`, `db-restore.mjs`, `system-updater.mjs` |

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
  - `http.js`（`apiRequest`、会话范围内的 SWR 分级内存缓存、顶栏加载条、`showToast`、`escapeHtml`）。账号或管理范围切换后取消旧读取，凭据变更通知同源标签页刷新。离线缓存仅保存静态资源，会话保护的附件响应禁止缓存。
  - `progress-sync.js`（云端会话、全局设置、本地 AI 配置、刷题进度防抖云同步队列）
  - `storage.js`（全站唯一允许触碰 `localStorage` / `sessionStorage` 的安全封装层）
  - `store.js`（全局状态与正式离场路由守卫 `setBeforeLeaveGuard`）
  - `view-host.js`（`mountViewScope`：切换路由自动 `AbortController.abort()` 并执行 `onCleanup`）
  - `client-rum.js`（全站静默 JS/Promise/资源异常捕获与 TTFB/FCP/LCP/API 耗时无感上报）
- **组件层 `public/js/ui/`**：`surfaces.js`（`qs-pane` / `qs-tabs`）、`primitives.js`（`qs-seg`）、`menu.js`（`bindActionMenus`）、`hover-card.js`（60ms 极速悬浮详情卡）、`ticker.js`（跑马灯）、`dialog.js`、`icons.js`、`nice-select.js`、`markdown.js`、`org-picker.js`。
- **样式层叠顺序**：`main.css` → `ui-tokens.css` → `ui-kit.css` → `ui-surfaces.css` → `layout.css` / `views.css` / 业务模块样式（含 `admin.css` / `system.css`）→ `themes.css`（18 套双色主题 + 360° 环形色轮）→ `appearance-drawer.css` / `motion.css` / `stats.css` / `security.css` / `org-graph.css` / `easter.css` / `about.css` / `docs.css` → `mobile.css`（始终位于层叠最末以保证窄屏覆写生效）。

## 6. E2E 回归强依赖 DOM 契约（`scripts/e2e-smoke.mjs`）
修改相关页面时严禁破坏以下选择器与行为：
- 题库中心顶部公告与考场跳转：`#banks-upcoming-exams #banks-go-exams`
- 安全中心在线会话面板：`.js-sec-tab[data-tab='sessions']`、`#ses-tbody .js-ses-open-group`、`.js-sg-kick`、`.js-sg-close`、`.js-ses-mode[data-mode='flat']`
- 组织层级切换：`.js-org-lvl`
- 系统维护切换路由：`#sys-refresh-btn` 的延迟响应不能覆盖新的 `#about-open-log` 视图。
- 个人中心彩蛋图鉴入口：`#acct-open-eggs`
- 学习统计页签：`.stats-tab-btn`
