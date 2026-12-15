/**
 * 前端与性能监控「个人锁定 vs 全局基线自动卡顿诊断」与「活跃用户体感排行」UI 渲染模块。
 */
import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { formatClientNetGrade } from "./device-profile-helpers.js";

const fmtMs = (ms) => {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return "-";
  return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`;
};

export const buildPersonalDiagnosisAiPrompt = (ov) => {
  const d = ov.diagnosis || {};
  const hw = d.hardwareHint || {};
  const lines = [
    `请帮我深入分析 QuizSprint 用户「${d.target || ov.scope?.user || ov.scope?.deviceId || "-"}」为什么感觉卡顿，并给出针对性优化建议：`,
    "",
    `- 自动初判结论：${d.verdict || "-"}`,
    `- 终端与网络：${hw.browser || "-"} · ${hw.os || "-"} ｜ 设备 ${hw.deviceId || "-"} ｜ ${hw.cores ? `${hw.cores}核` : "核数未知"} / ${hw.memory ? `${hw.memory}GB` : "内存未知"} ｜ 网络 ${formatClientNetGrade(hw.net)}${hw.rtt ? ` (RTT ${hw.rtt}ms)` : ""}`,
    "",
    "## 该用户 vs 全站基线（P50 对比）"
  ];
  for (const c of (d.comparisons || [])) {
    lines.push(`- ${c.label}：该用户 ${fmtMs(c.user)} vs 全站 ${fmtMs(c.global)}（${c.ratio ? `${c.ratio}x` : "-"}，差值 ${c.diff >= 0 ? `+${c.diff}` : c.diff}ms）`);
  }
  if ((d.reasons || []).length) {
    lines.push("", "## 自动定位到的主要归因");
    for (const r of d.reasons) lines.push(`- [${r.severity.toUpperCase()}] ${r.title}：${r.detail}`);
  }
  if ((ov.slowApis || []).length) {
    lines.push("", "## 该用户最慢接口 Top 5");
    for (const a of ov.slowApis.slice(0, 5)) lines.push(`- ${a.path}：采样 ${a.count}，错误 ${a.failCount}，P95 ${fmtMs(a.p95Ms)}`);
  }
  if ((ov.errors || []).length) {
    lines.push("", "## 该用户触发的前端报错");
    for (const e of ov.errors.slice(0, 5)) lines.push(`- [${e.kind}] (${e.count}次 @ #${e.route}) ${e.message}`);
  }
  return lines.join("\n");
};

export const renderPersonalDiagnosisCardHtml = (ov) => {
  const d = ov.diagnosis;
  if (!d) return "";
  const hw = d.hardwareHint || {};
  const toneCls = d.tone === "bad" ? "is-bad" : (d.tone === "warn" ? "is-warn" : (d.tone === "ok" ? "is-ok" : ""));
  const hwBits = [
    hw.browser && hw.os ? `${hw.browser} · ${hw.os}` : "",
    hw.deviceId ? `设备 ${hw.deviceId}` : "",
    hw.cores ? `${hw.cores}核` : "",
    hw.memory ? `${hw.memory}GB` : "",
    hw.net ? formatClientNetGrade(hw.net) : "",
    hw.rtt ? `RTT ${hw.rtt}ms` : ""
  ].filter(Boolean);

  const compRows = (d.comparisons || []).map((c) => {
    const tagCls = c.status === "bad" ? "qs-tag--bad" : (c.status === "warn" ? "qs-tag--warn" : (c.status === "ok" ? "qs-tag--ok" : ""));
    const delta = c.user > 0 && c.global > 0
      ? `${c.ratio}x (${c.diff >= 0 ? `+${c.diff}` : c.diff}ms)`
      : (c.user > 0 ? "全站暂无基线" : "暂无采样");
    return `<tr>
      <td>${escapeHtml(c.label)}</td>
      <td class="mono"><strong>${fmtMs(c.user)}</strong></td>
      <td class="mono muted-text">${fmtMs(c.global)}</td>
      <td><span class="qs-tag ${tagCls}">${escapeHtml(delta)}</span></td>
    </tr>`;
  }).join("");

  const reasonItems = (d.reasons || []).length
    ? d.reasons.map((r) => `
        <div class="tm-diag-reason is-${escapeHtml(r.severity)}">
          <div class="tm-diag-reason-title">
            <span class="qs-tag ${r.severity === "bad" ? "qs-tag--bad" : "qs-tag--warn"}">${r.severity === "bad" ? "核心归因" : "偏慢线索"}</span>
            <strong>${escapeHtml(r.title)}</strong>
          </div>
          <div class="muted-text" style="font-size:0.77rem;margin-top:3px;">${escapeHtml(r.detail)}</div>
        </div>`).join("")
    : `<div class="tm-health-ok-bar" style="margin:0;"><span>✓ 该用户各项指标与全站基线持平或更快，未发现独有卡顿因素。</span></div>`;

  return `
    <div class="tm-diag-card ${toneCls}">
      <div class="tm-diag-head">
        <div>
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <span class="qs-tag qs-tag--accent">个人锁定诊断</span>
            <strong>${escapeHtml(d.target || "-")}</strong>
            <span class="qs-tag ${d.tone === "bad" ? "qs-tag--bad" : (d.tone === "warn" ? "qs-tag--warn" : (d.tone === "ok" ? "qs-tag--ok" : ""))}">${escapeHtml(d.verdict)}</span>
          </div>
          ${hwBits.length ? `<div class="muted-text" style="font-size:0.74rem;margin-top:4px;">终端画像：${escapeHtml(hwBits.join(" · "))}</div>` : ""}
        </div>
        <div class="row-gap" style="gap:6px;flex-shrink:0;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-tm-copy-diag">复制对比诊断给 AI</button>
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-tm-clear-scope">返回全局视角</button>
        </div>
      </div>
      <div class="tm-diag-body">
        <div class="table-wrap">
          <table class="qs-table tm-table">
            <thead><tr><th>核心指标 (P50)</th><th style="width:92px;">该用户</th><th style="width:92px;">全站基线</th><th style="width:142px;">相对差异</th></tr></thead>
            <tbody>${compRows}</tbody>
          </table>
        </div>
        <div class="tm-diag-reasons">${reasonItems}</div>
      </div>
    </div>`;
};

