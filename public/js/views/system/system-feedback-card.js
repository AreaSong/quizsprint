import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

const KIND_META = {
  diagnostics: { label: "问题诊断", cls: "qs-tag--bad" },
  bug: { label: "问题求助", cls: "qs-tag--warn" },
  content: { label: "题库纠错", cls: "qs-tag--warn" },
  suggestion: { label: "建议反馈", cls: "" },
  feedback: { label: "用户留言", cls: "" }
};

const STATUS_META = {
  unread: { label: "未读", cls: "qs-tag--warn" },
  read: { label: "已读", cls: "" },
  resolved: { label: "已处理", cls: "qs-tag--ok" }
};

const formatSender = (item) => {
  if (item.username) {
    const nick = item.nickname && item.nickname !== item.username ? `${item.nickname} (${item.username})` : item.username;
    return { label: nick, isGuest: false };
  }
  return { label: item.guestName ? `访客 · ${item.guestName}` : "匿名访客", isGuest: true };
};

const buildRowHtml = (item) => {
  const km = KIND_META[item.kind] || KIND_META.feedback;
  const sm = STATUS_META[item.status] || STATUS_META.unread;
  const sender = formatSender(item);
  const preview = String(item.content || "").length > 160 ? `${item.content.slice(0, 160)}…` : (item.content || "");
  return `
    <div class="fb-inbox-item ${item.status === "unread" ? "is-unread" : ""}" data-fb-id="${escapeHtml(item.id)}">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <span class="qs-tag ${km.cls}">${escapeHtml(km.label)}</span>
          <span class="qs-tag ${sm.cls}">${escapeHtml(sm.label)}</span>
          <strong>${escapeHtml(sender.label)}</strong>
          ${item.orgPath ? `<span class="qs-tag">${escapeHtml(item.orgPath)}</span>` : ""}
          ${item.hasDiagnostics ? `<span class="qs-tag ${item.diagErrorCount ? "qs-tag--bad" : "qs-tag--ok"}">异常 ${item.diagErrorCount}/${item.diagEventCount}</span>` : ""}
          ${item.diagReqIds?.length ? `<code>${escapeHtml(item.diagReqIds[item.diagReqIds.length - 1])}</code>` : ""}
        </div>
        <span class="muted-text" style="font-size:0.75rem;">
          ${escapeHtml(formatShanghaiDateTime(item.createdAt) || item.createdAt)}
          ${item.route ? ` · ${escapeHtml(item.route)}` : ""}
          ${item.ip ? ` · ${escapeHtml(item.ip)}` : ""}
        </span>
      </div>
      <div class="fb-inbox-msg">${escapeHtml(preview)}</div>
      ${item.adminNote ? `<div class="muted-text" style="font-size:0.75rem;">管理员备注：${escapeHtml(item.adminNote)}</div>` : ""}
      <div class="row-gap" style="justify-content:flex-end;gap:6px;">
        <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-fb-view" data-fb-id="${escapeHtml(item.id)}">${item.hasDiagnostics ? "查看诊断详情" : "查看详情"}</button>
        ${item.status !== "resolved" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-fb-resolve" data-fb-id="${escapeHtml(item.id)}">标记已处理</button>` : ""}
        <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-fb-del" data-fb-id="${escapeHtml(item.id)}">删除</button>
      </div>
    </div>
  `;
};

export const buildFeedbackInboxCardHtml = (items = [], unreadCount = 0, filter = { status: "", kind: "", q: "" }) => `
  <section class="panel sys-card full-span" id="sys-feedback-card">
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <div>
        <div class="row-gap" style="gap:8px;">
          <h3 style="margin:0;font-size:0.95rem;">用户反馈与问题诊断收件箱</h3>
          <span id="fb-unread-badge" class="qs-tag ${unreadCount ? "qs-tag--warn" : "qs-tag--ok"}">${unreadCount ? `${unreadCount} 条未读` : "全部已读"}</span>
        </div>
        <span class="muted-text" style="font-size:0.78rem;">集中接收来自「关于我们」的站内留言与「问题诊断」一键上报的脱敏诊断包（保留最近 300 条）</span>
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <select id="fb-filter-status" class="manage-select-sm" style="min-width:104px;">
          <option value="" ${!filter.status ? "selected" : ""}>全部状态</option>
          <option value="unread" ${filter.status === "unread" ? "selected" : ""}>未读</option>
          <option value="read" ${filter.status === "read" ? "selected" : ""}>已读</option>
          <option value="resolved" ${filter.status === "resolved" ? "selected" : ""}>已处理</option>
        </select>
        <select id="fb-filter-kind" class="manage-select-sm" style="min-width:104px;">
          <option value="" ${!filter.kind ? "selected" : ""}>全部类型</option>
          <option value="diagnostics" ${filter.kind === "diagnostics" ? "selected" : ""}>问题诊断</option>
          <option value="messages" ${filter.kind === "messages" ? "selected" : ""}>用户留言</option>
        </select>
        <input id="fb-filter-q" type="search" value="${escapeHtml(filter.q || "")}" placeholder="搜用户 / 内容 / req_…" style="width:170px;height:32px;padding:0 10px;font-size:0.8125rem;">
        <button type="button" id="fb-search-btn" class="qs-btn qs-btn--secondary qs-btn--sm">筛选</button>
        <button type="button" id="fb-clear-resolved-btn" class="qs-btn qs-btn--danger-ghost qs-btn--sm">清理已处理</button>
      </div>
    </div>
    <div id="fb-inbox-list" class="stack-form" style="gap:8px;max-height:420px;overflow-y:auto;">
      ${items.length ? items.map(buildRowHtml).join("") : '<div class="muted-text" style="font-size:0.8rem;padding:12px 2px;">当前暂无用户反馈或诊断上报记录。</div>'}
    </div>
  </section>
