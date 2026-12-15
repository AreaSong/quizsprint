/** 登录轨迹「按 IP 聚合」与「按设备指纹聚合」表格渲染辅助 */
import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderDeviceGovBadgeHtml, renderNetPillHtml, renderProfileBadgeHtml } from "./device-profile-helpers.js";

export const renderIpAggRowsHtml = (groups = []) => {
  if (!groups.length) return '<tr><td colspan="6" class="muted-text">暂无匹配的 IP 聚合数据</td></tr>';
  return groups.map((g) => `
    <tr class="${g.uniqueUsers >= 3 || g.failCount >= 5 ? "ll-row is-risk" : ""}">
      <td data-label="IP 与网络">
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <code>${escapeHtml(g.ip)}</code>
          ${renderNetPillHtml(g.netType, g.ipVersion, g.ip)}
        </div>
      </td>
      <td data-label="归属地 / 运营商">${escapeHtml(g.location || "未知")}</td>
      <td data-label="关联账号">
        <span class="qs-tag ${g.uniqueUsers >= 3 ? "qs-tag--bad" : (g.uniqueUsers >= 2 ? "qs-tag--warn" : "qs-tag--ok")}">${g.uniqueUsers} 个账号</span>
        <div class="dev-meta-line">
          ${(g.usernames || []).map((u) => `<button type="button" class="ll-pick-link js-ll-filter-ip" data-ip="${escapeHtml(u)}" title="查看 ${escapeHtml(u)} 登录明细">${escapeHtml(u)}</button>`).join("、")}
        </div>
      </td>
      <td data-label="成功 / 失败 / 设备">
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <span class="qs-tag qs-tag--ok">成功 ${g.successCount}</span>
          <span class="qs-tag ${g.failCount ? "qs-tag--bad" : ""}">失败 ${g.failCount}</span>
          <span class="qs-tag">${g.uniqueDevices} 台设备</span>
        </div>
      </td>
      <td data-label="最近活跃" class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(g.lastAt) || "-")}</td>
      <td data-label="操作">
        <div class="row-gap" style="gap:4px;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-srel-open" data-type="ip" data-val="${escapeHtml(g.ip)}" title="2跳关联反查与一键处置">关联</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ll-filter-ip" data-ip="${escapeHtml(g.ip)}">明细</button>
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ll-ban" data-ip="${escapeHtml(g.ip)}">封禁</button>
        </div>
      </td>
    </tr>
  `).join("");
};

export const renderDeviceAggRowsHtml = (groups = []) => {
  if (!groups.length) return '<tr><td colspan="6" class="muted-text">暂无匹配的设备聚合数据</td></tr>';
  return groups.map((g) => {
    const badgeHtml = renderProfileBadgeHtml(g, { clickable: true, compact: true });
    const envText = [g.deviceModel, g.osDetail, g.browserDetail].filter(Boolean).join(" · ") || g.device || "-";
    return `
      <tr class="${g.uniqueUsers >= 2 || g.failCount >= 5 ? "ll-row is-risk" : ""}">
        <td data-label="设备指纹">
          <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
            <button type="button" class="ll-pick-link js-ll-filter-ip" data-ip="${escapeHtml(g.deviceId)}" title="查看此设备全部登录明细"><code>${escapeHtml(g.deviceId)}</code></button>
            ${g.hardwareHash ? `<span class="muted-text" style="font-size:0.72rem;">${escapeHtml(g.hardwareHash)}</span>` : ""}
          </div>
          <div class="dev-meta-line">${escapeHtml(g.location || "未知")}</div>
        </td>
        <td data-label="已建档机型 / 环境">
          <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
            ${badgeHtml || '<span class="qs-tag qs-tag--warn">未建档</span>'}
            ${renderDeviceGovBadgeHtml(g.deviceGovernance)}
            <span class="muted-text" style="font-size:0.78rem;">${escapeHtml(envText)}</span>
          </div>
        </td>
        <td data-label="关联账号">
          <span class="qs-tag ${g.uniqueUsers >= 2 && g.deviceGovernance?.trustLevel !== "shared_lab" ? "qs-tag--bad" : "qs-tag--ok"}">${g.uniqueUsers} 个账号${g.uniqueUsers >= 2 ? (g.deviceGovernance?.trustLevel === "shared_lab" ? " · 公共机房" : " · 疑似共享") : ""}</span>
          <div class="dev-meta-line">
            ${(g.usernames || []).map((u) => `<button type="button" class="ll-pick-link js-ll-filter-ip" data-ip="${escapeHtml(u)}" title="查看 ${escapeHtml(u)} 登录明细">${escapeHtml(u)}</button>`).join("、")}
          </div>
        </td>
        <td data-label="登录与 IP 统计">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <span class="qs-tag qs-tag--ok">成功 ${g.successCount}</span>
            <span class="qs-tag ${g.failCount ? "qs-tag--bad" : ""}">失败 ${g.failCount}</span>
            <span class="qs-tag">${g.uniqueIps} 个 IP</span>
          </div>
        </td>
        <td data-label="最近活跃" class="muted-text" style="white-space:nowrap;">${escapeHtml(formatShanghaiDateTime(g.lastAt) || "-")}</td>
        <td data-label="操作">
          <div class="row-gap" style="gap:4px;flex-wrap:nowrap;">
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-srel-open" data-type="device" data-val="${escapeHtml(g.deviceId)}" title="2跳关系反查、设置公共机房/高危标签与一键处置">关联</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-hw" data-lid="${escapeHtml(g.id)}" title="查看该设备 5 分组完整硬件明细">硬件</button>
            ${g.deviceProfile ? "" : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dp-import" data-lid="${escapeHtml(g.id)}" title="粘贴外部 AI 研判结果为此设备建档">建档</button>`}
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ll-filter-ip" data-ip="${escapeHtml(g.deviceId)}">明细</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
};
