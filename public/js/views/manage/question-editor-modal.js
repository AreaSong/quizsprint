import { apiRequest, escapeHtml, LETTERS, showToast, TYPE_LABELS } from "../../api.js";
import { LAB_KIND_META, parseLabSpec } from "../../labs/lab-grader.js";
import { renderInlineMarkdown, renderRichMarkdown } from "../../ui/markdown.js";

const fileToDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ""));
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

const ANS_HINTS = {
  "0": "填正确选项正文或字母（如 A）",
  "1": "多个选项用 | 分隔，也可直接填字母如 AB",
  "2": "多个空用 | 分隔，按空顺序判分",
  "3": "填 正确 或 错误",
  "4": "支持多行与 Markdown / $LaTeX$ 公式 / 代码块",
  "5": "多个选项用 | 分隔，或填字母组合",
  "6": "支持多行与 Markdown 代码块（```）、表格（| col |），不拆 | 符号",
  "7": "每行一步，按【正确顺序】依次录入（刷题时自动打乱供拖动）",
  "8": "每行一组配对，格式：左侧项目 => 右侧对应项（刷题时自动打乱右侧）",
  "9": "填写参考解析/答案说明（支持 Markdown），并在上方通过向导或 JSON 配置交互实验"
};

const LAB_TEMPLATES = {
  pert: { kind: "pert", preset: "fig92" },
  dfd: { kind: "dfd", mode: "review", challengeId: "c1" },
  decision: { kind: "decision", caseId: "d1" },
  blackbox: { kind: "blackbox", caseId: "b1" },
  whitebox: { kind: "whitebox", caseId: "w1" },
  os_sched: { kind: "os_sched", caseId: "s1" },
  os_banker: { kind: "os_banker", caseId: "bk1" },
  os_paging: { kind: "os_paging", caseId: "p1" },
  os_disk: { kind: "os_disk", caseId: "dk1" },
  os_mem: { kind: "os_mem", caseId: "m1" }
};

const formatOptionTextForEditor = (seed) => {
  const t = seed?.type || "0";
  if (t === "9" && seed?.options?.[0]) {
    try { return JSON.stringify(JSON.parse(seed.options[0]), null, 2); } catch { return seed.options[0]; }
  }
  return (seed?.options || []).join("\n");
};

