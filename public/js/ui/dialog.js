/**
 * 全站单源头模态对话框、自定义遮罩托管与图片灯箱组件（Dialog / Modal Backdrop / Image Lightbox）。
 *
 * 定位与职责：
 * - 替代浏览器原生 `alert` / `confirm` / `prompt`，提供统一主题、动效退出与栈顶 `Escape` / 遮罩防拖选误关；
 * - 提供 `createModalBackdrop` / `bindModalBackdropClose` 与 `initGlobalModalDismiss`，统一托管全站所有动态与持久模态遮罩；
 * - 通用表单弹窗 `openFormDialog` 内置 `select` / `checkbox` / `checkboxes` / `textarea` / `number` 等字段渲染，
 *   自动与 `native-controls.js` 的下拉、日期、校验接管器协同；
 * - 全屏图片灯箱 `openImageLightbox` 严格校验安全 URL 协议白名单（含 `/uploads/`、待办附件与文档中心配图）。
 *
 * 使用示例：
 * ```js
 * import { openConfirmDialog, openFormDialog, createModalBackdrop, bindModalBackdropClose, openImageLightbox } from "/js/ui/dialog.js";
 * const ok = await openConfirmDialog({ title: "删除题库", message: "删除后不可恢复", danger: true });
 * const { backdrop, close } = createModalBackdrop({ html: "...", signal });
 * const closeStatic = bindModalBackdropClose(modalEl, () => { modalEl.hidden = true; }, { signal, reusable: true });
 * ```
 */
import { escapeHtml } from "../api.js";
import { renderCheckboxHtml, renderSwitchHtml } from "./controls.js";
import { iconSvg } from "./icons.js";
import { enhanceModalBackdrop, renderModalShellHtml } from "./modal-shell.js";
import { animateOutAndHide, animateOutAndRemove, cancelPendingMotion, showAnimated } from "./motion.js";

export { enhanceModalBackdrop, renderModalShellHtml };

