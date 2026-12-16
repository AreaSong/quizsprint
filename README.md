<p align="left">
  <img src="./public/logo.svg" alt="QuizSprint Logo" width="56" height="56">
</p>

# QuizSprint `v1.0.0-beta.1`

轻量、自托管的在线刷题、背题与防作弊组卷考试学习平台（支持个人自用、班级共享刷题、桌面与移动端手势交互，并原生兼容本地与公网油猴脚本搜题归档）。

> 📘 **新手与全功能手册**：完整操作说明、全题型规则、AI 助教配置、批量学号建号与部署指南请查看 **[QuizSprint 完整使用指南 (docs/USER_GUIDE.md)](./docs/USER_GUIDE.md)**。
> 🏷️ **版本阶段与发布规范**：内测（`alpha`）→ 公测（`beta`）→ 候选（`rc`）→ 正式（`stable`）的四阶段定义、晋级门槛与历史内测归档请查看 **[版本阶段与发布生命周期规范 (docs/RELEASE_LIFECYCLE.md)](./docs/RELEASE_LIFECYCLE.md)**。

## 核心特性

- **清晰的四级角色与分级组织权限**
  - **未登录访客**：可浏览公开题库、查看试题详情、使用搜题中心与查看统计排行榜（只读，可在后台切换关闭访客浏览）。
  - **注册学员**：支持顺序/章节/随机/题型练习、背题模式、错题巩固（连续答对 1~3 次移出）、收藏夹、斩题、做题笔记、个人模拟考、正式在线考场、导出试卷（PDF/Excel/JSON）及 30 天云端打卡同步。
  - **分级组织管理员**：支持四级组织架构（学院 → 专业 → 年级 → 班级）与多对多兼管，可管理管辖范围内的学员、组织节点、邀请码、发考阅卷与班内排行榜。
  - **超级管理员**：支持新建/合并/加密/删除题库、批量导题（纯文本/Word/Excel/PDF/JSON/AI）、单题图文录入与批量管理、**学号/花名册批量建号**、全站发考与人工/AI 辅助阅卷、配置考试日程与定时自动备份策略、**网页内一键 Git 更新与自动重启**。
- **全题型深度刷题与移动端体验**
  - 完整覆盖单选、多选、不定项选择、判断、填空、简答、实操、排序拖动、拖拽配对与交互实验题（题型 `0-9`），支持刷题图片灯箱放大、桌面键盘快捷键（`A-F` / `1-6` 选答案、`Enter` 确认、`←` / `→` 切题）、沉浸模式与多套护眼底色 / 8 种主题色 / 360° 环形色轮。
  - **移动端专项适配**：保持标准阅读字号不变，随窄屏等比收紧控件尺寸；题库模式与统计筛选项支持单行横向滑动轨道，刷题页支持跟手左右滑动切题与长题平滑上下滚动。
  - 正式发考支持按题型抽题配分、手动勾选组固定卷、开考/截止时间窗口、限考次数、交卷隐藏答案与防切屏禁复制；首页支持单行流式「考试安排」信息条与自动倒计时。
- **AI 助教与智能模型拉取**：每位用户可配置 OpenAI 兼容 API Key，拉取并选择模型，用于 AI 解析、追问、搜题与出题。使用时，QuizSprint 服务端代理会接收密钥和请求内容。
- **单文件持久化、定时灾备与更新动态**：
  - 基于 Node.js 内置持久化存储，支持一键下载/恢复 **`.qsbak` 全量备份包（含核心数据与上传图片）**，并在后台自定义定时自动备份周期、保留份数、快照格式与服务器存储路径；
  - 新建题库、录题、批量导题与发布考试会自动写入精确到秒的**「题库与内容更新动态」**；未读公告同时推送带时间戳的项目更新和题库动态。点击页脚版本号（`v1.0.0-beta.1`）即可打开双栏时间轴更新日志（支持一键全屏与历史内测归档折叠）。
