import crypto from "node:crypto";
import { withTx } from "../../lib/core/db.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../../lib/core/shanghai-time.mjs";
import { saveSecurityPolicy } from "../../lib/services/security-policy.mjs";
import { saveGlobalFeaturePolicy, saveOrgPolicyOverride } from "../../lib/stores/feature-policy.mjs";
import { hashApiKey } from "../../lib/stores/scoped-key-store.mjs";
import { appendContentUpdate, markUserSeenUpdates, saveSiteConfig } from "../../lib/stores/site-store.mjs";

const shiftIso = (ms) => formatShanghaiIso(Date.now() + ms);

/** 写入安全治理、多端在线/历史会话、3 类 IP 规则、10 类安全事件、14 条全分栏审计、6 把全状态 API Key 与组织策略 */
export const seedGovernanceAndSite = (db, dataDir, { usersByName }) => {
  const now = shanghaiNowIso();
  const uAdmin = usersByName.admin;
  const uDean = usersByName.dean_cs;
  const uTeacher = usersByName.teacher_se;
  const uMonitor = usersByName.monitor_cs2301;
  const uDemo = usersByName.demo;
  const uLin = usersByName.stu_lin;

  const invStmt = db.prepare(`
    INSERT INTO invite_codes (id, code, group_name, max_uses, used_count, expires_at, note, enabled, created_at, org_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ipRuleStmt = db.prepare(`
    INSERT INTO ip_rules (id, rule_type, cidr, reason, source, hit_count, expires_at, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const geoStmt = db.prepare(`
    INSERT OR REPLACE INTO ip_geo_cache
      (ip, ip_version, net_type, country, region, city, isp, org, is_proxy, label, source, updated_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const keyStmt = db.prepare(`
    INSERT INTO scoped_api_keys
      (id, name, key_hash, key_prefix, scope_org_ids_json, enabled, created_at, last_used_at,
       key_tier, scopes_json, allowed_methods_json, owner_user_id, created_by, expires_at,
       ip_allowlist_json, rate_limit_rpm, env_tag, rotated_from_hash, grace_until, hit_count, deny_403_count, last_status, last_route)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const keyAuditStmt = db.prepare(`
    INSERT INTO api_key_audit_logs
      (id, key_id, key_name, key_tier, key_prefix, owner_user_id, actor_identity, method, path, action_label, status_code, duration_ms, ip, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const sesStmt = db.prepare(`
    INSERT INTO user_sessions
      (id, user_id, username, nickname, role, device_id, device_type, device_model, os_detail, browser_detail,
       device_summary, ip, net_type, location, client_meta_json, created_at, last_seen_at, expires_at, revoked,
       active_seconds, last_activity, last_activity_label, activity_stats_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const devStmt = db.prepare(`
    INSERT INTO user_trusted_devices
      (id, user_id, device_id, label, device_type, os_detail, last_ip, trusted, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const loginStmt = db.prepare(`
    INSERT INTO login_logs
      (id, user_id, username, nickname, role, ip, location, device, user_agent, status, reason, created_at,
       ip_version, net_type, device_type, device_model, os_detail, browser_detail, device_id, client_meta_json, risk_flags_json, session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'IPv4', ?, ?, ?, ?, ?, ?, '{"screen":"1440x900","dpr":2,"netType":"wifi"}', ?, ?)
  `);
  const secStmt = db.prepare(`
    INSERT INTO security_events
      (id, event_type, severity, ip, location, net_type, username, device_id, device, path, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const auditStmt = db.prepare(`
    INSERT INTO audit_logs (id, actor, actor_role, action, target, detail, ip, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const invites = [
    { code: "QS-2026-OPEN", group: "", orgId: "", max: 100, used: 14, exp: shiftIso(30 * 86400000), note: "全校公开迎新注册码", en: 1 },
    { code: "CS2301-JOIN", group: "计科2301班", orgId: "org_cls_cs2301", max: 50, used: 18, exp: shiftIso(14 * 86400000), note: "计科2301班专属入班码", en: 1 },
    { code: "CS2302-JOIN", group: "计科2302班", orgId: "org_cls_cs2302", max: 50, used: 11, exp: shiftIso(14 * 86400000), note: "计科2302班专属入班码", en: 1 },
    { code: "SE2301-JOIN", group: "软工2301班", orgId: "org_cls_se2301", max: 45, used: 12, exp: shiftIso(14 * 86400000), note: "软工2301班专属入班码", en: 1 },
    { code: "SE2302-JOIN", group: "软工2302班", orgId: "org_cls_se2302", max: 45, used: 8, exp: shiftIso(14 * 86400000), note: "软工2302班专属入班码", en: 1 },
    { code: "DS2301-JOIN", group: "数据2301班", orgId: "org_cls_ds2301", max: 40, used: 15, exp: shiftIso(21 * 86400000), note: "数据2301班专属入班码", en: 1 },
    { code: "AI2401-JOIN", group: "智科2401班", orgId: "org_cls_ai2401", max: 40, used: 9, exp: shiftIso(21 * 86400000), note: "智科2401班专属入班码", en: 1 },
    { code: "USED-FULL-01", group: "计科2302班", orgId: "org_cls_cs2302", max: 5, used: 5, exp: shiftIso(7 * 86400000), note: "已用尽边界测试码", en: 1 },
    { code: "EXPIRED-2025", group: "数据2301班", orgId: "org_cls_ds2301", max: 30, used: 9, exp: shiftIso(-5 * 86400000), note: "已过期边界测试码", en: 0 }
  ];

  const demoKeys = [
    {
      id: "ak_seed_dev", name: "本地联调 · 规划与题库只读", raw: "ak_dev_local_seed_readonly_2026",
      tier: "dev", orgs: [], scopes: ["todo:read", "feedback:read", "banks:read"], methods: ["GET", "HEAD"],
      owner: uAdmin.id, env: "local-dev", enabled: 1, exp: shiftIso(30 * 86400000), grace: shiftIso(600000),
      hits: 42, denies: 1, lastStatus: 200, lastRoute: "/api/banks"
    },
    {
      id: "ak_seed_org_cs", name: "计院教务 · 考试成绩同步 Key", raw: "ak_org_cs_college_sync_2026",
      tier: "org", orgs: ["org_col_cs"], scopes: ["org:read", "users:read", "exams:read", "analytics:read"], methods: ["GET"],
      owner: uDean.id, env: "campus-sync", enabled: 1, exp: shiftIso(60 * 86400000), grace: "",
      hits: 128, denies: 2, lastStatus: 200, lastRoute: "/api/exams"
    },
    {
      id: "ak_seed_org_cls", name: "计科2301班 · 花名册维护 Key", raw: "ak_org_cs2301_roster_2026",
      tier: "org", orgs: ["org_cls_cs2301"], scopes: ["org:read", "users:read", "users:write"], methods: ["*"],
      owner: uMonitor.id, env: "class-ops", enabled: 1, exp: shiftIso(30 * 86400000), grace: "",
      hits: 19, denies: 0, lastStatus: 200, lastRoute: "/api/admin/users"
    },
    {
      id: "ak_seed_org_disabled", name: "旧版教务导入 Key（已停用）", raw: "ak_org_legacy_disabled_2025",
      tier: "org", orgs: ["org_maj_se"], scopes: ["org:read", "users:read"], methods: ["GET"],
      owner: uTeacher.id, env: "legacy", enabled: 0, exp: shiftIso(10 * 86400000), grace: "",
      hits: 64, denies: 3, lastStatus: 401, lastRoute: "/api/admin/orgs"
    },
    {
      id: "ak_seed_usr_admin", name: "超管个人 · Obsidian 错题同步 PAT", raw: "ak_usr_admin_obsidian_2026",
      tier: "user", orgs: [], scopes: ["self:read", "self:export"], methods: ["GET"],
      owner: uAdmin.id, env: "personal", enabled: 1, exp: shiftIso(90 * 86400000), grace: "",
      hits: 23, denies: 0, lastStatus: 200, lastRoute: "/api/progress"
    },
    {
      id: "ak_seed_usr_demo", name: "演示同学 · Anki 同步 PAT", raw: "ak_usr_demo_personal_2026",
      tier: "user", orgs: [], scopes: ["self:read", "self:write", "self:export"], methods: ["*"],
      owner: uDemo.id, env: "personal", enabled: 1, exp: shiftIso(45 * 86400000), grace: "",
      hits: 15, denies: 1, lastStatus: 200, lastRoute: "/api/progress"
    },
    {
      id: "ak_seed_usr_expired", name: "林知远 · 已过期同步脚本 PAT", raw: "ak_usr_lin_expired_2025",
      tier: "user", orgs: [], scopes: ["self:read"], methods: ["GET"],
      owner: uLin.id, env: "personal", enabled: 1, exp: shiftIso(-3 * 86400000), grace: "",
      hits: 9, denies: 2, lastStatus: 401, lastRoute: "/api/progress"
    }
  ];

  withTx(db, () => {
    for (const inv of invites) {
      invStmt.run(`inv_${crypto.randomBytes(4).toString("hex")}`, inv.code, inv.group, inv.max, inv.used, inv.exp, inv.note, inv.en, now, inv.orgId);
    }

    // 3 类 IP 规则全覆盖（whitelist / admin_whitelist / blacklist）
    ipRuleStmt.run("ipr_white_campus", "whitelist", "10.20.0.0/16", "校园内网教学楼与机房网段", "manual", 342, "", "admin", now);
    ipRuleStmt.run("ipr_white_local", "whitelist", "127.0.0.1/32", "本机回环调试放行", "manual", 89, "", "admin", now);
    ipRuleStmt.run("ipr_admin_office", "admin_whitelist", "10.20.1.0/24", "教务处与运维办公网专属后台白名单", "manual", 56, "", "admin", now);
    ipRuleStmt.run("ipr_black_scan", "blacklist", "203.0.113.88/32", "疑似暴力爆破登录接口自动封禁", "auto", 27, shiftIso(48 * 3600000), "system", now);
    ipRuleStmt.run("ipr_black_manual", "blacklist", "198.51.100.44/32", "异常爬虫高频抓题永久拉黑", "manual", 114, "", "admin", now);

    const geos = [
      ["10.20.8.42", "private", "中国", "上海市", "上海市", "校园网", "计算机教学楼", 0, "中国 上海市 · 校园内网"],
      ["180.168.42.19", "public", "中国", "上海市", "上海市", "中国电信", "Chinanet", 0, "中国 上海市 · 电信"],
      ["203.0.113.88", "public", "境外", "TEST-NET", "Unknown", "Unknown", "Scanner", 1, "高风险代理节点"],
      ["198.51.100.44", "public", "境外", "TEST-NET-2", "Unknown", "Unknown", "Crawler", 1, "已知爬虫节点"]
    ];
    for (const g of geos) {
      geoStmt.run(g[0], "IPv4", g[1], g[2], g[3], g[4], g[5], g[6], g[7], g[8], "seed", now, Date.now() + 7 * 86400000);
    }

    // L0 根密钥 + L1/L2/L3 分层密钥审计（覆盖 200 / 401 / 403 / 429）
    keyAuditStmt.run(
      `aka_${crypto.randomBytes(5).toString("hex")}`, "root", "系统全局根密钥", "root", "ak_root_",
      uAdmin.id, "root", "GET", "/api/admin/routes", "查询全量 API 路由清单", 200, 8, "127.0.0.1", "超管根密钥正常放行", shiftIso(-900000)
    );
    for (const k of demoKeys) {
      const allowIps = k.tier === "dev" ? ["127.0.0.1/32"] : (k.tier === "org" ? ["10.20.0.0/16", "127.0.0.1/32"] : []);
      keyStmt.run(
        k.id, k.name, hashApiKey(k.raw), k.raw.slice(0, 14), JSON.stringify(k.orgs), k.enabled,
        shiftIso(-10 * 86400000), shiftIso(-1800000),
        k.tier, JSON.stringify(k.scopes), JSON.stringify(k.methods), k.owner, "admin",
        k.exp, JSON.stringify(allowIps), 120, k.env, k.grace ? hashApiKey(`${k.raw}_prev`) : "", k.grace,
        k.hits, k.denies, k.lastStatus, k.lastRoute
      );
      keyAuditStmt.run(
        `aka_${crypto.randomBytes(5).toString("hex")}`, k.id, k.name, k.tier, k.raw.slice(0, 14),
        k.owner, k.tier, "GET", k.lastRoute, "接口常规调用", k.lastStatus, 12, "127.0.0.1",
        k.lastStatus === 200 ? "鉴权通过并返回数据" : "密钥已停用或过期，拒绝访问", shiftIso(-1800000)
      );
      if (k.denies > 0) {
        keyAuditStmt.run(
          `aka_${crypto.randomBytes(5).toString("hex")}`, k.id, k.name, k.tier, k.raw.slice(0, 14),
          k.owner, k.tier, "DELETE", "/api/admin/users/u_other", "越权动作拦截", 403, 4, "127.0.0.1", "缺少 delete 权限或超出管辖组织", shiftIso(-5400000)
        );
      }
    }
    keyAuditStmt.run(
      `aka_${crypto.randomBytes(5).toString("hex")}`, "ak_seed_org_cs", "计院教务 · 考试成绩同步 Key", "org", "ak_org_cs_coll",
      uDean.id, "org", "GET", "/api/exams/analytics", "触发单密钥频率限制", 429, 2, "10.20.1.10", "超出每分钟 120 次调用上限", shiftIso(-7200000)
    );
    // 追加历史调用日志至 36+ 条，支持弹窗内分页与按层级/状态码筛选
    const extraApiPaths = [
      ["GET", "/api/banks", "读取公开题库列表", 200],
      ["GET", "/api/admin/todo", "拉取项目规划清单", 200],
      ["GET", "/api/exams", "同步院系考试列表", 200],
      ["GET", "/api/admin/users", "读取管辖班级花名册", 200],
      ["POST", "/api/progress", "同步个人错题与笔记", 200],
      ["DELETE", "/api/banks/b_1", "越权删除题库被拦截", 403]
    ];
    for (let i = 0; i < 24; i += 1) {
      const k = demoKeys[i % demoKeys.length];
      const [m, p, lbl, code] = extraApiPaths[i % extraApiPaths.length];
      keyAuditStmt.run(
        `aka_${crypto.randomBytes(5).toString("hex")}`, k.id, k.name, k.tier, k.raw.slice(0, 14),
        k.owner, k.tier, m, p, lbl, code, 6 + (i % 19), i % 2 === 0 ? "127.0.0.1" : "10.20.1.10",
        code === 200 ? "鉴权放行" : "触发策略拦截", shiftIso(-(i + 3) * 3600000)
      );
    }

    // 9 条多端活跃会话 + 2 条已吊销历史会话（覆盖全部 4 种学习场景与多端分组）
    const sessions = [
      { u: uAdmin, devId: "dev_admin_mac", type: "desktop", model: "Mac Studio", os: "macOS 15.1", br: "Chrome 131", ip: "127.0.0.1", net: "loopback", loc: "本地回环", sec: 4200, act: "search", label: "搜题与运维巡检", stats: { practice: 1200, recite: 600, search: 2400 }, rev: 0, trusted: 1 },
      { u: uAdmin, devId: "dev_admin_ipad", type: "tablet", model: "iPad Pro", os: "iPadOS 18.1", br: "Safari 18", ip: "10.20.1.15", net: "private", loc: "中国 上海市 · 校园内网", sec: 980, act: "recite", label: "背题复盘：操作系统", stats: { recite: 980 }, rev: 0, trusted: 1 },
      { u: uDemo, devId: "dev_demo_mac", type: "desktop", model: "MacBook Pro", os: "macOS 15.1", br: "Chrome 131", ip: "10.20.8.42", net: "private", loc: "中国 上海市 · 校园内网", sec: 2640, act: "practice", label: "刷题中：操作系统", stats: { practice: 1840, recite: 500, search: 300 }, rev: 0, trusted: 1 },
      { u: uDemo, devId: "dev_demo_ipad", type: "tablet", model: "iPad Air", os: "iPadOS 18.1", br: "Safari 18", ip: "180.168.42.19", net: "public", loc: "中国 上海市 · 电信", sec: 840, act: "recite", label: "背题中：计算机网络", stats: { recite: 840 }, rev: 0, trusted: 1 },
      { u: uDemo, devId: "dev_demo_phone", type: "mobile", model: "iPhone 16", os: "iOS 18.1", br: "Safari Mobile", ip: "180.168.42.19", net: "public", loc: "中国 上海市 · 电信", sec: 360, act: "search", label: "搜题中：SQL 索引", stats: { search: 360 }, rev: 0, trusted: 0 },
      { u: uLin, devId: "dev_lin_win", type: "desktop", model: "ThinkPad X1", os: "Windows 11", br: "Edge 131", ip: "10.20.8.51", net: "private", loc: "中国 上海市 · 校园内网", sec: 3150, act: "exam", label: "考试中：综合摸底考", stats: { practice: 1500, exam: 1650 }, rev: 0, trusted: 1 },
      { u: uLin, devId: "dev_lin_and", type: "mobile", model: "Xiaomi 15", os: "Android 15", br: "Chrome Mobile", ip: "180.168.42.22", net: "public", loc: "中国 上海市 · 电信", sec: 420, act: "recite", label: "背题中：软件工程", stats: { recite: 420 }, rev: 0, trusted: 1 },
      { u: uDean, devId: "dev_dean_mac", type: "desktop", model: "iMac", os: "macOS 15.0", br: "Chrome 131", ip: "10.20.1.10", net: "private", loc: "中国 上海市 · 教务办公网", sec: 1120, act: "search", label: "巡检计院组织与考场", stats: { search: 1120 }, rev: 0, trusted: 1 },
      { u: uTeacher, devId: "dev_tea_win", type: "desktop", model: "Surface Pro", os: "Windows 11", br: "Edge 131", ip: "10.20.2.21", net: "private", loc: "中国 上海市 · 教务办公网", sec: 1450, act: "practice", label: "核对交互实验题样例", stats: { practice: 1450 }, rev: 0, trusted: 1 },
      // 已吊销历史会话
      { u: usersByName.stu_wang, devId: "dev_wang_old", type: "desktop", model: "Dell XPS", os: "Windows 10", br: "Firefox 132", ip: "180.168.42.88", net: "public", loc: "中国 上海市 · 电信", sec: 510, act: "practice", label: "已强制下线设备", stats: { practice: 510 }, rev: 1, trusted: 0 },
      { u: usersByName.stu_zhao, devId: "dev_zhao_old", type: "mobile", model: "Android Phone", os: "Android 14", br: "Chrome Mobile", ip: "180.168.42.91", net: "public", loc: "中国 上海市 · 电信", sec: 290, act: "exam", label: "异地异常会话已吊销", stats: { exam: 290 }, rev: 1, trusted: 0 }
    ];
    for (const s of sessions) {
      const sid = `ses_${crypto.randomBytes(6).toString("hex")}`;
      const summary = `${s.br} · ${s.os}`;
      sesStmt.run(
        sid, s.u.id, s.u.username, s.u.nickname, s.u.role || "student",
        s.devId, s.type, s.model, s.os, s.br, summary, s.ip, s.net, s.loc,
        JSON.stringify({ screen: s.type === "mobile" ? "390x844" : "1440x900", dpr: 2, netType: "wifi" }),
        shiftIso(-5400000), shiftIso(-90000), shiftIso(7 * 86400000), s.rev,
        s.sec, s.act, s.label, JSON.stringify(s.stats)
      );
      devStmt.run(`td_${crypto.randomBytes(5).toString("hex")}`, s.u.id, s.devId, `${s.model} (${s.br})`, s.type, s.os, s.ip, s.trusted, shiftIso(-5 * 86400000), now);
      loginStmt.run(
        `ll_${crypto.randomBytes(5).toString("hex")}`, s.u.id, s.u.username, s.u.nickname, s.u.role || "student",
        s.ip, s.loc, summary, `Mozilla/5.0 (${s.os}) ${s.br}`, "success", "", shiftIso(-3600000),
        s.net, s.type, s.model, s.os, s.br, s.devId, s.trusted ? "[]" : JSON.stringify(["新设备首次登录"]), sid
      );
    }

    // 失败登录日志
    loginStmt.run(
      `ll_${crypto.randomBytes(5).toString("hex")}`, usersByName.stu_disabled.id, "stu_disabled", "禁用测试账号", "student",
      "180.168.42.19", "中国 上海市 · 电信", "Chrome 131 · Windows 11", "Mozilla/5.0", "failed", "账号已被管理员禁用", shiftIso(-7200000),
      "public", "desktop", "PC", "Windows 11", "Chrome 131", "dev_dis_01", JSON.stringify(["账号已冻结"]), ""
    );
    loginStmt.run(
      `ll_${crypto.randomBytes(5).toString("hex")}`, usersByName.stu_locked.id, "stu_locked", "临时锁定账号", "student",
      "180.168.42.77", "中国 上海市 · 电信", "Edge 131 · Windows 11", "Mozilla/5.0", "failed", "连续密码错误触发临时锁定", shiftIso(-8600000),
      "public", "desktop", "PC", "Windows 11", "Edge 131", "dev_lck_01", JSON.stringify(["连续输错密码"]), ""
    );
    loginStmt.run(
      `ll_${crypto.randomBytes(5).toString("hex")}`, "", "root", "", "student",
      "203.0.113.88", "高风险代理节点", "curl/8.7", "curl/8.7", "failed", "连续密码错误触发风控封禁", shiftIso(-10800000),
      "public", "bot", "CLI", "Linux", "curl", "", JSON.stringify(["高频爆破探测", "高风险代理 IP"]), ""
    );

    // 10 类安全拦截事件全覆盖（high / warn / info）
    const events = [
      ["brute_force_ban", "high", "203.0.113.88", "高风险代理节点", "public", "root", "/api/auth/login", "1 分钟内连续 12 次口令爆破，已自动加入临时黑名单"],
      ["ip_blocked", "high", "198.51.100.44", "已知爬虫节点", "public", "", "/api/banks", "命中永久黑名单规则，拦截异常抓题访问"],
      ["account_locked", "high", "180.168.42.77", "中国 上海市 · 电信", "public", "stu_locked", "/api/auth/login", "连续 5 次密码错误，账号已自动临时锁定 2 小时"],
      ["exam_risk", "warn", "10.20.8.42", "中国 上海市 · 校园内网", "private", "stu_zhao", "/api/exams/heartbeat", "考场切屏达 3 次阈值，已记录异常风险标记"],
      ["proxy_blocked", "warn", "203.0.113.88", "高风险代理节点", "public", "", "/api/auth/register", "识别为高风险数据中心代理节点，拒绝公开注册"],
      ["bot_blocked", "warn", "203.0.113.88", "高风险代理节点", "public", "root", "/api/admin/users", "拦截非浏览器自动化脚本客户端探测请求"],
      ["rate_limited", "warn", "10.20.1.10", "中国 上海市 · 教务办公网", "private", "dean_cs", "/api/exams/analytics", "单分钟请求数触达限流阈值，触发 429 保护"],
      ["device_blocked", "warn", "180.168.42.19", "中国 上海市 · 电信", "public", "demo", "/api/exams/start", "移动端尝试进入仅限桌面端考试，已按设备策略拦截"],
      ["high_audit", "info", "127.0.0.1", "本地回环", "loopback", "admin", "/api/admin/security/sessions", "超级管理员触发高危会话踢出操作"],
      ["admin_login", "info", "127.0.0.1", "本地回环", "loopback", "admin", "/api/auth/login", "超级管理员通过可信设备完成安全登录"]
    ];
    for (let i = 0; i < events.length; i += 1) {
      const e = events[i];
      secStmt.run(`se_${crypto.randomBytes(5).toString("hex")}`, e[0], e[1], e[2], e[3], e[4], e[5], `dev_sec_${i + 1}`, "Web", e[6], e[7], shiftIso(-(i + 1) * 1800000));
    }

    // 14 条审计日志覆盖全部 3 个筛选分栏（普通/新增 5 + 策略变更 5 + 高危删除 4）
    const audits = [
      // 普通 / 新增 (ok / normal)
      ["admin", "admin", "scoped_key.create", "本地联调 · 规划与题库只读", "签发 L1 研发协作只读密钥并开启 GET 方法锁", "127.0.0.1"],
      ["dean_cs", "org_manager", "invite.create", "计科2301班", "新建班级专属注册邀请码 CS2301-JOIN（限 50 人）", "10.20.1.10"],
      ["admin", "admin", "ip_rule.add", "10.20.1.0/24", "新增教务办公网段至后台专属白名单", "127.0.0.1"],
      ["admin", "admin", "question.import", "操作系统 · 核心理论与实操", "批量导入全题型与 10 大交互实验示例试题", "127.0.0.1"],
      ["teacher_se", "org_manager", "exam.grade", "软件工程与 UML 阶段考核", "完成全部 10 份试卷复核并发布成绩单", "10.20.2.21"],
      // 策略变更 (warn -> 触发「策略变更」筛选计数)
      ["admin", "admin", "site.update", "site_feature_policy", "更新站点基础设置与 4 级优先级多通告", "127.0.0.1"],
      ["admin", "admin", "security.policy_update", "security_policy", "开启防爆破自动封禁与异常设备风险检测", "127.0.0.1"],
      ["admin", "admin", "org.managers", "数据2301班", "指派张教授跨院兼管数据2301班教务", "127.0.0.1"],
      ["admin", "admin", "org.feature_policy", "计科2302班", "为计科2302班单独覆写进度导出与榜单策略", "127.0.0.1"],
      ["teacher_se", "org_manager", "exam.grant_retake", "stu_zhao", "保留原交卷留痕并准予额外补考 1 次", "10.20.2.21"],
      // 高危删除 (danger -> 触发「高危删除」筛选计数)
      ["admin", "admin", "session.revoke", "stu_wang", "安全巡检强制踢出异常公网在线设备", "127.0.0.1"],
      ["admin", "admin", "user.kick", "stu_zhao", "考场切屏异常触发单人全端强制下线", "127.0.0.1"],
      ["admin", "admin", "ip_rule.delete", "192.0.2.99/32", "清理已过期的历史临时黑名单规则", "127.0.0.1"],
      ["admin", "admin", "question.delete", "qc-old-01", "删除测试导入的冗余重复废题", "127.0.0.1"]
    ];
    for (let i = 0; i < audits.length; i += 1) {
      const a = audits[i];
      auditStmt.run(`au_${crypto.randomBytes(5).toString("hex")}`, a[0], a[1], a[2], a[3], a[4], a[5], shiftIso(-(i + 1) * 1800000));
    }
    // 追加近 10 天历史登录轨迹、安全事件与审计日志，撑起分页与 24h / 7天 / 30天筛选
    const histUsers = [uAdmin, uDemo, uLin, uDean, uTeacher, usersByName.stu_chen, usersByName.stu_zhou, usersByName.stu_sun, usersByName.stu_xu, usersByName.stu_wang];
    for (let i = 0; i < 40; i += 1) {
      const hu = histUsers[i % histUsers.length];
      const isFail = i % 9 === 0;
      const ip = i % 3 === 0 ? "180.168.42.19" : `10.20.8.${30 + (i % 40)}`;
      const net = i % 3 === 0 ? "public" : "private";
      const loc = i % 3 === 0 ? "中国 上海市 · 电信" : "中国 上海市 · 校园内网";
      loginStmt.run(
        `ll_${crypto.randomBytes(5).toString("hex")}`, hu.id, hu.username, hu.nickname, hu.role || "student",
        ip, loc, i % 4 === 0 ? "Safari 18 · iPadOS 18" : "Chrome 131 · macOS", "Mozilla/5.0",
        isFail ? "failed" : "success", isFail ? "密码校验失败" : "", shiftIso(-(i + 4) * 6 * 3600000),
        net, i % 4 === 0 ? "tablet" : "desktop", i % 4 === 0 ? "iPad Air" : "MacBook Pro",
        i % 4 === 0 ? "iPadOS 18" : "macOS 15.1", i % 4 === 0 ? "Safari 18" : "Chrome 131",
        `dev_${hu.username}_h${i % 2}`, isFail ? JSON.stringify(["密码错误重试"]) : "[]", ""
      );
    }
    for (let i = 0; i < 18; i += 1) {
      const a = audits[i % audits.length];
      auditStmt.run(`au_${crypto.randomBytes(5).toString("hex")}`, a[0], a[1], a[2], a[3], `${a[4]}（历史巡检 #${i + 1}）`, a[5], shiftIso(-(i + 15) * 4 * 3600000));
    }
    for (let i = 0; i < 15; i += 1) {
      const e = events[i % events.length];
      secStmt.run(`se_${crypto.randomBytes(5).toString("hex")}`, e[0], e[1], e[2], e[3], e[4], e[5], `dev_sec_h${i + 1}`, "Web", e[6], `${e[7]}（记录 #${i + 1}）`, shiftIso(-(i + 12) * 5 * 3600000));
    }
  });

  // 显式落库安全风控策略与公网注册门禁策略（deviceLockEnabled 默认关以便本地自由切换测试账号登录）
  saveSecurityPolicy(dataDir, {
    bruteForce: { enabled: true, windowMinutes: 10, maxFailsPerIp: 15, banMinutes: 30, maxFailsPerUser: 5, lockMinutes: 15 },
    sessions: { maxConcurrentPerUser: 5, deviceLockEnabled: false, adminRequire2fa: false },
    watermark: { enabled: true, scenes: ["exam", "practice"], customText: "QuizSprint 内部测试防泄密" },
    rateLimit: { enabled: true, windowSeconds: 60, maxRequests: 300 }
  });
  db.prepare(`
    INSERT INTO kv_store (key, value_json) VALUES ('registration_policy', ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(JSON.stringify({ mode: "open", inviteCode: "", updatedAt: now }));

  // 全站与组织级功能策略覆写（让组织架构「功能策略」弹窗直接有数据）
  saveGlobalFeaturePolicy(dataDir, {
    allowUserAi: true,
    allowUser2fa: true,
    progressTransferMode: "self_signed",
    allowUserBankReset: true,
    allowUserHideLeaderboard: true
  });
  saveOrgPolicyOverride(dataDir, "org_cls_cs2302", { allowUserHideLeaderboard: false, progressTransferMode: "export_only" });
  saveOrgPolicyOverride(dataDir, "org_col_ds", { allowUser2fa: true, allowUserBankReset: false });

  // 站点配置（覆盖全部 4 级优先级 urgent/important/warn/info + 4 种受众 + 强弹窗 + 待生效/已过期/已暂停全生命周期）
  saveSiteConfig(dataDir, {
    siteName: "QuizSprint",
    subtitle: "本地全功能测试环境",
    allowGuestBrowse: true,
    allowUserClearStats: true,
    allowUserApiKeys: true,
    allowStudentDm: true,
    studentDmScope: "all",
    footerNote: "本地全量测试数据集 · 27 张表全功能零空缺",
    aboutIntro: "当前运行在 QuizSprint 本地全量测试数据集上，已预置多学期全分类题库、多状态防作弊考场、180 天学习热力图、艾宾浩斯待复习队列、完整安全风控日志与公开路线图投票，方便一站式验收全部功能。",
    announcements: [
      {
        id: "ann_seed_urgent",
        title: "【紧急】防作弊考场演练提醒（切屏超限自动告警）",
        content: "正式考场已开启全屏防作弊与 48px 隐形数字盲水印，请勿在考试期间切换标签页或使用外部截图工具。",
        priority: "urgent", audience: "logged_in", pinned: true, popup: true, enabled: true,
        actionLabel: "查看考场规则", actionRoute: "#exams"
      },
      {
        id: "ann_seed_important",
        title: "2026 秋季期中防作弊模拟考开放预约",
        content: "操作系统期中模拟考将于明日正式开考；「全题型综合能力摸底考」现已开放，点开即可体验刷题与主观实操判分！",
        priority: "important", audience: "all", pinned: true, popup: false, enabled: true,
        actionLabel: "前往在线考场", actionRoute: "#exams"
      },
      {
        id: "ann_seed_warn",
        title: "计科2301班 · SQL 实操小测截止提醒",
        content: "计科2301班专属数据库 SQL 实操小测已开启，请班级同学于 5 日内完成提交。",
        priority: "warn", audience: "orgs", targetOrgIds: ["org_cls_cs2301"], pinned: false, popup: false, enabled: true,
        actionLabel: "查看班级考试", actionRoute: "#exams"
      },
      {
        id: "ann_seed_info",
        title: "全站交互实验题库与课本重点速记手册已上线",
        content: "新增 PERT/CPM、DFD（排错+搭建）、判定表、黑白盒与 5 大 OS 全模式交互实验，以及课本重点速记手册。",
        priority: "info", audience: "all", pinned: false, popup: false, enabled: true,
        actionLabel: "体验交互实验", actionRoute: "#banks"
      },
      {
        id: "ann_seed_admin",
        title: "【管理提示】现有 3 份实操考卷、4 条未读反馈与孤儿附件待巡检",
        content: "综合能力摸底考有 3 份主观实操卷待人工阅卷，质量体检演示库含缺陷样例，系统维护页可直接测试孤儿附件扫描瘦身。",
        priority: "info", audience: "admin", pinned: false, popup: false, enabled: true,
        actionLabel: "前往学习统计", actionRoute: "#stats"
      },
      {
        id: "ann_seed_scheduled",
        title: "【待生效定时公告】期末冲刺周全真模考预告",
        content: "本条为未来生效的定时通告样例，用于在「通告管理」弹窗中演示「待生效」状态标签。",
        priority: "info", audience: "all", pinned: false, popup: false, enabled: true,
        startsAt: shiftIso(3 * 86400000), expiresAt: shiftIso(10 * 86400000)
      },
      {
        id: "ann_seed_expired",
        title: "【已过期归档】2025-2026 春季学期成绩复核已截止",
        content: "本条为已过期通告样例，用于在「通告管理」弹窗中演示「已过期」状态标签。",
        priority: "warn", audience: "all", pinned: false, popup: false, enabled: true,
        startsAt: shiftIso(-20 * 86400000), expiresAt: shiftIso(-2 * 86400000)
      },
      {
        id: "ann_seed_paused",
        title: "【已暂停草稿】系统夜间维护窗口演练通知",
        content: "本条为已暂停通告样例，用于在「通告管理」弹窗中演示「已暂停」状态开关。",
        priority: "warn", audience: "all", pinned: false, popup: false, enabled: false
      }
    ],
    examNotices: [
      { title: "操作系统期中防作弊模拟考", timeText: "明日全天开放", duration: "45 分钟", note: "启用全屏、锁死首台设备与 48px 盲水印" },
      { title: "计算机网络随堂测验", timeText: "进行中（口令 NET2026）", duration: "30 分钟", note: "限计算机与软件学院 · PC 端校园网" }
    ]
  });

  db.prepare("DELETE FROM kv_store WHERE key = 'content_updates'").run();
  const cu1 = appendContentUpdate(dataDir, { category: "题库", title: "新增《核心课程 · 课本重点速记手册》与加密押题库", detail: "覆盖全部 5 类题库性质（理论/课本重点/实践/综合/真题），加密口令 QS2026" });
  appendContentUpdate(dataDir, { category: "题库", title: "补齐 10 大交互实验全预设模式（DFD 搭建 / 白盒陷阱 / OS 全模式）", detail: "支持 RR 调度、LRU 置换、SCAN 磁盘、动态分区与位示图换算" });
  appendContentUpdate(dataDir, { category: "考试", title: "发布 11 场全状态示例考试（含补考授权、超时会话与教师评语）", detail: "覆盖即将开考、进行中、口令+IP+PC 限考、班级定向与近 60 天历史趋势" });
  appendContentUpdate(dataDir, { category: "运维", title: "完成全站 27 张表 + 全功能扩展项测试数据灌库", detail: "含 180 天热力图、艾宾浩斯待复习、全分栏审计、10 类风控事件与公开路线图投票" });
  // 预置 2 条高置信示例设备机型档案（演示登录轨迹/在线会话机型徽标、悬浮卡与完整研判报告）
  db.prepare(`
    INSERT OR REPLACE INTO device_profiles (
      device_id, hardware_hash, similar_hash, primary_model, brand, category, confidence,
      candidates_json, specs_json, risk_note, summary, source, hardware_snapshot_json,
      recorded_by, recorded_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "dev_admin_mac", "HW-SEEDMAC00001", "SIM-SEEDMAC00001", "Apple MacBook Pro 14 2024", "Apple", "笔记本电脑", "高",
    JSON.stringify([
      { model: "Apple MacBook Pro 14 2024 (M4 Pro 12核)", match: "高", note: "120Hz P3 屏 + Apple M4 Pro + 12 线程完全吻合" },
      { model: "Apple MacBook Pro 14 2024 (M4 Pro 14核)", match: "低", note: "CPU 核心数高于报告的 12 线程" }
    ]),
    JSON.stringify({ cpu: "Apple M4 Pro · 12核 ARM64", gpu: "Apple M4 Pro 16核 GPU (Metal)", display: "14.2\" 3024×1964 · 120Hz · P3 · 非触控", memory: "24GB 统一内存（浏览器报告 16GB）" }),
    "无虚拟化、软件渲染或 UA 伪造痕迹",
    "高度符合 Apple MacBook Pro 14 英寸 M4 Pro 12 核基础版。",
    "ai_paste", "{}", "admin", shiftIso(-3600000), shiftIso(-3600000)
  );

  // 标记 admin 已读首条历史动态 + 紧急弹窗避免反复打扰，同时保留其余未读项
  if (cu1?.entry?.id) {
    markUserSeenUpdates(dataDir, uAdmin.id, [cu1.entry.id, "ann:ann_seed_urgent:1"]);
  }
};
