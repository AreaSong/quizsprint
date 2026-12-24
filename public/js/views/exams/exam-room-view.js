import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { syncSecurityWatermark } from "../../core/client-telemetry.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { clearBeforeLeaveGuard, setBeforeLeaveGuard } from "../../core/store.js";
import { mountViewScope } from "../../core/view-host.js";
import { closeActiveStudioModal } from "../../labs/se-lab-modal.js";
import { bindModalBackdropClose, closeStaticModal, openConfirmDialog, openFormDialog, openStaticModal } from "../../ui/dialog.js";
import { animateOutAndHide, showAnimated, triggerOneShotAnimation } from "../../ui/motion.js";
import { startStudyTracker } from "../../features/shell/study-tracker.js";
import { createExamBehaviorTracker } from "./exam-behavior-telemetry.js";
import { bindAndRestoreExamInputs } from "./exam-room-inputs.js";
import {
  applyExamRoomWatermark,
  buildFullPaperHtml,
  buildServerDraft,
  buildSingleQuestionHtml,
  clearExamDraft,
  exitExamFullscreen,
  formatKickedMessage,
  isExamAnswered,
  isExamFullscreen,
  loadExamDraft,
  renderExamJoinHtml,
  renderExamRoomShellHtml,
  renderSubmitResultView,
  requestExamFullscreen,
  saveExamDraft,
  supportsExamFullscreen
} from "./exam-room-helpers.js";

let activeExamCleanup = null;

export const cleanupActiveExamRoom = () => {
  if (activeExamCleanup) { activeExamCleanup(); activeExamCleanup = null; }
};

