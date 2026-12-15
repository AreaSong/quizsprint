import { shanghaiNowParts } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { attachSearchSuggest } from "../../ui/search-suggest.js";

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

const SAMPLE_Q = '{"title":"示例题目","type":"0","options":["A1","B1"],"answers":["A1"]}';

const QUESTION_TYPES = [
  ["0", "单选题"], ["1", "多选题"], ["2", "填空题"], ["3", "判断题"], ["4", "简答题"],
  ["5", "不定项"], ["6", "实操题"], ["7", "排序题"], ["8", "配对题"], ["9", "实验题"]
];

const HTTP_METHODS = ["ALL", "GET", "POST", "PUT", "PATCH", "DELETE"];

const joinCurl = (lines) => lines.map((line, i) => (i < lines.length - 1 ? `${line} \\` : line)).join("\n");

const buildCurl = (origin, key, method, path, body) => {
  const lines = [`curl -X ${method} "${origin}${path}"`];
  if (body) lines.push("  -H \"Content-Type: application/json\"");
  lines.push(`  -H "X-API-Key: ${key || ""}"`);
  if (body) lines.push(`  -d '${body}'`);
  return joinCurl(lines);
};

const buildFetch = (origin, key, method, path, body) => {
  const headers = body
    ? `    "Content-Type": "application/json",\n    "X-API-Key": "${key || ""}"`
    : `    "X-API-Key": "${key || ""}"`;
  const bodyLine = body ? `,\n  body: JSON.stringify(${body})` : "";
  return `const res = await fetch("${origin}${path}", {\n  method: "${method}",\n  headers: {\n${headers}\n  }${bodyLine}\n});\nconst data = await res.json();`;
};

const decorate = (origin, key, defs) => defs.map((item) => {
  const reqPath = item.reqPath || item.path;
  const body = item.body || "";
  return {
    ...item,
    curl: buildCurl(origin, key, item.method, reqPath, body),
    fetchSnippet: buildFetch(origin, key, item.method, reqPath, body)
  };
});

/** 核心 12 条基准范例（保持历史导出签名与单测契约稳定） */
export const listApiCurlExamples = (origin, key) => decorate(origin, key, [
  { group: "油猴兼容", id: "tm-search", method: "POST", path: "/search", title: "搜题", body: '{"question":"示例题目","type":"0"}' },
  { group: "油猴兼容", id: "tm-probe", method: "POST", path: "/probe", title: "批量探测命中", body: '{"questions":[{"question":"示例题目","type":"0"}]}' },
  { group: "油猴兼容", id: "tm-write", method: "POST", path: "/questions", title: "写入默认题库", body: SAMPLE_Q },
  { group: "题库 REST", id: "rest-create", method: "POST", path: "/api/banks/default/questions", title: "新增题目", body: SAMPLE_Q },
  { group: "题库 REST", id: "rest-list", method: "GET", path: "/api/banks/default/questions", reqPath: "/api/banks/default/questions?page=1&pageSize=20", title: "列出题目" },
  { group: "题库 REST", id: "rest-patch", method: "PATCH", path: "/api/banks/default/questions/:qid", reqPath: "/api/banks/default/questions/题目ID", title: "修订题目", body: '{"title":"修订后的题干","answers":["A1"]}' },
  { group: "题库 REST", id: "rest-delete", method: "DELETE", path: "/api/banks/default/questions/:qid", reqPath: "/api/banks/default/questions/题目ID", title: "删除题目" },
  { group: "题库 REST", id: "rest-import", method: "POST", path: "/api/banks/default/import", title: "批量导入", body: `{"skipIfExists":true,"questions":[${SAMPLE_Q}]}` },
  { group: "组织与用户 API", id: "org-tree", method: "GET", path: "/api/admin/orgs", title: "获取四级组织树与管理员" },
  { group: "组织与用户 API", id: "org-create", method: "POST", path: "/api/admin/orgs", title: "新建学院/专业/年级/班级", body: '{"name":"计算机学院","type":"college","parentId":""}' },
  { group: "组织与用户 API", id: "org-managers", method: "PUT", path: "/api/admin/orgs/:orgId/managers", reqPath: "/api/admin/orgs/组织ID/managers", title: "指派节点管理员（可多人）", body: '{"userIds":["用户ID1","用户ID2"]}' },
  { group: "组织与用户 API", id: "user-bind-org", method: "PUT", path: "/api/admin/users/:uid/profile", reqPath: "/api/admin/users/用户ID/profile", title: "绑定/调整用户所属组织", body: '{"orgId":"组织ID"}' }
]);

