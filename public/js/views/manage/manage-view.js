import { aiRequest, apiRequest, buildBankOptionsHtml, escapeHtml, fetchBankQuestionsSafe, LETTERS, showToast, TYPE_LABELS } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { renderRichMarkdown, stripInlineImages } from "../../ui/markdown.js";
import { bindActionMenus, renderActionMenuHtml } from "../../ui/menu.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { openQuestionEditorModal } from "./question-editor-modal.js";

const normalizeKey = (t) => String(t || "").replace(/[\s\p{P}]/gu, "").toLowerCase();

const buildManageShellHtml = (bank, banks, isAdmin) => {
  const toolsMenuHtml = isAdmin ? renderActionMenuHtml({
    menuId: "manage-tools",
    label: "题库工具",
    icon: "settings",
    variant: "secondary",
    size: "sm",
    align: "right",
    items: [
      { value: "dedup", label: "一键智能去重", icon: "layers" },
      { value: "ai-fill", label: "AI 补全缺失解析", icon: "sparkles" },
      { type: "sep" },
      { value: "clear-bank", label: "清空当前题库全部试题", icon: "alert", danger: true }
    ]
  }) : "";
  const headHtml = `
    <div class="row-gap" style="justify-content:space-between;width:100%;">
      <div class="row-gap">
        <h2 class="qs-pane-title">${iconSvg("list", 16)}<span>试题管理</span></h2>
        <select id="m-bank-select" class="bank-select-inline" aria-label="切换管理题库">
          ${buildBankOptionsHtml(banks, bank.id, { showCount: true })}
        </select>
        <div id="m-stats-row" class="row-gap" style="gap:5px;"></div>
      </div>
      <div class="row-gap" style="gap:6px;">
        <button id="btn-dup-check" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">只看重复题</button>
        ${toolsMenuHtml}
        <button id="btn-add-one" type="button" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>${isAdmin ? "单题录入" : "登录管理"}</span></button>
      </div>
    </div>
    <div class="row-gap" style="width:100%;flex-wrap:wrap;">
      <select id="f-type" style="height:var(--qs-h-sm);padding:0 9px;font-size:0.8125rem;"><option value="">全部题型</option>${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
      <select id="f-chapter" style="height:var(--qs-h-sm);padding:0 9px;font-size:0.8125rem;"><option value="">全部章节</option></select>
      <select id="f-quality" style="height:var(--qs-h-sm);padding:0 9px;font-size:0.8125rem;">
        <option value="">全部质量</option>
        <option value="no_analysis">缺少解析</option>
        <option value="no_chapter">未分章节</option>
        <option value="has_image">包含配图</option>
        <option value="diff_简单">难度：简单</option>
        <option value="diff_中等">难度：中等</option>
        <option value="diff_困难">难度：困难</option>
      </select>
      <input id="f-kw" type="search" placeholder="筛选题干 / 选项 / 答案 / 解析 / 章节..." style="flex:1;min-width:180px;height:var(--qs-h-sm);padding:0 10px;font-size:0.8125rem;">
      ${isAdmin ? '<button id="btn-sel-all-filtered" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">全选匹配结果</button>' : ""}
    </div>
    <div id="m-batch-bar" class="batch-bar" style="width:100%;" hidden>
      <span class="muted-text" style="color:var(--ink);font-weight:600;">已选 <strong id="m-sel-cnt">0</strong> 题</span>
      <div class="row-gap" style="flex-wrap:wrap;gap:4px;">
        <button id="btn-batch-chapter" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">改章节</button>
        <button id="btn-batch-type" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">改题型</button>
        <button id="btn-batch-diff" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">改难度</button>
        <button id="btn-batch-move" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">移动</button>
        <button id="btn-batch-copy" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">复制</button>
        <button id="btn-batch-del" type="button" class="qs-btn qs-btn--danger qs-btn--sm">批量删除</button>
        <button id="btn-batch-clear" type="button" class="qs-btn qs-btn--ghost qs-btn--sm">取消选择</button>
      </div>
    </div>
  `;
  const bodyHtml = `
    <div class="qs-table-wrap">
      <table class="data-table mobile-card-table">
        <thead>
          <tr>
            <th style="width:32px;"><input id="chk-all" type="checkbox" aria-label="全选本页"></th>
            <th style="width:86px;">题型</th>
            <th>题目（点击展开选项、图片与解析）</th>
            <th style="width:170px;">答案</th>
            <th style="width:96px;">章节</th>
            <th style="width:124px;">操作</th>
          </tr>
        </thead>
        <tbody id="m-tbody"></tbody>
      </table>
    </div>
  `;
  const footHtml = `
    <span id="m-page-info" class="muted-text" style="font-size:0.75rem;"></span>
    <div class="row-gap" style="gap:6px;">
      <select id="pg-size" style="height:var(--qs-h-sm);padding:0 8px;font-size:0.75rem;">${[30, 50, 100].map((n) => `<option value="${n}">每页 ${n} 题</option>`).join("")}</select>
      <button type="button" id="pg-prev" class="qs-btn qs-btn--ghost qs-btn--sm">上一页</button>
      <button type="button" id="pg-next" class="qs-btn qs-btn--ghost qs-btn--sm">下一页</button>
    </div>
  `;
  return `
    ${renderPaneHtml({ headClass: "qs-pane-head--stack", headHtml, bodyClass: "qs-pane-body--flush", bodyHtml, footId: "m-foot", footHtml })}
    <div id="edit-modal" class="modal-backdrop" hidden></div>
  `;
};

