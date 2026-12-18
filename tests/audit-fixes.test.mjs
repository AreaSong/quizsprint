import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { closeAllDbs } from "../lib/core/db.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createStore } from "../lib/stores/store.mjs";

const findFreePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => {
    const port = srv.address().port;
    srv.close(() => resolve(port));
  });
  srv.on("error", reject);
});

const waitForHttp = async (url, timeoutMs = 15000) => {
  const dl = Date.now() + timeoutMs;
  while (Date.now() < dl) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timeout waiting for ${url}`);
};

test("验收回归：交卷非数组答案自动归一化为字符串数组且不破坏阅卷与判分", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-audit-fix-exam-"));
  try {
    const store = createStore(dir);
    const examStore = createExamStore(dir);
    const bank = store.createBank({ name: "回归测试库" }).bank;
    store.importQuestions(bank.id, [
      { id: "q_s", type: "0", title: "单选", options: ["A", "B"], answers: ["A"] },
      { id: "q_m", type: "1", title: "多选", options: ["X", "Y"], answers: ["X", "Y"] },
      { id: "q_e", type: "4", title: "简答", answers: ["要点"] }
    ]);
    const pool = store.loadBankQuestions(bank.id);
    const ex = examStore.createExam({ title: "非数组交卷回归", bankId: bank.id, durationMinutes: 20 }, pool).exam;
    const sub = examStore.submitExam(ex.id, {
      isAdmin: true,
      studentName: "测试生",
      studentNo: "202601",
      answers: {
        q_s: "A",
        q_m: ["X", null, "Y"],
        q_e: ""
      }
    });
    assert.ok(!sub.error, sub.error);
    assert.equal(sub.submission.correctCount, 2);
    const byId = Object.fromEntries(sub.submission.details.map((d) => [d.questionId, d]));
    assert.deepEqual(byId.q_s.selected, ["A"]);
    assert.deepEqual(byId.q_m.selected, ["X", "Y"]);
    assert.deepEqual(byId.q_e.selected, []);
  } finally {
    closeAllDbs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("验收回归：超管接口对未登录返回 401，对已登录非超管返回 403，对超管放行 200", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-audit-fix-auth-"));
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let proc = null;
  try {
    proc = spawn(process.execPath, [path.resolve("server.mjs")], {
      cwd: process.cwd(),
      env: { ...process.env, DATA_DIR: dir, PORT: String(port), HOST: "127.0.0.1", TZ: "Asia/Shanghai" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    await waitForHttp(`${baseUrl}/health?probe=1`);

    // 0. 首装创建超管并建一名普通学员（使用服务器自动生成的 .setup-token）
    const setupToken = fs.readFileSync(path.join(dir, ".setup-token"), "utf8").trim();
    const setupRes = await fetch(`${baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ setupToken, username: "root_adm", password: "Admin@2026!Pass", nickname: "超管", siteName: "回归站" })
    });
    assert.equal(setupRes.status, 200);
    const admCookie = (setupRes.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");

    const mkStu = await fetch(`${baseUrl}/api/admin/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admCookie },
      body: JSON.stringify({ username: "plain_stu", password: "Stu@2026!Pass", nickname: "学员", role: "student" })
    });
    assert.equal(mkStu.status, 200);

    // 1. 未登录访客 -> 401
    const guestRes = await fetch(`${baseUrl}/api/admin/routes`);
    assert.equal(guestRes.status, 401);

    // 2. 已登录普通学员 -> 403
    const stuLogin = await fetch(`${baseUrl}/api/user/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "plain_stu", password: "Stu@2026!Pass" })
    });
    assert.equal(stuLogin.status, 200);
    let stuCookie = (stuLogin.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
    const stuBody = await stuLogin.json();
    if (stuBody?.user?.mustChangePassword) {
      const cp = await fetch(`${baseUrl}/api/user/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: stuCookie },
        body: JSON.stringify({ oldPassword: "Stu@2026!Pass", newPassword: "Stu@2026!PassNew" })
      });
      assert.equal(cp.status, 200);
      const nextCookie = (cp.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
      if (nextCookie) stuCookie = nextCookie;
    }
    const stuDenied = await fetch(`${baseUrl}/api/admin/routes`, { headers: { Cookie: stuCookie } });
    assert.equal(stuDenied.status, 403);

    // 3. 超级管理员 -> 200
    const admOk = await fetch(`${baseUrl}/api/admin/routes`, { headers: { Cookie: admCookie } });
    assert.equal(admOk.status, 200);
  } finally {
    if (proc && !proc.killed) {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 200));
      if (!proc.killed) proc.kill("SIGKILL");
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
