/**
 * 一键同步升级全站版本号（含阶段预发布号），并在 CHANGELOG.md 顶部生成东八区时间戳新版本段。
 * 用法：npm run version:bump -- 1.0.0-beta.1 | 1.0.0-rc.1 | 1.0.0
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatShanghaiDateTime } from "../lib/core/shanghai-time.mjs";
import { parseVersionStage, SEMVER_STAGE_RE } from "../lib/core/version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextVer = String(process.argv[2] || "").trim().replace(/^v/i, "");
if (!SEMVER_STAGE_RE.test(nextVer)) {
  console.error("用法：npm run version:bump -- <x.y.z|x.y.z-alpha.N|x.y.z-beta.N|x.y.z-rc.N>（例如 1.0.0-beta.1 或 1.0.0）");
  process.exit(1);
}

const pkgPath = path.join(ROOT, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const prevVer = String(pkg.version || "").trim();
if (prevVer === nextVer) {
  console.log(`当前版本已是 v${nextVer}，无需变更。`);
  process.exit(0);
}

const replaceAllInFile = (rel, replacer, { optional = false } = {}) => {
  const abs = path.join(ROOT, rel);
  if (optional && !fs.existsSync(abs)) return;
  const orig = fs.readFileSync(abs, "utf8");
  const next = replacer(orig);
  if (!optional && next === orig) throw new Error(`未在 ${rel} 中匹配到旧版本号 ${prevVer}`);
  if (next !== orig) fs.writeFileSync(abs, next, "utf8");
};

const escapedPrev = prevVer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const prevVRe = new RegExp(`v${escapedPrev}(?![\\w.-])`, "g");
const prevQuotedRe = new RegExp(`"${escapedPrev}"`, "g");
replaceAllInFile("package.json", (s) => s.replace(`"version": "${prevVer}"`, `"version": "${nextVer}"`));
replaceAllInFile("README.md", (s) => s.replace(prevVRe, `v${nextVer}`));
replaceAllInFile("docs/USER_GUIDE.md", (s) => s.replace(prevVRe, `v${nextVer}`));
replaceAllInFile("lib/core/version.mjs", (s) => s.replace(prevQuotedRe, `"${nextVer}"`));
replaceAllInFile("public/index.html", (s) => s.replace(`>v${prevVer}<`, `>v${nextVer}<`));
replaceAllInFile("public/js/features/shell/site-shell.js", (s) => s.replace(prevQuotedRe, `"${nextVer}"`));
replaceAllInFile("public/js/views/system/system-view.js", (s) => s.replace(prevQuotedRe, `"${nextVer}"`));
replaceAllInFile("public/js/views/account/about-view.js", (s) => s.replace(prevQuotedRe, `"${nextVer}"`));
replaceAllInFile("public/js/features/shell/changelog-render.js", (s) => s.replace(prevQuotedRe, `"${nextVer}"`), { optional: true });
replaceAllInFile("public/js/features/shell/diagnostics.js", (s) => s.replace(`"v${prevVer}"`, `"v${nextVer}"`), { optional: true });
replaceAllInFile("docs/manual/manifest.json", (s) => s.replace(`"version": "${prevVer}"`, `"version": "${nextVer}"`), { optional: true });

const clPath = path.join(ROOT, "CHANGELOG.md");
const clOrig = fs.readFileSync(clPath, "utf8");
const stageMeta = parseVersionStage(nextVer);
if (!clOrig.includes(`## [${nextVer}]`)) {
  const now = formatShanghaiDateTime(new Date());
  const section = `## [${nextVer}] - ${now}\n\n### ${stageMeta.stageLabel}迭代与体验优化\n- **[${now}] 待补充本版本主要更新说明**\n\n`;
  const idx = clOrig.indexOf("## [");
  const clNext = idx >= 0 ? `${clOrig.slice(0, idx)}${section}${clOrig.slice(idx)}` : `${clOrig}\n${section}`;
  fs.writeFileSync(clPath, clNext, "utf8");
}

console.log(`VERSION_BUMPED: v${prevVer} -> v${nextVer}（${stageMeta.stageLabel}，已同步全站版本引用，请补充 CHANGELOG.md 条目后运行 npm run check）`);
