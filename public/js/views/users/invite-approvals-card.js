/**
 * 后台「邀请码与门禁」内嵌：待审批权限申请队列 + 定向邀请站内用户担任组织管理员。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openConfirmDialog, openFormDialog } from "../../ui/index.js";

const STATUS_BADGE = {
  pending: '<span class="qs-tag qs-tag--warn">待处理</span>',
  approved: '<span class="qs-tag qs-tag--ok">已通过</span>',
  rejected: '<span class="qs-tag qs-tag--bad">已驳回</span>',
  cancelled: '<span class="qs-tag">已撤回</span>'
};

const renderRowsHtml = (requests) => {
  if (!requests.length) {
    return '<tr><td colspan="5" class="muted-text" style="text-align:center;padding:18px;">暂无权限审批或定向管理邀请记录</td></tr>';
  }
  return requests.map((r) => {
    const isDirect = r.kind === "direct_invite";
    const kindTag = isDirect
      ? '<span class="qs-tag">定向邀请（待对方同意）</span>'
      : (r.grantRole === "org_manager" ? '<span class="qs-tag qs-tag--warn">邀请码申请·管理权限</span>' : '<span class="qs-tag">邀请码申请·入班</span>');
    const who = r.target ? `${escapeHtml(r.target.nickname)} (<code>${escapeHtml(r.target.username)}</code>${r.target.studentNo ? ` · ${escapeHtml(r.target.studentNo)}` : ""})` : "-";
    const acts = !isDirect && r.status === "pending"
      ? `<div class="row-gap" style="gap:4px;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-apr-ok" data-id="${escapeHtml(r.id)}" data-org="${escapeHtml(r.orgPath || r.orgName)}">批准</button>
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-apr-no" data-id="${escapeHtml(r.id)}">驳回</button>
        </div>`
      : `<span class="muted-text" style="font-size:0.75rem;">${escapeHtml(r.reviewNote || (r.status === "pending" ? "等待受邀人确认" : "已归档"))}</span>`;
    return `
      <tr>
        <td data-label="类型">${kindTag}</td>
        <td data-label="目标账号">${who}${r.note ? `<div class="dev-meta-line">备注：${escapeHtml(r.note)}</div>` : ""}</td>
        <td data-label="目标组织">${escapeHtml(r.orgPath || r.orgName || r.orgId)}</td>
        <td data-label="状态">${STATUS_BADGE[r.status] || r.status}<div class="dev-meta-line">${escapeHtml((formatShanghaiDateTime(r.createdAt) || "").slice(0, 16))}</div></td>
        <td data-label="操作">${acts}</td>
      </tr>
    `;
  }).join("");
};

export const mountInviteApprovalsCard = async (slot, { orgUnits = [], signal }) => {
  if (!slot) return;

  const loadAndDraw = async () => {
    try {
      const res = await apiRequest("/api/admin/permission-requests", { fresh: true });
      if (signal.aborted) return;
      const list = res.requests || [];
      const pendingCodeCnt = list.filter((r) => r.kind === "code_apply" && r.status === "pending").length;
      slot.innerHTML = `
        <div class="sec-bar-card" style="margin-bottom:10px;">
          <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <strong>权限审批与定向管理邀请</strong>
              ${pendingCodeCnt ? `<span class="qs-tag qs-tag--warn">${pendingCodeCnt} 条待你审批</span>` : '<span class="qs-tag">暂无待审批</span>'}
            </div>
            <div class="row-gap" style="gap:6px;">
              <button type="button" id="inv-direct-mgr-btn" class="qs-btn qs-btn--secondary qs-btn--sm">定向邀请管理员</button>
              <button type="button" id="inv-apr-refresh" class="qs-btn qs-btn--ghost qs-btn--sm">刷新</button>
            </div>
          </div>
          <div class="table-wrap" style="max-height:220px;overflow-y:auto;">
            <table class="data-table mobile-card-table" style="margin-top:0;">
              <thead><tr><th>类型</th><th>目标账号</th><th>目标组织</th><th>状态</th><th style="width:136px;">操作</th></tr></thead>
              <tbody>${renderRowsHtml(list)}</tbody>
            </table>
          </div>
        </div>
      `;

      slot.querySelector("#inv-apr-refresh")?.addEventListener("click", loadAndDraw, { signal });
      slot.querySelector("#inv-direct-mgr-btn")?.addEventListener("click", async () => {
        if (!orgUnits.length) return showToast("请先在「组织架构」创建组织节点", "bad");
        const candRes = await apiRequest("/api/admin/orgs/candidates", { fresh: true }).catch(() => ({ users: [] }));
        if (signal.aborted) return;
        const users = candRes.users || [];
        if (!users.length) return showToast("暂无可邀请的站内账号", "bad");
        const form = await openFormDialog({
          title: "定向邀请站内用户担任组织管理员",
          description: "发送后对方将在「个人中心」与站内消息收到邀请，对方点击同意后才正式生效。",
          fields: [
            { name: "orgId", label: "目标组织节点", type: "select", required: true, options: orgUnits.map((o) => ({ value: o.id, label: o.pathLabel || o.name })) },
            { name: "targetUserId", label: "选择受邀账号", type: "select", required: true, options: users.map((u) => ({ value: u.id, label: `${u.nickname || u.username} (@${u.username})` })) },
            { name: "note", label: "邀请留言（可选）", placeholder: "如：邀请你协助管理本学院题库与考试" }
          ],
          submitText: "发送邀请"
        });
        if (!form?.orgId || !form?.targetUserId || signal.aborted) return;
        try {
          await apiRequest("/api/admin/permission-requests/direct-invite", {
            method: "POST",
            body: JSON.stringify(form)
          });
          showToast("定向管理邀请已发送，等待对方确认", "ok");
          await loadAndDraw();
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });

      slot.querySelectorAll(".js-apr-ok").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const ok = await openConfirmDialog({
            title: "批准申请",
            message: `确定批准该用户接入「${btn.dataset.org}」吗？批准后权限立即生效。`,
            confirmText: "确认批准"
          });
          if (!ok || signal.aborted) return;
          try {
            await apiRequest(`/api/admin/permission-requests/${encodeURIComponent(btn.dataset.id)}/review`, {
              method: "POST", body: JSON.stringify({ approve: true })
            });
            showToast("已批准申请", "ok");
            await loadAndDraw();
          } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
        }, { signal });
      });

      slot.querySelectorAll(".js-apr-no").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const form = await openFormDialog({
            title: "驳回申请",
            fields: [{ name: "reviewNote", label: "驳回原因（可选）", placeholder: "如：请核实身份或联系辅导员" }],
            submitText: "确认驳回"
          });
          if (!form || signal.aborted) return;
          try {
            await apiRequest(`/api/admin/permission-requests/${encodeURIComponent(btn.dataset.id)}/review`, {
              method: "POST", body: JSON.stringify({ approve: false, reviewNote: form.reviewNote || "" })
            });
            showToast("已驳回该申请", "ok");
            await loadAndDraw();
          } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
        }, { signal });
      });
    } catch { /* ignore */ }
  };

  await loadAndDraw();
};
