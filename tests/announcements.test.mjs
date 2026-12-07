import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { filterAnnouncementsForViewer, normalizeAnnouncements } from "../lib/stores/announcement-store.mjs";
import { batchImportOrgPaths } from "../lib/stores/org-store.mjs";
import { getSiteConfig, getUserSeenUpdateIds, markUserSeenUpdates, saveSiteConfig } from "../lib/stores/site-store.mjs";
import {
  announcementSeenToken,
  isPopupAnnouncement,
  parseCloudSeenPopupVersion,
  readViewerSeenPopups
} from "../public/js/features/shell/announcement-center.js";

test("多级优先级通告：排序、受众组织向下继承、时间窗、静默改字/重推版本与路由防注入", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-ann-test-"));
  try {
    const db = getDb(tmpDir);
    const orgRes = batchImportOrgPaths(tmpDir, [
      "计算机学院/软件工程/2024级/1班",
      "外国语学院/英语/2024级/1班"
    ]);
    const csCollege = orgRes.units.find((u) => u.name === "计算机学院");
    const csClass = orgRes.units.find((u) => u.name === "1班" && u.pathNames[0] === "计算机学院");
    const flClass = orgRes.units.find((u) => u.name === "1班" && u.pathNames[0] === "外国语学院");

    const nowMs = Date.now();
    const pastIso = new Date(nowMs - 3600_000).toISOString();
    const futureIso = new Date(nowMs + 3600_000).toISOString();

    const saved = saveSiteConfig(tmpDir, {
      announcements: [
        { id: "a_info", title: "日常题库上新", priority: "info", audience: "all" },
        { id: "a_imp", title: "网站全站重构上线", content: "- 全新主题\n- 更流畅交互", priority: "important", audience: "all", popup: true, actionRoute: "#about", actionLabel: "查看更新" },
        { id: "a_urg", title: "考场紧急变更通知", priority: "urgent", audience: "orgs", targetOrgIds: [csCollege.id], actionRoute: "javascript:alert(1)" },
        { id: "a_adm", title: "仅管理内部值班表", priority: "warn", audience: "admin" },
        { id: "a_future", title: "未到生效时间", priority: "urgent", audience: "all", startsAt: futureIso },
        { id: "a_expired", title: "已过期公告", priority: "urgent", audience: "all", expiresAt: pastIso },
        { id: "a_paused", title: "已暂停草稿", priority: "important", audience: "all", enabled: false }
      ]
    });

    // 1. 优先级排序正确，且危险 actionRoute 被置空、urgent 自动常驻
    assert.equal(saved.announcements[0].priority, "urgent");
    const urg = saved.announcements.find((x) => x.id === "a_urg");
    assert.equal(urg.pinned, true);
    assert.equal(urg.actionRoute, "");
    const imp = saved.announcements.find((x) => x.id === "a_imp");
    assert.equal(imp.actionRoute, "#about");
    assert.equal(imp.notifyVersion, 1);

    // 2. 兼容旧版单行 announcement 自动同步为最高优先级生效全站通告
    assert.equal(saved.announcement, "网站全站重构上线");

    // 3. 访客仅见全站生效项（不含 admin/orgs/未生效/已过期/已暂停）
    const guestList = filterAnnouncementsForViewer(saved.announcements, { user: null, isAdmin: false, db, nowMs });
    assert.deepEqual(guestList.map((x) => x.id), ["a_imp", "a_info"]);

    // 4. 计算机学院下属 1 班学员自动继承学院级紧急通告，且按紧急 > 重要 > 普通排序
    const csStuList = filterAnnouncementsForViewer(saved.announcements, { user: { id: "u1", orgId: csClass.id }, isAdmin: false, db, nowMs });
    assert.deepEqual(csStuList.map((x) => x.id), ["a_urg", "a_imp", "a_info"]);

    // 5. 外国语学院学员看不到计科院定向通告
    const flStuList = filterAnnouncementsForViewer(saved.announcements, { user: { id: "u2", orgId: flClass.id }, isAdmin: false, db, nowMs });
    assert.deepEqual(flStuList.map((x) => x.id), ["a_imp", "a_info"]);

    // 6. 管理员能看到管理专属通告与生效项
    const adminList = filterAnnouncementsForViewer(saved.announcements, { user: { id: "adm" }, isAdmin: true, db, nowMs });
    assert.ok(adminList.some((x) => x.id === "a_adm"));

    // 7. 静默改错字不递增 notifyVersion，勾选重推才递增
    const silentEdit = normalizeAnnouncements([{ ...imp, title: "网站全站重构上线！" }], saved.announcements);
    assert.equal(silentEdit[0].notifyVersion, 1);
    const bumpEdit = normalizeAnnouncements([{ ...imp, title: "网站全站重构上线 v2", bumpNotifyVersion: true }], saved.announcements);
    assert.equal(bumpEdit[0].notifyVersion, 2);

    // 8. 历史单行公告无 announcements 时仍向下兼容
    saveSiteConfig(tmpDir, { announcements: [] });
    saveSiteConfig(tmpDir, { announcement: "旧版单行公告" });
    const legacyCfg = getSiteConfig(tmpDir);
    const legacyView = filterAnnouncementsForViewer(legacyCfg.announcements, { legacyText: legacyCfg.announcement });
    assert.equal(legacyView.length, 1);
    assert.equal(legacyView[0].title, "旧版单行公告");
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("通告时间戳稳定性、缺失 ID 确定性兜底与云端已读防挤出回归", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-ann-stable-"));
  try {
    const db = getDb(tmpDir);
    const oldTime = "2026-12-06T10:20:30.000+08:00";
    db.prepare(`
      INSERT INTO kv_store (key, value_json) VALUES ('site_config', ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
    `).run(JSON.stringify({
      siteName: "QuizSprint",
      announcements: [
        {
          id: "ann_fixed",
          title: "题型变化",
          content: "请注意最新考试题型",
          priority: "urgent",
          audience: "all",
          popup: true,
          pinned: true,
          enabled: true,
          notifyVersion: 1,
          createdAt: oldTime,
          updatedAt: oldTime
        },
        {
          title: "历史无 ID 紧急通知",
          priority: "urgent",
          audience: "all",
          createdAt: oldTime,
          updatedAt: oldTime
        }
      ]
    }));

    // 1. 读库绝不把 updatedAt 覆写成当前时间，缺失 ID 多次读取也保持稳定一致
    const read1 = getSiteConfig(tmpDir);
    const read2 = getSiteConfig(tmpDir);
    const fixed1 = read1.announcements.find((x) => x.id === "ann_fixed");
    const fixed2 = read2.announcements.find((x) => x.id === "ann_fixed");
    assert.equal(fixed1.updatedAt, oldTime);
    assert.equal(fixed2.updatedAt, oldTime);

    const legacy1 = read1.announcements.find((x) => x.title === "历史无 ID 紧急通知");
    const legacy2 = read2.announcements.find((x) => x.title === "历史无 ID 紧急通知");
    assert.ok(legacy1.id.startsWith("ann_"));
    assert.equal(legacy1.id, legacy2.id);

    // 2. 保存无关站点字段或新增其他通告时，未改动通告的 updatedAt 保持不变
    const afterRename = saveSiteConfig(tmpDir, { siteName: "QuizSprint Pro" });
    assert.equal(afterRename.announcements.find((x) => x.id === "ann_fixed").updatedAt, oldTime);

    const afterAddOther = saveSiteConfig(tmpDir, {
      announcements: [
        ...afterRename.announcements,
        { id: "ann_other", title: "另一条普通提示", priority: "info", audience: "all" }
      ]
    });
    assert.equal(afterAddOther.announcements.find((x) => x.id === "ann_fixed").updatedAt, oldTime);
    assert.ok(afterAddOther.announcements.find((x) => x.id === "ann_other").updatedAt !== oldTime);

    // 3. 真正修改内容或勾选重推时，updatedAt 正常刷新
    const afterEdit = saveSiteConfig(tmpDir, {
      announcements: afterAddOther.announcements.map((x) =>
        x.id === "ann_fixed" ? { ...x, content: "补充说明：新增综合题" } : x
      )
    });
    assert.notEqual(afterEdit.announcements.find((x) => x.id === "ann_fixed").updatedAt, oldTime);

    // 4. 云端通告已读令牌独立保留，不会被后续 150 条更新动态挤出
    const tokV1 = announcementSeenToken({ id: "ann_fixed", notifyVersion: 1 });
    const tokV2 = announcementSeenToken({ id: "ann_fixed", notifyVersion: 2 });
    assert.equal(tokV1, "ann:ann_fixed:v1");
    markUserSeenUpdates(tmpDir, "u_test", [tokV1]);
    const manyUpdates = Array.from({ length: 150 }, (_, i) => `cu_${i}`);
    markUserSeenUpdates(tmpDir, "u_test", manyUpdates);
    const seenAfter = getUserSeenUpdateIds(tmpDir, "u_test");
    assert.ok(seenAfter.includes(tokV1), "通告已读记录不应被普通更新动态截断挤出");
    assert.equal(parseCloudSeenPopupVersion(seenAfter, "ann_fixed"), 1);

    markUserSeenUpdates(tmpDir, "u_test", [tokV2]);
    assert.equal(parseCloudSeenPopupVersion(getUserSeenUpdateIds(tmpDir, "u_test"), "ann_fixed"), 2);

    // 5. 强弹窗判定仅覆盖 urgent 或 popup=true，不把普通/提醒详情记入弹窗已读配额
    assert.equal(isPopupAnnouncement({ id: "a1", priority: "urgent", popup: false }), true);
    assert.equal(isPopupAnnouncement({ id: "a2", priority: "important", popup: true }), true);
    assert.equal(isPopupAnnouncement({ id: "a3", priority: "info", popup: false }), false);

    // 6. 本地旧键一次性平滑迁移到当前账号并立即清理，切到另一账号后零污染
    const memStore = new Map([["qs_seen_ann_popups", JSON.stringify({ ann_fixed: 1 })]]);
    const prevLocalStorage = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
      setItem: (k, v) => { memStore.set(k, String(v)); },
      removeItem: (k) => { memStore.delete(k); }
    };
    try {
      const userASeen = readViewerSeenPopups("u_alpha");
      assert.equal(userASeen.ann_fixed, 1);
      assert.equal(memStore.has("qs_seen_ann_popups"), false, "旧共享键迁移后必须清除");
      assert.deepEqual(readViewerSeenPopups("u_beta"), {}, "后续切换新账号不得继承旧账号已读");
    } finally {
      if (prevLocalStorage === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = prevLocalStorage;
    }
  } finally {
    closeAllDbs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
