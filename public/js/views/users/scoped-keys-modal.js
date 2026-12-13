import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { mountOrgTreeMultiPicker } from "../../ui/org-picker.js";
import { openApiKeyLogsModal } from "./api-key-logs-modal.js";

const createModalBox = () => {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  const close = () => { document.removeEventListener("keydown", onEsc); backdrop.remove(); };
  const onEsc = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onEsc);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  document.body.appendChild(backdrop);
  return { backdrop, close };
};

const renderScopeCheckboxes = (scopes, selectedSet, tier) => {
  const grouped = new Map();
  for (const s of scopes) {
    if (tier === "org" && s.superOnly) continue;
    if (!grouped.has(s.group)) grouped.set(s.group, []);
    grouped.get(s.group).push(s);
  }
  return [...grouped.entries()].map(([grp, list]) => `
    <div style="margin-bottom:6px;">
      <div class="muted-text" style="font-size:0.74rem;font-weight:600;margin-bottom:4px;">${escapeHtml(grp)}</div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        ${list.map((s) => `
          <label class="sec-check-chip" title="${escapeHtml(s.desc)}" style="font-size:0.76rem;padding:3px 8px;">
            <input type="checkbox" class="js-sk-scope" value="${escapeHtml(s.id)}" ${selectedSet.has(s.id) ? "checked" : ""}>
            <span>${escapeHtml(s.label)}</span>
          </label>
        `).join("")}
      </div>
    </div>
  `).join("");
};