const buildEditorShellHtml = (seed, isNew, isClone, imageCount, ansImgCount, chapters = []) => {
  const t = seed?.type || "0";
  const ansVal = (t === "4" || t === "6" || t === "9")
    ? (seed?.answers || []).join("\n\n")
    : (t === "7" || t === "8" ? (seed?.answers || []).join("\n") : (seed?.answers || []).join(" | "));
  const titleText = isClone ? "克隆新题" : (isNew ? "单题录入" : "编辑试题");
  const chapterOptionsHtml = chapters.map((c) => `<option value="${escapeHtml(c)}"></option>`).join("");
  return `
  <div class="modal-card modal-shell" style="max-width:700px;">
    <div class="modal-head">
      <h3>${titleText}</h3>
      <div class="row-gap" style="gap:6px;">
        <button id="ed-toggle-preview" type="button" class="qs-btn qs-btn--secondary qs-btn--sm">实时预览</button>
        <button id="ed-close" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
      </div>
    </div>
    <form id="ed-form">
      <div class="modal-body stack-form">
        <div id="ed-preview-box" class="panel" style="padding:12px;background:var(--surface-soft);" hidden></div>
        <div id="ed-edit-fields" class="stack-form">
          <div class="row-gap">
            <label style="flex:1;"><span>题型</span><select id="ed-type">${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}" ${t === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
            <label style="flex:1;"><span>章节</span><input id="ed-chapter" list="ed-chapter-list" value="${escapeHtml(seed?.chapter || "")}" placeholder="可选，可下拉联想已有章节"><datalist id="ed-chapter-list">${chapterOptionsHtml}</datalist></label>
            <label style="flex:1;"><span>难度</span><select id="ed-diff">${["简单", "中等", "困难"].map((d) => `<option ${seed?.difficulty === d ? "selected" : ""}>${d}</option>`).join("")}</select></label>
          </div>
          <label><span>题干（支持 Markdown / $公式$ 与 Ctrl/Cmd+V 粘贴截图）</span><textarea id="ed-title" rows="3" required>${escapeHtml(seed?.title || "")}</textarea></label>
          <div>
            <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
              <span style="font-size:0.8125rem;font-weight:600;">题干配图（<span id="ed-img-cnt">${imageCount}</span> 张，看题可见）</span>
              <label class="qs-btn qs-btn--ghost qs-btn--sm">上传题干图<input id="ed-img-file" type="file" accept="image/*" hidden></label>
            </div>
            <div id="ed-img-list" class="row-gap"></div>
          </div>
          <div id="ed-lab-helper" class="panel" style="padding:10px;background:var(--surface-soft);" hidden>
            <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
              <label style="flex:1;min-width:180px;"><span>交互实验引擎类型</span>
                <select id="ed-lab-kind">${Object.entries(LAB_KIND_META).map(([k, m]) => `<option value="${k}">${escapeHtml(m.label)} (${k})</option>`).join("")}</select>
              </label>
              <button type="button" id="ed-lab-apply-tpl" class="qs-btn qs-btn--soft qs-btn--sm" style="align-self:flex-end;">套用预设 JSON 模板</button>
              <button type="button" id="ed-lab-format" class="qs-btn qs-btn--ghost qs-btn--sm" style="align-self:flex-end;">格式化校验</button>
            </div>
          </div>
          <label id="ed-opt-wrap"><span id="ed-opt-label">选项（每行一个；填空/简答/实操/拖动题留空）</span><textarea id="ed-options" rows="4">${escapeHtml(formatOptionTextForEditor(seed))}</textarea></label>
          <label>
            <span id="ed-ans-label">答案</span>
            <textarea id="ed-answers" rows="4" required aria-label="参考答案" placeholder="输入标准答案...">${escapeHtml(ansVal)}</textarea>
            <span id="ed-ans-hint" class="muted-text" style="font-size:0.7188rem;font-weight:400;"></span>
          </label>
          <div>
            <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
              <span style="font-size:0.8125rem;font-weight:600;">答案配图（<span id="ed-ans-img-cnt">${ansImgCount}</span> 张，翻看答案后显示）</span>
              <label class="qs-btn qs-btn--ghost qs-btn--sm">上传答案图<input id="ed-ans-img-file" type="file" accept="image/*" hidden></label>
            </div>
            <div id="ed-ans-img-list" class="row-gap"></div>
          </div>
          <label><span>解析（支持 Markdown 代码、表格与 $公式$）</span><textarea id="ed-analysis" rows="2">${escapeHtml(seed?.analysis || "")}</textarea></label>
        </div>
      </div>
      <div class="modal-foot">
        <span class="muted-text" style="font-size:0.75rem;">支持截图粘贴自动上传 · Esc 关闭</span>
        <div class="row-gap" style="gap:6px;">
          <button type="button" id="ed-cancel" class="qs-btn qs-btn--ghost qs-btn--sm">取消</button>
          ${isNew ? '<button type="button" id="ed-save-next" class="qs-btn qs-btn--secondary qs-btn--sm">保存并录下一题</button>' : ""}
          <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">保存试题</button>
        </div>
      </div>
    </form>
  </div>`;
};

const parseAnswersForType = (typeVal, rawAns) => {
  if (typeVal === "4" || typeVal === "6" || typeVal === "9") return rawAns.trim() ? [rawAns.trim()] : [];
  if (typeVal === "7" || typeVal === "8") return rawAns.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return rawAns.split("|").map((s) => s.trim()).filter(Boolean);
};

const renderEditorThumbs = (modal, arr, listSel, cntSel, cls) => {
  modal.querySelector(cntSel).textContent = String(arr.length);
  modal.querySelector(listSel).innerHTML = arr.map((src, i) => `
    <div style="position:relative;">
      <img src="${escapeHtml(src)}" style="width:72px;height:72px;object-fit:cover;border-radius:6px;border:1px solid var(--line);">
      <button type="button" class="qs-btn qs-btn--danger qs-btn--sm ${cls}" data-idx="${i}" title="移除此图片" aria-label="移除此图片" style="position:absolute;top:-6px;right:-6px;height:20px;min-width:20px;padding:0 5px;">×</button>
    </div>
  `).join("");
};

