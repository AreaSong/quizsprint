import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openImageLightbox } from "../../ui/dialog.js";
import { openImageAnnotator } from "../../ui/image-annotator.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

const FB_STATUS_LABEL = {
  unread: ["待处理", "qs-tag--warn"],
  read: ["已阅", ""],
  resolved: ["已处理", "qs-tag--ok"]
};

const FB_KIND_OPTS = [
  { value: "suggestion", label: "功能建议" },
  { value: "bug", label: "问题求助" },
  { value: "content", label: "题库纠错" },
  { value: "docs", label: "文档改进" }
];
const FB_KIND_MAP = Object.fromEntries(FB_KIND_OPTS.map((k) => [k.value, k.label]));
const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ""));
  reader.onerror = () => reject(new Error("读取图片失败"));
  reader.readAsDataURL(file);
});

/** 独立子页「我的反馈」（#account?tab=feedback） */
export const renderFeedbackTabHtml = () => `
  <div class="acct-section acct-section--first acct-span-full">
    <div class="acct-sec-head">
      <div>
        <span class="acct-group-lbl">${iconSvg("note", 14)}<span>提交新反馈或功能建议</span></span>
        <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">支持直接 Ctrl / Cmd + V 粘贴截图或拖拽图片（最多 3 张），你的每一条反馈都会直达管理员处理队列</div>
      </div>
      ${renderSegmentedHtml({
        items: FB_KIND_OPTS,
        activeValue: "suggestion",
        dataAttr: "fb-kind",
        ariaLabel: "选择反馈类型"
      })}
    </div>
    <form id="acct-new-fb-form" style="padding:14px 18px;display:flex;flex-direction:column;gap:10px;">
      <textarea id="acct-fb-content" rows="3" maxlength="500" placeholder="请详细描述你遇到的问题、功能建议，或想补充纠错的题库/文档内容（支持直接粘贴/拖拽截图，Ctrl / Cmd + Enter 快捷提交）…" style="width:100%;resize:vertical;min-height:78px;font-size:0.84rem;line-height:1.55;" required></textarea>
      <div id="acct-fb-img-strip" class="row-gap" style="gap:8px;flex-wrap:wrap;" hidden></div>
      <div class="row-gap" style="justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div class="row-gap" style="gap:10px;flex-wrap:wrap;">
          <label class="qs-btn qs-btn--secondary qs-btn--sm" style="cursor:pointer;" id="acct-fb-img-pick" title="支持 PNG / JPG / WebP / GIF，单张 ≤ 2 MB">
            <span id="acct-fb-img-lbl">添加截图 (0/${MAX_IMAGES})</span>
            <input id="acct-fb-img-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
          </label>
          <span id="acct-fb-counter" class="muted-text" style="font-size:0.75rem;font-variant-numeric:tabular-nums;">0 / 500 字</span>
        </div>
        <button type="submit" id="acct-fb-submit" class="qs-btn qs-btn--primary qs-btn--sm">提交反馈</button>
      </div>
    </form>
  </div>
  <div class="acct-section acct-span-full">
    <div class="acct-sec-head">
      <div>
        <span class="acct-group-lbl">${iconSvg("bell", 14)}<span>历史反馈与管理员回复 <span id="acct-fb-total"></span></span></span>
        <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">按时间倒序保留最近 50 条反馈记录、附带截图与处理状态</div>
      </div>
      <div id="acct-fb-filter-slot">
        ${renderSegmentedHtml({
          items: [{ value: "all", label: "全部" }, { value: "pending", label: "待处理" }, { value: "replied", label: "已回复" }],
          activeValue: "all",
          dataAttr: "fb-filter",
          ariaLabel: "筛选历史反馈"
        })}
      </div>
    </div>
    <div id="acct-fb-page-list" style="padding:14px 18px;"><div class="muted-text" style="font-size:0.82rem;">正在加载反馈记录...</div></div>
  </div>
`;

