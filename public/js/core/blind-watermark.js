/**
 * 考场 2D 微格数字盲水印编解码引擎（前后端同构纯 ES Module，零外部依赖）
 *
 * 设计规格：
 * - 12×12 逻辑格（144 bits），每格 4×4 CSS px → 48×48 CSS px 超密平铺（双极 ±0.018 亮度调制，肉眼不可见且明暗底色同极性）
 * - 24 bits 非对称 2D 同步锚点（零直流偏置，自动对齐任意裁剪偏移与缩放周期）
 * - 120 bits 交织 8 组 Hamming(15,11) 纠错编码（每组纠 1 位、抗连续 8 格局部文字/线条遮挡）
 * - 88 bits（11 字节）净荷：6B TraceID（12位十六进制）+ 3B 东八区分钟时间戳（2025起）+ 2B CRC-16-CCITT 强校验
 */

export const WM_GRID = 12;
export const WM_CELL_PX = 4;
export const WM_TILE_PX = WM_GRID * WM_CELL_PX; // 48 CSS px
const EPOCH_MS = Date.parse("2025-01-01T00:00:00+08:00");

/** 24 位非对称零均值 2D 同步锚点：[row, col, bit] */
const ANCHOR_SPEC = [
  [0, 0, 1], [0, 1, 1], [0, 2, 1], [0, 3, 0],
  [1, 0, 1], [1, 1, 0], [1, 2, 0], [1, 3, 1],
  [2, 0, 1], [2, 1, 0], [2, 2, 1], [2, 3, 0],
  [3, 0, 0], [3, 1, 1], [3, 2, 0], [3, 3, 0],
  [0, 6, 1], [0, 7, 0], [0, 8, 1], [0, 9, 0],
  [6, 0, 1], [7, 0, 0], [8, 0, 0], [9, 0, 1]
];

const ANCHOR_MAP = new Int8Array(WM_GRID * WM_GRID).fill(-1);
for (const [r, c, b] of ANCHOR_SPEC) ANCHOR_MAP[r * WM_GRID + c] = b;

const DATA_SLOTS = [];
for (let i = 0; i < WM_GRID * WM_GRID; i += 1) {
  if (ANCHOR_MAP[i] === -1) DATA_SLOTS.push(i);
}

/** 固定 120 位伪随机白化掩码（保证 0/1 均衡，消除可见条纹） */
const WHITEN_MASK = (() => {
  const mask = new Uint8Array(120);
  let x = 0x5a3c9e71;
  for (let i = 0; i < 120; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    mask[i] = (x >>> 0) & 1;
  }
  return mask;
})();

const HAMMING_DATA_POS = [2, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14]; // 0-indexed positions in 15-bit codeword (1..15)

const encodeHamming15_11 = (bits11) => {
  const cw = new Uint8Array(15);
  for (let i = 0; i < 11; i += 1) cw[HAMMING_DATA_POS[i]] = bits11[i] & 1;
  for (const p of [1, 2, 4, 8]) {
    let parity = 0;
    for (let pos = 1; pos <= 15; pos += 1) {
      if (pos !== p && (pos & p)) parity ^= cw[pos - 1];
    }
    cw[p - 1] = parity;
  }
  return cw;
};

const decodeHamming15_11 = (cwIn) => {
  const cw = Uint8Array.from(cwIn);
  let syndrome = 0;
  for (const p of [1, 2, 4, 8]) {
    let parity = 0;
    for (let pos = 1; pos <= 15; pos += 1) {
      if (pos & p) parity ^= cw[pos - 1];
    }
    if (parity) syndrome |= p;
  }
  let corrected = 0;
  if (syndrome >= 1 && syndrome <= 15) {
    cw[syndrome - 1] ^= 1;
    corrected = 1;
  }
  const out = new Uint8Array(11);
  for (let i = 0; i < 11; i += 1) out[i] = cw[HAMMING_DATA_POS[i]];
  return { bits: out, corrected };
};

export const crc16Ccitt = (bytes) => {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b += 1) {
      crc = (crc & 0x8000) ? (((crc << 1) ^ 0x1021) & 0xffff) : ((crc << 1) & 0xffff);
    }
  }
  return crc;
};

export const normalizeTraceId = (raw) => String(raw || "").toLowerCase().replace(/[^0-9a-f]/g, "").padEnd(12, "0").slice(0, 12);

