import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { applyFloatingMotion, bindFloatingDismiss, computeFloatingPos, getViewportRect } from "../../ui/floating.js";
import { animateOutAndRemove } from "../../ui/motion.js";
import { notifyPopoverOpen } from "../../ui/surfaces.js";
import { ANNOUNCEMENT_PRIORITIES } from "./announcement-center.js";

const PRIO_WEIGHT = { urgent: 4, important: 3, warn: 2, info: 1 };
const getPrioMeta = (p) => ANNOUNCEMENT_PRIORITIES[p] || ANNOUNCEMENT_PRIORITIES.info;
const sortAnns = (list) => [...list].sort((a, b) => ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || ((PRIO_WEIGHT[b.priority] || 1) - (PRIO_WEIGHT[a.priority] || 1)));

let bound = false;
let pollTimer = null;
let latestSiteInfo = null;
let panelEl = null;
let activeFilter = "all";
let cachedItems = [];
let cacheLoaded = false;
let fetchSeq = 0;

const fmtTime = (ts) => (formatShanghaiDateTime(ts) || String(ts || "")).slice(5, 16) || "";

const closePanel = () => {
  if (!panelEl) return;
  const target = panelEl;
  panelEl = null;
  target.removeAttribute("id");
  animateOutAndRemove(target, { timeoutMs: 120 });
  document.getElementById("top-msg-btn")?.setAttribute("aria-expanded", "false");
};

const updateBadge = (total = 0) => {
  const badge = document.getElementById("top-msg-badge");
  if (!badge) return;
  const n = Math.max(0, Number(total || 0));
  badge.hidden = n <= 0;
  badge.textContent = n > 99 ? "99+" : String(n);
};

export const refreshUnreadBadge = async () => {
  if (!getCloudUser()) { updateBadge(0); return; }
  try {
    const res = await apiRequest("/api/messages/unread-count", { fresh: true, silent: true });
    updateBadge(res?.unread?.total || 0);
  } catch { /* ignore */ }
};

const renderFilteredBody = () => {
  if (!panelEl) return;
  const body = panelEl.querySelector("#qs-msg-pop-body");
  if (!body) return;

  const announcements = sortAnns(Array.isArray(latestSiteInfo?.announcements) ? latestSiteInfo.announcements : []);
  if (activeFilter === "ann") {
    if (!announcements.length) {
      body.innerHTML = '<div class="muted-text" style="padding:24px;text-align:center;font-size:0.8rem;">暂无站点公告</div>';
      return;
    }
    body.innerHTML = announcements.map((a) => {
      const pm = getPrioMeta(a.priority);
      return `
      <button type="button" class="qs-msg-pop-row" data-go-route="${escapeHtml(a.actionRoute || "#messages?tab=ann")}" style="width:100%;text-align:left;padding:10px 12px;border:none;border-bottom:1px solid var(--line);background:transparent;cursor:pointer;display:flex;flex-direction:column;gap:3px;color:var(--ink);">
        <div class="row-gap" style="justify-content:space-between;gap:6px;">
          <strong style="font-size:0.82rem;">${escapeHtml(a.title || "站点公告")}</strong>
          <span class="qs-tag ${pm.pillCls}" style="font-size:0.68rem;">${a.pinned ? "置顶 · " : ""}${escapeHtml(pm.label)}</span>
        </div>
        ${a.content ? `<div class="muted-text" style="font-size:0.75rem;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">${escapeHtml(a.content)}</div>` : ""}
      </button>`;
    }).join("");
    return;
  }

  const items = activeFilter === "all"
    ? cachedItems
    : (activeFilter === "notify" ? cachedItems.filter((m) => m.kind !== "dm") : cachedItems.filter((m) => m.kind === "dm"));
  const mixedAnn = activeFilter === "all" ? announcements.slice(0, 3) : [];
  if (!items.length && !mixedAnn.length) {
    body.innerHTML = '<div class="muted-text" style="padding:24px;text-align:center;font-size:0.8rem;">暂无新消息</div>';
    return;
  }
  const annHtml = mixedAnn.map((a) => {
    const pm = getPrioMeta(a.priority);
    return `
    <button type="button" class="qs-msg-pop-row" data-go-route="#messages?tab=ann" style="width:100%;text-align:left;padding:9px 12px;border:none;border-bottom:1px solid var(--line);background:transparent;cursor:pointer;display:flex;flex-direction:column;gap:3px;color:var(--ink);">
      <div class="row-gap" style="justify-content:space-between;gap:6px;">
        <strong style="font-size:0.8rem;">${escapeHtml(a.title || "站点公告")}</strong>
        <span class="qs-tag ${pm.pillCls}" style="font-size:0.68rem;">${a.pinned ? "置顶 · " : ""}${escapeHtml(pm.label)}</span>
      </div>
    </button>`;
  }).join("");
  const msgHtml = items.slice(0, 25).map((m) => {
    const isDm = m.kind === "dm";
    const route = isDm ? `#messages?peer=${encodeURIComponent(m.peerId)}` : (m.actionRoute || "#messages");
    const titleText = isDm ? `私信 · ${m.meta?.peerName || m.senderName || "同学"}` : (m.title || m.senderName || "系统通知");
    return `
      <button type="button" class="qs-msg-pop-row" data-mid="${escapeHtml(m.id)}" data-go-route="${escapeHtml(route)}" style="width:100%;text-align:left;padding:10px 12px;border:none;border-bottom:1px solid var(--line);background:${m.isRead ? "transparent" : "var(--accent-soft,rgba(59,130,246,0.08))"};cursor:pointer;display:flex;flex-direction:column;gap:3px;color:var(--ink);">
        <div class="row-gap" style="justify-content:space-between;gap:6px;">
          <strong style="font-size:0.81rem;">${m.isRead ? "" : '<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--accent);margin-right:5px;vertical-align:middle;"></span>'}${escapeHtml(titleText)}</strong>
          <span class="muted-text" style="font-size:0.7rem;flex:none;">${escapeHtml(fmtTime(m.createdAt))}</span>
        </div>
        <div class="muted-text" style="font-size:0.76rem;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">${escapeHtml(m.content || "")}</div>
      </button>
    `;
  }).join("");
  body.innerHTML = `${annHtml}${msgHtml}`;
};

