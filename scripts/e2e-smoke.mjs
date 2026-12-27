import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const findFreePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => {
    const port = srv.address().port;
    srv.close(() => resolve(port));
  });
  srv.on("error", reject);
});

const findChromeBin = () => {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("未找到 Chrome/Chromium 可执行文件，请通过 CHROME_PATH 指定");
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waitForHttp = async (url, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {}
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${url}`);
};

const connectCdp = async (cdpPort) => {
  const targets = await (await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const page = targets.find((t) => t.type === "page") || targets[0];
  if (!page?.webSocketDebuggerUrl) throw new Error("CDP page target unavailable");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || "CDP error"));
      else resolve(msg.result);
    } else if (msg.method === "Runtime.exceptionThrown") {
      pageErrors.push(msg.params?.exceptionDetails?.text || "Runtime exception");
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send("Page.enable");
  await send("Runtime.enable");
  const evalJs = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r?.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "Eval failed");
    }
    return r?.result?.value;
  };
  const waitSelector = async (sel, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await evalJs(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
      if (ok) return true;
      await sleep(80);
    }
    throw new Error(`Selector timeout: ${sel}`);
  };
  return { ws, send, evalJs, waitSelector, pageErrors };
};

const checkSystemRefreshAfterNavigation = async (cdp) => {
  await cdp.evalJs(`(() => {
    const originalAdd = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function(type, listener, options) {
      if (this.id !== "sys-refresh-btn" || type !== "click") return originalAdd.call(this, type, listener, options);
      EventTarget.prototype.addEventListener = originalAdd;
      return originalAdd.call(this, type, (event) => {
        window.pendingSystemRefresh = listener.call(this, event);
      }, options);
    };
    location.hash = "#system";
  })()`);
  await cdp.waitSelector("#sys-refresh-btn");
  await cdp.evalJs(`(() => {
    const original = window.fetch;
    let release;
    const delayed = new Promise((resolve) => { release = resolve; });
    window.fetch = function(input, options) {
      return delayed.then(() => original.call(this, input, { ...options, signal: undefined }));
    };
    document.querySelector("#sys-refresh-btn").click();
    window.fetch = original;
    if (!window.pendingSystemRefresh) throw new Error("未捕获系统状态刷新任务");
    window.finishSystemRefresh = () => {
      delete window.finishSystemRefresh;
      release();
    };
  })()`);
  await cdp.evalJs(`location.hash = "#about"`);
  await cdp.waitSelector("#about-open-log");
  const retained = await cdp.evalJs(`(async () => {
    window.finishSystemRefresh();
    await window.pendingSystemRefresh;
    delete window.pendingSystemRefresh;
    return location.hash === "#about" && Boolean(document.querySelector("#about-open-log"))
      && !document.querySelector("#sys-refresh-btn");
  })()`);
  assert.equal(retained, true, "迟到的系统状态刷新不能覆盖当前路由");
  await cdp.evalJs(`location.hash = "#users"`);
  await cdp.waitSelector(".js-usr-tab[data-tab='orgs']");
};

const checkDocsThemeImages = async (cdp) => {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.evalJs(`location.hash = "#docs?doc=user%2Fbanks-center"`);
  await cdp.waitSelector(".docs-shot-frame img");
  const state = await cdp.evalJs(`(async () => {
    const frame = document.querySelector(".docs-shot-frame");
    frame.scrollIntoView();
    const images = [...frame.querySelectorAll("img")];
    const deadline = Date.now() + 3000;
    while (images.some((img) => !img.naturalWidth) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const loaded = images.filter((img) => img.naturalWidth).length;
    document.querySelector("#appearance-btn").click();
    const switchTo = (theme) => {
      document.querySelector("[data-set-theme='" + theme + "']").click();
      return images.filter((img) => img.naturalWidth && getComputedStyle(img).visibility === "visible"
        && img.getBoundingClientRect().height > 0).map((img) => img.classList.contains("is-dark") ? "dark" : "light");
    };
    const dark = switchTo("midnight");
    const light = switchTo("bay");
    document.querySelector("[data-close-appearance]").click();
    return { loaded, dark, light };
  })()`);
  assert.deepEqual(state, { loaded: 2, dark: ["dark"], light: ["light"] }, "使用文档双主题配图须在切换前加载，切换时即时可见");
};

const checkAnnouncementAccountIsolation = async (cdp, baseUrl) => {
  const credentials = JSON.stringify({ username: "e2e_admin", password: "pw123456" });
  const login = await fetch(`${baseUrl}/api/user/login`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: credentials
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const site = await fetch(`${baseUrl}/api/admin/site`, {
    method: "PUT", headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ announcements: [{ id: "e2e_ack", title: "验收同浏览器通告隔离", priority: "urgent" }] })
  });
  assert.equal(site.status, 200);

  await cdp.evalJs(`location.hash = "#banks"; location.reload();`);
  await cdp.waitSelector("#ann-pop-ack");
  const studentSeen = await cdp.evalJs(`(async () => {
    document.querySelector("#ann-pop-ack").click();
    const deadline = Date.now() + 3000;
    do {
      const info = await (await fetch("/api/site/info")).json();
      if (info.seenUpdateIds.includes("ann:e2e_ack:v1")) return true;
      await new Promise((resolve) => setTimeout(resolve, 40));
    } while (Date.now() < deadline);
    return false;
  })()`);
  assert.equal(studentSeen, true, "学员确认后应该写入本账号的已读记录");

  await cdp.evalJs(`(async () => {
    const { apiRequest } = await import("/js/api.js");
    await apiRequest("/api/user/logout", { method: "POST" });
    await apiRequest("/api/user/login", { method: "POST", body: ${JSON.stringify(credentials)} });
    location.reload();
  })()`);
  await cdp.waitSelector("#ann-pop-ack");
  const adminSeen = await cdp.evalJs(`fetch("/api/site/info").then((r) => r.json()).then((info) => info.seenUpdateIds.includes("ann:e2e_ack:v1"))`);
  assert.equal(adminSeen, false, "同一浏览器切换账号后不得继承学员的通告已读记录");
};

const run = async () => {
  const chromeBin = findChromeBin();
  const appPort = await findFreePort();
  const cdpPort = await findFreePort();
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-e2e-data-"));
  const tmpProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-e2e-chrome-"));
  let serverProc = null;
  let chromeProc = null;

  try {
    const e2eSetupToken = "e2e-setup-token-smoke-2026";
    serverProc = spawn(process.execPath, ["server.mjs"], {
      env: { ...process.env, PORT: String(appPort), DATA_DIR: tmpDataDir, SETUP_TOKEN: e2eSetupToken, TZ: "Asia/Shanghai", NODE_ENV: "test" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    const baseUrl = `http://127.0.0.1:${appPort}`;
    await waitForHttp(`${baseUrl}/api/site/info`);

    chromeProc = spawn(chromeBin, [
      "--headless=new",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${tmpProfileDir}`,
      "--no-sandbox",
      "--disable-gpu",
      "--window-size=1280,860",
      "about:blank"
    ], { stdio: "ignore" });

    const cdp = await connectCdp(cdpPort);
    await cdp.send("Page.navigate", { url: `${baseUrl}/` });
    await cdp.waitSelector("#auth-btn, .app-shell");

    // 1. 完成首装向导并登录超管
    await cdp.evalJs(`(async () => {
      const r = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ setupToken: ${JSON.stringify(e2eSetupToken)}, username: "e2e_admin", password: "pw123456", nickname: "测试超管", siteName: "QuizSprint E2E" })
      });
      if (!r.ok) throw new Error("Setup failed");
      location.hash = "#users";
      location.reload();
    })()`);
    await cdp.waitSelector(".js-usr-tab[data-tab='orgs']");
    await checkSystemRefreshAfterNavigation(cdp);

    // 2. 在 UI 中切换「组织架构」-> 批量建树 -> 签发分级 API Key -> 校验成员弹窗
    await cdp.evalJs(`document.querySelector(".js-usr-tab[data-tab='orgs']").click()`);
    await cdp.waitSelector("[data-qs-menu-id='org-more-acts'] .js-qs-menu-trigger");
    await cdp.evalJs(`
      document.querySelector("[data-qs-menu-id='org-more-acts'] .js-qs-menu-trigger").click();
      document.querySelector("[data-qs-menu-id='org-more-acts'] [data-qs-menu-value='batch']").click();
    `);
    await cdp.waitSelector("#ob-paths");
    await cdp.evalJs(`
      document.querySelector(".js-ob-mode[data-ob-mode='paths']")?.click();
      document.querySelector("#ob-paths").value = "计算机学院/软件工程/2024级/1班\\n计算机学院/软件工程/2024级/2班";
      document.querySelector("#ob-submit").click();
    `);
    await sleep(300);
    await cdp.waitSelector("#org-tbody tr[data-oid]");
    const orgRowsText = await cdp.evalJs(`document.querySelector("#org-tbody").innerText`);
    assert.ok(orgRowsText.includes("计算机学院") && orgRowsText.includes("1班"));

    await cdp.evalJs(`
      document.querySelector("[data-qs-menu-id='org-more-acts'] .js-qs-menu-trigger").click();
      document.querySelector("[data-qs-menu-id='org-more-acts'] [data-qs-menu-value='keys']").click();
    `);
    await cdp.waitSelector("#sk-org-picker .js-org-pick");
    await cdp.evalJs(`
      document.querySelector("#sk-new-name").value = "E2E学院Key";
      document.querySelector("#sk-org-picker .js-org-pick").click();
      document.querySelector("#sk-create-btn").click();
    `);
    await cdp.waitSelector("#sk-raw-val");
    const rawKeyText = await cdp.evalJs(`document.querySelector("#sk-raw-val").textContent.trim()`);
    const skTableText = await cdp.evalJs(`document.querySelector("#sk-tbody").innerText`);
    assert.ok(rawKeyText.startsWith("ak_org_"));
    assert.ok(skTableText.includes("计算机学院"));
    await cdp.evalJs(`document.querySelector("#sk-close").click()`);

    // 3. 验证「账号管理」服务端分页与组织级联筛选 + 造学员、题库与定向考试
    await cdp.evalJs(`document.querySelector(".js-usr-tab[data-tab='accounts']").click()`);
    await cdp.waitSelector("#usr-org-filter select.js-org-lvl");
    await cdp.evalJs(`(async () => {
      const orgs = (await (await fetch("/api/admin/orgs")).json()).units;
      const cls1 = orgs.find((u) => u.name === "1班");
      await fetch("/api/admin/users", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "e2e_stu1", nickname: "李同学", password: "pw123456", orgId: cls1.id, mustChangePassword: false })
      });
      const bRes = await (await fetch("/api/banks", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "E2E软件测试题库" })
      })).json();
      await fetch("/api/banks/" + bRes.bank.id + "/questions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "1", title: "软件工程经典题", options: ["A", "B"], answers: ["A"] })
      });
      await fetch("/api/exams", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "软件24级1班期中测试", bankId: bRes.bank.id, durationMinutes: 30, targetOrgIds: [cls1.id] })
      });
    })()`);

    // 3.5 在 Node 侧模拟 e2e_stu1 双端登录，并在浏览器验证「在线会话」按账号聚合、多端弹窗与单端踢出
    for (const ua of [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) Safari/604.1",
      "Mozilla/5.0 (Linux; Android 14; RMX3478) Chrome/126.0"
    ]) {
      const r = await fetch(`${baseUrl}/api/user/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": ua },
        body: JSON.stringify({ username: "e2e_stu1", password: "pw123456" })
      });
      assert.equal(r.status, 200);
    }
    await cdp.evalJs(`document.querySelector('#admin-subbar [data-route="security"]').click()`);
    await cdp.waitSelector("#ses-tbody .js-ses-open-group");
    const groupedCheck = await cdp.evalJs(`(() => {
      const rows = [...document.querySelectorAll("#ses-tbody tr")].filter((tr) => tr.innerText.includes("e2e_stu1"));
      const text = rows.map((r) => r.innerText).join("\\n");
      return { rowCount: rows.length, hasMultiBadge: text.includes("2 端在线") };
    })()`);
    assert.equal(groupedCheck.rowCount, 1);
    assert.equal(groupedCheck.hasMultiBadge, true);

    await cdp.evalJs(`document.querySelector("#ses-tbody .js-ses-open-group").click()`);
    await cdp.waitSelector(".js-sg-kick");
    const modalRowsBefore = await cdp.evalJs(`document.querySelectorAll(".js-sg-kick").length`);
    assert.equal(modalRowsBefore, 2);
    await cdp.evalJs(`document.querySelector(".js-sg-kick").click()`);
    await sleep(300);
    const modalRowsAfter = await cdp.evalJs(`document.querySelectorAll(".js-sg-kick").length`);
    assert.equal(modalRowsAfter, 1);
    await cdp.evalJs(`document.querySelector(".js-sg-close").click()`);

    await cdp.evalJs(`document.querySelector(".js-ses-mode[data-mode='flat']").click()`);
    const flatRowsCount = await cdp.evalJs(`[...document.querySelectorAll("#ses-tbody tr")].filter((tr) => tr.innerText.includes("e2e_stu1")).length`);
    assert.equal(flatRowsCount, 1);

    const switchedSession = await cdp.evalJs(`(async () => {
      const { apiRequest, getBankPassword, setBankPassword } = await import("/js/api.js");
      const adminPath = "/api/admin/backups";
      setBankPassword("e2e-cache-fixture", "fixture-only");
      const authorized = await fetch(adminPath);
      if (!authorized.ok) throw new Error("管理员备份读取失败");
      const observer = new BroadcastChannel("quizsprint-auth-session");
      const notice = new Promise((resolve) => {
        observer.addEventListener("message", (event) => resolve(event.data), { once: true });
      });
      const original = window.fetch;
      let release;
      window.fetch = function(input, options) {
        if (input !== adminPath) return original.call(this, input, options);
        return new Promise((resolve) => { release = () => resolve(authorized); });
      };
      const oldRead = apiRequest(adminPath, { fresh: true }).then(() => "returned", (err) => err.name);
      window.fetch = original;
      if (!release) throw new Error("管理员读取没有进入隔离请求");
      try {
        await apiRequest("/api/user/logout", { method: "POST" });
        await apiRequest("/api/user/login", { method: "POST", body: { username: "e2e_stu1", password: "pw123456" } });
      } finally { release(); }
      const oldResult = await oldRead;
      const newStatus = await apiRequest(adminPath, { fresh: true }).then(() => 200, (err) => err.status);
      const { user } = await apiRequest("/api/user/me");
      const authNotice = await Promise.race([notice, new Promise((resolve) => setTimeout(() => resolve("timeout"), 1000))]);
      observer.close();
      return { oldResult, newStatus, username: user?.username || "", authNotice, bankUnlockCleared: !getBankPassword("e2e-cache-fixture") };
    })()`);
    assert.deepEqual(switchedSession, {
      oldResult: "AbortError", newStatus: 403, username: "e2e_stu1", authNotice: "credentials-changed", bankUnlockCleared: true
    });
    await cdp.evalJs(`location.hash = "#exams"; location.reload();`);

    // 4. 学员「我的考试」页应展示已发布考试，排行页支持学院/班级级联筛选
    await cdp.waitSelector("#ex-list-body [data-eid]");
    const examListText = await cdp.evalJs(`document.querySelector("#ex-list-body").innerText`);
    assert.ok(examListText.includes("软件24级1班期中测试"));

    await cdp.evalJs(`location.hash = "#ranking"`);
    await cdp.waitSelector(".js-org-lvl");
    await cdp.evalJs(`location.hash = "#account?tab=achievements"`);
    await cdp.waitSelector(".js-acct-badge");

    // 4.5 验证偏好设置与全部基础彩蛋云端同步：写入云端后清空 localStorage 刷新，应自动恢复主题与「传奇收藏家」
    const { BASE_EGG_IDS } = await import("../lib/stores/user-eggs.mjs");
    await cdp.evalJs(`(async () => {
      const ids = ${JSON.stringify(BASE_EGG_IDS)};
      const unlocked = {};
      for (const id of ids) unlocked[id] = "2026-12-04 10:30";
      await fetch("/api/user/eggs/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ unlocked, muyuCount: 108 }) });
      await fetch("/api/user/profile", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preferences: { theme: "gilded", fontScale: "large" } }) });
      localStorage.clear();
      location.reload();
    })()`);
    await cdp.waitSelector(".js-acct-badge");
    await sleep(300);
    const restored = await cdp.evalJs(`({
      theme: document.documentElement.dataset.theme,
      scale: document.documentElement.dataset.fontScale,
      acctText: document.body.innerText
    })`);
    assert.equal(restored.theme, "gilded");
    assert.equal(restored.scale, "large");
    assert.ok(restored.acctText.includes("传奇收藏家"));

    await cdp.evalJs(`location.hash = "#stats"`);
    await cdp.waitSelector(".stats-tab-btn");
    await checkDocsThemeImages(cdp);

    // 5. 移动端视口 390x844 无横向溢出检查（覆盖核心前台、账号找回与个人中心）
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    for (const h of ["#home", "#banks", "#ranking", "#stats", "#account", "#recovery"]) {
      await cdp.evalJs(`location.hash = ${JSON.stringify(h)}`);
      await sleep(220);
      const overflow = await cdp.evalJs(`document.documentElement.scrollWidth - window.innerWidth`);
      assert.ok(overflow <= 4, `Mobile overflow on ${h}: ${overflow}px`);
    }
    await checkAnnouncementAccountIsolation(cdp, baseUrl);

    assert.equal(cdp.pageErrors.length, 0, `Page runtime errors: ${cdp.pageErrors.join("; ")}`);
    console.log("E2E_SMOKE_OK");
  } finally {
    try { chromeProc?.kill("SIGKILL"); } catch {}
    try { serverProc?.kill("SIGTERM"); } catch {}
    await sleep(150);
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
    fs.rmSync(tmpProfileDir, { recursive: true, force: true });
  }
};

run().catch((err) => {
  console.error("E2E_SMOKE_FAILED:", err);
  process.exit(1);
});
