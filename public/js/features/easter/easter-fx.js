import { escapeHtml } from "../../api.js";

const prefersReducedMotion = () => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

let canvasEl = null;
let ctx2d = null;
let particles = [];
let rafId = 0;
let lastFrameTs = 0;
let bannerTimer = 0;

const ensureCanvas = () => {
  if (canvasEl && document.body.contains(canvasEl)) return canvasEl;
  canvasEl = document.createElement("canvas");
  canvasEl.id = "qs-egg-canvas";
  canvasEl.className = "egg-fx-canvas";
  canvasEl.setAttribute("aria-hidden", "true");
  document.body.appendChild(canvasEl);
  ctx2d = canvasEl.getContext("2d");
  resizeCanvas();
  window.addEventListener("resize", resizeCanvas, { passive: true });
  return canvasEl;
};

const resizeCanvas = () => {
  if (!canvasEl || !ctx2d) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvasEl.width = Math.floor(window.innerWidth * dpr);
  canvasEl.height = Math.floor(window.innerHeight * dpr);
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
};

const drawParticle = (ctx, p) => {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, p.alpha));
  ctx.translate(p.x, p.y);
  ctx.rotate(p.rot);
  ctx.fillStyle = p.color;
  if (p.shape === "rain") {
    ctx.beginPath();
    ctx.roundRect?.(-p.w / 2, -p.h / 2, p.w, p.h, p.w);
    if (!ctx.roundRect) ctx.rect(-p.w / 2, -p.h / 2, p.w, p.h);
    ctx.fill();
  } else if (p.shape === "circle") {
    ctx.beginPath();
    ctx.arc(0, 0, p.w * 0.55, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
  }
  ctx.restore();
};

const tickCanvas = (ts) => {
  if (!ctx2d || !canvasEl) { rafId = 0; return; }
  const dt = Math.min(0.04, lastFrameTs ? (ts - lastFrameTs) / 1000 : 0.016);
  lastFrameTs = ts;
  ctx2d.clearRect(0, 0, window.innerWidth, window.innerHeight);

  const next = [];
  for (const p of particles) {
    p.age += dt;
    if (p.age >= p.life) continue;
    p.vy += p.gravity * dt;
    p.vx *= p.drag;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.rot += p.vrot * dt;
    const progress = p.age / p.life;
    p.alpha = progress < 0.15 ? progress / 0.15 : (1 - (progress - 0.15) / 0.85);
    drawParticle(ctx2d, p);
    next.push(p);
  }
  particles = next;
  if (particles.length) {
    rafId = requestAnimationFrame(tickCanvas);
  } else {
    ctx2d.clearRect(0, 0, window.innerWidth, window.innerHeight);
    rafId = 0;
    lastFrameTs = 0;
  }
};

const pushParticles = (list) => {
  if (prefersReducedMotion() || !list.length) return;
  ensureCanvas();
  particles.push(...list);
  if (particles.length > 260) particles = particles.slice(-260);
  if (!rafId) {
    lastFrameTs = 0;
    rafId = requestAnimationFrame(tickCanvas);
  }
};

const PALETTES = {
  normal: ["#3b82f6", "#6366f1", "#10b981", "#f59e0b", "#ec4899", "#06b6d4"],
  gold: ["#f59e0b", "#fbbf24", "#fde68a", "#fb923c", "#ffffff", "#6366f1"],
  grand: ["#f59e0b", "#fbbf24", "#34d399", "#38bdf8", "#a855f7", "#f43f5e"],
  ice: ["#38bdf8", "#818cf8", "#34d399", "#e0f2fe"]
};

/** 精致彩带喷射（不阻塞交互） */
export const playConfetti = ({ intensity = "normal", originX = null, originY = null } = {}) => {
  const palette = PALETTES[intensity] || PALETTES.normal;
  const count = intensity === "grand" ? 96 : (intensity === "gold" ? 68 : 44);
  const w = window.innerWidth;
  const h = window.innerHeight;
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const side = originX == null ? (i % 2 === 0 ? w * 0.24 : w * 0.76) : originX;
    const x = side + (Math.random() - 0.5) * (originX == null ? w * 0.34 : 40);
    const y = originY == null ? Math.min(120, h * 0.16) + (Math.random() - 0.5) * 28 : originY;
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.45;
    const speed = 150 + Math.random() * (intensity === "grand" ? 310 : 230);
    list.push({
      x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 40,
      gravity: 460 + Math.random() * 140,
      drag: 0.985,
      w: 5 + Math.random() * 5,
      h: 8 + Math.random() * 6,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 9,
      color: palette[i % palette.length],
      shape: i % 4 === 0 ? "circle" : "rect",
      life: 1.05 + Math.random() * 0.65,
      age: 0,
      alpha: 1
    });
  }
  pushParticles(list);
};

