/** 扩充各核心题库与「课本重点 (notes)」速记题库的高质量题目（撑起 30 条/页分页与多关键词检索） */

const makeMcqBatch = (prefix, chapter, items) => items.map((it, idx) => ({
  id: `${prefix}-${String(idx + 1).padStart(2, "0")}`,
  type: it.type || "0",
  chapter: it.chapter || chapter,
  difficulty: it.difficulty || (idx % 3 === 0 ? "简单" : (idx % 3 === 1 ? "中等" : "困难")),
  title: it.title,
  options: it.options || (it.type === "3" ? ["正确", "错误"] : []),
  answers: it.answers,
  analysis: it.analysis
}));

export const OS_EXTRA_QUESTIONS = makeMcqBatch("os-x", "核心强化", [
  { title: "进程控制块（PCB）是系统感知进程存在的唯一标志，下列哪项不属于 PCB 常规字段？", options: ["进程标识符 PID", "程序计数器 PC", "用户登录密码明文", "打开文件描述符表"], answers: ["用户登录密码明文"], analysis: "PCB 保存进程调度与上下文信息，绝不存储用户密码明文。", chapter: "进程与线程" },
  { title: "在多级反馈队列（MLFQ）调度算法中，新创建的进程通常首先进入（ ）。", options: ["优先级最高且时间片最短的队列", "优先级最低且时间片最长的队列", "随机队列", "阻塞等待队列"], answers: ["优先级最高且时间片最短的队列"], analysis: "MLFQ 优先响应交互式短任务，若未在短时间片内完成再逐级下沉。", chapter: "进程与线程" },
  { title: "Linux 中使用 `fork()` 创建子进程时，为避免无谓的内存拷贝通常采用的技术是（ ）。", options: ["写时复制 (Copy-on-Write)", "段页式拼接", "请求覆盖", "静态重定位"], answers: ["写时复制 (Copy-on-Write)"], analysis: "COW 让父子进程先共享只读物理页，仅在写入时才分配新页并复制。", chapter: "进程与线程" },
  { title: "下列进程间通信（IPC）方式中，数据吞吐量最高且无需内核态多次拷贝的是（ ）。", options: ["共享内存 (Shared Memory)", "匿名管道 (Pipe)", "消息队列", "Unix 域套接字"], answers: ["共享内存 (Shared Memory)"], analysis: "共享内存将同一物理页映射到多个进程地址空间，配合信号量同步即可零拷贝交换。", chapter: "死锁与同步" },
  { title: "管程（Monitor）相比信号量机制的主要优势在于（ ）。", options: ["将共享资源与同步操作封装在一起，降低死锁编程出错率", "不需要任何底层互斥原语", "只能用于单核 CPU", "自动消除所有缺页中断"], answers: ["将共享资源与同步操作封装在一起，降低死锁编程出错率"], analysis: "管程由编译器保证任一时刻最多一个进程在管程内活跃。", chapter: "死锁与同步" },
  { title: "死锁避免算法（如银行家算法）要求进程在运行前预先声明（ ）。", options: ["对各类资源的最大需求量", "精确的 CPU 执行指令数", "磁盘文件大小", "网络带宽上限"], answers: ["对各类资源的最大需求量"], analysis: "银行家算法依赖 Max 与 Allocation 计算 Need 矩阵以判定安全性。", chapter: "死锁与同步" },
  { title: "在动态分区分配算法中，最容易在内存低地址区域留下大量极小碎片的是（ ）。", options: ["首次适应 (First Fit)", "最佳适应 (Best Fit)", "最坏适应 (Worst Fit)", "邻近适应 (Next Fit)"], answers: ["首次适应 (First Fit)"], analysis: "FF 每次都从低地址扫描，低地址端易被切割出大量难以利用的外部碎片。", chapter: "存储管理" },
  { title: "某系统逻辑地址 32 位，页面大小 4KB，则页内偏移量占用的位数是（ ）。", options: ["10 位", "12 位", "20 位", "16 位"], answers: ["12 位"], analysis: "4KB = 2^12 B，故页内偏移占 12 位，页号占 20 位。", chapter: "存储管理" },
  { title: "虚拟存储系统出现“抖动（Thrashing）”现象的根本原因是（ ）。", options: ["分配给进程的物理帧数小于其工作集大小，导致频繁换入换出", "CPU 主频过高", "磁盘转速太快", "进程全部处于就绪态"], answers: ["分配给进程的物理帧数小于其工作集大小，导致频繁换入换出"], analysis: "抖动时系统大部分时间耗费在页面调度，CPU 利用率急剧下降。", chapter: "虚拟存储" },
  { title: "Clock（二次机会）页面置换算法使用页表项中的哪一位来近似 LRU？", options: ["访问位 (Reference Bit)", "修改位 (Dirty Bit)", "权限位", "驻留位"], answers: ["访问位 (Reference Bit)"], analysis: "指针循环扫描，访问位为 1 则清零给二次机会，为 0 则淘汰。", chapter: "虚拟存储" },
  { title: "DMA（直接内存访问）控制器在完成一整块数据传输后，通过什么方式通知 CPU？", options: ["向 CPU 发出中断请求", "轮询 CPU 寄存器", "修改页表基址", "重启操作系统"], answers: ["向 CPU 发出中断请求"], analysis: "DMA 仅在块传输开始与结束时介入 CPU，大幅解放 CPU 算力。", chapter: "设备管理" },
  { title: "SPOOLing（假脱机）技术可以将独占设备（如打印机）虚拟为（ ）。", options: ["共享设备", "字符缓冲寄存器", "只读光盘", "高速缓存"], answers: ["共享设备"], analysis: "通过磁盘输入井/输出井缓冲，使多进程可并发“同时”使用独占外设。", chapter: "设备管理" },
  { title: "在 Unix/Linux 文件系统中，硬链接（Hard Link）与软链接（Symbolic Link）的区别在于（ ）。", options: ["硬链接与原文件共享同一个 inode 号，软链接拥有独立 inode 存放路径", "硬链接可跨不同挂载文件系统，软链接不行", "删除原文件后硬链接立刻失效", "软链接不能指向目录"], answers: ["硬链接与原文件共享同一个 inode 号，软链接拥有独立 inode 存放路径"], analysis: "硬链接增加 inode 引用计数，软链接类似快捷方式可跨分区并指向目录。", chapter: "文件系统" },
  { type: "3", title: "用户态程序可以直接执行关闭硬件中断（CLI）指令以提高自身运行效率。", answers: ["错误"], analysis: "关中断属于特权指令，只能在内核态由操作系统执行。", chapter: "进程与线程" },
  { type: "3", title: "页式存储管理中不存在外部碎片，但最后一个页面可能存在内部碎片。", answers: ["正确"], analysis: "内存按固定页框分配无外部碎片，进程末尾不足一页形成页内碎片。", chapter: "存储管理" },
  { type: "2", title: "操作系统中用于保护临界资源、防止多进程并发修改造成数据不一致的代码段称为 ______。", answers: ["临界区"], analysis: "临界区需满足空闲让进、忙则等待、有限等待、让权等待四原则。", chapter: "死锁与同步" },
  { type: "2", title: "系统调用（System Call）通常通过执行一条特殊的 ______ 指令从用户态陷入内核态。", answers: ["访管"], analysis: "又称陷阱指令（Trap / syscall / int 0x80）。", chapter: "进程与线程" },
  { type: "1", title: "下列属于死锁处理经典策略的有（ ）。", options: ["死锁预防", "死锁避免", "死锁检测与解除", "鸵鸟算法（忽略死锁）", "增大页表长度"], answers: ["死锁预防", "死锁避免", "死锁检测与解除", "鸵鸟算法（忽略死锁）"], analysis: "现代通用操作系统常对极低概率死锁采用鸵鸟策略，数据库则多用检测解除。", chapter: "死锁与同步" },
  { title: "实时操作系统（RTOS）与分时操作系统最核心的设计目标差异在于（ ）。", options: ["可预测的严格截止时间响应能力", "更高的吞吐量", "更美观的图形界面", "更大的磁盘容量"], answers: ["可预测的严格截止时间响应能力"], analysis: "硬实时系统必须在确定截止时间内完成关键任务响应。", chapter: "进程与线程" },
  { title: "磁盘访问时间由寻道时间、旋转延迟和传输时间组成，其中占比通常最大的是（ ）。", options: ["寻道时间", "传输时间", "控制器解码时间", "总线仲裁时间"], answers: ["寻道时间"], analysis: "机械磁臂移动耗时远高于电子数据传输，因此磁盘调度重点优化寻道距离。", chapter: "设备管理" },
  { title: "在 Linux 中，进程已经终止但其父进程尚未调用 `wait()` 回收其退出状态时，该进程称为（ ）。", options: ["僵尸进程 (Zombie)", "孤儿进程 (Orphan)", "守护进程 (Daemon)", "实时进程"], answers: ["僵尸进程 (Zombie)"], analysis: "僵尸进程仍占 PCB 表项，父进程 wait() 后即释放。", chapter: "进程与线程" },
  { title: "关于孤儿进程（父进程先于子进程退出），Linux 系统的标准处理方式是（ ）。", options: ["由 init / systemd（PID 1）或 subreaper 进程收养并负责回收", "立即强制杀死该子进程", "使其永久滞留于阻塞队列", "触发内核恐慌"], answers: ["由 init / systemd（PID 1）或 subreaper 进程收养并负责回收"], analysis: "因此孤儿进程通常不会造成系统资源泄漏。", chapter: "进程与线程" },
  { title: "写回法（Write-Back）与写直达法（Write-Through）相比，主要特点是（ ）。", options: ["仅在脏页被换出时才写回外存，写性能更高但断电丢数风险更大", "每次写入都同步落盘", "不需要维护脏位 (Dirty Bit)", "仅支持只读缓存"], answers: ["仅在脏页被换出时才写回外存，写性能更高但断电丢数风险更大"], analysis: "页缓存配合 fsync/WAL 可在性能与持久性间取得平衡。", chapter: "文件系统" },
  { title: "某系统采用二级页表，若快表（TLB）命中率为 90%，访快表耗时 10ns，访存耗时 100ns，则有效访存时间 EAT 约为（ ）。", options: ["130ns", "110ns", "210ns", "300ns"], answers: ["130ns"], analysis: "命中: 10+100=110ns；未命中(二级页表需访存3次): 10+300=310ns；EAT = 0.9*110 + 0.1*310 = 130ns。", chapter: "存储管理" },
  { title: "优先级反转（Priority Inversion）问题在实时内核中通常采用什么机制缓解？", options: ["优先级继承 (Priority Inheritance)", "先来先服务", "随机退避", "关闭虚拟内存"], answers: ["优先级继承 (Priority Inheritance)"], analysis: "让持有锁的低优先级任务临时继承等待锁的高优先级任务优先级，尽快释放锁。", chapter: "死锁与同步" },
  { title: "下列文件系统日志（Journaling）模式中，能在崩溃恢复时保证元数据一致性的是（ ）。", options: ["ext4 / XFS 元数据日志", "FAT16", "ISO 9660", "无日志 raw 分区"], answers: ["ext4 / XFS 元数据日志"], analysis: "预写日志（WAL/Journal）可避免断电后全盘 fsck 扫描。", chapter: "文件系统" }
]);

