import { createRouter } from "../core/router.mjs";
import { requireGuestMw, requireSuperAdminMw } from "../core/route-guards.mjs";
import {
  createCatalogNode,
  deleteCatalogNode,
  listCatalogNodes,
  updateCatalogNode
} from "../stores/catalog-store.mjs";

const router = createRouter();

router.get("/api/catalog", requireGuestMw, (rc) => {
  rc.sendJson(rc.res, 200, { code: 200, nodes: listCatalogNodes(rc.dataDir) });
});

router.post("/api/admin/catalog", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = createCatalogNode(rc.dataDir, body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit("catalog.create", out.node?.name ? `${out.node.name} (${out.node.id})` : (out.node?.id || ""), `新建分类节点 · 编码：${out.node?.code || "-"}`);
  rc.sendJson(rc.res, 201, { code: 201, ...out });
});

router.put("/api/admin/catalog/:id", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = updateCatalogNode(rc.dataDir, rc.params.id, body);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit("catalog.update", out.node?.name ? `${out.node.name} (${out.node.id})` : (out.node?.id || ""), `更新分类节点 · 编码：${out.node?.code || "-"}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.delete("/api/admin/catalog/:id", requireSuperAdminMw, (rc) => {
  const out = deleteCatalogNode(rc.dataDir, rc.params.id);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit("catalog.delete", out.name ? `${out.name} (${rc.params.id})` : rc.params.id, `删除分类节点（含子项共 ${out.deletedIds?.length || 1} 项）`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

export const handle = (req, res, url, ctx) => router.handle(req, res, url, ctx);
export const listRoutes = () => router.listRoutes();
