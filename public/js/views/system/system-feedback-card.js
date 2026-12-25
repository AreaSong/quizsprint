import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { attachSearchSuggest, createModalBackdrop, openConfirmDialog, openImageLightbox, renderDisclosureHtml, renderEmptyStateHtml, renderSegmentedHtml } from "../../ui/index.js";

const KIND_META = {
  diagnostics: { label: "问题诊断", cls: "qs-tag--bad" },
  bug: { label: "问题求助", cls: "qs-tag--warn" },
  content: { label: "题库纠错", cls: "qs-tag--warn" },
  docs: { label: "文档改进", cls: "qs-tag--ok" },
  suggestion: { label: "建议反馈", cls: "" },
  feedback: { label: "用户留言", cls: "" }
};

const STATUS_META = {
  unread: { label: "未读", cls: "qs-tag--warn" },
  read: { label: "已读", cls: "" },
  resolved: { label: "已处理", cls: "qs-tag--ok" }
};

const QUICK_REPLIES = [
  "已修复，请刷新页面后重试，感谢反馈！",
  "已收到反馈，正在核查处理中。",
  "对应题目与解析已核对修正，感谢纠错！"
];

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
  const preview = String(item.content || "").length > 150 ? `${item.content.slice(0, 150)}…` : (item.content || "");
  const lastReqId = item.diagReqIds?.length ? item.diagReqIds[item.diagReqIds.length - 1] : "";
  return `
    <div class="fb-inbox-item ${item.status === "unread" ? "is-unread" : ""}" data-fb-id="${escapeHtml(item.id)}">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
          <span class="qs-tag ${km.cls}">${escapeHtml(km.label)}</span>
          <span class="qs-tag ${sm.cls}">${escapeHtml(sm.label)}</span>
          <strong style="font-size:0.84rem;">${escapeHtml(sender.label)}</strong>
          ${item.orgPath ? `<span class="qs-tag">${escapeHtml(item.orgPath)}</span>` : ""}
          ${item.hasDiagnostics ? `<span class="qs-tag ${item.diagErrorCount ? "qs-tag--bad" : "qs-tag--ok"}">异常 ${item.diagErrorCount}/${item.diagEventCount}</span>` : ""}
          ${lastReqId ? `<button type="button" class="sys-req-chip js-fb-trace-req" data-req-id="${escapeHtml(lastReqId)}" title="点击在右侧定位此请求的服务端堆栈">${escapeHtml(lastReqId)} ↗</button>` : ""}
        </div>
        <span class="muted-text" style="font-size:0.73rem;">
          ${escapeHtml(formatShanghaiDateTime(item.createdAt) || item.createdAt)}
          ${item.route ? ` · ${escapeHtml(item.route)}` : ""}
        </span>
      </div>
      <div class="fb-inbox-msg">${escapeHtml(preview)}</div>
      ${item.images?.length ? `<div class="row-gap" style="gap:6px;flex-wrap:wrap;margin-top:4px;">${item.images.map((u, i) => `<img src="${escapeHtml(u)}" alt="截图 ${i + 1}" class="js-fb-zoom-img" data-url="${escapeHtml(u)}" style="width:68px;height:48px;object-fit:cover;border-radius:6px;border:1px solid var(--line);cursor:zoom-in;">`).join("")}</div>` : ""}
      ${item.adminNote ? `<div class="muted-text" style="font-size:0.74rem;">内部备注：${escapeHtml(item.adminNote)}</div>` : ""}
      <div class="row-gap" style="justify-content:flex-end;gap:4px;">
        <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-fb-view" data-fb-id="${escapeHtml(item.id)}">${item.hasDiagnostics ? "查看诊断详情" : "查看详情"}</button>
        ${item.status !== "resolved" ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-fb-resolve" data-fb-id="${escapeHtml(item.id)}">标记已处理</button>` : ""}
        <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-fb-del" data-fb-id="${escapeHtml(item.id)}">删除</button>
      </div>
    </div>
  `;
};

/** 左栏（58%）：用户反馈与问题诊断收件箱 */
export const buildFeedbackInboxCardHtml = (items = [], unreadCount = 0, filter = { status: "", kind: "", q: "" }) => {
  const st = filter.status || "";
  const kd = filter.kind || "";
  const hasResolved = items.some((x) => x.status === "resolved");
  return `
    <section class="panel sys-card" id="sys-feedback-card">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <h3 style="margin:0;font-size:0.95rem;">用户反馈与诊断收件箱</h3>
          <span id="fb-unread-badge" class="qs-tag ${unreadCount ? "qs-tag--warn" : "qs-tag--ok"}">${unreadCount ? `${unreadCount} 条未读` : "全部已读"}</span>
        </div>
        <div class="row-gap" style="gap:6px;flex:none;">
          <label class="qs-btn qs-btn--secondary qs-btn--sm" style="cursor:pointer;" title="导入学员离线导出的诊断包 JSON 可视化分析">解析诊断包<input id="fb-import-diag-file" type="file" accept=".json,application/json" hidden></label>
          <button type="button" id="fb-clear-resolved-btn" class="qs-btn qs-btn--danger-ghost qs-btn--sm" ${!hasResolved && st !== "resolved" ? "disabled" : ""}>清理已处理</button>
        </div>
      </div>
      <div class="muted-text sys-card-sub">接收「关于我们」站内留言与「问题诊断」脱敏上报（保留最近 300 条）</div>
      <div class="sys-fb-toolbar">
        <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
          <button type="button" class="import-filter-pill js-fb-status ${!st ? "is-active" : ""}" data-status="">全部</button>
          <button type="button" class="import-filter-pill is-warn js-fb-status ${st === "unread" ? "is-active" : ""}" data-status="unread">未读${unreadCount ? ` ${unreadCount}` : ""}</button>
          <button type="button" class="import-filter-pill js-fb-status ${st === "read" ? "is-active" : ""}" data-status="read">已读</button>
          <button type="button" class="import-filter-pill is-ok js-fb-status ${st === "resolved" ? "is-active" : ""}" data-status="resolved">已处理</button>
        </div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;flex:1;justify-content:flex-end;">
          ${renderSegmentedHtml({
            items: [{ value: "", label: "全部" }, { value: "diagnostics", label: "诊断" }, { value: "messages", label: "留言" }],
            activeValue: kd || "", dataAttr: "kind", className: "sys-fpol-seg", btnClass: "js-fb-kind", ariaLabel: "反馈类型"
          })}
          <input id="fb-filter-q" type="search" value="${escapeHtml(filter.q || "")}" placeholder="搜用户 / 内容 / req_…" style="width:185px;height:30px;font-size:0.78rem;">
          <button type="button" id="fb-search-btn" class="qs-btn qs-btn--secondary qs-btn--sm">筛选</button>
        </div>
      </div>
      <div id="fb-inbox-list" class="sys-fb-list">
        ${items.length ? items.map(buildRowHtml).join("") : `<div class="sys-empty-fill">${renderEmptyStateHtml({ icon: "bell", title: "暂无用户反馈或诊断上报", desc: "学员在「关于我们」提交留言或点击页脚「问题诊断」上报后会自动汇入；也可点击右上角「解析诊断包」离线查看 JSON 文件。" })}</div>`}
      </div>
    </section>
  `;
};

const buildDiagDetailHtml = (rep) => {
  if (!rep) return "";
  const events = Array.isArray(rep.events) ? rep.events : [];
  const errs = events.filter((e) => e.kind !== "route" && e.kind !== "click" && e.kind !== "http");
  const showEvents = (errs.length ? errs : events).slice(-25).reverse();
  const reqChips = (rep.summary?.recentRequestIds || []).map((rid) =>
    `<button type="button" class="sys-req-chip js-fb-trace-req" data-req-id="${escapeHtml(rid)}" title="点击关闭弹窗并在右侧定位服务端堆栈">${escapeHtml(rid)} ↗</button>`
  ).join("");
  return `
    <div style="border-top:1px dashed var(--line);padding-top:10px;" class="stack-form">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <strong style="font-size:0.84rem;">附带问题诊断包（${escapeHtml(rep.mode || "snapshot")}${rep.durationSec ? ` · ${escapeHtml(String(rep.durationSec))}s` : ""}）</strong>
        <div class="row-gap" style="gap:6px;">
          <button type="button" id="fb-diag-copy" class="qs-btn qs-btn--ghost qs-btn--sm">复制摘要</button>
          <button type="button" id="fb-diag-dl" class="qs-btn qs-btn--ghost qs-btn--sm">下载 JSON</button>
        </div>
      </div>
      <div class="row-gap" style="flex-wrap:wrap;font-size:0.75rem;gap:5px;">
        <span class="qs-tag">版本 ${escapeHtml(rep.app?.version || "-")}</span>
        <span class="qs-tag">路由 ${escapeHtml(rep.app?.route || "-")}</span>
        <span class="qs-tag">视口 ${escapeHtml(rep.client?.viewport || "-")}</span>
        <span class="qs-tag ${errs.length ? "qs-tag--bad" : "qs-tag--ok"}">异常 ${errs.length} / 共 ${events.length} 条</span>
        ${reqChips}
      </div>
      <div class="panel" style="padding:10px;background:var(--surface-soft);max-height:200px;overflow-y:auto;font-size:0.75rem;">
        ${showEvents.map((e) => `
          <div style="padding:4px 0;border-bottom:1px dashed var(--line);">
            <strong>${escapeHtml(e.kind || "event")}</strong>
            ${e.method ? `<code>${escapeHtml(e.method)} ${escapeHtml(e.url || "")}</code>` : ""}
            ${e.status ? `<span class="qs-tag qs-tag--bad">${escapeHtml(String(e.status))}</span>` : ""}
            ${e.requestId ? `<button type="button" class="sys-req-chip js-fb-trace-req" data-req-id="${escapeHtml(e.requestId)}" title="点击联动定位服务端异常日志">${escapeHtml(e.requestId)} ↗</button>` : ""}
            <span class="muted-text">${escapeHtml(String(e.time || "").slice(11, 19))}</span>
            ${e.message ? `<div class="muted-text" style="margin-top:2px;">${escapeHtml(e.message)}</div>` : ""}
          </div>
        `).join("") || '<span class="muted-text">诊断包中无事件记录。</span>'}
      </div>
    </div>
  `;
};

const openFeedbackDetailModal = (item, { onSaved, onTraceRequestId }) => {
  const sender = formatSender(item);
  const km = KIND_META[item.kind] || KIND_META.feedback;
  const ac = new AbortController();
  const { backdrop, close } = createModalBackdrop({
    html: `
    <div class="modal-card modal-shell" style="max-width:650px;">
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
        ${item.images?.length ? `<div class="row-gap" style="gap:8px;flex-wrap:wrap;">${item.images.map((u, i) => `<img src="${escapeHtml(u)}" alt="截图 ${i + 1}" class="js-fb-zoom-img" data-url="${escapeHtml(u)}" style="width:110px;height:78px;object-fit:cover;border-radius:8px;border:1px solid var(--line);cursor:zoom-in;">`).join("")}</div>` : ""}
        ${buildDiagDetailHtml(item.diagnosticReport)}
        <div>
          <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:4px;margin-bottom:4px;">
            <span style="font-size:0.8rem;font-weight:600;">回复学员（学员在「关于我们」页面可见）</span>
            <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
              ${QUICK_REPLIES.map((txt, i) => `<button type="button" class="import-filter-pill js-fb-qreply" data-idx="${i}">${i === 0 ? "已修复" : (i === 1 ? "核查中" : "已纠错")}</button>`).join("")}
            </div>
          </div>
          <textarea id="fb-admin-reply" rows="2" maxlength="1000" style="width:100%;" placeholder="填写公开答复，保存后学员将在关于页看到回复内容...">${escapeHtml(item.adminReply || "")}</textarea>
        </div>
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
          <button type="button" id="fb-to-todo" class="qs-btn qs-btn--ghost qs-btn--sm" title="将此反馈一键转为超管规划看板 Bug 待办">转为规划待办</button>
          <button type="button" id="fb-detail-save" class="qs-btn qs-btn--ghost qs-btn--sm">保存状态与备注</button>
          <button type="button" id="fb-detail-resolve" class="qs-btn qs-btn--primary qs-btn--sm">保存并标记已处理</button>
        </div>
      </div>
    </div>
  `,
    onClose: () => ac.abort()
  });
  backdrop.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", close, { signal: ac.signal }));
  backdrop.querySelectorAll(".js-fb-zoom-img").forEach((img) => img.addEventListener("click", () => openImageLightbox(img.dataset.url, "反馈截图预览", { signal: ac.signal }), { signal: ac.signal }));
  backdrop.querySelectorAll(".js-fb-qreply").forEach((b) => b.addEventListener("click", () => {
    const area = backdrop.querySelector("#fb-admin-reply");
    if (!area) return;
    area.value = QUICK_REPLIES[Number(b.dataset.idx)] || "";
    area.focus();
  }, { signal: ac.signal }));
  backdrop.querySelectorAll(".js-fb-trace-req").forEach((b) => b.addEventListener("click", () => {
    const rid = b.dataset.reqId;
    if (!rid) return;
    close();
    onTraceRequestId?.(rid);
  }, { signal: ac.signal }));

  backdrop.querySelector("#fb-diag-dl")?.addEventListener("click", () => {
    const blob = new Blob([`${JSON.stringify(item.diagnosticReport, null, 2)}\n`], { type: "application/json;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `quizsprint-diag-${item.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }, { signal: ac.signal });
  backdrop.querySelector("#fb-diag-copy")?.addEventListener("click", () => {
    const rep = item.diagnosticReport;
    const summary = `[${item.id}] ${sender.label} | ${rep?.app?.version || ""} | ${rep?.app?.route || ""}\n${item.content}\n请求编号: ${(rep?.summary?.recentRequestIds || []).join(", ") || "无"}`;
    navigator.clipboard?.writeText(summary).then(() => showToast("已复制诊断摘要", "ok")).catch(() => showToast("复制失败", "bad"));
  }, { signal: ac.signal });

  let convertingTodo = false;
  backdrop.querySelector("#fb-to-todo")?.addEventListener("click", async (e) => {
    if (convertingTodo) return;
    convertingTodo = true;
    const btn = e.currentTarget;
    if (btn) btn.disabled = true;
    try {
      const res = await apiRequest("/api/admin/todo/from-feedback", { method: "POST", body: JSON.stringify({ feedbackId: item.id }), signal: ac.signal });
      if (ac.signal.aborted) return;
      window.dispatchEvent(new CustomEvent("qs:todo-updated", { detail: { todo: res.todo, todoMeta: res.todoMeta } }));
      showToast("已一键转为规划看板待办", "ok");
    } catch (err) { if (!ac.signal.aborted) showToast(err.message || "转待办失败", "bad"); }
    finally { convertingTodo = false; if (btn) btn.disabled = false; }
  }, { signal: ac.signal });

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
  backdrop.querySelector("#fb-detail-save")?.addEventListener("click", () => saveStatus(backdrop.querySelector("#fb-detail-status").value), { signal: ac.signal });
  backdrop.querySelector("#fb-detail-resolve")?.addEventListener("click", () => saveStatus("resolved"), { signal: ac.signal });
};