/** 完整精选外部集成范例（覆盖 6 大业务域，受 check-repo 与后端路由强校验一一对应） */
export const listExtendedApiExamples = (origin, key) => [
  ...listApiCurlExamples(origin, key),
  ...decorate(origin, key, [
    { group: "油猴兼容", id: "tm-banks", method: "GET", path: "/banks", title: "获取题库列表（油猴兼容）" },
    { group: "油猴兼容", id: "tm-import", method: "POST", path: "/questions/import", title: "批量归档题目（油猴兼容）", body: `{"bankId":"default","questions":[${SAMPLE_Q}]}` },
    { group: "题库 REST", id: "bank-list", method: "GET", path: "/api/banks", title: "获取全部题库列表" },
    { group: "题库 REST", id: "bank-create", method: "POST", path: "/api/banks", title: "新建题库", body: '{"name":"计算机网络","folder":"专业课"}' },
    { group: "题库 REST", id: "bank-search", method: "GET", path: "/api/search", reqPath: "/api/search?q=TCP&page=1&pageSize=20", title: "跨题库关键词搜题" },
    { group: "题库 REST", id: "bank-dedup", method: "POST", path: "/api/banks/:bankId/deduplicate", reqPath: "/api/banks/default/deduplicate", title: "题库智能去重", body: '{"dryRun":true}' },
    { group: "题库 REST", id: "bank-export-xlsx", method: "GET", path: "/api/banks/:bankId/export.xlsx", reqPath: "/api/banks/default/export.xlsx", title: "导出题库 Excel" },
    { group: "在线考试 API", id: "exam-list", method: "GET", path: "/api/exams", title: "获取考试列表" },
    { group: "在线考试 API", id: "exam-create", method: "POST", path: "/api/exams", title: "发布在线考试", body: '{"title":"期中测验","bankId":"default","durationMinutes":45}' },
    { group: "在线考试 API", id: "exam-subs", method: "GET", path: "/api/exams/:examId/submissions", reqPath: "/api/exams/考试ID/submissions", title: "查看交卷记录" },
    { group: "在线考试 API", id: "exam-analytics", method: "GET", path: "/api/exams/:eid/analytics", reqPath: "/api/exams/考试ID/analytics", title: "考题正确率分析" },
    { group: "在线考试 API", id: "exam-export", method: "GET", path: "/api/exams/:eid/export.xlsx", reqPath: "/api/exams/考试ID/export.xlsx", title: "导出考试成绩 Excel" },
    { group: "组织与用户 API", id: "user-list", method: "GET", path: "/api/admin/users", reqPath: "/api/admin/users?page=1&pageSize=20", title: "分页查询学员列表" },
    { group: "组织与用户 API", id: "user-batch", method: "POST", path: "/api/admin/users/roster", title: "花名册批量开号", body: '{"entries":[{"username":"2024001","nickname":"张三"}],"orgId":"班级ID"}' },
    { group: "组织与用户 API", id: "org-policy-put", method: "PUT", path: "/api/admin/orgs/:orgId/policy", reqPath: "/api/admin/orgs/组织ID/policy", title: "覆写组织学员功能策略", body: '{"allowUserAi":false}' },
    { group: "安全与溯源 API", id: "sec-ip-add", method: "POST", path: "/api/admin/ip-rules", title: "添加 IP 黑白名单规则", body: '{"ruleType":"blacklist","cidr":"198.51.100.0/24","reason":"异常刷题"}' },
    { group: "安全与溯源 API", id: "sec-sessions", method: "GET", path: "/api/admin/sessions", title: "查询当前在线会话" },
    { group: "安全与溯源 API", id: "sec-wm-trace", method: "GET", path: "/api/admin/watermark-traces/:traceId", reqPath: "/api/admin/watermark-traces/12位溯源编号", title: "暗水印溯源反查档案" },
    { group: "安全与溯源 API", id: "sec-audit", method: "GET", path: "/api/admin/audit-logs", reqPath: "/api/admin/audit-logs?limit=50", title: "查询管理审计日志" },
    { group: "系统与灾备 API", id: "sys-health", method: "GET", path: "/health", reqPath: "/health?probe=1", title: "服务健康探针" },
    { group: "系统与灾备 API", id: "sys-status", method: "GET", path: "/api/admin/system/status", title: "获取版本与运行状态" },
    { group: "系统与灾备 API", id: "sys-backup-run", method: "POST", path: "/api/admin/backups/run", title: "立即生成服务器快照" },
    { group: "系统与灾备 API", id: "sys-backup-full", method: "GET", path: "/api/admin/backup/full", title: "下载全量灾备包 (.qsbak)" },
    { group: "系统与灾备 API", id: "sys-routes", method: "GET", path: "/api/admin/routes", title: "导出后端全量实时路由表" }
  ])
];

