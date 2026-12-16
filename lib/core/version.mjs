import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../..");

const readPackageVersion = () => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
    return String(pkg.version || "2.0.0").trim() || "2.0.0";
  } catch {
    return "2.0.0";
  }
};

export const APP_VERSION = readPackageVersion();
export const DB_SCHEMA_VERSION = 4;

const ADMIN_TAG_RE = /\[(?:仅管理|管理可见)\]\s*/g;
const IS_ADMIN_LINE_RE = /\[(?:仅管理|管理可见)\]/;

/** 移除因角色过滤导致其下已无任何条目残留的空 ### 小节标题 */
const stripEmptySubheadings = (lines) => {
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith("### ")) {
      let hasItem = false;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (lines[j].startsWith("## ") || lines[j].startsWith("### ")) break;
        if (lines[j].startsWith("- ")) { hasItem = true; break; }
      }
      if (!hasItem) continue;
    }
    out.push(lines[i]);
  }
  return out;
};

/** 按角色过滤更新日志：标记为 [仅管理] 的条目及其子项仅对管理员可见，对普通用户和访客彻底隐藏 */
export const filterChangelogForRole = (rawText = "", { isAdmin = false } = {}) => {
  const lines = String(rawText || "").split(/\r?\n/);
  const out = [];
  let skipTopBulletChildren = false;
  let skipSubBulletChildren = false;
  for (const line of lines) {
    if (line.startsWith("## ") || line.startsWith("### ")) {
      skipTopBulletChildren = false;
      skipSubBulletChildren = false;
      out.push(line);
      continue;
    }
    if (line.startsWith("- ")) {
      skipSubBulletChildren = false;
      if (IS_ADMIN_LINE_RE.test(line)) {
        if (!isAdmin) { skipTopBulletChildren = true; continue; }
        skipTopBulletChildren = false;
        out.push(line.replace(ADMIN_TAG_RE, ""));
        continue;
      }
      skipTopBulletChildren = false;
      out.push(line);
      continue;
    }
    if (skipTopBulletChildren) {
      if (line.trim() === "" || /^\s+/.test(line)) continue;
      skipTopBulletChildren = false;
    }
    if (/^ {2}- /.test(line)) {
      if (IS_ADMIN_LINE_RE.test(line)) {
        if (!isAdmin) { skipSubBulletChildren = true; continue; }
        skipSubBulletChildren = false;
        out.push(line.replace(ADMIN_TAG_RE, ""));
        continue;
      }
      skipSubBulletChildren = false;
      out.push(line);
      continue;
    }
    if (skipSubBulletChildren) {
      if (line.trim() === "" || /^ {4,}/.test(line)) continue;
      skipSubBulletChildren = false;
    }
    out.push(line);
  }
  return stripEmptySubheadings(out).join("\n");
};

export const getPublicReleaseNotes = (changelog, version) => {
  const lines = changelog.split(/\r?\n/);
  const heading = `## [${version}]`;
  const start = lines.findIndex((line) => line === heading || line.startsWith(`${heading} `));
  if (start < 0) throw new Error(`CHANGELOG.md 缺少 ${heading} 版本段`);
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  const publicText = filterChangelogForRole(lines.slice(start + 1, end < 0 ? undefined : end).join("\n"));
  return publicText.replace(/\n{3,}/g, "\n\n").trim() || `QuizSprint v${version} release.`;
};

const changelogMemo = new Map(); // file -> { sig, raw, publicPreview, adminPreview, adminMarkers }

const readBoundedChangelog = (file, maxChars = 128000) => {
  const full = fs.readFileSync(file, "utf8");
  if (full.length <= maxChars) return full;
  const cut = full.lastIndexOf("\n", maxChars);
  return cut > 0 ? full.slice(0, cut) : full.slice(0, maxChars);
};

const getChangelogMemo = (repoDir = ROOT_DIR) => {
  const file = path.join(path.resolve(repoDir || ROOT_DIR), "CHANGELOG.md");
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;
  const hit = changelogMemo.get(file);
  if (hit && hit.sig === sig) return hit;
  const raw = readBoundedChangelog(file);
  const next = { sig, raw, publicPreview: null, adminPreview: null, adminMarkers: null };
  if (changelogMemo.size > 16) changelogMemo.delete(changelogMemo.keys().next().value);
  changelogMemo.set(file, next);
  return next;
};

/** 提取所有标注 [仅管理] 的一级更新条目标题列表，仅返回给管理员前端渲染「仅管理」徽标 */
export const readAdminChangelogMarkers = (repoDir = ROOT_DIR) => {
  try {
    const memo = getChangelogMemo(repoDir);
    if (!memo) return [];
    if (memo.adminMarkers) return [...memo.adminMarkers];
    const out = [];
    for (const line of memo.raw.split(/\r?\n/)) {
      if (!line.startsWith("- ") || !IS_ADMIN_LINE_RE.test(line)) continue;
      const body = line.slice(2).replace(ADMIN_TAG_RE, "").trim();
      const noTime = body.replace(/\[\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?\]\s*/g, "").replace(/^\*\*\s+/, "**").trim();
      const bold = noTime.match(/^\*\*([^*]+)\*\*/);
      const title = (bold ? bold[1] : noTime).replace(/`/g, "").trim();
      if (title) out.push(title);
    }
    memo.adminMarkers = [...new Set(out)];
    return [...memo.adminMarkers];
  } catch {
    return [];
  }
};

/** 读取 CHANGELOG.md 摘要供前端版本日志弹窗展示（非管理员自动剔除 [仅管理] 内部安全条目） */
export const readChangelogPreview = (repoDir = ROOT_DIR, { isAdmin = false } = {}) => {
  try {
    const memo = getChangelogMemo(repoDir);
    if (!memo) return "";
    if (isAdmin) {
      if (memo.adminPreview === null) memo.adminPreview = filterChangelogForRole(memo.raw, { isAdmin: true });
      return memo.adminPreview;
    }
    if (memo.publicPreview === null) memo.publicPreview = filterChangelogForRole(memo.raw, { isAdmin: false });
    return memo.publicPreview;
  } catch {
    return "";
  }
};

const todoMemo = new Map(); // file -> { sig, text }

/** 读取仓库根目录 TODO.md 供超管在版本日志弹窗中查看项目待办（按 mtime+size 自动失效缓存） */
export const readTodoPreview = (repoDir = ROOT_DIR) => {
  const file = path.join(path.resolve(repoDir || ROOT_DIR), "TODO.md");
  let st;
  try { st = fs.statSync(file); } catch { return ""; }
  const sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;
  const hit = todoMemo.get(file);
  if (hit && hit.sig === sig) return hit.text;
  try {
    const text = fs.readFileSync(file, "utf8").slice(0, 36000);
    if (todoMemo.size > 16) todoMemo.delete(todoMemo.keys().next().value);
    todoMemo.set(file, { sig, text });
    return text;
  } catch {
    return "";
  }
};
