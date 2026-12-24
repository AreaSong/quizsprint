import { escapeHtml, fetchBankQuestionsSafe, getBankPracticeState, getGlobalSettings, saveBankPracticeState, saveGlobalSettings, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { bindModalBackdropClose, closeStaticModal, openConfirmDialog, openStaticModal } from "../../ui/dialog.js";
import { mountPracticeInteractiveLab } from "../../labs/practice-lab-host.js";
import { buildHashForRoute } from "../../core/router-helper.js";
import { sessionGet, sessionSet } from "../../core/storage.js";
import { startStudyTracker } from "../../features/shell/study-tracker.js";
import { bindActionMenus } from "../../ui/menu.js";
import { mountAiChatWidget } from "../../features/ai/ai-chat-widget.js";
import { bindDragQuestionEvents, initMatchState, initOrderItems, isMatchType, isOrderType, isSubjectiveType, shuffleOptionsDistinct } from "./practice-drag.js";
import { bindPracticeSheetScope, calcMockExamScore, clearMockDraft, handlePracticeSheetCleanAction, loadMockDraft, mountExamSetup, saveMockDraft, submitMockExam } from "./practice-exam.js";
import { applyPracticeAnswerToState, applySrsReview, bindPaneResizers, bindSwipeNav, captureQuestionScroll, createEssayController, createNotesController, createPracticeKeydown, getDueReviewQuestions, resetPracticeEggStreak, restoreQuestionScroll, syncQuestionHead, toggleReciteMaskReveal } from "./practice-notes.js";
import { buildImmersiveBarHtml, buildModeBarHtml, buildNotesPanelHtml, buildPracticeEmptyHtml, buildPracticeLoginHtml, buildPracticeShellHtml, buildQuestionBodyHtml, buildQuestionHeadHtml, buildSheetInnerHtml, computeChapterStats, isAnswerCorrect, isMultiChoice, patchPracticeSheetDom, shuffleArray } from "./practice-templates.js";
import { animateAsideTabPanel, animatePracticeQuestionEnter, bindImmersiveEscape, bindPracticeBarEvents, bindPracticeSettingsDismiss, buildSubFilterSelectHtml, calcPracticeBarProgress, computeModeBarKey, exitBrowserFullscreen, popPracticeActionIcon, syncImmersiveBarSlot, syncPracticeBarProgress, toggleBrowserFullscreen } from "./practice-toolbar.js";
import { collectBankTagStats, filterQuestionsByTag, getQuestionTags, openQuestionTagsModal } from "./practice-tags.js";

let activePracticeCleanup = null;
export const cleanupActivePracticeView = () => { if (activePracticeCleanup) { activePracticeCleanup(); activePracticeCleanup = null; } };
const round1 = (n) => Math.round(Number(n || 0) * 10) / 10;

export const renderPracticeView = async (container, ctx) => {
  cleanupActivePracticeView();
  const { signal: viewSignal, onCleanup } = mountViewScope("practice");
  onCleanup(() => cleanupActivePracticeView());
  resetPracticeEggStreak();
  const { activeBankId, banks, subjects = [], isLoggedIn, onRequireUserLogin, onToggleTheme, routeParams = {} } = ctx;
  if (!isLoggedIn) {
    container.innerHTML = buildPracticeLoginHtml();
    return container.querySelector("#p-go-login")?.addEventListener("click", onRequireUserLogin);
  }
  const bank = banks.find((b) => b.id === activeBankId);
  if (!bank) return void (container.innerHTML = '<div class="qs-empty-stage"><div class="empty-state"><strong class="empty-state-title">尚未选择题库</strong><p class="empty-state-desc muted-text">请先到「题库广场」或「我的学习」挑选一套题库开始刷题。</p><div class="empty-state-action"><button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-route="banks">去题库广场 →</button></div></div></div>');
  let allQuestions = [];
  try { allQuestions = (await fetchBankQuestionsSafe(bank.id)).questions || []; }
  catch (err) { if (!viewSignal.aborted) container.innerHTML = `<div class="panel"><p class="muted-text">${escapeHtml(err.message)}</p></div>`; return; }
  if (viewSignal.aborted) return;
  if (!allQuestions.length) return void (container.innerHTML = '<div class="panel"><p class="muted-text">当前题库暂无题目，请先去“批量导题”添加试题。</p></div>');

  const settings = getGlobalSettings();
  const bankState = getBankPracticeState(bank.id);
  bankState.wrongStreaks = bankState.wrongStreaks || {};
  const resolveQStore = (q) => { const bid = q?._bankId || bank.id; return { bid, st: bid === bank.id ? bankState : getBankPracticeState(bid) }; };

  document.body.classList.toggle("immersive-mode", Boolean(settings.immersive));
  let mode = routeParams.mode || "order";
  if (mode === "recite") { settings.reciteMode = true; saveGlobalSettings(settings); mode = "order"; }
  const savedAsideTab = sessionGet("qs_practice_aside_tab", "sheet");
  let typeFilter = String(routeParams.typeFilter || ""); let chapterFilter = String(routeParams.chapterFilter || ""); let tagFilter = String(routeParams.tagFilter || ""); let asideTab = ["sheet", "notes", "ai"].includes(savedAsideTab) ? savedAsideTab : "sheet"; let list = []; let fullExamList = []; let currentIndex = 0;
  let multiDraft = new Set(); let drillRecords = {}; let examSession = null; let examTimer = null; let autoNextTimer = null; let orderSaveTimer = null; let keydownHandler = null;
  let aiWide = Number(settings.asideWidth || 332) >= 460; let pendingAiPrompt = "";
  let shellMounted = false; let lastRenderedQid = null; let lastRenderedAsideTab = "";
  let lastModeBarKey = ""; let lastImmKey = ""; let lastSheetKey = ""; let lastSheetVer = -1; let lastBodyKey = ""; let lastNotesListVer = -1;
  let listVersion = 0; let sheetVersion = 0; let shuffleEpoch = 0; let justAnsweredQid = null; let scrollSnap = null; let navDir = 0;
  let listById = new Map(); let cachedDueVer = -1; let cachedDueCount = 0; let dirtySheetIdx = -1;
  const resetRenderCache = () => { shellMounted = false; lastRenderedQid = null; lastRenderedAsideTab = ""; lastModeBarKey = ""; lastImmKey = ""; lastSheetKey = ""; lastSheetVer = -1; lastBodyKey = ""; lastNotesListVer = -1; };
  const optionCache = new Map(); const lastShuffledMap = new Map(); const orderDraftMap = new Map(); const matchDraftMap = new Map(); const labDraftMap = new Map();
  const bumpShuffleEpoch = () => { optionCache.clear(); shuffleEpoch += 1; };
  const getOrderItems = (q) => { if (!orderDraftMap.has(q.id)) orderDraftMap.set(q.id, initOrderItems(q)); return orderDraftMap.get(q.id); };
  const getMatchState = (q) => { if (!matchDraftMap.has(q.id)) matchDraftMap.set(q.id, initMatchState(q)); return matchDraftMap.get(q.id); };

  const stopAutoNext = () => { if (autoNextTimer) clearTimeout(autoNextTimer); autoNextTimer = null; }; const stopTimer = () => { if (examTimer) clearInterval(examTimer); examTimer = null; }; const clearKeydown = () => { if (keydownHandler) window.removeEventListener("keydown", keydownHandler); keydownHandler = null; };
  const activeRecordsMap = () => (examSession ? examSession.answers : (mode === "wrong" || mode === "hotWrong" || mode === "crossMix" || mode === "review" ? drillRecords : bankState.records));
  const computeBodyKey = (q, rec, showAns) => {
    const { st } = resolveQStore(q);
    return [q.id, listVersion, showAns, Boolean(settings.reciteMode), Boolean(settings.reciteMask), settings.showAnalysis !== false, !examSession && (st.wrongIds || []).includes(q.id), !examSession && (st.fuzzyIds || []).includes(q.id), settings.shuffleOptions, shuffleEpoch, Boolean(examSession), Boolean(examSession?.submitted), Boolean(rec), rec?.correct, (rec?.selected || []).join("\0")].join("|");
  };
  const resolveStoreByQid = (qid) => resolveQStore(listById.get(qid) || list[currentIndex]);
  const notesCtrl = createNotesController({ container, bankId: bank.id, bankState, resolveStoreByQid, getList: () => list, onJump: (idx) => { essayCtrl.flush(); currentIndex = idx; multiDraft.clear(); renderMain(); } });
  const essayCtrl = createEssayController({
    container, bankId: bank.id, bankState, resolveQStore,
    getActiveRecord: (qid) => (examSession ? null : activeRecordsMap()[qid] || null),
    onSynced: (q) => { if (lastRenderedQid !== q.id) return; const rec = activeRecordsMap()[q.id]; lastBodyKey = computeBodyKey(q, rec, (!examSession && settings.reciteMode) || (examSession ? examSession.submitted : Boolean(rec))); }
  });
  const flushOrderIndex = () => { if (orderSaveTimer) { clearTimeout(orderSaveTimer); orderSaveTimer = null; saveBankPracticeState(bank.id, bankState); } }; const flushPendingNote = () => { notesCtrl.flush(); essayCtrl.flush(); };
  window.addEventListener("pagehide", () => { flushPendingNote(); flushOrderIndex(); }, { signal: viewSignal });
  const studyTracker = startStudyTracker({ container, isAlive: () => !viewSignal.aborted && (!location.hash.startsWith("#") || location.hash.startsWith("#practice")), getMode: () => (examSession ? "exam" : (settings.reciteMode ? "recite" : "practice")), getBankId: () => bank.id });
  activePracticeCleanup = () => { studyTracker.stop(); flushPendingNote(); flushOrderIndex(); stopAutoNext(); stopTimer(); clearKeydown(); exitBrowserFullscreen(); document.body.classList.remove("lab-studio-mode"); };

  const cachedOptions = (q) => {
    const key = `${q.id}_${settings.shuffleOptions}_${shuffleEpoch}`;
    if (!optionCache.has(key)) {
      const rawOpts = q.options || [];
      const opts = !rawOpts.length && String(q.type) === "3" ? ["正确", "错误"] : rawOpts;
      const shouldShuffle = Boolean(settings.shuffleOptions && q.type !== "3" && opts.length >= 2);
      const resolved = shouldShuffle ? shuffleOptionsDistinct(opts, lastShuffledMap.get(q.id)) : opts;
      if (shouldShuffle) lastShuffledMap.set(q.id, resolved);
      optionCache.set(key, resolved);
    }
    return optionCache.get(key);
  };

  const buildPracticeHash = (extra = {}) => buildHashForRoute("practice", {
    bankId: bank.id,
    mode: mode === "order" ? "" : mode,
    chapterFilter: mode === "chapter" ? chapterFilter : "",
    typeFilter: mode === "type" ? typeFilter : "",
    tagFilter: (mode === "tag" || mode === "favorite") ? tagFilter : "",
    ...extra
  });
  const rebuildListIndex = () => { listById = new Map(list.map((it) => [it.id, it])); };
  const buildList = () => {
    stopAutoNext(); stopTimer(); examSession = null; fullExamList = []; multiDraft.clear(); drillRecords = {}; bumpShuffleEpoch();
    if (typeof history?.replaceState === "function" && location.hash.startsWith("#practice")) history.replaceState(null, "", buildPracticeHash());
    listVersion += 1; sheetVersion += 1; dirtySheetIdx = -1;
    const mastered = new Set(bankState.masteredIds || []); const wrong = new Set(bankState.wrongIds || []); const fav = new Set(bankState.favoriteIds || []);

    if (mode === "random") list = shuffleArray(allQuestions.filter((q) => !mastered.has(q.id)));
    else if (mode === "review") list = getDueReviewQuestions(allQuestions, bankState);
    else if (mode === "wrong") list = allQuestions.filter((q) => wrong.has(q.id));
    else if (mode === "favorite") list = filterQuestionsByTag(allQuestions.filter((q) => fav.has(q.id)), bankState, tagFilter);
    else if (mode === "tag") list = tagFilter ? filterQuestionsByTag(allQuestions, bankState, tagFilter) : allQuestions.filter((q) => getQuestionTags(bankState, q.id).length > 0);
    else if (mode === "type") list = allQuestions.filter((q) => !typeFilter || String(q.type) === typeFilter);
    else if (mode === "chapter") list = allQuestions.filter((q) => !chapterFilter || (String(q.chapter || "").trim() || "未分章节") === chapterFilter);
    else if (mode === "crossMix" && Array.isArray(routeParams.customQuestions)) list = routeParams.customQuestions;
    else if (mode === "hotWrong" && Array.isArray(routeParams.hotIds)) {
      const hotSet = new Set(routeParams.hotIds.map(String));
      list = allQuestions.filter((q) => hotSet.has(q.id));
    } else {
      const base = [...allQuestions];
      if (settings.strategy === "wrongFirst") base.sort((a, b) => (wrong.has(b.id) ? 1 : 0) - (wrong.has(a.id) ? 1 : 0));
      else if (settings.strategy === "unansweredFirst") base.sort((a, b) => (bankState.records[a.id] ? 1 : 0) - (bankState.records[b.id] ? 1 : 0));
      list = base;
      rebuildListIndex();
      currentIndex = Math.min(bankState.lastIndex || 0, Math.max(0, list.length - 1));
      return;
    }
    rebuildListIndex(); currentIndex = 0;
  };

  const recordAnswer = (q, selectedArr, correct, countDaily = true) => {
    sheetVersion += 1; dirtySheetIdx = currentIndex;
    if (examSession) { examSession.answers[q.id] = { selected: selectedArr, correct }; saveMockDraft(bank.id, examSession, fullExamList); return; }
    drillRecords[q.id] = { selected: selectedArr, correct };
    const needStreak = Math.max(1, Number(settings.wrongClearStreak || 1));
    const { bid, st } = resolveQStore(q);
    const msg = applyPracticeAnswerToState(st, q.id, selectedArr, correct, needStreak);
    if (msg) showToast(msg, "ok");
    if (bid === bank.id && mode === "order") bankState.lastIndex = currentIndex;
    saveBankPracticeState(bid, st, countDaily ? { answered: 1, correct: correct ? 1 : 0, questionId: q.id } : null);
  };

  const saveOrderIndexIfNeeded = () => { if (!examSession && mode === "order") { bankState.lastIndex = currentIndex; clearTimeout(orderSaveTimer); orderSaveTimer = setTimeout(() => { orderSaveTimer = null; saveBankPracticeState(bank.id, bankState); }, 250); } };
  const goPrev = () => { stopAutoNext(); if (currentIndex > 0) { flushPendingNote(); navDir = -1; currentIndex -= 1; multiDraft.clear(); saveOrderIndexIfNeeded(); renderMain(); } };
  const goNext = () => { stopAutoNext(); if (currentIndex < list.length - 1) { flushPendingNote(); navDir = 1; currentIndex += 1; multiDraft.clear(); saveOrderIndexIfNeeded(); renderMain(); } };
  const scheduleAutoNext = (ok) => { stopAutoNext(); if (ok && settings.autoNext && !examSession && currentIndex < list.length - 1) autoNextTimer = setTimeout(goNext, 420); };

  const calcExamScore = () => calcMockExamScore(examSession, fullExamList);
  const submitExam = (autoTriggered = false) => submitMockExam({ bank, bankState, session: examSession, fullList: fullExamList, autoTriggered, stopTimer, onDone: () => { sheetVersion += 1; dirtySheetIdx = -1; renderMain(); } });
  const startMockTimer = () => {
    stopTimer();
    examTimer = setInterval(() => {
      if (!examSession || examSession.submitted || (location.hash && !location.hash.startsWith("#practice"))) return stopTimer();
      examSession.remainSec -= 1;
      if (examSession.remainSec % 10 === 0) saveMockDraft(bank.id, examSession, fullExamList);
      const clock = container.querySelector("#exam-clock");
      if (clock) clock.textContent = `${String(Math.floor(examSession.remainSec / 60)).padStart(2, "0")}:${String(examSession.remainSec % 60).padStart(2, "0")}`;
      if (examSession.remainSec <= 0) submitExam(true);
    }, 1000);
  };
  const renderExamSetup = (hostEl = container) => {
    const savedDraft = loadMockDraft(bank.id, allQuestions); if (savedDraft) { fullExamList = savedDraft.list; examSession = savedDraft.session; list = examSession.submitted && examSession.onlyWrong ? fullExamList.filter((it) => !examSession.answers[it.id]?.correct) : fullExamList; rebuildListIndex(); currentIndex = 0; listVersion += 1; sheetVersion += 1; dirtySheetIdx = -1; if (!examSession.submitted) { showToast("已自动恢复上次未完成的模拟考试草稿", "ok"); startMockTimer(); } return renderMain(); }
    return mountExamSetup({
      container: hostEl, bankName: bank.name, allQuestions, bankState,
      onCancel: () => { mode = "order"; buildList(); renderMain(); },
      onStart: ({ list: picked, scoreMap, totalScore, passScore, mins }) => {
        fullExamList = list = picked; rebuildListIndex(); currentIndex = 0; listVersion += 1; sheetVersion += 1; dirtySheetIdx = -1;
        examSession = { answers: {}, scoreMap, totalScore, submitted: false, onlyWrong: false, passScore, remainSec: mins * 60 };
        saveMockDraft(bank.id, examSession, fullExamList); startMockTimer(); renderMain();
      }
    });
  };

  const bindKeyboardAndTouch = (q, opts, showAnswerNow) => {
    clearKeydown();
    keydownHandler = createPracticeKeydown({
      container,
      getContext: () => ({ opts, showAnswerNow, isSubj: isSubjectiveType(q), isMulti: isMultiChoice(q), reciteMask: Boolean(settings.reciteMode && settings.reciteMask) }),
      onPrev: goPrev, onNext: goNext, onCleanup: clearKeydown,
      onShortcut: (act) => {
        if (act === "fav") { container.querySelector(".js-fav-btn")?.click(); return true; }
        if (act === "master") { container.querySelector("#btn-master")?.click(); return true; }
        if (act === "recite") { container.querySelector("#btn-quick-recite")?.click(); return true; }
        if (act === "ai") { const b = container.querySelector("#btn-ai-explain"); if (b) b.click(); else if (window.innerWidth > 960) openAsideTab("ai"); else container.querySelector(".js-open-ai-modal")?.click(); return true; }
        return false;
      }
    });
    window.addEventListener("keydown", keydownHandler, { signal: viewSignal });
  };

  const getAiOpts = (q, allowWide, autoPrompt = "") => {
    const { bid, st } = resolveQStore(q);
    return {
      isWide: aiWide,
      onToggleWide: allowWide ? () => { aiWide = !aiWide; settings.asideWidth = aiWide ? 520 : 332; saveGlobalSettings(settings); container.querySelector(".practice-shell")?.style.setProperty("--aside-w", `${settings.asideWidth}px`); renderMain({ forceAi: true }); } : null,
      onAppendNote: (text) => notesCtrl.append(q.id, text),
      initialState: st.aiChats?.[q.id] || null,
      onHistoryChange: (chatSt) => { st.aiChats = st.aiChats || {}; if (chatSt) st.aiChats[q.id] = chatSt; else delete st.aiChats[q.id]; saveBankPracticeState(bid, st); },
      autoPrompt
    };
  };
  const enrichQuestionForAi = (q) => {
    const { st } = resolveQStore(q);
    return { ...q, userSelected: activeRecordsMap()[q.id]?.selected || st.records?.[q.id]?.selected || [], userNote: st.notes?.[q.id] || "" };
  };

  const openAsideTab = (tab, focusSel = "") => { settings.asideCollapsed = false; saveGlobalSettings(settings); asideTab = tab; sessionSet("qs_practice_aside_tab", tab); renderMain(); if (focusSel) requestAnimationFrame(() => container.querySelector(focusSel)?.focus()); };
  const openNotesDesktop = () => openAsideTab("notes", "#aside-note-input");
  const syncNotesModalBody = () => {
    const q = list[currentIndex];
    if (!q) return;
    container.querySelector("#modal-notes-body").innerHTML = buildNotesPanelHtml(list, q, resolveQStore(q).st, "modal-note-input");
    notesCtrl.bind(q.id, openNotesDesktop);
  };

  const handleSheetClean = (value) => handlePracticeSheetCleanAction(value, { bank, bankState, mode, onResetProgress: () => { bankState.records = {}; bankState.lastIndex = 0; drillRecords = {}; sheetVersion += 1; dirtySheetIdx = -1; saveBankPracticeState(bank.id, bankState); currentIndex = 0; renderMain(); }, onListCleared: (field, curMode) => { sheetVersion += 1; dirtySheetIdx = -1; if ((field === "wrongIds" && curMode === "wrong") || (field === "favoriteIds" && curMode === "favorite") || (field === "masteredIds" && curMode === "random")) buildList(); renderMain(); } });
  const bindSheetScope = (scope) => bindPracticeSheetScope({ scope, container, settings, onJump: (idx) => { flushPendingNote(); currentIndex = idx; multiDraft.clear(); saveOrderIndexIfNeeded(); renderMain(); }, onModeChange: (nextMode) => { if (!nextMode || nextMode === mode) return; flushPendingNote(); mode = nextMode; buildList(); renderMain(); }, onSettingsChanged: (key) => { if (key === "shuffleOptions" && settings.shuffleOptions) bumpShuffleEpoch(); renderMain(); }, onStrategyChanged: () => { buildList(); renderMain(); } });

  const openSheetModal = () => {
    const m = container.querySelector("#sheet-modal"); const body = container.querySelector("#modal-sheet-body");
    if (!m || !body) return;
    body.innerHTML = buildSheetInnerHtml({ list, currentIndex, activeRecords: activeRecordsMap(), examSession, settings, mode, bankState, dueReviewCount: cachedDueCount, includeSettings: true });
    bindSheetScope(body); openStaticModal(m);
  };
  const handleShellClick = (e) => {
    const q = list[currentIndex];
    if (e.target.closest("#btn-prev")) return goPrev();
    if (e.target.closest("#btn-next")) return goNext();
    const tabBtn = e.target.closest("#p-aside-tabs .js-aside-tab");
    if (tabBtn) { asideTab = tabBtn.dataset.tab; sessionSet("qs_practice_aside_tab", asideTab); return renderMain(); }
    const dockBtn = e.target.closest(".js-dock-tab");
    if (dockBtn) return openAsideTab(dockBtn.dataset.tab);
    if (e.target.closest("#p-bar-prog-text")) return window.innerWidth > 960 ? openAsideTab("sheet") : openSheetModal();
    if (e.target.closest("#btn-exit-immersive")) { exitBrowserFullscreen(); settings.immersive = false; saveGlobalSettings(settings); document.body.classList.remove("immersive-mode"); return renderMain(); }
    if (e.target.closest("#btn-imm-fullscreen")) return void toggleBrowserFullscreen();
    if (e.target.closest("#btn-imm-recite")) { settings.reciteMode = !settings.reciteMode; saveGlobalSettings(settings); return renderMain(); }
    if (e.target.closest("#btn-imm-mask")) { settings.reciteMask = !settings.reciteMask; saveGlobalSettings(settings); return renderMain(); }
    if (e.target.closest("#btn-imm-theme")) return onToggleTheme?.();
    if (e.target.closest(".js-open-sheet")) return openSheetModal();
    if (!q) return;
    if (e.target.closest(".js-copy-qlink")) return void navigator.clipboard?.writeText(`${location.origin}/${buildPracticeHash({ bankId: q._bankId || bank.id, mode: mode === "order" || mode === "exam" ? "" : mode, targetQid: q.id })}`).then(() => showToast("已复制本题链接", "ok")).catch(() => showToast("复制失败", "bad"));
    if (e.target.closest("#btn-copy-ans")) return void navigator.clipboard?.writeText((q.answers || []).join("\n")).then(() => showToast("已复制参考答案", "ok")).catch(() => {});
    if (e.target.closest(".js-fav-btn")) {
      const { bid, st } = resolveQStore(q); const set = new Set(st.favoriteIds || []);
      if (set.has(q.id)) set.delete(q.id); else set.add(q.id);
      st.favoriteIds = [...set]; sheetVersion += 1; dirtySheetIdx = currentIndex; saveBankPracticeState(bid, st); renderMain(); return popPracticeActionIcon(container, ".js-fav-btn");
    }
    if (e.target.closest(".js-tag-btn")) { const { bid, st } = resolveQStore(q); return void openQuestionTagsModal({ qid: q.id, bankState: st, onSaved: () => { sheetVersion += 1; dirtySheetIdx = currentIndex; saveBankPracticeState(bid, st); if (mode === "tag") buildList(); renderMain(); } }); }
    if (e.target.closest("#btn-master")) {
      const { bid, st } = resolveQStore(q); const set = new Set(st.masteredIds || []);
      if (set.has(q.id)) { set.delete(q.id); st.masteredIds = [...set]; } else applySrsReview(st, q.id, "master");
      sheetVersion += 1; dirtySheetIdx = currentIndex; saveBankPracticeState(bid, st); renderMain(); return popPracticeActionIcon(container, "#btn-master");
    }
    if (e.target.closest("#btn-rm-wrong")) { const { bid, st } = resolveQStore(q); st.wrongIds = (st.wrongIds || []).filter((id) => id !== q.id); delete (st.wrongStreaks || {})[q.id]; sheetVersion += 1; dirtySheetIdx = currentIndex; saveBankPracticeState(bid, st); showToast("已移出错题本", "ok"); const prevIdx = currentIndex; if (mode === "wrong") { buildList(); currentIndex = Math.min(prevIdx, Math.max(0, list.length - 1)); } return renderMain(); }
    if (e.target.closest("#btn-redo-q")) {
      const { bid, st } = resolveQStore(q); essayCtrl.clearDraft(q.id);
      delete drillRecords[q.id]; delete (st.records || {})[q.id]; multiDraft.clear(); orderDraftMap.delete(q.id); matchDraftMap.delete(q.id); labDraftMap.delete(q.id);
      if (settings.shuffleOptions) bumpShuffleEpoch(); sheetVersion += 1; dirtySheetIdx = currentIndex; saveBankPracticeState(bid, st); return renderMain();
    }
    if (e.target.closest("#btn-ai-explain")) {
      const prompt = "请详细解析这道题：说明正确答案的核心依据，逐项分析错误选项，并提炼 1-2 条记忆要点。";
      if (window.innerWidth <= 960 || settings.immersive) {
        const m = container.querySelector("#ai-chat-modal");
        if (m) { mountAiChatWidget(container.querySelector("#modal-ai-chat"), enrichQuestionForAi(q), getAiOpts(q, false, prompt)); openStaticModal(m); }
        return;
      }
      pendingAiPrompt = prompt; return openAsideTab("ai");
    }
    if (e.target.closest("#btn-exam-only-wrong") && examSession?.submitted) {
      examSession.onlyWrong = !examSession.onlyWrong; saveMockDraft(bank.id, examSession, fullExamList);
      list = examSession.onlyWrong ? fullExamList.filter((it) => !examSession.answers[it.id]?.correct) : fullExamList;
      rebuildListIndex(); currentIndex = 0; listVersion += 1; sheetVersion += 1; dirtySheetIdx = -1; return renderMain();
    }
    if (e.target.closest("#btn-exam-retake") && examSession?.submitted) { clearMockDraft(bank.id); examSession = null; return renderMain(); }
    if (e.target.closest(".js-open-notes-modal")) { syncNotesModalBody(); openStaticModal(container.querySelector("#notes-modal")); }
    else if (e.target.closest(".js-open-ai-modal")) {
      const m = container.querySelector("#ai-chat-modal"); if (m) { mountAiChatWidget(container.querySelector("#modal-ai-chat"), enrichQuestionForAi(q), getAiOpts(q, false)); openStaticModal(m); }
    }
  };

  const bindPersistentShell = () => {
    bindPaneResizers({ container, settings, signal: viewSignal, onSave: (_side, w) => { settings.asideWidth = w; aiWide = w >= 460; saveGlobalSettings(settings); } });
    const shell = container.querySelector(".practice-shell");
    bindActionMenus(shell, { signal: viewSignal, onSelect: ({ menuId, value }) => { if (menuId === "practice-mode" && value) { flushPendingNote(); mode = value; buildList(); renderMain(); } else if (menuId === "sheet-clean" && value) handleSheetClean(value); } });
    bindPracticeSettingsDismiss(container, viewSignal);
    shell?.addEventListener("click", (e) => { if (e.target.closest("#btn-jump-note") && (window.innerWidth <= 960 || document.body.classList.contains("immersive-mode"))) syncNotesModalBody(); }, true);
    shell?.addEventListener("click", handleShellClick);
    shell?.addEventListener("change", (e) => {
      const t = e.target;
      if (t.matches(".js-qhead-type-filter")) typeFilter = t.value; else if (t.matches(".js-qhead-chapter-filter")) chapterFilter = t.value; else if (t.matches(".js-qhead-tag-filter")) tagFilter = t.value; else return;
      flushPendingNote(); buildList(); renderMain();
    });
    bindSwipeNav(container.querySelector(".question-box"), goPrev, goNext, viewSignal);
    container.querySelector("#sheet-modal-close")?.addEventListener("click", () => closeStaticModal(container.querySelector("#sheet-modal")));
    const aiChatModal = container.querySelector("#ai-chat-modal");
    const closeAiModal = bindModalBackdropClose(aiChatModal, () => {
      if (aiChatModal) aiChatModal.hidden = true;
      if (viewSignal.aborted) return;
      const root = container.querySelector("#aside-ai-chat"); const q = list[currentIndex];
      if (q && root && asideTab === "ai") mountAiChatWidget(root, enrichQuestionForAi(q), getAiOpts(q, true));
    }, { signal: viewSignal, reusable: true });
    container.querySelector("#ai-chat-modal-close")?.addEventListener("click", closeAiModal);
    bindImmersiveEscape({ container, signal: viewSignal, getImmersive: () => Boolean(settings.immersive), onFlushNotes: flushPendingNote, onCloseAi: closeAiModal, onExit: () => { settings.immersive = false; saveGlobalSettings(settings); document.body.classList.remove("immersive-mode"); renderMain(); } });
  };

  const bindBarEvents = (keepSettingsOpen = false) => bindPracticeBarEvents(container, {
    onCrossBack: () => { flushPendingNote(); ctx.onNavigate?.("learning", { tab: routeParams.returnTab || "review" }); },
    onBankChange: (nextId) => { flushPendingNote(); ctx.onSelectBank?.(nextId); renderPracticeView(container, { ...ctx, activeBankId: nextId, routeParams: { mode } }); },
    onTypeChange: (val) => { flushPendingNote(); typeFilter = val; buildList(); renderMain(); },
    onChapterChange: (val) => { flushPendingNote(); chapterFilter = val; buildList(); renderMain(); },
    onTagChange: (val) => { flushPendingNote(); tagFilter = val; buildList(); renderMain(); },
    onSubmitExam: () => submitExam(false),
    onToggleRecite: () => { settings.reciteMode = !settings.reciteMode; saveGlobalSettings(settings); renderMain(); },
    onToggleMask: () => { settings.reciteMask = !settings.reciteMask; saveGlobalSettings(settings); renderMain(); },
    onToggleAside: () => { settings.asideCollapsed = !settings.asideCollapsed; saveGlobalSettings(settings); renderMain(); },
    onToggleImmersive: () => { settings.immersive = !settings.immersive; saveGlobalSettings(settings); document.body.classList.toggle("immersive-mode", settings.immersive); renderMain(); },
    onBindSettingsScope: (pop) => bindSheetScope(pop)
  }, { keepSettingsOpen });

  const bindAnswerActions = (q) => {
    const { bid, st } = resolveQStore(q);
    container.querySelectorAll(".recite-blur-mask").forEach((m) => m.addEventListener("click", () => toggleReciteMaskReveal(container)));
    const applyEval = (grade, msg) => {
      essayCtrl.flush(); justAnsweredQid = q.id; applySrsReview(st, q.id, grade);
      if (grade === "again") st.wrongStreaks = { ...(st.wrongStreaks || {}), [q.id]: 0 };
      sheetVersion += 1; dirtySheetIdx = currentIndex; saveBankPracticeState(bid, st);
      showToast(msg, grade === "master" ? "ok" : "");
      if (grade === "master" && settings.autoNext && currentIndex < list.length - 1) goNext(); else renderMain();
    };
    container.querySelector("#btn-eval-master")?.addEventListener("click", () => applyEval("master", "已标记秒会并斩题"));
    container.querySelector("#btn-eval-fuzzy")?.addEventListener("click", () => applyEval("fuzzy", "已标记模糊，已加入「待复习」队列（12h 后到期）"));
    container.querySelector("#btn-eval-bad")?.addEventListener("click", () => applyEval("again", "已加入错题本与待复习队列"));
  };

  const bindInputControls = (q, showAnswerNow) => {
    if (!showAnswerNow || (!examSession && !settings.reciteMode)) {
      container.querySelectorAll(".option-item").forEach((optBtn) => optBtn.addEventListener("click", () => {
        const val = optBtn.dataset.opt;
        if (isMultiChoice(q)) {
          const { st } = resolveQStore(q);
          if (showAnswerNow) { delete drillRecords[q.id]; delete (st.records || {})[q.id]; multiDraft.clear(); multiDraft.add(val); return renderMain({ forceBody: true }); }
          if (multiDraft.has(val)) multiDraft.delete(val); else multiDraft.add(val);
          return void optBtn.classList.toggle("selected", multiDraft.has(val));
        }
        const correct = isAnswerCorrect(q, [val]); justAnsweredQid = q.id;
        recordAnswer(q, [val], correct); renderMain(); scheduleAutoNext(correct);
      }));
    }
    mountPracticeInteractiveLab({ container, q, record: activeRecordsMap()[q.id], showAnswerNow, examSession, draftMap: labDraftMap, onDraft: (sel, ok) => recordAnswer(q, sel, ok), onSubmit: (sel, ok) => { justAnsweredQid = q.id; recordAnswer(q, sel, ok); renderMain(); scheduleAutoNext(ok); } });
    essayCtrl.bind(q, showAnswerNow, examSession);
    if (showAnswerNow) return;
    bindDragQuestionEvents({
      container, q, getOrderItems: () => getOrderItems(q), setOrderItems: (arr) => orderDraftMap.set(q.id, arr),
      getMatchState: () => getMatchState(q), onRerender: () => renderMain({ forceBody: true }),
      onSubmit: (sel) => { const ok = isAnswerCorrect(q, sel); justAnsweredQid = q.id; recordAnswer(q, sel, ok); renderMain(); scheduleAutoNext(ok); }
    });
    container.querySelector("#btn-confirm-multi")?.addEventListener("click", () => {
      if (!multiDraft.size) return showToast("请至少选择一个选项", "bad");
      const picked = [...multiDraft]; const ok = isAnswerCorrect(q, picked);
      justAnsweredQid = q.id; recordAnswer(q, picked, ok); multiDraft.clear(); renderMain(); scheduleAutoNext(ok);
    });
    container.querySelector("#btn-confirm-fill")?.addEventListener("click", () => {
      const segs = [...container.querySelectorAll(".js-fill-seg")];
      const sel = segs.length ? segs.map((i) => i.value.trim()) : container.querySelector("#fill-input").value.trim().split("|").map((s) => s.trim()).filter(Boolean);
      if (!sel.length || sel.every((v) => !v)) return showToast("请输入答案", "bad");
      const ok = isAnswerCorrect(q, sel); justAnsweredQid = q.id; recordAnswer(q, sel, ok); renderMain(); scheduleAutoNext(ok);
    });
    container.querySelector("#btn-confirm-essay")?.addEventListener("click", () => {
      const raw = container.querySelector("#essay-input").value.trim();
      essayCtrl.clearDraft(q.id);
      justAnsweredQid = q.id; recordAnswer(q, [raw || "（已查看参考答案）"], raw ? isAnswerCorrect(q, [raw]) : true); renderMain();
    });
  };

  const updateAsidePanel = (q, activeRecords, activeAsideTab, wasMounted, qChanged, forceAi) => {
    const bodyEl = container.querySelector("#p-aside-body");
    const { st } = resolveQStore(q);
    container.querySelectorAll("#p-aside-tabs .js-aside-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === activeAsideTab));
    const hasCurNote = Boolean(String((st.notes || {})[q.id] || "").trim());
    container.querySelectorAll(".js-notes-tab-dot").forEach((d) => { d.hidden = !hasCurNote; });

    if (activeAsideTab === "ai") {
      bodyEl.className = "aside-body-scroll is-ai-tab";
      const prompt = pendingAiPrompt; pendingAiPrompt = "";
      if (!wasMounted || qChanged || lastRenderedAsideTab !== "ai" || Boolean(prompt) || forceAi || !bodyEl.querySelector("#aside-ai-chat")) {
        bodyEl.innerHTML = '<div id="aside-ai-chat"></div>';
        const aiQ = q?.id ? enrichQuestionForAi(q) : { id: "", title: bank.name, type: "0", options: [], answers: [], analysis: "" };
        mountAiChatWidget(bodyEl.querySelector("#aside-ai-chat"), aiQ, getAiOpts(aiQ, true, prompt));
      }
    } else if (activeAsideTab === "notes") {
      bodyEl.className = "aside-body-scroll is-notes-tab";
      if (!q?.id) bodyEl.innerHTML = '<div class="qs-empty-stage"><div class="empty-state"><strong class="empty-state-title">暂无当前题目</strong><p class="empty-state-desc muted-text">切回有题目的练习模式即可记录和查看笔记。</p></div></div>';
      else if (!wasMounted || lastRenderedAsideTab !== "notes" || lastNotesListVer !== listVersion || !bodyEl.querySelector("#aside-note-input")) { bodyEl.innerHTML = buildNotesPanelHtml(list, q, st, "aside-note-input"); lastNotesListVer = listVersion; }
      else if (qChanged) notesCtrl.setQid(q.id);
    } else {
      const sheetKey = [mode, listVersion, list.length, Boolean(examSession), Boolean(examSession?.submitted), !examSession && Boolean((bankState.wrongIds || []).length), !examSession && Boolean((bankState.favoriteIds || []).length), !examSession && Boolean((bankState.masteredIds || []).length)].join("|");
      if (wasMounted && lastRenderedAsideTab === "sheet" && sheetKey === lastSheetKey) {
        patchPracticeSheetDom(bodyEl, { list, currentIndex, activeRecords, examSession, bankState, qChanged, fullSync: sheetVersion !== lastSheetVer, changedIdx: dirtySheetIdx });
        lastSheetVer = sheetVersion; dirtySheetIdx = -1;
      } else {
        bodyEl.className = "aside-body-scroll is-sheet-tab";
        bodyEl.innerHTML = buildSheetInnerHtml({ list, currentIndex, activeRecords, examSession, settings, mode, bankState, dueReviewCount: cachedDueCount, includeSettings: false });
        bindSheetScope(bodyEl);
        bodyEl.querySelector(`.sheet-cell[data-jump="${currentIndex}"]`)?.scrollIntoView({ block: "nearest" });
        lastSheetKey = sheetKey; lastSheetVer = sheetVersion; dirtySheetIdx = -1;
      }
    }
    notesCtrl.bind(q.id, openNotesDesktop);
    if (wasMounted && lastRenderedAsideTab && lastRenderedAsideTab !== activeAsideTab) animateAsideTabPanel(bodyEl);
    lastRenderedAsideTab = activeAsideTab;
  };

  const renderCenterQuestion = (q, wasMounted, qChanged, activeRecords, opts, showAnswerNow, forceBody = false) => {
    const { st } = resolveQStore(q);
    lastImmKey = syncImmersiveBarSlot({ container, bankName: bank.name, currentIndex, total: list.length, settings, lastKey: lastImmKey, buildHtml: buildImmersiveBarHtml });
    const needStreak = Math.max(1, Number(settings.wrongClearStreak || 1));
    const curStreak = Number((st.wrongStreaks || {})[q.id] || 0);
    const streakBadge = needStreak > 1 && (st.wrongIds || []).includes(q.id) ? `<span class="badge warn">巩固 ${curStreak}/${needStreak}</span>` : "";
    const isFav = (st.favoriteIds || []).includes(q.id); const isMastered = (st.masteredIds || []).includes(q.id); const qTags = getQuestionTags(st, q.id);
    const rec = activeRecords[q.id]; const inWrong = !examSession && (st.wrongIds || []).includes(q.id); const canRedo = Boolean(rec && !examSession); const canCopyAns = Boolean(showAnswerNow && (isSubjectiveType(q) || String(q.type) === "9")); const canAi = !examSession || Boolean(examSession.submitted); const scoreVal = examSession ? round1(examSession.scoreMap[q.id] || 0) : 0;
    const subFilterHtml = !examSession ? buildSubFilterSelectHtml({ mode, typeFilter, typeCounts: mode === "type" ? allQuestions.reduce((m, it) => ((m[it.type] = (m[it.type] || 0) + 1), m), {}) : null, chapterFilter, chapterStats: mode === "chapter" ? computeChapterStats(allQuestions, bankState.records || {}) : [], tagFilter, tagStats: (mode === "tag" || mode === "favorite") ? collectBankTagStats(allQuestions, bankState) : [], inHead: true }) : "";
    const headKey = [q.id, currentIndex, list.length, mode, typeFilter, chapterFilter, tagFilter, streakBadge, isFav, isMastered, qTags.join(","), scoreVal, inWrong, canRedo, canCopyAns, canAi].join("|");
    syncQuestionHead(container.querySelector("#p-q-head"), headKey, buildQuestionHeadHtml({ q, currentIndex, total: list.length, examSession, scoreVal, streakBadge, isFav, isMastered, qTags, inWrong, canRedo, canCopyAns, canAi, subFilterHtml }));
    const isJustAns = justAnsweredQid === q.id; justAnsweredQid = null;
    const bodyKey = computeBodyKey(q, rec, showAnswerNow);
    const qBodyEl = container.querySelector("#p-q-body");
    if (qBodyEl) qBodyEl.style.setProperty("--p-font-scale", String(Number(settings.practiceFontScale || 1)));
    if (!forceBody && wasMounted && bodyKey === lastBodyKey) { qBodyEl?.classList.toggle("is-just-answered", isJustAns); return false; }
    lastBodyKey = bodyKey;
    if (document.activeElement instanceof HTMLElement && qBodyEl.contains(document.activeElement)) document.activeElement.blur();
    qBodyEl.classList.toggle("is-just-answered", isJustAns);
    qBodyEl.innerHTML = buildQuestionBodyHtml({ q, opts, record: rec, multiDraft, showAnswerNow, bankState: st, examSession, mode, returnTab: routeParams.returnTab || "", reciteMode: settings.reciteMode, reciteMask: Boolean(settings.reciteMask), showAnalysis: settings.showAnalysis !== false, bankCategory: bank.category, orderItems: isOrderType(q) ? getOrderItems(q) : [], matchState: isMatchType(q) ? getMatchState(q) : null, essayDraft: essayCtrl.getDraft(q.id) });
    if (wasMounted && qChanged) { animatePracticeQuestionEnter(qBodyEl, navDir); navDir = 0; }
    return true;
  };

  const renderMain = (renderOpts = {}) => {
    clearKeydown();
    const wasMounted = shellMounted;
    if (!shellMounted) { container.innerHTML = buildPracticeShellHtml(); bindPersistentShell(); shellMounted = true; }
    const activeAsideTab = asideTab === "ai" || asideTab === "notes" ? asideTab : "sheet";
    const shell = container.querySelector(".practice-shell");
    if (!shell) return;
    shell.classList.toggle("aside-collapsed", Boolean(settings.asideCollapsed));
    shell.classList.toggle("ai-wide", activeAsideTab === "ai" && aiWide);

    scrollSnap = captureQuestionScroll(container);
    if (cachedDueVer !== sheetVersion) { cachedDueCount = getDueReviewQuestions(allQuestions, bankState).length; cachedDueVer = sheetVersion; }
    const dueReviewCount = cachedDueCount;
    const chapterProg = mode === "chapter" ? Object.keys(bankState.records || {}).length : "";
    const modeBarKey = computeModeBarKey({ bankId: bank.id, mode, typeFilter, chapterFilter, tagFilter, dueReviewCount, bankState, settings, examSession, chapterProg });
    const activeRecords = activeRecordsMap();
    const prog = calcPracticeBarProgress(list, currentIndex, activeRecords);
    if (!wasMounted || modeBarKey !== lastModeBarKey) {
      const keepPop = Boolean(wasMounted && container.querySelector("#p-settings-pop:not([hidden]):not(.is-leaving)"));
      const chapterStats = mode === "chapter" ? computeChapterStats(allQuestions, bankState.records || {}) : [];
      const tagStats = (mode === "tag" || mode === "favorite") ? collectBankTagStats(allQuestions, bankState) : [];
      const examRes = examSession?.submitted ? { ...calcExamScore(), totalCount: fullExamList.length || list.length } : null;
      container.querySelector("#p-modebar-slot").innerHTML = buildModeBarHtml({ bank, banks, subjects, mode, bankState, dueReviewCount, typeFilter, chapterFilter, chapterStats, tagFilter, tagStats, examSession, examRes, settings, progress: prog, customTitle: routeParams.customTitle || "", returnTab: routeParams.returnTab || "" });
      bindBarEvents(keepPop); lastModeBarKey = modeBarKey;
    } else syncPracticeBarProgress(container, prog);

    const emptyEl = container.querySelector("#p-empty-slot"); const qHeadEl = container.querySelector("#p-q-head"); const qBodyEl = container.querySelector("#p-q-body"); const qFootEl = container.querySelector("#p-q-footer");
    if (mode === "exam" && !examSession) {
      emptyEl.hidden = false; emptyEl.classList.add("is-exam-setup"); qHeadEl.hidden = qBodyEl.hidden = qFootEl.hidden = true;
      container.querySelector("#p-examres-slot").innerHTML = ""; updateAsidePanel({ id: "" }, activeRecords, activeAsideTab, wasMounted, true, false);
      lastRenderedQid = null; lastBodyKey = "";
      if (emptyEl.dataset.emptyKey !== "exam-setup") { emptyEl.dataset.emptyKey = "exam-setup"; return renderExamSetup(emptyEl); }
      return;
    }
    emptyEl.classList.remove("is-exam-setup");
    if (!list.length) {
      emptyEl.hidden = false; qHeadEl.hidden = qBodyEl.hidden = qFootEl.hidden = true;
      const ek = `empty:${mode}:${listVersion}`;
      if (emptyEl.dataset.emptyKey !== ek) { emptyEl.dataset.emptyKey = ek; emptyEl.innerHTML = buildPracticeEmptyHtml(mode); emptyEl.querySelector("#p-empty-reset-mode")?.addEventListener("click", () => { mode = "order"; typeFilter = ""; chapterFilter = ""; tagFilter = ""; buildList(); renderMain(); }); }
      lastImmKey = syncImmersiveBarSlot({ container, bankName: bank.name, currentIndex: -1, total: 0, settings, lastKey: lastImmKey, buildHtml: buildImmersiveBarHtml });
      container.querySelector("#p-examres-slot").innerHTML = ""; updateAsidePanel({ id: "" }, activeRecords, activeAsideTab, wasMounted, true, false);
      lastRenderedQid = null; lastBodyKey = ""; return;
    }
    emptyEl.hidden = true; emptyEl.dataset.emptyKey = ""; qHeadEl.hidden = qBodyEl.hidden = qFootEl.hidden = false;
    const q = list[currentIndex];
    const qChanged = q.id !== lastRenderedQid; const pendingJust = justAnsweredQid === q.id;
    const showAnswerNow = (!examSession && settings.reciteMode) || (examSession ? examSession.submitted : Boolean(activeRecords[q.id]));
    const opts = cachedOptions(q);
    const bodyRebuilt = renderCenterQuestion(q, wasMounted, qChanged, activeRecords, opts, showAnswerNow, Boolean(renderOpts.forceBody));
    container.querySelector("#btn-prev").disabled = currentIndex === 0;
    container.querySelector("#btn-next").disabled = currentIndex >= list.length - 1;
    updateAsidePanel(q, activeRecords, activeAsideTab, wasMounted, qChanged, Boolean(renderOpts.forceAi));
    restoreQuestionScroll(container, scrollSnap, { changed: Boolean(qChanged && wasMounted), justAnswered: pendingJust });
    lastRenderedQid = q.id;
    if (bodyRebuilt) { bindAnswerActions(q); bindInputControls(q, showAnswerNow); }
    bindKeyboardAndTouch(q, opts, showAnswerNow);
  };
  buildList();
  if (routeParams.targetQid) {
    let idx = list.findIndex((q) => q.id === String(routeParams.targetQid));
    if (idx < 0 && mode !== "order") { mode = "order"; chapterFilter = ""; typeFilter = ""; tagFilter = ""; buildList(); idx = list.findIndex((q) => q.id === String(routeParams.targetQid)); }
    if (idx >= 0) currentIndex = idx;
  }
  renderMain();
};
