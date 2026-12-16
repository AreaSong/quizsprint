import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import { aiRequest, apiRequest, escapeHtml, replaceLocalBankCache, showToast, TYPE_LABELS } from "../../api.js";
import { renderCheckChipHtml } from "../../ui/controls.js";
import { bindModalBackdropClose, openConfirmDialog, openStaticModal } from "../../ui/dialog.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { attachSearchSuggest } from "../../ui/search-suggest.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

export const exportSubmissionsCsv = (examTitle, subs) => {
  const header = ["姓名", "学号", "所属组织/班级", "得分", "是否及格", "阅卷状态", "答对题数", "总题数", "切屏次数", "用时(秒)", "交卷IP", "归属地", "终端设备", "异常标记", "交卷时间"];
  const rows = subs.map((s) => [
    s.studentName, s.studentNo, s.orgPath || s.groupName || "", s.score, s.passed ? "及格" : "不及格",
    s.manualGraded ? "已阅卷" : "待阅卷", s.correctCount, s.totalCount,
    s.tabSwitches, s.usedSeconds, s.submitIp || "", s.ipLocation || "",
    s.deviceSummary || "", (s.riskFlags || []).join("|"),
    formatShanghaiDateTime(s.submittedAt) || s.submittedAt
  ]);
  const safeCsvCell = (c) => {
    const s = String(c ?? "");
    const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${guarded.replaceAll('"', '""')}"`;
  };
  const csv = [header, ...rows].map((r) => r.map(safeCsvCell).join(",")).join("\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `${examTitle}-成绩单.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};

const formatDetailAnswer = (d) => {
  const list = Array.isArray(d.selected) ? d.selected : (d.selected ? [String(d.selected)] : []);
  return String(d.type) === "9"
    ? (list.length ? `已提交交互实验作答（得分率 ${Math.round(Number(d.ratio || 0) * 100)}%）` : "未作答")
    : (list.join(" | ") || "未作答");
};

const mountModalCard = (modal, maxWidth, innerHtml) => {
  let card = modal.querySelector(":scope > .modal-card.modal-shell");
  if (!card) {
    modal.innerHTML = `<div class="modal-card modal-shell" style="max-width:${maxWidth}px;"></div>`;
    card = modal.firstElementChild;
  } else {
    card.style.maxWidth = `${maxWidth}px`;
  }
  card.innerHTML = innerHtml;
};

const renderGradeDetail = (modal, { exam, sub, subs, onBack, onSaved, onOpenSub }) => {
  let onlySubj = sub.details.some((d) => d.type === "4" || d.type === "6" || d.needManual);
  const draw = () => {
    const items = onlySubj ? sub.details.filter((d) => d.type === "4" || d.type === "6" || d.needManual) : sub.details;
    const curIdx = subs.findIndex((x) => x.id === sub.id);
    const nextSub = curIdx >= 0 && curIdx + 1 < subs.length ? subs[curIdx + 1] : null;
    mountModalCard(modal, 780, `
        <div class="modal-head">
          <h3>阅卷：${escapeHtml(sub.studentName)}（当前 ${sub.score} 分）</h3>
          <div class="row-gap">
            ${renderCheckChipHtml({ id: "gr-only-subj", label: "仅看主观题", checked: onlySubj, className: "sec-check-chip" })}
            <button id="gr-back" type="button" class="btn ghost tiny">← 返回成绩单</button>
            <button id="gr-close" type="button" class="btn ghost tiny" data-modal-close>关闭</button>
          </div>
        </div>
        <form id="gr-form">
          <div class="modal-body stack-form">
            ${items.map((d, idx) => `
              <div class="panel" style="padding:10px;background:var(--surface-soft);" data-gr-card="${escapeHtml(d.questionId)}">
                <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
                  <strong>${idx + 1}. [${TYPE_LABELS[d.type] || "题"}] ${escapeHtml(d.title)}</strong>
                  <div class="row-gap" style="gap:4px;">
                    <button type="button" class="btn ghost tiny js-quick-sc" data-qid="${escapeHtml(d.questionId)}" data-val="0">0分</button>
                    <button type="button" class="btn ghost tiny js-quick-sc" data-qid="${escapeHtml(d.questionId)}" data-val="${Math.round((Number(d.maxScore || 0) / 2) * 10) / 10}">半分</button>
                    <button type="button" class="btn ok tiny js-quick-sc" data-qid="${escapeHtml(d.questionId)}" data-val="${d.maxScore || 0}">满分</button>
                    ${["4", "6"].includes(String(d.type)) ? `<button type="button" class="btn soft-active tiny js-ai-grade" data-qid="${escapeHtml(d.questionId)}">AI 预判分</button>` : ""}
                    <input type="number" class="gr-score-inp" data-qid="${escapeHtml(d.questionId)}" min="0" max="${d.maxScore || 100}" step="0.5" value="${d.earnedScore ?? 0}" aria-label="题目得分" style="width:68px;"> / ${d.maxScore ?? "-"}
                  </div>
                </div>
                <div class="muted-text" style="margin-top:6px;white-space:pre-wrap;"><strong>考生作答：</strong>${escapeHtml(formatDetailAnswer(d))}</div>
                <div style="color:var(--ok);font-size:0.8125rem;margin-top:4px;"><strong>参考答案：</strong><div class="md-content">${renderRichMarkdown((d.expected || []).join("\n\n"))}</div></div>
                <input type="text" class="gr-cmt-inp" data-qid="${escapeHtml(d.questionId)}" value="${escapeHtml(d.comment || "")}" placeholder="可选：输入教师评语或扣分说明..." style="margin-top:6px;width:100%;">
              </div>
            `).join("") || '<p class="muted-text">本卷无主观题，取消勾选「仅看主观题」可查看全部题目。</p>'}
          </div>
          <div class="modal-foot">
            <span class="muted-text">支持快捷赋分、教师评语与 AI 预判分</span>
            <div class="row-gap">
              ${nextSub ? `<button type="button" id="gr-save-next" class="btn soft-active">保存并下一份</button>` : ""}
              <button type="submit" class="btn primary">保存阅卷</button>
            </div>
          </div>
        </form>`);
    modal.querySelector("#gr-only-subj")?.addEventListener("change", (e) => { onlySubj = e.target.checked; draw(); });
    modal.querySelector("#gr-back").addEventListener("click", onBack);
    modal.querySelectorAll(".js-quick-sc").forEach((b) => b.addEventListener("click", () => {
      const inp = modal.querySelector(`.gr-score-inp[data-qid="${CSS.escape(b.dataset.qid)}"]`);
      if (inp) inp.value = b.dataset.val;
    }));
    modal.querySelectorAll(".js-ai-grade").forEach((b) => b.addEventListener("click", async () => {
      const qid = b.dataset.qid;
      b.disabled = true; b.textContent = "评分中...";
      try {
        const res = await aiRequest(`/api/exams/${encodeURIComponent(exam.id)}/submissions/${encodeURIComponent(sub.id)}/ai-grade`, { questionId: qid });
        const scInp = modal.querySelector(`.gr-score-inp[data-qid="${CSS.escape(qid)}"]`);
        const cmtInp = modal.querySelector(`.gr-cmt-inp[data-qid="${CSS.escape(qid)}"]`);
        if (scInp) scInp.value = String(res.score ?? 0);
        if (cmtInp && res.comment) cmtInp.value = res.comment;
        showToast(`AI 建议得分 ${res.score} 分`, "ok");
      } catch (err) { showToast(err.message, "bad"); }
      finally { b.disabled = false; b.textContent = "AI 预判分"; }
    }));
    const doSave = async (goNext) => {
      const itemScores = {}; const itemComments = {};
      modal.querySelectorAll(".gr-score-inp").forEach((inp) => { itemScores[inp.dataset.qid] = Number(inp.value || 0); });
      modal.querySelectorAll(".gr-cmt-inp").forEach((inp) => { itemComments[inp.dataset.qid] = inp.value.trim(); });
      try {
        await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/submissions/${encodeURIComponent(sub.id)}/grade`, {
          method: "POST", body: JSON.stringify({ itemScores, itemComments })
        });
        showToast("阅卷已保存", "ok");
        const nextList = await onSaved();
        if (goNext && nextSub) {
          const freshNext = (nextList || subs).find((x) => x.id === nextSub.id);
          if (freshNext) return onOpenSub(freshNext);
        }
      } catch (err) { showToast(err.message, "bad"); }
    };
    modal.querySelector("#gr-save-next")?.addEventListener("click", () => doSave(true));
    modal.querySelector("#gr-form").addEventListener("submit", (e) => { e.preventDefault(); doSave(false); });
  };
  draw();
};

const renderAnalyticsBodyHtml = (ana) => {
  if (!ana) return '<p class="muted-text">正在加载考情分析...</p>';
  const s = ana.summary || {};
  return `
    <div class="stack-form">
      <div class="row-gap" style="flex-wrap:wrap;">
        <span class="badge">参考 ${s.totalSubs || 0} 人</span>
        <span class="badge ok">均分 ${s.avgScore || 0} / ${s.totalScore || 100}</span>
        <span class="badge ok">及格率 ${s.passRate || 0}%</span>
        <span class="badge">最高 ${s.maxScore || 0} · 最低 ${s.minScore || 0}</span>
        ${s.pendingManualCount ? `<span class="badge warn">待阅 ${s.pendingManualCount} 份</span>` : ""}
      </div>
      <div class="row-gap" style="flex-wrap:wrap;">
        ${(ana.buckets || []).map((b) => `<span class="tag-pill">${escapeHtml(b.label)}：<strong>${b.count}</strong> 人</span>`).join("")}
      </div>
      <div class="table-wrap">
        <table class="data-table" style="margin-top:0;">
          <thead><tr><th>题号</th><th>题型</th><th>题干摘要</th><th>满分</th><th>平均分</th><th>得分率</th></tr></thead>
          <tbody>
            ${(ana.questionStats || []).map((q) => `
              <tr>
                <td>#${q.index}</td>
                <td><span class="type-pill">${TYPE_LABELS[q.type] || "题"}</span></td>
                <td>${escapeHtml(String(q.title || "").slice(0, 56))}</td>
                <td>${q.maxScore}</td>
                <td>${q.avgEarned}</td>
                <td><span class="badge ${q.scoreRate < 60 ? "bad" : (q.scoreRate < 80 ? "warn" : "ok")}">${q.scoreRate}%</span></td>
              </tr>
            `).join("") || '<tr><td colspan="6" class="muted-text">暂无考题统计</td></tr>'}
          </tbody>
        </table>
      </div>
      ${Array.isArray(ana.orgBreakdown) && ana.orgBreakdown.length ? `
        <h4 style="margin:6px 0 4px;font-size:0.9rem;">按班级 / 组织成绩分布</h4>
        <div class="table-wrap">
          <table class="data-table" style="margin-top:0;">
            <thead><tr><th>所属组织 / 班级</th><th>人数</th><th>均分</th><th>及格率</th><th>最高/最低</th></tr></thead>
            <tbody>
              ${ana.orgBreakdown.map((o) => `<tr><td>${escapeHtml(o.orgLabel || "未分配")}</td><td>${o.total ?? 0}</td><td>${o.avgScore}</td><td><span class="badge ${o.passRate < 60 ? "bad" : (o.passRate < 80 ? "warn" : "ok")}">${o.passRate}%</span></td><td>${o.maxScore} / ${o.minScore}</td></tr>`).join("")}
            </tbody>
          </table>
        </div>` : ""}
    </div>
  `;
};

export const openSubmissionsModal = async (modal, { exam, onUpdated, signal }) => {
  let subs = [];
  let analytics = null;
  let activeTab = "list";
  let filterStatus = "";
  let filterOrg = "";
  let filterKw = "";
  let selectedQid = "";

  const reload = async () => {
    const [subRes, anaRes] = await Promise.all([
      apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/submissions`, { fresh: true }),
      apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/analytics`, { fresh: true }).catch(() => null)
    ]);
    subs = subRes.submissions || [];
    analytics = anaRes;
    if (!selectedQid && subs[0]?.details?.length) {
      const subjQ = subs[0].details.find((d) => d.type === "4" || d.type === "6") || subs[0].details[0];
      selectedQid = subjQ?.questionId || "";
    }
    renderModal();
    return subs;
  };

  const renderByQuestionBody = () => {
    const qList = subs[0]?.details || [];
    if (!qList.length) return '<p class="muted-text">暂无交卷记录可供按题批改。</p>';
    const curQ = qList.find((d) => d.questionId === selectedQid) || qList[0];
    selectedQid = curQ.questionId;
    return `
      <div class="stack-form">
        <div class="row-gap">
          <select id="bq-q-sel" style="flex:1;">
            ${qList.map((d, i) => `<option value="${escapeHtml(d.questionId)}" ${d.questionId === selectedQid ? "selected" : ""}>第 ${i + 1} 题 [${TYPE_LABELS[d.type] || "题"}] ${escapeHtml(String(d.title || "").slice(0, 42))}</option>`).join("")}
          </select>
          <button type="button" id="bq-save-all" class="btn primary tiny">保存本题全部评分</button>
        </div>
        <div class="muted-text" style="font-size:0.8rem;">参考答案：${escapeHtml((curQ.expected || []).join(" | ").slice(0, 200))}</div>
        ${subs.map((s) => {
          const item = (s.details || []).find((d) => d.questionId === selectedQid);
          if (!item) return "";
          return `
            <div class="panel" style="padding:10px;background:var(--surface-soft);">
              <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
                <strong>${escapeHtml(s.studentName)} ${s.studentNo ? `(${escapeHtml(s.studentNo)})` : ""}</strong>
                <div class="row-gap" style="gap:4px;">
                  <button type="button" class="btn ghost tiny js-bq-set" data-sid="${escapeHtml(s.id)}" data-val="0">0分</button>
                  <button type="button" class="btn ghost tiny js-bq-set" data-sid="${escapeHtml(s.id)}" data-val="${Math.round((Number(item.maxScore || 0) / 2) * 10) / 10}">半分</button>
                  <button type="button" class="btn ok tiny js-bq-set" data-sid="${escapeHtml(s.id)}" data-val="${item.maxScore || 0}">满分</button>
                  <input type="number" class="bq-sc" data-sid="${escapeHtml(s.id)}" min="0" max="${item.maxScore || 100}" step="0.5" value="${item.earnedScore ?? 0}" aria-label="题目得分" style="width:68px;"> / ${item.maxScore}
                </div>
              </div>
              <div class="muted-text" style="margin-top:4px;white-space:pre-wrap;">${escapeHtml(formatDetailAnswer(item))}</div>
              <input type="text" class="bq-cmt" data-sid="${escapeHtml(s.id)}" value="${escapeHtml(item.comment || "")}" placeholder="评语（可选）" style="margin-top:4px;width:100%;">
            </div>
          `;
        }).join("")}
      </div>
    `;
  };

  let subSuggestAc = null;
  const closeModal = bindModalBackdropClose(modal, () => { subSuggestAc?.abort(); modal.hidden = true; }, { signal });
  const renderModal = () => {
    subSuggestAc?.abort();
    subSuggestAc = new AbortController();
    if (modal.hidden || modal.classList.contains("modal-closing")) openStaticModal(modal);
    const orgNames = [...new Set(subs.map((s) => s.orgPath || s.groupName || "未分配"))];
    const riskSubsCount = subs.filter((s) => (s.riskFlags || []).length > 0).length;
    const filteredSubs = subs.filter((s) => {
      if (filterStatus === "pending" && s.manualGraded) return false;
      if (filterStatus === "fail" && s.passed) return false;
      if (filterStatus === "cheat" && Number(s.tabSwitches || 0) === 0) return false;
      if (filterStatus === "risk" && !(s.riskFlags || []).length) return false;
      const orgLabel = s.orgPath || s.groupName || "未分配";
      if (filterOrg && orgLabel !== filterOrg) return false;
      if (filterKw && !`${s.studentName} ${s.studentNo} ${orgLabel} ${(s.riskFlags || []).join(" ")}`.toLowerCase().includes(filterKw.toLowerCase())) return false;
      return true;
    }).sort((a, b) => (filterStatus === "risk" ? ((b.riskFlags?.length || 0) - (a.riskFlags?.length || 0)) : 0));
    mountModalCard(modal, 920, `
        <div class="modal-head">
          <h3>${escapeHtml(exam.title || "")} · 成绩与阅卷 (${subs.length})</h3>
          <div class="row-gap">
            <a href="/api/exams/${encodeURIComponent(exam.id)}/export.xlsx" class="btn primary tiny" style="text-decoration:none;">导出 Excel 矩阵</a>
            <button id="sub-csv" type="button" class="btn ghost tiny">导出 CSV</button>
            ${subs.length ? '<button id="sub-clear-all" type="button" class="btn ghost-danger tiny">清空记录</button>' : ""}
            <button id="sub-close" type="button" class="btn ghost tiny" data-modal-close>关闭</button>
          </div>
        </div>
        <div style="padding:8px 16px 0;display:flex;gap:8px;border-bottom:1px solid var(--line);">
          ${[["list", "成绩单"], ["byQuestion", "按题批量阅卷"], ["analytics", "考题得分率分析"]].map(([k, lbl]) => `<button type="button" class="btn tiny ${activeTab === k ? "primary" : "ghost"} js-sub-tab" data-tab="${k}">${lbl}</button>`).join("")}
        </div>
        <div class="modal-body">
          ${activeTab === "analytics" ? renderAnalyticsBodyHtml(analytics) : (activeTab === "byQuestion" ? renderByQuestionBody() : `
            <div class="row-gap" style="margin-bottom:10px;flex-wrap:wrap;">
              <select id="sub-f-status">
                <option value="">全部状态</option>
                <option value="pending" ${filterStatus === "pending" ? "selected" : ""}>待阅卷</option>
                <option value="fail" ${filterStatus === "fail" ? "selected" : ""}>不及格</option>
                <option value="cheat" ${filterStatus === "cheat" ? "selected" : ""}>有切屏记录</option>
                <option value="risk" ${filterStatus === "risk" ? "selected" : ""}>有风控异常 (${riskSubsCount})</option>
              </select>
              ${riskSubsCount ? `<button id="sub-only-risk" type="button" class="btn tiny ${filterStatus === "risk" ? "primary" : "ghost-danger"}">仅看风险交卷 (${riskSubsCount})</button>` : ""}
              ${orgNames.length > 1 ? `<select id="sub-f-org"><option value="">全部班级/组织</option>${orgNames.map((o) => `<option value="${escapeHtml(o)}" ${filterOrg === o ? "selected" : ""}>${escapeHtml(o)}</option>`).join("")}</select>` : ""}
              <input id="sub-f-kw" type="search" value="${escapeHtml(filterKw)}" placeholder="搜索姓名、学号、班级或风险标记..." style="flex:1;min-width:185px;height:32px;font-size:0.82rem;">
            </div>
            <div class="table-wrap">
              <table class="data-table mobile-card-table" style="margin-top:0;">
                <thead><tr><th>姓名</th><th>学号</th><th>所属组织/班级</th><th>得分/满分</th><th>状态</th><th>切屏 / IP 与风控</th><th>交卷时间</th><th>操作</th></tr></thead>
                <tbody>
                  ${filteredSubs.map((s) => `
                    <tr>
                      <td data-label="姓名">${escapeHtml(s.studentName)}</td>
                      <td data-label="学号">${escapeHtml(s.studentNo || "-")}</td>
                      <td data-label="所属组织/班级" class="muted-text" style="font-size:0.78rem;">${escapeHtml(s.orgPath || s.groupName || "-")}</td>
                      <td data-label="得分/满分"><strong>${s.score}</strong> / ${exam.totalScore || 100}</td>
                      <td data-label="状态"><span class="badge ${s.passed ? "ok" : "bad"}">${s.passed ? "及格" : "不及格"}</span>${s.manualGraded ? "" : ' <span class="badge warn">待阅卷</span>'}</td>
                      <td data-label="切屏 / IP 与风控">
                        <div>切屏 ${s.tabSwitches} 次${s.submitIp ? ` · <code>${escapeHtml(s.submitIp)}</code>` : ""}</div>
                        ${s.deviceSummary || s.ipLocation ? `<div class="dev-meta-line">${escapeHtml([s.ipLocation, s.deviceSummary].filter(Boolean).join(" · "))}</div>` : ""}
                        ${(s.riskFlags || []).length ? `<div style="margin-top:2px;">${s.riskFlags.map((f) => `<span class="risk-pill">${escapeHtml(f)}</span>`).join(" ")}</div>` : ""}
                      </td>
                      <td data-label="交卷时间" class="muted-text">${escapeHtml(formatShanghaiDateTime(s.submittedAt) || "-")}</td>
                      <td data-label="操作" class="mobile-card-actions">
                        <div class="row-gap" style="gap:6px;flex-wrap:nowrap;">
                          <button class="btn ghost tiny js-grade-sub" data-sid="${escapeHtml(s.id)}">${s.manualGraded ? "查看/改分" : "去阅卷"}</button>
                          ${s.userId ? `<button class="btn ghost tiny js-grant-retake" data-uid="${escapeHtml(s.userId)}" data-name="${escapeHtml(s.studentName || "")}" title="保留本次交卷记录，为该考生额外开放 1 次补考机会">准予补考</button>` : ""}
                          <button class="btn ghost-danger tiny js-del-sub" data-sid="${escapeHtml(s.id)}">删除</button>
                        </div>
                      </td>
                    </tr>
                  `).join("") || '<tr><td colspan="8" class="muted-text">暂无符合条件的交卷记录</td></tr>'}
                </tbody>
              </table>
            </div>
          `)}
        </div>`);

    modal.querySelector("#sub-close").addEventListener("click", closeModal);
    modal.querySelector("#sub-csv").addEventListener("click", () => exportSubmissionsCsv(exam.title || "考试", filteredSubs));
    modal.querySelectorAll(".js-sub-tab").forEach((b) => b.addEventListener("click", () => { activeTab = b.dataset.tab; renderModal(); }));
    modal.querySelector("#sub-f-status")?.addEventListener("change", (e) => { filterStatus = e.target.value; renderModal(); });
    modal.querySelector("#sub-only-risk")?.addEventListener("click", () => { filterStatus = filterStatus === "risk" ? "" : "risk"; renderModal(); });
    modal.querySelector("#sub-f-org")?.addEventListener("change", (e) => { filterOrg = e.target.value; renderModal(); });
    const subKwEl = modal.querySelector("#sub-f-kw");
    attachSearchSuggest(subKwEl, {
      getItems: () => {
        const out = [];
        const seenFlags = new Set();
        for (const s of subs) {
          for (const f of (s.riskFlags || [])) {
            if (seenFlags.has(f)) continue;
            seenFlags.add(f);
            out.push({ value: f, label: f, category: "风控标记", icon: "event", tone: "bad", sub: "按交卷风险特征筛选考生", hint: "回车筛选", priority: 30 });
          }
          out.push({
            value: s.studentName || s.studentNo || "",
            label: s.studentName || "-",
            category: s.passed ? "及格" : "不及格",
            icon: "user",
            tone: (s.riskFlags || []).length ? "bad" : (s.passed ? "ok" : "warn"),
            sub: `${s.studentNo || "无学号"} · ${s.orgPath || s.groupName || "未分配"} · ${s.score}/${exam.totalScore || 100}`,
            badge: (s.riskFlags || []).length ? `${s.riskFlags.length} 项风险` : `${s.score} 分`,
            hint: "回车筛选",
            priority: (s.riskFlags || []).length ? 24 : 12,
            keywords: `${s.studentName || ""} ${s.studentNo || ""} ${s.orgPath || ""} ${(s.riskFlags || []).join(" ")}`
          });
        }
        return out;
      },
      onSelect: (it) => { filterKw = it.value; renderModal(); },
      onClear: () => { filterKw = ""; renderModal(); },
      emptyTitle: "考生姓名 / 学号 / 风控标记",
      defaultHint: "回车筛选",
      signal: subSuggestAc.signal
    });
    subKwEl?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); filterKw = subKwEl.value.trim(); renderModal(); }
    }, { signal: subSuggestAc.signal });
    modal.querySelector("#bq-q-sel")?.addEventListener("change", (e) => { selectedQid = e.target.value; renderModal(); });
    modal.querySelectorAll(".js-bq-set").forEach((b) => b.addEventListener("click", () => {
      const inp = modal.querySelector(`.bq-sc[data-sid="${CSS.escape(b.dataset.sid)}"]`);
      if (inp) inp.value = b.dataset.val;
    }));
    modal.querySelector("#bq-save-all")?.addEventListener("click", async () => {
      const grades = [...modal.querySelectorAll(".bq-sc")].map((inp) => ({
        submissionId: inp.dataset.sid,
        score: Number(inp.value || 0),
        comment: modal.querySelector(`.bq-cmt[data-sid="${CSS.escape(inp.dataset.sid)}"]`)?.value.trim() || ""
      }));
      try {
        const res = await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/grade-question`, {
          method: "POST", body: JSON.stringify({ questionId: selectedQid, grades })
        });
        showToast(`已批量保存 ${res.updatedCount} 份评分`, "ok");
        await reload();
        onUpdated?.(subs.length);
      } catch (err) { showToast(err.message, "bad"); }
    });
    modal.querySelector("#sub-clear-all")?.addEventListener("click", async () => {
      if (!(await openConfirmDialog({ title: "清空考试记录", message: `确定清空「${exam.title}」的全部 ${subs.length} 条交卷成绩吗？`, confirmText: "确认清空", danger: true }))) return;
      try { await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/submissions`, { method: "DELETE" }); showToast("已清空", "ok"); await reload(); onUpdated?.(subs.length); }
      catch (err) { showToast(err.message, "bad"); }
    });
    const openSub = (sub) => { subSuggestAc?.abort(); renderGradeDetail(modal, { exam, sub, subs, onBack: renderModal, onOpenSub: openSub, onSaved: async () => { const list = await reload(); onUpdated?.(list.length); return list; } }); };
    modal.querySelectorAll(".js-grade-sub").forEach((btn) => btn.addEventListener("click", () => { const sub = subs.find((x) => x.id === btn.dataset.sid); if (sub) openSub(sub); }));
    modal.querySelectorAll(".js-grant-retake").forEach((btn) => btn.addEventListener("click", async () => {
      const uid = btn.dataset.uid;
      const stuName = btn.dataset.name || "该考生";
      if (!uid || !(await openConfirmDialog({ title: "准予单人补考", message: `确定为「${stuName}」额外开放 1 次补考机会吗？（当前交卷记录将完整保留作为留痕）`, confirmText: "准予补考 +1" }))) return;
      try {
        const res = await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/users/${encodeURIComponent(uid)}/grant-retake`, { method: "POST", body: JSON.stringify({ count: 1 }) });
        showToast(`已为「${stuName}」开放额外补考（当前累计额外 +${res.extraAttempts} 次）`, "ok");
      } catch (err) { showToast(err.message, "bad"); }
    }));
    modal.querySelectorAll(".js-del-sub").forEach((btn) => btn.addEventListener("click", async () => {
      const sub = subs.find((x) => x.id === btn.dataset.sid);
      if (!sub || !(await openConfirmDialog({ title: "删除交卷记录", message: `确定删除「${sub.studentName}」的交卷记录吗？`, confirmText: "确认删除", danger: true }))) return;
      try { await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/submissions/${encodeURIComponent(sub.id)}`, { method: "DELETE" }); showToast("已删除", "ok"); await reload(); onUpdated?.(subs.length); }
      catch (err) { showToast(err.message, "bad"); }
    }));
  };
  await reload();
};

const renderMySubmissionDetail = (modal, sub, onBack) => {
  let onlyWrong = false;
  const draw = () => {
    const list = onlyWrong ? (sub.details || []).filter((d) => !d.correct) : (sub.details || []);
    const wrongCnt = (sub.details || []).filter((d) => !d.correct).length;
    mountModalCard(modal, 760, `
        <div class="modal-head">
          <h3>${escapeHtml(sub.examTitle)} · 得分 ${sub.score}/${sub.totalScore}</h3>
          <div class="row-gap">
            ${wrongCnt > 0 && sub.bankId ? `<button id="my-sub-sync-wrong" type="button" class="btn soft-active tiny">加入错题本 (${wrongCnt})</button>` : ""}
            ${wrongCnt > 0 ? `<button id="my-sub-only-wrong" type="button" class="btn ghost tiny">${onlyWrong ? "看全部" : "只看错题"}</button>` : ""}
            <button id="my-sub-back" type="button" class="btn ghost tiny">← 返回列表</button>
            <button id="my-sub-detail-close" type="button" class="btn ghost tiny" data-modal-close>关闭</button>
          </div>
        </div>
        <div class="modal-body stack-form">
          ${list.map((d, idx) => `
            <div class="panel" style="padding:10px;background:var(--surface-soft);">
              <div class="row-gap" style="justify-content:space-between;align-items:flex-start;">
                <div class="md-content" style="flex:1;"><strong>${idx + 1}. </strong>${renderRichMarkdown(d.title)}</div>
                <div class="row-gap">
                  <span class="badge">${d.earnedScore ?? 0} / ${d.maxScore ?? "-"} 分</span>
                  <span class="badge ${d.correct ? "ok" : "bad"}">${d.correct ? "正确" : (d.needManual ? "待阅卷" : "错误")}</span>
                  ${d.answerHidden ? "" : `<button type="button" class="btn ghost tiny js-my-sub-ai" data-idx="${idx}">问 AI</button>`}
                </div>
              </div>
              <div class="muted-text" style="margin-top:4px;">你的答案：${escapeHtml(formatDetailAnswer(d))}${d.answerHidden ? " · 暂不公开参考答案" : `<br><span style="color:var(--ok);">参考答案：${escapeHtml((d.expected || []).join(" | "))}</span>`}</div>
              ${!d.answerHidden && d.analysis ? `<div class="muted-text" style="margin-top:4px;padding-top:4px;border-top:1px dashed var(--line);"><strong>解析：</strong><div class="md-content">${renderRichMarkdown(d.analysis)}</div></div>` : ""}
              ${d.comment ? `<div class="badge warn" style="margin-top:6px;">教师评语：${escapeHtml(d.comment)}</div>` : ""}
            </div>
          `).join("") || '<p class="muted-text">没有错题！</p>'}
        </div>`);
    modal.querySelector("#my-sub-back").addEventListener("click", onBack);
    modal.querySelector("#my-sub-only-wrong")?.addEventListener("click", () => { onlyWrong = !onlyWrong; draw(); });
    modal.querySelector("#my-sub-sync-wrong")?.addEventListener("click", async () => {
      try {
        const res = await apiRequest(`/api/user/submissions/${encodeURIComponent(sub.id)}/sync-wrong`, { method: "POST" });
        const prog = await apiRequest("/api/user/progress", { fresh: true }).catch(() => null);
        if (prog?.progress?.banks?.[sub.bankId]) replaceLocalBankCache(sub.bankId, prog.progress.banks[sub.bankId]);
        showToast(res.added ? `已新增 ${res.added} 道错题至错题本` : "本场错题均已在错题本中", "ok");
      } catch (err) { showToast(err.message, "bad"); }
    });
    modal.querySelectorAll(".js-my-sub-ai").forEach((b) => b.addEventListener("click", () => {
      const d = list[Number(b.dataset.idx)];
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
    mountModalCard(modal, 720, `
        <div class="modal-head"><h3>我的考试成绩单 (${subs.length})</h3><button id="my-sub-close" type="button" class="btn ghost tiny" data-modal-close>关闭</button></div>
        <div class="modal-body">
          <div class="table-wrap">
            <table class="data-table mobile-card-table" style="margin-top:0;">
              <thead><tr><th>考试名称</th><th>得分/满分</th><th>状态</th><th>交卷时间</th><th>操作</th></tr></thead>
              <tbody>
                ${subs.map((s) => `
                  <tr>
                    <td data-label="考试名称">${escapeHtml(s.examTitle)}</td>
                    <td data-label="得分/满分"><strong>${s.score}</strong> / ${s.totalScore}</td>
                    <td data-label="状态"><span class="badge ${s.passed ? "ok" : "bad"}">${s.passed ? "及格" : "不及格"}</span>${s.manualGraded ? "" : ' <span class="badge warn">待阅卷</span>'}</td>
                    <td data-label="交卷时间" class="muted-text">${escapeHtml(formatShanghaiDateTime(s.submittedAt) || "-")}</td>
                    <td data-label="操作" class="mobile-card-actions"><button class="btn ghost tiny js-my-detail" data-sid="${escapeHtml(s.id)}">详情</button></td>
                  </tr>
                `).join("") || '<tr><td colspan="5" class="muted-text">你还没有参加过在线考试。</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>`);
    modal.querySelector("#my-sub-close").addEventListener("click", closeModal);
    modal.querySelectorAll(".js-my-detail").forEach((b) => b.addEventListener("click", () => {
      const sub = subs.find((x) => x.id === b.dataset.sid);
      if (sub) renderMySubmissionDetail(modal, sub, renderMyList);
    }));
  };
  if (targetSubmissionId) {
    const hit = subs.find((x) => x.id === targetSubmissionId);
    if (hit) { openStaticModal(modal); return renderMySubmissionDetail(modal, hit, renderMyList); }
  }
  renderMyList();
};
