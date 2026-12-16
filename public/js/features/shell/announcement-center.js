import { apiRequest, escapeHtml, getCloudUser } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { sessionGet, sessionSet, storageGetJson, storageRemove, storageSetJson } from "../../core/storage.js";
import { createModalBackdrop } from "../../ui/dialog.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";

export const ANNOUNCEMENT_PRIORITIES = Object.freeze({
  urgent: { key: "urgent", label: "紧急", pillCls: "qs-tag--bad", barCls: "is-urgent", hint: "警示红 · 顶栏常驻不可关闭 · 首次访问强弹窗" },
  important: { key: "important", label: "重要", pillCls: "sys-tag-post", barCls: "is-important", hint: "品牌高亮 · 适合网站重构上线、重大更新与规则发布" },
  warn: { key: "warn", label: "提醒", pillCls: "qs-tag--warn", barCls: "is-warn", hint: "琥珀暖黄 · 适合考前提醒、维护预告与截止通知" },
  info: { key: "info", label: "普通", pillCls: "", barCls: "is-info", hint: "柔和浅底 · 适合题库上新与日常共学提示" }
});

export const AUDIENCE_LABELS = Object.freeze({
  all: "全站可见",
  logged_in: "仅登录学员",
  orgs: "指定组织",
  admin: "仅超管"
});

export const ACTION_ROUTE_OPTIONS = Object.freeze([
  { value: "", label: "不配置跳转按钮" },
  { value: "#banks", label: "题库中心 (#banks)" },
  { value: "#practice", label: "在线刷题 (#practice)" },
  { value: "#exams", label: "在线考试 (#exams)" },
  { value: "#search", label: "搜题中心 (#search)" },
  { value: "#stats", label: "学习中心 (#stats)" },
  { value: "#ranking", label: "排行榜 (#ranking)" },
  { value: "#account", label: "个人中心 (#account)" },
  { value: "#docs", label: "使用文档 (#docs)" },
  { value: "#about", label: "关于我们 (#about)" }
]);

const SEEN_POPUP_KEY = "qs_seen_ann_popups";
const DISMISS_BAR_KEY = "qs_dismiss_ann_bar";
const syncedCloudTokens = new Set();
const viewerStorageKey = (key, viewerId) => `${key}:${viewerId || "guest"}`;

const getMeta = (priority) => ANNOUNCEMENT_PRIORITIES[priority] || ANNOUNCEMENT_PRIORITIES.info;

const dismissToken = (item) => `${item.id}:${item.notifyVersion || 1}:${item.title}`;

export const isPopupAnnouncement = (item) => Boolean(item && (item.popup || item.priority === "urgent"));

export const announcementSeenToken = (item) => `ann:${item.id}:v${Math.max(1, Number(item.notifyVersion || 1))}`;

/** 读取当前账号的本地弹窗已读记录，并对历史无账号后缀旧键做一次性平滑迁移后清除 */
export const readViewerSeenPopups = (viewerId = getCloudUser()?.id || "") => {
  const key = viewerStorageKey(SEEN_POPUP_KEY, viewerId);
  const current = storageGetJson(key, null);
  const map = current && typeof current === "object" && !Array.isArray(current) ? { ...current } : {};
  const legacy = storageGetJson(SEEN_POPUP_KEY, null);
  if (legacy && typeof legacy === "object" && !Array.isArray(legacy)) {
    let changed = false;
    for (const [id, ver] of Object.entries(legacy)) {
      const n = Math.trunc(Number(ver) || 0);
      if (id && n > Number(map[id] || 0)) {
        map[id] = n;
        changed = true;
      }
    }
    if (changed || !current) storageSetJson(key, map);
    storageRemove(SEEN_POPUP_KEY);
  }
  return map;
};

/** 从服务端 seenUpdateIds 列表解析指定通告已确认的最高推送版本号 */
export const parseCloudSeenPopupVersion = (seenIds, annId) => {
  if (!annId || !Array.isArray(seenIds)) return 0;
  const prefix = `ann:${annId}:v`;
  let maxVer = 0;
  for (const raw of seenIds) {
    const s = String(raw || "");
    if (!s.startsWith(prefix)) continue;
    const v = Math.trunc(Number(s.slice(prefix.length)) || 0);
    if (v > maxVer) maxVer = v;
  }
  return maxVer;
};

