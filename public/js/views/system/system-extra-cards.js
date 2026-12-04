import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

const formatSize = (bytes) => {
  const n = Number(bytes || 0);
  return n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`;
};

export const buildAutoBackupListHtml = (backups = [], cfg = {}, resolvedDir = "", showAll = false, status = {}) => {
  const enabled = cfg.enabled !== false;
  const interval = cfg.intervalHours ?? 24;
  const keep = cfg.keepCount ?? 7;
  const fmt = cfg.format === "db" ? "db" : "full";
  const visible = showAll ? backups : backups.slice(0, 8);
  return `
  <div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--line);">
    <div class="row-gap" style="justify-content:space-between;margin-bottom:8px;">
      <div class="row-gap" style="gap:6px;">
        <span style="font-size:0.8125rem;font-weight:700;">服务器定时自动备份</span>
        <span class="badge ${enabled ? "ok" : ""}">${enabled ? `已启用 · 每 ${escapeHtml(String(interval))} 小时` : "已停用"}</span>
      </div>
      <button type="button" id="sys-auto-backup-btn" class="btn ghost tiny">立即生成快照</button>
    </div>
    ${status.consecutiveFailures || status.directoryUnavailable ? `<p class="badge warn" role="alert">
      ${status.directoryUnavailable ? "备份目录当前不可读" : "最近一次备份失败"}
      ${status.lastFailedAt ? ` · ${escapeHtml(formatShanghaiDateTime(status.lastFailedAt))}` : ""}
      ${status.errorCode ? ` · ${escapeHtml(status.errorCode)}` : ""}
    </p>` : ""}
    ${status.lastSucceededAt ? `<p class="muted-text">最近成功备份 ${escapeHtml(formatShanghaiDateTime(status.lastSucceededAt))}</p>` : ""}
    <form id="sys-bak-cfg-form" class="stack-form" style="gap:8px;padding:10px;border-radius:9px;background:var(--surface-soft);border:1px solid var(--line);margin-bottom:8px;">
      <label class="row-gap" style="flex-direction:row;cursor:pointer;font-weight:500;">
        <input id="bak-cfg-enabled" type="checkbox" ${enabled ? "checked" : ""}>
        <span>开启服务端定时自动备份（按周期自动写入服务器指定目录）</span>
      </label>
      <div class="row-gap">
        <label style="flex:1;min-width:96px;"><span>间隔（小时）</span><input id="bak-cfg-interval" type="number" min="1" max="720" step="1" value="${escapeHtml(String(interval))}" required></label>
        <label style="flex:1;min-width:96px;"><span>最多保留份数</span><input id="bak-cfg-keep" type="number" min="1" max="90" step="1" value="${escapeHtml(String(keep))}" required></label>
        <label style="flex:1.2;min-width:140px;"><span>快照格式</span>
          <select id="bak-cfg-format">
            <option value="full" ${fmt === "full" ? "selected" : ""}>含配图全量包 (.qsbak)</option>
            <option value="db" ${fmt === "db" ? "selected" : ""}>纯数据库 (.db)</option>
          </select>
        </label>
      </div>
      <label><span>服务器存储路径（留空则默认存入数据目录 backups 子目录）</span>
        <input id="bak-cfg-dir" value="${escapeHtml(cfg.backupDir || "")}" placeholder="如：/opt/quizsprint/backups">
      </label>
      <div class="row-gap" style="justify-content:space-between;">
        <span class="muted-text" style="font-size:0.75rem;word-break:break-all;">当前路径：<code>${escapeHtml(resolvedDir || "data/backups")}</code></span>
        <button type="submit" id="sys-bak-cfg-save" class="btn primary tiny">保存备份策略</button>
      </div>
    </form>
    <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
      ${visible.map((b) => `
        <span class="badge" style="gap:6px;padding-right:6px;">
          <a href="/api/admin/backups/${encodeURIComponent(b.name)}" style="color:inherit;text-decoration:none;" title="${escapeHtml(formatShanghaiDateTime(b.createdAt))}">${escapeHtml(b.name)} (${formatSize(b.sizeBytes)})</a>
          ${b.canHotRestore === false ? '<span class="muted-text">超过热恢复上限</span>' : `<button type="button" class="js-restore-auto-bak" data-name="${escapeHtml(b.name)}" title="从此快照一键恢复" style="border:0;background:transparent;color:var(--accent);cursor:pointer;padding:0 2px;font-weight:700;">恢复</button>`}
          <button type="button" class="js-del-auto-bak" data-name="${escapeHtml(b.name)}" title="删除此快照" style="border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-weight:700;">×</button>
        </span>
      `).join("") || '<span class="muted-text" style="font-size:0.75rem;">该目录下暂无自动备份快照，点击右侧「立即生成快照」即可写入</span>'}
      ${backups.length > 8 ? `<button type="button" id="sys-bak-toggle-all" class="btn ghost tiny">${showAll ? "收起快照" : `展开全部 (${backups.length})`}</button>` : ""}
    </div>
  </div>