`;

const buildDiagDetailHtml = (rep) => {
  if (!rep) return "";
  const events = Array.isArray(rep.events) ? rep.events : [];
  const errs = events.filter((e) => e.kind !== "route" && e.kind !== "click" && e.kind !== "http");
  const showEvents = (errs.length ? errs : events).slice(-25).reverse();
  return `
    <div style="border-top:1px dashed var(--line);padding-top:10px;" class="stack-form">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <strong style="font-size:0.84rem;">附带问题诊断包（${escapeHtml(rep.mode || "snapshot")}${rep.durationSec ? ` · ${rep.durationSec}s` : ""}）</strong>
        <div class="row-gap" style="gap:6px;">
          <button type="button" id="fb-diag-copy" class="qs-btn qs-btn--ghost qs-btn--sm">复制摘要</button>
          <button type="button" id="fb-diag-dl" class="qs-btn qs-btn--ghost qs-btn--sm">下载 JSON</button>
        </div>
      </div>
      <div class="row-gap" style="flex-wrap:wrap;font-size:0.75rem;">
        <span class="qs-tag">版本 ${escapeHtml(rep.app?.version || "-")}</span>
        <span class="qs-tag">路由 ${escapeHtml(rep.app?.route || "-")}</span>
        <span class="qs-tag">视口 ${escapeHtml(rep.client?.viewport || "-")}</span>
        <span class="qs-tag ${errs.length ? "qs-tag--bad" : "qs-tag--ok"}">异常 ${errs.length} / 共 ${events.length} 条</span>
        ${rep.summary?.recentRequestIds?.length ? `<span class="qs-tag qs-tag--warn">编号 ${escapeHtml(rep.summary.recentRequestIds.join(", "))}</span>` : ""}
      </div>
      <div class="panel" style="padding:10px;background:var(--surface-soft);max-height:200px;overflow-y:auto;font-size:0.75rem;">
        ${showEvents.map((e) => `
          <div style="padding:4px 0;border-bottom:1px dashed var(--line);">
            <strong>${escapeHtml(e.kind || "event")}</strong>
            ${e.method ? `<code>${escapeHtml(e.method)} ${escapeHtml(e.url || "")}</code>` : ""}
            ${e.status ? `<span class="qs-tag qs-tag--bad">${escapeHtml(String(e.status))}</span>` : ""}
            ${e.requestId ? `<code>${escapeHtml(e.requestId)}</code>` : ""}
            <span class="muted-text">${escapeHtml(String(e.time || "").slice(11, 19))}</span>
            ${e.message ? `<div class="muted-text" style="margin-top:2px;">${escapeHtml(e.message)}</div>` : ""}
          </div>
        `).join("") || '<span class="muted-text">诊断包中无事件记录。</span>'}
      </div>
    </div>
  `;
};

const openFeedbackDetailModal = (item, { onSaved }) => {
  const sender = formatSender(item);
  const km = KIND_META[item.kind] || KIND_META.feedback;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:640px;">
      <div class="modal-head">
        <div class="row-gap" style="gap:8px;">
          <h3 style="margin:0;">${escapeHtml(km.label)}详情</h3>
          <span class="qs-tag ${km.cls}">${escapeHtml(sender.label)}</span>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
      </div>
      <div class="modal-body stack-form">
        <div class="row-gap" style="flex-wrap:wrap;font-size:0.78rem;">
          <span class="qs-tag">时间 ${escapeHtml(formatShanghaiDateTime(item.createdAt) || item.createdAt)}</span>
          ${item.orgPath ? `<span class="qs-tag">组织 ${escapeHtml(item.orgPath)}</span>` : ""}
          ${item.route ? `<span class="qs-tag">来源 ${escapeHtml(item.route)}</span>` : ""}
          ${item.ip ? `<span class="qs-tag">IP ${escapeHtml(item.ip)}</span>` : ""}
        </div>
        <div class="panel" style="padding:12px;background:var(--surface-soft);white-space:pre-wrap;word-break:break-word;font-size:0.85rem;line-height:1.68;">${escapeHtml(item.content || "")}</div>
        ${buildDiagDetailHtml(item.diagnosticReport)}
        <label><span>回复学员（学员在「关于我们」页面可见）</span>
          <textarea id="fb-admin-reply" rows="2" maxlength="1000" placeholder="填写公开答复，保存后学员将在关于页看到回复内容...">${escapeHtml(item.adminReply || "")}</textarea>
        </label>
        <label><span>管理员内部备注（仅管理员可见）</span>
          <textarea id="fb-admin-note" rows="2" maxlength="500" placeholder="记录内部排查结论或处理情况...">${escapeHtml(item.adminNote || "")}</textarea>
        </label>
      </div>
      <div class="modal-foot" style="justify-content:space-between;flex-wrap:wrap;">
        <select id="fb-detail-status" style="width:110px;">
          <option value="unread" ${item.status === "unread" ? "selected" : ""}>未读</option>
          <option value="read" ${item.status === "read" ? "selected" : ""}>已读</option>
          <option value="resolved" ${item.status === "resolved" ? "selected" : ""}>已处理</option>
        </select>
        <div class="row-gap">
          <button type="button" id="fb-detail-save" class="qs-btn qs-btn--ghost qs-btn--sm">保存状态与备注</button>
          <button type="button" id="fb-detail-resolve" class="qs-btn qs-btn--primary qs-btn--sm">保存并标记已处理</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  const close = () => backdrop.remove();
  backdrop._closeModal = close;
  backdrop.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", close));

  backdrop.querySelector("#fb-diag-dl")?.addEventListener("click", () => {
    const blob = new Blob([`${JSON.stringify(item.diagnosticReport, null, 2)}\n`], { type: "application/json;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `quizsprint-diag-${item.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });
  backdrop.querySelector("#fb-diag-copy")?.addEventListener("click", () => {
    const rep = item.diagnosticReport;
    const summary = `[${item.id}] ${sender.label} | ${rep?.app?.version || ""} | ${rep?.app?.route || ""}\n${item.content}\n请求编号: ${(rep?.summary?.recentRequestIds || []).join(", ") || "无"}`;
    navigator.clipboard?.writeText(summary).then(() => showToast("已复制诊断摘要", "ok")).catch(() => showToast("复制失败", "bad"));
  });

  const saveStatus = async (status) => {
    const adminNote = backdrop.querySelector("#fb-admin-note")?.value.trim() || "";
    const adminReply = backdrop.querySelector("#fb-admin-reply")?.value.trim() || "";
    try {
      await apiRequest(`/api/admin/feedback/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status, adminNote, adminReply })
      });
      showToast("处理状态已更新", "ok");
      close();
      await onSaved?.();
    } catch (err) { showToast(err.message, "bad"); }
  };
  backdrop.querySelector("#fb-detail-save")?.addEventListener("click", () => saveStatus(backdrop.querySelector("#fb-detail-status").value));
  backdrop.querySelector("#fb-detail-resolve")?.addEventListener("click", () => saveStatus("resolved"));
};

export const bindFeedbackInboxCard = (container, { onFilter, onRefresh, signal }) => {
  const card = container.querySelector("#sys-feedback-card");
  if (!card) return;
  const runFilter = () => onFilter?.({
    status: card.querySelector("#fb-filter-status")?.value || "",
    kind: card.querySelector("#fb-filter-kind")?.value || "",
    q: card.querySelector("#fb-filter-q")?.value.trim() || ""
  });
  card.querySelector("#fb-search-btn")?.addEventListener("click", runFilter, { signal });
  card.querySelector("#fb-filter-status")?.addEventListener("change", runFilter, { signal });
  card.querySelector("#fb-filter-kind")?.addEventListener("change", runFilter, { signal });
  const qEl = card.querySelector("#fb-filter-q");
  qEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); runFilter(); }
    else if (e.key === "Escape" && qEl.value) { e.preventDefault(); qEl.value = ""; runFilter(); }
  }, { signal });

  card.querySelector("#fb-clear-resolved-btn")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "清理已处理反馈",
      message: "确定删除所有已标记为「已处理」的反馈与诊断记录吗？未读与已读记录会保留。",
      confirmText: "确认清理",
      danger: true
    });
    if (!ok || signal?.aborted) return;
    try {
      const res = await apiRequest("/api/admin/feedback?scope=resolved", { method: "DELETE", signal });
      if (!signal?.aborted) { showToast(`已清理 ${res.removed || 0} 条已处理记录`, "ok"); await onRefresh?.(); }
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  card.addEventListener("click", async (e) => {
    const viewBtn = e.target.closest(".js-fb-view");
    if (viewBtn) {
      const id = viewBtn.dataset.fbId;
      try {
        const res = await apiRequest(`/api/admin/feedback/${encodeURIComponent(id)}`, { fresh: true, signal });
        if (signal?.aborted) return;
        let detail = res.item;
        if (detail?.status === "unread") {
          const upd = await apiRequest(`/api/admin/feedback/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status: "read" }), signal });
          if (signal?.aborted) return;
          detail = upd.item || { ...detail, status: "read" };
          await onRefresh?.();
        }
        if (detail && !signal?.aborted) openFeedbackDetailModal(detail, { onSaved: onRefresh });
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
      return;
    }
    const resBtn = e.target.closest(".js-fb-resolve");
    if (resBtn) {
      try {
        await apiRequest(`/api/admin/feedback/${encodeURIComponent(resBtn.dataset.fbId)}`, { method: "PATCH", body: JSON.stringify({ status: "resolved" }), signal });
        if (!signal?.aborted) { showToast("已标记为已处理", "ok"); await onRefresh?.(); }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
      return;
    }
    const delBtn = e.target.closest(".js-fb-del");
    if (delBtn) {
      const ok = await openConfirmDialog({ title: "删除反馈记录", message: "确定永久删除这条反馈记录吗？", confirmText: "确认删除", danger: true });
      if (!ok || signal?.aborted) return;
      try {
        await apiRequest(`/api/admin/feedback/${encodeURIComponent(delBtn.dataset.fbId)}`, { method: "DELETE", signal });
        if (!signal?.aborted) { showToast("已删除该条反馈", "ok"); await onRefresh?.(); }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
    }
  }, { signal });
};