const syncPopupTokensToCloud = (tokens, { info, viewerId }) => {
  if ((getCloudUser()?.id || "") !== viewerId) return;
  const clean = [...new Set((tokens || []).filter(Boolean))];
  if (!clean.length) return;
  if (info) {
    info.seenUpdateIds = [...new Set([...clean, ...(Array.isArray(info.seenUpdateIds) ? info.seenUpdateIds : [])])];
  }
  if (!viewerId) return;
  const pending = clean.filter((t) => !syncedCloudTokens.has(`${viewerId}:${t}`));
  if (!pending.length) return;
  pending.forEach((t) => syncedCloudTokens.add(`${viewerId}:${t}`));
  apiRequest("/api/user/updates/read", {
    method: "POST",
    body: JSON.stringify({ ids: pending }),
    silent: true
  }).catch(() => {
    pending.forEach((t) => syncedCloudTokens.delete(`${viewerId}:${t}`));
  });
};

const markPopupsSeen = (items, viewer) => {
  if ((getCloudUser()?.id || "") !== viewer.viewerId) return;
  const list = (Array.isArray(items) ? items : [items]).filter((x) => x?.id);
  if (!list.length) return;
  const key = viewerStorageKey(SEEN_POPUP_KEY, viewer.viewerId);
  const next = readViewerSeenPopups(viewer.viewerId);
  const tokens = [];
  for (const item of list) {
    const ver = Math.max(1, Number(item.notifyVersion || 1));
    next[item.id] = Math.max(Number(next[item.id] || 0), ver);
    tokens.push(announcementSeenToken(item));
  }
  storageSetJson(key, next);
  syncPopupTokensToCloud(tokens, viewer);
};

const isPopupSeen = (item, viewer) => {
  if (!item?.id) return true;
  const ver = Math.max(1, Number(item.notifyVersion || 1));
  const key = viewerStorageKey(SEEN_POPUP_KEY, viewer.viewerId);
  const localSeen = readViewerSeenPopups(viewer.viewerId);
  const rawLocal = localSeen[item.id];
  if (rawLocal === -ver) return false;
  const localVer = Number(rawLocal || 0);
  const cloudVer = parseCloudSeenPopupVersion(viewer.info?.seenUpdateIds, item.id);
  if (cloudVer >= ver) {
    if (localVer < cloudVer) storageSetJson(key, { ...localSeen, [item.id]: cloudVer });
    return true;
  }
  if (localVer >= ver) {
    syncPopupTokensToCloud([`ann:${item.id}:v${localVer}`], viewer);
    return true;
  }
  return false;
};

/** 供消息中心读取单条公告已读状态 */
export const isAnnouncementRead = (item, info = null) =>
  isPopupSeen(item, { info, viewerId: getCloudUser()?.id || "" });

/** 供消息中心切换单条公告的已读 / 未读状态，并实时刷新顶部公告栏 */
export const setAnnouncementReadState = (item, read = true, info = null) => {
  if (!item?.id) return;
  const viewerId = getCloudUser()?.id || "";
  const viewer = { info, viewerId };
  const key = viewerStorageKey(SEEN_POPUP_KEY, viewerId);
  const ver = Math.max(1, Number(item.notifyVersion || 1));
  if (read) {
    markPopupsSeen(item, viewer);
  } else {
    const next = readViewerSeenPopups(viewerId);
    next[item.id] = -ver;
    storageSetJson(key, next);
  }
  if (info) renderAnnouncementBar(info);
};

/** 供消息中心将全部公告标记为已读并立即收起顶部公告栏 */
export const markAllAnnouncementsRead = (items = [], info = null) => {
  const list = Array.isArray(items) ? items.filter((x) => x?.id) : [];
  if (!list.length) return;
  markPopupsSeen(list, { info, viewerId: getCloudUser()?.id || "" });
  if (info) renderAnnouncementBar(info);
};

const navigateSafeHash = (route) => {
  if (!route || !route.startsWith("#")) return;
  if (location.hash !== route) location.hash = route;
};

const renderAnnBodyHtml = (item) => {
  const raw = String(item.content || "").trim();
  if (!raw) return '<p class="muted-text" style="margin:0;font-size:0.84rem;">暂无更多正文详情。</p>';
  return `<div class="ann-md-body">${renderRichMarkdown(raw)}</div>`;
};

