import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { openConfirmDialog, renderSegmentedHtml } from "../../ui/index.js";

const fmtShort = (ts) => (formatShanghaiDateTime(ts) || "").slice(0, 16) || "-";
const fmtFull = (ts) => formatShanghaiDateTime(ts) || "-";

const ACT_LABELS = {
  "export.study_print": "打印/导出复习讲义 PDF",
  "export.study_md": "导出复习讲义 Markdown",
  "export.legal_pdf": "下载法务合规 PDF",
  "export.docs_print": "打印/导出使用文档 PDF",
  "export.submissions_xlsx": "导出个人成绩单 Excel",
  "export.progress_json": "导出个人学习进度备份",
  "security.2fa_enable": "开启两步验证（2FA）",
  "security.2fa_disable": "关闭两步验证（2FA）",
  "user.auth_unbind": "解绑登录验证方式",
  "session.revoke": "强制下线个人设备"
};

/** 独立子页「设备与记录」（#account?tab=devices） */
export const renderDevicesTabHtml = () => `
  <div id="acct-sec-alert" class="acct-sec-alert acct-span-full" hidden></div>
  <div class="acct-section acct-section--first acct-span-full">
    <div class="acct-hero-strip" id="acct-dev-summary" style="border-top:0;">
      <div class="acct-hero-chip">
        <span class="acct-hero-chip-lbl">当前在线设备</span>
        <strong class="acct-hero-chip-val" id="acct-sum-ses">-</strong>
      </div>
      <button type="button" class="acct-hero-chip is-btn" id="acct-sum-fail-btn" title="点击筛选登录失败记录">
        <span class="acct-hero-chip-lbl">近 30 次异常失败</span>
        <strong class="acct-hero-chip-val" id="acct-sum-fail">-</strong>
      </button>
      <div class="acct-hero-chip">
        <span class="acct-hero-chip-lbl">最近一次登录</span>
        <strong class="acct-hero-chip-val" id="acct-sum-last">-</strong>
      </div>
      <button type="button" class="acct-hero-chip is-btn" id="acct-sum-act-btn" title="点击查看导出与安全动态">
        <span class="acct-hero-chip-lbl">近期导出与安全事件</span>
        <strong class="acct-hero-chip-val" id="acct-sum-act">-</strong>
      </button>
    </div>
  </div>
  <div class="acct-section acct-span-full">
    <div class="acct-sec-head">
      <div>
        <span class="acct-group-lbl">${iconSvg("layers", 14)}<span>当前在线会话 <span id="acct-ses-count"></span></span></span>
        <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">发现陌生终端可立即强制下线，保障账号安全</div>
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <span id="acct-single-dev-tip" class="qs-tag" hidden>仅当前设备在线</span>
        <button type="button" id="acct-sec-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("rotate", 13)}<span>刷新</span></button>
        <button type="button" id="acct-revoke-others" class="qs-btn qs-btn--danger qs-btn--sm" hidden>退出其他全部设备</button>
      </div>
    </div>
    <div id="acct-ses-slot" class="muted-text" style="font-size:0.8125rem;">正在加载在线设备...</div>
  </div>
  <div class="acct-section acct-span-full">
    <div class="acct-sec-head">
      <div>
        <span class="acct-group-lbl">${iconSvg("clock", 14)}<span>账号轨迹与导出留痕</span></span>
        <div class="muted-text" style="font-size:0.75rem;margin-top:2px;" id="acct-trace-desc">保留最近 30 条登录轨迹与 20 条个人数据导出及安全变更留痕（东八区时间）</div>
      </div>
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        <div id="acct-log-filter-slot" hidden>
          ${renderSegmentedHtml({
            items: [{ value: "all", label: "全部" }, { value: "fail", label: "仅失败" }],
            activeValue: "all", dataAttr: "log-filter", ariaLabel: "登录记录筛选"
          })}
        </div>
        <div id="acct-act-filter-slot" hidden>
          ${renderSegmentedHtml({
            items: [{ value: "all", label: "全部" }, { value: "export", label: "数据导出" }, { value: "security", label: "安全变更" }],
            activeValue: "all", dataAttr: "act-filter", ariaLabel: "操作动态筛选"
          })}
        </div>
        <div id="acct-trace-tab-slot">
          ${renderSegmentedHtml({
            items: [{ value: "login", label: "登录记录" }, { value: "activity", label: "导出与安全动态" }],
            activeValue: "login", dataAttr: "trace-tab", ariaLabel: "切换记录视图"
          })}
        </div>
      </div>
    </div>
    <div id="acct-log-slot" class="muted-text" style="font-size:0.8125rem;">正在加载登录轨迹...</div>
    <div id="acct-activity-slot" class="muted-text" style="font-size:0.8125rem;" hidden>正在加载个人操作动态...</div>
  </div>
`;