export const renderExamRoom = async (container, examId, code = "", ctx = {}) => {
  cleanupActiveExamRoom();
  const { signal, onCleanup } = mountViewScope("exam-room");
  onCleanup(() => cleanupActiveExamRoom());
  const goBackExams = () => (ctx.onNavigate ? ctx.onNavigate("exams") : null);
  let exam;
  try {
    const res = await apiRequest(`/api/exams/${encodeURIComponent(examId)}`, code ? { headers: { "X-Exam-Code": code } } : {});
    if (signal.aborted) return;
    exam = res.exam;
  } catch (err) {
    if (signal.aborted) return;
    if (err.status === 403 && err.data?.needCode) {
      const form = await openFormDialog({
        title: `进入考场：${err.data.title || ""}`,
        description: "本场考试已加密，请输入考场密码：",
        fields: [{ name: "code", label: "考试密码", type: "password", required: true }],
        submitText: "进入考场"
      });
      if (signal.aborted) return;
      if (!form) return goBackExams();
      return renderExamRoom(container, examId, form.code, ctx);
    }
    container.innerHTML = `<div class="panel"><p class="muted-text">${escapeHtml(err.message)}</p></div>`;
    return;
  }
  ctx.setFocusMode?.(true, exam.title || "在线考场", "exams");

  const curUser = getCloudUser();
  const defaultName = curUser?.nickname || curUser?.username || "";
  const defaultNo = curUser?.username && curUser.username !== defaultName ? curUser.username : storageGet("qs_last_stu_no");
  const enterViaStartApi = async (studentName, studentNo, { auto = false, forceSubmitNow = false } = {}) => {
    let serverDraft = null;
    try {
      const startRes = await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/start`, {
        method: "POST",
        body: JSON.stringify({ studentName, studentNo, code })
      });
      if (signal.aborted) return true;
      if (Array.isArray(startRes.questionsSnapshot) && startRes.questionsSnapshot.length) exam.questionsSnapshot = startRes.questionsSnapshot;
      if (startRes.questionScores && typeof startRes.questionScores === "object") exam.questionScores = startRes.questionScores;
      serverDraft = { ...buildServerDraft(startRes, exam, code), ...(forceSubmitNow ? { forceSubmitNow: true } : {}) };
      if (startRes.session?.takenOver) showToast("已接管本场进行中的考场（其他窗口/设备已自动下线）", "ok");
      else if (startRes.resumed) showToast("已从云端恢复本场未交卷会话与草稿", "ok");
    } catch (err) {
      if (signal.aborted) return true;
      exitExamFullscreen();
      showToast(err.message || "无法进入该场考试，请稍后重试", "bad");
      return false;
    }
    if (signal.aborted) return true;
    startExamSession(container, exam, { studentName, studentNo }, serverDraft, goBackExams, code, signal, ctx);
    return true;
  };

  if (ctx.routeParams?.autoResume && defaultName) {
    requestExamFullscreen();
    if (await enterViaStartApi(defaultName, defaultNo, { auto: true })) return;
  }

  const draft = loadExamDraft(examId);
  if (draft && draft.studentName) {
    if (draft.endAt > Date.now()) {
      if (await enterViaStartApi(draft.studentName, draft.studentNo || "", { auto: true })) return;
      clearExamDraft(examId);
    } else {
      const resubmit = await openConfirmDialog({
        title: "检测到已超时未交卷草稿",
        message: "上次答卷已超过考试截止时间但尚未提交，是否尝试补交已保存的答案？（取消将清除旧草稿重新入场）",
        confirmText: "尝试补交"
      });
      if (signal.aborted) return;
      if (resubmit && await enterViaStartApi(draft.studentName, draft.studentNo || "", { auto: true, forceSubmitNow: true })) return;
      clearExamDraft(examId);
    }
  }

  container.innerHTML = renderExamJoinHtml(exam, defaultName, defaultNo);
  container.querySelectorAll("#er-join-back, .js-er-join-back").forEach((b) => b.addEventListener("click", goBackExams, { signal }));

  container.querySelector("#join-exam-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const studentName = container.querySelector("#stu-name").value.trim();
    const studentNo = container.querySelector("#stu-no").value.trim();
    if (studentNo) storageSet("qs_last_stu_no", studentNo);
    requestExamFullscreen();
    await enterViaStartApi(studentName, studentNo);
  }, { signal });
};

const startExamSession = (container, exam, student, restoredDraft = null, onBackExams = null, examCode = "", signal = null, ctx = {}) => {
  const questions = exam.questionsSnapshot || [];
  const answers = restoredDraft?.answers && typeof restoredDraft.answers === "object" ? { ...restoredDraft.answers } : {};
  const flagged = new Set(Array.isArray(restoredDraft?.flagged) ? restoredDraft.flagged : []);
  const sessionId = String(restoredDraft?.sessionId || "");
  const clientToken = String(restoredDraft?.clientToken || "");
  const deviceMode = restoredDraft?.deviceMode || exam.deviceMode || "single_kick";
  const watermarkTraceId = String(restoredDraft?.watermarkTraceId || "");
  const watermarkCreatedAt = String(restoredDraft?.watermarkCreatedAt || "");
  const fallbackScore = questions.length ? Math.round(((exam.totalScore || 100) / questions.length) * 10) / 10 : 0;
  let tabSwitches = Number(restoredDraft?.tabSwitches || 0);
  let pendingTabWarn = false;
  let finished = false; let kicked = false;
  let examViewMode = "single"; let currentIndex = 0; let navDir = 0;
  const startTime = Number(restoredDraft?.startTime || Date.now());
  const endAt = Number(restoredDraft?.endAt || (startTime + exam.durationMinutes * 60000));
  const calcRemainSec = () => Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
  const formatClock = (sec) => `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;

  document.body.classList.add("exam-immersive-mode");
  applyExamRoomWatermark(exam, { watermarkTraceId, watermarkCreatedAt });

  let cloudDraftTimer = null;
  let heartbeatTimer = null;
  let timer = null;
  let blurCheckTimer = null;
  let lastViolationAt = 0;
  const syncSheetStatus = () => {
    let done = 0;
    const answeredFlags = questions.map((q) => { const ans = isExamAnswered(answers[q.id]); if (ans) done += 1; return ans; });
    container.querySelectorAll(".js-er-jump").forEach((dot) => {
      const idx = Number(dot.dataset.idx);
      const q = questions[idx];
      if (!q) return;
      dot.classList.toggle("answered", answeredFlags[idx]);
      dot.classList.toggle("flagged", flagged.has(q.id));
      dot.classList.toggle("current", examViewMode === "single" && idx === currentIndex);
    });
    const statEl = container.querySelector("#er-answered-stat");
    if (statEl) statEl.textContent = `已答 ${done} / ${questions.length}`;
    const topAns = container.querySelector("#er-top-answered");
    if (topAns) topAns.textContent = `${done}/${questions.length}`;
    const pct = questions.length ? Math.round((done / questions.length) * 100) : 0;
    const barEl = container.querySelector("#er-prog-fill");
    if (barEl) barEl.style.width = `${pct}%`;
    const topFill = container.querySelector("#er-bar-prog-fill");
    if (topFill) topFill.style.width = `${examViewMode === "single" && questions.length ? Math.round(((currentIndex + 1) / questions.length) * 100) : pct}%`;
    const flagEl = container.querySelector("#er-flag-stat");
    if (flagEl) flagEl.textContent = flagged.size ? `已标疑 ${flagged.size}` : "";
  };

  const handleKickedOut = (data = {}) => {
    if (kicked || signal?.aborted) return;
    kicked = true;
    cleanupSession({ keepWatermark: false });
    clearExamDraft(exam.id);
    const fsLock = container.querySelector("#er-fs-lock");
    if (fsLock) animateOutAndHide(fsLock, { timeoutMs: 140 });
    const sheetM = container.querySelector("#er-sheet-modal");
    if (sheetM) closeStaticModal(sheetM);
    const descEl = container.querySelector("#er-kicked-desc");
    if (descEl) descEl.textContent = formatKickedMessage(data);
    const recBtn = container.querySelector("#er-kicked-reclaim");
    if (recBtn) recBtn.hidden = Boolean(data.submitted);
    const kickEl = container.querySelector("#er-kicked-lock");
    if (kickEl) showAnimated(kickEl);
    showToast(data.msg || "您的账号已在其他设备接入本场考试，当前考场已下线", "bad");
  };

  const persistDraft = () => {
    if (finished || kicked) return;
    saveExamDraft(exam.id, { ...student, sessionId, deviceMode, watermarkTraceId, watermarkCreatedAt, answers, flagged: [...flagged], tabSwitches, startTime, endAt });
    syncSheetStatus();
    if (sessionId) {
      clearTimeout(cloudDraftTimer);
      cloudDraftTimer = setTimeout(() => {
        if (finished || kicked) return;
        apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/draft`, {
          method: "PUT", silent: true, body: JSON.stringify({ sessionId, clientToken, answers, tabSwitches })
        }).catch((err) => { if (err?.status === 409 && err?.data?.kickedOut) handleKickedOut(err.data); });
      }, 1500);
    }
  };

  const studyTracker = startStudyTracker({ container, isAlive: () => !finished && Boolean(container.querySelector("#er-top-submit")), getMode: () => "exam", getBankId: () => exam.bankId || "" });
  const behaviorTracker = createExamBehaviorTracker({ container, signal });
  const onBeforeUnload = (e) => { if (!finished) { e.preventDefault(); e.returnValue = ""; } };

  const cleanupSession = ({ keepWatermark = false } = {}) => {
    finished = true;
    closeActiveStudioModal();
    document.body.classList.remove("exam-immersive-mode");
    exitExamFullscreen();
    if (!keepWatermark) syncSecurityWatermark({ user: getCloudUser(), route: "", forceExamWatermark: false, blindExamWatermark: false });
    clearTimeout(cloudDraftTimer);
    clearTimeout(blurCheckTimer);
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    studyTracker.stop();
    behaviorTracker.destroy();
    if (timer) { clearInterval(timer); timer = null; }
    document.removeEventListener("visibilitychange", onVis);
    document.removeEventListener("fullscreenchange", onFsChange);
    document.removeEventListener("keydown", onKeydown);
    window.removeEventListener("blur", onWinBlur);
    window.removeEventListener("focus", onWinFocus);
    window.removeEventListener("beforeunload", onBeforeUnload);
    clearBeforeLeaveGuard();
  };

  const updateClock = () => {
    const remainSec = calcRemainSec();
    const txt = formatClock(remainSec);
    [container.querySelector("#er-top-clock"), container.querySelector("#er-clock")].forEach((el) => {
      if (!el) return;
      el.textContent = txt;
      el.classList.toggle("exam-timer-warn", remainSec <= 300 && remainSec > 60);
      el.classList.toggle("exam-timer-danger", remainSec <= 60);
    });
    return remainSec;
  };

  const startTimerLoop = () => {
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (finished || !container.querySelector("#er-top-submit")) return cleanupSession();
      if (updateClock() <= 0) submitNow();
    }, 1000);
  };

  const submitNow = async () => {
    if (finished) return;
    closeActiveStudioModal();
    finished = true;
    clearTimeout(cloudDraftTimer);
    clearTimeout(blurCheckTimer);
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (timer) { clearInterval(timer); timer = null; }
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("blur", onWinBlur);
    window.removeEventListener("focus", onWinFocus);
    try {
      const res = await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/submit`, {
        method: "POST",
        body: JSON.stringify({ ...student, sessionId, clientToken, code: examCode, answers, tabSwitches, usedSeconds: Math.round((Date.now() - startTime) / 1000), behavior: behaviorTracker.snapshot() })
      });
      cleanupSession({ keepWatermark: !signal?.aborted });
      clearExamDraft(exam.id);
      if (signal?.aborted) return;
      renderSubmitResultView(container, exam, res.submission, fallbackScore, onBackExams);
    } catch (err) {
      if (signal?.aborted) return cleanupSession();
      if (err?.status === 409 && err?.data?.kickedOut) return handleKickedOut(err.data);
      if (restoredDraft?.forceSubmitNow || endAt <= Date.now()) {
        cleanupSession();
        if (restoredDraft?.forceSubmitNow || (err?.status >= 400 && err?.status < 500)) clearExamDraft(exam.id);
        showToast(`补交失败：${err.message || "考试已过补交宽限期"}`, "bad");
        return onBackExams?.();
      }
      finished = false;
      document.addEventListener("visibilitychange", onVis, signal ? { signal } : undefined);
      window.addEventListener("blur", onWinBlur, signal ? { signal } : undefined);
      window.addEventListener("focus", onWinFocus, signal ? { signal } : undefined);
      startTimerLoop(); startLeaseHeartbeat(); persistDraft();
      showToast(`交卷失败（草稿已保留）：${err.message}`, "bad");
    }
  };

  const handleSubmitClick = async () => {
    const unanswered = questions.filter((q) => !isExamAnswered(answers[q.id])).length;
    const msg = unanswered > 0
      ? `还有 ${unanswered} 道题未作答${flagged.size ? `（另有 ${flagged.size} 道已标疑）` : ""}，提交后将立即结束本次考试，确定交卷吗？`
      : `全部 ${questions.length} 道题均已作答${flagged.size ? `（有 ${flagged.size} 道已标疑）` : ""}，确定现在交卷吗？`;
    if (await openConfirmDialog({ title: "确认交卷", message: msg, confirmText: "立即交卷" })) submitNow();
  };

  const strictFs = Boolean(exam.requireFullscreen && supportsExamFullscreen());
  let wasFullscreen = isExamFullscreen();
  let userExitedFs = false;
  const showPendingWarn = () => {
    if (!pendingTabWarn || finished) return;
    pendingTabWarn = false;
    showToast(`警告：已记录切屏/离开考场 ${tabSwitches}/${exam.maxTabSwitches} 次，请勿切换标签页或外部软件！`, "bad");
  };
  const recordViolation = (reason) => {
    if (finished) return false;
    const now = Date.now();
    if (now - lastViolationAt < 1200) return false;
    lastViolationAt = now;
    tabSwitches += 1;
    pendingTabWarn = true;
    persistDraft();
    const tabBadge = container.querySelector("#er-tab-badge");
    if (tabBadge) { tabBadge.textContent = `切屏 ${tabSwitches}/${exam.maxTabSwitches}`; tabBadge.classList.add("qs-tag--bad"); }
    if (exam.maxTabSwitches > 0 && tabSwitches > exam.maxTabSwitches) {
      showToast(`${reason}超限，系统自动交卷！`, "bad");
      submitNow();
      return true;
    }
    return false;
  };
  const onVis = () => {
    if (!container.querySelector("#er-top-submit")) return cleanupSession();
    if (document.hidden && !finished) recordViolation("切屏次数");
    else if (!document.hidden && !finished) { showPendingWarn(); syncFsUi(false); }
  };
  const onWinBlur = () => {
    if (finished || !container.querySelector("#er-top-submit")) return;
    clearTimeout(blurCheckTimer);
    blurCheckTimer = setTimeout(() => {
      if (!finished && container.querySelector("#er-top-submit") && (!document.hasFocus() || document.hidden)) {
        recordViolation("切屏/离开窗口次数");
      }
    }, 220);
  };
  const onWinFocus = () => {
    clearTimeout(blurCheckTimer);
    if (!finished) { showPendingWarn(); syncFsUi(false); }
  };

  const syncFsUi = (fromChange = false) => {
    const fs = isExamFullscreen();
    if (strictFs && fromChange && wasFullscreen && !fs && !finished) {
      if (!recordViolation("退出全屏/切屏次数")) showToast("本场考试强制全屏作答，退出全屏已计入切屏！", "bad");
    }
    if (fs) wasFullscreen = true;
    const btn = container.querySelector("#er-fs-btn");
    if (btn) {
      if (strictFs) btn.hidden = fs;
      else {
        btn.title = fs ? "退出全屏" : "进入全屏";
        const sp = btn.querySelector("span");
        if (sp) sp.textContent = fs ? "退全屏" : "全屏";
      }
    }
    const lockEl = container.querySelector("#er-fs-lock");
    if (lockEl) { if (!strictFs || fs || finished) animateOutAndHide(lockEl, { timeoutMs: 140 }); else showAnimated(lockEl); }
    const canFs = Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled);
    const banner = container.querySelector("#er-fs-banner");
    if (banner) banner.hidden = !canFs || strictFs || fs || finished;
  };
  const onFsChange = () => { if (!finished) syncFsUi(true); };

  const renderBody = () => {
    const bodySlot = container.querySelector("#er-body-slot");
    if (!bodySlot) return;
    const sheetBtn = container.querySelector("#er-open-sheet-btn");
    if (sheetBtn) sheetBtn.hidden = examViewMode === "paper";
    container.querySelectorAll("button[data-er-view-mode]").forEach((b) => {
      const on = b.dataset.erViewMode === examViewMode;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });

    if (examViewMode === "single" && questions.length) {
      const q = questions[currentIndex];
      const scoreVal = exam.questionScores?.[q.id] ?? fallbackScore;
      bodySlot.className = "er-body-slot is-single";
      bodySlot.innerHTML = buildSingleQuestionHtml(q, currentIndex, questions.length, scoreVal, flagged.has(q.id), answers[q.id] || []);
      if (navDir) { triggerOneShotAnimation(bodySlot.querySelector(".er-single-box") || bodySlot, navDir > 0 ? "is-q-enter-next" : "is-q-enter-prev", { timeoutMs: 150, clearClasses: ["is-q-enter-next", "is-q-enter-prev"] }); navDir = 0; }
      bindAndRestoreExamInputs(bodySlot, [q], answers, persistDraft);
      bodySlot.querySelector("#er-prev-btn")?.addEventListener("click", () => { if (currentIndex > 0) { navDir = -1; currentIndex -= 1; renderBody(); } });
      bodySlot.querySelector("#er-next-btn")?.addEventListener("click", () => { if (currentIndex < questions.length - 1) { navDir = 1; currentIndex += 1; renderBody(); } });
    } else {
      bodySlot.className = "er-body-slot is-paper";
      bodySlot.innerHTML = buildFullPaperHtml(exam, questions, answers, flagged, fallbackScore, formatClock(calcRemainSec()));
      bindAndRestoreExamInputs(bodySlot, questions, answers, persistDraft);
      bodySlot.querySelectorAll(".js-er-jump").forEach((btn) => btn.addEventListener("click", () => {
        bodySlot.querySelector(`#er-q-${btn.dataset.idx}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      }));
    }
    bodySlot.querySelectorAll(".js-er-flag").forEach((btn) => btn.addEventListener("click", () => {
      const qid = btn.dataset.qid;
      if (flagged.has(qid)) flagged.delete(qid); else flagged.add(qid);
      const on = flagged.has(qid);
      btn.classList.toggle("is-flagged", on);
      const sp = btn.querySelector("span");
      if (sp) sp.textContent = on ? "已标疑" : "标疑";
      persistDraft();
    }));
    bodySlot.querySelectorAll(".js-er-submit-btn").forEach((b) => b.addEventListener("click", handleSubmitClick));
    syncSheetStatus();
    updateClock();
  };

  const onKeydown = (e) => {
    if (finished || examViewMode !== "single") return;
    if (document.querySelector(".modal-backdrop:not([hidden]):not(.modal-closing)") || e.isComposing) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
    if (e.key === "ArrowLeft" && currentIndex > 0) { e.preventDefault(); navDir = -1; currentIndex -= 1; renderBody(); }
    else if (e.key === "ArrowRight" && currentIndex < questions.length - 1) { e.preventDefault(); navDir = 1; currentIndex += 1; renderBody(); }
  };

  document.addEventListener("visibilitychange", onVis, signal ? { signal } : undefined);
  document.addEventListener("fullscreenchange", onFsChange, signal ? { signal } : undefined);
  document.addEventListener("keydown", onKeydown, signal ? { signal } : undefined);
  window.addEventListener("blur", onWinBlur, signal ? { signal } : undefined);
  window.addEventListener("focus", onWinFocus, signal ? { signal } : undefined);
  window.addEventListener("beforeunload", onBeforeUnload, signal ? { signal } : undefined);
  setBeforeLeaveGuard(async () => {
    if (finished) return true;
    const ok = await openConfirmDialog({ title: "确认离开考场", message: "当前考试尚未交卷，离开后计时不会暂停（草稿已保存）。确定离开吗？", confirmText: "暂时离开" });
    if (ok) cleanupSession();
    return ok;
  });
  activeExamCleanup = cleanupSession;

  const startLeaseHeartbeat = () => {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (!sessionId || !clientToken || deviceMode === "multi") return;
    heartbeatTimer = setInterval(() => {
      if (finished || kicked || !container.querySelector("#er-top-submit")) return;
      apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/draft`, {
        method: "PUT", silent: true, body: JSON.stringify({ sessionId, clientToken, heartbeat: true })
      }).catch((err) => { if (err?.status === 409 && err?.data?.kickedOut) handleKickedOut(err.data); });
    }, 5000);
  };

  container.innerHTML = renderExamRoomShellHtml({ exam, student, viewMode: examViewMode, currentIndex, questions, tabSwitches, isFullscreen: isExamFullscreen() });

  container.querySelector("#er-kicked-back")?.addEventListener("click", () => onBackExams?.());
  container.querySelector("#er-kicked-reclaim")?.addEventListener("click", () => {
    requestExamFullscreen();
    renderExamRoom(container, exam.id, examCode, { ...ctx, routeParams: { ...ctx.routeParams, autoResume: true } });
  });

  container.querySelectorAll("button[data-er-view-mode]").forEach((b) => b.addEventListener("click", () => {
    const next = b.dataset.erViewMode === "paper" ? "paper" : "single";
    if (next === examViewMode) return;
    examViewMode = next;
    renderBody();
  }));
  container.querySelector("#er-top-submit")?.addEventListener("click", handleSubmitClick);
  container.querySelector("#btn-imm-theme")?.addEventListener("click", () => ctx.onToggleTheme?.());
  container.querySelector("#er-fs-btn")?.addEventListener("click", () => {
    if (isExamFullscreen() && !strictFs) { userExitedFs = true; exitExamFullscreen(); }
    else { userExitedFs = false; requestExamFullscreen(); }
  });
  container.querySelector("#er-fs-restore")?.addEventListener("click", () => { userExitedFs = false; requestExamFullscreen(); });
  container.querySelector("#er-fs-lock-resume")?.addEventListener("click", () => { userExitedFs = false; requestExamFullscreen(); });
  container.querySelector("#er-fs-lock")?.addEventListener("click", (e) => { if (!e.target.closest(".js-er-submit-btn")) { userExitedFs = false; requestExamFullscreen(); } });
  container.querySelector(".er-immersive-shell")?.addEventListener("click", (e) => {
    if (finished || userExitedFs || !wasFullscreen || isExamFullscreen()) return;
    if (e.target.closest("#er-fs-btn, #er-leave-btn, .js-er-submit-btn")) return;
    requestExamFullscreen();
  });
  container.querySelectorAll("#er-fs-lock .js-er-submit-btn").forEach((b) => b.addEventListener("click", handleSubmitClick));
  container.querySelector("#er-leave-btn")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "确认离开考场", message: "当前考试尚未交卷，离开后计时不会暂停（草稿已保存）。确定离开吗？", confirmText: "暂时离开" });
    if (ok) { cleanupSession(); onBackExams?.(); }
  });
  const sheetModal = container.querySelector("#er-sheet-modal");
  const closeSheetModal = bindModalBackdropClose(sheetModal, () => { if (sheetModal) sheetModal.hidden = true; }, { signal, reusable: true });
  container.querySelector("#er-open-sheet-btn")?.addEventListener("click", () => { syncSheetStatus(); openStaticModal(sheetModal); });
  container.querySelector("#er-sheet-close")?.addEventListener("click", closeSheetModal);
  sheetModal?.addEventListener("click", (e) => {
    const jumpBtn = e.target.closest(".js-er-jump");
    if (jumpBtn) {
      currentIndex = Number(jumpBtn.dataset.idx);
      closeSheetModal();
      renderBody();
    }
  });

  renderBody();
  persistDraft();
  updateClock();
  startTimerLoop();
  startLeaseHeartbeat();
  setTimeout(syncFsUi, 260);
  if (restoredDraft?.forceSubmitNow) submitNow();
};
