/** 软件工程与测试 + 数据库系统 + 综合全题型 题库数据 */

const lab = (spec) => {
  const raw = JSON.stringify(spec);
  return { type: "9", options: [raw], answers: [raw] };
};

export const SE_QUESTIONS = [
  {
    id: "se-01", type: "0", chapter: "需求与设计", difficulty: "简单",
    title: "软件模块化设计追求的理想结构特征是（ ）。",
    options: ["高内聚、低耦合", "低内聚、高耦合", "高内聚、高耦合", "低内聚、低耦合"],
    answers: ["高内聚、低耦合"],
    analysis: "高内聚保证模块职责单一明确，低耦合降低模块间的修改扩散风险。"
  },
  {
    id: "se-02", type: "0", chapter: "软件测试", difficulty: "中等",
    title: "下列逻辑覆盖标准中，覆盖强度由弱到强排列正确的是（ ）。",
    options: [
      "语句覆盖 < 判定覆盖 < 条件组合覆盖",
      "判定覆盖 < 语句覆盖 < 条件组合覆盖",
      "条件组合覆盖 < 判定覆盖 < 语句覆盖",
      "语句覆盖 < 条件组合覆盖 < 判定覆盖"
    ],
    answers: ["语句覆盖 < 判定覆盖 < 条件组合覆盖"],
    analysis: "语句覆盖最弱；判定覆盖保证每个分支真假均执行；条件组合覆盖覆盖每个判定内全部条件真假组合。"
  },
  {
    id: "se-03", type: "1", chapter: "敏捷与项目管理", difficulty: "中等",
    title: "Scrum 敏捷开发框架中典型的三个核心角色是（ ）。",
    options: ["产品负责人 (Product Owner)", "Scrum Master", "开发团队 (Developers)", "项目监理", "运维审计员"],
    answers: ["产品负责人 (Product Owner)", "Scrum Master", "开发团队 (Developers)"],
    analysis: "Scrum 团队由 PO、SM 与跨职能开发团队构成。"
  },
  {
    id: "se-04", type: "2", chapter: "软件测试", difficulty: "简单",
    title: "不关心程序内部代码结构、仅依据需求规格说明书设计测试用例的方法称为 ______ 测试。",
    answers: ["黑盒"],
    analysis: "黑盒测试常用等价类划分、边界值分析、判定表、因果图等方法。"
  },
  {
    id: "se-05", type: "3", chapter: "软件测试", difficulty: "中等",
    title: "满足 100% 条件覆盖的测试用例集，一定能同时满足 100% 判定覆盖。",
    options: ["正确", "错误"],
    answers: ["错误"],
    analysis: "经典反例：`if (A && B)` 用 (T,F) 和 (F,T) 两个用例覆盖了 A/B 的真假，但判定结果始终为假。"
  },
  {
    id: "se-06", type: "8", chapter: "UML 建模", difficulty: "简单",
    title: "将左侧 UML 图名称与右侧最适用的建模场景拖拽配对。",
    answers: [
      "用例图 (Use Case) => 梳理系统参与者与外部功能边界",
      "时序图 (Sequence) => 刻画对象间按时间先后传递的消息",
      "类图 (Class) => 表达系统静态结构、继承与关联关系",
      "状态图 (Statechart) => 描述单对象受事件驱动的生命周期流转"
    ],
    analysis: "类图属静态结构图，时序图与状态图属动态行为图。"
  },
  {
    id: "se-07", type: "6", chapter: "窗体程序与编码", difficulty: "中等",
    title: "【实操 · 题干配图】结合下方 WinForms 登录窗体原型图，写出点击登录按钮 (`btnLogin`) 时的非空校验与密码核对 C# 代码。",
    images: ["/uploads/seed-winform-login.svg"],
    answers: ["```csharp\nprivate void btnLogin_Click(object sender, EventArgs e)\n{\n    string user = txtUser.Text.Trim();\n    string pwd = txtPwd.Text.Trim();\n    if (string.IsNullOrEmpty(user) || string.IsNullOrEmpty(pwd))\n    {\n        MessageBox.Show(\"用户名和密码不能为空！\", \"提示\");\n        txtUser.Focus();\n        return;\n    }\n    if (user == \"admin\" && pwd == \"123456\") MessageBox.Show(\"登录成功！\");\n    else MessageBox.Show(\"账号或密码错误！\");\n}\n```"],
    analysis: "高频采分点：`Trim()` 去空格、`string.IsNullOrEmpty` 判空、`Focus()` 复位光标。"
  },
  {
    id: "se-08", type: "6", chapter: "业务流程建模", difficulty: "中等",
    title: "【实操 · 答案配图防剧透】设计【电商提交订单】业务流程图逻辑，完成后翻看参考答案核对标准流程图。",
    answerImages: ["/uploads/seed-se-flowchart.svg"],
    answers: ["1. **开始**：用户提交订单（圆角起止框）；\n2. **判断**：检查库存是否充足（菱形判断框）；\n3. **分支 N**：库存不足 → 提示库存不足 → 汇入结束；\n4. **分支 Y**：库存充足 → 扣减库存并生成支付单 → 结束流程。"],
    analysis: "画图检查：起止框规范、判断分支标注 Y/N、无悬空节点。"
  },
  {
    id: "se-09", ...lab({ kind: "pert", preset: "fig92" }), chapter: "项目管理实验", difficulty: "困难",
    title: "【交互实验 · PERT/CPM 工程网络图】在画布中计算各事件最早/最迟发生时刻、活动总机动时间并标出关键路径。",
    analysis: "正向拓扑求 E，逆向拓扑求 L，TF = 0 的活动构成关键路径。"
  },
  {
    id: "se-10", ...lab({ kind: "dfd" }), chapter: "结构化分析实验", difficulty: "中等",
    title: "【交互实验 · 数据流图 DFD 排错】找出图中违反 DFD 建模规则的节点或数据流并提交。",
    analysis: "常见错误：外部实体直连数据存储、黑洞加工（只进不出）、奇迹加工（只出不进）。"
  },
  {
    id: "se-11", ...lab({ kind: "decision" }), chapter: "软件测试实验", difficulty: "中等",
    title: "【交互实验 · 判定表化简】合并互补规则列并消除无关条件，将判定表化简至最简等价形式。",
    analysis: "动作完全相同且仅有一个条件互补（Y/N）的两列可合并为无关项 '-'。"
  },
  {
    id: "se-12", ...lab({ kind: "blackbox" }), chapter: "软件测试实验", difficulty: "简单",
    title: "【交互实验 · 黑盒等价类与边界值】输入覆盖全部有效/无效等价类与边界点的测试数据集合。",
    analysis: "边界值通常取 min-1、min、min+1、max-1、max、max+1。"
  },
  {
    id: "se-13", ...lab({ kind: "whitebox", target: "all" }), chapter: "软件测试实验", difficulty: "困难",
    title: "【交互实验 · 白盒逻辑覆盖】设计最少测试用例集使全部逻辑覆盖指标达到 100%。",
    analysis: "注意同时覆盖各分支真假及条件组合，观察控制流高亮路径。"
  }
];

