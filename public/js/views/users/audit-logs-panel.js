import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime, shanghaiNowParts } from "../../core/shanghai-time.js";

const ACTION_GROUPS = [
  { value: "", label: "全部动作" },
  { value: "user.", label: "账号与角色" },
  { value: "org.", label: "组织架构与策略" },
  { value: "security.", label: "安全与风控" },
  { value: "ip_rule.", label: "IP 黑白名单" },
  { value: "session.", label: "在线会话" },
  { value: "bank.", label: "题库管理" },
  { value: "exam.", label: "考试管理" },
  { value: "system.", label: "系统与灾备" }
];

const renderAuditRowsHtml = (logs) => {
  if (!logs.length) return '<tr><td colspan="6" class="muted-text">暂无匹配的管理员操作审计记录</td></tr>';
  return logs.map((l) => `
    <tr>
      <td data-label="时间" class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(l.createdAt) || "-")}</td>
      <td data-label="操作人">
        <button type="button" class="ll-pick-link js-aud-pick" data-q="${escapeHtml(l.actor || "")}" title="点击筛选此操作人">${escapeHtml(l.actor || "admin")}</button>
      </td>
      <td data-label="动作">
        <button type="button" class="ll-pick-link js-aud-pick-act" data-act="${escapeHtml(l.action || "")}" title="点击筛选此动作">
          <span class="qs-tag">${escapeHtml(l.action || "-")}</span>
        </button>
      </td>
      <td data-label="对象"><code>${escapeHtml(l.target || "-")}</code></td>
      <td data-label="详情" class="muted-text">${escapeHtml(l.detail || "-")}</td>
      <td data-label="IP">
        ${l.ip ? `<button type="button" class="ll-pick-link js-aud-pick" data-q="${escapeHtml(l.ip)}" title="点击筛选此 IP"><code>${escapeHtml(l.ip)}</code></button>` : '<span class="muted-text">-</span>'}
      </td>
    </tr>
  `).join("");
};

const exportAuditCsv = (rows) => {
  if (!rows.length) return showToast("当前没有可导出的审计日志", "bad");
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [
    "时间,操作人,动作,对象,详情,IP",
    ...rows.map((l) => [formatShanghaiDateTime(l.createdAt), l.actor, l.action, l.target, l.detail, l.ip].map(esc).join(","))
  ].join("\n");
  const { date, time } = shanghaiNowParts();
  const stamp = `${date}-${time.replace(/:/g, "")}`;
  const blob = new Blob([`\uFEFF${csv}\n`], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `quizsprint-audit-logs-${stamp}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  showToast(`已导出 ${rows.length} 条审计日志`, "ok");
};

/** 挂载「安全中心 → 审计日志」全高检索面板 */
export const mountAuditLogsPanel = async (host, { signal } = {}) => {
  if (!host) return;
  host.innerHTML = `
    <div class="ll-toolbar">
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <span id="aud-count" class="qs-tag">加载中…</span>
        <span class="muted-text" style="font-size:0.75rem;">点击操作人、动作或 IP 可快速筛选</span>
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <select id="aud-group" class="manage-select-sm" aria-label="按动作类别筛选">
          ${ACTION_GROUPS.map((g) => `<option value="${escapeHtml(g.value)}">${escapeHtml(g.label)}</option>`).join("")}
        </select>
        <input id="aud-kw" type="search" placeholder="搜操作人 / 对象 / 详情 / IP…" style="min-width:190px;height:32px;padding:0 10px;font-size:0.8125rem;">
        <button type="button" id="aud-reset" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>重置</button>
        <button type="button" id="aud-export" class="qs-btn qs-btn--ghost qs-btn--sm">导出 CSV</button>
        <button type="button" id="aud-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
      </div>
    </div>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>详情</th><th>IP</th></tr></thead>
        <tbody id="aud-tbody"><tr><td colspan="6" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  let lastLogs = [];
  let customAction = "";
  const groupSel = host.querySelector("#aud-group");
  const kwInput = host.querySelector("#aud-kw");
  const resetBtn = host.querySelector("#aud-reset");
  const countEl = host.querySelector("#aud-count");
  const tbody = host.querySelector("#aud-tbody");

  const syncReset = () => {
    resetBtn.hidden = !(kwInput.value.trim() || groupSel.value || customAction);
  };

  const reload = async () => {
    syncReset();
    const action = customAction || groupSel.value || "";
    const q = kwInput.value.trim();
    const params = new URLSearchParams({ limit: "200" });
    if (q) params.set("q", q);
    if (action) params.set("action", action);
    try {
      const res = await apiRequest(`/api/admin/audit-logs?${params.toString()}`, { fresh: true, signal });
      if (signal?.aborted) return;
      lastLogs = res.logs || [];
      countEl.textContent = customAction ? `${customAction} · ${lastLogs.length} 条` : `审计记录 ${lastLogs.length} 条`;
      tbody.innerHTML = renderAuditRowsHtml(lastLogs);
    } catch (err) {
      if (!signal?.aborted) showToast(err.message, "bad");
    }
  };

  let timer = null;
  signal?.addEventListener("abort", () => clearTimeout(timer), { once: true });
  groupSel.addEventListener("change", () => { customAction = ""; reload(); }, { signal });
  kwInput.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(reload, 220); }, { signal });
  kwInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && kwInput.value) { e.preventDefault(); kwInput.value = ""; reload(); }
  }, { signal });
  resetBtn.addEventListener("click", () => { kwInput.value = ""; groupSel.value = ""; customAction = ""; reload(); }, { signal });
  host.querySelector("#aud-refresh").addEventListener("click", reload, { signal });
  host.querySelector("#aud-export").addEventListener("click", () => exportAuditCsv(lastLogs), { signal });

  tbody.addEventListener("click", (e) => {
    const pick = e.target.closest(".js-aud-pick");
    if (pick) { kwInput.value = pick.dataset.q || ""; reload(); return; }
    const actBtn = e.target.closest(".js-aud-pick-act");
    if (actBtn) { customAction = actBtn.dataset.act || ""; groupSel.value = ""; reload(); }
  }, { signal });

  await reload();
};
