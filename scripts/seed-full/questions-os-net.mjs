/** 操作系统原理 + 计算机网络 题库数据（覆盖全部题型与 OS 交互实验） */

const lab = (spec) => {
  const raw = JSON.stringify(spec);
  return { type: "9", options: [raw], answers: [raw] };
};

export const OS_THEORY_QUESTIONS = [
  {
    id: "os-01", type: "0", chapter: "进程与线程", difficulty: "简单",
    title: "在分时操作系统中，进程从运行态转为就绪态的常见原因是（ ）。",
    options: ["时间片用完", "等待 I/O 完成", "触发缺页中断", "进程正常退出"],
    answers: ["时间片用完"],
    analysis: "时间片耗尽后进程交出 CPU，直接回到就绪队列等待下次调度。"
  },
  {
    id: "os-02", type: "0", chapter: "进程与线程", difficulty: "中等",
    title: "下列进程调度算法中，最容易导致长作业饥饿（Starvation）的是（ ）。",
    options: ["先来先服务 (FCFS)", "时间片轮转 (RR)", "最短剩余时间优先 (SRTF)", "高响应比优先 (HRRN)"],
    answers: ["最短剩余时间优先 (SRTF)"],
    analysis: "SRTF 始终优先调度剩余时间最短的作业，持续到达的短作业会令长作业长期得不到 CPU。"
  },
  {
    id: "os-03", type: "1", chapter: "死锁与同步", difficulty: "中等",
    title: "产生死锁必须同时具备的四个必要条件包括哪些？",
    options: ["互斥条件", "请求和保持条件", "不可剥夺条件", "循环等待条件", "时间片轮转"],
    answers: ["互斥条件", "请求和保持条件", "不可剥夺条件", "循环等待条件"],
    analysis: "Coffman 四条件缺一不可：互斥、请求与保持、不可剥夺、循环等待。"
  },
  {
    id: "os-04", type: "1", chapter: "存储管理", difficulty: "中等",
    title: "关于快表（TLB）与多级页表的说法，正确的有（ ）。",
    options: [
      "TLB 命中时无需访问内存中的页表即可得到物理块号",
      "多级页表可以减少页表在内存中占用的连续空间",
      "进程上下文切换时通常需要刷新 TLB 或使用 ASID 区分",
      "多级页表能够降低单次地址变换的访存次数"
    ],
    answers: [
      "TLB 命中时无需访问内存中的页表即可得到物理块号",
      "多级页表可以减少页表在内存中占用的连续空间",
      "进程上下文切换时通常需要刷新 TLB 或使用 ASID 区分"
    ],
    analysis: "多级页表以时间换空间，TLB 未命中时会增加访存次数，而不是减少。"
  },
  {
    id: "os-05", type: "2", chapter: "虚拟存储", difficulty: "简单",
    title: "在请求分页虚拟存储管理中，当访问的页面不在主存时会引发 ______ 中断。",
    answers: ["缺页"],
    analysis: "MMU 检查页表状态位为 0 时触发缺页中断，由操作系统从外存调入所需页面。"
  },
  {
    id: "os-06", type: "2", chapter: "死锁与同步", difficulty: "中等",
    title: "利用信号量实现互斥时，互斥信号量 mutex 的初值应设为 ______。",
    answers: ["1"],
    analysis: "二元互斥信号量初值为 1，表示临界区同一时刻仅允许一个进程进入。"
  },
  {
    id: "os-07", type: "3", chapter: "进程与线程", difficulty: "简单",
    title: "线程是操作系统进行资源分配的基本单位，进程是独立调度的基本单位。",
    options: ["正确", "错误"],
    answers: ["错误"],
    analysis: "正好相反：进程是资源分配的基本单位，线程是独立调度和分派的基本单位。"
  },
  {
    id: "os-08", type: "3", chapter: "死锁与同步", difficulty: "中等",
    title: "系统处于不安全状态时，一定会立即发生死锁。",
    options: ["正确", "错误"],
    answers: ["错误"],
    analysis: "死锁状态一定是不安全状态，但不安全状态只是“可能”进入死锁，并非必然立即死锁。"
  },
  {
    id: "os-09", type: "5", chapter: "虚拟存储", difficulty: "中等",
    title: "下列哪些页面置换算法不存在 Belady 异常？",
    options: ["LRU（最近最久未使用）", "FIFO（先进先出）", "OPT（最佳置换）", "随机置换"],
    answers: ["LRU（最近最久未使用）", "OPT（最佳置换）"],
    analysis: "LRU 与 OPT 均属于栈式算法，分配物理块数增加时缺页率单调不增。"
  },
  {
    id: "os-10", type: "4", chapter: "存储管理", difficulty: "中等",
    title: "简述分页存储管理与分段存储管理的核心区别。",
    answers: ["1. **分页**面向物理内存，页大小固定且由系统决定；**分段**面向用户逻辑程序，段长不固定。\n2. 分页地址空间是一维的，分段地址空间是二维的（段号 + 段内偏移）。\n3. 分段比分页更容易实现模块化信息共享与访问权限保护。"],
    analysis: "高频采分点：物理 vs 逻辑、一维 vs 二维、信息共享与保护。"
  },
  {
    id: "os-11", type: "7", chapter: "进程与线程", difficulty: "中等",
    title: "请拖动卡片排列：运行态进程等待磁盘 I/O 并最终重新获得 CPU 的完整状态流转。",
    answers: [
      "运行态发出磁盘 I/O 请求并执行阻塞原语",
      "进入阻塞队列等待磁盘控制器中断",
      "磁盘 I/O 完成产生中断，OS 执行唤醒原语",
      "进入就绪队列等待调度程序选中",
      "被调度程序分派，恢复上下文重新进入运行态"
    ],
    analysis: "经典流转：运行 → 阻塞（主动）→ 就绪（唤醒）→ 运行（调度）。"
  },
  {
    id: "os-12", type: "8", chapter: "文件系统", difficulty: "中等",
    title: "将左侧文件物理结构与右侧最匹配的特点拖拽配对。",
    answers: [
      "连续分配 => 支持高速随机访问，但易产生外部碎片且难扩容",
      "隐式链接分配 => 无外部碎片，但仅适合顺序访问且指针损坏影响后续",
      "显式链接分配 (FAT) => 将链接指针集中存于内存表中，加快定位",
      "索引分配 (inode) => 支持直接随机访问且无外部碎片，适合大文件"
    ],
    analysis: "Unix/Linux 采用多级混合索引 inode 结构兼顾小文件效率与大文件容量。"
  },
  {
    id: "os-13", type: "6", chapter: "死锁与同步", difficulty: "困难",
    title: "【实操 · PV 同步代码】写出单缓冲区生产者-消费者问题的信号量定义与 PV 伪代码。",
    answers: ["```c\nsemaphore mutex = 1, empty = N, full = 0;\n\nvoid producer() {\n  while (1) {\n    produce_item();\n    P(empty);   // 先申请空槽\n    P(mutex);   // 再申请互斥锁\n    put_item();\n    V(mutex);\n    V(full);\n  }\n}\n\nvoid consumer() {\n  while (1) {\n    P(full);    // 先申请满槽\n    P(mutex);\n    take_item();\n    V(mutex);\n    V(empty);\n  }\n}\n```"],
    analysis: "必须先同步 P(`empty`/`full`) 再互斥 P(`mutex`)，否则可能引发死锁。"
  },
  {
    id: "os-14", type: "6", chapter: "死锁与同步", difficulty: "困难",
    title: "【实操 · 银行家表格】某系统有资源 A(10)、B(5)、C(7)，T0 时刻状态如下表：\n\n| 进程 | Allocation (A B C) | Max (A B C) |\n| --- | --- | --- |\n| P0 | 0 1 0 | 7 5 3 |\n| P1 | 2 0 0 | 3 2 2 |\n| P2 | 3 0 2 | 9 0 2 |\n\n计算 Need 矩阵，并判断 P1 请求 (1, 0, 2) 时系统是否安全。",
    answers: ["1. **Available = (5, 4, 5)**，试分配后 Available' = (4, 4, 3)。\n2. **Need 矩阵**：P0(7,4,3)、P1(0,2,0)、P2(6,0,0)。\n3. 存在安全序列 **`P1 → P2 → P0`**，系统安全，允许本次分配。"],
    analysis: "先校验 Request ≤ Need 与 Request ≤ Available，再试分配寻找安全序列。"
  }
];

