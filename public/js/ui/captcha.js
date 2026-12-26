/**
 * 全站单源头离线 SVG 图形人机验证组件（供登录智能触发、自主注册、账号找回预检复用）。
 */
import { apiRequest, escapeHtml } from "../api.js";

export const mountCaptchaWidget = (slotEl, { scene = "general", label = "人机验证" } = {}) => {
  let captchaId = "";
  let currentScene = scene;
  let visible = false;
  let loading = false;

  const ensureDom = () => {
    if (!slotEl || slotEl.querySelector(".qs-captcha-row")) return;
    slotEl.innerHTML = `
      <label class="qs-captcha-field">
        <span>${escapeHtml(label)}</span>
        <div class="qs-captcha-row">
          <input type="text" class="qs-captcha-input" maxlength="4" autocomplete="off" spellcheck="false" placeholder="输入右侧 4 位字符">
          <button type="button" class="qs-captcha-img-btn" title="看不清？点击刷新图形验证码" aria-label="刷新图形验证码">
            <img class="qs-captcha-img" alt="图形验证码" width="116" height="38">
          </button>
        </div>
      </label>
    `;
    const inp = slotEl.querySelector(".qs-captcha-input");
    inp?.addEventListener("input", () => {
      const clean = inp.value.replace(/[^0-9a-zA-Z]+/g, "").toUpperCase().slice(0, 4);
      if (inp.value !== clean) inp.value = clean;
    });
    slotEl.querySelector(".qs-captcha-img-btn")?.addEventListener("click", () => {
      void refresh(currentScene, true);
    });
  };

  const refresh = async (nextScene = currentScene, focusInput = false) => {
    if (!slotEl || loading) return false;
    currentScene = nextScene || "general";
    loading = true;
    try {
      const res = await apiRequest(`/api/auth/captcha?scene=${encodeURIComponent(currentScene)}`, { fresh: true });
      if (res.mode === "off") {
        hide();
        return false;
      }
      ensureDom();
      captchaId = res.captchaId || "";
      const img = slotEl.querySelector(".qs-captcha-img");
      if (img && res.svg) img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(res.svg)}`;
      const inp = slotEl.querySelector(".qs-captcha-input");
      if (inp) inp.value = "";
      slotEl.hidden = false;
      visible = true;
      if (focusInput) inp?.focus();
      return true;
    } catch {
      ensureDom();
      const img = slotEl.querySelector(".qs-captcha-img");
      if (img) {
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="116" height="38" viewBox="0 0 116 38"><rect width="116" height="38" rx="7" fill="#f1f5f9"/><text x="58" y="23" text-anchor="middle" fill="#64748b" font-size="11" font-family="sans-serif">点击重试</text></svg>')}`;
      }
      slotEl.hidden = false;
      visible = true;
      return false;
    } finally {
      loading = false;
    }
  };

  const hide = () => {
    captchaId = "";
    visible = false;
    if (slotEl) {
      slotEl.hidden = true;
      const inp = slotEl.querySelector(".qs-captcha-input");
      if (inp) inp.value = "";
    }
  };

  const getPayload = () => {
    if (!visible || !captchaId) return {};
    const code = slotEl?.querySelector(".qs-captcha-input")?.value.trim() || "";
    return { captchaId, captchaCode: code };
  };

  const focus = () => slotEl?.querySelector(".qs-captcha-input")?.focus();
  const isVisible = () => visible;

  return { refresh, hide, getPayload, focus, isVisible };
};
