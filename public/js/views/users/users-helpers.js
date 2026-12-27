import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderCheckboxHtml } from "../../ui/controls.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderActionMenuHtml } from "../../ui/menu.js";
import { renderPaneHtml, renderTabsHtml } from "../../ui/surfaces.js";
import { renderNetPillHtml, renderRiskPillsHtml } from "./login-logs-panel.js";

export const REG_MODE_LABELS = {
  open: "开放注册",
  invite: "凭邀请码",
  closed: "仅管理员开号"
};

export const buildUsersSubbarActionsHtml = (isSuperAdmin = false) => `
  ${isSuperAdmin ? '<button id="usr-recovery-btn" type="button" class="qs-btn qs-btn--secondary qs-btn--sm" title="审核用户提交的忘记密码与 2FA 丢失找回申请">找回申请</button>' : ""}
  <button id="usr-batch-btn" type="button" class="qs-btn qs-btn--secondary qs-btn--sm">批量开号 / 花名册</button>
  ${isSuperAdmin ? renderActionMenuHtml({
    menuId: "usr-more-acts",
    label: "更多",
    variant: "secondary",
    size: "sm",
    align: "right",
    items: [
      { value: "deact", label: "注销台账与冷却期", icon: "clock" },
      { type: "sep" },
      { value: "reset-avatars", label: "重置全员头像", icon: "rotate", danger: true }
    ]
  }) : ""}
  <button id="usr-add-btn" type="button" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>新建账号</span></button>
`;

export const runResetAllAvatars = async ({ onDone, signal } = {}) => {
  const ok = await openConfirmDialog({
    title: "重置全员头像",
    message: "确定将全站所有用户（含管理员）的自定义头像恢复为默认主题色字母头像，并永久删除已上传的旧头像文件吗？",
    confirmText: "确认全部重置",
    danger: true
  });
  if (!ok || signal?.aborted) return;
  try {
    const res = await apiRequest("/api/admin/users/avatars/reset-all", { method: "POST", signal });
    if (signal?.aborted) return;
    showToast(res.msg || `已重置 ${res.clearedUsers || 0} 名用户头像`, "ok");
    await onDone?.(res);
  } catch (err) {
    if (!signal?.aborted) showToast(err.message, "bad");
  }
};

export const buildRegGateChipHtml = (regPolicy) => {
  const mode = regPolicy?.mode || "open";
  const cls = mode === "closed" ? "qs-tag--bad" : (mode === "invite" ? "qs-tag--warn" : "qs-tag--ok");
  return `
    <button type="button" id="usr-reg-chip" class="usr-reg-chip" title="点击前往「邀请码与门禁」调整公网注册设置">
      <span class="muted-text">注册门禁</span>
      <span class="qs-tag ${cls}">${REG_MODE_LABELS[mode] || mode}</span>
    </button>
  `;
};

