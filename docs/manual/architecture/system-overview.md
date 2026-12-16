# 分层架构、数据模型与不变量

> [!IMPORTANT]
> 本章为 **超级管理员专属内部技术文档**，沉淀 QuizSprint 的工程结构、运行边界与数据一致性不变量，供维护与二次开发对照（版本阶段与发布规范详见仓库 `docs/RELEASE_LIFECYCLE.md`）。

## 零构建全栈技术栈

- **运行环境**：Node.js `^22.13.0 || >=24.0.0`（原生内置嵌入式存储引擎 + 零打包前端原生 ES Modules SPA）；
- **时间唯一基准**：全站前后端业务时间统一通过 `lib/core/shanghai-time.mjs` 与 `public/js/core/shanghai-time.js` 按 **东八区（`Asia/Shanghai` / `UTC+08:00`）** 换算；
- **全仓质量门禁**：`npm run check`（`scripts/check-repo.mjs`）递归强制校验全部源码语法、相对导入零断链、单文件 `≤ 500` 行上限、9 处版本号同步、204 条后端路由与 `route-catalog.mjs` 1:1 双射、文档内链真实性及更新日志脱敏。

## 后端四层分层结构（11 路由模块 / 204 条接口 / 24 张数据表）

| 层级 | 目录 | 核心职责 |
| --- | --- | --- |
| **启动装配层** | `server.mjs` | HTTP 安全管道、请求超时、反代头校验、静态 ETag 缓存与优雅退出 |
| **核心底座层** | `lib/core/` | 数据库 WAL 连接与热恢复、声明式微型路由 `router.mjs`、共享鉴权中间件 `route-guards.mjs`、CSRF/限流/安全头 `http-guard.mjs` |
| **声明式路由层** | `lib/routes/` | 11 个业务模块（`legacy / org / extra / stats / aiExam / exam / security / site / docs / adminCrud / core`）统一经 `lib/routes/index.mjs` 挂载，并与 `route-catalog.mjs` 1:1 双射 |
| **存储与服务层** | `lib/stores/` & `lib/services/` | 24 张持久化存储表（含 `watermark_traces` 隐形盲水印溯源表）、认证/2FA/组织作用域鉴权、AI 代理与 Webhook 出站 SSRF 安全绑定、文档解析、学情聚合、盲水印溯源与原子备份调度 |

## 前端轻内核与单源头设计系统（15 个懒加载视图）

::shot[docs-portal|零构建前端单源头设计系统实拍（内置三栏交互式文档中心）：全局令牌自动联动 18 套双色主题]

- **按需动态懒加载**：`public/js/core/route-registry.js` 集中注册全站 **15 个视图**（`banks / practice / exams / search / learning / stats / ranking / account / about / docs / manage / import / users / security / system`），普通学员进入首页不会预下载管理后台或交互实验画布代码；
- **统一卸载生命周期**：每个视图入口首行必须调用 `mountViewScope("<name>")` 获取 `{ signal, onCleanup }`，所有事件监听传 `{ signal }`，异步回调前校验 `signal.aborted`，彻底杜绝切页竞态与内存泄漏；
- **单源头组件与令牌**：样式遵循 `ui-tokens.css → ui-kit.css / ui-surfaces.css → themes.css`，前端本地存储统一收口于 `public/js/core/storage.js`。

## 五大核心数据级联清理不变量

任何涉及实体删除、移动或恢复的写入操作，必须严格维护以下不变量（均已由 119+ 项自动化回归测试覆盖）：

1. **删除组织节点**：拦截被定向考试直接引用的节点防悬空；允许删除时级联清理下级管理员绑定、停用关联邀请码、清理失效分级 API Key 及对应组织级功能策略覆写；
2. **删除 / 移动 / 智能去重试题**：同步级联清理 `user_progress` 中的孤儿题目引用与高频错题统计，防止学习统计出现幽灵题号；
3. **单删 / 批量删除账号**：立即吊销其全部在线会话与令牌，同步清理进行中的考场会话、组织管理员任命与未读更新记录；
4. **删除 / 清空考试交卷**：同步清理对应活跃考场会话与单端租约记录，允许受影响学员重新合规入场；
5. **数据库原子热恢复**：先校验并原子暂存附件与主库、保留 `pre-restore.db` 应急快照、执行恢复后自动补齐新增迁移表与东八区时间修正，并全量吊销旧会话令牌防越权延续。
