/** 设备机型研判档案持久化存储（支持本机精准关联、同硬件精确复用与近似硬件提示） */
import { getDb } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import {
  buildHardwareSnapshot,
  computeHardwareHashes,
  computePhysicalDisplay,
  decodeGpuHardware,
  detectHardwareAnomalies,
  DEVICE_PROFILE_PROMPT_VERSION
} from "../services/device-intel.mjs";

const safeJson = (raw, fb) => {
  try { return JSON.parse(raw || ""); } catch { return fb; }
};

const SOURCE_LABELS = {
  ai_paste: "外部 AI 导入",
  ai_builtin: "站内 AI 研判",
  manual: "人工登记"
};

const VALID_TRUST_LEVELS = new Set(["", "trusted", "shared_lab", "high_risk"]);
const TRUST_LABELS = {
  trusted: "可信设备",
  shared_lab: "公共机房",
  high_risk: "高危关注"
};

const CONF_RANK = { "高": 3, "中": 2, "低": 1 };

const formatProfileRow = (r) => {
  if (!r) return null;
  const source = r.source || "ai_paste";
  const trustLevel = VALID_TRUST_LEVELS.has(r.trust_level) ? r.trust_level : "";
  return {
    deviceId: r.device_id,
    hardwareHash: r.hardware_hash || "",
    similarHash: r.similar_hash || "",
    primaryModel: r.primary_model || "",
    brand: r.brand || "",
    category: r.category || "",
    confidence: r.confidence || "中",
    candidates: safeJson(r.candidates_json, []),
    specs: safeJson(r.specs_json, {}),
    riskNote: r.risk_note || "",
    summary: r.summary || "",
    source,
    sourceLabel: SOURCE_LABELS[source] || source,
    trustLevel,
    trustLabel: TRUST_LABELS[trustLevel] || "",
    adminNote: r.admin_note || "",
    verified: Boolean(r.verified),
    verifiedBy: r.verified_by || "",
    verifiedAt: r.verified_at || "",
    promptVersion: r.prompt_version || "",
    history: safeJson(r.history_json, []),
    hardwareSnapshot: safeJson(r.hardware_snapshot_json, {}),
    recordedBy: r.recorded_by || "",
    recordedAt: r.recorded_at || "",
    updatedAt: r.updated_at || ""
  };
};

const pickBetterProfile = (cur, next) => {
  if (!cur) return next;
  if (Boolean(next.verified) !== Boolean(cur.verified)) return next.verified ? next : cur;
  const rCur = CONF_RANK[cur.confidence] || 1;
  const rNext = CONF_RANK[next.confidence] || 1;
  if (rNext !== rCur) return rNext > rCur ? next : cur;
  return String(next.updatedAt || "") > String(cur.updatedAt || "") ? next : cur;
};

const buildHistoryEntry = (row) => ({
  at: row.updated_at || row.recorded_at || shanghaiNowIso(),
  by: row.recorded_by || "",
  source: row.source || "ai_paste",
  promptVersion: row.prompt_version || "",
  primaryModel: row.primary_model || "",
  brand: row.brand || "",
  category: row.category || "",
  confidence: row.confidence || "中",
  verified: Boolean(row.verified),
  summary: String(row.summary || "").slice(0, 200)
});

