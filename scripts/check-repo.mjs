/**
 * 全仓零依赖质量门禁脚本：
 * 1. 递归校验所有 JS/MJS 源码语法（node --check）
 * 2. 递归强制单源码/CSS 文件 ≤ 500 行上限（覆盖任意嵌套子目录）
 * 3. 递归校验全仓相对 import/export 路径与 Markdown 内链存在性（防断链）
 * 4. 前后端架构红线拦截（原生弹窗、直调存储、视图 ViewHost/signal、东八区时间、CSS 令牌/深色规范、路由 createRouter）
 * 5. 版本号全站 9 处一致性与 CHANGELOG 公网脱敏校验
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

const cssFiles = walk(path.join(ROOT, "public/css"), [".css"]);

const lineLimitTargets = [
  path.join(ROOT, "server.mjs"),
  path.join(ROOT, "public/exam-parse.js"),
  ...walk(path.join(ROOT, "lib"), [".mjs"]),
  ...walk(path.join(ROOT, "public/js"), [".js"]),
  ...cssFiles
].filter((p) => fs.existsSync(p));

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
for (const file of jsCheckTargets) {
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
const backendRuntimeFiles = [path.join(ROOT, "server.mjs"), ...walk(path.join(ROOT, "lib"), [".mjs"])].filter((p) => fs.existsSync(p));
const NATIVE_DIALOG_RE = /\b(?:alert|confirm|prompt)\s*\(/;
const DIRECT_STORAGE_RE = /\b(?:localStorage|sessionStorage)\.(?:getItem|setItem|removeItem|clear)\s*\(/;
const RAW_LOCAL_TIME_RE = /\.(?:toISOString|toLocaleDateString|toLocaleString|getHours|getDay)\s*\(/;

for (const file of frontendFiles) {
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  const txt = fs.readFileSync(file, "utf8");
  if (NATIVE_DIALOG_RE.test(txt)) {
    errors.push(`[NATIVE_DIALOG] ${rel} uses native alert/confirm/prompt; use ui/dialog.js`);
  }
  if (rel !== "public/js/core/storage.js" && DIRECT_STORAGE_RE.test(txt)) {
    errors.push(`[DIRECT_STORAGE] ${rel} calls localStorage/sessionStorage directly; use core/storage.js`);
  }
  if (/^public\/js\/views\/.*-view\.js$/.test(rel)) {
    if (!/(?:const|let)\s+[^=]+=\s*mountViewScope\(/.test(txt)) {
      errors.push(`[VIEW_SCOPE] ${rel} must capture { signal } from mountViewScope(...)`);
    } else if (/\bsignal\b/.test(txt) && (txt.match(/\bsignal\b/g) || []).length < 2) {
      errors.push(`[VIEW_SIGNAL_UNUSED] ${rel} captures signal from mountViewScope(...) without consuming it`);
    }
  }
  if (rel !== "public/js/core/shanghai-time.js" && RAW_LOCAL_TIME_RE.test(txt)) {
    errors.push(`[TIMEZONE] ${rel} uses raw local-timezone Date method; use core/shanghai-time.js`);
  }
}

for (const file of backendRuntimeFiles) {
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  if (rel === "lib/core/shanghai-time.mjs") continue;
  const txt = fs.readFileSync(file, "utf8");
  if (RAW_LOCAL_TIME_RE.test(txt)) {
    errors.push(`[TIMEZONE] ${rel} uses raw local-timezone Date method; use lib/core/shanghai-time.mjs`);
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

// 4b. CSS 令牌完整性与深色模式选择器门禁
const definedCssVars = new Set();
for (const file of cssFiles) {
  for (const m of fs.readFileSync(file, "utf8").matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) definedCssVars.add(m[1]);
}
for (const file of [path.join(ROOT, "public/index.html"), ...frontendFiles]) {
  for (const m of fs.readFileSync(file, "utf8").matchAll(/["'](--[a-zA-Z0-9_-]+)["']/g)) definedCssVars.add(m[1]);
}
for (const file of cssFiles) {
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  const txt = fs.readFileSync(file, "utf8");
  for (const m of txt.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
    if (!definedCssVars.has(m[1])) {
      errors.push(`[CSS_TOKEN] ${rel} references undefined CSS variable without fallback: ${m[1]}`);
    }
  }
  if (rel !== "public/css/main.css" && /\[data-theme=["']dark["']\]/.test(txt)) {
    errors.push(`[CSS_DARK_SELECTOR] ${rel} uses deprecated [data-theme="dark"]; use :root[data-color-scheme="dark"]`);
  }
}

// 5. 版本号全站 9 处一致性、CHANGELOG 公网脱敏与文档内链校验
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
for (const banned of ["must_change_password", "audit_logs", "token_version", "PRAGMA user_version"]) {
  if (changelogText.includes(banned)) {
    errors.push(`[CHANGELOG_PRIVACY] CHANGELOG.md must not expose internal schema detail: ${banned}`);
  }
}
if (/sqlite/i.test(changelogText)) {
  errors.push("[CHANGELOG_PRIVACY] CHANGELOG.md must not contain internal database engine names (SQLite)");
}

// 5b. 文档与 Skill 相对内链断链检查
const mdTargets = [
  ...["AGENTS.md", "CLAUDE.md", "README.md", "CONTRIBUTING.md", "SECURITY.md"].map((f) => path.join(ROOT, f)),
  ...walk(path.join(ROOT, "docs"), [".md"]),
  ...walk(path.join(ROOT, ".agents/skills"), [".md"])
].filter((p) => fs.existsSync(p));
const MD_LINK_RE = /\[[^\]]+\]\((\.\.?\/[^)#\s]+)(?:#[^)]*)?\)/g;
for (const file of mdTargets) {
  const txt = fs.readFileSync(file, "utf8");
  const dir = path.dirname(file);
  for (const m of txt.matchAll(MD_LINK_RE)) {
    const target = path.resolve(dir, decodeURIComponent(m[1]));
    if (!fs.existsSync(target)) {
      errors.push(`[BROKEN_DOC_LINK] ${path.relative(ROOT, file)} -> ${m[1]}`);
    }
  }
}

if (errors.length) {
  console.error("REPO_CHECK_FAILED:\n" + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}

console.log(`SYNTAX_OK (${jsCheckTargets.length} js/mjs checked, ${lineLimitTargets.length} files <= ${MAX_LINES} lines, 0 broken imports/docs/tokens, v${ver} synced)`);
