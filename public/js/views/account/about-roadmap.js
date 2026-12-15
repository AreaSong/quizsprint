import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { TODO_LABEL_MAP, TODO_STATUS_MAP } from "../../features/shell/todo-render.js";

/** 在「关于我们」页按需挂载脱敏公开路线图与学员点赞投票（仅展示带 [公开] 标记项） */
export const mountAboutPublicRoadmap = async ({ slotEl, isLoggedIn, onRequireLogin, signal }) => {
  if (!slotEl) return;
  const data = await apiRequest("/api/roadmap", { signal }).catch(() => null);
  if (signal?.aborted || !data?.enabled || !Array.isArray(data.items) || !data.items.length) {
    slotEl.hidden = true;
    slotEl.innerHTML = "";
    return;
  }

  let voting = false;
  const render = (items) => {
    slotEl.hidden = false;
    slotEl.innerHTML = `
      <div class="row-between" style="gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <span class="acct-group-lbl">公开产品路线图 · 即将上线</span>
        <span class="qs-tag qs-tag--accent">登录学员可点「+1 想用」助力排期</span>
      </div>
      <div class="about-roadmap-grid">
        ${items.map((it) => {
          const st = TODO_STATUS_MAP[it.status] || TODO_STATUS_MAP.todo;
          return `
            <div class="about-rm-card">
              <div class="about-rm-main">
                <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                  <span class="qtt-st-pill is-${st.tone}">${escapeHtml(st.label)}</span>
                  ${it.milestone ? `<span class="qtb-ms-pill">@${escapeHtml(it.milestone)}</span>` : ""}
                  ${(it.labels || []).slice(0, 2).map((l) => `<span class="qtb-lbl is-${(TODO_LABEL_MAP[l] || { tone: "muted" }).tone}">${escapeHtml((TODO_LABEL_MAP[l] || { label: l }).label)}</span>`).join("")}
                </div>
                <strong class="about-rm-title">${escapeHtml(it.title)}</strong>
                ${it.summary ? `<p class="about-rm-sum muted-text">${escapeHtml(it.summary)}</p>` : ""}
              </div>
              <button type="button" class="about-rm-vote js-rm-vote ${it.voted ? "is-voted" : ""}" data-key="${escapeHtml(it.key)}" title="${it.voted ? "取消点赞" : "为该计划点赞"}" aria-pressed="${it.voted ? "true" : "false"}">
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

  render(data.items);
};
