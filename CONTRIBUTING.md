# 参与贡献（Contributing to QuizSprint）

感谢你关注并为 **QuizSprint** 贡献代码、文档或建议！本项目定位为**零构建、轻依赖、高可用、面向长期演进的自托管在线刷题与防作弊考试平台**。

---

## 1. 快速了解项目规范与架构

在动手修改前，请先阅读以下三份核心文档：
1. [AGENTS.md](./AGENTS.md) — 全局工程规范、分层开发蓝图与强制门禁
2. [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — 请求管道、23 张数据表级联不变量、权限矩阵与 E2E DOM 契约
3. [docs/USER_GUIDE.md](./docs/USER_GUIDE.md) — 全角色功能说明与部署文档

---

## 2. 本地开发环境准备

环境要求：**Node.js 22.13.0 及以上的 22.x，或 Node.js 24.0.0 及以上**。推荐 Node.js 24 LTS。

```bash
git clone <仓库地址> quizsprint && cd quizsprint
npm ci

# 安装仓库受控 pre-commit 钩子（提交前自动执行 npm run check）
npm run hooks:install

# 启动本地开发服务（默认 http://127.0.0.1:8787）
npm start
```

运行时依赖由 `package-lock.json` 锁定。Excel 依赖的安装源是 SheetJS 官方 CDN，构建机需要能访问 `cdn.sheetjs.com`。

---

## 3. 核心工程红线（自动化门禁强制校验）

向本仓库提交的代码必须满足以下约束。静态门禁见 [scripts/check-repo.mjs](./scripts/check-repo.mjs)，运行行为由单测和浏览器回归覆盖。

- **四层后端架构**：`server.mjs`（纯启动装配）→ `lib/core/`（基础设施）→ `lib/routes/`（全部声明式 `createRouter()` + `route-guards.mjs`）→ `lib/stores/`（Schema/事务）→ `lib/services/`（业务逻辑）。禁止手写 `if (method === ...)` 路由分发，静态子路径必须注册在 `:param` 之前。
- **前端轻内核与零泄漏**：页面模块放 `public/js/views/<domain>/` 并于 `public/js/app.js` 懒加载；视图入口必须捕获 `mountViewScope("<name>")` 的 `{ signal, onCleanup }` 并在异步返回后校验 `signal.aborted`；浏览器存储统一经由 `public/js/core/storage.js`；禁止原生 `alert` / `confirm` / `prompt`。
- **单源头 UI 设计系统**：新控件优先复用 `public/css/ui-tokens.css`、`ui-kit.css`、`ui-surfaces.css` 与 `public/js/ui/`；深色适配统一使用 `:root[data-color-scheme="dark"]` 与语义变量，禁止引用未定义 CSS 变量。
- **统一东八区时间（UTC+08:00）**：前后端业务与展示时间统一使用 `lib/core/shanghai-time.mjs` 与 `public/js/core/shanghai-time.js`。
- **文件规模上限**：单个源码/CSS 文件严格 `≤ 500` 行，单函数尽量 `≤ 50` 行、嵌套 `≤ 3` 层。
- **更新日志同步**：每次功能新增、问题修复或运维变更需同步更新 [CHANGELOG.md](./CHANGELOG.md)（精确到秒东八区时间戳；管理后台/安全运维/底层架构条目加 `[仅管理]` 标记；禁止出现内部数据库引擎或表字段名）。
- **版本升级**：统一通过 `npm run version:bump -- <x.y.z>` 同步全站 9 处版本号，禁止手工逐个修改。

---

## 4. 提交 Pull Request 前的强制验证

在发起 PR 前，请确保在本地完整通过以下三项命令，并在 PR 描述中附上结果摘要：

```bash
npm run check
NODE_ENV=test npm test
npm run e2e
```

---

## 5. 问题反馈与安全漏洞

- 功能建议与常规 Bug 请通过 GitHub Issues 模板提交；前端异常可在站点页脚点击「**问题诊断**」导出自动脱敏后的诊断 JSON。
- 安全漏洞请勿公开提交 Issue，请严格按照 [SECURITY.md](./SECURITY.md) 的私密通道披露。
