/**
 * 本地零依赖离线 SVG 图形人机验证服务（一次性挑战防重放 + 智能失败计数触发）。
 */
import crypto from "node:crypto";
import { getClientIp } from "../core/http-guard.mjs";
import { getSecurityPolicy } from "./security-policy.mjs";

const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PALETTE = ["#2563eb", "#0f766e", "#7c3aed", "#c2410c", "#0369a1", "#b91c1c"];
const CAPTCHA_TTL_MS = 2 * 60 * 1000;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_STORE_SIZE = 5000;

const challenges = new Map();
const loginFails = new Map();

const randInt = (min, max) => min + crypto.randomInt(max - min + 1);

const pruneStore = (map, now) => {
  for (const [k, v] of map.entries()) {
    if (v.expiresAt <= now) map.delete(k);
  }
  if (map.size > MAX_STORE_SIZE) {
    const excess = map.size - MAX_STORE_SIZE;
    let i = 0;
    for (const k of map.keys()) {
      map.delete(k);
      if (++i >= excess) break;
    }
  }
};

const hashCode = (code, salt) =>
  crypto.createHash("sha256").update(`${salt}:${String(code || "").toUpperCase()}`).digest("hex");

const renderCaptchaSvg = (code) => {
  const w = 116;
  const h = 38;
  const lines = Array.from({ length: 4 }, () => {
    const c = PALETTE[randInt(0, PALETTE.length - 1)];
    return `<path d="M${randInt(2, 16)} ${randInt(4, h - 4)} Q${randInt(35, 80)} ${randInt(2, h - 2)} ${randInt(w - 16, w - 2)} ${randInt(4, h - 4)}" stroke="${c}" stroke-opacity="0.32" stroke-width="1.4" fill="none"/>`;
  }).join("");
  const dots = Array.from({ length: 18 }, () => {
    const c = PALETTE[randInt(0, PALETTE.length - 1)];
    return `<circle cx="${randInt(4, w - 4)}" cy="${randInt(4, h - 4)}" r="${(randInt(8, 16) / 10).toFixed(1)}" fill="${c}" fill-opacity="0.34"/>`;
  }).join("");
  const letters = [...code].map((ch, idx) => {
    const x = 18 + idx * 24 + randInt(-3, 3);
    const y = 26 + randInt(-3, 3);
    const rot = randInt(-18, 18);
    const c = PALETTE[randInt(0, PALETTE.length - 1)];
    return `<text x="${x}" y="${y}" fill="${c}" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="22" font-weight="700" transform="rotate(${rot} ${x} ${y})">${ch}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" rx="7" fill="#f1f5f9"/>${lines}${dots}${letters}</svg>`;
};

/** 签发一次性 SVG 图形验证码挑战（2 分钟有效） */
export const createCaptchaChallenge = ({ scene = "general" } = {}) => {
  const now = Date.now();
  pruneStore(challenges, now);
  let code = "";
  for (let i = 0; i < 4; i++) code += CHARS[crypto.randomInt(CHARS.length)];
  const captchaId = `cap_${crypto.randomBytes(10).toString("hex")}`;
  const salt = crypto.randomBytes(6).toString("hex");
  challenges.set(captchaId, {
    hash: hashCode(code, salt),
    salt,
    scene: String(scene || "general"),
    expiresAt: now + CAPTCHA_TTL_MS
  });
  return {
    captchaId,
    svg: renderCaptchaSvg(code),
    expiresInSec: Math.round(CAPTCHA_TTL_MS / 1000),
    ...(process.env.NODE_ENV === "test" ? { _testAnswer: code } : {})
  };
};

/** 校验并立即作废一次性图形验证码（防重放） */
export const verifyCaptchaChallenge = (captchaId, answer, { scene = "" } = {}) => {
  const id = String(captchaId || "").trim();
  const cleanAns = String(answer || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!id || !cleanAns) return { ok: false, reason: "missing" };
  const entry = challenges.get(id);
  challenges.delete(id);
  if (!entry) return { ok: false, reason: "expired" };
  if (entry.expiresAt <= Date.now()) return { ok: false, reason: "expired" };
  if (scene && entry.scene && entry.scene !== "general" && entry.scene !== scene) {
    return { ok: false, reason: "invalid" };
  }
  const actual = hashCode(cleanAns, entry.salt);
  const ok = actual.length === entry.hash.length && crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(entry.hash));
  return ok ? { ok: true } : { ok: false, reason: "invalid" };
};

export const recordLoginFailForCaptcha = (ip, username = "") => {
  const now = Date.now();
  pruneStore(loginFails, now);
  for (const key of [`ip:${ip}`, ...(username ? [`u:${String(username).toLowerCase()}`] : [])]) {
    const cur = loginFails.get(key);
    const count = (cur && cur.expiresAt > now ? cur.count : 0) + 1;
    loginFails.set(key, { count, expiresAt: now + FAIL_WINDOW_MS });
  }
};

export const clearLoginFailForCaptcha = (ip, username = "") => {
  loginFails.delete(`ip:${ip}`);
  if (username) loginFails.delete(`u:${String(username).toLowerCase()}`);
};

export const getLoginFailCountForCaptcha = (ip, username = "") => {
  const now = Date.now();
  const ipRec = loginFails.get(`ip:${ip}`);
  const uRec = username ? loginFails.get(`u:${String(username).toLowerCase()}`) : null;
  const ipCnt = ipRec && ipRec.expiresAt > now ? ipRec.count : 0;
  const uCnt = uRec && uRec.expiresAt > now ? uRec.count : 0;
  return Math.max(ipCnt, uCnt);
};

export const resolveEffectiveCaptchaMode = (dataDir, policy = null) => {
  if (process.env.NODE_ENV === "test" && process.env.QS_ENFORCE_CAPTCHA !== "1") return "off";
  const pol = policy || getSecurityPolicy(dataDir);
  return pol?.access?.captchaMode || "smart";
};

/** 统一校验当前认证场景是否需要人机验证及验证码是否正确 */
export const checkAuthCaptcha = (dataDir, req, body, { scene = "login", username = "", policy = null } = {}) => {
  const mode = resolveEffectiveCaptchaMode(dataDir, policy);
  if (mode === "off") return { ok: true };
  const ip = getClientIp(req);
  const required = scene === "login"
    ? (mode === "always" || getLoginFailCountForCaptcha(ip, username) >= 2)
    : true;
  if (!required) return { ok: true };
  const cid = String(body?.captchaId || "").trim();
  const code = String(body?.captchaCode || "").trim();
  if (!cid || !code) {
    return { ok: false, needCaptcha: true, msg: "请输入右侧 4 位图形验证码以完成人机验证" };
  }
  const chk = verifyCaptchaChallenge(cid, code, { scene });
  if (!chk.ok) {
    return {
      ok: false,
      needCaptcha: true,
      msg: chk.reason === "expired" ? "图形验证码已过期，请点击图片刷新后重试" : "图形验证码错误，请重新输入"
    };
  }
  return { ok: true };
};

export const clearCaptchaRuntimeState = () => {
  challenges.clear();
  loginFails.clear();
};
