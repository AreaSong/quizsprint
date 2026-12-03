# QuizSprint 项目协作与开发规范

## 技术栈与目录约定
- **运行环境**：Node.js `>= 22.5`（使用内置 `node:sqlite`，无构建工具链，前端为原生 ES Modules SPA）。
- **核心入口**：
  - 后端入口：[server.mjs](file:///Users/as/Ai-Project/project/TampermonkeyScript/server.mjs)、[lib/extra-routes.mjs](file:///Users/as/Ai-Project/project/TampermonkeyScript/lib/extra-routes.mjs)、[lib/site-routes.mjs](file:///Users/as/Ai-Project/project/TampermonkeyScript/lib/site-routes.mjs)
  - 前端入口：[public/index.html](file:///Users/as/Ai-Project/project/TampermonkeyScript/public/index.html)、[public/js/app.js](file:///Users/as/Ai-Project/project/TampermonkeyScript/public/js/app.js)、[public/js/api.js](file:///Users/as/Ai-Project/project/TampermonkeyScript/public/js/api.js)

## 质量门槛与结构上限
- 非打包源码文件（`server.mjs`、`question-record.mjs`、`lib/*.mjs`、`public/exam-parse.js`、`public/js/*.js`、`public/js/views/*.js`、`public/css/*.css`）单个文件**严禁超过 `500` 行**，超出时主动拆分为高内聚子模块。
- 单函数/方法尽量保持 **`≤ 50` 行**，嵌套不超过 `3` 层。
- 严禁使用原生 `alert` / `confirm` / `prompt`，统一使用 `dialog.js` 与 `showToast`。
- **全站统一东八区（北京时间 `UTC+08:00`）**：前后端所有业务时间、展示时间、导出文件名与日期计算统一复用 [lib/shanghai-time.mjs](file:///Users/as/Ai-Project/project/TampermonkeyScript/lib/shanghai-time.mjs) 与 [public/js/shanghai-time.js](file:///Users/as/Ai-Project/project/TampermonkeyScript/public/js/shanghai-time.js)，禁止直接用 `new Date().toISOString()`、`toLocaleDateString()`、`getHours()`/`getDay()` 等拼接或换算业务展示时间。

## 强制更新日志规范（必做）
1. **代码变更同步更新日志**：后续每次对项目进行功能新增、问题修复、重要优化或版本发布时，**必须同步在 [CHANGELOG.md](./CHANGELOG.md) 顶部对应版本条目中记录改动说明**（如新增题目类型、交互改进、接口或运维变更），每条新增/重要变更需附精确到秒的时间戳 `[YYYY-MM-DD HH:MM:SS]`。
2. **管理员专属日志隔离（严禁泄露给普通用户）**：
   - 凡涉及**管理后台功能、安全治理/IP/风控/审计/2FA、组织架构与分级管理员管理、批量建号/导题治理、服务端运维/定时备份/一键更新、`X-API-Key` 或服务端内部排障**的更新条目，**必须添加 `[仅管理]` 标记**（格式：`- **[YYYY-MM-DD HH:MM:SS] [仅管理] 标题**：...`，或在混合条目的管理专属子项前加 `  - [仅管理] ...`）。
   - 系统后端（[lib/version.mjs](./lib/version.mjs) `filterChangelogForRole`）会自动对未登录访客与普通学员彻底隐藏 `[仅管理]` 条目及其子项（并自动移除过滤后的空小节），仅管理员登录后可见，切勿将后台管理变更直接暴露在普通用户更新日志或未读公告中。
3. **版本号同步**：升级版本号时，必须同步更新 [package.json](./package.json)、[README.md](./README.md)、[CHANGELOG.md](./CHANGELOG.md) 以及 `lib/version.mjs`、`public/index.html`、`public/js/site-shell.js`、`public/js/views/system-view.js` 中的默认回退版本号。
4. **运行期题库/题目更新动态**：管理员通过接口创建题库、录题、批量导题或发布考试时，系统会自动调用 `appendContentUpdate` 写入 `content_updates`；人工整理或导入重要题库后也可在页脚版本号弹窗内的「题库与内容更新动态」补充说明。

## 改动后强制验证命令
每次提交或交付前必须运行并全部通过：
```bash
npm run check
wc -l server.mjs question-record.mjs lib/*.mjs public/exam-parse.js public/js/*.js public/js/views/*.js public/css/*.css | sort -n | tail -n 15
NODE_ENV=test npm test
```