const methodClass = (method) => {
  if (method === "GET") return "qs-tag--ok";
  if (method === "DELETE") return "qs-tag--bad";
  if (method === "PATCH" || method === "PUT") return "qs-tag--warn";
  return "sys-tag-post";
};

const authClass = (auth) => {
  if (auth === "超管" || auth === "管理员账号") return "qs-tag--bad";
  if (auth === "分级管理" || auth === "API Key/本机") return "qs-tag--warn";
  if (auth === "公开" || auth === "公开/访客") return "qs-tag--ok";
  return "";
};

const toLiveExamples = (liveRoutes = [], origin, key) => liveRoutes.map((r, idx) => {
  const sample = String(r.sample || "").trim();
  const isQuery = sample.startsWith("?");
  const reqPath = isQuery ? `${r.path}${sample}` : r.path;
  const needsBody = r.method === "POST" || r.method === "PUT" || r.method === "PATCH";
  const body = !isQuery && sample ? sample : (needsBody ? "{}" : "");
  return {
    id: `live-${idx}`,
    group: r.group || r.module || "其他",
    method: r.method,
    path: r.path,
    title: r.desc || "",
    auth: r.auth || "",
    sample,
    curl: buildCurl(origin, key, r.method, reqPath, body),
    fetchSnippet: buildFetch(origin, key, r.method, reqPath, body)
  };
});

const buildExampleItemHtml = (item, lang, open) => {
  const snippet = lang === "fetch" ? item.fetchSnippet : item.curl;
  return `
    <details class="api-ex-item" data-ex-id="${escapeHtml(item.id)}" ${open ? "open" : ""}>
      <summary class="api-ex-sum">
        <span class="qs-tag ${methodClass(item.method)}">${escapeHtml(item.method)}</span>
        <code>${escapeHtml(item.path)}</code>
        ${item.title ? `<span class="api-ex-desc">${escapeHtml(item.title)}</span>` : ""}
        ${item.auth ? `<span class="qs-tag ${authClass(item.auth)}" style="margin-left:auto;flex:none;">${escapeHtml(item.auth)}</span>` : ""}
      </summary>
      <div class="api-ex-body">
        <div class="api-ex-toolbar">
          <span class="muted-text" style="font-size:0.74rem;min-width:0;">${escapeHtml(item.title || item.path)}${item.auth ? ` · 权限：${escapeHtml(item.auth)}` : ""}</span>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-copy-api-ex" data-ex-id="${escapeHtml(item.id)}">${iconSvg("copy", 13)}<span>复制代码</span></button>
        </div>
        <pre class="api-ex-pre">${escapeHtml(snippet)}</pre>
      </div>
    </details>
  `;
};