/** 柔和微雨飘落动效（连错关怀，舒缓不刺眼） */
export const playGentleRain = (count = 36) => {
  const w = window.innerWidth;
  const colors = ["#60a5fa", "#93c5fd", "#7dd3fc", "#a5b4fc"];
  const list = [];
  for (let i = 0; i < count; i += 1) {
    list.push({
      x: Math.random() * w,
      y: -16 - Math.random() * 110,
      vx: -24 - Math.random() * 20,
      vy: 260 + Math.random() * 190,
      gravity: 90,
      drag: 0.998,
      w: 2.2 + Math.random() * 1.4,
      h: 12 + Math.random() * 10,
      rot: 0.11,
      vrot: 0,
      color: colors[i % colors.length],
      shape: "rain",
      life: 0.95 + Math.random() * 0.5,
      age: 0,
      alpha: 0.85
    });
  }
  pushParticles(list);
};

/** 单点破冰/星光脉冲爆散 */
export const playSparkBurst = ({ x = window.innerWidth / 2, y = window.innerHeight * 0.25, palette = "ice", count = 30 } = {}) => {
  const colors = PALETTES[palette] || PALETTES.ice;
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.25;
    const speed = 110 + Math.random() * 210;
    list.push({
      x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      gravity: 210,
      drag: 0.95,
      w: 4 + Math.random() * 4,
      h: 4 + Math.random() * 4,
      rot: Math.random() * Math.PI,
      vrot: (Math.random() - 0.5) * 10,
      color: colors[i % colors.length],
      shape: i % 2 === 0 ? "circle" : "rect",
      life: 0.65 + Math.random() * 0.35,
      age: 0,
      alpha: 1
    });
  }
  pushParticles(list);
};

/** 答题区短促边框流光反馈（不改布局、自动还原） */
export const pulseQuestionCard = (tone = "gold") => {
  if (prefersReducedMotion()) return;
  const box = document.querySelector(".question-box");
  if (!box) return;
  const cls = `egg-pulse-${tone}`;
  box.classList.remove("egg-pulse-gold", "egg-pulse-shield", "egg-pulse-ice", "egg-pulse-rain");
  void box.offsetWidth;
  box.classList.add(cls);
  setTimeout(() => box.classList.remove(cls), 1400);
};

/** 顶部精致悬浮彩蛋横幅（玻璃拟态 + 可选印章 + 可点击快捷动作，不阻断下方操作） */
export const showEggBanner = ({ badge = "", title = "", subtitle = "", tone = "gold", stamp = "", actionLabel = "", onAction = null, duration = 4200 } = {}) => {
  let host = document.getElementById("qs-egg-banner-host");
  if (!host) {
    host = document.createElement("div");
    host.id = "qs-egg-banner-host";
    host.className = "egg-banner-host";
    document.body.appendChild(host);
  }
  if (bannerTimer) clearTimeout(bannerTimer);
  host.innerHTML = `
    <div class="egg-banner is-${escapeHtml(tone)}" role="status" aria-live="polite">
      <div class="egg-banner-body">
        ${badge ? `<span class="egg-banner-badge">${escapeHtml(badge)}</span>` : ""}
        <div class="egg-banner-text">
          <div class="egg-banner-title">${escapeHtml(title)}</div>
          ${subtitle ? `<div class="egg-banner-sub">${escapeHtml(subtitle)}</div>` : ""}
        </div>
      </div>
      <div class="egg-banner-right">
        ${stamp ? `<span class="egg-stamp">${escapeHtml(stamp)}</span>` : ""}
        ${actionLabel ? `<button type="button" class="egg-banner-act">${escapeHtml(actionLabel)}</button>` : ""}
        <button type="button" class="egg-banner-close" title="关闭提示" aria-label="关闭提示">×</button>
      </div>
    </div>
  `;
  const banner = host.querySelector(".egg-banner");
  const dismiss = () => {
    if (!banner || banner.classList.contains("is-out")) return;
    banner.classList.add("is-out");
    setTimeout(() => { if (host.contains(banner)) host.innerHTML = ""; }, 220);
  };
  banner?.querySelector(".egg-banner-close")?.addEventListener("click", dismiss);
  banner?.querySelector(".egg-banner-act")?.addEventListener("click", () => { onAction?.(); dismiss(); });
  bannerTimer = setTimeout(dismiss, duration);
};
