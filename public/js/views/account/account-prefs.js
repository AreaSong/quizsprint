import {
  apiRequest,
  clearApiCache,
  escapeHtml,
  getFeaturePolicy,
  getGlobalSettings,
  saveGlobalSettings,
  showToast
} from "../../api.js";
import { resolveEffectiveTheme } from "../../features/appearance/appearance.js";
import { findThemeMeta, FONT_SCALES } from "../../features/appearance/theme-presets.js";
import { getEggSnapshot, openEasterCatalogModal } from "../../features/easter/easter-catalog.js";
import { syncUpdateRedDots } from "../../features/shell/update-notice.js";
import { renderSegmentedHtml, renderSwitchHtml } from "../../ui/index.js";

const EGG_MODES = [["full", "完整"], ["visual", "静默"], ["off", "关闭"]];
const CLEAR_STREAKS = [[1, "连对 1 次"], [2, "连对 2 次"], [3, "连对 3 次"]];

const getAppearanceSummaryText = (s) => {
  const effMeta = findThemeMeta(resolveEffectiveTheme(s.theme));
  const themeText = s.theme === "auto" ? `跟随系统（当前：${effMeta.label}）` : `${effMeta.label} · ${effMeta.desc}`;
  const fontLabel = FONT_SCALES.find(([k]) => k === (s.fontScale || "normal"))?.[1] || "标准";
  return `当前主题：${themeText} ｜ 字号：${fontLabel}`;
};

export const renderPrefsTabHtml = (user, ctx = {}) => {
  const s = getGlobalSettings();
  const snap = getEggSnapshot();
  const rank = snap.collector;
  const canHideRank = Boolean(ctx.isAdmin || getFeaturePolicy().allowUserHideLeaderboard !== false);
  const streak = [1, 2, 3].includes(Number(s.wrongClearStreak)) ? Number(s.wrongClearStreak) : 1;
  const eggMode = EGG_MODES.some(([k]) => k === s.eggMode) ? s.eggMode : "full";

  return `
    <div class="acct-section">
      <span class="acct-group-lbl">刷题节奏与目标（云端同步）</span>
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
      <span class="acct-group-lbl">外观、通知与隐私</span>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>界面外观与主题</strong>
          <span class="muted-text" id="acct-appearance-desc">${escapeHtml(getAppearanceSummaryText(s))}</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-open-appearance" class="qs-btn qs-btn--secondary qs-btn--sm">调整外观</button>
        </div>
      </div>
      ${renderSwitchHtml({
        id: "acct-update-dot",
        label: "系统更新红点提示",
        desc: "默认关闭；开启后，有新版本或题库更新时在页脚版本号旁显示红点提醒。",
        checked: Boolean(s.showUpdateDot),
        variant: "row",
        className: "acct-pref-row"
      })}
      ${renderSwitchHtml({
        id: "acct-auto-updates",
        label: "有版本或题目更新时自动弹出提示",
        desc: "默认关闭；开启后，有新版本或题库更新时自动弹出更新公告。",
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
          <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
            <strong>彩蛋氛围模式</strong>
            <span class="egg-rank-pill is-${escapeHtml(rank.tier)}">${escapeHtml(rank.icon)} ${escapeHtml(rank.label)} · ${snap.unlockedCount}/${snap.totalCount}</span>
          </div>
          <span class="muted-text">完整（连击音效 + 动效）/ 静默（仅提示无音效）/ 关闭（不触发彩蛋）。</span>
        </div>
        <div class="acct-row-ctrl">
          ${renderSegmentedHtml({
            items: EGG_MODES.map(([k, lbl]) => ({ value: k, label: lbl })),
            activeValue: eggMode, dataAttr: "egg-mode", ariaLabel: "彩蛋氛围模式"
          })}
          <button type="button" id="acct-open-eggs" class="qs-btn qs-btn--ghost qs-btn--sm">图鉴</button>
        </div>
      </div>
    </div>
  `;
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
      ? `已开启 · 每日 ${g.questions || 30} 题 / ${g.minutes || 30} 分钟（与学习中心实时联动）`
      : "未开启；打开右侧开关后，可在学习中心查看每日进度。";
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

  enabledEl.addEventListener("change", () => saveGoal(enabledEl.checked ? "已开启每日学习目标" : "已关闭每日学习目标"), { signal });
  [qEl, mEl].forEach((inp) => {
    inp.addEventListener("input", () => setDirty(true), { signal });
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); saveGoal("每日学习目标已保存"); } }, { signal });
  });
  saveBtn?.addEventListener("click", () => saveGoal("每日学习目标已保存"), { signal });
};

export const bindPrefsTab = (container, ctx, signal, preloadedGoal, onGoalSaved) => {
  const patchSetting = (patch, msg) => {
    saveGlobalSettings({ ...getGlobalSettings(), ...patch });
    if (msg) showToast(msg, "ok");
  };
  container.querySelector("#acct-open-eggs")?.addEventListener("click", openEasterCatalogModal, { signal });
  container.querySelector("#acct-open-appearance")?.addEventListener("click", (e) => { e.stopPropagation(); ctx.onToggleTheme?.(); }, { signal });
  container.querySelector("#acct-auto-next")?.addEventListener("change", (e) => patchSetting({ autoNext: Boolean(e.target.checked) }, e.target.checked ? "已开启答对自动下一题" : "已关闭答对自动下一题"), { signal });
  container.querySelector("#acct-shuffle-opts")?.addEventListener("change", (e) => patchSetting({ shuffleOptions: Boolean(e.target.checked) }, e.target.checked ? "已开启默认乱序选项" : "已关闭默认乱序选项"), { signal });
  container.querySelector("#acct-update-dot")?.addEventListener("change", (e) => {
    const on = Boolean(e.target.checked);
    patchSetting({ showUpdateDot: on }, on ? "已开启系统更新红点提示" : "已关闭系统更新红点提示");
    syncUpdateRedDots();
  }, { signal });
  container.querySelector("#acct-auto-updates")?.addEventListener("change", (e) => patchSetting({ autoPopupUpdates: Boolean(e.target.checked) }, e.target.checked ? "已开启自动更新提示" : "已关闭自动更新提示"), { signal });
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
  }, { signal });

  return hydrateDailyGoal(container, signal, preloadedGoal, onGoalSaved);
};