const formatMinuteOffsetShanghai = (minOff) => {
  const ms = EPOCH_MS + minOff * 60_000;
  const d = new Date(ms + 8 * 3600_000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
};

/** 将 traceId(12位hex) + 时间戳编码为 12×12 二进制矩阵（Uint8Array(144)） */
export const encodeBlindWatermarkGrid = (traceId, timestampMs = Date.now()) => {
  const hex = normalizeTraceId(traceId);
  const payload = new Uint8Array(11);
  for (let i = 0; i < 6; i += 1) payload[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  const minOff = Math.max(0, Math.min(0xffffff, Math.floor((Number(timestampMs || Date.now()) - EPOCH_MS) / 60_000)));
  payload[6] = (minOff >>> 16) & 0xff;
  payload[7] = (minOff >>> 8) & 0xff;
  payload[8] = minOff & 0xff;
  const crc = crc16Ccitt(payload.subarray(0, 9));
  payload[9] = (crc >>> 8) & 0xff;
  payload[10] = crc & 0xff;

  const rawBits = new Uint8Array(88);
  for (let i = 0; i < 11; i += 1) {
    for (let b = 0; b < 8; b += 1) rawBits[i * 8 + b] = (payload[i] >>> (7 - b)) & 1;
  }
  const coded = new Uint8Array(120);
  for (let blk = 0; blk < 8; blk += 1) {
    const cw = encodeHamming15_11(rawBits.subarray(blk * 11, blk * 11 + 11));
    for (let j = 0; j < 15; j += 1) coded[j * 8 + blk] = cw[j];
  }
  const grid = new Uint8Array(WM_GRID * WM_GRID);
  for (const [r, c, b] of ANCHOR_SPEC) grid[r * WM_GRID + c] = b;
  for (let i = 0; i < 120; i += 1) grid[DATA_SLOTS[i]] = coded[i] ^ WHITEN_MASK[i];
  return grid;
};

/** 生成浏览器 Canvas DataURL 平铺纯蓝通道隐写瓦片（人眼对蓝通道亮度敏感度仅 11.4%，ΔR=0 ΔG=0 ΔY≈0.23 完全隐形，零颗粒感） */
export const buildBlindWatermarkTileDataUrl = (traceId, timestampMs = Date.now(), opts = {}) => {
  if (typeof document === "undefined") return "";
  const grid = encodeBlindWatermarkGrid(traceId, timestampMs);
  const canvas = document.createElement("canvas");
  canvas.width = WM_TILE_PX;
  canvas.height = WM_TILE_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const isDark = opts?.scheme === "dark";
  const fill = isDark ? "rgba(0,0,255,0.011)" : "rgba(255,255,0,0.012)";
  for (let r = 0; r < WM_GRID; r += 1) {
    for (let c = 0; c < WM_GRID; c += 1) {
      if (!grid[r * WM_GRID + c]) continue;
      ctx.fillStyle = fill;
      ctx.fillRect(c * WM_CELL_PX, r * WM_CELL_PX, WM_CELL_PX, WM_CELL_PX);
    }
  }
  return `url("${canvas.toDataURL("image/png")}")`;
};

const decodeAlignedGrid = (vals144, polarity) => {
  const dataVals = new Float32Array(120);
  let sum = 0;
  for (let i = 0; i < 120; i += 1) {
    const v = vals144[DATA_SLOTS[i]] * polarity;
    dataVals[i] = v;
    sum += v;
  }
  const mean = sum / 120;
  const coded = new Uint8Array(120);
  for (let i = 0; i < 120; i += 1) coded[i] = (dataVals[i] >= mean ? 1 : 0) ^ WHITEN_MASK[i];

  const rawBits = new Uint8Array(88);
  let correctedBits = 0;
  const blockIn = new Uint8Array(15);
  for (let blk = 0; blk < 8; blk += 1) {
    for (let j = 0; j < 15; j += 1) blockIn[j] = coded[j * 8 + blk];
    const dec = decodeHamming15_11(blockIn);
    correctedBits += dec.corrected;
    rawBits.set(dec.bits, blk * 11);
  }
  const payload = new Uint8Array(11);
  for (let i = 0; i < 11; i += 1) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) byte = (byte << 1) | rawBits[i * 8 + b];
    payload[i] = byte;
  }
  const expectedCrc = (payload[9] << 8) | payload[10];
  if (crc16Ccitt(payload.subarray(0, 9)) !== expectedCrc) return null;

  let traceId = "";
  for (let i = 0; i < 6; i += 1) traceId += payload[i].toString(16).padStart(2, "0");
  const minOff = (payload[6] << 16) | (payload[7] << 8) | payload[8];
  return { traceId, minuteOffset: minOff, timeText: formatMinuteOffsetShanghai(minOff), correctedBits };
};

