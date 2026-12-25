/**
 * 全站单源头轻量截图标注编辑器（零依赖 Canvas 实现）。
 * 支持矩形框、椭圆框、箭头、画笔、像素马赛克打码、文字标注、撤销/重做与还原原图。
 */
import { escapeHtml, showToast } from "../api.js";
import { createModalBackdrop } from "./dialog.js";

const TOOLS = [
  { id: "rect", label: "矩形框" },
  { id: "ellipse", label: "椭圆" },
  { id: "arrow", label: "箭头" },
  { id: "pen", label: "画笔" },
  { id: "mosaic", label: "马赛克" },
  { id: "text", label: "文字" }
];
const COLORS = [
  { val: "#ef4444", name: "红" },
  { val: "#f59e0b", name: "黄" },
  { val: "#3b82f6", name: "蓝" },
  { val: "#10b981", name: "绿" },
  { val: "#ffffff", name: "白" }
];
const WIDTHS = [
  { val: 2, label: "细" },
  { val: 4, label: "中" },
  { val: 7, label: "粗" }
];

const drawArrow = (ctx, x1, y1, x2, y2, lw) => {
  const head = Math.max(12, lw * 3.8);
  const angle = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
};

const applyMosaicRect = (ctx, cw, ch, x1, y1, x2, y2) => {
  const left = Math.max(0, Math.floor(Math.min(x1, x2)));
  const top = Math.max(0, Math.floor(Math.min(y1, y2)));
  const w = Math.min(cw - left, Math.ceil(Math.abs(x2 - x1)));
  const h = Math.min(ch - top, Math.ceil(Math.abs(y2 - y1)));
  if (w < 4 || h < 4) return;
  const imgData = ctx.getImageData(left, top, w, h);
  const data = imgData.data;
  const blk = Math.max(8, Math.round(cw / 90));
  for (let by = 0; by < h; by += blk) {
    for (let bx = 0; bx < w; bx += blk) {
      let r = 0, g = 0, b = 0, cnt = 0;
      const maxY = Math.min(h, by + blk);
      const maxX = Math.min(w, bx + blk);
      for (let y = by; y < maxY; y++) {
        for (let x = bx; x < maxX; x++) {
          const i = (y * w + x) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; cnt++;
        }
      }
      if (!cnt) continue;
      const ar = Math.round(r / cnt), ag = Math.round(g / cnt), ab = Math.round(b / cnt);
      for (let y = by; y < maxY; y++) {
        for (let x = bx; x < maxX; x++) {
          const i = (y * w + x) * 4;
          data[i] = ar; data[i + 1] = ag; data[i + 2] = ab;
        }
      }
    }
  }
  ctx.putImageData(imgData, left, top);
};

const exportCanvasDataUrl = (canvas) => {
  const png = canvas.toDataURL("image/png");
  if (png.length < 2.5 * 1024 * 1024) return png;
  return canvas.toDataURL("image/jpeg", 0.9);
};

/**
 * 打开全站截图标注与编辑弹窗。
 *
 * @param {object} opts
 * @param {string} opts.src - 原始图片 URL
 * @param {string} [opts.title="截图标注与编辑"] - 弹窗标题
 * @param {AbortSignal} [opts.signal] - 视图生命周期信号
 * @param {(dataUrl: string) => Promise<void>|void} opts.onSave - 保存回调
 */
