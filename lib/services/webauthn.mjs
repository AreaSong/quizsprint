/**
 * 零外部依赖的 WebAuthn / Passkey 服务端验证引擎（基于 Node.js 内置 node:crypto）。
 * 支持 ES256 (P-256)、RS256 (RSA)、EdDSA (Ed25519) 公钥提取与签名验证。
 */
import crypto from "node:crypto";

const sha256 = (data) => crypto.createHash("sha256").update(data).digest();
export const toBase64Url = (buf) => Buffer.from(buf).toString("base64url");
export const fromBase64Url = (str) => Buffer.from(String(str || ""), "base64url");

/** 精简 CBOR 解码器（仅用于解析 WebAuthn attestationObject 与 COSE 公钥） */
export const decodeCborFirst = (input, startOffset = 0) => {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  let pos = startOffset;

  const ensure = (n) => {
    if (pos + n > buf.length) throw new Error("CBOR 数据截断");
  };

  const readUint = (ai) => {
    if (ai < 24) return ai;
    if (ai === 24) { ensure(1); return buf[pos++]; }
    if (ai === 25) { ensure(2); const v = buf.readUInt16BE(pos); pos += 2; return v; }
    if (ai === 26) { ensure(4); const v = buf.readUInt32BE(pos); pos += 4; return v; }
    if (ai === 27) { ensure(8); const v = Number(buf.readBigUInt64BE(pos)); pos += 8; return v; }
    throw new Error(`不支持的 CBOR 附加信息: ${ai}`);
  };

  const readItem = (depth = 0) => {
    if (depth > 16) throw new Error("CBOR 嵌套层级过深");
    ensure(1);
    const initial = buf[pos++];
    const major = initial >> 5;
    const ai = initial & 0x1f;
    if (major === 0) return readUint(ai);
    if (major === 1) return -1 - readUint(ai);
    if (major === 2) {
      const len = readUint(ai);
      ensure(len);
      const out = buf.subarray(pos, pos + len);
      pos += len;
      return Buffer.from(out);
    }
    if (major === 3) {
      const len = readUint(ai);
      ensure(len);
      const out = buf.toString("utf8", pos, pos + len);
      pos += len;
      return out;
    }
    if (major === 4) {
      const len = readUint(ai);
      const arr = [];
      for (let i = 0; i < len; i += 1) arr.push(readItem(depth + 1));
      return arr;
    }
    if (major === 5) {
      const len = readUint(ai);
      const map = new Map();
      for (let i = 0; i < len; i += 1) {
        const k = readItem(depth + 1);
        map.set(k, readItem(depth + 1));
      }
      return map;
    }
    if (major === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22 || ai === 23) return null;
      throw new Error(`不支持的 CBOR 简单类型: ${ai}`);
    }
    throw new Error(`不支持的 CBOR 主类型: ${major}`);
  };

  const value = readItem(0);
  return { value, bytesRead: pos - startOffset };
};

/** 将 COSE 公钥 Map 转换为 Node.js SPKI PEM 与算法编号 */
export const coseKeyToPem = (coseMap) => {
  if (!(coseMap instanceof Map)) throw new Error("无效的 COSE 公钥结构");
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);
  if (kty === 2 && coseMap.get(-1) === 1 && (alg === undefined || alg === -7)) {
    // EC2 P-256 (ES256, alg = -7)
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (!Buffer.isBuffer(x) || !Buffer.isBuffer(y)) throw new Error("EC2 公钥坐标缺失");
    const keyObj = crypto.createPublicKey({
      key: { kty: "EC", crv: "P-256", x: toBase64Url(x), y: toBase64Url(y) },
      format: "jwk"
    });
    return { alg: -7, publicKeyPem: keyObj.export({ type: "spki", format: "pem" }).toString() };
  }
  if (kty === 3 && (alg === undefined || alg === -257)) {
    // RSA (RS256, alg = -257)
    const n = coseMap.get(-1);
    const e = coseMap.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e)) throw new Error("RSA 公钥参数缺失");
    const keyObj = crypto.createPublicKey({
      key: { kty: "RSA", n: toBase64Url(n), e: toBase64Url(e) },
      format: "jwk"
    });
    return { alg: -257, publicKeyPem: keyObj.export({ type: "spki", format: "pem" }).toString() };
  }
  if (kty === 1 && coseMap.get(-1) === 6 && (alg === undefined || alg === -8)) {
    // OKP Ed25519 (EdDSA, alg = -8)
    const x = coseMap.get(-2);
    if (!Buffer.isBuffer(x)) throw new Error("Ed25519 公钥数据缺失");
    const keyObj = crypto.createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: toBase64Url(x) },
      format: "jwk"
    });
    return { alg: -8, publicKeyPem: keyObj.export({ type: "spki", format: "pem" }).toString() };
  }
  throw new Error(`不支持的通行密钥算法类型 (kty=${kty}, alg=${alg})`);
};

