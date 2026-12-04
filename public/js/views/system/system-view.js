import { apiRequest, clearApiCache, escapeHtml, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderPaneHtml, renderTabsHtml } from "../../ui/surfaces.js";
import {
  bindAuditLogsCard,
  bindAutoBackupConfig,
  bindServerErrorsCard,
  bindSiteConfigCard,
  buildAuditLogsCardHtml,
  buildAutoBackupListHtml,
  buildServerErrorsCardHtml,
  buildSiteConfigCardHtml
} from "./system-extra-cards.js";
import { bindApiExamples, buildApiKeyCardHtml } from "./system-api-examples.js";
import { bindFeedbackInboxCard, buildFeedbackInboxCardHtml } from "./system-feedback-card.js";

const formatUptime = (sec) => {
  const s = Number(sec || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分 ${s % 60} 秒`;
};

const formatBytes = (bytes) => {
  const n = Number(bytes || 0);
  return n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`;
};

const formatProbeStatus = (probe) => {
  if (!probe) return "";
  if (!probe.enabled) return "自动更新探测已关闭（可通过 AUTO_UPDATE_CHECK_MINUTES 开启）";
  const timeText = probe.checkedAt ? (formatShanghaiDateTime(probe.checkedAt).slice(11) || "尚未完成首轮探测") : "尚未完成首轮探测";
  const errText = probe.error ? ` · 上次探测异常：${probe.error}` : "";
  return `后台每 ${probe.intervalMinutes || 3} 分钟自动探测 · 上次探测 ${timeText}${errText}`;
};

const buildUpdateCardHtml = (st, checkResult, outputText) => {
  const probe = st.updateProbe || checkResult?.updateProbe;
  const behind = Number(checkResult?.behindCount || 0);
  const commitsHtml = checkResult?.commits?.length
    ? `<div class="commit-list">${checkResult.commits.map((c) => `
        <div class="row-gap" style="justify-content:space-between;flex-wrap:nowrap;align-items:baseline;gap:12px;">
          <span style="min-width:0;"><code>${escapeHtml(c.hash)}</code> ${escapeHtml(c.message)}</span>
          <span class="muted-text" style="white-space:nowrap;flex-shrink:0;">${escapeHtml(formatShanghaiDateTime(c.date) || String(c.date || "").slice(0, 19).replace("T", " "))}</span>
        </div>`).join("")}</div>`
    : (checkResult ? `<p class="muted-text" style="margin:0;">${escapeHtml(checkResult.msg || "当前已是最新版本。")}</p>` : "");

  return `
    <section class="panel sys-card">
      <div class="row-gap" style="justify-content:space-between;">
        <h3 style="margin:0;font-size:1rem;">在线更新与服务管理</h3>
        <div class="row-gap" style="gap:6px;">
          ${behind > 0 ? `<span class="badge warn">发现 ${behind} 个新提交</span>` : ""}
          <span class="badge ${st.dirty ? "bad" : "ok"}">${st.isGitRepo ? (st.dirty ? `未提交修改 (${st.dirtyFiles.length})` : "工作区干净") : "静态模式"}</span>
        </div>
      </div>
      <div class="sys-meta-box">
        <div class="row-gap" style="margin-bottom:4px;">
          <span class="badge ok">版本 v${escapeHtml(st.appVersion || "1.4.0")}</span>
          <span class="badge">Schema v${escapeHtml(String(st.schemaVersion || 4))}</span>
          <strong>${st.isGitRepo ? `分支：${escapeHtml(st.branch)}` : "非 Git 仓库运行"}</strong>
        </div>
        ${st.isGitRepo ? `
          <div class="muted-text" style="margin-top:4px;">当前版本：<code>${escapeHtml(st.shortCommit)}</code> · ${escapeHtml(st.commitMessage)}</div>
          <div class="muted-text">提交时间：${escapeHtml(formatShanghaiDateTime(st.commitDate) || String(st.commitDate || "").slice(0, 19).replace("T", " "))}</div>
        ` : ""}
        <div class="muted-text" style="margin-top:4px;">Node.js ${escapeHtml(st.nodeVersion || "-")} · 已运行 ${formatUptime(st.uptimeSeconds)}</div>
        ${probe ? `<div class="muted-text" style="margin-top:4px;font-size:0.75rem;">${escapeHtml(formatProbeStatus(probe))}</div>` : ""}
      </div>
      ${checkResult ? `<div><div style="font-weight:600;font-size:0.8125rem;margin-bottom:6px;">${behind > 0 ? `发现 ${behind} 个待拉取补丁：` : "更新检查结果："}</div>${commitsHtml}</div>` : ""}
      <div id="sys-output" class="muted-text" style="font-size:0.75rem;white-space:pre-wrap;" ${outputText ? "" : "hidden"}>${escapeHtml(outputText)}</div>
      <div class="row-gap" style="justify-content:flex-end;margin-top:auto;">
        <button type="button" id="sys-check-btn" class="btn ghost tiny">立即探测</button>
        <button type="button" id="sys-pull-btn" class="btn primary tiny" ${!st.isGitRepo || st.dirty ? "disabled" : ""}>${behind > 0 ? `更新并重启 (${behind})` : "更新并重启"}</button>
        <button type="button" id="sys-restart-btn" class="btn ghost-danger tiny">重启服务</button>
      </div>
    </section>
  `;
};

const buildBackupCardHtml = (dbStats, maintainReport, autoBackups = [], backupConfig = {}, backupResolvedDir = "", showAllBackups = false) => {
  const c = dbStats?.counts || {};
  return `
    <section class="panel sys-card">
      <div class="row-gap" style="justify-content:space-between;">
        <h3 style="margin:0;font-size:1rem;">数据库全量灾备与维护</h3>
        <span class="badge ok">${escapeHtml(dbStats?.journalMode || "WAL")} · Schema v${escapeHtml(String(dbStats?.schemaVersion || 4))} · ${formatBytes(dbStats?.dbSizeBytes)}</span>
      </div>
      <div class="sys-meta-box">
        <div class="row-gap" style="font-size:0.75rem;">
          <span class="badge">题库 ${c.banks ?? "-"}</span>
          <span class="badge">试题 ${c.questions ?? "-"}</span>
          <span class="badge">账号 ${c.users ?? "-"}</span>
          <span class="badge">考试 ${c.exams ?? "-"}</span>
          <span class="badge">交卷 ${c.submissions ?? "-"}</span>
          <span class="badge">错题聚合 ${c.wrongStats ?? "-"}</span>
          <span class="badge">上传图片 ${dbStats?.uploadCount ?? "-"}</span>
        </div>
        <p class="muted-text" style="margin:10px 0 0;font-size:0.7813rem;">推荐下载 <code>.qsbak</code> 全量包（二进制流直传恢复，支持 ≤ 64MB）；恢复前会自动保存 <code>pre-restore.db</code> 快照。</p>
      </div>
      ${maintainReport ? `<div class="muted-text" style="font-size:0.7813rem;color:var(--ok);">${escapeHtml(maintainReport)}</div>` : ""}
      <div class="row-gap" style="justify-content:flex-end;">
        <label class="btn ghost-danger tiny">上传恢复 (.qsbak/.db)<input id="db-restore-file" type="file" accept=".qsbak,.db,.sqlite,.sqlite3" hidden></label>
        <button type="button" id="db-maintain-btn" class="btn ghost tiny">一键清理压缩</button>
        <a class="btn ghost tiny" href="/api/admin/backup.db" style="text-decoration:none;">导出纯库 (.db)</a>
        <a class="btn primary tiny" href="/api/admin/backup/full" style="text-decoration:none;">下载完整备份 (.qsbak)</a>
      </div>
      ${buildAutoBackupListHtml(autoBackups, backupConfig, backupResolvedDir, showAllBackups)}
    </section>
  `;
};

const waitUntilPoll = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const finish = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", finish);
    resolve();
  };
  const timer = setTimeout(finish, ms);
  signal.addEventListener("abort", finish, { once: true });
});