export const OS_LAB_QUESTIONS = [
  {
    id: "os-lab-sched", ...lab({ kind: "os_sched" }), chapter: "OS 交互实验", difficulty: "困难",
    title: "【交互实验 · OS 进程调度】在实验画布中计算各进程的完成时间、周转时间与带权周转时间，并核对调度甘特图。",
    analysis: "周转时间 = 完成时间 - 到达时间；带权周转时间 = 周转时间 / 服务时间。"
  },
  {
    id: "os-lab-banker", ...lab({ kind: "os_banker" }), chapter: "OS 交互实验", difficulty: "困难",
    title: "【交互实验 · OS 银行家算法】计算各进程 Need 矩阵，判断系统安全状态并提交合法安全序列。",
    analysis: "逐轮寻找 Need ≤ Work 的未完成进程，回收其 Allocation 累加至 Work。"
  },
  {
    id: "os-lab-paging", ...lab({ kind: "os_paging" }), chapter: "OS 交互实验", difficulty: "中等",
    title: "【交互实验 · OS 页面置换】按给定页面引用串完成物理块模拟，标记缺页并计算缺页率。",
    analysis: "注意区分 FIFO 与 LRU 在命中已有页面时是否更新访问时间戳。"
  },
  {
    id: "os-lab-disk", ...lab({ kind: "os_disk" }), chapter: "OS 交互实验", difficulty: "中等",
    title: "【交互实验 · OS 磁盘调度】按指定调度算法排出磁头访问序列，并计算总寻道长度与平均寻道长度。",
    analysis: "SCAN（电梯算法）需移动到指定方向的磁道端点或最远请求后折返。"
  },
  {
    id: "os-lab-mem", ...lab({ kind: "os_mem" }), chapter: "OS 交互实验", difficulty: "中等",
    title: "【交互实验 · OS 内存地址变换】完成分页/分段逻辑地址到物理地址的换算或位示图计算。",
    analysis: "页号 = ⌊逻辑地址 / 页大小⌋，页内偏移 = 逻辑地址 mod 页大小。"
  }
];