const openLocalDiagModal = (rep, filename, { onTraceRequestId }) => {
  const ac = new AbortController();
  const { backdrop, close } = createModalBackdrop({
    html: `
    <div class="modal-card modal-shell" style="max-width:650px;">
      <div class="modal-head">
        <div class="row-gap" style="gap:8px;min-width:0;">
          <h3 style="margin:0;">本地诊断包解析</h3>
          <span class="qs-tag" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(filename)}</span>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
      </div>
      <div class="modal-body stack-form">
        <div class="row-gap" style="flex-wrap:wrap;font-size:0.76rem;gap:5px;">
          ${rep.exportedAt ? `<span class="qs-tag">导出时间 ${escapeHtml(formatShanghaiDateTime(rep.exportedAt) || rep.exportedAt)}</span>` : ""}
          ${rep.client?.ua ? `<span class="qs-tag" style="max-width:100%;overflow:hidden;text-overflow:ellipsis;">终端 ${escapeHtml(String(rep.client.ua).slice(0, 72))}</span>` : ""}
        </div>
        ${buildDiagDetailHtml(rep)}
      </div>
      <div class="modal-foot" style="justify-content:flex-end;">
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-modal-close>完成查看</button>
      </div>
    </div>
  `,
    onClose: () => ac.abort()
  });
  backdrop.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", close, { signal: ac.signal }));
  backdrop.querySelectorAll(".js-fb-zoom-img").forEach((img) => img.addEventListener("click", () => openImageLightbox(img.dataset.url, "反馈截图预览", { signal: ac.signal }), { signal: ac.signal }));
  backdrop.querySelectorAll(".js-fb-trace-req").forEach((b) => b.addEventListener("click", () => {
    const rid = b.dataset.reqId;
    if (!rid) return;
    close();
    onTraceRequestId?.(rid);
  }, { signal: ac.signal }));
  backdrop.querySelector("#fb-diag-copy")?.addEventListener("click", () => {
    const summary = `[本地诊断包 ${filename}] ${rep?.app?.version || ""} | ${rep?.app?.route || ""}\n请求编号: ${(rep?.summary?.recentRequestIds || []).join(", ") || "无"}`;
    navigator.clipboard?.writeText(summary).then(() => showToast("已复制诊断摘要", "ok")).catch(() => showToast("复制失败", "bad"));
  }, { signal: ac.signal });
  backdrop.querySelector("#fb-diag-dl")?.remove();
};