const pollUntilReady = async (outputEl, signal) => {
  if (!outputEl || signal.aborted) return;
  outputEl.hidden = false;
  outputEl.textContent = "服务正在重启，等待重新上线...";
  for (let i = 0; i < 20 && !signal.aborted; i += 1) {
    await waitUntilPoll(i === 0 ? 2000 : 800, signal);
    if (signal.aborted) return;
    try {
      const res = await fetch("/health?probe=1", { cache: "no-store", signal });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (signal?.aborted) return;
      if (res.ok && data && Number(data.uptimeSeconds ?? 0) <= 20) {
        showToast("服务已重启上线，即将刷新页面", "ok");
        await waitUntilPoll(500, signal);
        if (!signal.aborted) location.reload();
        return;
      }
    } catch { /* 等待拉起 */ }
  }
  if (!signal?.aborted) outputEl.textContent = "等待超时：若未使用 pm2 / systemd 托管，请在服务器终端手动重启服务。";
};

export const renderSystemView = async (container, ctx) => {
  const { signal } = mountViewScope("system");
  const notify = (...args) => { if (!signal.aborted) showToast(...args); };
  const bind = (selector, event, handler) => container.querySelector(selector)?.addEventListener(event, handler, { signal });
  const { isAdmin, onRequireLogin } = ctx;
  if (!isAdmin) {
    container.innerHTML = `
      <div class="panel empty-state">
        <div class="empty-state-icon">${iconSvg("lock", 22)}</div>
        <strong style="font-size:1rem;">需要管理员权限</strong>
        <p class="muted-text" style="margin:0;">系统更新、数据库备份与外部 API 密钥仅对管理员开放。</p>
        <button id="sys-go-admin" class="btn primary tiny">管理员账号登录</button>
      </div>
    `;
    container.querySelector("#sys-go-admin")?.addEventListener("click", onRequireLogin, { signal });
    return;
  }

  let statusData = {};
  let dbStats = {};
  let apiKey = "";
  let siteConfig = {};
  let autoBackups = [];
  let backupConfig = {};
  let backupResolvedDir = "";
  let auditLogs = [];
  let auditFilter = { q: "", action: "" };
  let serverErrors = [];
  let serverErrQuery = "";
  let feedbackItems = [];
  let feedbackUnread = 0;
  let feedbackFilter = { status: "", kind: "", q: "" };
  let showAllBackups = false;
  let checkResult = null;
  let outputText = "";
  let maintainReport = "";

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

  const loadAuditLogs = async (filter = auditFilter) => {
    const sp = new URLSearchParams({ limit: "200" });
    if (filter.q) sp.set("q", filter.q);
    if (filter.action) sp.set("action", filter.action);
    const res = await apiRequest(`/api/admin/audit-logs?${sp.toString()}`, { fresh: true, signal });
    if (signal.aborted) return [];
    auditLogs = res.logs || [];
    return auditLogs;
  };

  const loadAll = async (fresh = false) => {
    if (signal.aborted) return;
    const reqOpts = { fresh, signal };
    const [st, db, keyRes, siteRes, bakRes, audRes, errRes, fbRes] = await Promise.all([
      apiRequest("/api/admin/system/status", reqOpts),
      apiRequest("/api/admin/db/stats", reqOpts),
      apiRequest("/api/admin/apikey", reqOpts),
      apiRequest("/api/site/info", reqOpts),
      apiRequest("/api/admin/backups", reqOpts),
      apiRequest("/api/admin/audit-logs?limit=50", reqOpts),
      apiRequest("/api/admin/server-errors?limit=30", reqOpts),
      apiRequest("/api/admin/feedback?limit=80", reqOpts)
    ]);
    if (signal.aborted) return;
    statusData = st;
    if (st.updateProbe?.checkedAt) {
      checkResult = {
        behindCount: st.updateProbe.behindCount || 0,
        commits: st.updateProbe.commits || [],
        msg: st.updateProbe.error ? `自动探测失败：${st.updateProbe.error}` : undefined
      };
      ctx.onUpdateProbeChanged?.(st.updateProbe);
    }
    dbStats = db;
    apiKey = keyRes.apiKey || "";
    siteConfig = siteRes.siteConfig || {};
    autoBackups = bakRes.backups || [];
    backupConfig = bakRes.config || {};
    backupResolvedDir = bakRes.resolvedDir || "";
    auditLogs = audRes.logs || [];
    serverErrors = errRes.errors || [];
    feedbackItems = fbRes.items || [];
    feedbackUnread = Number(fbRes.unreadCount || 0);
  };

  try { await loadAll(); }
  catch (err) { if (!signal.aborted) container.innerHTML = `<div class="panel"><p class="muted-text">${escapeHtml(err.message)}</p></div>`; return; }
  if (signal.aborted) return;

  let sysTab = "all";
  const renderPage = () => {
    if (signal.aborted) return;
    const tabs = [
      { value: "all", label: "全部卡片" },
      { value: "ops", label: "更新与灾备" },
      { value: "site", label: "站点与反馈", count: feedbackUnread > 0 ? feedbackUnread : null },
      { value: "logs", label: "API 与日志" }
    ];
    const showOps = sysTab === "all" || sysTab === "ops";
    const showSite = sysTab === "all" || sysTab === "site";
    const showLogs = sysTab === "all" || sysTab === "logs";
    const headHtml = `
      <div class="row-gap" style="justify-content:space-between;width:100%;">
        <div>
          <h2 class="qs-pane-title">${iconSvg("settings", 15)}<span>系统与维护</span></h2>
          <div class="muted-text" style="font-size:0.7813rem;margin-top:2px;">Git 在线更新、SQLite 全量热备、站点设置、用户反馈收件箱与审计日志</div>
        </div>
        <button type="button" id="sys-refresh-btn" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("rotate", 14)}<span>刷新状态</span></button>
      </div>
      ${renderTabsHtml({ items: tabs, activeValue: sysTab, dataAttr: "systab", ariaLabel: "系统维护分组" })}
    `;
    const bodyHtml = `
      <div class="sys-grid">
        ${showOps ? buildUpdateCardHtml(statusData, checkResult, outputText) : ""}
        ${showOps ? buildBackupCardHtml(dbStats, maintainReport, autoBackups, backupConfig, backupResolvedDir, showAllBackups) : ""}
        ${showSite ? buildFeedbackInboxCardHtml(feedbackItems, feedbackUnread, feedbackFilter) : ""}
        ${showSite ? buildSiteConfigCardHtml(siteConfig) : ""}
        ${showLogs ? buildApiKeyCardHtml(apiKey, location.origin) : ""}
        ${showLogs ? buildServerErrorsCardHtml(serverErrors, serverErrQuery) : ""}
        ${showLogs ? buildAuditLogsCardHtml(auditLogs, auditFilter) : ""}
      </div>
    `;
    container.innerHTML = renderPaneHtml({ headClass: "qs-pane-head--stack", headHtml, bodyHtml });
    bindEvents();
  };

  const bindEvents = () => {
    container.querySelectorAll("button[data-systab]").forEach((b) => b.addEventListener("click", () => {
      sysTab = b.dataset.systab || "all";
      renderPage();
    }, { signal }));
    bind("#sys-refresh-btn", "click", async () => {
      try { checkResult = null; outputText = ""; maintainReport = ""; await loadAll(true); notify("状态已刷新", "ok"); renderPage(); }
      catch (err) { notify(err.message, "bad"); }
    });
    bind("#sys-check-btn", "click", async () => {
      try {
        notify("正在连接远端仓库检查更新...");
        const result = await apiRequest("/api/admin/system/check-update", { method: "POST" });
        if (signal.aborted) return;
        checkResult = result;
        statusData = checkResult;
        ctx.onUpdateProbeChanged?.(checkResult.updateProbe || { behindCount: checkResult.behindCount, commits: checkResult.commits });
        renderPage();
      } catch (err) { notify(err.message, "bad"); }
    });
    bind("#sys-pull-btn", "click", async () => {
      const ok = await openConfirmDialog({ title: "更新并重启服务", message: "确认拉取远端最新代码（git pull --ff-only）吗？若有新提交，系统将自动重启服务并刷新页面。", confirmText: "立即更新" });
      if (!ok || signal.aborted) return;
      try {
        notify("正在拉取最新补丁...");
        const res = await apiRequest("/api/admin/system/update", { method: "POST", body: JSON.stringify({ autoRestart: true }) });
        if (signal.aborted) return;
        statusData = res.status;
        checkResult = null;
        if (res.updated) ctx.onUpdateProbeChanged?.({ behindCount: 0, commits: [] });
        outputText = `${res.updated ? `已更新：${res.beforeCommit} -> ${res.afterCommit}` : "已是最新提交"}${res.depsInstalled ? "\n已自动更新 npm 依赖" : ""}\n${res.output}`;
        renderPage();
        if (res.restarting) {
          notify("更新成功，正在自动重启服务...", "ok");
          await pollUntilReady(container.querySelector("#sys-output"), signal);
        } else {
          notify(res.updated ? "更新成功" : "当前已是最新版本", "ok");
        }
      } catch (err) { notify(err.message, "bad"); }
    });
    bind("#sys-restart-btn", "click", async () => {
      const ok = await openConfirmDialog({ title: "重启服务", message: "确认重启服务吗？需搭配 pm2 / systemd / Docker 重启策略才会自动拉起。", confirmText: "确认重启", danger: true });
      if (!ok || signal.aborted) return;
      try { await apiRequest("/api/admin/system/restart", { method: "POST" }); await pollUntilReady(container.querySelector("#sys-output"), signal); }
      catch (err) { notify(err.message, "bad"); }
    });
    bind("#db-restore-file", "change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      const ok = await openConfirmDialog({ title: "恢复数据库备份", message: `确定使用「${file.name}」覆盖恢复全部题库、用户与考试数据吗？系统会在恢复前自动保留一份 question-bank.pre-restore.db 快照。`, confirmText: "确认覆盖恢复", danger: true });
      if (!ok || signal.aborted) return;
      try {
        notify("正在校验并恢复数据库...");
        const rawRes = await fetch("/api/admin/db/restore", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/octet-stream" },
          body: file
        });
        const res = await rawRes.json().catch(() => ({}));
        if (signal.aborted) return;
        if (!rawRes.ok) throw new Error(res.msg || `恢复失败 (${rawRes.status})`);
        dbStats = res.stats;
        maintainReport = `备份恢复成功（已保留 pre-restore 快照）：题库 ${res.stats?.counts?.banks ?? 0} 个 · 试题 ${res.stats?.counts?.questions ?? 0} 道${res.restoredUploads ? ` · 还原图片 ${res.restoredUploads} 张` : ""}`;
        notify("数据库恢复完成", "ok");
        clearApiCache();
        if (ctx.onRefreshBanksDataOnly) await ctx.onRefreshBanksDataOnly();
        else await ctx.onRefreshBanks?.();
        await loadAll(true);
        renderPage();
      } catch (err) { notify(err.message, "bad"); }
    });
    bind("#sys-auto-backup-btn", "click", async () => {
      try {
        const res = await apiRequest("/api/admin/backups/run", { method: "POST" });
        autoBackups = res.backups || autoBackups;
        notify(`已生成全量快照：${res.name}`, "ok");
        await loadAll(true);
        renderPage();
      } catch (err) { notify(err.message, "bad"); }
    });
    bindAutoBackupConfig(container, {
      onSaved: async () => { await loadAll(true); renderPage(); },
      onDelete: async () => { await loadAll(true); renderPage(); },
      onToggleShowAll: () => { showAllBackups = !showAllBackups; renderPage(); },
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
    bindFeedbackInboxCard(container, {
      onFilter: async (nextFilter) => {
        feedbackFilter = nextFilter;
        try { await loadFeedback(nextFilter); renderPage(); }
        catch (err) { notify(err.message, "bad"); }
      },
      onRefresh: async () => {
        try { await loadFeedback(feedbackFilter); renderPage(); }
        catch (err) { notify(err.message, "bad"); }
      }
    });
    bindServerErrorsCard(container, {
      onQuery: async (q) => {
        serverErrQuery = q;
        try {
          const sp = new URLSearchParams({ limit: "50" });
          if (q) sp.set("q", q);
          const res = await apiRequest(`/api/admin/server-errors?${sp.toString()}`, { fresh: true, signal });
          if (signal.aborted) return [];
          serverErrors = res.errors || [];
          return serverErrors;
        } catch (err) { notify(err.message, "bad"); return serverErrors; }
      },
      onClear: async () => {
        try {
          await apiRequest("/api/admin/server-errors", { method: "DELETE" });
          serverErrors = [];
          notify("已清空服务端异常缓冲", "ok");
          renderPage();
        } catch (err) { notify(err.message, "bad"); }
      }
    });
    bindAuditLogsCard(container, {
      getLogs: () => auditLogs,
      onFilter: async (nextFilter) => {
        auditFilter = nextFilter;
        try { return await loadAuditLogs(nextFilter); }
        catch (err) { notify(err.message, "bad"); return auditLogs; }
      }
    });
    bindSiteConfigCard(container, async (nextCfg) => {
      if (signal.aborted) return;
      siteConfig = nextCfg;
      ctx.onSiteUpdated?.(nextCfg);
      await loadAll();
      renderPage();
    });
    bind("#db-maintain-btn", "click", async () => {
      try {
        const res = await apiRequest("/api/admin/db/maintain", { method: "POST" });
        dbStats = res.stats;
        maintainReport = `整理完成：清理孤立进度 ${res.removedProgress} 条、孤立错题 ${res.removedWrongStats} 条、孤立图片 ${res.removedImages} 张；体积 ${formatBytes(res.beforeSizeBytes)} → ${formatBytes(res.afterSizeBytes)}`;
        notify("数据库整理压缩完成", "ok");
        renderPage();
      } catch (err) { notify(err.message, "bad"); }
    });
    bindApiExamples(container, { onCopied: () => notify("已复制调用范例", "ok") });
    bind("#apikey-copy", "click", () => {
      navigator.clipboard?.writeText(apiKey).then(() => notify("已复制 API Key", "ok")).catch(() => {});
    });
    bind("#apikey-rotate", "click", async () => {
      const ok = await openConfirmDialog({ title: "重置 API Key", message: "重置后旧 API Key 将立即失效，确认生成新密钥吗？", confirmText: "确认重置", danger: true });
      if (!ok || signal.aborted) return;
      try { apiKey = (await apiRequest("/api/admin/apikey", { method: "POST" })).apiKey; notify("API Key 已重置", "ok"); renderPage(); }
      catch (err) { notify(err.message, "bad"); }
    });
  };

  renderPage();
};