export const bindFeedbackTab = (container, signal) => {
  const listEl = container.querySelector("#acct-fb-page-list");
  const totalEl = container.querySelector("#acct-fb-total");
  const contentEl = container.querySelector("#acct-fb-content");
  const counterEl = container.querySelector("#acct-fb-counter");
  const imgStripEl = container.querySelector("#acct-fb-img-strip");
  const imgLblEl = container.querySelector("#acct-fb-img-lbl");
  const imgInputEl = container.querySelector("#acct-fb-img-file");
  const submitBtn = container.querySelector("#acct-fb-submit");
  let selectedKind = "suggestion";
  let activeFilter = "all";
  let cachedItems = [];
  let attachedImages = [];

  const renderImgStrip = () => {
    if (imgLblEl) imgLblEl.textContent = `添加截图 (${attachedImages.length}/${MAX_IMAGES})`;
    if (!imgStripEl) return;
    imgStripEl.hidden = !attachedImages.length;
    imgStripEl.innerHTML = attachedImages.map((img, i) => `
      <div style="position:relative;display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--surface-soft);">
        <img src="${escapeHtml(img.url)}" alt="反馈截图 ${i + 1}" class="js-fb-edit-img" data-idx="${i}" data-url="${escapeHtml(img.url)}" title="点击放大并标注（框选 / 箭头 / 马赛克 / 文字）" style="width:86px;height:60px;object-fit:cover;cursor:pointer;display:block;">
        <span style="position:absolute;left:3px;bottom:3px;padding:1px 5px;border-radius:4px;background:rgba(15,23,42,0.72);color:#fff;font-size:10px;pointer-events:none;">标注</span>
        <button type="button" class="js-fb-rm-img" data-idx="${i}" title="移除该截图" aria-label="移除该截图" style="position:absolute;top:2px;right:2px;width:18px;height:18px;border:0;border-radius:50%;background:rgba(15,23,42,0.75);color:#fff;font-size:12px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;">×</button>
      </div>
    `).join("");
  };

  const uploadImageFiles = async (files) => {
    const list = [...(files || [])].filter((f) => f && /^image\/(png|jpeg|webp|gif)$/i.test(f.type));
    if (!list.length) return;
    for (const file of list) {
      if (attachedImages.length >= MAX_IMAGES) {
        showToast(`最多只能附加 ${MAX_IMAGES} 张截图`, "bad");
        break;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        showToast(`图片「${file.name || "截图"}」超过 2 MB 上限`, "bad");
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const res = await apiRequest("/api/feedback/image", { method: "POST", body: JSON.stringify({ dataUrl }), signal });
        if (signal.aborted) return;
        attachedImages.push({ file: res.file, url: res.url });
        renderImgStrip();
      } catch (err) {
        if (!signal.aborted) showToast(err.message || "截图上传失败", "bad");
      }
    }
  };

  const renderList = () => {
    if (!listEl) return;
    const filtered = activeFilter === "pending"
      ? cachedItems.filter((it) => it.status !== "resolved")
      : (activeFilter === "replied" ? cachedItems.filter((it) => Boolean(it.adminReply) || it.status === "resolved") : cachedItems);
    if (totalEl) totalEl.textContent = cachedItems.length ? `(${cachedItems.length})` : "";
    if (!filtered.length) {
      const emptyMsg = cachedItems.length
        ? "当前筛选条件下暂无匹配的反馈记录。"
        : "还没有提交过反馈；有想法或问题随时可以在上方告诉我们。";
      listEl.innerHTML = `<div class="muted-text" style="padding:18px 0;text-align:center;font-size:0.82rem;">${emptyMsg}</div>`;
      return;
    }
    listEl.innerHTML = `<div class="acct-fb-list" style="max-height:none;">${filtered.map((it) => {
      const [stTxt, stCls] = FB_STATUS_LABEL[it.status] || FB_STATUS_LABEL.unread;
      const kindTxt = FB_KIND_MAP[it.kind] || "意见反馈";
      const imgsHtml = Array.isArray(it.images) && it.images.length
        ? `<div class="row-gap" style="gap:8px;flex-wrap:wrap;margin-top:8px;">${it.images.map((u, idx) => `<img src="${escapeHtml(u)}" alt="反馈截图 ${idx + 1}" class="js-fb-preview-img" data-url="${escapeHtml(u)}" style="width:88px;height:62px;object-fit:cover;border-radius:7px;border:1px solid var(--line);cursor:zoom-in;">`).join("")}</div>`
        : "";
      return `
        <div class="acct-fb-card">
          <div class="row-gap" style="justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <span class="qs-tag">${escapeHtml(kindTxt)}</span>
              <span class="qs-tag ${stCls}">${stTxt}</span>
            </div>
            <span class="muted-text" style="font-size:0.74rem;">${escapeHtml(formatShanghaiDateTime(it.createdAt))}</span>
          </div>
          <div style="font-size:0.84rem;color:var(--ink);line-height:1.58;white-space:pre-wrap;">${escapeHtml(it.content)}</div>
          ${imgsHtml}
          ${it.adminReply ? `<div class="acct-fb-reply"><strong>管理员回复</strong>：${escapeHtml(it.adminReply)}</div>` : ""}
        </div>
      `;
    }).join("")}</div>`;
  };

  const reload = async () => {
    if (!listEl) return;
    try {
      const res = await apiRequest("/api/user/feedback?limit=50", { fresh: true, signal });
      if (signal.aborted) return;
      cachedItems = res.items || [];
      renderList();
    } catch (err) {
      if (!signal.aborted) listEl.textContent = err.message || "加载失败";
    }
  };

  container.addEventListener("click", (e) => {
    const rmBtn = e.target.closest(".js-fb-rm-img");
    if (rmBtn) {
      attachedImages.splice(Number(rmBtn.dataset.idx), 1);
      renderImgStrip();
      return;
    }
    const editImg = e.target.closest(".js-fb-edit-img");
    if (editImg) {
      const idx = Number(editImg.dataset.idx);
      const cur = attachedImages[idx];
      if (!cur) return;
      openImageAnnotator({
        src: cur.url,
        title: `标注反馈截图 #${idx + 1}`,
        signal,
        onSave: async (dataUrl) => {
          const res = await apiRequest("/api/feedback/image", { method: "POST", body: JSON.stringify({ dataUrl }), signal });
          if (signal.aborted) return;
          attachedImages[idx] = { file: res.file, url: res.url };
          renderImgStrip();
          showToast("标注后的截图已更新替换", "ok");
        }
      });
      return;
    }
    const imgEl = e.target.closest(".js-fb-preview-img");
    if (imgEl?.dataset.url) openImageLightbox(imgEl.dataset.url, "反馈截图预览", { signal });
  }, { signal });

  imgInputEl?.addEventListener("change", async () => {
    await uploadImageFiles(imgInputEl.files);
    imgInputEl.value = "";
  }, { signal });

  contentEl?.addEventListener("paste", async (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const files = items.filter((it) => it.kind === "file" && /^image\//i.test(it.type)).map((it) => it.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    await uploadImageFiles(files);
  }, { signal });

  contentEl?.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); }, { signal });
  contentEl?.addEventListener("drop", async (e) => {
    const files = [...(e.dataTransfer?.files || [])].filter((f) => /^image\//i.test(f.type));
    if (!files.length) return;
    e.preventDefault();
    await uploadImageFiles(files);
  }, { signal });

  container.querySelectorAll("[data-fb-kind]").forEach((btn) => btn.addEventListener("click", () => {
    selectedKind = btn.dataset.fbKind || "suggestion";
    container.querySelectorAll("[data-fb-kind]").forEach((b) => b.classList.toggle("is-active", b.dataset.fbKind === selectedKind));
  }, { signal }));

  container.querySelectorAll("[data-fb-filter]").forEach((btn) => btn.addEventListener("click", () => {
    activeFilter = btn.dataset.fbFilter || "all";
    container.querySelectorAll("[data-fb-filter]").forEach((b) => b.classList.toggle("is-active", b.dataset.fbFilter === activeFilter));
    renderList();
  }, { signal }));

  const syncCounter = () => {
    if (counterEl && contentEl) counterEl.textContent = `${contentEl.value.length} / 500 字`;
  };
  contentEl?.addEventListener("input", syncCounter, { signal });
  contentEl?.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      container.querySelector("#acct-new-fb-form")?.requestSubmit();
    }
  }, { signal });

  container.querySelector("#acct-new-fb-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const content = contentEl?.value.trim();
    if (!content) return showToast("请输入反馈内容", "bad");
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "提交中..."; }
    try {
      await apiRequest("/api/feedback", {
        method: "POST",
        body: JSON.stringify({ kind: selectedKind, content, images: attachedImages.map((x) => x.file), route: "#account?tab=feedback" })
      });
      if (signal.aborted) return;
      if (contentEl) contentEl.value = "";
      attachedImages = [];
      renderImgStrip();
      syncCounter();
      showToast("已提交给管理员，感谢反馈！", "ok");
      await reload();
    } catch (err) {
      if (!signal.aborted) showToast(err.message || "提交失败", "bad");
    } finally {
      if (!signal.aborted && submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "提交反馈"; }
    }
  }, { signal });

  return reload();
};
