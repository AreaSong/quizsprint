import fs from "node:fs";
import path from "node:path";
import { formatShanghaiDate } from "../../lib/core/shanghai-time.mjs";
import { OS_LAB_QUESTIONS, OS_THEORY_QUESTIONS, NET_QUESTIONS } from "./questions-os-net.mjs";
import { COMPREHENSIVE_DEMO_QUESTIONS, DB_QUESTIONS, SE_QUESTIONS } from "./questions-se-db.mjs";
import { NET_EXTRA_QUESTIONS, OS_EXTRA_QUESTIONS, SE_DB_EXTRA_QUESTIONS, TEXTBOOK_NOTES_QUESTIONS } from "./questions-extra.mjs";

const WINFORM_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="270" viewBox="0 0 520 270">
  <rect width="520" height="270" rx="10" fill="#f8fafc" stroke="#cbd5e1" stroke-width="2"/>
  <rect width="520" height="34" rx="10" fill="#1e40af"/>
  <rect y="20" width="520" height="14" fill="#1e40af"/>
  <text x="16" y="22" font-family="sans-serif" font-size="13" font-weight="bold" fill="#ffffff">FormLogin - 系统登录窗口</text>
  <text x="38" y="76" font-family="sans-serif" font-size="13" fill="#334155">用户名：</text>
  <rect x="115" y="54" width="230" height="32" rx="5" fill="#ffffff" stroke="#94a3b8"/>
  <text x="360" y="75" font-family="monospace" font-size="12" fill="#2563eb">Name: txtUser</text>
  <text x="38" y="124" font-family="sans-serif" font-size="13" fill="#334155">密  码：</text>
  <rect x="115" y="102" width="230" height="32" rx="5" fill="#ffffff" stroke="#94a3b8"/>
  <text x="360" y="123" font-family="monospace" font-size="12" fill="#2563eb">Name: txtPwd (*)</text>
  <rect x="115" y="150" width="16" height="16" rx="3" fill="#ffffff" stroke="#64748b"/>
  <text x="140" y="163" font-family="sans-serif" font-size="12.5" fill="#334155">记住账号</text>
  <rect x="115" y="194" width="102" height="34" rx="6" fill="#2563eb"/>
  <text x="148" y="216" font-family="sans-serif" font-size="13" font-weight="bold" fill="#ffffff">登 录</text>
  <rect x="242" y="194" width="102" height="34" rx="6" fill="#e2e8f0" stroke="#94a3b8"/>
  <text x="275" y="216" font-family="sans-serif" font-size="13" fill="#1e293b">退 出</text>
</svg>`;

const SE_FLOW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="300" viewBox="0 0 560 300">
  <defs><marker id="arr" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L0,6 L7,3 z" fill="#475569"/></marker></defs>
  <rect width="560" height="300" rx="10" fill="#ffffff" stroke="#e2e8f0"/>
  <rect x="210" y="16" width="140" height="34" rx="17" fill="#dbeafe" stroke="#2563eb"/>
  <text x="280" y="38" text-anchor="middle" font-family="sans-serif" font-size="12.5" font-weight="bold" fill="#1e3a8a">开始：提交订单</text>
  <line x1="280" y1="50" x2="280" y2="74" stroke="#475569" stroke-width="1.5" marker-end="url(#arr)"/>
  <polygon points="280,78 365,112 280,146 195,112" fill="#fef3c7" stroke="#d97706" stroke-width="1.5"/>
  <text x="280" y="116" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="bold" fill="#92400e">库存是否充足？</text>
  <line x1="195" y1="112" x2="115" y2="112" stroke="#475569" stroke-width="1.5" marker-end="url(#arr)"/>
  <text x="155" y="104" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#dc2626">否 (N)</text>
  <rect x="20" y="92" width="90" height="40" rx="6" fill="#fee2e2" stroke="#dc2626"/>
  <text x="65" y="116" text-anchor="middle" font-family="sans-serif" font-size="11.5" fill="#991b1b">提示库存不足</text>
  <line x1="280" y1="146" x2="280" y2="174" stroke="#475569" stroke-width="1.5" marker-end="url(#arr)"/>
  <text x="298" y="164" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#15803d">是 (Y)</text>
  <rect x="190" y="178" width="180" height="36" rx="6" fill="#dcfce7" stroke="#16a34a"/>
  <text x="280" y="200" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#14532d">扣减库存并生成支付单</text>
  <line x1="280" y1="214" x2="280" y2="240" stroke="#475569" stroke-width="1.5" marker-end="url(#arr)"/>
  <rect x="210" y="244" width="140" height="34" rx="17" fill="#e2e8f0" stroke="#475569"/>
  <text x="280" y="265" text-anchor="middle" font-family="sans-serif" font-size="12.5" font-weight="bold" fill="#0f172a">结束流程</text>
  <path d="M65,132 L65,261 L204,261" fill="none" stroke="#475569" stroke-width="1.5" marker-end="url(#arr)"/>
</svg>`;

