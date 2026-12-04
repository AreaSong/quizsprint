import { getGlobalSettings } from "../../api.js";

let audioCtx = null;

const getAudioContext = () => {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
};

/** 检查当前是否允许播放彩蛋音效（eggMode: 'full' | 'visual' | 'off'） */
export const isEggAudioEnabled = () => {
  const mode = getGlobalSettings().eggMode || "full";
  return mode === "full";
};

const playTone = (ctx, { freq, endFreq = freq, start = 0, duration = 0.16, gain = 0.06, type = "triangle" }) => {
  const now = ctx.currentTime + start;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
  amp.gain.setValueAtTime(0.0001, now);
  amp.gain.linearRampToValueAtTime(gain, now + Math.min(0.018, duration * 0.25));
  amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(amp);
  amp.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
};

const SOUND_RECIPES = {
  combo10: [
    { freq: 523.25, start: 0, duration: 0.13, gain: 0.055, type: "triangle" },
    { freq: 659.25, start: 0.08, duration: 0.14, gain: 0.055, type: "triangle" },
    { freq: 783.99, start: 0.16, duration: 0.24, gain: 0.06, type: "sine" }
  ],
  combo25: [
    { freq: 523.25, start: 0, duration: 0.12, gain: 0.05, type: "triangle" },
    { freq: 659.25, start: 0.07, duration: 0.12, gain: 0.055, type: "triangle" },
    { freq: 783.99, start: 0.14, duration: 0.14, gain: 0.06, type: "triangle" },
    { freq: 1046.5, start: 0.22, duration: 0.34, gain: 0.065, type: "sine" }
  ],
  grand: [
    { freq: 523.25, start: 0, duration: 0.12, gain: 0.05, type: "triangle" },
    { freq: 659.25, start: 0.07, duration: 0.12, gain: 0.05, type: "triangle" },
    { freq: 783.99, start: 0.14, duration: 0.14, gain: 0.055, type: "triangle" },
    { freq: 1046.5, start: 0.21, duration: 0.28, gain: 0.065, type: "sine" },
    { freq: 1318.5, start: 0.30, duration: 0.38, gain: 0.05, type: "sine" }
  ],
  wrong5: [
    { freq: 392.0, endFreq: 349.23, start: 0, duration: 0.18, gain: 0.045, type: "sine" },
    { freq: 329.63, endFreq: 293.66, start: 0.14, duration: 0.24, gain: 0.04, type: "sine" }
  ],
  wrong10: [
    { freq: 349.23, start: 0, duration: 0.16, gain: 0.045, type: "sine" },
    { freq: 293.66, start: 0.13, duration: 0.18, gain: 0.042, type: "sine" },
    { freq: 329.63, start: 0.28, duration: 0.28, gain: 0.045, type: "triangle" }
  ],
  comeback: [
    { freq: 440.0, start: 0, duration: 0.10, gain: 0.05, type: "triangle" },
    { freq: 587.33, start: 0.08, duration: 0.12, gain: 0.055, type: "triangle" },
    { freq: 880.0, start: 0.16, duration: 0.26, gain: 0.06, type: "sine" }
  ],
  stamp: [
    { freq: 196.0, endFreq: 110.0, start: 0, duration: 0.09, gain: 0.075, type: "sine" },
    { freq: 659.25, start: 0.07, duration: 0.22, gain: 0.05, type: "triangle" }
  ],
  unlock: [
    { freq: 783.99, start: 0, duration: 0.12, gain: 0.045, type: "sine" },
    { freq: 1174.66, start: 0.09, duration: 0.24, gain: 0.05, type: "sine" }
  ],
  muyu: [
    { freq: 420, endFreq: 215, start: 0, duration: 0.11, gain: 0.09, type: "sine" },
    { freq: 840, endFreq: 520, start: 0, duration: 0.045, gain: 0.045, type: "triangle" }
  ]
};

/** 播放指定类型的纯 Web Audio 合成轻音效（零外部音频依赖） */
export const playEggSound = (kind = "unlock") => {
  if (!isEggAudioEnabled()) return;
  const recipe = SOUND_RECIPES[kind];
  if (!recipe) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    for (const note of recipe) playTone(ctx, note);
  } catch {
    // 浏览器自动播放策略拦截或无音频硬件时静默降级
  }
};