`;
};

export const bindAutoBackupConfig = (container, { onSaved, onDelete, onRestore, onToggleShowAll } = {}) => {
  container.querySelector("#sys-bak-cfg-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest("/api/admin/backups/config", {
        method: "PUT",
        body: JSON.stringify({
          enabled: container.querySelector("#bak-cfg-enabled").checked,
          intervalHours: Number(container.querySelector("#bak-cfg-interval").value || 24),
          keepCount: Number(container.querySelector("#bak-cfg-keep").value || 7),
          format: container.querySelector("#bak-cfg-format").value,
          backupDir: container.querySelector("#bak-cfg-dir").value.trim()
        })
      });
      showToast("自动备份策略已保存并生效", "ok");
      await onSaved?.(res);
    } catch (err) { showToast(err.message, "bad"); }
  });
  container.querySelector("#sys-bak-toggle-all")?.addEventListener("click", () => onToggleShowAll?.());
  container.querySelectorAll(".js-restore-auto-bak").forEach((btn) => btn.addEventListener("click", async () => {
    const name = btn.dataset.name;
    const ok = await openConfirmDialog({
      title: "从服务器快照恢复",
      message: `确定使用本地快照「${name}」覆盖当前数据库与配图吗？恢复前会自动保留一份 pre-restore 快照。`,
      confirmText: "确认恢复",
      danger: true
    });
    if (!ok) return;
    try {
      showToast("正在从快照恢复数据...");
      const res = await apiRequest(`/api/admin/backups/${encodeURIComponent(name)}/restore`, { method: "POST" });
      showToast(res.msg || "数据库恢复完成", "ok");
      await onRestore?.(res, name);
    } catch (err) { showToast(err.message, "bad"); }
  }));
  container.querySelectorAll(".js-del-auto-bak").forEach((btn) => btn.addEventListener("click", async () => {
    const name = btn.dataset.name;
    const ok = await openConfirmDialog({
      title: "删除备份快照",
      message: `确定永久删除服务器快照「${name}」吗？删除后无法找回。`,
      confirmText: "确认删除",
      danger: true
    });
    if (!ok) return;
    try {
      await apiRequest(`/api/admin/backups/${encodeURIComponent(name)}`, { method: "DELETE" });
      showToast("已删除备份快照", "ok");
      await onDelete?.();
    } catch (err) { showToast(err.message, "bad"); }
  }));
};

const buildExamNoticeRowHtml = (item = {}) => `
  <div class="exam-notice-edit-row">
    <input class="js-en-title" value="${escapeHtml(item.title || "")}" placeholder="考试名称/科目（如：期末考）" maxlength="60">
    <input class="js-en-time" value="${escapeHtml(item.timeText || "")}" placeholder="考试时间（如：2026-12-20 14:00）" maxlength="60">
    <input class="js-en-dur" value="${escapeHtml(item.duration || "")}" placeholder="时长（如：90 分钟）" maxlength="40">
    <input class="js-en-note" value="${escapeHtml(item.note || "")}" placeholder="考场/备注（可选）" maxlength="160">
    <button type="button" class="btn ghost-danger tiny js-del-exam-notice" title="移除">×</button>
  </div>
