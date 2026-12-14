import fs from "node:fs";
import path from "node:path";
import { withTx } from "../../lib/core/db.mjs";
import { formatShanghaiDate, formatShanghaiIso, shanghaiNowIso } from "../../lib/core/shanghai-time.mjs";
import { BASE_EGG_IDS, COLLECTOR_EGG_ID } from "../../lib/stores/user-eggs.mjs";

const makeAvatarSvg = (label, bg) => `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="48" fill="${bg}"/><text x="48" y="57" text-anchor="middle" font-family="sans-serif" font-size="32" font-weight="bold" fill="#ffffff">${label}</text></svg>`;

const makeEggsJson = (count, muyuCount = 0, legend = false) => {
  const minute = shanghaiNowIso().slice(0, 16).replace("T", " ");
  const unlocked = {};
  const limit = legend ? BASE_EGG_IDS.length : Math.min(count, BASE_EGG_IDS.length);
  for (let i = 0; i < limit; i += 1) {
    unlocked[BASE_EGG_IDS[i]] = minute;
  }
  if (legend) unlocked[COLLECTOR_EGG_ID] = minute;
  return JSON.stringify({
    unlocked,
    muyuCount,
    skinsUnlocked: legend || count >= 5,
    legendSkinUnlocked: legend,
    lastNightNotice: count >= 6 ? formatShanghaiDate(new Date()) : ""
  });
};

