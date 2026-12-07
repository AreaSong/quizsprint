import {
  apiRequest,
  buildBankOptionsHtml,
  clearApiCache,
  escapeHtml,
  getFeaturePolicy,
  getLocalAiConfig,
  replaceLocalBankCache,
  saveGlobalSettings,
  showToast
} from "../../api.js";
import { sessionRemovePrefix } from "../../core/storage.js";
import { applyAppearance } from "../../features/appearance/appearance.js";
import { exportMyProgressJson, triggerImportMyProgress } from "../../features/shell/site-shell.js";
import { openConfirmDialog } from "../../ui/dialog.js";

const SHORTCUT_ITEMS = [
  ["← / →", "切换上一题 / 下一题"],
  ["1 - 9 / A - I", "快速选择对应选项"],
  ["Enter", "提交多选题 / 填完填空提交 / 答完进下一题"],
  ["Space", "背题模式揭晓遮罩 / 主观题翻看参考答案"],
  ["F", "收藏或取消收藏当前题目"],
  ["M", "斩题或取消斩题当前题目"],
  ["R", "快速切换背题模式"],
  ["I", "呼出当前题目 AI 解析"],
  ["1 / 2 / 3（主观题揭晓后）", "快速自评：秒会·斩题 / 模糊·12h 再背 / 不会·入错题"],
  ["Ctrl / Cmd + Enter", "简答题 / 实操题输入框快速提交"],
  ["Esc", "关闭弹窗、面板或退出专注模式"]
];

const openShortcutsModal = (modalEl, signal) => {
  if (!modalEl) return;
  const mc = new AbortController();
  signal.addEventListener("abort", () => mc.abort(), { once: true });
  modalEl.innerHTML = `
    <div class="modal-card" style="max-width:520px;width:min(92vw,520px);">
      <div class="row-between" style="margin-bottom:12px;">
        <h3 style="margin:0;font-size:1rem;">键盘快捷键速查</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-kbd">关闭</button>
      </div>
      <div class="acct-kbd-list">
        ${SHORTCUT_ITEMS.map(([k, desc]) => `
          <div class="acct-kbd-row">
            <span class="acct-kbd-desc">${escapeHtml(desc)}</span>
            <kbd class="acct-kbd">${escapeHtml(k)}</kbd>
          </div>
        `).join("")}
      </div>
    </div>
  `;
  modalEl.hidden = false;
  const close = () => { mc.abort(); modalEl.hidden = true; modalEl.innerHTML = ""; };
  modalEl.querySelector(".js-close-kbd")?.addEventListener("click", close, { signal: mc.signal });
  modalEl.addEventListener("click", (e) => { if (e.target === modalEl) close(); }, { signal: mc.signal });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } }, { signal: mc.signal });
};

const openResetBankModal = async (modalEl, banks, ctx, signal) => {
  if (!modalEl || !banks?.length) return showToast("当前没有可重置的题库", "bad");
  const mc = new AbortController();
  signal.addEventListener("abort", () => mc.abort(), { once: true });
  modalEl.innerHTML = `
    <div class="modal-card" style="max-width:460px;width:min(92vw,460px);">
      <div class="row-between" style="margin-bottom:10px;">
        <h3 style="margin:0;font-size:1rem;">重置单题库学习进度</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-rb">取消</button>
      </div>
      <p class="muted-text" style="margin:0 0 12px;font-size:0.8125rem;">将清空所选题库的作答记录、错题标记与斩题状态，适合整库二刷。</p>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <label style="display:flex;flex-direction:column;gap:4px;font-size:0.8125rem;">
          <span>选择目标题库</span>
          <select id="acct-rb-select">${buildBankOptionsHtml(banks, ctx.activeBankId || banks[0]?.id, { showCount: true })}</select>
        </label>
        <label class="acct-pref-row" style="padding:2px 0;">
          <span style="font-size:0.82rem;color:var(--ink);">保留本题库的全部笔记</span>
          <span class="qs-toggle"><input type="checkbox" id="acct-rb-notes" class="qs-toggle-input" checked><span class="qs-toggle-track" aria-hidden="true"></span></span>
        </label>
        <label class="acct-pref-row" style="padding:2px 0;">
          <span style="font-size:0.82rem;color:var(--ink);">保留本题库的全部收藏</span>
          <span class="qs-toggle"><input type="checkbox" id="acct-rb-favs" class="qs-toggle-input" checked><span class="qs-toggle-track" aria-hidden="true"></span></span>
        </label>
      </div>
      <div class="row-gap" style="justify-content:flex-end;gap:8px;margin-top:16px;">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-rb">取消</button>
        <button type="button" id="acct-rb-submit" class="qs-btn qs-btn--danger qs-btn--sm">确认重置</button>
      </div>
    </div>
  `;
  modalEl.hidden = false;
  const close = () => { mc.abort(); modalEl.hidden = true; modalEl.innerHTML = ""; };
  modalEl.querySelectorAll(".js-close-rb").forEach((b) => b.addEventListener("click", close, { signal: mc.signal }));
  modalEl.addEventListener("click", (e) => { if (e.target === modalEl) close(); }, { signal: mc.signal });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } }, { signal: mc.signal });
  modalEl.querySelector("#acct-rb-submit")?.addEventListener("click", async () => {
    const bankId = modalEl.querySelector("#acct-rb-select")?.value;
    if (!bankId) return;
    const payload = {
      keepNotes: Boolean(modalEl.querySelector("#acct-rb-notes")?.checked),
      keepFavorites: Boolean(modalEl.querySelector("#acct-rb-favs")?.checked)
    };
    try {
      const res = await apiRequest(`/api/user/banks/${encodeURIComponent(bankId)}/reset`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      if (signal.aborted) return;
      if (res.bankData) replaceLocalBankCache(bankId, res.bankData);
      clearApiCache("/api/stats");
      close();
      showToast("已重置该题库学习进度", "ok");
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    }
  }, { signal: mc.signal });
};