const buildQuestionRowsHtml = (pageItems, selectedIds, isAdmin) => {
  if (!pageItems.length) return '<tr><td colspan="6" class="muted-text">没有匹配的试题</td></tr>';
  return pageItems.map((q) => {
    const inlineMatches = String(q.title || "").match(/!\[[^\]]*\]\(\/uploads\/[a-zA-Z0-9._-]+\)/g) || [];
    const totalStemImgs = (q.images?.length || 0) + inlineMatches.length;
    return `
    <tr data-qid="${escapeHtml(q.id)}">
      <td data-label="选择"><input class="row-chk" type="checkbox" ${selectedIds.has(q.id) ? "checked" : ""}></td>
      <td data-label="题型"><span class="type-pill" data-qtype="${escapeHtml(q.type)}">${TYPE_LABELS[q.type] || "其他"}</span></td>
      <td data-label="题目" class="mobile-card-full">
        <details class="q-table-details">
          <summary>
            <span class="search-chevron">${iconSvg("chevronRight", 13)}</span>
            <span>${escapeHtml(stripInlineImages(q.title).slice(0, 80))}</span>
            ${totalStemImgs ? `<span class="bank-pill">图 ${totalStemImgs}</span>` : ""}
            ${q.answerImages?.length ? `<span class="bank-pill">答图 ${q.answerImages.length}</span>` : ""}
            ${!String(q.analysis || "").trim() ? '<span class="badge warn" style="font-size:0.68rem;">缺解析</span>' : ""}
          </summary>
          <div class="q-table-detail-box muted-text">
            ${inlineMatches.length ? `<div class="md-content" style="margin-bottom:6px;">${renderRichMarkdown(q.title)}</div>` : ""}
            ${(q.images || []).map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" style="max-width:220px;max-height:140px;margin:4px 6px 4px 0;">`).join("")}
            ${(q.answerImages || []).map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="参考答案配图" style="max-width:220px;max-height:140px;margin:4px 6px 4px 0;border-color:var(--ok);">`).join("")}
            ${q.type === "9" ? `<div><strong>实验规格：</strong>${escapeHtml(describeLabSpec(q))}</div>` : (q.options || []).map((o, i) => `<div>${LETTERS[i] || i + 1}. ${escapeHtml(o)}</div>`).join("")}
            ${q.analysis ? `<div style="margin-top:4px;"><strong>解析：</strong><div class="md-content">${renderRichMarkdown(q.analysis)}</div></div>` : ""}
          </div>
        </details>
      </td>
      <td data-label="答案" style="color:var(--ok);font-weight:600;">${escapeHtml((q.answers || []).join(" / ").split(/\r?\n/)[0].slice(0, 60))}</td>
      <td data-label="章节" class="muted-text">${escapeHtml(q.chapter || "-")} <span class="bank-pill">${escapeHtml(q.difficulty || "中等")}</span></td>
      <td data-label="操作" class="mobile-card-actions">
        ${isAdmin ? `<div class="row-gap" style="gap:6px;"><button type="button" class="btn ghost tiny" data-act="edit">编辑</button><button type="button" class="btn ghost-danger tiny" data-act="del">删除</button></div>` : '<span class="muted-text">只读</span>'}
      </td>
    </tr>
  `;
  }).join("");
};