export const buildUsersShellHtml = (regPolicy, isSuperAdmin, activeTab = "accounts", useSubbarSlot = true) => {
  const tabs = [
    { value: "accounts", label: "账号管理" },
    { value: "orgs", label: "组织架构" },
    { value: "invites", label: isSuperAdmin ? "邀请码与门禁" : "邀请码" }
  ];
  const curTitle = tabs.find((t) => t.value === activeTab)?.label || "账号管理";
  const inlineActions = useSubbarSlot ? "" : `<div id="usr-inline-actions" class="row-gap" style="gap:6px;flex:none;">${buildUsersSubbarActionsHtml(isSuperAdmin)}</div>`;
  const tabsHtml = renderTabsHtml({ items: tabs, activeValue: activeTab, dataAttr: "tab", btnClass: "js-usr-tab", ariaLabel: "组织与学员子模块切换" });
  const headHtml = `
    <div class="users-head-row">
      <div class="admin-pane-head-title">
        ${isSuperAdmin ? `<h2 id="usr-page-title">${curTitle}</h2><div class="admin-mobile-tabs">${tabsHtml}</div>` : tabsHtml}
        <div id="usr-stats" class="row-gap" style="gap:5px;flex-wrap:wrap;"></div>
        <div id="usr-org-stats" class="row-gap" style="gap:5px;flex-wrap:wrap;" hidden></div>
      </div>
      <div class="row-gap" style="gap:6px;flex:none;flex-wrap:wrap;">
        <div id="usr-tab-toolbar" class="row-gap" style="gap:6px;flex-wrap:wrap;" hidden></div>
        ${inlineActions}
      </div>
    </div>
  `;
  const bodyHtml = `
    <div id="usr-tab-accounts" class="users-tab-pane" ${activeTab === "accounts" ? "" : "hidden"}>
      <div class="users-filter-row">
        ${isSuperAdmin ? '<select id="usr-role-filter" class="manage-select-sm" aria-label="按角色筛选"><option value="">全部角色</option><option value="student">学员</option><option value="admin">超管</option></select>' : ""}
        ${isSuperAdmin ? '<select id="usr-auth-filter" class="manage-select-sm" aria-label="按登录方式筛选"><option value="">全部登录方式</option><option value="passkey">已绑通行密钥</option><option value="oauth">已绑第三方</option><option value="no_password">无本地密码</option><option value="github">GitHub</option><option value="microsoft">Microsoft</option><option value="qq">QQ</option><option value="oidc">通用 OIDC</option></select>' : ""}
        <div id="usr-org-filter" class="users-org-filter"></div>
        <div class="search-input-wrap manage-search-wrap">
          <span class="search-input-ico">${iconSvg("search", 15)}</span>
          <input id="usr-kw" type="search" autocomplete="off" placeholder="搜账号 ID、学号、用户名、昵称、班级或第三方邮箱...">
          <kbd class="search-kbd-hint" title="按 / 快速聚焦，Esc 清空">/</kbd>
        </div>
        ${isSuperAdmin ? `<div id="usr-reg-chip-wrap">${buildRegGateChipHtml(regPolicy)}</div>` : ""}
      </div>
      <div class="admin-table-wrap view-scroll users-table-wrap">
        <table class="data-table mobile-card-table">
          <thead>
            <tr>
              <th style="width:36px;">${renderCheckboxHtml({ bare: true, id: "usr-check-all", inputClass: "manage-chk", title: "全选当前页" })}</th>
              <th>用户名与状态</th>
              <th>昵称</th>
              <th>所属组织 / 班级</th>
              <th>角色与职责</th>
              <th>最近登录（IP / 地区）</th>
              <th style="width:148px;">操作</th>
            </tr>
          </thead>
          <tbody id="usr-tbody"></tbody>
        </table>
      </div>
    </div>
    <div id="usr-tab-orgs" class="users-tab-pane" ${activeTab === "orgs" ? "" : "hidden"}></div>
    <div id="usr-tab-invites" class="users-tab-pane" ${activeTab === "invites" ? "" : "hidden"}></div>
  `;
  const footHtml = `
    <div class="manage-foot-left">
      <div id="usr-pager" class="manage-foot-pager"></div>
      <label class="search-psize-wrap">
        <span class="muted-text" style="font-size:0.75rem;">每页</span>
        <select id="usr-page-size" title="每页显示条数"><option value="30" selected>30 条</option><option value="50">50 条</option><option value="100">100 条</option></select>
      </label>
    </div>
    <div class="manage-foot-center">
      <div id="usr-batch-bar" class="manage-foot-batch" role="region" aria-label="账号批量操作" hidden>
        <span id="usr-sel-count" class="manage-batch-count">已选 <strong>0</strong> 人</span>
        <span class="manage-batch-sep" aria-hidden="true"></span>
        <div class="manage-batch-acts">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="set_group">设班级</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="assign_subjects">分配课程</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="force_pwd">强制改密</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="reset_password">重置密码</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="disable">冻结</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ub-act" data-act="enable">解封</button>
          <span class="manage-batch-sep" aria-hidden="true"></span>
          <button type="button" class="qs-btn qs-btn--danger qs-btn--sm js-ub-act" data-act="delete">批量删除</button>
          <button type="button" id="usr-sel-clear" class="qs-btn qs-btn--ghost qs-btn--sm">取消</button>
        </div>
      </div>
    </div>
    <div class="manage-foot-right">
      <button type="button" id="usr-refresh-btn" class="qs-btn qs-btn--ghost qs-btn--sm">${iconSvg("rotate", 13)}<span>刷新</span></button>
    </div>
  `;
  return renderPaneHtml({
    className: "users-main-pane",
    headClass: "users-pane-head",
    headHtml,
    bodyClass: "users-pane-body",
    bodyHtml,
    footId: "usr-foot",
    footClass: "manage-foot",
    footHtml
  });
};