/** 解析 WebAuthn authenticatorData */
export const parseAuthenticatorData = (authData) => {
  const buf = Buffer.isBuffer(authData) ? authData : Buffer.from(authData);
  if (buf.length < 37) throw new Error("authenticatorData 长度不足");
  const rpIdHash = buf.subarray(0, 32);
  const flags = buf[32];
  const up = Boolean(flags & 0x01);
  const uv = Boolean(flags & 0x04);
  const at = Boolean(flags & 0x40);
  const signCount = buf.readUInt32BE(33);
  const out = { rpIdHash, flags, up, uv, at, signCount, aaguid: "", credentialId: "", publicKeyPem: "", alg: -7 };

  if (at) {
    if (buf.length < 55) throw new Error("attestedCredentialData 长度不足");
    const aaguidBuf = buf.subarray(37, 53);
    const hex = aaguidBuf.toString("hex");
    out.aaguid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    const credIdLen = buf.readUInt16BE(53);
    if (buf.length < 55 + credIdLen) throw new Error("credentialId 长度越界");
    out.credentialId = toBase64Url(buf.subarray(55, 55 + credIdLen));
    const { value: coseKey } = decodeCborFirst(buf, 55 + credIdLen);
    const exported = coseKeyToPem(coseKey);
    out.publicKeyPem = exported.publicKeyPem;
    out.alg = exported.alg;
  }
  return out;
};

const verifyClientData = (clientDataB64, { expectedType, expectedChallenge, expectedOrigin }) => {
  const raw = fromBase64Url(clientDataB64);
  let json;
  try { json = JSON.parse(raw.toString("utf8")); } catch { throw new Error("clientDataJSON 格式无效"); }
  if (json.type !== expectedType) throw new Error("WebAuthn 操作类型不匹配");
  if (json.challenge !== expectedChallenge) throw new Error("安全挑战码不匹配或已过期");
  if (!expectedOrigin || json.origin !== expectedOrigin) {
    throw new Error(`请求来源不匹配（期望 ${expectedOrigin || "有效来源"}）`);
  }
  return { raw, json };
};

const verifyRpIdHash = (rpIdHash, expectedRpId) => {
  const expected = sha256(String(expectedRpId || ""));
  if (rpIdHash.length !== expected.length || !crypto.timingSafeEqual(rpIdHash, expected)) {
    throw new Error("RP ID 哈希校验失败，请确认当前访问域名配置一致");
  }
};

/** 校验浏览器 navigator.credentials.create() 注册结果 */
export const verifyRegistrationResponse = ({ credential, expectedChallenge, expectedOrigin, expectedRpId }) => {
  const resp = credential?.response;
  if (!resp?.clientDataJSON || !resp?.attestationObject) throw new Error("缺少通行密钥注册凭证数据");
  verifyClientData(resp.clientDataJSON, { expectedType: "webauthn.create", expectedChallenge, expectedOrigin });
  const attBuf = fromBase64Url(resp.attestationObject);
  const { value: attObj } = decodeCborFirst(attBuf, 0);
  if (!(attObj instanceof Map)) throw new Error("attestationObject 解析失败");
  const authData = attObj.get("authData");
  if (!Buffer.isBuffer(authData)) throw new Error("attestationObject 缺少 authData");
  const parsed = parseAuthenticatorData(authData);
  verifyRpIdHash(parsed.rpIdHash, expectedRpId);
  if (!parsed.up) throw new Error("未检测到用户确认操作");
  if (!parsed.at || !parsed.credentialId || !parsed.publicKeyPem) throw new Error("注册凭证缺少公钥数据");
  return {
    credentialId: parsed.credentialId,
    publicKeyPem: parsed.publicKeyPem,
    alg: parsed.alg,
    signCount: parsed.signCount,
    aaguid: parsed.aaguid,
    transports: Array.isArray(resp.transports) ? resp.transports.map((t) => String(t)).slice(0, 6) : []
  };
};

/** 校验浏览器 navigator.credentials.get() 登录断言 */
export const verifyAuthenticationResponse = ({
  credential,
  storedPasskey,
  expectedChallenge,
  expectedOrigin,
  expectedRpId
}) => {
  const resp = credential?.response;
  if (!resp?.clientDataJSON || !resp?.authenticatorData || !resp?.signature) {
    throw new Error("缺少通行密钥登录断言数据");
  }
  const { raw: clientDataRaw } = verifyClientData(resp.clientDataJSON, {
    expectedType: "webauthn.get",
    expectedChallenge,
    expectedOrigin
  });
  const authDataBuf = fromBase64Url(resp.authenticatorData);
  const parsed = parseAuthenticatorData(authDataBuf);
  verifyRpIdHash(parsed.rpIdHash, expectedRpId);
  if (!parsed.up) throw new Error("未检测到用户确认操作");

  const sigBuf = fromBase64Url(resp.signature);
  const signedData = Buffer.concat([authDataBuf, sha256(clientDataRaw)]);
  const verifyAlg = storedPasskey.alg === -8 ? null : "sha256";
  const ok = crypto.verify(verifyAlg, signedData, storedPasskey.publicKeyPem, sigBuf);
  if (!ok) throw new Error("通行密钥签名校验失败");

  // WebAuthn 规范：若两端计数器并非都为 0，新计数器必须严格递增，防止克隆重放
  const prevCount = Number(storedPasskey.signCount || 0);
  if ((parsed.signCount > 0 || prevCount > 0) && parsed.signCount <= prevCount) {
    throw new Error("检测到通行密钥计数器异常（疑似重放或克隆），登录已拒绝");
  }
  return { ok: true, newSignCount: parsed.signCount, userVerified: parsed.uv };
};