export const renderManageView = async (container, ctx) => {
  const { signal } = mountViewScope("manage");
  const { activeBankId, banks, isAdmin, onRequireLogin, onRefreshBanks, onSelectBank } = ctx;
  const bank = banks.find((b) => b.id === activeBankId);
  if (!bank) return void (container.innerHTML = '<div class="panel"><p class="muted-text">请先在“题库中心”选择或创建一个题库。</p></div>');

  let questions = [];
  try { questions = (await fetchBankQuestionsSafe(bank.id)).questions || []; }
  catch (err) {
    if (signal.aborted) return;
    return void (container.innerHTML = `<div class="panel"><p class="muted-text">${escapeHtml(err.message)}</p></div>`);
  }
  if (signal.aborted) return;

  const state = { type: "", chapter: "", quality: "", keyword: "", dupOnly: false, page: 1, pageSize: 30, selectedIds: new Set() };
  container.innerHTML = buildManageShellHtml(bank, banks, isAdmin);

  const chapterSel = container.querySelector("#f-chapter");
  const tbodyEl = container.querySelector("#m-tbody");
  const chkAll = container.querySelector("#chk-all");
  const batchBar = container.querySelector("#m-batch-bar");
  const modal = container.querySelector("#edit-modal");
  let currentFiltered = [];
  let currentPageItems = [];

  const syncChapters = () => {
    const chapters = [...new Set(questions.map((q) => q.chapter).filter(Boolean))];
    if (state.chapter && !chapters.includes(state.chapter)) state.chapter = "";
    chapterSel.innerHTML = `<option value="">全部章节</option>${chapters.map((c) => `<option value="${escapeHtml(c)}" ${state.chapter === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}`;
  };

  const renderListPart = () => {
    syncChapters();
    const dupMap = new Map();
    const typeCounts = {};
    for (const q of questions) {
      const k = `${q.type}\0${normalizeKey(q.title)}`;
      dupMap.set(k, (dupMap.get(k) || 0) + 1);
      typeCounts[q.type] = (typeCounts[q.type] || 0) + 1;
    }
    const kw = state.keyword.trim().toLowerCase();
    currentFiltered = questions.filter((q) => {
      if (state.type && String(q.type) !== state.type) return false;
      if (state.chapter && q.chapter !== state.chapter) return false;
      if (state.dupOnly && (dupMap.get(`${q.type}\0${normalizeKey(q.title)}`) || 0) < 2) return false;
      if (state.quality === "no_analysis" && String(q.analysis || "").trim()) return false;
      if (state.quality === "no_chapter" && String(q.chapter || "").trim()) return false;
      if (state.quality === "has_image" && !(q.images?.length || q.answerImages?.length || String(q.title || "").includes("/uploads/") || String(q.analysis || "").includes("/uploads/"))) return false;
      if (state.quality.startsWith("diff_") && (q.difficulty || "中等") !== state.quality.slice(5)) return false;
      if (kw && !`${q.title} ${(q.options || []).join(" ")} ${(q.answers || []).join(" ")} ${q.analysis || ""} ${q.chapter || ""}`.toLowerCase().includes(kw)) return false;
      return true;
    });
    if (state.dupOnly) currentFiltered.sort((a, b) => normalizeKey(a.title).localeCompare(normalizeKey(b.title)));
    const totalPages = Math.max(1, Math.ceil(currentFiltered.length / state.pageSize));
    state.page = Math.min(state.page, totalPages);
    const startIdx = (state.page - 1) * state.pageSize;
    currentPageItems = currentFiltered.slice(startIdx, startIdx + state.pageSize);

    container.querySelector("#m-stats-row").innerHTML = `
      <span class="muted-text">共 ${questions.length} 题 · 匹配 ${currentFiltered.length} 题</span>
      ${Object.entries(typeCounts).map(([k, v]) => `<span class="type-pill" data-qtype="${escapeHtml(k)}">${TYPE_LABELS[k] || "其他"} ${v}</span>`).join("")}
    `;
    tbodyEl.innerHTML = buildQuestionRowsHtml(currentPageItems, state.selectedIds, isAdmin);
    chkAll.checked = currentPageItems.length > 0 && currentPageItems.every((q) => state.selectedIds.has(q.id));
    batchBar.hidden = !isAdmin || state.selectedIds.size === 0;
    container.querySelector("#m-sel-cnt").textContent = String(state.selectedIds.size);
    container.querySelector("#m-page-info").textContent = `第 ${state.page} / ${totalPages} 页（本页显示 ${currentPageItems.length} 题）`;
    container.querySelector("#pg-prev").disabled = state.page <= 1;
    container.querySelector("#pg-next").disabled = state.page >= totalPages;
  };

  const reloadQuestions = async () => {
    questions = (await fetchBankQuestionsSafe(bank.id, { fresh: true })).questions || [];
    if (signal.aborted) return;
    if (ctx.onRefreshBanksDataOnly) await ctx.onRefreshBanksDataOnly();
    if (signal.aborted) return;
    renderListPart();
  };

  const runBatch = async (payload, okMsg) => {
    try {
      await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/questions/batch`, { method: "POST", body: JSON.stringify({ ids: [...state.selectedIds], ...payload }) });
      state.selectedIds.clear();
      showToast(okMsg, "ok");
      await reloadQuestions();
    } catch (err) { showToast(err.message, "bad"); }
  };

  container.querySelector("#m-bank-select").addEventListener("change", (e) => { onSelectBank?.(e.target.value); renderManageView(container, { ...ctx, activeBankId: e.target.value }); });
  container.querySelector("#f-type").addEventListener("change", (e) => { state.type = e.target.value; state.page = 1; renderListPart(); });
  chapterSel.addEventListener("change", (e) => { state.chapter = e.target.value; state.page = 1; renderListPart(); });
  container.querySelector("#f-quality").addEventListener("change", (e) => { state.quality = e.target.value; state.page = 1; renderListPart(); });
  container.querySelector("#f-kw").addEventListener("input", (e) => { state.keyword = e.target.value; state.page = 1; renderListPart(); });
  container.querySelector("#btn-sel-all-filtered")?.addEventListener("click", () => {
    currentFiltered.forEach((q) => state.selectedIds.add(q.id));
    showToast(`已选中全部匹配结果（${currentFiltered.length} 题）`, "ok");
    renderListPart();
  });
  container.querySelector("#btn-dup-check").addEventListener("click", (e) => {
    state.dupOnly = !state.dupOnly; state.page = 1;
    e.currentTarget.classList.toggle("qs-btn--soft", state.dupOnly);
    e.currentTarget.classList.toggle("qs-btn--ghost", !state.dupOnly);
    renderListPart();
  });
  const runDedupAuto = async () => {
    try {
      const preview = await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/deduplicate`, { method: "POST", body: JSON.stringify({ dryRun: true }) });
      if (!preview.removableCount) return showToast("当前题库未发现同题型重复题", "ok");
      const ok = await openConfirmDialog({
        title: "一键智能去重",
        message: `检测到 ${preview.groupCount} 组重复题，可清理 ${preview.removableCount} 道冗余副本（系统将自动保留有解析、有配图、内容最完整的一条）。确定执行去重吗？`,
        confirmText: `清理 ${preview.removableCount} 题`,
        danger: true
      });
      if (!ok) return;
      const done = await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/deduplicate`, { method: "POST", body: JSON.stringify({ dryRun: false }) });
      showToast(`已自动清理 ${done.removed} 道重复题`, "ok");
      await reloadQuestions();
    } catch (err) { showToast(err.message, "bad"); }
  };
  const runAiFillAna = async () => {
    const ids = [...state.selectedIds];
    const noAnaCnt = questions.filter((q) => !String(q.analysis || "").trim()).length;
    if (!ids.length && !noAnaCnt) return showToast("当前题库所有题目均已有解析", "ok");
    const ok = await openConfirmDialog({
      title: "AI 批量补全缺失解析",
      message: ids.length ? `将使用本地 AI 为已勾选的前 ${Math.min(5, ids.length)} 题生成解析并保存。确认继续？` : `将使用本地 AI 为题库内缺失解析的前 ${Math.min(5, noAnaCnt)} 题自动补全解析。确认继续？`,
      confirmText: "开始生成"
    });
    if (!ok) return;
    showToast("AI 正在批量生成解析，请稍候...");
    try {
      const res = await aiRequest(`/api/banks/${encodeURIComponent(bank.id)}/ai-fill-analysis`, { ids, limit: 5 });
      const failCnt = Number(res.failed || 0);
      showToast(`解析补全完成：成功 ${res.filled}/${res.total} 题${failCnt ? `，失败 ${failCnt} 题` : ""}`, res.filled > 0 ? "ok" : "bad");
      await reloadQuestions();
    } catch (err) { showToast(err.message, "bad"); }
  };
  const runClearBank = async () => {
    if (!questions.length) return showToast("当前题库已为空");
    if (!(await openConfirmDialog({ title: "清空题库试题", message: `确定永久删除「${bank.name}」内的全部 ${questions.length} 道试题吗？此操作不可恢复。`, confirmText: "确认清空", danger: true }))) return;
    try {
      await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/questions/batch`, { method: "POST", body: JSON.stringify({ action: "delete", ids: questions.map((q) => q.id) }) });
      state.selectedIds.clear(); showToast("已清空当前题库全部试题", "ok"); await reloadQuestions();
    } catch (err) { showToast(err.message, "bad"); }
  };
  bindActionMenus(container, {
    signal,
    onSelect: ({ menuId, value }) => {
      if (menuId !== "manage-tools") return;
      if (value === "dedup") runDedupAuto();
      else if (value === "ai-fill") runAiFillAna();
      else if (value === "clear-bank") runClearBank();
    }
  });
  container.querySelector("#pg-size").addEventListener("change", (e) => { state.pageSize = Number(e.target.value); state.page = 1; renderListPart(); });
  container.querySelector("#pg-prev").addEventListener("click", () => { if (state.page > 1) { state.page -= 1; renderListPart(); } });
  container.querySelector("#pg-next").addEventListener("click", () => { state.page += 1; renderListPart(); });
  container.querySelector("#btn-add-one").addEventListener("click", () => { if (!isAdmin) return onRequireLogin(); openQuestionEditorModal(modal, { bankId: bank.id, item: null, onSaved: reloadQuestions }); });
  chkAll.addEventListener("change", () => { currentPageItems.forEach((q) => (chkAll.checked ? state.selectedIds.add(q.id) : state.selectedIds.delete(q.id))); renderListPart(); });
  tbodyEl.addEventListener("change", (e) => { const chk = e.target.closest(".row-chk"); if (!chk) return; const qid = chk.closest("tr").dataset.qid; if (chk.checked) state.selectedIds.add(qid); else state.selectedIds.delete(qid); renderListPart(); });
  tbodyEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const qid = btn.closest("tr").dataset.qid;
    if (btn.dataset.act === "edit") return openQuestionEditorModal(modal, { bankId: bank.id, item: questions.find((q) => q.id === qid), onSaved: reloadQuestions });
    if (!(await openConfirmDialog({ title: "删除试题", message: "确定删除该试题吗？删除后无法恢复。", confirmText: "确认删除", danger: true }))) return;
    try { await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}/questions/${encodeURIComponent(qid)}`, { method: "DELETE" }); state.selectedIds.delete(qid); showToast("已删除", "ok"); await reloadQuestions(); }
    catch (err) { showToast(err.message, "bad"); }
  });
  container.querySelector("#btn-batch-clear")?.addEventListener("click", () => { state.selectedIds.clear(); renderListPart(); });
  container.querySelector("#btn-batch-del")?.addEventListener("click", async () => { if (await openConfirmDialog({ title: "批量删除试题", message: `确定删除选中的 ${state.selectedIds.size} 道试题吗？`, confirmText: "确认删除", danger: true })) runBatch({ action: "delete" }, "批量删除成功"); });
  container.querySelector("#btn-batch-chapter")?.addEventListener("click", async () => { const form = await openFormDialog({ title: `批量修改章节（已选 ${state.selectedIds.size} 题）`, fields: [{ name: "chapter", label: "新的章节名称", placeholder: "如：第一章 绪论" }], submitText: "应用修改" }); if (form) runBatch({ action: "update", chapter: form.chapter.trim() }, "批量修改章节成功"); });
  container.querySelector("#btn-batch-type")?.addEventListener("click", async () => { const form = await openFormDialog({ title: `批量修改题型（已选 ${state.selectedIds.size} 题）`, fields: [{ name: "type", label: "目标题型", type: "select", value: "0", options: Object.entries(TYPE_LABELS).map(([k, v]) => ({ value: k, label: v })) }], submitText: "应用修改" }); if (form && TYPE_LABELS[form.type]) runBatch({ action: "update", type: form.type }, "批量修改题型成功"); });
  container.querySelector("#btn-batch-diff")?.addEventListener("click", async () => { const form = await openFormDialog({ title: `批量修改难度（已选 ${state.selectedIds.size} 题）`, fields: [{ name: "difficulty", label: "目标难度", type: "select", value: "中等", options: ["简单", "中等", "困难"].map((d) => ({ value: d, label: d })) }], submitText: "应用修改" }); if (form?.difficulty) runBatch({ action: "update", difficulty: form.difficulty }, "批量修改难度成功"); });
  const runTransfer = async (mode) => {
    const others = banks.filter((b) => b.id !== bank.id);
    if (!others.length) return showToast("没有其他可选目标题库", "bad");
    const form = await openFormDialog({
      title: `批量${mode === "move" ? "移动" : "复制"}试题（已选 ${state.selectedIds.size} 题）`,
      fields: [{ name: "targetBankId", label: "目标题库", type: "select", value: others[0].id, options: others.map((b) => ({ value: b.id, label: b.name })) }],
      submitText: mode === "move" ? "确认移动" : "确认复制"
    });
    if (form?.targetBankId) runBatch({ action: mode, targetBankId: form.targetBankId }, mode === "move" ? "试题已移动至目标题库" : "试题已复制到目标题库");
  };
  container.querySelector("#btn-batch-move")?.addEventListener("click", () => runTransfer("move"));
  container.querySelector("#btn-batch-copy")?.addEventListener("click", () => runTransfer("copy"));

  renderListPart();
};
