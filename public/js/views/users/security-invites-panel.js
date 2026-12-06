import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime, shanghaiWallToIso } from "../../core/shanghai-time.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { buildOrgSelectOptionsHtml, fetchOrgsTree } from "../../ui/org-picker.js";

const renderInviteRowsHtml = (invites) => {
  if (!invites.length) return '<tr><td colspan="6" class="muted-text" style="text-align:center;padding:24px;">暂无多邀请码，可在上方创建按班级绑定的注册邀请码</td></tr>';
  return invites.map((inv) => {
    const statusBadge = !inv.enabled
      ? '<span class="qs-tag qs-tag--bad">已停用</span>'
      : inv.expired
        ? '<span class="qs-tag qs-tag--warn">已过期</span>'
        : inv.exhausted
          ? '<span class="qs-tag qs-tag--warn">已用完</span>'
          : '<span class="qs-tag qs-tag--ok">生效中</span>';
    return `
      <tr>
        <td data-label="邀请码">
          <div class="row-gap" style="gap:5px;">
            <code>${escapeHtml(inv.code)}</code>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-inv-copy" data-code="${escapeHtml(inv.code)}" style="padding:0 6px;height:24px;">复制</button>
          </div>
        </td>
        <td data-label="自动绑定组织/班级">${inv.orgPath || inv.groupName ? `<span class="qs-tag">${escapeHtml(inv.orgPath || inv.groupName)}</span>` : '<span class="muted-text">不绑班</span>'}</td>
        <td data-label="已用 / 上限">${inv.usedCount} / ${inv.maxUses > 0 ? inv.maxUses : "不限"}</td>
        <td data-label="状态与有效期">
          ${statusBadge}
          <div class="dev-meta-line">${inv.expiresAt ? `截止 ${escapeHtml(formatShanghaiDateTime(inv.expiresAt))}` : "长期有效"}</div>
        </td>
        <td data-label="备注" class="muted-text">${escapeHtml(inv.note || "-")}</td>
        <td data-label="操作">
          <div class="row-gap" style="gap:4px;">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-inv-toggle" data-id="${escapeHtml(inv.id)}" data-next="${inv.enabled ? "0" : "1"}">${inv.enabled ? "停用" : "启用"}</button>
            <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-inv-del" data-id="${escapeHtml(inv.id)}">删除</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
};

const buildRegGateCardHtml = (regPolicy) => {
  const mode = regPolicy?.mode || "open";
  return `
    <div class="sec-bar-card" style="margin-bottom:10px;">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div>
          <strong>公网注册门禁</strong>
          <span class="muted-text" style="font-size:0.75rem;margin-left:8px;">控制访客是否可自主注册学员账号（与下方多邀请码协同生效）</span>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;gap:6px;">
          <div class="qs-seg" role="radiogroup" aria-label="公网注册策略">
            ${[["open", "开放注册"], ["invite", "凭邀请码"], ["closed", "仅管理员开号"]].map(([v, lbl]) => `
              <button type="button" class="qs-seg-btn js-reg-mode ${mode === v ? "is-active" : ""}" data-mode="${v}">${lbl}</button>
            `).join("")}
          </div>
          <span id="reg-invite-wrap" class="row-gap" style="gap:4px;" ${mode === "invite" ? "" : "hidden"}>
            <input id="reg-invite-code" value="${escapeHtml(regPolicy?.inviteCode || "")}" placeholder="通用注册邀请码" style="width:138px;height:30px;padding:0 8px;font-size:0.8125rem;">
            <button type="button" id="reg-copy-invite" class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon" title="复制邀请码">${iconSvg("copy", 13)}</button>
            <button type="button" id="reg-gen-invite" class="qs-btn qs-btn--ghost qs-btn--sm">随机生成</button>
          </span>
          <button type="button" id="reg-save-btn" class="qs-btn qs-btn--primary qs-btn--sm">保存门禁</button>
        </div>
      </div>
    </div>
  `;
};

/** 挂载管理后台「注册门禁与多邀请码」面板（支持按组织/班级发码、次数上限、有效期） */
export const mountSecurityInvitesPanel = async (host, { isSuperAdmin = false, regPolicy = null, onRegPolicyChanged } = {}) => {
  if (!host) return;
  const orgRes = await fetchOrgsTree({ admin: true, fresh: true });
  const orgUnits = orgRes.units || [];
  const isSuper = Boolean(isSuperAdmin || orgRes.isSuperAdmin);
  let curRegPolicy = regPolicy || { mode: "open", inviteCode: "" };
  if (isSuper && !regPolicy) {
    const fetched = await apiRequest("/api/admin/registration").catch(() => null);
    if (fetched) curRegPolicy = { mode: fetched.mode || "open", inviteCode: fetched.inviteCode || "" };
  }
  let selectedMode = curRegPolicy.mode || "open";

  host.innerHTML = `
    ${isSuper ? buildRegGateCardHtml(curRegPolicy) : ""}
    <form id="inv-create-form" class="sec-bar-card stack-form" style="margin-bottom:10px;gap:8px;">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <div>
          <strong>新建班级注册邀请码</strong>
          <span class="muted-text" style="font-size:0.75rem;margin-left:8px;">学员使用此码注册时自动加入对应组织/班级并计数</span>
        </div>
        <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>生成邀请码</span></button>
      </div>
      <div class="row-gap" style="flex-wrap:wrap;">
        <label style="flex:1;min-width:130px;"><span>邀请码（留空随机）</span><input id="inv-code" placeholder="如：CS2026"></label>
        <label style="flex:1.4;min-width:180px;"><span>自动绑定组织 / 班级${isSuper ? "（可选）" : "（必选）"}</span>
          <select id="inv-org">${buildOrgSelectOptionsHtml(orgUnits, "", { emptyLabel: isSuper ? "不绑组织/班级" : "", onlyManageable: !isSuper })}</select>
        </label>
        <label style="flex:0.7;min-width:100px;"><span>次数上限（0不限）</span><input id="inv-max" type="number" min="0" value="50"></label>
        <label style="flex:1.1;min-width:160px;"><span>过期时间（可选）</span><input id="inv-exp" type="datetime-local"></label>
        <label style="flex:1;min-width:130px;"><span>备注（可选）</span><input id="inv-note" placeholder="如：秋季班新生"></label>
      </div>
    </form>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th>邀请码</th><th>自动绑定组织/班级</th><th>已用 / 上限</th><th>状态与有效期</th><th>备注</th><th>操作</th></tr></thead>
        <tbody id="inv-tbody"><tr><td colspan="6" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  if (isSuper) {
    const regInviteWrap = host.querySelector("#reg-invite-wrap");
    const regInviteInput = host.querySelector("#reg-invite-code");
    host.querySelectorAll(".js-reg-mode").forEach((btn) => btn.addEventListener("click", () => {
      selectedMode = btn.dataset.mode || "open";
      host.querySelectorAll(".js-reg-mode").forEach((b) => b.classList.toggle("is-active", b === btn));
      if (regInviteWrap) regInviteWrap.hidden = selectedMode !== "invite";
    }));
    host.querySelector("#reg-copy-invite")?.addEventListener("click", () => {
      const code = regInviteInput.value.trim();
      if (!code) return showToast("请先输入或生成邀请码", "bad");
      navigator.clipboard?.writeText(code).then(() => showToast("已复制邀请码", "ok")).catch(() => {});
    });
    host.querySelector("#reg-gen-invite")?.addEventListener("click", () => {
      regInviteInput.value = Math.random().toString(36).slice(2, 10).toUpperCase();
    });
    host.querySelector("#reg-save-btn")?.addEventListener("click", async () => {
      try {
        const res = await apiRequest("/api/admin/registration", {
          method: "PUT",
          body: JSON.stringify({ mode: selectedMode, inviteCode: regInviteInput.value.trim() })
        });
        curRegPolicy = { mode: res.mode, inviteCode: res.inviteCode || "" };
        onRegPolicyChanged?.(curRegPolicy);
        showToast("注册门禁设置已保存", "ok");
      } catch (err) { showToast(err.message, "bad"); }
    });
  }

  const tbody = host.querySelector("#inv-tbody");
  const reload = async () => {
    try {
      const res = await apiRequest("/api/admin/invites", { fresh: true });
      tbody.innerHTML = renderInviteRowsHtml(res.invites || []);
    } catch (err) { showToast(err.message, "bad"); }
  };

  host.querySelector("#inv-create-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest("/api/admin/invites", {
        method: "POST",
        body: JSON.stringify({
          code: host.querySelector("#inv-code").value.trim(),
          orgId: host.querySelector("#inv-org")?.value || "",
          maxUses: Number(host.querySelector("#inv-max").value || 0),
          expiresAt: shanghaiWallToIso(host.querySelector("#inv-exp").value),
          note: host.querySelector("#inv-note").value.trim()
        })
      });
      showToast(`已创建邀请码 ${res.invite?.code || ""}`, "ok");
      host.querySelector("#inv-code").value = "";
      host.querySelector("#inv-note").value = "";
      await reload();
    } catch (err) { showToast(err.message, "bad"); }
  });

  tbody.addEventListener("click", async (e) => {
    const copyBtn = e.target.closest(".js-inv-copy");
    if (copyBtn) {
      try { await navigator.clipboard.writeText(copyBtn.dataset.code); showToast("已复制邀请码", "ok"); }
      catch { showToast(copyBtn.dataset.code); }
      return;
    }
    const togBtn = e.target.closest(".js-inv-toggle");
    if (togBtn) {
      try {
        await apiRequest(`/api/admin/invites/${encodeURIComponent(togBtn.dataset.id)}`, {
          method: "PUT", body: JSON.stringify({ enabled: togBtn.dataset.next === "1" })
        });
        showToast("邀请码状态已更新", "ok");
        await reload();
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    const delBtn = e.target.closest(".js-inv-del");
    if (delBtn) {
      const ok = await openConfirmDialog({ title: "删除邀请码", message: "确定删除该邀请码吗？已注册账号不受影响。", confirmText: "删除", danger: true });
      if (!ok) return;
      try {
        await apiRequest(`/api/admin/invites/${encodeURIComponent(delBtn.dataset.id)}`, { method: "DELETE" });
        showToast("已删除邀请码", "ok");
        await reload();
      } catch (err) { showToast(err.message, "bad"); }
    }
  });

  await reload();
};
