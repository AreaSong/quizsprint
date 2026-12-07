import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { sessionGet, sessionSet, storageGetJson, storageSetJson } from "../../core/storage.js";
import { renderRichMarkdown } from "../../ui/markdown.js";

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
  admin: "仅管理员"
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

const getMeta = (priority) => ANNOUNCEMENT_PRIORITIES[priority] || ANNOUNCEMENT_PRIORITIES.info;

const dismissToken = (item) => `${item.id}:${item.notifyVersion || 1}:${item.title}`;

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

/** 弹出单条重要/紧急通告强提醒弹窗（同时复用于后台「预览弹窗」） */
export const openAnnouncementPopupModal = (item, { isPreview = false, totalCount = 1, onAck, onOpenAll } = {}) => {
  if (!item) return;
  document.querySelector(".js-ann-popup-modal")?.remove();
  const meta = getMeta(item.priority);
  const timeText = item.updatedAt ? formatShanghaiDateTime(item.updatedAt).slice(0, 16) : "";
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop js-ann-popup-modal";
  backdrop.innerHTML = `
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
  `;
  document.body.appendChild(backdrop);
  const ac = new AbortController();
  const close = (ack = false) => {
    ac.abort();
    backdrop.remove();
    if (ack && !isPreview) onAck?.(item);
  };
  backdrop._closeModal = () => close(true);
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") close(true); }, { signal: ac.signal });
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(true); }, { signal: ac.signal });
  backdrop.querySelectorAll("[data-ann-close]").forEach((b) => b.addEventListener("click", () => close(true), { signal: ac.signal }));
  backdrop.querySelector("#ann-pop-ack")?.addEventListener("click", () => close(true), { signal: ac.signal });
  backdrop.querySelector("#ann-pop-cta")?.addEventListener("click", () => {
    const route = item.actionRoute;
    close(true);
    if (!isPreview) navigateSafeHash(route);
  }, { signal: ac.signal });
  backdrop.querySelector("#ann-pop-all")?.addEventListener("click", () => {
    close(true);
    onOpenAll?.();
  }, { signal: ac.signal });
};

