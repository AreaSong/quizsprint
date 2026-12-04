import {
  applyCustomAccentVars, bindAccentWheelEvents, buildAccentWheelHtml, clampHue, clampSat,
  clearCustomAccentVars, DEFAULT_CUSTOM_HUE, DEFAULT_CUSTOM_SAT, syncAccentWheelUi, syncFaviconAndThemeColor
} from "./accent-wheel.js";
import { getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { getEggSnapshot, hasUnlockedHiddenSkins, hasUnlockedLegendSkin, openEasterCatalogModal } from "../easter/easter-catalog.js";
import { syncUpdateRedDots } from "../shell/update-notice.js";

export const THEME_OPTIONS = [
  { id: "light", label: "明亮", swatch: "linear-gradient(135deg,#ffffff 48%,#cbd5e1 100%)", dark: false },
  { id: "mist", label: "雾蓝", swatch: "linear-gradient(135deg,#dbeafe 0%,#60a5fa 100%)", dark: false },
  { id: "paper", label: "暖纸", swatch: "linear-gradient(135deg,#fef3c7 0%,#d9a96a 100%)", dark: false },
  { id: "sage", label: "豆沙", swatch: "linear-gradient(135deg,#d1fae5 0%,#68b891 100%)", dark: false },
  { id: "midnight", label: "深蓝", swatch: "linear-gradient(135deg,#1d4ed8 0%,#0b1220 75%)", dark: true },
  { id: "dark", label: "深黑", swatch: "linear-gradient(135deg,#475569 0%,#090a0d 78%)", dark: true }
];

export const SECRET_THEME_OPTIONS = [
  { id: "chalkboard", label: "黑板粉笔", swatch: "linear-gradient(135deg,#3b7a57 0%,#12211a 82%)", dark: true, secret: true },
  { id: "terminal", label: "终端极客", swatch: "linear-gradient(135deg,#10b981 0%,#070d0a 80%)", dark: true, secret: true }
];

export const LEGEND_THEME_OPTIONS = [
  { id: "gilded", label: "鎏金典藏", swatch: "linear-gradient(135deg,#f59e0b 0%,#120f08 82%)", dark: true, secret: true, legend: true }
];

export const ACCENT_OPTIONS = [
  { id: "indigo", label: "靛蓝", hue: 224, grad: "linear-gradient(135deg,#2b5ce6,#6366f1)" },
  { id: "cyan", label: "天青", hue: 199, grad: "linear-gradient(135deg,#0284c7,#06b6d4)" },
  { id: "emerald", label: "翠绿", hue: 168, grad: "linear-gradient(135deg,#0f766e,#10b981)" },
  { id: "amber", label: "暖橙", hue: 32, grad: "linear-gradient(135deg,#d97706,#f59e0b)" },
  { id: "rose", label: "樱粉", hue: 344, grad: "linear-gradient(135deg,#e11d48,#f472b6)" },
  { id: "violet", label: "紫罗兰", hue: 263, grad: "linear-gradient(135deg,#6d28d9,#a855f7)" },
  { id: "crimson", label: "赤陶", hue: 14, grad: "linear-gradient(135deg,#c2410c,#ef4444)" },
  { id: "slate", label: "石墨", hue: 215, grad: "linear-gradient(135deg,#1e293b,#475569)" }
];

export const PRESET_BUNDLES = [
  { id: "sky", label: "学院晴空", theme: "mist", accent: "indigo", ambient: "soft", dot: "linear-gradient(135deg,#e6eef7,#2b5ce6)" },
  { id: "study", label: "书房宣纸", theme: "paper", accent: "amber", ambient: "soft", dot: "linear-gradient(135deg,#f4f1ea,#d97706)" },
  { id: "forest", label: "松林护眼", theme: "sage", accent: "emerald", ambient: "soft", dot: "linear-gradient(135deg,#eaf1ec,#0f766e)" },
  { id: "aurora", label: "星夜极光", theme: "midnight", accent: "cyan", ambient: "soft", dot: "linear-gradient(135deg,#0b1220,#06b6d4)" }
];

const ALL_THEMES = [...THEME_OPTIONS, ...SECRET_THEME_OPTIONS, ...LEGEND_THEME_OPTIONS];
const THEME_IDS = ALL_THEMES.map((t) => t.id);
const BASE_THEME_IDS = THEME_OPTIONS.map((t) => t.id);
const ACCENT_IDS = new Set([...ACCENT_OPTIONS.map((a) => a.id), "custom"]);
const DARK_THEMES = new Set(ALL_THEMES.filter((t) => t.dark).map((t) => t.id));
const FONT_SCALES = [["compact", "紧凑"], ["normal", "标准"], ["large", "大字"]];
const AMBIENTS = [["soft", "柔光渐变"], ["flat", "纯净素面"]];
const EGG_MODES = [["full", "动效+音效"], ["visual", "仅动效"], ["off", "关闭"]];

let themeSwitchTimer = null;
let wheelPanelOpen = false;

export const resolveEffectiveTheme = (pref) => {
  if (pref === "auto") {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "midnight" : "light";
  }
  return THEME_IDS.includes(pref) ? pref : "light";
};

const syncMenuHighlight = (menuEl, s) => {
  if (!menuEl) return;
  const themePref = s.theme || "light";
  const accent = ACCENT_IDS.has(s.accent) ? s.accent : "indigo";
  const ambient = s.ambient === "flat" ? "flat" : "soft";
  const fontScale = FONT_SCALES.some(([k]) => k === s.fontScale) ? s.fontScale : "normal";
  const eggMode = EGG_MODES.some(([k]) => k === s.eggMode) ? s.eggMode : "full";
  menuEl.querySelectorAll("[data-set-theme]").forEach((b) => b.classList.toggle("active", b.dataset.setTheme === themePref));
  menuEl.querySelectorAll("[data-set-accent]").forEach((b) => b.classList.toggle("active", b.dataset.setAccent === accent));
  menuEl.querySelectorAll("[data-set-ambient]").forEach((b) => b.classList.toggle("active", b.dataset.setAmbient === ambient));
  menuEl.querySelectorAll("[data-set-scale]").forEach((b) => b.classList.toggle("active", b.dataset.setScale === fontScale));
  menuEl.querySelectorAll("[data-set-egg]").forEach((b) => b.classList.toggle("active", b.dataset.setEgg === eggMode));
  menuEl.querySelectorAll("[data-set-preset]").forEach((b) => {
    const p = PRESET_BUNDLES.find((x) => x.id === b.dataset.setPreset);
    b.classList.toggle("active", Boolean(p && p.theme === themePref && p.accent === accent && p.ambient === ambient));
  });
  const hue = clampHue(s.customHue ?? DEFAULT_CUSTOM_HUE);
  const sat = clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT);
  syncAccentWheelUi(menuEl, hue, sat, accent === "custom");
  const panel = menuEl.querySelector("#accent-wheel-panel");
  if (panel) panel.hidden = !wheelPanelOpen;
};

