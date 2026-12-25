/**
 * 超管「安全中心 → 登录方式」可视化配置面板（Passkey + QQ / GitHub / Microsoft / 通用 OIDC）。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { appState } from "../../core/store.js";
import { renderSwitchHtml } from "../../ui/controls.js";

const OAUTH_META = [
  {
    id: "qq",
    title: "QQ 互联",
    hint: "个人开发者免费申请，需个人实名认证及已备案域名。在 QQ 互联后台将下方回调地址加入授权回调域。",
    docUrl: "https://connect.qq.com/"
  },
  {
    id: "github",
    title: "GitHub OAuth",
    hint: "个人账号免审核免费创建 OAuth App，支持 localhost 本地调试。",
    docUrl: "https://github.com/settings/developers"
  },
  {
    id: "microsoft",
    title: "Microsoft（微软账号）",
    hint: "支持个人微软账号及学校/企业 Office 365（Tenant 默认 common 表示全部支持，填 consumers 仅个人账号）。",
    docUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
  },
  {
    id: "oidc",
    title: "通用 OIDC / OAuth2（自建 SSO）",
    hint: "可对接学校/企业统一身份认证、Authing、Keycloak、Casdoor、Gitea 等标准 OIDC 平台；填写 Issuer 可自动发现端点。",
    docUrl: ""
  }
];

const renderProviderCardHtml = (meta, cfg = {}, callbackUrl = "") => {
  const id = meta.id;
  const lockedBadge = cfg.envLocked ? '<span class="qs-tag qs-tag--warn">环境变量接管</span>' : "";
  const readyBadge = cfg.enabled && cfg.clientId && cfg.hasSecret
    ? '<span class="qs-tag qs-tag--ok">已生效</span>'
    : (cfg.enabled ? '<span class="qs-tag qs-tag--warn">配置不完整</span>' : '<span class="qs-tag">未启用</span>');

  const extraFields = id === "microsoft"
    ? `<label class="auth-cfg-field"><span>Tenant（租户）</span><input data-oa="${id}" data-key="tenant" value="${escapeHtml(cfg.tenant || "common")}" placeholder="common / consumers / 组织租户ID"></label>`
    : (id === "oidc" ? `
      <label class="auth-cfg-field"><span>登录按钮名称</span><input data-oa="oidc" data-key="displayName" value="${escapeHtml(cfg.displayName || "企业 / 校园 SSO")}" placeholder="如 校园统一认证"></label>
      <label class="auth-cfg-field auth-cfg-field--full"><span>Issuer 基础地址（支持自动发现 .well-known/openid-configuration）</span><input data-oa="oidc" data-key="issuer" value="${escapeHtml(cfg.issuer || "")}" placeholder="https://sso.example.com"></label>
      <label class="auth-cfg-field"><span>Authorization URL（可选，覆盖自动发现）</span><input data-oa="oidc" data-key="authorizationUrl" value="${escapeHtml(cfg.authorizationUrl || "")}" placeholder="留空则由 Issuer 自动发现"></label>
      <label class="auth-cfg-field"><span>Token URL（可选）</span><input data-oa="oidc" data-key="tokenUrl" value="${escapeHtml(cfg.tokenUrl || "")}" placeholder="留空则由 Issuer 自动发现"></label>
      <label class="auth-cfg-field"><span>UserInfo URL（可选）</span><input data-oa="oidc" data-key="userInfoUrl" value="${escapeHtml(cfg.userInfoUrl || "")}" placeholder="留空则由 Issuer 自动发现"></label>
      <label class="auth-cfg-field"><span>Scopes</span><input data-oa="oidc" data-key="scopes" value="${escapeHtml(cfg.scopes || "openid profile email")}" placeholder="openid profile email"></label>
    ` : "");

  return `
    <div class="auth-cfg-card" data-provider-card="${escapeHtml(id)}">
      <div class="auth-cfg-head">
        <div>
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>${escapeHtml(meta.title)}</strong>
            ${readyBadge}${lockedBadge}
            ${meta.docUrl ? `<a class="muted-text" style="font-size:0.75rem;" href="${escapeHtml(meta.docUrl)}" target="_blank" rel="noopener noreferrer">开放平台后台 ↗</a>` : ""}
          </div>
          <div class="muted-text" style="font-size:0.75rem;margin-top:3px;">${escapeHtml(meta.hint)}</div>
        </div>
        ${renderSwitchHtml({
          checked: Boolean(cfg.enabled),
          label: "启用",
          size: "sm",
          attrs: `data-oa="${escapeHtml(id)}" data-key="enabled"`
        })}
      </div>
      <div class="auth-cfg-cb">
        <span class="muted-text">标准回调地址：</span>
        <code>${escapeHtml(callbackUrl)}</code>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-copy-cb" data-cb="${escapeHtml(callbackUrl)}">复制</button>
      </div>
      <div class="auth-cfg-grid">
        <label class="auth-cfg-field">
          <span>Client ID / App ID</span>
          <input data-oa="${escapeHtml(id)}" data-key="clientId" value="${escapeHtml(cfg.clientId || "")}" placeholder="输入应用 Client ID" ${cfg.envLocked ? "disabled" : ""}>
        </label>
        <label class="auth-cfg-field">
          <span>Client Secret / App Key ${cfg.hasSecret ? '<em class="muted-text">（已加密保存，留空不变）</em>' : ""}</span>
          <input type="password" data-oa="${escapeHtml(id)}" data-key="clientSecret" value="" placeholder="${cfg.hasSecret ? "••••••••（留空保持已保存密钥）" : "输入应用密钥（AES-256-GCM 加密存库）"}" ${cfg.envLocked ? "disabled" : ""}>
        </label>
        ${extraFields}
      </div>
      ${cfg.hasSecret && !cfg.envLocked ? `<div class="row-gap" style="justify-content:flex-end;margin-top:8px;">
        <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-clear-secret" data-oa="${escapeHtml(id)}">清空已保存密钥</button>
      </div>` : ""}
    </div>
  `;
};

const renderPanelHtml = (config, callbacks) => {
  const pk = config.passkey || { enabled: true, rpName: "QuizSprint", rpId: "" };
  return `
    <div class="auth-cfg-wrap">
      <div class="acct-sec-head" style="margin-bottom:10px;">
        <div>
          <strong style="font-size:0.95rem;">多方式登录与通行密钥配置</strong>
          <div class="muted-text" style="font-size:0.78rem;margin-top:2px;">所有第三方应用密钥均采用独立主密钥 AES-256-GCM 加密存库，不会以明文回传前端；保存后登录弹窗即时生效。</div>
        </div>
        <button type="button" id="sec-auth-save" class="qs-btn qs-btn--primary qs-btn--sm">保存全部配置</button>
      </div>

      <div class="auth-cfg-card">
        <div class="auth-cfg-head">
          <div>
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <strong>通行密钥（Passkey / WebAuthn 生物识别）</strong>
              <span class="qs-tag ${pk.enabled ? "qs-tag--ok" : ""}">${pk.enabled ? "已开启" : "已关闭"}</span>
            </div>
            <div class="muted-text" style="font-size:0.75rem;margin-top:3px;">零第三方依赖，支持指纹、面容与安全密钥一键免密登录（公网部署需 HTTPS，本地 localhost 可直接体验）。</div>
          </div>
          ${renderSwitchHtml({
            checked: Boolean(pk.enabled),
            label: "启用",
            size: "sm",
            attrs: 'id="cfg-pk-enabled"'
          })}
        </div>
        <div class="auth-cfg-grid">
          <label class="auth-cfg-field">
            <span>站点显示名称（RP Name）</span>
            <input id="cfg-pk-rpname" value="${escapeHtml(pk.rpName || "QuizSprint")}" placeholder="QuizSprint">
          </label>
          <label class="auth-cfg-field">
            <span>绑定域名 RP ID（留空自动跟随当前访问域名）</span>
            <input id="cfg-pk-rpid" value="${escapeHtml(pk.rpId || "")}" placeholder="如 quiz.example.com（多子域共享时填写）">
          </label>
          <label class="auth-cfg-field">
            <span>单账号最多绑定设备数（默认 3，填 0 表示解除限制）</span>
            <input id="cfg-pk-max" type="number" min="0" max="20" value="${Number(pk.maxPerUser ?? 3)}">
          </label>
        </div>
      </div>

      ${OAUTH_META.map((m) => renderProviderCardHtml(m, config.oauth?.[m.id] || {}, callbacks[m.id] || "")).join("")}
    </div>
  `;
};

const collectPayload = (container, clearedSecrets) => {
  const oauth = {};
  for (const meta of OAUTH_META) {
    const id = meta.id;
    const item = {};
    container.querySelectorAll(`[data-oa="${id}"][data-key]`).forEach((el) => {
      const k = el.dataset.key;
      if (el.type === "checkbox") item[k] = Boolean(el.checked);
      else if (!el.disabled) item[k] = el.value.trim();
    });
    if (clearedSecrets.has(id)) item.clearSecret = true;
    oauth[id] = item;
  }
  return {
    passkey: {
      enabled: Boolean(container.querySelector("#cfg-pk-enabled")?.checked),
      rpName: container.querySelector("#cfg-pk-rpname")?.value.trim() || "QuizSprint",
      rpId: container.querySelector("#cfg-pk-rpid")?.value.trim().toLowerCase() || "",
      maxPerUser: Math.max(0, Math.min(20, Math.trunc(Number(container.querySelector("#cfg-pk-max")?.value ?? 3) || 0)))
    },
    oauth
  };
};

export const mountSecurityAuthMethodsPanel = async (container, { signal }) => {
  container.innerHTML = '<div class="muted-text" style="padding:18px;">正在加载登录方式配置...</div>';
  const clearedSecrets = new Set();

  const load = async () => {
    try {
      const res = await apiRequest("/api/admin/auth-methods", { fresh: true });
      if (signal.aborted) return;
      clearedSecrets.clear();
      container.innerHTML = renderPanelHtml(res.config || {}, res.callbacks || {});
      bindEvents();
    } catch (err) {
      if (!signal.aborted) container.innerHTML = `<div class="muted-text" style="padding:18px;">加载失败：${escapeHtml(err.message)}</div>`;
    }
  };

  const bindEvents = () => {
    container.querySelectorAll(".js-copy-cb").forEach((btn) => {
      btn.addEventListener("click", () => {
        navigator.clipboard?.writeText(btn.dataset.cb || "")
          .then(() => showToast("回调地址已复制", "ok"))
          .catch(() => showToast("复制失败，请手动选中复制", "bad"));
      }, { signal });
    });

    container.querySelectorAll(".js-clear-secret").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.oa;
        clearedSecrets.add(id);
        btn.disabled = true;
        btn.textContent = "保存后将清空";
        showToast("已标记清空密钥，点击右上角「保存全部配置」后生效", "ok");
      }, { signal });
    });

    container.querySelector("#sec-auth-save")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const payload = collectPayload(container, clearedSecrets);
        const res = await apiRequest("/api/admin/auth-methods", {
          method: "PUT",
          body: JSON.stringify(payload)
        });
        if (signal.aborted) return;
        const pub = await apiRequest("/api/auth/providers", { fresh: true }).catch(() => null);
        if (pub && appState.siteInfo) appState.siteInfo.authProviders = { passkey: Boolean(pub.passkey), oauth: pub.oauth || [] };
        showToast("登录方式配置已保存并生效", "ok");
        clearedSecrets.clear();
        container.innerHTML = renderPanelHtml(res.config || {}, res.callbacks || {});
        bindEvents();
      } catch (err) {
        if (!signal.aborted) showToast(err.message || "保存失败", "bad");
      } finally {
        btn.disabled = false;
      }
    }, { signal });
  };

  await load();
};