/** 站点通告中心弹窗：按 4 级优先级展示当前全部生效通告及详细正文 */
export const openAnnouncementCenterModal = (items = [], { activeId = "" } = {}) => {
  if (!items.length) return;
  document.querySelector(".js-ann-center-modal")?.remove();
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop js-ann-center-modal";
  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:640px;">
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
  `;
  document.body.appendChild(backdrop);
  const ac = new AbortController();
  const close = () => { ac.abort(); backdrop.remove(); };
  backdrop._closeModal = close;
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); }, { signal: ac.signal });
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); }, { signal: ac.signal });
  backdrop.querySelectorAll("[data-ann-close]").forEach((b) => b.addEventListener("click", close, { signal: ac.signal }));
  backdrop.querySelectorAll(".js-ann-go").forEach((b) => b.addEventListener("click", () => {
    const r = b.dataset.route;
    close();
    navigateSafeHash(r);
  }, { signal: ac.signal }));
};

const maybeAutoPopup = (items, info) => {
  if (!items.length || info?.needsSetup) return;
  if (document.body.classList.contains("exam-immersive-mode")
    || document.body.classList.contains("focus-mode")
    || document.body.classList.contains("immersive-mode")) return;
  if (document.querySelector(".modal-backdrop") || !document.getElementById("site-modal")?.hidden) return;
  const target = items.find((x) => x.popup || x.priority === "urgent");
  if (!target) return;
  const seen = storageGetJson(SEEN_POPUP_KEY, {}) || {};
  const ver = Math.max(1, Number(target.notifyVersion || 1));
  if (Number(seen[target.id] || 0) >= ver) return;
  openAnnouncementPopupModal(target, {
    totalCount: items.length,
    onAck: (item) => {
      const next = { ...(storageGetJson(SEEN_POPUP_KEY, {}) || {}), [item.id]: Math.max(1, Number(item.notifyVersion || 1)) };
      storageSetJson(SEEN_POPUP_KEY, next);
    },
    onOpenAll: () => openAnnouncementCenterModal(items)
  });
};

/** 渲染顶部 5 层优先级通告栏（系统维护/只读 > 紧急 > 重要 > 提醒 > 普通）并按需触发首次强弹窗 */
export const renderAnnouncementBar = (info, { isAdmin = false } = {}) => {
  const bar = document.getElementById("site-announcement-bar");
  const barText = document.getElementById("site-announcement-text");
  const barClose = document.getElementById("site-announcement-close");
  if (!bar || !barText) return;

  const maint = info?.securityPublic?.maintenance || {};
  const maintMsg = maint.enabled
    ? `维护模式：${maint.message || "系统正在维护升级，请稍后再试"}${isAdmin ? "（当前为管理员视角，不受限制）" : ""}`
    : (maint.readonly ? `只读保护模式：当前暂不允许修改或提交${isAdmin ? "（管理员不受限制）" : ""}` : "");

  const items = Array.isArray(info?.announcements) ? info.announcements : [];
  bar.classList.remove("is-urgent", "is-important", "is-warn", "is-info");

  if (maintMsg) {
    bar.classList.add(maint.enabled ? "is-urgent" : "is-warn");
    barText.innerHTML = `
      <span class="ann-bar-main">
        <span class="ann-bar-pill">${maint.enabled ? "系统维护" : "只读保护"}</span>
        <span class="ann-bar-txt">${escapeHtml(maintMsg)}</span>
        ${items.length ? `<button type="button" class="ann-bar-link" id="ann-bar-more">站点通告 (${items.length})</button>` : ""}
      </span>
    `;
    bar.hidden = false;
    if (barClose) barClose.hidden = true;
    barText.querySelector("#ann-bar-more")?.addEventListener("click", () => openAnnouncementCenterModal(items));
    return;
  }

  const top = items[0];
  if (!top) {
    barText.innerHTML = "";
    bar.hidden = true;
    return;
  }

  const meta = getMeta(top.priority);
  const pinned = Boolean(top.pinned || top.priority === "urgent");
  const token = dismissToken(top);
  const dismissed = !pinned && sessionGet(DISMISS_BAR_KEY) === token;
  const hasDetail = Boolean(top.content || top.actionRoute);

  bar.classList.add(meta.barCls);
  barText.innerHTML = `
    <span class="ann-bar-main">
      <span class="ann-bar-pill">${escapeHtml(meta.label)}</span>
      <span class="ann-bar-txt ${hasDetail || items.length > 1 ? "is-clickable" : ""}" id="ann-bar-title">${escapeHtml(top.title)}</span>
      ${top.actionRoute && !top.content ? `<button type="button" class="ann-bar-link" id="ann-bar-cta">${escapeHtml(top.actionLabel || "前往")} →</button>` : ""}
      ${hasDetail ? '<button type="button" class="ann-bar-link" id="ann-bar-detail">查看详情</button>' : ""}
      ${items.length > 1 ? `<button type="button" class="ann-bar-link" id="ann-bar-more">全部 ${items.length} 条</button>` : ""}
    </span>
  `;
  bar.hidden = dismissed;
  if (barClose) {
    barClose.hidden = pinned;
    barClose.onclick = () => {
      sessionSet(DISMISS_BAR_KEY, token);
      bar.hidden = true;
    };
  }
  const openTopDetail = () => {
    if (hasDetail) openAnnouncementPopupModal(top, { totalCount: items.length, onOpenAll: () => openAnnouncementCenterModal(items) });
    else if (items.length > 1) openAnnouncementCenterModal(items, { activeId: top.id });
  };
  if (hasDetail || items.length > 1) barText.querySelector("#ann-bar-title")?.addEventListener("click", openTopDetail);
  barText.querySelector("#ann-bar-detail")?.addEventListener("click", openTopDetail);
  barText.querySelector("#ann-bar-more")?.addEventListener("click", () => openAnnouncementCenterModal(items, { activeId: top.id }));
  barText.querySelector("#ann-bar-cta")?.addEventListener("click", () => navigateSafeHash(top.actionRoute));

  maybeAutoPopup(items, info);
};