const renderSelectFieldHtml = (id, f) => `
  <label><span>${escapeHtml(f.label)}</span>
    <select id="${id}" name="${escapeHtml(f.name)}"${f.required ? " required" : ""}>
      ${(f.options || []).map((o) => `<option value="${escapeHtml(o.value)}" ${String(o.value) === String(f.value ?? "") ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
    </select>
  </label>
`;

const renderCheckboxesFieldHtml = (f) => {
  const selected = new Set((f.value || []).map(String));
  return `
    <div>
      <div style="font-size:0.8125rem;font-weight:600;margin-bottom:6px;">${escapeHtml(f.label)}</div>
      <div style="max-height:180px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--line);border-radius:6px;background:var(--surface-soft);">
        ${(f.options || []).map((o) => renderCheckboxHtml({
          name: f.name,
          value: o.value,
          label: o.label,
          checked: selected.has(String(o.value)),
          className: "row-gap",
          attrs: ""
        })).join("")}
      </div>
    </div>
  `;
};

const renderTextareaFieldHtml = (id, f) => {
  const rows = Math.max(3, Math.min(20, Number(f.rows) || 6));
  const attrs = [
    f.required ? "required" : "",
    f.placeholder ? `placeholder="${escapeHtml(f.placeholder)}"` : ""
  ].filter(Boolean).join(" ");
  const monoStyle = f.mono ? ' style="font-family:var(--font-mono,monospace);font-size:0.78rem;line-height:1.55;"' : "";
  return `
    <label><span>${escapeHtml(f.label)}</span>
      <textarea id="${id}" name="${escapeHtml(f.name)}" rows="${rows}" ${attrs}${monoStyle}>${escapeHtml(f.value ?? "")}</textarea>
    </label>
  `;
};

const renderFieldHtml = (f) => {
  const id = `dlg_f_${f.name}`;
  if (f.type === "select") return renderSelectFieldHtml(id, f);
  if (f.type === "checkboxes") return renderCheckboxesFieldHtml(f);
  if (f.type === "checkbox") return renderSwitchHtml({ id, name: f.name, label: f.label, checked: Boolean(f.value), variant: "row" });
  if (f.type === "textarea") return renderTextareaFieldHtml(id, f);
  const type = f.type || "text";
  const attrs = [
    f.required ? "required" : "",
    f.min != null ? `min="${f.min}"` : "",
    f.max != null ? `max="${f.max}"` : "",
    f.step != null ? `step="${escapeHtml(String(f.step))}"` : "",
    f.placeholder ? `placeholder="${escapeHtml(f.placeholder)}"` : ""
  ].filter(Boolean).join(" ");
  return `
    <label><span>${escapeHtml(f.label)}</span>
      <input id="${id}" name="${escapeHtml(f.name)}" type="${escapeHtml(type)}" value="${escapeHtml(f.value ?? "")}" ${attrs}>
    </label>
  `;
};

const closeAnimatedBackdrop = (backdrop, done) => {
  if (backdrop._isClosing) return;
  backdrop._isClosing = true;
  animateOutAndRemove(backdrop, { leavingClass: "modal-closing", timeoutMs: 150, onDone: done });
};

/** 打开静态持久 `.modal-backdrop` 弹窗（自动取消尚未结束的退场状态，并在微任务后统一增强壳层） */
export const openStaticModal = (backdrop) => {
  if (!backdrop) return;
  const wasHidden = Boolean(backdrop.hidden);
  if (wasHidden) {
    backdrop.classList.remove("is-settled");
    delete backdrop.dataset.qsSettledBound;
  }
  showAnimated(backdrop, { leavingClass: "modal-closing" });
  enhanceModalBackdrop(backdrop);
  queueMicrotask(() => enhanceModalBackdrop(backdrop));
};

/** 播放统一退场动效后隐藏静态持久 `.modal-backdrop` 弹窗（无障碍降级时同步隐藏） */
export const closeStaticModal = (backdrop, onDone) => {
  animateOutAndHide(backdrop, { leavingClass: "modal-closing", timeoutMs: 150, onDone });
};

/**
 * 打开全站统一确认弹窗（替代原生 `confirm`）。
 *
 * @param {object} [opts]
 * @param {string} [opts.title="确认操作"] - 弹窗标题
 * @param {string} [opts.message=""] - 正文说明（自动保留换行）
 * @param {string} [opts.confirmText="确定"] - 确认按钮文案
 * @param {string} [opts.cancelText="取消"] - 取消按钮文案（传空串可作纯提示框）
 * @param {boolean} [opts.danger=false] - 高危红色主按钮
 * @param {boolean} [opts.threeState=false] - 为 `true` 时关闭/遮罩返回 `null`，取消返回 `false`，确认返回 `true`
 * @param {AbortSignal} [opts.signal] - 可选视图生命周期信号（路由切换时自动取消并关闭弹窗）
 * @returns {Promise<boolean|null>}
 */
export const openConfirmDialog = ({
  title = "确认操作",
  message = "",
  confirmText = "确定",
  cancelText = "取消",
  danger = false,
  threeState = false,
  signal
} = {}) =>
  new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.innerHTML = `
      <div class="modal-card modal-shell qs-confirm-card" style="max-width:416px;">
        <div class="qs-confirm-main">
          <span class="qs-confirm-ico ${danger ? "is-danger" : "is-info"}" aria-hidden="true">${iconSvg(danger ? "alert" : "check", 18)}</span>
          <div class="qs-confirm-body">
            <div class="qs-confirm-head">
              <h3>${escapeHtml(title)}</h3>
              <button type="button" class="qs-modal-close js-dlg-dismiss" title="关闭 (Esc)" aria-label="关闭弹窗">${iconSvg("x", 15)}</button>
            </div>
            ${message ? `<p class="qs-confirm-msg">${escapeHtml(message)}</p>` : ""}
          </div>
        </div>
        <div class="qs-confirm-foot">
          ${cancelText ? `<button type="button" class="qs-btn qs-btn--secondary qs-confirm-btn js-dlg-no">${escapeHtml(cancelText)}</button>` : ""}
          <button type="button" class="qs-btn qs-confirm-btn ${danger ? "qs-confirm-danger" : "qs-btn--primary"} js-dlg-yes">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      closeAnimatedBackdrop(backdrop, () => resolve(val));
    };
    const dismiss = bindModalBackdropClose(backdrop, () => finish(threeState ? null : false), { signal, animated: false });
    if (signal?.aborted) return;
    document.body.appendChild(backdrop);
    backdrop.querySelector(".js-dlg-dismiss").addEventListener("click", dismiss);
    backdrop.querySelector(".js-dlg-no")?.addEventListener("click", () => finish(false));
    backdrop.querySelector(".js-dlg-yes").addEventListener("click", () => finish(true));
    backdrop.querySelector(".js-dlg-yes").focus();
  });

