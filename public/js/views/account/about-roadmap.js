import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";

const cleanPublicSummary = (raw = "") => String(raw || "")
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter((s) => s && !/^(?:blocked-by|relates|depends-on|due|owner|ref)\s*:/i.test(s))
  .join(" · ");

/** 拉取未完成公开心愿单（供 Hero 入口按钮计数与独立心愿单页复用） */
export const fetchPublicWishlist = async (signal) => {
  const data = await apiRequest("/api/roadmap", { signal }).catch(() => null);
  const items = Array.isArray(data?.items) ? data.items.filter((it) => it.status !== "done") : [];
  return { enabled: Boolean(data?.enabled), items };
};

/** 在独立子页（#about?tab=wishlist）挂载极简「功能心愿单」投票视图 */
export const mountAboutWishlistPage = async ({ slotEl, isLoggedIn, onRequireLogin, signal }) => {
  if (!slotEl) return;
  slotEl.innerHTML = '<div class="muted-text" style="padding:28px 0;text-align:center;font-size:0.84rem;">正在加载功能心愿单...</div>';
  const { enabled, items: initial } = await fetchPublicWishlist(signal);
  if (signal?.aborted) return;

  let voting = false;
  const render = (rawItems) => {
    const items = (rawItems || []).filter((it) => it.status !== "done");
    if (!enabled || !items.length) {
      slotEl.innerHTML = renderEmptyStateHtml({
        icon: "sparkles",
        title: "暂无待投票的功能想法",
        desc: "如果你有好点子，欢迎通过「联系与反馈」直接告诉我们。"
      });
      return;
    }
    slotEl.innerHTML = `
      <div class="about-roadmap-grid">
        ${items.map((it) => {
          const sum = cleanPublicSummary(it.summary);
          return `
            <div class="about-rm-card">
              <div class="about-rm-main">
                <strong class="about-rm-title">${escapeHtml(it.title)}</strong>
                ${sum ? `<p class="about-rm-sum muted-text">${escapeHtml(sum)}</p>` : ""}
              </div>
              <button type="button" class="about-rm-vote js-rm-vote ${it.voted ? "is-voted" : ""}" data-key="${escapeHtml(it.key)}" title="${it.voted ? "取消点赞" : "想用这个功能 +1"}" aria-pressed="${it.voted ? "true" : "false"}">
                <span>▲</span>
                <strong>${it.voteCount || 0}</strong>
              </button>
            </div>
          `;
        }).join("")}
      </div>
    `;
  };

  slotEl.addEventListener("click", async (e) => {
    const btn = e.target.closest(".js-rm-vote");
    if (!btn || voting) return;
    if (!isLoggedIn) {
      showToast("请先登录账号后再为期待的功能投票", "bad");
      onRequireLogin?.();
      return;
    }
    voting = true;
    btn.disabled = true;
    try {
      const res = await apiRequest("/api/roadmap/vote", { method: "POST", body: JSON.stringify({ key: btn.dataset.key }), signal });
      if (signal?.aborted) return;
      showToast(res.voted ? "已投票 +1，感谢支持！" : "已取消投票", "ok");
      if (Array.isArray(res.items)) render(res.items);
    } catch (err) { if (!signal?.aborted) showToast(err.message || "投票失败", "bad"); }
    finally { voting = false; btn.disabled = false; }
  }, { signal });

  render(initial);
};
