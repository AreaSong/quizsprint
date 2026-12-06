import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

const NET_LABELS = {
  public: ["公网", "is-public"],
  private: ["局域网私网", "is-private"],
  loopback: ["本机回环", "is-loopback"],
  cgnat: ["运营商内网", "is-cgnat"],
  link_local: ["链路本地", "is-private"],
  reserved: ["保留地址", ""]
};

export const renderNetPillHtml = (netType = "", ipVersion = "") => {
  const [label, cls] = NET_LABELS[netType] || [netType ? netType : "未知", ""];
  const ver = ipVersion && ipVersion !== "unknown" ? `${ipVersion} · ` : "";
  return `<span class="net-pill ${cls}">${escapeHtml(`${ver}${label}`)}</span>`;
};

export const renderRiskPillsHtml = (flags = []) =>
  (Array.isArray(flags) ? flags : []).map((f) => `<span class="risk-pill">${escapeHtml(f)}</span>`).join(" ");

export const formatDetailedDeviceHtml = (item) => {
  const titleParts = [item.deviceModel, item.osDetail, item.browserDetail].filter(Boolean);
  const main = titleParts.length ? titleParts.join(" · ") : (item.device || "-");
  const m = item.clientMeta || {};
  const extras = [
    item.deviceId ? `ID:${item.deviceId}` : "",
    m.screen ? `${m.screen}${m.dpr ? `@${m.dpr}x` : ""}` : "",
    m.netType ? m.netType.toUpperCase() : "",
    m.timezone || "",
    m.gpu ? m.gpu.slice(0, 32) : ""
  ].filter(Boolean);
  return `<div>${escapeHtml(main)}</div>${extras.length ? `<div class="dev-meta-line">${escapeHtml(extras.join(" · "))}</div>` : ""}`;
};

export const quickBanIpDialog = async (ip, onDone) => {
  const form = await openFormDialog({
    title: `封禁 IP：${ip}`,
    submitText: "确认封禁",
    fields: [
      { name: "cidr", label: "IP 或 CIDR 网段", value: ip, required: true },
      { name: "durationMinutes", label: "封禁时长（分钟，0 表示永久封禁）", type: "number", value: "60" },
      { name: "reason", label: "封禁原因（可选）", value: "异常访问/手动封禁", placeholder: "如：异常爆破、共享账号" }
    ]
  });
  if (!form) return;
  try {
    await apiRequest("/api/admin/ip-rules", {
      method: "POST",
      body: JSON.stringify({
        ruleType: "blacklist",
        cidr: form.cidr.trim(),
        durationMinutes: Number(form.durationMinutes || 0),
        reason: form.reason.trim()
      })
    });
    showToast(`已封禁 ${form.cidr.trim()}`, "ok");
    await onDone?.();
  } catch (err) {
    showToast(err.message, "bad");
  }
};

