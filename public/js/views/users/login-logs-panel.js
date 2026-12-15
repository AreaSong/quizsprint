import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime, shanghaiNowParts } from "../../core/shanghai-time.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { bindActionMenus, renderActionMenuHtml } from "../../ui/menu.js";
import { attachSearchSuggest } from "../../ui/search-suggest.js";
import { formatDetailedDeviceHtml, quickBanIpDialog, renderDeviceGovBadgeHtml, renderEnhancedLogExpandRowHtml, renderNetPillHtml, renderProfileBadgeHtml, renderRiskPillsHtml } from "./device-profile-helpers.js";
export { formatDetailedDeviceHtml, quickBanIpDialog, renderNetPillHtml, renderRiskPillsHtml };
import { openSecurityRelationModal } from "./security-relation-modal.js";
import { copyAiPromptForRecord, openDeviceProfileLibraryModal, openImportProfileModal, openProfileReportForRecord, runBuiltinAiIdentify, syncProfileSignatureForRecord } from "./device-profile-modal.js";
import { dedupeUnprofiledLogs, openBatchIdentifyModal } from "./device-profile-batch-modal.js";
import { openCurrentClientTelemetryModal, openHardwareInspectorModal } from "./device-hardware-modal.js";
import { attachDeviceProfileHoverCard } from "./device-profile-report-modal.js";
import { renderDeviceAggRowsHtml, renderIpAggRowsHtml } from "./login-logs-agg.js";
import { buildLoginLogSuggestItems } from "./security-search-helpers.js";

const formatCompactDevice = (item) => {
  const parts = [item.deviceModel, item.osDetail, item.browserDetail].filter(Boolean);
  return parts.length ? parts.join(" · ") : (item.device || "-");
};

const renderDetailRowsHtml = (logs, expandedId) => {
  if (!logs.length) return '<tr><td colspan="6" class="muted-text">暂无匹配的登录记录</td></tr>';
  return logs.map((l) => {
    const isFail = l.status !== "success";
    const hasRisk = (l.riskFlags || []).length > 0;
    const isOpen = expandedId === l.id;
    const rowCls = ["ll-row", isFail ? "is-fail" : (hasRisk ? "is-risk" : ""), isOpen ? "is-open" : ""].filter(Boolean).join(" ");
    const badgeHtml = renderProfileBadgeHtml(l, { clickable: true, compact: true });
    const shortEnv = [l.osDetail, l.browserDetail].filter(Boolean).join(" · ") || formatCompactDevice(l);
    return `
      <tr class="${rowCls}" data-lid="${escapeHtml(l.id)}">
        <td data-label="登录时间" class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(l.createdAt) || "-")}</td>
        <td data-label="账号与角色">
          <button type="button" class="ll-pick-link js-ll-pick" data-q="${escapeHtml(l.username || "")}" title="点击钻取此账号登录记录"><code>${escapeHtml(l.username || "-")}</code></button>
          ${l.nickname ? `<span class="muted-text" style="margin-left:4px;">(${escapeHtml(l.nickname)})</span>` : ""}
          ${l.role === "admin" ? '<span class="qs-tag qs-tag--warn" style="margin-left:4px;">管理</span>' : ""}
        </td>
        <td data-label="状态与风险">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <span class="qs-tag ${isFail ? "qs-tag--bad" : "qs-tag--ok"}">${isFail ? "失败" : "成功"}</span>
            ${renderRiskPillsHtml(l.riskFlags)}
          </div>
          ${l.reason ? `<div class="dev-meta-line">${escapeHtml(l.reason)}</div>` : ""}
        </td>
        <td data-label="IP 与网络">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <button type="button" class="ll-pick-link js-ll-pick" data-q="${escapeHtml(l.ip || "")}" title="点击钻取此 IP 登录记录"><code>${escapeHtml(l.ip || "-")}</code></button>
            ${renderNetPillHtml(l.netType, l.ipVersion, l.ip)}
          </div>
        </td>
        <td data-label="归属地 / 运营商">${escapeHtml(l.location || "未知")}</td>
        <td data-label="终端环境">
          <div class="dp-dev-cell">
            ${badgeHtml
              ? `${badgeHtml}${renderDeviceGovBadgeHtml(l.deviceGovernance)}<span class="dp-dev-sub muted-text" title="${escapeHtml(formatCompactDevice(l))}">${escapeHtml(shortEnv)}</span>`
              : `${renderDeviceGovBadgeHtml(l.deviceGovernance)}<span class="dp-dev-main" title="${escapeHtml(formatCompactDevice(l))}">${escapeHtml(formatCompactDevice(l))}</span>`}
            <span class="ll-expand-chev muted-text" style="flex-shrink:0;" aria-hidden="true">${isOpen ? "▾" : "▸"}</span>
          </div>
        </td>
      </tr>
      ${isOpen ? renderEnhancedLogExpandRowHtml(l) : ""}
    `;
  }).join("");
};

