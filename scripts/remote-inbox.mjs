import "../lib/core/load-env.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CACHE_DIR = path.join(ROOT, "data", "remote-cache");
const ASSETS_DIR = path.join(CACHE_DIR, "todo-assets");

const baseUrl = String(process.env.REMOTE_URL || "").trim().replace(/\/+$/, "");
const apiKey = String(process.env.REMOTE_API_KEY || "").trim();

if (!baseUrl || !apiKey) {
  console.error("请先在本地 .env 配置 REMOTE_URL 与 REMOTE_API_KEY（推荐使用 L1 ak_dev_ 专用密钥）");
  process.exit(1);
}

const fetchRemote = async (endpoint) => {
  const res = await fetch(`${baseUrl}${endpoint}`, {
    headers: { "X-API-Key": apiKey },
    redirect: "error",
    signal: AbortSignal.timeout(15_000)
  });
  return res;
};

const main = async () => {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const wsRes = await fetchRemote("/api/admin/todo/workspace");
  if (!wsRes.ok) {
    const errText = await wsRes.text().catch(() => "");
    console.error(`拉取公网规划失败 (${wsRes.status})：${errText}`);
    process.exit(1);
  }
  const ws = await wsRes.json();
  const todoMd = String(ws.todo || "");

  // 自动拉取规划中引用的 todo-asset 截图到本地缓存目录，便于本地与 AI 直接看图定位问题
  const assetNames = [...new Set([...todoMd.matchAll(/todo-asset:(todo_[a-f0-9]{16,32}\.(?:png|jpg|jpeg|webp|gif))/gi)].map((m) => m[1]))];
  let downloaded = 0;
  for (const name of assetNames) {
    const target = path.join(ASSETS_DIR, name);
    if (fs.existsSync(target)) continue;
    const imgRes = await fetchRemote(`/api/admin/todo/assets/${encodeURIComponent(name)}`);
    if (imgRes.ok) {
      fs.writeFileSync(target, Buffer.from(await imgRes.arrayBuffer()));
      downloaded += 1;
    }
  }

  let fbSummary = "";
  const fbRes = await fetchRemote("/api/admin/feedback?status=open").catch(() => null);
  if (fbRes?.ok) {
    const fb = await fbRes.json();
    const list = Array.isArray(fb.items) ? fb.items : [];
    if (list.length) {
      fbSummary = [
        "\n\n---\n\n## 线上未处理学员反馈",
        ...list.slice(0, 20).map((it) => `- [${it.kind || "feedback"}] ${it.title || it.content?.slice(0, 50) || "无标题"}（${it.createdAt || ""}）`)
      ].join("\n");
    }
  }

  const inboxPath = path.join(CACHE_DIR, "inbox.md");
  fs.writeFileSync(inboxPath, `${todoMd}${fbSummary}\n`, "utf8");
  console.log(`已从 ${baseUrl} 同步远程规划至 ${path.relative(ROOT, inboxPath)}`);
  console.log(`截图引用：共 ${assetNames.length} 张，本次新下载 ${downloaded} 张 -> ${path.relative(ROOT, ASSETS_DIR)}`);
};

main().catch((err) => {
  console.error("同步异常：", err?.message || err);
  process.exit(1);
});
