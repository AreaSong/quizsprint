/**
 * 超管「安全中心 → 登录方式」主从分栏配置面板（Passkey + QQ / GitHub / Microsoft / 通用 OIDC）。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { appState } from "../../core/store.js";
import { renderOAuthButtonsHtml } from "../../features/shell/auth-methods-client.js";
import { renderSwitchHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";

const OAUTH_META = [
  {
    id: "qq",
    title: "QQ 互联",
    shortDesc: "国内常用第三方登录",
    hint: "个人开发者免费申请，需个人实名认证及已备案域名。在 QQ 互联后台将下方回调地址加入授权回调域。",
    docUrl: "https://connect.qq.com/"
  },
  {
    id: "github",
    title: "GitHub OAuth",
    shortDesc: "开发者账号免审对接",
    hint: "个人账号免审核免费创建 OAuth App，支持 localhost 本地调试。",
    docUrl: "https://github.com/settings/developers"
  },
  {
    id: "microsoft",
    title: "Microsoft（微软账号）",
    shortDesc: "个人 / 校园 Office 365",
    hint: "支持个人微软账号及学校/企业 Office 365（Tenant 默认 common 表示全部支持，填 consumers 仅个人账号）。",
    docUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
  },
  {
    id: "oidc",
    title: "通用 OIDC / OAuth2",
    shortDesc: "校园 / 企业统一身份 SSO",
    hint: "可对接学校/企业统一身份认证、Authing、Keycloak、Casdoor、Gitea 等标准 OIDC 平台；填写 Issuer 可自动发现端点。",
    docUrl: ""
  }
];

const getProviderStatus = (id, config) => {
  if (id === "passkey") {
    const on = Boolean(config.passkey?.enabled);
    return on ? { text: "已开启", cls: "qs-tag--ok" } : { text: "已关闭", cls: "" };
  }
  const cfg = config.oauth?.[id] || {};
  if (cfg.enabled && cfg.clientId && cfg.hasSecret) return { text: "已生效", cls: "qs-tag--ok" };
  if (cfg.enabled) return { text: "待完善", cls: "qs-tag--warn" };
  return { text: "未启用", cls: "" };
};

const renderNavItemHtml = (id, title, shortDesc, status, active) => `
  <button type="button" class="auth-cfg-nav-item js-auth-nav ${active ? "is-active" : ""}" data-provider="${escapeHtml(id)}">
    <span class="auth-cfg-nav-main">
      <strong>${escapeHtml(title)}</strong>
      <span>${escapeHtml(shortDesc)}</span>
    </span>
    <span class="qs-tag ${status.cls}" data-nav-badge="${escapeHtml(id)}" style="flex:none;">${escapeHtml(status.text)}</span>
  </button>
`;

const renderPasskeyPaneHtml = (pk, active) => `
  <section class="auth-cfg-pane" data-provider-pane="passkey" ${active ? "" : "hidden"}>
    <div class="auth-cfg-head">
      <div style="min-width:0;flex:1;">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <strong style="font-size:0.98rem;">通行密钥（Passkey / WebAuthn 生物识别）</strong>
          <span class="qs-tag ${pk.enabled ? "qs-tag--ok" : ""}">${pk.enabled ? "已开启" : "已关闭"}</span>
        </div>
        <div class="muted-text" style="font-size:0.78rem;margin-top:4px;">零第三方依赖，支持指纹、面容与安全密钥一键免密登录（公网部署需 HTTPS，本地 localhost 可直接体验）。</div>
      </div>
      <div class="auth-cfg-head-actions">
        ${renderSwitchHtml({ checked: Boolean(pk.enabled), label: "启用", size: "sm", attrs: 'id="cfg-pk-enabled"' })}
      </div>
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
        <span>单账号最多绑定设备数（默认 3，填 0 不限）</span>
        <input id="cfg-pk-max" type="number" min="0" max="20" value="${Number(pk.maxPerUser ?? 3)}">
      </label>
    </div>
    <div class="auth-cfg-foot">
      <span class="muted-text" style="font-size:0.75rem;">修改后点击右侧保存，前台登录弹窗即时生效。</span>
      <div class="row-gap" style="gap:8px;">
        <span class="qs-tag qs-tag--warn js-auth-dirty" hidden>有未保存更改</span>
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-sec-auth-save">保存全部配置</button>
      </div>
    </div>
  </section>
`;

const renderOAuthPaneHtml = (meta, cfg = {}, callbackUrl = "", active = false) => {
  const id = meta.id;
  const lockedBadge = cfg.envLocked ? '<span class="qs-tag qs-tag--warn">环境变量接管</span>' : "";
  const status = getProviderStatus(id, { oauth: { [id]: cfg } });
  const extraFields = id === "microsoft"
    ? `<label class="auth-cfg-field"><span>Tenant（租户）</span><input data-oa="${id}" data-key="tenant" value="${escapeHtml(cfg.tenant || "common")}" placeholder="common / consumers / 组织租户ID"></label>`
    : (id === "oidc" ? `
      <label class="auth-cfg-field"><span>登录按钮名称</span><input data-oa="oidc" data-key="displayName" value="${escapeHtml(cfg.displayName || "企业 / 校园 SSO")}" placeholder="如 校园统一认证"></label>
      <label class="auth-cfg-field"><span>Scopes</span><input data-oa="oidc" data-key="scopes" value="${escapeHtml(cfg.scopes || "openid profile email")}" placeholder="openid profile email"></label>
      <label class="auth-cfg-field auth-cfg-field--full"><span>Issuer 基础地址（支持自动发现 .well-known/openid-configuration）</span><input data-oa="oidc" data-key="issuer" value="${escapeHtml(cfg.issuer || "")}" placeholder="https://sso.example.com"></label>
      <label class="auth-cfg-field"><span>Authorization URL（可选，覆盖自动发现）</span><input data-oa="oidc" data-key="authorizationUrl" value="${escapeHtml(cfg.authorizationUrl || "")}" placeholder="留空则由 Issuer 自动发现"></label>
      <label class="auth-cfg-field"><span>Token URL（可选）</span><input data-oa="oidc" data-key="tokenUrl" value="${escapeHtml(cfg.tokenUrl || "")}" placeholder="留空则由 Issuer 自动发现"></label>
      <label class="auth-cfg-field auth-cfg-field--full"><span>UserInfo URL（可选）</span><input data-oa="oidc" data-key="userInfoUrl" value="${escapeHtml(cfg.userInfoUrl || "")}" placeholder="留空则由 Issuer 自动发现"></label>
    ` : "");

  return `
    <section class="auth-cfg-pane" data-provider-pane="${escapeHtml(id)}" ${active ? "" : "hidden"}>
      <div class="auth-cfg-head">
        <div style="min-width:0;flex:1;">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong style="font-size:0.98rem;">${escapeHtml(meta.title)}</strong>
            <span class="qs-tag ${status.cls}">${escapeHtml(status.text)}</span>
            ${lockedBadge}
            ${meta.docUrl ? `<a class="muted-text" style="font-size:0.75rem;" href="${escapeHtml(meta.docUrl)}" target="_blank" rel="noopener noreferrer">开放平台后台 ↗</a>` : ""}
          </div>
          <div class="muted-text" style="font-size:0.78rem;margin-top:4px;">${escapeHtml(meta.hint)}</div>
        </div>
        <div class="auth-cfg-head-actions">
          ${renderSwitchHtml({ checked: Boolean(cfg.enabled), label: "启用", size: "sm", attrs: `data-oa="${escapeHtml(id)}" data-key="enabled"` })}
        </div>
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
      <div class="auth-cfg-foot">
        <div>
          ${cfg.hasSecret && !cfg.envLocked ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-clear-secret" data-oa="${escapeHtml(id)}">清空已保存密钥</button>` : '<span class="muted-text" style="font-size:0.75rem;">密钥采用独立主密钥 AES-256-GCM 加密存库。</span>'}
        </div>
        <div class="row-gap" style="gap:8px;">
          <span class="qs-tag qs-tag--warn js-auth-dirty" hidden>有未保存更改</span>
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-sec-auth-save">保存全部配置</button>
        </div>
      </div>
    </section>
  `;
};

const renderPanelHtml = (config, callbacks, activeId) => {
  const pk = config.passkey || { enabled: true, rpName: "QuizSprint", rpId: "" };
  const navHtml = [
    renderNavItemHtml("passkey", "通行密钥（Passkey）", "指纹 / 面容 / 安全密钥", getProviderStatus("passkey", config), activeId === "passkey"),
    ...OAUTH_META.map((m) => renderNavItemHtml(m.id, m.title, m.shortDesc, getProviderStatus(m.id, config), activeId === m.id))
  ].join("");

  return `
    <div class="auth-cfg-split">
      <aside class="auth-cfg-nav" aria-label="登录渠道列表">
        <div class="auth-cfg-nav-title">认证渠道（5）</div>
        ${navHtml}
        <div class="auth-cfg-nav-foot">第三方应用密钥均采用独立主密钥 AES-256-GCM 加密存库，不会以明文回传前端；保存后即时生效。</div>
      </aside>
      <div class="auth-cfg-detail">
        ${renderPasskeyPaneHtml(pk, activeId === "passkey")}
        ${OAUTH_META.map((m) => renderOAuthPaneHtml(m, config.oauth?.[m.id] || {}, callbacks[m.id] || "", activeId === m.id)).join("")}
      </div>
      <aside class="auth-cfg-aside" aria-label="前台预览与接入自检">
        <div class="auth-cfg-side-card">
          <div class="auth-cfg-side-title"><span>前台登录弹窗预览</span><span class="muted-text" style="font-size:0.7rem;font-weight:400;">实时联动</span></div>
          <div id="auth-preview-box" class="auth-preview-mock"></div>
        </div>
        <div class="auth-cfg-side-card">
          <div class="auth-cfg-side-title"><span id="auth-check-title">当前渠道接入自检</span></div>
          <ul id="auth-checklist-box" class="auth-check-list"></ul>
        </div>
      </aside>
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
  let activeId = "passkey";
  let loadedConfig = {};

  const updateAside = () => {
    const previewEl = container.querySelector("#auth-preview-box");
    const checkEl = container.querySelector("#auth-checklist-box");
    const checkTitleEl = container.querySelector("#auth-check-title");
    if (!previewEl || !checkEl) return;
    const draft = collectPayload(container, clearedSecrets);
    const readyOAuth = [];
    const pendingOAuth = [];
    for (const meta of OAUTH_META) {
      const d = draft.oauth[meta.id] || {};
      if (!d.enabled) continue;
      const saved = loadedConfig.oauth?.[meta.id] || {};
      const hasSec = Boolean(d.clientSecret || (saved.hasSecret && !d.clearSecret));
      const hasId = Boolean(d.clientId || (saved.envLocked && saved.clientId));
      const name = meta.id === "oidc" ? (d.displayName || "企业 / 校园 SSO") : meta.title.split("（")[0];
      if (hasId && hasSec) readyOAuth.push({ id: meta.id, name });
      else pendingOAuth.push(name);
    }
    const hasAlt = draft.passkey.enabled || readyOAuth.length > 0;
    previewEl.innerHTML = `
      <button type="button" class="qs-btn qs-btn--primary auth-preview-login-btn" tabindex="-1">登录</button>
      ${hasAlt ? `
        <div class="auth-alt-divider"><span>其他快捷登录方式</span></div>
        ${draft.passkey.enabled ? `<button type="button" class="qs-btn qs-btn--secondary auth-passkey-btn js-preview-pick" data-pick="passkey">${iconSvg("key", 15)}<span>通行密钥（指纹 / 面容）登录</span></button>` : ""}
        ${readyOAuth.length ? `<div class="auth-oauth-grid">${renderOAuthButtonsHtml(readyOAuth)}</div>` : ""}
      ` : '<div class="muted-text" style="font-size:0.74rem;text-align:center;padding:10px 0 2px;">当前仅开放账号密码登录</div>'}
      ${pendingOAuth.length ? `<div class="auth-preview-warn">待补全配置（暂不在登录弹窗展示）：${escapeHtml(pendingOAuth.join("、"))}</div>` : ""}
    `;
    previewEl.querySelectorAll(".js-preview-pick, .js-oauth-login").forEach((btn) => {
      btn.addEventListener("click", () => switchProvider(btn.dataset.pick || btn.dataset.provider));
    });

    const checks = [];
    if (activeId === "passkey") {
      if (checkTitleEl) checkTitleEl.textContent = "通行密钥 · 接入自检";
      const secureEnv = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
      checks.push({ ok: secureEnv, warn: !secureEnv, text: secureEnv ? `当前环境（${location.hostname}）支持 WebAuthn` : "公网 HTTP 不可用，正式部署需启用 HTTPS" });
      checks.push({ ok: draft.passkey.enabled, text: draft.passkey.enabled ? "已开启通行密钥免密登录" : "未开启（学员无法绑定或使用通行密钥）" });
      checks.push({ ok: true, text: draft.passkey.rpId ? `RP ID 已绑定域名：${draft.passkey.rpId}` : `RP ID 自动跟随当前访问域名（${location.hostname}）` });
      checks.push({ ok: true, text: draft.passkey.maxPerUser > 0 ? `单账号最多绑定 ${draft.passkey.maxPerUser} 台设备` : "单账号绑定设备数不限" });
    } else {
      const meta = OAUTH_META.find((m) => m.id === activeId);
      const d = draft.oauth[activeId] || {};
      const saved = loadedConfig.oauth?.[activeId] || {};
      const hasId = Boolean(d.clientId || (saved.envLocked && saved.clientId));
      const hasSec = Boolean(d.clientSecret || (saved.hasSecret && !d.clearSecret));
      if (checkTitleEl) checkTitleEl.textContent = `${meta?.title.split("（")[0] || activeId} · 接入自检`;
      checks.push({ ok: Boolean(d.enabled), text: d.enabled ? "渠道开关已开启" : "渠道未启用（保存后不会出现在登录弹窗）" });
      checks.push({ ok: hasId, warn: d.enabled && !hasId, text: hasId ? "Client ID / App ID 已填写" : "尚未填写 Client ID / App ID" });
      checks.push({
        ok: hasSec,
        warn: d.enabled && !hasSec,
        text: d.clearSecret ? "已标记清空密钥（保存后将失效）" : (d.clientSecret ? "已输入新密钥（保存后加密入库）" : (saved.hasSecret ? "应用密钥已加密保存" : "尚未配置应用密钥"))
      });
      if (activeId === "oidc") {
        const hasEndpoint = Boolean(d.issuer || (d.authorizationUrl && d.tokenUrl));
        checks.push({ ok: hasEndpoint, warn: d.enabled && !hasEndpoint, text: d.issuer ? "已填写 Issuer（自动发现标准端点）" : (hasEndpoint ? "已手动配置授权与令牌端点" : "请填写 Issuer 或手动配置端点地址") });
      }
      checks.push({ ok: true, text: "请确保开放平台后台已登记左侧标准回调地址" });
    }
    checkEl.innerHTML = checks.map((c) => `<li class="auth-check-item ${c.ok ? "is-ok" : (c.warn ? "is-warn" : "")}"><span class="auth-check-dot"></span><span>${escapeHtml(c.text)}</span></li>`).join("");
  };

  const switchProvider = (id) => {
    activeId = id || "passkey";
    container.querySelectorAll(".js-auth-nav").forEach((b) => b.classList.toggle("is-active", b.dataset.provider === activeId));
    container.querySelectorAll(".auth-cfg-pane").forEach((p) => { p.hidden = p.dataset.providerPane !== activeId; });
    updateAside();
  };

  const renderAll = (config, callbacks) => {
    clearedSecrets.clear();
    loadedConfig = config || {};
    container.innerHTML = renderPanelHtml(loadedConfig, callbacks || {}, activeId);
    bindEvents();
    updateAside();
  };

  const load = async () => {
    try {
      const res = await apiRequest("/api/admin/auth-methods", { fresh: true, signal });
      if (signal.aborted) return;
      renderAll(res.config, res.callbacks);
    } catch (err) {
      if (!signal.aborted) container.innerHTML = `<div class="muted-text" style="padding:18px;">加载失败：${escapeHtml(err.message)}</div>`;
    }
  };

  const markDirty = (dirty = true) => {
    container.querySelectorAll(".js-auth-dirty").forEach((el) => { el.hidden = !dirty; });
  };

  const bindEvents = () => {
    container.querySelectorAll(".js-auth-nav").forEach((btn) => {
      btn.addEventListener("click", () => switchProvider(btn.dataset.provider), { signal });
    });

    container.querySelectorAll(".auth-cfg-detail input").forEach((inp) => {
      inp.addEventListener("input", () => { markDirty(true); updateAside(); }, { signal });
      inp.addEventListener("change", () => { markDirty(true); updateAside(); }, { signal });
    });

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
        if (clearedSecrets.has(id)) {
          clearedSecrets.delete(id);
          btn.textContent = "清空已保存密钥";
          btn.classList.remove("qs-btn--secondary");
          btn.classList.add("qs-btn--danger-ghost");
          updateAside();
          showToast("已撤销清空密钥", "ok");
          return;
        }
        clearedSecrets.add(id);
        btn.textContent = "撤销清空密钥";
        btn.classList.remove("qs-btn--danger-ghost");
        btn.classList.add("qs-btn--secondary");
        markDirty(true);
        updateAside();
        showToast("已标记清空密钥，保存后生效（可再次点击撤销）", "ok");
      }, { signal });
    });

    container.querySelectorAll(".js-sec-auth-save").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const allBtns = [...container.querySelectorAll(".js-sec-auth-save")];
        if (allBtns.some((b) => b.disabled)) return;
        allBtns.forEach((b) => { b.disabled = true; });
        try {
          const payload = collectPayload(container, clearedSecrets);
          const res = await apiRequest("/api/admin/auth-methods", {
            method: "PUT",
            body: JSON.stringify(payload),
            signal
          });
          if (signal.aborted) return;
          const pub = await apiRequest("/api/auth/providers", { fresh: true, signal }).catch(() => null);
          if (pub && appState.siteInfo) appState.siteInfo.authProviders = { passkey: Boolean(pub.passkey), oauth: pub.oauth || [] };
          showToast("登录方式配置已保存并生效", "ok");
          renderAll(res.config, res.callbacks);
        } catch (err) {
          if (!signal.aborted) showToast(err.message || "保存失败", "bad");
        } finally {
          allBtns.forEach((b) => { b.disabled = false; });
        }
      }, { signal });
    });
  };

  await load();
};
