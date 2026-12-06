import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderQrCodeSvg } from "../../ui/qrcode-svg.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openWatermarkRevealDialog } from "../exams/watermark-scanner-modal.js";
import { renderNetPillHtml } from "./login-logs-panel.js";

const RULE_LABELS = { blacklist: "IP 黑名单", whitelist: "全局白名单", admin_whitelist: "后台白名单" };
const RULE_BADGE = { blacklist: "qs-tag--bad", whitelist: "qs-tag--ok", admin_whitelist: "qs-tag--warn" };

const renderIpRuleRows = (rules) => {
  if (!rules.length) return '<tr><td colspan="6" class="muted-text">暂无 IP 规则</td></tr>';
  return rules.map((r) => `
    <tr>
      <td><span class="qs-tag ${RULE_BADGE[r.ruleType] || ""}">${RULE_LABELS[r.ruleType] || r.ruleType}</span></td>
      <td><code>${escapeHtml(r.cidr)}</code> ${r.source === "auto" ? '<span class="qs-tag qs-tag--warn">自动</span>' : ""}</td>
      <td class="muted-text">${escapeHtml(r.reason || "-")}</td>
      <td>${r.hitCount} 次</td>
      <td class="muted-text" style="white-space:nowrap;">${r.expiresAt ? escapeHtml(formatShanghaiDateTime(r.expiresAt)) : "永久"}</td>
      <td><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ipr-del" data-id="${escapeHtml(r.id)}">移除</button></td>
    </tr>
  `).join("");
};

const renderSecEventRows = (events) => {
  if (!events.length) return '<tr><td colspan="5" class="muted-text">暂无安全拦截或风控告警事件</td></tr>';
  return events.map((ev) => `
    <tr>
      <td class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(ev.createdAt) || "-")}</td>
      <td><span class="qs-tag ${ev.severity === "high" ? "qs-tag--bad" : (ev.severity === "warn" ? "qs-tag--warn" : "")}">${escapeHtml(ev.eventType)}</span></td>
      <td><code>${escapeHtml(ev.ip || "-")}</code> ${ev.netType ? renderNetPillHtml(ev.netType) : ""}</td>
      <td><code>${escapeHtml(ev.username || "-")}</code></td>
      <td class="muted-text">${escapeHtml(ev.detail || ev.path || "-")}</td>
    </tr>
  `).join("");
};

