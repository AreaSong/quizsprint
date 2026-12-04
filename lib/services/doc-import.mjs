import zlib from "node:zlib";
import mammoth from "mammoth";
import * as XLSX from "xlsx";
import { parseExamTextDetailed } from "../../public/exam-parse.js";
import { saveImageBuffer } from "../core/fs-utils.mjs";

const TYPE_TEXT_TO_CODE = {
  单选题: "0", 单选: "0", "0": "0",
  多选题: "1", 多选: "1", "1": "1",
  填空题: "2", 填空: "2", "2": "2",
  判断题: "3", 判断: "3", "3": "3",
  简答题: "4", 简答: "4", 论述题: "4", "4": "4",
  不定项选择题: "5", 不定项: "5", "5": "5",
  实操题: "6", 实操: "6", 编程题: "6", "6": "6",
  排序题: "7", 排序拖动题: "7", 排序: "7", "7": "7",
  配对题: "8", 拖拽配对题: "8", 配对: "8", "8": "8",
  交互实验题: "9", 交互实验: "9", 实验题: "9", "9": "9"
};

const CODE_TO_TYPE_TEXT = {
  "0": "单选题", "1": "多选题", "2": "填空题", "3": "判断题", "4": "简答题",
  "5": "不定项选择题", "6": "实操题", "7": "排序拖动题", "8": "拖拽配对题", "9": "交互实验题"
};

const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];

const decodeBase64Payload = (base64) => {
  const clean = String(base64 || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (!clean) throw Object.assign(new Error("上传文件内容为空"), { statusCode: 400 });
  return Buffer.from(clean, "base64");
};

const decodeHtmlEntities = (html) => String(html || "")
  .replace(/&nbsp;/gi, " ")
  .replace(/&lt;/gi, "<")
  .replace(/&gt;/gi, ">")
  .replace(/&amp;/gi, "&")
  .replace(/&quot;/gi, '"')
  .replace(/&#39;/gi, "'");

/** 解析 Word (.docx)，支持提取内嵌图片转存 uploads 并保留行内 Markdown 图片标记 */
export const parseWordBase64 = async (base64, defaults = {}, { uploadsDir = "" } = {}) => {
  const buf = decodeBase64Payload(base64);
  try {
    if (uploadsDir) {
      let imageCount = 0;
      const { value: html } = await mammoth.convertToHtml(
        { buffer: buf },
        {
          convertImage: mammoth.images.imgElement(async (image) => {
            try {
              const imgBuf = await image.read();
              const saved = saveImageBuffer(uploadsDir, imgBuf, image.contentType || "image/png");
              if (saved.url) {
                imageCount += 1;
                return { src: saved.url };
              }
            } catch { /* 忽略单张异常图片 */ }
            return { src: "" };
          })
        }
      );
      if (imageCount > 0) {
        const text = decodeHtmlEntities(
          String(html || "")
            .replace(/<img[^>]*src="(\/uploads\/[^"]+)"[^>]*>/gi, "\n![配图]($1)\n")
            .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/t[dh]>/gi, " | ")
            .replace(/<[^>]+>/g, "")
        );
        const res = parseExamTextDetailed(text, defaults);
        return { ...res, extractedImages: imageCount };
      }
    }
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return { ...parseExamTextDetailed(value || "", defaults), extractedImages: 0 };
  } catch (err) {
    if (err?.statusCode) throw err;
    throw Object.assign(new Error("Word 文档解析失败，请确认文件为未加密的 .docx 格式"), { statusCode: 400 });
  }
};

const decodePdfLiteral = (raw) => String(raw || "")
  .replace(/\\n/g, "\n").replace(/\\r/g, "\n").replace(/\\t/g, " ")
  .replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\\/g, "\\");

const decodePdfHex = (hex) => {
  const clean = String(hex || "").replace(/\s+/g, "");
  if (clean.length < 2) return "";
  const buf = Buffer.from(clean.length % 2 === 0 ? clean : `${clean}0`, "hex");
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < buf.length; i += 2) out += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
    return out;
  }
  if (buf.length >= 2 && buf.length % 2 === 0 && buf[0] === 0x00) {
    let out = "";
    for (let i = 0; i + 1 < buf.length; i += 2) out += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
    return out;
  }
  return buf.toString("latin1");
};

const extractPdfTextFromContent = (content) => {
  const lines = [];
  for (const bt of String(content || "").matchAll(/BT([\s\S]*?)ET/g)) {
    const block = bt[1];
    const parts = [];
    for (const m of block.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj|<([0-9A-Fa-f\s]+)>\s*Tj|\[([^\]]+)\]\s*TJ/g)) {
      if (m[1] !== undefined) parts.push(decodePdfLiteral(m[1]));
      else if (m[2] !== undefined) parts.push(decodePdfHex(m[2]));
      else if (m[3] !== undefined) {
        for (const sub of m[3].matchAll(/\(((?:\\.|[^\\)])*)\)|<([0-9A-Fa-f\s]+)>/g)) {
          if (sub[1] !== undefined) parts.push(decodePdfLiteral(sub[1]));
          else if (sub[2] !== undefined) parts.push(decodePdfHex(sub[2]));
        }
      }
    }
    const joined = parts.join("").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").trim();
    if (joined) lines.push(joined);
  }
  return lines.join("\n");
};

