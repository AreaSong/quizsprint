/**
 * 全仓零依赖质量门禁脚本：
 * 1. 递归校验所有 JS/MJS 源码语法（node --check）
 * 2. 递归校验全仓相对 import/export 路径存在性（防断链）
 * 3. 递归强制单源码文件 ≤ 500 行上限（覆盖任意嵌套子目录）
 * 4. 静态拦截原生 alert/confirm/prompt 与绕过 core/storage.js 的存储直调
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
  ...walk(path.join(ROOT, "scripts"), [".mjs"])
].filter((p) => fs.existsSync(p));

const lineLimitTargets = [
  path.join(ROOT, "server.mjs"),
  path.join(ROOT, "public/exam-parse.js"),
  ...walk(path.join(ROOT, "lib"), [".mjs"]),
  ...walk(path.join(ROOT, "public/js"), [".js"]),
  ...walk(path.join(ROOT, "public/css"), [".css"])
].filter((p) => fs.existsSync(p));

const importCheckTargets = [
  ...jsCheckTargets,
  ...walk(path.join(ROOT, "tests"), [".mjs"])
];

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

// 4. 前端红线静态门禁（原生弹窗 + 直调存储）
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
}

if (errors.length) {
  console.error("REPO_CHECK_FAILED:\n" + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}

console.log(`SYNTAX_OK (${jsCheckTargets.length} js/mjs checked, ${lineLimitTargets.length} files <= ${MAX_LINES} lines, 0 broken imports)`);
