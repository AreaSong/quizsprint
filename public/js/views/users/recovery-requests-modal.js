/**
 * 组织与学员 → 超管「找回申请」审核弹窗与「强制解绑 2FA」动作。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { createModalBackdrop, openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

const STATUS_META = {
  pending: ["待处理", "qs-tag--warn"],
  resolved: ["已处理", "qs-tag--ok"],
  rejected: ["已驳回", "qs-tag--bad"]
};

const randomPwd8 = () => {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 8 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
};

/** 超管强制解除指定账号的 2FA 绑定并踢出历史会话 */
export const runAdminReset2fa = async (targetUser, { signal, onDone } = {}) => {
  if (!targetUser?.id) return false;
  const ok = await openConfirmDialog({
    title: `强制解绑 2FA · ${targetUser.username || ""}`,
    message: `确定强制解除账号「${targetUser.username}」的两步验证（2FA）绑定吗？系统将清空其旧密钥与备用恢复码、强制踢出全部在线会话，并向该账号发送站内安全通知。`,
    confirmText: "确认强制解绑",
    danger: true
  });
  if (!ok || signal?.aborted) return false;
  try {
    const res = await apiRequest(`/api/admin/users/${encodeURIComponent(targetUser.id)}/2fa/reset`, { method: "POST", signal });
    if (signal?.aborted) return false;
    showToast(res.msg || "已强制解绑 2FA", "ok");
    await onDone?.();
    return true;
  } catch (err) {
    if (!signal?.aborted) showToast(err.message || "解绑失败", "bad");
    return false;
  }
};

const renderMatchedProfileHtml = (mu) => {
  if (!mu) return '<span class="qs-tag qs-tag--bad">未匹配到站内账号</span>';
  const ll = mu.lastLogin;
  return `
    <div style="font-size:0.76rem;line-height:1.5;">
      <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
        <strong>${escapeHtml(mu.nickname || mu.username)}</strong>
        ${mu.studentNo ? `<span class="qs-tag">${escapeHtml(mu.studentNo)}</span>` : ""}
        ${mu.totpEnabled ? '<span class="qs-tag qs-tag--ok">2FA 已开</span>' : '<span class="qs-tag">未开 2FA</span>'}
      </div>
      ${mu.groupName ? `<div class="muted-text">${escapeHtml(mu.groupName)}</div>` : ""}
      ${ll ? `<div class="muted-text">最近登录：<code>${escapeHtml(ll.ip)}</code> · ${escapeHtml(ll.location || "未知")} · ${escapeHtml((ll.createdAt || "").slice(0, 16))}</div>` : '<div class="muted-text">暂无历史登录记录</div>'}
    </div>
  `;
};