const buildPolicyFormHtml = (p, selfInfo, totpState) => {
  const checked = (b) => (b ? "checked" : "");
  const hasDev = (k) => (p.access.allowedDeviceTypes || []).includes(k);
  const hasScene = (k) => (p.watermark.scenes || []).includes(k);
  const hasEv = (k) => (p.webhook.events || []).includes(k);
  const tel = selfInfo?.telemetry || {};
  return `
    <div class="sec-self-banner">
      <div>
        <strong>当前本机终端自检：</strong>
        <code>${escapeHtml(selfInfo?.ip || "-")}</code>
        ${renderNetPillHtml(selfInfo?.netType, selfInfo?.ipVersion)}
        <span style="margin-left:6px;">${escapeHtml([tel.deviceModel, tel.osDetail, tel.browserDetail, tel.deviceId].filter(Boolean).join(" · "))}</span>
      </div>
      <div class="row-gap" style="gap:6px;flex:none;">
        <button type="button" id="sec-open-wm-scan" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("eye", 14)}<span>暗水印扫描</span></button>
        <button type="button" id="sec-whitelist-self" class="qs-btn qs-btn--ghost qs-btn--sm">+ 本机 IP 加后台白名单</button>
      </div>
    </div>

    <section class="sec-card full-span">
      <div class="sec-card-head">
        <h3>IP 黑白名单与 CIDR 网段规则</h3>
        <span class="muted-text" style="font-size:0.75rem;">支持单个 IPv4/IPv6 或 CIDR 网段（如 192.168.1.0/24）；全局白名单优先级高于黑名单</span>
      </div>
      <form id="sec-ipr-form" class="row-gap" style="flex-wrap:wrap;">
        <select id="sec-ipr-type">
          <option value="blacklist">IP 黑名单（拦截访问）</option>
          <option value="whitelist">全局白名单（永久放行）</option>
          <option value="admin_whitelist">管理后台白名单</option>
        </select>
        <input id="sec-ipr-cidr" required placeholder="IP 或 CIDR，如 117.148.0.0/16" style="flex:1;min-width:170px;">
        <select id="sec-ipr-ttl">
          <option value="0">永久生效</option>
          <option value="15">15 分钟</option>
          <option value="60">1 小时</option>
          <option value="1440">24 小时</option>
          <option value="10080">7 天</option>
        </select>
        <input id="sec-ipr-reason" placeholder="备注/原因（可选）" style="flex:1;min-width:140px;">
        <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">添加规则</button>
      </form>
      <div class="table-wrap" style="max-height:220px;overflow-y:auto;">
        <table class="data-table" style="margin-top:0;">
          <thead><tr><th>类型</th><th>IP / CIDR</th><th>原因</th><th>命中</th><th>有效期</th><th>操作</th></tr></thead>
          <tbody id="sec-ipr-tbody"></tbody>
        </table>
      </div>
    </section>

    <form id="sec-policy-form" class="sec-grid">
      <section class="sec-card">
        <div class="sec-card-head"><h3>自动防爆破与账号锁定</h3><label class="sec-check-chip"><input id="sp-bf-en" type="checkbox" ${checked(p.bruteForce.enabled)}><span>开启自动防护</span></label></div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1;"><span>时间窗(分)</span><input id="sp-bf-win" type="number" min="1" max="120" value="${p.bruteForce.windowMinutes}"></label>
          <label style="flex:1;"><span>IP失败阈值</span><input id="sp-bf-ipmax" type="number" min="3" max="200" value="${p.bruteForce.maxIpFails}"></label>
          <label style="flex:1;"><span>封IP时长(分)</span><input id="sp-bf-ipban" type="number" min="1" max="10080" value="${p.bruteForce.ipBanMinutes}"></label>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1;"><span>账号连续输错阈值</span><input id="sp-bf-umax" type="number" min="3" max="50" value="${p.bruteForce.maxUserFails}"></label>
          <label style="flex:1;"><span>锁定账号时长(分)</span><input id="sp-bf-ulock" type="number" min="1" max="1440" value="${p.bruteForce.userLockMinutes}"></label>
        </div>
      </section>

      <section class="sec-card">
        <div class="sec-card-head"><h3>网络、代理与设备形态准入限定</h3></div>
        <div class="sec-check-row">
          <label class="sec-check-chip"><input id="sp-acc-adminwl" type="checkbox" ${checked(p.access.adminIpWhitelistOnly)}><span>管理后台仅限白名单 IP</span></label>
          <label class="sec-check-chip"><input id="sp-acc-priv" type="checkbox" ${checked(p.access.privateNetOnly)}><span>站点仅限内网/私网</span></label>
          <label class="sec-check-chip"><input id="sp-acc-proxy" type="checkbox" ${checked(p.access.blockProxyIp)}><span>拦截机房/代理 IP</span></label>
          <label class="sec-check-chip"><input id="sp-acc-bot" type="checkbox" ${checked(p.access.blockBots)}><span>拦截脚本/无头客户端登录</span></label>
        </div>
        <div>
          <div class="muted-text" style="font-size:0.75rem;margin-bottom:5px;">学员允许登录的设备形态（全不选表示不限）：</div>
          <div class="sec-check-row">
            <label class="sec-check-chip"><input class="js-sp-dev" type="checkbox" value="pc" ${checked(hasDev("pc"))}><span>PC 桌面端</span></label>
            <label class="sec-check-chip"><input class="js-sp-dev" type="checkbox" value="mobile" ${checked(hasDev("mobile"))}><span>手机端</span></label>
            <label class="sec-check-chip"><input class="js-sp-dev" type="checkbox" value="tablet" ${checked(hasDev("tablet"))}><span>平板端</span></label>
          </div>
        </div>
      </section>

      <section class="sec-card">
        <div class="sec-card-head"><h3>会话时长、多端并发与设备锁</h3><label class="sec-check-chip"><input id="sp-ses-lock" type="checkbox" ${checked(p.sessions.deviceLockEnabled)}><span>开启账号设备锁</span></label></div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1;"><span>同号最大并发(0不限)</span><input id="sp-ses-conc" type="number" min="0" max="20" value="${p.sessions.maxConcurrentPerUser}"></label>
          <label style="flex:1;"><span>设备锁上限(台)</span><input id="sp-ses-maxdev" type="number" min="1" max="10" value="${p.sessions.maxTrustedDevices}"></label>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1;"><span>学员会话时长(小时)</span><input id="sp-ses-sttl" type="number" min="1" max="720" value="${p.sessions.studentSessionHours}"></label>
          <label style="flex:1;"><span>管理会话时长(小时)</span><input id="sp-ses-attl" type="number" min="1" max="168" value="${p.sessions.adminSessionHours}"></label>
        </div>
      </section>

      <section class="sec-card">
        <div class="sec-card-head"><h3>密码强度与接口限流阈值</h3></div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:0.7;"><span>最短密码</span><input id="sp-pwd-min" type="number" min="4" max="32" value="${p.password.minLength}"></label>
          <label class="sec-check-chip"><input id="sp-pwd-mix" type="checkbox" ${checked(p.password.requireLetterAndNumber)}><span>必须字母+数字</span></label>
          <label class="sec-check-chip"><input id="sp-pwd-same" type="checkbox" ${checked(p.password.forbidSameAsUsername)}><span>禁与用户名相同</span></label>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1;"><span>限流窗(分)</span><input id="sp-rl-win" type="number" min="1" max="60" value="${p.rateLimit.windowMinutes}"></label>
          <label style="flex:1;"><span>登录限次</span><input id="sp-rl-auth" type="number" min="5" max="500" value="${p.rateLimit.authMax}"></label>
          <label style="flex:1;"><span>搜题/AI</span><input id="sp-rl-heavy" type="number" min="10" max="1000" value="${p.rateLimit.heavyMax}"></label>
          <label style="flex:1;"><span>学时上报</span><input id="sp-rl-study" type="number" min="20" max="2000" value="${p.rateLimit.studyMax}"></label>
        </div>
      </section>

      <section class="sec-card">
        <div class="sec-card-head"><h3>防截屏动态水印与维护模式</h3></div>
        <div class="sec-check-row">
          <label class="sec-check-chip"><input id="sp-wm-en" type="checkbox" ${checked(p.watermark.enabled)}><span>开启防外泄水印</span></label>
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="practice" ${checked(hasScene("practice"))}><span>刷题</span></label>
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="exam" ${checked(hasScene("exam"))}><span>考试</span></label>
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="search" ${checked(hasScene("search"))}><span>搜题</span></label>
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="banks" ${checked(hasScene("banks"))}><span>题库</span></label>
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="admin" ${checked(hasScene("admin"))}><span>管理后台（明水印）</span></label>
        </div>
        <input id="sp-wm-txt" value="${escapeHtml(p.watermark.customText || "")}" placeholder="水印附加文案（可选，默认已含姓名+账号+IP+设备ID）" maxlength="60">
        <div class="sec-check-row">
          <label class="sec-check-chip"><input id="sp-mt-en" type="checkbox" ${checked(p.maintenance.enabled)}><span>紧急维护模式（仅管理员可访）</span></label>
          <label class="sec-check-chip"><input id="sp-mt-ro" type="checkbox" ${checked(p.maintenance.readonly)}><span>只读保护模式</span></label>
        </div>
        <input id="sp-mt-msg" value="${escapeHtml(p.maintenance.message || "")}" placeholder="维护模式提示文案" maxlength="160">
      </section>

      <section class="sec-card">
        <div class="sec-card-head"><h3>安全告警推送（Webhook）</h3><label class="sec-check-chip"><input id="sp-wh-en" type="checkbox" ${checked(p.webhook.enabled)}><span>启用推送</span></label></div>
        <div class="row-gap">
          <input id="sp-wh-url" value="${escapeHtml(p.webhook.url || "")}" placeholder="飞书 / 钉钉 / 企业微信 / 自定义 Webhook URL" style="flex:1;">
          <button type="button" id="sp-wh-test" class="qs-btn qs-btn--secondary qs-btn--sm">测试推送</button>
        </div>
        <div class="sec-check-row">
          ${[["brute_force_ban", "防爆破封IP"], ["account_locked", "账号锁定"], ["ip_blocked", "IP拦截"], ["device_blocked", "设备拦截"], ["admin_login", "管理员登录"], ["high_audit", "高危审计"], ["exam_risk", "考场异常"]].map(([k, lbl]) => `
            <label class="sec-check-chip"><input class="js-sp-wh-ev" type="checkbox" value="${k}" ${checked(hasEv(k))}><span>${lbl}</span></label>
          `).join("")}
        </div>
        <div class="row-gap" style="justify-content:flex-end;margin-top:auto;">
          <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">保存全部安全策略</button>
        </div>
      </section>
    </form>

    <section class="sec-card full-span" id="sec-2fa-card">
      <div class="sec-card-head">
        <div>
          <h3>管理员双因素认证（2FA / TOTP）</h3>
          <span class="muted-text" style="font-size:0.75rem;">支持 Google / 微软 Authenticator，开启后登录管理员账号需输入 6 位动态验证码（亦可在个人中心管理）</span>
        </div>
        <span class="qs-tag ${totpState?.enabled ? "qs-tag--ok" : ""}">${totpState?.unsupported ? "需使用管理员用户名登录" : (totpState?.enabled ? `已启用 (${escapeHtml(totpState.username)})` : "未启用")}</span>
      </div>
      <div id="sec-2fa-body" class="row-gap" style="flex-wrap:wrap;">
        ${totpState?.unsupported
          ? '<span class="muted-text" style="font-size:0.8rem;">当前通过管理口令登录，请使用独立管理员用户名登录后绑定 2FA。</span>'
          : (totpState?.enabled
            ? '<button type="button" id="sec-2fa-disable" class="qs-btn qs-btn--danger-ghost qs-btn--sm">关闭 2FA 认证</button>'
            : '<button type="button" id="sec-2fa-start" class="qs-btn qs-btn--primary qs-btn--sm">开始配置 2FA 密钥</button>')}
      </div>
    </section>

    <section class="sec-card full-span">
      <div class="sec-card-head">
        <div><h3>安全拦截与风控事件日志</h3><span class="muted-text" style="font-size:0.75rem;">自动记录黑名单拦截、限流触发、防爆破封禁、设备锁拦截与考场异常</span></div>
        <div class="row-gap" style="gap:6px;">
          <input id="sec-ev-kw" type="search" placeholder="筛选 IP / 账号 / 详情..." style="width:180px;height:30px;padding:0 9px;font-size:0.8125rem;">
          <button type="button" id="sec-ev-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
          <button type="button" id="sec-ev-clear" class="qs-btn qs-btn--danger-ghost qs-btn--sm">清空</button>
        </div>
      </div>
      <div class="table-wrap" style="max-height:240px;overflow-y:auto;">
        <table class="data-table" style="margin-top:0;">
          <thead><tr><th>时间</th><th>事件类型</th><th>IP / 网络</th><th>账号</th><th>详情</th></tr></thead>
          <tbody id="sec-ev-tbody"></tbody>
        </table>
      </div>
    </section>
  `;
};

