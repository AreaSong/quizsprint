import { apiRequest, escapeHtml, getCloudUser, replaceLocalBankCache, showToast, TYPE_LABELS } from "../../api.js";
import { syncSecurityWatermark } from "../../core/client-telemetry.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { storageGetJson, storageRemove, storageSetJson } from "../../core/storage.js";
import { openQuestionAiDrawer } from "../../features/ai/ai-drawer.js";
import { iconSvg } from "../../ui/icons.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { renderExamQuestionInputHtml } from "./exam-room-inputs.js";

export const supportsExamFullscreen = () => {
  const el = typeof document !== "undefined" ? document.documentElement : null;
  return Boolean(el && (typeof el.requestFullscreen === "function" || typeof el.webkitRequestFullscreen === "function"));
};
export const isExamFullscreen = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);

const getExamDraftKey = (examId) => `quizsprint_exam_draft_${examId}_${getCloudUser()?.id || "anon"}`;
export const loadExamDraft = (examId) => storageGetJson(getExamDraftKey(examId), null);
export const saveExamDraft = (examId, draft) => { storageSetJson(getExamDraftKey(examId), draft); };
export const clearExamDraft = (examId) => { storageRemove(getExamDraftKey(examId)); };
export const isExamAnswered = (val) => Array.isArray(val) ? val.some((x) => String(x ?? "").trim() !== "") : Boolean(String(val ?? "").trim());

export const applyExamRoomWatermark = (exam, { watermarkTraceId = "", watermarkCreatedAt = "" } = {}) => {
  syncSecurityWatermark({
    siteInfo: { securityPublic: { watermark: { enabled: Boolean(exam.enableWatermark), customText: exam.watermarkMeta?.customText || "严禁截屏 · 严禁外泄" }, clientIp: exam.watermarkMeta?.clientIp || "" } },
    user: getCloudUser(),
    route: "exams",
    forceExamWatermark: Boolean(exam.enableWatermark),
    blindExamWatermark: true,
    examTag: exam.title,
    watermarkTraceId,
    watermarkCreatedAt
  });
};

