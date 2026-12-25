import {
  applyCustomAccentVars, bindAccentWheelEvents, buildAccentWheelHtml, clampHue, clampSat,
  clearCustomAccentVars, DEFAULT_CUSTOM_HUE, DEFAULT_CUSTOM_SAT, hexToHsl, syncAccentWheelUi, syncFaviconAndThemeColor
} from "./accent-wheel.js";
import {
  ACCENT_IDS, ACCENT_OPTIONS, ALL_THEMES, AMBIENTS, BASE_THEME_IDS, DARK_THEMES, DENSITIES,
  DUO_THEME_GROUPS, findThemeMeta, FONT_SCALES, LEGEND_THEME_OPTIONS, MOTIONS, SECRET_THEME_OPTIONS, THEME_IDS
} from "./theme-presets.js";
import { getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { storageGetJson, storageSetJson } from "../../core/storage.js";
import { renderIconBtnHtml } from "../../ui/controls.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { notifyPopoverOpen } from "../../ui/surfaces.js";
import { getEggSnapshot, hasUnlockedHiddenSkins, hasUnlockedLegendSkin } from "../easter/easter-store.js";

export { ACCENT_OPTIONS, LEGEND_THEME_OPTIONS, SECRET_THEME_OPTIONS } from "./theme-presets.js";

let themeSwitchTimer = null;
const liveWheelState = { hue: DEFAULT_CUSTOM_HUE, sat: DEFAULT_CUSTOM_SAT };

export const resolveEffectiveTheme = (pref) => {
  if (pref === "auto") {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return THEME_IDS.includes(pref) ? pref : "light";
};

const normalizeAccent = (raw) => (ACCENT_IDS.has(raw) ? raw : "theme");
const normalizeDensity = (raw) => (DENSITIES.some(([k]) => k === raw) ? raw : "normal");
const normalizeScale = (raw) => (FONT_SCALES.some(([k]) => k === raw) ? raw : "normal");

const readResolvedAccentPair = () => {
  const st = getComputedStyle(document.documentElement);
  const start = st.getPropertyValue("--accent").trim() || st.getPropertyValue("--qs-logo-start").trim() || "#0082c8";
  const end = st.getPropertyValue("--accent-2").trim() || st.getPropertyValue("--qs-logo-end").trim() || start;
  return { start, end };
};

const renderDuoChipHtml = (t) => `
  <button type="button" class="duo-chip ${t.secret ? "is-secret" : ""}" data-set-theme="${t.id}" title="${t.label}（${t.desc}）">
    <span class="duo-swatch" aria-hidden="true">
      <i style="background:${t.left}"></i>
      <i style="background:${t.right}"></i>
    </span>
    <span class="duo-name">${t.label}</span>
  </button>
`;

const buildPopoverInnerHtml = () => {
  const snap = getEggSnapshot();
  const s = getGlobalSettings();
  const effMeta = findThemeMeta(resolveEffectiveTheme(s.theme));
  const secretList = [
    ...(snap.skinsUnlocked ? SECRET_THEME_OPTIONS : []),
    ...(snap.legendSkinUnlocked ? LEGEND_THEME_OPTIONS : [])
  ];
  const hue = clampHue(s.customHue ?? DEFAULT_CUSTOM_HUE);
  const sat = clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT);

  return `
    <div class="app-pop-head">
      <div class="app-pop-title-wrap">
        <span class="accent-swatch" style="width:15px;height:15px;" aria-hidden="true"></span>
        <div class="app-pop-title-text">
          <strong class="app-pop-title">外观与调色</strong>
          <span class="app-pop-sub" id="app-drawer-cur-lbl">${effMeta.label} · ${effMeta.desc}</span>
        </div>
      </div>
      <div class="app-pop-actions">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-set-theme="auto">跟随系统</button>
        ${renderIconBtnHtml({ symbol: "×", title: "关闭外观浮窗", attrs: { "data-close-appearance": "1" } })}
      </div>
    </div>

    <div class="app-pop-body">
      <section>
        ${DUO_THEME_GROUPS.map((grp) => `
          <div class="app-group-label">${grp.label}</div>
          <div class="duo-theme-grid">${grp.items.map(renderDuoChipHtml).join("")}</div>
        `).join("")}
        ${secretList.length ? `
          <div class="app-group-label">限定彩蛋皮肤</div>
          <div class="duo-theme-grid">${secretList.map(renderDuoChipHtml).join("")}</div>
        ` : ""}
      </section>

      <section class="app-wheel-card">
        <div class="app-wheel-layout">
          <div class="app-wheel-left">
            ${buildAccentWheelHtml(hue, sat)}
          </div>
          <div class="app-wheel-right">
            <div class="app-sec-head" style="margin-bottom:5px;">
              <span class="app-sec-title">主题色 · 联动圆盘</span>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-set-accent="theme" title="恢复当前双色主题原配强调色">原配</button>
            </div>
            <div class="accent-dots-grid">
              <button type="button" class="accent-dot accent-theme-dot" data-set-accent="theme" title="主题原配强调色" aria-label="主题原配强调色"></button>
              ${ACCENT_OPTIONS.map((a) => `<button type="button" class="accent-dot" data-set-accent="${a.id}" title="${a.label}" aria-label="${a.label}" style="background:${a.grad}"></button>`).join("")}
            </div>
            <div class="accent-wheel-sat-row">
              <span>鲜艳</span>
              <input id="accent-wheel-sat" type="range" min="36" max="96" value="${sat}" aria-label="主题色鲜艳度">
              <span id="accent-wheel-sat-val">${sat}%</span>
            </div>
          </div>
        </div>
      </section>

      <section class="app-ctrl-card">
        <div class="app-ctrl-inline">
          <span class="app-sec-title">阅读字号</span>
          <div class="seg-row cols-3">${FONT_SCALES.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-scale="${k}">${lbl}</button>`).join("")}</div>
        </div>
        <div class="app-ctrl-inline">
          <span class="app-sec-title">界面密度</span>
          <div class="seg-row cols-3">${DENSITIES.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-density="${k}">${lbl}</button>`).join("")}</div>
        </div>
        <div class="app-ctrl-inline">
          <span class="app-sec-title">画布氛围</span>
          <div class="seg-row cols-2">${AMBIENTS.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-ambient="${k}">${lbl}</button>`).join("")}</div>
        </div>
        <div class="app-ctrl-inline">
          <span class="app-sec-title">界面动效</span>
          <div class="seg-row cols-2">${MOTIONS.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-motion="${k}">${lbl}</button>`).join("")}</div>
        </div>
      </section>
    </div>
  `;
};

