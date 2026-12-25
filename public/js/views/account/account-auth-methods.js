/**
 * 个人中心 → 账号安全：通行密钥（Passkey）与第三方 OAuth 绑定管理模块。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import {
  isPasskeySupported,
  runPasskeyRegister,
  startOAuthRedirect
} from "../../features/shell/auth-methods-client.js";
import { iconSvg } from "../../ui/icons.js";
import { openConfirmDialog, openFormDialog } from "../../ui/index.js";

const fmtShort = (ts) => (ts ? (formatShanghaiDateTime(ts) || "").slice(0, 16) : "尚未使用");

const defaultDeviceLabel = () => {
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad/i.test(ua)) return "iPhone / iPad 面容";
  if (/Macintosh|Mac OS/i.test(ua)) return "Mac 触控 ID";
  if (/Windows/i.test(ua)) return "Windows Hello";
  if (/Android/i.test(ua)) return "Android 生物识别";
  return "本机通行密钥";
};

const renderPasskeysHtml = (passkeys, supported, maxPerUser = 3) => {
  const limit = Number.isFinite(Number(maxPerUser)) ? Number(maxPerUser) : 3;
  const reached = limit > 0 && passkeys.length >= limit;
  const quotaTag = limit > 0
    ? `<span class="qs-tag ${reached ? "qs-tag--warn" : ""}">${passkeys.length} / ${limit} 台</span>`
    : `<span class="qs-tag">${passkeys.length} 台（不限）</span>`;
  const listHtml = passkeys.length
    ? `<div class="acct-oa-grid">${passkeys.map((k) => `
        <div class="auth-bind-item">
          <div class="auth-bind-main">
            <strong>${escapeHtml(k.name || "通行密钥")}</strong>
            <span class="muted-text">添加 ${escapeHtml(fmtShort(k.createdAt))} · 最近：${escapeHtml(fmtShort(k.lastUsedAt))}</span>
          </div>
          <div class="row-gap" style="gap:6px;flex:none;">
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-pk-rename" data-id="${escapeHtml(k.id)}" data-name="${escapeHtml(k.name || "")}">重命名</button>
            <button type="button" class="qs-btn qs-btn--sm acct-danger-btn js-pk-del" data-id="${escapeHtml(k.id)}" data-name="${escapeHtml(k.name || "通行密钥")}">删除</button>
          </div>
        </div>
      `).join("")}</div>`
    : `<div class="muted-text" style="font-size:0.8125rem;padding:12px 18px;">尚未绑定通行密钥；绑定后可直接使用指纹、面容或安全密钥一键免密登录。</div>`;

  const tipHtml = !supported
    ? `<div class="muted-text" style="font-size:0.75rem;margin-top:6px;">当前环境不支持通行密钥（需现代浏览器且使用 HTTPS 或 localhost 访问）。</div>`
    : (reached ? `<div class="muted-text" style="font-size:0.75rem;padding:8px 18px 12px;">已达当前上限（最多 ${limit} 台设备）；如需绑定新设备，请先删除旧设备或联系管理员在安全中心解除限制。</div>` : "");

  return `
    <div class="acct-sec-head">
      <div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <span class="acct-group-lbl">${iconSvg("key", 14)}<span>通行密钥（Passkey / 生物识别）</span></span>
          ${quotaTag}
        </div>
        <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">${limit > 0 ? `默认最多绑定 ${limit} 台设备` : "管理员已解除数量限制"}，验证通过后自动免输用户名、密码与 2FA 动态码</div>
      </div>
      <button type="button" id="acct-pk-add" class="qs-btn qs-btn--secondary qs-btn--sm" ${supported && !reached ? "" : "disabled"}>${reached ? `已达上限 (${limit}/${limit})` : "添加通行密钥"}</button>
    </div>
    ${listHtml}${tipHtml}
  `;
};

const renderOAuthBindingsHtml = (providers, bindings) => {
  const bindMap = new Map(bindings.map((b) => [b.provider, b]));
  const knownIds = new Set(providers.map((p) => p.id));
  const extraBound = bindings.filter((b) => !knownIds.has(b.provider)).map((b) => ({
    id: b.provider, name: b.providerLabel || b.provider, disabledProvider: true
  }));
  const merged = [...providers, ...extraBound];

  if (!merged.length) {
    return `
      <div class="acct-sec-head">
        <div>
          <span class="acct-group-lbl">${iconSvg("link", 14)}<span>第三方账号绑定</span></span>
          <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">管理员暂未开启任何第三方 OAuth 登录方式</div>
        </div>
      </div>
    `;
  }

  return `
    <div class="acct-sec-head">
      <div>
        <span class="acct-group-lbl">${iconSvg("link", 14)}<span>第三方账号绑定</span></span>
        <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">绑定后可直接用第三方账号快捷登录本站（至少需保留一种有效登录方式）</div>
      </div>
    </div>
    <div class="acct-oa-grid">
      ${merged.map((p) => {
        const b = bindMap.get(p.id);
        const detail = b
          ? `已绑定：${escapeHtml(b.providerName || b.providerUsername || b.providerEmail || b.providerUid)} · 最近登录：${escapeHtml(fmtShort(b.lastUsedAt))}`
          : `绑定后可一键使用 ${escapeHtml(p.name)} 快捷登录，减少输密码操作`;
        const actionBtn = b
          ? `<button type="button" class="qs-btn qs-btn--sm acct-danger-btn js-oa-unbind" data-provider="${escapeHtml(p.id)}" data-name="${escapeHtml(p.name)}">解绑</button>`
          : `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-oa-bind" data-provider="${escapeHtml(p.id)}">立即绑定</button>`;
        return `
          <div class="auth-bind-item">
            <div class="auth-bind-main">
              <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                <strong>${escapeHtml(p.name)}</strong>
                ${b ? '<span class="qs-tag qs-tag--ok">已绑定</span>' : '<span class="qs-tag">未绑定</span>'}
              </div>
              <span class="muted-text">${detail}</span>
            </div>
            <div>${actionBtn}</div>
          </div>
        `;
      }).join("")}
    </div>
  `;
};

export const mountAccountAuthMethodsSection = async (container, signal, onChanged) => {
  const pkSlot = container.querySelector("#acct-passkey-section");
  const oaSlot = container.querySelector("#acct-oauth-section");
  if (!pkSlot || !oaSlot) return;

  const supported = isPasskeySupported();

  const reload = async () => {
    try {
      const [pkRes, oaRes] = await Promise.all([
        apiRequest("/api/user/passkeys", { fresh: true }),
        apiRequest("/api/user/oauth-bindings", { fresh: true })
      ]);
      if (signal.aborted) return;
      pkSlot.innerHTML = renderPasskeysHtml(pkRes.passkeys || [], supported, pkRes.maxPerUser ?? 3);
      oaSlot.innerHTML = renderOAuthBindingsHtml(oaRes.providers || [], oaRes.bindings || []);
      bindEvents();
      onChanged?.();
    } catch {
      if (!signal.aborted) {
        pkSlot.innerHTML = '<span class="muted-text" style="font-size:0.8125rem;">通行密钥信息加载失败</span>';
      }
    }
  };

  const bindEvents = () => {
    pkSlot.querySelector("#acct-pk-add")?.addEventListener("click", async () => {
      const form = await openFormDialog({
        title: "添加通行密钥（生物识别）",
        description: "为这台设备起一个易辨识的名称，提交后将唤起系统的指纹 / 面容 / 安全密钥确认：",
        fields: [{ name: "name", label: "设备备注名称", value: defaultDeviceLabel(), placeholder: "如 MacBook 指纹、iPhone 面容", required: true }],
        submitText: "继续并验证本机"
      });
      if (!form?.name || signal.aborted) return;
      try {
        await runPasskeyRegister(form.name.trim());
        if (signal.aborted) return;
        showToast("通行密钥绑定成功", "ok");
        await reload();
      } catch (err) {
        if (!signal.aborted) showToast(err.message || "通行密钥绑定失败", "bad");
      }
    }, { signal });

    pkSlot.querySelectorAll(".js-pk-rename").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const form = await openFormDialog({
          title: "重命名通行密钥",
          fields: [{ name: "name", label: "新名称", value: btn.dataset.name || "", required: true }],
          submitText: "保存"
        });
        if (!form?.name || signal.aborted) return;
        try {
          await apiRequest(`/api/user/passkeys/${encodeURIComponent(btn.dataset.id)}`, {
            method: "PATCH",
            body: JSON.stringify({ name: form.name.trim() })
          });
          if (signal.aborted) return;
          showToast("名称已更新", "ok");
          await reload();
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });
    });

    pkSlot.querySelectorAll(".js-pk-del").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await openConfirmDialog({
          title: "删除通行密钥",
          message: `确定删除「${btn.dataset.name}」吗？删除后该设备将无法使用此通行密钥免密登录。`,
          confirmText: "确认删除",
          danger: true
        });
        if (!ok || signal.aborted) return;
        try {
          await apiRequest(`/api/user/passkeys/${encodeURIComponent(btn.dataset.id)}`, { method: "DELETE" });
          if (signal.aborted) return;
          showToast("已删除通行密钥", "ok");
          await reload();
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });
    });

    oaSlot.querySelectorAll(".js-oa-bind").forEach((btn) => {
      btn.addEventListener("click", () => startOAuthRedirect(btn.dataset.provider, "bind"), { signal });
    });

    oaSlot.querySelectorAll(".js-oa-unbind").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await openConfirmDialog({
          title: `解绑 ${btn.dataset.name}`,
          message: `确定解除当前账号与 ${btn.dataset.name} 的绑定吗？解绑后将无法再通过该方式登录。`,
          confirmText: "确认解绑",
          danger: true
        });
        if (!ok || signal.aborted) return;
        try {
          await apiRequest(`/api/user/oauth-bindings/${encodeURIComponent(btn.dataset.provider)}`, { method: "DELETE" });
          if (signal.aborted) return;
          showToast(`已解绑 ${btn.dataset.name}`, "ok");
          await reload();
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });
    });
  };

  await reload();
};
