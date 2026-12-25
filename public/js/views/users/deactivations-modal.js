import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { createModalBackdrop, openConfirmDialog } from "../../ui/dialog.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

const STATUS_META = {
  pending: ["冷静期中", "qs-tag--warn"],
  cancelled: ["已登录撤销", "qs-tag--ok"],
  completed: ["已彻底注销", "qs-tag--bad"]
};

/** 组织与学员 → 超管「注销台账」弹窗（全程可追溯，支持提前放行 30 天重注册冷却） */
export const openDeactivationsModal = (signal) => {
  const { backdrop, close } = createModalBackdrop({ signal });
  let statusFilter = "all";
  let payload = { items: [], summary: { total: 0, pending: 0, cancelled: 0, completed: 0 }, coolingDays: 7, cooldownDays: 30 };

  const render = () => {
    const s = payload.summary || {};
    const nowStr = formatShanghaiDateTime(new Date());
    backdrop.innerHTML = `
      <div class="modal-card modal-shell modal-size-lg" style="max-width:920px;width:min(96vw,920px);">
        <div class="modal-head">
          <div>
            <h3 style="margin:0;font-size:1rem;">账号注销台账与策略设置</h3>
            <p class="muted-text" style="margin:3px 0 0;font-size:0.76rem;">自定义冷静期（0 天为立即彻底注销）与注销后重注册冷却天数，并全程追溯所有历史注销记录</p>
          </div>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
        </div>
        <form id="deact-policy-form" class="row-gap" style="justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;margin:10px 0;border-radius:9px;background:var(--surface-soft);border:1px solid var(--line);">
          <div class="row-gap" style="gap:12px;flex-wrap:wrap;">
            <label class="row-gap" style="gap:6px;font-size:0.8rem;">
              <span class="muted-text">注销冷静期</span>
              <input id="deact-cooling-days" type="number" min="0" max="90" value="${Number(payload.coolingDays ?? 7)}" style="width:68px;height:30px;text-align:center;">
              <span class="muted-text">天（0=立即注销）</span>
            </label>
            <label class="row-gap" style="gap:6px;font-size:0.8rem;">
              <span class="muted-text">注销后重注册冷却</span>
              <input id="deact-cooldown-days" type="number" min="0" max="365" value="${Number(payload.cooldownDays ?? 30)}" style="width:74px;height:30px;text-align:center;">
              <span class="muted-text">天（0=不限）</span>
            </label>
          </div>
          <button type="submit" id="deact-policy-save" class="qs-btn qs-btn--primary qs-btn--sm">保存时长策略</button>
        </form>
        <div class="row-gap" style="justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 12px;">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <span class="qs-tag">总计 ${s.total || 0}</span>
            <span class="qs-tag qs-tag--warn">冷静期 ${s.pending || 0}</span>
            <span class="qs-tag qs-tag--ok">已撤销 ${s.cancelled || 0}</span>
            <span class="qs-tag qs-tag--bad">已彻底注销 ${s.completed || 0}</span>
          </div>
          ${renderSegmentedHtml({
            items: [
              { value: "all", label: "全部" },
              { value: "pending", label: "冷静期" },
              { value: "completed", label: "已彻底注销" },
              { value: "cancelled", label: "已撤销" }
            ],
            activeValue: statusFilter,
            dataAttr: "deact-st",
            ariaLabel: "按注销状态筛选"
          })}
        </div>
        <div class="table-wrap" style="max-height:56vh;overflow:auto;">
          <table class="data-table mobile-card-table" style="margin-top:0;">
            <thead>
              <tr>
                <th>原用户名 / 昵称</th>
                <th style="width:104px;">状态</th>
                <th style="width:146px;">申请时间</th>
                <th style="width:146px;">生效 / 完成时间</th>
                <th style="width:154px;">重注册冷却截止</th>
                <th style="width:96px;">操作</th>
              </tr>
            </thead>
            <tbody>
              ${(payload.items || []).map((it) => {
                const [stTxt, stCls] = STATUS_META[it.status] || STATUS_META.pending;
                const timeCol = it.status === "completed" ? it.completedAt : (it.status === "cancelled" ? it.cancelledAt : it.scheduledAt);
                const inCooldown = Boolean(it.status === "completed" && it.cooldownUntil && it.cooldownUntil > nowStr);
                return `
                  <tr>
                    <td data-label="原用户名 / 昵称">
                      <code>${escapeHtml(it.username)}</code>
                      ${it.nickname ? `<span class="muted-text" style="margin-left:5px;">${escapeHtml(it.nickname)}</span>` : ""}
                      ${it.groupName ? `<div class="muted-text" style="font-size:0.72rem;">${escapeHtml(it.groupName)}</div>` : ""}
                    </td>
                    <td data-label="状态"><span class="qs-tag ${stCls}">${stTxt}</span></td>
                    <td data-label="申请时间" class="muted-text" style="font-size:0.76rem;white-space:nowrap;">${escapeHtml((it.requestedAt || "").slice(0, 16) || "-")}</td>
                    <td data-label="生效 / 完成时间" class="muted-text" style="font-size:0.76rem;white-space:nowrap;" title="${escapeHtml(it.note || "")}">${escapeHtml((timeCol || "").slice(0, 16) || "-")}</td>
                    <td data-label="重注册冷却截止" style="font-size:0.76rem;white-space:nowrap;">${inCooldown ? `<span class="qs-tag qs-tag--warn">${escapeHtml(it.cooldownUntil.slice(0, 16))}</span>` : '<span class="muted-text">已结束 / 无</span>'}</td>
                    <td data-label="操作">${inCooldown ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-deact-release" data-id="${escapeHtml(it.id)}" data-uname="${escapeHtml(it.username)}">解除冷却</button>` : '<span class="muted-text">-</span>'}</td>
                  </tr>
                `;
              }).join("") || '<tr><td colspan="6" class="muted-text" style="text-align:center;padding:24px;">暂无账号注销记录</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
    backdrop.querySelector("#deact-policy-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const coolingDays = Number(backdrop.querySelector("#deact-cooling-days")?.value ?? 7);
      const cooldownDays = Number(backdrop.querySelector("#deact-cooldown-days")?.value ?? 30);
      const btn = backdrop.querySelector("#deact-policy-save");
      if (btn) { btn.disabled = true; btn.textContent = "保存中..."; }
      try {
        const res = await apiRequest("/api/admin/deactivations/policy", {
          method: "PUT",
          body: JSON.stringify({ coolingDays, cooldownDays })
        });
        payload.coolingDays = res.coolingDays;
        payload.cooldownDays = res.cooldownDays;
        showToast(res.msg || "注销时长策略已更新", "ok");
      } catch (err) {
        showToast(err.message || "保存失败", "bad");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "保存时长策略"; }
      }
    });
    backdrop.querySelectorAll("[data-deact-st]").forEach((btn) => btn.addEventListener("click", () => {
      statusFilter = btn.dataset.deactSt || "all";
      load();
    }));
    backdrop.querySelectorAll(".js-deact-release").forEach((btn) => btn.addEventListener("click", async () => {
      const uname = btn.dataset.uname || "";
      const ok = await openConfirmDialog({
        title: `提前解除「${uname}」重注册冷却`,
        message: "解除后该用户名可立即重新注册，历史注销留痕仍会保留在台账中。确认继续？",
        confirmText: "确认解除"
      });
      if (!ok || signal?.aborted) return;
      try {
        await apiRequest(`/api/admin/deactivations/${encodeURIComponent(btn.dataset.id)}/release-cooldown`, { method: "POST" });
        showToast(`已解除 ${uname} 的重注册冷却期`, "ok");
        await load();
      } catch (err) {
        showToast(err.message || "操作失败", "bad");
      }
    }));
  };

  const load = async () => {
    try {
      payload = await apiRequest(`/api/admin/deactivations?status=${encodeURIComponent(statusFilter)}`, { fresh: true, signal });
      if (!signal?.aborted) render();
    } catch (err) {
      if (!signal?.aborted) { showToast(err.message || "加载注销台账失败", "bad"); close(); }
    }
  };

  render();
  load();
};
