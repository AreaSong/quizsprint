# QuizSprint 内置三栏交互式文档中心（`#docs`）建设规划

> 备忘文档：待全站 7 站界面与核心功能优化全部收尾后实施，作为最终交付文档站。

## 1. 目标形态（对标 Docusaurus / GitHub Docs）
在 QuizSprint 现有零构建原生 ESM 架构下，新增内置三栏文档中心视图（`#docs`），同时以规范的分目录 Markdown 文件存于仓库 `docs/manual/`，实现「**仓库即文档、站点即文档门户**」，无需引入 React/Docusaurus 打包依赖。

### 布局与交互
- **左栏（多级折叠目录树）**：支持按「快速上手 / 用户侧 / 管理侧 / 实现原理与架构」分层展开收起，高亮当前文档，窄屏自动折叠为抽屉。
- **顶部搜索条**：实时全文检索标题与正文片段（支持 `Ctrl/Cmd + K` 快捷聚焦），点击命中项直达对应章节。
- **中栏（正文阅读区）**：面包屑导航 + 复用全站 `renderRichMarkdown`（表格、提示块、代码块一键复制、公式与图示）+ 底部「上一篇 / 下一篇」顺序导览。
- **右栏（本页大纲 TOC）**：自动抽取正文 `H2 / H3` 生成页内目录，点击平滑跳转，滚动时自动高亮当前所在小节。
- **主题联动**：自动跟随全站 18 套双色主题与深浅色模式。
- **入口位置**：页脚「使用文档」与右上角头像下拉菜单「帮助文档」（支持 `/#docs` 与 `/#docs?doc=<slug>` 深链）。

## 2. 权限隔离原则（与更新日志一致）
- **未登录访客 / 普通学员**：仅返回并展示 `getting-started/` 与 `user/` 分支，后端接口严格过滤管理与安全内部文档。
- **分级组织管理员 / 超级管理员**：登录后自动解锁 `admin/` 与 `architecture/` 分支。

## 3. 规划文档目录树（`docs/manual/`）
```text
docs/manual/
├── manifest.json                      # 目录树结构、标题、角色权限(public/admin)与排序清单
├── getting-started/
│   ├── intro.md                       # 平台简介与四级角色权限模型
│   ├── account-and-login.md           # 首次部署向导、注册/邀请码、强制改密与 2FA
│   ├── appearance.md                  # 18 套双色主题、360° 联动色轮、密度与字号
│   └── shortcuts.md                   # 桌面端快捷键与移动端触控手势
├── user/
│   ├── banks-center.md                # 题库中心：7:3 工作台、复合选科浮层、加密题库与导出
│   ├── practice-modes.md              # 在线刷题：8 大模式、两栏工作台、沉浸模式与背题遮罩
│   ├── question-types.md              # 十种全题型（0~9）交互与交互实验题说明
│   ├── ai-and-notes.md                # 笔记系统、AI 助教划选入笔记与流式解析
│   ├── online-exams.md                # 在线考试：全屏沉浸、单题/整卷、防切屏与多端接管
│   ├── search-center.md               # 搜题中心：多库检索、筛选与 AI 解题
│   └── learning-and-account.md        # 学习中心（统计/错题/收藏/笔记/排行）、个人中心与彩蛋图鉴
├── admin/                             # [仅管理]
│   ├── banks-and-import.md            # 科目/题库治理、6 种导题途径、去重与加密合库
│   ├── exam-governance.md             # 组卷规则、强制全屏、多端策略、暗水印自动扫描溯源与阅卷
│   ├── org-and-users.md               # 四级组织树、批量开号、在线会话踢人与 IP/设备风控
│   └── system-and-ops.md              # 站点配置、定时备份/热恢复、审计日志与一键更新
└── architecture/                      # [仅管理]
    ├── system-overview.md             # 后端四层架构、声明式路由与前端轻内核
    ├── data-model.md                  # 核心数据表与 5 大级联清理不变量
    ├── blind-watermark-spec.md        # 48px 纯蓝通道微格隐写编码、Hamming 纠错与自动扫描原理
    └── api-and-userscript.md          # REST API、分级 X-API-Key 与油猴脚本联动规范
```

## 4. 技术落点清单（实施时对照）
1. 后端路由 `lib/routes/docs-routes.mjs`（挂载到 `lib/routes/index.mjs`）：
   - `GET /api/docs/tree`：按当前角色返回过滤后的文档目录树与搜索索引；
   - `GET /api/docs/page?slug=...`：读取对应 `docs/manual/**/*.md` 原文（防路径穿越校验 + 角色门禁）。
2. 前端视图 `public/js/views/docs/docs-view.js`（在 `public/js/app.js` `VIEW_LOADERS` 按需懒加载注册），首行调用 `mountViewScope("docs")`。
3. 同步刷新旧版 `docs/USER_GUIDE.md` 与 `docs/ARCHITECTURE.md` 保持全仓文档一致。
