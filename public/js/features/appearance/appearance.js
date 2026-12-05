import {
  applyCustomAccentVars, bindAccentWheelEvents, buildAccentWheelHtml, clampHue, clampSat,
  clearCustomAccentVars, DEFAULT_CUSTOM_HUE, DEFAULT_CUSTOM_SAT, syncAccentWheelUi, syncFaviconAndThemeColor
} from "./accent-wheel.js";
import {
  ACCENT_IDS, ACCENT_OPTIONS, ALL_THEMES, AMBIENTS, BASE_THEME_IDS, DARK_THEMES, DENSITIES,
  DUO_THEME_GROUPS, findThemeMeta, FONT_SCALES, LEGEND_THEME_OPTIONS, SECRET_THEME_OPTIONS, THEME_IDS
} from "./theme-presets.js";
import { getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { getEggSnapshot, hasUnlockedHiddenSkins, hasUnlockedLegendSkin } from "../easter/easter-catalog.js";

export { ACCENT_OPTIONS, LEGEND_THEME_OPTIONS, SECRET_THEME_OPTIONS } from "./theme-presets.js";

let themeSwitchTimer = null;
let wheelPanelOpen = false;
let keydownBound = false;
const liveWheelState = { hue: DEFAULT_CUSTOM_HUE, sat: DEFAULT_CUSTOM_SAT };

export const resolveEffectiveTheme = (pref) => {
  if (pref === "auto") {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "midnight" : "bay";
  }
  return THEME_IDS.includes(pref) ? pref : "bay";
};

const normalizeAccent = (raw) => (ACCENT_IDS.has(raw) ? raw : "theme");
const normalizeDensity = (raw) => (DENSITIES.some(([k]) => k === raw) ? raw : "normal");
const normalizeScale = (raw) => (FONT_SCALES.some(([k]) => k === raw) ? raw : "normal");

const renderDuoCardHtml = (t) => `
  <button type="button" class="duo-card ${t.secret ? "is-secret" : ""}" data-set-theme="${t.id}" title="${t.label} · ${t.desc}">
    <span class="duo-swatch" aria-hidden="true">
      <i style="background:${t.left}"></i>
      <i style="background:${t.right}"></i>
    </span>
    <span class="duo-meta">
      <span class="duo-name">${t.label}</span>
      <span class="duo-desc">${t.desc}</span>
    </span>
  </button>
`;

const buildDrawerInnerHtml = () => {
  const snap = getEggSnapshot();
  const s = getGlobalSettings();
  const effMeta = findThemeMeta(resolveEffectiveTheme(s.theme));
  const secretList = [
    ...(snap.skinsUnlocked ? SECRET_THEME_OPTIONS : []),
    ...(snap.legendSkinUnlocked ? LEGEND_THEME_OPTIONS : [])
  ];
  const hue = clampHue(s.customHue ?? DEFAULT_CUSTOM_HUE);
  const sat = clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT);
  const hasCustomAccent = s.accent && s.accent !== "theme";

  return `
    <aside class="appearance-drawer" role="dialog" aria-modal="true" aria-label="外观与阅读排版">
      <div class="app-drawer-head">
        <div class="app-drawer-title-wrap">
          <span class="accent-swatch" style="width:18px;height:18px;" aria-hidden="true"></span>
          <div>
            <h3 class="app-drawer-title">外观与排版</h3>
            <div class="app-drawer-sub" id="app-drawer-cur-lbl">当前：${effMeta.label}${hasCustomAccent ? "（自定义强调色）" : ""}</div>
          </div>
        </div>
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-set-theme="auto">跟随系统</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-close-appearance="1">关闭</button>
        </div>
      </div>
      <div class="app-drawer-body">
        <section>
          <div class="app-sec-head">
            <span class="app-sec-title">精选双色主题</span>
            <span class="muted-text" style="font-size:0.72rem;">主色 × 柔底成套调校</span>
          </div>
          ${DUO_THEME_GROUPS.map((grp) => `
            <div class="app-group-label">${grp.label}</div>
            <div class="duo-theme-grid">${grp.items.map(renderDuoCardHtml).join("")}</div>
          `).join("")}
          ${secretList.length ? `
            <div class="app-group-label">限定彩蛋皮肤</div>
            <div class="duo-theme-grid">${secretList.map(renderDuoCardHtml).join("")}</div>
          ` : ""}
        </section>

        <section>
          <div class="app-sec-head">
            <span class="app-sec-title">阅读与界面排版</span>
          </div>
          <div class="app-ctrl-card">
            <div class="app-ctrl-row">
              <span class="app-sec-title">阅读字号</span>
              <div class="seg-row cols-3">${FONT_SCALES.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-scale="${k}">${lbl}</button>`).join("")}</div>
            </div>
            <div class="app-ctrl-row">
              <span class="app-sec-title">界面密度</span>
              <div class="seg-row cols-3">${DENSITIES.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-density="${k}">${lbl}</button>`).join("")}</div>
            </div>
            <div class="app-ctrl-row">
              <span class="app-sec-title">画布氛围</span>
              <div class="seg-row cols-2">${AMBIENTS.map(([k, lbl]) => `<button type="button" class="theme-seg-btn" data-set-ambient="${k}">${lbl}</button>`).join("")}</div>
            </div>
          </div>
        </section>

        <details class="app-custom-fold" id="app-custom-fold" ${hasCustomAccent || wheelPanelOpen ? "open" : ""}>
          <summary>
            <span>自定义强调色与 360° 色轮</span>
            <span id="app-custom-state" class="muted-text" style="font-size:0.72rem;font-weight:500;">${hasCustomAccent ? "已自定义" : "使用主题原配"} ▾</span>
          </summary>
          <div class="app-custom-body">
            <div class="row-gap" style="justify-content:space-between;">
              <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" data-set-accent="theme">恢复主题原配</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-toggle-wheel="1">展开 / 收起色轮</button>
            </div>
            <div class="accent-dots-grid">
              ${ACCENT_OPTIONS.map((a) => `<button type="button" class="accent-dot" data-set-accent="${a.id}" title="${a.label}" style="background:${a.grad}"></button>`).join("")}
              <button type="button" class="accent-dot accent-wheel-trigger" data-toggle-wheel="1" title="自定义环形调色盘"></button>
            </div>
            ${buildAccentWheelHtml(hue, sat, wheelPanelOpen)}
          </div>
        </details>
      </div>
    </aside>
  `;
};

