import { apiRequest, clearApiCache, escapeHtml, replaceLocalBankCache, showToast } from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

const KIND_META = {
  note: ["个人笔记", "qs-tag--ok"],
  bank_reset: ["题库重置快照", "qs-tag--warn"]
};

const remainDaysText = (expiresAt) => {
  if (!expiresAt) return "";
  const diff = Math.ceil((new Date(`${expiresAt.replace(" ", "T")}+08:00`).getTime() - Date.now()) / 86400_000);
  if (!Number.isFinite(diff) || diff <= 0) return "即将过期";
  return `剩 ${diff} 天`;
};

/** 独立子页「回收站」（#account?tab=trash） */
export const renderTrashTabHtml = () => `
  <div class="acct-section acct-section--first acct-span-full">
    <div class="acct-hero-strip" style="border-top:0;grid-template-columns:repeat(3,minmax(0,1fr));">
      <div class="acct-hero-chip">
        <span class="acct-hero-chip-lbl">回收站总计</span>
        <strong class="acct-hero-chip-val" id="acct-tr-all">-</strong>
      </div>
      <div class="acct-hero-chip">
        <span class="acct-hero-chip-lbl">已删个人笔记</span>
        <strong class="acct-hero-chip-val" id="acct-tr-note">-</strong>
      </div>
      <div class="acct-hero-chip">
        <span class="acct-hero-chip-lbl">题库重置快照</span>
        <strong class="acct-hero-chip-val" id="acct-tr-bank">-</strong>
      </div>
    </div>
  </div>

  <div class="acct-section acct-span-full">
    <div class="acct-sec-head">
      <div>
        <span class="acct-group-lbl">${iconSvg("trash", 14)}<span>近期删除记录（保留 30 天）</span></span>
        <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">误删个人题目笔记或重置单个题库时自动归档于此；到期自动彻底清理，不收纳密码/密钥等安全凭据</div>
      </div>
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
        ${renderSegmentedHtml({
          items: [
            { value: "all", label: "全部" },
            { value: "note", label: "个人笔记" },
            { value: "bank_reset", label: "题库快照" }
          ],
          activeValue: "all",
          dataAttr: "acct-trash-kind",
          ariaLabel: "按回收站类型筛选"
        })}
        <button type="button" id="acct-tr-clear" class="qs-btn qs-btn--danger-ghost qs-btn--sm" disabled>清空回收站</button>
      </div>
    </div>
    <div id="acct-tr-list" style="padding:14px 18px;">
      <div class="muted-text" style="font-size:0.82rem;">正在加载回收站...</div>
    </div>
  </div>
`;

