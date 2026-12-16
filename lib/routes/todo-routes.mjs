import fs from "node:fs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { applySecurityHeaders } from "../core/http-guard.mjs";
import { rejectLayeredApiKeyMw, requireCapabilityMw, requireGuestMw, requireLoggedInUser, requireSuperAdminMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import { getUserFromRequest } from "../services/auth.mjs";
import {
  getRemoteTodoConfigPublic,
  pullRemoteTodoToLocal,
  saveRemoteTodoConfig,
  testRemoteTodoConnection
} from "../services/remote-dev-proxy.mjs";
import {
  buildChangelogDraft,
  buildPublicRoadmap,
  buildTodoInsights,
  createTodoFromFeedback,
  getTodoGithubOverview,
  pushTodoToGithubIssue,
  runTodoAiAssist
} from "../services/todo-extras.mjs";
import { resolveTodoAssetFile, saveTodoAssetFromDataUrl } from "../stores/todo-assets.mjs";
import {
  appendTodoEvent,
  clearTodoTrash,
  getTodoPrefs,
  itemKeyOf,
  listTodoTrash,
  readAllTodoActivity,
  readGithubLinks,
  readRoadmapVotesMap,
  saveTodoPrefs,
  toggleRoadmapVote
} from "../stores/todo-meta-store.mjs";
import { flattenDocItems, getProjectTodoState, mutateProjectTodo, parseTodoMarkdown, syncProjectTodoToFile } from "../stores/todo-store.mjs";

const router = createRouter();

const isLocalDevRequest = (req) => {
  if (process.env.NODE_ENV === "test") return true;
  if (process.env.NODE_ENV === "production" || process.env.PUBLIC_DEPLOY === "1") return false;
  if (req?.headers?.["x-forwarded-for"] || req?.headers?.["x-real-ip"] || req?.headers?.["cf-connecting-ip"]) return false;
  const ip = String(req?.socket?.remoteAddress || "");
  if (ip !== "127.0.0.1" && ip !== "::1" && ip !== "::ffff:127.0.0.1") return false;
  const host = String(req?.headers?.host || "").trim().toLowerCase().replace(/:\d+$/, "");
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
};

const buildWorkspacePayload = (dataDir, repoDir, req = null) => {
  const state = getProjectTodoState(dataDir, repoDir);
  const votesMap = readRoadmapVotesMap(dataDir);
  const voteCounts = {};
  for (const [k, arr] of Object.entries(votesMap)) voteCounts[k] = Array.isArray(arr) ? arr.length : 0;
  const localWritable = Boolean(state.meta?.writable) && (!req || isLocalDevRequest(req));
  return {
    code: 200,
    todo: state.markdown,
    todoMeta: { ...state.meta, writable: localWritable },
    activity: readAllTodoActivity(dataDir),
    trash: listTodoTrash(dataDir),
    prefs: getTodoPrefs(dataDir),
    githubLinks: readGithubLinks(dataDir),
    voteCounts,
    insights: buildTodoInsights(dataDir, repoDir)
  };
};

router.get("/api/admin/todo/remote-config", requireSuperAdminMw, rejectLayeredApiKeyMw, (rc) => {
  if (!isLocalDevRequest(rc.req)) return rc.sendJson(rc.res, 403, { code: 403, msg: "仅本地开发态支持远程规划代理配置" });
  rc.sendJson(rc.res, 200, { code: 200, config: getRemoteTodoConfigPublic(rc.dataDir) });
});

router.put("/api/admin/todo/remote-config", requireSuperAdminMw, rejectLayeredApiKeyMw, async (rc) => {
  if (!isLocalDevRequest(rc.req)) return rc.sendJson(rc.res, 403, { code: 403, msg: "公网部署模式已禁用远程规划代理配置" });
  const out = saveRemoteTodoConfig(rc.dataDir, await rc.readBody(rc.req), rc.req);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("todo.remote_config", out.config.mode, out.config.url || "local");
  rc.sendJson(rc.res, 200, { code: 200, config: out.config });
});

router.post("/api/admin/todo/remote-config/test", requireSuperAdminMw, rejectLayeredApiKeyMw, async (rc) => {
  if (!isLocalDevRequest(rc.req)) return rc.sendJson(rc.res, 403, { code: 403, msg: "公网部署模式已禁用远程规划测试" });
  const out = await testRemoteTodoConnection(rc.dataDir, await rc.readBody(rc.req), rc.req);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/todo/remote-config/pull-local", requireSuperAdminMw, rejectLayeredApiKeyMw, async (rc) => {
  if (!isLocalDevRequest(rc.req)) return rc.sendJson(rc.res, 403, { code: 403, msg: "公网部署模式已禁用远程规划同步至本地文件" });
  const out = await pullRemoteTodoToLocal(rc.dataDir, rc.repoDir, await rc.readBody(rc.req), rc.req);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("todo.pull_local", "TODO.md", `同步 ${out.total} 项规划，新下载截图 ${out.downloadedAssets} 张`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/todo/workspace", requireCapabilityMw("todo:read"), (rc) => {
  sendJsonCached(rc.req, rc.res, buildWorkspacePayload(rc.dataDir, rc.repoDir, rc.req), {
    scopeKey: buildAuthEtagScope({ isSuperAdmin: true, apiKeyId: rc.req?._qsApiKey?.id || "", extra: "todo:ws" }),
    fallbackSendJson: rc.sendJson
  });
});

router.put("/api/admin/todo", requireCapabilityMw("todo:write"), async (rc) => {
  const body = await rc.readBody(rc.req);
  const actorUser = getUserFromRequest(rc.req, rc.userStore);
  const actor = actorUser ? (actorUser.nickname || actorUser.username) : (rc.req._qsApiKey ? `Key:${rc.req._qsApiKey.name}` : "超管");
  const out = mutateProjectTodo(rc.dataDir, rc.repoDir, { ...body, actor });
  if (out.error) return rc.sendJson(rc.res, out.statusCode || 400, { code: out.statusCode || 400, ...(out.conflict ? { conflict: true } : {}), msg: out.error });
  rc.audit?.("todo.update", "TODO.md", out.desc || "更新项目待办");
  rc.sendJson(rc.res, 200, {
    ...buildWorkspacePayload(rc.dataDir, rc.repoDir, rc.req),
    ...(out.trashId ? { trashId: out.trashId } : {})
  });
});

router.post("/api/admin/todo/sync-file", requireSuperAdminMw, (rc) => {
  if (!isLocalDevRequest(rc.req)) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "公网部署模式已禁用写回 TODO.md（规划已自动保存在数据库中，避免弄脏仓库锁定在线更新）" });
  }
  const out = syncProjectTodoToFile(rc.dataDir, rc.repoDir);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("todo.sync_file", "TODO.md", "双向同步写回仓库 TODO.md");
  rc.sendJson(rc.res, 200, { syncedToFile: true, ...buildWorkspacePayload(rc.dataDir, rc.repoDir, rc.req) });
});

