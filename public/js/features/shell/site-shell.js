import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { FALLBACK_APP_VERSION, parseVersionStage } from "../../core/version-stage.js";
import { bindModalBackdropClose, closeStaticModal, openStaticModal } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { notifyPopoverOpen } from "../../ui/surfaces.js";
import { syncUpdateRedDots } from "./update-notice.js";

let todoFloatModPromise = null;
let todoFloatMod = null;
let todoTogglePending = false;
const loadTodoFloat = () => {
  if (!todoFloatModPromise) {
    todoFloatModPromise = import("./todo-float.js")
      .then((m) => { todoFloatMod = m; return m; })
      .catch((err) => { todoFloatModPromise = null; throw err; });
  }
  return todoFloatModPromise;
};

let msgPopoverModPromise = null;
let msgPopoverMod = null;
const loadMsgPopover = () => {
  if (!msgPopoverModPromise) {
    msgPopoverModPromise = import("./message-popover.js")
      .then((m) => { msgPopoverMod = m; return m; })
      .catch((err) => { msgPopoverModPromise = null; throw err; });
  }
  return msgPopoverModPromise;
};

const countOpenTodos = (rawText) => {
  let count = 0;
  for (const line of String(rawText || "").split(/\r?\n/)) {
    const m = line.match(/^- \[([ xX\/~\?-])\]\s+(.*)$/);
    if (m) {
      if (m[1].toLowerCase() !== "x" && m[2].trim()) count += 1;
    } else if (line.startsWith("- ") && line.slice(2).trim()) {
      count += 1;
    }
  }
  return count;
};

const SAFE_AVATAR_RE = /^\/uploads\/[a-zA-Z0-9._-]+$/;

/** 渲染用户圆形头像（有上传头像时显示图片，否则显示首字母） */
export const renderAvatarCircle = (user, { cls = "avatar-circle", size = 0, fallbackName = "", lazy = false } = {}) => {
  const name = String(fallbackName || user?.nickname || user?.username || "用").trim() || "用";
  const initial = name.slice(0, 1).toUpperCase();
  const avatar = SAFE_AVATAR_RE.test(String(user?.avatar || "")) ? user.avatar : "";
  const frame = ["star", "jade", "gilded"].includes(user?.preferences?.avatarFrame) ? ` avatar-frame--${user.preferences.avatarFrame}` : "";
  const style = size > 0 ? ` style="width:${size}px;height:${size}px;font-size:${Math.max(11, Math.round(size * 0.44))}px;"` : "";
  if (avatar) {
    return `<span class="${cls}${frame} has-img"${style}><img src="${escapeHtml(avatar)}" alt="${escapeHtml(name)}"${lazy ? ' loading="lazy"' : ""} decoding="async"></span>`;
  }
  return `<span class="${cls}${frame}"${style}>${escapeHtml(initial)}</span>`;
};

let latestSiteInfo = null;
let latestIsAdmin = false;
let changelogClickBound = false;
let todoShellBound = false;

const syncTopTodoButton = () => {
  const btn = document.getElementById("top-todo-btn");
  const badge = document.getElementById("top-todo-badge");
  if (!btn) return;
  if (!latestIsAdmin) {
    btn.hidden = true;
    btn.classList.remove("active");
    todoFloatMod?.closeTodoFloat();
    return;
  }
  btn.hidden = true;
  const openCount = countOpenTodos(latestSiteInfo?.todo || "");
  if (badge) {
    badge.hidden = openCount <= 0;
    badge.textContent = openCount > 99 ? "99+" : String(openCount);
  }
  btn.classList.toggle("has-dirty", Boolean(latestSiteInfo?.todoMeta?.dirtyInDb));
  todoFloatMod?.syncOpenTodoFloat(latestSiteInfo);
};

const triggerTodoFloatToggle = (opts) => {
  if (!latestIsAdmin || todoTogglePending) return;
  todoTogglePending = true;
  void loadTodoFloat()
    .then((m) => { if (latestIsAdmin) m.toggleTodoFloat(latestSiteInfo, opts); })
    .catch(() => {})
    .finally(() => { todoTogglePending = false; });
};

