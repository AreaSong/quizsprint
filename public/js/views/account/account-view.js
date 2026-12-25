import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { EGG_DEFINITIONS, getEggSnapshot } from "../../features/easter/easter-catalog.js";
import { renderAvatarCircle } from "../../features/shell/site-shell.js";
import { iconSvg } from "../../ui/icons.js";
import { openFormDialog, renderEmptyStateHtml, renderPaneHtml, triggerOneShotAnimation } from "../../ui/index.js";
import { bindDataTab, renderDataTabHtml } from "./account-data.js";
import { bindIntegrationsTab, renderIntegrationsTabHtml } from "./account-integrations.js";
import { bindFeedbackTab, renderFeedbackTabHtml } from "./account-feedback.js";
import { bindTrashTab, renderTrashTabHtml } from "./account-trash.js";
import { bindIdentitySection, renderIdentitySectionHtml } from "./account-identity-card.js";
import { bindAppearanceTab, bindPrefsTab, bindPrivacyTab, renderAppearanceTabHtml, renderPrefsTabHtml, renderPrivacyTabHtml } from "./account-prefs.js";
import { bindAchievementsTab, renderAchievementsTabHtml } from "./account-profile-widgets.js";
import { bindDevicesTab, renderDevicesTabHtml } from "./account-devices.js";
import { bindSecurityTab, renderSecurityTabHtml } from "./account-security.js";

const ACCT_GROUPS = [
  {
    label: "个人身份",
    tabs: [
      { id: "profile", label: "账号资料", icon: "user", desc: "管理个人头像、昵称、签名、学号、所在班级与邀请码" },
      { id: "achievements", label: "成就与彩蛋", icon: "trophy", desc: "每日运势签、电子木鱼、收藏家段位、限定皮肤与 20 枚平台成就徽章" }
    ]
  },
  {
    label: "偏好与体验",
    tabs: [
      { id: "prefs", label: "刷题偏好", icon: "sliders", desc: "自定义每日学习目标、刷题节奏、背题模式、错题移出规则与键盘快捷键" },
      { id: "appearance", label: "外观与显示", icon: "sparkles", desc: "一键切换双色主题、字号档位、界面密度与无障碍精简动效" },
      { id: "privacy", label: "通知与隐私", icon: "bell", desc: "管理更新提醒、排行榜隐身设置、资料可见性与隐私权利" }
    ]
  },
  {
    label: "安全与接入",
    tabs: [
      { id: "security", label: "密码与验证", icon: "lock", desc: "账号安全体检、登录密码、两步验证（2FA）、通行密钥与第三方绑定" },
      { id: "devices", label: "设备与记录", icon: "clock", desc: "管理当前在线设备、近期登录轨迹与个人数据导出留痕" },
      { id: "integrations", label: "AI 与密钥", icon: "key", desc: "配置个人 AI 助教模型与个人数据同步 API 密钥（PAT）" }
    ]
  },
  {
    label: "数据与支持",
    tabs: [
      { id: "data", label: "数据与维护", icon: "layers", desc: "云端同步、防篡改学习进度备份、本地存储占用与题库重置" },
      { id: "feedback", label: "我的反馈", icon: "note", desc: "提交功能建议与问题反馈，集中查看管理员回复进度" },
      { id: "trash", label: "回收站", icon: "trash", desc: "自动收纳 30 天内误删的个人笔记与单题库重置前快照，支持一键恢复" }
    ]
  }
];
const ALL_TABS = ACCT_GROUPS.flatMap((g) => g.tabs);
const VALID_TABS = new Set(ALL_TABS.map((t) => t.id));

const syncAccountUrlTab = (tab) => {
  const nextHash = tab === "profile" ? "#account" : `#account?tab=${encodeURIComponent(tab)}`;
  if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
};

const renderGuestHtml = () => renderPaneHtml({
  bodyHtml: renderEmptyStateHtml({
    icon: "lock",
    title: "登录后使用个人中心",
    desc: "个人资料、学习偏好、账号安全设备与学习数据备份都在这里。",
    actionHtml: '<button type="button" id="acct-login" class="qs-btn qs-btn--primary qs-btn--sm">立即登录</button>'
  })
});

