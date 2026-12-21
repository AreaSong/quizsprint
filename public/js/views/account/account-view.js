import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { renderAvatarCircle } from "../../features/shell/site-shell.js";
import { iconSvg } from "../../ui/icons.js";
import { openFormDialog, renderEmptyStateHtml, renderPaneHtml, triggerOneShotAnimation } from "../../ui/index.js";
import { bindDataTab, renderDataTabHtml } from "./account-data.js";
import { bindIdentitySection, renderIdentitySectionHtml } from "./account-identity-card.js";
import { bindPrefsTab, renderPrefsTabHtml } from "./account-prefs.js";
import { bindSecurityTab, renderSecurityTabHtml } from "./account-security.js";

const ACCT_TABS = [
  { id: "profile", label: "账号资料", icon: "user", desc: "管理个人头像、昵称、学号、所在班级与邀请码" },
  { id: "prefs", label: "学习偏好", icon: "sliders", desc: "自定义每日学习目标、刷题节奏、外观主题与隐私设置" },
  { id: "security", label: "安全与设备", icon: "lock", desc: "登录密码、两步验证、通行密钥、在线会话与登录轨迹" },
  { id: "data", label: "数据与工具", icon: "layers", desc: "AI 助教配置、云端同步、快捷键、进度备份与本地维护" }
];
const VALID_TABS = new Set(ACCT_TABS.map((t) => t.id));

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

const renderProfileTabHtml = (user, ctx) => {
  const roleLabel = ctx.isAdmin ? "超级管理员" : (user.isOrgManager ? "班组管理员" : "学员");
  const orgText = user.orgPath || user.groupName || "";
  return `
    <div class="acct-section">
      <span class="acct-group-lbl">个人名片</span>
      <div class="acct-profile-bar">
        <div class="acct-profile-main">
          <button type="button" id="acct-avatar-btn" class="acct-avatar-trigger" title="点击更换头像">
            ${renderAvatarCircle(user, { cls: "avatar-circle acct-avatar-lg", fallbackName: user.nickname || user.username })}
            <span class="acct-avatar-mask">更换</span>
          </button>
          <div class="acct-profile-info">
            <div class="acct-profile-name-row">
              <strong class="acct-profile-name">${escapeHtml(user.nickname || user.username)}</strong>
              <span class="muted-text" style="font-size:0.8125rem;">@${escapeHtml(user.username)}</span>
              <span class="qs-tag ${ctx.isAdmin ? "qs-tag--ok" : ""}">${escapeHtml(roleLabel)}</span>
              ${!ctx.isAdmin && user.isSubjectManager ? '<span class="qs-tag qs-tag--ok">学科管理员</span>' : ""}
            </div>
            <div class="acct-profile-sub-row">
              <span class="muted-text" style="font-size:0.76rem;">${orgText ? `所属：${escapeHtml(orgText)}` : "点击左侧头像可上传自定义头像（支持 JPG/PNG/GIF）"}</span>
              ${user.isOrgManager && user.directOrgs?.length ? user.directOrgs.map((o) => `<span class="qs-tag qs-tag--ok">管辖：${escapeHtml(o.pathLabel || o.name)}</span>`).join("") : ""}
            </div>
          </div>
        </div>
        <div class="acct-profile-actions">
          ${user.avatar ? '<button type="button" id="acct-avatar-reset" class="qs-btn qs-btn--secondary qs-btn--sm">恢复默认头像</button>' : ""}
          <button type="button" id="acct-nick" class="qs-btn qs-btn--secondary qs-btn--sm">修改昵称</button>
          <input id="acct-avatar-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
        </div>
      </div>
    </div>
    ${renderIdentitySectionHtml(user, ctx)}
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

const bindProfileTab = (container, ctx, signal) => {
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
            ${ACCT_TABS.map((t) => `
              <button type="button" class="acct-nav-btn ${t.id === activeTab ? "is-active" : ""}" data-acct-tab="${t.id}" role="tab" aria-selected="${t.id === activeTab}">
                <span class="acct-nav-ico" aria-hidden="true">${iconSvg(t.icon, 15)}</span>
                <span>${t.label}</span>
              </button>
            `).join("")}
          </nav>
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
  const ensureMounted = () => {
    if (mounted) return;
    mounted = true;
    container.replaceChildren(shellWrap, modalEl);
  };

  let cachedGoal = undefined;
  const renderActiveTab = async (tab) => {
    tabController?.abort();
    tabController = new AbortController();
    const tabSignal = tabController.signal;
    activeTab = tab;
    syncAccountUrlTab(tab);

    const meta = ACCT_TABS.find((t) => t.id === tab) || ACCT_TABS[0];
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
    if (tab === "security") {
      body.innerHTML = renderSecurityTabHtml(user, ctx);
      await bindSecurityTab(shellWrap, user, ctx, tabSignal);
    } else if (tab === "data") {
      ensureMounted();
      body.innerHTML = renderDataTabHtml(ctx);
      bindDataTab(container, ctx, tabSignal);
    } else if (tab === "prefs") {
      body.innerHTML = renderPrefsTabHtml(user, ctx);
      await bindPrefsTab(shellWrap, ctx, tabSignal, cachedGoal, (g) => { cachedGoal = g; });
    } else {
      body.innerHTML = renderProfileTabHtml(user, ctx);
      await bindProfileTab(shellWrap, ctx, tabSignal);
    }
  };

  shellWrap.querySelectorAll("[data-acct-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.acctTab;
      if (next && next !== activeTab) {
        void renderActiveTab(next).then(() => {
          if (!signal.aborted && activeTab === next) triggerOneShotAnimation(shellWrap.querySelector("#acct-tab-body"), "qs-subpanel-in", { timeoutMs: 160 });
        });
      }
    }, { signal });
  });

  if (activeTab === "prefs") {
    const res = await apiRequest("/api/user/learning-settings", { signal }).catch(() => null);
    if (signal.aborted) return;
    if (res) cachedGoal = res.dailyGoal || {};
  }
  await renderActiveTab(activeTab);
  if (signal.aborted) return;
  ensureMounted();
};
