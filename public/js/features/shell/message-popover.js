import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { notifyPopoverOpen, onOtherPopoverOpen } from "../../ui/surfaces.js";

let bound = false;
let pollTimer = null;
let latestSiteInfo = null;
let panelEl = null;
let activeFilter = "all";

const fmtTime = (ts) => (formatShanghaiDateTime(ts) || String(ts || "")).slice(5, 16) || "";

const closePanel = () => {
  if (!panelEl) return;
  panelEl.remove();
  panelEl = null;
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

const renderPanelBody = async () => {
  if (!panelEl) return;
  const body = panelEl.querySelector("#qs-msg-pop-body");
  if (!body) return;
  body.innerHTML = '<div class="muted-text" style="padding:20px;text-align:center;font-size:0.8rem;">加载消息中…</div>';

  const announcements = Array.isArray(latestSiteInfo?.announcements) ? latestSiteInfo.announcements : [];
  if (activeFilter === "ann") {
    if (!announcements.length) {
      body.innerHTML = '<div class="muted-text" style="padding:24px;text-align:center;font-size:0.8rem;">暂无站点公告</div>';
      return;
    }
    body.innerHTML = announcements.map((a) => `
      <button type="button" class="qs-msg-pop-row" data-go-route="${escapeHtml(a.actionRoute || "#messages?tab=ann")}" style="width:100%;text-align:left;padding:10px 12px;border:none;border-bottom:1px solid var(--line);background:transparent;cursor:pointer;display:flex;flex-direction:column;gap:3px;color:var(--ink);">
        <div class="row-gap" style="justify-content:space-between;gap:6px;">
          <strong style="font-size:0.82rem;">${escapeHtml(a.title || "站点公告")}</strong>
          <span class="qs-tag" style="font-size:0.68rem;">公告</span>
        </div>
        ${a.content ? `<div class="muted-text" style="font-size:0.75rem;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">${escapeHtml(a.content)}</div>` : ""}
      </button>
    `).join("");
    return;
  }

  try {
    const qKind = activeFilter === "all" ? "" : (activeFilter === "notify" ? "notify" : "dm");
    const res = await apiRequest(`/api/messages?kind=${encodeURIComponent(qKind)}&limit=20`, { fresh: true });
    updateBadge(res?.unread?.total || 0);
    const items = Array.isArray(res?.items) ? res.items : [];
    const mixedAnn = activeFilter === "all" ? announcements.slice(0, 3) : [];
    if (!items.length && !mixedAnn.length) {
      body.innerHTML = '<div class="muted-text" style="padding:24px;text-align:center;font-size:0.8rem;">暂无新消息</div>';
      return;
    }
    const annHtml = mixedAnn.map((a) => `
      <button type="button" class="qs-msg-pop-row" data-go-route="#messages?tab=ann" style="width:100%;text-align:left;padding:9px 12px;border:none;border-bottom:1px solid var(--line);background:transparent;cursor:pointer;display:flex;flex-direction:column;gap:3px;color:var(--ink);">
        <div class="row-gap" style="justify-content:space-between;gap:6px;">
          <strong style="font-size:0.8rem;">[公告] ${escapeHtml(a.title || "站点公告")}</strong>
          <span class="qs-tag qs-tag--warn" style="font-size:0.68rem;">公告</span>
        </div>
      </button>
    `).join("");
    const msgHtml = items.map((m) => {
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
  } catch (err) {
    body.innerHTML = `<div class="muted-text" style="padding:18px;text-align:center;font-size:0.78rem;">${escapeHtml(err.message || "加载失败")}</div>`;
  }
};

const openPanel = (anchorBtn) => {
  if (panelEl) return closePanel();
  const rect = anchorBtn.getBoundingClientRect();
  panelEl = document.createElement("div");
  panelEl.id = "qs-msg-popover";
  panelEl.setAttribute("role", "dialog");
  panelEl.setAttribute("aria-label", "站内消息中心");
  panelEl.style.cssText = `
    position:fixed;top:${Math.round(rect.bottom + 8)}px;right:${Math.max(12, Math.round(window.innerWidth - rect.right))}px;
    width:min(380px,94vw);max-height:72vh;display:flex;flex-direction:column;z-index:1200;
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
  anchorBtn.setAttribute("aria-expanded", "true");
  notifyPopoverOpen(panelEl, anchorBtn);

  panelEl.querySelectorAll(".js-msg-tab").forEach((b) => b.addEventListener("click", () => {
    activeFilter = b.dataset.tab || "all";
    panelEl.querySelectorAll(".js-msg-tab").forEach((x) => {
      x.classList.toggle("qs-btn--soft", x.dataset.tab === activeFilter);
      x.classList.toggle("qs-btn--ghost", x.dataset.tab !== activeFilter);
    });
    renderPanelBody();
  }));

  panelEl.querySelector("#qs-msg-pop-readall")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/messages/read", { method: "POST", body: JSON.stringify({ all: true }) });
      updateBadge(res?.unread?.total || 0);
      showToast("已全部标记为已读", "ok");
      renderPanelBody();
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
      apiRequest("/api/messages/read", { method: "POST", body: JSON.stringify({ ids: [mid] }), silent: true })
        .then((r) => updateBadge(r?.unread?.total || 0))
        .catch(() => {});
    }
    closePanel();
    location.hash = route.startsWith("#") ? route : `#${route}`;
  });

  renderPanelBody();
};

/** 同步顶栏铃铛按钮显隐与未读红点，并启动 30 秒静默轮询 */
export const syncTopMessageBell = (siteInfo = null) => {
  if (siteInfo) latestSiteInfo = siteInfo;
  const btn = document.getElementById("top-msg-btn");
  if (!btn) return;
  const user = getCloudUser();
  btn.hidden = !user;
  if (!user) {
    closePanel();
    updateBadge(0);
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    return;
  }

  if (!bound) {
    bound = true;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openPanel(btn);
    });
    document.addEventListener("click", (e) => {
      if (panelEl && !panelEl.contains(e.target) && !btn.contains(e.target)) closePanel();
    });
    document.addEventListener("keydown", (e) => {
      if (panelEl && e.key === "Escape") closePanel();
    });
    onOtherPopoverOpen(() => panelEl, () => { if (panelEl) closePanel(); });
  }

  refreshUnreadBadge();
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      if (!document.hidden && getCloudUser()) refreshUnreadBadge();
    }, 30_000);
  }
};
