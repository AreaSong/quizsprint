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
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { applyAppearance } from "../../features/appearance/appearance.js";
import { syncUpdateRedDots } from "../../features/shell/update-notice.js";
import { exportMyProgressJson, triggerImportMyProgress } from "../../features/shell/site-shell.js";
import { renderSwitchHtml } from "../../ui/controls.js";
import { bindModalBackdropClose, openConfirmDialog, openStaticModal } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { mountAccountApiKeysSection } from "./account-api-keys.js";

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

const FB_STATUS_LABEL = { unread: ["待处理", "qs-tag--warn"], read: ["已阅", ""], resolved: ["已处理", "qs-tag--ok"] };

const openShortcutsModal = (modalEl, signal) => {
  if (!modalEl) return;
  const mc = new AbortController();
  modalEl.innerHTML = `
    <div class="modal-card" style="max-width:520px;width:min(92vw,520px);">
      <div class="modal-head" style="margin-bottom:12px;">
        <h3 style="margin:0;font-size:1rem;">键盘快捷键速查</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-kbd">关闭</button>
      </div>
      <div class="acct-kbd-list">
        ${SHORTCUT_ITEMS.map(([k, desc]) => `<div class="acct-kbd-row"><span class="acct-kbd-desc">${escapeHtml(desc)}</span><kbd class="acct-kbd">${escapeHtml(k)}</kbd></div>`).join("")}
      </div>
    </div>
  `;
  openStaticModal(modalEl);
  const close = bindModalBackdropClose(modalEl, () => { mc.abort(); modalEl.hidden = true; modalEl.innerHTML = ""; }, { signal });
  modalEl.querySelector(".js-close-kbd")?.addEventListener("click", close, { signal: mc.signal });
};

