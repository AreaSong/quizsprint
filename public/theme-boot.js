/* 首屏无闪屏主题引导脚本（外链加载，确保主页面可开启严格 script-src 'self' CSP） */
(() => {
  try {
    const s = JSON.parse(localStorage.getItem("as_qb_v2_settings") || "null");
    const validT = { light: 1, bay: 1, leaf: 1, coral: 1, emerald: 1, plum: 1, brick: 1, citrus: 1, peacock: 1, mist: 1, paper: 1, sage: 1, midnight: 1, "deep-emerald": 1, dark: 1, chalkboard: 1, terminal: 1, gilded: 1 };
    const validA = { theme: 1, indigo: 1, cyan: 1, emerald: 1, amber: 1, rose: 1, violet: 1, crimson: 1, slate: 1, custom: 1 };
    const darkT = { dark: 1, midnight: 1, "deep-emerald": 1, chalkboard: 1, terminal: 1, gilded: 1 };
    const prefT = s && s.theme;
    const t = prefT === "auto"
      ? (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "midnight" : "bay")
      : (validT[prefT] ? prefT : (s && s.eyeCare ? "paper" : "bay"));
    const a = s && validA[s.accent] ? s.accent : "theme";
    const amb = s && s.ambient === "flat" ? "flat" : "soft";
    const fs = s && (s.fontScale === "compact" || s.fontScale === "large") ? s.fontScale : "normal";
    const den = s && (s.density === "compact" || s.density === "relaxed") ? s.density : "normal";
    const sch = darkT[t] ? "dark" : "light";
    const root = document.documentElement;
    root.dataset.theme = t;
    root.dataset.colorScheme = sch;
    root.dataset.accent = a;
    root.dataset.ambient = amb;
    root.dataset.fontScale = fs;
    root.dataset.density = den;
    root.style.colorScheme = sch;
    if (a === "custom" && s && s.customCss) {
      const cc = s.customCss;
      [
        ["--accent", cc.accent], ["--accent-2", cc.accent2], ["--accent-hover", cc.accentHover],
        ["--accent-soft", cc.accentSoft], ["--accent-fg", cc.accentFg], ["--accent-ink", "#ffffff"],
        ["--qs-logo-start", cc.logoStart], ["--qs-logo-end", cc.logoEnd], ["--qs-logo-foreground", "#ffffff"]
      ].forEach(([k, v]) => { if (v) root.style.setProperty(k, v); });
    }
  } catch { /* ignore */ }
})();