router.post("/api/admin/todo/assets", requireCapabilityMw("todo:write"), async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = saveTodoAssetFromDataUrl(rc.dataDir, body?.dataUrl);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("todo.asset_upload", out.name, "上传待办规划截图");
  rc.sendJson(rc.res, 200, { code: 200, name: out.name, url: out.url, mdToken: out.mdToken });
});

router.get("/api/admin/todo/assets/:name", requireCapabilityMw("todo:read"), (rc) => {
  const asset = resolveTodoAssetFile(rc.dataDir, rc.params.name);
  if (!asset) return rc.sendJson(rc.res, 404, { code: 404, msg: "截图不存在" });
  rc.res.writeHead(200, applySecurityHeaders({
    "Content-Type": asset.mime,
    "Content-Length": String(asset.size),
    "Cache-Control": "private, no-store",
    "CDN-Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; sandbox"
  }));
  const stream = fs.createReadStream(asset.filePath);
  stream.on("error", () => { if (!rc.res.writableEnded) rc.res.destroy(); });
  stream.pipe(rc.res);
});

router.post("/api/admin/todo/comments", requireCapabilityMw("todo:write"), async (rc) => {
  const body = await rc.readBody(rc.req);
  const key = itemKeyOf(body?.title || body?.itemKey || "");
  const text = String(body?.text || "").trim();
  if (!key || !text) return rc.sendJson(rc.res, 400, { code: 400, msg: "评论内容不能为空" });
  const actorUser = getUserFromRequest(rc.req, rc.userStore);
  const actor = actorUser ? (actorUser.nickname || actorUser.username) : "超管";
  const record = appendTodoEvent(rc.dataDir, key, { type: "comment", text, actor });
  rc.sendJson(rc.res, 200, { code: 200, itemKey: key, record, activity: readAllTodoActivity(rc.dataDir) });
});

router.put("/api/admin/todo/prefs", requireSuperAdminMw, async (rc) => {
  const prefs = saveTodoPrefs(rc.dataDir, await rc.readBody(rc.req));
  rc.audit?.("todo.prefs", "TODO.md", `更新规划偏好（公开路线图：${prefs.publicRoadmapEnabled ? "开" : "关"}）`);
  rc.sendJson(rc.res, 200, { code: 200, prefs });
});