export const openImageAnnotator = ({ src, title = "截图标注与编辑", signal, onSave } = {}) => {
  if (!src || signal?.aborted) return;
  const ac = new AbortController();
  const { backdrop, close } = createModalBackdrop({
    signal,
    onClose: () => ac.abort(),
    html: `
      <div class="modal-card modal-shell modal-size-xl" style="max-width:1040px;width:min(96vw,1040px);padding:16px 18px;">
        <div class="modal-head" style="margin-bottom:10px;">
          <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
            <h3 style="margin:0;font-size:0.98rem;">${escapeHtml(title)}</h3>
            <span class="muted-text" style="font-size:0.74rem;">拖动即可框选/打码/画箭头，支持 Ctrl/Cmd + Z 撤销</span>
          </div>
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <button type="button" id="ann-undo" class="qs-btn qs-btn--ghost qs-btn--sm" disabled>撤销</button>
            <button type="button" id="ann-redo" class="qs-btn qs-btn--ghost qs-btn--sm" disabled>重做</button>
            <button type="button" id="ann-reset" class="qs-btn qs-btn--ghost qs-btn--sm" disabled>还原原图</button>
            <button type="button" id="ann-save" class="qs-btn qs-btn--primary qs-btn--sm">保存并替换</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
          </div>
        </div>
        <div class="row-gap" style="justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 12px;margin-bottom:10px;border-radius:9px;background:var(--surface-soft);border:1px solid var(--line);">
          <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
            ${TOOLS.map((t, i) => `<button type="button" class="qs-btn ${i === 0 ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm js-ann-tool" data-tool="${t.id}">${t.label}</button>`).join("")}
          </div>
          <div class="row-gap" style="gap:10px;flex-wrap:wrap;">
            <div class="row-gap" style="gap:5px;">
              ${COLORS.map((c, i) => `<button type="button" class="acct-swatch-btn js-ann-color ${i === 0 ? "is-active" : ""}" data-color="${c.val}" title="颜色：${c.name}" style="background:${c.val};"></button>`).join("")}
            </div>
            <div class="row-gap" style="gap:4px;">
              ${WIDTHS.map((w, i) => `<button type="button" class="qs-btn ${i === 1 ? "qs-btn--primary" : "qs-btn--ghost"} qs-btn--sm js-ann-width" data-width="${w.val}">${w.label}</button>`).join("")}
            </div>
          </div>
        </div>
        <div id="ann-stage" style="position:relative;display:flex;align-items:center;justify-content:center;min-height:280px;max-height:66vh;overflow:auto;border-radius:10px;background:rgba(15,23,42,0.55);border:1px solid var(--line);padding:10px;">
          <canvas id="ann-canvas" style="max-width:100%;max-height:62vh;object-fit:contain;cursor:crosshair;display:block;border-radius:6px;touch-action:none;"></canvas>
          <div id="ann-text-pop" hidden style="position:absolute;z-index:5;display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:8px;background:var(--surface);border:1px solid var(--accent);box-shadow:0 6px 20px rgba(0,0,0,0.35);">
            <input id="ann-text-in" type="text" maxlength="120" placeholder="输入标注文字，回车确认…" style="width:190px;height:28px;font-size:0.8rem;">
            <button type="button" id="ann-text-ok" class="qs-btn qs-btn--primary qs-btn--sm">确定</button>
          </div>
        </div>
      </div>
    `
  });

  const canvas = backdrop.querySelector("#ann-canvas");
  const stage = backdrop.querySelector("#ann-stage");
  const undoBtn = backdrop.querySelector("#ann-undo");
  const redoBtn = backdrop.querySelector("#ann-redo");
  const resetBtn = backdrop.querySelector("#ann-reset");
  const saveBtn = backdrop.querySelector("#ann-save");
  const textPop = backdrop.querySelector("#ann-text-pop");
  const textIn = backdrop.querySelector("#ann-text-in");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  let tool = "rect";
  let color = COLORS[0].val;
  let widthVal = 4;
  let history = [];
  let histIdx = -1;
  let drawing = false;
  let startPt = null;
  let baseSnapshot = null;
  let textPt = null;

  const syncHistoryBtns = () => {
    if (undoBtn) undoBtn.disabled = histIdx <= 0;
    if (redoBtn) redoBtn.disabled = histIdx >= history.length - 1;
    if (resetBtn) resetBtn.disabled = histIdx <= 0;
  };

  const pushHistory = () => {
    const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
    history = history.slice(0, histIdx + 1);
    history.push(snap);
    if (history.length > 25) history.shift();
    histIdx = history.length - 1;
    syncHistoryBtns();
  };

  const restoreHistory = (idx) => {
    if (idx < 0 || idx >= history.length) return;
    histIdx = idx;
    ctx.putImageData(history[histIdx], 0, 0);
    syncHistoryBtns();
  };

  const toCanvasPt = (e) => {
    const r = canvas.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, r.width);
    const sy = canvas.height / Math.max(1, r.height);
    return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy };
  };

  const scaledLineWidth = () => Math.max(2, Math.round(widthVal * Math.max(1, canvas.width / 900)));

  const commitText = () => {
    const val = textIn?.value.trim();
    textPop.hidden = true;
    if (!val || !textPt) return;
    const fontSize = Math.max(18, Math.round((14 + widthVal * 3) * Math.max(1, canvas.width / 900)));
    ctx.save();
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    ctx.textBaseline = "top";
    ctx.lineWidth = Math.max(3, Math.round(fontSize / 7));
    ctx.strokeStyle = color === "#ffffff" ? "rgba(15,23,42,0.85)" : "rgba(0,0,0,0.65)";
    ctx.strokeText(val, textPt.x, textPt.y);
    ctx.fillStyle = color;
    ctx.fillText(val, textPt.x, textPt.y);
    ctx.restore();
    textPt = null;
    if (textIn) textIn.value = "";
    pushHistory();
  };

  const img = new Image();
  img.onload = () => {
    if (ac.signal.aborted) return;
    const maxSide = 2200;
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 800) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 500) * scale));
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    pushHistory();
  };
  img.onerror = () => { showToast("图片加载失败，无法进入标注模式", "bad"); close(); };
  img.src = src;

  backdrop.querySelectorAll(".js-ann-tool").forEach((b) => b.addEventListener("click", () => {
    tool = b.dataset.tool || "rect";
    textPop.hidden = true;
    backdrop.querySelectorAll(".js-ann-tool").forEach((x) => {
      const on = x.dataset.tool === tool;
      x.classList.toggle("qs-btn--primary", on);
      x.classList.toggle("qs-btn--secondary", !on);
    });
    canvas.style.cursor = tool === "text" ? "text" : "crosshair";
  }, { signal: ac.signal }));

  backdrop.querySelectorAll(".js-ann-color").forEach((b) => b.addEventListener("click", () => {
    color = b.dataset.color || "#ef4444";
    backdrop.querySelectorAll(".js-ann-color").forEach((x) => x.classList.toggle("is-active", x.dataset.color === color));
  }, { signal: ac.signal }));

  backdrop.querySelectorAll(".js-ann-width").forEach((b) => b.addEventListener("click", () => {
    widthVal = Number(b.dataset.width || 4);
    backdrop.querySelectorAll(".js-ann-width").forEach((x) => {
      const on = Number(x.dataset.width) === widthVal;
      x.classList.toggle("qs-btn--primary", on);
      x.classList.toggle("qs-btn--ghost", !on);
    });
  }, { signal: ac.signal }));

  canvas.addEventListener("pointerdown", (e) => {
    if (!history.length) return;
    const pt = toCanvasPt(e);
    if (tool === "text") {
      textPt = pt;
      const sr = stage.getBoundingClientRect();
      textPop.style.left = `${Math.max(10, Math.min(sr.width - 280, e.clientX - sr.left))}px`;
      textPop.style.top = `${Math.max(10, Math.min(sr.height - 54, e.clientY - sr.top))}px`;
      textPop.hidden = false;
      textIn?.focus();
      return;
    }
    textPop.hidden = true;
    drawing = true;
    startPt = pt;
    baseSnapshot = ctx.getImageData(0, 0, canvas.width, canvas.height);
    canvas.setPointerCapture?.(e.pointerId);
    if (tool === "pen") {
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y);
      ctx.strokeStyle = color;
      ctx.lineWidth = scaledLineWidth();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
    }
  }, { signal: ac.signal });

  canvas.addEventListener("pointermove", (e) => {
    if (!drawing || !startPt) return;
    const pt = toCanvasPt(e);
    if (tool === "pen") {
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
      return;
    }
    ctx.putImageData(baseSnapshot, 0, 0);
    const lw = scaledLineWidth();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lw;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (tool === "rect") {
      ctx.strokeRect(startPt.x, startPt.y, pt.x - startPt.x, pt.y - startPt.y);
    } else if (tool === "ellipse") {
      ctx.beginPath();
      ctx.ellipse((startPt.x + pt.x) / 2, (startPt.y + pt.y) / 2, Math.abs(pt.x - startPt.x) / 2, Math.abs(pt.y - startPt.y) / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (tool === "arrow") {
      drawArrow(ctx, startPt.x, startPt.y, pt.x, pt.y, lw);
    } else if (tool === "mosaic") {
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = Math.max(2, Math.round(lw * 0.6));
      ctx.strokeRect(startPt.x, startPt.y, pt.x - startPt.x, pt.y - startPt.y);
      ctx.restore();
    }
  }, { signal: ac.signal });

  const finishStroke = (e) => {
    if (!drawing || !startPt) return;
    drawing = false;
    const pt = toCanvasPt(e);
    if (tool === "mosaic") {
      ctx.putImageData(baseSnapshot, 0, 0);
      applyMosaicRect(ctx, canvas.width, canvas.height, startPt.x, startPt.y, pt.x, pt.y);
    }
    startPt = null;
    baseSnapshot = null;
    pushHistory();
  };
  canvas.addEventListener("pointerup", finishStroke, { signal: ac.signal });
  canvas.addEventListener("pointercancel", finishStroke, { signal: ac.signal });

  backdrop.querySelector("#ann-text-ok")?.addEventListener("click", commitText, { signal: ac.signal });
  textIn?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); commitText(); }
    if (e.key === "Escape") { e.stopPropagation(); textPop.hidden = true; }
  }, { signal: ac.signal });

  undoBtn?.addEventListener("click", () => restoreHistory(histIdx - 1), { signal: ac.signal });
  redoBtn?.addEventListener("click", () => restoreHistory(histIdx + 1), { signal: ac.signal });
  resetBtn?.addEventListener("click", () => restoreHistory(0), { signal: ac.signal });
  window.addEventListener("keydown", (e) => {
    if (document.activeElement === textIn) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      restoreHistory(e.shiftKey ? histIdx + 1 : histIdx - 1);
    }
  }, { signal: ac.signal });

  saveBtn?.addEventListener("click", async () => {
    if (!history.length) return;
    saveBtn.disabled = true;
    saveBtn.textContent = "保存中...";
    try {
      await onSave?.(exportCanvasDataUrl(canvas));
      close();
    } catch (err) {
      if (!ac.signal.aborted) {
        showToast(err?.message || "保存标注失败", "bad");
        saveBtn.disabled = false;
        saveBtn.textContent = "保存并替换";
      }
    }
  }, { signal: ac.signal });
};
