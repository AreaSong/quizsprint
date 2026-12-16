import { getUserFromRequest } from "../services/auth.mjs";
import { buildAuthEtagScope, sendJsonCached } from "../core/http-etag.mjs";
import { getDb } from "../core/db.mjs";
import { fmtQuickActionLabel } from "../services/audit-formatter.mjs";
import { aggregateLoginLogsByDevice } from "../services/login-log.mjs";
import {
  buildDeviceIdentifyPrompt,
  identifyDeviceWithAi,
  parseAiDeviceProfilePayload,
  parseAiDeviceProfilesBatchPayload
} from "../services/device-intel.mjs";
import { requireSuperAdminMw } from "../core/route-guards.mjs";
import { createRouter } from "../core/router.mjs";
import {
  deleteDeviceProfile,
  listDeviceProfiles,
  resolveHardwareContextForDevice,
  syncDeviceProfileHardwareSignature,
  updateDeviceGovernance,
  upsertDeviceProfile
} from "../stores/device-profile-store.mjs";
import {
  executeRiskQuickAction,
  getSecurityPostureSummary,
  querySecurityRelationGraph
} from "../services/security-ops.mjs";

const router = createRouter();
export const listRoutes = router.listRoutes;

const resolveActorName = (rc) => getUserFromRequest(rc.req, rc.userStore)?.username || "admin";

router.get("/api/admin/security/posture", requireSuperAdminMw, (rc) =>
  rc.sendJson(rc.res, 200, { code: 200, posture: getSecurityPostureSummary(rc.dataDir) }));