export const renderActiveUsersTableHtml = (users = []) => {
  if (!users.length) return "";
  const rows = users.map((u) => `
    <tr class="js-tm-pick-user" data-user="${escapeHtml(u.username)}" style="cursor:pointer;" title="点击锁定「${escapeHtml(u.username)}」，与全站基线对比分析为什么卡">
      <td>
        <strong>${escapeHtml(u.username)}</strong>
        ${u.nickname && u.nickname !== u.username ? `<span class="muted-text"> (${escapeHtml(u.nickname)})</span>` : ""}
        ${u.isSlow ? ' <span class="qs-tag qs-tag--warn">疑似偏慢</span>' : ""}
      </td>
      <td>${escapeHtml(`${u.browser} · ${u.os}`)}${u.net ? ` <span class="qs-tag">${escapeHtml(formatClientNetGrade(u.net))}</span>` : ""}</td>
      <td class="mono">${fmtMs(u.ttfbP50)}</td>
      <td class="mono ${u.lcpP50 >= 2500 ? "tm-warn-text" : ""}"><strong>${fmtMs(u.lcpP50)}</strong></td>
      <td class="mono ${u.apiP50 >= 400 ? "tm-warn-text" : ""}">${fmtMs(u.apiP50)}</td>
      <td class="mono ${u.longTasks ? "tm-warn-text" : ""}">${u.longTasks}</td>
      <td class="mono ${u.errors ? "tm-bad-text" : ""}">${u.errors}</td>
      <td class="mono muted-text">${escapeHtml(formatShanghaiDateTime(u.lastAt))}</td>
      <td><button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-tm-pick-user" data-user="${escapeHtml(u.username)}">锁定诊断</button></td>
    </tr>`).join("");
  return `
    <div class="tm-section">
      <div class="tm-sec-head">
        <strong>活跃用户体感排行（共 ${users.length} 人 · 点行锁定个人与全局对比）</strong>
        <span class="muted-text">优先置顶疑似偏慢或有前端报错的用户，快速排查「为什么只有他卡」</span>
      </div>
      <div class="table-wrap"><table class="qs-table tm-table">
        <thead><tr><th>用户账号</th><th>终端与网络档位</th><th style="width:76px;">TTFB</th><th style="width:82px;">LCP</th><th style="width:82px;">API P50</th><th style="width:66px;">长任务</th><th style="width:60px;">报错</th><th style="width:146px;">最近活跃</th><th style="width:88px;">操作</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </div>`;
};
