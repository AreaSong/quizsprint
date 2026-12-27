import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { handleApiRoutes } from "../lib/routes/index.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { buildPublicLeaderboard } from "../lib/services/stats-detail.mjs";
import { BASE_EGG_IDS, COLLECTOR_EGG_ID } from "../lib/stores/user-eggs.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const makeCaller = ({ store, userStore, examStore, dataDir, uploadsDir }) => async (method, rawUrl, body = null, opts = {}) => {
  const url = new URL(rawUrl, "http://127.0.0.1:8787");
  let statusCode = 200;
  let respHeaders = {};
  let rawBody = "";
  const req = {
    method,
    url: rawUrl,
    socket: { remoteAddress: "127.0.0.1" },
    headers: {
      ...(opts.admin ? { "x-api-key": userStore.getApiKey() } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {})
    }
  };
  const res = {
    writeHead(st, h = {}) { statusCode = st; respHeaders = h; },
    end(chunk = "") { rawBody = Buffer.isBuffer(chunk) ? chunk : String(chunk || ""); }
  };
  const sendJson = (r, st, payload, extra = {}) => {
    r.writeHead(st, { "Content-Type": "application/json", ...extra });
    r.end(JSON.stringify(payload));
  };
  const handled = await handleApiRoutes(req, res, url, {
    store,
    userStore,
    examStore,
    dataDir,
    uploadsDir,
    readBody: async () => body || {},
    sendJson,
    requireAdmin: () => Boolean(opts.admin),
    audit: () => {}
  });
  return { handled, status: statusCode, headers: respHeaders, payload: rawBody ? JSON.parse(rawBody) : null };
};

