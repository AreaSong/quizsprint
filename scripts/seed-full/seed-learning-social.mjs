import crypto from "node:crypto";
import { withTx } from "../../lib/core/db.mjs";
import { formatShanghaiDate, formatShanghaiDateTime, formatShanghaiIso, shanghaiNowIso } from "../../lib/core/shanghai-time.mjs";
import { createUserMessage } from "../../lib/stores/message-store.mjs";
import { BASE_EGG_IDS, COLLECTOR_EGG_ID } from "../../lib/stores/user-eggs.mjs";

const daysAgoDate = (n) => formatShanghaiDate(new Date(Date.now() - n * 86400000));
const hoursAgoIso = (h) => formatShanghaiIso(Date.now() - h * 3600000);

const buildMockHistory = (pool, idx) => {
  const total = Math.min(pool.length, 10);
  const w1 = pool.slice(0, 2).map((q) => q.id);
  const w2 = pool.slice(1, 5).map((q) => q.id);
  return [
    {
      id: `m_seed_${idx}_1`,
      at: formatShanghaiDateTime(Date.now() - 18 * 3600000),
      score: 88, totalScore: 100, passScore: 60,
      correctCount: Math.max(1, total - 1), totalCount: total, wrongIds: w1.slice(0, 1)
    },
    {
      id: `m_seed_${idx}_2`,
      at: formatShanghaiDateTime(Date.now() - 4 * 86400000),
      score: 74, totalScore: 100, passScore: 60,
      correctCount: Math.max(1, total - 2), totalCount: total, wrongIds: w1
    },
    {
      id: `m_seed_${idx}_3`,
      at: formatShanghaiDateTime(Date.now() - 9 * 86400000),
      score: 52, totalScore: 100, passScore: 60,
      correctCount: Math.max(1, Math.floor(total * 0.5)), totalCount: total, wrongIds: w2
    }
  ];
};

