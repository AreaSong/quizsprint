import { escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { mountViewScope } from "../../core/view-host.js";
import { animateOutAndRemove, showAnimated } from "../../ui/motion.js";

const MAINT_BRAND_SVG = `
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" class="qs-maint-logo" aria-hidden="true">
    <defs>
      <linearGradient id="qs-maint-bg" x1="0%" y1="65%" x2="100%" y2="25%">
        <stop offset="0%" stop-color="#2b5ce6" style="stop-color:var(--qs-logo-start,#2b5ce6)"/>
        <stop offset="100%" stop-color="#6366f1" style="stop-color:var(--qs-logo-end,#6366f1)"/>
      </linearGradient>
    </defs>
    <rect width="256" height="256" rx="71" fill="url(#qs-maint-bg)"/>
    <path fill="#ffffff" style="fill:var(--qs-logo-foreground,#ffffff)" d="M202 124 C204 80 169 43.5 124.5 43.5 C80.5 43.5 44.5 79.5 44.5 124 C44.5 148.5 55.8 169.5 75 184 C76 185 77.2 184.8 79 184.3 L126 169.5 Q128 168.7 129.3 170.5 L151.7 199 Q156 203.8 160.4 198.6 L234 115.2 L159.8 158.7 Q158.1 160 156.5 158.1 L144.7 144.5 Q141.1 139.9 136 142.8 L98.6 162.8 Q97.4 163.4 96 162.5 C82.3 153.8 74.5 139.5 74.5 123 C74.5 94.9 96.9 73 124.5 73 C152.3 73 173 94.8 173 122 C173 130.7 171 137.9 167 144 Z"/>
  </svg>
`;

/** 格式化管理员配置的预计恢复时间（兼容东八区 ISO、YYYY-MM-DDTHH:mm 或自定义短文本） */
export const formatMaintenanceEta = (raw = "") => {
  const text = String(raw || "").trim();
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) {
    const dt = formatShanghaiDateTime(text.length === 16 ? `${text}:00+08:00` : text);
    return dt ? dt.slice(0, 16) : text.replace("T", " ").slice(0, 16);
  }
  return text;
};

