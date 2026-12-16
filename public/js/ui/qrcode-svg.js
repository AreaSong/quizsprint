/**
 * 全站单源头纯本地离线 QR Code SVG 生成器（ISO/IEC 18004 Byte 模式，纠错等级 M，V1~V11）。
 *
 * 定位与职责：
 * - 零第三方依赖纯前端本地编码并输出内联 SVG，专用于 2FA / TOTP 绑定二维码等隐私敏感场景；
 * - 严禁向任何外部接口发送密钥或 URI，确保凭据全程停留在本地浏览器。
 *
 * 使用示例：
 * ```js
 * import { renderQrCodeSvg } from "/js/ui/qrcode-svg.js";
 * box.innerHTML = renderQrCodeSvg(otpauthUri, { size: 180, margin: 4 });
 * ```
 */

const VERSION_M_SPECS = [
  null,
  [16, 10, 1, 16, 0, 0],
  [28, 16, 1, 28, 0, 0],
  [44, 26, 1, 44, 0, 0],
  [64, 18, 2, 32, 0, 0],
  [86, 24, 2, 43, 0, 0],
  [108, 16, 4, 27, 0, 0],
  [124, 18, 4, 31, 0, 0],
  [154, 22, 2, 38, 2, 39],
  [182, 22, 3, 36, 2, 37],
  [216, 26, 4, 43, 1, 44],
  [254, 30, 1, 50, 4, 51]
];

const ALIGN_CENTERS = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54]
];

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

const gfMul = (a, b) => {
  let x = a;
  let y = b;
  let res = 0;
  for (let i = 0; i < 8; i += 1) {
    if (y & 1) res ^= x;
    const hi = x & 0x80;
    x = (x << 1) & 0xff;
    if (hi) x ^= 0x1d;
    y >>= 1;
  }
  return res;
};

const rsGeneratorPoly = (degree) => {
  let poly = [1];
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
    root = gfMul(root, 2);
  }
  return poly.slice(1);
};

const rsComputeRemainder = (data, ecLen) => {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Array(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < ecLen; i += 1) rem[i] ^= gfMul(gen[i], factor);
  }
  return rem;
};

const encodeDataCodewords = (bytes, version) => {
  const [totalData, ecLen, b1, d1, b2, d2] = VERSION_M_SPECS[version];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalData * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  let padToggle = 0;
  while (data.length < totalData) {
    data.push(padToggle % 2 === 0 ? 0xec : 0x11);
    padToggle += 1;
  }
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  const pushBlocks = (count, len) => {
    for (let i = 0; i < count; i += 1) {
      const slice = data.slice(offset, offset + len);
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeRemainder(slice, ecLen));
    }
  };
  pushBlocks(b1, d1);
  pushBlocks(b2, d2);
  const out = [];
  const maxDataLen = Math.max(d1, d2);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < ecLen; i += 1) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return out;
};

const drawFinder = (mat, fn, r0, c0) => {
  const n = mat.length;
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= n || c < 0 || c >= n) continue;
      const on = (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6))
        || (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6))
        || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
      mat[r][c] = on ? 1 : 0;
      fn[r][c] = 1;
    }
  }
};

const drawAlignment = (mat, fn, cr, cc) => {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const on = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      mat[cr + dr][cc + dc] = on ? 1 : 0;
      fn[cr + dr][cc + dc] = 1;
    }
  }
};

const bchFormatBits = (mask) => {
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  return ((data << 10) | rem) ^ 0x5412;
};

const bchVersionBits = (version) => {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
  return (version << 12) | rem;
};

const drawFormatInfo = (mat, fn, mask) => {
  const n = mat.length;
  const bits = bchFormatBits(mask);
  const tl = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
  ];
  for (let idx = 0; idx < 15; idx += 1) {
    const bit = (bits >> (14 - idx)) & 1;
    const [r, c] = tl[idx];
    mat[r][c] = bit;
    fn[r][c] = 1;
    const [r2, c2] = idx < 7 ? [n - 1 - idx, 8] : [8, n - 15 + idx];
    mat[r2][c2] = bit;
    fn[r2][c2] = 1;
  }
  mat[n - 8][8] = 1;
  fn[n - 8][8] = 1;
};

const drawVersionInfo = (mat, fn, version) => {
  if (version < 7) return;
  const n = mat.length;
  const bits = bchVersionBits(version);
  for (let i = 0; i < 18; i += 1) {
    const bit = (bits >> i) & 1;
    const r = Math.floor(i / 3);
    const c = n - 11 + (i % 3);
    mat[r][c] = bit;
    fn[r][c] = 1;
    mat[c][r] = bit;
    fn[c][r] = 1;
  }
};

