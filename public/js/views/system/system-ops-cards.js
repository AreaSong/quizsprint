import { apiRequest, escapeHtml, showToast } from "../../api.js";
import {
  formatShanghaiDate,
  formatShanghaiDateTime,
  shanghaiDayOfWeek,
  shanghaiNowParts,
  shanghaiToday
} from "../../core/shanghai-time.js";
import { renderCheckChipHtml, renderDisclosureHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const pad2 = (n) => String(Math.max(0, Math.floor(Number(n || 0)))).padStart(2, "0");

/** 实时运行时长格式化（支持每秒跳动且无抖动） */
export const formatLiveUptime = (totalSec) => {
  const s = Math.max(0, Math.floor(Number(totalSec || 0)));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d} 天 ${pad2(h)}:${pad2(m)}:${pad2(sec)}`;
  if (h > 0) return `${h} 小时 ${pad2(m)} 分 ${pad2(sec)} 秒`;
  return `${m} 分 ${pad2(sec)} 秒`;
};

export const formatBytes = (bytes) => {
  const n = Number(bytes || 0);
  return n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`;
};

const dayDiffFromToday = (ymd) => {
  const today = shanghaiToday();
  if (!ymd || !today) return null;
  const a = Date.parse(`${today}T12:00:00Z`);
  const b = Date.parse(`${ymd}T12:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((a - b) / 86400000) : null;
};

const formatHumanDayLabel = (ymd) => {
  const diff = dayDiffFromToday(ymd);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  if (diff === 2) return "前天";
  if (diff === -1) return "明天";
  if (diff === -2) return "后天";
  const todayYear = shanghaiToday().slice(0, 4);
  const [y, m, d] = String(ymd || "").split("-");
  if (!y || !m || !d) return ymd || "-";
  return y === todayYear ? `${Number(m)}月${Number(d)}日` : `${y}年${Number(m)}月${Number(d)}日`;
};

const formatRelativeAge = (iso, ymd = "") => {
  const ts = Date.parse(iso || "");
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  const calDiff = ymd ? dayDiffFromToday(ymd) : null;
  if (diffSec < 86400 && (!calDiff || calDiff <= 1)) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (calDiff && calDiff > 0) return `${calDiff} 天前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
};

const formatSnapTimeParts = (iso) => {
  const dt = formatShanghaiDateTime(iso);
  if (!dt) return { primary: "未知时间", week: "", rel: "", date: "-" };
  const date = dt.slice(0, 10);
  const hms = dt.slice(11, 19);
  const week = WEEKDAYS[shanghaiDayOfWeek(date)] || "";
  return {
    primary: `${formatHumanDayLabel(date)} ${hms}`,
    week,
    rel: formatRelativeAge(iso, date),
    date
  };
};

const formatNextBackupHint = (enabled, intervalHours, backups = [], status = {}) => {
  if (!enabled) return "定时任务已停用（仍可手动生成快照）";
  const baseIso = backups[0]?.createdAt || status?.lastSucceededAt || "";
  const baseTs = Date.parse(baseIso);
  if (!Number.isFinite(baseTs)) return "尚未运行 · 启动后将按周期自动生成首份快照";
  const nextMs = baseTs + Math.max(1, Number(intervalHours || 24)) * 3600 * 1000;
  const remainMs = nextMs - Date.now();
  if (remainMs <= 60000) return "即将触发（等待下一轮调度写入）";
  const nextDate = formatShanghaiDate(nextMs);
  const nextHm = shanghaiNowParts(new Date(nextMs)).hm;
  const remainMin = Math.ceil(remainMs / 60000);
  const remainText = remainMin >= 60
    ? `约 ${Math.floor(remainMin / 60)} 小时${remainMin % 60 >= 10 ? ` ${remainMin % 60} 分` : ""}后`
    : `约 ${remainMin} 分钟后`;
  return `${formatHumanDayLabel(nextDate)} ${nextHm}（${remainText}）`;
};

const formatProbeText = (probe) => {
  if (!probe) return "未启用自动探测";
  if (!probe.enabled) return "已关闭（可通过 AUTO_UPDATE_CHECK_MINUTES 开启）";
  const timeText = probe.checkedAt ? (formatShanghaiDateTime(probe.checkedAt).slice(11) || "等待首轮") : "等待首轮";
  const errText = probe.error ? ` · 异常：${probe.error}` : "";
  return `每 ${probe.intervalMinutes || 3} 分钟 · 上次 ${timeText}${errText}`;
};

const renderDirtyFilesHtml = (files = []) => {
  if (!files.length) return "";
  const items = files.map((line) => {
    const raw = String(line || "");
    const m = raw.match(/^\s*([MADRCU?!]{1,2})\s+(.+)$/);
    const code = m ? m[1] : (raw.slice(0, 2).trim() || "M");
    const filePath = m ? m[2].trim() : (raw.slice(3).trim() || raw);
    return `<div class="sys-dirty-row"><span class="qs-tag qs-tag--warn">${escapeHtml(code)}</span><code>${escapeHtml(filePath)}</code></div>`;
  }).join("");
  return renderDisclosureHtml({
    className: "sys-dirty-box",
    summary: `查看 ${files.length} 个未提交修改（本地工作区未清理前已锁定在线拉取）`,
    bodyClass: "sys-dirty-list",
    bodyHtml: items
  });
};

const renderCommitsHtml = (checkResult) => {
  if (!checkResult) return "";
  const behind = Number(checkResult.behindCount || 0);
  if (!checkResult.commits?.length) {
    const isErr = Boolean(checkResult.msg && checkResult.msg.includes("失败"));
    return `<div class="sys-status-line ${isErr ? "is-bad" : "is-ok"}">${isErr ? "!" : "✓"} ${escapeHtml(checkResult.msg || "当前已是最新版本")}</div>`;
  }
  return `
    <div class="sys-check-res">
      <div style="font-weight:600;font-size:0.8rem;margin-bottom:4px;">发现 ${behind} 个待拉取补丁：</div>
      <div class="commit-list">${checkResult.commits.map((c) => `
        <div class="row-gap" style="justify-content:space-between;flex-wrap:nowrap;align-items:baseline;gap:12px;">
          <span style="min-width:0;"><code>${escapeHtml(c.hash)}</code> ${escapeHtml(c.message)}</span>
          <span class="muted-text" style="white-space:nowrap;flex-shrink:0;">${escapeHtml(formatShanghaiDateTime(c.date) || String(c.date || "").slice(0, 19).replace("T", " "))}</span>
        </div>`).join("")}</div>
    </div>
  `;
};

/** 左栏卡片 1：在线更新与服务管理 */
export const buildUpdateCardHtml = (st = {}, checkResult = null, outputText = "") => {
  const probe = st.updateProbe || checkResult?.updateProbe;
  const behind = Number(checkResult?.behindCount || 0);
  const dirtyFiles = Array.isArray(st.dirtyFiles) ? st.dirtyFiles : [];
  const dirtyCount = dirtyFiles.length;
  const onlyTodoDirty = dirtyCount > 0 && dirtyFiles.every((line) => /^\s*[MADRCU?!]{1,2}\s+TODO\.md$/.test(String(line || "")));
  const pullDisabledReason = !st.isGitRepo
    ? "当前目录不是 Git 仓库，无法执行在线拉取"
    : (st.dirty && !onlyTodoDirty ? `存在 ${dirtyCount} 个未提交修改，为避免冲突已禁用在线拉取` : "");
  const commitTime = formatShanghaiDateTime(st.commitDate) || String(st.commitDate || "").slice(0, 19).replace("T", " ");
  const footHint = !st.isGitRepo ? pullDisabledReason : (st.dirty ? "" : "支持 Git 快速拉取并自动重启服务");

  return `
    <section class="panel sys-card">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <h3 style="margin:0;font-size:0.95rem;">在线更新与服务管理</h3>
        <div class="row-gap" style="gap:6px;">
          ${behind > 0 ? `<span class="qs-tag qs-tag--warn">待更新 ${behind}</span>` : ""}
          <span class="qs-tag ${st.dirty ? "qs-tag--bad" : "qs-tag--ok"}">${st.isGitRepo ? (st.dirty ? `未提交修改 (${dirtyCount})` : "工作区干净") : "静态模式"}</span>
        </div>
      </div>
      <div class="sys-meta-box sys-kv-grid">
        <div class="sys-kv-row"><span class="sys-kv-k">代码分支</span><span class="sys-kv-v">${st.isGitRepo ? `<strong>${escapeHtml(st.branch)}</strong> · <code>${escapeHtml(st.shortCommit)}</code> <span class="muted-text">${escapeHtml(st.commitMessage)}</span>` : "非 Git 仓库运行"}</span></div>
        ${st.isGitRepo ? `<div class="sys-kv-row"><span class="sys-kv-k">提交时间</span><span class="sys-kv-v muted-text">${escapeHtml(commitTime || "-")}</span></div>` : ""}
        <div class="sys-kv-row"><span class="sys-kv-k">运行环境</span><span class="sys-kv-v"><code>Node.js ${escapeHtml(st.nodeVersion || "-")}</code> · <span class="qs-tag">Schema v${escapeHtml(String(st.schemaVersion || 4))}</span></span></div>
        <div class="sys-kv-row"><span class="sys-kv-k">自动探测</span><span class="sys-kv-v muted-text">${escapeHtml(formatProbeText(probe))}</span></div>
      </div>
      ${st.isGitRepo && dirtyCount ? renderDirtyFilesHtml(st.dirtyFiles) : ""}
      ${renderCommitsHtml(checkResult)}
      <div id="sys-output" class="muted-text" style="font-size:0.75rem;white-space:pre-wrap;" ${outputText ? "" : "hidden"}>${escapeHtml(outputText)}</div>
      <div class="row-gap" style="justify-content:${footHint ? "space-between" : "flex-end"};flex-wrap:wrap;gap:8px;padding-top:2px;">
        ${footHint ? `<span class="muted-text" style="font-size:0.74rem;">${escapeHtml(footHint)}</span>` : ""}
        <div class="row-gap" style="gap:6px;flex:none;">
          <button type="button" id="sys-check-btn" class="qs-btn qs-btn--secondary qs-btn--sm">立即探测</button>
          <button type="button" id="sys-pull-btn" class="qs-btn qs-btn--primary qs-btn--sm" ${pullDisabledReason ? `disabled title="${escapeHtml(pullDisabledReason)}"` : ""}>${behind > 0 ? `更新并重启 (${behind})` : "更新并重启"}</button>
          <button type="button" id="sys-restart-btn" class="qs-btn qs-btn--danger-ghost qs-btn--sm">重启服务</button>
        </div>
      </div>
    </section>
  `;
};

/** 左栏卡片 2：数据库即时灾备与维护 */
export const buildDbManualCardHtml = (dbStats = {}, maintainReport = "") => {
  const c = dbStats?.counts || {};
  const pre = dbStats?.preRestoreSnapshot;
  const preTime = pre ? formatSnapTimeParts(pre.createdAt) : null;
  const stats = [
    ["题库", c.banks ?? "-"],
    ["试题", c.questions ?? "-"],
    ["账号", c.users ?? "-"],
    ["考试", c.exams ?? "-"],
    ["交卷", c.submissions ?? "-"],
    ["错题聚合", c.wrongStats ?? "-"],
    ["上传图片", dbStats?.uploadCount ?? "-"]
  ];
  return `
    <section class="panel sys-card">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <h3 style="margin:0;font-size:0.95rem;">数据库即时灾备与维护</h3>
        <span class="qs-tag qs-tag--ok">${escapeHtml(dbStats?.journalMode || "WAL")} · ${formatBytes(dbStats?.dbSizeBytes)}</span>
      </div>
      <div class="sys-stat-strip">
        ${stats.map(([label, val]) => `<div class="sys-stat-cell"><strong>${escapeHtml(String(val))}</strong><span>${label}</span></div>`).join("")}
      </div>
      <p class="muted-text" style="margin:0;font-size:0.76rem;line-height:1.5;">推荐下载 <code>.qsbak</code> 全量包（含上传图片，支持 ≤ 64MB 直传热恢复）；恢复前自动保留 <code>pre-restore.db</code> 应急快照。</p>
      ${pre ? `
        <div class="sys-prerestore-bar">
          <span class="sys-prerestore-info">已保留恢复前应急快照 · <strong>${escapeHtml(preTime.primary)}</strong>（${formatBytes(pre.sizeBytes)}）</span>
          <a class="qs-btn qs-btn--ghost qs-btn--sm" href="/api/admin/backup/pre-restore" style="text-decoration:none;flex:none;">下载应急快照</a>
        </div>
      ` : ""}
      ${maintainReport ? `<div class="sys-report-bar">${escapeHtml(maintainReport)}</div>` : ""}
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;padding-top:2px;">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <label class="qs-btn qs-btn--danger-ghost qs-btn--sm" style="cursor:pointer;">上传热恢复<input id="db-restore-file" type="file" accept=".qsbak,.db,.sqlite,.sqlite3" hidden></label>
          <button type="button" id="db-maintain-btn" class="qs-btn qs-btn--ghost qs-btn--sm">清理压缩</button>
          <button type="button" id="db-orphan-btn" class="qs-btn qs-btn--ghost qs-btn--sm" title="扫描并清理 uploads 与规划截图中的无引用孤儿图片">孤儿附件</button>
        </div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <a class="qs-btn qs-btn--secondary qs-btn--sm" href="/api/admin/backup.db" style="text-decoration:none;">导出纯库 (.db)</a>
          <a class="qs-btn qs-btn--primary qs-btn--sm" href="/api/admin/backup/full" style="text-decoration:none;">下载完整备份 (.qsbak)</a>
        </div>
      </div>
    </section>
  `;
};

const renderSnapTableRows = (list = [], latestName = "") => {
  if (!list.length) {
    return '<tr class="inv-empty-row"><td colspan="3" class="muted-text" style="text-align:center;padding:26px 12px;">暂无匹配的备份快照，点击右上角「立即生成快照」即可写入服务器目录</td></tr>';
  }
  return list.map((b) => {
    const isFull = String(b.name || "").endsWith(".qsbak");
    const isManual = b.source === "manual" || String(b.name || "").startsWith("manual-");
    const isLatest = b.name === latestName;
    const t = formatSnapTimeParts(b.createdAt);
    return `
      <tr>
        <td class="sys-snap-td-time">
          <div class="sys-snap-t1">
            <strong>${escapeHtml(t.primary)}</strong>
            <span class="sys-snap-week">${escapeHtml(t.week)}${t.rel ? ` · ${escapeHtml(t.rel)}` : ""}</span>
            ${isLatest ? '<span class="qs-tag qs-tag--ok">最新</span>' : ""}
            <span class="qs-tag ${isManual ? "qs-tag--warn" : ""}">${isManual ? "手动" : "定时"}</span>
          </div>
          <div class="sys-snap-t2 muted-text" title="${escapeHtml(b.name)}">${escapeHtml(t.date)} · <code>${escapeHtml(b.name)}</code></div>
        </td>
        <td class="sys-snap-td-meta">
          <div class="sys-snap-size">${formatBytes(b.sizeBytes)}</div>
          <div class="muted-text" style="font-size:0.7rem;">${isFull ? "全量 .qsbak" : "纯库 .db"}</div>
        </td>
        <td class="sys-snap-td-ops">
          <a class="qs-btn qs-btn--ghost qs-btn--sm" href="/api/admin/backups/${encodeURIComponent(b.name)}" style="text-decoration:none;">下载</a>
          ${b.canHotRestore === false
            ? '<span class="muted-text" style="font-size:0.72rem;padding:0 4px;">超上限</span>'
            : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-restore-auto-bak" data-name="${escapeHtml(b.name)}">恢复</button>`}
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-del-auto-bak" data-name="${escapeHtml(b.name)}">删除</button>
        </td>
      </tr>
    `;
  }).join("");
};

/** 右栏独立卡片：服务器定时备份策略（可折叠）与「时间优先」历史快照表格 */
export const buildAutoBackupCardHtml = ({ backups = [], config = {}, resolvedDir = "", status = {} } = {}, ui = {}) => {
  const enabled = config.enabled !== false;
  const interval = config.intervalHours ?? 24;
  const keep = config.keepCount ?? 7;
  const fmt = config.format === "db" ? "db" : "full";
  const showConfig = Boolean(ui.showConfig);
  const fmtFilter = ui.fmtFilter || "all";
  const snapCollapsed = Boolean(ui.snapCollapsed);

  const totalBytes = backups.reduce((acc, b) => acc + Number(b.sizeBytes || 0), 0);
  const hasManual = backups.some((b) => b.source === "manual" || String(b.name || "").startsWith("manual-"));
  const filtered = backups.filter((b) => {
    if (fmtFilter === "qsbak") return String(b.name || "").endsWith(".qsbak");
    if (fmtFilter === "db") return String(b.name || "").endsWith(".db");
    if (fmtFilter === "manual") return b.source === "manual" || String(b.name || "").startsWith("manual-");
    return true;
  });
  const latestName = backups[0]?.name || "";
  const nextHint = formatNextBackupHint(enabled, interval, backups, status);
  const quotaText = `${backups.length} / ${keep} 份 · 共 ${formatBytes(totalBytes)}`;

  return `
    <section class="panel sys-card sys-backup-pane">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <h3 style="margin:0;font-size:0.95rem;">服务器定时备份与快照库</h3>
          <span class="qs-tag ${enabled ? "qs-tag--ok" : ""}">${enabled ? `每 ${escapeHtml(String(interval))} 小时 · 留 ${escapeHtml(String(keep))} 份` : "定时已停用"}</span>
        </div>
        <div class="row-gap" style="gap:6px;flex:none;">
          <button type="button" id="sys-bak-cfg-toggle" class="qs-btn ${showConfig ? "qs-btn--primary" : "qs-btn--ghost"} qs-btn--sm">${showConfig ? "收起策略" : "修改策略"}</button>
          <button type="button" id="sys-auto-backup-btn" class="qs-btn qs-btn--secondary qs-btn--sm">立即生成快照</button>
        </div>
      </div>

      <div class="sys-meta-box sys-kv-grid">
        <div class="sys-kv-row"><span class="sys-kv-k">下次预计</span><span class="sys-kv-v">${escapeHtml(nextHint)}</span></div>
        <div class="sys-kv-row">
          <span class="sys-kv-k">生效目录</span>
          <span class="sys-kv-v sys-dir-line">
            <code title="${escapeHtml(resolvedDir || "data/backups")}">${escapeHtml(resolvedDir || "data/backups")}</code>
            <button type="button" id="sys-bak-copy-dir" class="qs-btn qs-btn--ghost qs-btn--sm" data-dir="${escapeHtml(resolvedDir || "data/backups")}">复制路径</button>
          </span>
        </div>
      </div>

      ${status.consecutiveFailures || status.directoryUnavailable ? `
        <div class="inv-gate-notice is-warn" role="alert">
          <span>${status.directoryUnavailable ? "备份目录当前不可读" : "最近一次自动备份失败"}${status.lastFailedAt ? ` · ${escapeHtml(formatShanghaiDateTime(status.lastFailedAt))}` : ""}${status.errorCode ? ` · ${escapeHtml(status.errorCode)}` : ""}</span>
        </div>
      ` : ""}

      <form id="sys-bak-cfg-form" class="sys-bak-form stack-form" ${showConfig ? "" : "hidden"}>
        ${renderCheckChipHtml({
          id: "bak-cfg-enabled",
          label: "开启服务端定时自动备份（按周期自动滚动写入）",
          checked: enabled,
          className: "sec-check-chip",
          wrapAttrs: { style: "align-self:flex-start;" }
        })}
        <div class="sys-bak-fields ${enabled ? "" : "is-off"}">
          <div class="row-gap" style="flex-wrap:wrap;">
            <label style="flex:0.8;min-width:92px;"><span>间隔（小时）</span><input id="bak-cfg-interval" type="number" min="1" max="720" step="1" value="${escapeHtml(String(interval))}" ${enabled ? "" : "disabled"} required></label>
            <label style="flex:0.8;min-width:92px;"><span>保留份数</span><input id="bak-cfg-keep" type="number" min="1" max="90" step="1" value="${escapeHtml(String(keep))}" ${enabled ? "" : "disabled"} required></label>
            <label style="flex:1.4;min-width:140px;"><span>快照格式</span>
              <select id="bak-cfg-format" ${enabled ? "" : "disabled"}>
                <option value="full" ${fmt === "full" ? "selected" : ""}>含配图全量包 (.qsbak)</option>
                <option value="db" ${fmt === "db" ? "selected" : ""}>纯数据库 (.db)</option>
              </select>
            </label>
          </div>
          <div class="row-gap" style="flex-wrap:wrap;align-items:flex-end;margin-top:8px;">
            <label style="flex:1;min-width:180px;"><span>服务器存储路径（留空默认 data/backups）</span>
              <input id="bak-cfg-dir" value="${escapeHtml(config.backupDir || "")}" placeholder="如：/opt/quizsprint/backups" ${enabled ? "" : "disabled"}>
            </label>
            <button type="submit" id="sys-bak-cfg-save" class="qs-btn qs-btn--secondary qs-btn--sm">策略已同步</button>
          </div>
        </div>
      </form>

      <div class="sys-snap-section">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong style="font-size:0.84rem;">已存快照列表</strong>
            <span class="qs-tag" title="${backups.length >= keep ? "已达保留份数上限，新增快照将自动滚动淘汰最旧一份" : ""}">${escapeHtml(quotaText)}</span>
          </div>
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            ${backups.length ? `
              <button type="button" class="import-filter-pill js-snap-fmt ${fmtFilter === "all" ? "is-active" : ""}" data-fmt="all">全部</button>
              <button type="button" class="import-filter-pill is-ok js-snap-fmt ${fmtFilter === "qsbak" ? "is-active" : ""}" data-fmt="qsbak">.qsbak</button>
              <button type="button" class="import-filter-pill js-snap-fmt ${fmtFilter === "db" ? "is-active" : ""}" data-fmt="db">.db</button>
              ${hasManual ? `<button type="button" class="import-filter-pill is-warn js-snap-fmt ${fmtFilter === "manual" ? "is-active" : ""}" data-fmt="manual">手动</button>` : ""}
            ` : ""}
            <button type="button" id="sys-snap-collapse" class="qs-btn qs-btn--ghost qs-btn--sm">${snapCollapsed ? `展开列表 (${filtered.length})` : "收起列表"}</button>
          </div>
        </div>
        <div class="admin-table-wrap sys-snap-table-wrap" ${snapCollapsed ? "hidden" : ""}>
          <table class="data-table sys-snap-table">
            <thead>
              <tr>
                <th>备份时间与来源</th>
                <th style="width:94px;text-align:right;">大小 / 格式</th>
                <th style="width:146px;text-align:right;">操作</th>
              </tr>
            </thead>
            <tbody>${renderSnapTableRows(filtered, latestName)}</tbody>
          </table>
        </div>
      </div>
    </section>
  `;
};

export const bindAutoBackupCard = (container, { onSaved, onDelete, onRestore, onToggleConfig, onFilterFmt, onToggleSnapList, signal } = {}) => {
  container.querySelector("#sys-bak-cfg-toggle")?.addEventListener("click", () => onToggleConfig?.(), { signal });
  container.querySelector("#sys-snap-collapse")?.addEventListener("click", () => onToggleSnapList?.(), { signal });
  container.querySelector("#sys-bak-copy-dir")?.addEventListener("click", (e) => {
    const dir = e.currentTarget.dataset.dir || "";
    if (!dir) return;
    navigator.clipboard?.writeText(dir).then(() => showToast("已复制备份目录路径", "ok")).catch(() => {});
  }, { signal });
  container.querySelectorAll(".js-snap-fmt").forEach((btn) => btn.addEventListener("click", () => {
    onFilterFmt?.(btn.dataset.fmt || "all");
  }, { signal }));

  const form = container.querySelector("#sys-bak-cfg-form");
  if (form) {
    const saveBtn = form.querySelector("#sys-bak-cfg-save");
    const enabledChk = form.querySelector("#bak-cfg-enabled");
    const fieldsWrap = form.querySelector(".sys-bak-fields");
    const readVals = () => ({
      enabled: Boolean(enabledChk?.checked),
      intervalHours: Number(form.querySelector("#bak-cfg-interval")?.value || 24),
      keepCount: Number(form.querySelector("#bak-cfg-keep")?.value || 7),
      format: form.querySelector("#bak-cfg-format")?.value || "full",
      backupDir: form.querySelector("#bak-cfg-dir")?.value.trim() || ""
    });
    const initialSnap = JSON.stringify(readVals());
    const syncState = () => {
      const on = Boolean(enabledChk?.checked);
      fieldsWrap?.classList.toggle("is-off", !on);
      fieldsWrap?.querySelectorAll("input, select").forEach((el) => { el.disabled = !on; });
      const dirty = JSON.stringify(readVals()) !== initialSnap;
      if (saveBtn) {
        saveBtn.className = `qs-btn ${dirty ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm`;
        saveBtn.textContent = dirty ? "保存备份策略 *" : "策略已同步";
      }
    };
    form.addEventListener("input", syncState, { signal });
    form.addEventListener("change", syncState, { signal });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await apiRequest("/api/admin/backups/config", { method: "PUT", body: JSON.stringify(readVals()), signal });
        if (!signal?.aborted) { showToast("自动备份策略已保存并生效", "ok"); await onSaved?.(res); }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
    }, { signal });
  }

  container.querySelectorAll(".js-restore-auto-bak").forEach((btn) => btn.addEventListener("click", async () => {
    const name = btn.dataset.name;
    const ok = await openConfirmDialog({
      title: "从服务器快照恢复",
      message: `确定使用本地快照「${name}」覆盖当前数据库与配图吗？恢复前会自动保留一份 pre-restore 快照。`,
      confirmText: "确认恢复",
      danger: true
    });
    if (!ok || signal?.aborted) return;
    try {
      showToast("正在从快照恢复数据...");
      const res = await apiRequest(`/api/admin/backups/${encodeURIComponent(name)}/restore`, { method: "POST", signal });
      if (!signal?.aborted) { showToast(res.msg || "数据库恢复完成", "ok"); await onRestore?.(res, name); }
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal }));

  container.querySelectorAll(".js-del-auto-bak").forEach((btn) => btn.addEventListener("click", async () => {
    const name = btn.dataset.name;
    const ok = await openConfirmDialog({
      title: "删除备份快照",
      message: `确定永久删除服务器快照「${name}」吗？删除后无法找回。`,
      confirmText: "确认删除",
      danger: true
    });
    if (!ok || signal?.aborted) return;
    try {
      await apiRequest(`/api/admin/backups/${encodeURIComponent(name)}`, { method: "DELETE", signal });
      if (!signal?.aborted) { showToast("已删除备份快照", "ok"); await onDelete?.(); }
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal }));
};

const waitUntilPoll = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
  const timer = setTimeout(finish, ms);
  signal.addEventListener("abort", finish, { once: true });
});

/** 服务重启后轮询 /health 等待新进程就绪 */
export const pollUntilReady = async (outputEl, signal) => {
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
