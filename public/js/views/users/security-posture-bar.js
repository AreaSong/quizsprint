/**
 * 安全中心顶部极简「24h 安全态势摘要条」与「6 项站点安全基线体检」组件。
 */
import { apiRequest, escapeHtml } from "../../api.js";
import { openSecurityRelationModal } from "./security-relation-modal.js";

export const renderBaselineItemsHtml = (baseline = { score: 0, items: [] }) => {
  const score = Number(baseline?.score || 0);
  const tone = score >= 80 ? "qs-tag--ok" : (score >= 50 ? "qs-tag--warn" : "qs-tag--bad");
  const rows = (baseline?.items || []).map((item) => {
    const cls = item.ok ? "is-ok" : (item.severity === "bad" ? "is-bad" : "is-warn");
    const badge = item.ok ? '<span class="qs-tag qs-tag--ok">达标</span>' : `<span class="qs-tag ${item.severity === "bad" ? "qs-tag--bad" : "qs-tag--warn"}">建议加固</span>`;
    const jumpAttr = item.targetRoute
      ? `data-nav-route="${escapeHtml(item.targetRoute)}"`
      : (item.targetTab ? `data-sec-tab="${escapeHtml(item.targetTab)}"` : "");
    return `
      <div class="sec-base-item ${cls}">
        <div style="min-width:0;">
          <div style="font-weight:600;">${escapeHtml(item.title)}</div>
          <div class="muted-text" style="font-size:0.72rem;margin-top:2px;">${escapeHtml(item.detail)}</div>
        </div>
        <div class="row-gap" style="gap:4px;flex-shrink:0;">
          ${badge}
          ${!item.ok && jumpAttr ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-sec-base-go" ${jumpAttr}>去处理</button>` : ""}
        </div>
      </div>`;
  }).join("");
  return `
    <div class="sec-base-card">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <div class="row-gap" style="gap:6px;">
          <strong style="font-size:0.84rem;">站点安全基线自检</strong>
          <span class="qs-tag ${tone}">健康度 ${score} 分</span>
        </div>
        <span class="muted-text" style="font-size:0.74rem;">自动巡检口令、2FA、防爆破、防截屏水印、定时灾备与待改密账号</span>
      </div>
      <div class="sec-base-grid">${rows}</div>
    </div>`;
};

const openBaselineAuditModal = (baseline, { onSwitchTab, onNavigate } = {}) => {
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  const close = () => modal.remove();
  modal._closeModal = close;
  modal.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:740px;">
      <div class="modal-head">
        <h3>站点安全基线体检报告</h3>
        <button type="button" class="btn ghost tiny" data-modal-close>关闭</button>
      </div>
      <div class="modal-body">${renderBaselineItemsHtml(baseline)}</div>
    </div>`;
  modal.addEventListener("click", (e) => {
    const goBtn = e.target.closest(".js-sec-base-go");
    if (goBtn) {
      close();
      if (goBtn.dataset.navRoute) onNavigate?.(goBtn.dataset.navRoute);
      else if (goBtn.dataset.secTab) onSwitchTab?.(goBtn.dataset.secTab);
      return;
    }
    if (e.target === modal || e.target.closest("[data-modal-close]")) close();
  });
  document.body.appendChild(modal);
};

export const mountSecurityPostureBar = (host, { signal, onSwitchTab, onNavigate, onRefreshCurrent } = {}) => {
  if (!host) return { refresh: () => {} };
  let lastPosture = null;

  const render = (p) => {
    lastPosture = p;
    const s = p?.summary || {};
    const b = p?.baseline || { score: 0, items: [] };
    const scoreCls = b.score >= 80 ? "is-ok" : (b.score >= 50 ? "is-warn" : "is-bad");
    host.innerHTML = `
      <div class="sec-posture-bar">
        <div class="sec-posture-pills">
          <button type="button" class="sec-posture-pill js-spb-tab" data-tab="sessions" title="查看在线会话">在线 <strong>${s.onlineUsers || 0}</strong> 人 / ${s.onlineSessions || 0} 端</button>
          <button type="button" class="sec-posture-pill ${s.riskLogins24h ? "is-warn" : ""} js-spb-tab" data-tab="logs" data-preset="risk24" title="直达登录轨迹并自动勾选「风险 + 近24小时」">24h 风险 <strong>${s.riskLogins24h || 0}</strong></button>
          <button type="button" class="sec-posture-pill ${s.unprofiledDevices24h ? "is-warn" : ""} js-spb-tab" data-tab="logs" data-preset="unprof24" title="直达登录轨迹并自动勾选「未建档 + 近24小时」">未建档 <strong>${s.unprofiledDevices24h || 0}</strong></button>
          <button type="button" class="sec-posture-pill ${s.highEvents24h || s.examRiskEvents24h ? "is-bad" : ""} js-spb-tab" data-tab="policy" data-preset="events" title="直达「IP 与策略 → 拦截事件」查看近24h拦截与考场预警">拦截/考场 <strong>${s.securityEvents24h || 0}</strong>${s.examRiskEvents24h ? `(${s.examRiskEvents24h})` : ""}</button>
          <button type="button" class="sec-posture-pill ${s.frontendErrors ? "is-warn" : ""} js-spb-tab" data-tab="telemetry" title="查看前端静默异常与性能监控">前端异常 <strong>${s.frontendErrors || 0}</strong></button>
          ${s.highRiskDevices ? `<button type="button" class="sec-posture-pill is-bad js-spb-tab" data-tab="logs" data-preset="high_risk_dev" title="直达「按设备聚合」置顶查看高危关注设备">高危设备 <strong>${s.highRiskDevices}</strong></button>` : ""}
          <span class="sec-posture-sep" aria-hidden="true"></span>
          <button type="button" id="spb-relation-btn" class="sec-posture-pill" title="输入任意账号 / 设备 ID / IP 执行 2 跳关系反查与一键处置">关联反查</button>
          <button type="button" id="spb-baseline-btn" class="sec-posture-pill ${scoreCls}" title="点击查看 6 项站点安全基线自检报告">安全基线 <strong>${b.score}分</strong></button>
        </div>
      </div>`;
  };

  const refresh = async (fresh = false) => {
    try {
      const res = await apiRequest("/api/admin/security/posture", { fresh, signal });
      if (signal?.aborted) return;
      render(res.posture);
    } catch { /* silent */ }
  };

  host.addEventListener("click", (e) => {
    const tabBtn = e.target.closest(".js-spb-tab");
    if (tabBtn) { onSwitchTab?.(tabBtn.dataset.tab, tabBtn.dataset.preset || ""); return; }
    if (e.target.closest("#spb-baseline-btn") && lastPosture) {
      openBaselineAuditModal(lastPosture.baseline, { onSwitchTab, onNavigate });
      return;
    }
    if (e.target.closest("#spb-relation-btn")) {
      openSecurityRelationModal({ type: "device", value: "", onChanged: () => { refresh(true); onRefreshCurrent?.(); } });
    }
  }, { signal });

  refresh();
  return { refresh };
};
