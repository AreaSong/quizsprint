import { escapeHtml, TYPE_LABELS } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";

const buildMetricCardHtml = ({ key, title, count, desc, tone, actionLabel = "筛选定位", extraBtnHtml = "" }) => `
  <div style="border:1px solid var(--line);border-radius:var(--r-md);padding:12px 14px;background:var(--surface);display:flex;flex-direction:column;gap:8px;">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <strong style="font-size:0.9rem;color:var(--ink);">${title}</strong>
      <span class="qs-tag ${count > 0 ? `qs-tag--${tone}` : "qs-tag--ok"}">${count} ${key === "duplicate" ? "题" : "题"}</span>
    </div>
    <p class="muted-text" style="margin:0;font-size:0.78rem;line-height:1.5;">${desc}</p>
    <div class="row-gap" style="gap:6px;margin-top:auto;flex-wrap:wrap;">
      ${count > 0 ? `<button type="button" class="qs-btn qs-btn--soft qs-btn--sm" data-qc-filter="${key}">${actionLabel}</button>` : '<span class="muted-text" style="font-size:0.75rem;">无异常</span>'}
      ${count > 0 ? extraBtnHtml : ""}
    </div>
  </div>
`;

const buildSamplesHtml = (title, items = [], formatter) => {
  if (!items.length) return "";
  return `
    <div style="margin-top:12px;">
      <div style="font-size:0.78rem;font-weight:600;color:var(--ink-2);margin-bottom:6px;">${title}（展示前 ${items.length} 条）</div>
      <div style="display:flex;flex-direction:column;gap:4px;">
        ${items.map((it) => `
          <div style="font-size:0.78rem;padding:6px 8px;border-radius:var(--r-sm);background:var(--surface-2);color:var(--ink);display:flex;justify-content:space-between;gap:8px;align-items:center;">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">[${escapeHtml(TYPE_LABELS[it.type] || "试题")}] ${escapeHtml(it.title || "(无题干)")}</span>
            <span class="muted-text" style="flex:none;font-size:0.72rem;">${escapeHtml(formatter(it))}</span>
          </div>
        `).join("")}
      </div>
    </div>
  `;
};

/** 题库质量一键体检报告弹窗（缺答案、缺解析、失效图片、重复题 + 一键定位与治理） */
export const openBankQualityModal = (report, { onFilter, onDedup, onAiFill, onCleanBrokenImages } = {}) => {
  const s = report?.summary || {};
  const score = Number(report?.healthScore ?? 100);
  const scoreTone = score >= 90 ? "ok" : (score >= 70 ? "warn" : "bad");
  const totalIssues = Number(s.missingAnswer || 0) + Number(s.missingAnalysis || 0) + Number(s.brokenImage || 0) + Number(s.removableDuplicates || 0);

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="题库质量一键体检" style="width:min(680px,94vw);max-height:86vh;display:flex;flex-direction:column;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;">
        <div class="row-gap" style="gap:8px;">
          ${iconSvg("shield", 18)}
          <div>
            <h3 style="margin:0;font-size:1rem;">题库质量一键体检 · ${escapeHtml(report.bankName || "")}</h3>
            <div class="muted-text" style="font-size:0.78rem;">共扫描 ${Number(report.total || 0)} 道试题 · ${totalIssues === 0 ? "所有检查项全部通过" : `发现 ${totalIssues} 处可优化项`}</div>
          </div>
        </div>
        <span class="qs-tag qs-tag--${scoreTone}" style="font-size:0.88rem;padding:4px 10px;">健康分 ${score}</span>
      </div>

      <div style="overflow:auto;flex:1;padding-right:2px;">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;">
          ${buildMetricCardHtml({
            key: "no_answer",
            title: "缺少参考答案",
            count: Number(s.missingAnswer || 0),
            desc: "无答案将导致练习与考试无法自动判分。",
            tone: "bad"
          })}
          ${buildMetricCardHtml({
            key: "broken_image",
            title: "失效本地图片",
            count: Number(s.brokenImage || 0),
            desc: "题干、选项或解析引用的 /uploads/ 图片文件已丢失。",
            tone: "bad",
            extraBtnHtml: `<button type="button" class="qs-btn qs-btn--danger qs-btn--sm" data-qc-act="clean-broken">一键清理引用</button>`
          })}
          ${buildMetricCardHtml({
            key: "duplicate",
            title: "同题型重复题",
            count: Number(s.duplicateQuestions || 0),
            desc: s.duplicateGroups ? `共 ${s.duplicateGroups} 组重复，可安全清理 ${s.removableDuplicates} 道冗余副本。` : "未检测到同题型重复题干。",
            tone: "warn",
            extraBtnHtml: `<button type="button" class="qs-btn qs-btn--danger qs-btn--sm" data-qc-act="dedup">一键去重</button>`
          })}
          ${buildMetricCardHtml({
            key: "no_analysis",
            title: "缺少题目解析",
            count: Number(s.missingAnalysis || 0),
            desc: "补充解析有助于学员复盘错题，支持 AI 批量生成。",
            tone: "warn",
            extraBtnHtml: `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-qc-act="ai-fill">AI 补全</button>`
          })}
        </div>
        ${buildSamplesHtml("失效图片样例", report.samples?.brokenImage, (it) => `缺失: ${(it.missingFiles || []).join(", ")}`)}
        ${buildSamplesHtml("缺答案样例", report.samples?.missingAnswer, (it) => it.chapter || "未分章节")}
        ${buildSamplesHtml("重复题样例", report.samples?.duplicate, (it) => `重复 ${it.count} 次`)}
      </div>

      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;padding-top:10px;border-top:1px solid var(--line);">
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-qc-close>完成</button>
      </div>
    </div>
  `;

  const close = () => {
    document.removeEventListener("keydown", onEsc);
    backdrop.remove();
  };
  const onEsc = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onEsc);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop || e.target.closest("[data-qc-close]")) return close();
    const filterBtn = e.target.closest("[data-qc-filter]");
    if (filterBtn) {
      close();
      onFilter?.(filterBtn.dataset.qcFilter);
      return;
    }
    const actBtn = e.target.closest("[data-qc-act]");
    if (actBtn) {
      close();
      if (actBtn.dataset.qcAct === "dedup") onDedup?.();
      else if (actBtn.dataset.qcAct === "ai-fill") onAiFill?.();
      else if (actBtn.dataset.qcAct === "clean-broken") onCleanBrokenImages?.();
    }
  });
  document.body.appendChild(backdrop);
};