const openResetBankModal = async (modalEl, banks, ctx, signal) => {
  if (!modalEl || !banks?.length) return showToast("当前没有可重置的题库", "bad");
  const mc = new AbortController();
  modalEl.innerHTML = `
    <div class="modal-card" style="max-width:460px;width:min(92vw,460px);">
      <div class="modal-head" style="margin-bottom:10px;">
        <h3 style="margin:0;font-size:1rem;">重置单题库学习进度</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-rb">取消</button>
      </div>
      <p class="muted-text" style="margin:0 0 12px;font-size:0.8125rem;">将清空所选题库的作答记录、错题标记与斩题状态，适合整库二刷。</p>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <label style="display:flex;flex-direction:column;gap:4px;font-size:0.8125rem;">
          <span>选择目标题库</span>
          <select id="acct-rb-select">${buildBankOptionsHtml(banks, ctx.activeBankId || banks[0]?.id, { showCount: true })}</select>
        </label>
        ${renderSwitchHtml({ id: "acct-rb-notes", label: "保留本题库的全部笔记", checked: true, variant: "row", className: "acct-pref-row", wrapAttrs: 'style="padding:2px 0;"' })}
        ${renderSwitchHtml({ id: "acct-rb-favs", label: "保留本题库的全部收藏", checked: true, variant: "row", className: "acct-pref-row", wrapAttrs: 'style="padding:2px 0;"' })}
      </div>
      <div class="row-gap" style="justify-content:flex-end;gap:8px;margin-top:16px;">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-rb">取消</button>
        <button type="button" id="acct-rb-submit" class="qs-btn qs-btn--danger qs-btn--sm">确认重置</button>
      </div>
    </div>
  `;
  openStaticModal(modalEl);
  const close = bindModalBackdropClose(modalEl, () => { mc.abort(); modalEl.hidden = true; modalEl.innerHTML = ""; }, { signal });
  modalEl.querySelectorAll(".js-close-rb").forEach((b) => b.addEventListener("click", close, { signal: mc.signal }));
  modalEl.querySelector("#acct-rb-submit")?.addEventListener("click", async () => {
    const bankId = modalEl.querySelector("#acct-rb-select")?.value;
    if (!bankId) return;
    try {
      const res = await apiRequest(`/api/user/banks/${encodeURIComponent(bankId)}/reset`, {
        method: "POST",
        body: JSON.stringify({
          keepNotes: Boolean(modalEl.querySelector("#acct-rb-notes")?.checked),
          keepFavorites: Boolean(modalEl.querySelector("#acct-rb-favs")?.checked)
        })
      });
      if (signal.aborted) return;
      if (res.bankData) replaceLocalBankCache(bankId, res.bankData);
      clearApiCache("/api/stats");
      close();
      showToast("已重置该题库学习进度", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal: mc.signal });
};

/** 独立子页「AI 与密钥」（#account?tab=integrations） */
export const renderIntegrationsTabHtml = (ctx = {}) => {
  const canAi = Boolean(ctx.isAdmin || getFeaturePolicy().allowUserAi !== false);
  const aiCfg = getLocalAiConfig();
  const hasAi = Boolean(aiCfg.apiKey);
  const aiDesc = !canAi
    ? "管理员已关闭当前组织的 AI 助教使用权限。"
    : (hasAi
      ? `已配置个人独立模型${aiCfg.model ? `（${aiCfg.model}）` : ""}，仅保存在当前浏览器。`
      : "未配置个人模型；可填入 OpenAI 兼容接口密钥，用于刷题解析与智能出题。");
  return `
    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("sparkles", 14)}<span>个人 AI 助教配置</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;">
            <strong>OpenAI 兼容接口密钥</strong>
            ${canAi ? `<span id="acct-ai-tag" class="qs-tag ${hasAi ? "qs-tag--ok" : ""}">${hasAi ? "已配置" : "未配置"}</span>` : '<span class="qs-tag">组织已禁用</span>'}
          </div>
          <span id="acct-ai-desc" class="muted-text">${escapeHtml(aiDesc)}</span>
        </div>
        <div class="acct-row-ctrl">
          ${canAi ? '<button type="button" id="acct-ai" class="qs-btn qs-btn--secondary qs-btn--sm">AI 设置</button>' : ""}
        </div>
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("list", 14)}<span>效率快捷键</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>键盘快捷键速查</strong>
          <span class="muted-text">查看在线刷题、背题遮罩与主观题自评的全键盘快捷操作表。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-shortcuts" class="qs-btn qs-btn--secondary qs-btn--sm">查看快捷键</button>
        </div>
      </div>
    </div>

    <div class="acct-section acct-span-full" id="acct-pat-section" hidden></div>
  `;
};

export const bindIntegrationsTab = (container, ctx, signal) => {
  const modalEl = container.querySelector("#acct-modal");
  const syncAiSummary = () => {
    const tagEl = container.querySelector("#acct-ai-tag");
    const descEl = container.querySelector("#acct-ai-desc");
    if (!tagEl || !descEl) return;
    const cfg = getLocalAiConfig();
    const hasAi = Boolean(cfg.apiKey);
    tagEl.textContent = hasAi ? "已配置" : "未配置";
    tagEl.className = `qs-tag ${hasAi ? "qs-tag--ok" : ""}`;
    descEl.textContent = hasAi ? `已配置个人独立模型${cfg.model ? `（${cfg.model}）` : ""}，仅保存在当前浏览器。` : "未配置个人模型；可填入 OpenAI 兼容接口密钥，用于刷题解析与智能出题。";
  };
  window.addEventListener("qs-ai-config-changed", syncAiSummary, { signal });
  container.querySelector("#acct-ai")?.addEventListener("click", () => ctx.onOpenAi?.(), { signal });
  container.querySelector("#acct-shortcuts")?.addEventListener("click", () => openShortcutsModal(modalEl, signal), { signal });
  return mountAccountApiKeysSection(container, signal);
};

/** 独立子页「数据与维护」（#account?tab=data） */
export const renderDataTabHtml = (ctx = {}) => {
  const policy = getFeaturePolicy();
  const transferMode = ctx.isAdmin ? "self_signed" : (policy.progressTransferMode || "self_signed");
  const canBankReset = Boolean(ctx.isAdmin || policy.allowUserBankReset !== false);
  const transferDesc = transferMode === "off"
    ? "管理员已关闭当前组织的学习进度导入与导出功能。"
    : (transferMode === "export_only"
      ? "当前组织策略仅允许导出个人离线留档，已关闭学习进度导入。"
      : "导出文件自动附带本账号防篡改签名，仅支持本账号跨设备恢复，防止跨账号代导入。");
  const hasBanks = Boolean(ctx.banks?.length);
  return `
    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("layers", 14)}<span>云端同步与学习资产</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>云端数据同步</strong>
          <span class="muted-text">刷题进度、偏好设置与彩蛋成就默认自动同步；多设备切换后可手动拉取。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-sync-now" class="qs-btn qs-btn--secondary qs-btn--sm">立即同步</button>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>个人学习资产与存储</strong>
          <span id="acct-assets-desc" class="muted-text">正在统计斩题、错题、笔记与本地存储占用...</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-go-notes" class="qs-btn qs-btn--secondary qs-btn--sm">笔记与讲义 →</button>
        </div>
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("copy", 14)}<span>防篡改备份与迁移</span></span>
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
          ${transferMode === "self_signed" ? '<button type="button" id="acct-imp" class="qs-btn qs-btn--secondary qs-btn--sm">导入进度</button>' : ""}
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>数据权利与合规说明</strong>
          <span class="muted-text">查阅《隐私政策》了解你的数据导出留痕、更正与账号注销流程。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-privacy" class="qs-btn qs-btn--ghost qs-btn--sm">隐私政策 ↗</button>
        </div>
      </div>
    </div>

    <div class="acct-section acct-danger-section acct-span-full">
      <span class="acct-group-lbl">${iconSvg("alert", 14)}<span>重置与本地维护</span></span>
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
            ${canBankReset ? '<button type="button" id="acct-reset-bank" class="qs-btn qs-btn--sm acct-danger-btn">选择题库重置</button>' : ""}
          </div>
        </div>
      ` : ""}
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>清理缓存与恢复默认偏好</strong>
          <span class="muted-text">清理本地临时缓存或将刷题与外观偏好还原为默认值，不会删除云端学习数据。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-clear-cache" class="qs-btn qs-btn--secondary qs-btn--sm">清理本地缓存</button>
          <button type="button" id="acct-reset-prefs" class="qs-btn qs-btn--sm acct-danger-btn">恢复默认偏好</button>
        </div>
      </div>
    </div>
  `;
};

export const bindDataTab = (container, ctx, signal) => {
  const modalEl = container.querySelector("#acct-modal");
  container.querySelector("#acct-sync-now")?.addEventListener("click", async () => {
    try { clearApiCache(); await ctx.onAuthChanged?.(); if (!signal.aborted) showToast("已从云端拉取最新进度与偏好", "ok"); }
    catch (err) { if (!signal.aborted) showToast(err.message || "同步失败", "bad"); }
  }, { signal });
  container.querySelector("#acct-go-notes")?.addEventListener("click", () => ctx.onNavigate?.("learning", { tab: "notes" }), { signal });
  container.querySelector("#acct-privacy")?.addEventListener("click", () => ctx.onNavigate?.("legal", { tab: "privacy" }), { signal });
  container.querySelector("#acct-exp")?.addEventListener("click", () => exportMyProgressJson(), { signal });
  container.querySelector("#acct-imp")?.addEventListener("click", () => triggerImportMyProgress(async () => { await ctx.onAuthChanged?.(); }), { signal });
  container.querySelector("#acct-reset-bank")?.addEventListener("click", () => openResetBankModal(modalEl, ctx.banks || [], ctx, signal), { signal });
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
      reciteMode: false, autoNext: true, shuffleOptions: false, eyeCare: false, theme: "bay", accent: "theme",
      ambient: "soft", fontScale: "normal", density: "normal", immersive: false, asideCollapsed: false,
      notesCollapsed: null, strategy: "default", wrongClearStreak: 1, eggMode: "full",
      autoPopupUpdates: false, showUpdateDot: false, reducedMotion: false
    });
    applyAppearance(false);
    syncUpdateRedDots();
    showToast("已恢复默认偏好设置", "ok");
  }, { signal });
  const assetsEl = container.querySelector("#acct-assets-desc");
  if (assetsEl) {
    Promise.all([apiRequest("/api/stats/detail", { signal }).catch(() => null), navigator.storage?.estimate?.().catch(() => null)]).then(([st, est]) => {
      if (signal.aborted) return;
      const banks = Array.isArray(st?.bankMastery) ? st.bankMastery : [];
      const wrong = banks.reduce((s, b) => s + Number(b.wrongCount || 0), 0);
      const notes = banks.reduce((s, b) => s + Number(b.notesCount || 0), 0);
      const mastered = banks.reduce((s, b) => s + Number(b.masteredCount || 0), 0);
      const kb = est?.usage ? `${(est.usage / 1024).toFixed(1)} KB` : "";
      assetsEl.textContent = `已沉淀 ${mastered} 题斩题 · ${wrong} 题错题 · ${notes} 条个人笔记${kb ? ` · 浏览器存储占用约 ${kb}` : ""}`;
    });
  }
};

/** 独立子页「我的反馈」（#account?tab=feedback） */
export const renderFeedbackTabHtml = () => `
  <div class="acct-section acct-span-full">
    <span class="acct-group-lbl">${iconSvg("note", 14)}<span>提交新反馈或功能建议</span></span>
    <form id="acct-new-fb-form" class="acct-row" style="align-items:stretch;flex-wrap:wrap;gap:10px;">
      <select id="acct-fb-kind" style="height:34px;font-size:0.82rem;min-width:120px;">
        <option value="suggestion">功能建议</option>
        <option value="bug">问题求助</option>
        <option value="content">题库纠错</option>
        <option value="docs">文档改进</option>
      </select>
      <input id="acct-fb-content" type="text" maxlength="500" placeholder="描述你遇到的问题、建议或想补充的题库/文档内容…" style="flex:1;min-width:220px;height:34px;font-size:0.82rem;" required>
      <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">提交反馈</button>
    </form>
  </div>
  <div class="acct-section acct-span-full">
    <span class="acct-group-lbl">${iconSvg("bell", 14)}<span>历史反馈与管理员回复</span></span>
    <div id="acct-fb-page-list" style="padding:14px 18px;"><div class="muted-text" style="font-size:0.82rem;">正在加载反馈记录...</div></div>
  </div>
`;

export const bindFeedbackTab = (container, signal) => {
  const listEl = container.querySelector("#acct-fb-page-list");
  const reload = async () => {
    if (!listEl) return;
    try {
      const res = await apiRequest("/api/user/feedback?limit=50", { fresh: true, signal });
      if (signal.aborted) return;
      const items = res.items || [];
      listEl.innerHTML = items.length ? `<div class="acct-fb-list" style="max-height:none;">${items.map((it) => {
        const [stTxt, stCls] = FB_STATUS_LABEL[it.status] || FB_STATUS_LABEL.unread;
        return `<div class="acct-fb-card"><div class="row-gap" style="justify-content:space-between;gap:8px;margin-bottom:5px;"><span class="qs-tag ${stCls}">${stTxt}</span><span class="muted-text" style="font-size:0.74rem;">${escapeHtml(formatShanghaiDateTime(it.createdAt))}</span></div><div style="font-size:0.84rem;color:var(--ink);line-height:1.55;">${escapeHtml(it.content)}</div>${it.adminReply ? `<div class="acct-fb-reply"><strong>管理员回复</strong>：${escapeHtml(it.adminReply)}</div>` : ""}</div>`;
      }).join("")}</div>` : '<div class="muted-text" style="padding:16px 0;text-align:center;">还没有提交过反馈；有想法随时可以在上方告诉我们。</div>';
    } catch (err) { if (!signal.aborted) listEl.textContent = err.message || "加载失败"; }
  };
  container.querySelector("#acct-new-fb-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const kind = container.querySelector("#acct-fb-kind")?.value || "suggestion";
    const inp = container.querySelector("#acct-fb-content");
    const content = inp?.value.trim();
    if (!content) return;
    try {
      await apiRequest("/api/feedback", { method: "POST", body: JSON.stringify({ kind, content, route: "#account?tab=feedback" }) });
      if (inp) inp.value = "";
      showToast("已提交给管理员，感谢反馈！", "ok");
      await reload();
    } catch (err) { showToast(err.message || "提交失败", "bad"); }
  }, { signal });
  return reload();
};