const renderExamplesListHtml = (items, lang, openAll) => {
  if (!items.length) {
    return '<div class="sys-empty-fill" style="min-height:160px;"><span class="muted-text" style="font-size:0.8rem;">没有匹配的接口，试试清空关键词或切换筛选条件</span></div>';
  }
  const groups = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (!last || last.name !== item.group) groups.push({ name: item.group, items: [item] });
    else last.items.push(item);
  }
  let first = true;
  return groups.map((g) => {
    const body = g.items.map((it) => {
      const open = openAll || (first && items.length <= 40);
      first = false;
      return buildExampleItemHtml(it, lang, open);
    }).join("");
    return `<div class="api-ex-group">${escapeHtml(g.name)} (${g.items.length})</div>${body}`;
  }).join("");
};

const filterApiExamples = (pool, ui = {}) => {
  const group = ui.group || "all";
  const methodFilter = HTTP_METHODS.includes(ui.method) ? ui.method : "ALL";
  const q = String(ui.q || "").trim().toLowerCase();
  const groupNames = [...new Set(pool.map((x) => x.group))];
  const activeGroup = group === "all" || groupNames.includes(group) ? group : "all";
  const visible = pool.filter((it) => {
    if (activeGroup !== "all" && it.group !== activeGroup) return false;
    if (methodFilter !== "ALL" && it.method !== methodFilter) return false;
    if (!q) return true;
    return `${it.method} ${it.path} ${it.title} ${it.group} ${it.auth || ""}`.toLowerCase().includes(q);
  });
  return { groupNames, activeGroup, methodFilter, q: String(ui.q || "").trim(), visible };
};