const TCP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="260" viewBox="0 0 540 260">
  <defs><marker id="tarr" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L0,6 L7,3 z" fill="#2563eb"/></marker></defs>
  <rect width="540" height="260" rx="10" fill="#f8fafc" stroke="#cbd5e1"/>
  <rect x="40" y="18" width="110" height="32" rx="6" fill="#dbeafe" stroke="#2563eb"/>
  <text x="95" y="39" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="bold" fill="#1e3a8a">Client</text>
  <rect x="390" y="18" width="110" height="32" rx="6" fill="#dcfce7" stroke="#16a34a"/>
  <text x="445" y="39" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="bold" fill="#14532d">Server</text>
  <line x1="95" y1="50" x2="95" y2="242" stroke="#94a3b8" stroke-dasharray="4 4"/>
  <line x1="445" y1="50" x2="445" y2="242" stroke="#94a3b8" stroke-dasharray="4 4"/>
  <line x1="95" y1="84" x2="438" y2="112" stroke="#2563eb" stroke-width="2" marker-end="url(#tarr)"/>
  <text x="270" y="88" text-anchor="middle" font-family="monospace" font-size="12" fill="#1d4ed8">1. SYN=1, seq=x</text>
  <line x1="445" y1="138" x2="102" y2="166" stroke="#16a34a" stroke-width="2" marker-end="url(#tarr)"/>
  <text x="270" y="142" text-anchor="middle" font-family="monospace" font-size="12" fill="#15803d">2. SYN=1, ACK=1, seq=y, ack=x+1</text>
  <line x1="95" y1="196" x2="438" y2="224" stroke="#2563eb" stroke-width="2" marker-end="url(#tarr)"/>
  <text x="270" y="200" text-anchor="middle" font-family="monospace" font-size="12" fill="#1d4ed8">3. ACK=1, seq=x+1, ack=y+1 (ESTABLISHED)</text>
