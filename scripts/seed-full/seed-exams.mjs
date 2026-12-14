import crypto from "node:crypto";
import { withTx } from "../../lib/core/db.mjs";
import { formatShanghaiIso, shanghaiNowIso } from "../../lib/core/shanghai-time.mjs";
import { grantExamRetake } from "../../lib/services/exam-accommodations.mjs";
import { saveExamSecurityMeta } from "../../lib/services/exam-security.mjs";

const shiftIso = (msOffset) => formatShanghaiIso(Date.now() + msOffset);

/** 创建 11 场全状态在线考试、真实安全配置、全状态会话、多档交卷（含教师评语与终端画像）及盲水印溯源记录 */
export const seedExamsAndSessions = (db, dataDir, store, examStore, { banks, usersByName }) => {
  const osPool = store.loadBankQuestions(banks.bankOsTheory.id);
  const netPool = store.loadBankQuestions(banks.bankNet.id);
  const sePool = store.loadBankQuestions(banks.bankSe.id);
  const dbPool = store.loadBankQuestions(banks.bankDb.id);
  const demoPool = store.loadBankQuestions(banks.bankDemo.id);

  // 1. 即将开考（明天开考 -> 触发首页即将开考横幅）
  const osPick = osPool.slice(0, 8);
  const examUpcoming = examStore.createExam({
    title: "2026 秋 · 操作系统期中防作弊模拟考",
    bankId: banks.bankOsTheory.id,
    bankName: banks.bankOsTheory.name,
    durationMinutes: 45,
    passScore: 60,
    maxTabSwitches: 2,
    disableCopy: true,
    showAnswerAfterSubmit: false,
    startTime: shiftIso(24 * 3600 * 1000),
    endTime: shiftIso(48 * 3600 * 1000),
    maxAttempts: 2,
    selectedQuestionIds: osPick.map((q) => q.id),
    createdBy: usersByName.admin.id
  }, osPool).exam;
  saveExamSecurityMeta(dataDir, examUpcoming.id, {
    enableWatermark: true,
    requireFullscreen: true,
    deviceMode: "lock_first"
  });

  // 2. 进行中 · 带访问码 + 限校园网 IP + 限 PC 设备 + 交卷后隐藏答案
  const netPick = netPool.slice(0, 8);
  const examNetLive = examStore.createExam({
    title: "计算机网络 · 随堂防作弊测验（口令 NET2026）",
    bankId: banks.bankNet.id,
    bankName: banks.bankNet.name,
    durationMinutes: 30,
    passScore: 60,
    accessCode: "NET2026",
    maxTabSwitches: 3,
    disableCopy: true,
    showAnswerAfterSubmit: false,
    startTime: shiftIso(-2 * 3600 * 1000),
    endTime: shiftIso(7 * 24 * 3600 * 1000),
    targetOrgIds: ["org_col_cs"],
    selectedQuestionIds: netPick.map((q) => q.id),
    createdBy: usersByName.dean_cs.id
  }, netPool).exam;
  saveExamSecurityMeta(dataDir, examNetLive.id, {
    allowedIps: ["10.20.0.0/16", "127.0.0.1/32"],
    allowedDevices: ["pc"],
    enableWatermark: true,
    requireFullscreen: true,
    deviceMode: "single_kick"
  });

  // 3. 进行中 · 无访问码（点开即考，含主观实操题与待人工阅卷卷 + 2 个活跃会话）
  const compPick = ["os-01", "os-03", "os-05", "os-07", "os-11", "os-13"]
    .map((id) => osPool.find((q) => q.id === id))
    .filter(Boolean);
  const examLiveOpen = examStore.createExam({
    title: "全题型综合能力摸底考（点开即考 · 含实操待阅卷）",
    bankId: banks.bankOsTheory.id,
    bankName: banks.bankOsTheory.name,
    durationMinutes: 40,
    passScore: 60,
    maxTabSwitches: 3,
    multiPartialScore: true,
    fillPartialScore: true,
    enableWatermark: true,
    startTime: shiftIso(-12 * 3600 * 1000),
    endTime: shiftIso(14 * 24 * 3600 * 1000),
    selectedQuestionIds: compPick.map((q) => q.id),
    questionScores: { "os-01": 15, "os-03": 15, "os-05": 15, "os-07": 10, "os-11": 20, "os-13": 25 },
    createdBy: usersByName.admin.id
  }, osPool).exam;
  saveExamSecurityMeta(dataDir, examLiveOpen.id, { enableWatermark: true, deviceMode: "single_kick" });

  // 4. 已结束（先开放交卷再回写结束时间，保证 10 份多档成绩完整入库 + 盲水印溯源档案）
  const sePick = ["se-01", "se-02", "se-03", "se-04", "se-05", "se-06", "se-07"]
    .map((id) => sePool.find((q) => q.id === id))
    .filter(Boolean);
  const examEnded = examStore.createExam({
    title: "软件工程与 UML 阶段考核（已结考 · 完整分析）",
    bankId: banks.bankSe.id,
    bankName: banks.bankSe.name,
    durationMinutes: 35,
    passScore: 60,
    startTime: shiftIso(-10 * 24 * 3600 * 1000),
    endTime: "",
    selectedQuestionIds: sePick.map((q) => q.id),
    questionScores: { "se-01": 10, "se-02": 15, "se-03": 15, "se-04": 10, "se-05": 10, "se-06": 20, "se-07": 20 },
    createdBy: usersByName.teacher_se.id
  }, sePool).exam;
  saveExamSecurityMeta(dataDir, examEnded.id, { enableWatermark: true, deviceMode: "single_kick" });

  // 5. 定向班级专项考（仅计科2301班可见，含 targetGroups 与 deviceMode: multi）
  const dbPick = dbPool.slice(0, 6);
  const examClassOnly = examStore.createExam({
    title: "计科2301班 · 数据库 SQL 实操小测",
    bankId: banks.bankDb.id,
    bankName: banks.bankDb.name,
    durationMinutes: 25,
    passScore: 60,
    targetGroups: ["计科2301班"],
    targetOrgIds: ["org_cls_cs2301"],
    startTime: shiftIso(-24 * 3600 * 1000),
    endTime: shiftIso(5 * 24 * 3600 * 1000),
    selectedQuestionIds: dbPick.map((q) => q.id),
    createdBy: usersByName.monitor_cs2301.id
  }, dbPool).exam;
  saveExamSecurityMeta(dataDir, examClassOnly.id, { enableWatermark: false, deviceMode: "multi" });

  // 构造提交记录
  const submitFor = (exam, pool, u, no, rate, tabSwitches = 0, usedSeconds = 600, manualDone = true) => {
    const answers = {};
    for (let i = 0; i < exam.questionIds.length; i += 1) {
      const q = pool.find((item) => item.id === exam.questionIds[i]);
      if (!q) continue;
      const shouldCorrect = (i / exam.questionIds.length) < rate;
      if (q.type === "6" || q.type === "4") {
        answers[q.id] = [shouldCorrect ? "已按标准步骤完整作答（含边界条件校验与关键同步原语）。" : "仅写出部分思路，缺少边界判断。"];
      } else if (shouldCorrect) {
        answers[q.id] = q.answers;
      } else {
        answers[q.id] = q.options?.[0] && !q.answers.includes(q.options[0]) ? [q.options[0]] : ["干扰错误项"];
      }
    }
    const res = examStore.submitExam(exam.id, {
      userId: u.id,
      studentName: u.nickname,
      studentNo: no,
      answers,
      tabSwitches,
      usedSeconds
    });
    if (res?.submission) {
      db.prepare(`
        UPDATE exam_submissions
        SET start_ip = ?, submit_ip = ?, ip_location = ?, device_id = ?, device_summary = ?
        WHERE id = ?
      `).run(
        "10.20.8.42", "10.20.8.42", "中国 上海市 · 校园内网",
        `dev_${u.username}_01`, "Chrome 131 · macOS", res.submission.id
      );
    }
    if (res?.submission && !manualDone) {
      db.prepare("UPDATE exam_submissions SET manual_graded = 0 WHERE id = ?").run(res.submission.id);
    }
    if (res?.submission && tabSwitches >= 2) {
      db.prepare("UPDATE exam_submissions SET risk_flags_json = ? WHERE id = ?")
        .run(JSON.stringify(["切屏频次偏高", "答题速率异常"]), res.submission.id);
    }
    return res?.submission;
  };

  const activeStudents = [
    ["demo", "20230101", 0.92, 0, 740],
    ["stu_lin", "20230102", 1.0, 0, 620],
    ["stu_chen", "20230103", 0.85, 1, 880],
    ["stu_wang", "20230201", 0.72, 2, 950],
    ["stu_zhao", "20230202", 0.45, 3, 410],
    ["stu_zhou", "20230301", 0.90, 0, 710],
    ["stu_wu", "20230302", 0.65, 1, 1020],
    ["stu_zheng", "20230401", 0.78, 0, 815],
    ["stu_sun", "20230501", 0.82, 0, 690],
    ["stu_xu", "20240102", 0.95, 0, 580]
  ];

  // 给综合摸底考提交 7 份（含 admin 本人、教师已批改评语卷 + 3 份待人工阅卷）
  const adminSub = submitFor(examLiveOpen, osPool, usersByName.admin, "ADMIN001", 0.95, 0, 520, true);
  if (adminSub) {
    examStore.gradeSubmission(examLiveOpen.id, adminSub.id, {
      "os-13": { score: 24, comment: "PV 同步原语顺序严谨，信号量初值定义准确，扣 1 分用于演示人工评语。" }
    });
  }
  for (let i = 0; i < 6; i += 1) {
    const [uname, sno, rate, tabs, sec] = activeStudents[i];
    const sub = submitFor(examLiveOpen, osPool, usersByName[uname], sno, rate, tabs, sec, i >= 3);
    if (sub && i === 3) {
      examStore.gradeSubmission(examLiveOpen.id, sub.id, {
        "os-13": { score: 18, comment: "思路基本正确，注意先执行 P(empty) 再执行 P(mutex) 避免死锁。" }
      });
    }
  }
  // 给已结考软件工程考试提交全部 10 份（完整多档分布），随后回写结束时间与历史交卷时间
  for (let i = 0; i < activeStudents.length; i += 1) {
    const [uname, sno, rate, tabs, sec] = activeStudents[i];
    const sub = submitFor(examEnded, sePool, usersByName[uname], sno, rate, tabs, sec, true);
    if (sub) {
      db.prepare("UPDATE exam_submissions SET submitted_at = ? WHERE id = ?")
        .run(shiftIso((-3 * 24 + i) * 3600 * 1000), sub.id);
    }
  }
  db.prepare("UPDATE exams SET end_time = ? WHERE id = ?")
    .run(shiftIso(-2 * 24 * 3600 * 1000), examEnded.id);
  // 准予补考样例：给不及格/切屏考生额外授予补考额度（保留原交卷留痕）
  grantExamRetake(db, examEnded.id, usersByName.stu_zhao.id, 1);
  grantExamRetake(db, examLiveOpen.id, usersByName.stu_wang.id, 1);
  // 给计科2301班专项考提交 3 份
  for (let i = 0; i < 3; i += 1) {
    const [uname, sno, rate, tabs, sec] = activeStudents[i];
    submitFor(examClassOnly, dbPool, usersByName[uname], sno, rate, tabs, sec, true);
  }

  // 写入全状态考场会话（active 进行中 2 条 + expired 刚超时 1 条 + submitted 已交卷 2 条）
  const now = shanghaiNowIso();
  const sessStmt = db.prepare(`
    INSERT INTO exam_sessions
      (id, exam_id, user_id, student_key, student_name, student_no, started_at, expires_at,
       draft_answers_json, tab_switches, status, updated_at, start_ip, device_id, device_summary, client_token, active_device, takeover_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const wmStmt = db.prepare(`
    INSERT INTO watermark_traces
      (trace_id, exam_id, exam_title, session_id, user_id, username, nickname, student_name, student_no, org_label, device_id, device_summary, ip, ip_location, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  withTx(db, () => {
    const sessionSpecs = [
      { u: usersByName.stu_sun, no: "20230501", tabs: 1, status: "active", exp: shiftIso(30 * 60 * 1000), ip: "10.20.9.15", dev: "Safari · iPadOS 18", takeover: shiftIso(-12 * 60 * 1000) },
      { u: usersByName.stu_li, no: "20230502", tabs: 2, status: "active", exp: shiftIso(18 * 60 * 1000), ip: "10.20.9.18", dev: "Edge 131 · Windows 11", takeover: "" },
      { u: usersByName.stu_he, no: "20240101", tabs: 0, status: "expired", exp: shiftIso(-15 * 60 * 1000), ip: "10.20.9.22", dev: "Chrome 131 · Windows 11", takeover: "" },
      { u: usersByName.demo, no: "20230101", tabs: 0, status: "submitted", exp: shiftIso(-60 * 60 * 1000), ip: "10.20.8.42", dev: "Chrome 131 · macOS", takeover: "" },
      { u: usersByName.stu_lin, no: "20230102", tabs: 0, status: "submitted", exp: shiftIso(-55 * 60 * 1000), ip: "10.20.8.51", dev: "Edge 131 · Windows 11", takeover: "" }
    ];
    for (const item of sessionSpecs) {
      const sid = `es_${crypto.randomBytes(6).toString("hex")}`;
      sessStmt.run(
        sid, examLiveOpen.id, item.u.id, `u:${item.u.id}`, item.u.nickname, item.no,
        shiftIso(-45 * 60 * 1000), item.exp,
        JSON.stringify({ "os-01": ["时间片用完"], "os-07": ["错误"] }),
        item.tabs, item.status, now, item.ip, `dev_${item.u.username}_exam`, item.dev, `tok_${sid}`, item.dev, item.takeover
      );
      if (item.status === "active") {
        wmStmt.run(
          `WM-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
          examLiveOpen.id, examLiveOpen.title, sid, item.u.id, item.u.username, item.u.nickname,
          item.u.nickname, item.no, "数据科学与人工智能学院 / 数据2301班",
          `dev_${item.u.username}_exam`, item.dev, item.ip, "中国 上海市 · 校园内网", now
        );
      }
    }
    // 给已结考也写入 12 条隐形盲水印溯源样本（供溯源反查与列表测试）
    for (let i = 0; i < 10; i += 1) {
      const [uname, sno] = activeStudents[i];
      const u = usersByName[uname];
      wmStmt.run(
        `WM-SE2026-${String(i + 1).padStart(2, "0")}`, examEnded.id, examEnded.title, `es_hist_${i + 1}`,
        u.id, u.username, u.nickname, u.nickname, sno, `计算机与软件学院 / ${u.groupName || "计科2301班"}`,
        `dev_${uname}_01`, "Chrome 131 · macOS", `10.20.8.${40 + i}`, "中国 上海市 · 校园内网",
        shiftIso(-3 * 24 * 3600 * 1000)
      );
    }
  });

  // 追加 6 场近 60 天已结考历史测验（让 admin / demo / 核心学员在「学习统计 → 考试趋势」呈现完整多点曲线）
  const historyDefs = [
    { title: "操作系统 · 进程与死锁阶段测验", bank: banks.bankOsTheory, pool: osPool, daysAgo: 52, scores: [0.68, 0.75, 0.88, 0.62, 0.80] },
    { title: "计算机网络 · 子网划分与路由小测", bank: banks.bankNet, pool: netPool, daysAgo: 44, scores: [0.74, 0.82, 0.90, 0.70, 0.78] },
    { title: "操作系统 · 虚拟存储与页面置换测验", bank: banks.bankOsTheory, pool: osPool, daysAgo: 35, scores: [0.80, 0.78, 0.92, 0.85, 0.72] },
    { title: "数据库系统 · SQL 查询与索引测验", bank: banks.bankDb, pool: dbPool, daysAgo: 26, scores: [0.84, 0.88, 0.95, 0.76, 0.82] },
    { title: "计算机网络 · TCP 拥塞控制与 HTTPS 测验", bank: banks.bankNet, pool: netPool, daysAgo: 17, scores: [0.88, 0.85, 0.94, 0.82, 0.90] },
    { title: "综合学科 · 期中前全真热身考", bank: banks.bankSe, pool: sePool, daysAgo: 8, scores: [0.92, 0.90, 0.96, 0.86, 0.88] }
  ];
  const trendUsers = [
    [usersByName.admin, "ADMIN001"],
    [usersByName.demo, "20230101"],
    [usersByName.stu_lin, "20230102"],
    [usersByName.stu_chen, "20230103"],
    [usersByName.stu_zhou, "20230301"]
  ];
  const histExams = [];
  for (const h of historyDefs) {
    const pick = h.pool.slice(0, Math.min(8, h.pool.length));
    const ex = examStore.createExam({
      title: h.title,
      bankId: h.bank.id,
      bankName: h.bank.name,
      durationMinutes: 30,
      passScore: 60,
      enableWatermark: true,
      startTime: shiftIso(-(h.daysAgo + 2) * 86400000),
      endTime: "",
      selectedQuestionIds: pick.map((q) => q.id),
      createdBy: usersByName.admin.id
    }, h.pool).exam;
    for (let ti = 0; ti < trendUsers.length; ti += 1) {
      const [u, sno] = trendUsers[ti];
      const sub = submitFor(ex, h.pool, u, sno, h.scores[ti], ti === 3 ? 1 : 0, 520 + ti * 60, true);
      if (sub) {
        db.prepare("UPDATE exam_submissions SET submitted_at = ? WHERE id = ?")
          .run(shiftIso(-h.daysAgo * 86400000 + ti * 1200000), sub.id);
      }
    }
    db.prepare("UPDATE exams SET end_time = ?, created_at = ? WHERE id = ?")
      .run(shiftIso(-(h.daysAgo - 1) * 86400000), shiftIso(-(h.daysAgo + 3) * 86400000), ex.id);
    histExams.push(ex);
  }

  void demoPool;
  return { examUpcoming, examNetLive, examLiveOpen, examEnded, examClassOnly, histExams };
};