/**
 * 打开全站统一表单输入弹窗（替代原生 `prompt` 与重复手写小表单弹窗）。
 *
 * @param {object} opts
 * @param {string} [opts.title="输入信息"] - 弹窗标题
 * @param {string} [opts.description=""] - 顶部说明文字
 * @param {Array<{name:string,label:string,type?:string,value?:any,options?:Array<{value:string,label:string}>,required?:boolean,min?:number|string,max?:number|string,step?:number|string,rows?:number,mono?:boolean,placeholder?:string}>} [opts.fields=[]] - 表单字段声明
 * @param {string} [opts.submitText="确定"] - 提交按钮文案
 * @param {boolean} [opts.danger=false] - 高危红色提交按钮
 * @param {number} [opts.maxWidth=460] - 最大宽度 px（自动钳制在 360~820）
 * @param {AbortSignal} [opts.signal] - 可选视图生命周期信号（路由切换时自动关闭并返回 `null`）
 * @returns {Promise<Record<string, any>|null>} 取消返回 `null`，提交返回字段键值对象
 */
export const openFormDialog = ({ title = "输入信息", description = "", fields = [], submitText = "确定", danger = false, maxWidth = 460, signal }) =>
  new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    const widthPx = Math.max(360, Math.min(820, Number(maxWidth) || 460));
    backdrop.innerHTML = `
      <div class="modal-card modal-shell" style="max-width:${widthPx}px;">
        <div class="modal-head">
          <h3>${escapeHtml(title)}</h3>
          <button type="button" class="qs-modal-close js-dlg-cancel" title="关闭 (Esc)" aria-label="关闭弹窗">${iconSvg("x", 16)}</button>
        </div>
        <form class="js-dlg-form">
          <div class="modal-body stack-form">
            ${description ? `<p class="muted-text" style="margin:0 0 4px;line-height:1.6;">${escapeHtml(description)}</p>` : ""}
            ${fields.map(renderFieldHtml).join("")}
          </div>
          <div class="modal-foot" style="justify-content:flex-end;">
            <button type="button" class="btn ghost js-dlg-cancel">取消</button>
            <button type="submit" class="btn ${danger ? "danger" : "primary"}">${escapeHtml(submitText)}</button>
          </div>
        </form>
      </div>
    `;

    let settled = false;
    const close = (val) => {
      if (settled) return;
      settled = true;
      closeAnimatedBackdrop(backdrop, () => resolve(val));
    };
    const cancel = bindModalBackdropClose(backdrop, () => close(null), { signal, animated: false });
    if (signal?.aborted) return;
    document.body.appendChild(backdrop);

    backdrop.querySelectorAll(".js-dlg-cancel").forEach((b) => b.addEventListener("click", cancel));
    backdrop.querySelector(".js-dlg-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields) {
        if (f.type === "checkboxes") {
          out[f.name] = [...backdrop.querySelectorAll(`input[name="${f.name}"]:checked`)].map((i) => i.value);
        } else {
          const el = backdrop.querySelector(`#dlg_f_${f.name}`);
          out[f.name] = f.type === "checkbox" ? Boolean(el.checked) : (f.type === "number" ? Number(el.value) : el.value);
        }
      }
      close(out);
    });

    const first = backdrop.querySelector("input, select, textarea");
    first?.focus();
  });

let modalDismissInited = false;
const LIGHTBOX_IMG_SELECTOR = "img.q-img, .md-content img, .answer-img-wrap img, .search-detail-body img, .q-table-detail-box img, img.cl-todo-thumb";

const SAFE_LIGHTBOX_URL_RE = /^(?:\/(?:uploads|api\/admin\/todo\/assets|api\/docs\/asset|api\/feedback\/assets)\/|https?:\/\/|data:image\/(?:png|jpeg|jpg|webp|gif);base64,)/i;

/**
 * 打开全屏图片放大灯箱，校验白名单协议并支持适应屏幕与 1:1 原图尺寸切换。
 *
 * @param {string} src - 图片 URL（仅放行 `/uploads/`、待办附件、文档配图接口、`http(s)` 或安全 `data:image/*`）
 * @param {string} [alt=""] - 标题与图片替代文本
 * @param {object} [opts]
 * @param {AbortSignal} [opts.signal] - 可选视图生命周期信号（路由切换自动关闭灯箱）
 */