router.delete("/api/admin/todo/trash", requireSuperAdminMw, (rc) => {
  clearTodoTrash(rc.dataDir);
  rc.audit?.("todo.trash_clear", "TODO.md", "清空项目待办回收站");
  rc.sendJson(rc.res, 200, { code: 200, trash: [] });
});

router.post("/api/admin/todo/from-feedback", requireCapabilityMw("todo:write"), async (rc) => {
  if (rc.req._qsApiKey && !rc.req._qsApiKey.scopes?.includes("feedback:read")) {
    return rc.sendJson(rc.res, 403, { code: 403, msg: "当前 API Key 缺少 feedback:read 权限，禁止从用户反馈导入待办" });
  }
  const out = createTodoFromFeedback(rc.dataDir, rc.repoDir, await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("todo.from_feedback", "TODO.md", out.desc || "反馈转待办");
  rc.sendJson(rc.res, 200, buildWorkspacePayload(rc.dataDir, rc.repoDir));
});

router.post("/api/admin/todo/changelog-draft", requireSuperAdminMw, async (rc) => {
  const out = buildChangelogDraft(rc.dataDir, rc.repoDir, await rc.readBody(rc.req));
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/todo/ai-assist", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const { markdown } = getProjectTodoState(rc.dataDir, rc.repoDir);
  const items = flattenDocItems(parseTodoMarkdown(markdown)).map((e) => e.item);
  const rawCfg = body?.aiConfig || {};
  const safeAiCfg = {
    baseUrl: String(rawCfg.baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, ""),
    apiKey: String(rawCfg.apiKey || "").trim(),
    model: String(rawCfg.model || "gpt-4o-mini").trim(),
    allowPrivate: process.env.ALLOW_LOCAL_AI === "1"
  };
  try {
    const out = await runTodoAiAssist(safeAiCfg, {
      mode: body?.mode || "decompose",
      title: body?.title || "",
      details: body?.details || "",
      items
    });
    rc.sendJson(rc.res, 200, { code: 200, ...out });
  } catch (err) {
    rc.sendJson(rc.res, err?.statusCode || 500, { code: err?.statusCode || 500, msg: err?.message || "AI 辅助调用失败" });
  }
});

router.get("/api/admin/todo/github", requireSuperAdminMw, async (rc) => {
  const overview = await getTodoGithubOverview(rc.dataDir, rc.repoDir);
  rc.sendJson(rc.res, 200, { code: 200, ...overview });
});

router.post("/api/admin/todo/github/push", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = await pushTodoToGithubIssue(rc.dataDir, rc.repoDir, body?.id);
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("todo.github_push", out.link?.url || "", "推送待办至 GitHub Issue");
  rc.sendJson(rc.res, 200, { code: 200, link: out.link, githubLinks: readGithubLinks(rc.dataDir) });
});

/* ---------- 公开产品路线图（严格脱敏，仅返回带 [公开] 标记项）与学员投票 ---------- */
router.get("/api/roadmap", requireGuestMw, (rc) => {
  const user = getUserFromRequest(rc.req, rc.userStore);
  sendJsonCached(rc.req, rc.res, { code: 200, ...buildPublicRoadmap(rc.dataDir, rc.repoDir, user?.id || "") }, {
    scopeKey: buildAuthEtagScope({ userId: user?.id || "", role: user?.userRole || "", apiKeyId: rc.req?._qsApiKey?.id || "", extra: "roadmap" }),
    fallbackSendJson: rc.sendJson
  });
});

router.post("/api/roadmap/vote", requireLoggedInUser, async (rc) => {
  const body = await rc.readBody(rc.req);
  const targetKey = itemKeyOf(body?.key || "");
  const pub = buildPublicRoadmap(rc.dataDir, rc.repoDir, rc.user.id);
  if (!pub.enabled) return rc.sendJson(rc.res, 403, { code: 403, msg: "站点暂未开放公开路线图投票" });
  if (!pub.items.some((it) => it.key === targetKey)) {
    return rc.sendJson(rc.res, 404, { code: 404, msg: "仅支持对公开路线图中的规划项投票" });
  }
  const res = toggleRoadmapVote(rc.dataDir, targetKey, rc.user.id);
  if (res.error) return rc.sendJson(rc.res, 400, { code: 400, msg: res.error });
  rc.sendJson(rc.res, 200, { code: 200, ...res, ...buildPublicRoadmap(rc.dataDir, rc.repoDir, rc.user.id) });
});

export const handle = (req, res, url, ctx) => router.handle(req, res, url, ctx);
export const listRoutes = () => router.listRoutes();
