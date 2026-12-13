import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAX_ASSET_BYTES = 5 * 1024 * 1024;
export const SAFE_TODO_ASSET_NAME = /^todo_[a-f0-9]{16,32}\.(?:png|jpg|jpeg|webp|gif)$/;
const SAFE_NAME_RE = SAFE_TODO_ASSET_NAME;
const ALLOWED_MIME = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif"
};
const EXT_TO_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif"
};

const detectImageExtByMagic = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return "";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return ".png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ".jpg";
  if (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a") return ".gif";
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return ".webp";
  return "";
};

export const getTodoAssetsDir = (dataDir) => path.join(path.resolve(dataDir), "todo-assets");

/** 保存超管待办截图（仅接受真实 PNG/JPG/WEBP/GIF，按内容哈希去重写入 data/todo-assets） */
export const saveTodoAssetFromDataUrl = (dataDir, dataUrl) => {
  const match = String(dataUrl || "").match(/^data:(image\/[a-zA-Z+]+);base64,(.+)$/);
  if (!match) return { error: "仅支持 PNG/JPG/WEBP/GIF 图片截图" };
  const mime = match[1].toLowerCase();
  const declaredExt = ALLOWED_MIME[mime] || "";
  if (!declaredExt) return { error: "仅支持 PNG/JPG/WEBP/GIF 图片格式" };

  const buf = Buffer.from(match[2], "base64");
  if (!buf.length) return { error: "截图内容为空" };
  if (buf.length > MAX_ASSET_BYTES) return { error: "单张截图不能超过 5MB" };
  const ext = detectImageExtByMagic(buf);
  if (!ext) return { error: "仅支持真实的 PNG/JPG/WEBP/GIF 图片文件" };

  const dir = getTodoAssetsDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 20);
  const name = `todo_${hash}${ext}`;
  const target = path.join(dir, name);
  if (!fs.existsSync(target)) fs.writeFileSync(target, buf);
  return {
    ok: true,
    name,
    url: `/api/admin/todo/assets/${name}`,
    mdToken: `![截图](todo-asset:${name})`
  };
};

/** 校验并解析超管待办截图物理路径（防路径穿越与符号链接逃逸） */
export const resolveTodoAssetFile = (dataDir, rawName) => {
  const name = String(rawName || "").trim();
  if (!SAFE_NAME_RE.test(name)) return null;
  const dir = getTodoAssetsDir(dataDir);
  if (!fs.existsSync(dir)) return null;
  const candidate = path.join(dir, name);
  if (!fs.existsSync(candidate)) return null;
  try {
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(candidate);
    if (!realFile.startsWith(realDir + path.sep)) return null;
    const stat = fs.statSync(realFile);
    if (!stat.isFile()) return null;
    const ext = path.extname(realFile).toLowerCase();
    return { filePath: realFile, mime: EXT_TO_MIME[ext] || "application/octet-stream", size: stat.size };
  } catch {
    return null;
  }
};