const syncMenuHighlight = (hostEl, s) => {
  if (!hostEl) return;
  const themePref = s.theme || "bay";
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
  hostEl.querySelectorAll("[data-set-scale]").forEach((b) => b.classList.toggle("active", b.dataset.setScale === fontScale));
  hostEl.querySelectorAll("[data-set-density]").forEach((b) => b.classList.toggle("active", b.dataset.setDensity === density));

  const lbl = hostEl.querySelector("#app-drawer-cur-lbl");
  if (lbl) lbl.textContent = `当前：${themePref === "auto" ? `跟随系统（${effMeta.label}）` : effMeta.label}${accent !== "theme" ? " · 自定义色" : ""}`;
  const customStateEl = hostEl.querySelector("#app-custom-state");
  if (customStateEl) customStateEl.textContent = `${accent !== "theme" ? "已自定义" : "使用主题原配"} ▾`;

  const hue = clampHue(s.customHue ?? DEFAULT_CUSTOM_HUE);
  const sat = clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT);
  liveWheelState.hue = hue;
  liveWheelState.sat = sat;
  syncAccentWheelUi(hostEl, hue, sat, accent === "custom");
  const panel = hostEl.querySelector("#accent-wheel-panel");
  if (panel) panel.hidden = !wheelPanelOpen;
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
  root.style.colorScheme = scheme;

  if (accent === "custom") {
    applyCustomAccentVars(root, clampHue(s.customHue ?? DEFAULT_CUSTOM_HUE), clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT), scheme === "dark");
  } else {
    clearCustomAccentVars(root);
  }
  syncMenuHighlight(hostEl, s);
  syncFaviconAndThemeColor(immediateFavicon);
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