export const NET_QUESTIONS = [
  {
    id: "net-01", type: "0", chapter: "传输层", difficulty: "简单",
    title: "TCP 连接建立采用三次握手，第三次握手报文段中的标志位设置为（ ）。",
    options: ["SYN=1, ACK=0", "SYN=1, ACK=1", "SYN=0, ACK=1", "FIN=1, ACK=1"],
    answers: ["SYN=0, ACK=1"],
    analysis: "第一次 SYN=1；第二次 SYN=1, ACK=1；第三次确认 ACK=1 且可携带应用层数据。"
  },
  {
    id: "net-02", type: "0", chapter: "网络层", difficulty: "中等",
    title: "某子网掩码为 255.255.255.224，该子网最多可分配的有效主机地址数量为（ ）。",
    options: ["14", "30", "32", "62"],
    answers: ["30"],
    analysis: "224 对应 /27，主机位为 5 位，有效主机数 = 2^5 - 2 = 30。"
  },
  {
    id: "net-03", type: "0", chapter: "应用层", difficulty: "简单",
    title: "HTTPS 默认使用的传输层端口号是（ ）。",
    options: ["80", "443", "53", "22"],
    answers: ["443"],
    analysis: "HTTP 默认 80，HTTPS 默认 443，DNS 默认 53，SSH 默认 22。"
  },
  {
    id: "net-04", type: "1", chapter: "传输层", difficulty: "中等",
    title: "TCP 拥塞控制包含以下哪些核心阶段或机制？",
    options: ["慢开始 (Slow Start)", "拥塞避免", "快重传", "快恢复", "ARP 广播"],
    answers: ["慢开始 (Slow Start)", "拥塞避免", "快重传", "快恢复"],
    analysis: "ARP 属于网络接口/网络层地址解析协议，不属于 TCP 拥塞控制。"
  },
  {
    id: "net-05", type: "2", chapter: "应用层", difficulty: "简单",
    title: "HTTP 状态码 ______ 表示客户端请求的资源未修改，可直接复用本地协商缓存。",
    answers: ["304"],
    analysis: "配合 ETag / If-None-Match 或 Last-Modified / If-Modified-Since 返回 304 Not Modified。"
  },
  {
    id: "net-06", type: "3", chapter: "网络层", difficulty: "简单",
    title: "ICMP 协议用于在 IP 主机与路由器之间传递差错报告与控制报文（如 ping / traceroute）。",
    options: ["正确", "错误"],
    answers: ["正确"],
    analysis: "ICMP 封装在 IP 数据报中，用于网络连通性探测与路由不可达报告。"
  },
  {
    id: "net-07", type: "5", chapter: "应用层", difficulty: "中等",
    title: "下列协议中默认基于 UDP 传输的有（ ）。",
    options: ["DNS 常规查询", "DHCP", "HTTP/3 (QUIC)", "SMTP"],
    answers: ["DNS 常规查询", "DHCP", "HTTP/3 (QUIC)"],
    analysis: "SMTP 基于 TCP 25/465/587；DNS 查询、DHCP、QUIC 均基于 UDP。"
  },
  {
    id: "net-08", type: "7", chapter: "传输层", difficulty: "中等",
    title: "请拖动排序：在浏览器输入 HTTPS 域名后发生的关键网络步骤顺序。",
    answers: [
      "DNS 解析域名获取服务器 IP",
      "与服务器 443 端口完成 TCP 三次握手",
      "执行 TLS 握手验证证书并协商会话密钥",
      "发送加密后的 HTTP GET 请求报文",
      "接收响应内容并由浏览器解析渲染"
    ],
    analysis: "顺序：DNS → TCP 握手 → TLS 握手 → HTTP 请求 → 渲染。"
  },
  {
    id: "net-09", type: "8", chapter: "体系结构", difficulty: "简单",
    title: "将左侧 TCP/IP 协议与右侧所属层级拖拽配对。",
    answers: [
      "HTTP / DNS => 应用层",
      "TCP / UDP => 传输层",
      "IP / ICMP / OSPF => 网络层",
      "Ethernet / PPP => 数据链路层"
    ],
    analysis: "牢记典型协议与四层/五层模型的对应关系。"
  },
  {
    id: "net-10", type: "6", chapter: "传输层", difficulty: "困难",
    title: "【实操 · 题干配图】结合下方 TCP 三次握手时序图，说明为什么不能省略第三次握手，以及出现半连接队列溢出的常见防护手段。",
    images: ["/uploads/seed-tcp-handshake.svg"],
    answers: ["1. **为何不能省第三次握手**：防止已失效的旧连接请求报文段突然延迟到达服务端，造成服务端误以为新连接建立而白白分配资源。\n2. **SYN Flood 防护**：启用 **SYN Cookies**、缩短 SYN 重传超时、增大半连接队列 (`tcp_max_syn_backlog`) 或在入口防火墙做速率限制。"],
    analysis: "重点考察连接建立的双向序列号同步与 SYN Cookies 原理。"
  },
  {
    id: "net-11", type: "4", chapter: "传输层", difficulty: "中等",
    title: "简述 TCP 四次挥手中主动关闭方为何需要等待 2MSL（TIME_WAIT 状态）。",
    answers: ["1. 保证最后一个 ACK 报文能可靠到达被动关闭方，若丢失可响应对方的 FIN 重传。\n2. 让本连接持续时间内产生的所有旧报文段在网络中自然消逝，避免干扰后续复用相同四元组的新连接。"],
    analysis: "2MSL 两大核心作用：可靠终止连接 + 清除迷途老报文。"
  },
  {
    id: "net-12", type: "0", chapter: "数据链路层", difficulty: "中等",
    title: "以太网交换机学习 MAC 地址表的依据是收到数据帧的（ ）。",
    options: ["目的 MAC 地址", "源 MAC 地址", "目的 IP 地址", "源 IP 地址"],
    answers: ["源 MAC 地址"],
    analysis: "交换机通过记录入站帧的“源 MAC + 入端口”完成自学习，按目的 MAC 查表转发。"
  }
];
