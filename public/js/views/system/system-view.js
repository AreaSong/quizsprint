import { apiRequest, clearApiCache, escapeHtml, showToast } from "../../api.js";
import { buildHashForRoute } from "../../core/router-helper.js";
import { mountViewScope } from "../../core/view-host.js";
import { FALLBACK_APP_VERSION, renderVersionStageBadgeHtml } from "../../core/version-stage.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml, renderSegmentedHtml } from "../../ui/primitives.js";
import { triggerOneShotAnimation } from "../../ui/motion.js";
import { renderPaneHtml, renderTabsHtml } from "../../ui/surfaces.js";
import { mountTelemetryMonitorPanel } from "../users/telemetry-monitor-panel.js";
import { bindApiExamples, buildApiKeyCardHtml } from "./system-api-examples.js";
import { bindFeaturePolicyCard, bindSiteConfigCard, buildFeaturePolicyCardHtml, buildSiteAccessPolicyCardHtml, buildSiteConfigCardHtml } from "./system-extra-cards.js";
import { bindFeedbackInboxCard, bindServerErrorsCard, buildFeedbackInboxCardHtml, buildServerErrorsCardHtml } from "./system-feedback-card.js";
import { bindAutoBackupCard, buildAutoBackupCardHtml, buildDbManualCardHtml, buildUpdateCardHtml, formatLiveUptime } from "./system-ops-cards.js";
import { bindSystemOpsActions } from "./system-ops-actions.js";
import { bindServiceControlCard, buildServiceControlCardHtml } from "./system-service-card.js";
import { bindHostMetricsCard, buildHostMetricsCardHtml } from "./system-metrics-card.js";
import { bindBenchCard, buildBenchCardHtml } from "./system-bench-card.js";
import { bindDocsAdminView, buildDocsAdminViewHtml } from "./system-docs-card.js";

const VALID_TABS = ["service", "ops", "site", "feedback", "api"];
const TAB_TITLES = { service: "运行与性能监控", ops: "更新与灾备", site: "站点与默认策略", feedback: "反馈与工单", api: "API 集成" };

