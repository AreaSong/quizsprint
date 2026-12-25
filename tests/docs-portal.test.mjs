import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs } from "../lib/core/db.mjs";
import { handle as handleDocsRoutes } from "../lib/routes/docs-routes.mjs";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { batchImportOrgPaths, setOrgManagers } from "../lib/stores/org-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const callDocs = async (urlPath, { userStore, dataDir, cookie = "", apiKey = "", method = "GET", body = null }) => {
  const url = new URL(`http://127.0.0.1:8787${urlPath}`);
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (apiKey) headers["x-api-key"] = apiKey;
  let status = 0;
  let payload = null;
  let rawHeaders = {};
  let rawBody = null;
  const mockRes = {
    writeHead: (code, hdrs) => { status = code; rawHeaders = hdrs || {}; },
    end: (buf) => { rawBody = buf; }
  };
  const handled = await handleDocsRoutes(
    { method, url: urlPath, headers, socket: { remoteAddress: "127.0.0.1" } },
    mockRes,
    url,
    {
      userStore,
      dataDir,
      readBody: async () => body,
      requireAdmin: (req, res) => {
        if (req.headers["x-api-key"] === userStore.getApiKey()) return true;
        status = 401;
        payload = { code: 401, msg: "仅限管理员" };
        return false;
      },
      sendJson: (_res, code, resBody) => { status = code; payload = resBody; }
    }
  );
  assert.equal(handled, true);
  return { status, payload, rawHeaders, rawBody };
};