const downloadCsv = (filenamePrefix, head, rows, okMsg) => {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const { date, time } = shanghaiNowParts();
  const stamp = `${date}-${time.replace(/:/g, "")}`;
  const content = [head.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
  const blob = new Blob([`\uFEFF${content}\n`], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${filenamePrefix}-${stamp}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  showToast(okMsg, "ok");
};

/** 挂载「登录轨迹与 IP 日志」面板（可点击快筛、时间范围、IP 聚合搜索、行内钻取与完整环境展开） */
export const mountLoginLogsPanel = async (host, { signal, preset = "" } = {}) => {
  if (!host) return;
  const savedMode = storageGet("qs_sec_logs_mode");
  let mode = preset === "high_risk_dev"
    ? "dev"
    : ((preset === "risk24" || preset === "unprof24") ? "detail" : (savedMode === "agg" || savedMode === "dev" ? savedMode : "detail"));
  host.innerHTML = `
    <div class="ll-toolbar">
      <div class="row-gap" style="flex-wrap:wrap;gap:8px;">
        <div class="qs-seg">
          <button type="button" class="qs-seg-btn ${mode === "detail" ? "is-active" : ""} js-ll-mode" data-mode="detail">明细轨迹</button>
          <button type="button" class="qs-seg-btn ${mode === "agg" ? "is-active" : ""} js-ll-mode" data-mode="agg">按 IP 聚合</button>
          <button type="button" class="qs-seg-btn ${mode === "dev" ? "is-active" : ""} js-ll-mode" data-mode="dev">按设备聚合</button>
        </div>
        <div id="ll-stats" class="row-gap" style="gap:5px;flex-wrap:wrap;"></div>
      </div>
      <div class="row-gap" style="flex-wrap:wrap;gap:6px;">
        <select id="ll-agg-sort" class="manage-select-sm js-ll-agg-only" aria-label="IP 聚合排序方式" hidden>
          <option value="users">按关联账号数</option>
          <option value="fails">按失败次数</option>
          <option value="recent">按最近活跃</option>
        </select>
        <select id="ll-hours" class="manage-select-sm" aria-label="按时间范围筛选">
          <option value="0">全部时间</option>
          <option value="24">近 24 小时</option>
          <option value="168">近 7 天</option>
          <option value="720">近 30 天</option>
        </select>
        <input id="ll-kw" type="search" placeholder="搜账号 / IP / 机型 / GPU…" style="min-width:215px;height:32px;font-size:0.8125rem;">
        <button type="button" id="ll-batch-btn" class="qs-btn qs-btn--secondary qs-btn--sm" title="按硬件签名去重，一键复制全部未建档设备给 AI 并批量建档">批量研判</button>
        <button type="button" id="ll-reset" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>重置筛选</button>
        <button type="button" id="ll-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
        ${renderActionMenuHtml({
          id: "ll-more",
          label: "更多",
          buttonClass: "qs-btn qs-btn--ghost qs-btn--sm",
          items: [
            { value: "self_probe", label: "查看本机实时采样指纹" },
            { value: "batch", label: "批量研判未建档设备" },
            { value: "profiles", label: "管理已建档机型库" },
            { value: "backfill", label: "补查未知 IP 归属地" },
            { value: "export", label: "导出当前列表 CSV" },
            { value: "clear", label: "清空历史登录日志", danger: true }
          ]
        })}
      </div>
    </div>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table ll-fixed-table" style="margin-top:0;">
        <thead id="ll-thead"><tr><th style="width:162px;">登录时间</th><th style="width:18%;">账号与角色</th><th style="width:17%;">状态与风险</th><th style="width:18%;">IP 与网络</th><th style="width:13%;">归属地 / 运营商</th><th>终端环境（点行展开）</th></tr></thead>
        <tbody id="ll-tbody"><tr><td colspan="6" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  let detailFilter = preset === "risk24" ? "risk" : (preset === "unprof24" ? "unprofiled" : "all"); // all | success | failed | risk | unprofiled | profiled
  let aggFilter = "all"; // all | multi | fail | unprofiled
  let expandedId = "";
  let allDetailLogs = [];
  let visibleLogs = [];
  let lastGroups = [];
  let visibleGroups = [];

  const aggSortSel = host.querySelector("#ll-agg-sort");
  const hoursSel = host.querySelector("#ll-hours");
  if (preset === "risk24" || preset === "unprof24") hoursSel.value = "24";
  const kwInput = host.querySelector("#ll-kw");
  const batchBtn = host.querySelector("#ll-batch-btn");
  const resetBtn = host.querySelector("#ll-reset");
  const thead = host.querySelector("#ll-thead");
  const tbody = host.querySelector("#ll-tbody");
  const statsEl = host.querySelector("#ll-stats");
  let kwSuggest = null;

  attachDeviceProfileHoverCard(tbody, (key) => (
    allDetailLogs.find((x) => x.id === key || x.deviceId === key)
    || lastGroups.find((x) => x.id === key || x.deviceId === key)
  ), { signal });

  const syncControls = () => {
    host.querySelectorAll(".js-ll-detail-only").forEach((el) => { el.hidden = mode !== "detail"; });
    host.querySelectorAll(".js-ll-agg-only").forEach((el) => { el.hidden = mode === "detail"; });
    if (batchBtn) batchBtn.hidden = mode === "agg";
    resetBtn.hidden = !(kwInput.value.trim() || hoursSel.value !== "0" || detailFilter !== "all" || aggFilter !== "all");
    kwSuggest?.syncClear();
  };

  const renderDetailLocal = () => {
    const okCnt = allDetailLogs.filter((l) => l.status === "success").length;
    const failCnt = allDetailLogs.length - okCnt;
    const riskCnt = allDetailLogs.filter((l) => (l.riskFlags || []).length > 0).length;
    const unprofCnt = allDetailLogs.filter((l) => !l.deviceProfile).length;
    const profCnt = allDetailLogs.length - unprofCnt;
    const uniqUnprofDevs = dedupeUnprofiledLogs(allDetailLogs).length;
    if (batchBtn) {
      batchBtn.textContent = uniqUnprofDevs ? `批量研判 (${uniqUnprofDevs}台)` : "批量研判";
    }
    const uniqIps = new Set(allDetailLogs.map((l) => l.ip).filter(Boolean)).size;
    visibleLogs = allDetailLogs.filter((l) => {
      if (detailFilter === "success") return l.status === "success";
      if (detailFilter === "failed") return l.status !== "success";
      if (detailFilter === "risk") return (l.riskFlags || []).length > 0;
      if (detailFilter === "unprofiled") return !l.deviceProfile;
      if (detailFilter === "profiled") return Boolean(l.deviceProfile);
      return true;
    });
    if (expandedId && !visibleLogs.some((l) => l.id === expandedId)) expandedId = "";
    statsEl.innerHTML = `
      <button type="button" class="ll-stat-btn ${detailFilter === "all" ? "is-active" : ""}" data-df="all">全部 ${allDetailLogs.length}</button>
      <button type="button" class="ll-stat-btn is-ok ${detailFilter === "success" ? "is-active" : ""}" data-df="success">成功 ${okCnt}</button>
      <button type="button" class="ll-stat-btn ${failCnt ? "is-bad" : ""} ${detailFilter === "failed" ? "is-active" : ""}" data-df="failed">失败 ${failCnt}</button>
      <button type="button" class="ll-stat-btn ${riskCnt ? "is-warn" : ""} ${detailFilter === "risk" ? "is-active" : ""}" data-df="risk">风险 ${riskCnt}</button>
      <button type="button" class="ll-stat-btn ${unprofCnt ? "is-warn" : ""} ${detailFilter === "unprofiled" ? "is-active" : ""}" data-df="unprofiled" title="筛选尚未查询建档的主机设备（不含同硬件精确复用）">未建档 ${unprofCnt}</button>
      <button type="button" class="ll-stat-btn is-ok ${detailFilter === "profiled" ? "is-active" : ""}" data-df="profiled">已建档 ${profCnt}</button>
      <span class="qs-tag">独立 IP ${uniqIps}</span>
    `;
    tbody.innerHTML = renderDetailRowsHtml(visibleLogs, expandedId);
    syncControls();
  };

  const renderAggLocal = () => {
    const q = kwInput.value.trim().toLowerCase();
    const sortBy = aggSortSel?.value || "users";
    const isDev = mode === "dev";
    visibleGroups = lastGroups.filter((g) => {
      if (aggFilter === "multi" && g.uniqueUsers < 2) return false;
      if (aggFilter === "fail" && !g.failCount) return false;
      if (isDev && aggFilter === "unprofiled" && g.deviceProfile) return false;
      if (!q) return true;
      const hay = isDev
        ? `${g.deviceId} ${g.hardwareHash || ""} ${g.deviceProfile?.primaryModel || ""} ${g.deviceModel || ""} ${g.osDetail || ""} ${g.location || ""} ${(g.usernames || []).join(" ")} ${(g.ips || []).join(" ")}`
        : `${g.ip} ${g.location || ""} ${(g.usernames || []).join(" ")}`;
      return hay.toLowerCase().includes(q);
    }).sort((a, b) => {
      if (isDev) {
        const ra = a.deviceGovernance?.trustLevel === "high_risk" ? 1 : 0;
        const rb = b.deviceGovernance?.trustLevel === "high_risk" ? 1 : 0;
        if (rb !== ra) return rb - ra;
      }
      if (sortBy === "fails") return (b.failCount - a.failCount) || (b.uniqueUsers - a.uniqueUsers) || (b.total - a.total);
      if (sortBy === "recent") return String(b.lastAt || "").localeCompare(String(a.lastAt || ""));
      return (b.uniqueUsers - a.uniqueUsers) || (b.failCount - a.failCount) || (b.total - a.total);
    });
    const multiCnt = lastGroups.filter((g) => g.uniqueUsers >= 2).length;
    const failCnt = lastGroups.filter((g) => g.failCount > 0).length;
    const unprofDevCnt = isDev ? lastGroups.filter((g) => !g.deviceProfile).length : 0;
    if (isDev && batchBtn) {
      const uniq = dedupeUnprofiledLogs(lastGroups).length;
      batchBtn.textContent = uniq ? `批量研判 (${uniq}台)` : "批量研判";
    }
    statsEl.innerHTML = `
      <button type="button" class="ll-stat-btn ${aggFilter === "all" ? "is-active" : ""}" data-af="all">${isDev ? "独立设备" : "独立 IP"} ${lastGroups.length}</button>
      <button type="button" class="ll-stat-btn ${multiCnt ? "is-warn" : ""} ${aggFilter === "multi" ? "is-active" : ""}" data-af="multi">${isDev ? "同设备多号" : "同 IP 多号"} ${multiCnt}</button>
      <button type="button" class="ll-stat-btn ${failCnt ? "is-bad" : ""} ${aggFilter === "fail" ? "is-active" : ""}" data-af="fail">含失败 ${failCnt}</button>
      ${isDev ? `<button type="button" class="ll-stat-btn ${unprofDevCnt ? "is-warn" : ""} ${aggFilter === "unprofiled" ? "is-active" : ""}" data-af="unprofiled">未建档 ${unprofDevCnt}</button>` : ""}
    `;
    tbody.innerHTML = isDev ? renderDeviceAggRowsHtml(visibleGroups) : renderIpAggRowsHtml(visibleGroups);
    syncControls();
  };

  const reload = async (fresh = false) => {
    syncControls();
    try {
      if (mode === "agg" || mode === "dev") {
        thead.innerHTML = mode === "dev"
          ? '<tr><th style="width:18%;">设备指纹</th><th style="width:23%;">已建档机型 / 环境</th><th style="width:18%;">关联账号</th><th style="width:16%;">统计</th><th style="width:142px;">最近活跃</th><th style="width:148px;">操作</th></tr>'
          : '<tr><th style="width:20%;">IP 与网络</th><th style="width:15%;">归属地 / 运营商</th><th style="width:20%;">关联账号</th><th style="width:20%;">统计</th><th style="width:155px;">最近活跃</th><th style="width:140px;">操作</th></tr>';
        const ep = mode === "dev" ? "/api/admin/login-logs/aggregate-devices" : "/api/admin/login-logs/aggregate";
        const res = await apiRequest(`${ep}?hours=${encodeURIComponent(hoursSel.value)}`, { fresh: true, signal });
        if (signal?.aborted) return;
        lastGroups = res.groups || [];
        renderAggLocal();
        return;
      }
      thead.innerHTML = '<tr><th style="width:162px;">登录时间</th><th style="width:18%;">账号与角色</th><th style="width:17%;">状态与风险</th><th style="width:18%;">IP 与网络</th><th style="width:13%;">归属地 / 运营商</th><th>终端环境（点行展开）</th></tr>';
      const url = `/api/admin/login-logs?hours=${encodeURIComponent(hoursSel.value)}&q=${encodeURIComponent(kwInput.value.trim())}&limit=300`;
      const res = await apiRequest(url, { fresh: Boolean(fresh), signal });
      if (signal?.aborted) return;
      allDetailLogs = res.logs || [];
      renderDetailLocal();
    } catch (err) {
      if (!signal?.aborted) showToast(err.message, "bad");
    }
  };

  host.querySelectorAll(".js-ll-mode").forEach((btn) => btn.addEventListener("click", () => {
    mode = btn.dataset.mode;
    storageSet("qs_sec_logs_mode", mode);
    host.querySelectorAll(".js-ll-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === mode));
    reload(true);
  }, { signal }));

  statsEl.addEventListener("click", (e) => {
    const dfBtn = e.target.closest("[data-df]");
    if (dfBtn) { detailFilter = dfBtn.dataset.df; renderDetailLocal(); return; }
    const afBtn = e.target.closest("[data-af]");
    if (afBtn) { aggFilter = afBtn.dataset.af; renderAggLocal(); }
  }, { signal });

  const confirmDeleteProfile = async (devId) => {
    const ok = await openConfirmDialog({ title: "删除机型档案", message: `确定删除设备 ${devId} 的机型档案吗？`, confirmText: "确认删除", danger: true });
    if (!ok || signal?.aborted) return false;
    try {
      await apiRequest(`/api/admin/device-profiles/${encodeURIComponent(devId)}`, { method: "DELETE", signal });
      if (!signal?.aborted) { showToast("已删除该设备机型档案", "ok"); await reload(true); }
      return true;
    } catch (err) {
      if (!signal?.aborted) showToast(err.message, "bad");
      return false;
    }
  };

  const findRowTarget = (id, key = "") => (
    allDetailLogs.find((x) => x.id === id || (key && x.deviceId === key))
    || lastGroups.find((x) => x.id === id || (key && x.deviceId === key))
  );

  tbody.addEventListener("click", async (e) => {
    const relBtn = e.target.closest(".js-srel-open");
    if (relBtn) {
      e.stopPropagation();
      openSecurityRelationModal({
        type: relBtn.dataset.type || "device",
        value: relBtn.dataset.val || "",
        onChanged: () => reload(true)
      });
      return;
    }
    const hwBtn = e.target.closest(".js-dp-hw");
    if (hwBtn) {
      e.stopPropagation();
      const target = findRowTarget(hwBtn.dataset.lid);
      if (target) {
        openHardwareInspectorModal(target, {
          onCopy: (item) => copyAiPromptForRecord(item),
          onImport: (item) => openImportProfileModal(item, { onSaved: () => reload(true) }),
          onAi: (item) => runBuiltinAiIdentify(item, { onSaved: () => reload(true) })
        });
      }
      return;
    }
    const viewBtn = e.target.closest(".js-dp-view");
    if (viewBtn) {
      e.stopPropagation();
      const target = findRowTarget(viewBtn.dataset.lid, viewBtn.dataset.dpTipKey);
      if (target) openProfileReportForRecord(target, { onChanged: () => reload(true), signal });
      return;
    }
    const syncBtn = e.target.closest(".js-dp-sync");
    if (syncBtn) {
      e.stopPropagation();
      const target = findRowTarget(syncBtn.dataset.lid);
      if (target) await syncProfileSignatureForRecord(target, { onChanged: () => reload(true), signal });
      return;
    }
    const copyBtn = e.target.closest(".js-dp-copy");
    if (copyBtn) {
      e.stopPropagation();
      const target = findRowTarget(copyBtn.dataset.lid);
      if (target) await copyAiPromptForRecord(target);
      return;
    }
    const importBtn = e.target.closest(".js-dp-import");
    if (importBtn) {
      e.stopPropagation();
      const target = findRowTarget(importBtn.dataset.lid);
      if (target) openImportProfileModal(target, { onSaved: () => reload(true) });
      return;
    }
    const aiBtn = e.target.closest(".js-dp-ai");
    if (aiBtn) {
      e.stopPropagation();
      const target = findRowTarget(aiBtn.dataset.lid);
      if (target) await runBuiltinAiIdentify(target, { onSaved: () => reload(true) });
      return;
    }
    const delProfBtn = e.target.closest(".js-dp-delete");
    if (delProfBtn) {
      e.stopPropagation();
      await confirmDeleteProfile(delProfBtn.dataset.devid);
      return;
    }
    const banBtn = e.target.closest(".js-ll-ban");
    if (banBtn) { e.stopPropagation(); return quickBanIpDialog(banBtn.dataset.ip, () => reload(true)); }
    const filtBtn = e.target.closest(".js-ll-filter-ip");
    if (filtBtn) {
      mode = "detail"; detailFilter = "all";
      storageSet("qs_sec_logs_mode", mode);
      host.querySelectorAll(".js-ll-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === "detail"));
      kwInput.value = filtBtn.dataset.ip || "";
      reload(true);
      return;
    }
    const pickBtn = e.target.closest(".js-ll-pick");
    if (pickBtn) { e.stopPropagation(); kwInput.value = pickBtn.dataset.q || ""; reload(true); return; }
    if (mode !== "detail") return;
    const row = e.target.closest("tr[data-lid]");
    if (row) {
      const id = row.dataset.lid;
      expandedId = expandedId === id ? "" : id;
      tbody.innerHTML = renderDetailRowsHtml(visibleLogs, expandedId);
    }
  }, { signal });

  let timer = null;
  signal?.addEventListener("abort", () => clearTimeout(timer), { once: true });
  aggSortSel?.addEventListener("change", renderAggLocal, { signal });
  hoursSel.addEventListener("change", () => reload(true), { signal });
  const applyKwNow = () => { clearTimeout(timer); mode !== "detail" ? renderAggLocal() : reload(true); };
  kwSuggest = attachSearchSuggest(kwInput, {
    getItems: () => buildLoginLogSuggestItems({ mode, logs: allDetailLogs, groups: lastGroups }),
    onSelect: applyKwNow,
    onClear: applyKwNow,
    emptyTitle: "登录账号 / 机型 / IP 快捷筛选",
    defaultHint: "回车筛选",
    signal
  });
  kwInput.addEventListener("input", () => {
    clearTimeout(timer);
    if (mode !== "detail") { renderAggLocal(); return; }
    timer = setTimeout(() => reload(true), 220);
  }, { signal });
  kwInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && kwInput.value) { e.preventDefault(); kwInput.value = ""; kwSuggest?.syncClear(); applyKwNow(); }
  }, { signal });
  resetBtn.addEventListener("click", () => {
    kwInput.value = ""; kwSuggest?.syncClear(); detailFilter = "all"; aggFilter = "all"; hoursSel.value = "0";
    applyKwNow();
  }, { signal });
  batchBtn?.addEventListener("click", () => openBatchIdentifyModal(mode === "dev" ? lastGroups : allDetailLogs, { onSaved: () => reload(true) }), { signal });
  host.querySelector("#ll-refresh").addEventListener("click", () => reload(true), { signal });

  bindActionMenus(host, {
    signal,
    onSelect: async ({ value }) => {
      if (value === "self_probe") {
        await openCurrentClientTelemetryModal({
          signal,
          onCopy: (item) => copyAiPromptForRecord(item)
        });
        return;
      }
      if (value === "batch") {
        openBatchIdentifyModal(mode === "dev" ? lastGroups : allDetailLogs, { onSaved: () => reload(true) });
        return;
      }
      if (value === "profiles") {
        await openDeviceProfileLibraryModal({
          onChanged: () => reload(true),
          onPickDevice: (devId) => {
            mode = "detail"; detailFilter = "all";
            storageSet("qs_sec_logs_mode", mode);
            host.querySelectorAll(".js-ll-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === "detail"));
            kwInput.value = devId || "";
            reload(true);
          }
        });
        return;
      }
      if (value === "backfill") {
        try {
          const res = await apiRequest("/api/admin/login-logs/backfill", { method: "POST", signal });
          if (!signal?.aborted) { showToast(res.msg || "补查完成", "ok"); await reload(true); }
        } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
        return;
      }
      if (value === "export") {
        if (mode === "agg" || mode === "dev") {
          if (!visibleGroups.length) return showToast("当前没有可导出的聚合数据", "bad");
          if (mode === "dev") {
            return downloadCsv(
              "quizsprint-device-aggregate",
              ["设备指纹", "硬件签名", "已建档机型", "治理标签", "系统环境", "关联账号数", "账号列表", "成功", "失败", "IP数", "最近活跃"],
              visibleGroups.map((g) => [g.deviceId, g.hardwareHash || "", g.deviceProfile?.primaryModel || "未建档", g.deviceGovernance?.trustLevel || "normal", [g.deviceModel, g.osDetail, g.browserDetail].filter(Boolean).join(" / "), g.uniqueUsers, (g.usernames || []).join("|"), g.successCount, g.failCount, g.uniqueIps, formatShanghaiDateTime(g.lastAt)]),
              `已导出 ${visibleGroups.length} 条设备聚合记录`
            );
          }
          return downloadCsv(
            "quizsprint-ip-aggregate",
            ["IP", "协议", "网络性质", "归属地", "关联账号数", "账号列表", "成功", "失败", "设备数", "最近活跃"],
            visibleGroups.map((g) => [g.ip, g.ipVersion, g.netType, g.location, g.uniqueUsers, (g.usernames || []).join("|"), g.successCount, g.failCount, g.uniqueDevices, formatShanghaiDateTime(g.lastAt)]),
            `已导出 ${visibleGroups.length} 条 IP 聚合记录`
          );
        }
        if (!visibleLogs.length) return showToast("当前没有可导出的登录记录", "bad");
        return downloadCsv(
          "quizsprint-login-logs",
          ["登录时间", "用户名", "昵称", "角色", "状态", "风险标记", "IP", "协议", "网络性质", "归属地", "已建档机型", "建档匹配", "机型记录时间", "系统机型", "操作系统", "浏览器", "物理分辨率", "刷新率", "触控点数", "设备ID", "说明"],
          visibleLogs.map((l) => [
            formatShanghaiDateTime(l.createdAt), l.username, l.nickname, l.role, l.status,
            (l.riskFlags || []).join("|"), l.ip, l.ipVersion, l.netType, l.location,
            l.deviceProfile?.primaryModel || "",
            l.deviceProfile ? (l.deviceProfile.matchType === "exact_hardware" ? "同硬件复用" : "本机建档") : "未建档",
            l.deviceProfile?.recordedAt ? formatShanghaiDateTime(l.deviceProfile.recordedAt) : "",
            l.deviceModel, l.osDetail, l.browserDetail,
            l.hardwareDecoded?.physicalScreen || l.clientMeta?.screen || "",
            l.clientMeta?.refreshHz ? `${l.clientMeta.refreshHz}Hz` : "",
            typeof l.clientMeta?.touchPoints === "number" ? String(l.clientMeta.touchPoints) : "",
            l.deviceId, l.reason
          ]),
          `已导出 ${visibleLogs.length} 条登录轨迹`
        );
      }
      if (value === "clear") {
        const ok = await openConfirmDialog({ title: "清空登录日志", message: "确定清空全部历史登录轨迹与 IP 记录吗？", confirmText: "确认清空", danger: true });
        if (!ok || signal?.aborted) return;
        try {
          await apiRequest("/api/admin/login-logs", { method: "DELETE", signal });
          if (!signal?.aborted) { showToast("已清空登录轨迹日志", "ok"); await reload(true); }
        } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
      }
    }
  });

  await reload(true);
};
