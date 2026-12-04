/**
 * 一键同步升级全站 9 处版本号，并在 CHANGELOG.md 顶部生成东八区时间戳新版本段。
 * 用法：npm run version:bump -- 1.4.1
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatShanghaiDateTime } from "../lib/core/shanghai-time.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextVer = String(process.argv[2] || "").trim().replace(/^v/i, "");
if (!/^\d+\.\d+\.\d+$/.test(nextVer)) {
  console.error("用法：npm run version:bump -- <x.y.z>（例如 1.4.1）");
  process.exit(1);
}

const pkgPath = path.join(ROOT, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const prevVer = String(pkg.version || "").trim();
if (prevVer === nextVer) {
  console.log(`当前版本已是 v${nextVer}，无需变更。`);
  process.exit(0);
}

const replaceAllInFile = (rel, replacer) => {
  const abs = path.join(ROOT, rel);
  const orig = fs.readFileSync(abs, "utf8");
  const next = replacer(orig);
  if (next === orig) throw new Error(`未在 ${rel} 中匹配到旧版本号 ${prevVer}`);
  fs.writeFileSync(abs, next, "utf8");
};

const escapedPrev = prevVer.replaceAll(".", "\\.");
replaceAllInFile("package.json", (s) => s.replace(`"version": "${prevVer}"`, `"version": "${nextVer}"`));
replaceAllInFile("README.md", (s) => s.replace(new RegExp(`v${escapedPrev}\\b`, "g"), `v${nextVer}`));
replaceAllInFile("docs/USER_GUIDE.md", (s) => s.replace(new RegExp(`v${escapedPrev}\\b`, "g"), `v${nextVer}`));
replaceAllInFile("lib/core/version.mjs", (s) => s.replace(new RegExp(`"${escapedPrev}"`, "g"), `"${nextVer}"`));
replaceAllInFile("public/index.html", (s) => s.replace(`>v${prevVer}<`, `>v${nextVer}<`));
replaceAllInFile("public/js/features/shell/site-shell.js", (s) => s.replace(new RegExp(`"${escapedPrev}"`, "g"), `"${nextVer}"`));
replaceAllInFile("public/js/views/system/system-view.js", (s) => s.replace(new RegExp(`"${escapedPrev}"`, "g"), `"${nextVer}"`));
replaceAllInFile("public/js/views/account/about-view.js", (s) => s.replace(new RegExp(`"${escapedPrev}"`, "g"), `"${nextVer}"`));

const clPath = path.join(ROOT, "CHANGELOG.md");
const clOrig = fs.readFileSync(clPath, "utf8");
if (!clOrig.includes(`## [${nextVer}]`)) {
  const now = formatShanghaiDateTime(new Date());
  const section = `## [${nextVer}] - ${now}\n\n### 体验优化与功能演进\n- **[${now}] 待补充本版本主要更新说明**\n\n`;
  const idx = clOrig.indexOf("## [");
  const clNext = idx >= 0 ? `${clOrig.slice(0, idx)}${section}${clOrig.slice(idx)}` : `${clOrig}\n${section}`;
  fs.writeFileSync(clPath, clNext, "utf8");
}

console.log(`VERSION_BUMPED: v${prevVer} -> v${nextVer}（已同步 9 处文件，请补充 CHANGELOG.md 条目后运行 npm run check）`);