/** 写入或更新设备机型研判档案（保留首次记录时间 recordedAt，留存历史版本并支持人工确认防覆盖） */
export const upsertDeviceProfile = (dataDir, {
  deviceId = "",
  hardwareHash = "",
  similarHash = "",
  primaryModel = "",
  brand = "",
  category = "",
  confidence = "中",
  candidates = [],
  specs = {},
  riskNote = "",
  summary = "",
  source = "ai_paste",
  hardwareSnapshot = {},
  recordedBy = "",
  promptVersion = "",
  verified,
  preserveVerified = false
} = {}) => {
  const cleanId = String(deviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  const cleanModel = String(primaryModel || "").trim().slice(0, 120);
  if (!cleanId) return { error: "缺少有效的设备指纹 ID (deviceId)" };
  if (!cleanModel) return { error: "请提供主推断机型名称 (primaryModel)" };

  const db = getDb(dataDir);
  const existing = db.prepare("SELECT * FROM device_profiles WHERE device_id = ?").get(cleanId);
  if (preserveVerified && existing?.verified) {
    return {
      error: `设备 ${cleanId} 已人工确认锁定（${existing.primary_model}），已跳过 AI 自动覆盖`,
      protected: true,
      profile: formatProfileRow(existing)
    };
  }
  const now = shanghaiNowIso();
  const recordedAt = existing?.recorded_at || now;
  const finalHw = String(hardwareHash || hardwareSnapshot?.hardwareHash || existing?.hardware_hash || "").slice(0, 32);
  const finalSim = String(similarHash || hardwareSnapshot?.similarHash || existing?.similar_hash || "").slice(0, 32);
  const finalSnap = hardwareSnapshot && Object.keys(hardwareSnapshot).length
    ? JSON.stringify(hardwareSnapshot)
    : (existing?.hardware_snapshot_json || "{}");
  const cleanSource = SOURCE_LABELS[source] ? source : "ai_paste";
  const cleanActor = String(recordedBy || "").trim().slice(0, 64);
  const finalPromptVer = String(promptVersion || (cleanSource !== "manual" ? DEVICE_PROFILE_PROMPT_VERSION : (existing?.prompt_version || ""))).slice(0, 24);
  const nextVerified = typeof verified === "boolean" ? (verified ? 1 : 0) : Number(existing?.verified || 0);
  const nextVerifiedBy = nextVerified ? (existing?.verified ? (existing.verified_by || cleanActor) : cleanActor) : "";
  const nextVerifiedAt = nextVerified ? (existing?.verified ? (existing.verified_at || now) : now) : "";
  const prevHistory = safeJson(existing?.history_json, []);
  const nextHistory = existing?.primary_model
    ? [buildHistoryEntry(existing), ...(Array.isArray(prevHistory) ? prevHistory : [])].slice(0, 12)
    : (Array.isArray(prevHistory) ? prevHistory.slice(0, 12) : []);

  db.prepare(`
    INSERT INTO device_profiles (
      device_id, hardware_hash, similar_hash, primary_model, brand, category, confidence,
      candidates_json, specs_json, risk_note, summary, source, hardware_snapshot_json,
      recorded_by, verified, verified_by, verified_at, prompt_version, history_json,
      recorded_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      hardware_hash = excluded.hardware_hash,
      similar_hash = excluded.similar_hash,
      primary_model = excluded.primary_model,
      brand = excluded.brand,
      category = excluded.category,
      confidence = excluded.confidence,
      candidates_json = excluded.candidates_json,
      specs_json = excluded.specs_json,
      risk_note = excluded.risk_note,
      summary = excluded.summary,
      source = excluded.source,
      hardware_snapshot_json = excluded.hardware_snapshot_json,
      recorded_by = excluded.recorded_by,
      verified = excluded.verified,
      verified_by = excluded.verified_by,
      verified_at = excluded.verified_at,
      prompt_version = excluded.prompt_version,
      history_json = excluded.history_json,
      updated_at = excluded.updated_at
  `).run(
    cleanId, finalHw, finalSim, cleanModel,
    String(brand || "").trim().slice(0, 48),
    String(category || "").trim().slice(0, 32),
    ["高", "中", "低"].includes(confidence) ? confidence : "中",
    JSON.stringify(Array.isArray(candidates) ? candidates.slice(0, 12) : []),
    JSON.stringify(specs && typeof specs === "object" ? specs : {}),
    String(riskNote || "").trim().slice(0, 1000),
    String(summary || "").trim().slice(0, 1000),
    cleanSource, finalSnap, cleanActor,
    nextVerified, nextVerifiedBy, nextVerifiedAt, finalPromptVer, JSON.stringify(nextHistory),
    recordedAt, now
  );
  invalidateProfileIndexes(dataDir);
  return { ok: true, profile: getDeviceProfile(dataDir, cleanId) };
};

/** 人工确认或解除锁定设备机型档案（人工确认后，后续批量/站内 AI 研判不会自动覆盖） */
export const setDeviceProfileVerified = (dataDir, deviceId, { verified = true, verifiedBy = "" } = {}) => {
  const cleanId = String(deviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  if (!cleanId) return { error: "缺少有效的设备指纹 ID (deviceId)" };
  const db = getDb(dataDir);
  const existing = db.prepare("SELECT * FROM device_profiles WHERE device_id = ?").get(cleanId);
  if (!existing || !existing.primary_model) return { error: "该设备尚未建档机型，无法设置人工确认状态" };
  const now = shanghaiNowIso();
  const actor = String(verifiedBy || "").trim().slice(0, 64);
  const flag = verified ? 1 : 0;
  db.prepare(`
    UPDATE device_profiles
    SET verified = ?, verified_by = ?, verified_at = ?, updated_at = ?
    WHERE device_id = ?
  `).run(flag, flag ? actor : "", flag ? now : "", now, cleanId);
  invalidateProfileIndexes(dataDir);
  return { ok: true, profile: getDeviceProfile(dataDir, cleanId) };
};

export const getDeviceProfile = (dataDir, deviceId) => {
  const cleanId = String(deviceId || "").trim();
  if (!cleanId) return null;
  const row = getDb(dataDir).prepare("SELECT * FROM device_profiles WHERE device_id = ?").get(cleanId);
  return formatProfileRow(row);
};

export const deleteDeviceProfile = (dataDir, deviceId) => {
  const cleanId = String(deviceId || "").trim();
  if (!cleanId) return { error: "缺少设备指纹 ID" };
  const res = getDb(dataDir).prepare("DELETE FROM device_profiles WHERE device_id = ?").run(cleanId);
  if (!res.changes) return { error: "未找到该设备的机型档案" };
  invalidateProfileIndexes(dataDir);
  return { ok: true };
};

/** 更新指定设备的治理标签（可信 / 公共机房免多号告警 / 高危重点关注）与管理员备注，未建档设备亦可独立打标 */
export const updateDeviceGovernance = (dataDir, deviceId, { trustLevel = "", adminNote = "", recordedBy = "" } = {}) => {
  const cleanId = String(deviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  if (!cleanId) return { error: "缺少有效的设备指纹 ID (deviceId)" };
  const cleanTrust = VALID_TRUST_LEVELS.has(String(trustLevel || "")) ? String(trustLevel || "") : "";
  const cleanNote = String(adminNote || "").trim().slice(0, 160);
  const now = shanghaiNowIso();
  const db = getDb(dataDir);
  const existing = db.prepare("SELECT device_id FROM device_profiles WHERE device_id = ?").get(cleanId);
  if (existing) {
    db.prepare("UPDATE device_profiles SET trust_level = ?, admin_note = ?, updated_at = ? WHERE device_id = ?")
      .run(cleanTrust, cleanNote, now, cleanId);
  } else {
    db.prepare(`
      INSERT INTO device_profiles (
        device_id, hardware_hash, similar_hash, primary_model, brand, category, confidence,
        candidates_json, specs_json, risk_note, summary, source, hardware_snapshot_json,
        recorded_by, trust_level, admin_note, recorded_at, updated_at
      ) VALUES (?, '', '', '', '', '', '中', '[]', '{}', '', '', 'manual', '{}', ?, ?, ?, ?, ?)
    `).run(cleanId, String(recordedBy || "").slice(0, 64), cleanTrust, cleanNote, now, now);
  }
  invalidateProfileIndexes(dataDir);
  return {
    ok: true,
    governance: { deviceId: cleanId, trustLevel: cleanTrust, trustLabel: TRUST_LABELS[cleanTrust] || "", adminNote: cleanNote },
    profile: getDeviceProfile(dataDir, cleanId)
  };
};

export const getDeviceGovernance = (dataDir, deviceId) => {
  const cleanId = String(deviceId || "").trim();
  if (!cleanId) return null;
  try {
    const r = getDb(dataDir).prepare("SELECT trust_level, admin_note FROM device_profiles WHERE device_id = ?").get(cleanId);
    if (!r || (!r.trust_level && !r.admin_note)) return null;
    const trustLevel = VALID_TRUST_LEVELS.has(r.trust_level) ? r.trust_level : "";
    return { trustLevel, trustLabel: TRUST_LABELS[trustLevel] || "", adminNote: r.admin_note || "" };
  } catch {
    return null;
  }
};

/** 用最新采集到的完整硬件指纹平滑升级已有档案的 hardware_hash / similar_hash（严格保留首次记录时间与研判结论） */
export const syncDeviceProfileHardwareSignature = (dataDir, { deviceId = "", logId = "", sessionId = "", recordedBy = "" } = {}) => {
  const cleanId = String(deviceId || "").trim();
  if (!cleanId) return { error: "缺少设备指纹 ID" };
  const existing = getDeviceProfile(dataDir, cleanId);
  if (!existing) return { error: "该设备尚未建档，无法同步硬件签名" };
  const snap = resolveHardwareContextForDevice(dataDir, { deviceId: cleanId, logId, sessionId });
  if (!snap?.hardwareHash) return { error: "未找到包含有效硬件特征的最新登录或会话记录" };
  const now = shanghaiNowIso();
  getDb(dataDir).prepare(`
    UPDATE device_profiles
    SET hardware_hash = ?, similar_hash = ?, hardware_snapshot_json = ?,
        recorded_by = CASE WHEN ? != '' THEN ? ELSE recorded_by END,
        updated_at = ?
    WHERE device_id = ?
  `).run(
    snap.hardwareHash,
    snap.similarHash || existing.similarHash || "",
    JSON.stringify(snap),
    String(recordedBy || "").trim().slice(0, 64),
    String(recordedBy || "").trim().slice(0, 64),
    now,
    cleanId
  );
  invalidateProfileIndexes(dataDir);
  return { ok: true, profile: getDeviceProfile(dataDir, cleanId) };
};

export const listDeviceProfiles = (dataDir, { keyword = "", limit = 200 } = {}) => {
  const db = getDb(dataDir);
  const safeLimit = Math.min(500, Math.max(1, Number(limit || 200)));
  const kw = String(keyword || "").trim().toLowerCase();
  const rows = kw
    ? db.prepare(`
        SELECT * FROM device_profiles
        WHERE LOWER(device_id || ' ' || hardware_hash || ' ' || primary_model || ' ' || brand || ' ' || category || ' ' || candidates_json || ' ' || specs_json || ' ' || summary) LIKE ?
        ORDER BY updated_at DESC LIMIT ?
      `).all(`%${kw}%`, safeLimit)
    : db.prepare("SELECT * FROM device_profiles ORDER BY updated_at DESC LIMIT ?").all(safeLimit);

  const hitRows = db.prepare("SELECT device_id, COUNT(*) AS cnt FROM login_logs WHERE device_id != '' GROUP BY device_id").all();
  const hitByDev = new Map(hitRows.map((r) => [r.device_id, Number(r.cnt || 0)]));
  return rows.map((r) => {
    const p = formatProfileRow(r);
    return { ...p, logHits: hitByDev.get(p.deviceId) || 0 };
  });
};

/** 根据登录日志或会话记录反查一条可供建档的硬件上下文 */
export const resolveHardwareContextForDevice = (dataDir, { deviceId = "", logId = "", sessionId = "" } = {}) => {
  const db = getDb(dataDir);
  let row = null;
  if (logId) {
    row = db.prepare("SELECT * FROM login_logs WHERE id = ?").get(String(logId));
  }
  if (!row && sessionId) {
    row = db.prepare("SELECT * FROM user_sessions WHERE id = ?").get(String(sessionId));
  }
  if (!row && deviceId) {
    row = db.prepare("SELECT * FROM login_logs WHERE device_id = ? ORDER BY created_at DESC LIMIT 1").get(String(deviceId))
      || db.prepare("SELECT * FROM user_sessions WHERE device_id = ? ORDER BY last_seen_at DESC LIMIT 1").get(String(deviceId));
  }
  if (!row) return null;
  return buildHardwareSnapshot({
    deviceId: row.device_id || deviceId,
    createdAt: row.created_at || row.last_seen_at || "",
    deviceType: row.device_type || "",
    deviceModel: row.device_model || "",
    osDetail: row.os_detail || "",
    browserDetail: row.browser_detail || "",
    userAgent: row.user_agent || "",
    clientMeta: safeJson(row.client_meta_json, {})
  });
};

const TENTATIVE_MODEL_RE = /^(?:未知|暂定|无法|待确认|不明)|[（(]\s*(?:暂定|未知|待定|候选)/i;

const isEligibleForAutoReuse = (p) => {
  if (!p?.primaryModel || !p?.hardwareHash) return false;
  if (p.confidence === "低") return false;
  if (TENTATIVE_MODEL_RE.test(p.primaryModel)) return false;
  return true;
};

const profileIndexesCache = new Map(); // db -> { ts, data }
const PROFILE_INDEX_TTL_MS = process.env.NODE_ENV === "test" ? 0 : 3000;

const invalidateProfileIndexes = (dataDir) => {
  try { profileIndexesCache.delete(getDb(dataDir)); } catch { /* ignore */ }
};

const loadProfileIndexes = (dataDir) => {
  const db = getDb(dataDir);
  const now = Date.now();
  const hit = profileIndexesCache.get(db);
  if (hit && PROFILE_INDEX_TTL_MS > 0 && now - hit.ts < PROFILE_INDEX_TTL_MS) return hit.data;
  const rows = db.prepare("SELECT * FROM device_profiles").all().map(formatProfileRow);
  const byDevice = new Map();
  const byHardware = new Map();
  const bySimilar = new Map();
  for (const p of rows) {
    byDevice.set(p.deviceId, p);
    if (isEligibleForAutoReuse(p)) {
      byHardware.set(p.hardwareHash, pickBetterProfile(byHardware.get(p.hardwareHash), p));
    }
    if (p.similarHash && p.confidence !== "低" && !TENTATIVE_MODEL_RE.test(p.primaryModel)) {
      bySimilar.set(p.similarHash, pickBetterProfile(bySimilar.get(p.similarHash), p));
    }
  }
  const data = { byDevice, byHardware, bySimilar };
  if (PROFILE_INDEX_TTL_MS > 0) profileIndexesCache.set(db, { ts: now, data });
  return data;
};

const summarizeDecodedHardware = (item, hashes) => {
  const m = item.clientMeta || {};
  const disp = computePhysicalDisplay(m.screen, m.dpr);
  const gpuInfo = decodeGpuHardware(m.gpu, m.webgpu);
  return {
    hardwareHash: hashes.hardwareHash,
    similarHash: hashes.similarHash,
    physicalScreen: disp.physical,
    aspectRatio: disp.ratio,
    scalePct: disp.scalePct,
    gpuLabel: gpuInfo.label,
    gpuPciId: gpuInfo.pciId,
    isVirtualGpu: gpuInfo.isVirtual,
    anomalies: detectHardwareAnomalies(item)
  };
};

/** 批量为登录轨迹或在线会话附加已建档机型（本机精准 / 同硬件复用 / 近似硬件参考）与本地硬件解码 */
export const attachDeviceProfilesToRows = (dataDir, rows = []) => {
  if (!Array.isArray(rows) || !rows.length) return [];
  const { byDevice, byHardware, bySimilar } = loadProfileIndexes(dataDir);
  return rows.map((item) => {
    const computed = computeHardwareHashes(item);
    const hardwareHash = computed.hardwareHash || "";
    const similarHash = computed.similarHash || "";
    const direct = item.deviceId ? byDevice.get(item.deviceId) : null;
    const directHasModel = Boolean(direct?.primaryModel);
    const hwMatch = !directHasModel && hardwareHash ? byHardware.get(hardwareHash) : null;
    const simMatch = !directHasModel && !hwMatch && similarHash ? bySimilar.get(similarHash) : null;
    const deviceGovernance = direct && (direct.trustLevel || direct.adminNote)
      ? { trustLevel: direct.trustLevel, trustLabel: direct.trustLabel, adminNote: direct.adminNote }
      : null;

    let deviceProfile = null;
    if (directHasModel) {
      const needsSignatureSync = Boolean(hardwareHash && hardwareHash !== direct.hardwareHash);
      deviceProfile = {
        ...direct,
        matchType: "exact_device",
        matchedFromDeviceId: direct.deviceId,
        needsSignatureSync,
        ...(needsSignatureSync ? { latestHardwareHash: hardwareHash, latestSimilarHash: similarHash } : {})
      };
    } else if (hwMatch) {
      deviceProfile = { ...hwMatch, matchType: "exact_hardware", matchedFromDeviceId: hwMatch.deviceId, needsSignatureSync: false };
    }
    const similarProfile = simMatch
      ? {
          deviceId: simMatch.deviceId,
          primaryModel: simMatch.primaryModel,
          brand: simMatch.brand,
          confidence: simMatch.confidence,
          recordedAt: simMatch.recordedAt,
          updatedAt: simMatch.updatedAt,
          specs: simMatch.specs,
          candidatesCount: Array.isArray(simMatch.candidates) ? simMatch.candidates.length : 0
        }
      : null;

    return {
      ...item,
      hardwareHash,
      similarHash,
      hardwareDecoded: summarizeDecodedHardware(item, { hardwareHash, similarHash }),
      deviceGovernance,
      deviceProfile,
      similarProfile
    };
  });
};
