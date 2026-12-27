/** 全站视图按需懒加载注册表与路由元信息（单一事实源） */
export const VIEW_LOADERS = {
  home: () => import("../views/home/home-view.js").then((m) => m.renderHomeView),
  banks: () => import("../views/banks/banks-view.js").then((m) => m.renderBanksView),
  practice: () => import("../views/practice/practice-view.js").then((m) => m.renderPracticeView),
  exams: () => import("../views/exams/exams-view.js").then((m) => m.renderExamsView),
  search: () => import("../views/manage/search-view.js").then((m) => m.renderSearchView),
  learning: () => import("../views/stats/learning-view.js").then((m) => m.renderLearningView),
  stats: () => import("../views/stats/stats-view.js").then((m) => m.renderStatsView),
  ranking: () => import("../views/stats/ranking-view.js").then((m) => m.renderRankingView),
  account: () => import("../views/account/account-view.js").then((m) => m.renderAccountView),
  recovery: () => import("../views/account/recovery-view.js").then((m) => m.renderRecoveryView),
  about: () => import("../views/account/about-view.js").then((m) => m.renderAboutView),
  docs: () => import("../views/docs/docs-view.js").then((m) => m.renderDocsView),
  legal: () => import("../views/docs/legal-view.js").then((m) => m.renderLegalView),
  todo: () => import("../views/todo/todo-view.js").then((m) => m.renderTodoView),
  messages: () => import("../views/messages/messages-view.js").then((m) => m.renderMessagesView),
  manage: () => import("../views/manage/manage-view.js").then((m) => m.renderManageView),
  dashboard: () => import("../views/system/dashboard-view.js").then((m) => m.renderDashboardView),
  import: () => import("../views/manage/import-view.js").then((m) => m.renderImportView),
  users: () => import("../views/users/users-view.js").then((m) => m.renderUsersView),
  security: () => import("../views/users/security-view.js").then((m) => m.renderSecurityView),
  system: () => import("../views/system/system-view.js").then((m) => m.renderSystemView)
};

export const ROUTE_TITLES = {
  home: "首页", banks: "题库广场", practice: "在线刷题", exams: "在线考试", search: "搜索试题",
  learning: "我的学习", stats: "学习统计", ranking: "学习排行榜", account: "个人中心", recovery: "账号安全找回",
  about: "关于我们", docs: "使用文档", legal: "平台协议与声明", todo: "项目规划", messages: "站内消息",
  manage: "试题管理", dashboard: "管理总览", import: "批量导题", users: "组织与学员", security: "安全中心", system: "系统与维护"
};

export const ADMIN_ROUTES = new Set(["dashboard", "manage", "import", "users", "security", "system"]);
export const VALID_ROUTES = new Set(Object.keys(ROUTE_TITLES));