const syncMenuHighlight = (hostEl, s) => {
  if (!hostEl) return;
  const themePref = s.theme || "light";
  const effMeta = findThemeMeta(resolveEffectiveTheme(themePref));
  const accent = normalizeAccent(s.accent);
  const ambient = s.ambient === "flat" ? "flat" : "soft";
  const fontScale = normalizeScale(s.fontScale);
  const density = normalizeDensity(s.density);

  hostEl.querySelectorAll("[data-set-theme]").forEach((b) => {
    const on = b.dataset.setTheme === themePref;
    b.classList.toggle("active", on);
    b.classList.toggle("is-active", on);
  });
  hostEl.querySelectorAll("[data-set-accent]").forEach((b) => {
    const on = b.dataset.setAccent === accent;
    b.classList.toggle("active", on);
    b.classList.toggle("is-active", on);
  });
  hostEl.querySelectorAll("[data-set-ambient]").forEach((b) => b.classList.toggle("active", b.dataset.setAmbient === ambient));
  hostEl.querySelectorAll("[data-set-motion]").forEach((b) => b.classList.toggle("active", b.dataset.setMotion === (s.reducedMotion ? "reduced" : "smooth")));
  hostEl.querySelectorAll("[data-set-scale]").forEach((b) => b.classList.toggle("active", b.dataset.setScale === fontScale));
  hostEl.querySelectorAll("[data-set-density]").forEach((b) => b.classList.toggle("active", b.dataset.setDensity === density));

  const lbl = hostEl.querySelector("#app-drawer-cur-lbl");
  if (lbl) {
    const prefix = themePref === "auto" ? `跟随系统 · ${effMeta.label}` : `${effMeta.label} · ${effMeta.desc}`;
    lbl.textContent = accent !== "theme" ? `${prefix}（自定义色）` : prefix;
  }

  // 非 custom 模式下，从当前已生效的 CSS 主色反向计算色相与饱和度，使环形圆盘自动同步指向所点颜色
  if (accent === "custom") {
    liveWheelState.hue = clampHue(s.customHue ?? DEFAULT_CUSTOM_HUE);
    liveWheelState.sat = clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT);
    syncAccentWheelUi(hostEl, liveWheelState.hue, liveWheelState.sat, true);
  } else {
    const pair = readResolvedAccentPair();
    const hsl = hexToHsl(pair.start);
    liveWheelState.hue = hsl.hue;
    liveWheelState.sat = hsl.sat;
    syncAccentWheelUi(hostEl, hsl.hue, hsl.sat, false, pair);
  }
};