export const openImageLightbox = (src, alt = "", { signal } = {}) => {
  const cleanSrc = String(src || "").trim();
  if (!cleanSrc || !SAFE_LIGHTBOX_URL_RE.test(cleanSrc) || signal?.aborted) return;
  const isDocShot = cleanSrc.startsWith("/api/docs/asset/");
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `
    <div class="modal-card img-lightbox-card">
      <div class="modal-head">
        <h3 style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:60vw;">${escapeHtml(alt || "试题配图预览")}</h3>
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="btn ghost tiny js-lb-zoom">原图尺寸</button>
          <button type="button" class="qs-modal-close js-lb-close" title="关闭 (Esc)" aria-label="关闭图片预览">${iconSvg("x", 16)}</button>
        </div>
      </div>
      <div class="img-lightbox-stage${isDocShot ? " is-doc-shot" : ""}">
        <img src="${escapeHtml(cleanSrc)}" alt="${escapeHtml(alt || "试题配图预览")}" decoding="async">
      </div>
    </div>
  `;
  const close = bindModalBackdropClose(backdrop, () => closeAnimatedBackdrop(backdrop, () => {}), { signal, animated: false });
  document.body.appendChild(backdrop);
  const img = backdrop.querySelector("img");
  const zoomBtn = backdrop.querySelector(".js-lb-zoom");
  const toggleZoom = () => {
    const actual = img.classList.toggle("is-actual");
    zoomBtn.textContent = actual ? "适应屏幕" : "原图尺寸";
  };
  backdrop.querySelector(".js-lb-close").addEventListener("click", close);
  zoomBtn.addEventListener("click", toggleZoom);
  img.addEventListener("click", toggleZoom);
};

const closeBackdrop = (backdrop) => {
  if (!backdrop || backdrop.dataset.lockDismiss === "1") return;
  if (typeof backdrop._closeModal === "function") {
    backdrop._closeModal();
    return;
  }
  const closeBtn = backdrop.querySelector("[data-modal-close]");
  if (closeBtn) {
    closeBtn.click();
    return;
  }
  closeStaticModal(backdrop);
};

/**
 * 为自定义 `.modal-backdrop` 弹窗注册统一关闭回调，自动接入 `initGlobalModalDismiss()` 的
 * 遮罩空白点击（带 `mousedown` 防拖选误关校验）与栈顶 `Escape` 退出，避免各弹窗重复写 `keydown(Escape)` 或裸 `click`。
 *
 * @param {HTMLElement|null} backdrop - 模态遮罩节点
 * @param {() => void} onClose - 关闭时执行的清理回调（默认单次幂等；持久复用遮罩传 `reusable: true`）
 * @param {object} [opts]
 * @param {AbortSignal} [opts.signal] - 可选视图生命周期信号（路由切换时自动关闭弹窗并解绑钩子）
 * @param {boolean} [opts.reusable=false] - 为 `true` 时支持静态持久遮罩反复显隐（仅在 `signal` 中止时解绑 `_closeModal`）
 * @returns {() => void} 关闭函数
 */
export const bindModalBackdropClose = (backdrop, onClose, { signal, reusable = false, animated = true } = {}) => {
  if (backdrop) cancelPendingMotion(backdrop);
  const runClose = (immediate = false) => {
    if (!immediate && animated && backdrop?.classList?.contains?.("modal-closing")) return;
    if (!animated || immediate || !backdrop || backdrop.hidden) {
      if (backdrop) cancelPendingMotion(backdrop);
      onClose?.();
      return;
    }
    animateOutAndHide(backdrop, { leavingClass: "modal-closing", timeoutMs: 150, onDone: () => onClose?.() });
  };
  if (reusable) {
    const close = () => { runClose(false); };
    const dispose = () => {
      if (backdrop && backdrop._closeModal === close) delete backdrop._closeModal;
      // WHY: 仅在遮罩当前处于打开态时回调 onClose，避免已隐藏的静态遮罩在视图卸载时误触发关闭副作用
      if (!backdrop?.hidden) runClose(true);
    };
    if (backdrop) backdrop._closeModal = close;
    if (signal) {
      if (signal.aborted) dispose();
      else signal.addEventListener("abort", dispose, { once: true });
    }
    return close;
  }
  let closed = false;
  const finish = (immediate) => {
    if (closed) return;
    closed = true;
    // WHY: 主动关闭弹窗时立即解绑外部视图 signal，避免反复开关弹窗在视图级 signal 上累积闭包引用
    signal?.removeEventListener?.("abort", onAbort);
    if (backdrop && backdrop._closeModal === close) delete backdrop._closeModal;
    runClose(immediate);
  };
  const close = () => finish(false);
  const onAbort = () => finish(true);
  if (backdrop) backdrop._closeModal = close;
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return close;
};