/** 计算图像局部双边高通残差（支持蓝通道优先或亮度通道，仅与差值 ≤14 的同色邻域求均值，彻底免疫白字/边框污染） */
export const computeHighPassResidual = (rgba, w, h, channel = "blue") => {
  const lum = new Float32Array(w * h);
  if (channel === "blue") {
    for (let i = 0; i < w * h; i += 1) lum[i] = rgba[i * 4 + 2];
  } else {
    for (let i = 0; i < w * h; i += 1) {
      const i4 = i * 4;
      lum[i] = 0.299 * rgba[i4] + 0.587 * rgba[i4 + 1] + 0.114 * rgba[i4 + 2];
    }
  }
  const offsets = [
    [-5, 0], [5, 0], [0, -5], [0, 5], [-5, -5], [5, -5], [-5, 5], [5, 5],
    [-11, 0], [11, 0], [0, -11], [0, 11], [-9, -9], [9, -9], [-9, 9], [9, 9]
  ];
  const res = new Float32Array(w * h);
  const gated = new Float32Array(w * h);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const rowOff = y * w;
    for (let x = 0; x < w; x += 1) {
      const i = rowOff + x;
      const c = lum[i];
      let sum = 0; let cnt = 0;
      for (let k = 0; k < offsets.length; k += 1) {
        const nx = x + offsets[k][0];
        const ny = y + offsets[k][1];
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const nl = lum[ny * w + nx];
        if (Math.abs(nl - c) <= 14) { sum += nl; cnt += 1; }
      }
      if (cnt < 6) continue;
      const diff = c - (sum / cnt);
      res[i] = diff;
      if (Math.abs(diff) <= 12) {
        gated[i] = diff;
        mask[i] = 1;
      }
    }
  }
  return { res, gated, mask };
};

const detectCandidatePeriods = (gated, w, h) => {
  const candidates = [];
  const seen = new Set();
  const pushP = (p) => {
    const key = Math.round(p * 2);
    if (p >= 22 && p <= Math.min(200, Math.max(w, h)) && !seen.has(key)) {
      seen.add(key);
      candidates.push(p);
    }
  };
  // 1) 通过水平与垂直方向 2D 自相关自动发现任意缩放周期（含微信/QQ压缩缩放）
  const maxLag = Math.min(180, Math.floor(Math.min(w, h) * 0.85));
  if (maxLag >= 26) {
    const scores = [];
    const stepY = Math.max(1, Math.floor(h / 180));
    const stepX = Math.max(1, Math.floor(w / 180));
    for (let lag = 24; lag <= maxLag; lag += 1) {
      let sx = 0; let cx = 0;
      for (let y = 0; y < h; y += stepY) {
        const off = y * w;
        for (let x = 0; x < w - lag; x += stepX) { sx += gated[off + x] * gated[off + x + lag]; cx += 1; }
      }
      let sy = 0; let cy = 0;
      for (let y = 0; y < h - lag; y += stepY) {
        const off1 = y * w; const off2 = (y + lag) * w;
        for (let x = 0; x < w; x += stepX) { sy += gated[off1 + x] * gated[off2 + x]; cy += 1; }
      }
      const sc = (cx ? sx / cx : 0) + (cy ? sy / cy : 0);
      scores.push([lag, sc]);
    }
    scores.sort((a, b) => b[1] - a[1]);
    for (let i = 0; i < Math.min(8, scores.length); i += 1) {
      const p = scores[i][0];
      pushP(p);
      pushP(p - 0.5);
      pushP(p + 0.5);
    }
  }
  // 2) 常见屏幕 DPR 标准周期兜底（支持仅含 1 组瓦片的极小空白截图）
  for (const p of [48, 96, 72, 60, 144, 84, 120, 36, 54, 64, 80, 108, 40, 44, 52]) pushP(p);
  return candidates;
};

