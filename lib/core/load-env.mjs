import fs from "node:fs";
import os from "node:os";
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

// 放宽 libuv 原生线程池大小，让异步 crypto.scrypt 与文件 I/O 充分吃满多核算力
if (!process.env.UV_THREADPOOL_SIZE) {
  process.env.UV_THREADPOOL_SIZE = String(Math.min(16, Math.max(4, os.cpus()?.length || 4)));
}
