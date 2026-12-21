import {
  apiRequest,
  downloadBankFileSafe,
  escapeHtml,
  getGlobalSettings,
  getJoinedBankIds,
  saveGlobalSettings,
  showToast,
  toggleJoinedBankId
} from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { renderIconBtnHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { bindActionMenus } from "../../ui/menu.js";
import {
  buildCatalogTree,
  getCatalogBreadcrumb,
  matchCourseToCatalogNode,
  renderCatalogTreeHtml
} from "./banks-catalog-tree.js";
import { openBankConfigModal, openBankCreateModal, openBankMergeModal, openSubjectManagersModal, openSubjectModal } from "./banks-modals.js";
import { renderCourseDetailHtml, renderCourseListColHtml, renderCourseTopbarParts } from "./banks-renderers.js";
import { renderBanksAdminMenuHtml } from "./banks-sidebars.js";
import {
  bindSquareSplitResizers,
  buildCourseItems,
  openJoinByCodeDialog,
  openPrintBankDialog,
  renderSearchResultsHtml,
  searchSquareCatalog
} from "./banks-square-actions.js";

const TREE_NODE_KEY = "qs_banks_tree_node";
const TREE_COLLAPSED_KEY = "qs_banks_tree_collapsed";

export const renderBanksView = (container, ctx) => {
  const { signal } = mountViewScope("banks");
  const { banks = [], subjects = [], activeBankId = "", isAdmin, isLoggedIn, onSelectBank, onNavigate, onRefreshBanks, onRefreshBanksDataOnly, onRequireUserLogin } = ctx;

  const { list: catalogTree, totalCourses } = buildCatalogTree(subjects, banks);
  const allCourses = buildCourseItems(subjects, banks);
  const enrolledState = new Map(allCourses.map((c) => [c.id, { enrolled: c.enrolled, enrollSource: c.enrollSource }]));

  let activeNode = storageGet(TREE_NODE_KEY) || "all";
  const validCrumbs = getCatalogBreadcrumb(activeNode, catalogTree);
  if (activeNode !== "all" && validCrumbs.length <= 1) activeNode = "all";

  const expandedTreeSet = new Set();
  for (const seg of validCrumbs) {
    if (seg.key !== "all") expandedTreeSet.add(seg.key);
  }
  if (!expandedTreeSet.size && catalogTree[0]) expandedTreeSet.add(catalogTree[0].nodeKey);

  const initSettings = getGlobalSettings();
  let leftPct = Math.min(32, Math.max(12, Number(initSettings.squareLeftPct || 16)));
  let midPct = Math.min(38, Math.max(15, Number(initSettings.squareMidPct || 20)));
  let treeCollapsed = storageGet(TREE_COLLAPSED_KEY) === "1";
  let keyword = "";
  let selectedCourseId = allCourses[0]?.id || "";
  let selectedBankIds = new Set(activeBankId ? [activeBankId] : []);
  let lastBankAnchorId = activeBankId || "";
  let currentRenderedCourse = null;

  const applySplitPcts = () => {
    const layout = container.querySelector(".banks-square-layout");
    if (!layout) return;
    layout.style.setProperty("--sq-left-pct", `${leftPct}%`);
    layout.style.setProperty("--sq-mid-pct", `${midPct}%`);
  };

  let searchResults = [];

  const getFilteredCourses = () => allCourses
    .filter((c) => matchCourseToCatalogNode(c, activeNode))
    .map((c) => ({ ...c, ...(enrolledState.get(c.id) || {}) }));

  const closeSearchPop = () => {
    const pop = container.querySelector("#sq-search-pop");
    if (pop) pop.hidden = true;
  };

  const renderSearchPop = () => {
    const pop = container.querySelector("#sq-search-pop");
    if (!pop) return;
    const kw = keyword.trim();
    if (!kw) { pop.hidden = true; return; }
    searchResults = searchSquareCatalog(kw, { catalogTree, allCourses });
    pop.innerHTML = renderSearchResultsHtml(searchResults, kw, escapeHtml);
    pop.hidden = false;
  };

  const locateSearchResult = (item) => {
    if (!item) return;
    if (item.collegeKey) expandedTreeSet.add(item.collegeKey);
    activeNode = item.nodeKey || "all";
    storageSet(TREE_NODE_KEY, activeNode);
    if (item.courseId) selectedCourseId = item.courseId;
    if (item.bankId) {
      selectedBankIds = new Set([item.bankId]);
      lastBankAnchorId = item.bankId;
    }
    closeSearchPop();
    renderTreeSlot();
    renderCoursesAndDetail();
    container.querySelector(".banks-tree-body .cat-tree-row.is-active")?.scrollIntoView({ block: "nearest" });
    container.querySelector(".sq-course-list .sq-course-item.is-selected")?.scrollIntoView({ block: "nearest" });
  };

  const renderTreeSlot = () => {
    const slot = container.querySelector("#banks-tree-body");
    if (slot) {
      slot.innerHTML = renderCatalogTreeHtml({
        treeList: catalogTree,
        totalCourses,
        activeNode,
        expandedSet: expandedTreeSet,
        treeKw: ""
      });
    }
  };

  const renderCoursesAndDetail = () => {
    const matched = getFilteredCourses();
    if (!matched.some((c) => c.id === selectedCourseId)) {
      selectedCourseId = matched[0]?.id || "";
    }
    const curCourse = matched.find((c) => c.id === selectedCourseId) || null;
    currentRenderedCourse = curCourse;
    if (curCourse) {
      const validIds = new Set(curCourse.banks.map((b) => b.id));
      selectedBankIds = new Set([...selectedBankIds].filter((id) => validIds.has(id)));
      if (!selectedBankIds.size && curCourse.banks[0]) {
        selectedBankIds.add(curCourse.banks[0].id);
        lastBankAnchorId = curCourse.banks[0].id;
      }
    } else {
      selectedBankIds.clear();
    }

    const crumbs = getCatalogBreadcrumb(activeNode, catalogTree);
    const titleEl = container.querySelector("#sq-mid-title");
    if (titleEl) titleEl.textContent = `${crumbs[crumbs.length - 1]?.label || "全部课程"} (${matched.length})`;

    const listEl = container.querySelector("#sq-course-list");
    if (listEl) listEl.innerHTML = renderCourseListColHtml({ courses: matched, selectedCourseId, isLoggedIn });

    const { metaHtml, opsHtml } = renderCourseTopbarParts({
      course: curCourse,
      isLoggedIn,
      adminMenuHtml: isAdmin ? renderBanksAdminMenuHtml(null) : ""
    });
    const metaEl = container.querySelector("#sq-detail-meta");
    const opsEl = container.querySelector("#sq-detail-ops");
    if (metaEl) metaEl.innerHTML = metaHtml;
    if (opsEl) opsEl.innerHTML = opsHtml;

    const detailEl = container.querySelector("#sq-course-detail");
    if (detailEl) {
      detailEl.innerHTML = renderCourseDetailHtml({
        course: curCourse,
        selectedBankIds: [...selectedBankIds],
        joinedBankIds: isLoggedIn ? getJoinedBankIds() : [],
        isLoggedIn,
        isAdmin
      });
    }
  };

  const render = () => {
    container.innerHTML = `
      <div class="view-frame banks-view-frame">
        <div class="banks-square-layout ${treeCollapsed ? "is-tree-collapsed" : ""}">
          <aside class="banks-tree-aside" aria-label="学院与专业目录" ${treeCollapsed ? "hidden" : ""}>
            <div class="banks-tree-head">
              <span class="banks-tree-title">学院 · 专业</span>
              <div class="row-gap" style="gap:2px;">
                ${renderIconBtnHtml({ id: "banks-tree-toggle-all", icon: "list", title: "全部展开或收起学院目录" })}
                ${renderIconBtnHtml({ id: "banks-tree-hide", icon: "chevronLeft", title: "收起目录栏" })}
              </div>
            </div>
            <div id="banks-tree-body" class="banks-tree-body"></div>
          </aside>

          <div class="sq-resizer" data-sq-resize="left" role="separator" aria-orientation="vertical" title="左右拖动调整目录栏宽度（双击恢复默认比例）" ${treeCollapsed ? "hidden" : ""}></div>

          <section class="sq-mid-col" aria-label="课程列表">
            <div class="sq-mid-head">
              <div class="sq-mid-title-bar">
                <button type="button" id="banks-tree-show" class="qs-btn qs-btn--ghost qs-btn--sm" title="展开学院与专业目录" ${treeCollapsed ? "" : "hidden"}>
                  ${iconSvg("layers", 14)}
                </button>
                <span id="sq-mid-title" class="sq-mid-title">全部课程</span>
                <button type="button" id="banks-join-by-code" class="qs-btn qs-btn--ghost qs-btn--sm" title="输入课程编号（如 SE001）或题库编号（如 SE001-1）快速加入">+ 按号加入</button>
              </div>
            </div>
            <div id="sq-course-list" class="sq-course-list"></div>
          </section>

          <div class="sq-resizer" data-sq-resize="mid" role="separator" aria-orientation="vertical" title="左右拖动调整课程列表宽度（双击恢复默认比例）"></div>

          <section class="sq-detail-col" aria-label="课程详情与题库">
            <div class="sq-detail-topbar">
              <div id="sq-detail-meta" class="sq-detail-meta"></div>
              <div class="sq-global-search-wrap">
                <span class="sq-global-search-ico" aria-hidden="true">${iconSvg("search", 13)}</span>
                <input id="banks-kw" class="sq-global-search-input" type="search" value="${escapeHtml(keyword)}" placeholder="搜学院、课程或编号…" aria-label="统一搜索题库广场" autocomplete="off">
                <div id="sq-search-pop" class="sq-search-pop" hidden></div>
              </div>
              <div id="sq-detail-ops" class="sq-detail-topbar-ops"></div>
            </div>
            <div id="sq-course-detail" class="sq-detail-content"></div>
          </section>
        </div>
      </div>
    `;
    applySplitPcts();
    renderTreeSlot();
    renderCoursesAndDetail();
  };

  const handleToggleCourseJoin = async (subjectId, currentlyEnrolled) => {
    if (!isLoggedIn) {
      showToast("登录后即可整门加入「我的学习」", "info");
      return onRequireUserLogin?.();
    }
    try {
      if (currentlyEnrolled) {
        await apiRequest(`/api/user/courses/${encodeURIComponent(subjectId)}`, { method: "DELETE" });
        enrolledState.set(subjectId, { enrolled: false, enrollSource: "" });
        showToast("已退出该课程（历史刷题进度已保留）", "ok");
      } else {
        const res = await apiRequest("/api/user/courses", {
          method: "POST",
          body: JSON.stringify({ subjectId })
        });
        enrolledState.set(subjectId, { enrolled: true, enrollSource: "direct" });
        showToast(`已整门加入「${res?.subject?.name || "课程"}」`, "ok");
      }
      renderCoursesAndDetail();
      void onRefreshBanksDataOnly?.();
    } catch (err) {
      showToast(err.message || "操作失败", "bad");
    }
  };

  const handleJoinByCode = () => openJoinByCodeDialog({
    allCourses,
    enrolledState,
    isLoggedIn,
    onRequireUserLogin,
    onSelectTarget: (cid, bid) => {
      selectedCourseId = cid;
      selectedBankIds = new Set([bid]);
      lastBankAnchorId = bid;
      renderCoursesAndDetail();
    },
    onRefreshBanks
  });

  const handleBankAction = async (action, bankId, modeOverride = "") => {
    const currentBank = banks.find((b) => b.id === bankId);
    if (action === "toggle-join-bank") {
      if (!isLoggedIn) {
        showToast("登录后即可单独加入「我的学习」", "info");
        return onRequireUserLogin?.();
      }
      const joined = toggleJoinedBankId(bankId);
      showToast(joined ? `已单独加入题库「${currentBank?.name || "题库"}」` : "已移出我的学习", "ok");
      renderCoursesAndDetail();
      return;
    }
    onSelectBank(bankId);
    if (action === "practice") return onNavigate("practice", { bankId, mode: modeOverride || "order" });
    if (action === "manage") return onNavigate("manage");
    if (action === "export-xlsx" || action === "export-json") {
      if (!isLoggedIn) { showToast("请先登录账号后再导出题库", "bad"); return onRequireUserLogin(); }
      try { await downloadBankFileSafe(currentBank, action === "export-xlsx" ? "xlsx" : "json"); } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (action === "print") {
      if (!isLoggedIn) { showToast("请先登录账号后再打印或导出试卷", "bad"); return onRequireUserLogin(); }
      return openPrintBankDialog(bankId);
    }
    if (action === "config") return openBankConfigModal({ bank: currentBank, subjects, onSaved: onRefreshBanks });
    if (action === "delete") {
      const ok = await openConfirmDialog({ title: "删除题库", message: "确定删除该题库及其全部试题吗？此操作不可撤销！", confirmText: "确认删除", danger: true });
      if (!ok) return;
      try { await apiRequest(`/api/banks/${encodeURIComponent(bankId)}`, { method: "DELETE" }); showToast("题库已删除", "ok"); await onRefreshBanks(); } catch (err) { showToast(err.message, "bad"); }
    }
  };

  const handleAdminMenuAction = async (value) => {
    const curSub = subjects.find((s) => s.id === selectedCourseId) || null;
    if (value === "new-subject") return openSubjectModal({ onSaved: onRefreshBanks });
    if (value === "edit-subject") return openSubjectModal({ subject: curSub || subjects[0], onSaved: onRefreshBanks });
    if (value === "subject-managers") return openSubjectManagersModal({ subject: curSub || subjects[0], onSaved: onRefreshBanks });
    if (value === "new-bank") return openBankCreateModal({ subjects, defaultSubjectId: curSub?.id || "", onCreated: async (b) => { onSelectBank(b.id); await onRefreshBanks(); } });
    if (value === "merge-bank") return openBankMergeModal({ banks, subjects, defaultSubjectId: curSub?.id || "", onMerged: async (b) => { onSelectBank(b.id); await onRefreshBanks(); } });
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

  let banksKwTimer = null;
  signal.addEventListener("abort", () => { clearTimeout(banksKwTimer); }, { once: true });
  container.addEventListener("input", (e) => {
    if (e.target.id === "banks-kw") {
      keyword = e.target.value;
      clearTimeout(banksKwTimer);
      banksKwTimer = setTimeout(() => { if (!signal.aborted) renderSearchPop(); }, 80);
    }
  }, { signal });
  container.addEventListener("focusin", (e) => {
    if (e.target.id === "banks-kw" && keyword.trim()) renderSearchPop();
  }, { signal });
  document.addEventListener("click", (e) => {
    if (!(e.target instanceof Element) || !e.target.closest(".sq-global-search-wrap")) closeSearchPop();
  }, { signal });

  container.addEventListener("click", (e) => {
    const pickBtn = e.target.closest("[data-sq-pick]");
    if (pickBtn) {
      locateSearchResult(searchResults[Number(pickBtn.dataset.sqPick)]);
      return;
    }
    if (e.target.closest("#banks-join-by-code")) return handleJoinByCode();

    if (e.target.closest("#banks-tree-hide") || e.target.closest("#banks-tree-show")) {
      treeCollapsed = !treeCollapsed;
      storageSet(TREE_COLLAPSED_KEY, treeCollapsed ? "1" : "0");
      const layout = container.querySelector(".banks-square-layout");
      const aside = container.querySelector(".banks-tree-aside");
      const leftResizer = container.querySelector('[data-sq-resize="left"]');
      const showBtn = container.querySelector("#banks-tree-show");
      layout?.classList.toggle("is-tree-collapsed", treeCollapsed);
      if (aside) aside.hidden = treeCollapsed;
      if (leftResizer) leftResizer.hidden = treeCollapsed;
      if (showBtn) showBtn.hidden = !treeCollapsed;
      return;
    }

    if (e.target.closest("#banks-tree-toggle-all")) {
      const expandableKeys = catalogTree.filter((c) => c.majors.length > 0).map((c) => c.nodeKey);
      const allOpen = expandableKeys.length > 0 && expandableKeys.every((k) => expandedTreeSet.has(k));
      expandedTreeSet.clear();
      if (!allOpen) expandableKeys.forEach((k) => expandedTreeSet.add(k));
      renderTreeSlot();
      return;
    }

    const treeToggle = e.target.closest("[data-tree-toggle]");
    if (treeToggle) {
      const k = treeToggle.dataset.treeToggle;
      if (expandedTreeSet.has(k)) expandedTreeSet.delete(k);
      else expandedTreeSet.add(k);
      renderTreeSlot();
      return;
    }

    const treeSelect = e.target.closest("[data-tree-select]");
    if (treeSelect) {
      const next = treeSelect.dataset.treeSelect || "all";
      if (next.startsWith("college:")) {
        if (activeNode === next && expandedTreeSet.has(next)) expandedTreeSet.delete(next);
        else expandedTreeSet.add(next);
      }
      activeNode = next;
      storageSet(TREE_NODE_KEY, activeNode);
      renderTreeSlot();
      renderCoursesAndDetail();
      return;
    }

    const courseSel = e.target.closest("[data-select-course]");
    if (courseSel) {
      selectedCourseId = courseSel.dataset.selectCourse || "";
      renderCoursesAndDetail();
      return;
    }

    const joinBtn = e.target.closest("[data-course-join]");
    if (joinBtn) {
      return handleToggleCourseJoin(joinBtn.dataset.courseJoin, joinBtn.dataset.enrolled === "1");
    }

    const actionEl = e.target.closest("[data-action]");
    if (actionEl) {
      const bid = actionEl.closest("[data-bank-id]")?.dataset.bankId;
      closeAll();
      if (bid) handleBankAction(actionEl.dataset.action, bid, actionEl.dataset.mode || "");
      return;
    }

    const batchBtn = e.target.closest("[data-batch-banks]");
    if (batchBtn) {
      const op = batchBtn.dataset.batchBanks;
      if (op === "clear") {
        const keep = lastBankAnchorId || [...selectedBankIds][0] || "";
        selectedBankIds = keep ? new Set([keep]) : new Set();
        renderCoursesAndDetail();
        return;
      }
      if (!isLoggedIn) {
        showToast("登录后即可批量管理「我的学习」", "info");
        return onRequireUserLogin?.();
      }
      const settings = getGlobalSettings();
      const set = new Set(settings.joinedBankIds || []);
      const targets = [...selectedBankIds];
      if (op === "join") {
        for (const id of targets) set.add(id);
        saveGlobalSettings({ ...settings, joinedBankIds: [...set] });
        showToast(`已批量加入 ${targets.length} 套题库到「我的学习」`, "ok");
      } else if (op === "remove") {
        for (const id of targets) set.delete(id);
        saveGlobalSettings({ ...settings, joinedBankIds: [...set] });
        showToast(`已批量移出 ${targets.length} 套题库`, "ok");
      }
      renderCoursesAndDetail();
      return;
    }

    // 点击题库行仅选中：普通单击单选、⌘/Ctrl 逐个多选、Shift 区间连选
    const bankRow = e.target.closest("[data-select-bank]");
    if (bankRow && !e.target.closest("button")) {
      const bid = bankRow.dataset.selectBank;
      if (!bid) return;
      if (e.metaKey || e.ctrlKey) {
        if (selectedBankIds.has(bid)) {
          if (selectedBankIds.size > 1) selectedBankIds.delete(bid);
        } else {
          selectedBankIds.add(bid);
        }
        lastBankAnchorId = bid;
      } else if (e.shiftKey && lastBankAnchorId && currentRenderedCourse?.banks?.length) {
        const ids = currentRenderedCourse.banks.map((b) => b.id);
        const a = ids.indexOf(lastBankAnchorId);
        const b = ids.indexOf(bid);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          selectedBankIds = new Set(ids.slice(lo, hi + 1));
        } else {
          selectedBankIds = new Set([bid]);
        }
      } else {
        selectedBankIds = new Set([bid]);
        lastBankAnchorId = bid;
      }
      onSelectBank(bid);
      renderCoursesAndDetail();
    }
  }, { signal });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && document.activeElement?.id === "banks-kw" && searchResults.length) {
      e.preventDefault();
      locateSearchResult(searchResults[0]);
      return;
    }
    if (e.key === "Escape") {
      closeSearchPop();
      if (selectedBankIds.size > 1) {
        const keep = lastBankAnchorId || [...selectedBankIds][0] || "";
        selectedBankIds = keep ? new Set([keep]) : new Set();
        renderCoursesAndDetail();
      }
    }
  }, { signal });

  bindSquareSplitResizers(container, {
    signal,
    getState: () => ({ leftPct, midPct, treeCollapsed }),
    setState: (next) => { leftPct = next.leftPct; midPct = next.midPct; },
    onApply: applySplitPcts
  });

  render();
};