export const renderSystemView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("system");
  const notify = (...args) => { if (!signal.aborted) showToast(...args); };
  const { isAdmin, onRequireLogin, adminSubbarActions, routeParams } = ctx;

  if (!isAdmin) {
    container.innerHTML = renderPaneHtml({
      bodyHtml: renderEmptyStateHtml({
        icon: "lock",
        title: "需要超级管理员权限",
        desc: "系统更新、数据库全量灾备、全站默认策略与外部 API 密钥仅对超级管理员开放。",
        actionHtml: '<button id="sys-go-admin" class="qs-btn qs-btn--primary qs-btn--sm">管理员账号登录</button>'
      })
    });
    container.querySelector("#sys-go-admin")?.addEventListener("click", onRequireLogin, { signal });
    return;
  }

  let statusData = {};
  let uptimeAnchorMs = Date.now();
  let dbStats = {};
  let apiKey = "";
  let siteConfig = {};
  let siteMaintenance = ctx.siteInfo?.securityPublic?.maintenance || null;
  let hostMetrics = null;
  let benchState = null;
  let featurePolicy = {};
  let featureOrgOverrides = {};
  let featureOrgNames = {};
  let backupOverview = {};
  let backupUi = { showConfig: false, fmtFilter: "all", snapCollapsed: false };
  let apiRoutes = [];
  let apiUi = { mode: "curated", revealKey: false, lang: "curl", group: "all", method: "ALL", q: "", openAll: false };
  let serverErrors = [];
  let serverErrQuery = "";
  let activeSerrCtrl = null;
  let feedbackItems = [];
  let feedbackUnread = 0;
  let feedbackFilter = { status: "", kind: "", q: "" };
  let docsStats = null;
  let docsFbItems = [];
  let docsFbFilter = { status: "", q: "" };
  let checkResult = null;
  let outputText = "";
  let maintainReport = "";
  const rawTab = routeParams?.tab;
  let sysTab = rawTab === "docs" ? "feedback" : (VALID_TABS.includes(rawTab) ? rawTab : "service");
  let svcSub = ["host", "bench", "maintenance", "telemetry", "errors"].includes(routeParams?.sub) ? routeParams.sub : "host";
  let fbSub = (rawTab === "docs" || routeParams?.sub === "docs") ? "docs" : "inbox";
  const syncFbBadge = () => {
    window.dispatchEvent(new CustomEvent("qs:admin-badges-sync", { detail: { unreadFeedbackCount: feedbackUnread } }));
  };

  const syncUptimeAnchor = (uptimeSeconds) => {
    const sec = Number(uptimeSeconds);
    if (Number.isFinite(sec) && sec >= 0) uptimeAnchorMs = Date.now() - sec * 1000;
  };
  const currentUptimeSeconds = () => Math.max(0, Math.floor((Date.now() - uptimeAnchorMs) / 1000));

  const loadFeedback = async (filter = feedbackFilter) => {
    const sp = new URLSearchParams({ limit: "80" });
    if (filter.status) sp.set("status", filter.status);
    if (filter.kind) sp.set("kind", filter.kind);
    if (filter.q) sp.set("q", filter.q);
    const res = await apiRequest(`/api/admin/feedback?${sp.toString()}`, { fresh: true, signal });
    if (signal.aborted) return;
    feedbackItems = res.items || [];
    feedbackUnread = Number(res.unreadCount || 0);
  };

  const loadDocsAdmin = async (filter = docsFbFilter) => {
    const sp = new URLSearchParams({ limit: "80", kind: "docs" });
    if (filter.status) sp.set("status", filter.status);
    if (filter.q) sp.set("q", filter.q);
    const [stRes, fbRes] = await Promise.all([apiRequest("/api/admin/docs/stats", { fresh: true, signal }), apiRequest(`/api/admin/feedback?${sp.toString()}`, { fresh: true, signal })]);
    if (signal.aborted) return;
    docsStats = stRes;
    docsFbItems = fbRes.items || [];
    if (typeof fbRes.unreadCount === "number") feedbackUnread = Number(fbRes.unreadCount);
  };

  const loadedTabs = new Set();

  const loadTabData = async (tab, fresh = false) => {
    if (signal.aborted) return;
    if (!fresh && loadedTabs.has(tab)) return;
    const reqOpts = { fresh, signal };
    if (tab === "service") {
      const [siteRes, metRes, benchRes, errRes] = await Promise.all([apiRequest("/api/site/info", reqOpts).catch(() => null), apiRequest("/api/admin/system/metrics", reqOpts).catch(() => null), apiRequest("/api/admin/system/bench", reqOpts).catch(() => null), apiRequest("/api/admin/server-errors?limit=30", reqOpts).catch(() => ({ errors: [] }))]);
      if (signal.aborted) return;
      if (siteRes?.securityPublic?.maintenance) siteMaintenance = siteRes.securityPublic.maintenance;
      if (metRes?.current) hostMetrics = metRes;
      if (benchRes?.bench) benchState = benchRes.bench;
      serverErrors = errRes?.errors || [];
    } else if (tab === "ops") {
      const [st, db, bakRes] = await Promise.all([apiRequest("/api/admin/system/status", reqOpts), apiRequest("/api/admin/db/stats", reqOpts), apiRequest("/api/admin/backups", reqOpts)]);
      if (signal.aborted) return;
      statusData = st; syncUptimeAnchor(st.uptimeSeconds);
      if (st.updateProbe?.checkedAt) {
        checkResult = { behindCount: st.updateProbe.behindCount || 0, commits: st.updateProbe.commits || [], msg: st.updateProbe.error ? `自动探测失败：${st.updateProbe.error}` : undefined };
        ctx.onUpdateProbeChanged?.(st.updateProbe);
      }
      dbStats = db; backupOverview = bakRes;
    } else if (tab === "site") {
      const [siteRes, fpolRes] = await Promise.all([
        apiRequest("/api/site/info", reqOpts),
        apiRequest("/api/admin/feature-policy", reqOpts).catch(() => ({ policy: {}, orgOverrides: {} }))
      ]);
      if (signal.aborted) return;
      siteConfig = siteRes.siteConfig || {};
      siteMaintenance = siteRes.securityPublic?.maintenance || null;
      featurePolicy = fpolRes.policy || {};
      featureOrgOverrides = fpolRes.orgOverrides || {};
      featureOrgNames = fpolRes.orgNames || {};
    } else if (tab === "feedback") {
      await Promise.all([loadFeedback(feedbackFilter), loadDocsAdmin(docsFbFilter)]);
      if (signal.aborted) return;
      syncFbBadge();
    } else if (tab === "api") {
      const [keyRes, routesRes] = await Promise.all([apiRequest("/api/admin/apikey", reqOpts), apiRequest("/api/admin/routes", reqOpts).catch(() => ({ routes: [] }))]);
      if (signal.aborted) return;
      apiKey = keyRes.apiKey || "";
      apiRoutes = Array.isArray(routesRes.routes) ? routesRes.routes : [];
    }
    loadedTabs.add(tab);
  };

  const loadAll = async (fresh = false) => {
    if (signal.aborted) return;
    const targets = fresh ? [...new Set([sysTab, ...loadedTabs])] : [sysTab];
    if (!loadedTabs.has("ops") && sysTab !== "ops") {
      const st = await apiRequest("/api/admin/system/status", { fresh, signal }).catch(() => null);
      if (st && !signal.aborted) { statusData = st; syncUptimeAnchor(st.uptimeSeconds); }
    }
    if (!loadedTabs.has("feedback") && typeof ctx.siteInfo?.unreadFeedbackCount === "number") {
      feedbackUnread = Number(ctx.siteInfo.unreadFeedbackCount || 0);
    }
    await Promise.all(targets.map((t) => loadTabData(t, fresh)));
  };

  try { await loadAll(); }
  catch (err) {
    if (!signal.aborted) container.innerHTML = renderPaneHtml({ bodyHtml: `<p class="muted-text">${escapeHtml(err.message)}</p>` });
    return;
  }
  if (signal.aborted) return;

  const hasSubbarSlot = Boolean(adminSubbarActions);
  const buildSubbarHtml = () => {
    if (sysTab === "feedback") {
      return `<button type="button" id="sys-refresh-btn" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("rotate", 14)}<span>刷新</span></button>`;
    }
    const ver = statusData.appVersion || FALLBACK_APP_VERSION;
    return `
      <span id="sys-sub-ver" class="qs-tag qs-tag--ok">v${escapeHtml(ver)}</span>
      <span id="sys-sub-stage">${renderVersionStageBadgeHtml(ver)}</span>
      <span id="sys-sub-up" class="sys-live-uptime" title="服务端进程实时运行时长">
        <span class="sys-live-dot" aria-hidden="true"></span>
        <span id="sys-sub-up-text">运行 ${escapeHtml(formatLiveUptime(currentUptimeSeconds()))}</span>
      </span>
      <button type="button" id="sys-refresh-btn" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("rotate", 14)}<span>刷新状态</span></button>
    `;
  };

  const syncSubbarMeta = () => {
    const vEl = document.querySelector("#sys-sub-ver");
    const stEl = document.querySelector("#sys-sub-stage");
    const uEl = document.querySelector("#sys-sub-up-text");
    const ver = statusData.appVersion || FALLBACK_APP_VERSION;
    if (vEl) vEl.textContent = `v${ver}`;
    if (stEl) stEl.innerHTML = renderVersionStageBadgeHtml(ver);
    if (uEl) uEl.textContent = `运行 ${formatLiveUptime(currentUptimeSeconds())}`;
  };

  const uptimeTimer = setInterval(() => {
    if (signal.aborted) return;
    const uEl = document.querySelector("#sys-sub-up-text");
    if (uEl) uEl.textContent = `运行 ${formatLiveUptime(currentUptimeSeconds())}`;
  }, 1000);
  onCleanup(() => clearInterval(uptimeTimer));

  let pageAc = null;
  onCleanup(() => { pageAc?.abort(); pageAc = null; });

  const handleRefresh = async () => {
    try {
      checkResult = null; outputText = ""; maintainReport = "";
      await loadAll(true);
      if (signal.aborted) return;
      syncSubbarMeta();
      notify("状态已刷新", "ok");
      renderPage();
    } catch (err) { notify(err.message, "bad"); }
  };

  if (hasSubbarSlot) {
    adminSubbarActions.innerHTML = buildSubbarHtml();
    onCleanup(() => { adminSubbarActions.innerHTML = ""; });
    adminSubbarActions.querySelector("#sys-refresh-btn")?.addEventListener("click", handleRefresh, { signal });
  }

  let tabSwitchSeq = 0;

  const renderPage = () => {
    if (signal.aborted) return;
    pageAc?.abort();
    pageAc = new AbortController();
    const pSig = pageAc.signal;
    const bind = (sel, ev, fn) => container.querySelector(sel)?.addEventListener(ev, fn, { signal: pSig });

    const tabs = [
      { value: "service", label: "运行与监控" },
      { value: "ops", label: "更新与灾备" },
      { value: "site", label: "站点与策略" },
      { value: "feedback", label: "反馈与工单", count: feedbackUnread > 0 ? feedbackUnread : null },
      { value: "api", label: "API 集成" }
    ];
    const subSegHtml = sysTab === "service"
      ? renderSegmentedHtml({
          items: [
            { value: "host", label: "主机监控" },
            { value: "bench", label: benchState?.running ? `极限压测 · ${Math.round(benchState.progressPct || 0)}%` : "极限压测" },
            { value: "maintenance", label: siteMaintenance?.enabled ? "服务维护 · 停服中" : (siteMaintenance?.readonly ? "服务维护 · 只读" : "服务维护") },
            { value: "telemetry", label: "前端监控" },
            { value: "errors", label: `服务端异常${serverErrors.length ? ` (${serverErrors.length})` : ""}` }
          ],
          activeValue: svcSub,
          dataAttr: "svcsub",
          ariaLabel: "监控子模块"
        })
      : (sysTab === "feedback"
        ? renderSegmentedHtml({ items: [{ value: "inbox", label: `用户意见反馈${feedbackUnread ? ` (${feedbackUnread})` : ""}` }, { value: "docs", label: "文档反馈与统计" }], activeValue: fbSub, dataAttr: "fbsub", ariaLabel: "反馈工单子模块" })
        : "");
    const headHtml = `
      <div class="users-head-row">
        <div class="admin-pane-head-title">
          <h2>${TAB_TITLES[sysTab] || "系统与运维"}</h2>
          ${subSegHtml}
          <div class="admin-mobile-tabs">${renderTabsHtml({ items: tabs, activeValue: sysTab, dataAttr: "systab", ariaLabel: "系统运维子模块" })}</div>
        </div>
        ${hasSubbarSlot ? "" : `<div class="row-gap" style="gap:6px;flex:none;">${buildSubbarHtml()}</div>`}
      </div>
    `;

    let innerHtml = "";
    const isFill = (sysTab === "service" && (svcSub === "telemetry" || svcSub === "errors")) || sysTab === "feedback" || sysTab === "api";
    if (sysTab === "service") {
      if (svcSub === "telemetry") innerHtml = '<div id="sys-telemetry-host" class="users-tab-pane"></div>';
      else if (svcSub === "errors") innerHtml = buildServerErrorsCardHtml(serverErrors, serverErrQuery);
      else if (svcSub === "bench") innerHtml = buildBenchCardHtml(benchState, hostMetrics);
      else if (svcSub === "maintenance") innerHtml = buildServiceControlCardHtml(siteMaintenance);
      else innerHtml = buildHostMetricsCardHtml(hostMetrics);
    } else if (sysTab === "ops") {
      innerHtml = `<div class="sys-grid sys-ops-grid"><div class="sys-col-stack">${buildUpdateCardHtml(statusData, checkResult, outputText)}${buildDbManualCardHtml(dbStats, maintainReport)}</div>${buildAutoBackupCardHtml(backupOverview, backupUi)}</div>`;
    } else if (sysTab === "site") {
      innerHtml = `<div class="sys-grid sys-site-grid">${buildSiteConfigCardHtml(siteConfig, siteMaintenance)}<div class="sys-col-stack">${buildFeaturePolicyCardHtml(featurePolicy, featureOrgOverrides, featureOrgNames)}${buildSiteAccessPolicyCardHtml(siteConfig)}</div></div>`;
    } else if (sysTab === "feedback") {
      innerHtml = fbSub === "docs" ? buildDocsAdminViewHtml(docsStats, docsFbItems, docsFbFilter) : buildFeedbackInboxCardHtml(feedbackItems, feedbackUnread, feedbackFilter);
    } else {
      innerHtml = buildApiKeyCardHtml(apiKey, location.origin, apiUi, apiRoutes);
    }

    container.innerHTML = renderPaneHtml({
      className: "users-main-pane",
      headClass: "users-pane-head",
      headHtml,
      bodyClass: "users-pane-body",
      bodyHtml: `<div class="view-scroll ${isFill ? "sys-fill-scroll" : ""}" style="flex:1;min-height:0;padding-right:2px;">${innerHtml}</div>`
    });
    if (sysTab === "service" && svcSub === "telemetry") {
      void mountTelemetryMonitorPanel(container.querySelector("#sys-telemetry-host"), { signal: pSig });
    }
    container.querySelectorAll("button[data-svcsub]").forEach((b) => b.addEventListener("click", () => {
      const next = b.dataset.svcsub;
      if (!next || next === svcSub) return;
      svcSub = next;
      const h = buildHashForRoute("system", next === "host" ? {} : { tab: "service", sub: next });
      if (location.hash !== h) history.replaceState(null, "", h);
      renderPage();
    }, { signal: pSig }));
    container.querySelectorAll("button[data-fbsub]").forEach((b) => b.addEventListener("click", () => {
      const next = b.dataset.fbsub;
      if (!next || next === fbSub) return;
      fbSub = next;
      const h = buildHashForRoute("system", next === "inbox" ? { tab: "feedback" } : { tab: "feedback", sub: "docs" });
      if (location.hash !== h) history.replaceState(null, "", h);
      renderPage();
    }, { signal: pSig }));

    const hasUnsavedForm = () => {
      const siteReset = container.querySelector("#site-cfg-reset");
      const accReset = container.querySelector("#site-acc-reset");
      const fpolReset = container.querySelector("#sys-fpol-reset");
      const bakSave = container.querySelector("#sys-bak-cfg-save");
      return Boolean((siteReset && !siteReset.hidden) || (accReset && !accReset.hidden) || (fpolReset && !fpolReset.hidden) || (bakSave && bakSave.textContent.includes("*")));
    };

    if (!hasSubbarSlot) bind("#sys-refresh-btn", "click", handleRefresh);
    bindServiceControlCard(container, { maintenance: siteMaintenance, signal: pSig, onUpdated: (nextMt) => { siteMaintenance = nextMt; renderPage(); } });
    const metricsCtrl = bindHostMetricsCard(container, { initialMetrics: hostMetrics, signal: pSig, onMetricsChanged: (next) => { hostMetrics = next; } });
    bindBenchCard(container, {
      bench: benchState, metrics: hostMetrics, signal: pSig,
      onRefreshMetrics: () => metricsCtrl.refreshNow(true),
      onStateChanged: (nextBench, opts = {}) => { benchState = nextBench; if (opts.nextMetrics) hostMetrics = opts.nextMetrics; if (opts.rerender) renderPage(); }
    });
    container.querySelectorAll("button[data-systab]").forEach((b) => b.addEventListener("click", async () => {
      const next = b.dataset.systab || "ops";
      if (!VALID_TABS.includes(next) || next === sysTab) return;
      if (hasUnsavedForm()) {
        const ok = await openConfirmDialog({ title: "放弃未保存修改", message: "当前页面存在尚未保存的配置修改，切换分栏将丢失这些改动，确定继续吗？", confirmText: "放弃并切换", danger: true });
        if (!ok || signal.aborted) return;
      }
      const seq = ++tabSwitchSeq;
      if (!loadedTabs.has(next)) {
        try { await loadTabData(next, false); } catch (err) {
          if (!signal.aborted && seq === tabSwitchSeq) notify(err.message, "bad");
          return;
        }
        if (signal.aborted || seq !== tabSwitchSeq) return;
      }
      sysTab = next;
      const h = buildHashForRoute("system", next === "service" ? {} : { tab: next });
      if (location.hash !== h) history.replaceState(null, "", h);
      renderPage();
      triggerOneShotAnimation(container.querySelector(".qs-pane-body"), "qs-subpanel-in", { timeoutMs: 160 });
    }, { signal: pSig }));

    bindSystemOpsActions(container, {
      signal, pSig, ctx, notify, syncUptimeAnchor, syncSubbarMeta, loadAll, renderPage,
      patchState: (patch) => {
        if ("checkResult" in patch) checkResult = patch.checkResult;
        if ("statusData" in patch) statusData = patch.statusData;
        if ("outputText" in patch) outputText = patch.outputText;
        if ("dbStats" in patch) dbStats = patch.dbStats;
        if ("maintainReport" in patch) maintainReport = patch.maintainReport;
        if ("backupOverview" in patch) backupOverview = patch.backupOverview;
      }
    });
    bindAutoBackupCard(container, {
      signal: pSig,
      onToggleConfig: () => { backupUi.showConfig = !backupUi.showConfig; renderPage(); },
      onFilterFmt: (fmt) => { backupUi.fmtFilter = fmt; backupUi.snapCollapsed = false; renderPage(); },
      onToggleSnapList: () => { backupUi.snapCollapsed = !backupUi.snapCollapsed; renderPage(); },
      onSaved: async () => { backupUi.showConfig = false; await loadAll(true); renderPage(); },
      onDelete: async () => { await loadAll(true); renderPage(); },
      onRestore: async (res, name) => {
        if (signal.aborted) return;
        dbStats = res.stats || dbStats;
        maintainReport = `已从快照「${name}」恢复：题库 ${res.stats?.counts?.banks ?? 0} 个 · 试题 ${res.stats?.counts?.questions ?? 0} 道${res.restoredUploads ? ` · 还原图片 ${res.restoredUploads} 张` : ""}`;
        clearApiCache();
        if (ctx.onRefreshBanksDataOnly) await ctx.onRefreshBanksDataOnly();
        else await ctx.onRefreshBanks?.();
        await loadAll(true);
        renderPage();
      }
    });
    bindFeaturePolicyCard(container, {
      signal: pSig,
      onSaved: (nextPolicy) => { featurePolicy = nextPolicy; },
      onGoOrgs: () => ctx.onNavigate?.("users", { tab: "orgs" })
    });
    bindSiteConfigCard(container, async (nextCfg) => {
      if (signal.aborted) return;
      siteConfig = nextCfg;
      ctx.onSiteUpdated?.(nextCfg);
      await loadAll(true);
      renderPage();
    }, { announcements: siteConfig.announcements || [], onGoSecurity: () => ctx.onNavigate?.("security", { tab: "policy" }), signal: pSig });
    activeSerrCtrl = bindServerErrorsCard(container, {
      errors: serverErrors,
      signal: pSig,
      onQuery: async (q) => {
        serverErrQuery = q;
        try {
          const sp = new URLSearchParams({ limit: "50" });
          if (q) sp.set("q", q);
          const res = await apiRequest(`/api/admin/server-errors?${sp.toString()}`, { fresh: true, signal: pSig });
          if (signal.aborted) return [];
          serverErrors = res.errors || [];
          return serverErrors;
        } catch (err) { notify(err.message, "bad"); return serverErrors; }
      },
      onClear: async () => {
        try { await apiRequest("/api/admin/server-errors", { method: "DELETE", signal: pSig }); serverErrors = []; serverErrQuery = ""; notify("已清空服务端异常缓冲", "ok"); renderPage(); }
        catch (err) { notify(err.message, "bad"); }
      }
    });
    bindFeedbackInboxCard(container, {
      filter: feedbackFilter,
      signal: pSig,
      onTraceRequestId: async (reqId) => {
        if (!reqId) return;
        sysTab = "service"; svcSub = "errors"; serverErrQuery = reqId;
        if (!loadedTabs.has("service")) await loadTabData("service", false).catch(() => {});
        const h = buildHashForRoute("system", { tab: "service", sub: "errors" });
        if (location.hash !== h) history.replaceState(null, "", h);
        window.dispatchEvent(new CustomEvent("qs:admin-nav-sync", { detail: { navKey: "system:service" } }));
        renderPage();
        await activeSerrCtrl?.searchByReqId(reqId);
        notify(`已定位至服务端异常日志并检索 ${reqId}`, "ok");
      },
      onFilter: async (nextFilter) => { feedbackFilter = nextFilter; try { await loadFeedback(nextFilter); syncFbBadge(); renderPage(); } catch (err) { notify(err.message, "bad"); } },
      onRefresh: async () => { try { await loadFeedback(feedbackFilter); syncFbBadge(); renderPage(); } catch (err) { notify(err.message, "bad"); } }
    });
    bindDocsAdminView(container, {
      filter: docsFbFilter, signal: pSig,
      onNavigateDoc: (slug) => ctx.onNavigate?.("docs", slug ? { doc: slug } : {}),
      onFilter: async (nextFilter) => { docsFbFilter = nextFilter; try { await loadDocsAdmin(nextFilter); renderPage(); } catch (err) { notify(err.message, "bad"); } },
      onRefresh: async () => { try { await loadDocsAdmin(docsFbFilter); renderPage(); } catch (err) { notify(err.message, "bad"); } }
    });
    bindApiExamples(container, {
      apiKey, origin: location.origin, ui: apiUi, liveRoutes: apiRoutes, signal: pSig,
      onUiChange: (patch) => { apiUi = { ...apiUi, ...patch }; renderPage(); },
      onGoOrgs: () => ctx.onNavigate?.("users", { tab: "orgs" }),
      onCopied: (msg) => notify(msg || "已复制调用范例", "ok")
    });
    bind("#apikey-copy", "click", () => {
      navigator.clipboard?.writeText(apiKey).then(() => notify("已复制 API Key", "ok")).catch(() => {});
    });
    bind("#apikey-rotate", "click", async () => {
      const ok = await openConfirmDialog({ title: "重置 API Key", message: "重置后旧 API Key 将立即失效，确认生成新密钥吗？", confirmText: "确认重置", danger: true });
      if (!ok || signal.aborted) return;
      try { apiKey = (await apiRequest("/api/admin/apikey", { method: "POST", signal: pSig })).apiKey; notify("API Key 已重置", "ok"); renderPage(); }
      catch (err) { notify(err.message, "bad"); }
    });
  };

  renderPage();
};
