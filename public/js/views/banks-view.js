import {
  apiRequest,
  BANK_CATEGORIES,
  downloadBankFileSafe,
  escapeHtml,
  fetchBankQuestionsSafe,
  printQuestionsDocument,
  showToast
} from "../api.js";
import { mountViewScope } from "../core/view-host.js";
import { openConfirmDialog } from "../dialog.js";
import { bindActionMenus } from "../ui/menu.js";
import { renderSegmentedHtml } from "../ui/primitives.js";
import { renderPaneHtml } from "../ui/surfaces.js";
import { openBankConfigModal, openBankCreateModal, openBankMergeModal, openSubjectModal } from "./banks-modals.js";
import {
  renderBanksTickerHtml,
  renderGroupedBanksHtml,
  renderSubjectBarHtml,
  renderSubjectOverviewHtml,
  renderWorkbenchHtml
} from "./banks-renderers.js";

const VIEW_MODE_KEY = "qs_banks_view_mode";
const ACTIVE_TERM_KEY = "qs_banks_term";
const ACTIVE_SUBJECT_KEY = "qs_banks_subject";

const parseExamTimeMs = (v) => {
  const s = String(v || "").trim();
  if (!s) return NaN;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  return Date.parse(iso.includes("+") || iso.endsWith("Z") ? iso : `${iso}+08:00`);
};