/** 零依赖轻量 PDF 文本提取并送入试题解析器（支持标准未加密文本型 PDF） */
export const parsePdfBase64 = (base64, defaults = {}) => {
  const buf = decodeBase64Payload(base64);
  if (buf.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw Object.assign(new Error("上传文件不是有效的 PDF 文档"), { statusCode: 400 });
  }
  const latin = buf.toString("latin1");
  const chunks = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRe.exec(latin)) !== null) {
    const rawStream = Buffer.from(match[1], "latin1");
    let decoded = "";
    try {
      decoded = zlib.inflateSync(rawStream, { maxOutputLength: 16 * 1024 * 1024 }).toString("latin1");
    } catch {
      try { decoded = zlib.inflateRawSync(rawStream, { maxOutputLength: 16 * 1024 * 1024 }).toString("latin1"); } catch { decoded = match[1]; }
    }
    if (decoded.includes("BT") && decoded.includes("ET")) {
      const txt = extractPdfTextFromContent(decoded);
      if (txt) chunks.push(txt);
    }
  }
  const rawText = chunks.join("\n").trim();
  if (!rawText) {
    return {
      questions: [],
      rawText: "",
      errors: [{ index: 1, title: "PDF 无可提取文本", message: "未检测到纯文本流（可能为扫描图片型 PDF 或加密字体），请复制正文到左侧文本框或使用 AI 解析" }]
    };
  }
  return { ...parseExamTextDetailed(rawText, defaults), rawText };
};

export const parseExcelBase64 = (base64, defaults = {}) => {
  const buf = decodeBase64Payload(base64);
  let wb;
  try {
    wb = XLSX.read(buf, { type: "buffer" });
  } catch {
    throw Object.assign(new Error("Excel / CSV 文件损坏或格式不受支持"), { statusCode: 400 });
  }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return { questions: [], errors: [{ index: 1, message: "Excel 无有效工作表", title: "空文件" }] };
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });
  const questions = [];
  const errors = [];

  rows.forEach((row, idx) => {
    const title = String(row["题干"] ?? row["题目"] ?? row.title ?? row.question ?? "").trim();
    const rawType = String(row["题型"] ?? row.type ?? "0").trim();
    const type = TYPE_TEXT_TO_CODE[rawType] ?? "0";
    const options = OPTION_LETTERS.map((l) => String(row[`选项${l}`] ?? row[l] ?? "").trim()).filter(Boolean);
    const ansRaw = String(row["答案"] ?? row["正确答案"] ?? row.answers ?? row.answer ?? "").trim();
    if (!title || !ansRaw) {
      errors.push({ index: idx + 2, message: !title ? "缺少题干" : "缺少答案", title: title || `第 ${idx + 2} 行` });
      return;
    }
    const answers = (type === "4" || type === "6" || type === "9")
      ? [ansRaw]
      : (ansRaw.includes("|") ? ansRaw.split("|").map((s) => s.trim()).filter(Boolean) : [ansRaw]);
    const images = String(row["配图"] ?? row.images ?? "").split("|").map((s) => s.trim()).filter(Boolean);
    const answerImages = String(row["答案配图"] ?? row.answerImages ?? "").split("|").map((s) => s.trim()).filter(Boolean);
    questions.push({
      no: String(row["题号"] ?? row.no ?? "").trim(),
      title, type, options, answers, images, answerImages,
      analysis: String(row["解析"] ?? row.analysis ?? "").trim(),
      chapter: String(row["章节"] ?? row.chapter ?? defaults.chapter ?? "").trim(),
      difficulty: String(row["难度"] ?? row["难易程度"] ?? row.difficulty ?? "中等").trim()
    });
  });
  return { questions, errors };
};

export const buildExcelTemplateBuffer = () => {
  const rows = [
    {
      题型: "单选题", 题干: "绿色植物在光照下释放氧气，主要是因为",
      选项A: "呼吸作用", 选项B: "光合作用", 选项C: "蒸腾作用", 选项D: "渗透作用", 选项E: "", 选项F: "",
      答案: "B", 解析: "光合作用吸收二氧化碳并释放氧气。", 章节: "生物基础", 难度: "简单"
    },
    {
      题型: "多选题", 题干: "下列属于可再生资源的是",
      选项A: "煤炭", 选项B: "太阳能", 选项C: "风能", 选项D: "石油", 选项E: "", 选项F: "",
      答案: "BC", 解析: "太阳能和风能属于可再生能源。", 章节: "地理", 难度: "中等"
    }
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "试题模板");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
};

export const exportBankToExcelBuffer = (questions) => {
  const maxOpts = Math.min(OPTION_LETTERS.length, Math.max(6, ...questions.map((q) => (q.options || []).length)));
  const rows = questions.map((q) => {
    const opts = q.options || [];
    const base = { 题号: q.no || "", 题型: CODE_TO_TYPE_TEXT[q.type] || "单选题", 题干: q.title || "" };
    for (let i = 0; i < maxOpts; i += 1) base[`选项${OPTION_LETTERS[i]}`] = opts[i] || "";
    return {
      ...base,
      答案: (q.answers || []).join(" | "),
      解析: q.analysis || "",
      章节: q.chapter || "",
      难度: q.difficulty || "中等",
      配图: (q.images || []).join(" | "),
      答案配图: (q.answerImages || []).join(" | ")
    };
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "题库导出");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
};
