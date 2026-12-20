import {
  apiRequest,
  downloadBankFileSafe,
  escapeHtml,
  fetchBankQuestionsSafe,
  peekApiCache,
  printQuestionsDocument,
  showToast
} from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { createModalBackdrop, openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { bindFloatingDismiss } from "../../ui/floating.js";
import { bindActionMenus } from "../../ui/menu.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { notifyPopoverOpen, renderPaneHtml } from "../../ui/surfaces.js";
import { openBankConfigModal, openBankCreateModal, openBankMergeModal, openSubjectManagersModal, openSubjectModal } from "./banks-modals.js";
import {
  renderBanksTickerHtml,
  renderCategoryTabsHtml,
  renderDueReviewBannerHtml,
  renderGroupedBanksHtml,
  renderSubjectOverviewHtml
} from "./banks-renderers.js";
import {
  renderBanksAdminMenuHtml,
  renderSubjectPickerHtml,
  renderSubjectPickerListHtml,
  renderWorkbenchHtml
} from "./banks-sidebars.js";

const VIEW_MODE_KEY = "qs_banks_view_mode";
const ACTIVE_TERM_KEY = "qs_banks_term";
const ACTIVE_SUBJECT_KEY = "qs_banks_subject";

const parseExamTimeMs = (v) => {
  const s = String(v || "").trim();
  if (!s) return NaN;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  return Date.parse(iso.includes("+") || iso.endsWith("Z") ? iso : `${iso}+08:00`);
};

const openAllNoticesDialog = (upcomingExams, examNotices, onNavigate) => {
  const total = upcomingExams.length + examNotices.length;
  const { backdrop, close } = createModalBackdrop();

  const examCards = upcomingExams.map((ex) => {
    const startMs = parseExamTimeMs(ex.startTime);
    const isUpcoming = Number.isFinite(startMs) && startMs > Date.now();
    const endTxt = ex.endTime ? (formatShanghaiDateTime(ex.endTime) || ex.endTime).slice(0, 16) : "";
    const metaBits = [
      endTxt ? `截止 ${endTxt}` : "开放作答中",
      ex.durationMinutes ? `限时 ${ex.durationMinutes} 分钟` : ""
    ].filter(Boolean);
    return `
      <div class="panel" style="padding:11px 14px;border-left:3px solid ${isUpcoming ? "var(--warn,#f59e0b)" : "var(--accent)"};display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div style="min-width:0;flex:1;">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;margin-bottom:4px;">
            <span class="qs-tag ${isUpcoming ? "qs-tag--warn" : "qs-tag--ok"}" style="font-size:0.68rem;">${isUpcoming ? "即将开考" : "在线考试"}</span>
            <strong style="font-size:0.86rem;line-height:1.4;">${escapeHtml(ex.title || "在线考试")}</strong>
          </div>
          <div class="muted-text" style="font-size:0.75rem;font-variant-numeric:tabular-nums;display:flex;flex-wrap:wrap;gap:10px;">
            ${metaBits.map((b) => `<span style="white-space:nowrap;">${escapeHtml(b)}</span>`).join("")}
          </div>
        </div>
        <button type="button" class="qs-btn qs-btn--soft qs-btn--sm js-go-exam" style="flex:none;">去考试 →</button>
      </div>`;
  }).join("");

  const noticeCards = examNotices.map((n) => {
    const metaBits = [n.timeText, n.duration].filter(Boolean);
    return `
      <div class="panel" style="padding:11px 14px;border-left:3px solid var(--line-strong,var(--line));">
        <div class="row-gap" style="justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <span class="qs-tag" style="font-size:0.68rem;">考试安排</span>
            <strong style="font-size:0.86rem;">${escapeHtml(n.title || "考试通知")}</strong>
          </div>
          ${metaBits.length ? `<span class="muted-text" style="font-size:0.74rem;white-space:nowrap;">${escapeHtml(metaBits.join(" · "))}</span>` : ""}
        </div>
        ${n.note ? `<div class="muted-text" style="font-size:0.78rem;line-height:1.55;">${escapeHtml(n.note)}</div>` : ""}
      </div>`;
  }).join("");

  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:600px;max-height:82vh;display:flex;flex-direction:column;">
      <div class="modal-head">
        <div class="row-gap" style="gap:8px;">
          <h3 style="margin:0;">全部考试动态与日程</h3>
          <span class="qs-tag">${total} 项</span>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="en-close">关闭</button>
      </div>
      <div class="modal-body stack-form" style="overflow:auto;flex:1;gap:8px;padding:14px 16px;">
        ${total ? `${examCards}${noticeCards}` : '<div class="muted-text" style="text-align:center;padding:24px;">暂无考试安排</div>'}
      </div>
      <div class="modal-foot" style="justify-content:space-between;">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-go-exam">前往在线考试 →</button>
        <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" id="en-ok">我知道了</button>
      </div>
    </div>`;
  backdrop.querySelector("#en-close")?.addEventListener("click", close);
  backdrop.querySelector("#en-ok")?.addEventListener("click", close);
  backdrop.querySelectorAll(".js-go-exam").forEach((b) => b.addEventListener("click", () => {
    close();
    if (typeof onNavigate === "function") onNavigate("exams");
    else location.hash = "#exams";
  }));
};

export const renderBanksView = (container, ctx) => {
  const { signal } = mountViewScope("banks");
  const { banks, subjects = [], activeBankId, isAdmin, isLoggedIn, siteInfo, onSelectBank, onNavigate, onRefreshBanks, onRequireUserLogin } = ctx;

  const examNotices = Array.isArray(siteInfo?.siteConfig?.examNotices) ? siteInfo.siteConfig.examNotices : [];
  const terms = [...new Set(subjects.map((s) => s.term).filter(Boolean))];
  let activeTerm = storageGet(ACTIVE_TERM_KEY, "ALL") || "ALL";
  if (activeTerm !== "ALL" && !terms.includes(activeTerm)) activeTerm = "ALL";
  let activeSubjectId = storageGet(ACTIVE_SUBJECT_KEY);
  let activeCategory = "";
  let currentActiveId = banks.some((b) => b.id === activeBankId) ? activeBankId : (banks[0]?.id || "");
  let keyword = "";
  let viewMode = storageGet(VIEW_MODE_KEY) === "grid" ? "grid" : "list";
  const pickUpcomingExams = (list) => {
    const now = Date.now();
    return (list || []).filter((ex) => {
      const end = parseExamTimeMs(ex.endTime);
      return !Number.isFinite(end) || end > now;
    });
  };
  const cachedExamsRes = isLoggedIn ? peekApiCache("/api/exams") : null;
  let upcomingExams = cachedExamsRes ? pickUpcomingExams(cachedExamsRes.exams) : [];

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
      visibleBanks, subjects, activeSubjectId, activeCategory, keyword, viewMode, currentActiveId, isAdmin
    });
  };

  let pickerOpen = false;
  let pickerKw = "";

  const setPickerOpen = (open) => {
    pickerOpen = Boolean(open);
    const pop = container.querySelector("#sub-picker-pop");
    const btn = container.querySelector("#sub-picker-btn");
    if (pop) {
      if (pickerOpen) showAnimated(pop);
      else animateOutAndHide(pop, { timeoutMs: 120 });
    }
    if (btn) {
      btn.setAttribute("aria-expanded", pickerOpen ? "true" : "false");
      btn.classList.toggle("is-open", pickerOpen);
    }
    if (pickerOpen) {
      notifyPopoverOpen(pop, btn);
      closeAll();
      const kwInput = container.querySelector("#sub-picker-kw");
      if (kwInput) { kwInput.value = pickerKw; requestAnimationFrame(() => kwInput.focus()); }
    }
  };

  const refreshPickerList = () => {
    const listEl = container.querySelector("#sub-picker-list");
    if (!listEl) return;
    const { termSubjects } = getFilteredState();
    listEl.innerHTML = renderSubjectPickerListHtml({ terms, activeTerm, termSubjects, activeSubjectId, banks, pickerKw });
  };

  const render = () => {
    const { termSubjects, curSubject, scopeBanks } = getFilteredState();
    const curBank = scopeBanks.find((b) => b.id === currentActiveId) || scopeBanks[0] || banks.find((b) => b.id === currentActiveId) || banks[0] || null;
    if (curBank && curBank.id !== currentActiveId) { currentActiveId = curBank.id; onSelectBank(currentActiveId); }

    const showPicker = subjects.length > 0 || terms.length > 0 || isAdmin;
    const viewSegHtml = renderSegmentedHtml({
      items: [
        { value: "list", label: "横条", icon: "list" },
        { value: "grid", label: "卡片", icon: "grid" }
      ],
      activeValue: viewMode,
      dataAttr: "view-mode",
      ariaLabel: "切换视图"
    });
    const centerHeadHtml = `
      <div class="banks-toolbar" style="width:100%;">
        <div class="banks-tb-left">
          ${showPicker ? renderSubjectPickerHtml({ terms, activeTerm, termSubjects, activeSubjectId, curSubject, banks, scopeBanks, isAdmin }) : ""}
          ${showPicker ? '<span class="banks-tb-sep" aria-hidden="true"></span>' : ""}
          ${renderCategoryTabsHtml(activeCategory)}
          <span id="banks-count-lbl" class="section-count"></span>
        </div>
        <div class="banks-tb-right">
          <input id="banks-kw" class="banks-filter-input" type="search" value="${escapeHtml(keyword)}" placeholder="搜索题库或科目...">
          ${viewSegHtml}
          ${isAdmin ? renderBanksAdminMenuHtml(curSubject) : ""}
        </div>
      </div>
      ${renderSubjectOverviewHtml(curSubject, scopeBanks)}
    `;

    const duoHtml = `
      ${renderPaneHtml({
        className: "banks-main-pane",
        headClass: curSubject ? "qs-pane-head--stack" : "",
        headHtml: centerHeadHtml,
        bodyId: "banks-scroll-body",
        bodyClass: "banks-scroll-body"
      })}
      <aside id="banks-workbench-slot" class="banks-side-col">
        ${renderWorkbenchHtml(curBank, isAdmin)}
      </aside>
    `;
    const duoEl = container.querySelector(".banks-duo");
    if (duoEl) {
      duoEl.innerHTML = duoHtml;
    } else {
      container.innerHTML = `
        <div class="view-frame banks-view-frame">
          <div id="banks-upcoming-exams">${renderBanksTickerHtml({ upcomingExams, examNotices, isAdmin })}</div>
          ${renderDueReviewBannerHtml(banks)}
          <div class="banks-duo">${duoHtml}</div>
        </div>
      `;
    }
    pickerOpen = false;
    pickerKw = "";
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
        const form = await openFormDialog({
          title: "打印 / 导出试卷",
          fields: [
            {
              name: "layout",
              label: "导出排版模式",
              type: "select",
              value: "blank_appendix",
              options: [
                { value: "blank_appendix", label: "空白练习卷 + 独立答案附录页（推荐）" },
                { value: "inline", label: "讲义模式（随题附参考答案与解析）" },
                { value: "blank", label: "纯空白练习卷（隐藏答案）" }
              ]
            }
          ],
          submitText: "生成打印页"
        });
        if (form) {
          printQuestionsDocument(
            res.bank?.name || "试卷导出",
            res.questions || [],
            form.layout === "inline",
            { answerAppendix: form.layout === "blank_appendix" }
          );
        }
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
        onSaved: async (sub) => { activeSubjectId = sub.id; storageSet(ACTIVE_SUBJECT_KEY, activeSubjectId); await onRefreshBanks(); }
      });
    }
    if (value === "edit-subject") return openSubjectModal({ subject: subjects.find((s) => s.id === activeSubjectId), onSaved: onRefreshBanks });
    if (value === "subject-managers") return openSubjectManagersModal({ subject: subjects.find((s) => s.id === activeSubjectId), onSaved: onRefreshBanks });
    if (value === "del-subject") {
      const ok = await openConfirmDialog({ title: "删除科目", message: "确定删除该科目吗？仅解绑归类关系，旗下题库与试题不会丢失。", confirmText: "确认删除", danger: true });
      if (!ok) return;
      try {
        await apiRequest(`/api/subjects/${encodeURIComponent(activeSubjectId)}`, { method: "DELETE" });
        activeSubjectId = ""; storageSet(ACTIVE_SUBJECT_KEY, "");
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

  bindFloatingDismiss({
    isOpen: () => pickerOpen,
    getPopover: () => container.querySelector("#sub-picker-pop"),
    isInside: (t) => Boolean(t instanceof Element && t.closest(".sub-picker-wrap")),
    onClose: () => setPickerOpen(false),
    scroll: false,
    resize: false,
    signal
  });

  let banksKwTimer = null;
  let pickerKwTimer = null;
  signal.addEventListener("abort", () => { clearTimeout(banksKwTimer); clearTimeout(pickerKwTimer); }, { once: true });
  container.addEventListener("input", (e) => {
    if (e.target.id === "banks-kw") {
      keyword = e.target.value;
      clearTimeout(banksKwTimer);
      banksKwTimer = setTimeout(() => { if (!signal.aborted) renderListArea(); }, 120);
    }
    if (e.target.id === "sub-picker-kw") {
      pickerKw = e.target.value;
      clearTimeout(pickerKwTimer);
      pickerKwTimer = setTimeout(() => { if (!signal.aborted) refreshPickerList(); }, 100);
    }
  }, { signal });

  container.addEventListener("dblclick", (e) => {
    const sel = e.target.closest("[data-select-bank]");
    if (!sel) return;
    const bank = banks.find((b) => b.id === sel.dataset.selectBank);
    if (!bank) return;
    handleBankAction("practice", bank.id, (bank.category || "theory") === "notes" ? "recite" : "order");
  }, { signal });

  container.addEventListener("click", (e) => {
    if (e.target.closest("#sub-picker-btn")) { setPickerOpen(!pickerOpen); return; }
    if (e.target.closest("#sub-picker-clear")) {
      activeTerm = "ALL"; activeSubjectId = "";
      storageSet(ACTIVE_TERM_KEY, "ALL"); storageSet(ACTIVE_SUBJECT_KEY, "");
      return render();
    }
    const termBtn = e.target.closest("[data-picker-term]");
    if (termBtn) {
      activeTerm = termBtn.dataset.pickerTerm || "ALL";
      activeSubjectId = "";
      storageSet(ACTIVE_TERM_KEY, activeTerm);
      storageSet(ACTIVE_SUBJECT_KEY, "");
      render();
      setPickerOpen(true);
      return;
    }
    const pickerAct = e.target.closest("[data-picker-action]");
    if (pickerAct) { setPickerOpen(false); return handleAdminMenuAction(pickerAct.dataset.pickerAction); }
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
    if (e.target.closest("#banks-all-notices")) return openAllNoticesDialog(upcomingExams, examNotices, onNavigate);
    if (e.target.closest("#banks-go-exams")) return onNavigate("exams");
    if (e.target.closest("#btn-edit-exam-notices")) return onNavigate("system");
    if (e.target.closest("#btn-back-all-subjects")) { activeSubjectId = ""; storageSet(ACTIVE_SUBJECT_KEY, ""); return render(); }
    const enterEl = e.target.closest("[data-enter-subject]");
    if (enterEl) { activeSubjectId = enterEl.dataset.enterSubject; storageSet(ACTIVE_SUBJECT_KEY, activeSubjectId); return render(); }
    const subBtn = e.target.closest("button[data-subject-id]");
    if (subBtn) { activeSubjectId = subBtn.dataset.subjectId; storageSet(ACTIVE_SUBJECT_KEY, activeSubjectId); return render(); }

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
      storageSet(VIEW_MODE_KEY, viewMode);
      container.querySelectorAll("button[data-view-mode]").forEach((b) => {
        const on = b.dataset.viewMode === viewMode;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      return renderListArea();
    }
    const reviewBtn = e.target.closest("[data-review-bank]");
    if (reviewBtn?.dataset.reviewBank) {
      return handleBankAction("practice", reviewBtn.dataset.reviewBank, "review");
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
      const nextId = selectEl.dataset.selectBank;
      if (nextId === currentActiveId) return;
      currentActiveId = nextId;
      onSelectBank(currentActiveId);
      closeAll();
      const wbSlot = container.querySelector("#banks-workbench-slot");
      const listWrap = container.querySelector("#banks-scroll-body");
      if (wbSlot && listWrap) {
        wbSlot.innerHTML = renderWorkbenchHtml(banks.find((b) => b.id === currentActiveId) || null, isAdmin);
        listWrap.querySelectorAll("[data-bank-id]").forEach((el) => {
          const hit = el.dataset.bankId === currentActiveId;
          const btn = el.querySelector('button[data-action="practice"]');
          if (el.classList.contains("bank-card")) {
            el.classList.toggle("selected", hit);
            btn?.classList.toggle("qs-btn--primary", hit);
            btn?.classList.toggle("qs-btn--secondary", !hit);
          } else {
            el.classList.toggle("is-selected", hit);
            btn?.classList.toggle("qs-btn--soft", hit);
            btn?.classList.toggle("qs-btn--ghost", !hit);
          }
        });
        return;
      }
      render();
    }
  }, { signal });

  render();
  if (isLoggedIn && !cachedExamsRes) {
    apiRequest("/api/exams", { signal }).then((res) => {
      if (signal.aborted) return;
      upcomingExams = pickUpcomingExams(res.exams);
      if (upcomingExams.length) renderTickerSlot();
    }).catch(() => {});
  }
};