export const NET_EXTRA_QUESTIONS = makeMcqBatch("net-x", "真题强化", [
  { title: "IPv4 地址 192.168.10.130/26 所在的网络地址是（ ）。", options: ["192.168.10.128", "192.168.10.0", "192.168.10.64", "192.168.10.192"], answers: ["192.168.10.128"], analysis: "/26 块大小为 64，网段为 .0/.64/.128/.192，130 落入 .128 网段。", chapter: "网络层" },
  { title: "ARP 协议的作用是将已知的（ ）解析为对应的硬件 MAC 地址。", options: ["IP 地址", "域名", "TCP 端口号", "URL 路径"], answers: ["IP 地址"], analysis: "同一广播域内通过 ARP 广播请求、单播应答完成 IP→MAC 映射。", chapter: "网络层" },
  { title: "路由协议 OSPF 底层采用的经典最短路径计算算法是（ ）。", options: ["Dijkstra 算法", "Bellman-Ford 算法", "Floyd-Warshall 算法", "Kruskal 算法"], answers: ["Dijkstra 算法"], analysis: "OSPF 属链路状态路由协议，基于全网拓扑使用 Dijkstra 求 SPF 树。", chapter: "网络层" },
  { title: "BGP 边界网关协议用于不同自治系统（AS）之间交换路由信息，其传输层使用（ ）。", options: ["TCP 179 端口", "UDP 520 端口", "ICMP 报文", "ARP 帧"], answers: ["TCP 179 端口"], analysis: "BGP 借助 TCP 保证跨 AS 路由更新的可靠传输。", chapter: "网络层" },
  { title: "HTTP/2 相比 HTTP/1.1 引入的最关键性能优化特性不包括（ ）。", options: ["单 TCP 连接多路复用", "HPACK 头部压缩", "二进制分帧层", "彻底放弃 TLS 加密"], answers: ["彻底放弃 TLS 加密"], analysis: "主流浏览器实现 HTTP/2 几乎均基于 HTTPS（ALPN h2）。", chapter: "应用层" },
  { title: "TCP 流量控制（Flow Control）的核心实现机制是（ ）。", options: ["接收方通告滑动窗口大小 (rwnd)", "慢开始阈值 ssthresh", "ICMP 源点抑制", "CSMA/CD 退避"], answers: ["接收方通告滑动窗口大小 (rwnd)"], analysis: "流量控制解决点对点收发速率不匹配，拥塞控制解决全网过载。", chapter: "传输层" },
  { title: "当 TCP 检测到连续收到 3 个冗余 ACK 时，快恢复算法通常将拥塞窗口 cwnd 调整为（ ）。", options: ["原来的一半（乘性减）并进入拥塞避免", "直接重置为 1 个 MSS", "翻倍增长", "保持不变"], answers: ["原来的一半（乘性减）并进入拥塞避免"], analysis: "仅当发生重传超时（RTO）时才将 cwnd 重置为 1 重新慢开始。", chapter: "传输层" },
  { title: "在以太网中，为了防止广播风暴并隔离广播域，网络工程师通常在二层交换机上配置（ ）。", options: ["VLAN（虚拟局域网）", "DNS 轮询", "HTTP 代理", "NAT 端口映射"], answers: ["VLAN（虚拟局域网）"], analysis: "每个 VLAN 对应独立广播域，跨 VLAN 通信需经三层路由。", chapter: "数据链路层" },
  { title: "TLS 1.3 相比 TLS 1.2 将完整首次握手的网络往返时间缩短至（ ）。", options: ["1-RTT（会话恢复可 0-RTT）", "4-RTT", "3-RTT", "5-RTT"], answers: ["1-RTT（会话恢复可 0-RTT）"], analysis: "TLS 1.3 精简了不安全密码套件并在首个 ClientHello 携带密钥共享参数。", chapter: "网络安全" },
  { title: "HTTPS 通信中，数字证书的核心作用是（ ）。", options: ["由权威 CA 签名绑定服务器公钥与域名身份，防止中间人攻击", "替代对称加密传输全部网页正文", "压缩图片体积", "绕过防火墙端口限制"], answers: ["由权威 CA 签名绑定服务器公钥与域名身份，防止中间人攻击"], analysis: "非对称加密用于身份认证与密钥协商，对称加密（AES-GCM/ChaCha20）加密实际数据。", chapter: "网络安全" },
  { title: "DNS 递归查询与迭代查询中，本地域名服务器向根/顶级/权威域名服务器通常采用（ ）。", options: ["迭代查询", "纯广播查询", "ARP 查询", "组播查询"], answers: ["迭代查询"], analysis: "主机到本地 DNS 多为递归查询，本地 DNS 向各级权威服务器多为迭代查询。", chapter: "应用层" },
  { title: "HTTP 响应头 `Cache-Control: no-cache` 的真实含义是（ ）。", options: ["允许缓存，但每次复用前必须向源服务器协商验证新鲜度（如 ETag/304）", "绝对禁止浏览器将任何字节写入磁盘缓存", "强制缓存 365 天不验证", "仅用于 POST 请求"], answers: ["允许缓存，但每次复用前必须向源服务器协商验证新鲜度（如 ETag/304）"], analysis: "彻底禁止落盘缓存应使用 `no-store`。", chapter: "应用层" },
  { title: "NAT（网络地址转换）中的 NAPT 能够让多台内网主机共享单个公网 IP，依赖额外映射（ ）。", options: ["传输层端口号", "MAC 地址", "TTL 值", "帧校验序列 FCS"], answers: ["传输层端口号"], analysis: "NAPT 维护 `(内网IP:端口) <-> (公网IP:映射端口)` 转换表。", chapter: "网络层" },
  { title: "IP 数据报首部中的 TTL（生存时间）字段每经过一台路由器时如何变化？", options: ["减 1，减至 0 时丢弃并回送 ICMP 超时报文", "加 1", "保持不变", "清零并广播"], answers: ["减 1，减至 0 时丢弃并回送 ICMP 超时报文"], analysis: "TTL 防止路由环路导致数据包在网络中无限转发，`traceroute` 正利用此机制。", chapter: "网络层" },
  { type: "3", title: "UDP 是无连接的不可靠传输协议，因此首部开销仅有 8 字节，适合音视频实时流与 DNS 查询。", answers: ["正确"], analysis: "UDP 首部仅含源端口、目的端口、长度、校验和共 8 字节。", chapter: "传输层" },
  { type: "3", title: "在全双工以太网交换机互联环境下，仍然必须启用 CSMA/CD 冲突检测协议。", answers: ["错误"], analysis: "全双工点对点链路不存在信道碰撞，无需 CSMA/CD。", chapter: "数据链路层" },
  { type: "2", title: "用于防范跨站请求伪造攻击的安全防护机制英文缩写是 ______。", answers: ["CSRF"], analysis: "常用 SameSite Cookie、Origin/Referer 校验与随机 Token 防护 CSRF。", chapter: "网络安全" },
  { type: "1", title: "下列哪些 HTTP 状态码属于 4xx 客户端错误范畴？", options: ["400 Bad Request", "401 Unauthorized", "403 Forbidden", "429 Too Many Requests", "502 Bad Gateway"], answers: ["400 Bad Request", "401 Unauthorized", "403 Forbidden", "429 Too Many Requests"], analysis: "502 属于 5xx 服务端/网关错误。", chapter: "应用层" },
  { title: "CDN（内容分发网络）加速静态资源访问的核心原理是（ ）。", options: ["通过智能 DNS 将用户调度至地理与网络拓扑最近的边缘缓存节点", "提高客户端网卡物理速率", "把所有请求都转发回源站数据库", "禁用 TCP 拥塞控制"], answers: ["通过智能 DNS 将用户调度至地理与网络拓扑最近的边缘缓存节点"], analysis: "边缘节点就近响应命中内容，大幅降低 RTT 并分担源站带宽。", chapter: "应用层" },
  { title: "IPv6 地址长度扩展至多少位，从根本上解决 IPv4 地址枯竭问题？", options: ["128 位", "64 位", "48 位", "256 位"], answers: ["128 位"], analysis: "IPv6 采用 128 位地址（8 组 16 进制数），并简化了固定 40 字节基本首部。", chapter: "网络层" },
  { title: "WebSocket 协议建立全双工长连接时，初始握手复用的是（ ）。", options: ["HTTP/1.1 Upgrade: websocket 请求（101 Switching Protocols）", "UDP 广播", "FTP 控制通道", "ICMP Echo"], answers: ["HTTP/1.1 Upgrade: websocket 请求（101 Switching Protocols）"], analysis: "因此 WebSocket 可复用 80/443 端口穿透多数企业防火墙。", chapter: "应用层" },
  { title: "在 VLAN 跨交换机传输（Trunk 链路）时，最常用的标准帧标记协议是（ ）。", options: ["IEEE 802.1Q", "IEEE 802.11ax", "PPP", "SMTP"], answers: ["IEEE 802.1Q"], analysis: "802.1Q 在以太网帧中插入 4 字节 Tag 标识 12 位 VLAN ID。", chapter: "数据链路层" },
  { title: "TCP 粘包/拆包问题产生的本质原因是（ ）。", options: ["TCP 是面向字节流的协议，不保留应用层消息边界", "TCP 校验和损坏", "路由器随机合并 IP 包", "网卡不支持 MTU"], answers: ["TCP 是面向字节流的协议，不保留应用层消息边界"], analysis: "需在应用层通过定长、分隔符或长度前缀（Length-Prefixed）界定消息帧。", chapter: "传输层" }
]);