`;

const EN_EMPTY_HINT = '<div class="muted-text js-en-empty" style="font-size:0.75rem;">暂无考试安排，点击右侧「+ 添加考试信息」即可在题库首页展示考试时间与倒计时</div>';

export const buildSiteConfigCardHtml = (cfg = {}) => {
  const notices = Array.isArray(cfg.examNotices) ? cfg.examNotices : [];
  return `
  <section class="panel sys-card full-span">
    <div class="row-gap" style="justify-content:space-between;">
      <h3 style="margin:0;font-size:1rem;">站点基础设置与公告</h3>
      <span class="badge">${cfg.allowGuestBrowse === false ? "仅登录可见" : "允许访客浏览"}</span>
    </div>
    <form id="sys-site-form" class="stack-form">
      <div class="row-gap">
        <label style="flex:1;"><span>站点名称</span><input id="site-cfg-name" value="${escapeHtml(cfg.siteName || "QuizSprint")}" required maxlength="40"></label>
        <label style="flex:1;"><span>副标题</span><input id="site-cfg-sub" value="${escapeHtml(cfg.subtitle ?? "Question Bank")}" maxlength="60"></label>
      </div>
      <label><span>顶部通知公告栏（留空则隐藏）</span><input id="site-cfg-ann" value="${escapeHtml(cfg.announcement || "")}" placeholder="如：期末模拟考将于本周五 20:00 开放" maxlength="300"></label>
      <label><span>页脚自定义备注（留空保持默认）</span><input id="site-cfg-footer" value="${escapeHtml(cfg.footerNote || "")}" placeholder="如：计科学院内部共学题库" maxlength="120"></label>
      <label><span>关于我们页自定义简介（留空则展示默认共学介绍）</span><textarea id="site-cfg-about" rows="2" maxlength="1200" placeholder="例如：把笔记、题库与经验收集起来，让大家一起用、一起学习、一起进步...">${escapeHtml(cfg.aboutIntro || "")}</textarea></label>
      <div class="exam-notice-editor">
        <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
          <span style="font-size:0.8125rem;font-weight:600;">考试时间与通知信息（展示在题库首页顶部）</span>
          <button type="button" id="site-add-exam-notice" class="btn ghost tiny">+ 添加考试信息</button>
        </div>
        <div id="site-exam-notices-list" class="stack-form" style="gap:6px;">
          ${notices.length ? notices.map(buildExamNoticeRowHtml).join("") : EN_EMPTY_HINT}
        </div>
      </div>
      <label class="row-gap" style="flex-direction:row;cursor:pointer;font-weight:500;">
        <input id="site-cfg-guest" type="checkbox" ${cfg.allowGuestBrowse !== false ? "checked" : ""}>
        <span>允许未登录访客浏览公开题库与搜题</span>
      </label>
      <label class="row-gap" style="flex-direction:row;cursor:pointer;font-weight:500;">
        <input id="site-cfg-clear-stats" type="checkbox" ${cfg.allowUserClearStats ? "checked" : ""}>
        <span>允许学员在「学习统计」自行清空学情统计与学习时长（默认隐藏，关闭后仅管理员可在「用户与门禁」清理）</span>
      </label>
      <div class="row-gap" style="justify-content:flex-end;">
        <button type="submit" class="btn primary tiny">保存站点设置</button>
      </div>
    </form>
  </section>
`;
};

const buildAuditRowsHtml = (logs = []) => logs.map((l) => `
  <tr>
    <td data-label="时间" class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(l.createdAt) || "-")}</td>
    <td data-label="操作人">${escapeHtml(l.actor)}</td>
    <td data-label="动作"><code>${escapeHtml(l.action)}</code></td>
    <td data-label="对象">${escapeHtml(l.target || "-")}</td>
    <td data-label="详情" class="muted-text">${escapeHtml(l.detail || "-")}</td>
    <td data-label="IP" class="muted-text">${escapeHtml(l.ip || "-")}</td>
  </tr>
