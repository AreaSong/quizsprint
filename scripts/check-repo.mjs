/**
 * 全仓零依赖质量门禁脚本：
 * 1. 递归校验所有 JS/MJS 源码语法（node --check）
 * 2. 递归强制单源码/CSS 文件 ≤ 500 行上限（覆盖任意嵌套子目录）
 * 3. 递归校验全仓相对 import/export 路径存在性（防断链）
 * 4. 前后端架构红线拦截（原生弹窗、直调存储、视图 ViewHost、路由 createRouter）
 * 5. 版本号全站 8 处一致性与 CHANGELOG 公网脱敏校验
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_LINES = 500;

const walk = (dir, exts, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === "data" || e.name === "demo_work") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, exts, out);
    else if (exts.some((ext) => e.name.endsWith(ext))) out.push(p);
  }
  return out;
};

const jsCheckTargets = [
  path.join(ROOT, "server.mjs"),
  path.join(ROOT, "public/exam-parse.js"),
  ...walk(path.join(ROOT, "lib"), [".mjs"]),
  ...walk(path.join(ROOT, "public/js"), [".js"]),
  ...walk(path.join(ROOT, "scripts"), [".mjs"]),
  ...walk(path.join(ROOT, "tests"), [".mjs"])
].filter((p) => fs.existsSync(p));

const lineLimitTargets = [
  path.join(ROOT, "server.mjs"),
  path.join(ROOT, "public/exam-parse.js"),
  ...walk(path.join(ROOT, "lib"), [".mjs"]),
  ...walk(path.join(ROOT, "public/js"), [".js"]),
  ...walk(path.join(ROOT, "public/css"), [".css"])
].filter((p) => fs.existsSync(p));

const importCheckTargets = jsCheckTargets;

const errors = [];

// 1. 语法检查
for (const file of jsCheckTargets) {
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  } catch (err) {
    errors.push(`[SYNTAX] ${path.relative(ROOT, file)}: ${err.stderr?.toString() || err.message}`);
  }
}

// 2. 500 行硬上限检查
for (const file of lineLimitTargets) {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).length - 1;
  if (lines > MAX_LINES) {
    errors.push(`[LINE_LIMIT] ${path.relative(ROOT, file)} has ${lines} lines (> ${MAX_LINES})`);
  }
}

// 3. 相对路径导入断链检查
const SPEC_RE = /\b(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+)["']/g;
const SIDE_EFFECT_RE = /^\s*import\s+["'](\.\.?\/[^"']+)["']/gm;
for (const file of importCheckTargets) {
  const txt = fs.readFileSync(file, "utf8");
  const dir = path.dirname(file);
  for (const re of [SPEC_RE, SIDE_EFFECT_RE]) {
    re.lastIndex = 0;
    for (const m of txt.matchAll(re)) {
      const target = path.resolve(dir, m[1]);
      if (!fs.existsSync(target)) {
        errors.push(`[BROKEN_IMPORT] ${path.relative(ROOT, file)} -> ${m[1]}`);
      }
    }
  }
}

// 4. 前后端架构红线静态门禁
const frontendFiles = walk(path.join(ROOT, "public/js"), [".js"]);
const NATIVE_DIALOG_RE = /\b(?:alert|confirm|prompt)\s*\(/;
const DIRECT_STORAGE_RE = /\b(?:localStorage|sessionStorage)\.(?:getItem|setItem|removeItem|clear)\s*\(/;
for (const file of frontendFiles) {
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  const txt = fs.readFileSync(file, "utf8");
  if (NATIVE_DIALOG_RE.test(txt)) {
    errors.push(`[NATIVE_DIALOG] ${rel} uses native alert/confirm/prompt; use ui/dialog.js`);
  }
  if (rel !== "public/js/core/storage.js" && DIRECT_STORAGE_RE.test(txt)) {
    errors.push(`[DIRECT_STORAGE] ${rel} calls localStorage/sessionStorage directly; use core/storage.js`);
  }
  if (/^public\/js\/views\/.*-view\.js$/.test(rel) && !/(?:const|let)\s+[^=]+=\s*mountViewScope\(/.test(txt)) {
    errors.push(`[VIEW_SCOPE] ${rel} must capture { signal } from mountViewScope(...)`);
  }
}

for (const file of walk(path.join(ROOT, "lib/routes"), [".mjs"])) {
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  if (rel === "lib/routes/index.mjs") continue;
  const txt = fs.readFileSync(file, "utf8");
  if (!txt.includes("createRouter(")) {
    errors.push(`[ROUTE_STYLE] ${rel} must use createRouter() from lib/core/router.mjs`);
  }
}

// 5. 版本号全站一致性与 CHANGELOG 合规校验
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const ver = String(pkg.version || "").trim();
if (!/^\d+\.\d+\.\d+$/.test(ver)) {
  errors.push(`[VERSION] package.json version "${ver}" is not valid SemVer x.y.z`);
} else {
  const versionFiles = [
    ["README.md", `v${ver}`],
    ["docs/USER_GUIDE.md", `v${ver}`],
    ["CHANGELOG.md", `## [${ver}]`],
    ["lib/core/version.mjs", `"${ver}"`],
    ["public/index.html", `>v${ver}<`],
    ["public/js/features/shell/site-shell.js", `"${ver}"`],
    ["public/js/views/system/system-view.js", `"${ver}"`],
    ["public/js/views/account/about-view.js", `"${ver}"`]
  ];
  for (const [rel, needle] of versionFiles) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs) || !fs.readFileSync(abs, "utf8").includes(needle)) {
      errors.push(`[VERSION_SYNC] ${rel} missing expected version marker "${needle}"`);
    }
  }
}
const changelogText = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
if (/sqlite/i.test(changelogText)) {
  errors.push("[CHANGELOG_PRIVACY] CHANGELOG.md must not contain internal database engine names (SQLite)");
}

if (errors.length) {
  console.error("REPO_CHECK_FAILED:\n" + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}

console.log(`SYNTAX_OK (${jsCheckTargets.length} js/mjs checked, ${lineLimitTargets.length} files <= ${MAX_LINES} lines, 0 broken imports, v${ver} synced)`);