export const bindTrashTab = (container, ctx, signal) => {
  const listEl = container.querySelector("#acct-tr-list");
  const clearBtn = container.querySelector("#acct-tr-clear");
  let kindFilter = "all";
  let data = { items: [], counts: { all: 0, note: 0, bank_reset: 0 }, retentionDays: 30 };

  const render = () => {
    const c = data.counts || { all: 0, note: 0, bank_reset: 0 };
    const setTxt = (id, v) => { const el = container.querySelector(id); if (el) el.textContent = v; };
    setTxt("#acct-tr-all", `${c.all || 0} 项`);
    setTxt("#acct-tr-note", `${c.note || 0} 条`);
    setTxt("#acct-tr-bank", `${c.bank_reset || 0} 份`);
    if (clearBtn) clearBtn.disabled = !c.all;
    container.querySelectorAll("[data-acct-trash-kind]").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.acctTrashKind === kindFilter);
    });
    if (!listEl) return;
    const items = data.items || [];
    if (!items.length) {
      const msg = c.all
        ? "当前分类下暂无回收站记录。"
        : "回收站空空如也；当你删除个人题目笔记或重置单个题库时，系统会自动在这里为你保留 30 天可恢复备份。";
      listEl.innerHTML = `<div class="muted-text" style="text-align:center;padding:30px 0;font-size:0.83rem;">${msg}</div>`;
      return;
    }
    listEl.innerHTML = `<div class="acct-fb-list" style="max-height:none;">${items.map((it) => {
      const [kTxt, kCls] = KIND_META[it.kind] || KIND_META.note;
      return `
        <div class="acct-fb-card" style="padding:12px 14px;">
          <div class="row-gap" style="justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <span class="qs-tag ${kCls}">${kTxt}</span>
              <span class="qs-tag">${escapeHtml(it.bankName || it.bankId)}</span>
              <span class="muted-text" style="font-size:0.74rem;">删除于 ${escapeHtml((it.deletedAt || "").slice(0, 16))} · ${escapeHtml(remainDaysText(it.expiresAt))}</span>
            </div>
            <div class="row-gap" style="gap:6px;">
              <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-tr-restore" data-id="${escapeHtml(it.id)}">恢复</button>
              <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-tr-del" data-id="${escapeHtml(it.id)}">彻底删除</button>
            </div>
          </div>
          <div style="font-size:0.84rem;font-weight:600;color:var(--ink);margin-bottom:4px;">${escapeHtml(it.title)}</div>
          <div class="muted-text" style="font-size:0.8rem;line-height:1.52;white-space:pre-wrap;word-break:break-word;">${escapeHtml(it.preview)}</div>
        </div>
      `;
    }).join("")}</div>`;
  };

  const load = async () => {
    try {
      data = await apiRequest(`/api/user/trash?kind=${encodeURIComponent(kindFilter)}`, { fresh: true, signal });
      if (!signal.aborted) render();
    } catch (err) {
      if (!signal.aborted && listEl) listEl.textContent = err.message || "加载回收站失败";
    }
  };

  container.querySelectorAll("[data-acct-trash-kind]").forEach((btn) => btn.addEventListener("click", () => {
    kindFilter = btn.dataset.acctTrashKind || "all";
    load();
  }, { signal }));

  clearBtn?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "清空个人回收站",
      message: "确定永久清空回收站内的全部笔记与题库快照吗？清空后无法找回。",
      confirmText: "彻底清空",
      danger: true
    });
    if (!ok || signal.aborted) return;
    try {
      await apiRequest("/api/user/trash", { method: "DELETE" });
      if (!signal.aborted) { showToast("个人回收站已清空", "ok"); await load(); }
    } catch (err) { if (!signal.aborted) showToast(err.message || "清空失败", "bad"); }
  }, { signal });

  listEl?.addEventListener("click", async (e) => {
    const restoreBtn = e.target.closest(".js-tr-restore");
    if (restoreBtn) {
      restoreBtn.disabled = true;
      try {
        const res = await apiRequest(`/api/user/trash/${encodeURIComponent(restoreBtn.dataset.id)}/restore`, { method: "POST" });
        if (signal.aborted) return;
        if (res.bankId && res.bankData) replaceLocalBankCache(res.bankId, res.bankData);
        clearApiCache("/api/stats");
        showToast(res.msg || "已恢复成功", "ok");
        await load();
        ctx.onAuthChanged?.();
      } catch (err) {
        if (!signal.aborted) { showToast(err.message || "恢复失败", "bad"); restoreBtn.disabled = false; }
      }
      return;
    }
    const delBtn = e.target.closest(".js-tr-del");
    if (delBtn) {
      const ok = await openConfirmDialog({
        title: "彻底删除",
        message: "确定永久删除这条回收站记录吗？删除后无法找回。",
        confirmText: "彻底删除",
        danger: true
      });
      if (!ok || signal.aborted) return;
      try {
        await apiRequest(`/api/user/trash/${encodeURIComponent(delBtn.dataset.id)}`, { method: "DELETE" });
        if (!signal.aborted) { showToast("已彻底删除", "ok"); await load(); }
      } catch (err) { if (!signal.aborted) showToast(err.message || "删除失败", "bad"); }
    }
  }, { signal });

  return load();
};