export const requestExamFullscreen = () => {
  try {
    if (isExamFullscreen()) return Promise.resolve(true);
    const el = document.documentElement;
    const fn = el.requestFullscreen || el.webkitRequestFullscreen;
    if (typeof fn !== "function") return Promise.resolve(false);
    const res = fn.call(el);
    return res && typeof res.then === "function" ? res.then(() => true).catch(() => false) : Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
};

export const exitExamFullscreen = () => {
  try {
    if (!isExamFullscreen()) return;
    const fn = document.exitFullscreen || document.webkitExitFullscreen;
    if (typeof fn === "function") Promise.resolve(fn.call(document)).catch(() => {});
  } catch {}
};

const parseJoinMs = (v) => {
  const s = String(v || "").trim();
  if (!s) return NaN;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  return Date.parse(iso.includes("+") || iso.endsWith("Z") ? iso : `${iso}+08:00`);
};

export const renderExamJoinHtml = (exam, defaultName, defaultNo) => {
  const now = Date.now();
  const startMs = parseJoinMs(exam.startTime);
  const endMs = parseJoinMs(exam.endTime);
  const isUpcoming = !Number.isNaN(startMs) && now < startMs;
  const isEnded = !Number.isNaN(endMs) && now > endMs;
  const startText = exam.startTime ? (formatShanghaiDateTime(exam.startTime) || exam.startTime).slice(0, 16) : "";
  const endText = exam.endTime ? (formatShanghaiDateTime(exam.endTime) || exam.endTime).slice(0, 16) : "";
  const closedBanner = isEnded
    ? `本场考试已于 ${endText || "截止时间"} 结束，无法继续开考。`
    : (isUpcoming ? `本场考试尚未开放，预计将于 ${startText || "开考时间"} 开始。` : "");

  return `
  <div class="view-scroll">
    <div class="qs-pane er-join-card">
      <div class="qs-pane-head">
        <h2 class="qs-pane-title">${iconSvg("clock", 16)}<span>${escapeHtml(exam.title)}</span></h2>
        <button type="button" id="er-join-back" class="qs-btn qs-btn--ghost qs-btn--sm">返回我的考试</button>
      </div>
      <div class="qs-pane-body stack-form" style="gap:14px;">
        <div class="er-join-specs">
          <div class="er-spec-cell"><span>总题数</span><strong>${exam.questionCount ?? exam.questionsSnapshot?.length ?? 0} 题</strong></div>
          <div class="er-spec-cell"><span>考试时长</span><strong>${exam.durationMinutes} 分钟</strong></div>
          <div class="er-spec-cell"><span>满分 / 及格</span><strong>${exam.totalScore || 100} / ${exam.passScore}</strong></div>
          <div class="er-spec-cell"><span>切屏限制</span><strong>${exam.maxTabSwitches > 0 ? `最多 ${exam.maxTabSwitches} 次` : "不限"}</strong></div>
        </div>
        ${closedBanner ? `
          <div class="er-join-notice">${iconSvg("alert", 14)}<span>${escapeHtml(closedBanner)}</span></div>
          <button type="button" class="qs-btn qs-btn--secondary js-er-join-back" style="width:100%;justify-content:center;height:38px;">返回我的考试</button>
        ` : `
          <div class="er-join-notice">
            ${iconSvg("alert", 14)}
            <span>${exam.requireFullscreen
              ? "本场考试已开启「强制全屏作答」：中途退出全屏将立即遮蔽考卷并计入切屏次数；同时全程启用防外泄双层安全水印与云端草稿自动同步。"
              : `开考后将自动进入全屏沉浸考场（支持随时切换「整卷阅读」），并全程启用防外泄双层安全水印${exam.disableCopy ? "与防复制保护" : ""}，作答草稿自动同步云端。`}</span>
          </div>
          <form id="join-exam-form" class="stack-form">
            <label><span>考生姓名</span><input id="stu-name" required value="${escapeHtml(defaultName)}" placeholder="请输入真实姓名"></label>
            <label><span>学号 / 工号（可选）</span><input id="stu-no" value="${escapeHtml(defaultNo)}" placeholder="可选"></label>
            <button type="submit" class="qs-btn qs-btn--primary" style="width:100%;justify-content:center;height:40px;font-weight:700;">${iconSvg("play", 14)}<span>进入全屏考场 · 开始答题</span></button>
          </form>
        `}
      </div>
    </div>
  </div>
`;
};

export const renderExamImmersiveBarHtml = ({ exam, student, viewMode, currentIndex, total, tabSwitches, isFullscreen }) => {
  const pct = total ? Math.round(((currentIndex + 1) / total) * 100) : 0;
  const modeSegHtml = renderSegmentedHtml({
    items: [
      { value: "single", label: "单题沉浸", icon: "play" },
      { value: "paper", label: "整卷阅读", icon: "list" }
    ],
    activeValue: viewMode,
    dataAttr: "er-view-mode",
    ariaLabel: "切换答卷视图"
  });
  return `
    <div class="immersive-bar er-imm-bar">
      <div class="imm-progress-track"><div id="er-bar-prog-fill" class="imm-progress-fill" style="width:${pct}%"></div></div>
      <div class="er-imm-left">
        <strong class="er-bar-title">${escapeHtml(exam.title)}</strong>
        <span class="qs-bar-sep desktop-only-btn" aria-hidden="true"></span>
        <span class="muted-text desktop-only-lbl" style="font-size:0.7813rem;white-space:nowrap;">${escapeHtml(student.studentName)}</span>
        ${exam.maxTabSwitches > 0 ? `<span id="er-tab-badge" class="qs-tag ${tabSwitches ? "qs-tag--bad" : ""}">切屏 ${tabSwitches}/${exam.maxTabSwitches}</span>` : ""}
      </div>
      <div class="er-imm-center">
        ${modeSegHtml}
        <span class="er-imm-clock-pill" title="剩余考试时间">
          ${iconSvg("clock", 13)}
          <strong id="er-top-clock">${exam.durationMinutes}:00</strong>
        </span>
      </div>
      <div class="er-imm-right">
        <button type="button" id="er-open-sheet-btn" class="qs-btn qs-btn--ghost qs-btn--sm" title="打开答题卡" ${viewMode === "paper" ? "hidden" : ""}>${iconSvg("grid", 14)}<span>答题卡</span><span id="er-top-answered" class="er-top-ans-cnt">0/${total}</span></button>
        ${exam.requireFullscreen
          ? `<button type="button" id="er-fs-btn" class="qs-btn qs-btn--ghost qs-btn--sm desktop-only-btn" ${isFullscreen ? "hidden" : ""} title="恢复全屏作答">${iconSvg("maximize", 14)}<span>恢复全屏</span></button>`
          : `<button type="button" id="er-fs-btn" class="qs-btn qs-btn--ghost qs-btn--sm desktop-only-btn" title="${isFullscreen ? "退出全屏" : "进入全屏"}">${iconSvg("maximize", 14)}<span>${isFullscreen ? "退全屏" : "全屏"}</span></button>`}
        <button type="button" id="btn-imm-theme" class="qs-btn qs-btn--ghost qs-btn--sm" title="外观与主题" aria-label="外观与主题">${iconSvg("sliders", 14)}<span class="desktop-only-lbl">外观</span></button>
        <button type="button" id="er-top-submit" class="qs-btn qs-btn--primary qs-btn--sm js-er-submit-btn">提交答卷</button>
        <button type="button" id="er-leave-btn" class="qs-btn qs-btn--ghost qs-btn--sm" title="离开考场（需确认）">退出</button>
      </div>
    </div>
  `;
};

export const buildSingleQuestionHtml = (q, idx, total, scoreVal, isFlagged, savedList) => `
  <section class="question-box er-single-box" id="er-q-${idx}" data-qid="${escapeHtml(q.id)}">
    <div class="row-gap q-head" style="justify-content:space-between;">
      <div class="row-gap" style="gap:7px;">
        <span class="type-pill" data-qtype="${escapeHtml(q.type)}">${TYPE_LABELS[q.type] || "其他"}</span>
        <span class="qs-tag qs-tag--ok">${scoreVal} 分</span>
        <span class="q-index-lbl">第 ${idx + 1} / ${total} 题</span>
      </div>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-er-flag ${isFlagged ? "is-flagged" : ""}" data-qid="${escapeHtml(q.id)}" title="${isFlagged ? "取消标疑" : "标记存疑，交卷前方便复查"}">${iconSvg("star", 13)}<span>${isFlagged ? "已标疑" : "标疑"}</span></button>
    </div>
    <div class="q-body-scroll">
      <div class="q-title md-content">${renderRichMarkdown(q.title)}</div>
      ${(q.images || []).length ? `<div class="row-gap" style="margin-bottom:12px;">${q.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" decoding="async" style="max-width:100%;max-height:280px;">`).join("")}</div>` : ""}
      ${renderExamQuestionInputHtml(q, savedList)}
    </div>
    <div class="row-gap practice-nav-footer">
      <button type="button" id="er-prev-btn" class="qs-btn qs-btn--secondary p-nav-btn" title="上一题 (←)" ${idx === 0 ? "disabled" : ""}>${iconSvg("chevronLeft", 15)}<span>上一题</span></button>
      <span class="muted-text kbd-hint" style="font-size:0.75rem;">← / → 切换题目 · 点击上方「整卷阅读」可通览全卷</span>
      ${idx < total - 1
        ? `<button type="button" id="er-next-btn" class="qs-btn qs-btn--primary p-nav-btn" title="下一题 (→)"><span>下一题</span>${iconSvg("chevronRight", 15)}</button>`
        : '<button type="button" class="qs-btn qs-btn--primary p-nav-btn js-er-submit-btn"><span>提交答卷</span></button>'}
    </div>
  </section>
`;

export const buildFullPaperHtml = (exam, questions, answers, flagged, fallbackScore, remainText) => `
  <div class="view-scroll er-room-scroll">
    <div class="exam-room-frame">
      <div class="exam-room-layout">
        <div class="er-q-stack">
          ${questions.map((q, idx) => `
            <article class="er-q-card" id="er-q-${idx}" data-qid="${escapeHtml(q.id)}">
              <div class="er-q-head">
                <div class="row-gap" style="gap:7px;">
                  <strong class="er-q-num">第 ${idx + 1} 题</strong>
                  <span class="type-pill" data-qtype="${escapeHtml(q.type)}">${TYPE_LABELS[q.type] || "其他"}</span>
                  <span class="qs-tag qs-tag--ok">${exam.questionScores?.[q.id] ?? fallbackScore} 分</span>
                </div>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-er-flag ${flagged.has(q.id) ? "is-flagged" : ""}" data-qid="${escapeHtml(q.id)}" title="${flagged.has(q.id) ? "取消标疑" : "标记存疑，交卷前方便复查"}">${iconSvg("star", 13)}<span>${flagged.has(q.id) ? "已标疑" : "标疑"}</span></button>
              </div>
              <div class="q-title md-content er-q-title">${renderRichMarkdown(q.title)}</div>
              ${(q.images || []).length ? `<div class="row-gap" style="margin:8px 0;">${q.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" loading="lazy" decoding="async" style="max-width:100%;max-height:260px;">`).join("")}</div>` : ""}
              ${renderExamQuestionInputHtml(q, answers[q.id] || [])}
            </article>
          `).join("")}
        </div>
        <aside class="qs-pane exam-room-aside">
          <div class="er-console-clock">
            <span class="er-clock-lbl">剩余时间</span>
            <strong id="er-clock" class="er-clock-val">${remainText}</strong>
          </div>
          <div class="er-console-prog">
            <div class="row-gap" style="justify-content:space-between;font-size:0.75rem;">
              <span id="er-answered-stat" style="font-weight:600;color:var(--ink);">已答 0 / ${questions.length}</span>
              <span id="er-flag-stat" style="color:var(--warn);font-weight:600;"></span>
            </div>
            <div class="wb-track"><span id="er-prog-fill" style="width:0%"></span></div>
          </div>
          <div class="er-console-sheet">
            <div class="er-console-sec-lbl">考场答题卡</div>
            <div class="sheet-grid er-sheet-grid">
              ${questions.map((_q, idx) => `<button type="button" class="sheet-cell sheet-dot js-er-jump" data-idx="${idx}">${idx + 1}</button>`).join("")}
            </div>
            <div class="muted-text" style="font-size:0.7rem;">蓝底=已答 · 黄框=标疑 · 点击直达</div>
          </div>
          <div class="er-console-foot">
            <button type="button" id="er-submit" class="qs-btn qs-btn--primary js-er-submit-btn" style="width:100%;justify-content:center;height:38px;font-weight:700;">提交答卷</button>
          </div>
        </aside>
      </div>
    </div>
  </div>
`;

export const renderFullscreenLockHtml = (exam) => `
  <div id="er-fs-lock" class="er-fs-lock" hidden>
    <div class="qs-pane er-fs-lock-card">
      <div class="er-fs-lock-ico">${iconSvg("lock", 24)}</div>
      <h3>本场考试要求全程全屏作答</h3>
      <p class="muted-text">您当前未处于全屏模式，考卷内容已临时遮蔽。${exam.maxTabSwitches > 0 ? `退出全屏将计入切屏次数（上限 ${exam.maxTabSwitches} 次，超限自动交卷）。` : "请恢复全屏后继续作答。"}</p>
      <div class="row-gap" style="justify-content:center;gap:8px;margin-top:6px;">
        <button type="button" id="er-fs-lock-resume" class="qs-btn qs-btn--primary">${iconSvg("maximize", 14)}<span>立即恢复全屏继续答题</span></button>
        <button type="button" class="qs-btn qs-btn--secondary js-er-submit-btn">提前交卷</button>
      </div>
    </div>
  </div>
`;

export const buildServerDraft = (startRes, exam, code = "") => {
  const s = startRes?.session;
  if (!s) return null;
  return {
    sessionId: s.id,
    clientToken: s.clientToken || "",
    deviceMode: s.deviceMode || exam.deviceMode || "single_kick",
    watermarkTraceId: s.watermarkTraceId || "",
    watermarkCreatedAt: s.watermarkCreatedAt || "",
    answers: s.draftAnswers || {},
    tabSwitches: Number(s.tabSwitches || 0),
    startTime: Date.parse(s.startedAt) || Date.now(),
    endAt: Date.parse(s.expiresAt) || (Date.now() + exam.durationMinutes * 60000),
    code
  };
};

export const formatKickedMessage = (data = {}) => {
  const dev = data.activeDevice || "另一台设备";
  const ts = data.takeoverAt ? (formatShanghaiDateTime(data.takeoverAt) || "").slice(0, 19) : "";
  if (data.submitted) {
    return `新接入终端：${dev}${ts ? `（${ts}）` : ""} 已完成交卷，本场考试已结束，请返回考试中心查看成绩。`;
  }
  return `新接入终端：${dev}${ts ? `（${ts}）` : ""}。为保证单端有效作答，当前终端已自动停止同步与交卷，如需在本机继续可点击下方按钮重新夺回。`;
};

export const renderKickedLockHtml = () => `
  <div id="er-kicked-lock" class="er-fs-lock" hidden>
    <div class="qs-pane er-fs-lock-card">
      <div class="er-fs-lock-ico" style="background:color-mix(in srgb,var(--bad) 14%,transparent);color:var(--bad);">${iconSvg("alert", 24)}</div>
      <h3>您已在其他设备接入本场考试</h3>
      <p id="er-kicked-desc" class="muted-text">您的账号已在新设备接管本场考试，当前终端已自动停止同步与交卷。</p>
      <div class="row-gap" style="justify-content:center;gap:8px;margin-top:6px;flex-wrap:wrap;">
        <button type="button" id="er-kicked-reclaim" class="qs-btn qs-btn--primary">${iconSvg("play", 14)}<span>重新夺回本场考试</span></button>
        <button type="button" id="er-kicked-back" class="qs-btn qs-btn--secondary">返回考试中心</button>
      </div>
    </div>
  </div>
`;

export const renderExamRoomShellHtml = ({ exam, student, viewMode, currentIndex, questions, tabSwitches, isFullscreen }) => `
  <div class="er-immersive-shell" style="${exam.disableCopy ? "user-select:none;" : ""}">
    ${renderExamImmersiveBarHtml({ exam, student, viewMode, currentIndex, total: questions.length, tabSwitches, isFullscreen })}
    <div id="er-fs-banner" class="er-fs-banner" hidden>
      <span>${iconSvg("alert", 13)} 当前未处于全屏考场模式，建议保持全屏专注作答</span>
      <button type="button" id="er-fs-restore" class="qs-btn qs-btn--soft qs-btn--sm">一键恢复全屏</button>
    </div>
    <div id="er-body-slot" class="er-body-slot"></div>
    ${renderFullscreenLockHtml(exam)}
    ${renderKickedLockHtml()}
    <div id="er-sheet-modal" class="modal-backdrop" hidden>
      <div class="modal-card" style="max-width:440px;">
        <div class="modal-head"><h3>考场答题卡</h3><button type="button" id="er-sheet-close" class="qs-btn qs-btn--ghost qs-btn--sm">关闭</button></div>
        <div class="sheet-grid" style="max-height:52vh;">
          ${questions.map((_q, idx) => `<button type="button" class="sheet-cell sheet-dot js-er-jump" data-idx="${idx}">${idx + 1}</button>`).join("")}
        </div>
        <div class="muted-text" style="font-size:0.75rem;margin-top:8px;">蓝底=已答 · 黄框=标疑 · 点击直达对应题目</div>
      </div>
    </div>
  </div>
`;

export const renderSubmitResultView = (container, exam, sub, fallbackScore, onBackExams) => {
  let onlyWrong = false;
  const draw = () => {
    const details = sub.details || [];
    const list = onlyWrong ? details.filter((d) => !d.correct) : details;
    const wrongCnt = details.filter((d) => !d.correct).length;
    const accPct = sub.totalCount ? Math.round((sub.correctCount / sub.totalCount) * 100) : 0;
    container.innerHTML = `
      <div class="view-scroll">
        <div class="qs-pane er-result-shell">
          <div class="er-result-hero">
            <div class="er-result-score-box ${sub.passed ? "is-ok" : "is-bad"}">
              <div class="er-result-num">${sub.score}<small> / ${exam.totalScore || 100}</small></div>
              <span class="qs-tag qs-tag--${sub.passed ? "ok" : "bad"}">${sub.passed ? "已及格" : "未及格"}</span>
            </div>
            <div class="er-result-meta">
              <h2 class="er-result-title">交卷成功 · ${escapeHtml(exam.title)}</h2>
              <div class="row-gap" style="gap:8px;flex-wrap:wrap;margin-top:6px;">
                <span class="qs-tag">答对 ${sub.correctCount} / ${sub.totalCount}（${accPct}%）</span>
                <span class="qs-tag ${sub.tabSwitches ? "qs-tag--warn" : ""}">切屏 ${sub.tabSwitches} 次</span>
                ${sub.manualGraded ? "" : '<span class="qs-tag qs-tag--warn">含主观题，待管理员最终核分</span>'}
              </div>
              <div class="row-gap" style="gap:6px;margin-top:12px;flex-wrap:wrap;">
                ${wrongCnt > 0 && (exam.hasBank ?? Boolean(exam.bankId)) ? `<button type="button" id="er-sync-wrong" class="qs-btn qs-btn--soft qs-btn--sm">将 ${wrongCnt} 道错题加入错题本</button>` : ""}
                ${wrongCnt > 0 ? `<button type="button" id="er-toggle-wrong" class="qs-btn qs-btn--secondary qs-btn--sm">${onlyWrong ? "查看全部题目" : `只看错题 (${wrongCnt})`}</button>` : ""}
                <button type="button" id="er-back-exams" class="qs-btn qs-btn--ghost qs-btn--sm">返回考试中心</button>
              </div>
            </div>
          </div>
          <div class="er-review-list">
            ${sub.reviewHidden ? '<div class="muted-text" style="text-align:center;padding:28px 16px;">本场考试已设为仅展示总分，不公开试卷明细与解析。</div>' : (list.map((d, i) => `
              <div class="er-review-item ${d.correct ? "is-ok" : (d.needManual ? "is-warn" : "is-bad")}">
                <div class="row-gap" style="justify-content:space-between;align-items:flex-start;gap:10px;">
                  <div class="md-content" style="flex:1;"><strong>${i + 1}. </strong>${renderRichMarkdown(d.title)}</div>
                  <div class="row-gap" style="gap:5px;flex:none;">
                    <span class="qs-tag">${d.earnedScore ?? 0} / ${d.maxScore ?? fallbackScore} 分</span>
                    <span class="qs-tag qs-tag--${d.correct ? "ok" : (d.needManual ? "warn" : "bad")}">${d.correct ? "正确" : (d.needManual ? "待阅卷" : "错误")}</span>
                    ${d.answerHidden ? "" : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-er-ai" data-idx="${i}">${iconSvg("sparkles", 13)}<span>问 AI</span></button>`}
                  </div>
                </div>
                ${(d.images || []).length ? `<div class="row-gap" style="margin:8px 0;">${d.images.map((src) => `<img class="q-img" src="${escapeHtml(src)}" alt="试题配图" loading="lazy" decoding="async" style="max-width:220px;max-height:140px;">`).join("")}</div>` : ""}
                <div class="er-review-ans">
                  <div><span class="muted-text">你的答案：</span>${escapeHtml(String(d.type) === "9" ? (d.selected?.length ? `已提交交互实验作答（得分率 ${Math.round(Number(d.ratio || 0) * 100)}%）` : "未答") : ((d.selected || []).join(" | ") || "未答"))}</div>
                  ${d.answerHidden ? '<div class="muted-text">管理员设置交卷后暂不公开参考答案</div>' : `<div><span class="muted-text">参考答案：</span><strong style="color:var(--ok);">${escapeHtml((d.expected || []).join(" | "))}</strong></div>`}
                </div>
                ${!d.answerHidden && d.analysis ? `<div class="recite-analysis-sep"><strong class="recite-analysis-label">解析</strong><div class="md-content" style="margin-top:4px;">${renderRichMarkdown(d.analysis)}</div></div>` : ""}
                ${d.comment ? `<div class="qs-tag qs-tag--warn" style="margin-top:8px;">教师评语：${escapeHtml(d.comment)}</div>` : ""}
              </div>
            `).join("") || '<p class="muted-text" style="text-align:center;padding:24px 0;">本场考试无错题，太棒了！</p>')}
          </div>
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
        const syncBankId = res.bankId || exam.bankId;
        if (syncBankId && prog?.progress?.banks?.[syncBankId]) replaceLocalBankCache(syncBankId, prog.progress.banks[syncBankId]);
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