export const openTodoFloatDirect = () => triggerTodoFloatToggle();

const ensureTodoShellBindings = () => {
  if (todoShellBound) return;
  todoShellBound = true;
  document.getElementById("top-todo-btn")?.addEventListener("click", () => {
    if (!latestIsAdmin) return;
    if (String(window.location.hash || "").split("?")[0] === "#todo") {
      window.location.hash = "#banks";
      setTimeout(() => triggerTodoFloatToggle({ forceOpen: true }), 40);
      return;
    }
    triggerTodoFloatToggle();
  });
  window.addEventListener("qs:todo-updated", (e) => {
    const d = e.detail;
    if (!d || typeof d.todo !== "string") return;
    if (latestSiteInfo) {
      latestSiteInfo.todo = d.todo;
      latestSiteInfo.todoMeta = d.todoMeta || null;
    }
    syncTopTodoButton();
  });
  window.addEventListener("keydown", (e) => {
    if (!latestIsAdmin || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.code !== "KeyT" && String(e.key || "").toLowerCase() !== "t") return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable) return;
    e.preventDefault();
    triggerTodoFloatToggle();
  });
};

export const openChangelogModal = (info, isAdmin = latestIsAdmin) =>
  import("./changelog-modal.js").then((m) => m.openChangelogModal(info, isAdmin));

/** 将站点名称、公告栏与页脚版本应用到全局外壳 */
export const applySiteInfo = (info, isAdmin, { preloadedUnread } = {}) => {
  if (isAdmin !== undefined) latestIsAdmin = Boolean(isAdmin);
  latestSiteInfo = info;
  ensureTodoShellBindings();
  syncTopTodoButton();
  if (!info) return;
  if (!changelogClickBound) {
    changelogClickBound = true;
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".js-open-changelog")) return;
      notifyPopoverOpen(document.getElementById("changelog-modal"));
      openChangelogModal(latestSiteInfo, latestIsAdmin);
    });
  }
  const cfg = info.siteConfig || {};
  const name = cfg.siteName || "QuizSprint";
  const sub = cfg.subtitle !== undefined ? cfg.subtitle : "Question Bank";
  const nameEl = document.getElementById("site-brand-name");
  const subEl = document.getElementById("site-brand-sub");
  if (nameEl) nameEl.textContent = name;
  if (subEl) subEl.textContent = sub;
  document.title = `${name} · 自托管题库与在线考试学习平台`;

  const footerNoteEl = document.getElementById("site-footer-note");
  if (footerNoteEl && cfg.footerNote) footerNoteEl.textContent = cfg.footerNote;

  const verBtn = document.getElementById("app-version-btn");
  if (verBtn) {
    const ver = info.version || FALLBACK_APP_VERSION;
    const stageMeta = parseVersionStage(ver);
    verBtn.textContent = `v${ver}`;
    verBtn.title = `当前${stageMeta.stageLabel} v${ver} · 查看版本更新日志与题库动态`;
    verBtn.onclick = () => openChangelogModal(latestSiteInfo, latestIsAdmin);
  }
  syncUpdateRedDots(info, getCloudUser());
  const maint = info?.securityPublic?.maintenance || {};
  const hasAnnOrMaint = Boolean(maint.enabled || maint.readonly || (Array.isArray(info?.announcements) && info.announcements.length > 0));
  const annBarEl = document.getElementById("site-announcement-bar");
  if (hasAnnOrMaint || (annBarEl && !annBarEl.hidden)) {
    void import("./announcement-center.js").then((m) => m.renderAnnouncementBar(info, { isAdmin: latestIsAdmin }));
  }
  const curUser = getCloudUser();
  if (curUser) {
    void loadMsgPopover()
      .then((m) => { if (getCloudUser()) m.syncTopMessageBell(info, { preloadedUnread }); })
      .catch(() => {});
  } else if (msgPopoverMod) {
    msgPopoverMod.syncTopMessageBell(info);
  } else {
    const msgBadge = document.getElementById("top-msg-badge");
    if (msgBadge) msgBadge.hidden = true;
  }
};