const renderProfileMetaRowHtml = (user, ctx, snap) => {
  const uid = String(user.id || "").trim();
  const hasPwd = user.hasPassword !== false;
  const has2fa = Boolean(user.totpEnabled);
  const hideRank = Boolean(user.hideLeaderboard);
  const bio = String(user.preferences?.bio || "").trim();
  const rank = snap.collector;
  const showBadge = rank.tier === "senior" || rank.tier === "legend";
  const eqDef = user.preferences?.equippedTitle && snap.unlocked?.[user.preferences.equippedTitle]
    ? EGG_DEFINITIONS.find((d) => d.id === user.preferences.equippedTitle)
    : null;
  const titlePill = eqDef ? `<span class="acct-title-pill">${eqDef.icon} ${escapeHtml(eqDef.name)}</span>` : "";
  return `
    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("key", 14)}<span>账号基础档案</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>账号 UID</strong>
            ${uid ? `<code>${escapeHtml(uid)}</code>` : '<span class="muted-text">-</span>'}
          </div>
          <span class="muted-text">站内唯一账号标识，用于异常排查与管理员人工核验。</span>
        </div>
        <div class="acct-row-ctrl">
          ${uid ? `<button type="button" id="acct-copy-uid" class="qs-btn qs-btn--ghost qs-btn--sm" data-uid="${escapeHtml(uid)}">复制 UID</button>` : ""}
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>账号状态与验证摘要</strong>
            <span class="qs-tag qs-tag--ok">正常</span>
            <span class="qs-tag ${hasPwd ? "qs-tag--ok" : "qs-tag--warn"}">${hasPwd ? "已设密码" : "未设密码"}</span>
            <span class="qs-tag ${has2fa ? "qs-tag--ok" : "qs-tag--warn"}">${has2fa ? "2FA 已开" : "2FA 未开"}</span>
          </div>
          <span class="muted-text">支持在「密码与验证」中管理两步验证、通行密钥与第三方登录。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-go-sec-meta" class="qs-btn qs-btn--ghost qs-btn--sm">前往管理 →</button>
        </div>
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("eye", 14)}<span>对外展示预览</span></span>
      <div class="acct-row">
        <div class="acct-pub-preview">
          ${renderAvatarCircle(user, { cls: "avatar-circle acct-side-avatar", fallbackName: hideRank ? "匿" : (user.nickname || user.username) })}
          <div class="acct-row-text">
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <strong>${hideRank ? "匿名同学（仅自己可见真名）" : escapeHtml(user.nickname || user.username)}</strong>
              ${titlePill}
              ${showBadge ? `<span class="egg-rank-pill is-${escapeHtml(rank.tier)}">${escapeHtml(rank.icon)} ${escapeHtml(rank.label)}</span>` : ""}
            </div>
            <span class="muted-text">${bio ? escapeHtml(bio) : "未设置个性签名"}</span>
          </div>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>排行榜与站内可见性</strong>
            <span class="qs-tag ${hideRank ? "qs-tag--ok" : ""}">${hideRank ? "排行榜已隐身" : "实名展示中"}</span>
          </div>
          <span class="muted-text">${hideRank ? "他人查看班级排行榜时将显示为匿名代号，保护个人排名隐私。" : "他人可在班级排行榜与站内私信中看到你的昵称与公开段位徽章。"}</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-go-privacy-meta" class="qs-btn qs-btn--ghost qs-btn--sm">调整可见性 →</button>
        </div>
      </div>
    </div>
  `;
};