/** 双栏构建「API 集成」：左栏凭证与速查 / 右栏「精选范例 + 全量实时路由（1:1 中文注释同步）」 */
export const buildApiKeyCardHtml = (apiKey, origin = "", ui = {}, liveRoutes = []) => {
  const revealKey = Boolean(ui.revealKey);
  const mode = ui.mode === "all" ? "all" : "curated";
  const lang = ui.lang === "fetch" ? "fetch" : "curl";
  const openAll = Boolean(ui.openAll);
  const displayKey = revealKey ? apiKey : "<YOUR_API_KEY>";

  const curatedItems = listExtendedApiExamples(origin, displayKey);
  const liveItems = toLiveExamples(liveRoutes, origin, displayKey);
  const pool = mode === "all" ? liveItems : curatedItems;
  const { groupNames, activeGroup, methodFilter, q, visible } = filterApiExamples(pool, ui);

  return `
    <div class="sys-grid sys-api-grid">
      <section class="panel sys-card" id="sys-api-cred-card">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <div class="row-gap" style="gap:6px;">
            <h3 style="margin:0;font-size:0.95rem;">全局接口凭证与速查</h3>
            <span class="qs-tag qs-tag--warn">超级管理员权限</span>
          </div>
          <div class="row-gap" style="gap:6px;">
            <button type="button" id="apikey-logs-btn" class="qs-btn qs-btn--soft qs-btn--sm">调用日志</button>
            <button type="button" id="apikey-rotate" class="qs-btn qs-btn--danger-ghost qs-btn--sm">重置密钥</button>
          </div>
        </div>
        <div class="muted-text sys-card-sub">请求头携带 <code>X-API-Key</code> 或 <code>Authorization: Bearer</code>，默认掩码防截屏泄露。</div>

        <div class="sys-meta-box stack-form" style="gap:8px;">
          <div style="font-size:0.75rem;color:var(--muted);font-weight:600;">X-API-Key 密钥</div>
          <div class="row-gap" style="gap:6px;flex-wrap:nowrap;">
            <input id="apikey-value" type="${revealKey ? "text" : "password"}" readonly value="${escapeHtml(apiKey)}" style="flex:1;min-width:0;font-family:ui-monospace,Menlo,monospace;height:32px;font-size:0.8rem;">
            <button type="button" id="apikey-toggle-vis" class="qs-btn qs-btn--ghost qs-btn--sm" title="${revealKey ? "隐藏明文" : "显示明文"}">${iconSvg(revealKey ? "eyeOff" : "eye", 14)}</button>
            <button type="button" id="apikey-copy" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("copy", 13)}<span>复制</span></button>
          </div>
          <div class="row-gap" style="justify-content:space-between;gap:6px;flex-wrap:wrap;padding-top:4px;border-top:1px dashed var(--line);">
            <span class="muted-text" style="font-size:0.74rem;min-width:0;overflow:hidden;text-overflow:ellipsis;">接口基址：<code>${escapeHtml(origin || location.origin)}</code></span>
            <div class="row-gap" style="gap:4px;flex:none;">
              <button type="button" id="api-origin-copy" class="qs-btn qs-btn--ghost qs-btn--sm" data-origin="${escapeHtml(origin || location.origin)}">复制地址</button>
              <button type="button" id="api-ping-btn" class="qs-btn qs-btn--secondary qs-btn--sm">测试连通性</button>
            </div>
          </div>
          <div id="api-ping-res" class="sys-status-line" hidden></div>
        </div>

        <div>
          <div style="font-size:0.8rem;font-weight:600;margin-bottom:6px;">试题题型编码速查（<code>type</code> 字段）</div>
          <div class="sys-type-grid">
            ${QUESTION_TYPES.map(([code, name]) => `<div class="sys-type-cell"><code>${code}</code><span>${name}</span></div>`).join("")}
          </div>
        </div>

        <div class="sys-meta-box row-gap" style="justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span class="muted-text" style="font-size:0.75rem;">需要按学院/班级限权的接口密钥（Scoped Key）？</span>
          <button type="button" id="api-go-orgs" class="qs-btn qs-btn--ghost qs-btn--sm">前往组织架构配置 →</button>
        </div>
      </section>

      <section class="panel sys-card" id="sys-api-docs-card">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <div class="qs-seg sys-fpol-seg" role="group" aria-label="接口目录模式">
              <button type="button" class="qs-seg-btn js-api-mode ${mode === "curated" ? "is-active" : ""}" data-mode="curated">精选范例 (${curatedItems.length})</button>
              <button type="button" class="qs-seg-btn js-api-mode ${mode === "all" ? "is-active" : ""}" data-mode="all">全量路由 (${liveItems.length})</button>
            </div>
            <span class="qs-tag">显示 ${visible.length}</span>
          </div>
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <div class="qs-seg sys-fpol-seg" role="group" aria-label="代码语言">
              <button type="button" class="qs-seg-btn js-api-lang ${lang === "curl" ? "is-active" : ""}" data-lang="curl">cURL</button>
              <button type="button" class="qs-seg-btn js-api-lang ${lang === "fetch" ? "is-active" : ""}" data-lang="fetch">JS fetch</button>
            </div>
            <button type="button" id="api-ex-toggle-all" class="qs-btn qs-btn--ghost qs-btn--sm">${openAll ? "全部收起" : "展开全部"}</button>
            <button type="button" id="api-copy-all" class="qs-btn qs-btn--ghost qs-btn--sm" title="复制当前显示的 ${visible.length} 条接口代码与说明"${visible.length ? "" : " disabled"}>${iconSvg("copy", 13)}<span>全部复制</span></button>
            <button type="button" id="api-export-json" class="qs-btn qs-btn--ghost qs-btn--sm" title="导出全量 ${liveItems.length} 条路由与中文注释清单 JSON">导出清单</button>
          </div>
        </div>
        <div class="sys-fb-toolbar">
          <select id="api-grp-sel" class="manage-select-sm" style="height:28px;max-width:168px;font-size:0.76rem;" aria-label="业务模块分组">
            <option value="all" ${activeGroup === "all" ? "selected" : ""}>全部分组 (${pool.length})</option>
            ${groupNames.map((gn) => `<option value="${escapeHtml(gn)}" ${activeGroup === gn ? "selected" : ""}>${escapeHtml(gn)} (${pool.filter((x) => x.group === gn).length})</option>`).join("")}
          </select>
          <div class="row-gap" style="gap:3px;flex-wrap:wrap;">
            ${HTTP_METHODS.map((m) => `<button type="button" class="import-filter-pill js-api-method ${methodFilter === m ? "is-active" : ""}" data-method="${m}">${m === "ALL" ? "全部" : m}</button>`).join("")}
          </div>
          <input id="api-ex-q" type="search" value="${escapeHtml(q)}" placeholder="搜路径 / 中文说明 / 权限…" style="flex:1;min-width:170px;height:28px;font-size:0.78rem;">
        </div>
        <div class="api-ex-list sys-api-ex-scroll">${renderExamplesListHtml(visible, lang, openAll)}</div>
      </section>
    </div>
  `;
};

