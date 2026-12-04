import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { buildOrgSelectOptionsHtml, fetchOrgsTree } from "../../ui/org-picker.js";
import { formatShanghaiDateTime, shanghaiWallToIso } from "../../core/shanghai-time.js";

const renderInviteRowsHtml = (invites) => {
  if (!invites.length) return '<tr><td colspan="6" class="muted-text">暂无多邀请码，可在上方创建按班级绑定的注册邀请码</td></tr>';
  return invites.map((inv) => {
    const statusBadge = !inv.enabled
      ? '<span class="badge bad">已停用</span>'
      : inv.expired
        ? '<span class="badge warn">已过期</span>'
        : inv.exhausted
          ? '<span class="badge warn">已用完</span>'
          : '<span class="badge ok">生效中</span>';
    return `
      <tr>
        <td data-label="邀请码">
          <div class="row-gap" style="gap:5px;">
            <code>${escapeHtml(inv.code)}</code>
            <button type="button" class="btn ghost tiny js-inv-copy" data-code="${escapeHtml(inv.code)}" style="padding:1px 6px;">复制</button>
          </div>
        </td>
        <td data-label="自动绑定组织/班级">${inv.orgPath || inv.groupName ? `<span class="badge">${escapeHtml(inv.orgPath || inv.groupName)}</span>` : '<span class="muted-text">不绑班</span>'}</td>
        <td data-label="已用 / 上限">${inv.usedCount} / ${inv.maxUses > 0 ? inv.maxUses : "不限"}</td>
        <td data-label="状态与有效期">
          ${statusBadge}
          <div class="dev-meta-line">${inv.expiresAt ? `截止 ${escapeHtml(formatShanghaiDateTime(inv.expiresAt))}` : "长期有效"}</div>
        </td>
        <td data-label="备注" class="muted-text">${escapeHtml(inv.note || "-")}</td>
        <td data-label="操作">
          <div class="row-gap" style="gap:5px;">
            <button type="button" class="btn ghost tiny js-inv-toggle" data-id="${escapeHtml(inv.id)}" data-next="${inv.enabled ? "0" : "1"}">${inv.enabled ? "停用" : "启用"}</button>
            <button type="button" class="btn ghost-danger tiny js-inv-del" data-id="${escapeHtml(inv.id)}">删除</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
};

/** 挂载管理后台「多邀请码管理」面板（支持按组织/班级发码、次数上限、有效期） */
export const mountSecurityInvitesPanel = async (host) => {
  if (!host) return;
  const orgRes = await fetchOrgsTree({ admin: true, fresh: true });
  const orgUnits = orgRes.units || [];
  const isSuper = Boolean(orgRes.isSuperAdmin);
  host.innerHTML = `
    <form id="inv-create-form" class="sec-bar-card stack-form" style="margin-bottom:10px;gap:8px;">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <div>
          <strong>新建注册邀请码</strong>
          <span class="muted-text" style="font-size:0.75rem;margin-left:8px;">学员使用此码注册时自动加入对应组织/班级并计数</span>
        </div>
        <button type="submit" class="btn primary tiny">+ 生成邀请码</button>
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