router.get("/api/admin/security/relations", requireSuperAdminMw, (rc) => {
  const out = querySecurityRelationGraph(rc.dataDir, {
    type: rc.url.searchParams.get("type") || "device",
    value: rc.url.searchParams.get("value") || "",
    hours: Number(rc.url.searchParams.get("hours") || 168)
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.post("/api/admin/security/quick-action", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const actor = resolveActorName(rc);
  const out = executeRiskQuickAction(rc.dataDir, rc.userStore, { ...body, actor });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  const target = String(body?.deviceId || body?.ip || (Array.isArray(body?.userIds) ? `${body.userIds.length}个账号` : "") || "security").slice(0, 64);
  rc.audit?.("security.quick_action", target, `${fmtQuickActionLabel(body?.action)} · ${out.msg || ""}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out });
});

router.get("/api/admin/login-logs/aggregate-devices", requireSuperAdminMw, (rc) =>
  rc.sendJson(rc.res, 200, {
    code: 200,
    groups: aggregateLoginLogsByDevice(rc.dataDir, {
      limit: Number(rc.url.searchParams.get("limit") || 120),
      sinceHours: Number(rc.url.searchParams.get("hours") || 0)
    })
  }));

router.get("/api/admin/device-profiles", requireSuperAdminMw, (rc) => {
  const profiles = listDeviceProfiles(rc.dataDir, {
    keyword: rc.url.searchParams.get("q") || "",
    limit: Number(rc.url.searchParams.get("limit") || 200)
  });
  sendJsonCached(rc.req, rc.res, { code: 200, profiles }, {
    scopeKey: buildAuthEtagScope({ isSuperAdmin: true, apiKeyId: rc.req?._qsApiKey?.id || "", extra: `dprof:${rc.url.search}` }),
    fallbackSendJson: rc.sendJson
  });
});

router.post("/api/admin/device-profiles/import", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const parsed = body?.rawText
    ? parseAiDeviceProfilePayload(body.rawText)
    : parseAiDeviceProfilePayload(body?.profile || body);
  if (parsed.error) return rc.sendJson(rc.res, 400, { code: 400, msg: parsed.error });

  const targetDevId = String(body?.deviceId || parsed.data.deviceId || "").trim();
  if (!targetDevId) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: "缺少目标设备指纹 ID (deviceId)" });
  }
  const snap = resolveHardwareContextForDevice(rc.dataDir, {
    deviceId: targetDevId,
    logId: body?.logId || "",
    sessionId: body?.sessionId || ""
  }) || {};
  const out = upsertDeviceProfile(rc.dataDir, {
    ...parsed.data,
    deviceId: targetDevId,
    hardwareHash: body?.hardwareHash || snap.hardwareHash || "",
    similarHash: body?.similarHash || snap.similarHash || "",
    source: body?.source || (body?.rawText ? "ai_paste" : "manual"),
    hardwareSnapshot: snap,
    recordedBy: resolveActorName(rc)
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("device_profile.save", targetDevId, `${out.profile.primaryModel} (${out.profile.sourceLabel})`);
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: `已建档：${out.profile.primaryModel}` });
});

router.post("/api/admin/device-profiles/import-batch", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const parsed = body?.rawText
    ? parseAiDeviceProfilesBatchPayload(body.rawText)
    : parseAiDeviceProfilesBatchPayload(body?.items || body);
  if (parsed.error) return rc.sendJson(rc.res, 400, { code: 400, msg: parsed.error });
  const actor = resolveActorName(rc);
  const source = body?.source || "ai_paste";
  const savedProfiles = [];
  const errors = [...(parsed.errors || [])];
  for (const item of parsed.items) {
    const snap = resolveHardwareContextForDevice(rc.dataDir, { deviceId: item.deviceId }) || {};
    const out = upsertDeviceProfile(rc.dataDir, {
      ...item,
      hardwareHash: snap.hardwareHash || item.hardwareHash || "",
      similarHash: snap.similarHash || item.similarHash || "",
      source,
      hardwareSnapshot: snap,
      recordedBy: actor
    });
    if (out.error) errors.push(`${item.deviceId}: ${out.error}`);
    else savedProfiles.push(out.profile);
  }
  if (!savedProfiles.length) {
    return rc.sendJson(rc.res, 400, { code: 400, msg: errors[0] || "批量导入未成功保存任何设备" });
  }
  rc.audit?.("device_profile.import_batch", `${savedProfiles.length}台`, savedProfiles.slice(0, 5).map((p) => `${p.deviceId}:${p.primaryModel}`).join("；"));
  rc.sendJson(rc.res, 200, {
    code: 200,
    ok: true,
    savedCount: savedProfiles.length,
    skippedCount: errors.length,
    profiles: savedProfiles,
    errors,
    msg: `已批量建档 ${savedProfiles.length} 台设备${errors.length ? `（跳过 ${errors.length} 项）` : ""}`
  });
});

router.post("/api/admin/device-profiles/sync-signature", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = syncDeviceProfileHardwareSignature(rc.dataDir, {
    deviceId: body?.deviceId || "",
    logId: body?.logId || "",
    sessionId: body?.sessionId || "",
    recordedBy: resolveActorName(rc)
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("device_profile.sync_signature", out.profile.deviceId, `${out.profile.primaryModel} → ${out.profile.hardwareHash}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: `已同步最新硬件签名 (${out.profile.hardwareHash})，保留首次记录时间` });
});

router.post("/api/admin/device-profiles/identify", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const deviceId = String(body?.deviceId || "").trim();
  const snap = resolveHardwareContextForDevice(rc.dataDir, {
    deviceId,
    logId: body?.logId || "",
    sessionId: body?.sessionId || ""
  });
  const targetItem = snap
    ? {
        deviceId: snap.deviceId || deviceId,
        deviceType: snap.deviceType,
        deviceModel: snap.deviceModel,
        osDetail: snap.osDetail,
        browserDetail: snap.browserDetail,
        userAgent: snap.userAgent,
        clientMeta: {
          screen: snap.display?.logical?.replace("×", "x") || "",
          dpr: snap.display?.dpr || 0,
          availScreen: snap.availScreen,
          colorDepth: snap.colorDepth,
          isExtended: snap.isExtended,
          refreshHz: snap.refreshHz,
          colorGamut: snap.colorGamut,
          hdr: snap.hdr,
          touchPoints: snap.touchPoints,
          pointer: snap.pointer,
          anyPointer: snap.anyPointer,
          hover: snap.hover,
          cores: snap.cores,
          memory: snap.memory,
          platform: snap.platform,
          platformVersion: snap.platformVersion,
          arch: snap.arch,
          bitness: snap.bitness,
          formFactors: snap.formFactors,
          model: snap.modelHint,
          gpu: snap.gpuRaw,
          gpuVendor: snap.gpuVendor,
          gpuMaxTex: snap.gpuMaxTex,
          webgl2: snap.webgl2,
          webgpu: snap.webgpu,
          audioChannels: snap.audioChannels,
          codecs: snap.codecs,
          battery: snap.battery,
          timezone: snap.timezone,
          languages: snap.languages,
          webdriver: snap.webdriver
        }
      }
    : (body?.record || null);
  if (!targetItem) return rc.sendJson(rc.res, 404, { code: 404, msg: "未找到对应的设备硬件记录" });
  if (body?.promptOnly) {
    return rc.sendJson(rc.res, 200, { code: 200, prompt: buildDeviceIdentifyPrompt(targetItem) });
  }
  try {
    const aiOut = await identifyDeviceWithAi(rc.pickLocalAiConfig(body), targetItem);
    if (aiOut.error) return rc.sendJson(rc.res, 422, { code: 422, msg: aiOut.error, raw: aiOut.raw || "" });
    const finalDevId = deviceId || targetItem.deviceId || aiOut.profile.deviceId;
    if (body?.autoSave !== false && finalDevId) {
      const saved = upsertDeviceProfile(rc.dataDir, {
        ...aiOut.profile,
        deviceId: finalDevId,
        hardwareHash: snap?.hardwareHash || "",
        similarHash: snap?.similarHash || "",
        source: "ai_builtin",
        hardwareSnapshot: snap || {},
        recordedBy: resolveActorName(rc)
      });
      if (saved.ok) {
        rc.audit?.("device_profile.ai_identify", finalDevId, saved.profile.primaryModel);
        return rc.sendJson(rc.res, 200, { code: 200, profile: saved.profile, raw: aiOut.raw, msg: `AI 已研判并建档：${saved.profile.primaryModel}` });
      }
    }
    rc.sendJson(rc.res, 200, { code: 200, parsed: aiOut.profile, raw: aiOut.raw });
  } catch (err) {
    const status = Number(err?.statusCode);
    const code = status >= 400 && status < 600 ? status : 502;
    rc.sendJson(rc.res, code, { code, msg: err?.message || "站内 AI 研判失败，可改用「复制 AI 研判模板」发送给外部 AI 后粘贴导入" });
  }
});

router.put("/api/admin/device-profiles/:deviceId/governance", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const out = updateDeviceGovernance(rc.dataDir, rc.params.deviceId, {
    trustLevel: body?.trustLevel || "",
    adminNote: body?.adminNote || "",
    recordedBy: resolveActorName(rc)
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("device_profile.governance", rc.params.deviceId, `${out.governance.trustLabel || "普通设备"}${out.governance.adminNote ? ` · ${out.governance.adminNote}` : ""}`);
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: "已保存设备治理标签与备注" });
});

