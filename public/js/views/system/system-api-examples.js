import { iconSvg } from "../../ui/icons.js";

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

const SAMPLE_Q = '{"title":"示例题目","type":"0","options":["A1","B1"],"answers":["A1"]}';

const joinCurl = (lines) => lines.map((line, i) => (i < lines.length - 1 ? `${line} \\` : line)).join("\n");

const curl = (origin, key, method, path, body) => {
  const lines = [`curl -X ${method} "${origin}${path}"`];
  if (body) lines.push("  -H \"Content-Type: application/json\"");
  lines.push(`  -H "X-API-Key: ${key || ""}"`);
  if (body) lines.push(`  -d '${body}'`);
  return joinCurl(lines);
};

export const listApiCurlExamples = (origin, key) => [
  {
    group: "油猴兼容",
    id: "tm-search",
    method: "POST",
    path: "/search",
    title: "搜题",
    curl: curl(origin, key, "POST", "/search", '{"question":"示例题目","type":"0"}')
  },
  {
    group: "油猴兼容",
    id: "tm-probe",
    method: "POST",
    path: "/probe",
    title: "批量探测命中",
    curl: curl(origin, key, "POST", "/probe", '{"questions":[{"question":"示例题目","type":"0"}]}')
  },
  {
    group: "油猴兼容",
    id: "tm-write",
    method: "POST",
    path: "/questions",
    title: "写入默认题库",
    curl: curl(origin, key, "POST", "/questions", SAMPLE_Q)
  },
  {
    group: "题库 REST",
    id: "rest-create",
    method: "POST",
    path: "/api/banks/default/questions",
    title: "新增题目",
    curl: curl(origin, key, "POST", "/api/banks/default/questions", SAMPLE_Q)
  },
  {
    group: "题库 REST",
    id: "rest-list",
    method: "GET",
    path: "/api/banks/default/questions",
    title: "列出题目",
    curl: curl(origin, key, "GET", "/api/banks/default/questions?page=1&pageSize=20")
  },
  {
    group: "题库 REST",
    id: "rest-patch",
    method: "PATCH",
    path: "/api/banks/default/questions/:qid",
    title: "修订题目",
    curl: curl(origin, key, "PATCH", "/api/banks/default/questions/题目ID", '{"title":"修订后的题干","answers":["A1"]}')
  },
  {
    group: "题库 REST",
    id: "rest-delete",
    method: "DELETE",
    path: "/api/banks/default/questions/:qid",
    title: "删除题目",
    curl: curl(origin, key, "DELETE", "/api/banks/default/questions/题目ID")
  },
  {
    group: "题库 REST",
    id: "rest-import",
    method: "POST",
    path: "/api/banks/default/import",
    title: "批量导入",
    curl: curl(origin, key, "POST", "/api/banks/default/import", `{"skipIfExists":true,"questions":[${SAMPLE_Q}]}`)
  },
  {
    group: "组织与用户 API",
    id: "org-tree",
    method: "GET",
    path: "/api/admin/orgs",
    title: "获取四级组织树与管理员",
    curl: curl(origin, key, "GET", "/api/admin/orgs")
  },
  {
    group: "组织与用户 API",
    id: "org-create",
    method: "POST",
    path: "/api/admin/orgs",
    title: "新建学院/专业/年级/班级",
    curl: curl(origin, key, "POST", "/api/admin/orgs", '{"name":"计算机学院","type":"college","parentId":""}')
  },
  {
    group: "组织与用户 API",
    id: "org-managers",
    method: "PUT",
    path: "/api/admin/orgs/:orgId/managers",
    title: "指派节点管理员（可多人）",
    curl: curl(origin, key, "PUT", "/api/admin/orgs/组织ID/managers", '{"userIds":["用户ID1","用户ID2"]}')
  },
  {
    group: "组织与用户 API",
    id: "user-bind-org",
    method: "PUT",
    path: "/api/admin/users/:uid/profile",
    title: "绑定/调整用户所属组织",
    curl: curl(origin, key, "PUT", "/api/admin/users/用户ID/profile", '{"orgId":"组织ID"}')
  }
];

const methodClass = (method) => {
  if (method === "GET") return "qs-tag--ok";
  if (method === "DELETE") return "qs-tag--bad";
  if (method === "PATCH") return "qs-tag--warn";
  return "";
};

const buildExampleItemHtml = (item, openFirst, isFirst) => `
  <details class="api-ex-item" data-ex-id="${escapeHtml(item.id)}" ${openFirst && isFirst ? "open" : ""}>
    <summary class="api-ex-sum">
      <span class="qs-tag ${methodClass(item.method)}">${escapeHtml(item.method)}</span>
      <code>${escapeHtml(item.path)}</code>
      <span>${escapeHtml(item.title)}</span>
    </summary>
    <div class="api-ex-body">
      <div class="api-ex-toolbar">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-copy-api-ex">${iconSvg("copy", 13)}<span>复制</span></button>
      </div>
      <pre class="api-ex-pre">${escapeHtml(item.curl)}</pre>
    </div>
  </details>
`;

export const buildApiKeyCardHtml = (apiKey, origin = "") => {
  const items = listApiCurlExamples(origin, apiKey);
  const groups = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (!last || last.name !== item.group) groups.push({ name: item.group, items: [item] });
    else last.items.push(item);
  }
  let isFirst = true;
  const listHtml = groups.map((group) => {
    const body = group.items.map((item) => {
      const html = buildExampleItemHtml(item, true, isFirst);
      isFirst = false;
      return html;
    }).join("");
    return `<div class="api-ex-group">${escapeHtml(group.name)}</div>${body}`;
  }).join("");
  return `
  <section class="panel sys-card full-span">
    <div class="row-gap" style="justify-content:space-between;">
      <div>
        <h3 style="margin:0;font-size:0.95rem;">外部调用 API 密钥（CRUD）</h3>
        <span class="muted-text" style="font-size:0.78rem;">请求头带 <code>X-API-Key</code> 或 <code>Authorization: Bearer</code>，等同超级管理员。type：0 单选 / 1 多选 / 2 填空 / 3 判断 / 4 简答 / 5 不定项 / 6 实操 / 7 排序 / 8 配对 / 9 实验。</span>
      </div>
    </div>
    <div class="row-gap" style="flex-wrap:wrap;">
      <input id="apikey-value" readonly value="${escapeHtml(apiKey)}" style="flex:1;min-width:220px;font-family:ui-monospace,Menlo,monospace;">
      <button type="button" id="apikey-copy" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("copy", 13)}<span>复制密钥</span></button>
      <button type="button" id="apikey-rotate" class="qs-btn qs-btn--danger-ghost qs-btn--sm">重置密钥</button>
    </div>
    <div class="api-ex-list">${listHtml}</div>
  </section>
`;
};

export const bindApiExamples = (container, { onCopied, signal } = {}) => {
  container.querySelectorAll(".js-copy-api-ex").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = btn.closest("details")?.querySelector("pre")?.textContent || "";
      navigator.clipboard?.writeText(text).then(() => onCopied?.()).catch(() => {});
    }, { signal });
  });
};
