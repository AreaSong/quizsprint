/**
 * 2 跳安全关系反查（账号 ↔ 设备 ↔ IP）、设备治理标签（公共机房/可信/高危）与一键风险处置弹窗。
 */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { attachSearchSuggest } from "../../ui/search-suggest.js";
import { renderDeviceGovBadgeHtml } from "./device-profile-helpers.js";
import { createRelationSuggestLoader } from "./security-search-helpers.js";

const GOV_OPTIONS = [
  { value: "", label: "普通设备" },
  { value: "shared_lab", label: "公共机房（免多号告警）" },
  { value: "trusted", label: "可信设备" },
  { value: "high_risk", label: "高危关注（登录即告警）" }
];

const renderUsersColumn = (users = []) => {
  if (!users.length) return '<div class="muted-text" style="font-size:0.76rem;">暂无关联账号</div>';
  return users.map((u) => `
    <div class="srel-node">
      <div style="min-width:0;">
        <button type="button" class="srel-node-btn js-srel-pivot" data-type="user" data-val="${escapeHtml(u.username)}">${escapeHtml(u.username)}</button>
        ${u.nickname && u.nickname !== u.username ? `<span class="muted-text">(${escapeHtml(u.nickname)})</span>` : ""}
        ${u.hop === 2 ? '<span class="qs-tag qs-tag--warn" style="margin-left:4px;">2跳关联</span>' : ""}
        <div class="muted-text" style="font-size:0.71rem;">${u.deviceCount} 设备 · ${u.ipCount} IP · 最近 ${escapeHtml(formatShanghaiDateTime(u.lastAt))}</div>
      </div>
      <span class="qs-tag ${u.failCount ? "qs-tag--bad" : ""}">${u.count} 次</span>
    </div>`).join("");
};

const renderDevicesColumn = (devices = []) => {
  if (!devices.length) return '<div class="muted-text" style="font-size:0.76rem;">暂无关联设备</div>';
  return devices.map((d) => `
    <div class="srel-node">
      <div style="min-width:0;">
        <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
          <button type="button" class="srel-node-btn mono js-srel-pivot" data-type="device" data-val="${escapeHtml(d.deviceId)}">${escapeHtml(d.deviceId)}</button>
          ${renderDeviceGovBadgeHtml(d.deviceGovernance)}
          ${d.hop === 2 ? '<span class="qs-tag qs-tag--warn">2跳</span>' : ""}
        </div>
        <div class="muted-text" style="font-size:0.71rem;">${escapeHtml(d.deviceProfile?.primaryModel || [d.deviceModel, d.osDetail].filter(Boolean).join(" · ") || d.device || "-")}</div>
      </div>
      <span class="qs-tag">${(d.users || []).length} 人</span>
    </div>`).join("");
};

const renderIpsColumn = (ips = []) => {
  if (!ips.length) return '<div class="muted-text" style="font-size:0.76rem;">暂无关联 IP</div>';
  return ips.map((x) => `
    <div class="srel-node">
      <div style="min-width:0;">
        <button type="button" class="srel-node-btn mono js-srel-pivot" data-type="ip" data-val="${escapeHtml(x.ip)}">${escapeHtml(x.ip)}</button>
        ${x.hop === 2 ? '<span class="qs-tag qs-tag--warn" style="margin-left:4px;">2跳</span>' : ""}
        <div class="muted-text" style="font-size:0.71rem;">${escapeHtml(x.location || "未知")} · ${x.userCount} 人 / ${x.deviceCount} 端</div>
      </div>
      <span class="qs-tag">${x.count} 次</span>
    </div>`).join("");
};

