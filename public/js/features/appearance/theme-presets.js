/**
 * 双色主题预设清单（Single Source of Truth）：
 * 按 3 列严丝合缝满排（浅色与质感撞色 9 套 = 3×3，护眼深色 3 套 = 3×1），无残缺孤行。
 */

export const DUO_THEME_GROUPS = [
  {
    id: "light-duo",
    label: "浅色与书房双色",
    items: [
      { id: "light", label: "纸墨素白", desc: "温润纸白 × 炭墨蓝", left: "#2563EB", right: "#F7F6F3", dark: false },
      { id: "bay", label: "晴空奶油", desc: "海湾蓝 × 奶油米", left: "#0092DD", right: "#FFFCB9", dark: false },
      { id: "leaf", label: "新叶米纸", desc: "新叶绿 × 暖米白", left: "#67B970", right: "#FCFFE7", dark: false },
      { id: "coral", label: "冰川珊瑚", desc: "珊瑚红 × 冰川蓝", left: "#EC5268", right: "#90D7FE", dark: false },
      { id: "emerald", label: "向日翡翠", desc: "翡翠绿 × 暖阳黄", left: "#057E5A", right: "#FFD535", dark: false },
      { id: "citrus", label: "柑橘香草", desc: "柑橘橙 × 香草黄", left: "#FF5E2B", right: "#FFF3BF", dark: false },
      { id: "peacock", label: "孔雀樱粉", desc: "孔雀绿 × 樱花粉", left: "#00A88A", right: "#FEA9C8", dark: false },
      { id: "plum", label: "燕麦梅韵", desc: "梅子紫 × 燕麦灰", left: "#6D2348", right: "#D5D0C4", dark: false },
      { id: "brick", label: "亚麻砖红", desc: "复古砖红 × 亚麻米", left: "#A33B3A", right: "#D7C8A2", dark: false }
    ]
  },
  {
    id: "dark-duo",
    label: "护眼深色",
    items: [
      { id: "dark", label: "温润炭灰", desc: "炭灰纸感 × 柔米白", left: "#1E1E1D", right: "#7EB2FF", dark: true },
      { id: "midnight", label: "深海靛蓝", desc: "深海蓝 × 柔天青", left: "#0B1220", right: "#38BDF8", dark: true },
      { id: "deep-emerald", label: "暗夜翡翠", desc: "深墨绿 × 翡翠青", left: "#0C1715", right: "#22B88E", dark: true }
    ]
  }
];

export const LEGACY_THEME_OPTIONS = [
  { id: "mist", label: "雾蓝", desc: "历史淡蓝底色", left: "#60A5FA", right: "#EEF3F9", dark: false },
  { id: "paper", label: "暖纸", desc: "历史宣纸底色", left: "#B45309", right: "#F4F1EA", dark: false },
  { id: "sage", label: "豆沙", desc: "历史豆沙护眼", left: "#0F766E", right: "#EAF1EC", dark: false }
];

export const SECRET_THEME_OPTIONS = [
  { id: "chalkboard", label: "黑板粉笔", desc: "墨绿黑板 × 粉笔白", left: "#182B22", right: "#6EE7B7", dark: true, secret: true },
  { id: "terminal", label: "终端极客", desc: "暗黑终端 × 荧光绿", left: "#070D0A", right: "#10B981", dark: true, secret: true }
];

export const LEGEND_THEME_OPTIONS = [
  { id: "gilded", label: "鎏金典藏", desc: "全图鉴限定暗金", left: "#120F08", right: "#F5B942", dark: true, secret: true, legend: true }
];

export const THEME_OPTIONS = DUO_THEME_GROUPS.flatMap((g) => g.items);

export const ALL_THEMES = [
  ...THEME_OPTIONS,
  ...LEGACY_THEME_OPTIONS,
  ...SECRET_THEME_OPTIONS,
  ...LEGEND_THEME_OPTIONS
];

export const THEME_IDS = ALL_THEMES.map((t) => t.id);
export const BASE_THEME_IDS = THEME_OPTIONS.map((t) => t.id);
export const DARK_THEMES = new Set(ALL_THEMES.filter((t) => t.dark).map((t) => t.id));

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

export const ACCENT_IDS = new Set(["theme", ...ACCENT_OPTIONS.map((a) => a.id), "custom"]);
export const FONT_SCALES = [["compact", "紧凑"], ["normal", "标准"], ["large", "大字"]];
export const DENSITIES = [["compact", "紧凑"], ["normal", "标准"], ["relaxed", "舒展"]];
export const AMBIENTS = [["soft", "双色柔光"], ["flat", "纯净素面"]];
export const MOTIONS = [["smooth", "流畅动效"], ["reduced", "精简动效"]];

export const findThemeMeta = (id) => ALL_THEMES.find((t) => t.id === id) || THEME_OPTIONS[0];
