import { apiRequest, escapeHtml, getGlobalSettings, getJoinedBankIds, showToast } from "../../api.js";
import { sessionGet, sessionRemove, storageGet, storageSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { renderIconBtnHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { buildCatalogTree, getCatalogBreadcrumb, matchCourseToCatalogNode, renderCatalogTreeHtml } from "./banks-catalog-tree.js";
import { renderCollegeDashboardHtml, renderCollegeTopbarParts, renderCourseDetailHtml, renderCourseListColHtml, renderCourseTopbarParts, renderMajorListColHtml } from "./banks-renderers.js";
import { applyBatchCourses, applyBatchJoinedBanks, bindSquareSplitResizers, buildCourseItems, computeNextMultiSelection, dispatchSquareBankAction, renderSearchResultsHtml, searchSquareCatalog } from "./banks-square-actions.js";

const TREE_NODE_KEY = "qs_banks_tree_node";
const TREE_COLLAPSED_KEY = "qs_banks_tree_collapsed";
const PENDING_LOCATE_KEY = "qs_banks_pending_locate";

export const renderBanksView = (container, ctx) => {
  const { signal } = mountViewScope("banks");
  const { banks = [], subjects = [], activeBankId = "", isAdmin, isLoggedIn, onSelectBank, onNavigate, onRefreshBanks, onRefreshBanksDataOnly, onRequireUserLogin } = ctx;

  const { list: catalogTree, totalCourses } = buildCatalogTree(subjects, banks);
  const allCourses = buildCourseItems(subjects, banks);
  const enrolledState = new Map(allCourses.map((c) => [c.id, { enrolled: c.enrolled, enrollSource: c.enrollSource }]));

  let pendingLocate = null;
  try {
    const raw = sessionGet(PENDING_LOCATE_KEY);
    if (raw) { pendingLocate = JSON.parse(raw); sessionRemove(PENDING_LOCATE_KEY); }
  } catch { /* ignore */ }

  const defaultNode = catalogTree[0]?.nodeKey || "all";
  let scopeMode = "all";
  let activeNode = pendingLocate?.nodeKey || storageGet(TREE_NODE_KEY) || defaultNode;
  const validCrumbs = getCatalogBreadcrumb(activeNode, catalogTree);
  if (activeNode === "home" || activeNode === "all" || activeNode === "joined" || validCrumbs.length <= 1) activeNode = defaultNode;

  const expandedTreeSet = new Set();
  if (pendingLocate?.collegeKey) expandedTreeSet.add(pendingLocate.collegeKey);
  for (const seg of getCatalogBreadcrumb(activeNode, catalogTree)) {
    if (seg.key !== "all") expandedTreeSet.add(seg.key);
  }
  if (!expandedTreeSet.size && catalogTree[0]) expandedTreeSet.add(catalogTree[0].nodeKey);

  const initSettings = getGlobalSettings();
  let leftPct = Math.min(32, Math.max(12, Number(initSettings.squareLeftPct || 16)));
  let midPct = Math.min(38, Math.max(15, Number(initSettings.squareMidPct || 20)));
  let treeCollapsed = storageGet(TREE_COLLAPSED_KEY) === "1";
  let keyword = "";
  let selectedCourseId = pendingLocate?.courseId || allCourses[0]?.id || "";
  let selectedDashCourseIds = new Set();
  let lastDashAnchorId = "";
  let lastDashClick = { id: "", ts: 0 };
  let bankCatFilter = "all";
  let selectedBankIds = new Set(pendingLocate?.bankId ? [pendingLocate.bankId] : []);
  let lastBankAnchorId = pendingLocate?.bankId || "";
  let currentRenderedCourse = null;
  let lastDetailViewKey = "";

  const applySplitPcts = () => {
    const layout = container.querySelector(".banks-square-layout");
    if (!layout) return;
    layout.style.setProperty("--sq-left-pct", `${leftPct}%`);
    layout.style.setProperty("--sq-mid-pct", `${midPct}%`);
  };

  let searchResults = [];
  let searchActiveIdx = 0;

  const syncSearchActive = () => {
    const items = container.querySelectorAll("#sq-search-pop .sq-search-item");
    items.forEach((el, i) => {
      const on = i === searchActiveIdx;
      el.classList.toggle("is-active", on);
      if (on) el.scrollIntoView({ block: "nearest" });
    });
  };

  const isCourseInLearning = (c, joinedSet) => Boolean(
    c.enrolled || c.banks.some((b) => joinedSet.has(b.id))
  );

  const enrichCourse = (c, joinedSet) => {
    const merged = { ...c, ...(enrolledState.get(c.id) || {}) };
    return { ...merged, inLearning: isLoggedIn && isCourseInLearning(merged, joinedSet) };
  };

  const getJoinedCourseIds = () => {
    const joinedSet = isLoggedIn ? new Set(getJoinedBankIds()) : new Set();
    const ids = new Set();
    for (const c of allCourses) {
      const merged = { ...c, ...(enrolledState.get(c.id) || {}) };
      if (isLoggedIn && isCourseInLearning(merged, joinedSet)) ids.add(c.id);
    }
    return ids;
  };

  const getActiveTree = () => {
    if (scopeMode === "joined" && isLoggedIn) return buildCatalogTree(subjects, banks, getJoinedCourseIds()).list;
    return catalogTree;
  };

  const getFilteredCourses = () => {
    const joinedSet = isLoggedIn ? new Set(getJoinedBankIds()) : new Set();
    return allCourses
      .filter((c) => matchCourseToCatalogNode(c, activeNode))
      .map((c) => enrichCourse(c, joinedSet))
      .filter((c) => (scopeMode !== "joined" || c.inLearning))
      .sort((a, b) => String(a.code || a.name || "").localeCompare(String(b.code || b.name || ""), "zh-CN", { numeric: true }));
  };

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
    searchActiveIdx = 0;
    pop.innerHTML = renderSearchResultsHtml(searchResults, kw, escapeHtml);
    pop.hidden = false;
    syncSearchActive();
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
    const activeTree = getActiveTree();
    const valid = getCatalogBreadcrumb(activeNode, activeTree);
    if (valid.length <= 1) {
      activeNode = activeTree[0]?.nodeKey || "all";
      if (activeTree[0]) expandedTreeSet.add(activeTree[0].nodeKey);
    }
    const slot = container.querySelector("#banks-tree-body");
    if (slot) {
      slot.innerHTML = renderCatalogTreeHtml({
        treeList: activeTree,
        activeNode,
        expandedSet: expandedTreeSet,
        isJoinedScope: scopeMode === "joined",
        joinedCount: isLoggedIn ? getJoinedCourseIds().size : null
      });
    }
  };

  const renderCoursesAndDetail = () => {
    const activeTree = getActiveTree();
    const matched = getFilteredCourses();
    const activeCollege = activeNode.startsWith("college:") ? activeTree.find((c) => c.nodeKey === activeNode) || null : null;
    const isCollegeDashboard = Boolean(activeCollege && activeCollege.majors.length > 0);
    const parentCollege = activeNode.startsWith("major:") ? activeTree.find((col) => col.majors.some((m) => m.nodeKey === activeNode)) || null : null;
    const backBtn = container.querySelector("#banks-mid-back");
    if (backBtn) {
      backBtn.hidden = !parentCollege;
      if (parentCollege) { backBtn.dataset.backCollege = parentCollege.nodeKey; backBtn.title = `返回「${parentCollege.name}」专业列表`; }
    }
    const titleEl = container.querySelector("#sq-mid-title");
    const listEl = container.querySelector("#sq-course-list");
    const metaEl = container.querySelector("#sq-detail-meta");
    const opsEl = container.querySelector("#sq-detail-ops");
    const detailEl = container.querySelector("#sq-course-detail");
    const adminMenuHtml = "";

    const applyDetailPane = (nextKey, html, { metaHtml, opsHtml }, reveal) => {
      const changed = nextKey !== lastDetailViewKey;
      lastDetailViewKey = nextKey;
      if (detailEl) { if (changed) detailEl.scrollTop = 0; detailEl.innerHTML = html; }
      if (metaEl) { metaEl.innerHTML = metaHtml; metaEl.classList.toggle("is-scroll-reveal", reveal); metaEl.classList.toggle("is-shown", Boolean(reveal && detailEl && detailEl.scrollTop > 48)); }
      if (opsEl) opsEl.innerHTML = opsHtml;
    };

    if (isCollegeDashboard) {
      currentRenderedCourse = null;
      selectedBankIds.clear();
      const validCids = new Set(matched.map((c) => c.id));
      selectedDashCourseIds = new Set([...selectedDashCourseIds].filter((id) => validCids.has(id)));
      if (titleEl) titleEl.textContent = `${activeCollege.name} (${activeCollege.majors.length} 专业)`;
      if (listEl) listEl.innerHTML = renderMajorListColHtml({ majors: activeCollege.majors, courses: matched, isLoggedIn });
      const dashSel = [...selectedDashCourseIds];
      applyDetailPane(
        `college:${activeCollege.nodeKey}`,
        renderCollegeDashboardHtml({ college: activeCollege, courses: matched, selectedCourseIds: dashSel, isLoggedIn, isJoinedScope: scopeMode === "joined" }),
        renderCollegeTopbarParts({ college: activeCollege, courses: matched, selectedCourseIds: dashSel, isLoggedIn, adminMenuHtml }),
        dashSel.length <= 1
      );
      return;
    }

    if (!matched.some((c) => c.id === selectedCourseId)) selectedCourseId = matched[0]?.id || "";
    const curCourse = matched.find((c) => c.id === selectedCourseId) || null;
    currentRenderedCourse = curCourse;
    if (curCourse) {
      const validIds = new Set(curCourse.banks.map((b) => b.id));
      selectedBankIds = new Set([...selectedBankIds].filter((id) => validIds.has(id)));
    } else selectedBankIds.clear();

    const crumbs = getCatalogBreadcrumb(activeNode, activeTree);
    if (titleEl) titleEl.textContent = `${crumbs[crumbs.length - 1]?.label || (scopeMode === "joined" ? "已加课程" : "全部课程")} (${matched.length})`;
    if (listEl) listEl.innerHTML = renderCourseListColHtml({ courses: matched, selectedCourseId, isLoggedIn, isJoinedView: scopeMode === "joined" });
    applyDetailPane(
      `course:${curCourse?.id || ""}`,
      renderCourseDetailHtml({ course: curCourse, selectedBankIds: [...selectedBankIds], joinedBankIds: isLoggedIn ? getJoinedBankIds() : [], bankCatFilter, isLoggedIn, isAdmin }),
      renderCourseTopbarParts({ course: curCourse, adminMenuHtml }),
      Boolean(curCourse)
    );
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
                <button type="button" id="banks-tree-show" class="qs-btn qs-btn--ghost qs-btn--sm" title="展开学院与专业目录" ${treeCollapsed ? "" : "hidden"}>${iconSvg("layers", 14)}</button>
                <button type="button" id="banks-mid-back" class="qs-btn qs-btn--ghost qs-btn--sm sq-mid-back" title="返回学院专业列表" hidden>${iconSvg("chevronLeft", 14)}</button>
                <span id="sq-mid-title" class="sq-mid-title">全部课程</span>
              </div>
            </div>
            <div id="sq-course-list" class="sq-course-list"></div>
          </section>

          <div class="sq-resizer" data-sq-resize="mid" role="separator" aria-orientation="vertical" title="左右拖动调整课程列表宽度（双击恢复默认比例）"></div>

          <section class="sq-detail-col" aria-label="课程详情与题库">
            <div class="sq-detail-topbar">
              <div id="sq-detail-meta" class="sq-detail-meta"></div>
              <div class="sq-detail-topbar-right">
                <div id="sq-detail-ops" class="sq-detail-topbar-ops"></div>
                <div class="sq-global-search-wrap">
                  <span class="sq-global-search-ico" aria-hidden="true">${iconSvg("search", 13)}</span>
                  <input id="banks-kw" class="sq-global-search-input" type="search" value="${escapeHtml(keyword)}" placeholder="全局搜索学院、课程、题库或编号…" aria-label="全局搜索题库广场" autocomplete="off">
                  <kbd class="sq-search-kbd" aria-hidden="true">/</kbd>
                  <div id="sq-search-pop" class="sq-search-pop" hidden></div>
                </div>
              </div>
            </div>
            <div id="sq-course-detail" class="sq-detail-content"></div>
          </section>
        </div>
      </div>
    `;
    applySplitPcts(); renderTreeSlot(); renderCoursesAndDetail();
    const detailScroller = container.querySelector("#sq-course-detail");
    detailScroller?.addEventListener("scroll", () => {
      const meta = container.querySelector("#sq-detail-meta");
      if (meta?.classList.contains("is-scroll-reveal")) meta.classList.toggle("is-shown", detailScroller.scrollTop > 48);
    }, { signal, passive: true });
  };

  const handleToggleCourseJoin = async (subjectId, currentlyEnrolled) => {
    if (!isLoggedIn) { showToast("登录后即可整门加入「我的学习」", "info"); return onRequireUserLogin?.(); }
    try {
      if (currentlyEnrolled) {
        const courseName = allCourses.find((c) => c.id === subjectId)?.name || "该课程";
        const ok = await openConfirmDialog({ title: "退出课程", message: `确定将「${courseName}」移出「我的学习」吗？历史刷题记录与错题本会继续保留。`, confirmText: "确认退出", danger: true });
        if (!ok || signal.aborted) return;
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
      renderTreeSlot();
      renderCoursesAndDetail();
      void onRefreshBanksDataOnly?.();
    } catch (err) {
      showToast(err.message || "操作失败", "bad");
    }
  };

  const handleJoinMajor = async (majorNodeKey, majorName) => {
    if (!isLoggedIn) { showToast("登录后即可整专业加入「我的学习」", "info"); return onRequireUserLogin?.(); }
    const todo = allCourses
      .filter((c) => !c.isFallback && matchCourseToCatalogNode(c, majorNodeKey))
      .filter((c) => !(enrolledState.get(c.id)?.enrolled ?? c.enrolled));
    if (!todo.length) return showToast(`「${majorName}」下所有课程均已加入`, "ok");
    const ok = await openConfirmDialog({
      title: "整专业加入学习",
      message: `确定将「${majorName}」下的 ${todo.length} 门课程全部加入「我的学习」吗？`,
      confirmText: `全部加入 (${todo.length})`
    });
    if (!ok || signal.aborted) return;
    try {
      await Promise.all(todo.map((c) => apiRequest("/api/user/courses", { method: "POST", body: JSON.stringify({ subjectId: c.id }) })));
      if (signal.aborted) return;
      todo.forEach((c) => enrolledState.set(c.id, { enrolled: true, enrollSource: "direct" }));
      showToast(`已将「${majorName}」全部 ${todo.length} 门课程加入我的学习`, "ok");
      renderTreeSlot(); renderCoursesAndDetail();
      void onRefreshBanksDataOnly?.();
    } catch (err) { if (!signal.aborted) showToast(err.message || "加入失败", "bad"); }
  };

  const handleBankAction = (action, bankId, modeOverride = "") => dispatchSquareBankAction({
    action, bankId, modeOverride, banks, subjects, isLoggedIn, onSelectBank, onNavigate, onRequireUserLogin, onRefreshBanks,
    onAfterJoin: () => { renderTreeSlot(); renderCoursesAndDetail(); }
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

  const selectNode = (next) => {
    if (!next) return;
    if (next.startsWith("major:")) {
      const pCol = getActiveTree().find((col) => col.majors.some((m) => m.nodeKey === next));
      if (pCol) expandedTreeSet.add(pCol.nodeKey);
    }
    activeNode = next;
    bankCatFilter = "all";
    storageSet(TREE_NODE_KEY, activeNode);
    renderTreeSlot(); renderCoursesAndDetail();
  };

  container.addEventListener("change", (e) => {
    if (e.target.id === "sq-bank-cat-select") {
      bankCatFilter = e.target.value || "all";
      renderCoursesAndDetail();
    }
  }, { signal });

  container.addEventListener("click", (e) => {
    if (e.target.closest("[data-sq-scope-toggle]")) { scopeMode = scopeMode === "joined" ? "all" : "joined"; renderTreeSlot(); renderCoursesAndDetail(); return; }
    const pickBtn = e.target.closest("[data-sq-pick]");
    if (pickBtn) { if (scopeMode === "joined") scopeMode = "all"; locateSearchResult(searchResults[Number(pickBtn.dataset.sqPick)]); return; }
    if (e.target.closest("#banks-tree-hide") || e.target.closest("#banks-tree-show")) {
      treeCollapsed = !treeCollapsed;
      storageSet(TREE_COLLAPSED_KEY, treeCollapsed ? "1" : "0");
      container.querySelector(".banks-square-layout")?.classList.toggle("is-tree-collapsed", treeCollapsed);
      const aside = container.querySelector(".banks-tree-aside"); if (aside) aside.hidden = treeCollapsed;
      const resizer = container.querySelector('[data-sq-resize="left"]'); if (resizer) resizer.hidden = treeCollapsed;
      const showBtn = container.querySelector("#banks-tree-show"); if (showBtn) showBtn.hidden = !treeCollapsed;
      return;
    }
    if (e.target.closest("#banks-tree-toggle-all")) {
      const keys = getActiveTree().filter((c) => c.majors.length > 0).map((c) => c.nodeKey);
      const allOpen = keys.length > 0 && keys.every((k) => expandedTreeSet.has(k));
      expandedTreeSet.clear();
      if (!allOpen) keys.forEach((k) => expandedTreeSet.add(k));
      renderTreeSlot(); return;
    }
    const treeToggle = e.target.closest("[data-tree-toggle]");
    if (treeToggle) {
      const k = treeToggle.dataset.treeToggle;
      if (expandedTreeSet.has(k)) expandedTreeSet.delete(k); else expandedTreeSet.add(k);
      renderTreeSlot(); return;
    }
    const treeSelect = e.target.closest("[data-tree-select]");
    if (treeSelect) {
      const next = treeSelect.dataset.treeSelect || "all";
      if (next.startsWith("college:")) { if (activeNode === next && expandedTreeSet.has(next)) expandedTreeSet.delete(next); else expandedTreeSet.add(next); }
      return selectNode(next);
    }
    const backEl = e.target.closest("#banks-mid-back");
    if (backEl?.dataset.backCollege) return selectNode(backEl.dataset.backCollege);
    const majorSel = e.target.closest("[data-select-major]");
    const joinBtn = e.target.closest("[data-course-join]");
    if (joinBtn) return handleToggleCourseJoin(joinBtn.dataset.courseJoin, joinBtn.dataset.enrolled === "1");
    const joinMajBtn = e.target.closest("[data-join-major]");
    if (joinMajBtn) return handleJoinMajor(joinMajBtn.dataset.joinMajor, joinMajBtn.dataset.majorName || "该专业");
    const batchCourseBtn = e.target.closest("[data-batch-courses]");
    if (batchCourseBtn) {
      const op = batchCourseBtn.dataset.batchCourses;
      if (op === "clear") { selectedDashCourseIds.clear(); return renderCoursesAndDetail(); }
      if (!isLoggedIn) { showToast("登录后即可批量管理课程", "info"); return onRequireUserLogin?.(); }
      applyBatchCourses(op, [...selectedDashCourseIds], { allCourses, enrolledState, signal }).then((changed) => {
        if (changed && !signal.aborted) { selectedDashCourseIds.clear(); renderTreeSlot(); renderCoursesAndDetail(); void onRefreshBanksDataOnly?.(); }
      }).catch((err) => { if (!signal.aborted) showToast(err.message || "操作失败", "bad"); });
      return;
    }
    const dashOpen = e.target.closest("[data-dash-open]");
    if (dashOpen) {
      selectedCourseId = dashOpen.dataset.dashOpen || "";
      if (dashOpen.dataset.dashMajor) return selectNode(dashOpen.dataset.dashMajor);
      renderCoursesAndDetail(); return;
    }
    if (majorSel?.dataset.selectMajor) return selectNode(majorSel.dataset.selectMajor);
    const dashCourse = e.target.closest("[data-dash-course]");
    if (dashCourse && !e.target.closest("button")) {
      const cid = dashCourse.dataset.dashCourse || "";
      const now = Date.now();
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && lastDashClick.id === cid && now - lastDashClick.ts < 360) {
        lastDashClick = { id: "", ts: 0 };
        selectedCourseId = cid;
        if (dashCourse.dataset.dashMajor) return selectNode(dashCourse.dataset.dashMajor);
        renderCoursesAndDetail(); return;
      }
      lastDashClick = { id: cid, ts: now };
      const orderedIds = [...container.querySelectorAll("[data-dash-course]")].map((el) => el.dataset.dashCourse).filter(Boolean);
      const res = computeNextMultiSelection(selectedDashCourseIds, { id: cid, anchorId: lastDashAnchorId, orderedIds, meta: e.metaKey || e.ctrlKey, shift: e.shiftKey });
      selectedDashCourseIds = res.selected; lastDashAnchorId = res.anchor;
      renderCoursesAndDetail(); return;
    }

    const courseSel = e.target.closest("[data-select-course]");
    if (courseSel) { selectedCourseId = courseSel.dataset.selectCourse || ""; bankCatFilter = "all"; renderCoursesAndDetail(); return; }
    const actionEl = e.target.closest("[data-action]");
    if (actionEl) { const bid = actionEl.closest("[data-bank-id]")?.dataset.bankId; if (bid) handleBankAction(actionEl.dataset.action, bid, actionEl.dataset.mode || ""); return; }
    const batchBtn = e.target.closest("[data-batch-banks]");
    if (batchBtn) {
      const op = batchBtn.dataset.batchBanks;
      if (op === "clear") { selectedBankIds.clear(); return renderCoursesAndDetail(); }
      if (!isLoggedIn) { showToast("登录后即可批量管理「我的学习」", "info"); return onRequireUserLogin?.(); }
      applyBatchJoinedBanks(op, [...selectedBankIds]); renderTreeSlot(); return renderCoursesAndDetail();
    }
    const bankRow = e.target.closest("[data-select-bank]");
    if (bankRow && !e.target.closest("button")) {
      const bid = bankRow.dataset.selectBank; if (!bid) return;
      const res = computeNextMultiSelection(selectedBankIds, { id: bid, anchorId: lastBankAnchorId, orderedIds: (currentRenderedCourse?.banks || []).map((b) => b.id), meta: e.metaKey || e.ctrlKey, shift: e.shiftKey });
      selectedBankIds = res.selected; lastBankAnchorId = res.anchor; onSelectBank(bid); renderCoursesAndDetail();
    }
  }, { signal });

  document.addEventListener("keydown", (e) => {
    const active = document.activeElement;
    const isInput = active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT" || active.isContentEditable);
    if (e.key === "/" && !isInput && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); const inp = container.querySelector("#banks-kw"); inp?.focus(); inp?.select(); return; }
    if (active?.id === "banks-kw" && searchResults.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); searchActiveIdx = (searchActiveIdx + (e.key === "ArrowDown" ? 1 : -1) + searchResults.length) % searchResults.length; syncSearchActive(); return; }
      if (e.key === "Enter") { e.preventDefault(); locateSearchResult(searchResults[searchActiveIdx] || searchResults[0]); return; }
    }
    if (e.key === "Escape") {
      closeSearchPop();
      if (selectedBankIds.size > 0 || selectedDashCourseIds.size > 0) { selectedBankIds.clear(); selectedDashCourseIds.clear(); renderCoursesAndDetail(); }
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
