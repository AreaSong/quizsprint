/**
 * 五层统一 API Key 权限策略与路由匹配引擎（单源头定义）：
 * - L0 root (ak_)         : 全局超管根密钥（系统既有）
 * - L1 dev  (ak_dev_)     : 研发协作 / 本地测试直连公网专用
 * - L2 org  (ak_org_)     : 组织分级管理（院系/班级教务集成）
 * - L3 user (ak_usr_)     : 学员个人访问令牌（PAT，严格 self-only）
 * - L4 legacy             : 旧版油猴采集专用 QUESTION_BANK_KEY
 */

export const KEY_TIERS = {
  dev: { label: "研发协作 Key", prefix: "ak_dev_", desc: "本地开发测试、直连公网规划/截图/反馈与只读题库" },
  org: { label: "组织分级 Key", prefix: "ak_org_", desc: "绑定组织树节点，按单调衰减原则授权院系/班级教务接口" },
  user: { label: "个人学习 Key", prefix: "ak_usr_", desc: "严格仅限本人学习资产同步（禁考场、禁刷学时、禁越权）" }
};

export const API_KEY_SCOPES = [
  // 研发与规划（仅超管可授）
  { id: "todo:read", group: "研发与规划", level: "read", label: "读取规划与截图", desc: "查看 #todo 规划、活动、洞察、截图与路线图票数", superOnly: true },
  { id: "todo:write", group: "研发与规划", level: "write", label: "编辑规划与贴图", desc: "新增/勾选/拖拽规划、发评论与上传规划截图", superOnly: true },
  { id: "feedback:read", group: "研发与规划", level: "read", label: "只读学员反馈", desc: "查看线上提交的问题反馈与建议列表", superOnly: true },
  { id: "feedback:write", group: "研发与规划", level: "write", label: "处理/回复反馈", desc: "回复、标记已解决或将反馈转为规划待办", superOnly: true },
  // 题库与试题
  { id: "banks:read", group: "题库与试题", level: "read", label: "只读题库与试题", desc: "读取公开题库列表与题目（用于本地 UI 测试或检索）", superOnly: true },
  { id: "banks:export", group: "题库与试题", level: "export", label: "批量导出题库", desc: "导出题库 Excel / JSON（防只读拖库，需单独勾）", superOnly: true },
  { id: "banks:write", group: "题库与试题", level: "write", label: "编辑与导入试题", desc: "新增/修改题库与试题、智能去重", superOnly: true },
  { id: "banks:delete", group: "题库与试题", level: "delete", label: "删除题库/试题", desc: "高危破坏性删除操作，默认不含在 write 内", superOnly: true },
  // 组织与学员（分级管理员可在管辖范围内授予）
  { id: "org:read", group: "组织与学员", level: "read", label: "读取组织架构", desc: "查看管辖范围内的院系、专业与班级树", superOnly: false },
  { id: "users:read", group: "组织与学员", level: "read", label: "只读学员列表", desc: "查看管辖范围内学员基础档案与学情概览", superOnly: false },
  { id: "users:pii", group: "组织与学员", level: "export", label: "查看敏感信息 (PII)", desc: "查看真实姓名、登录 IP、设备画像与明细日志", superOnly: false },
  { id: "users:write", group: "组织与学员", level: "write", label: "管理学员与花名册", desc: "花名册批建、改班、解封冻结与邀请码管理", superOnly: false },
  { id: "users:delete", group: "组织与学员", level: "delete", label: "删除学员账号", desc: "高危破坏性删除操作，需单独勾选", superOnly: false },
  // 考试与成绩
  { id: "exams:read", group: "考试与成绩", level: "read", label: "只读考试与交卷", desc: "查看管辖范围内考试列表与交卷记录", superOnly: false },
  { id: "exams:write", group: "考试与成绩", level: "write", label: "发布与阅卷", desc: "发布/编辑考试、人工阅卷打分", superOnly: false },
  { id: "exams:delete", group: "考试与成绩", level: "delete", label: "删除考试/交卷", desc: "高危破坏性删除操作", superOnly: false },
  { id: "analytics:read", group: "考试与成绩", level: "export", label: "成绩分析与导出", desc: "查看考试统计分析并导出成绩单 Excel", superOnly: false },
  { id: "watermark:read", group: "考试与成绩", level: "export", label: "暗水印签发与溯源", desc: "签发后台防泄密水印并反查溯源档案", superOnly: false },
  // 个人学习资产（L3 学员个人 Key 专用）
  { id: "self:read", group: "个人学习", level: "read", label: "读取本人错题/收藏/笔记", desc: "同步本人刷题进度、错题本、收藏、笔记与成绩单", userOnly: true },
  { id: "self:write", group: "个人学习", level: "write", label: "更新本人刷题进度", desc: "同步本人错题、收藏与笔记（严禁考场与刷学时）", userOnly: true },
  { id: "self:export", group: "个人学习", level: "export", label: "导出本人学习数据", desc: "导出本人进度与学习记录 JSON", userOnly: true },
  // 高危执行与审计（仅超管可授）
  { id: "ai:invoke", group: "高危特权", level: "exec", label: "调用 AI 助教与解析", desc: "触发 AI 对话/流式解析（消耗外部 API 额度）", superOnly: true },
  { id: "audit:read", group: "高危特权", level: "export", label: "读取审计与诊断日志", desc: "只读查看管理操作审计与服务端诊断摘要", superOnly: true },
  { id: "backup:read", group: "高危特权", level: "export", label: "下载灾备快照", desc: "只读下载备份包（不含热恢复与删除）", superOnly: true }
];

