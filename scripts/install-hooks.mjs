/**
 * 启用仓库受控的 .githooks（在每次 git commit 前自动执行 npm run check 拦截红线）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hookFile = path.join(ROOT, ".githooks", "pre-commit");
if (fs.existsSync(hookFile)) fs.chmodSync(hookFile, 0o755);
execFileSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: ROOT, stdio: "inherit" });
console.log("GIT_HOOKS_INSTALLED (.githooks/pre-commit active)");