const collectPolicyPayload = (host) => ({
  bruteForce: {
    enabled: host.querySelector("#sp-bf-en").checked,
    windowMinutes: Number(host.querySelector("#sp-bf-win").value || 10),
    maxIpFails: Number(host.querySelector("#sp-bf-ipmax").value || 10),
    ipBanMinutes: Number(host.querySelector("#sp-bf-ipban").value || 15),
    maxUserFails: Number(host.querySelector("#sp-bf-umax").value || 6),
    userLockMinutes: Number(host.querySelector("#sp-bf-ulock").value || 15)
  },
  access: {
    adminIpWhitelistOnly: host.querySelector("#sp-acc-adminwl").checked,
    privateNetOnly: host.querySelector("#sp-acc-priv").checked,
    blockProxyIp: host.querySelector("#sp-acc-proxy").checked,
    blockBots: host.querySelector("#sp-acc-bot").checked,
    allowedDeviceTypes: [...host.querySelectorAll(".js-sp-dev:checked")].map((i) => i.value)
  },
  sessions: {
    deviceLockEnabled: host.querySelector("#sp-ses-lock").checked,
    maxConcurrentPerUser: Number(host.querySelector("#sp-ses-conc").value || 0),
    maxTrustedDevices: Number(host.querySelector("#sp-ses-maxdev").value || 2),
    studentSessionHours: Number(host.querySelector("#sp-ses-sttl").value || 168),
    adminSessionHours: Number(host.querySelector("#sp-ses-attl").value || 24)
  },
  password: {
    minLength: Number(host.querySelector("#sp-pwd-min").value || 4),
    requireLetterAndNumber: host.querySelector("#sp-pwd-mix").checked,
    forbidSameAsUsername: host.querySelector("#sp-pwd-same").checked
  },
  rateLimit: {
    windowMinutes: Number(host.querySelector("#sp-rl-win").value || 5),
    authMax: Number(host.querySelector("#sp-rl-auth").value || 25),
    heavyMax: Number(host.querySelector("#sp-rl-heavy").value || 60),
    studyMax: Number(host.querySelector("#sp-rl-study").value || 120)
  },
  watermark: {
    enabled: host.querySelector("#sp-wm-en").checked,
    scenes: [...host.querySelectorAll(".js-sp-wm-sc:checked")].map((i) => i.value),
    customText: host.querySelector("#sp-wm-txt").value.trim()
  },
  maintenance: {
    enabled: host.querySelector("#sp-mt-en").checked,
    readonly: host.querySelector("#sp-mt-ro").checked,
    message: host.querySelector("#sp-mt-msg").value.trim()
  },
  webhook: {
    enabled: host.querySelector("#sp-wh-en").checked,
    url: host.querySelector("#sp-wh-url").value.trim(),
    events: [...host.querySelectorAll(".js-sp-wh-ev:checked")].map((i) => i.value)
  }
});