/** 首次空库访问时引导创建管理员与站点名称 */
export const maybeOpenSetupWizard = (info, onCompleted) => {
  if (!info?.needsSetup) return;
  const modal = document.getElementById("site-modal");
  if (!modal) return;
  openStaticModal(modal);
  modal.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:460px;">
      <div class="modal-head">
        <h3>首次部署初始化向导</h3>
        <button type="button" id="setup-skip" class="btn ghost tiny" data-modal-close>稍后配置</button>
      </div>
      <form id="setup-form" class="stack-form">
        <div class="modal-body stack-form">
          <p class="muted-text" style="margin:0;">检测到当前系统尚未创建管理员账号，请填写部署凭据（环境变量 <code>SETUP_TOKEN</code> / <code>ADMIN_PASSWORD</code> 或服务器数据目录下的 <code>.setup-token</code> 内容）并创建首个管理员账号。</p>
          <label><span>部署初始化凭据</span><input id="st-setup-token" type="password" required placeholder="输入 SETUP_TOKEN / ADMIN_PASSWORD 或 .setup-token 内容"></label>
          <label><span>站点名称</span><input id="st-site-name" value="${escapeHtml(info.siteConfig?.siteName || "QuizSprint")}" required></label>
          <label><span>管理员用户名（2-24位）</span><input id="st-admin-user" value="admin" required></label>
          <label><span>管理员昵称</span><input id="st-admin-nick" value="管理员" required></label>
          <label><span>管理员登录密码（至少 4 位）</span><input id="st-admin-pass" type="password" required placeholder="请牢记此密码"></label>
        </div>
        <div class="modal-foot">
          <button type="submit" class="btn primary">完成初始化并登录</button>
        </div>
      </form>
    </div>
  `;
  const closeSetup = bindModalBackdropClose(modal, () => { modal.hidden = true; });
  modal.querySelector("#setup-skip").addEventListener("click", closeSetup);
  modal.querySelector("#setup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiRequest("/api/setup", {
        method: "POST",
        body: JSON.stringify({
          setupToken: modal.querySelector("#st-setup-token").value.trim(),
          siteName: modal.querySelector("#st-site-name").value.trim(),
          username: modal.querySelector("#st-admin-user").value.trim(),
          nickname: modal.querySelector("#st-admin-nick").value.trim(),
          password: modal.querySelector("#st-admin-pass").value
        })
      });
      closeSetup();
      showToast("系统初始化完成，已自动登录管理员", "ok");
      await onCompleted?.();
    } catch (err) {
      showToast(err.message, "bad");
    }
  });
};

export const exportMyProgressJson = async () => {
  try {
    const data = await apiRequest("/api/user/progress/export");
    const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: "application/json;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `quizsprint-progress-${data.username || "user"}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    showToast("学习进度与笔记已导出", "ok");
  } catch (err) {
    showToast(err.message, "bad");
  }
};

export const triggerImportMyProgress = (onDone) => {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const payload = JSON.parse(await file.text());
      const res = await apiRequest("/api/user/progress/import", { method: "POST", body: JSON.stringify(payload) });
      showToast(`已导入 ${res.importedBanks || 0} 个题库的刷题进度与笔记`, "ok");
      await onDone?.();
    } catch (err) {
      showToast(err.message || "进度文件解析失败", "bad");
    }
  };
  input.click();
};