export const applyAppearance = (animate = false, hostEl = document.getElementById("appearance-menu"), immediateFavicon = true) => {
  const root = document.documentElement;
  if (animate) {
    root.classList.add("theme-switching");
    if (themeSwitchTimer) clearTimeout(themeSwitchTimer);
    themeSwitchTimer = setTimeout(() => root.classList.remove("theme-switching"), 320);
  }
  const s = getGlobalSettings();
  const effTheme = resolveEffectiveTheme(s.theme);
  const accent = normalizeAccent(s.accent);
  const ambient = s.ambient === "flat" ? "flat" : "soft";
  const fontScale = normalizeScale(s.fontScale);
  const density = normalizeDensity(s.density);
  const scheme = DARK_THEMES.has(effTheme) ? "dark" : "light";

  root.dataset.theme = effTheme;
  root.dataset.colorScheme = scheme;
  root.dataset.accent = accent;
  root.dataset.ambient = ambient;
  root.dataset.fontScale = fontScale;
  root.dataset.density = density;
  if (s.reducedMotion) root.dataset.reducedMotion = "1";
  else delete root.dataset.reducedMotion;
  root.style.colorScheme = scheme;

  if (accent === "custom") {
    applyCustomAccentVars(root, clampHue(s.customHue ?? DEFAULT_CUSTOM_HUE), clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT), scheme === "dark");
  } else {
    clearCustomAccentVars(root);
  }
  if (hostEl && !hostEl.hidden) syncMenuHighlight(hostEl, s);
  syncFaviconAndThemeColor(immediateFavicon);
  const seen = new Set(Array.isArray(storageGetJson("qs_seen_themes", [])) ? storageGetJson("qs_seen_themes", []) : []);
  if (effTheme && !seen.has(effTheme)) {
    seen.add(effTheme);
    storageSetJson("qs_seen_themes", [...seen].slice(-20));
    if (seen.size >= 3) {
      void import("../easter/easter-catalog.js").then((m) => m.unlockEgg("theme_explorer", { silent: (s.eggMode || "full") === "off" })).catch(() => {});
    }
  }
};

export const cycleTheme = () => {
  const settings = getGlobalSettings();
  const pool = [
    ...BASE_THEME_IDS,
    ...(hasUnlockedHiddenSkins() ? SECRET_THEME_OPTIONS.map((t) => t.id) : []),
    ...(hasUnlockedLegendSkin() ? LEGEND_THEME_OPTIONS.map((t) => t.id) : [])
  ];
  const cur = resolveEffectiveTheme(settings.theme);
  const idx = pool.indexOf(cur);
  const nextId = pool[(idx >= 0 ? idx + 1 : 0) % pool.length];
  const meta = ALL_THEMES.find((t) => t.id === nextId);
  settings.theme = nextId;
  settings.accent = "theme";
  settings.eyeCare = nextId === "paper" || nextId === "sage" || nextId === "leaf";
  saveGlobalSettings(settings);
  applyAppearance(true);
  if (meta) showToast(`已切换至「${meta.label}」双色主题`);
};

export const refreshAppearanceMenu = (hostEl = document.getElementById("appearance-menu"), { force = false } = {}) => {
  if (!hostEl) return;
  if (!force && hostEl.hidden && !hostEl.children.length) return;
  hostEl.innerHTML = buildPopoverInnerHtml();
  syncMenuHighlight(hostEl, getGlobalSettings());
};