/** 组织与学员 → 超管「找回申请」审核弹窗 */
export const openRecoveryRequestsModal = (signal, { onUserChanged, onCountChange } = {}) => {
  const { backdrop } = createModalBackdrop({ signal });
  let statusFilter = "pending";
  let payload = { items: [], summary: { total: 0, pending: 0, resolved: 0, rejected: 0 } };

  const load = async () => {
    try {
      payload = await apiRequest(`/api/admin/recovery-requests?status=${encodeURIComponent(statusFilter)}`, { fresh: true, signal });
      if (!signal?.aborted) {
        onCountChange?.(Number(payload?.summary?.pending || 0));
        render();
      }
    } catch (err) {
      if (!signal?.aborted) showToast(err.message || "加载找回申请失败", "bad");
    }
  };

  const markStatus = async (id, status, adminNote = "") => {
    await apiRequest(`/api/admin/recovery-requests/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status, adminNote }),
      signal
    });
  };

  const render = () => {
    const s = payload.summary || {};
    backdrop.innerHTML = `
      <div class="modal-card modal-shell modal-size-lg" style="max-width:960px;width:min(96vw,960px);">
        <div class="modal-head">
          <div>
            <h3 style="margin:0;font-size:1rem;">账号找回与 2FA 解绑核验队列</h3>
            <p class="muted-text" style="margin:3px 0 0;font-size:0.76rem;">请将用户提交的身份核验说明与右侧「系统真实档案」交叉比对，确认本人后再执行重置密码或强制解绑 2FA</p>
          </div>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
        </div>
        <div class="row-gap" style="justify-content:space-between;gap:10px;flex-wrap:wrap;margin:10px 0 12px;">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <span class="qs-tag qs-tag--warn">待处理 ${s.pending || 0}</span>
            <span class="qs-tag">总计 ${s.total || 0}</span>
            <span class="qs-tag qs-tag--ok">已处理 ${s.resolved || 0}</span>
            <span class="qs-tag qs-tag--bad">已驳回 ${s.rejected || 0}</span>
          </div>
          ${renderSegmentedHtml({
            items: [
              { value: "pending", label: "待处理" },
              { value: "all", label: "全部" },
              { value: "resolved", label: "已处理" },
              { value: "rejected", label: "已驳回" }
            ],
            activeValue: statusFilter,
            dataAttr: "rec-st",
            ariaLabel: "按找回申请状态筛选"
          })}
        </div>
        <div class="table-wrap" style="max-height:58vh;overflow:auto;">
          <table class="data-table mobile-card-table" style="margin-top:0;">
            <thead>
              <tr>
                <th style="width:168px;">申请账号与类型</th>
                <th>用户提交的身份核验说明</th>
                <th style="width:236px;">系统真实档案比对</th>
                <th style="width:92px;">状态</th>
                <th style="width:180px;">核验处置</th>
              </tr>
            </thead>
            <tbody>
              ${(payload.items || []).map((it) => {
                const [stTxt, stCls] = STATUS_META[it.status] || STATUS_META.pending;
                const kindTag = it.kind === "reset_2fa"
                  ? '<span class="qs-tag qs-tag--warn">解除 2FA</span>'
                  : '<span class="qs-tag">重置密码</span>';
                const mu = it.matchedUser;
                const acts = it.status === "pending"
                  ? `<div class="row-gap" style="gap:5px;flex-wrap:wrap;">
                      ${mu ? `<button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-rec-pwd" data-id="${escapeHtml(it.id)}">重置密码</button>` : ""}
                      ${mu?.totpEnabled ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-rec-2fa" data-id="${escapeHtml(it.id)}">解绑 2FA</button>` : ""}
                      <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-rec-done" data-id="${escapeHtml(it.id)}">标已处理</button>
                      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-rec-rej" data-id="${escapeHtml(it.id)}">驳回</button>
                    </div>`
                  : `<div class="muted-text" style="font-size:0.74rem;">${escapeHtml(it.handledBy || "-")}${it.adminNote ? ` · ${escapeHtml(it.adminNote)}` : ""}</div>`;
                return `
                  <tr>
                    <td data-label="申请账号与类型">
                      <div class="row-gap" style="gap:5px;flex-wrap:wrap;"><code>${escapeHtml(it.username)}</code>${kindTag}</div>
                      <div class="muted-text" style="font-size:0.72rem;margin-top:3px;">${escapeHtml((it.createdAt || "").slice(0, 16))} · IP ${escapeHtml(it.ip || "-")}</div>
                    </td>
                    <td data-label="核验说明">
                      ${(() => {
                        const sc = Number(it.score || 0);
                        const scCls = sc >= 70 ? "qs-tag--ok" : (sc >= 40 ? "qs-tag--warn" : "qs-tag--bad");
                        const hits = (Array.isArray(it.scoreChecks) ? it.scoreChecks : []).filter((c) => c.matched);
                        const ev = it.evidence || {};
                        const evParts = [
                          ev.nickname ? `昵称:${ev.nickname}` : "",
                          ev.studentNo ? `学号:${ev.studentNo}` : "",
                          ev.groupName ? `班级:${ev.groupName}` : "",
                          ev.commonOs ? `设备:${ev.commonOs}` : "",
                          ev.recentBank ? `题库:${ev.recentBank}` : "",
                          ev.studyKeyword ? `记忆词:${ev.studyKeyword}` : ""
                        ].filter(Boolean);
                        return `
                          <div class="row-gap" style="gap:5px;flex-wrap:wrap;margin-bottom:4px;">
                            <span class="qs-tag ${scCls}">系统可信度 ${sc} 分</span>
                            ${hits.map((h) => `<span class="qs-tag qs-tag--ok" style="font-size:0.68rem;">✓ ${escapeHtml(h.label)}</span>`).join("")}
                          </div>
                          ${evParts.length ? `<div class="muted-text" style="font-size:0.74rem;line-height:1.45;">${escapeHtml(evParts.join(" · "))}</div>` : ""}
                          ${it.note ? `<div style="font-size:0.78rem;line-height:1.45;margin-top:3px;white-space:pre-wrap;word-break:break-word;">${escapeHtml(it.note)}</div>` : ""}
                        `;
                      })()}
                      ${it.contact ? (() => {
                        const isMail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(it.contact);
                        const mailHref = isMail
                          ? `mailto:${encodeURIComponent(it.contact)}?subject=${encodeURIComponent("【QuizSprint】您的账号找回处理结果")}&body=${encodeURIComponent(`您好，您的 QuizSprint 账号「${it.username}」找回申请已核验处理：`)}`
                          : "";
                        return `<div class="row-gap" style="gap:6px;margin-top:4px;font-size:0.74rem;flex-wrap:wrap;"><span class="muted-text">邮箱：<code>${escapeHtml(it.contact)}</code></span><button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-rec-copy-contact" data-contact="${escapeHtml(it.contact)}" style="height:22px;padding:0 6px;font-size:0.7rem;">复制</button>${mailHref ? `<a class="qs-btn qs-btn--secondary qs-btn--sm" href="${mailHref}" style="height:22px;padding:0 7px;font-size:0.7rem;text-decoration:none;">发邮件</a>` : ""}</div>`;
                      })() : ""}
                    </td>
                    <td data-label="系统真实档案">${renderMatchedProfileHtml(mu)}</td>
                    <td data-label="状态"><span class="qs-tag ${stCls}">${stTxt}</span></td>
                    <td data-label="核验处置">${acts}</td>
                  </tr>
                `;
              }).join("") || '<tr><td colspan="5" class="muted-text" style="text-align:center;padding:26px;">当前状态下暂无账号找回申请</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;

    backdrop.querySelectorAll("[data-rec-st]").forEach((btn) => {
      btn.addEventListener("click", () => {
        statusFilter = btn.dataset.recSt || "pending";
        void load();
      }, { signal });
    });

    const findItem = (id) => (payload.items || []).find((x) => x.id === id);

    backdrop.querySelectorAll(".js-rec-copy-contact").forEach((btn) => {
      btn.addEventListener("click", () => {
        navigator.clipboard?.writeText(btn.dataset.contact || "")
          .then(() => showToast("联系方式已复制", "ok"))
          .catch(() => showToast("复制失败，请手动选中", "bad"));
      }, { signal });
    });

    backdrop.querySelectorAll(".js-rec-pwd").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const it = findItem(btn.dataset.id);
        if (!it?.matchedUser) return;
        const form = await openFormDialog({
          title: `核验并重置密码 · ${it.matchedUser.username}`,
          description: "已自动生成 8 位临时随机密码，保存后该用户下次登录将被强制要求修改密码，同时踢出全部历史会话。",
          fields: [
            { name: "newPassword", label: "临时新密码", value: randomPwd8(), required: true },
            { name: "mustChangePassword", label: "要求下次登录时强制改密", type: "checkbox", value: true }
          ],
          submitText: "重置并标记已处理"
        });
        if (!form || signal?.aborted) return;
        try {
          await apiRequest(`/api/admin/users/${encodeURIComponent(it.matchedUser.id)}/password`, {
            method: "POST",
            body: JSON.stringify({ newPassword: form.newPassword, mustChangePassword: Boolean(form.mustChangePassword) }),
            signal
          });
          await markStatus(it.id, "resolved", "已核验身份并重置临时密码");
          const replyText = `您的 QuizSprint 账号「${it.matchedUser.username}」密码已重置为临时密码：${form.newPassword}，请尽快登录并按提示修改为新密码。`;
          navigator.clipboard?.writeText(replyText).catch(() => {});
          showToast(`密码已重置为 ${form.newPassword}，已复制完整答复话术可直接发送给用户`, "ok");
          await onUserChanged?.();
          await load();
        } catch (err) {
          if (!signal?.aborted) showToast(err.message || "重置失败", "bad");
        }
      }, { signal });
    });

    backdrop.querySelectorAll(".js-rec-2fa").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const it = findItem(btn.dataset.id);
        if (!it?.matchedUser) return;
        const ok = await runAdminReset2fa(it.matchedUser, { signal, onDone: onUserChanged });
        if (!ok || signal?.aborted) return;
        try {
          await markStatus(it.id, "resolved", "已核验身份并强制解除 2FA 绑定");
          await load();
        } catch (err) {
          if (!signal?.aborted) showToast(err.message || "更新申请状态失败", "bad");
        }
      }, { signal });
    });

    backdrop.querySelectorAll(".js-rec-done").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await markStatus(btn.dataset.id, "resolved", "管理员手动标记已处理");
          showToast("已标记为已处理", "ok");
          await load();
        } catch (err) {
          if (!signal?.aborted) showToast(err.message || "操作失败", "bad");
        }
      }, { signal });
    });

    backdrop.querySelectorAll(".js-rec-rej").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const form = await openFormDialog({
          title: "驳回找回申请",
          fields: [{ name: "adminNote", label: "驳回原因（内部留痕，选填）", placeholder: "如：核验信息与账号档案不符" }],
          submitText: "确认驳回"
        });
        if (!form || signal?.aborted) return;
        try {
          await markStatus(btn.dataset.id, "rejected", form.adminNote || "");
          showToast("已驳回该找回申请", "ok");
          await load();
        } catch (err) {
          if (!signal?.aborted) showToast(err.message || "操作失败", "bad");
        }
      }, { signal });
    });
  };

  void load();
};

/** 绑定超管顶栏「找回申请」按钮并自动同步待处理计数徽标 */
export const bindRecoveryBtn = (actionHost, signal, { onUserChanged } = {}) => {
  const btn = actionHost?.querySelector("#usr-recovery-btn");
  if (!btn) return;
  const paintCount = (n) => {
    const cnt = Math.max(0, Number(n || 0));
    btn.innerHTML = cnt > 0
      ? `<span>找回申请</span><span class="qs-tag qs-tag--bad" style="margin-left:4px;padding:0 5px;min-width:18px;font-size:0.7rem;">${cnt}</span>`
      : "找回申请";
    window.dispatchEvent(new CustomEvent("qs:admin-badges-sync", { detail: { pendingRecoveryCount: cnt } }));
  };
  btn.addEventListener("click", () => openRecoveryRequestsModal(signal, { onUserChanged, onCountChange: paintCount }), { signal });
  apiRequest("/api/admin/recovery-requests?status=pending", { fresh: true, signal })
    .then((res) => { if (!signal?.aborted) paintCount(res?.summary?.pending || 0); })
    .catch(() => {});
};