- **公网生产防护**：登录/注册/改密滑动窗口限流、基础安全响应头、高危操作审计日志、登录 IP/设备轨迹追踪、账号冻结即时踢下线、优雅关机 WAL 刷盘；提供 `.env.example`、`deploy/nginx.conf` 与 GitHub Actions CI。
- **油猴脚本无缝联动**：配套油猴脚本位于 `userscript/AreaSong.user.js`，面板可直接填写公网自托管域名与 `X-API-Key`，原生支持 `POST /search`、`POST /probe` 与 `POST /questions`。

## 目录结构

```text
.
├── server.mjs               # 纯启动、HTTP 安全管道、静态缓存与优雅退出装配入口
├── lib/                     # 四层后端架构：core/（底座）· routes/（声明式路由）· stores/（存储）· services/（业务服务）
├── public/                  # 零构建原生 ES Modules SPA（core/ · ui/ · features/ · labs/ · views/<业务域>）
├── tests/                   # 自动化回归测试用例（npm test）
├── docs/                    # 完整使用指南（USER_GUIDE.md）· 版本发布规范（RELEASE_LIFECYCLE.md）· 系统架构速查地图（ARCHITECTURE.md）
├── scripts/                 # 质量门禁 (check-repo) · 一键发版 (bump-version) · Hook 安装 · 演示初始化 · E2E 冒烟
├── .agents/skills/          # 项目专属 AI 协作技能（功能开发与版本发布闭环）
├── .githooks/               # 仓库受控 pre-commit 提交门禁（npm run hooks:install）
├── deploy/                  # PM2 (ecosystem.config.cjs) 与 systemd (quizsprint.service) 托管模板
├── data/                    # SQLite 数据库、自动备份与上传图片目录（运行期文件已忽略）
├── userscript/              # 配套浏览器油猴脚本 AreaSong.user.js
├── Dockerfile               # 生产容器镜像定义
└── docker-compose.yml       # Docker Compose 一键部署配置
```

## 快速启动

环境要求：**Node.js 22.13.0 及以上的 22.x，或 Node.js 24.0.0 及以上**。推荐使用 Node.js 24 LTS。

```bash
npm install
npm start
# 浏览器访问 http://127.0.0.1:8787
```

运行语法检查与自动化测试：

```bash
npm run check
npm test
```

## 生产服务器部署（推荐：`git clone` + PM2/systemd，支持网页内一键更新重启）

在云服务器直接 `git clone` 部署并配合进程守护（PM2 或 `systemd` `Restart=always`）后，管理员可在管理后台「**系统与维护**」自动探测远端补丁，并点击「**更新并重启**」一键拉取代码并重启服务：

```bash
git clone <你的仓库地址> quizsprint && cd quizsprint
npm install --omit=dev

# 方式 A：使用 PM2 托管
npm install -g pm2
pm2 start deploy/ecosystem.config.cjs
pm2 save && pm2 startup

# 方式 B：使用 Docker Compose 部署
docker compose up -d --build
```

> 建议复制 `.env.example` 配置环境变量，并前置 Nginx（参考 [deploy/nginx.conf](./deploy/nginx.conf)，已配置 `client_max_body_size 64m`、SSE 流式透传与 `Connection ""` 长连接复用；静态资源由后端自带弱 `ETag` + `no-cache` 304 协商缓存）或 Cloudflare Tunnel / Caddy 启用 HTTPS 反向代理至 `127.0.0.1:8787`。服务会根据 `X-Forwarded-Proto: https` 自动为会话 Cookie 启用 `Secure` 属性。

## 文档与变更日志

