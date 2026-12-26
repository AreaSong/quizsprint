import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { renderQrCodeSvg } from "../../ui/qrcode-svg.js";
import { attachSearchSuggest } from "../../ui/search-suggest.js";
import { renderNetPillHtml, quickBanIpDialog } from "./login-logs-panel.js";
import { buildIpRuleSuggestItems, buildSecurityEventSuggestItems } from "./security-search-helpers.js";
import { renderBaselineItemsHtml } from "./security-posture-bar.js";
import { openSecurityRelationModal } from "./security-relation-modal.js";
import { openRecoveryCodesModal } from "../account/account-security.js";
import {
  buildPolicyCardsHtml,
  collectPolicyPayload,
  getSecurityEventLabel,
  renderIpRuleRows,
  renderSecEventRows
} from "./security-policy-form.js";

/** 挂载「安全中心 → IP 与策略」3 段清爽面板（防护策略 / IP 规则 / 拦截事件） */
export const mountSecurityCenterPanel = async (host, { signal, onNavigate, preset = "" } = {}) => {
  if (!host) return;
  host.innerHTML = '<div class="muted-text" style="padding:12px;">正在加载安全中心配置...</div>';

  let data;
  try {
    const [polRes, rulesRes, evRes, totpRes, posRes] = await Promise.all([
      apiRequest("/api/admin/security/policy", { fresh: true, signal }),
      apiRequest("/api/admin/ip-rules", { fresh: true, signal }),
      apiRequest("/api/admin/security/events?limit=120", { fresh: true, signal }),
      apiRequest("/api/admin/2fa", { fresh: true, signal }).catch(() => ({ unsupported: true })),
      apiRequest("/api/admin/security/posture", { signal }).catch(() => null)
    ]);
    if (signal?.aborted) return;
    data = { policy: polRes.policy, selfInfo: polRes.currentClient, rules: rulesRes.rules || [], events: evRes.events || [], totpState: totpRes, baseline: posRes?.posture?.baseline || null };
  } catch (err) {
    if (!signal?.aborted) host.innerHTML = `<div class="panel"><p class="muted-text">${escapeHtml(err.message)}</p></div>`;
    return;
  }

  let subView = preset === "events" ? "events" : (storageGet("qs_sec_policy_sub") || "policy");
  if (!["policy", "rules", "events"].includes(subView)) subView = "policy";
  let ruleFilter = "all";
  let evSeverity = "all"; // all | high | warn | info
  let allRules = data.rules;
  let allEvents = data.events;
  let inAdminWhitelist = Boolean(data.selfInfo?.inAdminWhitelist);
  let savedPolicy = data.policy;
  const selfIp = data.selfInfo?.ip || "";
  const tel = data.selfInfo?.telemetry || {};

  host.innerHTML = `
    <div class="ll-toolbar" style="margin-bottom:10px;">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        <div class="qs-seg" role="tablist" aria-label="IP 与策略子模块">
          <button type="button" class="qs-seg-btn ${subView === "policy" ? "is-active" : ""} js-sp-sub" data-sub="policy">防护策略</button>
          <button type="button" class="qs-seg-btn ${subView === "rules" ? "is-active" : ""} js-sp-sub" data-sub="rules">IP 黑白名单 (<span id="sp-rule-cnt">${allRules.length}</span>)</button>
          <button type="button" class="qs-seg-btn ${subView === "events" ? "is-active" : ""} js-sp-sub" data-sub="events">拦截事件 (<span id="sp-ev-cnt">${allEvents.length}</span>)</button>
        </div>
        <div class="row-gap" style="gap:6px;font-size:0.78rem;flex-wrap:wrap;">
          <span class="muted-text">本机：</span>
          <code>${escapeHtml(selfIp || "-")}</code>
          ${renderNetPillHtml(data.selfInfo?.netType, data.selfInfo?.ipVersion, selfIp)}
          <span class="muted-text">${escapeHtml([tel.deviceModel, tel.osDetail, tel.browserDetail].filter(Boolean).join(" · "))}</span>
        </div>
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <span id="sec-wl-self-wrap"></span>
        <button type="button" id="sp-reset-top" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>撤销改动</button>
        <button type="button" id="sp-save-top" class="qs-btn qs-btn--secondary qs-btn--sm" ${subView === "policy" ? "" : "hidden"}>策略已同步</button>
      </div>
    </div>

    <div id="sp-pane-policy" class="view-scroll" style="flex:1;min-height:0;padding-right:2px;" ${subView === "policy" ? "" : "hidden"}>
      ${data.baseline ? renderBaselineItemsHtml(data.baseline) : ""}
      ${buildPolicyCardsHtml(data.policy, data.totpState)}
    </div>

    <div id="sp-pane-rules" class="users-tab-pane" ${subView === "rules" ? "" : "hidden"}>
      <form id="sec-ipr-form" class="sec-bar-card row-gap" style="flex-wrap:wrap;margin-bottom:10px;gap:6px;">
        <select id="sec-ipr-type" class="manage-select-sm" style="min-width:132px;">
          <option value="blacklist">IP 黑名单</option>
          <option value="whitelist">全局白名单</option>
          <option value="admin_whitelist">后台白名单</option>
        </select>
        <input id="sec-ipr-cidr" required placeholder="单个 IP 或 CIDR 网段，如 117.148.0.0/16" aria-label="IP 或 CIDR 网段" style="flex:1.2;min-width:180px;height:32px;padding:0 10px;">
        <select id="sec-ipr-ttl" class="manage-select-sm" style="min-width:104px;">
          <option value="0">永久生效</option>
          <option value="15">15 分钟</option>
          <option value="60">1 小时</option>
          <option value="1440">24 小时</option>
          <option value="10080">7 天</option>
        </select>
        <input id="sec-ipr-reason" placeholder="备注/原因（可选）" style="flex:1;min-width:140px;height:32px;padding:0 10px;">
        <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">添加规则</button>
      </form>
      <div class="ll-toolbar">
        <div id="sec-ipr-stats" class="row-gap" style="gap:5px;flex-wrap:wrap;"></div>
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
          <span class="muted-text" style="font-size:0.75rem;">支持 IPv4 / IPv6 与 CIDR；全局白名单优先级高于黑名单</span>
          <input id="sec-ipr-kw" type="search" placeholder="筛选 IP / CIDR / 原因…" style="min-width:195px;height:30px;font-size:0.8125rem;">
        </div>
      </div>
      <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
        <table class="data-table mobile-card-table" style="margin-top:0;">
          <thead><tr><th>类型</th><th>IP / CIDR</th><th>原因</th><th>命中</th><th>有效期</th><th>操作</th></tr></thead>
          <tbody id="sec-ipr-tbody"></tbody>
        </table>
      </div>
    </div>

    <div id="sp-pane-events" class="users-tab-pane" ${subView === "events" ? "" : "hidden"}>
      <div class="ll-toolbar">
        <div id="sec-ev-stats" class="row-gap" style="gap:5px;flex-wrap:wrap;"></div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <input id="sec-ev-kw" type="search" placeholder="筛选事件 / IP / 账号 / 详情…" style="min-width:210px;height:32px;font-size:0.8125rem;">
          <button type="button" id="sec-ev-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
          <button type="button" id="sec-ev-clear" class="qs-btn qs-btn--danger-ghost qs-btn--sm">清空</button>
        </div>
      </div>
      <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
        <table class="data-table mobile-card-table" style="margin-top:0;">
          <thead><tr><th>时间</th><th>事件类型</th><th>IP / 网络</th><th>账号</th><th>详情</th><th style="width:86px;">操作</th></tr></thead>
          <tbody id="sec-ev-tbody"></tbody>
        </table>
      </div>
    </div>
  `;

  const saveTopBtn = host.querySelector("#sp-save-top");
  const resetTopBtn = host.querySelector("#sp-reset-top");
  const policyPane = host.querySelector("#sp-pane-policy");
  const wlSelfWrap = host.querySelector("#sec-wl-self-wrap");
  const iprTbody = host.querySelector("#sec-ipr-tbody");
  const iprStats = host.querySelector("#sec-ipr-stats");
  const iprKw = host.querySelector("#sec-ipr-kw");
  const evTbody = host.querySelector("#sec-ev-tbody");
  const evStats = host.querySelector("#sec-ev-stats");
  const evKw = host.querySelector("#sec-ev-kw");
  const ruleCntEl = host.querySelector("#sp-rule-cnt");
  const evCntEl = host.querySelector("#sp-ev-cnt");
  const iprSuggest = attachSearchSuggest(iprKw, {
    getItems: () => buildIpRuleSuggestItems(allRules),
    onSelect: () => renderRules(),
    onClear: () => renderRules(),
    emptyTitle: "已配置的 IP / CIDR 规则",
    defaultHint: "回车筛选",
    signal
  });
  attachSearchSuggest(evKw, {
    getItems: () => buildSecurityEventSuggestItems(allEvents, getSecurityEventLabel),
    onSelect: () => renderEventsLocal(),
    onClear: () => renderEventsLocal(),
    emptyTitle: "近期安全拦截与预警事件",
    defaultHint: "回车筛选",
    signal
  });

  let savedSnapshot = JSON.stringify(collectPolicyPayload(host));

  const syncDirtyUi = () => {
    const dirty = JSON.stringify(collectPolicyPayload(host)) !== savedSnapshot;
    saveTopBtn.className = `qs-btn ${dirty ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm`;
    saveTopBtn.textContent = dirty ? "保存安全策略 *" : "策略已同步";
    if (resetTopBtn) resetTopBtn.hidden = !(dirty && subView === "policy");
  };

  const syncSelfWlBtn = () => {
    wlSelfWrap.innerHTML = inAdminWhitelist
      ? '<span class="qs-tag qs-tag--ok">本机已在白名单 ✓</span>'
      : '<button type="button" id="sec-whitelist-self" class="qs-btn qs-btn--ghost qs-btn--sm">+ 本机加后台白名单</button>';
  };

  const renderRules = () => {
    const blCnt = allRules.filter((r) => r.ruleType === "blacklist").length;
    const wlCnt = allRules.filter((r) => r.ruleType === "whitelist").length;
    const awCnt = allRules.filter((r) => r.ruleType === "admin_whitelist").length;
    if (ruleCntEl) ruleCntEl.textContent = String(allRules.length);
    iprStats.innerHTML = `
      <button type="button" class="ll-stat-btn ${ruleFilter === "all" ? "is-active" : ""}" data-rf="all">全部 ${allRules.length}</button>
      <button type="button" class="ll-stat-btn ${blCnt ? "is-bad" : ""} ${ruleFilter === "blacklist" ? "is-active" : ""}" data-rf="blacklist">黑名单 ${blCnt}</button>
      <button type="button" class="ll-stat-btn ${wlCnt ? "is-ok" : ""} ${ruleFilter === "whitelist" ? "is-active" : ""}" data-rf="whitelist">全局白名单 ${wlCnt}</button>
      <button type="button" class="ll-stat-btn ${awCnt ? "is-warn" : ""} ${ruleFilter === "admin_whitelist" ? "is-active" : ""}" data-rf="admin_whitelist">后台白名单 ${awCnt}</button>
    `;
    const kw = (iprKw?.value || "").trim().toLowerCase();
    const list = allRules.filter((r) => {
      if (ruleFilter !== "all" && r.ruleType !== ruleFilter) return false;
      if (!kw) return true;
      return `${r.cidr || ""} ${r.reason || ""} ${r.ruleType || ""}`.toLowerCase().includes(kw);
    });
    iprTbody.innerHTML = renderIpRuleRows(list, allRules.length);
    syncSelfWlBtn();
  };

  const reloadRules = async () => {
    const res = await apiRequest("/api/admin/ip-rules", { fresh: true, signal });
    if (signal?.aborted) return;
    allRules = res.rules || [];
    if (typeof res.inAdminWhitelist === "boolean") inAdminWhitelist = res.inAdminWhitelist;
    renderRules();
  };

  const renderEventsLocal = () => {
    const q = (evKw?.value || "").trim().toLowerCase();
    const highCnt = allEvents.filter((e) => e.severity === "high").length;
    const warnCnt = allEvents.filter((e) => e.severity === "warn").length;
    const infoCnt = allEvents.length - highCnt - warnCnt;
    if (evCntEl) evCntEl.textContent = String(allEvents.length);
    evStats.innerHTML = `
      <button type="button" class="ll-stat-btn ${evSeverity === "all" ? "is-active" : ""}" data-ef="all">全部 ${allEvents.length}</button>
      <button type="button" class="ll-stat-btn ${highCnt ? "is-bad" : ""} ${evSeverity === "high" ? "is-active" : ""}" data-ef="high">高危 ${highCnt}</button>
      <button type="button" class="ll-stat-btn ${warnCnt ? "is-warn" : ""} ${evSeverity === "warn" ? "is-active" : ""}" data-ef="warn">警告 ${warnCnt}</button>
      <button type="button" class="ll-stat-btn ${evSeverity === "info" ? "is-active" : ""}" data-ef="info">普通 ${infoCnt}</button>
    `;
    const list = allEvents.filter((ev) => {
      if (evSeverity === "high" && ev.severity !== "high") return false;
      if (evSeverity === "warn" && ev.severity !== "warn") return false;
      if (evSeverity === "info" && (ev.severity === "high" || ev.severity === "warn")) return false;
      if (!q) return true;
      return `${ev.eventType || ""} ${getSecurityEventLabel(ev.eventType)} ${ev.ip || ""} ${ev.username || ""} ${ev.detail || ""} ${ev.path || ""}`.toLowerCase().includes(q);
    });
    evTbody.innerHTML = renderSecEventRows(list, { totalAll: allEvents.length, selfIp });
  };

  const reloadEvents = async () => {
    const res = await apiRequest("/api/admin/security/events?limit=200", { fresh: true, signal });
    if (signal?.aborted) return;
    allEvents = res.events || [];
    renderEventsLocal();
  };

  const savePolicy = async () => {
    const payload = collectPolicyPayload(host);
    if (payload.access.adminIpWhitelistOnly && !inAdminWhitelist) {
      const ok = await openConfirmDialog({
        title: "确认开启后台 IP 白名单",
        message: `开启后仅允许白名单内的 IP 访问管理后台（你当前 IP 为 ${selfIp || "-"}）。请先将本机加入白名单再开启，避免自锁。`,
        confirmText: "继续保存"
      });
      if (!ok || signal?.aborted) return;
    }
    try {
      const res = await apiRequest("/api/admin/security/policy", { method: "PUT", body: JSON.stringify(payload), signal });
      if (signal?.aborted) return;
      savedPolicy = res.policy || payload;
      savedSnapshot = JSON.stringify(collectPolicyPayload(host));
      syncDirtyUi();
      window.dispatchEvent(new CustomEvent("qs-site-info-refresh"));
      showToast("全部安全与风控策略已保存生效", "ok");
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  };

  host.querySelectorAll(".js-sp-sub").forEach((btn) => btn.addEventListener("click", () => {
    subView = btn.dataset.sub;
    storageSet("qs_sec_policy_sub", subView);
    host.querySelectorAll(".js-sp-sub").forEach((b) => b.classList.toggle("is-active", b.dataset.sub === subView));
    ["policy", "rules", "events"].forEach((k) => { const el = host.querySelector(`#sp-pane-${k}`); if (el) el.hidden = k !== subView; });
    saveTopBtn.hidden = subView !== "policy";
    syncDirtyUi();
  }, { signal }));

  policyPane.addEventListener("input", (e) => { if (e.target.closest("#sec-policy-form")) syncDirtyUi(); }, { signal });
  policyPane.addEventListener("change", (e) => { if (e.target.closest("#sec-policy-form")) syncDirtyUi(); }, { signal });
  policyPane.addEventListener("submit", (e) => { if (e.target.id === "sec-policy-form") { e.preventDefault(); savePolicy(); } }, { signal });
  saveTopBtn.addEventListener("click", savePolicy, { signal });
  resetTopBtn?.addEventListener("click", () => {
    policyPane.innerHTML = `${data.baseline ? renderBaselineItemsHtml(data.baseline) : ""}${buildPolicyCardsHtml(savedPolicy, data.totpState)}`;
    savedSnapshot = JSON.stringify(collectPolicyPayload(host));
    syncDirtyUi();
    showToast("已撤销未保存的安全策略改动", "");
  }, { signal });

  wlSelfWrap.addEventListener("click", async (e) => {
    if (!e.target.closest("#sec-whitelist-self")) return;
    if (!selfIp || selfIp === "unknown") return showToast("无法识别本机 IP", "bad");
    try {
      await apiRequest("/api/admin/ip-rules", {
        method: "POST", body: JSON.stringify({ ruleType: "admin_whitelist", cidr: selfIp, reason: "管理员本机一键加白" }), signal
      });
      if (!signal?.aborted) { showToast(`已将 ${selfIp} 加入管理后台白名单`, "ok"); await reloadRules(); }
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  iprStats.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-rf]");
    if (!btn) return;
    ruleFilter = btn.dataset.rf;
    renderRules();
  }, { signal });
  let iprKwTimer = null;
  let evKwTimer = null;
  if (signal) signal.addEventListener("abort", () => { clearTimeout(iprKwTimer); clearTimeout(evKwTimer); }, { once: true });
  iprKw?.addEventListener("input", () => { clearTimeout(iprKwTimer); iprKwTimer = setTimeout(renderRules, 140); }, { signal });
  iprKw?.addEventListener("keydown", (e) => { if (e.key === "Escape" && iprKw.value) { e.preventDefault(); clearTimeout(iprKwTimer); iprKw.value = ""; iprSuggest?.syncClear(); renderRules(); } }, { signal });

  host.querySelector("#sec-ipr-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/admin/ip-rules", {
        method: "POST",
        body: JSON.stringify({
          ruleType: host.querySelector("#sec-ipr-type").value,
          cidr: host.querySelector("#sec-ipr-cidr").value.trim(),
          durationMinutes: Number(host.querySelector("#sec-ipr-ttl").value || 0),
          reason: host.querySelector("#sec-ipr-reason").value.trim()
        }),
        signal
      });
      if (signal?.aborted) return;
      host.querySelector("#sec-ipr-cidr").value = "";
      host.querySelector("#sec-ipr-reason").value = "";
      showToast("IP 规则已添加并生效", "ok");
      await reloadRules();
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  iprTbody.addEventListener("click", async (e) => {
    const btn = e.target.closest(".js-ipr-del");
    if (!btn) return;
    try {
      await apiRequest(`/api/admin/ip-rules/${encodeURIComponent(btn.dataset.id)}`, { method: "DELETE", signal });
      if (!signal?.aborted) { showToast("已移除 IP 规则", "ok"); await reloadRules(); }
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  policyPane.addEventListener("click", async (e) => {
    if (e.target.closest("#sp-wh-test")) {
      const url = host.querySelector("#sp-wh-url").value.trim();
      try {
        const res = await apiRequest("/api/admin/security/webhook-test", { method: "POST", body: JSON.stringify({ url }), signal });
        if (!signal?.aborted) showToast(res.msg || "推送成功", "ok");
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest("#sec-2fa-start")) {
      try {
        const res = await apiRequest("/api/admin/2fa/setup", { method: "POST", signal });
        if (signal?.aborted) return;
        const box = host.querySelector("#sec-2fa-body");
        const qrSvg = renderQrCodeSvg(res.otpauthUri, { size: 148 });
        box.innerHTML = `
          <div class="totp-secret-box" style="width:100%;display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap;margin-top:6px;">
            <div style="padding:8px;background:#fff;border-radius:10px;line-height:0;flex:none;">${qrSvg}</div>
            <div style="flex:1;min-width:220px;display:flex;flex-direction:column;gap:8px;">
              <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                <strong>1. 使用验证器 App 扫描左侧二维码</strong>
                <span class="muted-text">或手动输入密钥：</span><code>${escapeHtml(res.secret)}</code>
                <button type="button" id="sec-2fa-copy" class="qs-btn qs-btn--ghost qs-btn--sm" data-sec="${escapeHtml(res.secret)}">复制密钥</button>
              </div>
              <div class="row-gap">
                <input id="sec-2fa-code" placeholder="2. 输入 6 位动态验证码" maxlength="6" style="width:180px;">
                <button type="button" id="sec-2fa-confirm" class="qs-btn qs-btn--primary qs-btn--sm">验证并启用 2FA</button>
              </div>
            </div>
          </div>
        `;
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
      return;
    }
    const copyBtn = e.target.closest("#sec-2fa-copy");
    if (copyBtn) {
      navigator.clipboard?.writeText(copyBtn.dataset.sec || "").then(() => showToast("已复制 2FA 密钥", "ok")).catch(() => {});
      return;
    }
    if (e.target.closest("#sec-2fa-confirm")) {
      try {
        const code = host.querySelector("#sec-2fa-code")?.value.trim() || "";
        const out = await apiRequest("/api/admin/2fa/confirm", { method: "POST", body: JSON.stringify({ code }), signal });
        if (!signal?.aborted) {
          showToast("2FA 双因素认证已启用", "ok");
          mountSecurityCenterPanel(host, { signal });
          if (Array.isArray(out?.recoveryCodes) && out.recoveryCodes.length) {
            openRecoveryCodesModal(out.recoveryCodes, signal, data?.totpRes?.username || "admin");
          }
        }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
      return;
    }
    if (e.target.closest("#sec-2fa-disable")) {
      const form = await openFormDialog({
        title: "关闭 2FA 双因素认证",
        description: "关闭后登录该管理员账号将不再校验动态验证码，请输入当前 6 位动态验证码（或 8 位备用恢复码）以确认关闭：",
        fields: [{ name: "code", label: "6 位动态验证码或备用恢复码", placeholder: "输入 6 位数字或 XXXX-XXXX", required: true }],
        submitText: "验证并关闭"
      });
      const code = String(form?.code || "").trim();
      if (!code || signal?.aborted) return;
      try {
        await apiRequest("/api/admin/2fa", { method: "DELETE", body: JSON.stringify({ code }), signal });
        if (!signal?.aborted) { showToast("已关闭 2FA 双因素认证", "ok"); mountSecurityCenterPanel(host, { signal }); }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
    }
  }, { signal });

  evStats.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ef]");
    if (!btn) return;
    evSeverity = btn.dataset.ef;
    renderEventsLocal();
  }, { signal });
  evKw?.addEventListener("input", () => { clearTimeout(evKwTimer); evKwTimer = setTimeout(renderEventsLocal, 140); }, { signal });
  evKw?.addEventListener("keydown", (e) => { if (e.key === "Escape" && evKw.value) { e.preventDefault(); clearTimeout(evKwTimer); evKw.value = ""; renderEventsLocal(); } }, { signal });
  host.querySelector("#sp-pane-policy")?.addEventListener("click", (e) => {
    const goBtn = e.target.closest(".js-sec-base-go");
    if (goBtn?.dataset.navRoute) onNavigate?.(goBtn.dataset.navRoute);
  }, { signal });

  evTbody.addEventListener("click", (e) => {
    const pick = e.target.closest(".js-ev-pick");
    if (pick) { evKw.value = pick.dataset.q || ""; renderEventsLocal(); return; }
    const goExam = e.target.closest(".js-ev-exam");
    if (goExam) { onNavigate?.("exams"); return; }
    const relBtn = e.target.closest(".js-ev-rel");
    if (relBtn) { openSecurityRelationModal({ type: relBtn.dataset.type || "ip", value: relBtn.dataset.val || "" }); return; }
    const ban = e.target.closest(".js-ev-ban");
    if (ban) quickBanIpDialog(ban.dataset.ip, reloadRules);
  }, { signal });
  host.querySelector("#sec-ev-refresh")?.addEventListener("click", reloadEvents, { signal });
  host.querySelector("#sec-ev-clear")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "清空安全事件日志", message: "确定清空全部安全拦截与告警日志吗？", confirmText: "清空", danger: true });
    if (!ok || signal?.aborted) return;
    try {
      await apiRequest("/api/admin/security/events", { method: "DELETE", signal });
      if (!signal?.aborted) { showToast("已清空安全事件日志", "ok"); await reloadEvents(); }
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  renderRules();
  renderEventsLocal();
};
