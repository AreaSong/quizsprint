import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import { apiRequest, escapeHtml, replaceLocalBankCache, showToast } from "../../api.js";
import { formatShanghaiDateTime, shanghaiToday } from "../../core/shanghai-time.js";
import { bindModalBackdropClose, enhanceModalBackdrop, openStaticModal } from "../../ui/dialog.js";
import { renderRichMarkdown } from "../../ui/markdown.js";

/** 生成全站统一考试短编号（与题目 QS-XXXXXXXX 体系对齐） */
export const formatExamShortCode = (examId = "") => {
  const raw = String(examId || "").trim().replace(/^(?:seed_exam_|seed_|exam_|ex_)/i, "");
  const clean = raw.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase();
  return clean ? `EX-${clean}` : "";
};

const downloadCsvFile = (filename, header, rows) => {
  const safeCell = (c) => { const s = String(c ?? ""); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`; };
  const a = document.createElement("a");
  const url = URL.createObjectURL(new Blob([`\uFEFF${[header, ...rows].map((r) => r.map(safeCell).join(",")).join("\n")}`], { type: "text/csv;charset=utf-8;" }));
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};

const formatDetailAnswer = (d) => {
  const list = Array.isArray(d.selected) ? d.selected : (d.selected ? [String(d.selected)] : []);
  return String(d.type) === "9"
    ? (list.length ? `已提交交互实验作答（得分率 ${Math.round(Number(d.ratio || 0) * 100)}%）` : "未作答")
    : (list.join(" | ") || "未作答");
};

const mountCard = (modal, maxWidth, innerHtml, { maximized = false } = {}) => {
  let card = modal.querySelector(":scope > .modal-card.modal-shell");
  if (!card) {
    modal.innerHTML = `<div class="modal-card modal-shell" data-modal-maximizable="0" style="max-width:${maxWidth}px;"></div>`;
    card = modal.firstElementChild;
  } else {
    card.dataset.modalMaximizable = "0";
    card.style.maxWidth = `${maxWidth}px`;
  }
  card.classList.toggle("is-maximized", maximized);
  card.innerHTML = innerHtml;
  delete card.dataset.qsModalEnhanced;
  enhanceModalBackdrop(modal);
  return card;
};

const formatUsedSec = (sec) => {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (!s) return "";
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m ? `${m} 分 ${r} 秒` : `${r} 秒`;
};

const renderMySubmissionDetail = (modal, sub, onBack) => {
  let filterMode = "all";
  const code = formatExamShortCode(sub.examId);
  const draw = () => {
    const all = (sub.details || []).map((d, i) => ({ ...d, _origIdx: i }));
    const wrongCnt = all.filter((d) => !d.correct && !d.needManual).length;
    const pendingCnt = all.filter((d) => !d.correct && d.needManual).length;
    const okCnt = all.length - wrongCnt - pendingCnt;
    const list = filterMode === "wrong"
      ? all.filter((d) => !d.correct && !d.needManual)
      : (filterMode === "pending" ? all.filter((d) => !d.correct && d.needManual) : all);
    const metaParts = [`正确 ${okCnt}`];
    if (wrongCnt) metaParts.push(`错题 ${wrongCnt}`);
    if (pendingCnt) metaParts.push(`待阅 ${pendingCnt}`);
    mountCard(modal, 1240, `
      <div class="modal-head">
        <div class="row-gap" style="gap:8px;min-width:0;flex:1;">
          <button id="my-sub-back" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" style="flex:none;">← 返回成绩单</button>
          <h3 style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;">${escapeHtml(sub.examTitle)}</h3>
          ${code ? `<button type="button" class="ex-code-badge js-my-copy-code" data-code="${escapeHtml(code)}" title="点击复制考试编号">${escapeHtml(code)}</button>` : ""}
        </div>
        <button id="my-sub-detail-close" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
      </div>
      <div class="modal-body sub-detail-body">
        <div class="sub-detail-layout">
          <div class="sub-detail-main">
            ${list.map((d) => {
              const rawAna = String(d.analysis || "").trim();
              const inlineAna = Boolean(rawAna && rawAna.length <= 120 && !/[\r\n]|```|^#{1,6}\s|\|.*\|/m.test(rawAna));
              const stCls = d.correct ? "" : (d.needManual ? " is-pending" : " is-wrong");
              return `
                <div id="sub-q-${d._origIdx}" class="sub-q-card${stCls}">
                  <div class="row-gap" style="justify-content:space-between;align-items:flex-start;gap:12px;">
                    <div class="sub-q-stem"><strong class="sub-q-num">${d._origIdx + 1}.</strong><div class="md-content">${renderRichMarkdown(d.title)}</div></div>
                    <div class="row-gap" style="gap:6px;flex:none;">
                      <span class="badge" style="font-variant-numeric:tabular-nums;">${d.earnedScore ?? 0} / ${d.maxScore ?? "-"} 分</span>
                      <span class="badge ${d.correct ? "ok" : (d.needManual ? "warn" : "bad")}">${d.correct ? "正确" : (d.needManual ? "待阅卷" : "错误")}</span>
                      ${d.answerHidden ? "" : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-my-sub-ai" data-orig="${d._origIdx}">问 AI</button>`}
                    </div>
                  </div>
                  <div class="sub-q-ans">
                    <div><span class="muted-text">你的答案：</span><span>${escapeHtml(formatDetailAnswer(d))}</span>${d.answerHidden ? ' <span class="muted-text">· 暂不公开参考答案</span>' : ""}</div>
                    ${d.answerHidden ? "" : `<div style="color:var(--ok);">参考答案：${escapeHtml((d.expected || []).join(" | "))}</div>`}
                  </div>
                  ${!d.answerHidden && rawAna ? `<div class="sub-q-ana${inlineAna ? " is-inline" : ""}"><strong class="muted-text" style="flex:none;">解析：</strong><div class="md-content">${renderRichMarkdown(rawAna)}</div></div>` : ""}
                  ${d.comment ? `<div class="badge warn" style="margin-top:4px;">教师评语：${escapeHtml(d.comment)}</div>` : ""}
                </div>`;
            }).join("") || '<p class="muted-text" style="text-align:center;padding:36px 0;">当前筛选下暂无题目</p>'}
          </div>
          <aside class="sub-detail-aside">
            <div class="sub-score-hero ${sub.passed ? "is-ok" : "is-bad"}">
              <div class="sub-score-num">${sub.score}<small> / ${sub.totalScore}</small></div>
              <div class="row-gap" style="gap:6px;justify-content:center;flex-wrap:wrap;">
                <span class="badge ${sub.passed ? "ok" : "bad"}">${sub.passed ? "已及格" : "未及格"}</span>
                ${sub.manualGraded ? "" : '<span class="badge warn">含主观题待阅</span>'}
              </div>
              <div class="sub-score-meta">${metaParts.join(" · ")}</div>
              ${sub.submittedAt || sub.usedSeconds ? `<div class="sub-score-meta" style="opacity:0.85;">${[sub.usedSeconds ? `用时 ${formatUsedSec(sub.usedSeconds)}` : "", sub.submittedAt ? (formatShanghaiDateTime(sub.submittedAt) || "").slice(5, 16) : ""].filter(Boolean).join(" · ")}</div>` : ""}
            </div>
            <div class="sub-sheet-box">
              <div class="sub-sheet-head"><span>答题卡导航</span><span class="muted-text">点击定位</span></div>
              <div class="sub-sheet-grid">
                ${all.map((d) => {
                  const tone = d.correct ? "is-ok" : (d.needManual ? "is-warn" : "is-bad");
                  return `<button type="button" class="sub-sheet-dot ${tone} js-sub-jump" data-orig="${d._origIdx}" title="第 ${d._origIdx + 1} 题（${d.correct ? "正确" : (d.needManual ? "待阅卷" : "错误")}）">${d._origIdx + 1}</button>`;
                }).join("")}
              </div>
            </div>
            <div class="sub-aside-ops">
              ${wrongCnt > 0 ? `<button id="my-sub-only-wrong" type="button" class="qs-btn ${filterMode === "wrong" ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm" style="width:100%;justify-content:center;">${filterMode === "wrong" ? "查看全部题目" : `只看错题 (${wrongCnt})`}</button>` : ""}
              ${pendingCnt > 0 ? `<button id="my-sub-only-pending" type="button" class="qs-btn ${filterMode === "pending" ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm" style="width:100%;justify-content:center;">${filterMode === "pending" ? "查看全部题目" : `只看待阅 (${pendingCnt})`}</button>` : ""}
              ${wrongCnt > 0 && sub.bankId ? `<button id="my-sub-sync-wrong" type="button" class="qs-btn qs-btn--soft qs-btn--sm" style="width:100%;justify-content:center;">将 ${wrongCnt} 道错题加入错题本</button>` : ""}
            </div>
          </aside>
        </div>
      </div>`, { maximized: true });
    modal.querySelector("#my-sub-back")?.addEventListener("click", onBack);
    modal.querySelector(".js-my-copy-code")?.addEventListener("click", (e) => {
      const c = e.currentTarget.dataset.code || "";
      if (c) { navigator.clipboard?.writeText(c).catch(() => {}); showToast(`已复制考试编号：${c}`, "ok"); }
    });
    modal.querySelector("#my-sub-only-wrong")?.addEventListener("click", () => { filterMode = filterMode === "wrong" ? "all" : "wrong"; draw(); });
    modal.querySelector("#my-sub-only-pending")?.addEventListener("click", () => { filterMode = filterMode === "pending" ? "all" : "pending"; draw(); });
    modal.querySelectorAll(".js-sub-jump").forEach((btn) => btn.addEventListener("click", () => {
      const orig = Number(btn.dataset.orig);
      const jump = () => {
        const el = modal.querySelector(`#sub-q-${orig}`);
        if (!el) return;
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        el.classList.remove("is-flash");
        void el.offsetWidth;
        el.classList.add("is-flash");
        setTimeout(() => el.classList.remove("is-flash"), 1100);
      };
      if (filterMode !== "all" && !modal.querySelector(`#sub-q-${orig}`)) { filterMode = "all"; draw(); setTimeout(jump, 30); }
      else jump();
    }));
    modal.querySelector("#my-sub-sync-wrong")?.addEventListener("click", async () => {
      try {
        const res = await apiRequest(`/api/user/submissions/${encodeURIComponent(sub.id)}/sync-wrong`, { method: "POST" });
        const prog = await apiRequest("/api/user/progress", { fresh: true }).catch(() => null);
        if (prog?.progress?.banks?.[sub.bankId]) replaceLocalBankCache(sub.bankId, prog.progress.banks[sub.bankId]);
        showToast(res.added ? `已新增 ${res.added} 道错题至错题本` : "本场错题均已在错题本中", "ok");
      } catch (err) { showToast(err.message, "bad"); }
    });
    modal.querySelectorAll(".js-my-sub-ai").forEach((b) => b.addEventListener("click", () => {
      const d = all[Number(b.dataset.orig)];
      if (d) openQuestionAiDrawer({ title: d.title, options: d.options || [], answers: d.expected || [], analysis: d.analysis || "", userSelected: d.selected || [] });
    }));
  };
  draw();
};

export const openMySubmissionsModal = async (modal, targetSubmissionId = "") => {
  const res = await apiRequest("/api/user/submissions", { fresh: true });
  const subs = res.submissions || [];
  const closeModal = bindModalBackdropClose(modal, () => { modal.hidden = true; });
  const renderMyList = () => {
    if (modal.hidden || modal.classList.contains("modal-closing")) openStaticModal(modal);
    const avg = subs.length ? Math.round((subs.reduce((s, x) => s + Number(x.score || 0), 0) / subs.length) * 10) / 10 : 0;
    const best = subs.length ? Math.max(...subs.map((x) => Number(x.score || 0))) : 0;
    const passRate = subs.length ? Math.round((subs.filter((x) => x.passed).length / subs.length) * 100) : 0;
    const exportable = subs.filter((x) => x.allowStudentExport !== false);
    mountCard(modal, 880, `
      <div class="modal-head">
        <div class="row-gap" style="gap:10px;min-width:0;flex-wrap:wrap;"><h3>我的考试成绩单 (${subs.length})</h3>${subs.length ? `<span class="muted-text" style="font-size:0.78rem;font-variant-numeric:tabular-nums;">平均 ${avg} 分 · 最高 ${best} 分 · 及格率 ${passRate}%</span>` : ""}</div>
        <div class="row-gap" style="gap:6px;">
          ${exportable.length ? '<button id="my-sub-export" type="button" class="qs-btn qs-btn--secondary qs-btn--sm">导出 CSV</button>' : ""}
          <button id="my-sub-close" type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-modal-close>关闭</button>
        </div>
      </div>
      <div class="modal-body">
        <div class="table-wrap">
          <table class="data-table mobile-card-table" style="margin-top:0;">
            <thead><tr><th>考试名称</th><th style="white-space:nowrap;">得分 / 满分</th><th style="white-space:nowrap;">状态</th><th style="white-space:nowrap;">交卷时间</th><th style="white-space:nowrap;text-align:center;">操作</th></tr></thead>
            <tbody>
              ${subs.map((s) => {
                const exCode = formatExamShortCode(s.examId);
                return `
                <tr>
                  <td data-label="考试名称"><div class="row-gap" style="gap:6px;flex-wrap:wrap;"><span>${escapeHtml(s.examTitle)}</span>${exCode ? `<button type="button" class="ex-code-badge js-my-copy-code" data-code="${escapeHtml(exCode)}" title="点击复制考试编号">${escapeHtml(exCode)}</button>` : ""}</div></td>
                  <td data-label="得分 / 满分" style="white-space:nowrap;font-variant-numeric:tabular-nums;"><strong>${s.score}</strong> / ${s.totalScore}</td>
                  <td data-label="状态" style="white-space:nowrap;"><span class="row-gap" style="gap:4px;flex-wrap:nowrap;"><span class="badge ${s.passed ? "ok" : "bad"}">${s.passed ? "及格" : "不及格"}</span>${s.manualGraded ? "" : '<span class="badge warn">待阅卷</span>'}</span></td>
                  <td data-label="交卷时间" class="muted-text" style="white-space:nowrap;font-variant-numeric:tabular-nums;">${escapeHtml((formatShanghaiDateTime(s.submittedAt) || "-").slice(0, 16))}</td>
                  <td data-label="操作" class="mobile-card-actions" style="white-space:nowrap;text-align:center;">${s.reviewHidden ? '<span class="muted-text" style="font-size:0.76rem;">不公开试卷</span>' : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-my-detail" style="white-space:nowrap;" data-sid="${escapeHtml(s.id)}">查看答卷</button>`}</td>
                </tr>`;
              }).join("") || '<tr><td colspan="5" class="muted-text">你还没有参加过在线考试。</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`);
    modal.querySelector("#my-sub-close")?.addEventListener("click", closeModal);
    modal.querySelector("#my-sub-export")?.addEventListener("click", () => {
      const skipped = subs.length - exportable.length;
      downloadCsvFile(`我的考试成绩单_${shanghaiToday()}.csv`, ["考试编号", "考试名称", "得分", "满分", "是否及格", "阅卷状态", "交卷时间"], exportable.map((s) => [formatExamShortCode(s.examId), s.examTitle, s.score, s.totalScore, s.passed ? "及格" : "不及格", s.manualGraded ? "已阅卷" : "待阅卷", `${formatShanghaiDateTime(s.submittedAt) || s.submittedAt || ""}\t`]));
      showToast(skipped ? `已导出 ${exportable.length} 条成绩（跳过 ${skipped} 场禁止导出的保密考试）` : "成绩单 CSV 已导出", "ok");
    });
    modal.querySelectorAll(".js-my-copy-code").forEach((b) => b.addEventListener("click", () => {
      const code = b.dataset.code || "";
      if (code) { navigator.clipboard?.writeText(code).catch(() => {}); showToast(`已复制考试编号：${code}`, "ok"); }
    }));
    modal.querySelectorAll(".js-my-detail").forEach((b) => b.addEventListener("click", () => {
      const sub = subs.find((x) => x.id === b.dataset.sid);
      if (sub && !sub.reviewHidden) renderMySubmissionDetail(modal, sub, renderMyList);
    }));
  };
  if (targetSubmissionId) {
    const hit = subs.find((x) => x.id === targetSubmissionId);
    if (hit && !hit.reviewHidden) { openStaticModal(modal); return renderMySubmissionDetail(modal, hit, renderMyList); }
    if (hit?.reviewHidden) showToast("本场考试已设为仅展示总分，不公开试卷明细", "warn");
  }
  renderMyList();
};