/** 写入跨题库刷题进度（含待复习 SRS/模糊题/模拟考历史）、45 天热力图、易错榜、多轮私信与多状态反馈 */
export const seedLearningAndSocial = (db, dataDir, store, userStore, { banks, usersByName }) => {
  const now = shanghaiNowIso();
  const nowMs = Date.now();
  const bankList = [
    banks.bankOsTheory,
    banks.bankOsLab,
    banks.bankNet,
    banks.bankSe,
    banks.bankDb,
    banks.bankDemo
  ];
  const pools = Object.fromEntries(bankList.map((b) => [b.id, store.loadBankQuestions(b.id)]));

  // 给 admin 本人同步设置每日学习目标与全 15 枚彩蛋（传奇收藏家 legend 段位），打开个人中心/彩蛋图鉴即完整体验
  const minute = shanghaiNowIso().slice(0, 16).replace("T", " ");
  const adminUnlocked = Object.fromEntries([...BASE_EGG_IDS, COLLECTOR_EGG_ID].map((id) => [id, minute]));
  db.prepare("UPDATE users SET daily_goal_json = ?, eggs_json = ? WHERE id = ?").run(
    JSON.stringify({ enabled: true, dailyTarget: 35, minutesTarget: 45 }),
    JSON.stringify({ unlocked: adminUnlocked, muyuCount: 168, skinsUnlocked: true, legendSkinUnlocked: true, lastNightNotice: formatShanghaiDate(new Date()) }),
    usersByName.admin.id
  );

  const learners = [
    { name: "admin", ratio: 0.85, acc: 0.88, days: 180, basePerDay: 24 },
    { name: "stu_lin", ratio: 0.92, acc: 0.93, days: 180, basePerDay: 28 },
    { name: "demo", ratio: 0.78, acc: 0.84, days: 180, basePerDay: 20 },
    { name: "stu_xu", ratio: 0.86, acc: 0.90, days: 150, basePerDay: 22 },
    { name: "stu_zhou", ratio: 0.74, acc: 0.85, days: 90, basePerDay: 17 },
    { name: "stu_chen", ratio: 0.68, acc: 0.82, days: 80, basePerDay: 16 },
    { name: "stu_sun", ratio: 0.65, acc: 0.80, days: 70, basePerDay: 15 },
    { name: "stu_zheng", ratio: 0.60, acc: 0.78, days: 60, basePerDay: 14 },
    { name: "stu_wang", ratio: 0.54, acc: 0.74, days: 50, basePerDay: 12 },
    { name: "stu_wu", ratio: 0.48, acc: 0.71, days: 45, basePerDay: 11 },
    { name: "stu_zhao", ratio: 0.42, acc: 0.64, days: 40, basePerDay: 10 },
    { name: "stu_li", ratio: 0.38, acc: 0.76, days: 35, basePerDay: 9 },
    { name: "stu_he", ratio: 0.30, acc: 0.72, days: 30, basePerDay: 8 },
    { name: "dean_cs", ratio: 0.55, acc: 0.91, days: 45, basePerDay: 12 },
    { name: "teacher_se", ratio: 0.62, acc: 0.94, days: 45, basePerDay: 14 },
    { name: "counselor_ds", ratio: 0.40, acc: 0.86, days: 30, basePerDay: 10 },
    { name: "monitor_cs2301", ratio: 0.80, acc: 0.88, days: 90, basePerDay: 18 },
    { name: "stu_hidden", ratio: 0.95, acc: 0.96, days: 120, basePerDay: 30 },
    { name: "stu_unassigned", ratio: 0.25, acc: 0.70, days: 14, basePerDay: 6 },
    // 扩展 20 名班级学员也全部灌入进度与 21 天曲线，保证各班排行榜饱满
    ...[
      "stu_yang", "stu_huang", "stu_song", "stu_ma", "stu_luo", "stu_liang",
      "stu_gao", "stu_guo", "stu_xie", "stu_han", "stu_tang", "stu_feng",
      "stu_yu", "stu_dong", "stu_xiao", "stu_cheng", "stu_cao", "stu_yuan",
      "stu_deng", "stu_pan"
    ].map((name, i) => ({
      name,
      ratio: 0.35 + (i % 5) * 0.11,
      acc: 0.68 + (i % 6) * 0.04,
      days: 18 + (i % 4) * 7,
      basePerDay: 8 + (i % 7) * 2
    }))
  ];

  const updateProgMeta = db.prepare(`
    UPDATE user_progress
    SET study_seconds = ?, last_studied_at = ?, mastered_count = ?, wrong_count = ?, notes_count = ?, counts_synced = 1
    WHERE user_id = ? AND bank_id = ?
  `);

  const wrongAcc = new Map();
  for (let idx = 0; idx < learners.length; idx += 1) {
    const cfg = learners[idx];
    const u = usersByName[cfg.name];
    if (!u) continue;
    for (let bi = 0; bi < bankList.length; bi += 1) {
      const bank = bankList[bi];
      const pool = pools[bank.id];
      const take = Math.max(1, Math.min(pool.length, Math.round(pool.length * cfg.ratio)));
      const records = {};
      const wrongIds = [];
      const wrongStreaks = {};
      const fuzzyIds = [];
      const srs = {};
      const favoriteIds = [];
      const masteredIds = [];
      const notes = {};

      for (let qi = 0; qi < take; qi += 1) {
        const q = pool[qi];
        const isCorrect = ((qi * 7 + idx * 3 + bi) % 100) / 100 < cfg.acc;
        records[q.id] = { selected: isCorrect ? q.answers : ["错误选项"], correct: isCorrect };
        const wKey = `${bank.id}::${q.id}`;
        const cur = wrongAcc.get(wKey) || { bankId: bank.id, qid: q.id, wrong: 0, attempt: 0 };
        cur.attempt += 1;
        if (!isCorrect) {
          wrongIds.push(q.id);
          wrongStreaks[q.id] = 1 + (qi % 3);
          srs[q.id] = { level: 0, dueAt: nowMs - (qi + 1) * 3600 * 1000, status: "again" };
          cur.wrong += 1;
        } else if (qi % 5 === 1) {
          // 模糊题 + 艾宾浩斯到期，触发首页/学习中心「今日待复习」队列
          fuzzyIds.push(q.id);
          srs[q.id] = { level: 1, dueAt: nowMs - 2 * 3600 * 1000, status: "fuzzy" };
        } else if (qi % 2 === 0) {
          masteredIds.push(q.id);
          srs[q.id] = { level: 3, dueAt: nowMs + 7 * 86400000, status: "good" };
        }
        wrongAcc.set(wKey, cur);
        if ((qi + idx) % 4 === 0) favoriteIds.push(q.id);
        if (qi === 0 || qi === 3) {
          notes[q.id] = `【${u.nickname}笔记】考前重点复盘「${q.chapter || "核心考点"}」，注意区分易混概念。`;
        }
      }

      userStore.saveBankProgress(u.id, bank.id, {
        records,
        wrongIds,
        wrongStreaks,
        fuzzyIds,
        srs,
        favoriteIds,
        masteredIds,
        notes,
        mockHistory: bi < 4 ? buildMockHistory(pool, idx * 10 + bi) : [],
        lastIndex: Math.min(take, pool.length - 1)
      });
      updateProgMeta.run(
        take * 105 + idx * 140,
        hoursAgoIso(idx + bi),
        masteredIds.length,
        wrongIds.length,
        Object.keys(notes).length,
        u.id,
        bank.id
      );
    }
  }

  const dailyStmt = db.prepare(`
    INSERT INTO user_daily_stats
      (user_id, stat_date, answered, correct, seconds, practice_seconds, recite_seconds, exam_seconds, search_seconds, active_sessions)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, stat_date) DO UPDATE SET
      answered = excluded.answered, correct = excluded.correct, seconds = excluded.seconds,
      practice_seconds = excluded.practice_seconds, recite_seconds = excluded.recite_seconds,
      exam_seconds = excluded.exam_seconds, search_seconds = excluded.search_seconds,
      active_sessions = excluded.active_sessions
  `);
  const wrongStmt = db.prepare(`
    INSERT INTO question_wrong_stats (bank_id, question_id, wrong_count, attempt_count, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(bank_id, question_id) DO UPDATE SET
      wrong_count = excluded.wrong_count, attempt_count = excluded.attempt_count, updated_at = excluded.updated_at
  `);

  withTx(db, () => {
    for (let idx = 0; idx < learners.length; idx += 1) {
      const cfg = learners[idx];
      const u = usersByName[cfg.name];
      if (!u) continue;
      for (let d = 0; d < cfg.days; d += 1) {
        const wave = 0.65 + (((d * 5 + idx * 3) % 8) * 0.1);
        const ans = Math.max(3, Math.round(cfg.basePerDay * wave));
        const cor = Math.min(ans, Math.max(1, Math.round(ans * cfg.acc)));
        const pSec = ans * 38;
        const rSec = Math.round(ans * 18);
        const eSec = d % 4 === 0 ? 780 : 0;
        const sSec = 95 + (d % 4) * 40;
        dailyStmt.run(u.id, daysAgoDate(d), ans, cor, pSec + rSec + eSec + sSec, pSec, rSec, eSec, sSec, 1 + (d % 3));
      }
    }
    for (const st of wrongAcc.values()) {
      if (st.wrong > 0) wrongStmt.run(st.bankId, st.qid, st.wrong + 2, st.attempt + 5, now);
    }
  });

  // 站内消息（系统通知 + 管理员定向通知 + admin/demo/老师多轮私信）与拉黑样例
  const uAdmin = usersByName.admin;
  const uDean = usersByName.dean_cs;
  const uTeacher = usersByName.teacher_se;
  const uDemo = usersByName.demo;
  const uLin = usersByName.stu_lin;
  const uChen = usersByName.stu_chen;

  const dmPair = (from, to, text, unreadForTo = false) => {
    createUserMessage(dataDir, {
      userId: to.id, kind: "dm", category: "dm", title: `来自 ${from.nickname} 的私信`,
      content: text, senderId: from.id, senderName: from.nickname, peerId: from.id, actionRoute: "#messages", isRead: !unreadForTo
    });
    createUserMessage(dataDir, {
      userId: from.id, kind: "dm", category: "dm", title: `发给 ${to.nickname} 的私信`,
      content: text, senderId: from.id, senderName: from.nickname, peerId: to.id, actionRoute: "#messages", isRead: true
    });
  };

  // admin 的分级通知（覆盖 urgent/important/warn/info + general/ops/feedback/exam）与多轮私信
  createUserMessage(dataDir, {
    userId: uAdmin.id, kind: "system", category: "ops",
    title: "【紧急告警】检测到 203.0.113.88 高频口令爆破并已自动封禁",
    content: "风控引擎已将该 IP 加入 48 小时临时黑名单，可前往安全中心查看拦截详情。",
    senderName: "安全风控中心", actionRoute: "#security", meta: { priority: "urgent" }, isRead: false
  });
  createUserMessage(dataDir, {
    userId: uAdmin.id, kind: "system", category: "feedback",
    title: "收到待处理的学员新反馈（含客户端诊断包）",
    content: "林知远反馈 iPad 横屏拖拽体验，郑可欣附带了弱网诊断包，请前往系统与维护查看。",
    senderName: "反馈中心", actionRoute: "#system", meta: { priority: "important" }, isRead: false
  });
  createUserMessage(dataDir, {
    userId: uAdmin.id, kind: "system", category: "exam",
    title: "综合能力摸底考有 3 份实操卷待人工阅卷",
    content: "请前往「在线考试 → 交卷与阅卷」完成主观实操题批改并发布最终成绩。",
    senderName: "考试中心", actionRoute: "#exams", meta: { priority: "warn" }, isRead: true
  });
  createUserMessage(dataDir, {
    userId: uAdmin.id, kind: "system", category: "general",
    title: "本地全量测试环境已就绪（27 张表 + 全功能零缺口）",
    content: "已预置 4 级组织树、42 个账号、9 个全分类题库、11 场防作弊考试与 180 天热力图。",
    senderName: "QuizSprint 运维助手", actionRoute: "#banks", meta: { priority: "info" }, isRead: true
  });
  dmPair(uDean, uAdmin, "你好！计院这周的《计算机网络》防作弊测验已配置口令 NET2026，麻烦确认下校园网白名单是否生效。", false);
  dmPair(uAdmin, uDean, "已核实，10.20.0.0/16 校园网段已加全局白名单，且开考默认开启 48px 隐形盲水印。", false);
  dmPair(uDean, uAdmin, "收到，另外数据2301班已授权张教授跨院兼管，测试非常顺畅！", true);
  dmPair(uTeacher, uAdmin, "软件工程阶段考核 10 份卷子已全部复核完毕，给赵明轩批了一次补考机会。", true);
  dmPair(uDemo, uAdmin, "老师您好，操作系统银行家算法那道题解析非常清楚，感谢及时更新！", true);

  // 学员侧消息与私信
  createUserMessage(dataDir, {
    userId: uDemo.id, kind: "system", category: "exam",
    title: "新考试提醒：操作系统期中防作弊模拟考明日开考",
    content: "请提前检查浏览器全屏权限与网络状态，切屏超过 2 次将触发异常告警。",
    senderName: "考试中心", actionRoute: "#exams", isRead: false
  });
  createUserMessage(dataDir, {
    userId: uDemo.id, kind: "admin", category: "notice",
    title: "计科2301班本周实验提交提醒",
    content: "请于本周五 22:00 前在「操作系统 · 五大交互实验合集」完成进程调度与页面置换练习。",
    senderId: uTeacher.id, senderName: uTeacher.nickname, actionRoute: "#banks", isRead: true
  });
  dmPair(uLin, uDemo, "Hi，操作系统 PV 同步那道实操题你笔记里写的口诀挺清楚的，晚上一起复盘银行家算法？", true);
  dmPair(uDemo, uLin, "好呀，我刚在学习中心整理完今日待复习队列，晚上 8 点自习室见！", false);

  // 拉黑关系样例（admin 与 stu_chen 均有屏蔽记录方便测试解除屏蔽）
  const blkStmt = db.prepare("INSERT OR IGNORE INTO user_message_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)");
  blkStmt.run(uChen.id, usersByName.stu_zhao.id, now);
  blkStmt.run(uAdmin.id, usersByName.stu_disabled.id, now);

  // 多状态、多类型用户反馈（覆盖全部 5 种 kind 与 3 种 status）
  const fbStmt = db.prepare(`
    INSERT INTO user_feedback
      (id, kind, status, user_id, username, nickname, org_path, guest_name, route, content,
       diagnostic_json, diag_error_count, diag_event_count, diag_req_ids,
       admin_note, admin_reply, replied_at, ip, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const diagSample = JSON.stringify({
    schema: "quizsprint-diagnostics-v1",
    exportedAt: hoursAgoIso(3),
    mode: "snapshot",
    app: { version: "2.0.0", route: "#practice" },
    client: { ua: "Mozilla/5.0 Chrome/131.0", viewport: "1440x900" },
    summary: { totalEvents: 12, errorEvents: 1, recentRequestIds: ["req_demo_8a12", "req_demo_8a19"] },
    events: [{ ts: hoursAgoIso(3), level: "error", msg: "Network timeout while syncing lab draft" }]
  });
  const feedbacks = [
    {
      kind: "content", status: "resolved", u: uDemo, org: "计算机与软件学院 / 计科2301班", route: "#practice",
      content: "操作系统银行家算法表格题的 Available 初始值建议在解析里标出计算公式，方便自查。",
      note: "已补充解析", reply: "感谢指正！已在题目解析中补充 Available 与 Need 矩阵的逐步推导。", repliedAt: hoursAgoIso(4), h: 12
    },
    {
      kind: "bug", status: "unread", u: uLin, org: "计算机与软件学院 / 计科2301班", route: "#exams",
      content: "在 iPad 横屏参加防作弊考试时，拖拽排序题偶发滚动穿透，希望优化触摸手势。",
      note: "", reply: "", repliedAt: "", h: 2
    },
    {
      kind: "diagnostics", status: "read", u: usersByName.stu_zhou, org: "计算机与软件学院 / 软工2301班", route: "#practice",
      content: "校园网切换 Wi-Fi 时交卷草稿提示超时，已附带自动采集的诊断包。",
      diag: diagSample, errCnt: 1, evtCnt: 12, reqIds: "req_demo_8a12,req_demo_8a19",
      note: "已确认弱网重试正常", reply: "", repliedAt: "", h: 5
    },
    {
      kind: "suggestion", status: "unread", u: usersByName.stu_sun, org: "数据科学与人工智能学院 / 数据2301班", route: "#stats",
      content: "希望学习统计页支持按科目对比近 14 天的正确率变化曲线，考前复盘更直观。",
      note: "", reply: "", repliedAt: "", h: 8
    },
    {
      kind: "feedback", status: "resolved", u: null, guest: "访客同学（体验）", org: "", route: "#banks",
      content: "访客浏览模式体验很顺畅，交互实验画布加载速度也很快！",
      note: "正向反馈归档", reply: "感谢体验，欢迎注册账号解锁云端错题本与在线模拟考。", repliedAt: hoursAgoIso(18), h: 26
    },
    {
      kind: "content", status: "unread", u: usersByName.stu_chen, org: "计算机与软件学院 / 计科2301班", route: "#practice",
      content: "计算机网络子网划分题建议补充二进制掩码展开示意，初学更容易一眼看懂。",
      note: "", reply: "", repliedAt: "", h: 14
    },
    {
      kind: "suggestion", status: "read", u: usersByName.stu_xu, org: "数据科学与人工智能学院 / 智科2401班", route: "#learning",
      content: "今日待复习队列非常好用，希望能支持按科目二次筛选后一键打印空白复习卷。",
      note: "纳入下个迭代评估", reply: "", repliedAt: "", h: 20
    },
    {
      kind: "bug", status: "resolved", u: usersByName.stu_wang, org: "计算机与软件学院 / 计科2302班", route: "#exams",
      content: "考场切屏提示弹窗关闭后焦点偶尔未回到填空输入框。",
      note: "已修复聚焦逻辑", reply: "已在最新版本修复弹窗关闭后的焦点回位问题。", repliedAt: hoursAgoIso(30), h: 36
    },
    {
      kind: "diagnostics", status: "unread", u: usersByName.stu_zheng, org: "计算机与软件学院 / 软工2302班", route: "#search",
      content: "在宿舍弱网下搜题翻页耗时偏高，附上客户端自动采集诊断日志。",
      diag: diagSample, errCnt: 1, evtCnt: 12, reqIds: "req_demo_9b01",
      note: "", reply: "", repliedAt: "", h: 4
    },
    {
      kind: "content", status: "read", u: usersByName.stu_yang, org: "计算机与软件学院 / 计科2301班", route: "#practice",
      content: "数据结构加密押题库中红黑树一题解析很到位，希望能再加几道 B+ 树分裂例题。",
      note: "已转交教研组补题", reply: "", repliedAt: "", h: 48
    }
  ];
  withTx(db, () => {
    for (const f of feedbacks) {
      const ts = hoursAgoIso(f.h);
      fbStmt.run(
        `fb_${crypto.randomBytes(5).toString("hex")}`,
        f.kind, f.status,
        f.u?.id || "", f.u?.username || "", f.u?.nickname || "", f.org || "", f.guest || "",
        f.route, f.content,
        f.diag || "", f.errCnt || 0, f.evtCnt || 0, f.reqIds || "",
        f.note || "", f.reply || "", f.repliedAt || "",
        "10.20.8.42", ts, ts
      );
    }
  });
};
