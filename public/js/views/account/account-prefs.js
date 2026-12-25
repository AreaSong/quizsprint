import { apiRequest, clearApiCache, escapeHtml, getFeaturePolicy, getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { applyAppearance, resolveEffectiveTheme } from "../../features/appearance/appearance.js";
import { ACCENT_OPTIONS, findThemeMeta, FONT_SCALES, THEME_OPTIONS } from "../../features/appearance/theme-presets.js";
import { syncUpdateRedDots } from "../../features/shell/update-notice.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml, renderSwitchHtml } from "../../ui/index.js";
import { openShortcutsModal } from "./account-data.js";

const CLEAR_STREAKS = [[1, "连对 1 次"], [2, "连对 2 次"], [3, "连对 3 次"]];
const STRATEGY_OPTS = [["default", "默认顺序"], ["unansweredFirst", "未做优先"], ["wrongFirst", "错题优先"]];
const DENSITY_OPTS = [["compact", "紧凑"], ["normal", "标准"], ["relaxed", "宽松"]];

const getAppearanceSummaryText = (s) => {
  const effMeta = findThemeMeta(resolveEffectiveTheme(s.theme));
  const themeText = s.theme === "auto" ? `跟随系统（当前：${effMeta.label}）` : `${effMeta.label} · ${effMeta.desc}`;
  const fontLabel = FONT_SCALES.find(([k]) => k === (s.fontScale || "normal"))?.[1] || "标准";
  return `当前主题：${themeText} ｜ 字号：${fontLabel}`;
};

/** 独立子页「刷题偏好」（#account?tab=prefs） */
export const renderPrefsTabHtml = () => {
  const s = getGlobalSettings();
  const streak = [1, 2, 3].includes(Number(s.wrongClearStreak)) ? Number(s.wrongClearStreak) : 1;
  const strategy = STRATEGY_OPTS.some(([k]) => k === s.strategy) ? s.strategy : "default";
  return `
    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("trophy", 14)}<span>目标、出题与错题机制（云端同步）</span></span>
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
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>默认出题策略</strong>
          <span class="muted-text">进入顺序刷题时的默认排题优先级，与刷题页工具栏实时双向同步。</span>
        </div>
        ${renderSegmentedHtml({
          items: STRATEGY_OPTS.map(([k, lbl]) => ({ value: k, label: lbl })),
          activeValue: strategy, dataAttr: "prac-strategy", ariaLabel: "默认出题策略"
        })}
      </div>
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
      ${renderSwitchHtml({
        id: "acct-show-analysis",
        label: "自动展开答案解析",
        desc: "作答提交或背题模式下自动展示题目详细解析与知识点提示。",
        checked: s.showAnalysis !== false,
        variant: "row",
        className: "acct-pref-row"
      })}
      ${renderSwitchHtml({
        id: "acct-immersive",
        label: "默认进入沉浸专注模式",
        desc: "打开在线刷题时自动收起左右侧栏，提供无干扰大屏做题视野。",
        checked: Boolean(s.immersive),
        variant: "row",
        className: "acct-pref-row"
      })}
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("sliders", 14)}<span>刷题与背题交互习惯</span></span>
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
      ${renderSwitchHtml({
        id: "acct-recite-mode",
        label: "默认进入背题模式",
        desc: "打开题库练习时自动直接显示参考答案与解析，适合考前速记冲刺。",
        checked: Boolean(s.reciteMode),
        variant: "row",
        className: "acct-pref-row"
      })}
      ${renderSwitchHtml({
        id: "acct-recite-mask",
        label: "背题遮罩自测（Space 翻卡）",
        desc: "背题模式下默认模糊遮住正确答案，先回忆再按空格键揭晓检验。",
        checked: Boolean(s.reciteMask),
        variant: "row",
        className: "acct-pref-row"
      })}
      ${renderSwitchHtml({
        id: "acct-notes-open",
        label: "刷题页右侧笔记栏默认展开",
        desc: "宽屏刷题时自动展开右侧个人笔记与 AI 助教面板，方便随手记思路。",
        checked: s.notesCollapsed === false,
        variant: "row",
        className: "acct-pref-row"
      })}
    </div>
    <div class="acct-section acct-span-full">
      <div class="acct-row">
        <div class="acct-row-text"><strong>${iconSvg("list", 14)} 刷题与背题键盘快捷键</strong><span class="muted-text">支持方向键切题、空格翻卡揭晓、F 收藏、M 斩题、I 呼出 AI 解析等 11 项全键盘操作。</span></div>
        <div class="acct-row-ctrl"><button type="button" id="acct-prefs-shortcuts" class="qs-btn qs-btn--secondary qs-btn--sm">查看快捷键</button></div>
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

export const bindPrefsTab = (container, _ctx, signal, preloadedGoal, onGoalSaved) => {
  const patchSetting = (patch, msg) => { saveGlobalSettings({ ...getGlobalSettings(), ...patch }); if (msg) showToast(msg, "ok"); };
  container.querySelector("#acct-auto-next")?.addEventListener("change", (e) => patchSetting({ autoNext: Boolean(e.target.checked) }, e.target.checked ? "已开启答对自动下一题" : "已关闭答对自动下一题"), { signal });
  container.querySelector("#acct-shuffle-opts")?.addEventListener("change", (e) => patchSetting({ shuffleOptions: Boolean(e.target.checked) }, e.target.checked ? "已开启默认乱序选项" : "已关闭默认乱序选项"), { signal });
  container.querySelector("#acct-recite-mode")?.addEventListener("change", (e) => patchSetting({ reciteMode: Boolean(e.target.checked) }, e.target.checked ? "已设为默认进入背题模式" : "已关闭默认背题模式"), { signal });
  container.querySelector("#acct-recite-mask")?.addEventListener("change", (e) => patchSetting({ reciteMask: Boolean(e.target.checked) }, e.target.checked ? "已开启背题遮罩自测" : "已关闭背题遮罩自测"), { signal });
  container.querySelector("#acct-show-analysis")?.addEventListener("change", (e) => patchSetting({ showAnalysis: Boolean(e.target.checked) }, e.target.checked ? "已开启自动展开解析" : "已关闭自动展开解析"), { signal });
  container.querySelector("#acct-immersive")?.addEventListener("change", (e) => patchSetting({ immersive: Boolean(e.target.checked) }, e.target.checked ? "已设为默认沉浸专注模式" : "已关闭默认沉浸模式"), { signal });
  container.querySelector("#acct-notes-open")?.addEventListener("change", (e) => patchSetting({ notesCollapsed: !e.target.checked }, e.target.checked ? "已设为默认展开右侧笔记栏" : "已设为默认折叠右侧笔记栏"), { signal });
  container.querySelectorAll("[data-prac-strategy]").forEach((btn) => btn.addEventListener("click", () => {
    const val = btn.dataset.pracStrategy || "default";
    container.querySelectorAll("[data-prac-strategy]").forEach((b) => b.classList.toggle("is-active", b === btn));
    patchSetting({ strategy: val }, `默认出题策略已切换为「${btn.textContent}」`);
  }, { signal }));
  container.querySelectorAll("[data-clear-streak]").forEach((btn) => btn.addEventListener("click", () => {
    const val = Number(btn.dataset.clearStreak) || 1;
    container.querySelectorAll("[data-clear-streak]").forEach((b) => b.classList.toggle("is-active", b === btn));
    patchSetting({ wrongClearStreak: val }, `错题移出阈值已设为连对 ${val} 次`);
  }, { signal }));
  container.querySelector("#acct-prefs-shortcuts")?.addEventListener("click", () => openShortcutsModal(container.querySelector("#acct-modal"), signal), { signal });
  return hydrateDailyGoal(container, signal, preloadedGoal, onGoalSaved);
};

/** 独立子页「外观与显示」（#account?tab=appearance） */
export const renderAppearanceTabHtml = () => {
  const s = getGlobalSettings();
  return `
    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("sparkles", 14)}<span>双色主题预设（一键切换）</span></span>
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
          <span class="acct-theme-dot" aria-hidden="true"></span>
          <span class="muted-text" id="acct-appearance-desc" style="font-size:0.75rem;">${escapeHtml(getAppearanceSummaryText(s))}</span>
          <button type="button" id="acct-theme-auto" class="qs-btn ${s.theme === "auto" ? "qs-btn--primary" : "qs-btn--ghost"} qs-btn--sm">跟随系统</button>
          <button type="button" id="acct-open-appearance" class="qs-btn qs-btn--secondary qs-btn--sm">360° 调色盘 →</button>
        </div>
      </div>
      <div class="acct-theme-grid">
        ${THEME_OPTIONS.map((t) => `
          <button type="button" class="acct-theme-card ${s.theme === t.id ? "is-active" : ""}" data-quick-theme="${t.id}">
            <span class="acct-swatch-btn ${s.theme === t.id ? "is-active" : ""}" style="background:linear-gradient(135deg,${t.left} 50%,${t.right} 50%);"></span>
            <span class="acct-badge-meta">
              <strong class="acct-badge-name">${escapeHtml(t.label)}</strong>
              <span class="acct-badge-desc">${escapeHtml(t.desc)}</span>
            </span>
          </button>
        `).join("")}
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("sliders", 14)}<span>排版与密度</span></span>
      <div class="acct-row">
        <div class="acct-row-text"><strong>全局字号</strong><span class="muted-text">控制正文、选项与表格的基准字号。</span></div>
        ${renderSegmentedHtml({ items: FONT_SCALES.map(([k, lbl]) => ({ value: k, label: lbl })), activeValue: s.fontScale || "normal", dataAttr: "font-scale", ariaLabel: "字号档位" })}
      </div>
      <div class="acct-row">
        <div class="acct-row-text"><strong>界面密度</strong><span class="muted-text">控制卡片留白与行高节奏。</span></div>
        ${renderSegmentedHtml({ items: DENSITY_OPTS.map(([k, lbl]) => ({ value: k, label: lbl })), activeValue: s.density || "normal", dataAttr: "ui-density", ariaLabel: "界面密度" })}
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("eye", 14)}<span>动效与背景氛围</span></span>
      ${renderSwitchHtml({
        id: "acct-reduced-motion",
        label: "精简动效（无障碍降级）",
        desc: "减少页面切换与浮层过渡动画，适合偏爱极速响应或对动态敏感的用户。",
        checked: Boolean(s.reducedMotion),
        variant: "row",
        className: "acct-pref-row"
      })}
      <div class="acct-row">
        <div class="acct-row-text"><strong>背景光晕氛围</strong><span class="muted-text">切换页面底部的柔和主题光晕或极简纯净平铺背景。</span></div>
        ${renderSegmentedHtml({ items: [{ value: "soft", label: "柔和光晕" }, { value: "flat", label: "纯净平铺" }], activeValue: s.ambient === "flat" ? "flat" : "soft", dataAttr: "ui-ambient", ariaLabel: "背景光晕氛围" })}
      </div>
    </div>

    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("sparkles", 14)}<span>全局强调色与 360° 色相微调</span></span>
        <span class="muted-text" style="font-size:0.75rem;">实时联动全站按钮、选中态、进度条与顶部 Logo 配色</span>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>预设强调色</strong>
          <span class="muted-text">默认跟随当前双色主题，也可自由锁定 8 套独立渐变主色。</span>
        </div>
        <div class="acct-accent-row">
          <button type="button" class="qs-btn ${(s.accent || "theme") === "theme" ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm js-acct-accent" data-accent="theme">跟随主题</button>
          ${ACCENT_OPTIONS.map((a) => `<button type="button" class="acct-accent-pill ${s.accent === a.id ? "is-active" : ""} js-acct-accent" data-accent="${a.id}" title="${escapeHtml(a.label)}"><span class="acct-accent-dot" style="background:${a.grad};"></span><span>${escapeHtml(a.label)}</span></button>`).join("")}
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;">
            <strong>360° 自定义色相</strong>
            <code id="acct-hue-val">${Math.round(Number(s.customHue ?? 224))}°</code>
          </div>
          <span class="muted-text">拖动滑块可调出任意主色，实时预览无卡顿。</span>
        </div>
        <div class="acct-row-ctrl" style="min-width:240px;">
          <input id="acct-hue-range" type="range" min="0" max="359" value="${Math.round(Number(s.customHue ?? 224))}" aria-label="自定义强调色色相" style="width:180px;">
          <button type="button" id="acct-hue-reset" class="qs-btn qs-btn--ghost qs-btn--sm">恢复默认</button>
        </div>
      </div>
    </div>
  `;
};

export const bindAppearanceTab = (container, ctx, signal) => {
  const patchSetting = (patch, msg) => { saveGlobalSettings({ ...getGlobalSettings(), ...patch }); applyAppearance(false); if (msg) showToast(msg, "ok"); };
  container.querySelector("#acct-open-appearance")?.addEventListener("click", (e) => { e.stopPropagation(); ctx.onToggleTheme?.(); }, { signal });
  const syncAutoBtn = (isAuto) => {
    const ab = container.querySelector("#acct-theme-auto");
    if (!ab) return;
    ab.classList.toggle("qs-btn--primary", isAuto);
    ab.classList.toggle("qs-btn--ghost", !isAuto);
  };
  container.querySelector("#acct-theme-auto")?.addEventListener("click", () => {
    container.querySelectorAll("[data-quick-theme]").forEach((b) => { b.classList.remove("is-active"); b.querySelector(".acct-swatch-btn")?.classList.remove("is-active"); });
    syncAutoBtn(true);
    patchSetting({ theme: "auto", eyeCare: false }, "已设为跟随系统浅/深主题");
  }, { signal });
  container.querySelectorAll("[data-quick-theme]").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.quickTheme || "bay";
    syncAutoBtn(false);
    container.querySelectorAll("[data-quick-theme]").forEach((b) => {
      const on = b === btn;
      b.classList.toggle("is-active", on);
      b.querySelector(".acct-swatch-btn")?.classList.toggle("is-active", on);
    });
    patchSetting({ theme: id, eyeCare: id === "leaf" }, `主题已切换为「${findThemeMeta(id).label}」`);
  }, { signal }));
  container.querySelectorAll("[data-font-scale]").forEach((btn) => btn.addEventListener("click", () => {
    container.querySelectorAll("[data-font-scale]").forEach((b) => b.classList.toggle("is-active", b === btn));
    patchSetting({ fontScale: btn.dataset.fontScale || "normal" }, `字号已切换为「${btn.textContent}」`);
  }, { signal }));
  container.querySelectorAll("[data-ui-density]").forEach((btn) => btn.addEventListener("click", () => {
    container.querySelectorAll("[data-ui-density]").forEach((b) => b.classList.toggle("is-active", b === btn));
    patchSetting({ density: btn.dataset.uiDensity || "normal" }, `界面密度已切换为「${btn.textContent}」`);
  }, { signal }));
  container.querySelector("#acct-reduced-motion")?.addEventListener("change", (e) => {
    const on = Boolean(e.target.checked);
    patchSetting({ reducedMotion: on }, on ? "已开启精简动效" : "已恢复标准微动效");
  }, { signal });
  container.querySelectorAll("[data-ui-ambient]").forEach((btn) => btn.addEventListener("click", () => {
    container.querySelectorAll("[data-ui-ambient]").forEach((b) => b.classList.toggle("is-active", b === btn));
    patchSetting({ ambient: btn.dataset.uiAmbient === "flat" ? "flat" : "soft" }, `背景氛围已切换为「${btn.textContent}」`);
  }, { signal }));
  const syncAccentUi = (acc) => {
    container.querySelectorAll(".js-acct-accent").forEach((b) => {
      const on = b.dataset.accent === acc;
      if (b.dataset.accent === "theme") { b.classList.toggle("qs-btn--primary", on); b.classList.toggle("qs-btn--secondary", !on); }
      else b.classList.toggle("is-active", on);
    });
  };
  container.querySelectorAll(".js-acct-accent").forEach((btn) => btn.addEventListener("click", () => {
    const acc = btn.dataset.accent || "theme";
    syncAccentUi(acc);
    patchSetting({ accent: acc }, acc === "theme" ? "强调色已恢复跟随主题" : `强调色已切换为「${btn.textContent.trim()}」`);
  }, { signal }));
  const hueRange = container.querySelector("#acct-hue-range");
  const hueVal = container.querySelector("#acct-hue-val");
  hueRange?.addEventListener("input", () => {
    const h = Math.round(Number(hueRange.value) || 0);
    if (hueVal) hueVal.textContent = `${h}°`;
    syncAccentUi("custom");
    saveGlobalSettings({ ...getGlobalSettings(), accent: "custom", customHue: h });
    applyAppearance(false);
  }, { signal });
  container.querySelector("#acct-hue-reset")?.addEventListener("click", () => {
    if (hueRange) hueRange.value = "224";
    if (hueVal) hueVal.textContent = "224°";
    syncAccentUi("theme");
    patchSetting({ accent: "theme", customHue: 224 }, "已恢复主题默认强调色");
  }, { signal });
  window.addEventListener("qs-settings-saved", () => {
    const el = container.querySelector("#acct-appearance-desc");
    if (el) el.textContent = getAppearanceSummaryText(getGlobalSettings());
  }, { signal });
};

/** 独立子页「通知与隐私」（#account?tab=privacy） */
export const renderPrivacyTabHtml = (user, ctx = {}) => {
  const s = getGlobalSettings();
  const canHideRank = Boolean(ctx.isAdmin || getFeaturePolicy().allowUserHideLeaderboard !== false);
  const dmOn = ctx.siteInfo?.siteConfig?.allowStudentDm !== false;
  return `
    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("bell", 14)}<span>更新与站内提醒</span></span>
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
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;">
            <strong>站内消息与同学私信</strong>
            <span class="qs-tag ${dmOn ? "qs-tag--ok" : ""}">${dmOn ? "已开启" : "站点已关闭"}</span>
          </div>
          <span class="muted-text">集中接收系统公告、反馈回复、考务提醒与站内私信通知。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-priv-go-msg" class="qs-btn qs-btn--secondary qs-btn--sm">前往消息中心 →</button>
        </div>
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("eyeOff", 14)}<span>排行榜与资料可见性</span></span>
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
          <strong>个人数据导出留痕</strong>
          <span class="muted-text">本账号的成绩单、讲义、进度备份等导出操作均执行东八区毫秒级留痕。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-priv-go-dev" class="qs-btn qs-btn--ghost qs-btn--sm">查看导出记录 →</button>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>隐私政策与数据主权</strong>
          <span class="muted-text">查阅平台协议，了解个人数据导出、更正与删除权利。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-go-legal" data-ltab="privacy">隐私政策</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-go-legal" data-ltab="terms">用户协议</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-go-legal" data-ltab="legal">法律声明</button>
        </div>
      </div>
    </div>

    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("lock", 14)}<span>隐私保护与数据透明度</span></span>
        <button type="button" id="acct-priv-go-data" class="qs-btn qs-btn--ghost qs-btn--sm">去备份与导出数据 →</button>
      </div>
      <div class="acct-secret-grid">
        <div class="acct-fb-card">
          <strong style="font-size:0.84rem;display:block;margin-bottom:5px;">🔒 AI 密钥本地优先</strong>
          <span class="muted-text" style="font-size:0.76rem;line-height:1.55;">个人配置的大模型 API Key 仅保存在当前浏览器本地存储，服务端绝不留存或向第三方透传。</span>
        </div>
        <div class="acct-fb-card">
          <strong style="font-size:0.84rem;display:block;margin-bottom:5px;">📦 防篡改可携带备份</strong>
          <span class="muted-text" style="font-size:0.76rem;line-height:1.55;">学习进度备份文件自动附带本账号专属签名，支持随时一键导出带走，严防跨账号冒用导入。</span>
        </div>
        <div class="acct-fb-card">
          <strong style="font-size:0.84rem;display:block;margin-bottom:5px;">🛡️ 最小权限与角色隔离</strong>
          <span class="muted-text" style="font-size:0.76rem;line-height:1.55;">公开排行榜不暴露登录名与学号；成绩单、笔记与登录轨迹仅本人及授权管辖管理员可见。</span>
        </div>
      </div>
    </div>
  `;
};

export const bindPrivacyTab = (container, ctx, signal, onSwitchTab) => {
  const patchSetting = (patch, msg) => { saveGlobalSettings({ ...getGlobalSettings(), ...patch }); if (msg) showToast(msg, "ok"); };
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
    } catch (err) { e.target.checked = !next; showToast(err.message, "bad"); }
  }, { signal });
  container.querySelector("#acct-priv-go-msg")?.addEventListener("click", () => ctx.onNavigate?.("messages", {}), { signal });
  container.querySelector("#acct-priv-go-dev")?.addEventListener("click", () => onSwitchTab?.("devices"), { signal });
  container.querySelector("#acct-priv-go-data")?.addEventListener("click", () => onSwitchTab?.("data"), { signal });
  container.querySelectorAll(".js-go-legal").forEach((b) => b.addEventListener("click", () => ctx.onNavigate?.("legal", { tab: b.dataset.ltab || "privacy" }), { signal }));
};