/**
 * 创建并挂载标准 `.modal-backdrop` 容器，自动接入全站遮罩点击与栈顶 `Escape` 关闭。
 *
 * @param {object} [opts]
 * @param {string} [opts.className=""] - 追加到遮罩节点的类名
 * @param {string} [opts.html=""] - 初始内部 HTML
 * @param {() => void} [opts.onClose] - 关闭移除后的附加清理回调
 * @param {AbortSignal} [opts.signal] - 可选视图生命周期信号
 * @returns {{ backdrop: HTMLDivElement, close: () => void }}
 */
export const createModalBackdrop = ({ className = "", html = "", onClose, signal } = {}) => {
  const backdrop = document.createElement("div");
  backdrop.className = ["modal-backdrop", className].filter(Boolean).join(" ");
  if (html) backdrop.innerHTML = html;
  if (!signal?.aborted && typeof document !== "undefined" && document.body) {
    document.body.appendChild(backdrop);
  }
  enhanceModalBackdrop(backdrop);
  queueMicrotask(() => enhanceModalBackdrop(backdrop));
  const close = bindModalBackdropClose(backdrop, () => {
    closeAnimatedBackdrop(backdrop, () => onClose?.());
  }, { signal, animated: false });
  return { backdrop, close };
};

const handleGlobalModalClick = (e, mouseDownBackdrop) => {
  if (mouseDownBackdrop && e.target === mouseDownBackdrop && !mouseDownBackdrop.hidden && !mouseDownBackdrop.classList?.contains?.("modal-closing")) {
    closeBackdrop(mouseDownBackdrop);
    return;
  }
  const closeBtn = e.target instanceof Element ? e.target.closest("[data-modal-close]") : null;
  if (closeBtn) {
    const owner = closeBtn.closest(".modal-backdrop");
    // WHY: 仅对已注册 _closeModal 的托管遮罩执行统一关闭，避免与未绑定 _closeModal 且依赖 closeBtn.click() 兜底的旧弹窗产生递归
    if (owner && !owner.hidden && !owner.classList?.contains?.("modal-closing") && owner.dataset?.lockDismiss !== "1" && typeof owner._closeModal === "function") {
      owner._closeModal();
      return;
    }
  }
  const labBtn = e.target instanceof Element ? e.target.closest(".js-open-se-lab[data-lab]") : null;
  if (labBtn) {
    e.preventDefault();
    import("../labs/se-lab-modal.js").then((m) => m.openSeLabModal(labBtn.dataset.lab)).catch(() => {});
    return;
  }
  const img = e.target instanceof Element ? e.target.closest(LIGHTBOX_IMG_SELECTOR) : null;
  if (img && !img.closest(".img-lightbox-stage")) {
    e.preventDefault();
    openImageLightbox(img.getAttribute("src"), img.alt || "");
  }
};

/**
 * 全局初始化模态弹窗遮罩空白处点击关闭、`[data-modal-close]` 托管按钮关闭、最顶层 `Escape` 退出、交互实验快捷打开与配图灯箱委托（幂等）。
 */
export const initGlobalModalDismiss = () => {
  if (modalDismissInited) return;
  modalDismissInited = true;
  let mouseDownBackdrop = null;

  document.addEventListener("mousedown", (e) => {
    const t = e.target;
    mouseDownBackdrop = t instanceof Element && t.classList.contains("modal-backdrop") && !t.hidden && !t.classList.contains("modal-closing") ? t : null;
  });

  document.addEventListener("click", (e) => {
    const target = mouseDownBackdrop;
    mouseDownBackdrop = null;
    handleGlobalModalClick(e, target);
  });

  if (typeof MutationObserver !== "undefined" && document.body) {
    const mo = new MutationObserver((records) => {
      for (const rec of records) {
        const el = rec.target instanceof Element ? rec.target : null;
        const owner = el?.closest?.(".modal-backdrop");
        if (owner && !owner.hidden) enhanceModalBackdrop(owner);
        for (const node of rec.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.classList.contains("modal-backdrop")) enhanceModalBackdrop(node);
          else if (node.classList.contains("modal-card")) enhanceModalBackdrop(node.closest(".modal-backdrop"));
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.isComposing) return;
    const openModals = [...document.querySelectorAll(".modal-backdrop")].filter((el) => !el.hidden && !el.classList?.contains?.("modal-closing"));
    if (!openModals.length) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    closeBackdrop(openModals[openModals.length - 1]);
  });
};