const fetchPopoverMessages = async ({ showLoader = false } = {}) => {
  if (!panelEl) return;
  const body = panelEl.querySelector("#qs-msg-pop-body");
  if (showLoader && body && activeFilter !== "ann") {
    body.innerHTML = '<div class="muted-text" style="padding:20px;text-align:center;font-size:0.8rem;">加载消息中…</div>';
  }
  const seq = ++fetchSeq;
  try {
    const res = await apiRequest("/api/messages?limit=40", { fresh: true, silent: !showLoader });
    if (seq !== fetchSeq) return;
    cachedItems = Array.isArray(res?.items) ? res.items : [];
    cacheLoaded = true;
    updateBadge(res?.unread?.total || 0);
    if (panelEl) renderFilteredBody();
  } catch (err) {
    if (seq === fetchSeq && panelEl && !cacheLoaded && body) {
      body.innerHTML = `<div class="muted-text" style="padding:18px;text-align:center;font-size:0.78rem;">${escapeHtml(err.message || "加载失败")}</div>`;
    }
  }
};

const positionPanel = (anchorBtn) => {
  if (!panelEl || !anchorBtn) return;
  const { width: vw } = getViewportRect();
  const w = Math.min(380, Math.max(260, Math.round(vw * 0.94)));
  const pos = computeFloatingPos(anchorBtn.getBoundingClientRect(), { width: w, height: Math.min(460, panelEl.offsetHeight || 360) }, {
    placement: "bottom", align: "end", gap: 8, pad: 10, maxHeight: 520, minHeight: 200
  });
  panelEl.style.width = `${w}px`;
  panelEl.style.top = `${pos.top}px`;
  panelEl.style.left = `${pos.left}px`;
  panelEl.style.maxHeight = `${pos.maxHeight}px`;
  applyFloatingMotion(panelEl, pos, { align: "end" });
};