export const bindApiExamples = (container, { apiKey = "", origin = "", ui = {}, liveRoutes = [], onUiChange, onCopied, onGoOrgs, signal } = {}) => {
  const baseOrigin = origin || location.origin;
  const realPool = ui.mode === "all"
    ? toLiveExamples(liveRoutes, baseOrigin, apiKey)
    : listExtendedApiExamples(baseOrigin, apiKey);
  const realMap = new Map(realPool.map((it) => [it.id, it]));

  container.querySelector("#apikey-toggle-vis")?.addEventListener("click", () => onUiChange?.({ revealKey: !ui.revealKey }), { signal });
  container.querySelector("#api-ex-toggle-all")?.addEventListener("click", () => onUiChange?.({ openAll: !ui.openAll }), { signal });
  container.querySelector("#api-go-orgs")?.addEventListener("click", () => onGoOrgs?.(), { signal });
  container.querySelector("#api-grp-sel")?.addEventListener("change", (e) => onUiChange?.({ group: e.currentTarget.value || "all" }), { signal });
  container.querySelectorAll(".js-api-mode").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.mode !== ui.mode) onUiChange?.({ mode: b.dataset.mode, group: "all", method: "ALL", openAll: false });
  }, { signal }));
  container.querySelectorAll(".js-api-lang").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.lang !== ui.lang) onUiChange?.({ lang: b.dataset.lang });
  }, { signal }));
  container.querySelectorAll(".js-api-method").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.method !== (ui.method || "ALL")) onUiChange?.({ method: b.dataset.method });
  }, { signal }));

  const qEl = container.querySelector("#api-ex-q");
  const METHOD_TONES = { GET: "ok", POST: "accent", PUT: "warn", PATCH: "warn", DELETE: "bad" };
  attachSearchSuggest(qEl, {
    getItems: () => realPool.map((it) => ({
      value: it.path,
      label: it.path,
      category: it.method,
      icon: "route",
      tone: METHOD_TONES[it.method] || "accent",
      sub: `${it.title || it.desc || ""} · ${it.group || ""}${it.auth ? ` · ${it.auth}` : ""}`,
      badge: it.group || "",
      hint: "回车筛选",
      keywords: `${it.method} ${it.path} ${it.title || ""} ${it.desc || ""} ${it.group || ""} ${it.auth || ""}`
    })),
    onSelect: (it) => onUiChange?.({ q: it.value }),
    onClear: () => onUiChange?.({ q: "" }),
    emptyTitle: `接口路由速查（共 ${realPool.length} 条）`,
    defaultHint: "回车定位",
    minWidth: 360,
    signal
  });
  qEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); onUiChange?.({ q: qEl.value.trim() }); }
    else if (e.key === "Escape" && qEl.value) { e.preventDefault(); onUiChange?.({ q: "" }); }
  }, { signal });
  qEl?.addEventListener("search", () => { if (qEl.value.trim() !== (ui.q || "")) onUiChange?.({ q: qEl.value.trim() }); }, { signal });

  container.querySelector("#api-copy-all")?.addEventListener("click", () => {
    const { visible } = filterApiExamples(realPool, ui);
    if (!visible.length) return;
    const isFetch = ui.lang === "fetch";
    const commentPrefix = isFetch ? "//" : "#";
    const text = visible.map((it) => {
      const head = `${commentPrefix} [${it.group}] ${it.method} ${it.path}${it.title ? ` — ${it.title}` : ""}${it.auth ? `（权限：${it.auth}）` : ""}`;
      return `${head}\n${isFetch ? it.fetchSnippet : it.curl}`;
    }).join("\n\n");
    navigator.clipboard?.writeText(text).then(() => {
      onCopied?.(`已复制当前 ${visible.length} 条接口代码（${isFetch ? "JS fetch" : "cURL"}）`);
    }).catch(() => {});
  }, { signal });

  container.querySelector("#api-export-json")?.addEventListener("click", () => {
    const now = shanghaiNowParts();
    const payload = {
      exportedAt: now.iso,
      origin: baseOrigin,
      total: liveRoutes.length,
      routes: liveRoutes.map(({ method, path, group, auth, desc, sample }) => ({ method, path, group, auth, desc, sample }))
    };
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: "application/json;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `quizsprint-api-routes-${now.date}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    onCopied?.(`已导出 ${liveRoutes.length} 条全量接口清单 JSON`);
  }, { signal });

  container.querySelector("#apikey-logs-btn")?.addEventListener("click", async () => {
    const { openApiKeyLogsModal } = await import("../users/api-key-logs-modal.js");
    openApiKeyLogsModal();
  }, { signal });

  container.querySelector("#api-origin-copy")?.addEventListener("click", (e) => {
    const val = e.currentTarget.dataset.origin || location.origin;
    navigator.clipboard?.writeText(val).then(() => onCopied?.("已复制服务接口地址")).catch(() => {});
  }, { signal });

  container.querySelector("#api-ping-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const outEl = container.querySelector("#api-ping-res");
    btn.disabled = true;
    btn.textContent = "测试中...";
    const t0 = performance.now();
    try {
      const res = await fetch("/api/banks", { headers: { "X-API-Key": apiKey }, credentials: "omit", signal });
      const data = await res.json().catch(() => ({}));
      const ms = Math.round(performance.now() - t0);
      if (signal?.aborted) return;
      if (outEl) {
        outEl.hidden = false;
        outEl.className = `sys-status-line ${res.ok ? "is-ok" : "is-bad"}`;
        outEl.textContent = res.ok
          ? `✓ 鉴权通过 · GET /api/banks 响应 ${ms} ms（共 ${Array.isArray(data.banks) ? data.banks.length : 0} 个题库）`
          : `! 测试失败 (HTTP ${res.status})：${data.msg || "请检查 API Key 或反代配置"}`;
      }
    } catch (err) {
      if (!signal?.aborted && outEl) {
        outEl.hidden = false;
        outEl.className = "sys-status-line is-bad";
        outEl.textContent = `! 网络请求异常：${err.message}`;
      }
    } finally {
      if (!signal?.aborted) { btn.disabled = false; btn.textContent = "测试连通性"; }
    }
  }, { signal });

  container.querySelectorAll(".js-copy-api-ex").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const item = realMap.get(btn.dataset.exId);
      const text = item ? (ui.lang === "fetch" ? item.fetchSnippet : item.curl) : (btn.closest("details")?.querySelector("pre")?.textContent || "");
      navigator.clipboard?.writeText(text).then(() => onCopied?.(ui.revealKey ? "已复制调用范例" : "已复制调用范例（已自动填入真实 API Key）")).catch(() => {});
    }, { signal });
  });
};