`).join("") || '<tr><td colspan="6" class="muted-text">暂无匹配审计记录</td></tr>';

export const buildAuditLogsCardHtml = (logs = [], filter = { q: "", action: "" }) => `
  <section class="panel sys-card full-span">
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
      <div>
        <h3 style="margin:0;font-size:1rem;">高危操作审计日志</h3>
        <span class="muted-text">自动记录删题库、清空试题、权限变更、恢复备份与站点配置操作（保留最近 1000 条）</span>
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <input id="aud-q" type="search" value="${escapeHtml(filter.q || "")}" placeholder="筛选操作人/对象/详情..." style="width:170px;">
        <input id="aud-act" type="search" value="${escapeHtml(filter.action || "")}" placeholder="动作前缀如 user." style="width:130px;">
        <button type="button" id="aud-search-btn" class="btn ghost tiny">筛选</button>
        <button type="button" id="aud-export-btn" class="btn ghost tiny">导出 CSV</button>
        <span id="aud-count" class="badge">${logs.length} 条记录</span>
      </div>
    </div>
    <div class="table-wrap" style="max-height:260px;overflow-y:auto;">
      <table class="data-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>详情</th><th>IP</th></tr></thead>
        <tbody id="aud-tbody">${buildAuditRowsHtml(logs)}</tbody>
      </table>
    </div>
  </section>
`;

export const bindAuditLogsCard = (container, { getLogs, onFilter }) => {
  const runFilter = async () => {
    const q = container.querySelector("#aud-q")?.value.trim() || "";
    const action = container.querySelector("#aud-act")?.value.trim() || "";
    const logs = await onFilter?.({ q, action });
    if (Array.isArray(logs)) {
      const tbody = container.querySelector("#aud-tbody");
      const cnt = container.querySelector("#aud-count");
      if (tbody) tbody.innerHTML = buildAuditRowsHtml(logs);
      if (cnt) cnt.textContent = `${logs.length} 条记录`;
    }
  };
  container.querySelector("#aud-search-btn")?.addEventListener("click", runFilter);
  container.querySelector("#aud-q")?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); runFilter(); } });
  container.querySelector("#aud-act")?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); runFilter(); } });
  container.querySelector("#aud-export-btn")?.addEventListener("click", () => {
    const rows = getLogs?.() || [];
    if (!rows.length) return showToast("当前没有可导出的审计日志", "bad");
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = ["时间,操作人,动作,对象,详情,IP", ...rows.map((l) => [formatShanghaiDateTime(l.createdAt), l.actor, l.action, l.target, l.detail, l.ip].map(esc).join(","))].join("\n");
    const blob = new Blob([`\uFEFF${csv}\n`], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `quizsprint-audit-logs.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    showToast(`已导出 ${rows.length} 条审计日志`, "ok");
  });
};

export const bindSiteConfigCard = (container, onUpdated) => {
  const listEl = container.querySelector("#site-exam-notices-list");
  container.querySelector("#site-add-exam-notice")?.addEventListener("click", () => {
    if (!listEl) return;
    if (listEl.querySelectorAll(".exam-notice-edit-row").length >= 20) return showToast("最多添加 20 条考试安排", "bad");
    listEl.querySelector(".js-en-empty")?.remove();
    listEl.insertAdjacentHTML("beforeend", buildExamNoticeRowHtml({}));
    listEl.lastElementChild?.querySelector(".js-en-title")?.focus();
  });
  listEl?.addEventListener("click", (e) => {
    const delBtn = e.target.closest(".js-del-exam-notice");
    if (!delBtn) return;
    delBtn.closest(".exam-notice-edit-row")?.remove();
    if (!listEl.querySelector(".exam-notice-edit-row")) listEl.innerHTML = EN_EMPTY_HINT;
  });
  container.querySelector("#sys-site-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const examNotices = [...(listEl?.querySelectorAll(".exam-notice-edit-row") || [])].map((row) => ({
      title: row.querySelector(".js-en-title").value.trim(),
      timeText: row.querySelector(".js-en-time").value.trim(),
      duration: row.querySelector(".js-en-dur").value.trim(),
      note: row.querySelector(".js-en-note").value.trim()
    })).filter((item) => item.title || item.timeText);
    try {
      const res = await apiRequest("/api/admin/site", {
        method: "PUT",
        body: JSON.stringify({
          siteName: container.querySelector("#site-cfg-name").value.trim(),
          subtitle: container.querySelector("#site-cfg-sub").value.trim(),
          announcement: container.querySelector("#site-cfg-ann").value.trim(),
          footerNote: container.querySelector("#site-cfg-footer")?.value.trim() || "",
          aboutIntro: container.querySelector("#site-cfg-about")?.value.trim() || "",
          allowGuestBrowse: container.querySelector("#site-cfg-guest").checked,
          allowUserClearStats: Boolean(container.querySelector("#site-cfg-clear-stats")?.checked),
          examNotices
        })
      });
      showToast("站点设置已保存并实时生效", "ok");
      await onUpdated?.(res.siteConfig);
    } catch (err) {
      showToast(err.message, "bad");
    }
  });
};

