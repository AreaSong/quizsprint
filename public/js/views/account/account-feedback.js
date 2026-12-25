import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

const FB_STATUS_LABEL = {
  unread: ["待处理", "qs-tag--warn"],
  read: ["已阅", ""],
  resolved: ["已处理", "qs-tag--ok"]
};

const FB_KIND_OPTS = [
  { value: "suggestion", label: "功能建议" },
  { value: "bug", label: "问题求助" },
  { value: "content", label: "题库纠错" },
  { value: "docs", label: "文档改进" }
];
const FB_KIND_MAP = Object.fromEntries(FB_KIND_OPTS.map((k) => [k.value, k.label]));

/** 独立子页「我的反馈」（#account?tab=feedback） */
export const renderFeedbackTabHtml = () => `
  <div class="acct-section acct-section--first acct-span-full">
    <div class="acct-sec-head">
      <div>
        <span class="acct-group-lbl">${iconSvg("note", 14)}<span>提交新反馈或功能建议</span></span>
        <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">你的每一条建议、纠错或求助都会直达管理员处理队列，处理后可在下方查看回复</div>
      </div>
      ${renderSegmentedHtml({
        items: FB_KIND_OPTS,
        activeValue: "suggestion",
        dataAttr: "fb-kind",
        ariaLabel: "选择反馈类型"
      })}
    </div>
    <form id="acct-new-fb-form" style="padding:14px 18px;display:flex;flex-direction:column;gap:10px;">
      <textarea id="acct-fb-content" rows="3" maxlength="500" placeholder="请详细描述你遇到的问题、功能建议，或想补充纠错的题库/文档内容（支持 Ctrl / Cmd + Enter 快捷提交）…" style="width:100%;resize:vertical;min-height:76px;font-size:0.84rem;line-height:1.55;" required></textarea>
      <div class="row-gap" style="justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <span id="acct-fb-counter" class="muted-text" style="font-size:0.75rem;font-variant-numeric:tabular-nums;">0 / 500 字</span>
        <button type="submit" id="acct-fb-submit" class="qs-btn qs-btn--primary qs-btn--sm">提交反馈</button>
      </div>
    </form>
  </div>
  <div class="acct-section acct-span-full">
    <div class="acct-sec-head">
      <div>
        <span class="acct-group-lbl">${iconSvg("bell", 14)}<span>历史反馈与管理员回复 <span id="acct-fb-total"></span></span></span>
        <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">按时间倒序保留最近 50 条反馈记录与处理状态</div>
      </div>
      <div id="acct-fb-filter-slot">
        ${renderSegmentedHtml({
          items: [{ value: "all", label: "全部" }, { value: "pending", label: "待处理" }, { value: "replied", label: "已回复" }],
          activeValue: "all",
          dataAttr: "fb-filter",
          ariaLabel: "筛选历史反馈"
        })}
      </div>
    </div>
    <div id="acct-fb-page-list" style="padding:14px 18px;"><div class="muted-text" style="font-size:0.82rem;">正在加载反馈记录...</div></div>
  </div>
`;

export const bindFeedbackTab = (container, signal) => {
  const listEl = container.querySelector("#acct-fb-page-list");
  const totalEl = container.querySelector("#acct-fb-total");
  const contentEl = container.querySelector("#acct-fb-content");
  const counterEl = container.querySelector("#acct-fb-counter");
  const submitBtn = container.querySelector("#acct-fb-submit");
  let selectedKind = "suggestion";
  let activeFilter = "all";
  let cachedItems = [];

  const renderList = () => {
    if (!listEl) return;
    const filtered = activeFilter === "pending"
      ? cachedItems.filter((it) => it.status !== "resolved")
      : (activeFilter === "replied" ? cachedItems.filter((it) => Boolean(it.adminReply) || it.status === "resolved") : cachedItems);
    if (totalEl) totalEl.textContent = cachedItems.length ? `(${cachedItems.length})` : "";
    if (!filtered.length) {
      const emptyMsg = cachedItems.length
        ? "当前筛选条件下暂无匹配的反馈记录。"
        : "还没有提交过反馈；有想法或问题随时可以在上方告诉我们。";
      listEl.innerHTML = `<div class="muted-text" style="padding:18px 0;text-align:center;font-size:0.82rem;">${emptyMsg}</div>`;
      return;
    }
    listEl.innerHTML = `<div class="acct-fb-list" style="max-height:none;">${filtered.map((it) => {
      const [stTxt, stCls] = FB_STATUS_LABEL[it.status] || FB_STATUS_LABEL.unread;
      const kindTxt = FB_KIND_MAP[it.kind] || "意见反馈";
      return `
        <div class="acct-fb-card">
          <div class="row-gap" style="justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <span class="qs-tag">${escapeHtml(kindTxt)}</span>
              <span class="qs-tag ${stCls}">${stTxt}</span>
            </div>
            <span class="muted-text" style="font-size:0.74rem;">${escapeHtml(formatShanghaiDateTime(it.createdAt))}</span>
          </div>
          <div style="font-size:0.84rem;color:var(--ink);line-height:1.58;white-space:pre-wrap;">${escapeHtml(it.content)}</div>
          ${it.adminReply ? `<div class="acct-fb-reply"><strong>管理员回复</strong>：${escapeHtml(it.adminReply)}</div>` : ""}
        </div>
      `;
    }).join("")}</div>`;
  };

  const reload = async () => {
    if (!listEl) return;
    try {
      const res = await apiRequest("/api/user/feedback?limit=50", { fresh: true, signal });
      if (signal.aborted) return;
      cachedItems = res.items || [];
      renderList();
    } catch (err) {
      if (!signal.aborted) listEl.textContent = err.message || "加载失败";
    }
  };

  container.querySelectorAll("[data-fb-kind]").forEach((btn) => btn.addEventListener("click", () => {
    selectedKind = btn.dataset.fbKind || "suggestion";
    container.querySelectorAll("[data-fb-kind]").forEach((b) => b.classList.toggle("is-active", b.dataset.fbKind === selectedKind));
  }, { signal }));

  container.querySelectorAll("[data-fb-filter]").forEach((btn) => btn.addEventListener("click", () => {
    activeFilter = btn.dataset.fbFilter || "all";
    container.querySelectorAll("[data-fb-filter]").forEach((b) => b.classList.toggle("is-active", b.dataset.fbFilter === activeFilter));
    renderList();
  }, { signal }));

  const syncCounter = () => {
    if (counterEl && contentEl) counterEl.textContent = `${contentEl.value.length} / 500 字`;
  };
  contentEl?.addEventListener("input", syncCounter, { signal });
  contentEl?.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      container.querySelector("#acct-new-fb-form")?.requestSubmit();
    }
  }, { signal });

  container.querySelector("#acct-new-fb-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const content = contentEl?.value.trim();
    if (!content) return showToast("请输入反馈内容", "bad");
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "提交中..."; }
    try {
      await apiRequest("/api/feedback", { method: "POST", body: JSON.stringify({ kind: selectedKind, content, route: "#account?tab=feedback" }) });
      if (signal.aborted) return;
      if (contentEl) contentEl.value = "";
      syncCounter();
      showToast("已提交给管理员，感谢反馈！", "ok");
      await reload();
    } catch (err) {
      if (!signal.aborted) showToast(err.message || "提交失败", "bad");
    } finally {
      if (!signal.aborted && submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "提交反馈"; }
    }
  }, { signal });

  return reload();
};