export const closeAppearanceDrawer = (hostEl = document.getElementById("appearance-menu")) => {
  if (hostEl) animateOutAndHide(hostEl, { timeoutMs: 120 });
};

export const openAppearanceDrawer = (hostEl = document.getElementById("appearance-menu")) => {
  if (!hostEl) return;
  notifyPopoverOpen(hostEl);
  refreshAppearanceMenu(hostEl, { force: true });
  showAnimated(hostEl);
  hostEl.style.removeProperty("top");
  hostEl.style.removeProperty("left");
  hostEl.style.removeProperty("right");
};

const applyWheelPreview = (hostEl, hue, sat, commit = false) => {
  const root = document.documentElement;
  const isDark = root.dataset.colorScheme === "dark";
  root.dataset.accent = "custom";
  const palette = applyCustomAccentVars(root, hue, sat, isDark);
  hostEl.querySelectorAll("[data-set-accent]").forEach((b) => { b.classList.remove("active"); b.classList.remove("is-active"); });
  syncAccentWheelUi(hostEl, hue, sat, true);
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

const handleAppearanceClick = (e, hostEl, liveWheel) => {
  if (e.target.closest("[data-close-appearance]")) {
    closeAppearanceDrawer(hostEl);
    return;
  }
  const themeBtn = e.target.closest("[data-set-theme]");
  const accentBtn = e.target.closest("[data-set-accent]");
  const ambientBtn = e.target.closest("[data-set-ambient]");
  const motionBtn = e.target.closest("[data-set-motion]");
  const scaleBtn = e.target.closest("[data-set-scale]");
  const densityBtn = e.target.closest("[data-set-density]");
  if (!themeBtn && !accentBtn && !ambientBtn && !motionBtn && !scaleBtn && !densityBtn) return;

  const s = getGlobalSettings();
  if (themeBtn) {
    s.theme = themeBtn.dataset.setTheme;
    s.accent = "theme";
  }
  if (accentBtn) s.accent = accentBtn.dataset.setAccent;
  if (ambientBtn) s.ambient = ambientBtn.dataset.setAmbient;
  if (motionBtn) s.reducedMotion = motionBtn.dataset.setMotion === "reduced";
  if (scaleBtn) s.fontScale = scaleBtn.dataset.setScale;
  if (densityBtn) s.density = densityBtn.dataset.setDensity;
  s.eyeCare = s.theme === "paper" || s.theme === "sage" || s.theme === "leaf";
  if (s.accent === "custom") {
    const effDark = DARK_THEMES.has(resolveEffectiveTheme(s.theme));
    const p = applyCustomAccentVars(document.documentElement, clampHue(s.customHue ?? liveWheel.hue), clampSat(s.customSat ?? liveWheel.sat), effDark);
    s.customCss = {
      accent: p.accent, accent2: p.accent2, accentHover: p.accentHover,
      accentSoft: p.accentSoft, accentFg: p.accentFg, logoStart: p.logoStart, logoEnd: p.logoEnd
    };
  }
  saveGlobalSettings(s);
  applyAppearance(true, hostEl, true);
};

export const initAppearanceControl = (hostEl) => {
  if (!hostEl) return;
  const initSettings = getGlobalSettings();
  liveWheelState.hue = clampHue(initSettings.customHue ?? DEFAULT_CUSTOM_HUE);
  liveWheelState.sat = clampSat(initSettings.customSat ?? DEFAULT_CUSTOM_SAT);
  // 延迟渲染隐藏态外观抽屉 DOM，并异步同步 Favicon 避免启动期同步样式回流
  applyAppearance(false, hostEl, false);
  bindAccentWheelEvents(hostEl, {
    getState: () => liveWheelState,
    onChange: (hue, sat, commit) => {
      liveWheelState.hue = hue;
      liveWheelState.sat = sat;
      applyWheelPreview(hostEl, hue, sat, commit);
    }
  });
  hostEl.addEventListener("click", (e) => handleAppearanceClick(e, hostEl, liveWheelState));
  const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
  mq?.addEventListener?.("change", () => { if (getGlobalSettings().theme === "auto") applyAppearance(true, hostEl, true); });
};
