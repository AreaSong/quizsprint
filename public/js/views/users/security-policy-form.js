import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderCheckChipHtml } from "../../ui/controls.js";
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
  recovery_auto_reset: "高分申诉自助改密",
  recovery_low_score: "低分找回申诉预警",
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
  const hasDev = (k) => (p.access.allowedDeviceTypes || []).includes(k);
  const hasScene = (k) => (p.watermark.scenes || []).includes(k);
  const hasEv = (k) => (p.webhook.events || []).includes(k);
  const chip = (opts) => renderCheckChipHtml({ ...opts, className: "sec-check-chip" });
  return `
    <form id="sec-policy-form" class="sec-grid">
      <section class="sec-card">
        <div class="sec-card-head">
          <h3>自动防爆破与账号锁定</h3>
          ${chip({ id: "sp-bf-en", label: "开启自动防护", checked: p.bruteForce.enabled })}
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
          ${chip({ id: "sp-acc-adminwl", label: "管理后台仅限白名单 IP", checked: p.access.adminIpWhitelistOnly })}
          ${chip({ id: "sp-acc-priv", label: "站点仅限内网/私网", checked: p.access.privateNetOnly })}
          ${chip({ id: "sp-acc-proxy", label: "拦截机房/代理 IP", checked: p.access.blockProxyIp })}
          ${chip({ id: "sp-acc-bot", label: "拦截脚本/无头登录", checked: p.access.blockBots })}
          ${chip({ id: "sp-acc-recauto", label: "允许可信老设备高分申诉自助改密", checked: p.access.allowTrustedRecoveryReset !== false })}
        </div>
        <div>
          <label style="display:block;margin-bottom:8px;">
            <span class="muted-text" style="font-size:0.75rem;">人机图形验证码策略（本地离线 SVG）</span>
            <select id="sp-acc-captcha" style="margin-top:4px;width:100%;">
              <option value="smart" ${(p.access.captchaMode || "smart") === "smart" ? "selected" : ""}>智能模式（推荐：注册/找回必验，登录连续输错 2 次触发）</option>
              <option value="always" ${p.access.captchaMode === "always" ? "selected" : ""}>严格模式（注册、找回与每次登录均需图形验证）</option>
              <option value="off" ${p.access.captchaMode === "off" ? "selected" : ""}>关闭人机图形验证</option>
            </select>
          </label>
          <div class="muted-text" style="font-size:0.75rem;margin-bottom:6px;">学员允许登录的设备形态（全不选表示不限）：</div>
          <div class="sec-check-row">
            ${chip({ inputClass: "js-sp-dev", value: "pc", label: "PC 桌面端", checked: hasDev("pc") })}
            ${chip({ inputClass: "js-sp-dev", value: "mobile", label: "手机端", checked: hasDev("mobile") })}
            ${chip({ inputClass: "js-sp-dev", value: "tablet", label: "平板端", checked: hasDev("tablet") })}
          </div>
        </div>
      </section>

      <section class="sec-card">
        <div class="sec-card-head">
          <h3>会话时长、多端并发与设备锁</h3>
          ${chip({ id: "sp-ses-lock", label: "开启账号设备锁", checked: p.sessions.deviceLockEnabled })}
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
            ${chip({ id: "sp-pwd-mix", label: "必须字母+数字", checked: p.password.requireLetterAndNumber })}
            ${chip({ id: "sp-pwd-same", label: "禁与用户名相同", checked: p.password.forbidSameAsUsername })}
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
          ${chip({ id: "sp-wm-en", label: "开启明示水印", checked: p.watermark.enabled })}
        </div>
        <div class="sec-check-row">
          ${[["practice", "刷题"], ["exam", "考试"], ["search", "搜题"], ["banks", "题库"], ["admin", "管理后台"]].map(([val, lbl]) =>
            chip({ inputClass: "js-sp-wm-sc", value: val, label: lbl, checked: hasScene(val) })
          ).join("")}
        </div>
        <input id="sp-wm-txt" value="${escapeHtml(p.watermark.customText || "")}" placeholder="水印附加文案（可选，默认已含姓名+账号+IP+设备ID；后台与考场隐形暗水印始终自动启用）" maxlength="60">
        <div class="sec-check-row">
          ${chip({ id: "sp-mt-en", label: "紧急维护模式（仅管理员可访）", checked: p.maintenance.enabled })}
          ${chip({ id: "sp-mt-ro", label: "只读保护模式", checked: p.maintenance.readonly })}
        </div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <input id="sp-mt-title" value="${escapeHtml(p.maintenance.title || "系统正在升级维护")}" placeholder="维护页主标题" maxlength="60" style="flex:1;min-width:150px;">
          <input id="sp-mt-eta" value="${escapeHtml(p.maintenance.eta || "")}" placeholder="预计恢复时间（可选，如 2026-12-16 22:00）" maxlength="40" style="flex:1;min-width:160px;">
        </div>
        <input id="sp-mt-msg" value="${escapeHtml(p.maintenance.message || "")}" placeholder="维护模式提示文案" maxlength="200">
      </section>

      <section class="sec-card">
        <div class="sec-card-head">
          <h3>安全告警推送（Webhook）</h3>
          ${chip({ id: "sp-wh-en", label: "启用推送", checked: p.webhook.enabled })}
        </div>
        <div class="row-gap">
          <input id="sp-wh-url" value="${escapeHtml(p.webhook.url || "")}" placeholder="飞书 / 钉钉 / 企业微信 / 自定义 Webhook URL" style="flex:1;">
          <button type="button" id="sp-wh-test" class="qs-btn qs-btn--secondary qs-btn--sm">测试推送</button>
        </div>
        <div class="sec-check-row">
          ${[["brute_force_ban", "防爆破封IP"], ["account_locked", "账号锁定"], ["ip_blocked", "IP拦截"], ["device_blocked", "设备拦截"], ["admin_login", "管理员登录"], ["high_audit", "高危审计"], ["exam_risk", "考场异常"]].map(([k, lbl]) =>
            chip({ inputClass: "js-sp-wh-ev", value: k, label: lbl, checked: hasEv(k) })
          ).join("")}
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
    allowTrustedRecoveryReset: host.querySelector("#sp-acc-recauto")?.checked !== false,
    captchaMode: host.querySelector("#sp-acc-captcha")?.value || "smart",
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
    title: host.querySelector("#sp-mt-title")?.value.trim() || "系统正在升级维护",
    eta: host.querySelector("#sp-mt-eta")?.value.trim() || "",
    message: host.querySelector("#sp-mt-msg").value.trim()
  },
  webhook: {
    enabled: host.querySelector("#sp-wh-en").checked,
    url: host.querySelector("#sp-wh-url").value.trim(),
    events: [...host.querySelectorAll(".js-sp-wh-ev:checked")].map((i) => i.value)
  }
});
