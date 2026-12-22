import { apiRequest, escapeHtml, getGlobalSettings } from "../../api.js";
import { storageGetJson, storageSetJson } from "../../core/storage.js";
import { bindModalBackdropClose, openStaticModal } from "../../ui/dialog.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { mergeUnreadUpdates } from "./project-updates.js";

/** 将更新记录时间格式化为东八区 YYYY-MM-DD HH:mm:ss */
export const formatUpdateDateTime = (item) => {
  const raw = item?.createdAt || item?.date || "";
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(raw))) return String(raw);
  return formatShanghaiDateTime(raw) || String(item?.date || raw);
};

const localKeyFor = (user) => `qs_seen_updates_${user?.id || "guest"}`;

const readLocalSeen = (user) => {
  const arr = storageGetJson(localKeyFor(user), []);
  return Array.isArray(arr) ? arr : [];
};

const writeLocalSeen = (user, ids) => {
  const prev = readLocalSeen(user);
  const merged = [...new Set([...ids, ...prev])].slice(0, 120);
  storageSetJson(localKeyFor(user), merged);
  return merged;
};

/** 过滤出当前账号尚未阅读的项目更新和题库动态 */
export const getUnreadUpdates = (siteInfo, user) => mergeUnreadUpdates(
  siteInfo?.contentUpdates,
  siteInfo?.changelog,
  [...(Array.isArray(siteInfo?.seenUpdateIds) ? siteInfo.seenUpdateIds : []), ...readLocalSeen(user)]
);

const renderUpdateCard = (item) => `
  <article class="upd-card">
    <div class="upd-card-top">
      <span class="badge ${item.kind === "project" ? "project" : "ok"}">${escapeHtml(item.category || (item.kind === "project" ? "项目" : "题目"))}</span>
      <span class="upd-time">${escapeHtml(formatUpdateDateTime(item))}</span>
    </div>
    <div class="upd-title">${escapeHtml(item.title || "")}</div>
  </article>
`;

const renderUpdateGroup = (kind, title, hint, items) => {
  if (!items.length) return "";
  return `
    <section class="upd-pane is-${kind}">
      <div class="upd-pane-head">
        <div>
          <div class="upd-kicker">${escapeHtml(title)}</div>
          <div class="upd-hint">${escapeHtml(hint)}</div>
        </div>
        <span class="badge ${kind === "project" ? "project" : "ok"}">${items.length}</span>
      </div>
      <div class="upd-list">${items.map(renderUpdateCard).join("")}</div>
    </section>
  `;
};

let cachedSiteInfo = null;
let cachedUser = null;

const canShowUpdatesFor = (siteInfo, user) => {
  if (!siteInfo || siteInfo.needsSetup || user?.mustChangePassword) return false;
  if (siteInfo.siteConfig?.allowGuestBrowse === false && !user) return false;
  return true;
};

/** 同步页脚版本号按钮与更新日志入口上的未读红点 */
export const syncUpdateRedDots = (siteInfo = cachedSiteInfo, user = cachedUser) => {
  if (siteInfo) cachedSiteInfo = siteInfo;
  if (user !== undefined) cachedUser = user;
  const dotEnabled = Boolean(getGlobalSettings().showUpdateDot);
  const count = dotEnabled && canShowUpdatesFor(cachedSiteInfo, cachedUser)
    ? getUnreadUpdates(cachedSiteInfo, cachedUser).length
    : 0;
  const hasUnread = count > 0;
  const tip = hasUnread ? `有 ${count} 条新更新，点击查看` : "查看版本与更新日志";
  document.querySelectorAll("#app-version-btn, .js-open-changelog, #about-open-log").forEach((el) => {
    el.classList.toggle("has-unread-dot", hasUnread);
    if (el.id === "app-version-btn") el.title = tip;
  });
  return count;
};

const commitUpdatesRead = async (siteInfo, user, ids) => {
  if (!ids.length) return;
  writeLocalSeen(user, ids);
  if (siteInfo) {
    siteInfo.seenUpdateIds = [...new Set([...ids, ...(siteInfo.seenUpdateIds || [])])];
  }
  syncUpdateRedDots(siteInfo, user);
  if (user?.id) {
    await apiRequest("/api/user/updates/read", {
      method: "POST",
      body: JSON.stringify({ ids })
    }).catch(() => {});
  }
};

/** 将当前所有未读更新标记为已读并消除红点 */
export const markAllUpdatesRead = (siteInfo, user) => {
  if (!canShowUpdatesFor(siteInfo, user)) return Promise.resolve();
  const ids = getUnreadUpdates(siteInfo, user).map((item) => item.id);
  return commitUpdatesRead(siteInfo, user, ids);
};

const renderUnreadModal = (unread, project, content) => `
  <div class="modal-card modal-shell" style="max-width:560px;">
    <div class="modal-head">
      <div class="row-gap" style="gap:8px;">
        <h3 style="margin:0;">最新更新公告</h3>
        <span class="badge ok">${unread.length} 条未读</span>
      </div>
      <button type="button" id="un-later-top" class="btn ghost tiny" data-modal-close>稍后查看</button>
    </div>
    <div class="modal-body" style="font-size:0.8125rem;line-height:1.6;">
      <p class="muted-text" style="margin:0 0 10px;">蓝色是项目更新，绿色是题目更新。点「我知道了」后不再重复提示，只对你本人生效。</p>
      <div class="upd-stack">
        ${renderUpdateGroup("project", "项目更新", "功能、修复和版本变化", project)}
        ${renderUpdateGroup("question", "题目更新", "新题、题库和考试", content)}
      </div>
    </div>
    <div class="modal-foot" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <button type="button" id="un-open-all" class="btn ghost tiny">查看完整更新日志</button>
      <div class="row-gap" style="gap:8px;">
        <button type="button" id="un-later" class="btn ghost tiny">稍后提醒</button>
        <button type="button" id="un-ack" class="btn primary tiny">我知道了（不再提示）</button>
      </div>
    </div>
  </div>
`;

const bindUnreadModal = (modal, siteInfo, user, ids, onOpenChangelog) => {
  const closeModal = bindModalBackdropClose(modal, () => { modal.hidden = true; });
  const acknowledge = async () => {
    closeModal();
    await commitUpdatesRead(siteInfo, user, ids);
  };
  modal.querySelector("#un-later-top").addEventListener("click", closeModal);
  modal.querySelector("#un-later").addEventListener("click", closeModal);
  modal.querySelector("#un-ack").addEventListener("click", acknowledge);
  modal.querySelector("#un-open-all").addEventListener("click", async () => {
    await acknowledge();
    onOpenChangelog?.();
  });
};

/** 同步未读红点；仅当用户开启「自动弹出更新提示」且存在未读更新时自动弹出公告 */
export const maybeShowUnreadUpdatesModal = (siteInfo, user, { onOpenChangelog } = {}) => {
  syncUpdateRedDots(siteInfo, user);
  if (!canShowUpdatesFor(siteInfo, user)) return false;
  if (!getGlobalSettings().autoPopupUpdates) return false;
  const modal = document.getElementById("site-modal");
  if (!modal || (!modal.hidden && !modal.classList.contains("modal-closing"))) return false;
  const unread = getUnreadUpdates(siteInfo, user);
  if (!unread.length) return false;
  const project = unread.filter((item) => item.kind === "project");
  const content = unread.filter((item) => item.kind !== "project");
  openStaticModal(modal);
  modal.innerHTML = renderUnreadModal(unread, project, content);
  bindUnreadModal(modal, siteInfo, user, unread.map((item) => item.id), onOpenChangelog);
  return true;
};
