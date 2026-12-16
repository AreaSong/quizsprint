import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { mountViewScope } from "../../core/view-host.js";
import {
  ANNOUNCEMENT_PRIORITIES,
  isAnnouncementRead,
  markAllAnnouncementsRead,
  setAnnouncementReadState
} from "../../features/shell/announcement-center.js";
import { refreshUnreadBadge } from "../../features/shell/message-popover.js";
import { openFormDialog } from "../../ui/dialog.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";

const fmtTime = (ts) => (formatShanghaiDateTime(ts) || String(ts || "")).slice(5, 16) || "";
const PRIO_WEIGHT = { urgent: 4, important: 3, warn: 2, info: 1 };
const PRIO_BORDER = { urgent: "var(--bad,#ef4444)", important: "var(--accent)", warn: "var(--warn,#f59e0b)", info: "var(--line-strong,var(--line))" };
const getPrioMeta = (p) => ANNOUNCEMENT_PRIORITIES[p] || ANNOUNCEMENT_PRIORITIES.info;
const sortByPriority = (list) => [...list].sort((a, b) => {
  const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
  if (pinDiff) return pinDiff;
  const pDiff = (PRIO_WEIGHT[b.priority] || 1) - (PRIO_WEIGHT[a.priority] || 1);
  if (pDiff) return pDiff;
  return String(b.updatedAt || b.createdAt || "").localeCompare(String(a.updatedAt || a.createdAt || ""));
});

const openNewDmModal = async (onPickPeer) => {
  const form = await openFormDialog({
    title: "搜索并发起站内私信",
    fields: [{ name: "q", label: "输入同学或老师姓名 / 账号关键词（留空列出同组织成员）", placeholder: "如：张三" }],
    submitText: "查找联系人"
  });
  if (!form) return;
  try {
    const res = await apiRequest(`/api/messages/peers?q=${encodeURIComponent(form.q || "")}`, { fresh: true });
    const peers = res.peers || [];
    if (!peers.length) return showToast("未找到可私信的联系人（可能受站点私信范围限制）", "bad");
    const pick = await openFormDialog({
      title: `选择聊天对象（共 ${peers.length} 人）`,
      fields: [{
        name: "peerId",
        label: "联系人",
        type: "select",
        value: peers[0].id,
        options: peers.map((p) => ({ value: p.id, label: `${p.nickname} (${p.username})${p.role === "admin" ? " · 管理员" : ""}` }))
      }],
      submitText: "开始私信"
    });
    if (pick?.peerId) onPickPeer(pick.peerId);
  } catch (err) { showToast(err.message, "bad"); }
};

const openAdminSendModal = async ({ isSuperAdmin, onSent }) => {
  const fields = [
    {
      name: "targetType",
      label: "发送范围",
      type: "select",
      value: isSuperAdmin ? "all" : "orgs",
      options: isSuperAdmin
        ? [{ value: "all", label: "全站全体学员" }, { value: "orgs", label: "指定组织/班级（填组织 ID）" }]
        : [{ value: "orgs", label: "管辖组织/班级（填组织 ID）" }]
    },
    {
      name: "priority",
      label: "通知优先级",
      type: "select",
      value: "info",
      options: [
        { value: "info", label: "普通通知" },
        { value: "warn", label: "提醒（琥珀黄）" },
        { value: "important", label: "重要（品牌高亮）" },
        { value: "urgent", label: "紧急（警示红）" }
      ]
    },
    { name: "title", label: "通知标题", placeholder: "如：本周实验课调整通知", required: true },
    { name: "content", label: "通知正文", type: "textarea", rows: 4, required: true },
    { name: "actionRoute", label: "可选直达页面（如 #exams / #banks / #learning）", placeholder: "留空不带跳转" }
  ];
  const form = await openFormDialog({ title: "管理员发送站内通知", fields, submitText: "立即发送" });
  if (!form) return;
  try {
    let targetOrgIds = [];
    if (form.targetType === "orgs") {
      const orgRes = await apiRequest("/api/admin/orgs", { fresh: true });
      const units = (orgRes.units || []).filter((u) => isSuperAdmin || u.inScope);
      if (!units.length) return showToast("暂无可选目标组织", "bad");
      const pick = await openFormDialog({
        title: "选择接收组织或班级",
        fields: [{
          name: "orgId",
          label: "目标组织（自动覆盖其下属班级）",
          type: "select",
          value: units[0].id,
          options: units.map((u) => ({ value: u.id, label: u.pathLabel || u.name }))
        }],
        submitText: "确认发送"
      });
      if (!pick?.orgId) return;
      targetOrgIds = [pick.orgId];
    }
    const res = await apiRequest("/api/admin/messages/send", {
      method: "POST",
      body: JSON.stringify({
        targetType: form.targetType,
        targetOrgIds,
        title: form.title.trim(),
        content: form.content.trim(),
        priority: form.priority || "info",
        actionRoute: form.actionRoute?.trim() || ""
      })
    });
    showToast(`已成功向 ${res.sentCount} 位学员发送站内通知`, "ok");
    onSent?.();
  } catch (err) { showToast(err.message, "bad"); }
};