export const buildLastLoginHtml = (ll, isSuperAdmin = false) => {
  if (!isSuperAdmin) return '<span class="muted-text" style="font-size:0.75rem;">仅超管可见</span>';
  if (!ll) return '<button type="button" class="usr-login-trigger js-usr-hist"><span class="muted-text" style="font-size:0.75rem;">暂无登录记录</span></button>';
  const timeText = formatShanghaiDateTime(ll.createdAt) || "-";
  const devText = [ll.deviceModel, ll.osDetail, ll.browserDetail].filter(Boolean).join(" · ") || ll.device || "";
  const riskHtml = (ll.riskFlags || []).length ? `<div style="margin-top:2px;">${renderRiskPillsHtml(ll.riskFlags)}</div>` : "";
  return `
    <button type="button" class="usr-login-trigger js-usr-hist" title="点击查看该账号完整登录轨迹与信任设备">
      <div style="font-size:0.75rem;line-height:1.45;">
        <code>${escapeHtml(ll.ip)}</code> ${renderNetPillHtml(ll.netType, ll.ipVersion)} <span>${escapeHtml(ll.location || "未知")}</span>
        <div class="muted-text">${escapeHtml(devText)}${ll.deviceId ? ` · ${escapeHtml(ll.deviceId)}` : ""} · ${escapeHtml(timeText)}</div>
        ${riskHtml}
      </div>
    </button>
  `;
};

const OA_SHORT = { qq: "QQ", github: "GH", microsoft: "MS", oidc: "SSO" };
const buildAuthSummaryTagsHtml = (sum) => {
  if (!sum) return "";
  const tags = [];
  if (sum.passkeyCount > 0) tags.push(`<span class="qs-tag qs-tag--ok" title="已绑定 ${sum.passkeyCount} 台通行密钥设备">PK×${sum.passkeyCount}</span>`);
  for (const p of sum.oauthProviders || []) {
    tags.push(`<span class="qs-tag" title="已绑定 ${escapeHtml(p)} 第三方登录">${escapeHtml(OA_SHORT[p] || p)}</span>`);
  }
  if (sum.hasPassword === false) tags.push('<span class="qs-tag qs-tag--warn" title="尚未设置本地密码">无密码</span>');
  return tags.join("");
};

export const buildUsersRowsHtml = (pageUsers, me, selectedIds, isSuperAdmin) => {
  if (!pageUsers.length) return '<tr><td colspan="7" class="muted-text" style="text-align:center;padding:28px;">没有匹配的账号</td></tr>';
  return pageUsers.map((u) => {
    const isMe = Boolean(me && (u.id === me.id || u.username === me.username));
    const orgText = u.orgPath || u.groupName || "";
    const mgrPills = (u.managedOrgs || []).map((m) => `<span class="qs-tag qs-tag--ok" title="${escapeHtml(m.pathLabel)}">管·${escapeHtml(m.name)}</span>`).join(" ");
    const menuItems = [
      { value: "pwd", label: "重置密码", icon: "lock" },
      ...(isSuperAdmin && !isMe && u.totpEnabled ? [{ value: "reset_2fa", label: "强制解绑 2FA", icon: "key", danger: true }] : []),
      ...(isSuperAdmin ? [{ value: "hist", label: "登录轨迹与设备", icon: "eye" }] : []),
      ...(isSuperAdmin && !isMe ? [{ value: "kick", label: "强制踢下线", icon: "rotate" }] : []),
      ...(isSuperAdmin && !isMe ? [{ value: "role", label: u.role === "admin" ? "降级为学员" : "设为超级管理员", icon: "settings" }] : []),
      { type: "sep" },
      { value: "clr", label: "清空刷题进度", icon: "layers" },
      ...(!isMe ? [{ value: "status", label: u.disabled ? "解封账号" : "冻结账号", icon: "lock", danger: !u.disabled }] : []),
      ...(!isMe ? [{ value: "del", label: "删除账号", icon: "alert", danger: true }] : [])
    ];
    const moreMenu = renderActionMenuHtml({
      menuId: `usr-act:${u.id}`,
      label: "更多",
      variant: "ghost",
      size: "sm",
      align: "right",
      items: menuItems
    });
    return `
      <tr data-uid="${escapeHtml(u.id)}">
        <td data-label="选择">${renderCheckboxHtml({ bare: true, inputClass: "manage-chk js-usr-chk", value: u.id, checked: selectedIds.has(u.id), ariaLabel: `选择用户 ${u.username || u.nickname || ""}` })}</td>
        <td data-label="用户名">
          <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
            <code title="内部唯一 ID：${escapeHtml(u.id)}">${escapeHtml(u.username)}</code>
            ${u.studentNo ? `<span class="qs-tag" title="绑定学号 / 工号">${escapeHtml(u.studentNo)}</span>` : ""}
            ${isMe ? '<span class="qs-tag">当前</span>' : ""}
            ${u.totpEnabled ? '<span class="qs-tag qs-tag--ok">2FA</span>' : ""}
            ${buildAuthSummaryTagsHtml(u.authSummary)}
            ${u.mustChangePassword ? '<span class="qs-tag qs-tag--warn">待改密</span>' : ""}
            ${u.deactivationScheduledAt ? `<span class="qs-tag qs-tag--warn" title="注销冷静期中，预计彻底注销：${escapeHtml(u.deactivationScheduledAt)}">待注销</span>` : ""}
            ${u.lockedUntil ? '<span class="qs-tag qs-tag--bad">已锁定</span>' : ""}
            ${u.disabled ? '<span class="qs-tag qs-tag--bad">已冻结</span>' : ""}
          </div>
        </td>
        <td data-label="昵称">${escapeHtml(u.nickname)}</td>
        <td data-label="所属组织 / 班级">${orgText ? `<span class="qs-tag" title="${escapeHtml(orgText)}">${escapeHtml(orgText)}</span>` : '<span class="muted-text">-</span>'}</td>
        <td data-label="角色与职责">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <span class="qs-tag ${u.role === "admin" ? "qs-tag--warn" : ""}">${u.role === "admin" ? "超管" : "学员"}</span>
            ${mgrPills}
          </div>
        </td>
        <td data-label="最近登录">${buildLastLoginHtml(u.lastLogin, isSuperAdmin)}</td>
        <td data-label="操作" class="mobile-card-actions">
          <div class="users-row-acts">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-usr-nick">编辑</button>
            ${isSuperAdmin && u.lockedUntil ? '<button type="button" class="qs-btn qs-btn--soft qs-btn--sm js-usr-unlock">解锁</button>' : ""}
            ${moreMenu}
          </div>
        </td>
      </tr>
    `;
  }).join("");
};