const renderProfileTabHtml = (user, ctx) => {
  const roleLabel = ctx.isAdmin ? "超级管理员" : (user.isOrgManager ? "班组管理员" : "学员");
  const orgText = user.orgPath || user.groupName || "";
  const stuNo = String(user.studentNo || "").trim();
  const joinedDate = String(user.createdAt || "").slice(0, 10);
  const bio = String(user.preferences?.bio || "").trim();
  const snap = getEggSnapshot();
  const rank = snap.collector;
  const has2fa = Boolean(user.totpEnabled);
  const eqDef = user.preferences?.equippedTitle && snap.unlocked?.[user.preferences.equippedTitle]
    ? EGG_DEFINITIONS.find((d) => d.id === user.preferences.equippedTitle)
    : null;
  return `
    <div class="acct-hero acct-span-full">
      <div class="acct-hero-top">
        <div class="acct-profile-main">
          <button type="button" id="acct-avatar-btn" class="acct-avatar-trigger" title="点击更换头像">
            ${renderAvatarCircle(user, { cls: "avatar-circle acct-avatar-xl", fallbackName: user.nickname || user.username })}
            <span class="acct-avatar-mask">更换</span>
          </button>
          <div class="acct-profile-info">
            <div class="acct-profile-name-row">
              <strong class="acct-profile-name">${escapeHtml(user.nickname || user.username)}</strong>
              <button type="button" id="acct-copy-uname" class="acct-copy-chip" title="点击复制用户名">@${escapeHtml(user.username)} ${iconSvg("copy", 12)}</button>
              <span class="qs-tag ${ctx.isAdmin ? "qs-tag--ok" : ""}">${escapeHtml(roleLabel)}</span>
              ${eqDef ? `<span class="acct-title-pill">${eqDef.icon} ${escapeHtml(eqDef.name)}</span>` : ""}
              ${!ctx.isAdmin && user.isSubjectManager ? '<span class="qs-tag qs-tag--ok">学科管理员</span>' : ""}
            </div>
            <button type="button" id="acct-bio-inline" class="acct-bio-line is-clickable" title="点击编辑个人签名">${bio ? escapeHtml(bio) : '<span class="muted-text">点击添加个性签名，记录你的备考目标或专业方向…</span>'}</button>
            ${orgText || joinedDate || (user.isOrgManager && user.directOrgs?.length) ? `
              <div class="acct-profile-sub-row">
                ${orgText || joinedDate ? `<span class="muted-text" style="font-size:0.76rem;">${[orgText ? `所属：${escapeHtml(orgText)}` : "", joinedDate ? `加入于 ${escapeHtml(joinedDate)}` : ""].filter(Boolean).join(" · ")}</span>` : ""}
                ${user.isOrgManager && user.directOrgs?.length ? user.directOrgs.map((o) => `<span class="qs-tag qs-tag--ok">管辖：${escapeHtml(o.pathLabel || o.name)}</span>`).join("") : ""}
              </div>
            ` : ""}
          </div>
        </div>
        <div class="acct-profile-actions">
          ${user.avatar ? '<button type="button" id="acct-avatar-reset" class="qs-btn qs-btn--secondary qs-btn--sm">恢复默认头像</button>' : ""}
          <button type="button" id="acct-bio-btn" class="qs-btn qs-btn--secondary qs-btn--sm">${bio ? "编辑签名" : "添加签名"}</button>
          <button type="button" id="acct-nick" class="qs-btn qs-btn--primary qs-btn--sm">修改昵称</button>
          <input id="acct-avatar-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
        </div>
      </div>
      <div class="acct-hero-strip">
        <button type="button" id="acct-hero-stuno" class="acct-hero-chip is-btn" title="点击绑定或修改学号/工号">
          <span class="acct-chip-k">学号 / 工号</span>
          <strong class="acct-chip-v">${stuNo ? escapeHtml(stuNo) : "未绑定"}</strong>
        </button>
        <button type="button" id="acct-hero-org" class="acct-hero-chip is-btn" title="点击输入邀请码加入班级或课程">
          <span class="acct-chip-k">所在组织</span>
          <strong class="acct-chip-v">${orgText ? escapeHtml(orgText.split("/").at(-1)) : "未加入班级"}</strong>
        </button>
        <button type="button" id="acct-hero-eggs" class="acct-hero-chip is-btn" title="前往成就与彩蛋页">
          <span class="acct-chip-k">成就收集</span>
          <strong class="acct-chip-v">${escapeHtml(rank.icon)} ${escapeHtml(rank.label)} · ${snap.unlockedCount}/${snap.totalCount}</strong>
        </button>
        <button type="button" id="acct-hero-sec" class="acct-hero-chip is-btn" title="前往密码与验证">
          <span class="acct-chip-k">账号安全</span>
          <strong class="acct-chip-v ${has2fa ? "is-ok" : "is-warn"}">${has2fa ? "2FA 已保护" : "建议开启 2FA"}</strong>
        </button>
      </div>
    </div>
    ${renderIdentitySectionHtml(user, ctx)}
    ${renderProfileMetaRowHtml(user, ctx, snap)}
  `;
};