const scoreMatrix = (mat) => {
  const n = mat.length;
  let score = 0;
  let dark = 0;
  for (let r = 0; r < n; r += 1) {
    let runR = 1;
    let runC = 1;
    for (let c = 0; c < n; c += 1) {
      if (mat[r][c]) dark += 1;
      if (c > 0) {
        if (mat[r][c] === mat[r][c - 1]) runR += 1;
        else { if (runR >= 5) score += runR - 2; runR = 1; }
        if (mat[c][r] === mat[c - 1][r]) runC += 1;
        else { if (runC >= 5) score += runC - 2; runC = 1; }
      }
      if (r < n - 1 && c < n - 1) {
        const s = mat[r][c] + mat[r][c + 1] + mat[r + 1][c] + mat[r + 1][c + 1];
        if (s === 0 || s === 4) score += 3;
      }
    }
    if (runR >= 5) score += runR - 2;
    if (runC >= 5) score += runC - 2;
  }
  const pct = Math.abs((dark * 100) / (n * n) - 50);
  score += Math.floor(pct / 5) * 10;
  return score;
};

const placeQrCodewords = (base, fn, codewords) => {
  const n = base.length;
  let bitIdx = 0;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < n; step += 1) {
      const row = upward ? n - 1 - step : step;
      for (const dc of [0, -1]) {
        const c = col + dc;
        if (fn[row][c]) continue;
        const cw = codewords[bitIdx >> 3] || 0;
        base[row][c] = (cw >> (7 - (bitIdx & 7))) & 1;
        bitIdx += 1;
      }
    }
    upward = !upward;
  }
};

const selectBestQrMask = (base, fn) => {
  const n = base.length;
  let bestMat = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const cand = base.map((row) => Uint8Array.from(row));
    const maskFn = MASK_FNS[mask];
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (!fn[r][c] && maskFn(r, c)) cand[r][c] ^= 1;
      }
    }
    drawFormatInfo(cand, fn, mask);
    const sc = scoreMatrix(cand);
    if (sc < bestScore) { bestScore = sc; bestMat = cand; }
  }
  return bestMat;
};

/**
 * 将 UTF-8 文本编码为 ISO/IEC 18004 二维码模块矩阵（Byte 模式，纠错等级 M，V1~V11 自动选最优掩码）。
 *
 * @param {string} text - 待编码文本（如 `otpauth://...` URI）
 * @returns {Uint8Array[]} `N × N` 黑白模块矩阵（`1` 为暗模块，`0` 为亮模块）
 */
export const buildQrMatrix = (text) => {
  const bytes = new TextEncoder().encode(String(text || ""));
  let version = 0;
  for (let v = 1; v < VERSION_M_SPECS.length; v += 1) {
    const overhead = v >= 10 ? 3 : 2;
    if (bytes.length + overhead <= VERSION_M_SPECS[v][0]) { version = v; break; }
  }
  if (!version) throw new Error("二维码内容过长");
  const n = version * 4 + 17;
  const base = Array.from({ length: n }, () => new Uint8Array(n));
  const fn = Array.from({ length: n }, () => new Uint8Array(n));

  drawFinder(base, fn, 0, 0);
  drawFinder(base, fn, 0, n - 7);
  drawFinder(base, fn, n - 7, 0);
  for (let i = 8; i < n - 8; i += 1) {
    base[6][i] = i % 2 === 0 ? 1 : 0; fn[6][i] = 1;
    base[i][6] = i % 2 === 0 ? 1 : 0; fn[i][6] = 1;
  }
  const centers = ALIGN_CENTERS[version];
  const lastCenter = centers[centers.length - 1];
  for (const r of centers) {
    for (const c of centers) {
      if ((r === 6 && c === 6) || (r === 6 && c === lastCenter) || (r === lastCenter && c === 6)) continue;
      drawAlignment(base, fn, r, c);
    }
  }
  drawFormatInfo(base, fn, 0);
  drawVersionInfo(base, fn, version);
  placeQrCodewords(base, fn, encodeDataCodewords(bytes, version));
  return selectBestQrMask(base, fn);
};

/**
 * 离线渲染纯内联 SVG 二维码字符串（零网络外发，专用于 2FA / TOTP 绑定）。
 *
 * @param {string} text - 待编码文本
 * @param {object} [opts]
 * @param {number} [opts.size=176] - SVG 展示宽高（px）
 * @param {number} [opts.margin=4] - 四周静区留白（模块数）
 * @returns {string} 完整 `<svg>` 字符串
 */
export const renderQrCodeSvg = (text, { size = 176, margin = 4 } = {}) => {
  const mat = buildQrMatrix(text);
  const n = mat.length;
  const total = n + margin * 2;
  const parts = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (mat[r][c]) parts.push(`M${c + margin} ${r + margin}h1v1h-1z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" role="img" aria-label="两步验证二维码" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${parts.join("")}" fill="#0f172a"/></svg>`;
};