const renderDetailRowsHtml = (logs) => {
  if (!logs.length) return '<tr><td colspan="6" class="muted-text">暂无匹配的登录记录</td></tr>';
  return logs.map((l) => `
    <tr>
      <td data-label="登录时间" class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(l.createdAt) || "-")}</td>
      <td data-label="账号与角色">
        <code>${escapeHtml(l.username || "-")}</code>
        ${l.nickname ? `<span class="muted-text" style="margin-left:4px;">(${escapeHtml(l.nickname)})</span>` : ""}
        ${l.role === "admin" ? '<span class="qs-tag qs-tag--warn" style="margin-left:4px;">管理</span>' : ""}
      </td>
      <td data-label="状态与风险">
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <span class="qs-tag ${l.status === "success" ? "qs-tag--ok" : "qs-tag--bad"}">${l.status === "success" ? "成功" : "失败"}</span>
          ${renderRiskPillsHtml(l.riskFlags)}
        </div>
        ${l.reason ? `<div class="dev-meta-line">${escapeHtml(l.reason)}</div>` : ""}
      </td>
      <td data-label="IP 与网络">
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <code>${escapeHtml(l.ip || "-")}</code>
          ${renderNetPillHtml(l.netType, l.ipVersion)}
          ${l.ip && l.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ll-ban" data-ip="${escapeHtml(l.ip)}" style="padding:0 6px;height:22px;font-size:0.7rem;">封IP</button>` : ""}
        </div>
      </td>
      <td data-label="归属地 / 运营商">${escapeHtml(l.location || "未知")}</td>
      <td data-label="设备 / 系统 / 环境">${formatDetailedDeviceHtml(l)}</td>
    </tr>
  `).join("");
};

const renderAggRowsHtml = (groups) => {
  if (!groups.length) return '<tr><td colspan="6" class="muted-text">暂无聚合数据</td></tr>';
  return groups.map((g) => `
    <tr>
      <td data-label="IP 与网络">
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <code>${escapeHtml(g.ip)}</code>
          ${renderNetPillHtml(g.netType, g.ipVersion)}
        </div>
      </td>
      <td data-label="归属地 / 运营商">${escapeHtml(g.location || "未知")}</td>
      <td data-label="关联账号数">
        <span class="qs-tag ${g.uniqueUsers >= 3 ? "qs-tag--bad" : (g.uniqueUsers >= 2 ? "qs-tag--warn" : "qs-tag--ok")}">${g.uniqueUsers} 个账号</span>
        <div class="dev-meta-line">${escapeHtml((g.usernames || []).join("、"))}</div>
      </td>
      <td data-label="成功 / 失败 / 设备">
        <span class="qs-tag qs-tag--ok">成功 ${g.successCount}</span>
        <span class="qs-tag ${g.failCount ? "qs-tag--bad" : ""}">失败 ${g.failCount}</span>
        <span class="qs-tag">${g.uniqueDevices} 台设备</span>
      </td>
      <td data-label="最近活跃" class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(g.lastAt) || "-")}</td>
      <td data-label="操作">
        <div class="row-gap" style="gap:4px;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ll-filter-ip" data-ip="${escapeHtml(g.ip)}">看明细</button>
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ll-ban" data-ip="${escapeHtml(g.ip)}">封禁 IP</button>
        </div>
      </td>
    </tr>
  `).join("");
};

const exportLogsCsv = (logs) => {
  if (!logs.length) return showToast("当前没有可导出的登录记录", "bad");
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["登录时间", "用户名", "昵称", "角色", "状态", "风险标记", "IP", "协议", "网络性质", "归属地", "机型", "操作系统", "浏览器", "设备ID", "说明"];
  const rows = logs.map((l) => [
    formatShanghaiDateTime(l.createdAt), l.username, l.nickname, l.role, l.status,
    (l.riskFlags || []).join("|"), l.ip, l.ipVersion, l.netType, l.location,
    l.deviceModel, l.osDetail, l.browserDetail, l.deviceId, l.reason
  ].map(esc).join(","));
  const blob = new Blob([`\uFEFF${[head.map(esc).join(","), ...rows].join("\n")}\n`], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "quizsprint-login-logs.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  showToast(`已导出 ${logs.length} 条登录轨迹`, "ok");
};

const exportAggCsv = (groups) => {
  if (!groups.length) return showToast("当前没有可导出的聚合数据", "bad");
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["IP", "协议", "网络性质", "归属地", "关联账号数", "账号列表", "成功", "失败", "设备数", "最近活跃"];
  const rows = groups.map((g) => [
    g.ip, g.ipVersion, g.netType, g.location, g.uniqueUsers, (g.usernames || []).join("|"),
    g.successCount, g.failCount, g.uniqueDevices, formatShanghaiDateTime(g.lastAt)
  ].map(esc).join(","));
  const blob = new Blob([`\uFEFF${[head.map(esc).join(","), ...rows].join("\n")}\n`], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "quizsprint-ip-aggregate.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  showToast(`已导出 ${groups.length} 条 IP 聚合记录`, "ok");
};

/** 挂载管理后台「登录轨迹与 IP 日志」面板（含深度设备画像、风险标红、按 IP 聚合与一键补查） */
export const mountLoginLogsPanel = async (host, { signal } = {}) => {
  if (!host) return;
  host.innerHTML = `
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;margin-bottom:10px;">
      <div class="row-gap" style="flex-wrap:wrap;gap:8px;">
        <div class="qs-seg">
          <button type="button" class="qs-seg-btn is-active js-ll-mode" data-mode="detail">明细轨迹</button>
          <button type="button" class="qs-seg-btn js-ll-mode" data-mode="agg">按 IP 聚合排查</button>
        </div>
        <div id="ll-stats" class="row-gap" style="gap:5px;flex-wrap:wrap;"></div>
      </div>
      <div class="row-gap" style="flex-wrap:wrap;gap:6px;">
        <select id="ll-status" class="manage-select-sm js-ll-detail-only">
          <option value="">全部状态</option>
          <option value="success">仅登录成功</option>
          <option value="failed">仅登录失败</option>
        </select>
        <label class="sec-check-chip js-ll-detail-only"><input id="ll-risk" type="checkbox"><span>仅看风险异常</span></label>
        <input id="ll-kw" class="js-ll-detail-only" type="search" placeholder="筛选账号 / IP / 地区 / 机型..." style="flex:1;min-width:170px;height:32px;padding:0 10px;font-size:0.8125rem;">
        <button type="button" id="ll-backfill" class="qs-btn qs-btn--ghost qs-btn--sm" title="重新查询停留在“公网 IP”的历史记录">补查归属地</button>
        <button type="button" id="ll-export" class="qs-btn qs-btn--ghost qs-btn--sm">导出 CSV</button>
        <button type="button" id="ll-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
        <button type="button" id="ll-clear" class="qs-btn qs-btn--danger-ghost qs-btn--sm">清空日志</button>
      </div>
    </div>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table" style="margin-top:0;">
        <thead id="ll-thead"><tr><th>登录时间</th><th>账号与角色</th><th>状态与风险</th><th>IP 与网络</th><th>归属地 / 运营商</th><th>设备 / 系统 / 环境</th></tr></thead>
        <tbody id="ll-tbody"><tr><td colspan="6" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  let mode = "detail";
  let lastLogs = [];
  let lastGroups = [];
  const statusSel = host.querySelector("#ll-status");
  const riskChk = host.querySelector("#ll-risk");
  const kwInput = host.querySelector("#ll-kw");
  const thead = host.querySelector("#ll-thead");
  const tbody = host.querySelector("#ll-tbody");
  const statsEl = host.querySelector("#ll-stats");
  const syncModeUi = () => { host.querySelectorAll(".js-ll-detail-only").forEach((el) => { el.hidden = mode !== "detail"; }); };

  const reload = async (fresh = false) => {
    syncModeUi();
    try {
      if (mode === "agg") {
        thead.innerHTML = "<tr><th>IP 与网络</th><th>归属地 / 运营商</th><th>关联账号</th><th>统计</th><th>最近活跃</th><th>操作</th></tr>";
        const res = await apiRequest("/api/admin/login-logs/aggregate", { fresh: true });
        if (signal?.aborted) return;
        const groups = res.groups || [];
        lastGroups = groups;
        const multiCnt = groups.filter((g) => g.uniqueUsers >= 2).length;
        statsEl.innerHTML = `<span class="qs-tag">独立 IP ${groups.length}</span><span class="qs-tag ${multiCnt ? "qs-tag--warn" : ""}">同 IP 多号 ${multiCnt}</span>`;
        tbody.innerHTML = renderAggRowsHtml(groups);
        return;
      }
      thead.innerHTML = "<tr><th>登录时间</th><th>账号与角色</th><th>状态与风险</th><th>IP 与网络</th><th>归属地 / 运营商</th><th>设备 / 系统 / 环境</th></tr>";
      const url = `/api/admin/login-logs?status=${encodeURIComponent(statusSel.value)}&riskOnly=${riskChk.checked ? "1" : "0"}&q=${encodeURIComponent(kwInput.value.trim())}&limit=180`;
      const res = await apiRequest(url, { fresh: Boolean(fresh) });
      if (signal?.aborted) return;
      const logs = res.logs || [];
      lastLogs = logs;
      const okCnt = logs.filter((l) => l.status === "success").length;
      const failCnt = logs.length - okCnt;
      const riskCnt = logs.filter((l) => (l.riskFlags || []).length > 0).length;
      const uniqIps = new Set(logs.map((l) => l.ip).filter(Boolean)).size;
      statsEl.innerHTML = `
        <span class="qs-tag">记录 ${logs.length}</span>
        <span class="qs-tag qs-tag--ok">成功 ${okCnt}</span>
        <span class="qs-tag ${failCnt ? "qs-tag--bad" : ""}">失败 ${failCnt}</span>
        ${riskCnt ? `<span class="qs-tag qs-tag--bad">风险 ${riskCnt}</span>` : ""}
        <span class="qs-tag">独立 IP ${uniqIps}</span>
      `;
      tbody.innerHTML = renderDetailRowsHtml(logs);
    } catch (err) {
      if (!signal?.aborted) showToast(err.message, "bad");
    }
  };

  host.querySelectorAll(".js-ll-mode").forEach((btn) => btn.addEventListener("click", () => {
    mode = btn.dataset.mode;
    host.querySelectorAll(".js-ll-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === mode));
    reload(true);
  }));

  tbody.addEventListener("click", (e) => {
    const banBtn = e.target.closest(".js-ll-ban");
    if (banBtn) return quickBanIpDialog(banBtn.dataset.ip, () => reload(true));
    const filtBtn = e.target.closest(".js-ll-filter-ip");
    if (filtBtn) {
      mode = "detail";
      host.querySelectorAll(".js-ll-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === "detail"));
      kwInput.value = filtBtn.dataset.ip;
      reload(true);
    }
  });

  let timer = null;
  signal?.addEventListener("abort", () => clearTimeout(timer), { once: true });
  statusSel.addEventListener("change", () => reload(true));
  riskChk.addEventListener("change", () => reload(true));
  kwInput.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => reload(true), 220); });
  host.querySelector("#ll-refresh").addEventListener("click", () => reload(true));
  host.querySelector("#ll-export").addEventListener("click", () => (mode === "agg" ? exportAggCsv(lastGroups) : exportLogsCsv(lastLogs)));
  host.querySelector("#ll-backfill").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = "补查中...";
    try {
      const res = await apiRequest("/api/admin/login-logs/backfill", { method: "POST" });
      showToast(res.msg || "补查完成", "ok");
      await reload(true);
    } catch (err) { showToast(err.message, "bad"); }
    finally { btn.disabled = false; btn.textContent = "补查归属地"; }
  });
  host.querySelector("#ll-clear").addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "清空登录日志", message: "确定清空全部历史登录轨迹与 IP 记录吗？", confirmText: "确认清空", danger: true });
    if (!ok) return;
    try {
      await apiRequest("/api/admin/login-logs", { method: "DELETE" });
      showToast("已清空登录轨迹日志", "ok");
      await reload(true);
    } catch (err) { showToast(err.message, "bad"); }
  });
  await reload(true);
};
