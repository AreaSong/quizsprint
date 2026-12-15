import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderNetPillHtml } from "./login-logs-panel.js";

const RULE_LABELS = { blacklist: "IP 黑名单", whitelist: "全局白名单", admin_whitelist: "后台白名单" };
const RULE_BADGE = { blacklist: "qs-tag--bad", whitelist: "qs-tag--ok", admin_whitelist: "qs-tag--warn" };

export const renderIpRuleRows = (rules, totalAll = rules.length) => {
  if (!rules.length) {
    const msg = totalAll ? "没有匹配的 IP 规则，可调整筛选或清空关键词" : "暂无 IP 黑白名单规则，可在上方添加单个 IP 或 CIDR 网段";
    return `<tr class="inv-empty-row"><td colspan="6" class="muted-text" style="text-align:center;padding:24px;">${msg}</td></tr>`;
  }
  return rules.map((r) => `
    <tr>
      <td><span class="qs-tag ${RULE_BADGE[r.ruleType] || ""}">${escapeHtml(RULE_LABELS[r.ruleType] || r.ruleType)}</span></td>
      <td><code>${escapeHtml(r.cidr)}</code> ${r.source === "auto" ? '<span class="qs-tag qs-tag--warn">自动</span>' : ""}</td>
      <td class="muted-text">${escapeHtml(r.reason || "-")}</td>
      <td>${r.hitCount} 次</td>
      <td class="muted-text" style="white-space:nowrap;">${r.expiresAt ? escapeHtml(formatShanghaiDateTime(r.expiresAt)) : "永久"}</td>
      <td><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ipr-del" data-id="${escapeHtml(r.id)}">移除</button></td>
    </tr>
  `).join("");
};

const EVENT_LABELS = {
  admin_login: "管理员登录",
  brute_force_ban: "防爆破封 IP",
  account_locked: "账号临时锁定",
  ip_blocked: "IP 规则拦截",
  device_blocked: "设备准入拦截",
  rate_limited: "接口限流触发",
  exam_risk: "考场异常风险",
  high_audit: "高危管理操作",
  proxy_blocked: "代理/机房拦截",
  bot_blocked: "脚本客户端拦截",
  api_key_probe_freeze: "API 密钥爆破冻结",
  "2fa_failed": "2FA 校验失败"
};

export const getSecurityEventLabel = (eventType = "") => EVENT_LABELS[eventType] || eventType || "安全事件";