test("用户偏好云端保存、彩蛋只增不减并集、15枚传奇收藏家自动唤醒与匿名隐藏徽章", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-eggs-prefs-"));
  const uploadsDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  try {
    const store = createStore(tmpDir);
    const userStore = createUserStore(tmpDir);
    const examStore = createExamStore(tmpDir);
    const call = makeCaller({ store, userStore, examStore, dataDir: tmpDir, uploadsDir });

    const { user } = userStore.register({ username: "collector_u", password: "Pass123", nickname: "藏家同学" });
    const loginRes = await call("POST", "/api/user/login", { username: "collector_u", password: "Pass123" });
    const cookie = String(loginRes.headers["Set-Cookie"] || "").split(";")[0];

    // 1. 增量保存外观与学习偏好到后端，同时过滤非法键
    const profRes1 = await call("PUT", "/api/user/profile", {
      preferences: { theme: "midnight", accent: "custom", customHue: 188, customSat: 76, eggMode: "visual", autoPopupUpdates: true, invalidHack: "x" }
    }, { cookie });
    assert.equal(profRes1.status, 200);
    assert.equal(profRes1.payload.user.preferences.theme, "midnight");
    assert.equal(profRes1.payload.user.preferences.customHue, 188);
    assert.equal(profRes1.payload.user.preferences.eggMode, "visual");
    assert.equal("invalidHack" in profRes1.payload.user.preferences, false);

    // 兼容历史遗留的 eggMode="quiet" 自动归一化为 "visual"，并过滤非法值
    const quietRes = await call("PUT", "/api/user/profile", { preferences: { eggMode: "quiet" } }, { cookie });
    assert.equal(quietRes.status, 200);
    assert.equal(quietRes.payload.user.preferences.eggMode, "visual");
    const badEggRes = await call("PUT", "/api/user/profile", { preferences: { eggMode: "invalid_mode" } }, { cookie });
    assert.equal(badEggRes.status, 200);
    assert.equal(badEggRes.payload.user.preferences.eggMode, undefined);
    await call("PUT", "/api/user/profile", { preferences: { eggMode: "visual" } }, { cookie });

    // 再次增量修改字号与界面密度、双色主题时保留已有设置
    await call("PUT", "/api/user/profile", { preferences: { fontScale: "large", density: "relaxed" } }, { cookie });
    const meRes = await call("GET", "/api/user/me", null, { cookie });
    assert.equal(meRes.payload.user.preferences.theme, "midnight");
    assert.equal(meRes.payload.user.preferences.fontScale, "large");
    assert.equal(meRes.payload.user.preferences.density, "relaxed");

    // 校验新双色主题与原配强调色（accent="theme"）同步持久化
    await call("PUT", "/api/user/profile", { preferences: { theme: "bay", accent: "theme" } }, { cookie });
    const meDuo = await call("GET", "/api/user/me", null, { cookie });
    assert.equal(meDuo.payload.user.preferences.theme, "bay");
    assert.equal(meDuo.payload.user.preferences.accent, "theme");
    assert.equal(meDuo.payload.user.preferences.density, "relaxed");

    // 2. 彩蛋同步：仅同步 3 枚 + 非法 ID 过滤
    const sync1 = await call("POST", "/api/user/eggs/sync", {
      unlocked: { streak_10: "2026-12-04 09:00", logo_tap: "2026-12-04 09:05", fake_egg: "2026-12-04 09:10" },
      muyuCount: 25
    }, { cookie });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.payload.eggs.unlockedCount, 2);
    assert.equal(sync1.payload.eggs.collector.tier, "explorer");

    // 3. 木鱼敲满 108 下自动解锁 muyu_108，并保留更早的解锁时间
    const sync2 = await call("POST", "/api/user/eggs/sync", {
      unlocked: { streak_10: "2026-12-04 10:00" },
      muyuCount: 108
    }, { cookie });
    assert.equal(sync2.payload.eggs.unlocked.streak_10, "2026-12-04 09:00");
    assert.ok(sync2.payload.eggs.unlocked.muyu_108);

    // 4. 集齐全部普通彩蛋后，服务端自动唤醒「传奇收藏家」并解锁全套限定皮肤
    const allBase = {};
    for (const id of BASE_EGG_IDS) allBase[id] = "2026-12-04 10:15";
    const syncAll = await call("POST", "/api/user/eggs/sync", { unlocked: allBase }, { cookie });
    assert.equal(syncAll.payload.eggs.unlockedCount, BASE_EGG_IDS.length + 1);
    assert.ok(syncAll.payload.eggs.unlocked[COLLECTOR_EGG_ID]);
    assert.equal(syncAll.payload.eggs.legendSkinUnlocked, true);
    assert.equal(syncAll.payload.eggs.collector.tier, "legend");

    // 5. 允许保存限定皮肤 gilded 并在 /api/user/me 完整回传
    await call("PUT", "/api/user/profile", { preferences: { theme: "gilded" } }, { cookie });
    const meLegend = await call("GET", "/api/user/me", null, { cookie });
    assert.equal(meLegend.payload.user.preferences.theme, "gilded");
    assert.equal(meLegend.payload.user.collector.tier, "legend");

    // 6. 排行榜公开可见藏家勋章；开启匿名隐身后对他人严格隐藏勋章，防反推身份
    const boardOpen = buildPublicLeaderboard(tmpDir, "", { revealAll: false });
    const openRow = boardOpen.find((r) => r.id === user.id);
    assert.equal(openRow.collectorBadge.tier, "legend");

    await call("PUT", "/api/user/profile", { hideLeaderboard: true }, { cookie });
    const boardHiddenOther = buildPublicLeaderboard(tmpDir, "other_user", { revealAll: false });
    const maskedRow = boardHiddenOther.find((r) => r.id === user.id);
    assert.equal(maskedRow.collectorBadge, null);

    // 本人看自己榜单仍保留勋章
    const boardSelf = buildPublicLeaderboard(tmpDir, user.id, { revealAll: false });
    const selfRow = boardSelf.find((r) => r.id === user.id);
    assert.equal(selfRow.collectorBadge.tier, "legend");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