export const DB_QUESTIONS = [
  {
    id: "db-01", type: "0", chapter: "事务与并发", difficulty: "简单",
    title: "数据库事务 ACID 特性中，“I”代表的是（ ）。",
    options: ["原子性 (Atomicity)", "一致性 (Consistency)", "隔离性 (Isolation)", "持久性 (Durability)"],
    answers: ["隔离性 (Isolation)"],
    analysis: "ACID 分别为 Atomicity、Consistency、Isolation、Durability。"
  },
  {
    id: "db-02", type: "0", chapter: "索引与优化", difficulty: "中等",
    title: "关系型数据库（如 InnoDB / SQLite）最常用的有序索引底层数据结构是（ ）。",
    options: ["哈希表", "B+ 树", "红黑树", "跳表"],
    answers: ["B+ 树"],
    analysis: "B+ 树矮胖高扇出、叶子节点双向链表连接，非常适合磁盘页读写与范围查询。"
  },
  {
    id: "db-03", type: "1", chapter: "事务与并发", difficulty: "中等",
    title: "并发事务执行时可能引发的典型读异常包括（ ）。",
    options: ["脏读 (Dirty Read)", "不可重复读 (Non-repeatable Read)", "幻读 (Phantom Read)", "栈溢出"],
    answers: ["脏读 (Dirty Read)", "不可重复读 (Non-repeatable Read)", "幻读 (Phantom Read)"],
    analysis: "不同隔离级别（RU/RC/RR/Serializable）分别消除不同级别的并发读异常。"
  },
  {
    id: "db-04", type: "2", chapter: "关系规范化", difficulty: "中等",
    title: "在关系模式规范化中，消除非主属性对码的传递函数依赖后关系达到第 ______ 范式（填写数字）。",
    answers: ["3"],
    analysis: "1NF 原子性 → 2NF 消除部分依赖 → 3NF 消除传递依赖 → BCNF 消除主属性依赖异常。"
  },
  {
    id: "db-05", type: "3", chapter: "SQL 查询", difficulty: "简单",
    title: "SQL 语句中 `HAVING` 子句用于对 `GROUP BY` 分组后的聚合结果进行过滤，而 `WHERE` 在分组前过滤行。",
    options: ["正确", "错误"],
    answers: ["正确"],
    analysis: "执行顺序：FROM → WHERE → GROUP BY → HAVING → SELECT → ORDER BY。"
  },
  {
    id: "db-06", type: "5", chapter: "SQL 查询", difficulty: "中等",
    title: "关于 SQLite WAL（Write-Ahead Logging）模式的特点，正确的有（ ）。",
    options: [
      "读操作不会阻塞写操作，写操作也不会阻塞读操作",
      "事务提交先顺序追加到 -wal 日志文件，并发吞吐更高",
      "需要定期执行 Checkpoint 将 WAL 合并回主库文件",
      "启用 WAL 后不再支持 ACID 事务"
    ],
    answers: [
      "读操作不会阻塞写操作，写操作也不会阻塞读操作",
      "事务提交先顺序追加到 -wal 日志文件，并发吞吐更高",
      "需要定期执行 Checkpoint 将 WAL 合并回主库文件"
    ],
    analysis: "WAL 模式完整保留 ACID 事务保证，是高并发读写场景的首选。"
  },
  {
    id: "db-07", type: "7", chapter: "SQL 查询", difficulty: "中等",
    title: "请拖动排列一条标准 SQL 查询语句的逻辑执行顺序。",
    answers: ["FROM / JOIN", "WHERE", "GROUP BY", "HAVING", "SELECT", "ORDER BY / LIMIT"],
    analysis: "记住逻辑执行顺序就能理解为何 WHERE 中不能使用 SELECT 别名或聚合函数。"
  },
  {
    id: "db-08", type: "6", chapter: "SQL 实操", difficulty: "中等",
    title: "【实操 · SQL 聚合统计】已知成绩表 `scores(student_id, course_id, score)`，写出查询“选修课程数 ≥ 3 且平均分 ≥ 85 的学生编号与平均分（保留 1 位小数，按平均分降序）”的 SQL。",
    answers: ["```sql\nSELECT student_id, ROUND(AVG(score), 1) AS avg_score\nFROM scores\nGROUP BY student_id\nHAVING COUNT(*) >= 3 AND AVG(score) >= 85\nORDER BY avg_score DESC;\n```"],
    analysis: "分组统计条件写在 `HAVING` 中，配合 `ROUND(AVG(score), 1)` 与 `ORDER BY DESC`。"
  },
  {
    id: "db-09", type: "4", chapter: "索引与优化", difficulty: "中等",
    title: "简述联合索引 `(a, b, c)` 的最左前缀匹配原则，并举例说明哪些条件可命中索引。",
    answers: ["联合索引按从左到右的列顺序组织 B+ 树。查询条件包含 `(a)`、`(a, b)`、`(a, b, c)` 时可充分利用索引；若跳过最左列 `a` 直接查 `WHERE b = 2`，则无法使用该联合索引进行高效定位。"],
    analysis: "范围查询（`>` / `<` / `BETWEEN`）会导致其右侧列索引失效。"
  }
];