const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ""));
  reader.onerror = () => reject(new Error("读取图片失败"));
  reader.readAsDataURL(file);
});

const readAvatarDataUrl = async (file) => {
  if (!file) throw new Error("请选择图片文件");
  if (file.size > 5 * 1024 * 1024) throw new Error("头像图片不能超过 5MB");
  const rawUrl = await readFileAsDataUrl(file);
  if (file.type === "image/gif" && file.size <= 2 * 1024 * 1024) return rawUrl;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const size = Math.min(img.width, img.height);
      const sx = Math.max(0, Math.floor((img.width - size) / 2));
      const sy = Math.max(0, Math.floor((img.height - size) / 2));
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 256;
      canvas.getContext("2d").drawImage(img, sx, sy, size, size, 0, 0, 256, 256);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
};

const openChangeNickDialog = async (ctx) => {
  const user = getCloudUser();
  const form = await openFormDialog({
    title: "修改个人昵称",
    fields: [{ name: "nickname", label: "新昵称（1-24 个字符）", value: user?.nickname || "", required: true }],
    submitText: "保存昵称"
  });
  if (!form || !form.nickname.trim()) return;
  try {
    await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ nickname: form.nickname.trim() }) });
    await ctx.onAuthChanged?.();
    showToast("昵称修改成功", "ok");
  } catch (err) { showToast(err.message, "bad"); }
};

const openEditBioDialog = async (ctx) => {
  const user = getCloudUser();
  const form = await openFormDialog({
    title: "编辑个人签名",
    fields: [{ name: "bio", label: "个性签名（最多 80 字，留空可清除）", value: user?.preferences?.bio || "", placeholder: "如：2024级计科 · 备考期末与软考" }],
    submitText: "保存签名"
  });
  if (!form) return;
  try {
    await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ preferences: { bio: String(form.bio || "").trim().slice(0, 80) } }) });
    await ctx.onAuthChanged?.();
    showToast("个人签名已更新", "ok");
  } catch (err) { showToast(err.message, "bad"); }
};

const bindProfileTab = (container, ctx, signal, onSwitchTab) => {
  const avatarFile = container.querySelector("#acct-avatar-file");
  container.querySelector("#acct-avatar-btn")?.addEventListener("click", () => avatarFile?.click(), { signal });
  avatarFile?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await readAvatarDataUrl(file);
      await apiRequest("/api/user/avatar", { method: "POST", body: JSON.stringify({ dataUrl }) });
      if (signal.aborted) return;
      await ctx.onAuthChanged?.();
      showToast("个人头像已更新", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message || "头像上传失败", "bad"); }
  }, { signal });
  container.querySelector("#acct-avatar-reset")?.addEventListener("click", async () => {
    try {
      await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ avatar: "" }) });
      if (signal.aborted) return;
      await ctx.onAuthChanged?.();
      showToast("已恢复默认首字母头像", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });
  container.querySelector("#acct-nick")?.addEventListener("click", () => openChangeNickDialog(ctx), { signal });
  container.querySelector("#acct-bio-btn")?.addEventListener("click", () => openEditBioDialog(ctx), { signal });
  container.querySelector("#acct-bio-inline")?.addEventListener("click", () => openEditBioDialog(ctx), { signal });
  container.querySelector("#acct-hero-stuno")?.addEventListener("click", () => container.querySelector("#acct-bind-stuno")?.click(), { signal });
  container.querySelector("#acct-hero-org")?.addEventListener("click", () => container.querySelector("#acct-redeem-invite")?.click(), { signal });
  container.querySelector("#acct-copy-uname")?.addEventListener("click", () => {
    const uname = getCloudUser()?.username || "";
    if (!uname) return;
    navigator.clipboard?.writeText(uname).then(() => showToast(`已复制用户名 @${uname}`, "ok")).catch(() => showToast("复制失败", "bad"));
  }, { signal });
  container.querySelector("#acct-hero-eggs")?.addEventListener("click", () => onSwitchTab?.("achievements"), { signal });
  container.querySelector("#acct-hero-sec")?.addEventListener("click", () => onSwitchTab?.("security"), { signal });
  container.querySelector("#acct-go-sec-meta")?.addEventListener("click", () => onSwitchTab?.("security"), { signal });
  container.querySelector("#acct-go-privacy-meta")?.addEventListener("click", () => onSwitchTab?.("privacy"), { signal });
  container.querySelector("#acct-copy-uid")?.addEventListener("click", (e) => {
    const uid = e.currentTarget?.dataset?.uid || "";
    if (!uid) return;
    navigator.clipboard?.writeText(uid).then(() => showToast("已复制账号 UID", "ok")).catch(() => showToast("复制失败", "bad"));
  }, { signal });
  return bindIdentitySection(container, getCloudUser(), ctx, signal);
};

