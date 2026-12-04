import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const envPath = path.join(rootDir, ".env");

/** 在其他模块读取 process.env 前自动加载项目根目录 .env（不覆盖已有系统环境变量） */
if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(envPath);
  } catch (err) {
    if (err?.code !== "ENOENT") {
      console.warn("[env] 加载 .env 失败:", err.message);
    }
  }
}
