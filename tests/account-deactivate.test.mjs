import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeAllDbs, getDb } from "../lib/core/db.mjs";
import { handle as handleCoreRoutes } from "../lib/routes/core-routes.mjs";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import {
  cancelDeactivationOnLogin,
  checkReregisterCooldown,
  listAccountDeactivations,
  purgeExpiredDeactivations,
  releaseDeactivationCooldown
} from "../lib/stores/deactivation-store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const callRoute = async (method, urlPath, { userStore, dataDir, user, body = null, audits = [] }) => {
  const url = new URL(`http://127.0.0.1:8787${urlPath}`);
  const cookie = buildUserCookie(createUserToken(user)).split(";")[0];
  let status = 0;
  let payload = null;
  const setHeaders = {};
  const mockRes = {
    setHeader: (k, v) => { setHeaders[String(k).toLowerCase()] = v; },
    writeHead: (code) => { status = code; },
    end: () => {}
  };
  await handleCoreRoutes(
    { method, url: urlPath, headers: { cookie }, socket: { remoteAddress: "127.0.0.1" } },
    mockRes,
    url,
    {
      userStore,
      dataDir,
      requireAdmin: () => user?.role === "admin",
      readBody: async () => body,
      sendJson: (_res, code, data) => { status = code; payload = data; },
      audit: (action, target, detail) => audits.push({ action, target, detail })
    }
  );
  return { status, payload, setHeaders };
};

test("账号注销全闭环：末位超管保护、7 天冷静期、登录自动撤销、期满彻底注销与 30 天重注册冷却及后台台账放行", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-deactivate-"));
  const audits = [];
  try {
    const userStore = createUserStore(dataDir);
    const admin1 = await userStore.registerAsync({ username: "rootadm1", password: "Password123!", nickname: "超管1" });
    getDb(dataDir).prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin1.user.id);
    const stu = await userStore.registerAsync({ username: "stu_del", password: "MySecret123!", nickname: "测试学员" });

    // 1. 唯一超管禁止注销（末位保护），且内置 admin 账号即使存在多名超管也永久禁止注销
    const rSoleAdmin = await callRoute("POST", "/api/user/deactivate", {
      userStore, dataDir,
      user: { ...admin1.user, role: "admin" },
      body: { password: "Password123!", confirmText: "确认注销" },
      audits
    });
    assert.equal(rSoleAdmin.status, 403);
    assert.match(rSoleAdmin.payload.msg, /唯一剩余的超级管理员/);
    const builtInAdmin = await userStore.registerAsync({ username: "admin", password: "Password123!", nickname: "初始超管" });
    getDb(dataDir).prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(builtInAdmin.user.id);
    const rBuiltIn = await callRoute("POST", "/api/user/deactivate", {
      userStore, dataDir,
      user: { ...builtInAdmin.user, role: "admin" },
      body: { password: "Password123!", confirmText: "确认注销" },
      audits
    });
    assert.equal(rBuiltIn.status, 403);
    assert.match(rBuiltIn.payload.msg, /初始超级管理员/);

    // 2. 学员申请注销 → 进入 7 天冷静期（账号尚未物理删除，台账记录 pending）
    const rReq = await callRoute("POST", "/api/user/deactivate", {
      userStore, dataDir, user: stu.user,
      body: { password: "MySecret123!", confirmText: "确认注销" },
      audits
    });
    assert.equal(rReq.status, 200);
    assert.equal(rReq.payload.coolingDays, 7);
    assert.ok(rReq.setHeaders["set-cookie"]);
    assert.ok(userStore.getUserById(stu.user.id), "冷静期内账号应保留等待撤销或到期");
    assert.ok(audits.some((a) => a.action === "user.deactivate_request"));

    // 3. 冷静期内重新登录 → 自动撤销注销
    const cancelRes = cancelDeactivationOnLogin(dataDir, stu.user.id);
    assert.equal(cancelRes.cancelled, true);
    assert.equal(listAccountDeactivations(dataDir, { status: "cancelled" }).items.length, 1);

    // 4. 再次申请注销，并模拟 7 天冷静期已到期 → 彻底物理清理 + 进入 30 天重注册冷却
    const rReq2 = await callRoute("POST", "/api/user/deactivate", {
      userStore, dataDir, user: stu.user,
      body: { password: "MySecret123!", confirmText: "确认注销" },
      audits
    });
    assert.equal(rReq2.status, 200);
    getDb(dataDir).prepare("UPDATE account_deactivations SET scheduled_at = '2020-01-01 00:00:00' WHERE id = ?").run(rReq2.payload.id);

    const purged = purgeExpiredDeactivations(dataDir, userStore, {
      onPurged: (rec) => audits.push({ action: "user.self_delete", target: rec.username })
    });
    assert.equal(purged.length, 1);
    assert.equal(userStore.getUserById(stu.user.id), null, "冷静期满后用户业务数据应彻底物理删除");
    assert.ok(audits.some((a) => a.action === "user.self_delete"));

    // 5. 彻底注销后原用户名被 30 天重注册冷却拦截，且后台台账依然完整可见
    const cd1 = checkReregisterCooldown(dataDir, "stu_del");
    assert.equal(cd1.blocked, true);
    const ledger = await callRoute("GET", "/api/admin/deactivations?status=completed", {
      userStore, dataDir, user: { ...admin1.user, role: "admin" }
    });
    assert.equal(ledger.status, 200);
    assert.equal(ledger.payload.items.length, 1);
    assert.equal(ledger.payload.items[0].username, "stu_del");

    // 6. 超管提前解除重注册冷却后，用户名立即放行，台账记录仍留存
    const rel = releaseDeactivationCooldown(dataDir, rReq2.payload.id);
    assert.equal(rel.ok, true);
    assert.equal(checkReregisterCooldown(dataDir, "stu_del").blocked, false);
    assert.equal(listAccountDeactivations(dataDir, { status: "completed" }).items.length, 1);

    // 7. 超管自定义冷静期与重注册冷却期（含 0 天立即注销模式）
    const pUpd = await callRoute("PUT", "/api/admin/deactivations/policy", {
      userStore, dataDir, user: { ...admin1.user, role: "admin" },
      body: { coolingDays: 0, cooldownDays: 15 }, audits
    });
    assert.equal(pUpd.status, 200);
    assert.equal(pUpd.payload.coolingDays, 0);
    assert.equal(pUpd.payload.cooldownDays, 15);
    const stu2 = await userStore.registerAsync({ username: "stu_now", password: "MySecret123!", nickname: "立即注销测试" });
    const rNow = await callRoute("POST", "/api/user/deactivate", {
      userStore, dataDir, user: stu2.user,
      body: { password: "MySecret123!", confirmText: "确认注销" }, audits
    });
    assert.equal(rNow.status, 200);
    assert.equal(rNow.payload.immediate, true);
    assert.equal(userStore.getUserById(stu2.user.id), null);
    assert.equal(checkReregisterCooldown(dataDir, "stu_now").blocked, true);
  } finally {
    closeAllDbs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