const createEditorImageUploader = (modal, images, answerImages, sig) => {
  const syncAllThumbs = () => {
    renderEditorThumbs(modal, images, "#ed-img-list", "#ed-img-cnt", "js-rm-img");
    renderEditorThumbs(modal, answerImages, "#ed-ans-img-list", "#ed-ans-img-cnt", "js-rm-ans-img");
  };
  const uploadDataUrl = async (dataUrl, targetArr) => {
    try {
      const res = await apiRequest("/api/upload/image", { method: "POST", body: JSON.stringify({ dataUrl }) });
      if (sig.aborted) return;
      targetArr.push(res.url);
      syncAllThumbs();
      showToast("图片已上传", "ok");
    } catch (err) { if (!sig.aborted) showToast(err.message, "bad"); }
  };
  const bindPasteUpload = (el, targetArr) => el.addEventListener("paste", async (e) => {
    const imgItem = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith("image/"));
    if (imgItem) { e.preventDefault(); await uploadDataUrl(await fileToDataUrl(imgItem.getAsFile()), targetArr); }
  }, { signal: sig });
  syncAllThumbs();
  modal.querySelector("#ed-img-list").addEventListener("click", (e) => { const rm = e.target.closest(".js-rm-img"); if (rm) { images.splice(Number(rm.dataset.idx), 1); syncAllThumbs(); } }, { signal: sig });
  modal.querySelector("#ed-ans-img-list").addEventListener("click", (e) => { const rm = e.target.closest(".js-rm-ans-img"); if (rm) { answerImages.splice(Number(rm.dataset.idx), 1); syncAllThumbs(); } }, { signal: sig });
  modal.querySelector("#ed-img-file").addEventListener("change", async (e) => { const f = e.target.files?.[0]; if (f) await uploadDataUrl(await fileToDataUrl(f), images); e.target.value = ""; }, { signal: sig });
  modal.querySelector("#ed-ans-img-file").addEventListener("change", async (e) => { const f = e.target.files?.[0]; if (f) await uploadDataUrl(await fileToDataUrl(f), answerImages); e.target.value = ""; }, { signal: sig });
  bindPasteUpload(modal.querySelector("#ed-title"), images);
  bindPasteUpload(modal.querySelector("#ed-answers"), answerImages);
  return { syncAllThumbs };
};