export const renderDataTabHtml = (ctx = {}) => {
  const policy = getFeaturePolicy();
  const canAi = Boolean(ctx.isAdmin || policy.allowUserAi !== false);
  const transferMode = ctx.isAdmin ? "self_signed" : (policy.progressTransferMode || "self_signed");
  const canBankReset = Boolean(ctx.isAdmin || policy.allowUserBankReset !== false);
  const aiCfg = getLocalAiConfig();
  const hasAi = Boolean(aiCfg.apiKey);
  const aiDesc = !canAi
    ? "管理员已关闭当前组织的 AI 助教使用权限。"
    : (hasAi
      ? `已配置个人独立模型${aiCfg.model ? `（${aiCfg.model}）` : ""}，仅保存在当前浏览器。`
      : "未配置个人模型；可填入 OpenAI 兼容接口密钥，用于刷题解析与智能出题。");
  const transferDesc = transferMode === "off"
    ? "管理员已关闭当前组织的学习进度导入与导出功能。"
    : (transferMode === "export_only"
      ? "当前组织策略仅允许导出个人离线留档，已关闭学习进度导入。"
      : "导出文件自动附带本账号防篡改签名，仅支持本账号跨设备恢复，防止跨账号代导入。");
  const hasBanks = Boolean(ctx.banks?.length);
  return `
    <div class="acct-section acct-section--first">
      <span class="acct-group-lbl">扩展工具与同步</span>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;">
            <strong>AI 助教配置</strong>
            ${canAi
              ? `<span id="acct-ai-tag" class="qs-tag ${hasAi ? "qs-tag--ok" : ""}">${hasAi ? "已配置" : "未配置"}</span>`
              : '<span class="qs-tag">组织已禁用</span>'}
          </div>
          <span id="acct-ai-desc" class="muted-text">${escapeHtml(aiDesc)}</span>
        </div>
        <div class="acct-row-ctrl">
          ${canAi ? '<button type="button" id="acct-ai" class="qs-btn qs-btn--secondary qs-btn--sm">AI 设置</button>' : ""}
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>云端数据同步</strong>
          <span class="muted-text">刷题进度、偏好设置与彩蛋成就默认自动云端同步；多设备切换后可手动立即拉取。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-sync-now" class="qs-btn qs-btn--secondary qs-btn--sm">立即同步</button>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>键盘快捷键速查</strong>
          <span class="muted-text">查看在线刷题、背题与主观题自评的全键盘快捷操作说明。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-shortcuts" class="qs-btn qs-btn--ghost qs-btn--sm">查看快捷键</button>
        </div>
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">备份与迁移</span>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;">
            <strong>学习进度备份（JSON）</strong>
            ${transferMode === "export_only" ? '<span class="qs-tag">仅允许导出</span>' : ""}
            ${transferMode === "off" ? '<span class="qs-tag">组织已禁用</span>' : ""}
          </div>
          <span class="muted-text">${escapeHtml(transferDesc)}</span>
        </div>
        <div class="acct-row-ctrl">
          ${transferMode !== "off" ? '<button type="button" id="acct-exp" class="qs-btn qs-btn--secondary qs-btn--sm">导出进度</button>' : ""}
          ${transferMode === "self_signed" ? '<button type="button" id="acct-imp" class="qs-btn qs-btn--ghost qs-btn--sm">导入进度</button>' : ""}
        </div>
      </div>
    </div>

    <div class="acct-section acct-danger-section">
      <span class="acct-group-lbl">重置与本地维护</span>
      ${hasBanks ? `
        <div class="acct-row">
          <div class="acct-row-text">
            <div class="row-gap" style="gap:6px;">
              <strong>重置单个题库进度</strong>
              ${canBankReset ? "" : '<span class="qs-tag">组织已禁用</span>'}
            </div>
            <span class="muted-text">${canBankReset ? "清空指定题库的作答、错题与斩题记录以重新二刷（可选择保留收藏与笔记）。" : "管理员已关闭当前组织的题库进度重置权限。"}</span>
          </div>
          <div class="acct-row-ctrl">
            ${canBankReset ? '<button type="button" id="acct-reset-bank" class="qs-btn qs-btn--danger-ghost qs-btn--sm">选择题库重置</button>' : ""}
          </div>
        </div>
      ` : ""}
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>清理缓存与恢复默认偏好</strong>
          <span class="muted-text">清理本地临时缓存或将刷题与外观偏好还原为默认值，不会删除云端学习数据。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-clear-cache" class="qs-btn qs-btn--ghost qs-btn--sm">清理本地缓存</button>
          <button type="button" id="acct-reset-prefs" class="qs-btn qs-btn--danger-ghost qs-btn--sm">恢复默认偏好</button>
        </div>
      </div>
    </div>
  `;
};