const renderSessionsTableHtml = (sessions) => `
  <div class="table-wrap">
    <table class="data-table acct-sec-table mobile-card-table" style="margin-top:0;">
      <thead><tr><th>设备 / 系统</th><th>IP 与归属地</th><th style="width:136px;">首次登录</th><th style="width:136px;">最近活跃</th><th style="width:74px;">操作</th></tr></thead>
      <tbody>
        ${sessions.map((s) => `
          <tr>
            <td data-label="设备 / 系统">${escapeHtml(s.device || "常用设备")} ${s.isCurrent ? '<span class="qs-tag qs-tag--ok">当前设备</span>' : ""}</td>
            <td data-label="IP 与归属地"><code>${escapeHtml(s.ip || "-")}</code> <span class="muted-text">${escapeHtml(s.location || "未知")}</span></td>
            <td data-label="首次登录" class="muted-text" style="white-space:nowrap;" title="${escapeHtml(fmtFull(s.createdAt))}">${escapeHtml(fmtShort(s.createdAt))}</td>
            <td data-label="最近活跃" class="muted-text" style="white-space:nowrap;" title="${escapeHtml(fmtFull(s.lastSeenAt))}">${escapeHtml(fmtShort(s.lastSeenAt))}</td>
            <td data-label="操作">${s.isCurrent ? '<span class="muted-text">本机</span>' : `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-my-kick" data-sid="${escapeHtml(s.id)}">下线</button>`}</td>
          </tr>
        `).join("") || '<tr><td colspan="5" class="muted-text">暂无在线会话记录</td></tr>'}
      </tbody>
    </table>
  </div>
`;

const renderLoginLogsTableHtml = (logs, filter, expanded) => {
  const filtered = filter === "fail" ? logs.filter((l) => l.status !== "success") : logs;
  const visible = expanded ? filtered : filtered.slice(0, 8);
  const restCount = Math.max(0, filtered.length - 8);
  return `
    <div class="table-wrap">
      <table class="data-table acct-sec-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th style="width:136px;">时间</th><th style="width:62px;">状态</th><th>IP 与归属地</th><th>设备</th></tr></thead>
        <tbody>
          ${visible.map((l) => `
            <tr>
              <td data-label="时间" class="muted-text" style="white-space:nowrap;" title="${escapeHtml(fmtFull(l.createdAt))}">${escapeHtml(fmtShort(l.createdAt))}</td>
              <td data-label="状态"><span class="${l.status === "success" ? "acct-st-ok" : "acct-st-bad"}">${l.status === "success" ? "成功" : "失败"}</span></td>
              <td data-label="IP 与归属地"><code>${escapeHtml(l.ip || "-")}</code> <span class="muted-text">${escapeHtml(l.location || "")}</span></td>
              <td data-label="设备" class="muted-text">${escapeHtml(l.device || "-")}</td>
            </tr>
          `).join("") || '<tr><td colspan="4" class="muted-text">暂无匹配的登录记录</td></tr>'}
        </tbody>
      </table>
    </div>
    ${restCount > 0 ? `<div class="acct-log-more"><button type="button" id="acct-log-toggle" class="qs-btn qs-btn--ghost qs-btn--sm">${expanded ? "收起至最近 8 条" : `展开其余 ${restCount} 条（共 ${filtered.length} 条）`}</button></div>` : ""}
  `;
};