const openPanel = (anchorBtn) => {
  if (panelEl) return closePanel();
  panelEl = document.createElement("div");
  panelEl.id = "qs-msg-popover";
  panelEl.className = "qs-msg-popover";
  panelEl.setAttribute("role", "dialog");
  panelEl.setAttribute("aria-label", "站内消息中心");
  panelEl.style.cssText = `
    position:fixed;display:flex;flex-direction:column;z-index:var(--qs-z-popover-panel,960);
    background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg,12px);
    box-shadow:0 16px 42px rgba(0,0,0,0.28);overflow:hidden;
  `;
  panelEl.innerHTML = `
    <div style="padding:10px 12px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <strong style="font-size:0.9rem;">站内消息</strong>
      <div class="row-gap" style="gap:4px;">
        <button type="button" id="qs-msg-pop-readall" class="qs-btn qs-btn--ghost qs-btn--sm" style="font-size:0.74rem;">全部已读</button>
        <button type="button" id="qs-msg-pop-full" class="qs-btn qs-btn--soft qs-btn--sm" style="font-size:0.74rem;">全页展开 ↗</button>
      </div>
    </div>
    <div style="padding:6px 10px;border-bottom:1px solid var(--line);display:flex;gap:4px;">
      ${[["all", "全部"], ["notify", "通知"], ["ann", "公告"], ["dm", "私信"]].map(([k, lbl]) => `
        <button type="button" class="qs-btn qs-btn--sm js-msg-tab ${activeFilter === k ? "qs-btn--soft" : "qs-btn--ghost"}" data-tab="${k}" style="flex:1;font-size:0.75rem;">${lbl}</button>
      `).join("")}
    </div>
    <div id="qs-msg-pop-body" style="overflow:auto;flex:1;min-height:140px;"></div>
  `;
  document.body.appendChild(panelEl);
  positionPanel(anchorBtn);
  anchorBtn.setAttribute("aria-expanded", "true");
  notifyPopoverOpen(panelEl, anchorBtn);

  panelEl.querySelectorAll(".js-msg-tab").forEach((b) => b.addEventListener("click", () => {
    const next = b.dataset.tab || "all";
    if (next === activeFilter) return;
    activeFilter = next;
    panelEl.querySelectorAll(".js-msg-tab").forEach((x) => {
      x.classList.toggle("qs-btn--soft", x.dataset.tab === activeFilter);
      x.classList.toggle("qs-btn--ghost", x.dataset.tab !== activeFilter);
    });
    renderFilteredBody();
  }));

  panelEl.querySelector("#qs-msg-pop-readall")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/messages/read", { method: "POST", body: JSON.stringify({ all: true }) });
      cachedItems = cachedItems.map((m) => ({ ...m, isRead: true }));
      updateBadge(res?.unread?.total || 0);
      showToast("已全部标记为已读", "ok");
      renderFilteredBody();
    } catch (err) { showToast(err.message, "bad"); }
  });

  panelEl.querySelector("#qs-msg-pop-full")?.addEventListener("click", () => {
    closePanel();
    location.hash = "#messages";
  });

  panelEl.querySelector("#qs-msg-pop-body")?.addEventListener("click", async (e) => {
    const row = e.target.closest(".qs-msg-pop-row");
    if (!row) return;
    const mid = row.dataset.mid;
    const route = row.dataset.goRoute || "#messages";
    if (mid) {
      cachedItems = cachedItems.map((m) => (m.id === mid ? { ...m, isRead: true } : m));
      apiRequest("/api/messages/read", { method: "POST", body: JSON.stringify({ ids: [mid] }), silent: true })
        .then((r) => updateBadge(r?.unread?.total || 0))
        .catch(() => {});
    }
    closePanel();
    location.hash = route.startsWith("#") ? route : `#${route}`;
  });

  if (cacheLoaded) renderFilteredBody();
  fetchPopoverMessages({ showLoader: !cacheLoaded });
};

/** 同步顶栏铃铛按钮显隐与未读红点，并启动 30 秒静默轮询 */
export const syncTopMessageBell = (siteInfo = null, { preloadedUnread = null } = {}) => {
  if (siteInfo) latestSiteInfo = siteInfo;
  const btn = document.getElementById("top-msg-btn");
  if (!btn) return;
  const user = getCloudUser();
  btn.hidden = false;
  if (!user) {
    closePanel();
    cachedItems = [];
    cacheLoaded = false;
    updateBadge(0);
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    return;
  }

  if (!bound) {
    bound = true;
    btn.addEventListener("click", (e) => {
      if (!getCloudUser()) return;
      e.stopPropagation();
      openPanel(btn);
    });
    bindFloatingDismiss({
      isOpen: () => Boolean(panelEl),
      getPopover: () => panelEl,
      getAnchor: () => btn,
      onClose: closePanel,
      onResize: () => positionPanel(btn),
      scroll: false
    });
  }

  if (preloadedUnread && typeof preloadedUnread.total === "number") {
    updateBadge(preloadedUnread.total);
  } else {
    refreshUnreadBadge();
  }
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      if (!document.hidden && getCloudUser()) refreshUnreadBadge();
    }, 30_000);
  }
};
