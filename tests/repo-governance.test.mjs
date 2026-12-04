import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRouter } from "../lib/core/router.mjs";
import { getPublicReleaseNotes } from "../lib/core/version.mjs";
import { checkMarkdownLinks } from "../scripts/repo-doc-links.mjs";
import { checkRouteOrder } from "../scripts/repo-route-checks.mjs";

test("路由门禁识别跨模块的静态路径遮蔽并允许先注册静态路径", () => {
  const first = createRouter();
  const second = createRouter();
  const handler = () => {};
  first.get("/items/:id", handler);
  second.post("/items/batch", handler).get("/items/batch", handler);
  const describe = (router, moduleName) => router.listRoutes().map((route) => ({ ...route, moduleName }));
  const dynamic = describe(first, "first");
  const fixed = describe(second, "second");
  assert.deepEqual(checkRouteOrder([...dynamic, ...fixed]), [
    "[ROUTE_ORDER] second: GET /items/batch is shadowed by GET /items/:id"
  ]);
  assert.deepEqual(checkRouteOrder([...fixed, ...dynamic]), []);
});

test("文档门禁发现缺失片段并支持中文标题、重复标题和显式锚点", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-doc-links-"));
  const readme = path.join(dir, "README.md");
  const guide = path.join(dir, "guide.md");
  try {
    fs.writeFileSync(readme, [
      "[标题](guide.md#题型09)",
      "[第二处标题](/guide.md#题型09-1)",
      "[显式锚点](./guide.md#custom)",
      "[失配](./guide.md#旧章节)",
      "```markdown", "[示例](./absent.md)", "```"
    ].join("\n"));
    fs.writeFileSync(guide, "## 题型（0–9）\n\n## 题型（0–9）\n\n<a id=\"custom\"></a>\n");
    assert.deepEqual(checkMarkdownLinks(dir, [readme, guide]), ["[BROKEN_DOC_LINK] README.md:4 -> ./guide.md#旧章节"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("发版说明精确选择当前版本并从公开结果剔除管理内容", () => {
  const log = [
    "## [1x4x0]", "- 其他段落", "## [1.4.0] - 2026-12-05", "- 体验修复",
    "  - [仅管理] 后台任务", "- [仅管理] 运维变更", "  - 附加信息",
    "## [1.3.0]", "- 历史内容"
  ].join("\n");
  assert.equal(getPublicReleaseNotes(log, "1.4.0"), "- 体验修复");
  assert.throws(() => getPublicReleaseNotes(log, "1.4.1"), /缺少/);
});
