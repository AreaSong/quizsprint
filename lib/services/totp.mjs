import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";

const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const base32Encode = (buf) => {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += B32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
};

export const base32Decode = (str) => {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
};

export const generateTotpSecret = () => base32Encode(crypto.randomBytes(20));

export const generateTotpCode = (secret, { timeMs = Date.now(), stepSec = 30, digits = 6 } = {}) => {
  const key = base32Decode(secret);
  if (!key.length) return "";
  const counter = BigInt(Math.floor(timeMs / 1000 / stepSec));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter, 0);
  const hmac = crypto.createHmac("sha1", key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  return String(bin % (10 ** digits)).padStart(digits, "0");
};

export const verifyTotpCode = (secret, code, { timeMs = Date.now(), window = 1 } = {}) => {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean) || !secret) return false;
  for (let delta = -window; delta <= window; delta += 1) {
    const expected = generateTotpCode(secret, { timeMs: timeMs + delta * 30_000 });
    if (expected.length === clean.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(clean))) {
      return true;
    }
  }
  return false;
};

export const buildOtpAuthUri = ({ secret, accountName, issuer = "QuizSprint" }) => {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
};

export const getUserTotpInfo = (dataDir, userId) => {
  const row = getDb(dataDir).prepare("SELECT id, username, role, totp_secret, totp_enabled FROM users WHERE id = ?").get(String(userId || ""));
  if (!row) return null;
  return {
    id: row.id, username: row.username, role: row.role,
    secret: String(row.totp_secret || ""), enabled: Boolean(row.totp_enabled)
  };
};

export const beginUserTotpSetup = (dataDir, userId) => {
  const info = getUserTotpInfo(dataDir, userId);
  if (!info) return { error: "账号不存在" };
  if (info.enabled) return { error: "当前账号已启用 2FA，如需更换密钥请先关闭现有 2FA" };
  const secret = generateTotpSecret();
  getDb(dataDir).prepare("UPDATE users SET totp_secret = ?, totp_enabled = 0 WHERE id = ?").run(secret, info.id);
  return { ok: true, secret, otpauthUri: buildOtpAuthUri({ secret, accountName: info.username }) };
};

export const confirmUserTotpSetup = (dataDir, userId, code) => {
  const info = getUserTotpInfo(dataDir, userId);
  if (!info || !info.secret) return { error: "请先生成 2FA 密钥" };
  if (!verifyTotpCode(info.secret, code)) return { error: "6 位动态验证码不正确，请核对设备时间后重试" };
  getDb(dataDir).prepare("UPDATE users SET totp_enabled = 1 WHERE id = ?").run(info.id);
  return { ok: true, enabled: true };
};

export const disableUserTotp = (dataDir, userId) => {
  const res = getDb(dataDir).prepare("UPDATE users SET totp_secret = '', totp_enabled = 0 WHERE id = ?").run(String(userId || ""));
  return res.changes ? { ok: true, enabled: false } : { error: "账号不存在" };
};
