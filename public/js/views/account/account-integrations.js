import { apiRequest, clearLocalAiConfig, escapeHtml, getFeaturePolicy, getLocalAiConfig, saveLocalAiConfig, showToast } from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { mountAccountApiKeysSection } from "./account-api-keys.js";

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
