import zlib from "node:zlib";
import * as XLSX from "xlsx";
import { SAMPLE_TEXT } from "../../public/exam-parse.js";

const escapeXml = (s) => String(s || "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&apos;");

/** 生成无压缩标准 ZIP（用于构造零依赖 OOXML .docx 模板） */
const buildStoredZipBuffer = (entries) => {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
    const crc = zlib.crc32(dataBuf) >>> 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, dataBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
};

export const EXCEL_TEMPLATE_ROWS = [
  {
    题型: "单选题", 题干: "绿色植物在光照下释放氧气，主要是因为",
    选项A: "呼吸作用", 选项B: "光合作用", 选项C: "蒸腾作用", 选项D: "渗透作用", 选项E: "", 选项F: "",
    答案: "B", 解析: "光合作用吸收二氧化碳并释放氧气。", 章节: "生物基础", 难度: "简单"
  },
  {
    题型: "多选题", 题干: "下列属于可再生资源的是",
    选项A: "煤炭", 选项B: "太阳能", 选项C: "风能", 选项D: "石油", 选项E: "", 选项F: "",
    答案: "BC", 解析: "太阳能和风能属于可再生能源。", 章节: "地理", 难度: "中等"
  },
  {
    题型: "填空题", 题干: "TCP 三次握手中，客户端首次发送的标志位是（）",
    选项A: "", 选项B: "", 选项C: "", 选项D: "", 选项E: "", 选项F: "",
    答案: "SYN", 解析: "客户端发送 SYN=1 发起连接建立。", 章节: "计算机网络", 难度: "简单"
  },
  {
    题型: "判断题", 题干: "地球绕太阳公转一周大约是一年",
    选项A: "", 选项B: "", 选项C: "", 选项D: "", 选项E: "", 选项F: "",
    答案: "正确", 解析: "公转周期约 365.25 天。", 章节: "地理", 难度: "简单"
  },
  {
    题型: "不定项选择题", 题干: "下列页面置换算法中不存在 Belady 异常的是",
    选项A: "FIFO", 选项B: "LRU", 选项C: "OPT", 选项D: "Clock", 选项E: "", 选项F: "",
    答案: "BC", 解析: "LRU 与 OPT 属于堆栈算法，不会出现 Belady 异常。", 章节: "操作系统", 难度: "中等"
  },
  {
    题型: "简答题", 题干: "简述分段存储管理与分页存储管理的核心区别",
    选项A: "", 选项B: "", 选项C: "", 选项D: "", 选项E: "", 选项F: "",
    答案: "分页面向物理内存，页大小固定；分段面向用户逻辑程序，段长不固定。", 解析: "页是信息的物理单位，段是信息的逻辑单位。", 章节: "操作系统", 难度: "中等"
  },
  {
    题型: "实操题", 题干: "写出创建 SQLite 索引的 SQL 语句（对 users 表的 username 列建唯一索引）",
    选项A: "", 选项B: "", 选项C: "", 选项D: "", 选项E: "", 选项F: "",
    答案: "```sql\nCREATE UNIQUE INDEX idx_users_username ON users(username);\n```", 解析: "支持 Markdown 代码块与表格。", 章节: "数据库", 难度: "中等"
  },
  {
    题型: "排序拖动题", 题干: "按正确先后顺序排列进程状态迁移步骤",
    选项A: "", 选项B: "", 选项C: "", 选项D: "", 选项E: "", 选项F: "",
    答案: "运行态发起 I/O 请求\n进程进入阻塞队列\nI/O 完成触发中断并回到就绪队列\n被调度程序选中重新上 CPU", 解析: "支持用换行或 | 分隔各步骤。", 章节: "操作系统", 难度: "困难"
  },
  {
    题型: "拖拽配对题", 题干: "将左侧协议与右侧默认端口正确配对",
    选项A: "", 选项B: "", 选项C: "", 选项D: "", 选项E: "", 选项F: "",
    答案: "HTTP => 80\nHTTPS => 443\nSSH => 22", 解析: "每行一组「左侧 => 右侧」，也可用 | 分隔。", 章节: "计算机网络", 难度: "简单"
  }
];