/** 计算维护已持续时长的友好中文文案 */
export const formatMaintenanceElapsed = (startedAt = "", nowMs = Date.now()) => {
  const ts = Date.parse(String(startedAt || ""));
  if (!Number.isFinite(ts)) return "";
  const mins = Math.max(0, Math.floor((nowMs - ts) / 60000));
  if (mins < 1) return "刚刚开启";
  if (mins < 60) return `已持续 ${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `已持续 ${h} 小时 ${m} 分钟` : `已持续 ${h} 小时`;
};

/** 判断当前访问者是否应进入全站停服维护阻断页（仅超管不受阻断） */
export const isMaintenanceBlocked = (siteInfo, isAdmin) => Boolean(
  !isAdmin && siteInfo?.securityPublic?.maintenance?.enabled
);

/** 应用内渲染与 maintenance.html 同源视觉的全屏独立维护页，并自动轮询恢复 */
export const maybeRenderMaintenanceGate = (container, appState, { onAdminLogin, onRecovered } = {}) => {
  if (!isMaintenanceBlocked(appState?.siteInfo, appState?.isAdmin)) {
    delete document.documentElement.dataset.qsMaint;
    return false;
  }
  document.documentElement.dataset.qsMaint = "1";
  const { signal, onCleanup } = mountViewScope("maintenance");
  const mt = appState.siteInfo?.securityPublic?.maintenance || {};
  const siteName = appState.siteInfo?.siteConfig?.siteName || "QuizSprint";
  const title = mt.title || "系统正在升级维护";
  const message = mt.message || "系统正在维护升级，请稍后再试";
  const etaText = formatMaintenanceEta(mt.eta);
  const elapsedText = formatMaintenanceElapsed(mt.startedAt);

  container.innerHTML = `
    <div class="qs-maint-stage">
      <section class="qs-maint-card" role="status" aria-live="polite">
        <div class="qs-maint-head">
          <div class="qs-maint-brand">
            ${MAINT_BRAND_SVG}
            <div>
              <strong>${escapeHtml(siteName)}</strong>
              <span class="muted-text">服务暂停公告</span>
            </div>
          </div>
          <span class="qs-maint-pill" id="qs-maint-pill"><span class="qs-maint-dot" aria-hidden="true"></span><span id="qs-maint-pill-txt">系统维护中</span></span>
        </div>
        <h2 class="qs-maint-title">${escapeHtml(title)}</h2>
        <p class="qs-maint-desc">${escapeHtml(message)}</p>
        <div class="qs-maint-meta">
          ${etaText ? `<div class="qs-maint-row"><span>预计恢复时间</span><strong>${escapeHtml(etaText)}</strong></div>` : ""}
          ${elapsedText ? `<div class="qs-maint-row"><span>维护状态</span><strong>${escapeHtml(elapsedText)}</strong></div>` : ""}
          <div class="qs-maint-row"><span>自动检测</span><strong id="qs-maint-probe">每 5 秒自动检测恢复状态</strong></div>
        </div>
        <div class="qs-maint-actions">
          <button type="button" id="qs-maint-retry" class="qs-btn qs-btn--primary">立即检测恢复</button>
          <button type="button" id="qs-maint-admin-btn" class="qs-btn qs-btn--ghost qs-btn--sm">管理员登录</button>
        </div>
      </section>
    </div>
  `;

  const probeEl = container.querySelector("#qs-maint-probe");
  const retryBtn = container.querySelector("#qs-maint-retry");
  const pillEl = container.querySelector("#qs-maint-pill");
  const pillTxt = container.querySelector("#qs-maint-pill-txt");
  let timer = null;
  let checking = false;

  const stopTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
  onCleanup(stopTimer);

  const probeRecovery = async (manual = false) => {
    if (signal.aborted || checking) return;
    checking = true;
    stopTimer();
    if (retryBtn) retryBtn.disabled = true;
    if (probeEl) probeEl.textContent = manual ? "正在检测服务状态…" : "自动检测中…";
    try {
      const r = await fetch(`/health?probe=1&_t=${Date.now()}`, { cache: "no-store", signal });
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        if (d?.ok && !d.maintenance) {
          pillEl?.classList.add("is-ok");
          if (pillTxt) pillTxt.textContent = "服务已恢复";
          if (probeEl) probeEl.textContent = "维护已结束，正在为您重新进入…";
          setTimeout(() => { if (!signal.aborted) onRecovered?.(); }, 320);
          return;
        }
        if (probeEl) probeEl.textContent = "仍在维护中，5 秒后继续自动检测";
      } else if (probeEl) {
        probeEl.textContent = "服务正在重启，5 秒后自动重试";
      }
    } catch {
      if (!signal.aborted && probeEl) probeEl.textContent = "服务连接中，5 秒后自动重试";
    } finally {
      checking = false;
      if (!signal.aborted && !pillEl?.classList.contains("is-ok")) {
        if (retryBtn) retryBtn.disabled = false;
        timer = setTimeout(() => { void probeRecovery(false); }, 5000);
      }
    }
  };

  retryBtn?.addEventListener("click", () => { void probeRecovery(true); }, { signal });
  container.querySelector("#qs-maint-admin-btn")?.addEventListener("click", () => onAdminLogin?.(), { signal });
  timer = setTimeout(() => { void probeRecovery(false); }, 5000);
  return true;
};

let monitorInitialized = false;
let reconnEl = null;
let reconnTimer = null;
let reconnAttempts = 0;

/** 全局监听运行期 502/503/504 服务重启或停服信号，优雅弹出自动重连遮罩且保护当前页面草稿 */
export const initServiceUnavailableMonitor = ({ getState, onMaintenanceTriggered, onRecovered } = {}) => {
  if (monitorInitialized || typeof window === "undefined") return;
  monitorInitialized = true;

  const closeOverlay = () => {
    if (reconnTimer) { clearTimeout(reconnTimer); reconnTimer = null; }
    reconnAttempts = 0;
    if (!reconnEl) return;
    const node = reconnEl;
    reconnEl = null;
    animateOutAndRemove(node, { timeoutMs: 180 });
  };

  const openReconnectOverlay = (reason = "") => {
    if (reconnEl && reconnEl.isConnected) return;
    const baseVer = getState?.()?.siteInfo?.version || "";
    const el = document.createElement("div");
    el.className = "qs-reconn-backdrop";
    el.setAttribute("role", "alertdialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "服务正在升级或重启");
    el.innerHTML = `
      <div class="qs-reconn-card">
        <div class="qs-maint-head" style="margin-bottom:14px;">
          <span class="qs-maint-pill" id="qs-reconn-pill"><span class="qs-maint-dot" aria-hidden="true"></span><span id="qs-reconn-pill-txt">服务重连中</span></span>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="qs-reconn-dismiss" title="暂时收起遮罩以查看当前页面内容">暂先收起</button>
        </div>
        <h3 class="qs-reconn-title">系统正在升级或短暂重启</h3>
        <p class="qs-reconn-desc">${escapeHtml(reason || "您的当前页面与未保存草稿均已保留，系统将在服务端恢复后自动重连。")}</p>
        <div class="qs-maint-meta" style="margin-top:12px;">
          <div class="qs-maint-row"><span>连接状态</span><strong id="qs-reconn-status">正在检测服务恢复…</strong></div>
        </div>
        <div class="qs-maint-actions" style="margin-top:14px;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" id="qs-reconn-now">立即重连</button>
        </div>
      </div>
    `;
    reconnEl = el;
    document.body.appendChild(el);
    showAnimated(el);

    const statusEl = el.querySelector("#qs-reconn-status");
    const pillEl = el.querySelector("#qs-reconn-pill");
    const pillTxt = el.querySelector("#qs-reconn-pill-txt");
    const nowBtn = el.querySelector("#qs-reconn-now");

    const schedule = (ms) => {
      if (reconnTimer) clearTimeout(reconnTimer);
      reconnTimer = setTimeout(() => { void probe(false); }, ms);
    };

    const probe = async (manual = false) => {
      if (reconnEl !== el || !el.isConnected) return;
      reconnAttempts += 1;
      if (nowBtn) nowBtn.disabled = true;
      if (statusEl) statusEl.textContent = manual ? "正在手动检测…" : `第 ${reconnAttempts} 次自动检测…`;
      try {
        const r = await fetch(`/health?probe=1&_t=${Date.now()}`, { cache: "no-store" });
        if (r.ok) {
          const d = await r.json().catch(() => ({}));
          if (d?.ok) {
            const st = getState?.() || {};
            if (d.maintenance && !st.isAdmin) {
              closeOverlay();
              onMaintenanceTriggered?.({ maintenance: true, msg: "系统已进入维护模式" });
              return;
            }
            pillEl?.classList.add("is-ok");
            if (pillTxt) pillTxt.textContent = "已恢复连接";
            if (statusEl) statusEl.textContent = "服务端已恢复在线";
            const upgraded = Boolean(baseVer && d.version && d.version !== baseVer);
            setTimeout(() => {
              closeOverlay();
              showToast(upgraded ? `服务已升级至 v${d.version} 并恢复连接` : "服务已恢复连接", "ok");
              onRecovered?.({ upgraded, version: d.version });
            }, 350);
            return;
          }
        }
        if (statusEl) statusEl.textContent = "服务端仍在重启，稍后自动重试…";
      } catch {
        if (statusEl) statusEl.textContent = "等待服务重新启动，稍后自动重试…";
      } finally {
        if (reconnEl === el && !pillEl?.classList.contains("is-ok")) {
          if (nowBtn) nowBtn.disabled = false;
          schedule(Math.min(7000, 2500 + reconnAttempts * 700));
        }
      }
    };

    el.querySelector("#qs-reconn-dismiss")?.addEventListener("click", closeOverlay);
    nowBtn?.addEventListener("click", () => { void probe(true); });
    schedule(1800);
  };

  window.addEventListener("qs:service-unavailable", (ev) => {
    const detail = ev?.detail || {};
    const status = Number(detail.status || 0);
    const data = detail.data || {};
    const st = getState?.() || {};
    if (status === 503 && data.maintenance) {
      if (!st.isAdmin) onMaintenanceTriggered?.(data);
      return;
    }
    if (status === 503 && data.readonly) return;
    if (status === 502 || status === 503 || status === 504) {
      openReconnectOverlay(data.msg || "服务端正在升级或重启，恢复后将自动重连。");
    }
  });
};