export const renderAccountView = async (container, ctx = {}) => {
  const { signal, onCleanup } = mountViewScope("account");
  const user = getCloudUser();
  if (!user) {
    container.innerHTML = renderGuestHtml();
    container.querySelector("#acct-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.(), { signal });
    return;
  }

  let activeTab = VALID_TABS.has(ctx.routeParams?.tab) ? ctx.routeParams.tab : "profile";
  let tabController = null;
  onCleanup(() => tabController?.abort());

  const roleLabel = ctx.isAdmin ? "超级管理员" : (user.isOrgManager ? "班组管理员" : "学员");
  const stage = document.createElement("div");
  stage.innerHTML = `
    <div class="view-frame">
      <div class="acct-shell">
        <aside class="acct-sidebar" aria-label="个人中心导航">
          <div class="acct-side-user">
            ${renderAvatarCircle(user, { cls: "avatar-circle acct-side-avatar", fallbackName: user.nickname || user.username })}
            <div class="acct-side-meta">
              <strong>${escapeHtml(user.nickname || user.username)}</strong>
              <span>@${escapeHtml(user.username)} · ${escapeHtml(roleLabel)}</span>
            </div>
          </div>
          <nav class="acct-side-nav" role="tablist">
            ${ACCT_GROUPS.map((g) => `
              <div class="acct-nav-group">
                <span class="acct-nav-group-lbl">${escapeHtml(g.label)}</span>
                ${g.tabs.map((t) => `
                  <button type="button" class="acct-nav-btn ${t.id === activeTab ? "is-active" : ""}" data-acct-tab="${t.id}" role="tab" aria-selected="${t.id === activeTab}">
                    <span class="acct-nav-ico" aria-hidden="true">${iconSvg(t.icon, 15)}</span>
                    <span>${t.label}</span>
                  </button>
                `).join("")}
              </div>
            `).join("")}
          </nav>
          <div class="acct-side-foot">
            <button type="button" id="acct-go-learning" class="acct-nav-btn">
              <span class="acct-nav-ico" aria-hidden="true">${iconSvg("chart", 15)}</span>
              <span>我的学习</span>
            </button>
            <button type="button" id="acct-go-messages" class="acct-nav-btn">
              <span class="acct-nav-ico" aria-hidden="true">${iconSvg("bell", 15)}</span>
              <span>消息中心</span>
            </button>
            <button type="button" id="acct-go-docs" class="acct-nav-btn">
              <span class="acct-nav-ico" aria-hidden="true">${iconSvg("book", 15)}</span>
              <span>使用文档</span>
            </button>
          </div>
        </aside>
        <section class="acct-main">
          <div class="acct-content-wrap">
            <header class="acct-page-head">
              <h2 id="acct-page-title"></h2>
              <p id="acct-page-desc"></p>
            </header>
            <div id="acct-tab-body" class="acct-pane-body"></div>
          </div>
        </section>
      </div>
    </div>
    <div id="acct-modal" class="modal-backdrop" hidden></div>
  `;

  const shellWrap = stage.firstElementChild;
  const modalEl = stage.querySelector("#acct-modal");
  let mounted = false;
  const ensureMounted = () => { if (!mounted) { mounted = true; container.replaceChildren(shellWrap, modalEl); } };

  let cachedGoal = undefined;
  const switchTab = (next) => {
    if (!next || next === activeTab) return;
    void renderActiveTab(next).then(() => {
      if (!signal.aborted && activeTab === next) triggerOneShotAnimation(shellWrap.querySelector("#acct-tab-body"), "qs-subpanel-in", { timeoutMs: 160 });
    });
  };

  const renderActiveTab = async (tab) => {
    tabController?.abort();
    tabController = new AbortController();
    const tabSignal = tabController.signal;
    activeTab = tab;
    syncAccountUrlTab(tab);

    const meta = ALL_TABS.find((t) => t.id === tab) || ALL_TABS[0];
    const titleEl = shellWrap.querySelector("#acct-page-title");
    const descEl = shellWrap.querySelector("#acct-page-desc");
    if (titleEl) titleEl.textContent = meta.label;
    if (descEl) descEl.textContent = meta.desc;

    shellWrap.querySelectorAll("[data-acct-tab]").forEach((btn) => {
      const on = btn.dataset.acctTab === tab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", String(on));
    });

    const body = shellWrap.querySelector("#acct-tab-body");
    if (!body) return;
    if (tab === "achievements") {
      body.innerHTML = renderAchievementsTabHtml(user);
      bindAchievementsTab(shellWrap, ctx, tabSignal);
    } else if (tab === "prefs") {
      body.innerHTML = renderPrefsTabHtml();
      await bindPrefsTab(shellWrap, ctx, tabSignal, cachedGoal, (g) => { cachedGoal = g; });
    } else if (tab === "appearance") {
      body.innerHTML = renderAppearanceTabHtml();
      bindAppearanceTab(shellWrap, ctx, tabSignal);
    } else if (tab === "privacy") {
      body.innerHTML = renderPrivacyTabHtml(user, ctx);
      bindPrivacyTab(shellWrap, ctx, tabSignal, switchTab);
    } else if (tab === "security") {
      body.innerHTML = renderSecurityTabHtml(user, ctx);
      await bindSecurityTab(shellWrap, user, ctx, tabSignal);
    } else if (tab === "devices") {
      body.innerHTML = renderDevicesTabHtml();
      await bindDevicesTab(shellWrap, user, ctx, tabSignal);
    } else if (tab === "integrations") {
      ensureMounted();
      body.innerHTML = renderIntegrationsTabHtml(ctx);
      await bindIntegrationsTab(container, ctx, tabSignal);
    } else if (tab === "data") {
      ensureMounted();
      body.innerHTML = renderDataTabHtml(ctx);
      bindDataTab(container, ctx, tabSignal);
    } else if (tab === "trash") {
      body.innerHTML = renderTrashTabHtml();
      await bindTrashTab(shellWrap, ctx, tabSignal);
    } else if (tab === "feedback") {
      body.innerHTML = renderFeedbackTabHtml();
      await bindFeedbackTab(shellWrap, tabSignal);
    } else {
      body.innerHTML = renderProfileTabHtml(user, ctx);
      await bindProfileTab(shellWrap, ctx, tabSignal, switchTab);
    }
  };

  shellWrap.querySelector("#acct-go-learning")?.addEventListener("click", () => ctx.onNavigate?.("learning", {}), { signal });
  shellWrap.querySelector("#acct-go-messages")?.addEventListener("click", () => ctx.onNavigate?.("messages", {}), { signal });
  shellWrap.querySelector("#acct-go-docs")?.addEventListener("click", () => ctx.onNavigate?.("docs", {}), { signal });
  shellWrap.querySelectorAll("[data-acct-tab]").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.acctTab), { signal }));

  if (activeTab === "prefs") {
    const res = await apiRequest("/api/user/learning-settings", { signal }).catch(() => null);
    if (signal.aborted) return;
    if (res) cachedGoal = res.dailyGoal || {};
  }
  await renderActiveTab(activeTab);
  if (signal.aborted) return;
  ensureMounted();
};
