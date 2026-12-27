import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { formatShanghaiDateTime, shanghaiNowIso } from "../../core/shanghai-time.js";
import { FALLBACK_APP_VERSION } from "../../core/version-stage.js";
import { createModalBackdrop } from "../../ui/dialog.js";

const MAX_RING = 100;
const MAX_REC_EVENTS = 300;
const SENSITIVE_QS = new Set(["code", "token", "key", "password", "pwd", "secret", "apikey", "api_key", "invite", "invitecode"]);
const SECRET_RE = /(Bearer\s+[^\s"']+|sk-[A-Za-z0-9_-]{8,}|(?:api[_-]?key|token|password|secret)\s*[=:]\s*[^\s,&"']+)/gi;

const ringEvents = [];
let initialized = false;
let recording = null;

export const sanitizeDiagnosticText = (raw, maxLen = 280) =>
  String(raw ?? "").replace(SECRET_RE, "[REDACTED]").replace(/\s+/g, " ").trim().slice(0, maxLen);

export const sanitizeDiagnosticUrl = (rawUrl) => {
  try {
    const origin = typeof location !== "undefined" ? location.origin : "http://127.0.0.1:8787";
    const u = new URL(String(rawUrl || ""), origin);
    if (u.origin !== origin) return `${u.origin}${u.pathname}`;
    const safeParams = new URLSearchParams();
    for (const [k, v] of u.searchParams.entries()) {
      if (SENSITIVE_QS.has(k.toLowerCase())) safeParams.set(k, "[REDACTED]");
      else safeParams.set(k, sanitizeDiagnosticText(v, 48));
    }
    const qs = safeParams.toString();
    return qs ? `${u.pathname}?${qs}` : u.pathname;
  } catch {
    return sanitizeDiagnosticText(rawUrl, 120);
  }
};

const pushEvent = (ev, { ringOnly = false } = {}) => {
  const item = { time: shanghaiNowIso(), route: location.hash || "#banks", ...ev };
  if (!ringOnly && recording) {
    recording.events.push(item);
    if (recording.events.length > MAX_REC_EVENTS) recording.events.shift();
    recording.onTick?.();
  }
  ringEvents.push(item);
  if (ringEvents.length > MAX_RING) ringEvents.shift();
};

const wrapFetch = () => {
  if (typeof window.fetch !== "function" || window.fetch.__qsDiagWrapped) return;
  const origFetch = window.fetch.bind(window);
  const wrapped = async (input, init = {}) => {
    const urlStr = typeof input === "string" ? input : (input?.url || "");
    const method = String(init?.method || (typeof input === "object" && input?.method) || "GET").toUpperCase();
    const safePath = sanitizeDiagnosticUrl(urlStr);
    const t0 = performance.now();
    try {
      const res = await origFetch(input, init);
      const ms = Math.round(performance.now() - t0);
      const requestId = res.headers?.get("X-Request-Id") || "";
      const ctype = String(res.headers?.get("content-type") || "").toLowerCase();
      const shouldLog = Boolean(recording) || !res.ok || ms >= 2000;
      if (shouldLog) {
        let errMsg = "";
        if (!res.ok && ctype.includes("application/json")) {
          const data = await res.clone().json().catch(() => null);
          if (data?.msg || data?.error) errMsg = sanitizeDiagnosticText(data.msg || data.error, 200);
        }
        pushEvent({
          kind: res.ok ? "http" : "http_error",
          method,
          url: safePath,
          status: res.status,
          ms,
          ...(requestId ? { requestId } : {}),
          ...(errMsg ? { message: errMsg } : {})
        });
      }
      return res;
    } catch (err) {
      const ms = Math.round(performance.now() - t0);
      pushEvent({
        kind: "network_error",
        method,
        url: safePath,
        ms,
        message: sanitizeDiagnosticText(err?.message || "网络异常", 200)
      });
      throw err;
    }
  };
  wrapped.__qsDiagWrapped = true;
  window.fetch = wrapped;
};

const summarizeClickTarget = (target) => {
  const el = target instanceof Element ? target.closest("button, a, [role='button'], summary, select") : null;
  if (!el) return null;
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : "";
  const label = sanitizeDiagnosticText(el.getAttribute("aria-label") || el.textContent || "", 28);
  return `${tag}${id}${label ? ` "${label}"` : ""}`;
};

export const buildDiagnosticReport = ({ note = "", mode = "snapshot", events = ringEvents, durationSec = 0 } = {}) => {
  const user = getCloudUser();
  const verText = document.getElementById("app-version-btn")?.textContent?.trim() || `v${FALLBACK_APP_VERSION}`;
  const reqIds = [...new Set(events.map((e) => e.requestId).filter(Boolean))].slice(-10);
  const errCount = events.filter((e) => e.kind !== "route" && e.kind !== "click" && e.kind !== "http").length;
  return {
    schema: "quizsprint-diagnostics-v1",
    exportedAt: shanghaiNowIso(),
    mode,
    ...(durationSec ? { durationSec } : {}),
    userNote: sanitizeDiagnosticText(note, 500),
    app: {
      version: verText,
      route: location.hash || "#banks",
      role: user ? (user.role === "admin" ? "admin" : "student") : "guest",
      online: navigator.onLine
    },
    client: {
      userAgent: sanitizeDiagnosticText(navigator.userAgent, 180),
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      dpr: window.devicePixelRatio || 1,
      language: navigator.language || ""
    },
    summary: {
      totalEvents: events.length,
      errorEvents: errCount,
      recentRequestIds: reqIds
    },
    events
  };
};

const downloadReportJson = (report) => {
  const ts = formatShanghaiDateTime(new Date()).replace(/[: ]/g, "-");
  const blob = new Blob([`${JSON.stringify(report, null, 2)}\n`], { type: "application/json;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `quizsprint-diag-${ts}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
};

const formatSummaryText = (report) => {
  const errs = report.events.filter((e) => e.kind !== "route" && e.kind !== "click" && e.kind !== "http").slice(-8);
  const lines = [
    `[QuizSprint 诊断摘要] ${report.app.version} | 路由: ${report.app.route} | 角色: ${report.app.role}`,
    `导出时间: ${report.exportedAt} | 模式: ${report.mode} | 视口: ${report.client.viewport}`,
    report.userNote ? `用户描述: ${report.userNote}` : "",
    report.summary.recentRequestIds.length ? `关联错误编号: ${report.summary.recentRequestIds.join(", ")}` : "",
    `异常与失败记录 (${errs.length}/${report.summary.totalEvents}):`,
    ...errs.map((e) => `- [${e.time.slice(11, 19)}] ${e.kind} ${e.method || ""} ${e.url || ""} ${e.status || ""} ${e.requestId || ""} ${e.message || ""}`.trim())
  ].filter(Boolean);
  return lines.join("\n");
};

const stopRecording = (openResult = true) => {
  if (!recording) return;
  const rec = recording;
  recording = null;
  clearInterval(rec.timer);
  window.removeEventListener("click", rec.onClick, true);
  if (rec.origWarn) console.warn = rec.origWarn;
  if (rec.origError) console.error = rec.origError;
  rec.barEl?.remove();
  if (openResult) {
    const usedSec = Math.max(1, Math.round((Date.now() - rec.startedAt) / 1000));
    openDiagnosticsModal({
      recordedReport: buildDiagnosticReport({
        note: rec.note,
        mode: "recorded",
        events: rec.events,
        durationSec: usedSec
      })
    });
  }
};

export const startDiagnosticRecording = (durationSec = 30, note = "") => {
  if (recording) stopRecording(false);
  const sec = Math.min(60, Math.max(10, Number(durationSec || 30)));
  const barEl = document.createElement("div");
  barEl.className = "diag-rec-bar";
  barEl.innerHTML = `
    <span class="diag-rec-dot" aria-hidden="true"></span>
    <span id="diag-rec-text">正在录制诊断日志 · 剩余 ${sec}s（0 条事件）</span>
    <button type="button" id="diag-rec-finish" class="btn primary tiny">结束并导出</button>
    <button type="button" id="diag-rec-cancel" class="btn ghost tiny">取消</button>
  `;
  document.body.appendChild(barEl);

  const origWarn = console.warn;
  const origError = console.error;
  const events = [];
  const startedAt = Date.now();
  const endAt = startedAt + sec * 1000;

  const updateBar = () => {
    const rem = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
    const el = barEl.querySelector("#diag-rec-text");
    if (el) el.textContent = `正在录制诊断日志 · 剩余 ${rem}s（已捕获 ${events.length} 条）`;
    if (rem <= 0) stopRecording(true);
  };

  const onClick = (e) => {
    if (barEl.contains(e.target)) return;
    const target = summarizeClickTarget(e.target);
    if (target) pushEvent({ kind: "click", message: target });
  };

  console.warn = (...args) => {
    pushEvent({ kind: "console_warn", message: sanitizeDiagnosticText(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "), 240) });
    return origWarn.apply(console, args);
  };
  console.error = (...args) => {
    pushEvent({ kind: "console_error", message: sanitizeDiagnosticText(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "), 240) });
    return origError.apply(console, args);
  };

  window.addEventListener("click", onClick, true);
  recording = { events, startedAt, note, barEl, origWarn, origError, onClick, onTick: updateBar, timer: setInterval(updateBar, 500) };
  barEl.querySelector("#diag-rec-finish")?.addEventListener("click", () => stopRecording(true));
  barEl.querySelector("#diag-rec-cancel")?.addEventListener("click", () => { stopRecording(false); showToast("已取消问题录制"); });
  pushEvent({ kind: "route", message: `开始 ${sec} 秒复现录制` });
  showToast(`已开始 ${sec} 秒问题录制，请按原步骤复现问题`, "ok");
};

export const openDiagnosticsModal = ({ recordedReport = null } = {}) => {
  const report = recordedReport || buildDiagnosticReport();
  const errs = report.events.filter((e) => e.kind !== "route" && e.kind !== "click" && e.kind !== "http");
  const { backdrop, close } = createModalBackdrop({
    html: `
    <div class="modal-card modal-shell" style="max-width:760px;">
      <div class="modal-head">
        <h3>${recordedReport ? `问题录制完成（${recordedReport.durationSec}s）` : "问题诊断与日志导出"}</h3>
        <button type="button" class="btn ghost tiny" data-modal-close>关闭</button>
      </div>
      <div class="modal-body stack-form">
        <div class="row-gap" style="flex-wrap:wrap;">
          <span class="badge">版本 ${escapeHtml(report.app.version)}</span>
          <span class="badge ${errs.length ? "bad" : "ok"}">异常 / 失败 ${errs.length} 条</span>
          <span class="badge">共缓冲 ${report.events.length} 条</span>
          ${report.summary.recentRequestIds.length ? `<span class="badge warn">编号 ${escapeHtml(report.summary.recentRequestIds.slice(-1)[0])}</span>` : ""}
        </div>
        <p class="muted-text" style="margin:0;font-size:0.8rem;">
          系统已在本地内存无感记录最近的异常与慢/失败请求。遇到异常可直接点击<strong>「直接上报给管理员」</strong>一键提交到后台收件箱，无需手动下载发送；若问题无报错，可先「开始录制」复现一次。内容已自动剔除密码、登录态、API Key 与题干正文。
        </p>
        <label><span>问题描述 / 补充说明（可选，会一并写入诊断包）</span>
          <textarea id="diag-user-note" rows="2" placeholder="例如：在刷题页点击 AI 助教「继续」后提示失败...">${escapeHtml(report.userNote || "")}</textarea>
        </label>
        <div class="panel" style="padding:10px;background:var(--surface-soft);max-height:170px;overflow-y:auto;font-size:0.75rem;">
          ${errs.length ? errs.slice(-10).reverse().map((e) => `
            <div style="padding:4px 0;border-bottom:1px dashed var(--line);">
              <strong>${escapeHtml(e.kind)}</strong>
              ${e.method ? `<code>${escapeHtml(e.method)} ${escapeHtml(e.url || "")}</code>` : ""}
              ${e.status ? `<span class="badge bad">${e.status}</span>` : ""}
              ${e.requestId ? `<code>${escapeHtml(e.requestId)}</code>` : ""}
              <span class="muted-text">${escapeHtml(e.time.slice(11, 19))}</span>
              ${e.message ? `<div class="muted-text" style="margin-top:2px;">${escapeHtml(e.message)}</div>` : ""}
            </div>
          `).join("") : '<span class="muted-text">当前尚未捕获到前端报错或失败请求。如遇交互异常，可点击下方「开始复现录制」。</span>'}
        </div>
        ${recordedReport ? "" : `
          <div class="row-gap" style="justify-content:space-between;padding:8px 10px;border-radius:8px;background:var(--surface-soft);border:1px solid var(--line);flex-wrap:wrap;">
            <span style="font-size:0.8125rem;font-weight:600;">复现监控录制（捕获交互、请求与 Console）</span>
            <div class="row-gap" style="gap:6px;">
              <select id="diag-rec-sec" style="width:88px;">
                <option value="15">15 秒</option>
                <option value="30" selected>30 秒</option>
                <option value="60">60 秒</option>
              </select>
              <button type="button" id="diag-start-rec" class="btn ghost tiny">开始录制</button>
            </div>
          </div>
        `}
      </div>
      <div class="modal-foot" style="justify-content:space-between;flex-wrap:wrap;">
        <button type="button" id="diag-clear-btn" class="btn ghost tiny">清空本地缓冲</button>
        <div class="row-gap">
          <button type="button" id="diag-copy-btn" class="btn ghost tiny">复制摘要</button>
          <button type="button" id="diag-dl-btn" class="btn ghost tiny">导出 JSON</button>
          <button type="button" id="diag-send-btn" class="btn primary tiny">直接上报给管理员</button>
        </div>
      </div>
    </div>
  `
  });
  backdrop.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", close));

  const getLatestReport = () => {
    const note = backdrop.querySelector("#diag-user-note")?.value.trim() || "";
    return recordedReport
      ? { ...recordedReport, userNote: sanitizeDiagnosticText(note, 500) }
      : buildDiagnosticReport({ note });
  };
  backdrop.querySelector("#diag-send-btn")?.addEventListener("click", async () => {
    const btn = backdrop.querySelector("#diag-send-btn");
    const latest = getLatestReport();
    btn.disabled = true;
    btn.textContent = "正在上报...";
    try {
      await apiRequest("/api/feedback", {
        method: "POST",
        body: JSON.stringify({
          kind: "diagnostics",
          content: latest.userNote || "",
          route: latest.app?.route || location.hash || "#banks",
          diagnosticReport: latest
        })
      });
      showToast("诊断报告已直接发送给管理员，感谢反馈！", "ok");
      close();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "直接上报给管理员";
      showToast(err.message || "上报失败，可先导出 JSON", "bad");
    }
  });
  backdrop.querySelector("#diag-dl-btn")?.addEventListener("click", () => {
    downloadReportJson(getLatestReport());
    showToast("已导出脱敏诊断日志 (.json)", "ok");
  });
  backdrop.querySelector("#diag-copy-btn")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(formatSummaryText(getLatestReport()))
      .then(() => showToast("已复制脱敏排查摘要，可直接粘贴发给开发者", "ok"))
      .catch(() => showToast("复制失败，请点击导出 JSON 文件", "bad"));
  });
  backdrop.querySelector("#diag-clear-btn")?.addEventListener("click", () => {
    ringEvents.length = 0;
    showToast("已清空本地诊断缓冲", "ok");
    close();
  });
  backdrop.querySelector("#diag-start-rec")?.addEventListener("click", () => {
    const sec = Number(backdrop.querySelector("#diag-rec-sec")?.value || 30);
    const note = backdrop.querySelector("#diag-user-note")?.value.trim() || "";
    close();
    startDiagnosticRecording(sec, note);
  });
};

export const initDiagnostics = () => {
  if (initialized) return;
  initialized = true;
  wrapFetch();
  window.addEventListener("error", (ev) => {
    pushEvent({
      kind: "js_error",
      message: sanitizeDiagnosticText(ev?.message || "脚本异常", 220),
      source: sanitizeDiagnosticUrl(ev?.filename || ""),
      line: ev?.lineno || 0,
      col: ev?.colno || 0
    });
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev?.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || "未处理的 Promise 异常");
    pushEvent({ kind: "promise_error", message: sanitizeDiagnosticText(msg, 220) });
  });
  window.addEventListener("hashchange", () => {
    pushEvent({ kind: "route", message: `切换页面 ${location.hash || "#banks"}` });
  });
  const diagBtn = document.getElementById("app-diag-btn");
  if (diagBtn) diagBtn.onclick = () => openDiagnosticsModal();
};