export const SCOPE_BY_ID = new Map(API_KEY_SCOPES.map((s) => [s.id, s]));
export const ALL_VALID_SCOPES = new Set(API_KEY_SCOPES.map((s) => s.id));
export const ORG_MANAGER_ALLOWED_SCOPES = new Set(API_KEY_SCOPES.filter((s) => !s.superOnly && !s.userOnly).map((s) => s.id));
export const USER_PAT_ALLOWED_SCOPES = new Set(API_KEY_SCOPES.filter((s) => s.userOnly).map((s) => s.id));
export const DEV_KEY_ALLOWED_SCOPES = new Set(API_KEY_SCOPES.filter((s) => !s.userOnly).map((s) => s.id));

/** 老版 ak_org_ 密钥未写入 scopes_json 时的兼容默认能力集 */
export const LEGACY_ORG_DEFAULT_SCOPES = [
  "org:read", "users:read", "users:write", "exams:read", "exams:write", "analytics:read", "watermark:read"
];

export const API_KEY_PRESETS = [
  {
    id: "dev_todo_ro",
    tier: "dev",
    name: "本地开发 · 规划与反馈只读",
    desc: "锁死仅 GET：供本地或 AI 拉取公网规划、截图与学员反馈",
    allowedMethods: ["GET", "HEAD"],
    scopes: ["todo:read", "feedback:read"],
    ttlDays: 30,
    envTag: "local-dev",
    superOnly: true
  },
  {
    id: "dev_todo_rw",
    tier: "dev",
    name: "本地开发 · 规划直连读写",
    desc: "本地边测边勾选公网规划、贴截图，绝不碰题库/用户/考试",
    allowedMethods: ["*"],
    scopes: ["todo:read", "todo:write", "feedback:read"],
    ttlDays: 30,
    envTag: "local-dev",
    superOnly: true
  },
  {
    id: "dev_ui_test",
    tier: "dev",
    name: "本地 UI 联调（规划 + 题库只读）",
    desc: "直连公网规划并只读拉取题库用于本地界面测试",
    allowedMethods: ["*"],
    scopes: ["todo:read", "todo:write", "feedback:read", "banks:read"],
    ttlDays: 14,
    envTag: "local-dev",
    superOnly: true
  },
  {
    id: "org_readonly",
    tier: "org",
    name: "组织教务 · 成绩与学情只读",
    desc: "锁死仅 GET：院系/班级外部报表同步，无法修改任何数据",
    allowedMethods: ["GET", "HEAD"],
    scopes: ["org:read", "users:read", "exams:read", "analytics:read"],
    ttlDays: 90,
    envTag: "integration",
    superOnly: false
  },
  {
    id: "org_manage",
    tier: "org",
    name: "组织教务 · 学员与考试管理",
    desc: "花名册批建、班级考试发布与阅卷（不含删除学员/考试）",
    allowedMethods: ["*"],
    scopes: ["org:read", "users:read", "users:write", "exams:read", "exams:write", "analytics:read"],
    ttlDays: 90,
    envTag: "integration",
    superOnly: false
  },
  {
    id: "user_sync_ro",
    tier: "user",
    name: "个人学习 · 错题/笔记只读同步",
    desc: "锁死仅 GET：供 Obsidian / Anki / 个人脚本导出本人错题与笔记",
    allowedMethods: ["GET", "HEAD"],
    scopes: ["self:read", "self:export"],
    ttlDays: 90,
    envTag: "personal",
    userOnly: true
  }
];