export const bindFeedbackInboxCard = (container, { filter = {}, onFilter, onRefresh, onTraceRequestId, signal }) => {
  const card = container.querySelector("#sys-feedback-card");
  if (!card) return;
  const cur = { status: filter.status || "", kind: filter.kind || "", q: filter.q || "" };
  const fire = (patch = {}) => onFilter?.({ ...cur, q: card.querySelector("#fb-filter-q")?.value.trim() || "", ...patch });

  card.querySelector("#fb-import-diag-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== "object" || (!Array.isArray(parsed.events) && !parsed.app && !parsed.summary)) {
        return showToast("文件不是有效的 QuizSprint 诊断包 JSON", "bad");
      }
      if (!signal?.aborted) openLocalDiagModal(parsed, file.name, { onTraceRequestId });
    } catch { showToast("解析 JSON 失败，请确认文件完整", "bad"); }
  }, { signal });

  card.querySelectorAll(".js-fb-status").forEach((b) => b.addEventListener("click", () => fire({ status: b.dataset.status || "" }), { signal }));
  card.querySelectorAll(".js-fb-kind").forEach((b) => b.addEventListener("click", () => fire({ kind: b.dataset.kind || "" }), { signal }));
  card.querySelector("#fb-search-btn")?.addEventListener("click", () => fire(), { signal });
  const qEl = card.querySelector("#fb-filter-q");
  const serrSuggest = attachSearchSuggest(qEl, {
    getItems: () => [...card.querySelectorAll(".js-fb-trace-req")].map((b) => ({ value: b.dataset.reqId || "", label: b.dataset.reqId || "", category: "请求号", icon: "bug", tone: "bad", sub: "反馈附带的诊断请求编号", hint: "回车筛选" })),
    onSelect: (it) => fire({ q: it.value }), onClear: () => fire({ q: "" }),
    emptyTitle: "当前反馈中的诊断编号", defaultHint: "回车筛选", signal
  });
  qEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); fire(); }
    else if (e.key === "Escape" && qEl.value) { e.preventDefault(); qEl.value = ""; fire({ q: "" }); }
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
    const traceBtn = e.target.closest(".js-fb-trace-req");
    if (traceBtn) { onTraceRequestId?.(traceBtn.dataset.reqId || ""); return; }
    const viewBtn = e.target.closest(".js-fb-view");
    if (viewBtn) {
      const id = viewBtn.dataset.fbId;
      try {
        const res = await apiRequest(`/api/admin/feedback/${encodeURIComponent(id)}`, { fresh: true, signal });
        if (signal?.aborted) return;
        let detail = res.item;
        let markedRead = false;
        if (detail?.status === "unread") {
          const upd = await apiRequest(`/api/admin/feedback/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status: "read" }), signal });
          if (signal?.aborted) return;
          detail = upd.item || { ...detail, status: "read" };
          markedRead = true;
        }
        if (detail && !signal?.aborted) {
          openFeedbackDetailModal(detail, { onSaved: onRefresh, onTraceRequestId });
          if (markedRead) onRefresh?.();
        }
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
      return;
    }
    const zoomImg = e.target.closest(".js-fb-zoom-img");
    if (zoomImg?.dataset.url) openImageLightbox(zoomImg.dataset.url, "反馈截图预览", { signal });
  }, { signal });
};

/** 服务端异常行渲染（脱敏堆栈默认折叠防刷屏 + 一键复制排障单） */
export const buildServerErrorRowsHtml = (errors = []) => errors.map((e, idx) => `
  <div class="sys-err-item">
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
      <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
        <span class="qs-tag qs-tag--bad">${e.status || 500}</span>
        <code>${escapeHtml(e.requestId)}</code>
        <code class="muted-text">${escapeHtml(e.method)} ${escapeHtml(e.pathname)}</code>
      </div>
      <div class="row-gap" style="gap:6px;flex:none;">
        <span class="muted-text" style="font-size:0.72rem;">${escapeHtml(formatShanghaiDateTime(e.time) || e.time)}</span>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-serr-copy" data-idx="${idx}" style="height:22px;min-height:22px;padding:0 6px;font-size:0.72rem;">复制</button>
      </div>
    </div>
    <div style="margin-top:4px;font-size:0.8rem;color:var(--bad);word-break:break-word;">${escapeHtml(e.message)}</div>
    ${e.stack ? renderDisclosureHtml({ className: "sys-err-stack-box", summary: "查看脱敏堆栈", bodyHtml: `<pre class="sys-err-stack">${escapeHtml(e.stack)}</pre>` }) : ""}
  </div>
`).join("") || `<div class="sys-empty-fill">${renderEmptyStateHtml({ icon: "check", title: "运行平稳，暂无服务端异常", desc: "当前内存缓冲无 5xx/接口异常记录；点击左侧 req_xxx 或输入编号可随时核查脱敏堆栈。" })}</div>`;

/** 右栏（42%）：服务端异常排查 */
export const buildServerErrorsCardHtml = (errors = [], q = "") => `
  <section class="panel sys-card" id="sys-serr-card">
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
      <div class="row-gap" style="gap:6px;">
        <h3 style="margin:0;font-size:0.95rem;">服务端异常排查</h3>
        <span id="serr-count" class="qs-tag ${errors.length ? "qs-tag--bad" : "qs-tag--ok"}">${errors.length} 条</span>
      </div>
      <div class="row-gap" style="gap:6px;flex:none;">
        <button type="button" id="serr-refresh-btn" class="qs-btn qs-btn--ghost qs-btn--sm">刷新</button>
        <button type="button" id="serr-clear-btn" class="qs-btn qs-btn--danger-ghost qs-btn--sm" ${!errors.length && !q ? "disabled" : ""}>清空缓冲</button>
      </div>
    </div>
    <div class="muted-text sys-card-sub">按 <code>req_xxx</code> 错误编号或接口路径核查脱敏堆栈（内存保留最近 100 条）</div>
    <div class="row-gap" style="gap:6px;">
      <input id="serr-q" type="search" value="${escapeHtml(q)}" placeholder="输入 req_xxx 或接口路径…" style="flex:1;min-width:0;height:30px;font-size:0.8rem;">
      <button type="button" id="serr-search-btn" class="qs-btn qs-btn--secondary qs-btn--sm">检索</button>
      <button type="button" id="serr-reset-btn" class="qs-btn qs-btn--ghost qs-btn--sm" ${q ? "" : "hidden"}>重置</button>
    </div>
    <div id="serr-list" class="sys-fb-list">${buildServerErrorRowsHtml(errors)}</div>
  </section>
`;

export const bindServerErrorsCard = (container, { errors = [], onQuery, onClear, signal } = {}) => {
  let latestErrors = errors;
  const wrap = container.querySelector("#serr-list");
  const cnt = container.querySelector("#serr-count");
  const qEl = container.querySelector("#serr-q");
  const resetBtn = container.querySelector("#serr-reset-btn");
  const clearBtn = container.querySelector("#serr-clear-btn");

  const run = async (overrideQ) => {
    const q = overrideQ !== undefined ? String(overrideQ).trim() : (qEl?.value.trim() || "");
    if (qEl && overrideQ !== undefined) qEl.value = q;
    const list = await onQuery?.(q);
    if (Array.isArray(list) && !signal?.aborted) {
      latestErrors = list;
      if (wrap) wrap.innerHTML = buildServerErrorRowsHtml(list);
      if (cnt) { cnt.textContent = `${list.length} 条`; cnt.className = `qs-tag ${list.length ? "qs-tag--bad" : "qs-tag--ok"}`; }
      if (resetBtn) resetBtn.hidden = !q;
      if (clearBtn) clearBtn.disabled = !list.length && !q;
    }
  };
  container.querySelector("#serr-search-btn")?.addEventListener("click", () => run(), { signal });
  container.querySelector("#serr-refresh-btn")?.addEventListener("click", async () => { await run(); if (!signal?.aborted) showToast("已刷新服务端异常缓冲", "ok"); }, { signal });
  resetBtn?.addEventListener("click", () => run(""), { signal });
  const serrSuggest = attachSearchSuggest(qEl, {
    getItems: () => latestErrors.map((e) => ({
      value: e.requestId || e.pathname || "", label: e.requestId || e.pathname, category: String(e.status || 500),
      icon: "bug", tone: "bad", sub: `${e.method || "GET"} ${e.pathname || ""} · ${String(e.message || "").slice(0, 60)}`,
      hint: "回车追踪", keywords: `${e.requestId || ""} ${e.pathname || ""} ${e.message || ""}`
    })),
    onSelect: (it) => run(it.value),
    onClear: () => run(""),
    emptyTitle: "近期服务端异常记录",
    defaultHint: "回车检索",
    signal
  });
  qEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); run(); }
    else if (e.key === "Escape" && qEl.value) { e.preventDefault(); qEl.value = ""; serrSuggest?.syncClear(); run(""); }
  }, { signal });
  wrap?.addEventListener("click", (e) => {
    const cp = e.target.closest(".js-serr-copy");
    if (!cp) return;
    const item = latestErrors[Number(cp.dataset.idx)];
    if (!item) return;
    const text = `[${item.requestId}] ${item.status || 500} ${item.method} ${item.pathname}\n时间: ${formatShanghaiDateTime(item.time) || item.time}\n消息: ${item.message}${item.stack ? `\n\n${item.stack}` : ""}`;
    navigator.clipboard?.writeText(text).then(() => showToast("已复制异常排障信息", "ok")).catch(() => showToast("复制失败", "bad"));
  }, { signal });
  clearBtn?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "清空服务端异常缓冲", message: "确定清空当前内存中的服务端异常记录吗？", confirmText: "确认清空", danger: true });
    if (ok && !signal?.aborted) await onClear?.();
  }, { signal });
  return { searchByReqId: run };
};