const buildForceChangePwdHtml = (user) => `
  <div class="modal-card modal-shell" style="max-width:440px;">
    <div class="modal-head">
      <h3>首次登录请修改初始密码</h3>
      <span class="badge warn">必须完成</span>
    </div>
    <form id="fcp-form" class="stack-form" novalidate>
      <div class="modal-body stack-form">
        <p class="muted-text" style="margin:0;line-height:1.6;">账号 <strong>${escapeHtml(user.username)}</strong> 当前仍在使用管理员分配的初始密码，请立即修改为您的个人密码后继续使用。</p>
        <label>
          <span>当前初始密码</span>
          <div class="auth-pwd-wrap">
            <input id="fcp-old" type="password" required autocomplete="current-password" placeholder="请输入管理员分配的初始密码">
            <button type="button" id="fcp-old-eye" class="qs-btn qs-btn--ghost qs-btn--sm auth-eye-btn" title="显示/隐藏密码" aria-label="显示或隐藏密码"></button>
          </div>
        </label>
        <label>
          <span>新密码（至少 4 位，不能与初始密码相同）</span>
          <div class="auth-pwd-wrap">
            <input id="fcp-new" type="password" required autocomplete="new-password" placeholder="请输入新的个人密码">
            <button type="button" id="fcp-new-eye" class="qs-btn qs-btn--ghost qs-btn--sm auth-eye-btn" title="显示/隐藏密码" aria-label="显示或隐藏密码"></button>
          </div>
        </label>
        <label>
          <span>确认新密码</span>
          <div class="auth-pwd-wrap">
            <input id="fcp-confirm" type="password" required autocomplete="new-password" placeholder="再次输入新密码">
            <button type="button" id="fcp-confirm-eye" class="qs-btn qs-btn--ghost qs-btn--sm auth-eye-btn" title="显示/隐藏密码" aria-label="显示或隐藏密码"></button>
          </div>
        </label>
      </div>
      <div class="modal-foot" style="justify-content:space-between;">
        <button type="button" id="fcp-logout" class="btn ghost tiny">退出登录</button>
        <button type="submit" id="fcp-submit" class="btn primary">确认修改并继续</button>
      </div>
    </form>
  </div>
`;

/** 管理员新建账号首次登录时强制弹出不可跳过的改密弹窗 */
export const ensureForceChangePasswordModal = (user, { onChanged, onLogout } = {}) => {
  const modal = document.getElementById("site-modal");
  if (!modal || !user?.mustChangePassword) return false;
  if (!modal.hidden && modal.querySelector("#fcp-form")) return true;
  modal.dataset.lockDismiss = "1";
  openStaticModal(modal);
  modal.innerHTML = buildForceChangePwdHtml(user);

  for (const [btnSel, inpSel] of [["#fcp-old-eye", "#fcp-old"], ["#fcp-new-eye", "#fcp-new"], ["#fcp-confirm-eye", "#fcp-confirm"]]) {
    const b = modal.querySelector(btnSel);
    const inp = modal.querySelector(inpSel);
    if (!b || !inp) continue;
    const sync = () => { const s = inp.type === "text"; b.innerHTML = iconSvg(s ? "eyeOff" : "eye", 15); b.title = s ? "隐藏密码" : "显示密码"; };
    sync();
    b.addEventListener("click", () => { inp.type = inp.type === "password" ? "text" : "password"; sync(); inp.focus(); });
  }

  const cleanup = () => { delete modal.dataset.lockDismiss; closeStaticModal(modal, () => { modal.innerHTML = ""; }); };
  modal.querySelector("#fcp-logout").addEventListener("click", async () => { cleanup(); await onLogout?.(); });
  modal.querySelector("#fcp-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const oldPassword = modal.querySelector("#fcp-old").value;
    const newPassword = modal.querySelector("#fcp-new").value;
    const confirmPwd = modal.querySelector("#fcp-confirm").value;
    if (!oldPassword) { modal.querySelector("#fcp-old")?.focus(); return showToast("请输入当前初始密码", "bad"); }
    if (newPassword.length < 4) return showToast("新密码至少需要 4 位", "bad");
    if (newPassword !== confirmPwd) return showToast("两次输入的新密码不一致", "bad");
    if (newPassword === oldPassword) return showToast("新密码不能与初始密码相同", "bad");
    const submitBtn = modal.querySelector("#fcp-submit");
    submitBtn.disabled = true;
    try {
      await apiRequest("/api/user/password", { method: "POST", body: JSON.stringify({ oldPassword, newPassword }) });
      cleanup();
      showToast("密码修改成功，欢迎使用！", "ok");
      await onChanged?.();
    } catch (err) {
      submitBtn.disabled = false;
      showToast(err.message, "bad");
    }
  });
  modal.querySelector("#fcp-old").focus();
  return true;
};