export const SE_DB_EXTRA_QUESTIONS = makeMcqBatch("sedb-x", "工程与数据强化", [
  { title: "SOLID 面向对象设计原则中，“O”代表的是（ ）。", options: ["开闭原则（对扩展开放，对修改关闭）", "单一职责原则", "里氏替换原则", "依赖倒置原则"], answers: ["开闭原则（对扩展开放，对修改关闭）"], analysis: "Open-Closed Principle 强调通过抽象扩展新行为而非频繁改动稳定旧代码。", chapter: "架构与设计" },
  { title: "软件生命周期中，发现并修复缺陷成本最低的阶段是（ ）。", options: ["需求分析阶段", "编码阶段", "系统测试阶段", "上线运维阶段"], answers: ["需求分析阶段"], analysis: "Boehm 缺陷成本曲线表明越晚发现需求偏差，返工代价呈指数级上升。", chapter: "需求与设计" },
  { title: "回归测试（Regression Testing）的主要目的是（ ）。", options: ["验证代码修改或新增功能未破坏原有已正常工作的特性", "测试服务器最大并发 QPS", "验证 UI 字体美观度", "替代单元测试"], answers: ["验证代码修改或新增功能未破坏原有已正常工作的特性"], analysis: "自动化单元测试与 E2E 冒烟是持续集成回归防线的核心。", chapter: "软件测试" },
  { title: "在 Git 团队协作中，保持提交历史线性整洁且合并特性分支常用的命令是（ ）。", options: ["git rebase / squash merge", "git init", "git status", "git clean -fd"], answers: ["git rebase / squash merge"], analysis: "注意不要对已推送且多人共享的公共分支强行 rebase。", chapter: "工程实践" },
  { title: "CI/CD 流水线中，CI（Continuous Integration）的核心实践是（ ）。", options: ["高频集成代码并自动触发构建、静态检查与全量自动化测试", "每月手工拷贝一次压缩包上线", "跳过代码评审直接合入主干", "仅在发版前一天运行测试"], answers: ["高频集成代码并自动触发构建、静态检查与全量自动化测试"], analysis: "尽早暴露集成冲突与回归缺陷。", chapter: "工程实践" },
  { title: "圈复杂度（Cyclomatic Complexity）越高，通常意味着该函数的（ ）。", options: ["独立执行路径越多，测试与维护难度越大", "运行速度一定越快", "代码行数一定越少", "内存占用一定为零"], answers: ["独立执行路径越多，测试与维护难度越大"], analysis: "一般建议单函数圈复杂度控制在 10 以内，过复杂应主动拆分。", chapter: "软件测试" },
  { title: "设计模式中，用于在不改变对象接口的前提下动态增强职责的模式是（ ）。", options: ["装饰器模式 (Decorator)", "单例模式 (Singleton)", "工厂方法", "享元模式"], answers: ["装饰器模式 (Decorator)"], analysis: "相比多层继承，装饰器模式通过组合灵活叠加能力。", chapter: "架构与设计" },
  { title: "关系数据库中，外键（Foreign Key）约束主要用来维护（ ）。", options: ["参照完整性", "物理磁盘扇区对齐", "网络带宽隔离", "全文倒排索引"], answers: ["参照完整性"], analysis: "外键确保子表引用记录在父表中存在，并支持级联删除/更新。", chapter: "数据库原理" },
  { title: "在 SQL 查询优化中，覆盖索引（Covering Index）能够显著提速的原因是（ ）。", options: ["索引叶子节点已包含查询所需全部列，无需回表读取主键数据行", "自动跳过 WHERE 条件", "将表转为内存数组", "禁用事务日志"], answers: ["索引叶子节点已包含查询所需全部列，无需回表读取主键数据行"], analysis: "EXPLAIN 中出现 `Using index` 即表示命中覆盖索引。", chapter: "索引与优化" },
  { title: "数据库 MVCC（多版本并发控制）最核心的价值是（ ）。", options: ["实现非阻塞快照读，使读写操作互不阻塞", "彻底替代 B+ 树索引", "自动压缩磁盘空间 90%", "免除主键约束"], answers: ["实现非阻塞快照读，使读写操作互不阻塞"], analysis: "MVCC 通过版本号/Undo Log 链让并发读看到一致的历史快照。", chapter: "事务与并发" },
  { title: "SQL 中 `LEFT JOIN` 与 `INNER JOIN` 的核心区别在于（ ）。", options: ["LEFT JOIN 会保留左表所有行，右表无匹配时以 NULL 填充", "LEFT JOIN 仅返回右表匹配行", "INNER JOIN 速度一定比 LEFT JOIN 慢 10 倍", "两者结果永远完全相同"], answers: ["LEFT JOIN 会保留左表所有行，右表无匹配时以 NULL 填充"], analysis: "注意在 WHERE 中过滤右表非空字段可能隐式将 LEFT JOIN 退化为 INNER JOIN。", chapter: "SQL 查询" },
  { title: "为防止 SQL 注入（SQL Injection）漏洞，后端访问数据库最根本的安全做法是（ ）。", options: ["使用参数化查询 / 预编译语句 (Prepared Statements)", "前端文本框限制最大长度", "将表名改成随机字母", "仅过滤小写 select"], answers: ["使用参数化查询 / 预编译语句 (Prepared Statements)"], analysis: "参数化查询将 SQL 结构与用户输入数据严格分离，杜绝注入拼接。", chapter: "数据库安全" },
  { type: "3", title: "数据库乐观锁通常通过增加版本号（version）或时间戳（updated_at）字段，在更新时校验是否被并发修改来实现。", answers: ["正确"], analysis: "适合读多写少、冲突概率较低的并发协作场景。", chapter: "事务与并发" },
  { type: "3", title: "在任何表上给每一列都单独建索引，一定能全面提升数据库的读写整体性能。", answers: ["错误"], analysis: "过多索引会大幅增加写入（INSERT/UPDATE/DELETE）维护成本与磁盘占用。", chapter: "索引与优化" },
  { type: "2", title: "数据库事务并发执行时，通过二阶段锁协议（2PL）可以保证调度满足冲突 ______ 性。", answers: ["可串行化"], analysis: "严格二阶段锁协议（Strict 2PL）还能避免级联回滚。", chapter: "事务与并发" },
  { title: "观察者模式（Observer）在前端事件系统与消息发布订阅中最典型的特征是（ ）。", options: ["定义对象间一对多依赖，状态变化时自动通知全部订阅者", "限制全局仅有一个实例", "将复杂算法拆分为模板步骤", "延迟加载大图片"], answers: ["定义对象间一对多依赖，状态变化时自动通知全部订阅者"], analysis: "事件总线、DOM EventTarget 与响应式状态管理均基于此思想。", chapter: "架构与设计" }
]);