/** 挂载管理后台「IP 防护与安全策略中心」面板 */
export const mountSecurityCenterPanel = async (host) => {
  if (!host) return;
  host.innerHTML = '<div class="muted-text" style="padding:12px;">正在加载安全中心配置...</div>';

  const loadAll = async () => {
    const [polRes, rulesRes, evRes, totpRes] = await Promise.all([
      apiRequest("/api/admin/security/policy", { fresh: true }),
      apiRequest("/api/admin/ip-rules", { fresh: true }),
      apiRequest("/api/admin/security/events?limit=100", { fresh: true }),
      apiRequest("/api/admin/2fa", { fresh: true }).catch(() => ({ unsupported: true }))
    ]);
    return { policy: polRes.policy, selfInfo: polRes.currentClient, rules: rulesRes.rules || [], events: evRes.events || [], totpState: totpRes };
  };

  let data;
  try { data = await loadAll(); }
  catch (err) { host.innerHTML = `<div class="panel"><p class="muted-text">${escapeHtml(err.message)}</p></div>`; return; }

  host.innerHTML = `<div class="view-scroll stack-form" style="flex:1;min-height:0;gap:12px;padding-right:2px;">${buildPolicyFormHtml(data.policy, data.selfInfo, data.totpState)}</div><div id="sec-wm-modal" class="modal-backdrop" hidden></div>`;
  const iprTbody = host.querySelector("#sec-ipr-tbody");
  const evTbody = host.querySelector("#sec-ev-tbody");
  const wmModal = host.querySelector("#sec-wm-modal");
  iprTbody.innerHTML = renderIpRuleRows(data.rules);
  evTbody.innerHTML = renderSecEventRows(data.events);
  host.querySelector("#sec-open-wm-scan")?.addEventListener("click", () => openWatermarkRevealDialog(wmModal));

  const reloadRules = async () => {
    const res = await apiRequest("/api/admin/ip-rules", { fresh: true });
    iprTbody.innerHTML = renderIpRuleRows(res.rules || []);
  };
  const reloadEvents = async () => {
    const q = host.querySelector("#sec-ev-kw")?.value.trim() || "";
    const res = await apiRequest(`/api/admin/security/events?limit=100&q=${encodeURIComponent(q)}`, { fresh: true });
    evTbody.innerHTML = renderSecEventRows(res.events || []);
  };

  host.querySelector("#sec-whitelist-self")?.addEventListener("click", async () => {
    const ip = data.selfInfo?.ip;
    if (!ip || ip === "unknown") return showToast("无法识别本机 IP", "bad");
    try {
      await apiRequest("/api/admin/ip-rules", {
        method: "POST", body: JSON.stringify({ ruleType: "admin_whitelist", cidr: ip, reason: "管理员本机一键加白" })
      });
      showToast(`已将 ${ip} 加入管理后台白名单`, "ok");
      await reloadRules();
    } catch (err) { showToast(err.message, "bad"); }
  });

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
        })
      });
      host.querySelector("#sec-ipr-cidr").value = "";
      host.querySelector("#sec-ipr-reason").value = "";
      showToast("IP 规则已添加并生效", "ok");
      await reloadRules();
    } catch (err) { showToast(err.message, "bad"); }
  });

  iprTbody.addEventListener("click", async (e) => {
    const btn = e.target.closest(".js-ipr-del");
    if (!btn) return;
    try {
      await apiRequest(`/api/admin/ip-rules/${encodeURIComponent(btn.dataset.id)}`, { method: "DELETE" });
      showToast("已移除 IP 规则", "ok");
      await reloadRules();
    } catch (err) { showToast(err.message, "bad"); }
  });

  host.querySelector("#sec-policy-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = collectPolicyPayload(host);
    if (payload.access.adminIpWhitelistOnly) {
      const ok = await openConfirmDialog({
        title: "确认开启后台 IP 白名单",
        message: `开启后仅允许白名单内的 IP 访问管理后台（你当前 IP 为 ${data.selfInfo?.ip || "-"}）。请确认已将本机 IP 加入白名单，避免将自己锁在外面。`,
        confirmText: "确认保存"
      });
      if (!ok) return;
    }
    try {
      await apiRequest("/api/admin/security/policy", { method: "PUT", body: JSON.stringify(payload) });
      window.dispatchEvent(new CustomEvent("qs-site-info-refresh"));
      showToast("全部安全与风控策略已保存生效", "ok");
    } catch (err) { showToast(err.message, "bad"); }
  });

  host.querySelector("#sp-wh-test")?.addEventListener("click", async () => {
    const url = host.querySelector("#sp-wh-url").value.trim();
    try {
      const res = await apiRequest("/api/admin/security/webhook-test", { method: "POST", body: JSON.stringify({ url }) });
      showToast(res.msg || "推送成功", "ok");
    } catch (err) { showToast(err.message, "bad"); }
  });

  host.querySelector("#sec-2fa-start")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/admin/2fa/setup", { method: "POST" });
      const box = host.querySelector("#sec-2fa-body");
      const qrSvg = renderQrCodeSvg(res.otpauthUri, { size: 156 });
      box.innerHTML = `
        <div class="totp-secret-box" style="width:100%;display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap;">
          <div style="padding:8px;background:#fff;border-radius:10px;line-height:0;flex:none;">${qrSvg}</div>
          <div style="flex:1;min-width:220px;display:flex;flex-direction:column;gap:8px;">
            <div><strong>1. 使用验证器 App 扫描左侧二维码</strong>（或手动输入密钥：<code>${escapeHtml(res.secret)}</code>）</div>
            <div class="row-gap">
              <input id="sec-2fa-code" placeholder="2. 输入 6 位动态验证码" maxlength="6" style="width:180px;">
              <button type="button" id="sec-2fa-confirm" class="qs-btn qs-btn--primary qs-btn--sm">验证并启用 2FA</button>
            </div>
          </div>
        </div>
      `;
      box.querySelector("#sec-2fa-confirm").addEventListener("click", async () => {
        try {
          await apiRequest("/api/admin/2fa/confirm", { method: "POST", body: JSON.stringify({ code: box.querySelector("#sec-2fa-code").value.trim() }) });
          showToast("2FA 双因素认证已启用", "ok");
          mountSecurityCenterPanel(host);
        } catch (err) { showToast(err.message, "bad"); }
      });
    } catch (err) { showToast(err.message, "bad"); }
  });

  host.querySelector("#sec-2fa-disable")?.addEventListener("click", async () => {
    const form = await openFormDialog({
      title: "关闭 2FA 双因素认证",
      description: "关闭后登录该管理员账号将不再校验动态验证码，请输入当前 6 位 2FA 动态验证码以确认关闭：",
      fields: [{ name: "code", label: "6 位动态验证码", placeholder: "输入 6 位动态验证码", required: true }],
      submitText: "验证并关闭"
    });
    const code = String(form?.code || "").trim();
    if (!code) return;
    try {
      await apiRequest("/api/admin/2fa", { method: "DELETE", body: JSON.stringify({ code }) });
      showToast("已关闭 2FA 双因素认证", "ok");
      mountSecurityCenterPanel(host);
    } catch (err) { showToast(err.message, "bad"); }
  });

  host.querySelector("#sec-ev-refresh")?.addEventListener("click", reloadEvents);
  host.querySelector("#sec-ev-kw")?.addEventListener("keydown", (e) => { if (e.key === "Enter") reloadEvents(); });
  host.querySelector("#sec-ev-clear")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "清空安全事件日志", message: "确定清空全部安全拦截与告警日志吗？", confirmText: "清空", danger: true });
    if (!ok) return;
    try {
      await apiRequest("/api/admin/security/events", { method: "DELETE" });
      showToast("已清空安全事件日志", "ok");
      await reloadEvents();
    } catch (err) { showToast(err.message, "bad"); }
  });
};