export const bindDataTab = (container, ctx, signal) => {
  const modalEl = container.querySelector("#acct-modal");
  const syncAiSummary = () => {
    const tagEl = container.querySelector("#acct-ai-tag");
    const descEl = container.querySelector("#acct-ai-desc");
    if (!tagEl || !descEl) return;
    const cfg = getLocalAiConfig();
    const hasAi = Boolean(cfg.apiKey);
    tagEl.textContent = hasAi ? "已配置" : "未配置";
    tagEl.className = `qs-tag ${hasAi ? "qs-tag--ok" : ""}`;
    descEl.textContent = hasAi
      ? `已配置个人独立模型${cfg.model ? `（${cfg.model}）` : ""}，仅保存在当前浏览器。`
      : "未配置个人模型；可填入 OpenAI 兼容接口密钥，用于刷题解析与智能出题。";
  };
  window.addEventListener("qs-ai-config-changed", syncAiSummary, { signal });
  container.querySelector("#acct-ai")?.addEventListener("click", () => ctx.onOpenAi?.(), { signal });
  container.querySelector("#acct-sync-now")?.addEventListener("click", async () => {
    try {
      clearApiCache();
      await ctx.onAuthChanged?.();
      if (!signal.aborted) showToast("已从云端拉取最新进度与偏好", "ok");
    } catch (err) {
      if (!signal.aborted) showToast(err.message || "同步失败", "bad");
    }
  }, { signal });
  container.querySelector("#acct-shortcuts")?.addEventListener("click", () => openShortcutsModal(modalEl, signal), { signal });
  container.querySelector("#acct-exp")?.addEventListener("click", () => exportMyProgressJson(), { signal });
  container.querySelector("#acct-imp")?.addEventListener("click", () => {
    triggerImportMyProgress(async () => { await ctx.onAuthChanged?.(); });
  }, { signal });
  container.querySelector("#acct-reset-bank")?.addEventListener("click", () => {
    openResetBankModal(modalEl, ctx.banks || [], ctx, signal);
  }, { signal });
  container.querySelector("#acct-clear-cache")?.addEventListener("click", () => {
    clearApiCache();
    sessionRemovePrefix("qs_");
    showToast("已清理本地接口与会话缓存", "ok");
  }, { signal });
  container.querySelector("#acct-reset-prefs")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "恢复默认偏好",
      message: "将重置刷题默认习惯、主题外观与更新提示设置为出厂默认值，不影响你的做题记录与错题本。",
      confirmText: "恢复默认",
      danger: true
    });
    if (!ok || signal.aborted) return;
    saveGlobalSettings({
      reciteMode: false,
      autoNext: true,
      shuffleOptions: false,
      eyeCare: false,
      theme: "bay",
      accent: "theme",
      ambient: "soft",
      fontScale: "normal",
      density: "normal",
      immersive: false,
      asideCollapsed: false,
      notesCollapsed: null,
      strategy: "default",
      wrongClearStreak: 1,
      eggMode: "full",
      autoPopupUpdates: false
    });
    applyAppearance(false);
    showToast("已恢复默认偏好设置", "ok");
  }, { signal });
};