/** 批量给勾选的账号追加或移除独立课程（支持复选课程与直接输入学科号） */
export const openBatchSubjectsModal = async (userIds, { signal, onDone } = {}) => {
  try {
    const cat = await apiRequest("/api/admin/subjects/catalog", { fresh: true, signal });
    if (signal?.aborted) return;
    const subjects = cat.subjects || [];
    if (!subjects.length) return showToast("当前暂无科目，请先在题库中心创建科目", "bad");
    const form = await openFormDialog({
      title: `批量分配课程（已选 ${userIds.length} 人）`,
      description: "为所选用户批量追加或移除独立课程（移除仅收回独立选修入口，绝不删除历史刷题与错题记录）。",
      fields: [
        {
          name: "mode",
          label: "操作方式",
          type: "select",
          value: "add",
          options: [
            { value: "add", label: "追加分配所选课程" },
            { value: "remove", label: "移除所选独立课程" }
          ]
        },
        {
          name: "subjectIds",
          label: "从课程目录勾选（可多选）",
          type: "checkboxes",
          value: [],
          options: subjects.map((s) => ({
            value: s.id,
            label: `${s.code ? `[${s.code}] ` : ""}${s.name}${s.term ? ` (${s.term})` : ""}`
          }))
        },
        {
          name: "codesText",
          label: "或直接输入学科号（选填，逗号或空格分隔）",
          placeholder: "如：C001, C002"
        }
      ],
      submitText: "确认执行"
    });
    if (!form || signal?.aborted) return;
    const subjectCodes = String(form.codesText || "").split(/[\s,，;；]+/).map((s) => s.trim()).filter(Boolean);
    const subjectIds = Array.isArray(form.subjectIds) ? form.subjectIds : [];
    if (!subjectIds.length && !subjectCodes.length) return showToast("请至少勾选 1 门课程或输入 1 个学科号", "bad");
    const res = await apiRequest("/api/admin/users/batch-subjects", {
      method: "POST",
      body: JSON.stringify({ userIds, subjectIds, subjectCodes, mode: form.mode || "add" }),
      signal
    });
    if (signal?.aborted) return;
    showToast(`${res.mode === "remove" ? "已移除" : "已分配"}课程：覆盖 ${res.userCount} 人 · 影响 ${res.affected} 条绑定`, "ok");
    await onDone?.(res);
  } catch (err) {
    if (!signal?.aborted) showToast(err.message, "bad");
  }
};
