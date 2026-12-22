import { apiRequest, escapeHtml, printQuestionsDocument, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { bindActionMenus, renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml, renderSegmentedHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { hydrateLearningRailCounts, renderLearningTopHeadHtml, renderLearningWorkspaceHtml } from "../stats/learning-hub-bar.js";
import { openCreateExamModal, openEditExamModal, openMySubmissionsModal, openSubmissionsModal } from "./exam-modals.js";
import { openWatermarkRevealDialog } from "./watermark-scanner-modal.js";
import { cleanupActiveExamRoom, renderExamRoom } from "./exam-room-view.js";

const EXAMS_VIEW_MODE_KEY = "qs_exams_view_mode";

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
  if (!Number.isNaN(end) && now > end) return { key: "ended", label: "已结束", tone: "bad" };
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

const renderExamMoreMenuHtml = (ex, canManage) => {
  const items = [{ value: "copy", label: "复制考场链接", icon: "copy", data: { eid: ex.id } }];
  if (canManage) {
    items.push(
      { value: "edit", label: "编辑考试设置", icon: "settings", data: { eid: ex.id } },
      { value: "dup", label: "复制为新场次", icon: "layers", data: { eid: ex.id } },
      { value: "print", label: "打印空白试卷", icon: "book", data: { eid: ex.id } },
      { type: "sep" },
      { value: "del", label: "删除该考试", icon: "alert", danger: true, data: { eid: ex.id } }
    );
  }
  return renderActionMenuHtml({
    menuId: `exam-more-${ex.id}`,
    icon: "more",
    iconOnly: true,
    caret: false,
    variant: "ghost",
    size: "sm",
    align: "right",
    title: "更多考试操作",
    items
  });
};

const buildExamTagsHtml = (ex, windowText) => {
  const targetLabels = Array.isArray(ex.targetOrgLabels) && ex.targetOrgLabels.length
    ? ex.targetOrgLabels
    : (Array.isArray(ex.targetGroups) ? ex.targetGroups : []);
  return [
    windowText ? `<span class="qs-tag">${iconSvg("clock", 11)}<span>${escapeHtml(windowText)}</span></span>` : "",
    ex.requireFullscreen ? '<span class="qs-tag qs-tag--warn">强制全屏</span>' : "",
    ex.deviceMode === "lock_first" ? '<span class="qs-tag qs-tag--warn">锁死首台设备</span>' : (ex.deviceMode === "multi" ? '<span class="qs-tag">允许多端</span>' : ""),
    ex.disableCopy ? '<span class="qs-tag qs-tag--warn">禁复制</span>' : "",
    ex.maxTabSwitches > 0 ? `<span class="qs-tag">限切屏 ${ex.maxTabSwitches} 次</span>` : "",
    ex.maxAttempts > 0 ? `<span class="qs-tag qs-tag--warn">限考 ${ex.maxAttempts} 次</span>` : "",
    targetLabels.length ? `<span class="qs-tag qs-tag--ok">限范围：${escapeHtml(targetLabels.join(" / "))}</span>` : ""
  ].filter(Boolean).join("");
};

const renderExamItemHtml = (ex, isAdmin, viewMode) => {
  const st = getExamStatus(ex);
  const locked = ex.hasAccessCode ?? Boolean(ex.accessCode);
  const canManage = Boolean(ex.canManage ?? isAdmin);
  const windowText = formatExamWindow(ex);
  const tagsHtml = buildExamTagsHtml(ex, windowText);
  const enterCls = st.key === "live" ? "qs-btn--primary" : "qs-btn--secondary";
  const enterText = st.key === "ended" ? "查看考场" : "进入考场";
  const bankPrefix = ex.bankName ? `${escapeHtml(ex.bankName)} · ` : "";
  const specText = `${bankPrefix}${ex.questionCount} 题 · ${ex.durationMinutes} 分钟 · 满分 ${ex.totalScore || 100}（及格 ${ex.passScore}）· 已交卷 <span class="js-sub-cnt">${ex.submissionCount}</span> 人`;

  if (viewMode === "list") {
    return `
      <div class="ex-list-row is-${st.key}" data-eid="${escapeHtml(ex.id)}">
        <div class="ex-row-main">
          <div class="ex-row-title-line">
            <span class="qs-tag qs-tag--${st.tone}">${st.label}</span>
            ${locked ? `<span class="ex-lock-ico" title="密码考试">${iconSvg("lock", 13)}</span>` : ""}
            <strong class="ex-row-title">${escapeHtml(ex.title)}</strong>
          </div>
          <div class="ex-row-spec">${specText}</div>
          ${tagsHtml ? `<div class="ex-row-tags">${tagsHtml}</div>` : ""}
        </div>
        <div class="ex-row-actions">
          <button type="button" class="qs-btn ${enterCls} qs-btn--sm" data-act="enter">${iconSvg("play", 13)}<span>${enterText}</span></button>
          ${canManage ? '<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" data-act="subs">成绩单 / 阅卷</button>' : ""}
          ${renderExamMoreMenuHtml(ex, canManage)}
        </div>
      </div>
    `;
  }
  return `
    <div class="ex-card is-${st.key}" data-eid="${escapeHtml(ex.id)}">
      <div class="ex-card-body">
        <div class="ex-card-head">
          <h3 class="ex-card-title">${locked ? `<span class="ex-lock-ico" title="密码考试">${iconSvg("lock", 14)}</span>` : ""}<span>${escapeHtml(ex.title)}</span></h3>
          <span class="qs-tag qs-tag--${st.tone}">${st.label}</span>
        </div>
        <div class="ex-card-spec">${specText}</div>
        ${tagsHtml ? `<div class="ex-row-tags">${tagsHtml}</div>` : ""}
      </div>
      <div class="ex-card-foot">
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="qs-btn ${enterCls} qs-btn--sm" data-act="enter">${iconSvg("play", 13)}<span>${enterText}</span></button>
          ${canManage ? '<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" data-act="subs">成绩单 / 阅卷</button>' : ""}
        </div>
        ${renderExamMoreMenuHtml(ex, canManage)}
      </div>
    </div>
  `;
};

export const renderExamsView = async (container, ctx) => {
  cleanupActiveExamRoom();
  const { signal } = mountViewScope("exams");
  const { banks, activeBankId, isAdmin, isOrgManager, isLoggedIn, routeParams = {}, onRequireLogin, onRequireUserLogin } = ctx;
  const canCreate = Boolean(isAdmin || isOrgManager);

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
  try {
    const res = await apiRequest("/api/exams", { signal });
    if (signal.aborted) return;
    exams = res.exams || [];
  } catch (err) {
    if (signal.aborted) return;
    showToast(err.message, "bad");
  }

  let statusFilter = "all";
  let keyword = "";
  let viewMode = storageGet(EXAMS_VIEW_MODE_KEY) === "grid" ? "grid" : "list";

  const counts = { all: exams.length, live: 0, upcoming: 0, ended: 0 };
  exams.forEach((ex) => { counts[getExamStatus(ex).key] += 1; });

  const statusTabs = [
    { key: "all", label: "全部", cnt: counts.all },
    { key: "live", label: "进行中", cnt: counts.live },
    { key: "upcoming", label: "未开始", cnt: counts.upcoming },
    { key: "ended", label: "已结束", cnt: counts.ended }
  ];

  const viewSegHtml = renderSegmentedHtml({
    items: [
      { value: "list", label: "横条", icon: "list" },
      { value: "grid", label: "卡片", icon: "grid" }
    ],
    activeValue: viewMode,
    dataAttr: "ex-view-mode",
    ariaLabel: "切换考试视图"
  });

  const rightActionsHtml = `
    <button type="button" id="ex-my-subs-btn" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("list", 14)}<span>我的成绩单</span></button>
    ${canCreate ? `<button type="button" id="ex-wm-reveal-btn" class="qs-btn qs-btn--ghost qs-btn--sm" title="上传或粘贴任意考场截图（含极小空白截图），自动扫描解码隐藏的账号、主机与时间">${iconSvg("eye", 14)}<span>暗水印扫描</span></button>` : ""}
    ${canCreate ? `<button type="button" id="ex-create-btn" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>发起新考试</span></button>` : ""}
  `;
  const inAdminView = Boolean(routeParams?.admin === "1" && (isAdmin || canCreate));
  const headHtml = inAdminView
    ? `<div class="learn-pane-heading"><h2 class="learn-pane-title">考试管理</h2></div><div class="learn-top-right">${rightActionsHtml}</div>`
    : renderLearningTopHeadHtml({ activeKey: "myExams", rightHtml: rightActionsHtml, navSlotId: "ex-learn-hub-slot" });
  const subbarHtml = `
    <div class="learn-subbar">
      <div class="ex-toolbar">
        <div class="ex-tb-left">
          <div class="banks-cat-tabs" role="tablist" aria-label="按考试状态筛选">
            ${statusTabs.map((t) => `
              <button type="button" class="banks-cat-tab ${statusFilter === t.key ? "is-active" : ""}" role="tab" aria-selected="${statusFilter === t.key ? "true" : "false"}" data-ex-status="${t.key}">
                ${t.label}${t.cnt > 0 ? `<span class="ex-tab-cnt">${t.cnt}</span>` : ""}
              </button>
            `).join("")}
          </div>
        </div>
        <div class="ex-tb-right">
          <input id="ex-kw" class="banks-filter-input" type="search" placeholder="搜索考试名称或题库...">
          ${viewSegHtml}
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
  if (!inAdminView) void hydrateLearningRailCounts(container, signal);

  const renderExamList = () => {
    const bodyEl = container.querySelector("#ex-list-body");
    if (!bodyEl) return;
    const kw = keyword.trim().toLowerCase();
    const visible = exams.filter((ex) => {
      if (statusFilter !== "all" && getExamStatus(ex).key !== statusFilter) return false;
      if (kw && !`${ex.title} ${ex.bankName || ""}`.toLowerCase().includes(kw)) return false;
      return true;
    });
    if (!visible.length) {
      bodyEl.innerHTML = renderEmptyStateHtml({
        icon: "clock",
        title: exams.length ? "当前筛选下暂无考试" : "暂无在线考试",
        desc: exams.length ? "可切换顶部状态页签或清空搜索词查看全部场次。" : "管理员可发起在线考试，支持按题型配分、定向班级、限时窗口、防切屏与按题批量阅卷。",
        actionHtml: !exams.length && canCreate ? '<button type="button" id="ex-empty-create" class="qs-btn qs-btn--primary qs-btn--sm">+ 发起新考试</button>' : ""
      });
      return;
    }
    bodyEl.innerHTML = viewMode === "list"
      ? `<div class="ex-list-stack">${visible.map((ex) => renderExamItemHtml(ex, isAdmin, "list")).join("")}</div>`
      : `<div class="cards-grid">${visible.map((ex) => renderExamItemHtml(ex, isAdmin, "grid")).join("")}</div>`;
  };

  renderExamList();
  const modal = container.querySelector("#ex-modal");
  if (routeParams.openMySubs && isLoggedIn) openMySubmissionsModal(modal).catch((err) => showToast(err.message, "bad"));

  const runExamAction = async (act, eid) => {
    const ex = exams.find((x) => x.id === eid);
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

  container.addEventListener("click", (e) => {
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
    const modeBtn = e.target.closest("button[data-ex-view-mode]");
    if (modeBtn) {
      viewMode = modeBtn.dataset.exViewMode === "grid" ? "grid" : "list";
      storageSet(EXAMS_VIEW_MODE_KEY, viewMode);
      container.querySelectorAll("button[data-ex-view-mode]").forEach((b) => {
        const on = b.dataset.exViewMode === viewMode;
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
      if (eid) runExamAction(actBtn.dataset.act, eid);
    }
  }, { signal });
};
