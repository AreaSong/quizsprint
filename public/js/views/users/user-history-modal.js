import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { createModalBackdrop, enhanceModalBackdrop, openConfirmDialog } from "../../ui/dialog.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { formatDetailedDeviceHtml, quickBanIpDialog, renderNetPillHtml, renderRiskPillsHtml } from "./login-logs-panel.js";
import { openProfileReportForRecord } from "./device-profile-modal.js";
import { attachDeviceProfileHoverCard } from "./device-profile-report-modal.js";
import { openSecurityRelationModal } from "./security-relation-modal.js";

/** 打开单账号安全轨迹、在线会话与已绑定设备管理弹窗 */
export const openUserHistoryModal = async (user, { onChanged } = {}) => {
  const ac = new AbortController();
  const { backdrop, close } = createModalBackdrop({ onClose: () => ac.abort() });
  let allRecords = [];
  attachDeviceProfileHoverCard(backdrop, (key) => allRecords.find((x) => x.id === key || x.deviceId === key), { signal: ac.signal });

  const mountCard = (innerHtml) => {
    let card = backdrop.querySelector(":scope > .modal-card");
    if (!card) {
      backdrop.innerHTML = `<div class="modal-card modal-shell modal-size-lg">${innerHtml}</div>`;
      card = backdrop.querySelector(":scope > .modal-card");
    } else {
      card.innerHTML = innerHtml;
      delete card.dataset.qsModalEnhanced;
    }
    enhanceModalBackdrop(backdrop);
    return card;
  };

  const loadAndDraw = async () => {
    if (!backdrop.querySelector(":scope > .modal-card")) {
      mountCard(`<div class="modal-head"><h3>账号安全轨迹：${escapeHtml(user.username)}</h3><button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-uh-close" data-modal-close>关闭</button></div><div class="modal-body muted-text">加载中...</div>`);
      backdrop.querySelector(".js-uh-close")?.addEventListener("click", close);
    }
    let data;
    let authData = { hasPassword: true, passkeys: [], bindings: [] };
    try {
      [data, authData] = await Promise.all([
        apiRequest(`/api/admin/users/${encodeURIComponent(user.id)}/login-history`, { fresh: true }),
        apiRequest(`/api/admin/users/${encodeURIComponent(user.id)}/auth-methods`, { fresh: true }).catch(() => ({ hasPassword: true, passkeys: [], bindings: [] }))
      ]);
    } catch (err) {
      const body = backdrop.querySelector(".modal-body");
      if (body) body.textContent = err.message;
      return;
    }
    const { logs = [], devices = [], sessions = [] } = data;
    const passkeys = authData.passkeys || [];
    const oauthBindings = authData.bindings || [];
    allRecords = [...sessions, ...logs];
    const me = getCloudUser();
    const isMe = Boolean(me && (me.id === user.id || me.username === user.username));
    mountCard(`
        <div class="modal-head">
          <div>
            <h3 style="margin:0;">账号安全画像 · ${escapeHtml(user.nickname || user.username)} (<code>${escapeHtml(user.username)}</code>)</h3>
            <div class="dev-meta-line">ID: <code>${escapeHtml(user.id)}</code> · 活跃会话 ${sessions.length} · 通行密钥 ${passkeys.length} · 第三方 ${oauthBindings.length} · 登录记录 ${logs.length} 条</div>
          </div>
          <div class="row-gap" style="gap:6px;">
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-uh-relation" title="2跳反查该账号的关联设备、交叉账号与来源 IP">2跳关联反查</button>
            <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-uh-kick-user" ${isMe ? 'disabled title="不能踢出当前登录的自己"' : ""}>强制全部下线</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-uh-close" data-modal-close>关闭</button>
          </div>
        </div>
        <div class="modal-body stack-form" style="gap:12px;">
          <section class="sec-card">
            <div class="sec-card-head"><h3>当前活跃在线会话</h3><span class="qs-tag ${sessions.length > 1 ? "qs-tag--warn" : "qs-tag--ok"}">${sessions.length} 端在线</span></div>
            <div class="table-wrap" style="max-height:170px;overflow-y:auto;">
              <table class="data-table" style="margin-top:0;">
                <thead><tr><th>状态</th><th>设备 / 系统</th><th>IP 与归属地</th><th>最近活跃</th><th>操作</th></tr></thead>
                <tbody>
                  ${sessions.map((s) => `
                    <tr>
                      <td>${s.isCurrent ? '<span class="qs-tag qs-tag--ok">本机当前</span>' : '<span class="qs-tag">在线</span>'}</td>
                      <td>${formatDetailedDeviceHtml(s)}</td>
                      <td>
                        <div><code>${escapeHtml(s.ip || "-")}</code> ${renderNetPillHtml(s.netType)}</div>
                        <div class="dev-meta-line">${escapeHtml(s.location || "未知")}</div>
                      </td>
                      <td class="muted-text">${escapeHtml(formatShanghaiDateTime(s.lastSeenAt) || "-")}</td>
                      <td><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-uh-kick-ses" data-sid="${escapeHtml(s.id)}" ${s.isCurrent ? 'disabled title="不能直接踢出当前本机会话"' : ""}>踢下线</button></td>
                    </tr>
                  `).join("") || '<tr><td colspan="5" class="muted-text">当前暂无活跃在线会话</td></tr>'}
                </tbody>
              </table>
            </div>
          </section>

          <section class="sec-card">
            <div class="sec-card-head">
              <h3>已绑定登录方式（通行密钥 & 第三方 OAuth）</h3>
              <div class="row-gap" style="gap:6px;">
                ${authData.hasPassword === false ? '<span class="qs-tag qs-tag--warn">无本地密码</span>' : '<span class="qs-tag qs-tag--ok">已设本地密码</span>'}
                <span class="qs-tag">${passkeys.length + oauthBindings.length} 项绑定</span>
              </div>
            </div>
            <div class="table-wrap" style="max-height:170px;overflow-y:auto;">
              <table class="data-table" style="margin-top:0;">
                <thead><tr><th>类型</th><th>标识 / 名称</th><th>最近使用</th><th>操作</th></tr></thead>
                <tbody>
                  ${passkeys.map((pk) => `
                    <tr>
                      <td><span class="qs-tag qs-tag--ok">通行密钥</span></td>
                      <td>${escapeHtml(pk.name || "通行密钥")} <code class="muted-text" style="font-size:0.72rem;">${escapeHtml(pk.id)}</code></td>
                      <td class="muted-text">${escapeHtml(pk.lastUsedAt ? formatShanghaiDateTime(pk.lastUsedAt) : "尚未使用")}</td>
                      <td><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-uh-auth-unbind" data-kind="passkey" data-tid="${escapeHtml(pk.id)}" data-label="通行密钥「${escapeHtml(pk.name || "通行密钥")}」">强制解绑</button></td>
                    </tr>
                  `).join("")}
                  ${oauthBindings.map((ob) => `
                    <tr>
                      <td><span class="qs-tag">${escapeHtml(ob.providerLabel || ob.provider)}</span></td>
                      <td>${escapeHtml(ob.providerName || ob.providerUsername || "-")} ${ob.providerEmail ? `<span class="muted-text">(${escapeHtml(ob.providerEmail)})</span>` : ""} <code class="muted-text" style="font-size:0.72rem;">${escapeHtml(ob.providerUid)}</code></td>
                      <td class="muted-text">${escapeHtml(ob.lastUsedAt ? formatShanghaiDateTime(ob.lastUsedAt) : "-")}</td>
                      <td><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-uh-auth-unbind" data-kind="oauth" data-tid="${escapeHtml(ob.provider)}" data-label="${escapeHtml(ob.providerLabel || ob.provider)}">强制解绑</button></td>
                    </tr>
                  `).join("")}
                  ${(!passkeys.length && !oauthBindings.length) ? '<tr><td colspan="4" class="muted-text">尚未绑定通行密钥或第三方账号</td></tr>' : ""}
                </tbody>
              </table>
            </div>
          </section>

          <section class="sec-card">
            <div class="sec-card-head"><h3>已登记 / 信任设备（设备锁管理）</h3><span class="qs-tag">${devices.length} 台</span></div>
            <div class="table-wrap" style="max-height:170px;overflow-y:auto;">
              <table class="data-table" style="margin-top:0;">
                <thead><tr><th>设备 ID</th><th>设备 / 系统</th><th>最近 IP</th><th>最近活跃</th><th>操作</th></tr></thead>
                <tbody>
                  ${devices.map((d) => `
                    <tr>
                      <td><code>${escapeHtml(d.deviceId)}</code></td>
                      <td>${escapeHtml(d.label || d.osDetail || "-")}</td>
                      <td><code>${escapeHtml(d.lastIp || "-")}</code></td>
                      <td class="muted-text">${escapeHtml(formatShanghaiDateTime(d.lastSeenAt) || "-")}</td>
                      <td><button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-uh-unbind" data-did="${escapeHtml(d.id)}">解绑设备</button></td>
                    </tr>
                  `).join("") || '<tr><td colspan="5" class="muted-text">暂无已登记设备</td></tr>'}
                </tbody>
              </table>
            </div>
          </section>

          <section class="sec-card">
            <div class="sec-card-head"><h3>近期完整登录轨迹（IP / 公私网 / 机型 / 风险）</h3><span class="qs-tag">${logs.length} 条</span></div>
            <div class="table-wrap" style="max-height:280px;overflow-y:auto;">
              <table class="data-table" style="margin-top:0;">
                <thead><tr><th>时间</th><th>状态与风险</th><th>IP 与归属地</th><th>设备与环境</th><th>操作</th></tr></thead>
                <tbody>
                  ${logs.map((l) => `
                    <tr>
                      <td class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(l.createdAt) || "-")}</td>
                      <td>
                        <span class="qs-tag ${l.status === "success" ? "qs-tag--ok" : "qs-tag--bad"}">${l.status === "success" ? "成功" : "失败"}</span>
                        ${renderRiskPillsHtml(l.riskFlags)}
                        ${l.reason ? `<div class="dev-meta-line">${escapeHtml(l.reason)}</div>` : ""}
                      </td>
                      <td>
                        <div><code>${escapeHtml(l.ip)}</code> ${renderNetPillHtml(l.netType, l.ipVersion)}</div>
                        <div class="dev-meta-line">${escapeHtml(l.location || "未知")}</div>
                      </td>
                      <td>${formatDetailedDeviceHtml(l)}</td>
                      <td>${l.ip && l.ip !== "unknown" ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-uh-ban" data-ip="${escapeHtml(l.ip)}">封 IP</button>` : "-"}</td>
                    </tr>
                  `).join("") || '<tr><td colspan="5" class="muted-text">暂无历史登录轨迹</td></tr>'}
                </tbody>
              </table>
            </div>
          </section>
        </div>
    `);
    backdrop.querySelector(".js-uh-close")?.addEventListener("click", close);
    backdrop.querySelector(".js-uh-kick-user").addEventListener("click", async () => {
      if (isMe) return;
      const ok = await openConfirmDialog({ title: "强制全部下线", message: `确定强制踢出「${user.username}」的全部在线设备吗？`, confirmText: "确认下线", danger: true });
      if (!ok) return;
      try {
        const res = await apiRequest(`/api/admin/users/${encodeURIComponent(user.id)}/kick`, { method: "POST" });
        showToast(res.msg || "已强制下线", "ok");
        await onChanged?.();
        await loadAndDraw();
      } catch (err) { showToast(err.message, "bad"); }
    });
    backdrop.querySelectorAll(".js-uh-kick-ses").forEach((b) => b.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/admin/sessions/${encodeURIComponent(b.dataset.sid)}`, { method: "DELETE" });
        showToast("已强制下线该设备", "ok");
        await onChanged?.();
        await loadAndDraw();
      } catch (err) { showToast(err.message, "bad"); }
    }));
    backdrop.querySelectorAll(".js-uh-auth-unbind").forEach((b) => b.addEventListener("click", async () => {
      const ok = await openConfirmDialog({
        title: "超管强制解绑登录方式",
        message: `确定强制解除「${user.username}」的 ${b.dataset.label} 吗？若该账号未设本地密码，请记得同步为其重置密码。`,
        confirmText: "确认解绑",
        danger: true
      });
      if (!ok) return;
      try {
        await apiRequest(`/api/admin/users/${encodeURIComponent(user.id)}/auth-methods/${encodeURIComponent(b.dataset.kind)}/${encodeURIComponent(b.dataset.tid)}`, { method: "DELETE" });
        showToast(`已强制解绑 ${b.dataset.label}`, "ok");
        await onChanged?.();
        await loadAndDraw();
      } catch (err) { showToast(err.message, "bad"); }
    }));
    backdrop.querySelectorAll(".js-uh-unbind").forEach((b) => b.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/admin/users/${encodeURIComponent(user.id)}/devices/${encodeURIComponent(b.dataset.did)}`, { method: "DELETE" });
        showToast("已解绑该设备", "ok");
        await loadAndDraw();
      } catch (err) { showToast(err.message, "bad"); }
    }));
    backdrop.querySelectorAll(".js-dp-view").forEach((btn) => btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const key = btn.dataset.dpTipKey || btn.dataset.lid || "";
      const target = allRecords.find((x) => x.id === key || x.deviceId === key);
      if (target) openProfileReportForRecord(target, { onChanged: async () => { await onChanged?.(); await loadAndDraw(); }, signal: ac.signal });
    }));
    backdrop.querySelector(".js-uh-relation")?.addEventListener("click", () => {
      openSecurityRelationModal({
        type: "user",
        value: user.username || user.id,
        onChanged: async () => { await onChanged?.(); await loadAndDraw(); }
      });
    });
    backdrop.querySelectorAll(".js-uh-ban").forEach((b) => b.addEventListener("click", () => quickBanIpDialog(b.dataset.ip)));
  };

  await loadAndDraw();
};