export const renderSecEventRows = (events, { totalAll = events.length, selfIp = "" } = {}) => {
  if (!events.length) {
    const msg = totalAll ? "没有匹配的安全拦截事件，可调整严重度或清空关键词" : "暂无安全拦截或风控告警事件";
    return `<tr class="inv-empty-row"><td colspan="6" class="muted-text" style="text-align:center;padding:24px;">${msg}</td></tr>`;
  }
  return events.map((ev) => {
    const label = getSecurityEventLabel(ev.eventType);
    const canBan = Boolean(ev.ip && ev.ip !== "unknown" && ev.ip !== selfIp);
    return `
      <tr>
        <td class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(ev.createdAt) || "-")}</td>
        <td><span class="qs-tag ${ev.severity === "high" ? "qs-tag--bad" : (ev.severity === "warn" ? "qs-tag--warn" : "")}" title="${escapeHtml(ev.eventType)}">${escapeHtml(label)}</span></td>
        <td>
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            ${ev.ip ? `<button type="button" class="ll-pick-link js-ev-pick" data-q="${escapeHtml(ev.ip)}" title="点击筛选此 IP"><code>${escapeHtml(ev.ip)}</code></button>` : "<code>-</code>"}
            ${renderNetPillHtml(ev.netType, "", ev.ip)}
          </div>
        </td>
        <td>${ev.username ? `<button type="button" class="ll-pick-link js-ev-pick" data-q="${escapeHtml(ev.username)}" title="点击筛选此账号"><code>${escapeHtml(ev.username)}</code></button>` : "<code>-</code>"}</td>
        <td class="muted-text">${escapeHtml(ev.detail || ev.path || "-")}</td>
        <td>
          <div class="row-gap" style="gap:4px;flex-wrap:nowrap;">
            ${ev.eventType === "exam_risk" ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-ev-exam" title="前往在线考试中心核验成绩单风险卷">看考试</button>` : ""}
            ${ev.deviceId ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ev-rel" data-type="device" data-val="${escapeHtml(ev.deviceId)}" title="2跳关系反查与一键处置">关联</button>` : ""}
            ${canBan ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ev-ban" data-ip="${escapeHtml(ev.ip)}">封 IP</button>` : (!ev.deviceId && ev.eventType !== "exam_risk" ? '<span class="muted-text" style="font-size:0.75rem;">—</span>' : "")}
          </div>
        </td>
      </tr>
    `;
  }).join("");
};

export const buildPolicyCardsHtml = (p, totpState) => {
  const checked = (b) => (b ? "checked" : "");
  const hasDev = (k) => (p.access.allowedDeviceTypes || []).includes(k);
  const hasScene = (k) => (p.watermark.scenes || []).includes(k);
  const hasEv = (k) => (p.webhook.events || []).includes(k);
  return `
    <form id="sec-policy-form" class="sec-grid">
      <section class="sec-card">
        <div class="sec-card-head">
          <h3>自动防爆破与账号锁定</h3>
          <label class="sec-check-chip"><input id="sp-bf-en" type="checkbox" ${checked(p.bruteForce.enabled)}><span>开启自动防护</span></label>
        </div>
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
        <div class="sec-card-head"><h3>网络、代理与设备形态准入</h3></div>
        <div class="sec-check-row">
          <label class="sec-check-chip"><input id="sp-acc-adminwl" type="checkbox" ${checked(p.access.adminIpWhitelistOnly)}><span>管理后台仅限白名单 IP</span></label>
          <label class="sec-check-chip"><input id="sp-acc-priv" type="checkbox" ${checked(p.access.privateNetOnly)}><span>站点仅限内网/私网</span></label>
          <label class="sec-check-chip"><input id="sp-acc-proxy" type="checkbox" ${checked(p.access.blockProxyIp)}><span>拦截机房/代理 IP</span></label>
          <label class="sec-check-chip"><input id="sp-acc-bot" type="checkbox" ${checked(p.access.blockBots)}><span>拦截脚本/无头登录</span></label>
        </div>
        <div>
          <div class="muted-text" style="font-size:0.75rem;margin-bottom:6px;">学员允许登录的设备形态（全不选表示不限）：</div>
          <div class="sec-check-row">
            <label class="sec-check-chip"><input class="js-sp-dev" type="checkbox" value="pc" ${checked(hasDev("pc"))}><span>PC 桌面端</span></label>
            <label class="sec-check-chip"><input class="js-sp-dev" type="checkbox" value="mobile" ${checked(hasDev("mobile"))}><span>手机端</span></label>
            <label class="sec-check-chip"><input class="js-sp-dev" type="checkbox" value="tablet" ${checked(hasDev("tablet"))}><span>平板端</span></label>
          </div>
        </div>
      </section>

      <section class="sec-card">
        <div class="sec-card-head">
          <h3>会话时长、多端并发与设备锁</h3>
          <label class="sec-check-chip"><input id="sp-ses-lock" type="checkbox" ${checked(p.sessions.deviceLockEnabled)}><span>开启账号设备锁</span></label>
        </div>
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
        <div class="row-gap" style="flex-wrap:wrap;align-items:flex-end;">
          <label style="flex:0.7;min-width:96px;"><span>最短密码</span><input id="sp-pwd-min" type="number" min="4" max="32" value="${p.password.minLength}"></label>
          <div class="sec-check-row" style="padding-bottom:2px;">
            <label class="sec-check-chip"><input id="sp-pwd-mix" type="checkbox" ${checked(p.password.requireLetterAndNumber)}><span>必须字母+数字</span></label>
            <label class="sec-check-chip"><input id="sp-pwd-same" type="checkbox" ${checked(p.password.forbidSameAsUsername)}><span>禁与用户名相同</span></label>
          </div>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1;"><span>限流窗(分)</span><input id="sp-rl-win" type="number" min="1" max="60" value="${p.rateLimit.windowMinutes}"></label>
          <label style="flex:1;"><span>登录限次</span><input id="sp-rl-auth" type="number" min="5" max="500" value="${p.rateLimit.authMax}"></label>
          <label style="flex:1;"><span>搜题/AI</span><input id="sp-rl-heavy" type="number" min="10" max="1000" value="${p.rateLimit.heavyMax}"></label>
          <label style="flex:1;"><span>学时上报</span><input id="sp-rl-study" type="number" min="20" max="2000" value="${p.rateLimit.studyMax}"></label>
        </div>
      </section>

      <section class="sec-card">
        <div class="sec-card-head">
          <h3>防截屏明水印与维护模式</h3>
          <label class="sec-check-chip"><input id="sp-wm-en" type="checkbox" ${checked(p.watermark.enabled)}><span>开启明示水印</span></label>
        </div>
        <div class="sec-check-row">
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="practice" ${checked(hasScene("practice"))}><span>刷题</span></label>
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="exam" ${checked(hasScene("exam"))}><span>考试</span></label>
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="search" ${checked(hasScene("search"))}><span>搜题</span></label>
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="banks" ${checked(hasScene("banks"))}><span>题库</span></label>
          <label class="sec-check-chip"><input class="js-sp-wm-sc" type="checkbox" value="admin" ${checked(hasScene("admin"))}><span>管理后台</span></label>
        </div>
        <input id="sp-wm-txt" value="${escapeHtml(p.watermark.customText || "")}" placeholder="水印附加文案（可选，默认已含姓名+账号+IP+设备ID；后台与考场隐形暗水印始终自动启用）" maxlength="60">
        <div class="sec-check-row">
          <label class="sec-check-chip"><input id="sp-mt-en" type="checkbox" ${checked(p.maintenance.enabled)}><span>紧急维护模式（仅管理员可访）</span></label>
          <label class="sec-check-chip"><input id="sp-mt-ro" type="checkbox" ${checked(p.maintenance.readonly)}><span>只读保护模式</span></label>
        </div>
        <input id="sp-mt-msg" value="${escapeHtml(p.maintenance.message || "")}" placeholder="维护模式提示文案" maxlength="160">
      </section>

      <section class="sec-card">
        <div class="sec-card-head">
          <h3>安全告警推送（Webhook）</h3>
          <label class="sec-check-chip"><input id="sp-wh-en" type="checkbox" ${checked(p.webhook.enabled)}><span>启用推送</span></label>
        </div>
        <div class="row-gap">
          <input id="sp-wh-url" value="${escapeHtml(p.webhook.url || "")}" placeholder="飞书 / 钉钉 / 企业微信 / 自定义 Webhook URL" style="flex:1;">
          <button type="button" id="sp-wh-test" class="qs-btn qs-btn--secondary qs-btn--sm">测试推送</button>
        </div>
        <div class="sec-check-row">
          ${[["brute_force_ban", "防爆破封IP"], ["account_locked", "账号锁定"], ["ip_blocked", "IP拦截"], ["device_blocked", "设备拦截"], ["admin_login", "管理员登录"], ["high_audit", "高危审计"], ["exam_risk", "考场异常"]].map(([k, lbl]) => `
            <label class="sec-check-chip"><input class="js-sp-wh-ev" type="checkbox" value="${k}" ${checked(hasEv(k))}><span>${lbl}</span></label>
          `).join("")}
        </div>
      </section>
    </form>

    <section class="sec-card full-span" id="sec-2fa-card" style="margin-top:12px;">
      <div class="sec-card-head">
        <div>
          <h3>管理员双因素认证（2FA / TOTP）</h3>
          <span class="muted-text" style="font-size:0.75rem;">支持 Google / 微软 Authenticator，开启后登录管理员账号需输入 6 位动态验证码（亦可在个人中心管理）</span>
        </div>
        <div class="row-gap" style="gap:6px;">
          <span class="qs-tag ${totpState?.enabled ? "qs-tag--ok" : ""}">${totpState?.unsupported ? "需使用管理员用户名登录" : (totpState?.enabled ? `已启用 (${escapeHtml(totpState.username)})` : "未启用")}</span>
          ${totpState?.unsupported
            ? ""
            : (totpState?.enabled
              ? '<button type="button" id="sec-2fa-disable" class="qs-btn qs-btn--danger-ghost qs-btn--sm">关闭 2FA</button>'
              : '<button type="button" id="sec-2fa-start" class="qs-btn qs-btn--secondary qs-btn--sm">配置 2FA 密钥</button>')}
        </div>
      </div>
      <div id="sec-2fa-body"></div>
    </section>
  `;
};

export const collectPolicyPayload = (host) => ({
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
