import {
  apiRequest,
  clearApiCache,
  escapeHtml,
  getCloudUser,
  getFeaturePolicy,
  getGlobalSettings,
  saveGlobalSettings,
  showToast
} from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { resolveEffectiveTheme } from "../../features/appearance/appearance.js";
import { findThemeMeta, FONT_SCALES } from "../../features/appearance/theme-presets.js";
import { getEggSnapshot, openEasterCatalogModal } from "../../features/easter/easter-catalog.js";
import { renderAvatarCircle } from "../../features/shell/site-shell.js";
import { openFormDialog, renderEmptyStateHtml, renderPaneHtml, renderSegmentedHtml, renderSwitchHtml, triggerOneShotAnimation } from "../../ui/index.js";
import { bindDataTab, renderDataTabHtml } from "./account-data.js";
import { bindIdentitySection, renderIdentitySectionHtml } from "./account-identity-card.js";
import { bindSecurityTab, renderSecurityTabHtml } from "./account-security.js";

const ACCT_TABS = [
  { id: "profile", label: "资料与偏好" },
  { id: "security", label: "安全与设备" },
  { id: "data", label: "数据与工具" }
];
const VALID_TABS = new Set(ACCT_TABS.map((t) => t.id));
const EGG_MODES = [["full", "完整"], ["visual", "静默"], ["off", "关闭"]];
const CLEAR_STREAKS = [[1, "连对 1 次"], [2, "连对 2 次"], [3, "连对 3 次"]];

const syncAccountUrlTab = (tab) => {
  const nextHash = tab === "profile" ? "#account" : `#account?tab=${encodeURIComponent(tab)}`;
  if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
};

const renderGuestHtml = () => renderPaneHtml({
  bodyHtml: renderEmptyStateHtml({
    icon: "lock",
    title: "登录后使用个人中心",
    desc: "个人资料、刷题偏好、账号安全设备与学习数据备份都在这里。",
    actionHtml: '<button type="button" id="acct-login" class="qs-btn qs-btn--primary qs-btn--sm">立即登录</button>'
  })
});

const getAppearanceSummaryText = (s) => {
  const effMeta = findThemeMeta(resolveEffectiveTheme(s.theme));
  const themeText = s.theme === "auto" ? `跟随系统（当前：${effMeta.label}）` : `${effMeta.label} · ${effMeta.desc}`;
  const fontLabel = FONT_SCALES.find(([k]) => k === (s.fontScale || "normal"))?.[1] || "标准";
  return `当前主题：${themeText} ｜ 字号：${fontLabel}`;
};