test("内置文档中心：三级最小权限隔离（public / scoped_admin / super_admin）、防路径穿越与全量清单可读", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-docs-test-"));
  try {
    const userStore = createUserStore(tmpDir);
    const orgRes = batchImportOrgPaths(tmpDir, ["计算机学院/软件工程/2024级/1班"]);
    const classUnit = orgRes.units.find((u) => u.name === "1班");
    const student = userStore.register({ username: "doc_stu", password: "pass1234", orgId: classUnit.id }).user;
    const manager = userStore.register({ username: "doc_mgr", password: "pass1234", orgId: classUnit.id }).user;
    setOrgManagers(tmpDir, classUnit.id, [manager.id]);

    const stuCookie = buildUserCookie(createUserToken(student), false).split(";")[0];
    const mgrCookie = buildUserCookie(createUserToken(manager), false).split(";")[0];
    const superKey = userStore.getApiKey();

    // 1. 访客 / 普通学员仅见公开目录与索引，绝不泄露任何管理/架构文档
    for (const cookie of ["", stuCookie]) {
      const treeRes = await callDocs("/api/docs/tree", { userStore, dataDir: tmpDir, cookie });
      assert.equal(treeRes.status, 200);
      assert.equal(treeRes.payload.roleTier, "public");
      const secIds = treeRes.payload.sections.map((s) => s.id);
      assert.deepEqual(secIds, ["getting-started", "user"]);
      assert.equal(treeRes.payload.searchIndex.some((x) => x.role !== "public"), false);

      const pubLast = treeRes.payload.sections.at(-1).pages.at(-1);
      const lastPage = await callDocs(`/api/docs/page?slug=${encodeURIComponent(pubLast.slug)}`, { userStore, dataDir: tmpDir, cookie });
      assert.equal(lastPage.status, 200);
      assert.equal(lastPage.payload.page.next, null);

      for (const blockedSlug of ["admin/org-and-users", "admin/banks-and-import", "architecture/system-overview"]) {
        const denied = await callDocs(`/api/docs/page?slug=${encodeURIComponent(blockedSlug)}`, { userStore, dataDir: tmpDir, cookie });
        assert.equal(denied.status, 403);
      }
    }

    // 2. 分级组织管理员解锁组织与考务 2 篇管理文档，但严禁访问超管专属文档与架构原理
    const mgrTree = await callDocs("/api/docs/tree", { userStore, dataDir: tmpDir, cookie: mgrCookie });
    assert.equal(mgrTree.status, 200);
    assert.equal(mgrTree.payload.roleTier, "scoped_admin");
    assert.deepEqual(mgrTree.payload.sections.map((s) => s.id), ["getting-started", "user", "admin"]);
    const mgrAdminSlugs = mgrTree.payload.sections.find((s) => s.id === "admin").pages.map((p) => p.slug);
    assert.deepEqual(mgrAdminSlugs, ["admin/org-and-users", "admin/exam-governance"]);

    const okScoped = await callDocs("/api/docs/page?slug=admin/org-and-users", { userStore, dataDir: tmpDir, cookie: mgrCookie });
    assert.equal(okScoped.status, 200);
    assert.ok(okScoped.payload.page.content.includes("组织架构"));

    for (const superOnly of ["admin/banks-and-import", "admin/security-center", "admin/system-and-ops", "architecture/api-and-security"]) {
      const denied = await callDocs(`/api/docs/page?slug=${encodeURIComponent(superOnly)}`, { userStore, dataDir: tmpDir, cookie: mgrCookie });
      assert.equal(denied.status, 403);
    }

    // 3. 超级管理员可见全部 4 个分组，且清单中全部 18 篇文档均真实存在并可正常读取
    const superTree = await callDocs("/api/docs/tree", { userStore, dataDir: tmpDir, apiKey: superKey });
    assert.equal(superTree.status, 200);
    assert.equal(superTree.payload.roleTier, "super_admin");
    assert.deepEqual(superTree.payload.sections.map((s) => s.id), ["getting-started", "user", "admin", "architecture"]);
    const allPages = superTree.payload.sections.flatMap((s) => s.pages);
    assert.equal(allPages.length, 18);
    for (const p of allPages) {
      const pageRes = await callDocs(`/api/docs/page?slug=${encodeURIComponent(p.slug)}`, { userStore, dataDir: tmpDir, apiKey: superKey });
      assert.equal(pageRes.status, 200, `文档 ${p.slug} 应可正常读取`);
      assert.ok(pageRes.payload.page.content.length > 80);
    }

    // 4. 路径穿越与非法路径参数拦截
    for (const badSlug of ["../package.json", "../../server.mjs", "/etc/passwd", "getting-started/../admin/system-and-ops"]) {
      const badRes = await callDocs(`/api/docs/page?slug=${encodeURIComponent(badSlug)}`, { userStore, dataDir: tmpDir, apiKey: superKey });
      assert.equal(badRes.status, 400);
    }
    const missingRes = await callDocs("/api/docs/page?slug=getting-started/not-exists", { userStore, dataDir: tmpDir, apiKey: superKey });
    assert.equal(missingRes.status, 404);

    // 5. 深浅双主题实拍截图：三级权限强隔离 + 全部 34 组（68 张）浅/深文件真实存在且非空 + 18 篇章 100% 全有图
    const manifest = JSON.parse(fs.readFileSync(new URL("../docs/manual/manifest.json", import.meta.url), "utf8"));
    const assetEntries = Object.entries(manifest.assets || {});
    assert.equal(assetEntries.length, 34);
    for (const p of allPages) {
      const md = fs.readFileSync(new URL(`../docs/manual/${p.slug}.md`, import.meta.url), "utf8");
      const shots = [...md.matchAll(/^::shot\[([a-z0-9_-]+)/gm)].map((m) => m[1]);
      assert.ok(shots.length >= 1, `文档 ${p.slug} 必须包含至少 1 张双主题实拍截图`);
      for (const s of shots) assert.ok(manifest.assets[s], `截图 ${s} 必须在 manifest.assets 中登记权限`);
    }

    // 公开图：访客与学员可读（light + dark）
    for (const theme of ["light", "dark"]) {
      const pubImg = await callDocs(`/api/docs/asset/${theme}/banks-center.webp`, { userStore, dataDir: tmpDir });
      assert.equal(pubImg.status, 200);
      assert.equal(pubImg.rawHeaders["Content-Type"], "image/webp");
      assert.ok(Buffer.isBuffer(pubImg.rawBody) && pubImg.rawBody.length > 5000);
    }
    // 分级管理图：访客/学员 403，分级管理员 200
    assert.equal((await callDocs("/api/docs/asset/light/org-graph-canvas.webp", { userStore, dataDir: tmpDir, cookie: stuCookie })).status, 403);
    assert.equal((await callDocs("/api/docs/asset/dark/users-invites.webp", { userStore, dataDir: tmpDir, cookie: mgrCookie })).status, 200);
    // 超管图：访客/学员与分级管理员均 403，仅超管 200
    assert.equal((await callDocs("/api/docs/asset/light/system-feedback.webp", { userStore, dataDir: tmpDir, cookie: stuCookie })).status, 403);
    assert.equal((await callDocs("/api/docs/asset/dark/security-audit.webp", { userStore, dataDir: tmpDir, cookie: mgrCookie })).status, 403);
    assert.equal((await callDocs("/api/docs/asset/dark/security-audit.webp", { userStore, dataDir: tmpDir, apiKey: superKey })).status, 200);
    // 非法主题与穿越拦截
    assert.equal((await callDocs("/api/docs/asset/sepia/banks-center.webp", { userStore, dataDir: tmpDir, apiKey: superKey })).status, 400);
    assert.equal((await callDocs("/api/docs/asset/light/..%2Fmanifest.json", { userStore, dataDir: tmpDir, apiKey: superKey })).status, 400);

    // 全量 34 组 × 浅/深 68 张图全部可读
    for (const [assetId] of assetEntries) {
      for (const theme of ["light", "dark"]) {
        const imgRes = await callDocs(`/api/docs/asset/${theme}/${assetId}.webp`, { userStore, dataDir: tmpDir, apiKey: superKey });
        assert.equal(imgRes.status, 200, `${theme}/${assetId}.webp 应可读`);
        assert.ok(Buffer.isBuffer(imgRes.rawBody) && imgRes.rawBody.length > 5000);
      }
    }

    // 6. 文档满意度投票、管理端总览统计与重置全链路
    const v1 = await callDocs("/api/docs/vote", { userStore, dataDir: tmpDir, cookie: stuCookie, method: "POST", body: { slug: "getting-started/intro", vote: "up" } });
    assert.equal(v1.status, 200);
    assert.equal(v1.payload.ok, true);
    assert.equal(v1.payload.stats, undefined);
    const v2 = await callDocs("/api/docs/vote", { userStore, dataDir: tmpDir, apiKey: superKey, method: "POST", body: { slug: "getting-started/intro", vote: "down" } });
    assert.equal(v2.status, 200);
    assert.deepEqual(v2.payload.stats, { up: 1, down: 1 });
    assert.equal((await callDocs("/api/admin/docs/stats", { userStore, dataDir: tmpDir, cookie: stuCookie })).status, 401);
    const statsRes = await callDocs("/api/admin/docs/stats", { userStore, dataDir: tmpDir, apiKey: superKey });
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.payload.summary.totalUp, 1);
    assert.equal(statsRes.payload.summary.totalDown, 1);
    assert.equal(statsRes.payload.summary.avgRate, 50);
    const rstRes = await callDocs("/api/admin/docs/votes/reset", { userStore, dataDir: tmpDir, apiKey: superKey, method: "POST", body: { slug: "getting-started/intro" } });
    assert.equal(rstRes.status, 200);
    const afterRst = await callDocs("/api/admin/docs/stats", { userStore, dataDir: tmpDir, apiKey: superKey });
    assert.equal(afterRst.payload.summary.totalUp, 0);
    assert.equal(afterRst.payload.summary.totalDown, 0);
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
