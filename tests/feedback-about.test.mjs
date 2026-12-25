import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildUserCookie, createUserToken } from "../lib/services/auth.mjs";
import { handleSiteRoutes } from "../lib/routes/site-routes.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";

const makeSiteCaller = ({ userStore, dataDir }) =>
  async (method, urlPath, body = {}, opts = {}) => {
    let result = null;
    const headers = {
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.apiKey ? { "x-api-key": opts.apiKey } : {})
    };
    await handleSiteRoutes(
      { method, headers, socket: { remoteAddress: opts.ip || "127.0.0.1" } },
      {},
      new URL(`http://127.0.0.1:8787${urlPath}`),
      {
        userStore,
        dataDir,
        uploadsDir: dataDir,
        repoDir: process.cwd(),
        readBody: async () => body,
        sendJson: (_r, status, payload, extraHeaders = {}) => {
          result = { status, payload, headers: extraHeaders };
        },
        requireAdmin: () => {
          if (opts.admin === true) return true;
          result = { status: 401, payload: { code: 401, msg: "需要管理员权限" }, headers: {} };
          return false;
        }
      }
    );
    return result;
  };

test("关于页简介配置、站内反馈留言、问题诊断一键上报与管理员收件箱权限隔离正常", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qs-feedback-"));
  try {
    const userStore = createUserStore(tmpDir);
    const reg = userStore.register({ username: "stu_alice", password: "pass1234", nickname: "爱丽丝" });
    assert.ok(reg.user);
    const stuCookie = buildUserCookie(createUserToken(reg.user), false).split(";")[0];
    const callSite = makeSiteCaller({ userStore, dataDir: tmpDir });

    // 1. 管理员更新关于页自定义简介
    const saveCfg = await callSite("PUT", "/api/admin/site", {
      siteName: "QuizSprint 共学站",
      aboutIntro: "把笔记收集起来，大家一起学习一起进步！"
    }, { admin: true });
    assert.equal(saveCfg.status, 200);
    assert.equal(saveCfg.payload.siteConfig.aboutIntro, "把笔记收集起来，大家一起学习一起进步！");

    // 2. 登录学员提交建议反馈（服务端自动识别真实身份）
    const stuSend = await callSite("POST", "/api/feedback", {
      kind: "suggestion",
      content: "希望能把计算机网络的笔记题库也加进来",
      guestName: "伪造访客名",
      route: "#about"
    }, { cookie: stuCookie });
    assert.equal(stuSend.status, 200);
    assert.equal(stuSend.payload.item.username, "stu_alice");
    assert.equal(stuSend.payload.item.nickname, "爱丽丝");
    assert.equal(stuSend.payload.item.guestName, "");

    // 3. 访客提交问题诊断一键上报（自动补齐摘要、提取 req_xxx 编号）
    const diagSend = await callSite("POST", "/api/feedback", {
      kind: "diagnostics",
      content: "",
      route: "#practice",
      diagnosticReport: {
        schema: "quizsprint-diagnostics-v1",
        mode: "recorded",
        durationSec: 18,
        app: { version: "v1.3.0", route: "#practice", role: "guest" },
        client: { viewport: "1280x800" },
        summary: { totalEvents: 5, errorEvents: 2, recentRequestIds: ["req_abc123"] },
        events: [
          { kind: "http_error", method: "POST", url: "/api/ai/chat", status: 502, requestId: "req_abc123", message: "Bad Gateway", time: "2026-12-03T16:40:00+08:00" }
        ]
      }
    });
    assert.equal(diagSend.status, 200);
    assert.equal(diagSend.payload.item.kind, "diagnostics");
    assert.equal(diagSend.payload.item.hasDiagnostics, true);
    assert.equal(diagSend.payload.item.diagErrorCount, 2);
    assert.deepEqual(diagSend.payload.item.diagReqIds, ["req_abc123"]);

    // 4. 空内容拦截
    const emptyRes = await callSite("POST", "/api/feedback", { kind: "feedback", content: "   " });
    assert.equal(emptyRes.status, 400);

    // 5. 普通学员访问管理员收件箱必须 401，且 /api/site/info 不暴露未读数
    const denyInbox = await callSite("GET", "/api/admin/feedback", {}, { cookie: stuCookie, admin: false });
    assert.equal(denyInbox.status, 401);
    const stuInfo = await callSite("GET", "/api/site/info", {}, { cookie: stuCookie });
    assert.equal("unreadFeedbackCount" in stuInfo.payload, false);

    // 6. 管理员查询收件箱、按类型筛选、查看完整诊断详情、更新状态与备注、清理已处理
    const adminInfo = await callSite("GET", "/api/site/info", {}, { apiKey: userStore.getApiKey() });
    assert.equal(adminInfo.payload.unreadFeedbackCount, 2);

    const listAll = await callSite("GET", "/api/admin/feedback", {}, { admin: true });
    assert.equal(listAll.status, 200);
    assert.equal(listAll.payload.items.length, 2);
    assert.equal(listAll.payload.unreadCount, 2);

    const listDiag = await callSite("GET", "/api/admin/feedback?kind=diagnostics&q=req_abc123", {}, { admin: true });
    assert.equal(listDiag.payload.items.length, 1);
    const diagId = listDiag.payload.items[0].id;

    const detail = await callSite("GET", `/api/admin/feedback/${diagId}`, {}, { admin: true });
    assert.equal(detail.status, 200);
    assert.equal(detail.payload.item.diagnosticReport.summary.recentRequestIds[0], "req_abc123");

    const patched = await callSite("PATCH", `/api/admin/feedback/${diagId}`, {
      status: "resolved",
      adminNote: "已排查为上游 AI 网关短暂超时"
    }, { admin: true });
    assert.equal(patched.status, 200);
    assert.equal(patched.payload.item.status, "resolved");
    assert.equal(patched.payload.item.adminNote, "已排查为上游 AI 网关短暂超时");
    assert.equal(patched.payload.unreadCount, 1);

    const cleared = await callSite("DELETE", "/api/admin/feedback?scope=resolved", {}, { admin: true });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.payload.removed, 1);
    assert.equal(cleared.payload.unreadCount, 1);

    // 7. 关闭访客浏览后，未登录访客提交反馈返回 401，已登录学员仍可提交
    await callSite("PUT", "/api/admin/site", { allowGuestBrowse: false }, { admin: true });
    const guestBlocked = await callSite("POST", "/api/feedback", { kind: "feedback", content: "匿名尝试" });
    assert.equal(guestBlocked.status, 401);
    const stuAllowed = await callSite("POST", "/api/feedback", { kind: "feedback", content: "登录后正常提交" }, { cookie: stuCookie });
    assert.equal(stuAllowed.status, 200);

    // 8. 反馈截图上传（仅限登录用户 + 二进制魔数校验）与删除级联清理磁盘图片
    const guestImgDeny = await callSite("POST", "/api/feedback/image", { dataUrl: "data:image/png;base64,iVBORw0KGgo=" });
    assert.equal(guestImgDeny.status, 401);
    const fakeImgDeny = await callSite("POST", "/api/feedback/image", { dataUrl: `data:image/png;base64,${Buffer.from("<svg>xss</svg>").toString("base64")}` }, { cookie: stuCookie });
    assert.equal(fakeImgDeny.status, 400);
    const png1x1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";
    const upOk = await callSite("POST", "/api/feedback/image", { dataUrl: png1x1 }, { cookie: stuCookie });
    assert.equal(upOk.status, 200);
    assert.match(upOk.payload.file, /^fb_[a-f0-9]{12}\.png$/);
    const fbWithImg = await callSite("POST", "/api/feedback", { kind: "bug", content: "附带截图测试", images: [upOk.payload.file] }, { cookie: stuCookie });
    assert.equal(fbWithImg.status, 200);
    assert.deepEqual(fbWithImg.payload.item.images, [upOk.payload.url]);
    const assetDiskPath = path.join(tmpDir, "feedback-assets", upOk.payload.file);
    assert.equal(fs.existsSync(assetDiskPath), true);
    const delFb = await callSite("DELETE", `/api/admin/feedback/${fbWithImg.payload.item.id}`, {}, { admin: true });
    assert.equal(delFb.status, 200);
    assert.equal(fs.existsSync(assetDiskPath), false, "删除反馈后应级联清理对应磁盘截图");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