const renderKeysRows = (keys) => {
  if (!keys.length) {
    return '<tr><td colspan="6" class="muted-text" style="text-align:center;padding:16px;">尚未签发任何分层 API Key</td></tr>';
  }
  return keys.map((k) => {
    const tierCls = k.tier === "dev" ? "qs-tag--warn" : (k.tier === "user" ? "qs-tag--ok" : "");
    const statusHtml = k.expired
      ? '<span class="qs-tag qs-tag--bad">已过期</span>'
      : (k.enabled ? '<span class="qs-tag qs-tag--ok">启用中</span>' : '<span class="qs-tag">已停用</span>');
    const methodBadge = (k.allowedMethods || []).includes("*") ? "读写" : escapeHtml((k.allowedMethods || []).join("/"));
    const scopeSummary = k.tier === "org"
      ? `${(k.scopeLabels || []).slice(0, 2).map((l) => escapeHtml(l)).join("、") || "未绑定"}${k.scopeLabels?.length > 2 ? ` 等${k.scopeLabels.length}项` : ""}`
      : `${(k.scopes || []).slice(0, 3).map((s) => `<code>${escapeHtml(s)}</code>`).join(" ")}${k.scopes?.length > 3 ? ` +${k.scopes.length - 3}` : ""}`;
    return `
      <tr data-kid="${escapeHtml(k.id)}">
        <td>
          <strong>${escapeHtml(k.name)}</strong>
          <div class="row-gap" style="gap:4px;margin-top:2px;flex-wrap:wrap;">
            <span class="qs-tag ${tierCls}" style="font-size:0.7rem;">${escapeHtml(k.tierLabel || k.tier)}</span>
            <span class="qs-tag" style="font-size:0.7rem;">${methodBadge}</span>
            <code style="font-size:0.7rem;">${escapeHtml(k.keyPrefix)}…</code>
          </div>
        </td>
        <td style="font-size:0.76rem;">${scopeSummary}</td>
        <td style="font-size:0.74rem;" class="muted-text">${escapeHtml(k.expiresAt ? k.expiresAt.slice(0, 10) : "长期")}</td>
        <td style="font-size:0.74rem;" class="muted-text" title="最近路由：${escapeHtml(k.lastRoute || "-")}">命中 ${k.hitCount || 0}${k.deny403Count ? ` · <span style="color:var(--bad);">403:${k.deny403Count}</span>` : ""}</td>
        <td>${statusHtml}</td>
        <td>
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-sk-logs" title="查看该密钥的调用审计日志">日志</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-sk-toggle">${k.enabled ? "停用" : "启用"}</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-sk-rotate" title="签发新密钥，旧密钥宽限 10 分钟平滑过渡">轮换</button>
            <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-sk-del">吊销</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
};

/** 多层级分级 API Key 管理弹窗（支持研发协作 L1 / 组织分级 L2、预设模板、方法锁、TTL、IP 白名单、权限预览与平滑轮换） */
export const openScopedKeysModal = async (units = []) => {
  const { backdrop, close } = createModalBox();
  let orgUnits = units;
  let keys = [];
  let meta = { isSuperAdmin: false, tiers: [], scopes: [], presets: [] };
  let latestRawKey = "";
  let latestNote = "";
  let activeTier = "org";
  let activePresetId = "";
  let lastAutoName = "";
  let selectedScopes = new Set(["org:read", "users:read", "exams:read", "analytics:read"]);
  let methodLock = "all";
  let ttlDays = 30;
  let ipText = "";
  let previewHtml = "";
  let picker = null;

  const readCheckedScopes = () => [...backdrop.querySelectorAll(".js-sk-scope:checked")].map((el) => el.value);

  const renderRawBanner = () => {
    const slot = backdrop.querySelector("#sk-raw-slot");
    if (!slot) return;
    if (!latestRawKey) { slot.innerHTML = ""; return; }
    slot.innerHTML = `
      <div class="panel" style="padding:10px;border-color:var(--ok,#16a34a);background:var(--surface-soft);">
        <div style="font-size:0.8rem;font-weight:700;margin-bottom:4px;">${escapeHtml(latestNote || "新 Key 已签发（明文仅展示这一次，请立即复制保存）：")}</div>
        <div class="row-gap"><code id="sk-raw-val" style="flex:1;word-break:break-all;">${escapeHtml(latestRawKey)}</code><button type="button" id="sk-copy-raw" class="qs-btn qs-btn--primary qs-btn--sm">复制 Key</button></div>
      </div>`;
    slot.querySelector("#sk-copy-raw")?.addEventListener("click", async () => {
      await navigator.clipboard?.writeText(latestRawKey).catch(() => {});
      showToast("API Key 已复制", "ok");
    });
  };

  const syncPresetButtons = () => {
    backdrop.querySelectorAll(".js-sk-preset").forEach((btn) => {
      const on = btn.dataset.preset === activePresetId;
      btn.classList.toggle("qs-btn--soft", on);
      btn.classList.toggle("qs-btn--ghost", !on);
    });
  };

  const renderScopesArea = () => {
    const scopeSlot = backdrop.querySelector("#sk-scopes-slot");
    if (scopeSlot) scopeSlot.innerHTML = renderScopeCheckboxes(meta.scopes || [], selectedScopes, activeTier);
    const orgWrap = backdrop.querySelector("#sk-org-wrap");
    const isDev = activeTier === "dev";
    if (orgWrap) orgWrap.hidden = isDev;
    if (!isDev && !picker) {
      const orgHost = backdrop.querySelector("#sk-org-picker");
      if (orgHost) picker = mountOrgTreeMultiPicker(orgHost, orgUnits, { onlyManageable: !meta.isSuperAdmin });
    }
  };

  const renderPreviewBox = () => {
    const box = backdrop.querySelector("#sk-preview-box");
    if (!box) return;
    box.hidden = !previewHtml;
    box.innerHTML = previewHtml;
  };

  const renderTableRows = () => {
    const tbody = backdrop.querySelector("#sk-tbody");
    if (tbody) tbody.innerHTML = renderKeysRows(keys);
  };

  const mountShell = () => {
    const isDev = activeTier === "dev";
    backdrop.innerHTML = `
      <div class="modal-card modal-shell" style="max-width:860px;max-height:90vh;display:flex;flex-direction:column;">
        <div class="modal-head">
          <h3>分层 API Key 管理${meta.isSuperAdmin ? "（研发协作 / 组织分级）" : "（管辖组织范围 · 单调衰减）"}</h3>
          <div class="row-gap" style="gap:6px;">
            <button type="button" class="qs-btn qs-btn--soft qs-btn--sm" id="sk-open-logs">调用日志</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="sk-close">关闭</button>
          </div>
        </div>
        <div class="modal-body stack-form" style="overflow:auto;flex:1;">
          <div class="muted-text" style="font-size:0.78rem;">
            通过 <code>X-API-Key</code> 或 <code>Authorization: Bearer</code> 调用；禁止任何 API Key 访问考场、认证/2FA、风控与密钥管理接口，连续 403 越权探测将自动冻结告警。
          </div>
          <div id="sk-raw-slot"></div>

          <div class="panel" style="padding:12px;">
            <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:10px;">
              <span class="muted-text" style="font-size:0.76rem;font-weight:600;margin-right:2px;">快速预设：</span>
              ${(meta.presets || []).map((p) => `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-sk-preset" style="height:auto;padding:4px 10px;line-height:1.35;" data-preset="${escapeHtml(p.id)}" title="${escapeHtml(p.desc)}">${escapeHtml(p.name)}</button>`).join("")}
            </div>
            <div class="row-gap" style="gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              ${meta.tiers.length > 1 ? `
                <select id="sk-tier" style="width:150px;">
                  ${meta.tiers.map((t) => `<option value="${escapeHtml(t.id)}" ${t.id === activeTier ? "selected" : ""}>${escapeHtml(t.label)}</option>`).join("")}
                </select>` : ""}
              <input id="sk-new-name" type="text" placeholder="备注名，如：家用Mac本地直连 / 计科教务同步" style="flex:1;min-width:180px;">
              <select id="sk-method-lock" style="width:130px;">
                <option value="all" ${methodLock === "all" ? "selected" : ""}>按能力读写</option>
                <option value="get" ${methodLock === "get" ? "selected" : ""}>锁死仅 GET</option>
              </select>
              <select id="sk-ttl" style="width:110px;">
                <option value="7" ${ttlDays === 7 ? "selected" : ""}>7 天有效</option>
                <option value="30" ${ttlDays === 30 ? "selected" : ""}>30 天有效</option>
                <option value="90" ${ttlDays === 90 ? "selected" : ""}>90 天有效</option>
                <option value="0" ${ttlDays === 0 ? "selected" : ""}>长期有效</option>
              </select>
            </div>
            <div id="sk-scopes-slot" style="margin-bottom:8px;"></div>
            <div id="sk-org-wrap" ${isDev ? "hidden" : ""} style="margin-bottom:8px;"><div id="sk-org-picker"></div></div>
            <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
              <input id="sk-ip-allow" type="text" value="${escapeHtml(ipText)}" placeholder="可选 IP / CIDR 白名单（逗号分隔，留空不限）" style="flex:1;min-width:200px;font-size:0.78rem;">
              <button type="button" id="sk-preview-btn" class="qs-btn qs-btn--secondary qs-btn--sm">预览命中路由</button>
              <button type="button" id="sk-create-btn" class="qs-btn qs-btn--primary qs-btn--sm">签发新 Key</button>
            </div>
            <div id="sk-preview-box" hidden style="margin-top:8px;padding:8px 10px;border-radius:var(--r-sm);background:var(--surface-2);font-size:0.76rem;"></div>
          </div>

          <div class="table-wrap" style="max-height:280px;">
            <table class="data-table mobile-card-table" style="margin-top:0;">
              <thead><tr><th>名称 / 层级</th><th>授权范围 / 能力</th><th>到期</th><th>调用 / 拦截</th><th>状态</th><th>操作</th></tr></thead>
              <tbody id="sk-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>`;

    picker = null;
    renderRawBanner();
    syncPresetButtons();
    renderScopesArea();
    renderPreviewBox();
    renderTableRows();

    backdrop.querySelector("#sk-close").addEventListener("click", close);
    backdrop.querySelector("#sk-open-logs")?.addEventListener("click", () => openApiKeyLogsModal());
    backdrop.querySelector("#sk-tier")?.addEventListener("change", (e) => {
      activeTier = e.target.value;
      activePresetId = "";
      previewHtml = "";
      syncPresetButtons();
      renderScopesArea();
      renderPreviewBox();
    });
    backdrop.querySelector("#sk-method-lock")?.addEventListener("change", (e) => { methodLock = e.target.value; activePresetId = ""; syncPresetButtons(); });
    backdrop.querySelector("#sk-ttl")?.addEventListener("change", (e) => { ttlDays = Number(e.target.value || 0); });
    backdrop.querySelector("#sk-ip-allow")?.addEventListener("input", (e) => { ipText = e.target.value; });

    backdrop.querySelectorAll(".js-sk-preset").forEach((btn) => btn.addEventListener("click", () => {
      const p = (meta.presets || []).find((x) => x.id === btn.dataset.preset);
      if (!p) return;
      activePresetId = p.id;
      activeTier = p.tier;
      selectedScopes = new Set(p.scopes || []);
      methodLock = (p.allowedMethods || []).includes("*") ? "all" : "get";
      ttlDays = Number(p.ttlDays || 30);
      previewHtml = "";
      const tierSel = backdrop.querySelector("#sk-tier");
      if (tierSel) tierSel.value = activeTier;
      const mSel = backdrop.querySelector("#sk-method-lock");
      if (mSel) mSel.value = methodLock;
      const ttlSel = backdrop.querySelector("#sk-ttl");
      if (ttlSel) ttlSel.value = String(ttlDays);
      const nameInput = backdrop.querySelector("#sk-new-name");
      if (nameInput && (!nameInput.value.trim() || nameInput.value.trim() === lastAutoName)) {
        nameInput.value = p.name;
        lastAutoName = p.name;
      }
      syncPresetButtons();
      renderScopesArea();
      renderPreviewBox();
    }));

    backdrop.querySelector("#sk-preview-btn")?.addEventListener("click", async () => {
      selectedScopes = new Set(readCheckedScopes());
      try {
        const res = await apiRequest("/api/admin/scoped-keys/preview", {
          method: "POST",
          body: JSON.stringify({ tier: activeTier, scopes: [...selectedScopes], allowedMethods: methodLock === "get" ? ["GET", "HEAD"] : ["*"] })
        });
        const sample = (res.routes || []).slice(0, 10).map((r) => `<code>${escapeHtml(r.method)} ${escapeHtml(r.path)}</code>`).join(" · ");
        previewHtml = `<strong>精确命中 ${res.allowedCount} / ${res.totalCount} 条接口</strong>（已拦截 ${res.blockedCount} 条含考场/安全/越权路由）<div style="margin-top:4px;line-height:1.7;">${sample}${res.allowedCount > 10 ? ` 等共 ${res.allowedCount} 条` : ""}</div>`;
        renderPreviewBox();
      } catch (err) { showToast(err.message, "bad"); }
    });

    backdrop.querySelector("#sk-create-btn")?.addEventListener("click", async () => {
      const name = backdrop.querySelector("#sk-new-name")?.value.trim();
      const scopes = readCheckedScopes();
      const scopeOrgIds = activeTier === "dev" ? [] : (picker ? picker.getSelectedIds() : []);
      if (!name) return showToast("请输入密钥备注名称", "bad");
      if (!scopes.length) return showToast("请至少勾选 1 项能力权限", "bad");
      if (activeTier !== "dev" && !scopeOrgIds.length) return showToast("请至少勾选 1 个授权组织节点", "bad");
      try {
        const res = await apiRequest("/api/admin/scoped-keys", {
          method: "POST",
          body: JSON.stringify({
            name,
            tier: activeTier,
            scopes,
            scopeOrgIds,
            allowedMethods: methodLock === "get" ? ["GET", "HEAD"] : ["*"],
            ttlDays,
            ipAllowlist: ipText
          })
        });
        latestRawKey = res.rawKey || "";
        latestNote = `新密钥「${res.key?.name || name}」已签发（明文仅展示这一次，请立即复制保存）：`;
        previewHtml = "";
        showToast("已签发分层 API Key", "ok");
        await refreshKeysOnly();
      } catch (err) { showToast(err.message, "bad"); }
    });

    backdrop.querySelector("#sk-tbody")?.addEventListener("click", async (e) => {
      const id = e.target.closest("tr")?.dataset.kid;
      const item = keys.find((k) => k.id === id);
      if (!item) return;
      if (e.target.closest(".js-sk-logs")) {
        openApiKeyLogsModal({ keyId: item.id, keyName: item.name });
      } else if (e.target.closest(".js-sk-toggle")) {
        try {
          await apiRequest(`/api/admin/scoped-keys/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ enabled: !item.enabled }) });
          showToast(item.enabled ? "已停用密钥" : "已启用密钥", "ok");
          await refreshKeysOnly();
        } catch (err) { showToast(err.message, "bad"); }
      } else if (e.target.closest(".js-sk-rotate")) {
        const ok = await openConfirmDialog({
          title: `平滑轮换密钥「${item.name}」`,
          message: "将立即签发新密钥，旧密钥保留 10 分钟宽限期以便无缝切换，宽限期后旧密钥自动失效。继续？",
          confirmText: "确认轮换"
        });
        if (!ok) return;
        try {
          const res = await apiRequest(`/api/admin/scoped-keys/${encodeURIComponent(id)}/rotate`, { method: "POST", body: JSON.stringify({ graceMinutes: 10 }) });
          latestRawKey = res.rawKey || "";
          latestNote = `密钥「${item.name}」已轮换（旧密钥宽限至 ${res.graceUntil || "立即失效"}，新明文仅展示一次）：`;
          showToast("密钥已轮换", "ok");
          await refreshKeysOnly();
        } catch (err) { showToast(err.message, "bad"); }
      } else if (e.target.closest(".js-sk-del")) {
        const ok = await openConfirmDialog({
          title: `吊销密钥「${item.name}」`,
          message: "吊销后使用该 Key 的脚本将立即返回 401，确定继续吗？",
          confirmText: "吊销",
          danger: true
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/admin/scoped-keys/${encodeURIComponent(id)}`, { method: "DELETE" });
          showToast("密钥已吊销", "ok");
          await refreshKeysOnly();
        } catch (err) { showToast(err.message, "bad"); }
      }
    });
  };

  const refreshKeysOnly = async () => {
    const kRes = await apiRequest("/api/admin/scoped-keys", { fresh: true });
    keys = kRes.keys || [];
    renderRawBanner();
    renderPreviewBox();
    renderTableRows();
  };

  try {
    const [mRes, kRes, oRes] = await Promise.all([
      apiRequest("/api/admin/scoped-keys/meta", { fresh: true }),
      apiRequest("/api/admin/scoped-keys", { fresh: true }),
      orgUnits.length ? Promise.resolve({ units: orgUnits }) : apiRequest("/api/admin/orgs", { fresh: true }).catch(() => ({ units: [] }))
    ]);
    meta = mRes || meta;
    keys = kRes.keys || [];
    orgUnits = oRes.units || orgUnits;
    if (!meta.tiers.some((t) => t.id === activeTier)) activeTier = meta.tiers[0]?.id || "org";
    mountShell();
  } catch (err) {
    showToast(err.message, "bad");
    close();
  }
};