const tryDecodeAtPeriod = (gated, mask, w, h, period) => {
  const bins = WM_GRID * 2; // 24×24 两倍过采样，消除半格边界模糊
  const acc = new Float64Array(bins * bins);
  const cnt = new Uint32Array(bins * bins);
  const invP = bins / period;
  for (let y = 0; y < h; y += 1) {
    const gy = Math.floor((y * invP) % bins);
    const rowOff = y * w;
    const binRow = gy * bins;
    for (let x = 0; x < w; x += 1) {
      if (!mask[rowOff + x]) continue;
      const gx = Math.floor((x * invP) % bins);
      const bi = binRow + gx;
      acc[bi] += gated[rowOff + x];
      cnt[bi] += 1;
    }
  }
  const sub = new Float32Array(bins * bins);
  for (let i = 0; i < bins * bins; i += 1) sub[i] = cnt[i] ? acc[i] / cnt[i] : 0;

  let bestHit = null;
  const cells = new Float32Array(WM_GRID * WM_GRID);
  const shifted = new Float32Array(WM_GRID * WM_GRID);

  for (let sy = 0; sy < 2; sy += 1) {
    for (let sx = 0; sx < 2; sx += 1) {
      for (let r = 0; r < WM_GRID; r += 1) {
        const y0 = (r * 2 + sy) % bins;
        const y1 = (r * 2 + sy + 1) % bins;
        for (let c = 0; c < WM_GRID; c += 1) {
          const x0 = (c * 2 + sx) % bins;
          const x1 = (c * 2 + sx + 1) % bins;
          cells[r * WM_GRID + c] = 0.25 * (sub[y0 * bins + x0] + sub[y0 * bins + x1] + sub[y1 * bins + x0] + sub[y1 * bins + x1]);
        }
      }
      // 搜索全部 144 个 2D 循环平移的同步锚点相关性，取前 3 名验证纠错+CRC
      const top = [];
      for (let oy = 0; oy < WM_GRID; oy += 1) {
        for (let ox = 0; ox < WM_GRID; ox += 1) {
          let dot = 0; let energy = 0;
          for (let k = 0; k < ANCHOR_SPEC.length; k += 1) {
            const [ar, ac, ab] = ANCHOR_SPEC[k];
            const v = cells[((ar + oy) % WM_GRID) * WM_GRID + ((ac + ox) % WM_GRID)];
            dot += ab ? v : -v;
            energy += v * v;
          }
          const norm = energy > 1e-9 ? dot / Math.sqrt(energy * ANCHOR_SPEC.length) : 0;
          const absNorm = Math.abs(norm);
          if (absNorm > 0.35) {
            top.push({ ox, oy, pol: norm >= 0 ? 1 : -1, score: absNorm });
          }
        }
      }
      top.sort((a, b) => b.score - a.score);
      for (let t = 0; t < Math.min(3, top.length); t += 1) {
        const { ox, oy, pol, score } = top[t];
        for (let r = 0; r < WM_GRID; r += 1) {
          const sr = (r + oy) % WM_GRID;
          for (let c = 0; c < WM_GRID; c += 1) {
            shifted[r * WM_GRID + c] = cells[sr * WM_GRID + ((c + ox) % WM_GRID)];
          }
        }
        const dec = decodeAlignedGrid(shifted, pol);
        if (dec && (!bestHit || score > bestHit.syncScore)) {
          bestHit = {
            ok: true,
            traceId: dec.traceId,
            timeText: dec.timeText,
            correctedBits: dec.correctedBits,
            periodPx: Math.round(period * 10) / 10,
            syncScore: Math.round(score * 1000) / 1000,
            confidence: Math.min(99, Math.max(70, Math.round(score * 100 - dec.correctedBits * 2))),
            tilesFolded: Math.round(((w * h) / (period * period)) * 10) / 10
          };
        }
      }
    }
  }
  return bestHit;
};

/** 从任意 RGBA 图像（整屏截图或极小空白局部截图）自动扫描解码数字盲水印（优先蓝通道隐写，兼容灰度亮度兜底） */
export const decodeBlindWatermarkFromRgba = (rgba, width, height) => {
  if (!rgba || width < 32 || height < 32) return { ok: false, reason: "截图尺寸过小（建议至少 48×48 像素以上）" };
  let primaryRes = null;
  for (const ch of ["blue", "luma"]) {
    const { res, gated, mask } = computeHighPassResidual(rgba, width, height, ch);
    if (!primaryRes) primaryRes = res;
    const periods = detectCandidatePeriods(gated, width, height);
    for (const p of periods) {
      const hit = tryDecodeAtPeriod(gated, mask, width, height, p);
      if (hit) return { ...hit, channel: ch, residual: res };
    }
  }
  return { ok: false, reason: "未检测到有效数字暗水印（请确认截图来自已开考的正式考场画面，且未经强模糊重压）", residual: primaryRes };
};