export const openQuestionEditorModal = (modal, { bankId, item, cloneFrom = null, chapters = [], onSaved, viewSignal }) => {
  const isNew = !item;
  const seed = item || cloneFrom || null;
  const images = [...(seed?.images || [])];
  const answerImages = [...(seed?.answerImages || [])];
  const chapterPool = [...new Set(chapters.filter(Boolean))];
  const mc = new AbortController();
  const sig = mc.signal;
  viewSignal?.addEventListener("abort", () => mc.abort(), { once: true });

  let previewOn = false;
  modal.hidden = false;
  modal.innerHTML = buildEditorShellHtml(seed, isNew, Boolean(cloneFrom), images.length, answerImages.length, chapterPool);

  const optsEl = modal.querySelector("#ed-options");
  const labHelper = modal.querySelector("#ed-lab-helper");
  const labKindSel = modal.querySelector("#ed-lab-kind");
  const syncTypeHint = () => {
    const t = modal.querySelector("#ed-type").value;
    modal.querySelector("#ed-ans-hint").textContent = ANS_HINTS[t] || "";
    modal.querySelector("#ed-opt-label").textContent = t === "9" ? "交互实验配置 JSON（支持下方格式化校验）" : "选项（每行一个；填空/简答/实操/拖动题留空）";
    modal.querySelector("#ed-opt-wrap").hidden = ["2", "3", "4", "6", "7", "8"].includes(t);
    labHelper.hidden = t !== "9";
    if (t === "9") {
      try { const p = JSON.parse(optsEl.value.trim()); if (p?.kind && LAB_KIND_META[p.kind]) labKindSel.value = p.kind; } catch { /* ignore */ }
    }
  };
  const uploader = createEditorImageUploader(modal, images, answerImages, sig);
  syncTypeHint();

  const closeModal = () => { mc.abort(); modal.hidden = true; modal.innerHTML = ""; };
  modal.querySelector("#ed-close").addEventListener("click", closeModal, { signal: sig });
  modal.querySelector("#ed-cancel").addEventListener("click", closeModal, { signal: sig });
  modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); }, { signal: sig });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); closeModal(); } }, { signal: sig });
  modal.querySelector("#ed-type").addEventListener("change", syncTypeHint, { signal: sig });
  modal.querySelector("#ed-lab-apply-tpl").addEventListener("click", () => {
    const k = labKindSel.value;
    optsEl.value = JSON.stringify(LAB_TEMPLATES[k] || { kind: k }, null, 2);
    showToast(`已填入 ${LAB_KIND_META[k]?.label || k} 模板`, "ok");
  }, { signal: sig });
  modal.querySelector("#ed-lab-format").addEventListener("click", () => {
    try {
      const parsed = JSON.parse(optsEl.value.trim());
      const valid = parseLabSpec({ type: "9", options: [JSON.stringify(parsed)] });
      if (!valid) return showToast(`实验类型 kind 无效，可选：${Object.keys(LAB_KIND_META).join(", ")}`, "bad");
      optsEl.value = JSON.stringify(parsed, null, 2);
      showToast("实验配置校验通过并已格式化", "ok");
    } catch { showToast("JSON 语法错误，请检查括号与引号", "bad"); }
  }, { signal: sig });

  modal.querySelector("#ed-toggle-preview").addEventListener("click", (e) => {
    previewOn = !previewOn;
    const pBox = modal.querySelector("#ed-preview-box");
    const fBox = modal.querySelector("#ed-edit-fields");
    e.currentTarget.textContent = previewOn ? "返回编辑" : "实时预览";
    pBox.hidden = !previewOn;
    fBox.hidden = previewOn;
    if (previewOn) {
      const t = modal.querySelector("#ed-type").value;
      const opts = ["0", "1", "5"].includes(t) ? optsEl.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
      pBox.innerHTML = `
        <div class="row-gap" style="margin-bottom:8px;"><span class="type-pill">${TYPE_LABELS[t] || "试题"}</span><span class="qs-tag">${escapeHtml(modal.querySelector("#ed-chapter").value || "未分章节")}</span></div>
        <div class="md-content" style="font-weight:600;margin-bottom:8px;">${renderRichMarkdown(modal.querySelector("#ed-title").value)}</div>
        ${opts.map((o, i) => `<div style="margin:4px 0 4px 12px;">${LETTERS[i] || i + 1}. ${renderInlineMarkdown(o)}</div>`).join("")}
        <div style="margin-top:10px;padding-top:8px;border-top:1px dashed var(--line);color:var(--ok);"><strong>参考答案：</strong><div class="md-content">${renderRichMarkdown(modal.querySelector("#ed-answers").value)}</div></div>
        ${modal.querySelector("#ed-analysis").value.trim() ? `<div style="margin-top:8px;"><strong>解析：</strong><div class="md-content">${renderRichMarkdown(modal.querySelector("#ed-analysis").value)}</div></div>` : ""}
      `;
    }
  }, { signal: sig });

  const submitQuestion = async (keepOpenNext = false) => {
    const titleVal = modal.querySelector("#ed-title").value.trim();
    const ansRaw = modal.querySelector("#ed-answers").value;
    if (!titleVal || !ansRaw.trim()) return showToast("请填写题干与参考答案", "bad");
    const typeVal = modal.querySelector("#ed-type").value;
    const rawOptText = optsEl.value.trim();
    let options = [];
    if (typeVal === "9") {
      try {
        const parsed = JSON.parse(rawOptText);
        if (!parseLabSpec({ type: "9", options: [JSON.stringify(parsed)] })) {
          return showToast("交互实验 kind 不在白名单内，请从上方下拉选择引擎", "bad");
        }
        options = [JSON.stringify(parsed)];
      } catch { return showToast("交互实验配置必须是合法 JSON 对象", "bad"); }
    } else if (!["2", "3", "4", "6", "7", "8"].includes(typeVal)) {
      options = rawOptText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    }
    const payload = {
      type: typeVal,
      chapter: modal.querySelector("#ed-chapter").value.trim(),
      difficulty: modal.querySelector("#ed-diff").value,
      title: titleVal,
      images,
      answerImages,
      options,
      answers: parseAnswersForType(typeVal, ansRaw),
      analysis: modal.querySelector("#ed-analysis").value.trim()
    };
    try {
      const url = `/api/banks/${encodeURIComponent(bankId)}/questions${isNew ? "" : `/${encodeURIComponent(item.id)}`}`;
      await apiRequest(url, { method: isNew ? "POST" : "PUT", body: JSON.stringify(payload) });
      if (sig.aborted) return;
      if (keepOpenNext && isNew) {
        if (payload.chapter && !chapterPool.includes(payload.chapter)) {
          chapterPool.push(payload.chapter);
          const dl = modal.querySelector("#ed-chapter-list");
          if (dl) dl.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(payload.chapter)}"></option>`);
        }
        modal.querySelector("#ed-title").value = "";
        if (typeVal !== "9") optsEl.value = "";
        modal.querySelector("#ed-answers").value = "";
        modal.querySelector("#ed-analysis").value = "";
        images.length = 0;
        answerImages.length = 0;
        uploader.syncAllThumbs();
        showToast("已保存，可继续录入下一题", "ok");
        onSaved?.();
        modal.querySelector("#ed-title")?.focus();
      } else {
        closeModal();
        showToast("保存成功", "ok");
        await onSaved?.();
      }
    } catch (err) { if (!sig.aborted) showToast(err.message, "bad"); }
  };

  modal.querySelector('#ed-form button[type="submit"]')?.addEventListener("click", () => {
    if (previewOn && (!modal.querySelector("#ed-title")?.value.trim() || !modal.querySelector("#ed-answers")?.value.trim())) {
      modal.querySelector("#ed-toggle-preview")?.click();
    }
  }, { signal: sig });
  modal.querySelector("#ed-form").addEventListener("submit", (e) => { e.preventDefault(); submitQuestion(false); }, { signal: sig });
  modal.querySelector("#ed-save-next")?.addEventListener("click", () => submitQuestion(true), { signal: sig });
};