export const applyAppearance = (animate = false, menuEl = document.getElementById("appearance-menu"), immediateFavicon = true) => {
  const root = document.documentElement;
  if (animate) {
    root.classList.add("theme-switching");
    if (themeSwitchTimer) clearTimeout(themeSwitchTimer);
    themeSwitchTimer = setTimeout(() => root.classList.remove("theme-switching"), 350);
  }
  const s = getGlobalSettings();
  const effTheme = resolveEffectiveTheme(s.theme);
  const accent = ACCENT_IDS.has(s.accent) ? s.accent : "indigo";
  const ambient = s.ambient === "flat" ? "flat" : "soft";
  const fontScale = FONT_SCALES.some(([k]) => k === s.fontScale) ? s.fontScale : "normal";
  const scheme = DARK_THEMES.has(effTheme) ? "dark" : "light";
  root.dataset.theme = effTheme;
  root.dataset.colorScheme = scheme;
  root.dataset.accent = accent;
  root.dataset.ambient = ambient;
  root.dataset.fontScale = fontScale;
  root.style.colorScheme = scheme;
  if (accent === "custom") {
    applyCustomAccentVars(root, clampHue(s.customHue ?? DEFAULT_CUSTOM_HUE), clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT), scheme === "dark");
  } else {
    clearCustomAccentVars(root);
  }
  syncMenuHighlight(menuEl, s);
  syncFaviconAndThemeColor(immediateFavicon);
};

export const cycleTheme = () => {
  const settings = getGlobalSettings();
  const pool = [...BASE_THEME_IDS, ...(hasUnlockedHiddenSkins() ? SECRET_THEME_OPTIONS.map((t) => t.id) : []), ...(hasUnlockedLegendSkin() ? LEGEND_THEME_OPTIONS.map((t) => t.id) : [])];
  const cur = resolveEffectiveTheme(settings.theme);
  const idx = pool.indexOf(cur);
  const nextId = pool[(idx >= 0 ? idx + 1 : 0) % pool.length];
  const meta = ALL_THEMES.find((t) => t.id === nextId);
  settings.theme = nextId;
  settings.eyeCare = nextId === "paper" || nextId === "sage";
  saveGlobalSettings(settings);
  applyAppearance(true);
  if (meta) showToast(`已切换至「${meta.label}」底色`);
};