const renderActivityTableHtml = (list, filter, expanded) => {
  const filtered = filter === "export"
    ? list.filter((it) => String(it.action || "").startsWith("export."))
    : (filter === "security" ? list.filter((it) => !String(it.action || "").startsWith("export.")) : list);
  const visible = expanded ? filtered : filtered.slice(0, 8);
  const restCount = Math.max(0, filtered.length - 8);
  if (!filtered.length) return '<div class="muted-text" style="padding:10px 0;">暂无符合条件的导出或安全操作记录。</div>';
  return `
    <div class="table-wrap">
      <table class="data-table acct-sec-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th style="width:154px;">时间</th><th style="width:176px;">操作</th><th>对象与说明</th><th style="width:116px;">来源 IP</th></tr></thead>
        <tbody>
          ${visible.map((it) => `
            <tr>
              <td data-label="时间" class="muted-text" style="white-space:nowrap;">${escapeHtml(fmtFull(it.createdAt))}</td>
              <td data-label="操作"><strong>${escapeHtml(ACT_LABELS[it.action] || it.action)}</strong></td>
              <td data-label="对象与说明" class="muted-text">${escapeHtml([it.target, it.detail].filter(Boolean).join(" · ") || "-")}</td>
              <td data-label="来源 IP"><code>${escapeHtml(it.ip || "-")}</code></td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
    ${restCount > 0 ? `<div class="acct-log-more"><button type="button" id="acct-act-toggle" class="qs-btn qs-btn--ghost qs-btn--sm">${expanded ? "收起至最近 8 条" : `展开其余 ${restCount} 条（共 ${filtered.length} 条）`}</button></div>` : ""}
  `;
};

export const bindDevicesTab = (container, _user, _ctx, signal) => {
  let cachedSessions = [];
  let cachedLogs = [];
  let cachedActs = [];
  let traceTab = "login";
  let logFilter = "all";
  let actFilter = "all";
  let logsExpanded = false;
  let actsExpanded = false;

  const syncTraceUI = () => {
    container.querySelectorAll("[data-trace-tab]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.traceTab === traceTab);
    });
    container.querySelectorAll("[data-log-filter]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.logFilter === logFilter);
    });
    container.querySelectorAll("[data-act-filter]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.actFilter === actFilter);
    });
    const logSlot = container.querySelector("#acct-log-slot");
    const actSlot = container.querySelector("#acct-activity-slot");
    const logFilterSlot = container.querySelector("#acct-log-filter-slot");
    const actFilterSlot = container.querySelector("#acct-act-filter-slot");
    const hasFailed = cachedLogs.some((l) => l.status !== "success");
    if (logSlot) logSlot.hidden = traceTab !== "login";
    if (actSlot) actSlot.hidden = traceTab !== "activity";
    if (logFilterSlot) logFilterSlot.hidden = traceTab !== "login" || !hasFailed;
    if (actFilterSlot) actFilterSlot.hidden = traceTab !== "activity" || !cachedActs.length;
  };

  const renderSummary = () => {
    const failCount = cachedLogs.filter((l) => l.status !== "success").length;
    const sesEl = container.querySelector("#acct-sum-ses");
    const failEl = container.querySelector("#acct-sum-fail");
    const lastEl = container.querySelector("#acct-sum-last");
    const actEl = container.querySelector("#acct-sum-act");
    if (sesEl) sesEl.textContent = `${cachedSessions.length} 台`;
    if (failEl) {
      failEl.textContent = failCount ? `${failCount} 次` : "0 次（正常）";
      failEl.classList.toggle("acct-st-bad", failCount > 0);
    }
    if (lastEl) lastEl.textContent = cachedLogs[0] ? fmtShort(cachedLogs[0].createdAt) : "暂无记录";
    if (actEl) actEl.textContent = `${cachedActs.length} 条`;
    const loginTabBtn = container.querySelector('[data-trace-tab="login"]');
    const actTabBtn = container.querySelector('[data-trace-tab="activity"]');
    if (loginTabBtn) loginTabBtn.textContent = `登录记录 (${cachedLogs.length})`;
    if (actTabBtn) actTabBtn.textContent = `导出与安全动态 (${cachedActs.length})`;
  };

  const renderLogs = () => {
    const slot = container.querySelector("#acct-log-slot");
    if (!slot) return;
    slot.innerHTML = renderLoginLogsTableHtml(cachedLogs, logFilter, logsExpanded);
    slot.querySelector("#acct-log-toggle")?.addEventListener("click", () => {
      logsExpanded = !logsExpanded;
      renderLogs();
    }, { signal });
  };

  const renderActs = () => {
    const slot = container.querySelector("#acct-activity-slot");
    if (!slot) return;
    slot.innerHTML = renderActivityTableHtml(cachedActs, actFilter, actsExpanded);
    slot.querySelector("#acct-act-toggle")?.addEventListener("click", () => {
      actsExpanded = !actsExpanded;
      renderActs();
    }, { signal });
  };

  const renderSecurityAlert = () => {
    const alertEl = container.querySelector("#acct-sec-alert");
    if (!alertEl) return;
    const failCount = cachedLogs.filter((l) => l.status !== "success").length;
    const otherCount = cachedSessions.filter((s) => !s.isCurrent).length;
    if (!failCount && !otherCount) { alertEl.hidden = true; alertEl.innerHTML = ""; return; }
    const parts = [];
    if (failCount) parts.push(`近期检测到 ${failCount} 次登录失败尝试`);
    if (otherCount) parts.push(`当前另有 ${otherCount} 台其他设备保持在线`);
    alertEl.hidden = false;
    alertEl.innerHTML = `
      <span>${escapeHtml(parts.join("；"))}。如非本人操作，建议立即修改密码或踢下线。</span>
      ${failCount ? '<button type="button" id="acct-alert-view-fail" class="qs-btn qs-btn--ghost qs-btn--sm">查看失败记录</button>' : ""}
    `;
    alertEl.querySelector("#acct-alert-view-fail")?.addEventListener("click", () => {
      traceTab = "login";
      logFilter = "fail";
      logsExpanded = true;
      syncTraceUI();
      renderLogs();
      container.querySelector("#acct-log-slot")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, { signal });
  };

  const loadAll = async () => {
    const sesSlot = container.querySelector("#acct-ses-slot");
    const logSlot = container.querySelector("#acct-log-slot");
    const actSlot = container.querySelector("#acct-activity-slot");
    if (!sesSlot || !logSlot) return;
    try {
      const [sesRes, logRes, actRes] = await Promise.all([
        apiRequest("/api/user/sessions", { fresh: true }),
        apiRequest("/api/user/login-history", { fresh: true }),
        apiRequest("/api/user/activity-logs?limit=20", { fresh: true }).catch(() => ({ logs: [] }))
      ]);
      if (signal.aborted) return;
      cachedSessions = sesRes.sessions || [];
      cachedLogs = (logRes.logs || []).slice(0, 30);
      cachedActs = actRes.logs || [];
      const countEl = container.querySelector("#acct-ses-count");
      if (countEl) countEl.textContent = `(${cachedSessions.length})`;
      const hasOthers = cachedSessions.some((s) => !s.isCurrent);
      const revokeBtn = container.querySelector("#acct-revoke-others");
      const singleTip = container.querySelector("#acct-single-dev-tip");
      if (revokeBtn) revokeBtn.hidden = !hasOthers;
      if (singleTip) singleTip.hidden = hasOthers || !cachedSessions.length;
      sesSlot.innerHTML = renderSessionsTableHtml(cachedSessions);
      sesSlot.querySelectorAll(".js-my-kick").forEach((btn) => btn.addEventListener("click", async () => {
        try {
          await apiRequest(`/api/user/sessions/${encodeURIComponent(btn.dataset.sid)}`, { method: "DELETE" });
          if (signal.aborted) return;
          showToast("已退出该设备", "ok");
          await loadAll();
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal }));
      if (!cachedLogs.some((l) => l.status !== "success")) logFilter = "all";
      renderSummary();
      renderSecurityAlert();
      syncTraceUI();
      renderLogs();
      renderActs();
    } catch (err) {
      if (!signal.aborted) {
        sesSlot.textContent = err.message || "加载失败";
        logSlot.textContent = "";
        if (actSlot) actSlot.textContent = "";
      }
    }
  };

  container.querySelector("#acct-sec-refresh")?.addEventListener("click", async () => {
    await loadAll();
    if (!signal.aborted) showToast("已刷新在线设备、登录记录与个人动态", "ok");
  }, { signal });
  container.querySelector("#acct-revoke-others")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "退出其他设备",
      message: "确定强制退出除当前设备外的其他全部已登录会话吗？",
      confirmText: "确认退出",
      danger: true
    });
    if (!ok || signal.aborted) return;
    try {
      const res = await apiRequest("/api/user/sessions/revoke-others", { method: "POST" });
      if (signal.aborted) return;
      showToast(res.msg || "已退出其他设备", "ok");
      await loadAll();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });
  container.querySelectorAll("[data-trace-tab]").forEach((btn) => btn.addEventListener("click", () => {
    traceTab = btn.dataset.traceTab || "login";
    syncTraceUI();
  }, { signal }));
  container.querySelectorAll("[data-log-filter]").forEach((btn) => btn.addEventListener("click", () => {
    logFilter = btn.dataset.logFilter || "all";
    logsExpanded = false;
    syncTraceUI();
    renderLogs();
  }, { signal }));
  container.querySelectorAll("[data-act-filter]").forEach((btn) => btn.addEventListener("click", () => {
    actFilter = btn.dataset.actFilter || "all";
    actsExpanded = false;
    syncTraceUI();
    renderActs();
  }, { signal }));
  container.querySelector("#acct-sum-fail-btn")?.addEventListener("click", () => {
    traceTab = "login";
    if (cachedLogs.some((l) => l.status !== "success")) logFilter = "fail";
    syncTraceUI();
    renderLogs();
  }, { signal });
  container.querySelector("#acct-sum-act-btn")?.addEventListener("click", () => {
    traceTab = "activity";
    syncTraceUI();
    renderActs();
  }, { signal });

  return loadAll();
};