router.put("/api/admin/device-profiles/:deviceId", requireSuperAdminMw, async (rc) => {
  const body = await rc.readBody(rc.req);
  const parsed = parseAiDeviceProfilePayload({ ...body, deviceId: rc.params.deviceId });
  if (parsed.error) return rc.sendJson(rc.res, 400, { code: 400, msg: parsed.error });
  const snap = resolveHardwareContextForDevice(rc.dataDir, { deviceId: rc.params.deviceId }) || {};
  const out = upsertDeviceProfile(rc.dataDir, {
    ...parsed.data,
    deviceId: rc.params.deviceId,
    hardwareHash: body?.hardwareHash || snap.hardwareHash || "",
    similarHash: body?.similarHash || snap.similarHash || "",
    source: body?.source || "manual",
    hardwareSnapshot: snap,
    recordedBy: resolveActorName(rc)
  });
  if (out.error) return rc.sendJson(rc.res, 400, { code: 400, msg: out.error });
  rc.audit?.("device_profile.update", rc.params.deviceId, out.profile.primaryModel);
  rc.sendJson(rc.res, 200, { code: 200, ...out, msg: `已更新机型档案：${out.profile.primaryModel}` });
});

router.delete("/api/admin/device-profiles/:deviceId", requireSuperAdminMw, (rc) => {
  const snap = getDb(rc.dataDir).prepare("SELECT primary_model, trust_level FROM device_profiles WHERE device_id = ?").get(rc.params.deviceId);
  const out = deleteDeviceProfile(rc.dataDir, rc.params.deviceId);
  if (out.error) return rc.sendJson(rc.res, 404, { code: 404, msg: out.error });
  rc.audit?.("device_profile.delete", rc.params.deviceId, snap?.primary_model ? `原建档机型：${snap.primary_model}` : "删除设备档案");
  rc.sendJson(rc.res, 200, { code: 200, ok: true, msg: "已删除该设备机型档案" });
});

/** 设备硬件机型档案管理与 AI 研判路由 */
export const handleDeviceProfileRoutes = (req, res, url, ctx) => router.handle(req, res, url, ctx);

export { handleDeviceProfileRoutes as handle };
