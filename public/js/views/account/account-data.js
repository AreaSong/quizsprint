import {
  apiRequest,
  buildBankOptionsHtml,
  clearApiCache,
  clearLocalAiConfig,
  escapeHtml,
  getFeaturePolicy,
  getLocalAiConfig,
  replaceLocalBankCache,
  saveGlobalSettings,
  saveLocalAiConfig,
  showToast
} from "../../api.js";
import { sessionRemovePrefix } from "../../core/storage.js";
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

export const openShortcutsModal = (modalEl, signal) => {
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
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-rb">关闭</button>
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

const AI_PRESETS = [
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-pro" },
  { id: "qwen", label: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen4-max" },
  { id: "zhipu", label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-5.4" },
  { id: "kimi", label: "Kimi", baseUrl: "https://api.moonshot.cn/v1", model: "kimi-k3.1-pro" },
  { id: "gemini", label: "Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-4-carbon" },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-6.3-astra" },
  { id: "ollama", label: "本地 Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3.8:27b" }
];

const parseBaseHost = (url) => {
  try { return url ? new URL(url).host : ""; } catch { return ""; }
};

const formatAiState = (canAi, cfg) => {
  const hasAi = Boolean(cfg?.apiKey);
  const host = parseBaseHost(cfg?.baseUrl);
  const modelsCount = Array.isArray(cfg?.models) ? cfg.models.length : 0;
  if (!canAi) return { hasAi: false, tag: "组织已禁用", tagCls: "", model: "-", host: "-", modelsText: "-" };
  if (hasAi) {
    return {
      hasAi: true, tag: "个人密钥已就绪", tagCls: "qs-tag--ok",
      model: cfg.model || "未指定模型",
      host: host || cfg.baseUrl || "未设置",
      modelsText: modelsCount ? `已同步 ${modelsCount} 个模型` : "未拉取列表"
    };
  }
  return { hasAi: false, tag: "未配置", tagCls: "", model: "-", host: "-", modelsText: "-" };
};

/** 独立子页「AI 与密钥」（#account?tab=integrations） */
export const renderIntegrationsTabHtml = (ctx = {}) => {
  const canAi = Boolean(ctx.isAdmin || getFeaturePolicy().allowUserAi !== false);
  const ai = formatAiState(canAi, getLocalAiConfig());
  return `
    <div class="acct-section acct-section--first acct-span-full">
      <div class="acct-sec-head">
        <div>
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <span class="acct-group-lbl">${iconSvg("sparkles", 14)}<span>个人 AI 助教配置</span></span>
            <span id="acct-ai-tag" class="qs-tag ${ai.tagCls}">${escapeHtml(ai.tag)}</span>
          </div>
          <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">API Key 仅保存在当前浏览器本地，支持 OpenAI 兼容接口，用于刷题解析、错因诊断与变式出题</div>
        </div>
        ${canAi ? `
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <button type="button" id="acct-ai-test" class="qs-btn qs-btn--secondary qs-btn--sm" ${ai.hasAi ? "" : "hidden"}>测试连通</button>
            <button type="button" id="acct-ai-clear" class="qs-btn qs-btn--sm acct-danger-btn" ${ai.hasAi ? "" : "hidden"}>清空密钥</button>
            <button type="button" id="acct-ai" class="qs-btn qs-btn--primary qs-btn--sm">${ai.hasAi ? "编辑配置" : "配置个人 AI"}</button>
          </div>
        ` : ""}
      </div>
      <div id="acct-ai-metrics" class="acct-hero-strip" style="border-top:0;grid-template-columns:repeat(3,minmax(0,1fr));" ${ai.hasAi ? "" : "hidden"}>
        <div class="acct-hero-chip">
          <span class="acct-hero-chip-lbl">当前模型</span>
          <strong class="acct-hero-chip-val" id="acct-ai-model">${escapeHtml(ai.model)}</strong>
        </div>
        <div class="acct-hero-chip">
          <span class="acct-hero-chip-lbl">接口域名</span>
          <strong class="acct-hero-chip-val" id="acct-ai-host">${escapeHtml(ai.host)}</strong>
        </div>
        <div class="acct-hero-chip">
          <span class="acct-hero-chip-lbl">模型列表状态</span>
          <strong class="acct-hero-chip-val" id="acct-ai-models">${escapeHtml(ai.modelsText)}</strong>
        </div>
      </div>
      <div id="acct-ai-empty" class="acct-row" ${ai.hasAi ? "hidden" : ""}>
        <div class="acct-row-text">
          <strong>${canAi ? "尚未配置个人 AI 密钥" : "当前组织已关闭 AI 助教权限"}</strong>
          <span class="muted-text">${canAi ? "点击下方任意服务商预设一键填入官方接口与最新推荐模型，再填写你的 API Key 即可使用。" : "如需启用刷题 AI 解析，请联系组织管理员在安全中心开启权限。"}</span>
        </div>
      </div>
      ${canAi ? `
        <div class="acct-row" style="border-top:1px solid color-mix(in srgb, var(--line) 65%, transparent);">
          <div class="acct-row-text">
            <strong>常用服务商一键预设</strong>
            <span class="muted-text">点击自动预填对应官方 Base URL 与推荐模型 ID，并打开配置窗填写 API Key。</span>
          </div>
          <div class="acct-accent-row">
            ${AI_PRESETS.map((p) => `<button type="button" class="acct-accent-pill js-ai-preset" data-preset="${escapeHtml(p.id)}" title="${escapeHtml(p.baseUrl)} · ${escapeHtml(p.model)}">${escapeHtml(p.label)}</button>`).join("")}
          </div>
        </div>
      ` : ""}
    </div>

    <div class="acct-section acct-span-full" id="acct-pat-section" hidden></div>
  `;
};

export const bindIntegrationsTab = (container, ctx, signal) => {
  const canAi = Boolean(ctx.isAdmin || getFeaturePolicy().allowUserAi !== false);
  const syncAiSummary = () => {
    const ai = formatAiState(canAi, getLocalAiConfig());
    const tagEl = container.querySelector("#acct-ai-tag");
    const metricsEl = container.querySelector("#acct-ai-metrics");
    const emptyEl = container.querySelector("#acct-ai-empty");
    const modEl = container.querySelector("#acct-ai-model");
    const hostEl = container.querySelector("#acct-ai-host");
    const cntEl = container.querySelector("#acct-ai-models");
    const testBtn = container.querySelector("#acct-ai-test");
    const clearBtn = container.querySelector("#acct-ai-clear");
    const editBtn = container.querySelector("#acct-ai");
    if (tagEl) { tagEl.textContent = ai.tag; tagEl.className = `qs-tag ${ai.tagCls}`; }
    if (metricsEl) metricsEl.hidden = !ai.hasAi;
    if (emptyEl) emptyEl.hidden = ai.hasAi;
    if (modEl) modEl.textContent = ai.model;
    if (hostEl) hostEl.textContent = ai.host;
    if (cntEl) cntEl.textContent = ai.modelsText;
    if (testBtn) testBtn.hidden = !ai.hasAi;
    if (clearBtn) clearBtn.hidden = !ai.hasAi;
    if (editBtn) editBtn.textContent = ai.hasAi ? "编辑配置" : "配置个人 AI";
  };
  window.addEventListener("qs-ai-config-changed", syncAiSummary, { signal });
  container.querySelector("#acct-ai")?.addEventListener("click", () => ctx.onOpenAi?.(), { signal });
  container.querySelector("#acct-ai-test")?.addEventListener("click", async (e) => {
    const cfg = getLocalAiConfig();
    if (!cfg.apiKey) return showToast("请先配置个人 API Key", "bad");
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "测试中...";
    try {
      const res = await apiRequest("/api/ai/models", {
        method: "POST",
        body: JSON.stringify({ aiConfig: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey } })
      });
      if (signal.aborted) return;
      const models = res.models || [];
      if (models.length) {
        saveLocalAiConfig({ ...cfg, models });
        window.dispatchEvent(new CustomEvent("qs-ai-config-changed"));
      }
      showToast(`连通正常，已拉取 ${models.length} 个可用模型`, "ok");
    } catch (err) {
      if (!signal.aborted) showToast(err.message || "AI 接口连通失败", "bad");
    } finally {
      if (!signal.aborted) { btn.disabled = false; btn.textContent = "测试连通"; }
    }
  }, { signal });
  container.querySelector("#acct-ai-clear")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "清空本地 AI 密钥",
      message: "确定清除当前浏览器保存的个人 AI 接口地址与密钥吗？",
      confirmText: "确认清空",
      danger: true
    });
    if (!ok || signal.aborted) return;
    clearLocalAiConfig();
    window.dispatchEvent(new CustomEvent("qs-ai-config-changed"));
    showToast("已清空本地 AI 密钥", "ok");
  }, { signal });
  container.querySelectorAll(".js-ai-preset").forEach((btn) => btn.addEventListener("click", () => {
    const preset = AI_PRESETS.find((p) => p.id === btn.dataset.preset);
    if (!preset) return;
    const prev = getLocalAiConfig();
    saveLocalAiConfig({ baseUrl: preset.baseUrl, apiKey: prev.apiKey || "", model: preset.model, models: [] });
    window.dispatchEvent(new CustomEvent("qs-ai-config-changed"));
    ctx.onOpenAi?.();
    showToast(`已预填 ${preset.label}（${preset.model}），请填写 API Key 后保存`, "ok");
  }, { signal }));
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
    <div class="acct-section acct-section--first acct-span-full">
      <div class="acct-hero-strip" style="border-top:0;">
        <button type="button" class="acct-hero-chip is-btn" id="acct-asset-mastered-btn" title="点击前往已斩题本">
          <span class="acct-hero-chip-lbl">已斩题</span>
          <strong class="acct-hero-chip-val" id="acct-asset-mastered">-</strong>
        </button>
        <button type="button" class="acct-hero-chip is-btn" id="acct-asset-wrong-btn" title="点击前往我的错题本">
          <span class="acct-hero-chip-lbl">待攻克错题</span>
          <strong class="acct-hero-chip-val" id="acct-asset-wrong">-</strong>
        </button>
        <button type="button" class="acct-hero-chip is-btn" id="acct-asset-notes-btn" title="点击前往笔记与复习讲义">
          <span class="acct-hero-chip-lbl">个人笔记</span>
          <strong class="acct-hero-chip-val" id="acct-asset-notes">-</strong>
        </button>
        <div class="acct-hero-chip">
          <span class="acct-hero-chip-lbl">浏览器本地占用</span>
          <strong class="acct-hero-chip-val" id="acct-asset-storage">-</strong>
        </div>
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("layers", 14)}<span>云端同步与数据留痕</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>云端数据同步</strong>
          <span class="muted-text">刷题进度、偏好设置与彩蛋成就默认自动同步；多设备切换后可手动拉取最新状态。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-sync-now" class="qs-btn qs-btn--secondary qs-btn--sm">立即同步</button>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>数据导出留痕与合规</strong>
          <span class="muted-text">所有个人数据导出均记录东八区毫秒级留痕，支持随时核查或查阅《隐私政策》。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-go-traces" class="qs-btn qs-btn--secondary qs-btn--sm">导出留痕 →</button>
          <button type="button" id="acct-privacy" class="qs-btn qs-btn--ghost qs-btn--sm">隐私政策 ↗</button>
        </div>
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("copy", 14)}<span>防篡改备份与导出</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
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
          <strong>个人考试成绩单（Excel）</strong>
          <span class="muted-text">将你在本平台提交过的全部正式/模拟考成绩导出为标准 .xlsx 表格留档。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-exp-subs" class="qs-btn qs-btn--secondary qs-btn--sm">导出成绩单</button>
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
          <span class="muted-text">清理本地临时缓存或将刷题与外观偏好还原为默认值，不会删除云端学习数据与成就装扮。</span>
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
  container.querySelector("#acct-asset-mastered-btn")?.addEventListener("click", () => ctx.onNavigate?.("learning", { tab: "mastered" }), { signal });
  container.querySelector("#acct-asset-wrong-btn")?.addEventListener("click", () => ctx.onNavigate?.("learning", { tab: "wrong" }), { signal });
  container.querySelector("#acct-asset-notes-btn")?.addEventListener("click", () => ctx.onNavigate?.("learning", { tab: "notes" }), { signal });
  container.querySelector("#acct-go-traces")?.addEventListener("click", () => {
    container.querySelector('.acct-nav-btn[data-tab="devices"]')?.click();
  }, { signal });
  container.querySelector("#acct-privacy")?.addEventListener("click", () => ctx.onNavigate?.("legal", { tab: "privacy" }), { signal });
  container.querySelector("#acct-exp")?.addEventListener("click", () => exportMyProgressJson(), { signal });
  container.querySelector("#acct-imp")?.addEventListener("click", () => triggerImportMyProgress(async () => { await ctx.onAuthChanged?.(); }), { signal });
  container.querySelector("#acct-exp-subs")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await fetch("/api/user/submissions/export.xlsx", { credentials: "same-origin" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.msg || "暂无可导出的考试成绩记录");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const cd = res.headers.get("content-disposition") || "";
      const m = cd.match(/filename\*=UTF-8''([^;]+)/i);
      a.download = m ? decodeURIComponent(m[1]) : "QuizSprint-考试成绩单.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("个人考试成绩单 Excel 已开始下载", "ok");
    } catch (err) {
      if (!signal.aborted) showToast(err.message || "导出成绩单失败", "bad");
    } finally {
      if (!signal.aborted) btn.disabled = false;
    }
  }, { signal });
  container.querySelector("#acct-reset-bank")?.addEventListener("click", () => openResetBankModal(modalEl, ctx.banks || [], ctx, signal), { signal });
  container.querySelector("#acct-clear-cache")?.addEventListener("click", () => {
    clearApiCache();
    sessionRemovePrefix("qs_");
    showToast("已清理本地接口与会话缓存", "ok");
  }, { signal });
  container.querySelector("#acct-reset-prefs")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "恢复默认偏好",
      message: "将重置刷题习惯、自动解析、背题遮罩、主题外观与更新提示设置为出厂默认值，不影响你的做题记录、错题本与成就装扮。",
      confirmText: "恢复默认",
      danger: true
    });
    if (!ok || signal.aborted) return;
    saveGlobalSettings({
      reciteMode: false, reciteMask: false, showAnalysis: false, autoNext: true, shuffleOptions: false, eyeCare: false,
      theme: "bay", accent: "theme", ambient: "soft", fontScale: "normal", density: "normal", immersive: false,
      asideCollapsed: false, notesCollapsed: null, strategy: "default", wrongClearStreak: 1, eggMode: "full",
      autoPopupUpdates: false, showUpdateDot: false, reducedMotion: false
    });
    applyAppearance(false);
    syncUpdateRedDots();
    showToast("已恢复默认偏好设置并同步", "ok");
  }, { signal });

  Promise.all([
    apiRequest("/api/stats/detail", { signal }).catch(() => null),
    navigator.storage?.estimate?.().catch(() => null)
  ]).then(([st, est]) => {
    if (signal.aborted) return;
    const banks = Array.isArray(st?.bankMastery) ? st.bankMastery : [];
    const wrong = banks.reduce((s, b) => s + Number(b.wrongCount || 0), 0);
    const notes = banks.reduce((s, b) => s + Number(b.notesCount || 0), 0);
    const mastered = banks.reduce((s, b) => s + Number(b.masteredCount || 0), 0);
    const usage = Number(est?.usage || 0);
    const kb = usage >= 1048576 ? `${(usage / 1048576).toFixed(2)} MB` : (usage ? `${(usage / 1024).toFixed(1)} KB` : "约 0 KB");
    const setTxt = (id, v) => { const el = container.querySelector(id); if (el) el.textContent = v; };
    setTxt("#acct-asset-mastered", `${mastered} 题`);
    setTxt("#acct-asset-wrong", `${wrong} 题`);
    setTxt("#acct-asset-notes", `${notes} 条`);
    setTxt("#acct-asset-storage", kb);
  });
};
