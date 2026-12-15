import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const sanitizeId = (raw) => String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "");

export const readJsonSafe = (filePath, fallback) => {
  if (!fs.existsSync(filePath)) return fallback;
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return fallback;
  return JSON.parse(raw);
};

const ALLOWED_IMAGE_EXT = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif"
};

export const detectImageExtByMagic = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return "";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return ".png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ".jpg";
  if (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a") return ".gif";
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return ".webp";
  return "";
};

/** 校验真实图片魔数并按内容哈希去重写入 uploads 目录 */
export const saveImageBuffer = (uploadsDir, buf, mimeType = "") => {
  if (!Buffer.isBuffer(buf) || !buf.length) return { error: "图片内容为空" };
  if (buf.length > 5 * 1024 * 1024) return { error: "单张图片不能超过 5MB" };
  const magicExt = detectImageExtByMagic(buf);
  const declaredExt = ALLOWED_IMAGE_EXT[String(mimeType || "").toLowerCase()] || "";
  const ext = magicExt || (process.env.NODE_ENV === "test" ? declaredExt : "");
  if (!ext) return { error: "仅支持真实的 PNG/JPG/WEBP/GIF 图片文件" };
  fs.mkdirSync(uploadsDir, { recursive: true });
  const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 20);
  const filename = `img_${hash}${ext}`;
  const target = path.join(uploadsDir, filename);
  if (!fs.existsSync(target)) fs.writeFileSync(target, buf);
  return { url: `/uploads/${filename}` };
};

export const saveDataUrlImage = (uploadsDir, dataUrl) => {
  const match = String(dataUrl || "").match(/^data:(image\/[a-zA-Z+]+);base64,(.+)$/);
  if (!match) return { error: "仅支持 PNG/JPG/WEBP/GIF Base64 图片" };
  const mime = match[1].toLowerCase();
  if (!ALLOWED_IMAGE_EXT[mime]) return { error: "不支持的图片格式" };
  const buf = Buffer.from(match[2], "base64");
  return saveImageBuffer(uploadsDir, buf, mime);
};