- 📘 **[完整使用指南 (docs/USER_GUIDE.md)](./docs/USER_GUIDE.md)** — 涵盖全角色操作、10 种题型/背题、AI 助教、学号批建、灾备与生产部署 FAQ
- 🗺 **[系统架构地图 (docs/ARCHITECTURE.md)](./docs/ARCHITECTURE.md)** — 请求管道、23 张数据表级联不变量、权限矩阵与 E2E DOM 契约
- 🧰 **[运维手册](./docs/OPERATIONS.md)** — 备份告警、恢复核验、回滚与隔离演练
- 📋 **[更新日志 (CHANGELOG.md)](./CHANGELOG.md)** — 完整语义化版本记录与功能/安全变更追踪
- 🛠 **[协作开发规范 (AGENTS.md)](./AGENTS.md)** — 四层目录蓝图、更新日志规范与提交前强制验证门禁
- 🤝 **[参与贡献指南 (CONTRIBUTING.md)](./CONTRIBUTING.md)** — 本地开发、PR 清单与工程红线说明
- 🔒 **[安全漏洞披露策略 (SECURITY.md)](./SECURITY.md)** — 支持版本、私密漏洞上报流程与自托管安全基线
- 📄 **[版权与许可声明 (LICENSE)](./LICENSE)** — All Rights Reserved（保留所有权利，未经书面授权禁止分发与商用）

## 外部 CRUD API 与油猴联动

管理员登录后可在「**系统与维护**」查看或重置 `X-API-Key`（也可通过环境变量 `API_KEY` 固定指定）。密钥卡片内附油猴与题库 REST 的 curl 范例，可直接复制。

### 平台 REST API
- `GET /api/site/info` / `PUT /api/admin/site` — 站点配置、考试安排通知、版本更新日志与内容更新动态
- `POST /api/admin/content-updates` / `DELETE /api/admin/content-updates/:id` — 发布或移除更新动态
- `POST /api/admin/users` / `POST /api/admin/users/batch` — 单个建号与连续编号/学号批量建号
- `GET|POST /api/subjects` / `PUT|DELETE /api/subjects/:id` — 科目与学期管理
- `GET|POST /api/banks` / `PUT|DELETE /api/banks/:bankId` / `POST /api/banks/merge` — 题库与合并
- `GET|POST /api/banks/:bankId/questions` / `GET|PUT|PATCH|DELETE /api/banks/:bankId/questions/:qid`
- `POST /api/banks/:bankId/import` / `POST /api/banks/:bankId/questions/batch`
- `GET /api/banks/:bankId/export` (JSON) / `GET /api/banks/:bankId/export.xlsx` (Excel)
- `GET|POST /api/exams` / `PUT|DELETE /api/exams/:id` / `POST /api/exams/:id/duplicate` — 在线考试与成绩单
- `GET|PUT /api/admin/backups` / `POST /api/admin/backups/run` / `GET /api/admin/backup/full` / `POST /api/admin/db/restore` — 定时备份策略、`.qsbak` 全量灾备与热恢复
- `GET /api/search?q=&bankId=&type=` — 跨公开题库搜题

### 油猴兼容接口（默认端口 `8787`）
- `POST /search` — 模糊相似度搜题（跨全部未加密题库）
- `POST /probe` — 批量探测题目命中状态
- `POST /questions` — 自动归档题目至 `default` 默认题库（本机 `127.0.0.1` 免密直写；公网环境需配置 `QUESTION_BANK_KEY` 或携带 `X-API-Key`）

## 免责声明与使用规范

1. **使用定位**：本项目（QuizSprint）及配套脚本**仅供创作者本人学习、技术研究与同学间日常复习交流使用**。
2. **严禁用途**：严禁将本项目用于任何商业盈利、付费售卖、公开盗版传播，严禁用于任何正式考试作弊或违反法律法规与校纪校规的行为。
3. **内容免责**：系统本身不内置也不提供任何第三方受版权保护的真题或商业题库；所有试题均由部署者/使用者自行导入与维护，因题库内容版权或不当使用产生的一切法律与合规责任由使用者自行承担。
4. **隐私与自托管**：浏览器保存 AI API Key，QuizSprint 服务端在转发请求时使用该密钥。请在信任的实例上配置 AI 服务。自托管部署者请妥善配置访问密码与数据库备份。
