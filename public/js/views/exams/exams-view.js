import { apiRequest, escapeHtml, printQuestionsDocument, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { bindActionMenus, renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { hydrateLearningRailCounts, renderLearningTopHeadHtml, renderLearningWorkspaceHtml } from "../stats/learning-hub-bar.js";
import { openCreateExamModal, openEditExamModal, openMySubmissionsModal, openSubmissionsModal } from "./exam-modals.js";
import { formatExamShortCode } from "./exam-my-submissions.js";
import { openWatermarkRevealDialog } from "./watermark-scanner-modal.js";
import { cleanupActiveExamRoom, renderExamRoom } from "./exam-room-view.js";

const STATUS_ORDER = { live: 0, upcoming: 1, ended: 2 };

const parseExamMs = (v) => {
  const s = String(v || "").trim();
  if (!s) return NaN;
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  return Date.parse(iso.includes("+") || iso.endsWith("Z") ? iso : `${iso}+08:00`);
};

const getExamStatus = (ex) => {
  const now = Date.now();
  const start = parseExamMs(ex.startTime);
  const end = parseExamMs(ex.endTime);
  if (!Number.isNaN(start) && now < start) return { key: "upcoming", label: "未开始", tone: "warn" };
  if (!Number.isNaN(end) && now > end) return { key: "ended", label: "已结束", tone: "" };
  return { key: "live", label: "进行中", tone: "ok" };
};

const formatExamWindow = (ex) => {
  const s = ex.startTime ? (formatShanghaiDateTime(ex.startTime) || ex.startTime).slice(0, 16) : "";
  const e = ex.endTime ? (formatShanghaiDateTime(ex.endTime) || ex.endTime).slice(0, 16) : "";
  if (s && e) return `${s} ~ ${s.slice(0, 10) === e.slice(0, 10) ? e.slice(11) : e}`;
  if (s) return `${s} 起开放`;
  if (e) return `截止 ${e}`;
  return "";
};

const buildMySubSummaryMap = (submissions = []) => {
  const map = new Map();
  for (const s of submissions) {
    if (!s?.examId) continue;
    const prev = map.get(s.examId);
    if (!prev) {
      map.set(s.examId, { count: 1, best: s, latest: s, pending: !s.manualGraded });
    } else {
      prev.count += 1;
      if (!s.manualGraded) prev.pending = true;
      if (Number(s.score || 0) > Number(prev.best.score || 0)) prev.best = s;
    }
  }
  return map;
};

const renderExamMoreMenuHtml = (ex) => renderActionMenuHtml({
  menuId: `exam-more-${ex.id}`,
  icon: "more",
  iconOnly: true,
  caret: false,
  variant: "ghost",
  size: "sm",
  align: "right",
  title: "更多考试操作",
  items: [
    { value: "copy", label: "复制考场链接", icon: "copy", data: { eid: ex.id } },
    { value: "edit", label: "编辑考试设置", icon: "settings", data: { eid: ex.id } },
    { value: "dup", label: "复制为新场次", icon: "layers", data: { eid: ex.id } },
    { value: "print", label: "打印空白试卷", icon: "book", data: { eid: ex.id } },
    { type: "sep" },
    { value: "del", label: "删除该考试", icon: "alert", danger: true, data: { eid: ex.id } }
  ]
});

const buildExamTagsHtml = (ex, windowText, inAdminView) => {
  const rules = [
    ex.requireFullscreen ? "强制全屏" : "",
    ex.deviceMode === "lock_first" ? "锁死首台设备" : "",
    ex.disableCopy ? "禁复制" : "",
    ex.maxTabSwitches > 0 ? `限切屏 ${ex.maxTabSwitches} 次` : ""
  ].filter(Boolean);
  const targetLabels = Array.isArray(ex.targetOrgLabels) && ex.targetOrgLabels.length
    ? ex.targetOrgLabels
    : (Array.isArray(ex.targetGroups) ? ex.targetGroups : []);
  const ruleChip = rules.length === 1
    ? `<span class="qs-tag">${escapeHtml(rules[0])}</span>`
    : (rules.length > 1
      ? `<span class="qs-tag qs-tag--warn" title="${escapeHtml(rules.join(" · "))}">防作弊规则 · ${rules.length} 项</span>`
      : "");
  const privacyTag = inAdminView
    ? (ex.reviewPolicy === "score_only" ? '<span class="qs-tag qs-tag--bad">不公开试卷</span>' : (ex.reviewPolicy === "hide_answer" ? '<span class="qs-tag qs-tag--warn">隐藏答案</span>' : ""))
    : "";
  return [
    windowText ? `<span class="qs-tag">${iconSvg("clock", 11)}<span>${escapeHtml(windowText)}</span></span>` : "",
    ruleChip,
    ex.maxAttempts > 0 ? `<span class="qs-tag">限考 ${ex.maxAttempts} 次</span>` : "",
    privacyTag,
    inAdminView && ex.allowStudentExport === false ? '<span class="qs-tag">禁导成绩</span>' : "",
    inAdminView && targetLabels.length ? `<span class="qs-tag qs-tag--ok">限范围：${escapeHtml(targetLabels.join(" / "))}</span>` : ""
  ].filter(Boolean).join("");
};

const renderMyScoreBadgeHtml = (myInfo) => {
  if (!myInfo) return "";
  const { best, count, pending } = myInfo;
  if (pending) {
    return `<span class="qs-tag qs-tag--warn" title="已交卷 ${count} 次，等待教师阅卷">已交卷 · 待阅卷</span>`;
  }
  const tone = best.passed ? "ok" : "bad";
  const tip = count > 1 ? `共交卷 ${count} 次，最高 ${best.score} 分` : `得分 ${best.score} / ${best.totalScore}`;
  return `<span class="qs-tag qs-tag--${tone}" title="${escapeHtml(tip)}">已考 · ${best.score} 分${best.passed ? "" : "（未及格）"}</span>`;
};

const renderExamRowHtml = (ex, { inAdminView, isAdmin, myInfo }) => {
  const st = getExamStatus(ex);
  const locked = ex.hasAccessCode ?? Boolean(ex.accessCode);
  const canManage = inAdminView && Boolean(ex.canManage ?? isAdmin);
  const windowText = formatExamWindow(ex);
  const tagsHtml = buildExamTagsHtml(ex, windowText, inAdminView);
  const statusTagCls = st.tone ? `qs-tag qs-tag--${st.tone}` : "qs-tag";
  const bankPrefix = ex.bankName ? `${escapeHtml(ex.bankName)} · ` : "";
  const subCountPart = inAdminView ? ` · 已交卷 <span class="js-sub-cnt">${ex.submissionCount}</span> 人` : "";
  const specText = `${bankPrefix}${ex.questionCount} 题 · ${ex.durationMinutes} 分钟 · 满分 ${ex.totalScore || 100}（及格 ${ex.passScore}）${subCountPart}`;

  const attemptsExhausted = Boolean(!inAdminView && ex.maxAttempts > 0 && myInfo && myInfo.count >= ex.maxAttempts);
  const canViewDetail = Boolean(myInfo && ex.reviewPolicy !== "score_only" && !myInfo.best?.reviewHidden);
  let studentPrimaryHtml = "";
  if (inAdminView) {
    const enterCls = st.key === "live" ? "qs-btn--primary" : "qs-btn--secondary";
    const enterText = st.key === "ended" ? "考场详情" : "进入考场";
    studentPrimaryHtml = `<button type="button" class="qs-btn ${enterCls} qs-btn--sm ex-enter-btn" data-act="enter">${st.key === "ended" ? "" : iconSvg("play", 13)}<span>${enterText}</span></button>`;
  } else if ((st.key === "ended" || attemptsExhausted) && myInfo) {
    studentPrimaryHtml = `
      ${attemptsExhausted && st.key !== "ended" ? '<span class="qs-tag" title="已达到本场考试最大作答次数上限">次数已用完</span>' : ""}
      ${canViewDetail
        ? `<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm ex-enter-btn" data-act="my-detail" data-sid="${escapeHtml(myInfo.best.id)}">${iconSvg("list", 13)}<span>查看答卷</span></button>`
        : '<span class="qs-tag" title="本场考试已设为仅展示总分，不公开试卷明细">不公开试卷</span>'}
    `;
  } else if (st.key === "ended") {
    studentPrimaryHtml = '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm ex-enter-btn" data-act="enter"><span>考场详情</span></button>';
  } else {
    const enterCls = st.key === "live" ? "qs-btn--primary" : "qs-btn--secondary";
    const enterText = myInfo ? "再次进入" : "进入考场";
    studentPrimaryHtml = `
      ${canViewDetail ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-act="my-detail" data-sid="${escapeHtml(myInfo.best.id)}">查看答卷</button>` : ""}
      <button type="button" class="qs-btn ${enterCls} qs-btn--sm ex-enter-btn" data-act="enter">${iconSvg("play", 13)}<span>${enterText}</span></button>
    `;
  }

  const exCode = formatExamShortCode(ex.id);
  return `
    <div class="ex-list-row is-${st.key}" data-eid="${escapeHtml(ex.id)}">
      <div class="ex-row-main">
        <div class="ex-row-title-line">
          <span class="${statusTagCls}">${st.label}</span>
          ${locked ? `<span class="ex-lock-ico" title="密码考试">${iconSvg("lock", 13)}</span>` : ""}
          <strong class="ex-row-title" title="${escapeHtml(ex.title)}">${escapeHtml(ex.title)}</strong>
          ${exCode ? `<button type="button" class="ex-code-badge" data-act="copy-code" data-code="${escapeHtml(exCode)}" title="点击复制考试编号">${escapeHtml(exCode)}</button>` : ""}
          ${!inAdminView ? renderMyScoreBadgeHtml(myInfo) : ""}
        </div>
        <div class="ex-row-spec">${specText}</div>
        ${tagsHtml ? `<div class="ex-row-tags">${tagsHtml}</div>` : ""}
      </div>
      <div class="ex-row-actions">
        ${studentPrimaryHtml}
        ${canManage ? '<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" data-act="subs">成绩单 / 阅卷</button>' : ""}
        ${canManage ? renderExamMoreMenuHtml(ex) : `<button type="button" class="qs-btn qs-btn--ghost qs-btn--icon qs-btn--sm" data-act="copy" title="复制考场链接" aria-label="复制考场链接">${iconSvg("copy", 14)}</button>`}
      </div>
    </div>
  `;
};

export const renderExamsView = async (container, ctx) => {
  cleanupActiveExamRoom();
  const { signal } = mountViewScope("exams");
  const { banks, activeBankId, isAdmin, isOrgManager, isLoggedIn, routeParams = {}, onRequireLogin, onRequireUserLogin } = ctx;
  const canCreate = Boolean(isAdmin || isOrgManager);
  const inAdminView = Boolean(routeParams?.admin === "1" && (isAdmin || canCreate));

  if (routeParams.examId) {
    if (!isLoggedIn) {
      container.innerHTML = renderPaneHtml({
        bodyHtml: renderEmptyStateHtml({
          icon: "lock",
          title: "请先登录账号",
          desc: "参加在线考试需要登录后记录成绩与防作弊状态。",
          actionHtml: '<button id="ex-go-login" class="qs-btn qs-btn--primary">立即登录</button>'
        })
      });
      container.querySelector("#ex-go-login")?.addEventListener("click", onRequireUserLogin, { signal });
      return;
    }
    return renderExamRoom(container, routeParams.examId, "", ctx);
  }
  ctx.setFocusMode?.(false);

  let exams = [];
  let mySubsMap = new Map();
  try {
    const reqs = [apiRequest("/api/exams", { signal })];
    if (isLoggedIn && !inAdminView) reqs.push(apiRequest("/api/user/submissions", { signal }).catch(() => ({ submissions: [] })));
    const [examRes, subRes] = await Promise.all(reqs);
    if (signal.aborted) return;
    exams = (examRes.exams || []).slice().sort((a, b) => STATUS_ORDER[getExamStatus(a).key] - STATUS_ORDER[getExamStatus(b).key]);
    if (subRes?.submissions) mySubsMap = buildMySubSummaryMap(subRes.submissions);
  } catch (err) {
    if (signal.aborted) return;
    showToast(err.message, "bad");
  }

  let statusFilter = "all";
  let keyword = "";
  const counts = { all: exams.length, live: 0, upcoming: 0, ended: 0 };
  exams.forEach((ex) => { counts[getExamStatus(ex).key] += 1; });

  const statusTabs = [
    { key: "all", label: "全部", cnt: counts.all },
    { key: "live", label: "进行中", cnt: counts.live },
    { key: "upcoming", label: "未开始", cnt: counts.upcoming },
    { key: "ended", label: "已结束", cnt: counts.ended },
    ...(!inAdminView && isLoggedIn ? [{ key: "taken", label: "我已考", cnt: mySubsMap.size }] : [])
  ];

  const rightActionsHtml = inAdminView
    ? `
      <button type="button" id="ex-wm-reveal-btn" class="qs-btn qs-btn--ghost qs-btn--sm" title="上传或粘贴任意考场截图（含极小空白截图），自动扫描解码隐藏的账号、主机与时间">${iconSvg("eye", 14)}<span>暗水印扫描</span></button>
      <button type="button" id="ex-create-btn" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>发起新考试</span></button>
    `
    : `<button type="button" id="ex-my-subs-btn" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("list", 14)}<span>我的成绩单</span></button>`;

  const summaryParts = [];
  if (counts.all > 0) summaryParts.push(`共 ${counts.all} 场`);
  if (counts.live > 0) summaryParts.push(`${counts.live} 场进行中`);
  if (!inAdminView && mySubsMap.size > 0) summaryParts.push(`已考 ${mySubsMap.size} 场`);
  const summaryText = summaryParts.join(" · ");

  const headHtml = inAdminView
    ? `<div class="learn-pane-heading"><h2 class="learn-pane-title">考试管理</h2>${summaryText ? `<span class="learn-pane-sub">${escapeHtml(summaryText)}</span>` : ""}</div><div class="learn-top-right">${rightActionsHtml}</div>`
    : renderLearningTopHeadHtml({ activeKey: "myExams", rightHtml: rightActionsHtml, navSlotId: "ex-learn-hub-slot" });

  const subbarHtml = `
    <div class="learn-subbar">
      <div class="ex-toolbar">
        <div class="ex-tb-left">
          <div class="ex-status-tabs" role="tablist" aria-label="按考试状态筛选">
            ${statusTabs.map((t) => `
              <button type="button" class="ex-status-pill ${statusFilter === t.key ? "is-active" : ""}" role="tab" aria-selected="${statusFilter === t.key ? "true" : "false"}" data-ex-status="${t.key}">
                <span>${t.label}</span>${t.cnt > 0 ? `<span class="ex-tab-cnt">${t.cnt}</span>` : ""}
              </button>
            `).join("")}
          </div>
        </div>
        <div class="ex-tb-right">
          <div class="lc-filter-wrap ex-search-wrap">
            <span class="lc-filter-ico" aria-hidden="true">${iconSvg("search", 13)}</span>
            <input id="ex-kw" class="lc-filter-input" type="text" placeholder="搜索考试名称、编号或题库..." autocomplete="off">
            <button type="button" id="ex-kw-clear" class="lc-filter-clear" title="清空搜索 (Esc)" aria-label="清空搜索" hidden>×</button>
          </div>
        </div>
      </div>
    </div>
    <div id="ex-list-body" class="ex-list-scroll-body"></div>
  `;

  container.innerHTML = inAdminView
    ? `<div class="view-frame">${renderPaneHtml({ className: "exams-main-pane", headClass: "learn-pane-head", headHtml, bodyClass: "qs-pane-body--flush", bodyHtml: subbarHtml })}</div><div id="ex-modal" class="modal-backdrop" hidden></div>`
    : renderLearningWorkspaceHtml({
      activeKey: "myExams",
      paneClass: "exams-main-pane",
      headHtml,
      bodyClass: "qs-pane-body--flush",
      bodyHtml: subbarHtml,
      extraHtml: '<div id="ex-modal" class="modal-backdrop" hidden></div>'
    });
  if (!inAdminView) {
    const sumEl = container.querySelector("#learn-exams-summary");
    if (sumEl) sumEl.textContent = summaryText;
    void hydrateLearningRailCounts(container, signal);
  }

  const renderExamList = () => {
    const bodyEl = container.querySelector("#ex-list-body");
    if (!bodyEl) return;
    const kw = keyword.trim().toLowerCase();
    const clearBtn = container.querySelector("#ex-kw-clear");
    if (clearBtn) clearBtn.hidden = !kw;
    const visible = exams.filter((ex) => {
      if (statusFilter === "taken") { if (!mySubsMap.has(ex.id)) return false; }
      else if (statusFilter !== "all" && getExamStatus(ex).key !== statusFilter) return false;
      if (kw && !`${ex.title} ${ex.bankName || ""} ${formatExamShortCode(ex.id)} ${ex.id}`.toLowerCase().includes(kw)) return false;
      return true;
    });
    if (!visible.length) {
      bodyEl.innerHTML = renderEmptyStateHtml({
        icon: "clock",
        title: exams.length ? "当前筛选下暂无考试" : "暂无在线考试",
        desc: exams.length ? "可切换顶部状态页签或清空搜索词查看全部场次。" : (inAdminView ? "点击右上角「发起新考试」，支持按题型配分、定向班级、限时窗口与防切屏。" : "当前还没有面向你的在线考试，请留意教师或管理员通知。"),
        actionHtml: !exams.length && inAdminView && canCreate ? '<button type="button" id="ex-empty-create" class="qs-btn qs-btn--primary qs-btn--sm">+ 发起新考试</button>' : ""
      });
      return;
    }
    bodyEl.innerHTML = `<div class="ex-list-stack">${visible.map((ex) => renderExamRowHtml(ex, { inAdminView, isAdmin, myInfo: mySubsMap.get(ex.id) })).join("")}</div>`;
  };

  renderExamList();
  const modal = container.querySelector("#ex-modal");
  if (routeParams.openMySubs && isLoggedIn) openMySubmissionsModal(modal).catch((err) => showToast(err.message, "bad"));

  const runExamAction = async (act, eid, extra = {}) => {
    const ex = exams.find((x) => x.id === eid);
    if (act === "copy-code" && extra.code) {
      navigator.clipboard?.writeText(extra.code).catch(() => {});
      return showToast(`已复制考试编号：${extra.code}`, "ok");
    }
    if (act === "my-detail") {
      if (!isLoggedIn) return onRequireUserLogin();
      return openMySubmissionsModal(modal, extra.sid || "").catch((err) => showToast(err.message, "bad"));
    }
    if (act === "enter") {
      if (!isLoggedIn) { showToast("请先登录账号后再进入考场", "bad"); return onRequireUserLogin(); }
      return ctx.onNavigate ? ctx.onNavigate("exams", { examId: eid }) : renderExamRoom(container, eid, "", ctx);
    }
    if (act === "copy") {
      const link = `${location.origin}/#exam=${eid}`;
      navigator.clipboard?.writeText(link).catch(() => {});
      return showToast(`已复制考场链接：${link}`, "ok");
    }
    if (act === "print" && ex) {
      try {
        const res = await apiRequest(`/api/exams/${encodeURIComponent(eid)}`);
        printQuestionsDocument(ex.title, res.exam?.questionsSnapshot || [], false, { paperHeader: true });
      } catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (act === "del") {
      if (!(await openConfirmDialog({ title: "删除考试", message: "确定删除该考试及其全部成绩记录吗？", confirmText: "确认删除", danger: true }))) return;
      try { await apiRequest(`/api/exams/${encodeURIComponent(eid)}`, { method: "DELETE" }); showToast("已删除", "ok"); renderExamsView(container, ctx); }
      catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (act === "edit" && ex) return openEditExamModal(modal, { exam: ex, signal, onUpdated: () => renderExamsView(container, ctx) });
    if (act === "dup" && ex) {
      if (!(await openConfirmDialog({ title: "复制考试", message: `确定复制「${ex.title}」生成一场新考试吗？（含相同试题与规则，不含历史成绩）`, confirmText: "确认复制" }))) return;
      try { await apiRequest(`/api/exams/${encodeURIComponent(eid)}/duplicate`, { method: "POST" }); showToast("已复制新考试场次", "ok"); renderExamsView(container, ctx); }
      catch (err) { showToast(err.message, "bad"); }
      return;
    }
    if (act === "subs" && ex) {
      try {
        await openSubmissionsModal(modal, {
          exam: ex,
          signal,
          onUpdated: (nextCnt) => {
            if (typeof nextCnt === "number") {
              ex.submissionCount = nextCnt;
              const cntEl = container.querySelector(`[data-eid="${CSS.escape(eid)}"] .js-sub-cnt`);
              if (cntEl) cntEl.textContent = String(nextCnt);
            }
          }
        });
      } catch (err) { showToast(err.message, "bad"); }
    }
  };

  bindActionMenus(container, { signal, onSelect: ({ value, itemEl }) => { if (itemEl?.dataset.eid) runExamAction(value, itemEl.dataset.eid); } });

  let exKwTimer = null;
  signal.addEventListener("abort", () => clearTimeout(exKwTimer), { once: true });
  container.addEventListener("input", (e) => {
    if (e.target.id === "ex-kw") {
      keyword = e.target.value;
      clearTimeout(exKwTimer);
      exKwTimer = setTimeout(() => { if (!signal.aborted) renderExamList(); }, 120);
    }
  }, { signal });
  container.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && e.target.id === "ex-kw" && e.target.value) {
      e.target.value = "";
      keyword = "";
      renderExamList();
    }
  }, { signal });

  container.addEventListener("click", (e) => {
    if (e.target.closest("#ex-kw-clear")) {
      const inp = container.querySelector("#ex-kw");
      if (inp) { inp.value = ""; inp.focus(); }
      keyword = "";
      return renderExamList();
    }
    const stBtn = e.target.closest("button[data-ex-status]");
    if (stBtn) {
      statusFilter = stBtn.dataset.exStatus || "all";
      container.querySelectorAll("button[data-ex-status]").forEach((b) => {
        const on = b.dataset.exStatus === statusFilter;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      return renderExamList();
    }
    if (e.target.closest("#ex-empty-create") || e.target.closest("#ex-create-btn")) {
      if (!canCreate) return onRequireLogin();
      if (!banks.length) return showToast("请先创建题库", "bad");
      return openCreateExamModal(modal, { banks, activeBankId, signal, onCreated: () => renderExamsView(container, ctx) });
    }
    if (e.target.closest("#ex-wm-reveal-btn") && canCreate) return openWatermarkRevealDialog(modal);
    if (e.target.closest("#ex-my-subs-btn")) {
      if (!isLoggedIn) { showToast("请先登录账号后再查看个人成绩单", "bad"); return onRequireUserLogin(); }
      return openMySubmissionsModal(modal).catch((err) => showToast(err.message, "bad"));
    }
    const actBtn = e.target.closest("button[data-act]");
    if (actBtn) {
      const eid = actBtn.closest("[data-eid]")?.dataset.eid;
      if (eid) runExamAction(actBtn.dataset.act, eid, { sid: actBtn.dataset.sid, code: actBtn.dataset.code });
    }
  }, { signal });
};
