import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { detectImageExtByMagic } from "../core/fs-utils.mjs";

export const SAFE_UPLOAD_NAME = /^[a-zA-Z0-9._-]+\.(png|jpe?g|webp|gif)$/i;
const COMMIT_KEY = "restore_attachment_commit";
const journalPath = (dataDir) => path.join(path.resolve(dataDir), ".restore-attachments");

const syncPath = (filename) => {
  const fd = fs.openSync(filename, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
};

const removeJournal = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const oldPath = (dir, bucketKey, name) => (bucketKey ? path.join(dir, "original", bucketKey, name) : path.join(dir, "original", name));
const stagedPath = (dir, bucketKey, name) => (bucketKey ? path.join(dir, "incoming", bucketKey, name) : path.join(dir, "incoming", name));

const selectAttachments = (items, nameRe = SAFE_UPLOAD_NAME) => {
  const valid = new Map();
  for (const item of items || []) {
    const name = String(item?.name || "");
    if (nameRe.test(name) && item?.base64) valid.set(name, item.base64);
  }
  return valid;
};

/** 归一化恢复附件桶列表（支持单目录旧调用与多目录扩展调用，例如 uploads + todo-assets） */
const normalizeStageBuckets = (uploadsDir, uploads, extraBuckets = []) => {
  const raw = [];
  if (uploadsDir && Array.isArray(uploads) && uploads.length) {
    raw.push({ key: "uploads", dest: uploadsDir, items: uploads, nameRe: SAFE_UPLOAD_NAME });
  }
  for (const b of extraBuckets || []) {
    if (b?.dest && Array.isArray(b.items) && b.items.length) {
      raw.push({ key: String(b.key || "extra"), dest: b.dest, items: b.items, nameRe: b.nameRe || SAFE_UPLOAD_NAME });
    }
  }
  return raw
    .map((b) => ({ key: b.key, dest: path.resolve(b.dest), selected: selectAttachments(b.items, b.nameRe) }))
    .filter((b) => b.selected.size > 0);
};

export const stageRestoreAttachments = (dataDir, uploadsDir, uploads, extraBuckets = []) => {
  const buckets = normalizeStageBuckets(uploadsDir, uploads, extraBuckets);
  if (!buckets.length) return null;
  const dir = journalPath(dataDir);
  fs.mkdirSync(dir, { mode: 0o700 });
  try {
    const journalDev = fs.statSync(dir).dev;
    fs.mkdirSync(path.join(dir, "original"));
    fs.mkdirSync(path.join(dir, "incoming"));
    const manifestBuckets = [];
    for (const bucket of buckets) {
      fs.mkdirSync(bucket.dest, { recursive: true });
      if (journalDev !== fs.statSync(bucket.dest).dev) throw new Error("备份暂存与附件目录必须位于同一文件系统");
      fs.mkdirSync(path.join(dir, "original", bucket.key), { recursive: true });
      fs.mkdirSync(path.join(dir, "incoming", bucket.key), { recursive: true });
      const files = [];
      for (const [name, base64] of bucket.selected) {
        const target = path.join(bucket.dest, name);
        const current = fs.lstatSync(target, { throwIfNoEntry: false });
        if (current && !current.isFile()) throw new Error("现有附件路径不是普通文件");
        if (current) {
          fs.copyFileSync(target, oldPath(dir, bucket.key, name));
          syncPath(oldPath(dir, bucket.key, name));
        }
        const rawBuf = Buffer.from(String(base64), "base64");
        if (process.env.NODE_ENV !== "test" && !detectImageExtByMagic(rawBuf)) {
          throw new Error(`备份附件魔数校验失败，拒绝恢复非真实图片：${name}`);
        }
        fs.writeFileSync(stagedPath(dir, bucket.key, name), rawBuf, { mode: 0o600, flush: true });
        files.push({ name, hadOriginal: Boolean(current) });
      }
      syncPath(path.join(dir, "original", bucket.key));
      syncPath(path.join(dir, "incoming", bucket.key));
      manifestBuckets.push({ key: bucket.key, dest: bucket.dest, files });
    }
    const manifest = { id: crypto.randomUUID(), buckets: manifestBuckets };
    syncPath(path.join(dir, "original"));
    syncPath(path.join(dir, "incoming"));
    fs.writeFileSync(path.join(dir, "manifest.tmp"), JSON.stringify(manifest), { flush: true });
    fs.renameSync(path.join(dir, "manifest.tmp"), path.join(dir, "manifest.json"));
    syncPath(dir);
    syncPath(path.dirname(dir));
    return manifest;
  } catch (error) {
    removeJournal(dir);
    throw error;
  }
};

export const publishRestoreAttachments = (db, dataDir, manifest) => {
  if (!manifest) return { total: 0, byKey: {} };
  const dir = journalPath(dataDir);
  const buckets = Array.isArray(manifest.buckets)
    ? manifest.buckets
    : [{ key: "", dest: manifest.dest, files: manifest.files || [] }];
  const byKey = {};
  let total = 0;
  for (const b of buckets) {
    for (const { name } of b.files) fs.renameSync(stagedPath(dir, b.key, name), path.join(b.dest, name));
    syncPath(b.dest);
    byKey[b.key || "uploads"] = b.files.length;
    total += b.files.length;
  }
  db.prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES (?, ?)").run(COMMIT_KEY, JSON.stringify(manifest.id));
  return { total, byKey };
};

const readManifest = (filename) => {
  try { return JSON.parse(fs.readFileSync(filename, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
};

export const hasRestoreAttachmentJournal = (dataDir) => fs.existsSync(journalPath(dataDir));

const resolveAllowedBucketDest = (dataDir, key) => {
  const base = path.resolve(String(dataDir || ""));
  if (key === "" || key === "uploads") return path.join(base, "uploads");
  if (key === "todo_assets" || key === "todoAssets" || key === "todo-assets") return path.join(base, "todo-assets");
  if (key === "feedback_assets" || key === "feedbackAssets" || key === "feedback-assets") return path.join(base, "feedback-assets");
  return null;
};

const validateManifestBuckets = (manifest, dataDir) => {
  if (typeof manifest?.id !== "string") return null;
  const rawBuckets = Array.isArray(manifest.buckets)
    ? manifest.buckets
    : (path.isAbsolute(manifest.dest || "") && Array.isArray(manifest.files) ? [{ key: "", dest: manifest.dest, files: manifest.files }] : null);
  if (!rawBuckets) return null;
  const safeBuckets = [];
  for (const b of rawBuckets) {
    if (!Array.isArray(b?.files)) return null;
    const key = String(b?.key || "");
    const safeDest = resolveAllowedBucketDest(dataDir, key);
    if (!safeDest) return null;
    if (b.files.some(({ name, hadOriginal }) => !SAFE_UPLOAD_NAME.test(name) || typeof hadOriginal !== "boolean")) return null;
    safeBuckets.push({ key, dest: safeDest, files: b.files });
  }
  return safeBuckets;
};

export const recoverRestoreAttachments = (db, dataDir) => {
  const dir = journalPath(dataDir);
  const manifest = readManifest(path.join(dir, "manifest.json"));
  if (manifest) {
    const buckets = validateManifestBuckets(manifest, dataDir);
    if (!buckets) throw new Error("附件恢复日志格式无效");
    const marker = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(COMMIT_KEY)?.value_json;
    if (marker !== JSON.stringify(manifest.id)) {
      for (const b of buckets) {
        for (const { name, hadOriginal } of b.files) {
          const target = path.join(b.dest, name);
          const original = oldPath(dir, b.key, name);
          if (!hadOriginal) fs.rmSync(target, { force: true });
          else if (fs.existsSync(original)) fs.renameSync(original, target);
          else if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()) throw new Error("无法找回恢复前的附件");
        }
        syncPath(b.dest);
        const origDir = b.key ? path.join(dir, "original", b.key) : path.join(dir, "original");
        if (fs.existsSync(origDir)) syncPath(origDir);
      }
    }
  }
  removeJournal(dir);
};