export const COMPREHENSIVE_DEMO_QUESTIONS = [
  {
    id: "comp-01", type: "0", chapter: "综合热身", difficulty: "简单",
    title: "QuizSprint 平台支持以下哪种本地数据库引擎实现零外部依赖部署？",
    options: ["Node.js 内置 node:sqlite", "Oracle 19c", "Cassandra", "MongoDB Sharded Cluster"],
    answers: ["Node.js 内置 node:sqlite"],
    analysis: "平台基于 Node.js 原生内置 `node:sqlite` + WAL 模式，无需安装独立数据库服务。"
  },
  {
    id: "comp-02", type: "1", chapter: "综合热身", difficulty: "简单",
    title: "在线防作弊考场支持哪些安全防线？",
    options: ["切屏次数实时监控", "48px 隐形数字盲水印溯源", "单端互踢防多端代考", "访问口令与组织范围限定"],
    answers: ["切屏次数实时监控", "48px 隐形数字盲水印溯源", "单端互踢防多端代考", "访问口令与组织范围限定"],
    analysis: "四重防线共同保障在线考试公平性与泄密可追溯。"
  },
  {
    id: "comp-03", type: "2", chapter: "综合热身", difficulty: "简单",
    title: "全站业务时间与导出报表统一采用东八区 ______ 时间（UTC+08:00）。",
    answers: ["北京"],
    analysis: "前后端统一通过 `shanghai-time` 模块格式化东八区北京时间。"
  },
  {
    id: "comp-04", type: "3", chapter: "综合热身", difficulty: "简单",
    title: "删除某个题库或题目时，系统会自动级联清理关联用户的孤儿错题与错题统计。",
    options: ["正确", "错误"],
    answers: ["正确"],
    analysis: "数据级联清理不变量保证不会留下悬挂题号。"
  },
  {
    id: "comp-05", type: "5", chapter: "综合热身", difficulty: "中等",
    title: "以下哪些属于 QuizSprint 支持的高级交互题型？",
    options: ["排序拖动题 (type=7)", "拖拽配对题 (type=8)", "画布交互实验题 (type=9)", "实操图文题 (type=6)"],
    answers: ["排序拖动题 (type=7)", "拖拽配对题 (type=8)", "画布交互实验题 (type=9)", "实操图文题 (type=6)"],
    analysis: "全部 10 种题型（0~9）均支持练习、背题、组卷与判分。"
  },
  {
    id: "comp-06", type: "4", chapter: "综合热身", difficulty: "简单",
    title: "简述背题模式与刷题模式的主要区别。",
    answers: ["刷题模式默认隐藏答案与解析，需作答后即时判分并记录错题；背题模式直接展开参考答案、配图与解析，适合考前速记。"],
    analysis: "刷题检验掌握度，背题强化记忆。"
  },
  {
    id: "comp-07", type: "7", chapter: "综合热身", difficulty: "简单",
    title: "请按典型学习闭环拖动排列操作顺序。",
    answers: ["在题库中心选择科目与题库", "刷题并收藏高频易错题", "在错题本与笔记中针对性复盘", "参加在线模拟考检验掌握度", "查看学习统计趋势调整每日目标"],
    analysis: "刷题 → 复盘 → 模考 → 统计反馈形成完整闭环。"
  },
  {
    id: "comp-08", type: "8", chapter: "综合热身", difficulty: "简单",
    title: "将左侧平台角色与右侧典型权限边界拖拽配对。",
    answers: [
      "普通学员 => 刷题、考试、个人错题笔记与私信交流",
      "班级/专业/学院管理员 => 管理所辖组织学员、发布定向考试与阅卷",
      "超级管理员 => 全站配置、安全风控、全量题库与灾备运维"
    ],
    analysis: "RBAC + 四级组织树实现严格的数据隔离与单调衰减授权。"
  }
];