/** 创建 4 级组织树（16 节点）与 42 个全角色测试账号（含头像、2FA、传奇收藏家、多级兼管与全边界状态） */
export const seedOrgsAndUsers = (db, userStore, preservedAdmin, uploadsDir = "") => {
  const now = shanghaiNowIso();
  const orgUnits = [
    { id: "org_col_cs", name: "计算机与软件学院", type: "college", parentId: "", sort: 1 },
    { id: "org_col_ds", name: "数据科学与人工智能学院", type: "college", parentId: "", sort: 2 },
    { id: "org_maj_cs", name: "计算机科学与技术", type: "major", parentId: "org_col_cs", sort: 1 },
    { id: "org_maj_se", name: "软件工程", type: "major", parentId: "org_col_cs", sort: 2 },
    { id: "org_maj_ds", name: "数据科学与大数据技术", type: "major", parentId: "org_col_ds", sort: 1 },
    { id: "org_maj_ai", name: "人工智能", type: "major", parentId: "org_col_ds", sort: 2 },
    { id: "org_grd_cs23", name: "2023级", type: "grade", parentId: "org_maj_cs", sort: 1 },
    { id: "org_grd_se23", name: "2023级", type: "grade", parentId: "org_maj_se", sort: 1 },
    { id: "org_grd_ds23", name: "2023级", type: "grade", parentId: "org_maj_ds", sort: 1 },
    { id: "org_grd_ai24", name: "2024级", type: "grade", parentId: "org_maj_ai", sort: 1 },
    { id: "org_cls_cs2301", name: "计科2301班", type: "class", parentId: "org_grd_cs23", sort: 1 },
    { id: "org_cls_cs2302", name: "计科2302班", type: "class", parentId: "org_grd_cs23", sort: 2 },
    { id: "org_cls_se2301", name: "软工2301班", type: "class", parentId: "org_grd_se23", sort: 1 },
    { id: "org_cls_se2302", name: "软工2302班", type: "class", parentId: "org_grd_se23", sort: 2 },
    { id: "org_cls_ds2301", name: "数据2301班", type: "class", parentId: "org_grd_ds23", sort: 1 },
    { id: "org_cls_ai2401", name: "智科2401班", type: "class", parentId: "org_grd_ai24", sort: 1 }
  ];

  const insertOrg = db.prepare(`
    INSERT INTO org_units (id, name, type, parent_id, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  withTx(db, () => {
    for (const o of orgUnits) insertOrg.run(o.id, o.name, o.type, o.parentId, o.sort, now, now);
  });

  let adminUser = preservedAdmin;
  if (!adminUser) {
    adminUser = userStore.register({ username: "admin", password: "admin123", nickname: "系统超管", role: "admin" }).user;
  }

  // 生成 6 张真实 SVG 头像文件并绑定核心账号，支持个人中心头像展示与「恢复默认」测试
  const avatarMap = {
    admin: ["seed-avatar-admin.svg", "管", "#2563eb"],
    dean_cs: ["seed-avatar-dean.svg", "李", "#0f766e"],
    teacher_se: ["seed-avatar-teacher.svg", "张", "#7c3aed"],
    demo: ["seed-avatar-demo.svg", "演", "#ea580c"],
    stu_lin: ["seed-avatar-lin.svg", "林", "#1d4ed8"],
    stu_zhou: ["seed-avatar-zhou.svg", "周", "#db2777"]
  };
  if (uploadsDir) {
    fs.mkdirSync(uploadsDir, { recursive: true });
    for (const [fname, ch, color] of Object.values(avatarMap)) {
      fs.writeFileSync(path.join(uploadsDir, fname), makeAvatarSvg(ch, color));
    }
    db.prepare("UPDATE users SET avatar = ? WHERE id = ?").run(`/uploads/${avatarMap.admin[0]}`, adminUser.id);
  }

  const classRoster = [
    ["org_cls_cs2301", "计科2301班"],
    ["org_cls_cs2302", "计科2302班"],
    ["org_cls_se2301", "软工2301班"],
    ["org_cls_se2302", "软工2302班"],
    ["org_cls_ds2301", "数据2301班"],
    ["org_cls_ai2401", "智科2401班"]
  ];

  const extraStudents = [
    ["stu_yang", "杨子豪", 0], ["stu_huang", "黄思琪", 0], ["stu_song", "宋嘉明", 0],
    ["stu_ma", "马若涵", 1], ["stu_luo", "罗俊熙", 1], ["stu_liang", "梁雨菲", 1],
    ["stu_gao", "高泽宇", 2], ["stu_guo", "郭雅文", 2], ["stu_xie", "谢明哲", 2],
    ["stu_han", "韩语桐", 3], ["stu_tang", "唐浩宇", 3], ["stu_feng", "冯诗涵", 3],
    ["stu_yu", "于子墨", 4], ["stu_dong", "董佳怡", 4], ["stu_xiao", "萧晨曦", 4],
    ["stu_cheng", "程思远", 5], ["stu_cao", "曹婉清", 5], ["stu_yuan", "袁浩然", 5],
    ["stu_deng", "邓知行", 0], ["stu_pan", "潘星辰", 2]
  ].map(([username, nickname, ci], i) => ({
    username,
    nickname,
    orgId: classRoster[ci][0],
    groupName: classRoster[ci][1],
    goal: 20 + (i % 5) * 10,
    eggs: 2 + (i % 9),
    muyu: (i + 1) * 9,
    theme: ["light", "bay", "leaf", "dark", "paper", "sage"][i % 6]
  }));

  const specs = [
    // 4 个分级组织管理员（含学院级/专业级/年级级/班级级 + 跨院兼管，2 人开启 2FA）
    { username: "dean_cs", nickname: "李院长（计院）", orgId: "org_col_cs", groupName: "计算机与软件学院", goal: 30, eggs: 5, theme: "bay", totp: 1 },
    { username: "teacher_se", nickname: "张教授（软工教研）", orgId: "org_maj_se", groupName: "软件工程", goal: 25, eggs: 4, theme: "paper", totp: 1 },
    { username: "counselor_ds", nickname: "王辅导员（数智院）", orgId: "org_col_ds", groupName: "数据科学与人工智能学院", goal: 25, eggs: 3, theme: "mist" },
    { username: "monitor_cs2301", nickname: "林学委（计科2301）", orgId: "org_cls_cs2301", groupName: "计科2301班", goal: 40, eggs: 7, theme: "emerald" },
    // 12 个核心活跃学员
    { username: "demo", nickname: "演示同学", orgId: "org_cls_cs2301", groupName: "计科2301班", goal: 30, eggs: 11, muyu: 128, theme: "light" },
    { username: "stu_lin", nickname: "林知远", orgId: "org_cls_cs2301", groupName: "计科2301班", goal: 50, eggs: 15, muyu: 216, theme: "midnight", legend: true },
    { username: "stu_chen", nickname: "陈思涵", orgId: "org_cls_cs2301", groupName: "计科2301班", goal: 40, eggs: 8, muyu: 66, theme: "leaf" },
    { username: "stu_wang", nickname: "王浩然", orgId: "org_cls_cs2302", groupName: "计科2302班", goal: 35, eggs: 6, muyu: 40, theme: "coral" },
    { username: "stu_zhao", nickname: "赵明轩", orgId: "org_cls_cs2302", groupName: "计科2302班", goal: 30, eggs: 5, muyu: 20, theme: "dark" },
    { username: "stu_zhou", nickname: "周雨桐", orgId: "org_cls_se2301", groupName: "软工2301班", goal: 45, eggs: 9, muyu: 108, theme: "plum" },
    { username: "stu_wu", nickname: "吴嘉诚", orgId: "org_cls_se2301", groupName: "软工2301班", goal: 25, eggs: 3, muyu: 12, theme: "sage" },
    { username: "stu_zheng", nickname: "郑可欣", orgId: "org_cls_se2302", groupName: "软工2302班", goal: 35, eggs: 6, muyu: 54, theme: "mist" },
    { username: "stu_sun", nickname: "孙宇航", orgId: "org_cls_ds2301", groupName: "数据2301班", goal: 40, eggs: 7, muyu: 88, theme: "peacock" },
    { username: "stu_li", nickname: "李欣怡", orgId: "org_cls_ds2301", groupName: "数据2301班", goal: 30, eggs: 4, muyu: 18, theme: "citrus" },
    { username: "stu_he", nickname: "何俊杰", orgId: "org_cls_ai2401", groupName: "智科2401班", goal: 30, eggs: 2, muyu: 5, theme: "terminal" },
    { username: "stu_xu", nickname: "许若琳", orgId: "org_cls_ai2401", groupName: "智科2401班", goal: 50, eggs: 10, muyu: 112, theme: "gilded" },
    // 20 个扩展班级学员（撑起全站 42 人分页与每班 5~6 人排行榜）
    ...extraStudents,
    // 5 个边界状态账号
    { username: "stu_disabled", nickname: "禁用测试账号", orgId: "org_cls_cs2302", groupName: "计科2302班", disabled: 1 },
    { username: "stu_locked", nickname: "临时锁定账号", orgId: "org_cls_se2302", groupName: "软工2302班", lockedUntil: formatShanghaiIso(Date.now() + 2 * 3600 * 1000) },
    { username: "stu_resetpwd", nickname: "首次强制改密账号", orgId: "org_cls_ds2301", groupName: "数据2301班", mustChangePwd: 1 },
    { username: "stu_hidden", nickname: "隐身学霸", orgId: "org_cls_cs2301", groupName: "计科2301班", hideLb: 1, excludeRank: 1, goal: 60, eggs: 12 },
    { username: "stu_unassigned", nickname: "自由注册学员", orgId: "", groupName: "", goal: 20, eggs: 1 }
  ];

  const usersByName = { admin: adminUser };
  const updateExtra = db.prepare(`
    UPDATE users
    SET org_id = ?, group_name = ?, disabled = ?, must_change_password = ?,
        hide_leaderboard = ?, exclude_from_ranking = ?, locked_until = ?,
        totp_enabled = ?, totp_secret = ?, avatar = ?,
        daily_goal_json = ?, preferences_json = ?, eggs_json = ?
    WHERE id = ?
  `);

  for (const s of specs) {
    const res = userStore.register({ username: s.username, password: "123456", nickname: s.nickname, role: "student" });
    if (res.error) throw new Error(`创建测试账号 ${s.username} 失败: ${res.error}`);
    const u = res.user;
    const av = avatarMap[s.username] ? `/uploads/${avatarMap[s.username][0]}` : "";
    updateExtra.run(
      s.orgId || "",
      s.groupName || "",
      s.disabled ? 1 : 0,
      s.mustChangePwd ? 1 : 0,
      s.hideLb ? 1 : 0,
      s.excludeRank ? 1 : 0,
      s.lockedUntil || "",
      s.totp ? 1 : 0,
      s.totp ? "JBSWY3DPEHPK3PXP" : "",
      av,
      JSON.stringify({ enabled: true, dailyTarget: s.goal || 20, minutesTarget: Math.round((s.goal || 20) * 1.2) }),
      JSON.stringify({ theme: s.theme || "auto", accent: "theme", density: "normal", eggMode: "full" }),
      makeEggsJson(s.eggs || 0, s.muyu || 0, Boolean(s.legend)),
      u.id
    );
    usersByName[s.username] = { ...u, orgId: s.orgId || "", groupName: s.groupName || "" };
  }

  const mgrStmt = db.prepare("INSERT INTO org_managers (org_id, user_id, created_at) VALUES (?, ?, ?)");
  withTx(db, () => {
    mgrStmt.run("org_col_cs", usersByName.dean_cs.id, now);
    mgrStmt.run("org_maj_se", usersByName.teacher_se.id, now);
    mgrStmt.run("org_cls_ds2301", usersByName.teacher_se.id, now);
    mgrStmt.run("org_col_ds", usersByName.counselor_ds.id, now);
    mgrStmt.run("org_cls_cs2301", usersByName.monitor_cs2301.id, now);
  });

  return { orgUnits, usersByName };
};
