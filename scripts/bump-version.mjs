/**
 * 一键同步升级全站版本号（支持全 4 阶段：alpha / beta / rc / stable），并在双更新日志顶部生成东八区时间戳新版本段。
 *
 * 用法：
 *   npm run version:bump -- auto [--dry-run]           # 根据最近 Git 提交自动识别递增档位
 *   npm run version:bump -- patch | minor | major       # 语义递增（预发布期自动递增尾部序号 N+1）
 *   npm run version:bump -- promote                     # 阶段晋级：alpha → beta.1 → rc.1 → stable
 *   npm run version:bump -- minor-beta | major-alpha    # 从正式版开启下一小/大版本的内测或公测
 *   npm run version:bump -- 1.0.0-beta.2 | 1.0.0        # 手动指定精确版本号
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatShanghaiDateTime } from "../lib/core/shanghai-time.mjs";
import { parseVersionStage, SEMVER_STAGE_RE } from "../lib/core/version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PARSE_RE = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/;
const PROMOTE_NEXT = { alpha: "beta", beta: "rc", rc: "stable" };

/** 扫描提交标题列表，自动判断破坏性大改 / 新功能 / 修复优化 */
export const detectBumpKindFromCommits = (commits = []) => {
  const lines = (commits || []).map((s) => String(s || "").trim()).filter(Boolean);
  if (!lines.length) return { kind: "patch", reason: "未检测到新提交，默认按修订号递增" };
  if (lines.some((l) => /BREAKING CHANGE|^[a-z]+(\([^)]+\))?!:|不兼容|破坏性变更/i.test(l))) {
    return { kind: "major", reason: `检测到破坏性变更（共分析 ${lines.length} 条提交）` };
  }
  if (lines.some((l) => /^feat(\([^)]+\))?:|新增|上线|重构|升级/i.test(l))) {
    return { kind: "minor", reason: `检测到功能新增或重构（共分析 ${lines.length} 条提交）` };
  }
  return { kind: "patch", reason: `仅包含修复、优化或文档维护（共分析 ${lines.length} 条提交）` };
};

/** 纯函数：基于当前版本与目标指令计算下一版本号 */
export const computeNextVersion = (prevVer, rawSpec, { commits = [] } = {}) => {
  const m = String(prevVer || "").trim().match(PARSE_RE);
  if (!m) throw new Error(`当前版本号格式不受支持：${prevVer}`);
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const stage = m[4] || "stable";
  const preNum = Number(m[5] || 0);
  const spec = String(rawSpec || "").trim().replace(/^v/i, "");

  if (SEMVER_STAGE_RE.test(spec)) return { nextVer: spec, reason: "手动指定精确版本号" };

  if (spec === "promote") {
    const nextStage = PROMOTE_NEXT[stage];
    if (!nextStage) throw new Error(`当前已是正式版 v${prevVer}，无法继续 promote（请使用 patch / minor / major 或 minor-beta / major-alpha）`);
    const nextVer = nextStage === "stable" ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch}-${nextStage}.1`;
    return { nextVer, reason: `阶段晋级：${stage} → ${nextStage}` };
  }

  const preMatch = spec.match(/^(minor|major)-(alpha|beta|rc)$/);
  if (preMatch) {
    const [, level, targetStage] = preMatch;
    const nextVer = level === "major" ? `${major + 1}.0.0-${targetStage}.1` : `${major}.${minor + 1}.0-${targetStage}.1`;
    return { nextVer, reason: `开启下一${level === "major" ? "主" : "次"}版本 ${targetStage} 阶段` };
  }

  let kind = spec;
  let reason = `语义档位：${spec}`;
  if (spec === "auto") {
    const detected = detectBumpKindFromCommits(commits);
    kind = detected.kind;
    reason = detected.reason;
  }
  if (!["patch", "minor", "major"].includes(kind)) {
    throw new Error(`无法识别的版本参数：${rawSpec}`);
  }
  if (stage !== "stable") {
    return {
      nextVer: `${major}.${minor}.${patch}-${stage}.${preNum + 1}`,
      reason: `${reason}（当前处于 ${stage} 预发布期，递增序号避免跳空正式版 ${major}.${minor}.${patch}）`
    };
  }
  if (kind === "major") return { nextVer: `${major + 1}.0.0`, reason };
  if (kind === "minor") return { nextVer: `${major}.${minor + 1}.0`, reason };
  return { nextVer: `${major}.${minor}.${patch + 1}`, reason };
};

const readCommitsSinceLastTag = (rootDir) => {
  try {
    let range = "HEAD~20..HEAD";
    try {
      const lastTag = execFileSync("git", ["describe", "--tags", "--abbrev=0"], { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      if (lastTag) range = `${lastTag}..HEAD`;
    } catch { /* 无历史 tag 时回退最近 20 条 */ }
    const out = execFileSync("git", ["log", range, "--pretty=format:%s"], { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
};

const runCli = () => {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const spec = args.find((a) => !a.startsWith("-")) || "";
  if (!spec) {
    console.error("用法：npm run version:bump -- <auto|patch|minor|major|promote|minor-beta|major-alpha|x.y.z|x.y.z-(alpha|beta|rc).N> [--dry-run]");
    process.exit(1);
  }
  const pkgPath = path.join(ROOT, "package.json");
  const prevVer = String(JSON.parse(fs.readFileSync(pkgPath, "utf8")).version || "").trim();
  const commits = spec === "auto" ? readCommitsSinceLastTag(ROOT) : [];
  let resolved;
  try {
    resolved = computeNextVersion(prevVer, spec, { commits });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const { nextVer, reason } = resolved;
  if (prevVer === nextVer) {
    console.log(`当前版本已是 v${nextVer}，无需变更。`);
    process.exit(0);
  }
  const stageMeta = parseVersionStage(nextVer);
  if (dryRun) {
    console.log(`[DRY-RUN] 预计升级：v${prevVer} -> v${nextVer}（${stageMeta.stageLabel}）`);
    console.log(`[DRY-RUN] 依据：${reason}`);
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
  replaceAllInFile("package-lock.json", (s) => s.replaceAll(`"version": "${prevVer}"`, `"version": "${nextVer}"`), { optional: true });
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

  console.log(`VERSION_BUMPED: v${prevVer} -> v${nextVer}（${stageMeta.stageLabel}｜${reason}）`);
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
