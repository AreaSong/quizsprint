import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderCheckChipHtml } from "../../ui/controls.js";

const TIER_LABELS = {
  root: { label: "L0 根密钥", cls: "qs-tag--bad" },
  dev: { label: "L1 研发", cls: "qs-tag--warn" },
  org: { label: "L2 组织", cls: "" },
  user: { label: "L3 个人", cls: "qs-tag--ok" }
};

const renderRows = (logs) => {
  if (!logs.length) {
    return '<tr><td colspan="5" class="muted-text" style="text-align:center;padding:24px;">暂无匹配的 API Key 调用日志</td></tr>';
  }
  return logs.map((l) => {
    const t = TIER_LABELS[l.keyTier] || { label: l.keyTier || "Key", cls: "" };
    const st = Number(l.statusCode || 0);
    const stCls = st >= 400 ? "qs-tag--bad" : "qs-tag--ok";
    const timeStr = (formatShanghaiDateTime(l.createdAt) || l.createdAt || "").slice(5, 19);
    return `
      <tr>
        <td style="white-space:nowrap;font-size:0.75rem;" class="muted-text">
          <div>${escapeHtml(timeStr)}</div>
          <div>${escapeHtml(l.ip || "-")}</div>
        </td>
        <td>
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <span class="qs-tag ${t.cls}" style="font-size:0.68rem;">${escapeHtml(t.label)}</span>
            <strong style="font-size:0.8rem;">${escapeHtml(l.keyName || "未知密钥")}</strong>
          </div>
          ${l.keyPrefix ? `<code style="font-size:0.7rem;" class="muted-text">${escapeHtml(l.keyPrefix)}…</code>` : ""}
        </td>
        <td style="font-size:0.78rem;">${escapeHtml(l.actorIdentity || "-")}</td>
        <td>
          <div style="font-size:0.8rem;font-weight:600;">${escapeHtml(l.actionLabel || l.path)}</div>
          <div class="muted-text" style="font-size:0.72rem;word-break:break-all;">
            <code>${escapeHtml(l.method)} ${escapeHtml(l.path)}</code>
          </div>
          ${l.detail ? `<div style="font-size:0.72rem;color:var(--bad);margin-top:2px;">${escapeHtml(l.detail)}</div>` : ""}
        </td>
        <td style="white-space:nowrap;">
          <span class="qs-tag ${stCls}">${st || "-"}</span>
          ${l.durationMs ? `<div class="muted-text" style="font-size:0.68rem;margin-top:2px;">${l.durationMs}ms</div>` : ""}
        </td>
      </tr>
    `;
  }).join("");
};

/** 独立查看 API Key 调用审计日志弹窗（展示所用密钥、身份层级、具体操作、状态码与来源 IP） */
export const openApiKeyLogsModal = async ({ keyId = "", keyName = "" } = {}) => {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  const close = () => { document.removeEventListener("keydown", onEsc); backdrop.remove(); };
  const onEsc = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onEsc);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  document.body.appendChild(backdrop);

  let filterKeyId = keyId;
  let filterTier = "";
  let onlyDenied = false;
  let kw = "";

  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:940px;max-height:90vh;display:flex;flex-direction:column;">
      <div class="modal-head">
        <h3>API Key 调用审计日志${keyName ? ` · ${escapeHtml(keyName)}` : ""}</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="akl-close">关闭</button>
      </div>
      <div class="modal-body stack-form" style="overflow:hidden;display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;">
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
          <select id="akl-tier" style="width:130px;">
            <option value="">全部层级</option>
            <option value="root">L0 根密钥</option>
            <option value="dev">L1 研发协作</option>
            <option value="org">L2 组织分级</option>
            <option value="user">L3 学员个人</option>
          </select>
          <input id="akl-kw" type="search" placeholder="筛选密钥名 / 身份 / 接口 / IP…" style="flex:1;min-width:180px;">
          ${renderCheckChipHtml({ id: "akl-denied", label: "仅看拦截 (4xx/5xx)", className: "sec-check-chip" })}
          ${filterKeyId ? '<button type="button" id="akl-clear-key" class="qs-btn qs-btn--ghost qs-btn--sm">查看全部 Key</button>' : ""}
          <button type="button" id="akl-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
        </div>
        <div class="table-wrap" style="flex:1;min-height:220px;overflow:auto;">
          <table class="data-table mobile-card-table" style="margin-top:0;">
            <thead><tr><th>时间 / IP</th><th>所用 API Key</th><th>身份归属</th><th>执行操作与接口</th><th>结果</th></tr></thead>
            <tbody id="akl-tbody"><tr><td colspan="5" class="muted-text" style="text-align:center;padding:24px;">加载中…</td></tr></tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const tbody = backdrop.querySelector("#akl-tbody");
  const load = async () => {
    const qs = new URLSearchParams({ limit: "120" });
    if (filterKeyId) qs.set("keyId", filterKeyId);
    if (filterTier) qs.set("tier", filterTier);
    if (onlyDenied) qs.set("onlyDenied", "1");
    if (kw.trim()) qs.set("q", kw.trim());
    try {
      const res = await apiRequest(`/api/admin/api-key-logs?${qs.toString()}`, { fresh: true });
      tbody.innerHTML = renderRows(res.logs || []);
    } catch (err) {
      showToast(err.message, "bad");
      tbody.innerHTML = `<tr><td colspan="5" class="muted-text" style="text-align:center;padding:20px;">${escapeHtml(err.message || "加载失败")}</td></tr>`;
    }
  };

  backdrop.querySelector("#akl-close")?.addEventListener("click", close);
  backdrop.querySelector("#akl-tier")?.addEventListener("change", (e) => { filterTier = e.target.value; load(); });
  backdrop.querySelector("#akl-denied")?.addEventListener("change", (e) => { onlyDenied = e.target.checked; load(); });
  backdrop.querySelector("#akl-refresh")?.addEventListener("click", load);
  backdrop.querySelector("#akl-clear-key")?.addEventListener("click", (e) => { filterKeyId = ""; e.target.remove(); load(); });
  let kwTimer = null;
  backdrop.querySelector("#akl-kw")?.addEventListener("input", (e) => {
    kw = e.target.value;
    if (kwTimer) clearTimeout(kwTimer);
    kwTimer = setTimeout(load, 260);
  });

  await load();
};