const renderProfileTabHtml = (user, ctx) => {
  const s = getGlobalSettings();
  const snap = getEggSnapshot();
  const rank = snap.collector;
  const canHideRank = Boolean(ctx.isAdmin || getFeaturePolicy().allowUserHideLeaderboard !== false);
  const roleLabel = ctx.isAdmin ? "超级管理员" : (user.isOrgManager ? "班组管理员" : "学员");
  const orgText = user.orgPath || user.groupName || "";
  const streak = [1, 2, 3].includes(Number(s.wrongClearStreak)) ? Number(s.wrongClearStreak) : 1;
  const eggMode = EGG_MODES.some(([k]) => k === s.eggMode) ? s.eggMode : "full";

  return `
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
            ${!ctx.isAdmin && user.isSubjectManager ? `<span class="qs-tag qs-tag--ok">学科管理员</span>` : ""}
            ${orgText ? `<span class="qs-tag">${escapeHtml(orgText)}</span>` : ""}
          </div>
          <div class="acct-profile-sub-row">
            <span class="egg-rank-pill is-${escapeHtml(rank.tier)}">${escapeHtml(rank.icon)} ${escapeHtml(rank.label)}</span>
            <span class="muted-text" style="font-size:0.75rem;">彩蛋 ${snap.unlockedCount} / ${snap.totalCount} 枚${snap.muyuCount > 0 ? ` · 木鱼功德 ${snap.muyuCount}` : ""}</span>
            ${user.isOrgManager && user.directOrgs?.length ? user.directOrgs.map((o) => `<span class="qs-tag qs-tag--ok">管辖：${escapeHtml(o.pathLabel || o.name)}</span>`).join("") : ""}
          </div>
        </div>
      </div>
      <div class="acct-profile-actions">
        <button type="button" id="acct-avatar-pick" class="qs-btn qs-btn--secondary qs-btn--sm">${user.avatar ? "更换头像" : "上传头像"}</button>
        ${user.avatar ? '<button type="button" id="acct-avatar-reset" class="qs-btn qs-btn--ghost qs-btn--sm">恢复默认</button>' : ""}
        <button type="button" id="acct-nick" class="qs-btn qs-btn--secondary qs-btn--sm">修改昵称</button>
        <button type="button" id="acct-open-eggs" class="qs-btn qs-btn--ghost qs-btn--sm">彩蛋图鉴</button>
        <input id="acct-avatar-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
      </div>
    </div>

    ${renderIdentitySectionHtml(user, ctx)}

    <div class="acct-section">
      <span class="acct-group-lbl">学习默认偏好（云端同步）</span>
      <div class="acct-row" id="acct-goal-row">
        <div class="acct-row-text">
          <strong>每日学习目标</strong>
          <span class="muted-text" id="acct-goal-desc">正在读取云端学习目标...</span>
        </div>
        <div class="acct-goal-ctrl">
          <span class="acct-goal-fields" id="acct-goal-fields">
            <label class="acct-goal-input"><input type="number" id="acct-goal-q" min="1" max="500" value="30" aria-label="每日刷题目标（题/天）"><span>题/天</span></label>
            <label class="acct-goal-input"><input type="number" id="acct-goal-m" min="1" max="600" value="30" aria-label="每日学习时长目标（分/天）"><span>分/天</span></label>
            <button type="button" id="acct-goal-save" class="qs-btn qs-btn--secondary qs-btn--sm">保存</button>
          </span>
          ${renderSwitchHtml({ id: "acct-goal-enabled", title: "启用或关闭每日学习目标", variant: "inline" })}
        </div>
      </div>
      ${renderSwitchHtml({
        id: "acct-auto-next",
        label: "答对自动切换下一题",
        desc: "单选与判断题答对后自动跳到下一题，加快连续刷题节奏。",
        checked: s.autoNext !== false,
        variant: "row",
        className: "acct-pref-row"
      })}
      ${renderSwitchHtml({
        id: "acct-shuffle-opts",
        label: "默认随机打乱选项顺序",
        desc: "每次进入刷题时自动打乱 A/B/C/D 选项位置，避免机械记选项字母。",
        checked: Boolean(s.shuffleOptions),
        variant: "row",
        className: "acct-pref-row"
      })}
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>错题自动移出规则</strong>
          <span class="muted-text">在刷题或错题复习中连续答对达到指定次数后，自动移出错题本。</span>
        </div>
        ${renderSegmentedHtml({
          items: CLEAR_STREAKS.map(([n, lbl]) => ({ value: String(n), label: lbl })),
          activeValue: String(streak), dataAttr: "clear-streak", ariaLabel: "错题移出阈值"
        })}
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">通知、隐私与体验</span>
      ${renderSwitchHtml({
        id: "acct-auto-updates",
        label: "有版本或题目更新时自动弹出提示",
        desc: "默认关闭（仅页脚版本号红点提醒）；开启后有新内容会自动弹窗。",
        checked: Boolean(s.autoPopupUpdates),
        variant: "row",
        className: "acct-pref-row"
      })}
      ${renderSwitchHtml({
        id: "acct-hide",
        label: "排行榜隐藏我的姓名",
        renderLabel: (lbl) => `<span class="row-gap" style="gap:6px;"><span>${escapeHtml(lbl)}</span>${canHideRank ? "" : '<span class="qs-tag">组织要求实名</span>'}</span>`,
        desc: canHideRank ? "开启后他人看到的为匿名代号，你自己的视角仍显示真名。" : "当前组织策略已要求排行榜实名展示，无法隐藏姓名。",
        checked: Boolean(user.hideLeaderboard),
        disabled: !canHideRank,
        variant: "row",
        className: "acct-pref-row"
      })}
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>彩蛋氛围模式</strong>
          <span class="muted-text">完整（连击音效 + 动效）/ 静默（仅保留提示无音效）/ 关闭（不触发彩蛋）。</span>
        </div>
        ${renderSegmentedHtml({
          items: EGG_MODES.map(([k, lbl]) => ({ value: k, label: lbl })),
          activeValue: eggMode, dataAttr: "egg-mode", ariaLabel: "彩蛋氛围模式"
        })}
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>界面外观与主题</strong>
          <span class="muted-text" id="acct-appearance-desc">${escapeHtml(getAppearanceSummaryText(s))}</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-open-appearance" class="qs-btn qs-btn--secondary qs-btn--sm">调整外观</button>
        </div>
      </div>
    </div>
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

const hydrateDailyGoal = async (container, signal, preloadedGoal, onGoalSaved) => {
  const descEl = container.querySelector("#acct-goal-desc");
  const enabledEl = container.querySelector("#acct-goal-enabled");
  const fieldsEl = container.querySelector("#acct-goal-fields");
  const qEl = container.querySelector("#acct-goal-q");
  const mEl = container.querySelector("#acct-goal-m");
  const saveBtn = container.querySelector("#acct-goal-save");
  if (!descEl || !enabledEl || !qEl || !mEl) return;
  const setDirty = (dirty) => {
    if (!saveBtn) return;
    saveBtn.classList.toggle("qs-btn--primary", Boolean(dirty));
    saveBtn.classList.toggle("qs-btn--secondary", !dirty);
  };
  const syncGoalUi = (g) => {
    const on = g.enabled !== false;
    enabledEl.checked = on;
    if (fieldsEl) fieldsEl.hidden = !on;
    setDirty(false);
    descEl.textContent = on
      ? `已开启 · 目标每日 ${g.questions || 30} 题 / ${g.minutes || 30} 分钟（与学习中心实时联动）`
      : "未开启；打开右侧开关后，可设定每日目标并在学习中心显示进度条。";
  };
  const saveGoal = async (toastMsg) => {
    const payload = {
      enabled: Boolean(enabledEl.checked),
      questions: Math.max(1, Math.min(500, Number(qEl.value) || 30)),
      minutes: Math.max(1, Math.min(600, Number(mEl.value) || 30))
    };
    try {
      const res = await apiRequest("/api/user/daily-goal", { method: "PUT", body: JSON.stringify(payload) });
      if (signal.aborted) return;
      clearApiCache("/api/stats");
      const saved = res.dailyGoal || payload;
      onGoalSaved?.(saved);
      syncGoalUi(saved);
      showToast(toastMsg, "ok");
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    }
  };
  try {
    const g = preloadedGoal !== undefined
      ? (preloadedGoal || {})
      : ((await apiRequest("/api/user/learning-settings", { fresh: true, signal }))?.dailyGoal || {});
    if (signal.aborted) return;
    onGoalSaved?.(g);
    qEl.value = String(g.questions || 30);
    mEl.value = String(g.minutes || 30);
    syncGoalUi(g);
  } catch {
    if (!signal.aborted) descEl.textContent = "在学习中心展示你的每日刷题与学时目标进度。";
  }
  enabledEl.addEventListener("change", () => {
    saveGoal(enabledEl.checked ? "已开启每日学习目标" : "已关闭每日学习目标");
  }, { signal });
  [qEl, mEl].forEach((inp) => {
    inp.addEventListener("input", () => setDirty(true), { signal });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); saveGoal("每日学习目标已保存"); }
    }, { signal });
  });
  saveBtn?.addEventListener("click", () => {
    saveGoal("每日学习目标已保存");
  }, { signal });
};

const bindProfileTab = (container, ctx, signal, preloadedGoal, onGoalSaved) => {
  const avatarFile = container.querySelector("#acct-avatar-file");
  const pickAvatar = () => avatarFile?.click();
  container.querySelector("#acct-avatar-pick")?.addEventListener("click", pickAvatar, { signal });
  container.querySelector("#acct-avatar-btn")?.addEventListener("click", pickAvatar, { signal });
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
  container.querySelector("#acct-open-eggs")?.addEventListener("click", openEasterCatalogModal, { signal });
  container.querySelector("#acct-open-appearance")?.addEventListener("click", (e) => {
    e.stopPropagation();
    ctx.onToggleTheme?.();
  }, { signal });

  const patchSetting = (patch, msg) => {
    saveGlobalSettings({ ...getGlobalSettings(), ...patch });
    if (msg) showToast(msg, "ok");
  };
  container.querySelector("#acct-auto-next")?.addEventListener("change", (e) => {
    patchSetting({ autoNext: Boolean(e.target.checked) }, e.target.checked ? "已开启答对自动下一题" : "已关闭答对自动下一题");
  }, { signal });
  container.querySelector("#acct-shuffle-opts")?.addEventListener("change", (e) => {
    patchSetting({ shuffleOptions: Boolean(e.target.checked) }, e.target.checked ? "已开启默认乱序选项" : "已关闭默认乱序选项");
  }, { signal });
  container.querySelector("#acct-auto-updates")?.addEventListener("change", (e) => {
    patchSetting({ autoPopupUpdates: Boolean(e.target.checked) }, e.target.checked ? "已开启：有新更新时将自动弹出提示" : "已关闭：有新更新时仅显示红点提醒");
  }, { signal });
  container.querySelector("#acct-hide")?.addEventListener("change", async (e) => {
    const next = Boolean(e.target.checked);
    try {
      await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ hideLeaderboard: next }) });
      await ctx.onAuthChanged?.();
      showToast(next ? "已在排行榜隐藏姓名" : "排行榜已恢复显示姓名", "ok");
    } catch (err) {
      e.target.checked = !next;
      showToast(err.message, "bad");
    }
  }, { signal });
  container.querySelectorAll("[data-clear-streak]").forEach((btn) => btn.addEventListener("click", () => {
    const val = Number(btn.dataset.clearStreak) || 1;
    container.querySelectorAll("[data-clear-streak]").forEach((b) => b.classList.toggle("is-active", b === btn));
    patchSetting({ wrongClearStreak: val }, `错题移出阈值已设为连对 ${val} 次`);
  }, { signal }));
  container.querySelectorAll("[data-egg-mode]").forEach((btn) => btn.addEventListener("click", () => {
    const mode = btn.dataset.eggMode || "full";
    container.querySelectorAll("[data-egg-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
    patchSetting({ eggMode: mode }, `彩蛋氛围模式已切换为「${btn.textContent}」`);
  }, { signal }));

  window.addEventListener("qs-settings-saved", () => {
    const cur = getGlobalSettings();
    const el = container.querySelector("#acct-appearance-desc");
    if (el) el.textContent = getAppearanceSummaryText(cur);
    const curMode = EGG_MODES.some(([k]) => k === cur.eggMode) ? cur.eggMode : "full";
    container.querySelectorAll("[data-egg-mode]").forEach((b) => b.classList.toggle("is-active", b.dataset.eggMode === curMode));
    const curStreak = [1, 2, 3].includes(Number(cur.wrongClearStreak)) ? Number(cur.wrongClearStreak) : 1;
    container.querySelectorAll("[data-clear-streak]").forEach((b) => b.classList.toggle("is-active", Number(b.dataset.clearStreak) === curStreak));
  }, { signal });

  return Promise.all([
    hydrateDailyGoal(container, signal, preloadedGoal, onGoalSaved),
    bindIdentitySection(container, getCloudUser(), ctx, signal)
  ]);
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

  // 离屏构建壳层并等待首屏当前页签数据就绪，避免同步销毁路由骨架后出现“正在读取...”二阶段跳动
  const stage = document.createElement("div");
  const headHtml = `
    <div class="acct-top-tabs" role="tablist" aria-label="个人中心导航">
      ${ACCT_TABS.map((t) => `<button type="button" class="learn-top-tab ${t.id === activeTab ? "is-active" : ""}" data-acct-tab="${t.id}" role="tab" aria-selected="${t.id === activeTab}">${t.label}</button>`).join("")}
    </div>
    <span class="muted-text" style="font-size:0.75rem;">${escapeHtml(user.nickname || user.username)} · 云端同步</span>
  `;

  stage.innerHTML = `
    ${renderPaneHtml({
      headClass: "learn-top-head",
      headHtml,
      bodyId: "acct-tab-body",
      bodyClass: "acct-pane-body",
      bodyHtml: ""
    })}
    <div id="acct-modal" class="modal-backdrop" hidden></div>
  `;

  const paneEl = stage.firstElementChild;
  const modalEl = stage.querySelector("#acct-modal");
  let mounted = false;
  const ensureMounted = () => {
    if (mounted) return;
    mounted = true;
    container.replaceChildren(paneEl, modalEl);
  };

  let cachedGoal = undefined;
  const renderActiveTab = async (tab) => {
    tabController?.abort();
    tabController = new AbortController();
    const tabSignal = tabController.signal;
    activeTab = tab;
    syncAccountUrlTab(tab);
    paneEl.querySelectorAll("[data-acct-tab]").forEach((btn) => {
      const on = btn.dataset.acctTab === tab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", String(on));
    });
    const body = paneEl.querySelector("#acct-tab-body");
    if (!body) return;
    if (tab === "security") {
      body.innerHTML = renderSecurityTabHtml(user, ctx);
      await bindSecurityTab(paneEl, user, ctx, tabSignal);
    } else if (tab === "data") {
      ensureMounted();
      body.innerHTML = renderDataTabHtml(ctx);
      bindDataTab(container, ctx, tabSignal);
    } else {
      body.innerHTML = renderProfileTabHtml(user, ctx);
      await bindProfileTab(paneEl, ctx, tabSignal, cachedGoal, (g) => { cachedGoal = g; });
    }
  };

  paneEl.querySelectorAll("[data-acct-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.acctTab;
      if (next && next !== activeTab) {
        void renderActiveTab(next).then(() => {
          if (!signal.aborted && activeTab === next) triggerOneShotAnimation(paneEl.querySelector("#acct-tab-body"), "qs-subpanel-in", { timeoutMs: 160 });
        });
      }
    }, { signal });
  });

  if (activeTab === "profile") {
    const res = await apiRequest("/api/user/learning-settings", { signal }).catch(() => null);
    if (signal.aborted) return;
    if (res) cachedGoal = res.dailyGoal || {};
  }
  await renderActiveTab(activeTab);
  if (signal.aborted) return;
  ensureMounted();
};