</svg>`;

const offsetDate = (days) => formatShanghaiDate(new Date(Date.now() + days * 86400000));

// 最小合法 1x1 蓝色 PNG（满足 SAFE_UPLOAD_NAME 的 png/jpg/webp/gif 校验，确保 .qsbak 含图备份与孤儿扫描 100% 命中）
const SAMPLE_PNG_BUF = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

/** 写入配图附件、2 学期 / 4 科目 / 9 题库（全 5 类 BANK_CATEGORIES + 加密库 + 质量体检库 + 151 题） */
export const seedBanksAndQuestions = (db, store, uploadsDir) => {
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(path.join(uploadsDir, "seed-winform-login.svg"), WINFORM_SVG);
  fs.writeFileSync(path.join(uploadsDir, "seed-se-flowchart.svg"), SE_FLOW_SVG);
  fs.writeFileSync(path.join(uploadsDir, "seed-tcp-handshake.svg"), TCP_SVG);
  fs.writeFileSync(path.join(uploadsDir, "seed-diagram-ref.png"), SAMPLE_PNG_BUF);
  fs.writeFileSync(path.join(uploadsDir, "seed-orphan-unused.png"), SAMPLE_PNG_BUF);

  const subOs = store.createSubject({
    name: "操作系统原理", term: "2026-2027 秋季学期", examDate: offsetDate(14),
    description: "涵盖进程调度、死锁同步、虚拟存储、文件系统与 5 大 OS 交互实验"
  }).subject;
  const subNet = store.createSubject({
    name: "计算机网络", term: "2026-2027 秋季学期", examDate: offsetDate(22),
    description: "TCP/IP 体系结构、子网划分、拥塞控制与 HTTPS 握手实操"
  }).subject;
  const subSe = store.createSubject({
    name: "软件工程与测试", term: "2026-2027 秋季学期", examDate: offsetDate(30),
    description: "UML 建模、流程图、WinForms 编码与 PERT/DFD/判定表/黑白盒交互实验"
  }).subject;
  const subDb = store.createSubject({
    name: "数据库系统概论", term: "2025-2026 春季学期", examDate: offsetDate(-60),
    description: "往期核心课程：事务隔离级别、B+ 树索引、范式与 SQL 实操"
  }).subject;
  const sortStmt = db.prepare("UPDATE subjects SET sort_order = ? WHERE id = ?");
  [subOs, subNet, subSe, subDb].forEach((s, i) => sortStmt.run(i + 1, s.id));

  // 完整覆盖 BANK_CATEGORIES 全部 5 种分类与多种自定义分组 folder
  const bankOsTheory = store.createBank({
    name: "操作系统 · 核心理论与实操（40 题）", subjectId: subOs.id, category: "theory", folder: "核心必修",
    description: "覆盖 0~8 题型与高频难点，单库 40 题支持试题管理分页与深度筛选"
  }).bank;
  const bankOsLab = store.createBank({
    name: "操作系统 · 五大交互实验合集（全模式）", subjectId: subOs.id, category: "practice", folder: "交互实验",
    description: "覆盖 FCFS/RR 进程调度、银行家算法、FIFO/LRU 页面置换、SSTF/SCAN 磁盘调度及地址变换/动态分区/位示图"
  }).bank;
  const bankNotes = store.createBank({
    name: "核心课程 · 课本重点速记手册", subjectId: subOs.id, category: "notes", folder: "考前速记",
    description: "专供考前背诵的课本重点卡片（点击直达背题模式，含对比表格与口诀）"
  }).bank;
  const bankNet = store.createBank({
    name: "计算机网络 · 历年真题与抓包实操（35 题）", subjectId: subNet.id, category: "exam", folder: "真题冲刺",
    description: "传输层握手、拥塞控制、子网划分、协议配对与历年真题强化"
  }).bank;
  const bankSe = store.createBank({
    name: "软件工程 · UML/流程图与测试实验", subjectId: subSe.id, category: "comprehensive", folder: "工程实战",
    description: "包含题干配图、答案防剧透流程图，及 PERT/DFD(排错+自由搭建)/判定表/黑盒/白盒(全覆盖+陷阱) 交互实验"
  }).bank;
  const bankDb = store.createBank({
    name: "数据库系统 · SQL 与事务索引真题", subjectId: subDb.id, category: "exam", folder: "真题冲刺",
    description: "ACID、SQLite WAL、执行顺序拖动、覆盖索引与高频 SQL 聚合统计实操"
  }).bank;
  const bankDemo = store.createBank({
    name: "QuizSprint 新手全题型体验库", subjectId: subSe.id, category: "comprehensive", folder: "快速体验",
    description: "快速体验平台全题型交互、防作弊考场与学习统计闭环的轻量热身库"
  }).bank;
  const bankEncrypted = store.createBank({
    name: "数据结构 · 加密押题库（口令 QS2026）", subjectId: subOs.id, category: "exam", folder: "加密押题",
    password: "QS2026",
    description: "带访问密码的加密题库样例（解锁密码：QS2026），测试加密解锁与防泄密"
  }).bank;
  // 故意不归属任何科目（subjectId = ""），覆盖「未分类题库」分组与质量体检缺陷样例
  const bankQuality = store.createBank({
    name: "题库质量体检 · 缺陷演示库", subjectId: "", category: "theory", folder: "质量体检",
    description: "未归类题库 + 内置缺解析、重复题干与失效配图引用，供「质量体检 / 一键清理失效图」演示"
  }).bank;

  const lab = (spec) => { const raw = JSON.stringify(spec); return { type: "9", options: [raw], answers: [raw] }; };
  const extraOsLabs = [
    { id: "os-lab-sched-rr", ...lab({ kind: "os_sched", caseId: "sched_rr_4" }), chapter: "OS 交互实验", difficulty: "困难", title: "【交互实验 · OS 进程调度 (RR 时间片轮转)】按给定时间片绘制甘特图并计算各进程周转时间。", analysis: "就绪队列按 FIFO 轮转，每次运行不超过一个时间片 q。" },
    { id: "os-lab-paging-lru", ...lab({ kind: "os_paging", caseId: "paging_lru_3" }), chapter: "OS 交互实验", difficulty: "中等", title: "【交互实验 · OS 页面置换 (LRU)】在 3 物理块中模拟最近最久未使用置换并计算缺页率。", analysis: "LRU 每次淘汰最久未被访问的驻留页，无 Belady 异常。" },
    { id: "os-lab-disk-scan", ...lab({ kind: "os_disk", caseId: "disk_scan_100" }), chapter: "OS 交互实验", difficulty: "中等", title: "【交互实验 · OS 磁盘调度 (SCAN 电梯算法)】按指定扫描方向排出磁头轨迹并求平均寻道长度。", analysis: "SCAN 单向扫描至最远请求/端点后再折返。" },
    { id: "os-lab-mem-alloc", ...lab({ kind: "os_mem", caseId: "mem_alloc_ff" }), chapter: "OS 交互实验", difficulty: "中等", title: "【交互实验 · OS 动态分区分配 (首次适应)】按到达序列为作业分配空闲分区并记录剩余碎片。", analysis: "首次适应从低地址起找第一个满足大小的空闲分区。" },
    { id: "os-lab-mem-bitmap", ...lab({ kind: "os_mem", caseId: "mem_bitmap_alloc" }), chapter: "OS 交互实验", difficulty: "中等", title: "【交互实验 · OS 磁盘位示图换算】根据字长与行列号完成盘块号与位示图坐标互算。", analysis: "盘块号 = 字号 × 字长 + 位号（注意起始下标 0 或 1）。" }
  ];
  const extraSeLabs = [
    { id: "se-lab-dfd-build", ...lab({ kind: "dfd", mode: "build" }), chapter: "结构化分析实验", difficulty: "困难", title: "【交互实验 · DFD 自由搭建模式】在画布中亲手连接外部实体、加工与数据存储构建合规 DFD。", analysis: "必须确保无黑洞加工、无奇迹加工且外部实体不直连数据存储。" },
    { id: "se-lab-wb-trap", ...lab({ kind: "whitebox", target: "trap" }), chapter: "软件测试实验", difficulty: "困难", title: "【交互实验 · 白盒经典陷阱反例】构造满足 100% 条件覆盖但不满足 100% 判定覆盖的反例。", analysis: "使每个原子条件均取过真与假，但整个复合判定始终仅走同一分支。" }
  ];
  const withNo = (arr) => arr.map((q, i) => ({ ...q, no: q.no || String(i + 1).padStart(2, "0") }));

  store.importQuestions(bankOsTheory.id, withNo([...OS_THEORY_QUESTIONS, ...OS_EXTRA_QUESTIONS]));
  store.importQuestions(bankOsLab.id, withNo([...OS_LAB_QUESTIONS, ...extraOsLabs]));
  store.importQuestions(bankNotes.id, withNo(TEXTBOOK_NOTES_QUESTIONS));
  store.importQuestions(bankNet.id, withNo([...NET_QUESTIONS, ...NET_EXTRA_QUESTIONS]));
  store.importQuestions(bankSe.id, withNo([...SE_QUESTIONS, ...extraSeLabs, ...SE_DB_EXTRA_QUESTIONS.slice(0, 7)]));
  store.importQuestions(bankDb.id, withNo([...DB_QUESTIONS, ...SE_DB_EXTRA_QUESTIONS.slice(7)]));
  store.importQuestions(bankDemo.id, withNo(COMPREHENSIVE_DEMO_QUESTIONS));
  store.importQuestions(bankEncrypted.id, withNo([
    { id: "ds-01", type: "0", chapter: "树与二叉树", difficulty: "中等", title: "一棵具有 1024 个结点的完全二叉树，其叶子结点的个数为（ ）。", options: ["511", "512", "513", "256"], answers: ["512"], analysis: "完全二叉树叶子数 = ⌈n / 2⌉ = 512。" },
    { id: "ds-02", type: "0", chapter: "图论算法", difficulty: "中等", title: "使用邻接表存储包含 V 个顶点、E 条边的有向图，拓扑排序的时间复杂度为（ ）。", options: ["O(V + E)", "O(V^2)", "O(E log V)", "O(V * E)"], answers: ["O(V + E)"], analysis: "每个顶点和每条边最多访问一次，时间复杂度为 O(V + E)。" },
    { id: "ds-03", type: "1", chapter: "排序算法", difficulty: "中等", title: "下列内部排序算法中属于稳定排序的有（ ）。", options: ["归并排序", "直接插入排序", "冒泡排序", "快速排序", "堆排序"], answers: ["归并排序", "直接插入排序", "冒泡排序"], analysis: "快速排序、堆排序、希尔排序与简单选择排序均不稳定。" },
    { id: "ds-04", type: "2", chapter: "哈希表", difficulty: "简单", title: "哈希表解决冲突的两大常用思路是开放定址法与 ______ 法。", answers: ["链地址"], analysis: "又称拉链法（Separate Chaining）。" },
    { id: "ds-05", type: "0", chapter: "树与二叉树", difficulty: "困难", title: "红黑树与 AVL 树相比，在高频插入删除场景下的核心优势是（ ）。", options: ["旋转调整次数更少，维持近似平衡的写开销更低", "查找绝对更快", "不需要任何颜色标记", "仅支持整数键"], answers: ["旋转调整次数更少，维持近似平衡的写开销更低"], analysis: "红黑树最多 2~3 次旋转恢复平衡，更适合高频更新。" },
    { id: "ds-06", type: "3", chapter: "图论算法", difficulty: "中等", title: "Dijkstra 单源最短路径算法可以直接处理包含负权边的有向图。", options: ["正确", "错误"], answers: ["错误"], analysis: "含负权边需使用 Bellman-Ford 或 SPFA 算法。" }
  ]));
  store.importQuestions(bankQuality.id, withNo([
    { id: "qc-01", type: "0", chapter: "体检样例", difficulty: "简单", title: "【缺解析样例】SQL 中用于去重查询结果的关键字是（ ）。", options: ["DISTINCT", "UNIQUE", "GROUP", "ONLY"], answers: ["DISTINCT"], analysis: "" },
    { id: "qc-02", type: "0", chapter: "体检样例", difficulty: "简单", title: "【失效图片样例】观察下方缺失配图，测试质量体检识别与一键清理失效图片功能。", options: ["正常识别", "无法识别"], answers: ["正常识别"], images: ["/uploads/missing-broken-sample.png"], analysis: "本题故意引用了不存在的本地图片，用于演示「质量体检 → 一键清理失效图片」。" },
    { id: "qc-03", type: "3", chapter: "体检样例", difficulty: "简单", title: "数据库主键列不允许出现 NULL 值且必须唯一。", options: ["正确", "错误"], answers: ["正确"], images: ["/uploads/seed-diagram-ref.png"], analysis: "实体完整性约束要求主键非空且唯一。" },
    { id: "qc-04", type: "3", chapter: "体检样例", difficulty: "简单", title: "1. 数据库主键列不允许出现 NULL 值且必须唯一（重复题干体检样例）", options: ["正确", "错误"], answers: ["正确"], analysis: "与 qc-03 语义高度重合，便于演示去重/查重体检。" }
  ]));

  return {
    subjects: { subOs, subNet, subSe, subDb },
    banks: { bankOsTheory, bankOsLab, bankNotes, bankNet, bankSe, bankDb, bankDemo, bankEncrypted, bankQuality }
  };
};