const buildServerErrorRowsHtml = (errors = []) => errors.map((e) => `
  <div style="padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--surface-soft);">
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
      <div class="row-gap" style="gap:6px;">
        <code>${escapeHtml(e.requestId)}</code>
        <span class="badge bad">${e.status || 500}</span>
        <code>${escapeHtml(e.method)} ${escapeHtml(e.pathname)}</code>
      </div>
      <span class="muted-text" style="font-size:0.75rem;">${escapeHtml(formatShanghaiDateTime(e.time) || e.time)}</span>
    </div>
    <div style="margin-top:4px;font-size:0.8125rem;color:var(--bad);">${escapeHtml(e.message)}</div>
    ${e.stack ? `<pre style="margin:6px 0 0;padding:6px 8px;font-size:0.72rem;overflow-x:auto;background:var(--surface);border-radius:6px;border:1px solid var(--line);">${escapeHtml(e.stack)}</pre>` : ""}
  </div>
`).join("") || '<div class="muted-text" style="font-size:0.8rem;">当前内存缓冲暂无服务端异常记录（遇到用户导出的 <code>req_xxx</code> 编号可在此快速核查堆栈）。</div>';

export const buildServerErrorsCardHtml = (errors = [], q = "") => `
  <section class="panel sys-card full-span">
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
      <div>
        <h3 style="margin:0;font-size:1rem;">服务端异常排查（按错误编号检索）</h3>
        <span class="muted-text">仅管理员可见；输入用户诊断日志中的 <code>req_xxx</code> 编号即可定位脱敏堆栈（内存保留最近 100 条）</span>
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <input id="serr-q" type="search" value="${escapeHtml(q)}" placeholder="输入 req_xxx 或接口路径..." style="width:200px;">
        <button type="button" id="serr-search-btn" class="btn ghost tiny">检索</button>
        <button type="button" id="serr-clear-btn" class="btn ghost-danger tiny">清空</button>
        <span id="serr-count" class="badge ${errors.length ? "bad" : "ok"}">${errors.length} 条</span>
      </div>
    </div>
    <div id="serr-list" class="stack-form" style="gap:8px;max-height:260px;overflow-y:auto;">${buildServerErrorRowsHtml(errors)}</div>
  </section>
`;

export const bindServerErrorsCard = (container, { onQuery, onClear } = {}) => {
  const run = async () => {
    const q = container.querySelector("#serr-q")?.value.trim() || "";
    const list = await onQuery?.(q);
    if (Array.isArray(list)) {
      const wrap = container.querySelector("#serr-list");
      const cnt = container.querySelector("#serr-count");
      if (wrap) wrap.innerHTML = buildServerErrorRowsHtml(list);
      if (cnt) { cnt.textContent = `${list.length} 条`; cnt.className = `badge ${list.length ? "bad" : "ok"}`; }
    }
  };
  container.querySelector("#serr-search-btn")?.addEventListener("click", run);
  container.querySelector("#serr-q")?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } });
  container.querySelector("#serr-clear-btn")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "清空服务端异常缓冲", message: "确定清空当前内存中的服务端异常记录吗？", confirmText: "确认清空", danger: true });
    if (!ok) return;
    await onClear?.();
  });
};