/** 独立全页站内消息中心（#messages）：左侧频道与私信会话 + 右侧消息流/聊天框 */
export const renderMessagesView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("messages");
  const user = getCloudUser();
  if (!user) {
    container.innerHTML = renderPaneHtml({
      bodyHtml: renderEmptyStateHtml({
        icon: "bell",
        title: "登录后查看站内消息",
        desc: "登录后即可接收系统提醒、老师通知、站点公告并与同学站内私信。",
        actionHtml: '<button type="button" id="msg-go-login" class="qs-btn qs-btn--primary qs-btn--sm">立即登录</button>'
      })
    });
    container.querySelector("#msg-go-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.(), { signal });
    return;
  }

  const canAdminSend = Boolean(ctx.isAdmin || ctx.canAccessAdmin);
  const announcements = sortByPriority(Array.isArray(ctx.siteInfo?.announcements) ? ctx.siteInfo.announcements : []);
  let mode = ctx.routeParams?.peer ? "dm" : (ctx.routeParams?.tab === "ann" ? "ann" : "notify");
  let activePeerId = ctx.routeParams?.peer || "";
  let inbox = [];
  let convs = [];
  let thread = { items: [], peer: null, blockedByMe: false };
  let allowStudentDm = true;
  let dmPollTimer = null;

  onCleanup(() => { if (dmPollTimer) clearInterval(dmPollTimer); });

  const loadSidebarData = async () => {
    const [mRes, cRes] = await Promise.all([
      apiRequest("/api/messages?kind=notify&limit=80", { fresh: true, signal }),
      apiRequest("/api/messages/conversations", { fresh: true, signal })
    ]);
    if (signal.aborted) return;
    inbox = mRes.items || [];
    convs = cRes.conversations || [];
    allowStudentDm = Boolean(cRes.allowStudentDm);
    refreshUnreadBadge();
  };

  const loadThread = async (peerId, silent = false) => {
    if (!peerId) return;
    const res = await apiRequest(`/api/messages/thread/${encodeURIComponent(peerId)}`, { fresh: true, silent, signal });
    if (signal.aborted) return;
    thread = { items: res.items || [], peer: res.peer || null, blockedByMe: Boolean(res.blockedByMe) };
    refreshUnreadBadge();
  };

  const startDmPolling = () => {
    if (dmPollTimer) clearInterval(dmPollTimer);
    if (mode !== "dm" || !activePeerId) return;
    dmPollTimer = setInterval(async () => {
      if (signal.aborted || document.hidden || mode !== "dm" || !activePeerId) return;
      try {
        const prevLen = thread.items.length;
        await loadThread(activePeerId, true);
        if (!signal.aborted && thread.items.length !== prevLen) renderRight();
      } catch { /* ignore */ }
    }, 4500);
  };

  const renderLeft = () => {
    const side = container.querySelector("#msg-side-list");
    if (!side) return;
    const unreadNotify = inbox.filter((m) => !m.isRead).length;
    side.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:12px;">
        <button type="button" class="qs-btn qs-btn--sm js-msg-nav ${mode === "notify" ? "qs-btn--soft" : "qs-btn--ghost"}" data-mode="notify" style="justify-content:space-between;">
          <span>系统与老师通知</span>${unreadNotify ? `<span class="qs-tag qs-tag--warn">${unreadNotify}</span>` : ""}
        </button>
        <button type="button" class="qs-btn qs-btn--sm js-msg-nav ${mode === "ann" ? "qs-btn--soft" : "qs-btn--ghost"}" data-mode="ann" style="justify-content:space-between;">
          <span>公告与版本动态</span>${announcements.length ? `<span class="qs-tag">${announcements.length}</span>` : ""}
        </button>
      </div>
      <div class="row-gap" style="justify-content:space-between;margin:8px 0 6px;">
        <span class="muted-text" style="font-size:0.75rem;font-weight:600;">同学私信</span>
        ${allowStudentDm ? '<button type="button" id="msg-new-dm" class="qs-btn qs-btn--ghost qs-btn--sm" style="padding:2px 6px;font-size:0.72rem;">+ 发起私信</button>' : '<span class="muted-text" style="font-size:0.7rem;">已关闭</span>'}
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;">
        ${convs.map((c) => `
          <button type="button" class="qs-btn qs-btn--sm js-msg-peer ${mode === "dm" && activePeerId === c.peerId ? "qs-btn--soft" : "qs-btn--ghost"}" data-peer="${escapeHtml(c.peerId)}" style="justify-content:space-between;text-align:left;height:auto;padding:7px 8px;">
            <span style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              <strong>${escapeHtml(c.peerName)}</strong>
              <span class="muted-text" style="display:block;font-size:0.72rem;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(c.lastContent || "")}</span>
            </span>
            ${c.unread ? `<span class="qs-tag qs-tag--warn">${c.unread}</span>` : ""}
          </button>
        `).join("") || '<div class="muted-text" style="font-size:0.76rem;padding:8px 4px;">暂无私信会话</div>'}
      </div>
    `;
  };

  const renderRight = () => {
    const head = container.querySelector("#msg-main-head");
    const body = container.querySelector("#msg-main-body");
    const foot = container.querySelector("#msg-main-foot");
    if (!head || !body || !foot) return;

    if (mode === "ann") {
      const unreadAnnCount = announcements.filter((a) => !isAnnouncementRead(a, ctx.siteInfo)).length;
      head.innerHTML = `
        <strong>站点公告与动态（${announcements.length} 条${unreadAnnCount ? ` · 未读 ${unreadAnnCount}` : " · 已全部阅读"}）</strong>
        <div class="row-gap" style="gap:6px;">
          ${unreadAnnCount ? '<button type="button" id="msg-read-all-ann" class="qs-btn qs-btn--ghost qs-btn--sm">全部标为已读</button>' : ""}
        </div>
      `;
      foot.hidden = true;
      body.innerHTML = announcements.length
        ? announcements.map((a) => {
            const pm = getPrioMeta(a.priority);
            const border = PRIO_BORDER[pm.key] || PRIO_BORDER.info;
            const read = isAnnouncementRead(a, ctx.siteInfo);
            return `
            <div class="panel" style="padding:12px 14px;margin-bottom:10px;border-left:3px solid ${border};opacity:${read ? "0.86" : "1"};">
              <div class="row-gap" style="justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
                <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                  ${a.pinned ? '<span class="qs-tag qs-tag--ok" style="font-size:0.7rem;">置顶</span>' : ""}
                  <span class="qs-tag ${pm.pillCls}" style="font-size:0.7rem;">${escapeHtml(pm.label)}</span>
                  ${read ? '<span class="qs-tag" style="font-size:0.68rem;">已读</span>' : '<span class="qs-tag qs-tag--warn" style="font-size:0.68rem;">未读</span>'}
                  <strong>${escapeHtml(a.title || "站点公告")}</strong>
                </div>
                <span class="muted-text" style="font-size:0.75rem;">${escapeHtml(fmtTime(a.updatedAt || a.createdAt))}</span>
              </div>
              <div style="font-size:0.84rem;line-height:1.65;white-space:pre-wrap;color:var(--ink-2);">${escapeHtml(a.content || "")}</div>
              <div class="row-gap" style="gap:6px;margin-top:8px;flex-wrap:wrap;">
                ${a.actionRoute ? `<button type="button" class="qs-btn qs-btn--soft qs-btn--sm js-msg-go" data-route="${escapeHtml(a.actionRoute)}">${escapeHtml(a.actionLabel || "前往查看")} →</button>` : ""}
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ann-toggle-read" data-aid="${escapeHtml(a.id)}" data-next-read="${read ? "0" : "1"}">${read ? "标为未读" : "标为已读"}</button>
              </div>
            </div>`;
          }).join("")
        : renderEmptyStateHtml({ icon: "bell", title: "暂无站点公告", desc: "站内重要公告会统一归档在这里。" });
      return;
    }

    if (mode === "dm" && activePeerId) {
      const peerName = thread.peer?.nickname || "同学";
      head.innerHTML = `
        <strong>与 ${escapeHtml(peerName)} 的私信</strong>
        <button type="button" id="msg-toggle-block" class="qs-btn qs-btn--ghost qs-btn--sm">${thread.blockedByMe ? "解除屏蔽" : "屏蔽对方"}</button>
      `;
      body.innerHTML = thread.items.length
        ? `<div style="display:flex;flex-direction:column;gap:8px;">
            ${thread.items.map((m) => {
              const mine = m.senderId === user.id;
              return `
                <div style="display:flex;flex-direction:column;align-items:${mine ? "flex-end" : "flex-start"};">
                  <div style="max-width:75%;padding:8px 12px;border-radius:12px;font-size:0.84rem;line-height:1.55;white-space:pre-wrap;word-break:break-word;background:${mine ? "var(--accent)" : "var(--surface-2)"};color:${mine ? "#fff" : "var(--ink)"};">${escapeHtml(m.content)}</div>
                  <span class="muted-text" style="font-size:0.68rem;margin-top:2px;">${escapeHtml(fmtTime(m.createdAt))}</span>
                </div>`;
            }).join("")}
          </div>`
        : '<div class="muted-text" style="padding:28px;text-align:center;">暂无聊天记录，发条消息打个招呼吧（正式考场期间自动静默）</div>';
      body.scrollTop = body.scrollHeight;
      foot.hidden = false;
      foot.innerHTML = `
        <form id="msg-dm-form" class="row-gap" style="width:100%;gap:8px;">
          <input id="msg-dm-input" type="text" maxlength="500" autocomplete="off" placeholder="输入私信内容（限 500 字，正式考试期间自动静默）…" style="flex:1;">
          <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">发送</button>
        </form>
      `;
      return;
    }

    head.innerHTML = `
      <strong>系统与老师通知（${inbox.length} 条）</strong>
      <div class="row-gap" style="gap:6px;">
        ${inbox.some((m) => !m.isRead) ? '<button type="button" id="msg-read-all-notify" class="qs-btn qs-btn--ghost qs-btn--sm">全部已读</button>' : ""}
      </div>
    `;
    foot.hidden = true;
    body.innerHTML = inbox.length
      ? [...inbox].sort((a, b) => {
          const pinDiff = (b.meta?.pinned ? 1 : 0) - (a.meta?.pinned ? 1 : 0);
          if (pinDiff) return pinDiff;
          const unreadDiff = (a.isRead ? 0 : 1) - (b.isRead ? 0 : 1);
          if (unreadDiff) return -unreadDiff;
          const pDiff = (PRIO_WEIGHT[b.meta?.priority] || 1) - (PRIO_WEIGHT[a.meta?.priority] || 1);
          if (pDiff) return pDiff;
          return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
        }).map((m) => {
          const pm = getPrioMeta(m.meta?.priority);
          const hasPrio = m.meta?.priority && m.meta.priority !== "info";
          const pinned = Boolean(m.meta?.pinned);
          const border = hasPrio ? PRIO_BORDER[pm.key] : (pinned ? "var(--ok,#16a34a)" : (m.isRead ? "var(--line)" : "var(--accent)"));
          return `
          <div class="panel" style="padding:12px 14px;margin-bottom:8px;border-left:3px solid ${border};">
            <div class="row-gap" style="justify-content:space-between;gap:8px;margin-bottom:4px;flex-wrap:wrap;">
              <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                ${pinned ? '<span class="qs-tag qs-tag--ok" style="font-size:0.7rem;">置顶</span>' : ""}
                ${hasPrio ? `<span class="qs-tag ${pm.pillCls}" style="font-size:0.7rem;">${escapeHtml(pm.label)}</span>` : ""}
                ${m.isRead ? '<span class="qs-tag" style="font-size:0.68rem;">已读</span>' : '<span class="qs-tag qs-tag--warn" style="font-size:0.68rem;">未读</span>'}
                <strong>${escapeHtml(m.title || m.senderName || "系统通知")}</strong>
              </div>
              <span class="muted-text" style="font-size:0.74rem;">${escapeHtml(m.senderName || "")} · ${escapeHtml(fmtTime(m.createdAt))}</span>
            </div>
            <div style="font-size:0.83rem;line-height:1.6;white-space:pre-wrap;color:var(--ink-2);">${escapeHtml(m.content || "")}</div>
            <div class="row-gap" style="gap:6px;margin-top:8px;flex-wrap:wrap;">
              ${m.actionRoute ? `<button type="button" class="qs-btn qs-btn--soft qs-btn--sm js-msg-go" data-mid="${escapeHtml(m.id)}" data-route="${escapeHtml(m.actionRoute)}">前往查看 →</button>` : ""}
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-msg-toggle-read" data-mid="${escapeHtml(m.id)}" data-unread="${m.isRead ? "1" : "0"}">${m.isRead ? "标为未读" : "标为已读"}</button>
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-msg-toggle-pin" data-mid="${escapeHtml(m.id)}" data-pinned="${pinned ? "0" : "1"}">${pinned ? "取消置顶" : "置顶"}</button>
              <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-msg-del" data-mid="${escapeHtml(m.id)}">删除</button>
            </div>
          </div>`;
        }).join("")
      : renderEmptyStateHtml({ icon: "bell", title: "暂无系统通知", desc: "反馈回复、阅卷出分、补考加时与老师通知都会出现在这里。" });
  };

  // 首屏数据就绪后再挂载真实双栏壳层，避免同步覆写容器导致消息页骨架屏失效与空白闪烁
  try {
    await loadSidebarData();
    if (mode === "dm" && activePeerId) await loadThread(activePeerId);
  } catch (err) {
    if (!signal.aborted) showToast(err.message || "加载消息失败", "bad");
  }
  if (signal.aborted) return;

  container.innerHTML = `
    <div class="view-frame" style="display:grid;grid-template-columns:260px 1fr;gap:12px;height:100%;min-height:0;">
      ${renderPaneHtml({
        headHtml: `<strong style="font-size:0.9rem;">消息中心</strong>${canAdminSend ? '<button type="button" id="msg-admin-send" class="qs-btn qs-btn--primary qs-btn--sm">发通知</button>' : ""}`,
        bodyId: "msg-side-list",
        bodyClass: "view-scroll"
      })}
      <section class="qs-pane" style="display:flex;flex-direction:column;min-height:0;">
        <header id="msg-main-head" class="qs-pane-head" style="justify-content:space-between;"></header>
        <div id="msg-main-body" class="qs-pane-body view-scroll" style="flex:1;min-height:0;padding:14px;"></div>
        <footer id="msg-main-foot" class="qs-pane-foot" hidden></footer>
      </section>
    </div>
  `;

  container.addEventListener("click", async (e) => {
    const nav = e.target.closest(".js-msg-nav");
    if (nav) {
      mode = nav.dataset.mode;
      activePeerId = "";
      startDmPolling();
      renderLeft();
      renderRight();
      return;
    }
    const peerBtn = e.target.closest(".js-msg-peer");
    if (peerBtn) {
      mode = "dm";
      activePeerId = peerBtn.dataset.peer;
      await loadThread(activePeerId);
      await loadSidebarData();
      renderLeft();
      renderRight();
      startDmPolling();
      return;
    }
    if (e.target.closest("#msg-new-dm")) {
      return openNewDmModal(async (pid) => {
        mode = "dm";
        activePeerId = pid;
        await loadThread(pid);
        renderLeft();
        renderRight();
        startDmPolling();
      });
    }
    if (e.target.closest("#msg-admin-send")) {
      return openAdminSendModal({
        isSuperAdmin: Boolean(ctx.isAdmin),
        onSent: async () => { await loadSidebarData(); renderLeft(); renderRight(); }
      });
    }
    if (e.target.closest("#msg-read-all-ann")) {
      markAllAnnouncementsRead(announcements, ctx.siteInfo);
      showToast("已将全部站点公告标为已读", "ok");
      renderLeft();
      renderRight();
      return;
    }
    const annToggle = e.target.closest(".js-ann-toggle-read");
    if (annToggle) {
      const targetAnn = announcements.find((x) => x.id === annToggle.dataset.aid);
      if (targetAnn) {
        const nextRead = annToggle.dataset.nextRead === "1";
        setAnnouncementReadState(targetAnn, nextRead, ctx.siteInfo);
        showToast(nextRead ? "已标为已读" : "已标为未读（顶部横幅已恢复提示）", "ok");
        renderLeft();
        renderRight();
      }
      return;
    }
    if (e.target.closest("#msg-read-all-notify")) {
      await apiRequest("/api/messages/read", { method: "POST", body: JSON.stringify({ all: true, kind: "notify" }) });
      await loadSidebarData();
      renderLeft();
      renderRight();
      return;
    }
    if (e.target.closest("#msg-toggle-block") && activePeerId) {
      const nextBlocked = !thread.blockedByMe;
      await apiRequest("/api/messages/blocks", { method: "POST", body: JSON.stringify({ userId: activePeerId, blocked: nextBlocked }) });
      thread.blockedByMe = nextBlocked;
      showToast(nextBlocked ? "已屏蔽对方私信" : "已解除屏蔽", "ok");
      renderRight();
      return;
    }
    const toggleRead = e.target.closest(".js-msg-toggle-read");
    if (toggleRead) {
      const unread = toggleRead.dataset.unread === "1";
      await apiRequest("/api/messages/read", { method: "POST", body: JSON.stringify({ ids: [toggleRead.dataset.mid], unread }) });
      await loadSidebarData();
      renderLeft();
      renderRight();
      return;
    }
    const togglePin = e.target.closest(".js-msg-toggle-pin");
    if (togglePin) {
      const pinned = togglePin.dataset.pinned === "1";
      await apiRequest("/api/messages/pin", { method: "POST", body: JSON.stringify({ id: togglePin.dataset.mid, pinned }) });
      showToast(pinned ? "已置顶该通知" : "已取消置顶", "ok");
      await loadSidebarData();
      renderLeft();
      renderRight();
      return;
    }
    const delBtn = e.target.closest(".js-msg-del");
    if (delBtn) {
      await apiRequest(`/api/messages/${encodeURIComponent(delBtn.dataset.mid)}`, { method: "DELETE" });
      await loadSidebarData();
      renderLeft();
      renderRight();
      return;
    }
    const goBtn = e.target.closest(".js-msg-go");
    if (goBtn) {
      if (goBtn.dataset.mid) {
        apiRequest("/api/messages/read", { method: "POST", body: JSON.stringify({ ids: [goBtn.dataset.mid] }), silent: true }).catch(() => {});
      }
      const r = goBtn.dataset.route || "#banks";
      location.hash = r.startsWith("#") ? r : `#${r}`;
    }
  }, { signal });

  container.addEventListener("submit", async (e) => {
    if (e.target.id !== "msg-dm-form") return;
    e.preventDefault();
    const input = container.querySelector("#msg-dm-input");
    const text = input?.value.trim();
    if (!text || !activePeerId) return;
    try {
      await apiRequest("/api/messages/dm", { method: "POST", body: JSON.stringify({ recipientId: activePeerId, content: text }) });
      if (input) input.value = "";
      await loadThread(activePeerId);
      await loadSidebarData();
      renderLeft();
      renderRight();
    } catch (err) { showToast(err.message, "bad"); }
  }, { signal });

  renderLeft();
  renderRight();
  startDmPolling();
};