export const refreshAppearanceMenu = (hostEl = document.getElementById("appearance-menu")) => {
  if (!hostEl) return;
  hostEl.innerHTML = buildDrawerInnerHtml();
  syncMenuHighlight(hostEl, getGlobalSettings());
};

export const closeAppearanceDrawer = (hostEl = document.getElementById("appearance-menu")) => {
  if (hostEl) hostEl.hidden = true;
};

export const openAppearanceDrawer = (hostEl = document.getElementById("appearance-menu")) => {
  if (!hostEl) return;
  refreshAppearanceMenu(hostEl);
  hostEl.hidden = false;
};

const applyWheelPreview = (hostEl, hue, sat, commit = false) => {
  const root = document.documentElement;
  const isDark = root.dataset.colorScheme === "dark";
  root.dataset.accent = "custom";
  const palette = applyCustomAccentVars(root, hue, sat, isDark);
  hostEl.querySelectorAll("[data-set-accent]").forEach((b) => { b.classList.remove("active"); b.classList.remove("is-active"); });
  const customStateEl = hostEl.querySelector("#app-custom-state");
  if (customStateEl) customStateEl.textContent = "已自定义 ▾";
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
  if (e.target === hostEl || e.target.closest("[data-close-appearance]")) {
    closeAppearanceDrawer(hostEl);
    return;
  }
  if (e.target.closest("[data-toggle-wheel]")) {
    const s = getGlobalSettings();
    wheelPanelOpen = !wheelPanelOpen;
    if (wheelPanelOpen && s.accent !== "custom") {
      const presetMeta = ACCENT_OPTIONS.find((a) => a.id === s.accent);
      liveWheel.hue = clampHue(s.customHue ?? presetMeta?.hue ?? DEFAULT_CUSTOM_HUE);
      liveWheel.sat = clampSat(s.customSat ?? DEFAULT_CUSTOM_SAT);
      applyWheelPreview(hostEl, liveWheel.hue, liveWheel.sat, true);
    }
    const panel = hostEl.querySelector("#accent-wheel-panel");
    if (panel) panel.hidden = !wheelPanelOpen;
    return;
  }
  const themeBtn = e.target.closest("[data-set-theme]");
  const accentBtn = e.target.closest("[data-set-accent]");
  const ambientBtn = e.target.closest("[data-set-ambient]");
  const scaleBtn = e.target.closest("[data-set-scale]");
  const densityBtn = e.target.closest("[data-set-density]");
  if (!themeBtn && !accentBtn && !ambientBtn && !scaleBtn && !densityBtn) return;

  const s = getGlobalSettings();
  if (themeBtn) {
    s.theme = themeBtn.dataset.setTheme;
    // 切换成套双色主题时默认启用该套双色原配，避免与旧自定义强调色冲突
    s.accent = "theme";
    wheelPanelOpen = false;
  }
  if (accentBtn) { s.accent = accentBtn.dataset.setAccent; wheelPanelOpen = false; }
  if (ambientBtn) s.ambient = ambientBtn.dataset.setAmbient;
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
  wheelPanelOpen = initSettings.accent === "custom";
  liveWheelState.hue = clampHue(initSettings.customHue ?? DEFAULT_CUSTOM_HUE);
  liveWheelState.sat = clampSat(initSettings.customSat ?? DEFAULT_CUSTOM_SAT);
  refreshAppearanceMenu(hostEl);
  applyAppearance(false, hostEl, true);
  bindAccentWheelEvents(hostEl, {
    getState: () => liveWheelState,
    onChange: (hue, sat, commit) => {
      liveWheelState.hue = hue;
      liveWheelState.sat = sat;
      applyWheelPreview(hostEl, hue, sat, commit);
    }
  });
  hostEl.addEventListener("click", (e) => handleAppearanceClick(e, hostEl, liveWheelState));
  if (!keydownBound) {
    keydownBound = true;
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !hostEl.hidden) closeAppearanceDrawer(hostEl);
    });
  }
  const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
  mq?.addEventListener?.("change", () => { if (getGlobalSettings().theme === "auto") applyAppearance(true, hostEl, true); });
};