export const openSecurityRelationModal = ({ type = "device", value = "", hours = 168, onChanged } = {}) => {
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  const ac = new AbortController();
  const close = () => { ac.abort(); modal.remove(); };
  modal._closeModal = close;

  let curType = ["device", "user", "ip"].includes(type) ? type : "device";
  let curVal = String(value || "").trim();
  let curHours = Number(hours || 168);
  let lastGraph = null;

  modal.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:960px;">
      <div class="modal-head">
        <h3>安全关系反查与一键处置（2 跳关联）</h3>
        <button type="button" class="btn ghost tiny" data-modal-close>关闭</button>
      </div>
      <div class="modal-body stack-form" style="max-height:78vh;overflow-y:auto;">
        <form id="srel-search-form" class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <div class="qs-seg" role="tablist">
            <button type="button" class="qs-seg-btn ${curType === "device" ? "is-active" : ""} js-srel-type" data-t="device">按设备指纹</button>
            <button type="button" class="qs-seg-btn ${curType === "user" ? "is-active" : ""} js-srel-type" data-t="user">按账号</button>
            <button type="button" class="qs-seg-btn ${curType === "ip" ? "is-active" : ""} js-srel-type" data-t="ip">按 IP</button>
          </div>
          <input id="srel-val-input" type="search" value="${escapeHtml(curVal)}" placeholder="输入设备指纹 ID / 用户名 / IP 地址…" style="flex:1;min-width:210px;height:32px;font-size:0.82rem;">
          <select id="srel-hours-sel" class="manage-select-sm">
            <option value="24" ${curHours === 24 ? "selected" : ""}>近 24 小时</option>
            <option value="168" ${curHours === 168 ? "selected" : ""}>近 7 天</option>
            <option value="720" ${curHours === 720 ? "selected" : ""}>近 30 天</option>
          </select>
          <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">开始反查</button>
        </form>
        <div id="srel-result-host"><p class="muted-text">请输入目标设备、账号或 IP 开始 2 跳关系反查。</p></div>
      </div>
    </div>`;

  const host = modal.querySelector("#srel-result-host");
  const valInput = modal.querySelector("#srel-val-input");
  const hoursSel = modal.querySelector("#srel-hours-sel");

  const renderGraph = (g) => {
    lastGraph = g;
    const c = g.center || {};
    const centerDev = c.type === "device" ? (g.devices || []).find((d) => d.deviceId === c.value) : null;
    const gov = centerDev?.deviceGovernance || { trustLevel: "", adminNote: "" };
    const nonAdminUserIds = (g.users || []).filter((u) => u.userId && u.role !== "admin").map((u) => u.userId);

    const govHtml = c.type === "device" ? `
      <div class="srel-gov-panel">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <strong style="font-size:0.82rem;">设备治理标签与降噪策略（<code>${escapeHtml(c.value)}</code>）</strong>
          <span class="muted-text" style="font-size:0.74rem;">标为「公共机房」将免除同设备多号误报；标为「高危关注」登录即告警</span>
        </div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <div class="qs-seg" id="srel-gov-seg">
            ${GOV_OPTIONS.map((o) => `<button type="button" class="qs-seg-btn ${(gov.trustLevel || "") === o.value ? "is-active" : ""} js-srel-gov-lvl" data-lvl="${o.value}">${o.label}</button>`).join("")}
          </div>
          <input id="srel-gov-note" value="${escapeHtml(gov.adminNote || "")}" placeholder="自定义备注，如：计算机楼 302-12号机" style="flex:1;min-width:170px;height:30px;padding:0 10px;font-size:0.8rem;">
          <button type="button" id="srel-gov-save" class="qs-btn qs-btn--primary qs-btn--sm">保存标签</button>
        </div>
      </div>` : "";

    const actionHtml = `
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:var(--surface);">
        <div class="muted-text" style="font-size:0.78rem;">
          近 ${c.hours} 小时命中 <strong>${c.matchedLogs || 0}</strong> 条直接日志 · 关联 <strong>${(g.users || []).length}</strong> 账号 / <strong>${(g.devices || []).length}</strong> 设备 / <strong>${(g.ips || []).length}</strong> IP
          ${c.type === "device" ? ` · 该设备当前在线 <strong>${c.activeSessionsOnDev || 0}</strong> 会话` : ""}
        </div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          ${c.type === "device" ? `<button type="button" id="srel-act-kick-dev" class="qs-btn qs-btn--danger-ghost qs-btn--sm">踢出该设备全部在线会话</button>` : ""}
          ${c.type === "ip" ? `<button type="button" id="srel-act-ban-ip" class="qs-btn qs-btn--danger-ghost qs-btn--sm">封禁此 IP</button>` : ""}
          ${nonAdminUserIds.length ? `<button type="button" id="srel-act-force-pwd" class="qs-btn qs-btn--secondary qs-btn--sm" title="强制涉事非超管账号下线并在下次登录前修改密码">涉事 ${nonAdminUserIds.length} 账号强制改密下线</button>` : ""}
        </div>
      </div>`;

    host.innerHTML = `
      ${actionHtml}
      ${govHtml}
      <div class="srel-grid">
        <div class="srel-box">
          <div style="font-size:0.8rem;font-weight:600;">关联账号 (${(g.users || []).length})</div>
          ${renderUsersColumn(g.users)}
        </div>
        <div class="srel-box">
          <div style="font-size:0.8rem;font-weight:600;">关联设备 (${(g.devices || []).length})</div>
          ${renderDevicesColumn(g.devices)}
        </div>
        <div class="srel-box">
          <div style="font-size:0.8rem;font-weight:600;">关联 IP (${(g.ips || []).length})</div>
          ${renderIpsColumn(g.ips)}
        </div>
      </div>
    `;

    let selectedTrust = gov.trustLevel || "";
    host.querySelectorAll(".js-srel-gov-lvl").forEach((btn) => btn.addEventListener("click", () => {
      selectedTrust = btn.dataset.lvl || "";
      host.querySelectorAll(".js-srel-gov-lvl").forEach((b) => b.classList.toggle("is-active", b === btn));
    }));

    host.querySelector("#srel-gov-save")?.addEventListener("click", async () => {
      try {
        const note = host.querySelector("#srel-gov-note")?.value.trim() || "";
        await apiRequest(`/api/admin/device-profiles/${encodeURIComponent(c.value)}/governance`, {
          method: "PUT",
          body: JSON.stringify({ trustLevel: selectedTrust, adminNote: note })
        });
        showToast("已保存设备治理标签", "ok");
        onChanged?.();
        runQuery();
      } catch (err) { showToast(err.message || "保存失败", "bad"); }
    });

    host.querySelector("#srel-act-kick-dev")?.addEventListener("click", async () => {
      const ok = await openConfirmDialog({
        title: "踢出该设备全部在线会话",
        message: `确认强制下线设备 ${c.value} 上的全部活跃登录会话吗？`,
        confirmText: "确认踢下线",
        danger: true
      });
      if (!ok) return;
      try {
        const res = await apiRequest("/api/admin/security/quick-action", {
          method: "POST",
          body: JSON.stringify({ action: "kick_device", deviceId: c.value })
        });
        showToast(res.msg || "操作完成", "ok");
        onChanged?.();
        runQuery();
      } catch (err) { showToast(err.message || "操作失败", "bad"); }
    });

    host.querySelector("#srel-act-ban-ip")?.addEventListener("click", async () => {
      const form = await openFormDialog({
        title: `封禁 IP：${c.value}`,
        fields: [
          { name: "reason", label: "封禁原因", value: "关联反查确认风险封禁", required: true },
          { name: "durationMinutes", label: "封禁时长（分钟，0 为永久）", type: "number", value: "1440" }
        ],
        submitText: "加入黑名单"
      });
      if (!form) return;
      try {
        await apiRequest("/api/admin/ip-rules", {
          method: "POST",
          body: JSON.stringify({ ruleType: "blacklist", cidr: c.value, reason: form.reason, durationMinutes: Number(form.durationMinutes || 0) })
        });
        showToast(`已封禁 IP：${c.value}`, "ok");
        onChanged?.();
        runQuery();
      } catch (err) { showToast(err.message || "封禁失败", "bad"); }
    });

    host.querySelector("#srel-act-force-pwd")?.addEventListener("click", async () => {
      const ok = await openConfirmDialog({
        title: "强制涉事账号改密并下线",
        message: `将把本次关联的 ${nonAdminUserIds.length} 个非超管账号全部踢下线，并要求其下次登录前修改密码（不会冻结账号）。确认执行吗？`,
        confirmText: "确认执行",
        danger: true
      });
      if (!ok) return;
      try {
        const res = await apiRequest("/api/admin/security/quick-action", {
          method: "POST",
          body: JSON.stringify({ action: "force_pwd_users", userIds: nonAdminUserIds })
        });
        showToast(res.msg || "操作完成", "ok");
        onChanged?.();
      } catch (err) { showToast(err.message || "操作失败", "bad"); }
    });
  };

  let querySeq = 0;
  const runQuery = async () => {
    const seq = ++querySeq;
    curVal = valInput.value.trim();
    curHours = Number(hoursSel.value || 168);
    if (!curVal) {
      host.innerHTML = '<p class="muted-text">请输入设备指纹 ID、用户名或 IP 地址后点击「开始反查」。</p>';
      return;
    }
    host.innerHTML = '<p class="muted-text">正在执行 2 跳关系反查…</p>';
    try {
      const res = await apiRequest(`/api/admin/security/relations?type=${encodeURIComponent(curType)}&value=${encodeURIComponent(curVal)}&hours=${curHours}`, { fresh: true, signal: ac.signal });
      if (ac.signal.aborted || seq !== querySeq) return;
      renderGraph(res);
    } catch (err) {
      if (ac.signal.aborted || seq !== querySeq || err?.name === "AbortError") return;
      host.innerHTML = `<p class="muted-text">查询失败：${escapeHtml(err.message)}</p>`;
    }
  };

  const loadRelSuggest = createRelationSuggestLoader(ac.signal);
  const valSuggest = attachSearchSuggest(valInput, {
    getItems: (q) => loadRelSuggest(curType, q),
    onSelect: (it) => {
      if (it.data?.relType && it.data.relType !== curType) {
        curType = it.data.relType;
        modal.querySelectorAll(".js-srel-type").forEach((b) => b.classList.toggle("is-active", b.dataset.t === curType));
      }
      runQuery();
    },
    onClear: () => { curVal = ""; host.innerHTML = '<p class="muted-text">请输入设备指纹 ID、用户名或 IP 地址后点击「开始反查」。</p>'; },
    emptyTitle: "近期活跃设备 / 账号 / IP（点选立即 2 跳反查）",
    defaultHint: "回车反查",
    minWidth: 340,
    signal: ac.signal
  });

  modal.querySelectorAll(".js-srel-type").forEach((btn) => btn.addEventListener("click", () => {
    curType = btn.dataset.t;
    modal.querySelectorAll(".js-srel-type").forEach((b) => b.classList.toggle("is-active", b === btn));
    if (document.activeElement === valInput) valSuggest?.open();
  }, { signal: ac.signal }));

  modal.querySelector("#srel-search-form").addEventListener("submit", (e) => { e.preventDefault(); runQuery(); }, { signal: ac.signal });
  host.addEventListener("click", (e) => {
    const pv = e.target.closest(".js-srel-pivot");
    if (!pv) return;
    curType = pv.dataset.type || "device";
    valInput.value = pv.dataset.val || "";
    valSuggest?.syncClear();
    modal.querySelectorAll(".js-srel-type").forEach((b) => b.classList.toggle("is-active", b.dataset.t === curType));
    runQuery();
  }, { signal: ac.signal });

  modal.addEventListener("click", (e) => { if (e.target === modal || e.target.closest("[data-modal-close]")) close(); }, { signal: ac.signal });
  document.body.appendChild(modal);
  if (curVal) runQuery();
  else valInput.focus();
};