const buildMenuHtml = () => {
  const snap = getEggSnapshot();
  const s = getGlobalSettings();
  const visibleThemes = [
    ...THEME_OPTIONS,
    ...(snap.skinsUnlocked ? SECRET_THEME_OPTIONS : []),
    ...(snap.legendSkinUnlocked ? LEGEND_THEME_OPTIONS : [])
  ];
  const hue = clampHue(s.customHue ?? DEFAULT_CUSTOM_HUE);
  const sat = clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT);
  return `
    <div>
      <div class="appearance-label">精选皮肤套装</div>
      <div class="preset-grid">
        ${PRESET_BUNDLES.map((p) => `<button type="button" class="preset-chip" data-set-preset="${p.id}"><span class="preset-dot" style="background:${p.dot}"></span><span>${p.label}</span></button>`).join("")}
      </div>
    </div>
    <div>
      <div class="appearance-head">
        <span class="appearance-label">阅读底色</span>
        <button type="button" class="theme-seg-btn" style="padding:2px 8px;" data-set-theme="auto">跟随系统</button>
      </div>
      <div class="theme-grid">
        ${visibleThemes.map((t) => `<button type="button" class="theme-card-btn ${t.secret ? "is-secret" : ""}" data-set-theme="${t.id}" title="${t.secret ? "隐藏彩蛋底色" : t.label}"><span class="theme-card-swatch" style="background:${t.swatch}"></span><span>${t.label}</span></button>`).join("")}
      </div>
    </div>
    <div>
      <div class="appearance-label">画布质感</div>
      <div class="seg-row cols-2">${AMBIENTS.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-ambient="${k}">${lbl}</button>`).join("")}</div>
    </div>
    <div>
      <div class="appearance-head">
        <span class="appearance-label">主题渐变色</span>
        <button type="button" class="theme-seg-btn" style="padding:2px 8px;" data-toggle-wheel="1">环形色轮</button>
      </div>
      <div class="accent-dots-grid">
        ${ACCENT_OPTIONS.map((a) => `<button type="button" class="accent-dot" data-set-accent="${a.id}" title="${a.label}" style="background:${a.grad}"></button>`).join("")}
        <button type="button" class="accent-dot accent-wheel-trigger" data-toggle-wheel="1" title="自定义环形调色盘"></button>
      </div>
      ${buildAccentWheelHtml(hue, sat, wheelPanelOpen)}
    </div>
    <div>
      <div class="appearance-label">阅读字号</div>
      <div class="seg-row cols-3">${FONT_SCALES.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-scale="${k}">${lbl}</button>`).join("")}</div>
    </div>
    <div>
      <div class="appearance-head">
        <span class="appearance-label">彩蛋反馈</span>
        <button type="button" class="theme-seg-btn js-open-egg-catalog" style="padding:2px 8px;">图鉴 ${snap.unlockedCount}/${snap.totalCount}</button>
      </div>
      <div class="seg-row cols-3">${EGG_MODES.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-egg="${k}">${lbl}</button>`).join("")}</div>
    </div>
    <div class="appearance-mobile-links">
      <button type="button" class="btn ghost tiny js-open-changelog">版本更新日志</button>
      <button type="button" class="btn ghost tiny" data-route="about">关于我们</button>
    </div>
  `;
};

export const refreshAppearanceMenu = (menuEl = document.getElementById("appearance-menu")) => {
  if (!menuEl) return;
  menuEl.innerHTML = buildMenuHtml();
  syncMenuHighlight(menuEl, getGlobalSettings());
  syncUpdateRedDots();
};

const applyWheelPreview = (menuEl, hue, sat, commit = false) => {
  const root = document.documentElement;
  const isDark = root.dataset.colorScheme === "dark";
  root.dataset.accent = "custom";
  const palette = applyCustomAccentVars(root, hue, sat, isDark);
  menuEl.querySelectorAll("[data-set-accent], [data-set-preset]").forEach((b) => b.classList.remove("active"));
  syncAccentWheelUi(menuEl, hue, sat, true);
  syncFaviconAndThemeColor(commit);
  if (!commit) return;
  const s = getGlobalSettings();
  s.accent = "custom";
  s.customHue = hue;
  s.customSat = sat;
  s.customCss = {
    accent: palette.accent, accent2: palette.accent2, accentHover: palette.accentHover,
    accentSoft: palette.accentSoft, accentFg: palette.accentFg,
    logoStart: palette.logoStart, logoEnd: palette.logoEnd
  };
  saveGlobalSettings(s);
};

const handleAppearanceMenuClick = (e, menuEl, liveWheel) => {
  if (e.target.closest(".js-open-egg-catalog")) {
    menuEl.hidden = true;
    openEasterCatalogModal();
    return;
  }
  if (e.target.closest("[data-route]")) {
    menuEl.hidden = true;
    return;
  }
  if (e.target.closest("[data-toggle-wheel]")) {
    const s = getGlobalSettings();
    wheelPanelOpen = !wheelPanelOpen;
    if (wheelPanelOpen && s.accent !== "custom") {
      const presetMeta = ACCENT_OPTIONS.find((a) => a.id === s.accent);
      liveWheel.hue = clampHue(s.customHue ?? presetMeta?.hue ?? DEFAULT_CUSTOM_HUE);
      liveWheel.sat = clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT);
      applyWheelPreview(menuEl, liveWheel.hue, liveWheel.sat, true);
    }
    const panel = menuEl.querySelector("#accent-wheel-panel");
    if (panel) panel.hidden = !wheelPanelOpen;
    return;
  }
  const presetBtn = e.target.closest("[data-set-preset]");
  const themeBtn = e.target.closest("[data-set-theme]");
  const accentBtn = e.target.closest("[data-set-accent]");
  const ambientBtn = e.target.closest("[data-set-ambient]");
  const scaleBtn = e.target.closest("[data-set-scale]");
  const eggBtn = e.target.closest("[data-set-egg]");
  if (!presetBtn && !themeBtn && !accentBtn && !ambientBtn && !scaleBtn && !eggBtn) return;
  const s = getGlobalSettings();
  if (presetBtn) {
    const p = PRESET_BUNDLES.find((x) => x.id === presetBtn.dataset.setPreset);
    if (p) Object.assign(s, { theme: p.theme, accent: p.accent, ambient: p.ambient });
    wheelPanelOpen = false;
  }
  if (themeBtn) s.theme = themeBtn.dataset.setTheme;
  if (accentBtn) { s.accent = accentBtn.dataset.setAccent; wheelPanelOpen = false; }
  if (ambientBtn) s.ambient = ambientBtn.dataset.setAmbient;
  if (scaleBtn) s.fontScale = scaleBtn.dataset.setScale;
  if (eggBtn) {
    s.eggMode = eggBtn.dataset.setEgg;
    const tip = s.eggMode === "off" ? "已关闭彩蛋反馈" : (s.eggMode === "visual" ? "彩蛋已切换为静音动效" : "彩蛋动效与轻音效已开启");
    showToast(tip);
  }
  s.eyeCare = s.theme === "paper" || s.theme === "sage";
  if (s.accent === "custom") {
    const effDark = DARK_THEMES.has(resolveEffectiveTheme(s.theme));
    const p = applyCustomAccentVars(document.documentElement, clampHue(s.customHue ?? liveWheel.hue), clampSat(s.customSat ?? liveWheel.sat), effDark);
    s.customCss = {
      accent: p.accent, accent2: p.accent2, accentHover: p.accentHover,
      accentSoft: p.accentSoft, accentFg: p.accentFg, logoStart: p.logoStart, logoEnd: p.logoEnd
    };
  }
  saveGlobalSettings(s);
  applyAppearance(true, menuEl, true);
};

export const initAppearanceControl = (menuEl) => {
  if (!menuEl) return;
  const initSettings = getGlobalSettings();
  wheelPanelOpen = initSettings.accent === "custom";
  const liveWheel = {
    hue: clampHue(initSettings.customHue ?? DEFAULT_CUSTOM_HUE),
    sat: clampSat(initSettings.customSat ?? DEFAULT_CUSTOM_SAT)
  };
  refreshAppearanceMenu(menuEl);
  applyAppearance(false, menuEl, true);
  bindAccentWheelEvents(menuEl, {
    getState: () => liveWheel,
    onChange: (hue, sat, commit) => {
      liveWheel.hue = hue;
      liveWheel.sat = sat;
      applyWheelPreview(menuEl, hue, sat, commit);
    }
  });
  menuEl.addEventListener("click", (e) => handleAppearanceMenuClick(e, menuEl, liveWheel));
  const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
  mq?.addEventListener?.("change", () => { if (getGlobalSettings().theme === "auto") applyAppearance(true, menuEl, true); });
};
