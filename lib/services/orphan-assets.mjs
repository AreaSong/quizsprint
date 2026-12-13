import fs from "node:fs";
import path from "node:path";
import { collectReferencedUploads, getDb } from "../core/db.mjs";
import { readTodoPreview } from "../core/version.mjs";
import { getTodoAssetsDir, SAFE_TODO_ASSET_NAME } from "../stores/todo-assets.mjs";
import { SAFE_UPLOAD_NAME } from "./restore-attachments.mjs";

const TODO_ASSET_TOKEN_RE = /todo-asset:(todo_[a-f0-9]{16,32}\.(?:png|jpg|jpeg|webp|gif))/gi;

const collectReferencedTodoAssets = (dataDir, repoDir) => {
  const refs = new Set();
  const scan = (text) => {
    const s = String(text || "");
    TODO_ASSET_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TODO_ASSET_TOKEN_RE.exec(s)) !== null) refs.add(m[1]);
  };
  scan(readTodoPreview(repoDir));
  try {
    const db = getDb(dataDir);
    for (const key of ["project_todo_override", "todo_trash_v1"]) {
      const row = db.prepare("SELECT value_json FROM kv_store WHERE key = ?").get(key);
      if (row?.value_json) scan(row.value_json);
    }
  } catch { /* ignore */ }
  return refs;
};

const scanDirOrphans = (dirPath, nameRe, referencedSet, bucket) => {
  const orphans = [];
  let totalBytes = 0;
  if (!dirPath || !fs.existsSync(dirPath)) return { orphans, totalBytes };
  for (const name of fs.readdirSync(dirPath)) {
    if (!nameRe.test(name) || referencedSet.has(name)) continue;
    const full = path.join(dirPath, name);
    try {
      const stat = fs.lstatSync(full);
      if (!stat.isFile()) continue;
      totalBytes += stat.size;
      orphans.push({ bucket, name, size: stat.size, fullPath: full });
    } catch { /* ignore */ }
  }
  return { orphans, totalBytes };
};

/** 扫描 uploads/ 与 data/todo-assets/ 中不再被任何题库/待办引用的孤儿图片 */
export const scanOrphanAssets = (dataDir, uploadsDir = "", repoDir = "") => {
  const db = getDb(dataDir);
  const uploadRefs = collectReferencedUploads(db);
  const todoRefs = collectReferencedTodoAssets(dataDir, repoDir);

  const upScan = scanDirOrphans(uploadsDir, SAFE_UPLOAD_NAME, uploadRefs, "uploads");
  const todoScan = scanDirOrphans(getTodoAssetsDir(dataDir), SAFE_TODO_ASSET_NAME, todoRefs, "todo-assets");
  const all = [...upScan.orphans, ...todoScan.orphans];
  const totalBytes = upScan.totalBytes + todoScan.totalBytes;

  return {
    ok: true,
    totalCount: all.length,
    totalBytes,
    uploadsCount: upScan.orphans.length,
    uploadsBytes: upScan.totalBytes,
    todoAssetsCount: todoScan.orphans.length,
    todoAssetsBytes: todoScan.totalBytes,
    samples: all.slice(0, 20).map(({ bucket, name, size }) => ({ bucket, name, size })),
    _files: all
  };
};

/** 安全清理所有孤儿附件，释放磁盘空间与 .qsbak 备份体积 */
export const cleanOrphanAssets = (dataDir, uploadsDir = "", repoDir = "") => {
  const scanned = scanOrphanAssets(dataDir, uploadsDir, repoDir);
  let removedCount = 0;
  let freedBytes = 0;
  for (const item of scanned._files) {
    try {
      fs.unlinkSync(item.fullPath);
      removedCount += 1;
      freedBytes += item.size;
    } catch { /* ignore */ }
  }
  return { ok: true, removedCount, freedBytes };
};
