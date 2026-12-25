import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openConfirmDialog, openImageLightbox, renderEmptyStateHtml, renderSegmentedHtml } from "../../ui/index.js";

const STATUS_META = {
  unread: { label: "未读", cls: "qs-tag--warn" },
  read: { label: "已读", cls: "" },
  resolved: { label: "已处理", cls: "qs-tag--ok" }
};

const QUICK_DOC_REPLIES = [
  "文档已更新补充，感谢指出！",
  "已补充对应操作配图与说明，欢迎刷新查看。",
  "已收到建议，将安排在下一次文档整理中完善。"
];

const parseDocSlugFromRoute = (route = "") => {
  const m = String(route || "").match(/doc=([a-z0-9/_-]+)/i);
  return m ? decodeURIComponent(m[1]) : "";
};

const buildStatsCardHtml = (stats) => {
  const sum = stats?.summary || { totalDocs: 0, totalUp: 0, totalDown: 0, avgRate: null };
  const items = Array.isArray(stats?.items) ? stats.items : [];
  const rowsHtml = items.length ? items.map((it) => {
    const rateTxt = it.rate === null ? "—" : `${it.rate}%`;
    const rateCls = it.rate === null ? "muted-text" : (it.rate >= 80 ? "ok" : (it.rate >= 60 ? "warn" : "bad"));
    const downStyle = it.down > 0 ? "color:var(--bad);font-weight:700;" : "color:var(--muted);";
    return `
      <tr>
        <td style="min-width:170px;">
          <div style="font-weight:600;font-size:0.83rem;line-height:1.35;">${escapeHtml(it.title)}</div>
          <div class="muted-text" style="font-size:0.72rem;">${escapeHtml(it.sectionTitle)}${it.updatedAt ? ` · ${escapeHtml(String(it.updatedAt).slice(0, 10))}` : ""}</div>
        </td>
        <td style="text-align:right;font-variant-numeric:tabular-nums;color:var(--ok);font-weight:600;">${it.up}</td>
        <td style="text-align:right;font-variant-numeric:tabular-nums;${downStyle}">${it.down}</td>
        <td style="text-align:right;font-variant-numeric:tabular-nums;"><span class="${rateCls}" style="font-weight:600;">${rateTxt}</span></td>
        <td style="text-align:right;white-space:nowrap;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-doc-adm-open" data-slug="${escapeHtml(it.slug)}">查看</button>
          ${it.total > 0 ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-doc-adm-reset" data-slug="${escapeHtml(it.slug)}" data-title="${escapeHtml(it.title)}">重置</button>` : ""}
        </td>
      </tr>
    `;
  }).join("") : `<tr><td colspan="5" class="muted-text" style="text-align:center;padding:24px;">暂无文档统计</td></tr>`;

  return `
    <section class="panel sys-card" id="sys-docs-stats-card">
      <div class="sys-card-head" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
          <h3 style="margin:0;font-size:0.95rem;">文档满意度总览</h3>
          <span class="qs-tag">共 ${sum.totalDocs} 篇</span>
          <span class="qs-tag qs-tag--ok">👍 ${sum.totalUp}</span>
          <span class="qs-tag ${sum.totalDown > 0 ? "qs-tag--bad" : ""}">👎 ${sum.totalDown}</span>
          ${sum.avgRate !== null ? `<span class="qs-tag">整体帮助率 ${sum.avgRate}%</span>` : ""}
        </div>
        ${(sum.totalUp + sum.totalDown) > 0 ? '<button type="button" id="sys-docs-reset-all" class="qs-btn qs-btn--danger-ghost qs-btn--sm">清空全部计数</button>' : ""}
      </div>
      <p class="muted-text" style="margin:0 0 10px;font-size:0.78rem;">按「需改进数」与「低帮助率」优先置顶，便于快速定位需要补充配图或重写说明的章节。</p>
      <div class="table-wrap" style="flex:1;min-height:0;overflow:auto;">
        <table class="data-table" style="width:100%;">
          <thead>
            <tr>
              <th>文档章节</th>
              <th style="text-align:right;width:62px;">有帮助</th>
              <th style="text-align:right;width:62px;">需改进</th>
              <th style="text-align:right;width:68px;">帮助率</th>
              <th style="text-align:right;width:116px;">操作</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </section>
  `;
};

const buildDocFeedbackItemHtml = (item) => {
  const sm = STATUS_META[item.status] || STATUS_META.unread;
  const sender = item.username
    ? (item.nickname && item.nickname !== item.username ? `${item.nickname} (${item.username})` : item.username)
    : (item.guestName ? `访客 · ${item.guestName}` : "匿名访客");
  const slug = parseDocSlugFromRoute(item.route);
  const canReply = Boolean(item.userId && item.userId !== "admin_key");
  return `
    <article class="sys-fb-item ${item.status === "unread" ? "is-unread" : ""}" data-fb-id="${escapeHtml(item.id)}">
      <div class="sys-fb-top">
        <div class="sys-fb-badges">
          <span class="qs-tag ${sm.cls}">${sm.label}</span>
          <strong class="sys-fb-sender">${escapeHtml(sender)}</strong>
          ${slug ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-doc-adm-open" data-slug="${escapeHtml(slug)}" style="padding:1px 6px;height:22px;font-size:0.72rem;">📄 ${escapeHtml(slug)}</button>` : ""}
        </div>
        <span class="muted-text sys-fb-time">${escapeHtml(formatShanghaiDateTime(item.createdAt))}</span>
      </div>
      <div class="sys-fb-body">${escapeHtml(item.content)}</div>
      ${item.images?.length ? `<div class="row-gap" style="gap:6px;flex-wrap:wrap;margin-top:6px;">${item.images.map((u, i) => `<img src="${escapeHtml(u)}" alt="截图 ${i + 1}" class="js-doc-fb-zoom" data-url="${escapeHtml(u)}" style="width:74px;height:52px;object-fit:cover;border-radius:6px;border:1px solid var(--line);cursor:zoom-in;">`).join("")}</div>` : ""}
      ${item.adminReply ? `<div class="sys-fb-reply-box"><strong>已回复</strong>：${escapeHtml(item.adminReply)}</div>` : ""}
      <div class="sys-fb-actions">
        ${canReply ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-doc-fb-reply" data-id="${escapeHtml(item.id)}">${item.adminReply ? "修改回复" : "回复学员"}</button>` : ""}
        ${item.status !== "resolved" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-doc-fb-resolve" data-id="${escapeHtml(item.id)}">标为已改</button>` : ""}
        <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-doc-fb-del" data-id="${escapeHtml(item.id)}">删除</button>
      </div>
      ${canReply ? `
        <form class="sys-fb-reply-form" data-id="${escapeHtml(item.id)}" hidden>
          <div class="row-gap" style="gap:5px;flex-wrap:wrap;margin-bottom:6px;">
            ${QUICK_DOC_REPLIES.map((q) => `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-doc-fb-quick" data-text="${escapeHtml(q)}" style="font-size:0.72rem;height:24px;">${escapeHtml(q)}</button>`).join("")}
          </div>
          <div class="row-gap" style="gap:6px;">
            <input type="text" class="js-doc-fb-reply-in" value="${escapeHtml(item.adminReply || "")}" maxlength="600" placeholder="输入回复内容（学员将在个人消息通知中看到）…" style="flex:1;height:30px;font-size:0.8rem;" required>
            <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">发送</button>
          </div>
        </form>
      ` : ""}
    </article>
  `;
};

const buildDocsFeedbackQueueHtml = (items, filter) => {
  const st = filter?.status || "";
  const q = filter?.q || "";
  return `
    <section class="panel sys-card" id="sys-docs-fb-card">
      <div class="sys-card-head" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div class="row-gap" style="gap:8px;">
          <h3 style="margin:0;font-size:0.95rem;">文档改进建议</h3>
          <span class="qs-tag">${items.length} 条</span>
        </div>
        ${renderSegmentedHtml({
          items: [{ value: "", label: "全部" }, { value: "unread", label: "未读" }, { value: "resolved", label: "已处理" }],
          activeValue: st,
          dataAttr: "docst",
          className: "sys-fpol-seg",
          btnClass: "js-doc-fb-st",
          ariaLabel: "文档反馈状态筛选"
        })}
      </div>
      <div class="row-gap" style="margin-bottom:10px;gap:6px;">
        <input id="sys-doc-fb-q" type="search" value="${escapeHtml(q)}" placeholder="搜索章节路径、关键词或提交人…" style="flex:1;height:32px;font-size:0.82rem;">
      </div>
      <div class="sys-fb-list" style="flex:1;min-height:0;overflow:auto;">
        ${items.length ? items.map(buildDocFeedbackItemHtml).join("") : renderEmptyStateHtml({ icon: "book", title: "暂无文档改进建议", desc: "学员在文档底部点击「👎 需改进」并提交的建议会归集到这里，与普通系统反馈互不干扰。" })}
      </div>
    </section>
  `;
};

export const buildDocsAdminViewHtml = (docsStats, docsFbItems, docsFbFilter) => `
  <div class="sys-grid sys-fb-grid">
    ${buildStatsCardHtml(docsStats)}
    ${buildDocsFeedbackQueueHtml(docsFbItems, docsFbFilter)}
  </div>
`;

export const bindDocsAdminView = (container, { filter, signal, onNavigateDoc, onFilter, onRefresh }) => {
  const root = container.querySelector("#sys-docs-stats-card")?.parentElement;
  if (!root) return;

  root.addEventListener("click", async (e) => {
    const openBtn = e.target.closest(".js-doc-adm-open");
    if (openBtn) { onNavigateDoc?.(openBtn.dataset.slug || ""); return; }

    const resetBtn = e.target.closest(".js-doc-adm-reset");
    if (resetBtn) {
      const slug = resetBtn.dataset.slug || "";
      const title = resetBtn.dataset.title || slug;
      const ok = await openConfirmDialog({ title: "重置文档满意度计数", message: `确认清空《${title}》的「有帮助 / 需改进」计数并重新统计吗？`, confirmText: "确认重置", danger: true });
      if (!ok || signal.aborted) return;
      try {
        await apiRequest("/api/admin/docs/votes/reset", { method: "POST", body: JSON.stringify({ slug }), signal });
        showToast("已重置该篇文档计数", "ok");
        onRefresh?.();
      } catch (err) { showToast(err.message || "重置失败", "bad"); }
      return;
    }

    if (e.target.closest("#sys-docs-reset-all")) {
      const ok = await openConfirmDialog({ title: "清空全部文档满意度计数", message: "此操作将清零全部使用文档的「有帮助 / 需改进」累计计数（不影响文字建议），确认继续吗？", confirmText: "确认清空", danger: true });
      if (!ok || signal.aborted) return;
      try {
        await apiRequest("/api/admin/docs/votes/reset", { method: "POST", body: JSON.stringify({ slug: "*" }), signal });
        showToast("已清空全部文档计数", "ok");
        onRefresh?.();
      } catch (err) { showToast(err.message || "清空失败", "bad"); }
      return;
    }

    const stBtn = e.target.closest(".js-doc-fb-st");
    if (stBtn) { onFilter?.({ ...filter, status: stBtn.dataset.docst || "" }); return; }

    const replyBtn = e.target.closest(".js-doc-fb-reply");
    if (replyBtn) {
      const form = root.querySelector(`.sys-fb-reply-form[data-id="${CSS.escape(replyBtn.dataset.id || "")}"]`);
      if (form) { form.hidden = !form.hidden; if (!form.hidden) form.querySelector(".js-doc-fb-reply-in")?.focus(); }
      return;
    }

    const quickBtn = e.target.closest(".js-doc-fb-quick");
    if (quickBtn) {
      const input = quickBtn.closest("form")?.querySelector(".js-doc-fb-reply-in");
      if (input) { input.value = quickBtn.dataset.text || ""; input.focus(); }
      return;
    }

    const resBtn = e.target.closest(".js-doc-fb-resolve");
    if (resBtn) {
      try {
        await apiRequest(`/api/admin/feedback/${encodeURIComponent(resBtn.dataset.id || "")}`, { method: "PATCH", body: JSON.stringify({ status: "resolved" }), signal });
        showToast("已标为已处理", "ok");
        onRefresh?.();
      } catch (err) { showToast(err.message || "操作失败", "bad"); }
      return;
    }

    const delBtn = e.target.closest(".js-doc-fb-del");
    if (delBtn) {
      const ok = await openConfirmDialog({ title: "删除文档建议", message: "确认删除这条文档改进建议吗？", confirmText: "确认删除", danger: true });
      if (!ok || signal.aborted) return;
      try {
        await apiRequest(`/api/admin/feedback/${encodeURIComponent(delBtn.dataset.id || "")}`, { method: "DELETE", signal });
        showToast("已删除该条建议", "ok");
        onRefresh?.();
      } catch (err) { showToast(err.message || "删除失败", "bad"); }
      return;
    }

    const zoomImg = e.target.closest(".js-doc-fb-zoom");
    if (zoomImg?.dataset.url) openImageLightbox(zoomImg.dataset.url, "文档反馈截图预览", { signal });
  }, { signal });

  root.addEventListener("submit", async (e) => {
    const form = e.target.closest(".sys-fb-reply-form");
    if (!form) return;
    e.preventDefault();
    const id = form.dataset.id || "";
    const reply = form.querySelector(".js-doc-fb-reply-in")?.value.trim();
    if (!reply) return;
    try {
      await apiRequest(`/api/admin/feedback/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status: "resolved", adminReply: reply }), signal });
      showToast("已回复学员并标为已处理", "ok");
      onRefresh?.();
    } catch (err) { showToast(err.message || "回复失败", "bad"); }
  }, { signal });

  let qTimer = null;
  const qInput = root.querySelector("#sys-doc-fb-q");
  qInput?.addEventListener("input", () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => onFilter?.({ ...filter, q: qInput.value.trim() }), 220);
  }, { signal });
};
