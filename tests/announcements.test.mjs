import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { filterAnnouncementsForViewer, normalizeAnnouncements } from "../lib/stores/announcement-store.mjs";
import { batchImportOrgPaths } from "../lib/stores/org-store.mjs";
import { getSiteConfig, saveSiteConfig } from "../lib/stores/site-store.mjs";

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