export const renderBanksView = (container, ctx) => {
  const { signal } = mountViewScope("banks");
  const { banks, subjects = [], activeBankId, isAdmin, isLoggedIn, siteInfo, onSelectBank, onNavigate, onRefreshBanks, onRequireUserLogin } = ctx;

  const examNotices = Array.isArray(siteInfo?.siteConfig?.examNotices) ? siteInfo.siteConfig.examNotices : [];
  const terms = [...new Set(subjects.map((s) => s.term).filter(Boolean))];
  let activeTerm = localStorage.getItem(ACTIVE_TERM_KEY) || "ALL";
  if (activeTerm !== "ALL" && !terms.includes(activeTerm)) activeTerm = "ALL";
  let activeSubjectId = localStorage.getItem(ACTIVE_SUBJECT_KEY) || "";
  let activeCategory = "";
  let currentActiveId = banks.some((b) => b.id === activeBankId) ? activeBankId : (banks[0]?.id || "");
  let keyword = "";
  let viewMode = localStorage.getItem(VIEW_MODE_KEY) === "grid" ? "grid" : "list";
  let upcomingExams = [];

  const renderTickerSlot = () => {
    const slot = container.querySelector("#banks-upcoming-exams");
    if (slot) slot.innerHTML = renderBanksTickerHtml({ upcomingExams, examNotices, isAdmin });
  };

  const getFilteredState = () => {
    const termSubjects = activeTerm === "ALL" ? subjects : subjects.filter((s) => s.term === activeTerm);
    const termSubjectIds = new Set(termSubjects.map((s) => s.id));
    if (activeSubjectId && activeSubjectId !== "__none__" && !termSubjectIds.has(activeSubjectId)) activeSubjectId = "";
    const curSubject = subjects.find((s) => s.id === activeSubjectId) || null;
    const kw = keyword.trim().toLowerCase();
    const scopeBanks = banks.filter((b) => {
      if (activeTerm !== "ALL" && !termSubjectIds.has(b.subjectId)) return false;
      if (activeSubjectId === "__none__" && b.subjectId) return false;
      if (activeSubjectId && activeSubjectId !== "__none__" && b.subjectId !== activeSubjectId) return false;
      return true;
    });
    const visibleBanks = scopeBanks.filter((b) => {
      if (activeCategory && (b.category || "theory") !== activeCategory) return false;
      if (kw && !`${b.name} ${b.description || ""} ${b.subjectName || ""}`.toLowerCase().includes(kw)) return false;
      return true;
    });
    return { termSubjects, curSubject, scopeBanks, visibleBanks };
  };

  const renderListArea = () => {
    const { visibleBanks, scopeBanks } = getFilteredState();
    const listWrap = container.querySelector("#banks-scroll-body");
    const cntEl = container.querySelector("#banks-count-lbl");
    if (cntEl) cntEl.textContent = `${visibleBanks.length}/${scopeBanks.length}`;
    if (!listWrap) return;
    listWrap.innerHTML = renderGroupedBanksHtml({
      visibleBanks, subjects, activeSubjectId, activeCategory, keyword, viewMode,
      currentActiveId, isAdmin
    });
  };

  const render = () => {
    const { termSubjects, curSubject, scopeBanks } = getFilteredState();
    const curBank = scopeBanks.find((b) => b.id === currentActiveId) || scopeBanks[0] || banks.find((b) => b.id === currentActiveId) || banks[0] || null;
    if (curBank && curBank.id !== currentActiveId) { currentActiveId = curBank.id; onSelectBank(currentActiveId); }

    const catSegHtml = renderSegmentedHtml({
      items: [{ value: "", label: "全部" }, ...Object.entries(BANK_CATEGORIES).map(([k, lbl]) => ({ value: k, label: lbl }))],
      activeValue: activeCategory,
      dataAttr: "cat-filter",
      ariaLabel: "按类型筛选",
      scrollable: true
    });
    const viewSegHtml = renderSegmentedHtml({
      items: [
        { value: "list", label: "横条", icon: "list" },
        { value: "grid", label: "卡片", icon: "grid" }
      ],
      activeValue: viewMode,
      dataAttr: "view-mode",
      ariaLabel: "切换视图"
    });

    const leftHeadHtml = `
      <div class="banks-filter-bar" style="width:100%;">
        <div class="banks-filter-left">
          ${catSegHtml}
          <span id="banks-count-lbl" class="section-count"></span>
        </div>
        <div class="banks-filter-right">
          <input id="banks-kw" class="banks-filter-input" type="search" value="${escapeHtml(keyword)}" placeholder="搜索题库或科目...">
          ${viewSegHtml}
        </div>
      </div>
      ${renderSubjectOverviewHtml(curSubject, scopeBanks)}
    `;

    container.innerHTML = `
      <div class="view-frame banks-view-frame">
        <div id="banks-upcoming-exams">${renderBanksTickerHtml({ upcomingExams, examNotices, isAdmin })}</div>
        ${renderSubjectBarHtml({ terms, activeTerm, termSubjects, activeSubjectId, curSubject, banks, isAdmin })}
        <div class="qs-split banks-split">
          ${renderPaneHtml({
            className: "banks-main-pane",
            headClass: curSubject ? "qs-pane-head--stack" : "",
            headHtml: leftHeadHtml,
            bodyId: "banks-scroll-body",
            bodyClass: "banks-scroll-body"
          })}
          <aside id="banks-workbench-slot" class="banks-side-col">
            ${renderWorkbenchHtml(curBank, isAdmin)}
          </aside>
        </div>
      </div>
    `;
    renderListArea();
  };

  const handleBankAction = async (action, bankId, modeOverride = "") => {
    const currentBank = banks.find((b) => b.id === bankId);
    onSelectBank(bankId); currentActiveId = bankId;
    if (action === "practice") return onNavigate("practice", { mode: modeOverride || "order" });
    if (action === "manage") return onNavigate("manage");
    if (action === "export-xlsx" || action === "export-json") {
      if (!isLoggedIn) { showToast("请先登录账号后再导出题库", "bad"); return onRequireUserLogin(); }
      try { await downloadBankFileSafe(currentBank, action === "export-xlsx" ? "xlsx" : "json"); } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (action === "print") {
      if (!isLoggedIn) { showToast("请先登录账号后再打印或导出试卷", "bad"); return onRequireUserLogin(); }
      try {
        const res = await fetchBankQuestionsSafe(bankId);
        const withAns = await openConfirmDialog({ title: "打印 / 导出试卷", message: "请选择导出格式：包含参考答案与解析，还是导出纯净空白试卷？", confirmText: "含答案解析", cancelText: "纯试卷", threeState: true });
        if (withAns !== null) printQuestionsDocument(res.bank?.name || "试卷导出", res.questions || [], withAns);
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (action === "config") return openBankConfigModal({ bank: currentBank, subjects, onSaved: onRefreshBanks });
    if (action === "delete") {
      const ok = await openConfirmDialog({ title: "删除题库", message: "确定删除该题库及其全部试题吗？此操作不可撤销！", confirmText: "确认删除", danger: true });
      if (!ok) return;
      try { await apiRequest(`/api/banks/${encodeURIComponent(bankId)}`, { method: "DELETE" }); showToast("题库已删除", "ok"); await onRefreshBanks(); } catch (err) { showToast(err.message, "bad"); }
    }
  };

  const handleAdminMenuAction = async (value) => {
    const defSubId = activeSubjectId && activeSubjectId !== "__none__" ? activeSubjectId : "";
    if (value === "new-subject") {
      return openSubjectModal({
        defaultTerm: activeTerm === "ALL" ? "" : activeTerm,
        onSaved: async (sub) => { activeSubjectId = sub.id; localStorage.setItem(ACTIVE_SUBJECT_KEY, activeSubjectId); await onRefreshBanks(); }
      });
    }
    if (value === "edit-subject") return openSubjectModal({ subject: subjects.find((s) => s.id === activeSubjectId), onSaved: onRefreshBanks });
    if (value === "del-subject") {
      const ok = await openConfirmDialog({ title: "删除科目", message: "确定删除该科目吗？仅解绑归类关系，旗下题库与试题不会丢失。", confirmText: "确认删除", danger: true });
      if (!ok) return;
      try {
        await apiRequest(`/api/subjects/${encodeURIComponent(activeSubjectId)}`, { method: "DELETE" });
        activeSubjectId = ""; localStorage.setItem(ACTIVE_SUBJECT_KEY, "");
        showToast("科目已删除", "ok"); await onRefreshBanks();
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (value === "new-bank") return openBankCreateModal({ subjects, defaultSubjectId: defSubId, onCreated: async (b) => { onSelectBank(b.id); await onRefreshBanks(); } });
    if (value === "merge-bank") return openBankMergeModal({ banks, subjects, defaultSubjectId: defSubId, onMerged: async (b) => { onSelectBank(b.id); await onRefreshBanks(); } });
    if (value === "go-import") return onNavigate("import");
  };

  const { closeAll } = bindActionMenus(container, {
    signal,
    onSelect: ({ menuId, value, itemEl }) => {
      if (menuId === "banks-admin") return handleAdminMenuAction(value);
      const bid = itemEl?.dataset.bankId;
      if (!bid) return;
      if (value.startsWith("practice-")) return handleBankAction("practice", bid, value.replace("practice-", ""));
      handleBankAction(value, bid);
    }
  });

  container.addEventListener("change", (e) => {
    if (e.target.id === "sub-term-sel") { activeTerm = e.target.value; localStorage.setItem(ACTIVE_TERM_KEY, activeTerm); render(); }
  }, { signal });
  container.addEventListener("input", (e) => { if (e.target.id === "banks-kw") { keyword = e.target.value; renderListArea(); } }, { signal });

  container.addEventListener("click", (e) => {
    const tickerExam = e.target.closest("[data-ticker-exam]");
    if (tickerExam) return onNavigate("exams", { examId: tickerExam.dataset.tickerExam });
    const tickerNotice = e.target.closest("[data-ticker-notice]");
    if (tickerNotice) {
      const item = examNotices[Number(tickerNotice.dataset.tickerNotice)];
      if (item) {
        const msg = [item.timeText, item.duration, item.note].filter(Boolean).join("\n");
        openConfirmDialog({ title: item.title || "考试安排详情", message: msg || "暂无更多说明", confirmText: "我知道了", cancelText: "" });
      }
      return;
    }
    if (e.target.closest("#banks-go-exams")) return onNavigate("exams");
    if (e.target.closest("#btn-edit-exam-notices")) return onNavigate("system");
    if (e.target.closest("#btn-back-all-subjects")) { activeSubjectId = ""; localStorage.setItem(ACTIVE_SUBJECT_KEY, ""); return render(); }
    const enterEl = e.target.closest("[data-enter-subject]");
    if (enterEl) { activeSubjectId = enterEl.dataset.enterSubject; localStorage.setItem(ACTIVE_SUBJECT_KEY, activeSubjectId); return render(); }
    const subBtn = e.target.closest("button[data-subject-id]");
    if (subBtn) { activeSubjectId = subBtn.dataset.subjectId; localStorage.setItem(ACTIVE_SUBJECT_KEY, activeSubjectId); return render(); }

    const catBtn = e.target.closest("button[data-cat-filter]");
    if (catBtn) {
      activeCategory = catBtn.dataset.catFilter;
      container.querySelectorAll("button[data-cat-filter]").forEach((b) => {
        const on = b.dataset.catFilter === activeCategory;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      return renderListArea();
    }
    const modeBtn = e.target.closest("button[data-view-mode]");
    if (modeBtn) {
      viewMode = modeBtn.dataset.viewMode === "grid" ? "grid" : "list";
      localStorage.setItem(VIEW_MODE_KEY, viewMode);
      container.querySelectorAll("button[data-view-mode]").forEach((b) => {
        const on = b.dataset.viewMode === viewMode;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      return renderListArea();
    }
    const startBtn = e.target.closest("#wb-start-btn");
    if (startBtn && currentActiveId) { onSelectBank(currentActiveId); return onNavigate("practice", { mode: startBtn.dataset.startMode || "order" }); }
    const wbTile = e.target.closest("[data-wb-mode]");
    if (wbTile && currentActiveId) { onSelectBank(currentActiveId); return onNavigate("practice", { mode: wbTile.dataset.wbMode }); }

    const actionEl = e.target.closest("[data-action]");
    if (actionEl) {
      const bid = actionEl.closest("[data-bank-id]")?.dataset.bankId;
      closeAll();
      if (bid) handleBankAction(actionEl.dataset.action, bid, actionEl.dataset.mode || "");
      return;
    }
    const selectEl = e.target.closest("[data-select-bank]");
    if (selectEl) {
      currentActiveId = selectEl.dataset.selectBank;
      onSelectBank(currentActiveId);
      closeAll();
      const wbSlot = container.querySelector("#banks-workbench-slot");
      const listWrap = container.querySelector("#banks-scroll-body");
      if (wbSlot && listWrap) {
        const prevTop = listWrap.scrollTop;
        wbSlot.innerHTML = renderWorkbenchHtml(banks.find((b) => b.id === currentActiveId) || null, isAdmin);
        renderListArea();
        listWrap.scrollTop = prevTop;
        return;
      }
      render();
    }
  }, { signal });

  render();
  if (isLoggedIn) {
    apiRequest("/api/exams").then((res) => {
      if (signal.aborted) return;
      const now = Date.now();
      upcomingExams = (res.exams || []).filter((ex) => {
        const end = parseExamTimeMs(ex.endTime);
        return !Number.isFinite(end) || end > now;
      });
      renderTickerSlot();
    }).catch(() => {});
  }
};
