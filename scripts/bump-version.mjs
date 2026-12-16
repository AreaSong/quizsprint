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

const stageMeta = parseVersionStage(nextVer);
const now = formatShanghaiDateTime(new Date());
const prependChangelogSection = (rel, heading, placeholder) => {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return;
  const orig = fs.readFileSync(abs, "utf8");
  if (orig.includes(`## [${nextVer}]`)) return;
  const section = `## [${nextVer}] - ${now}\n\n### ${heading}\n- **[${now}] ${placeholder}**\n\n`;
  const idx = orig.indexOf("## [");
  const next = idx >= 0 ? `${orig.slice(0, idx)}${section}${orig.slice(idx)}` : `${orig}\n${section}`;
  fs.writeFileSync(abs, next, "utf8");
};
prependChangelogSection("CHANGELOG.md", `${stageMeta.stageLabel}功能与体验更新`, "待补充面向用户的功能与体验更新说明（简洁人话，不写代码细节）");
prependChangelogSection("docs/CHANGELOG_ADMIN.md", `${stageMeta.stageLabel}管理、运维与架构变更`, "[仅管理] 待补充管理后台、运维与技术架构更新说明");

console.log(`VERSION_BUMPED: v${prevVer} -> v${nextVer}（${stageMeta.stageLabel}，已同步全站版本引用与双更新日志，请补充条目后运行 npm run check）`);
