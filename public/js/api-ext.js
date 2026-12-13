import { escapeHtml, getLocalAiConfig, LETTERS, showToast, TYPE_LABELS } from "./api.js";
import { renderInlineMarkdown, renderRichMarkdown } from "./ui/markdown.js";

/** 调用后端 SSE 流式 AI 接口（支持实时增量回调与 AbortSignal 停止生成） */
export const aiStreamRequest = async (url, payload = {}, { onDelta, signal } = {}) => {
  const aiConfig = getLocalAiConfig();
  if (!aiConfig.apiKey) {
    throw new Error("请先在右上角菜单或个人中心「AI 设置」填入你的 API Key（仅保存在本地）");
  }
  const res = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, aiConfig })
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.msg || `AI 请求失败 (${res.status})`);
  }
  const ctype = String(res.headers.get("content-type") || "").toLowerCase();
  if (!ctype.includes("text/event-stream") || !res.body) {
    const data = await res.json().catch(() => ({}));
    const full = String(data.reply || data.explanation || data.answer || "");
    if (full) onDelta?.(full, full);
    return full;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let full = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith("data:")) continue;
        try {
          const ev = JSON.parse(line.slice(5).trim());
          if (ev.error) throw new Error(ev.error);
          if (ev.delta) { full += ev.delta; onDelta?.(ev.delta, full); }
          if (ev.done && ev.content && !full) full = ev.content;
        } catch (err) {
          if (err instanceof SyntaxError) continue;
          throw err;
        }
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  return full.trim();
};

/** 升级版试卷/讲义打印导出：支持富文本/公式/代码排版、空白重做卷抬头、独立答案附录页与按题型分节 */
export const printQuestionsDocumentRich = (title, questions, withAnswers = true, opts = {}) => {
  const win = window.open("", "_blank");
  if (!win) return showToast("请允许弹窗以打印/导出 PDF", "bad");
  const list = Array.isArray(questions) ? questions : [];
  const withAppendix = !withAnswers && Boolean(opts.answerAppendix);
  const isPaper = !withAnswers && opts.paperHeader !== false;
  const rows = list.map((q, idx) => {
    const typeLbl = TYPE_LABELS[q.type] || "试题";
    const optsHtml = String(q.type) === "9"
      ? `<div style="margin:6px 0;color:#64748b;font-size:13px;">[交互实验题 · 请在线作答或手绘草图]</div>`
      : (q.options || []).map((o, i) => `<div style="margin:2px 0 2px 18px;">${LETTERS[i] || i + 1}. ${renderInlineMarkdown(o)}</div>`).join("");
    const blankLines = !withAnswers && ["4", "6", "9"].includes(String(q.type))
      ? `<div style="height:72px;border-bottom:1px dashed #cbd5e1;margin:8px 0 4px;"></div>`
      : "";
    return `
      <div class="q-item">
        <div class="q-title"><span class="q-no">${idx + 1}.</span><span class="q-tag">[${escapeHtml(typeLbl)}]</span>${renderRichMarkdown(q.title)}</div>
        ${(q.images || []).map((src) => `<img src="${escapeHtml(src)}" class="p-img">`).join("")}
        ${optsHtml}${blankLines}
        ${withAnswers ? `<div class="q-ans"><strong>参考答案：</strong>${escapeHtml((q.answers || []).join(" | "))}</div>` : ""}
        ${withAnswers && (q.answerImages || []).length ? `<div>${q.answerImages.map((src) => `<img src="${escapeHtml(src)}" class="p-img">`).join("")}</div>` : ""}
        ${withAnswers && q.analysis ? `<div class="q-ana"><strong>解析：</strong>${renderRichMarkdown(q.analysis)}</div>` : ""}
      </div>
    `;
  }).join("");
  const appendixHtml = withAppendix ? `
    <section class="ans-appendix">
      <h2>${escapeHtml(title)} · 独立参考答案与解析附录</h2>
      ${list.map((q, idx) => {
        const typeLbl = TYPE_LABELS[q.type] || "试题";
        const ansText = (q.answers || []).length ? escapeHtml(q.answers.join(" | ")) : "（暂无参考答案）";
        const ansImgs = (q.answerImages || []).length
          ? `<div>${q.answerImages.map((src) => `<img src="${escapeHtml(src)}" class="p-img">`).join("")}</div>`
          : "";
        const anaHtml = q.analysis ? `<div class="q-ana"><strong>解析：</strong>${renderRichMarkdown(q.analysis)}</div>` : "";
        return `
          <div class="app-item">
            <div><span class="q-no">${idx + 1}.</span><span class="q-tag">[${escapeHtml(typeLbl)}]</span><span class="q-ans"><strong>参考答案：</strong>${ansText}</span></div>
            ${ansImgs}${anaHtml}
          </div>
        `;
      }).join("")}
    </section>
  ` : "";
  const modeSuffix = withAnswers ? " · 含答案解析" : (withAppendix ? " · 空白练习卷（附独立答案页）" : " · 空白练习卷");
  win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
    <style>
      body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;padding:24px 30px;line-height:1.65;color:#111827;font-size:14px;}
      h1{border-bottom:2px solid #1e293b;padding-bottom:8px;margin:0 0 12px;font-size:20px;}
      h2{border-bottom:1.5px solid #334155;padding-bottom:6px;margin:0 0 14px;font-size:17px;}
      .paper-meta{display:flex;gap:24px;margin-bottom:18px;padding:8px 12px;border:1px solid #cbd5e1;border-radius:6px;font-size:13px;}
      .q-item{margin-bottom:16px;page-break-inside:avoid;border-bottom:1px solid #f1f5f9;padding-bottom:10px;}
      .app-item{margin-bottom:10px;page-break-inside:avoid;border-bottom:1px dashed #e2e8f0;padding-bottom:8px;}
      .ans-appendix{page-break-before:always;break-before:page;padding-top:4px;}
      .q-title p{margin:0 0 4px;display:inline;} .q-no{font-weight:700;margin-right:4px;} .q-tag{color:#475569;font-size:12px;margin-right:6px;}
      .p-img{max-width:280px;max-height:180px;margin:6px 6px 4px 0;background:#fff;padding:4px;border:1px solid #ddd;border-radius:4px;}
      .q-ans{color:#15803d;margin-top:6px;white-space:pre-wrap;} .q-ana{color:#475569;font-size:13px;margin-top:4px;}
      pre{background:#f8fafc;border:1px solid #e2e8f0;padding:8px;border-radius:6px;overflow-x:auto;font-size:12px;}
      .md-code-head button{display:none;} .md-table{border-collapse:collapse;width:100%;margin:6px 0;} .md-table th,.md-table td{border:1px solid #cbd5e1;padding:4px 8px;font-size:12px;}
      .md-frac{display:inline-flex;flex-direction:column;vertical-align:middle;text-align:center;font-size:0.88em;margin:0 2px;}
      .md-frac-n{border-bottom:1px solid currentColor;padding:0 2px;} .md-frac-d{padding:0 2px;}
    </style>
  </head><body>
    <h1>${escapeHtml(title)}（共 ${list.length} 题${modeSuffix}）</h1>
    ${isPaper ? `<div class="paper-meta"><span>班级：______________</span><span>姓名：______________</span><span>学号：______________</span><span>得分：________</span></div>` : ""}
    ${rows}
    ${appendixHtml}
  </body></html>`);
  win.document.close();
  setTimeout(() => win.print(), 300);
};
