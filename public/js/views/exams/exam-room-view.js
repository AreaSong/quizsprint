import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import { apiRequest, escapeHtml, getCloudUser, replaceLocalBankCache, showToast, TYPE_LABELS } from "../../api.js";
import { syncSecurityWatermark } from "../../core/client-telemetry.js";
import { storageGet, storageGetJson, storageRemove, storageSet, storageSetJson } from "../../core/storage.js";
import { clearBeforeLeaveGuard, setBeforeLeaveGuard } from "../../core/store.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { closeActiveStudioModal } from "../../labs/se-lab-modal.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { startStudyTracker } from "../../features/shell/study-tracker.js";
import { bindAndRestoreExamInputs, renderExamQuestionInputHtml } from "./exam-room-inputs.js";

let activeExamCleanup = null;

export const cleanupActiveExamRoom = () => {
  if (activeExamCleanup) { activeExamCleanup(); activeExamCleanup = null; }
};

const getExamDraftKey = (examId) => `quizsprint_exam_draft_${examId}_${getCloudUser()?.id || "anon"}`;
const loadExamDraft = (examId) => storageGetJson(getExamDraftKey(examId), null);
const saveExamDraft = (examId, draft) => { storageSetJson(getExamDraftKey(examId), draft); };
const clearExamDraft = (examId) => { storageRemove(getExamDraftKey(examId)); };

const isAnswered = (val) => Array.isArray(val) ? val.some((x) => String(x ?? "").trim() !== "") : Boolean(String(val ?? "").trim());

const renderSubmitResultView = (container, exam, sub, fallbackScore, onBackExams) => {
  let onlyWrong = false;
  const draw = () => {
    const list = onlyWrong ? (sub.details || []).filter((d) => !d.correct) : (sub.details || []);
    const wrongCnt = (sub.details || []).filter((d) => !d.correct).length;
    container.innerHTML = `
      <div class="view-scroll">
        <div class="panel" style="max-width:780px;margin:0 auto;">
          <div class="row-gap" style="justify-content:space-between;margin-bottom:10px;flex-wrap:wrap;">
            <h2 style="margin:0;">交卷成功 · ${escapeHtml(exam.title)}</h2>
            <div class="row-gap">
              ${wrongCnt > 0 && exam.bankId ? `<button type="button" id="er-sync-wrong" class="btn soft-active tiny">将 ${wrongCnt} 道错题加入错题本</button>` : ""}
              ${wrongCnt > 0 ? `<button type="button" id="er-toggle-wrong" class="btn ghost tiny">${onlyWrong ? "查看全部题目" : `只看错题 (${wrongCnt})`}</button>` : ""}
              <button type="button" id="er-back-exams" class="btn ghost tiny">返回考试中心</button>
            </div>
          </div>
          <div class="row-gap" style="margin-bottom:14px;flex-wrap:wrap;">
            <span class="badge ${sub.passed ? "ok" : "bad"}" style="font-size:1rem;">得分：${sub.score} / ${exam.totalScore || 100} 分（${sub.passed ? "及格" : "不及格"}）</span>
            <span class="badge">答对 ${sub.correctCount} / ${sub.totalCount}</span>
            <span class="badge warn">切屏 ${sub.tabSwitches} 次</span>
            ${sub.manualGraded ? "" : '<span class="badge warn">含主观题，待管理员最终阅卷核分</span>'}
          </div>
          ${list.map((d, i) => `
            <div class="panel" style="padding:12px;margin-bottom:10px;">
              <div class="row-gap" style="justify-content:space-between;align-items:flex-start;">
                <div class="md-content" style="flex:1;"><strong>${i + 1}. </strong>${renderRichMarkdown(d.title)}</div>
                <div class="row-gap">
                  <span class="badge">${d.earnedScore ?? 0} / ${d.maxScore ?? fallbackScore} 分</span>
                  <span class="badge ${d.correct ? "ok" : "bad"}">${d.correct ? "正确" : (d.needManual ? "待阅卷" : "错误")}</span>
                  ${d.answerHidden ? "" : `<button type="button" class="btn ghost tiny js-er-ai" data-idx="${i}">问 AI</button>`}
                </div>
              </div>
              ${(d.images || []).length ? `<div class="row-gap" style="margin:6px 0;">${d.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" style="max-width:220px;max-height:140px;">`).join("")}</div>` : ""}
              <div class="muted-text" style="margin-top:6px;">
                你的答案：${escapeHtml(String(d.type) === "9" ? (d.selected?.length ? `已提交交互实验作答（得分率 ${Math.round(Number(d.ratio || 0) * 100)}%）` : "未答") : ((d.selected || []).join(" | ") || "未答"))}
                ${d.answerHidden ? " · 管理员设置交卷后暂不公开参考答案" : `<br><span style="color:var(--ok);">参考答案：${escapeHtml((d.expected || []).join(" | "))}</span>`}
              </div>
              ${!d.answerHidden && d.analysis ? `<div class="muted-text" style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--line);"><strong>解析：</strong><div class="md-content">${renderRichMarkdown(d.analysis)}</div></div>` : ""}
              ${d.comment ? `<div class="badge warn" style="margin-top:6px;">教师评语：${escapeHtml(d.comment)}</div>` : ""}
            </div>
          `).join("") || '<p class="muted-text">本场考试无错题，太棒了！</p>'}
        </div>
      </div>
    `;
    container.querySelector("#er-back-exams")?.addEventListener("click", () => onBackExams?.());
    container.querySelector("#er-toggle-wrong")?.addEventListener("click", () => { onlyWrong = !onlyWrong; draw(); });
    container.querySelector("#er-sync-wrong")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await apiRequest(`/api/user/submissions/${encodeURIComponent(sub.id)}/sync-wrong`, { method: "POST" });
        const prog = await apiRequest("/api/user/progress", { fresh: true }).catch(() => null);
        if (prog?.progress?.banks?.[exam.bankId]) replaceLocalBankCache(exam.bankId, prog.progress.banks[exam.bankId]);
        showToast(res.added ? `已新增 ${res.added} 道错题到错题本` : "本场错题均已在错题本中", "ok");
      } catch (err) {
        btn.disabled = false;
        showToast(err.message, "bad");
      }
    });
    container.querySelectorAll(".js-er-ai").forEach((b) => b.addEventListener("click", () => {
      const d = list[Number(b.dataset.idx)];
      if (d) openQuestionAiDrawer({ title: d.title, options: d.options || [], answers: d.expected || [], analysis: d.analysis || "", userSelected: d.selected || [] });
    }));
  };
  draw();
};

