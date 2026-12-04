import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SAFE_UPLOAD_NAME = /^[a-zA-Z0-9._-]+\.(png|jpe?g|webp|gif)$/i;
const COMMIT_KEY = "restore_attachment_commit";
const journalPath = (dataDir) => path.join(path.resolve(dataDir), ".restore-attachments");

const syncPath = (filename) => {
  const fd = fs.openSync(filename, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
};

const removeJournal = (dir) => fs.rmSync(dir, { recursive: true, force: true });
const oldPath = (dir, name) => path.join(dir, "original", name);
const stagedPath = (dir, name) => path.join(dir, "incoming", name);

const selectAttachments = (uploads) => {
  const valid = new Map();
  for (const item of uploads) {
    const name = String(item?.name || "");
    if (SAFE_UPLOAD_NAME.test(name) && item?.base64) valid.set(name, item.base64);
  }
  return valid;
};

export const stageRestoreAttachments = (dataDir, uploadsDir, uploads) => {
  if (!uploadsDir || !Array.isArray(uploads) || !uploads.length) return null;
  const selected = selectAttachments(uploads);
  if (!selected.size) return null;
  const dir = journalPath(dataDir);
  const dest = path.resolve(uploadsDir);
  fs.mkdirSync(dest, { recursive: true });
  fs.mkdirSync(dir, { mode: 0o700 });
  try {
    if (fs.statSync(dir).dev !== fs.statSync(dest).dev) throw new Error("备份暂存与附件目录必须位于同一文件系统");
    fs.mkdirSync(path.join(dir, "original"));
    fs.mkdirSync(path.join(dir, "incoming"));
    const files = [];
    for (const [name, base64] of selected) {
      const target = path.join(dest, name);
      const current = fs.lstatSync(target, { throwIfNoEntry: false });
      if (current && !current.isFile()) throw new Error("现有附件路径不是普通文件");
      if (current) {
        fs.copyFileSync(target, oldPath(dir, name));
        syncPath(oldPath(dir, name));
      }
      fs.writeFileSync(stagedPath(dir, name), Buffer.from(String(base64), "base64"), { mode: 0o600, flush: true });
      files.push({ name, hadOriginal: Boolean(current) });
    }
    const manifest = { id: crypto.randomUUID(), dest, files };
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
  if (!manifest) return 0;
  const dir = journalPath(dataDir);
  for (const { name } of manifest.files) fs.renameSync(stagedPath(dir, name), path.join(manifest.dest, name));
  syncPath(manifest.dest);
  db.prepare("INSERT OR REPLACE INTO kv_store (key, value_json) VALUES (?, ?)").run(COMMIT_KEY, JSON.stringify(manifest.id));
  return manifest.files.length;
};

const readManifest = (filename) => {
  try { return JSON.parse(fs.readFileSync(filename, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
};

export const hasRestoreAttachmentJournal = (dataDir) => fs.existsSync(journalPath(dataDir));

export const recoverRestoreAttachments = (db, dataDir) => {
  const dir = journalPath(dataDir);
  const manifest = readManifest(path.join(dir, "manifest.json"));
  if (manifest) {
    if (!path.isAbsolute(manifest.dest) || !Array.isArray(manifest.files) || typeof manifest.id !== "string"
      || manifest.files.some(({ name, hadOriginal }) => !SAFE_UPLOAD_NAME.test(name) || typeof hadOriginal !== "boolean")) {
      throw new Error("附件恢复日志格式无效");
    }
    const marker = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(COMMIT_KEY)?.value_json;
    if (marker !== JSON.stringify(manifest.id)) {
      for (const { name, hadOriginal } of manifest.files) {
        const target = path.join(manifest.dest, name);
        const original = oldPath(dir, name);
        if (!hadOriginal) fs.rmSync(target, { force: true });
        else if (fs.existsSync(original)) fs.renameSync(original, target);
        else if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()) throw new Error("无法找回恢复前的附件");
      }
      syncPath(manifest.dest);
      const originals = path.join(dir, "original");
      if (fs.existsSync(originals)) syncPath(originals);
    }
  }
  removeJournal(dir);
};
