/** 自定义环形色轮主题派生、交互控制与动态 Favicon / theme-color 同步 */

const CUSTOM_VAR_KEYS = [
  "--accent", "--accent-2", "--accent-hover", "--accent-soft", "--accent-fg", "--accent-ink",
  "--qs-logo-start", "--qs-logo-end", "--qs-logo-foreground"
];

export const DEFAULT_CUSTOM_HUE = 224;
export const DEFAULT_CUSTOM_SAT = 80;

export const clampHue = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_CUSTOM_HUE;
  return ((Math.round(n) % 360) + 360) % 360;
};

export const clampSat = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_CUSTOM_SAT;
  return Math.max(36, Math.min(96, Math.round(n)));
};

export const hslToHex = (h, s, l) => {
  const hh = ((h % 360) + 360) % 360;
  const ss = Math.max(0, Math.min(100, s)) / 100;
  const ll = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;
  let r = 0; let g = 0; let b = 0;
  if (hh < 60) { r = c; g = x; }
  else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; b = x; }
  else if (hh < 240) { g = x; b = c; }
  else if (hh < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const hex = (n) => Math.round((n + m) * 255).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
};

const hexToRgb = (color) => {
  const s = String(color || "").trim();
  const m = s.match(/^#([0-9a-f]{6})$/i);
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return [43, 92, 230];
};

export const hexToHsl = (hex) => {
  const [r0, g0, b0] = hexToRgb(hex);
  const r = r0 / 255; const g = g0 / 255; const b = b0 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  return { hue: clampHue(h), sat: clampSat(Math.round(s * 100)), light: Math.round(l * 100) };
};

/** 补偿黄绿/青色人眼感知偏亮，确保白字按钮与文字强调色对比度清晰 */
const perceivedLightness = (hue) => {
  const h = clampHue(hue);
  if (h >= 42 && h <= 178) return 38;
  if (h > 178 && h <= 206) return 42;
  return 49;
};

export const deriveCustomAccentPalette = (hue, sat = DEFAULT_CUSTOM_SAT, isDark = false) => {
  const h1 = clampHue(hue);
  const h2 = (h1 + 26) % 360;
  const s = clampSat(sat);
  const baseL = perceivedLightness(h1);
  const endL = Math.min(62, perceivedLightness(h2) + 8);
  const accent = hslToHex(h1, s, isDark ? Math.min(54, baseL + 3) : baseL);
  const accent2 = hslToHex(h2, Math.min(96, s + 4), endL);
  const accentHover = hslToHex(h1, s, Math.max(26, baseL - 7));
  const [r, g, b] = hexToRgb(hslToHex(h1, Math.min(92, s + 4), 56));
  const accentSoft = isDark ? `rgba(${r}, ${g}, ${b}, 0.16)` : hslToHex(h1, Math.min(90, s), 94);
  const accentFg = isDark ? hslToHex(h1, Math.min(92, s + 6), 76) : hslToHex(h1, s, Math.max(32, baseL - 2));
  const logoStart = hslToHex(h1, Math.min(94, s + 4), Math.min(54, baseL + 2));
  const logoEnd = hslToHex(h2, Math.min(96, s + 6), Math.min(64, endL + 4));
  return {
    accent, accent2, accentHover, accentSoft, accentFg,
    accentInk: "#ffffff", logoStart, logoEnd, logoFg: "#ffffff"
  };
};

export const applyCustomAccentVars = (root, hue, sat, isDark) => {
  const p = deriveCustomAccentPalette(hue, sat, isDark);
  root.style.setProperty("--accent", p.accent);
  root.style.setProperty("--accent-2", p.accent2);
  root.style.setProperty("--accent-hover", p.accentHover);
  root.style.setProperty("--accent-soft", p.accentSoft);
  root.style.setProperty("--accent-fg", p.accentFg);
  root.style.setProperty("--accent-ink", p.accentInk);
  root.style.setProperty("--qs-logo-start", p.logoStart);
  root.style.setProperty("--qs-logo-end", p.logoEnd);
  root.style.setProperty("--qs-logo-foreground", p.logoFg);
  return p;
};

export const clearCustomAccentVars = (root) => {
  for (const key of CUSTOM_VAR_KEYS) root.style.removeProperty(key);
};

let faviconSyncTimer = 0;
let lastFaviconKey = "";

const updateFaviconNow = () => {
  const logo = document.querySelector(".brand-icon .quizsprint-logo");
  const link = document.getElementById("site-favicon") || document.querySelector('link[rel="icon"]');
  const rootStyle = getComputedStyle(document.documentElement);
  const start = rootStyle.getPropertyValue("--qs-logo-start").trim() || rootStyle.getPropertyValue("--accent").trim() || "#2b5ce6";
  const end = rootStyle.getPropertyValue("--qs-logo-end").trim() || rootStyle.getPropertyValue("--accent-2").trim() || "#6366f1";
  const fg = rootStyle.getPropertyValue("--qs-logo-foreground").trim() || "#ffffff";
  const meta = document.getElementById("site-theme-color") || document.querySelector('meta[name="theme-color"]');
  if (meta && start) meta.setAttribute("content", start);

  const key = `${start}|${end}|${fg}`;
  if (!logo || !link || key === lastFaviconKey) return;
  lastFaviconKey = key;

  const copy = logo.cloneNode(true);
  const srcNodes = logo.querySelectorAll("[style]");
  const dstNodes = copy.querySelectorAll("[style]");
  srcNodes.forEach((node, idx) => {
    const prop = node.localName === "stop" ? "stop-color" : "fill";
    const resolved = getComputedStyle(node).getPropertyValue(prop).trim();
    if (resolved && dstNodes[idx]) dstNodes[idx].setAttribute(prop, resolved);
    dstNodes[idx]?.removeAttribute("style");
  });
  const svgText = new XMLSerializer().serializeToString(copy);
  link.href = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
};

/** 将当前主题/色轮配色同步到浏览器标签页 Favicon 与移动端 theme-color */
export const syncFaviconAndThemeColor = (immediate = false) => {
  if (immediate) {
    if (faviconSyncTimer) { clearTimeout(faviconSyncTimer); faviconSyncTimer = 0; }
    updateFaviconNow();
    return;
  }
  if (faviconSyncTimer) return;
  faviconSyncTimer = setTimeout(() => {
    faviconSyncTimer = 0;
    updateFaviconNow();
  }, 110);
};

export const buildAccentWheelHtml = (hue, sat) => {
  const h = clampHue(hue);
  const s = clampSat(sat);
  const p = deriveCustomAccentPalette(h, s, false);
  return `
    <div class="accent-wheel-stage">
      <div class="accent-wheel-ring" id="accent-wheel-ring" role="slider" tabindex="0"
        aria-label="环形色轮主题色相" aria-valuemin="0" aria-valuemax="359" aria-valuenow="${h}">
        <span class="accent-wheel-knob" id="accent-wheel-knob"></span>
      </div>
      <div class="accent-wheel-core" aria-hidden="true">
        <span class="accent-wheel-preview" id="accent-wheel-preview"
          style="background:linear-gradient(135deg,${p.logoStart},${p.logoEnd})"></span>
        <span class="accent-wheel-hex" id="accent-wheel-hex">${p.logoStart.toUpperCase()}</span>
      </div>
    </div>
  `;
};

export const syncAccentWheelUi = (menuEl, hue, sat, isCustomActive, displayOverride = null) => {
  if (!menuEl) return;
  const h = clampHue(hue);
  const s = clampSat(sat);
  const p = deriveCustomAccentPalette(h, s, document.documentElement.dataset.colorScheme === "dark");
  const startHex = displayOverride?.start || p.logoStart;
  const endHex = displayOverride?.end || p.logoEnd;
  const ring = menuEl.querySelector("#accent-wheel-ring");
  const knob = menuEl.querySelector("#accent-wheel-knob");
  if (ring && knob) {
    const rad = ((h - 90) * Math.PI) / 180;
    const radiusPct = 40;
    knob.style.left = `${(50 + Math.cos(rad) * radiusPct).toFixed(2)}%`;
    knob.style.top = `${(50 + Math.sin(rad) * radiusPct).toFixed(2)}%`;
    knob.style.background = displayOverride?.start || hslToHex(h, Math.min(95, s + 6), 52);
    ring.setAttribute("aria-valuenow", String(h));
  }
  const preview = menuEl.querySelector("#accent-wheel-preview");
  if (preview) preview.style.background = `linear-gradient(135deg, ${startHex}, ${endHex})`;
  const hexEl = menuEl.querySelector("#accent-wheel-hex");
  if (hexEl) hexEl.textContent = String(startHex).toUpperCase();
  const satInput = menuEl.querySelector("#accent-wheel-sat");
  if (satInput && Number(satInput.value) !== s) satInput.value = String(s);
  const satVal = menuEl.querySelector("#accent-wheel-sat-val");
  if (satVal) satVal.textContent = `${s}%`;
  menuEl.querySelectorAll("[data-toggle-wheel]").forEach((el) => {
    el.classList.toggle("active", Boolean(isCustomActive));
    el.style.setProperty("--wheel-core-color", startHex);
  });
};

const angleFromPointer = (ringEl, clientX, clientY) => {
  const rect = ringEl.getBoundingClientRect();
  const dx = clientX - (rect.left + rect.width / 2);
  const dy = clientY - (rect.top + rect.height / 2);
  return clampHue((Math.atan2(dy, dx) * 180) / Math.PI + 90);
};

export const bindAccentWheelEvents = (menuEl, { getState, onChange, onCommit }) => {
  if (!menuEl) return;
  let dragging = false;

  const emitHue = (hue, commit = false) => {
    const { sat } = getState();
    onChange(hue, sat, commit);
    if (commit) onCommit?.(hue, sat);
  };

  menuEl.addEventListener("pointerdown", (e) => {
    const ring = e.target.closest("#accent-wheel-ring");
    if (!ring) return;
    e.preventDefault();
    dragging = true;
    try { ring.setPointerCapture?.(e.pointerId); } catch { /* 兼容非原生合成指针事件 */ }
    emitHue(angleFromPointer(ring, e.clientX, e.clientY), false);
  });

  menuEl.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const ring = menuEl.querySelector("#accent-wheel-ring");
    if (!ring) return;
    emitHue(angleFromPointer(ring, e.clientX, e.clientY), false);
  });

  const finishDrag = () => {
    if (!dragging) return;
    dragging = false;
    const { hue, sat } = getState();
    onChange(hue, sat, true);
    onCommit?.(hue, sat);
  };
  menuEl.addEventListener("pointerup", finishDrag);
  menuEl.addEventListener("pointercancel", finishDrag);

  menuEl.addEventListener("keydown", (e) => {
    if (e.target.id !== "accent-wheel-ring") return;
    const step = e.shiftKey ? 15 : 5;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      emitHue(clampHue(getState().hue + step), true);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      emitHue(clampHue(getState().hue - step), true);
    }
  });

  menuEl.addEventListener("input", (e) => {
    if (e.target.id !== "accent-wheel-sat") return;
    onChange(getState().hue, clampSat(e.target.value), false);
  });
  menuEl.addEventListener("change", (e) => {
    if (e.target.id !== "accent-wheel-sat") return;
    const sat = clampSat(e.target.value);
    onChange(getState().hue, sat, true);
    onCommit?.(getState().hue, sat);
  });
};