export const renderExamRoom = async (container, examId, code = "", ctx = {}) => {
  cleanupActiveExamRoom();
  const { signal, onCleanup } = mountViewScope("exam-room");
  onCleanup(() => cleanupActiveExamRoom());
  const goBackExams = () => (ctx.onNavigate ? ctx.onNavigate("exams") : null);
  let exam;
  try {
    const res = await apiRequest(`/api/exams/${encodeURIComponent(examId)}?code=${encodeURIComponent(code)}`);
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

  const draft = loadExamDraft(examId);
  if (draft && draft.studentName) {
    if (draft.endAt > Date.now()) {
      showToast("已自动恢复上次未交卷作答草稿", "ok");
      return startExamSession(container, exam, { studentName: draft.studentName, studentNo: draft.studentNo || "" }, draft, goBackExams, code || draft.code || "", signal);
    }
    const resubmit = await openConfirmDialog({
      title: "检测到已超时未交卷草稿",
      message: "上次答卷已超过考试截止时间但尚未提交，是否尝试补交已保存的答案？（取消将清除旧草稿重新入场）",
      confirmText: "尝试补交"
    });
    if (signal.aborted) return;
    if (resubmit) {
      return startExamSession(container, exam, { studentName: draft.studentName, studentNo: draft.studentNo || "" }, { ...draft, forceSubmitNow: true }, goBackExams, code || draft.code || "", signal);
    }
    clearExamDraft(examId);
  }

  const curUser = getCloudUser();
  const defaultName = curUser?.nickname || curUser?.username || "";
  const defaultNo = curUser?.username && curUser.username !== defaultName ? curUser.username : storageGet("qs_last_stu_no");

  container.innerHTML = `
    <div class="view-scroll">
      <div class="panel" style="max-width:500px;margin:20px auto;">
        <h2 style="margin-top:0;">${escapeHtml(exam.title)}</h2>
        <p class="muted-text">题数：${exam.questionsSnapshot.length} 题 · 满分：${exam.totalScore || 100} 分 · 及格：${exam.passScore} 分 · 时长：${exam.durationMinutes} 分钟 · 最多切屏 ${exam.maxTabSwitches} 次</p>
        <form id="join-exam-form" class="stack-form">
          <label><span>考生姓名</span><input id="stu-name" required value="${escapeHtml(defaultName)}" placeholder="请输入真实姓名"></label>
          <label><span>学号/工号（可选）</span><input id="stu-no" value="${escapeHtml(defaultNo)}" placeholder="可选"></label>
          <button type="submit" class="btn primary">开始答题（同步云端考场会话）</button>
        </form>
      </div>
    </div>
  `;

  container.querySelector("#join-exam-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const studentName = container.querySelector("#stu-name").value.trim();
    const studentNo = container.querySelector("#stu-no").value.trim();
    if (studentNo) storageSet("qs_last_stu_no", studentNo);
    let serverDraft = null;
    try {
      const startRes = await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/start`, {
        method: "POST",
        body: JSON.stringify({ studentName, studentNo, code })
      });
      if (signal.aborted) return;
      if (startRes.session) {
        serverDraft = {
          sessionId: startRes.session.id,
          answers: startRes.session.draftAnswers || {},
          tabSwitches: Number(startRes.session.tabSwitches || 0),
          startTime: Date.parse(startRes.session.startedAt) || Date.now(),
          endAt: Date.parse(startRes.session.expiresAt) || (Date.now() + exam.durationMinutes * 60000),
          code
        };
        if (startRes.resumed) showToast("已从云端恢复本场未交卷会话与草稿", "ok");
      }
    } catch (err) {
      if (signal.aborted) return;
      if ([400, 401, 403, 404].includes(Number(err?.status))) return showToast(err.message || "无法进入该场考试", "bad");
    }
    if (signal.aborted) return;
    startExamSession(container, exam, { studentName, studentNo }, serverDraft, goBackExams, code, signal);
  }, { signal });
};

const startExamSession = (container, exam, student, restoredDraft = null, onBackExams = null, examCode = "", signal = null) => {
  const questions = exam.questionsSnapshot || [];
  const answers = restoredDraft?.answers && typeof restoredDraft.answers === "object" ? { ...restoredDraft.answers } : {};
  const flagged = new Set(Array.isArray(restoredDraft?.flagged) ? restoredDraft.flagged : []);
  const sessionId = String(restoredDraft?.sessionId || "");
  const fallbackScore = questions.length ? Math.round(((exam.totalScore || 100) / questions.length) * 10) / 10 : 0;
  let tabSwitches = Number(restoredDraft?.tabSwitches || 0);
  let pendingTabWarn = false;
  let finished = false;
  const startTime = Number(restoredDraft?.startTime || Date.now());
  const endAt = Number(restoredDraft?.endAt || (startTime + exam.durationMinutes * 60000));
  const calcRemainSec = () => Math.max(0, Math.ceil((endAt - Date.now()) / 1000));

  let cloudDraftTimer = null;
  const syncSheetStatus = () => {
    let done = 0;
    questions.forEach((q, idx) => {
      const ans = isAnswered(answers[q.id]);
      if (ans) done += 1;
      const dot = container.querySelector(`.js-er-jump[data-idx="${idx}"]`);
      if (dot) {
        dot.classList.toggle("answered", ans);
        dot.classList.toggle("flagged", flagged.has(q.id));
      }
    });
    const statEl = container.querySelector("#er-answered-stat");
    if (statEl) statEl.textContent = `已答 ${done} / ${questions.length}`;
  };

  const persistDraft = () => {
    if (finished) return;
    saveExamDraft(exam.id, { ...student, sessionId, answers, flagged: [...flagged], tabSwitches, startTime, endAt, code: examCode });
    syncSheetStatus();
    if (sessionId) {
      clearTimeout(cloudDraftTimer);
      cloudDraftTimer = setTimeout(() => {
        if (finished) return;
        apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/draft`, {
          method: "PUT",
          silent: true,
          body: JSON.stringify({ sessionId, answers, tabSwitches })
        }).catch(() => {});
      }, 1500);
    }
  };

  let timer = null;
  if (exam.enableWatermark) {
    const wmSite = { securityPublic: { watermark: { enabled: true, customText: exam.watermarkMeta?.customText || "" }, clientIp: exam.watermarkMeta?.clientIp || "" } };
    syncSecurityWatermark({ siteInfo: wmSite, user: getCloudUser(), route: "exams", forceExamWatermark: true });
  }
  const studyTracker = startStudyTracker({ container, isAlive: () => !finished && Boolean(container.querySelector("#er-submit")), getMode: () => "exam", getBankId: () => exam.bankId || "" });
  const onBeforeUnload = (e) => { if (!finished) { e.preventDefault(); e.returnValue = ""; } };

  const cleanupSession = ({ keepWatermark = false } = {}) => {
    finished = true;
    closeActiveStudioModal();
    if (exam.enableWatermark && !keepWatermark) syncSecurityWatermark({ user: getCloudUser(), route: "", forceExamWatermark: false });
    clearTimeout(cloudDraftTimer);
    studyTracker.stop();
    if (timer) { clearInterval(timer); timer = null; }
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("beforeunload", onBeforeUnload);
    clearBeforeLeaveGuard();
  };

  const startTimerLoop = () => {
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (finished || !container.querySelector("#er-submit")) return cleanupSession();
      if (updateClock() <= 0) submitNow();
    }, 1000);
  };

  const submitNow = async () => {
    if (finished) return;
    closeActiveStudioModal();
    finished = true;
    clearTimeout(cloudDraftTimer);
    if (timer) { clearInterval(timer); timer = null; }
    document.removeEventListener("visibilitychange", onVis);
    try {
      const res = await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}/submit`, {
        method: "POST",
        body: JSON.stringify({
          ...student, sessionId, code: examCode, answers, tabSwitches,
          usedSeconds: Math.round((Date.now() - startTime) / 1000)
        })
      });
      cleanupSession({ keepWatermark: !signal?.aborted });
      clearExamDraft(exam.id);
      if (signal?.aborted) return;
      renderSubmitResultView(container, exam, res.submission, fallbackScore, onBackExams);
    } catch (err) {
      if (signal?.aborted) return cleanupSession();
      finished = false;
      document.addEventListener("visibilitychange", onVis, signal ? { signal } : undefined);
      startTimerLoop();
      persistDraft();
      showToast(`交卷失败（草稿已保留）：${err.message}`, "bad");
    }
  };

  const onVis = () => {
    if (!container.querySelector("#er-submit")) return cleanupSession();
    if (document.hidden && !finished) {
      tabSwitches += 1;
      pendingTabWarn = true;
      persistDraft();
      const tabBadge = container.querySelector("#er-tab-badge");
      if (tabBadge) tabBadge.textContent = `切屏 ${tabSwitches}/${exam.maxTabSwitches}`;
      if (exam.maxTabSwitches > 0 && tabSwitches > exam.maxTabSwitches) {
        showToast("切屏次数超限，系统自动交卷！", "bad");
        submitNow();
      }
    } else if (!document.hidden && pendingTabWarn && !finished) {
      pendingTabWarn = false;
      showToast(`警告：已记录切屏 ${tabSwitches}/${exam.maxTabSwitches} 次，请勿离开考场！`, "bad");
    }
  };

  const updateClock = () => {
    const remainSec = calcRemainSec();
    const el = container.querySelector("#er-clock");
    if (el) {
      el.textContent = `${String(Math.floor(remainSec / 60)).padStart(2, "0")}:${String(remainSec % 60).padStart(2, "0")}`;
      el.classList.toggle("exam-timer-warn", remainSec <= 300 && remainSec > 60);
      el.classList.toggle("exam-timer-danger", remainSec <= 60);
    }
    return remainSec;
  };

  document.addEventListener("visibilitychange", onVis, signal ? { signal } : undefined);
  window.addEventListener("beforeunload", onBeforeUnload, signal ? { signal } : undefined);
  setBeforeLeaveGuard(async () => {
    if (finished) return true;
    const ok = await openConfirmDialog({ title: "确认离开考场", message: "当前考试尚未交卷，离开后计时不会暂停（草稿已保存）。确定离开吗？", confirmText: "暂时离开" });
    if (ok) cleanupSession();
    return ok;
  });
  activeExamCleanup = cleanupSession;

  container.innerHTML = `
    <div class="panel view-frame exam-room-frame" style="${exam.disableCopy ? "user-select:none;" : ""}">
      <div class="row-gap view-head" style="justify-content:space-between;padding-bottom:12px;border-bottom:1px solid var(--line);flex-wrap:wrap;">
        <div><strong>${escapeHtml(exam.title)}</strong> · ${escapeHtml(student.studentName)}</div>
        <div class="row-gap">
          <span id="er-answered-stat" class="badge">已答 0 / ${questions.length}</span>
          ${exam.maxTabSwitches > 0 ? `<span id="er-tab-badge" class="badge ${tabSwitches ? "bad" : ""}">切屏 ${tabSwitches}/${exam.maxTabSwitches}</span>` : ""}
          <span class="badge warn">剩余 <span id="er-clock">${exam.durationMinutes}:00</span></span>
          <button id="er-submit" class="btn primary tiny">交卷</button>
        </div>
      </div>
      <div class="view-scroll" style="margin-top:14px;">
        <div class="exam-room-layout">
          <div style="display:flex;flex-direction:column;gap:14px;">
            ${questions.map((q, idx) => `
              <div class="panel" id="er-q-${idx}" data-qid="${escapeHtml(q.id)}">
                <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
                  <div class="row-gap"><span class="type-pill" data-qtype="${escapeHtml(q.type)}">${TYPE_LABELS[q.type] || "其他"}</span> <span class="badge ok">${exam.questionScores?.[q.id] ?? fallbackScore} 分</span> <strong>第 ${idx + 1} 题</strong></div>
                  <button type="button" class="btn ghost tiny js-er-flag" data-qid="${escapeHtml(q.id)}">${flagged.has(q.id) ? "已标疑 ★" : "标疑 ☆"}</button>
                </div>
                <div class="q-title md-content" style="margin:4px 0 8px;font-size:0.9375rem;">${renderRichMarkdown(q.title)}</div>
                ${(q.images || []).length ? `<div class="row-gap" style="margin-top:8px;">${q.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" style="max-width:100%;max-height:240px;">`).join("")}</div>` : ""}
                ${renderExamQuestionInputHtml(q, answers[q.id] || [])}
              </div>
            `).join("")}
          </div>
          <aside class="panel exam-room-aside">
            <div style="font-weight:700;margin-bottom:8px;">考场答题卡</div>
            <div class="sheet-grid">
              ${questions.map((q, idx) => `<button type="button" class="sheet-cell sheet-dot js-er-jump" data-idx="${idx}">${idx + 1}</button>`).join("")}
            </div>
            <div class="muted-text" style="font-size:0.75rem;margin-top:8px;">蓝底=已答 · 黄框=标疑 · 点击直达</div>
          </aside>
        </div>
      </div>
    </div>
  `;

  bindAndRestoreExamInputs(container, questions, answers, persistDraft);
  persistDraft();
  updateClock();
  startTimerLoop();

  container.querySelectorAll(".js-er-jump").forEach((btn) => btn.addEventListener("click", () => {
    container.querySelector(`#er-q-${btn.dataset.idx}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  container.querySelectorAll(".js-er-flag").forEach((btn) => btn.addEventListener("click", () => {
    const qid = btn.dataset.qid;
    if (flagged.has(qid)) flagged.delete(qid); else flagged.add(qid);
    btn.textContent = flagged.has(qid) ? "已标疑 ★" : "标疑 ☆";
    persistDraft();
  }));
  container.querySelector("#er-submit").addEventListener("click", async () => {
    const unanswered = questions.filter((q) => !isAnswered(answers[q.id])).length;
    const msg = unanswered > 0
      ? `还有 ${unanswered} 道题未作答${flagged.size ? `（另有 ${flagged.size} 道已标疑）` : ""}，提交后将立即结束本次考试，确定交卷吗？`
      : `全部 ${questions.length} 道题均已作答${flagged.size ? `（有 ${flagged.size} 道已标疑）` : ""}，确定现在交卷吗？`;
    const ok = await openConfirmDialog({ title: "确认交卷", message: msg, confirmText: "立即交卷" });
    if (ok) submitNow();
  });

  if (restoredDraft?.forceSubmitNow) submitNow();
};