/** 课本重点速记题库（category: "notes"），点击默认进入背题模式，覆盖高频考点卡片 */
export const TEXTBOOK_NOTES_QUESTIONS = [
  { id: "note-01", type: "4", chapter: "操作系统 · 核心口诀", difficulty: "简单", title: "【必背重点】进程五态模型转换全图与触发条件", answers: ["1. **新建 → 就绪**：OS 分配 PCB 与资源并加入就绪队列。\n2. **就绪 → 运行**：调度程序选中分派 CPU。\n3. **运行 → 就绪**：时间片用完或被更高优先级抢占。\n4. **运行 → 阻塞**：主动请求 I/O 或等待信号量资源。\n5. **阻塞 → 就绪**：I/O 完成或等待事件到达（唤醒原语）。\n> 注意：阻塞态**绝不能**直接进入运行态！"], analysis: "高频选择题与拖动排序题通用核心模型。" },
  { id: "note-02", type: "4", chapter: "操作系统 · 核心口诀", difficulty: "中等", title: "【必背重点】PV 同步互斥编写三步模板", answers: ["1. **定信号量**：互斥量 `mutex = 1`；资源量按初始空/满槽设定。\n2. **先同步后互斥**：`P(资源)` 必须写在 `P(mutex)` 之前，颠倒必死锁！\n3. **配对释放**：临界区结束后 `V(mutex)`，再 `V(对方等待资源)`。"], analysis: "生产者-消费者、读者-写者、哲学家就餐全部通用。" },
  { id: "note-03", type: "4", chapter: "操作系统 · 核心口诀", difficulty: "中等", title: "【必背重点】页面置换算法（OPT / FIFO / LRU / Clock）对比速记", answers: ["| 算法 | 淘汰策略 | Belady 异常 | 工程可行性 |\n| --- | --- | --- | --- |\n| OPT | 最久以后才用 | 无 | 理论最优（需预知未来） |\n| FIFO | 最早进入内存 | **有** | 简单但抖动风险高 |\n| LRU | 最近最久未用 | 无 | 效果好但硬件开销大 |\n| Clock | 环形访问位扫描 | 极低 | 工程主流近似 LRU |"], analysis: "考前对照表格 30 秒拿下 4 分选择与计算题。" },
  { id: "note-04", type: "4", chapter: "计算机网络 · 核心口诀", difficulty: "简单", title: "【必背重点】TCP 三次握手与四次挥手状态机速记", answers: ["1. **三次握手**：`SYN` → `SYN+ACK` → `ACK`（双方确认收发能力与初始序号 ISN）。\n2. **四次挥手**：`FIN` → `ACK`（半关闭）→ `FIN` → `ACK`（主动关闭方等 **2MSL TIME_WAIT**）。\n3. **常见端口**：HTTP 80 / HTTPS 443 / DNS 53 / SSH 22 / BGP 179。"], analysis: "面试与期末高频必考。" },
  { id: "note-05", type: "4", chapter: "计算机网络 · 核心口诀", difficulty: "中等", title: "【必背重点】TCP 拥塞控制四阶段变化规律", answers: ["1. **慢开始**：`cwnd` 从 1 开始每 RTT **指数翻倍**，达 `ssthresh` 转拥塞避免。\n2. **拥塞避免**：每 RTT **线性 +1**。\n3. **超时 RTO**：`ssthresh = cwnd / 2`，`cwnd = 1` 重新慢开始。\n4. **3 次冗余 ACK（快重传/快恢复）**：`ssthresh = cwnd / 2`，`cwnd = ssthresh` 直接线性增长。"], analysis: "牢记 RTO 归 1、3-ACK 减半两条核心分支。" },
  { id: "note-06", type: "4", chapter: "软件工程 · 核心口诀", difficulty: "简单", title: "【必背重点】白盒测试 6 种逻辑覆盖强弱排序", answers: ["`语句覆盖 < 判定（分支）覆盖 < 条件覆盖（与判定无包含） < 判定/条件覆盖 < 条件组合覆盖 < 路径覆盖`\n- 经典陷阱：**100% 条件覆盖不一定满足 100% 判定覆盖**（如 `if(A && B)` 取 TF 与 FT）。"], analysis: "直接对应软件测试交互实验题核心结论。" },
  { id: "note-07", type: "4", chapter: "数据库 · 核心口诀", difficulty: "中等", title: "【必背重点】SQL 隔离级别与并发读异常对照表", answers: ["| 隔离级别 | 脏读 | 不可重复读 | 幻读 |\n| --- | --- | --- | --- |\n| Read Uncommitted | 可能 | 可能 | 可能 |\n| Read Committed | 避免 | 可能 | 可能 |\n| Repeatable Read | 避免 | 避免 | InnoDB 间隙锁可缓解 |\n| Serializable | 避免 | 避免 | 避免 |"], analysis: "记住每升一级消除一类并发读异常。" },
  { id: "note-08", type: "4", chapter: "数据库 · 核心口诀", difficulty: "简单", title: "【必背重点】SQL 语句逻辑执行顺序口诀", answers: ["`FROM → JOIN → WHERE → GROUP BY → HAVING → SELECT → DISTINCT → ORDER BY → LIMIT`\n- 所以 `WHERE` 不能用聚合函数，`HAVING` 专滤分组聚合结果，`ORDER BY` 可直接用 `SELECT` 别名。"], analysis: "背熟顺序即可秒解所有复杂 SQL 语法判断题。" }
];