/** 硬红线黑名单：任何非 L0 根 Key 一律禁止访问（防作弊、防提权、防套娃、防毁库） */
const HARD_FORBIDDEN_RULES = [
  { re: /^\/api\/exams\/[^/]+\/(start|draft|submit)$/, reason: "正式考场防作弊链路禁止任何 API Key 访问" },
  { re: /^\/api\/user\/(password|2fa|sessions|trusted-devices|api-keys)/, reason: "账号认证、2FA、会话与密钥自管理禁止 API Key 访问" },
  { re: /^\/api\/(admin\/(scoped-keys|security|db\/restore|system\/update|apikey)|setup(\/|$))/, reason: "密钥管理、安全风控、初始化、热恢复与系统更新禁止分级 Key 访问" },
  { re: /^\/api\/auth\//, reason: "登录认证接口禁止 API Key 访问" }
];

/** L3 个人 Key 额外禁区：防刷学时榜与越权 */
const USER_PAT_FORBIDDEN_RULES = [
  { re: /^\/api\/user\/study-time$/, reason: "防刷排行榜：个人 API Key 禁止上报学习时长" },
  { re: /^\/api\/admin\//, reason: "个人 API Key 禁止访问管理后台接口" }
];

/** 路由到所需最小能力的声明式映射（用于运行时守卫与后台实时权限预览） */
const ROUTE_SCOPE_RULES = [
  // 规划与截图
  { methods: ["GET", "HEAD"], re: /^\/api\/admin\/todo(\/|$)/, scope: "todo:read" },
  { methods: ["POST", "PUT", "PATCH", "DELETE"], re: /^\/api\/admin\/todo(\/|$)/, scope: "todo:write" },
  // 反馈
  { methods: ["GET", "HEAD"], re: /^\/api\/admin\/feedback(\/|$)/, scope: "feedback:read" },
  { methods: ["POST", "PUT", "PATCH", "DELETE"], re: /^\/api\/admin\/feedback(\/|$)/, scope: "feedback:write" },
  // 题库与试题
  { methods: ["GET", "HEAD"], re: /^\/api\/banks\/[^/]+\/export/, scope: "banks:export" },
  { methods: ["GET", "HEAD"], re: /^\/api\/(banks|subjects|search)(\/|$)/, scope: "banks:read" },
  { methods: ["DELETE"], re: /^\/api\/(banks|subjects)(\/|$)/, scope: "banks:delete" },
  { methods: ["POST", "PUT", "PATCH"], re: /^\/api\/(banks|subjects|parse)(\/|$)/, scope: "banks:write" },
  // 组织与学员
  { methods: ["GET", "HEAD"], re: /^\/api\/admin\/(orgs|user-groups)(\/|$)/, scope: "org:read" },
  { methods: ["GET", "HEAD"], re: /^\/api\/admin\/(users|invites)(\/|$)/, scope: "users:read" },
  { methods: ["GET", "HEAD"], re: /^\/api\/admin\/login-logs(\/|$)/, scope: "users:pii" },
  { methods: ["DELETE"], re: /^\/api\/admin\/users(\/|$)/, scope: "users:delete" },
  { methods: ["POST", "PUT", "PATCH"], re: /^\/api\/admin\/(users|invites|orgs)(\/|$)/, scope: "users:write" },
  // 考试与成绩
  { methods: ["GET", "HEAD"], re: /^\/api\/exams\/[^/]+\/(analytics|export\.xlsx)$/, scope: "analytics:read" },
  { methods: ["GET", "HEAD"], re: /^\/api\/exams(\/|$)/, scope: "exams:read" },
  { methods: ["DELETE"], re: /^\/api\/exams(\/|$)/, scope: "exams:delete" },
  { methods: ["POST", "PUT", "PATCH"], re: /^\/api\/exams(\/|$)/, scope: "exams:write" },
  { methods: ["GET", "POST"], re: /^\/api\/admin\/watermark-traces(\/|$)/, scope: "watermark:read" },
  // AI / 审计 / 备份
  { methods: ["POST", "GET"], re: /^\/api\/ai(\/|$)/, scope: "ai:invoke" },
  { methods: ["GET", "HEAD"], re: /^\/api\/admin\/(audit-logs|diagnostics|routes)(\/|$)/, scope: "audit:read" },
  { methods: ["GET", "HEAD"], re: /^\/api\/admin\/(backup|backups)(\/|$)/, scope: "backup:read" },
  // 个人学习资产
  { methods: ["GET", "HEAD"], re: /^\/api\/user\/(progress\/export|learning\/export)/, scope: "self:export" },
  { methods: ["GET", "HEAD"], re: /^\/api\/user\/(me|progress|learning(-items)?|stats|submissions|prefs)(\/|$)/, scope: "self:read" },
  { methods: ["POST", "PUT", "PATCH"], re: /^\/api\/user\/(progress|prefs|submissions\/[^/]+\/sync-wrong)(\/|$)/, scope: "self:write" }
];

export const getRouteRequiredScope = (method, pathname) => {
  const m = String(method || "GET").toUpperCase();
  const p = String(pathname || "");
  for (const r of ROUTE_SCOPE_RULES) {
    if (r.methods.includes(m) && r.re.test(p)) return r.scope;
  }
  return "";
};

/** 评估指定分层 Key 能否访问某个 (method, pathname)，返回 { allowed, reason, requiredScope } */
export const evaluateKeyRouteAccess = (keyInfo, method, pathname) => {
  const m = String(method || "GET").toUpperCase();
  const p = String(pathname || "");
  for (const rule of HARD_FORBIDDEN_RULES) {
    if (rule.re.test(p)) return { allowed: false, reason: rule.reason, requiredScope: "" };
  }
  if (keyInfo?.tier === "user") {
    for (const rule of USER_PAT_FORBIDDEN_RULES) {
      if (rule.re.test(p)) return { allowed: false, reason: rule.reason, requiredScope: "" };
    }
  }
  const allowedMethods = Array.isArray(keyInfo?.allowedMethods) && keyInfo.allowedMethods.length ? keyInfo.allowedMethods : ["*"];
  if (!allowedMethods.includes("*") && !allowedMethods.includes(m)) {
    return { allowed: false, reason: `该密钥已锁定仅允许 ${allowedMethods.join("/")} 方法`, requiredScope: "" };
  }
  const requiredScope = getRouteRequiredScope(m, p);
  if (!requiredScope) {
    return { allowed: false, reason: "该接口未对分层 API Key 开放", requiredScope: "" };
  }
  const scopeSet = new Set(keyInfo?.scopes || []);
  if (!scopeSet.has(requiredScope)) {
    return { allowed: false, reason: `密钥缺少所需权限：${requiredScope}`, requiredScope };
  }
  return { allowed: true, reason: "", requiredScope };
};

/** 基于全量路由表计算某份密钥草稿精确命中的路由清单（供后台签发前可视化预览） */
export const previewKeyMatchedRoutes = (draft, allRoutes = []) => {
  const allowed = [];
  let blockedCount = 0;
  for (const r of allRoutes) {
    if (r?.rejectLayeredKey || r?.superAdminOnly) {
      blockedCount += 1;
      continue;
    }
    const samplePath = String(r.path || "").replace(/:([a-zA-Z0-9_]+)/g, "sample");
    const res = evaluateKeyRouteAccess(draft, r.method, samplePath);
    if (res.allowed) {
      allowed.push({ method: r.method, path: r.path, desc: r.desc || "", scope: res.requiredScope });
    } else {
      blockedCount += 1;
    }
  }
  return { allowedCount: allowed.length, blockedCount, totalCount: allRoutes.length, routes: allowed };
};
