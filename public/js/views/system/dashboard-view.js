/**
 * 管理后台全局总览看板（#dashboard）：全站核心规模、待办风险预警、高频快捷入口与实时运行摘要。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { renderVersionStageBadgeHtml } from "../../core/version-stage.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { openWatermarkRevealDialog } from "../exams/watermark-scanner-modal.js";
import { AUDIT_ACTIONS } from "../users/audit-logs-panel.js";
import { openRecoveryRequestsModal } from "../users/recovery-requests-modal.js";
import { buildQuestionMixCardHtml, buildTrendChartCardHtml } from "./dashboard-charts.js";
import { formatBytes, formatLiveUptime } from "./system-ops-cards.js";

const toneClass = (pct, invert = false) => {
  const v = Number(pct || 0);
  if (invert) return v >= 80 ? "is-ok" : (v >= 55 ? "is-warn" : "is-bad");
  return v >= 85 ? "is-bad" : (v >= 65 ? "is-warn" : "is-ok");
};

const buildKpiCardsHtml = (d) => {
  const c = d.counts || {};
  const p = d.posture || {};
  const s = d.system || {};
  const snapLabel = s.latestBackupAt ? `最近备份 ${String(s.latestBackupAt).slice(5, 16)}` : "尚未生成备份快照";
  return `
    <div class="dash-kpi-grid">
      <button type="button" class="dash-kpi-card" data-dash-go="manage">
        <div class="dash-kpi-top"><span class="dash-kpi-lbl">题库与试题规模</span><span class="dash-kpi-ico">${iconSvg("book", 15)}</span></div>
        <div class="dash-kpi-val">${c.questions ?? 0}</div>
        <div class="dash-kpi-sub"><span>${c.subjects ?? 0} 门课程</span><span>·</span><span>${c.banks ?? 0} 个题库</span></div>
      </button>
      <button type="button" class="dash-kpi-card" data-dash-go="users">
        <div class="dash-kpi-top"><span class="dash-kpi-lbl">注册账号与在线</span><span class="dash-kpi-ico">${iconSvg("users", 15)}</span></div>
        <div class="dash-kpi-val">${c.users ?? 0}</div>
        <div class="dash-kpi-sub"><span>在线 ${p.onlineUsers ?? 0} 人</span><span>·</span><span>24h 登录 ${p.logins24h ?? 0} 次</span>${c.disabledUsers ? `<span>· 冻结 ${c.disabledUsers}</span>` : ""}</div>
      </button>
      <button type="button" class="dash-kpi-card" data-dash-go="exams:admin">
        <div class="dash-kpi-top"><span class="dash-kpi-lbl">考试与交卷累计</span><span class="dash-kpi-ico">${iconSvg("check", 15)}</span></div>
        <div class="dash-kpi-val">${c.exams ?? 0}</div>
        <div class="dash-kpi-sub"><span>发布中 ${c.activeExams ?? 0} 场</span><span>·</span><span>交卷 ${c.submissions ?? 0} 份</span></div>
      </button>
      <button type="button" class="dash-kpi-card" data-dash-go="system:ops">
        <div class="dash-kpi-top"><span class="dash-kpi-lbl">数据库与灾备</span><span class="dash-kpi-ico">${iconSvg("database", 15)}</span></div>
        <div class="dash-kpi-val">${escapeHtml(formatBytes(s.dbSizeBytes || 0))}</div>
        <div class="dash-kpi-sub"><span class="${s.backupCount ? "" : "dash-warn-txt"}">${escapeHtml(snapLabel)}</span></div>
      </button>
    </div>
  `;
};

const buildAlertsHtml = (d) => {
  const pend = d.pending || {};
  const posture = d.posture || {};
  const sys = d.system || {};
  const baseScore = Number(posture.baselineScore ?? 100);
  const rows = [
    ...(baseScore < 60 ? [{
      level: "bad",
      title: `安全基线偏低（${baseScore} / 100）`,
      desc: "存在未加固的安全项（如 2FA / 防爆破 / 备份策略），建议优先处理",
      btn: "立即加固",
      go: "security:policy"
    }] : []),
    ...(!sys.backupCount ? [{
      level: "bad",
      title: "尚未生成任何灾备快照",
      desc: "当前无可用 .qsbak / .db 备份，建议立即生成首份全量快照",
      btn: "立即备份",
      go: "system:ops"
    }] : []),
    {
      level: pend.recoveryRequests > 0 ? "bad" : "ok",
      title: "账号找回与 2FA 解绑申请",
      desc: pend.recoveryRequests > 0 ? `${pend.recoveryRequests} 条待管理员核验处理` : "当前无积压的账号找回申请",
      btn: pend.recoveryRequests > 0 ? "立即核验" : "查看队列",
      act: "open-recovery"
    },
    {
      level: pend.unreadFeedback > 0 ? "warn" : "ok",
      title: "用户意见与文档反馈",
      desc: pend.unreadFeedback > 0 ? `${pend.unreadFeedback} 条未读反馈待回复处理` : "全部用户与文档反馈均已查阅",
      btn: "前往处理",
      go: "system:feedback"
    },
    {
      level: (pend.securityEvents24h > 0 || pend.riskLogins24h > 0) ? "warn" : "ok",
      title: "24 小时安全风险与拦截",
      desc: `风险登录 ${pend.riskLogins24h || 0} 次 · 防护拦截 ${pend.securityEvents24h || 0} 次`,
      btn: "查看轨迹",
      go: "security:logs"
    },
    {
      level: (pend.serverErrors > 0 || pend.clientErrors24h > 0) ? "warn" : "ok",
      title: "前端与服务端异常监控",
      desc: `服务端异常 ${pend.serverErrors || 0} 条 · 24h 前端异常 ${pend.clientErrors24h || 0} 条`,
      btn: "排查监控",
      go: pend.serverErrors > 0 ? "system:errors" : "system:telemetry"
    },
    ...(pend.updateBehindCount > 0 ? [{
      level: "warn",
      title: "系统版本与补丁更新",
      desc: `检测到远端有 ${pend.updateBehindCount} 个待拉取新提交`,
      btn: "更新中心",
      go: "system:ops"
    }] : [])
  ];
  const rank = { bad: 0, warn: 1, ok: 2 };
  rows.sort((a, b) => (rank[a.level] ?? 9) - (rank[b.level] ?? 9));
  const activeCount = rows.filter((r) => r.level !== "ok").length;
  const visibleRows = activeCount >= 5 ? rows.filter((r) => r.level !== "ok") : rows.slice(0, 5);
  return `
    <div class="dash-card">
      <div class="dash-card-head">
        <h3>待办与风险预警中心</h3>
        <span class="dash-card-sub">${activeCount > 0 ? `${activeCount} 项待处理` : "全站运行正常"}</span>
      </div>
      <div class="dash-alert-list">
        ${visibleRows.map((r) => `
          <div class="dash-alert-row">
            <div class="dash-alert-left">
              <span class="dash-alert-dot is-${r.level}" aria-hidden="true"></span>
              <div class="dash-alert-text">
                <strong>${escapeHtml(r.title)}</strong>
                <span>${escapeHtml(r.desc)}</span>
              </div>
            </div>
            <button type="button" class="qs-btn ${r.level === "ok" ? "qs-btn--ghost" : "qs-btn--secondary"} qs-btn--sm" ${r.act ? `data-dash-act="${r.act}"` : `data-dash-go="${r.go}"`}>${escapeHtml(r.btn)}</button>
          </div>
        `).join("")}
      </div>
    </div>
  `;
};

const buildQuickActionsHtml = () => `
  <div class="dash-card">
    <div class="dash-card-head">
      <h3>高频快捷入口</h3>
      <span class="muted-text" style="font-size:0.74rem;">一键直达常用治理动作</span>
    </div>
    <div class="dash-quick-grid">
      <button type="button" class="dash-quick-btn" data-dash-go="import">
        <span class="dash-quick-ico">${iconSvg("upload", 15)}</span>
        <span class="dash-quick-meta"><strong>批量导题</strong><span>Word / Markdown / JSON</span></span>
      </button>
      <button type="button" class="dash-quick-btn" data-dash-go="exams:admin">
        <span class="dash-quick-ico">${iconSvg("check", 15)}</span>
        <span class="dash-quick-meta"><strong>考试管理</strong><span>组卷发布与监考风控</span></span>
      </button>
      <button type="button" class="dash-quick-btn" data-dash-go="users">
        <span class="dash-quick-ico">${iconSvg("users", 15)}</span>
        <span class="dash-quick-meta"><strong>账号管理</strong><span>批量开号与权限分配</span></span>
      </button>
      <button type="button" class="dash-quick-btn" data-dash-act="run-backup">
        <span class="dash-quick-ico">${iconSvg("database", 15)}</span>
        <span class="dash-quick-meta"><strong>立即生成备份</strong><span>一键创建 .qsbak 快照</span></span>
      </button>
      <button type="button" class="dash-quick-btn" data-dash-act="wm-scan">
        <span class="dash-quick-ico">${iconSvg("eye", 15)}</span>
        <span class="dash-quick-meta"><strong>暗水印扫描</strong><span>考场与后台截图溯源</span></span>
      </button>
      <button type="button" class="dash-quick-btn" data-dash-go="system:site">
        <span class="dash-quick-ico">${iconSvg("settings", 15)}</span>
        <span class="dash-quick-meta"><strong>站点与公告</strong><span>维护模式与功能策略</span></span>
      </button>
    </div>
  </div>
`;

const buildBottomSectionHtml = (d) => {
  const audits = Array.isArray(d.recentAudits) ? d.recentAudits : [];
  const p = d.posture || {};
  const s = d.system || {};
  const basePct = Math.min(100, Math.round(((p.baselineScore || 0) / Math.max(1, p.baselineMax || 100)) * 100));
  const cpuPct = Math.min(100, Math.round(Number(s.cpuPercent || 0)));
  const memPct = Math.min(100, Math.round(Number(s.memUsedPercent || 0)));
  return `
    <div class="dash-two-col">
      <div class="dash-card">
        <div class="dash-card-head">
          <h3>最近管理审计动态</h3>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-dash-go="security:audit">查看全部 →</button>
        </div>
        <div class="dash-audit-list">
          ${audits.length ? audits.map((a) => `
            <div class="dash-audit-row">
              <div class="dash-audit-main">
                <span class="dash-audit-tag">${escapeHtml(AUDIT_ACTIONS[a.action]?.[0] || a.action)}</span>
                ${a.target ? `<strong>${escapeHtml(a.target)}</strong>` : ""}
                <span class="dash-audit-actor">· ${escapeHtml(a.actor)}</span>
              </div>
              <span class="dash-audit-time">${escapeHtml(String(a.createdAt || "").replace("T", " ").slice(5, 16))}</span>
            </div>
          `).join("") : '<p class="muted-text" style="margin:12px 0;text-align:center;font-size:0.82rem;">暂无管理操作审计记录</p>'}
        </div>
      </div>

      <div class="dash-card">
        <div class="dash-card-head">
          <h3>安全基线与运行健康</h3>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-dash-go="system:service">主机监控 →</button>
        </div>
        <div class="dash-meter-list">
          <div class="dash-meter-row">
            <div class="dash-meter-head"><span class="muted-text">安全基线评分</span><strong>${p.baselineScore ?? 0} / ${p.baselineMax ?? 100}${p.baselineGrade ? `（${escapeHtml(p.baselineGrade)}）` : ""}</strong></div>
            <div class="dash-meter-track"><div class="dash-meter-fill ${toneClass(basePct, true)}" style="width:${basePct}%"></div></div>
          </div>
          <div class="dash-meter-row">
            <div class="dash-meter-head"><span class="muted-text">主机 CPU 占用</span><strong>${cpuPct}%</strong></div>
            <div class="dash-meter-track"><div class="dash-meter-fill ${toneClass(cpuPct)}" style="width:${cpuPct}%"></div></div>
          </div>
          <div class="dash-meter-row">
            <div class="dash-meter-head"><span class="muted-text">主机内存占用</span><strong>${memPct}%</strong></div>
            <div class="dash-meter-track"><div class="dash-meter-fill ${toneClass(memPct)}" style="width:${memPct}%"></div></div>
          </div>
          <div class="row-gap" style="justify-content:space-between;font-size:0.76rem;padding-top:4px;border-top:1px solid var(--line);">
            <span class="muted-text">自动灾备：${s.autoBackupEnabled ? `<strong style="color:var(--ok);">已开启</strong>（共 ${s.backupCount || 0} 份快照）` : "未开启"}</span>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-dash-go="security:policy">安全加固 →</button>
          </div>
        </div>
      </div>
    </div>
  `;
};

export const renderDashboardView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("dashboard");
  const { isAdmin, onRequireLogin, onNavigate } = ctx;

  if (!isAdmin) {
    container.innerHTML = renderPaneHtml({
      bodyHtml: renderEmptyStateHtml({
        icon: "lock",
        title: "需要超级管理员权限",
        desc: "全局管理总览看板仅对超级管理员开放。",
        actionHtml: '<button id="dash-go-admin" class="qs-btn qs-btn--primary qs-btn--sm">管理员账号登录</button>'
      })
    });
    container.querySelector("#dash-go-admin")?.addEventListener("click", onRequireLogin, { signal });
    return;
  }

  let data = null;
  let uptimeAnchorMs = Date.now();
  const load = async (fresh = false) => {
    data = await apiRequest("/api/admin/dashboard", { fresh, signal });
    if (signal.aborted) return;
    uptimeAnchorMs = Date.now() - Number(data?.system?.uptimeSeconds || 0) * 1000;
    window.dispatchEvent(new CustomEvent("qs:admin-badges-sync", {
      detail: {
        unreadFeedbackCount: Number(data?.pending?.unreadFeedback || 0),
        pendingRecoveryCount: Number(data?.pending?.recoveryRequests || 0)
      }
    }));
  };

  try { await load(false); } catch (err) {
    if (!signal.aborted) container.innerHTML = renderPaneHtml({ bodyHtml: `<p class="muted-text">${escapeHtml(err.message)}</p>` });
    return;
  }
  if (signal.aborted) return;

  const uptimeTimer = setInterval(() => {
    const el = container.querySelector("#dash-uptime-txt");
    if (el) el.textContent = `运行 ${formatLiveUptime(Math.max(0, Math.floor((Date.now() - uptimeAnchorMs) / 1000)))}`;
  }, 1000);
  onCleanup(() => clearInterval(uptimeTimer));

  let pageAc = null;
  onCleanup(() => { pageAc?.abort(); pageAc = null; });

  const goTarget = (key) => {
    const map = {
      "manage": ["manage", {}],
      "import": ["import", {}],
      "users": ["users", {}],
      "exams:admin": ["exams", { admin: "1" }],
      "system:service": ["system", { tab: "service" }],
      "system:telemetry": ["system", { tab: "service", sub: "telemetry" }],
      "system:errors": ["system", { tab: "service", sub: "errors" }],
      "system:ops": ["system", { tab: "ops" }],
      "system:site": ["system", { tab: "site" }],
      "system:feedback": ["system", { tab: "feedback" }],
      "security:logs": ["security", { tab: "logs" }],
      "security:policy": ["security", { tab: "policy" }],
      "security:audit": ["security", { tab: "audit" }]
    };
    const hit = map[key];
    if (hit) onNavigate?.(hit[0], hit[1]);
  };

  const render = () => {
    if (signal.aborted || !data) return;
    pageAc?.abort();
    pageAc = new AbortController();
    const pSig = pageAc.signal;
    const ver = data.system?.version || "1.0.0-beta.1";
    const headHtml = `
      <div class="users-head-row">
        <div class="admin-pane-head-title">
          <h2>管理总览</h2>
          <span class="qs-tag qs-tag--ok">v${escapeHtml(ver)}</span>
          ${renderVersionStageBadgeHtml(ver)}
          <span class="sys-live-uptime" title="服务端进程实时运行时长">
            <span class="sys-live-dot" aria-hidden="true"></span>
            <span id="dash-uptime-txt">运行 ${escapeHtml(formatLiveUptime(Math.max(0, Math.floor((Date.now() - uptimeAnchorMs) / 1000))))}</span>
          </span>
        </div>
        <button type="button" id="dash-refresh-btn" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("rotate", 14)}<span>刷新总览</span></button>
      </div>
    `;
    const bodyHtml = `
      <div class="dash-scroll">
        ${buildKpiCardsHtml(data)}
        <div class="dash-two-col">${buildAlertsHtml(data)}${buildQuickActionsHtml()}</div>
        <div class="dash-two-col">${buildTrendChartCardHtml(data.trend7d)}${buildQuestionMixCardHtml(data.questionMix, data.counts?.questions || 0)}</div>
        ${buildBottomSectionHtml(data)}
      </div>
    `;
    container.innerHTML = renderPaneHtml({
      className: "users-main-pane",
      headClass: "users-pane-head",
      headHtml,
      bodyClass: "users-pane-body",
      bodyHtml
    });
    container.querySelector("#dash-refresh-btn")?.addEventListener("click", async () => {
      try { await load(true); render(); showToast("总览数据已刷新", "ok"); }
      catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal: pSig });
    container.querySelectorAll("[data-dash-go]").forEach((el) => {
      el.addEventListener("click", () => goTarget(el.dataset.dashGo), { signal: pSig });
    });
    container.querySelectorAll("[data-dash-act]").forEach((el) => {
      el.addEventListener("click", () => {
        const act = el.dataset.dashAct;
        if (act === "wm-scan") openWatermarkRevealDialog();
        else if (act === "run-backup") {
          void (async () => {
            const ok = await openConfirmDialog({ title: "立即生成全量灾备快照", message: "系统将在后台打包当前数据库与全部图片附件生成 .qsbak 备份快照，确定立即执行吗？", confirmText: "立即备份" });
            if (!ok || signal.aborted) return;
            try {
              const res = await apiRequest("/api/admin/backups/run", { method: "POST", signal: pSig });
              if (signal.aborted) return;
              showToast(`已生成全量快照：${res.name || "完成"}`, "ok");
              await load(true);
              render();
            } catch (err) { if (!signal.aborted) showToast(err.message || "备份失败", "bad"); }
          })();
        } else if (act === "open-recovery") {
          openRecoveryRequestsModal(signal, {
            onCountChange: (n) => {
              if (data?.pending) data.pending.recoveryRequests = n;
              window.dispatchEvent(new CustomEvent("qs:admin-badges-sync", { detail: { pendingRecoveryCount: n } }));
            },
            onUserChanged: async () => { await load(true); render(); }
          });
        }
      }, { signal: pSig });
    });
  };

  render();
};