const renderAudiencePill = (item) => {
  if (!item.audience || item.audience === "all") return "";
  return `<span class="qs-tag">${escapeHtml(AUDIENCE_LABELS[item.audience] || item.audience)}</span>`;
};

let closeActiveAnnPopup = null;
let closeActiveAnnCenter = null;

/** 弹出单条重要/紧急通告强提醒弹窗（同时复用于后台「预览弹窗」） */
export const openAnnouncementPopupModal = (item, { isPreview = false, totalCount = 1, onAck, onOpenAll } = {}) => {
  if (!item) return;
  if (closeActiveAnnPopup) closeActiveAnnPopup();
  else document.querySelector(".js-ann-popup-modal")?.remove();
  const meta = getMeta(item.priority);
  const timeText = item.updatedAt ? formatShanghaiDateTime(item.updatedAt).slice(0, 16) : "";
  const ac = new AbortController();
  const { backdrop, close } = createModalBackdrop({
    className: "js-ann-popup-modal",
    html: `
    <div class="modal-card modal-shell ann-popup-card ${meta.barCls}" style="max-width:560px;">
      <div class="modal-head ann-popup-head">
        <div class="row-gap" style="gap:8px;min-width:0;flex-wrap:wrap;">
          <span class="qs-tag ${meta.pillCls}">${escapeHtml(meta.label)}通告</span>
          ${renderAudiencePill(item)}
          ${isPreview ? '<span class="qs-tag qs-tag--warn">预览效果</span>' : ""}
          ${timeText ? `<span class="muted-text" style="font-size:0.74rem;">${escapeHtml(timeText)}</span>` : ""}
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-ann-close>关闭</button>
      </div>
      <div class="modal-body stack-form" style="gap:10px;">
        <h3 style="margin:0;font-size:1.05rem;line-height:1.45;">${escapeHtml(item.title)}</h3>
        ${renderAnnBodyHtml(item)}
      </div>
      <div class="modal-foot" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div class="row-gap" style="gap:6px;">
          ${totalCount > 1 && onOpenAll ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="ann-pop-all">查看全部通告 (${totalCount})</button>` : ""}
        </div>
        <div class="row-gap" style="gap:6px;">
          ${item.actionRoute ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" id="ann-pop-cta">${escapeHtml(item.actionLabel || "立即查看")} →</button>` : ""}
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" id="ann-pop-ack">${isPreview ? "结束预览" : "我已知晓"}</button>
        </div>
      </div>
    </div>
  `,
    onClose: () => {
      if (closeActiveAnnPopup === close) closeActiveAnnPopup = null;
      ac.abort();
      if (!isPreview) onAck?.(item);
    }
  });
  closeActiveAnnPopup = close;
  backdrop.querySelectorAll("[data-ann-close]").forEach((b) => b.addEventListener("click", close, { signal: ac.signal }));
  backdrop.querySelector("#ann-pop-ack")?.addEventListener("click", close, { signal: ac.signal });
  backdrop.querySelector("#ann-pop-cta")?.addEventListener("click", () => {
    const route = item.actionRoute;
    close();
    if (!isPreview) navigateSafeHash(route);
  }, { signal: ac.signal });
  backdrop.querySelector("#ann-pop-all")?.addEventListener("click", () => {
    close();
    onOpenAll?.();
  }, { signal: ac.signal });
};

/** 站点通告中心弹窗：按 4 级优先级展示当前全部生效通告及详细正文 */
export const openAnnouncementCenterModal = (items = [], { activeId = "", info = null, viewerId = getCloudUser()?.id || "" } = {}) => {
  if (!items.length) return;
  markPopupsSeen(items.filter((x) => x.popup || x.priority === "urgent"), { info, viewerId });
  if (closeActiveAnnCenter) closeActiveAnnCenter();
  else document.querySelector(".js-ann-center-modal")?.remove();
  const ac = new AbortController();
  const { backdrop, close } = createModalBackdrop({
    className: "js-ann-center-modal",
    html: `
    <div class="modal-card modal-shell" style="max-width:780px;">
      <div class="modal-head">
        <div class="row-gap" style="gap:8px;">
          <h3 style="margin:0;">站点通告中心</h3>
          <span class="qs-tag">${items.length} 条生效中</span>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-ann-close>关闭</button>
      </div>
      <div class="modal-body stack-form" style="gap:10px;max-height:70vh;overflow-y:auto;">
        ${items.map((item) => {
          const meta = getMeta(item.priority);
          const timeText = item.updatedAt ? formatShanghaiDateTime(item.updatedAt).slice(0, 16) : "";
          const highlight = activeId && item.id === activeId ? "is-highlight" : "";
          return `
            <article class="ann-center-item ${meta.barCls} ${highlight}">
              <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
                <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                  <span class="qs-tag ${meta.pillCls}">${escapeHtml(meta.label)}</span>
                  <strong style="font-size:0.9rem;">${escapeHtml(item.title)}</strong>
                  ${renderAudiencePill(item)}
                </div>
                ${timeText ? `<span class="muted-text" style="font-size:0.73rem;">${escapeHtml(timeText)}</span>` : ""}
              </div>
              ${item.content ? `<div style="margin-top:8px;">${renderAnnBodyHtml(item)}</div>` : ""}
              ${item.actionRoute ? `
                <div class="row-gap" style="justify-content:flex-end;margin-top:8px;">
                  <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-ann-go" data-route="${escapeHtml(item.actionRoute)}">${escapeHtml(item.actionLabel || "前往查看")} →</button>
                </div>
              ` : ""}
            </article>
          `;
        }).join("")}
      </div>
      <div class="modal-foot" style="justify-content:flex-end;">
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-ann-close>关闭</button>
      </div>
    </div>
  `,
    onClose: () => {
      if (closeActiveAnnCenter === close) closeActiveAnnCenter = null;
      ac.abort();
    }
  });
  closeActiveAnnCenter = close;
  backdrop.querySelectorAll("[data-ann-close]").forEach((b) => b.addEventListener("click", close, { signal: ac.signal }));
  backdrop.querySelectorAll(".js-ann-go").forEach((b) => b.addEventListener("click", () => {
    const r = b.dataset.route;
    close();
    navigateSafeHash(r);
  }, { signal: ac.signal }));
};

const maybeAutoPopup = (items, viewer) => {
  const { info } = viewer;
  if (!items.length || info?.needsSetup) return;
  if (document.body.classList.contains("exam-immersive-mode")
    || document.body.classList.contains("focus-mode")
    || document.body.classList.contains("immersive-mode")) return;
  if (document.querySelector(".modal-backdrop:not([hidden]):not(.modal-closing)")) return;
  const target = items.find((x) => (x.popup || x.priority === "urgent") && !isPopupSeen(x, viewer));
  if (!target) return;
  openAnnouncementPopupModal(target, {
    totalCount: items.length,
    onAck: (item) => {
      markPopupsSeen(item, viewer);
      renderAnnouncementBar(viewer.info);
    },
    onOpenAll: () => openAnnouncementCenterModal(items, viewer)
  });
};

/** 渲染顶部 5 层优先级通告栏（系统维护/只读 > 紧急 > 重要 > 提醒 > 普通）并按需触发首次强弹窗 */
export const renderAnnouncementBar = (info, { isAdmin = false } = {}) => {
  const bar = document.getElementById("site-announcement-bar");
  const barText = document.getElementById("site-announcement-text");
  const barClose = document.getElementById("site-announcement-close");
  if (!bar || !barText) return;
  const viewer = { info, viewerId: getCloudUser()?.id || "" };
  const dismissKey = viewerStorageKey(DISMISS_BAR_KEY, viewer.viewerId);

  const maint = info?.securityPublic?.maintenance || {};
  if (maint.enabled && !isAdmin) {
    if (!bar.hidden) animateOutAndHide(bar, { timeoutMs: 120, onDone: () => { if (bar.hidden) { bar.classList.remove("is-urgent", "is-important", "is-warn", "is-info"); barText.innerHTML = ""; } } });
    return;
  }
  const maintMsg = maint.enabled
    ? `停服维护中：${maint.title || "系统正在升级维护"}${maint.eta ? `（预计恢复 ${maint.eta}）` : ""} · 当前仅超管可访问`
    : (maint.readonly ? `只读保护模式：当前暂不允许修改或提交${isAdmin ? "（管理员不受限制）" : ""}` : "");

  const items = Array.isArray(info?.announcements) ? info.announcements : [];
  const clearToneClasses = () => bar.classList.remove("is-urgent", "is-important", "is-warn", "is-info");

  if (maintMsg) {
    clearToneClasses();
    bar.classList.add(maint.enabled ? "is-urgent" : "is-warn");
    barText.innerHTML = `
      <span class="ann-bar-main">
        <span class="ann-bar-pill">${maint.enabled ? "停服维护" : "只读保护"}</span>
        <span class="ann-bar-txt">${escapeHtml(maintMsg)}</span>
        ${isAdmin ? '<button type="button" class="ann-bar-link" data-route="system">管理服务状态 →</button>' : ""}
        ${items.length ? `<button type="button" class="ann-bar-link" id="ann-bar-more">站点通告 (${items.length})</button>` : ""}
      </span>
    `;
    showAnimated(bar);
    if (barClose) barClose.hidden = true;
    barText.querySelector("#ann-bar-more")?.addEventListener("click", () => openAnnouncementCenterModal(items, viewer));
    return;
  }

  const unreadItems = items.filter((x) => !isPopupSeen(x, viewer));
  const top = unreadItems[0] || null;
  if (!top) {
    if (bar.hidden) {
      clearToneClasses();
      barText.innerHTML = "";
    } else {
      animateOutAndHide(bar, { timeoutMs: 120, onDone: () => { if (bar.hidden) { clearToneClasses(); barText.innerHTML = ""; } } });
    }
    return;
  }

  const meta = getMeta(top.priority);
  const token = dismissToken(top);
  const dismissed = sessionGet(dismissKey) === token;
  const hasDetail = Boolean(top.content || top.actionRoute);

  clearToneClasses();
  bar.classList.add(meta.barCls);
  barText.innerHTML = `
    <span class="ann-bar-main">
      ${top.pinned ? '<span class="ann-bar-pill">置顶</span>' : ""}
      <span class="ann-bar-pill">${escapeHtml(meta.label)}</span>
      <span class="ann-bar-txt ${hasDetail || items.length > 1 ? "is-clickable" : ""}" id="ann-bar-title">${escapeHtml(top.title)}</span>
      ${top.actionRoute && !top.content ? `<button type="button" class="ann-bar-link" id="ann-bar-cta">${escapeHtml(top.actionLabel || "前往")} →</button>` : ""}
      ${hasDetail ? '<button type="button" class="ann-bar-link" id="ann-bar-detail">查看详情</button>' : ""}
      ${unreadItems.length > 1 ? `<button type="button" class="ann-bar-link" id="ann-bar-more">未读 ${unreadItems.length} 条</button>` : (items.length > 1 ? `<button type="button" class="ann-bar-link" id="ann-bar-more">全部 ${items.length} 条</button>` : "")}
    </span>
  `;
  if (dismissed) animateOutAndHide(bar, { timeoutMs: 120 });
  else showAnimated(bar);
  if (barClose) {
    barClose.hidden = false;
    barClose.onclick = () => {
      markPopupsSeen(top, viewer);
      sessionSet(dismissKey, token);
      renderAnnouncementBar(info, { isAdmin });
    };
  }
  const openTopDetail = () => {
    if (hasDetail) {
      openAnnouncementPopupModal(top, {
        totalCount: items.length,
        onAck: (item) => {
          markPopupsSeen(item, viewer);
          sessionSet(dismissKey, dismissToken(item));
          renderAnnouncementBar(info, { isAdmin });
        },
        onOpenAll: () => openAnnouncementCenterModal(items, viewer)
      });
    } else if (items.length > 1) {
      openAnnouncementCenterModal(items, { ...viewer, activeId: top.id });
    }
  };
  if (hasDetail || items.length > 1) barText.querySelector("#ann-bar-title")?.addEventListener("click", openTopDetail);
  barText.querySelector("#ann-bar-detail")?.addEventListener("click", openTopDetail);
  barText.querySelector("#ann-bar-more")?.addEventListener("click", () => openAnnouncementCenterModal(items, { ...viewer, activeId: top.id }));
  barText.querySelector("#ann-bar-cta")?.addEventListener("click", () => navigateSafeHash(top.actionRoute));

  maybeAutoPopup(items, viewer);
};