/** 生成标准 OOXML Word (.docx) 模板，涵盖全 9 类题型并支持直接回导解析 */
export const buildDocxTemplateBuffer = () => {
  const paragraphs = SAMPLE_TEXT.trim().split(/\r?\n/).map((line) => (
    line.trim()
      ? `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`
      : "<w:p/>"
  )).join("");

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphs}<w:sectPr/></w:body>
</w:document>`;

  return buildStoredZipBuffer([
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: relsXml },
    { name: "word/document.xml", content: documentXml }
  ]);
};

/** 生成 UTF-8 BOM CSV 模板（兼容 Windows/macOS Excel 直接打开无乱码） */
export const buildCsvTemplateBuffer = () => {
  const sheet = XLSX.utils.json_to_sheet(EXCEL_TEMPLATE_ROWS);
  const csv = XLSX.utils.sheet_to_csv(sheet);
  return Buffer.from(`\uFEFF${csv}`, "utf8");
};

/** 生成纯文本 / Markdown 模板（涵盖 9 类题型） */
export const buildTxtTemplateBuffer = () => Buffer.from(SAMPLE_TEXT, "utf8");

/** 生成全 10 类题型 JSON 模板（含交互实验题配置示范） */
export const buildJsonTemplatePayload = () => ({
  说明: "type：0单选 1多选 2填空 3判断 4简答 5不定项 6实操 7排序拖动 8拖拽配对 9交互实验。options 仅客观选择/判断/交互实验填写；answers 填正确答案正文。",
  questions: [
    { type: "0", title: "绿色植物在光照下释放氧气，主要是因为", options: ["呼吸作用", "光合作用", "蒸腾作用", "渗透作用"], answers: ["光合作用"], analysis: "光合作用吸收二氧化碳并释放氧气。", chapter: "基础生物", difficulty: "简单" },
    { type: "1", title: "下列属于可再生资源的是", options: ["煤炭", "太阳能", "风能", "石油"], answers: ["太阳能", "风能"], analysis: "太阳能和风能属于可再生能源。", chapter: "地理", difficulty: "中等" },
    { type: "2", title: "TCP 三次握手中，客户端首次发送的标志位是（）", options: [], answers: ["SYN"], analysis: "客户端发送 SYN=1 发起连接建立。", chapter: "计算机网络", difficulty: "简单" },
    { type: "3", title: "地球绕太阳公转一周大约是一年", options: ["正确", "错误"], answers: ["正确"], analysis: "公转周期约 365.25 天。", chapter: "地理", difficulty: "简单" },
    { type: "5", title: "下列页面置换算法中不存在 Belady 异常的是", options: ["FIFO", "LRU", "OPT", "Clock"], answers: ["LRU", "OPT"], analysis: "LRU 与 OPT 属于堆栈算法。", chapter: "操作系统", difficulty: "中等" },
    { type: "4", title: "简述分段存储管理与分页存储管理的核心区别", options: [], answers: ["分页面向物理内存，页大小固定；分段面向用户逻辑程序，段长不固定。"], analysis: "页是物理单位，段是逻辑单位。", chapter: "操作系统", difficulty: "中等" },
    { type: "6", title: "写出对 users 表的 username 列创建唯一索引的 SQL 语句", options: [], answers: ["```sql\nCREATE UNIQUE INDEX idx_users_username ON users(username);\n```"], analysis: "支持 Markdown 代码块与表格。", chapter: "数据库", difficulty: "中等" },
    { type: "7", title: "按先后顺序排列进程阻塞与唤醒流程", options: [], answers: ["运行态发起 I/O 请求", "进程进入阻塞队列", "I/O 完成触发中断回到就绪队列", "被调度程序选中重新获得 CPU"], analysis: "经典三态/五态进程状态转换。", chapter: "操作系统", difficulty: "困难" },
    { type: "8", title: "将左侧协议与右侧默认端口正确配对", options: [], answers: ["HTTP => 80", "HTTPS => 443", "SSH => 22"], analysis: "常用应用层协议标准端口。", chapter: "计算机网络", difficulty: "简单" },
    { type: "9", title: "【交互实验】完成操作系统银行家算法安全性检查实验", options: [JSON.stringify({ kind: "os_banker", caseId: "bk1" })], answers: ["按资源 Need 与当前 Available 逐步找出安全序列。"], analysis: "交互实验题 options[0] 为实验引擎 JSON 配置。", chapter: "操作系统", difficulty: "困难" }
  ]
});
