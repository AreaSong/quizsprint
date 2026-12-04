import { apiRequest, escapeHtml, printQuestionsDocument, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { bindActionMenus, renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { openCreateExamModal, openEditExamModal, openMySubmissionsModal, openSubmissionsModal } from "./exam-modals.js";
import { cleanupActiveExamRoom, renderExamRoom } from "./exam-room-view.js";

const getExamStatus = (ex) => {
  const now = Date.now();
  const start = ex.startTime ? Date.parse(ex.startTime) : NaN;
  const end = ex.endTime ? Date.parse(ex.endTime) : NaN;
  if (!Number.isNaN(start) && now < start) return { label: "未开始", tone: "warn" };
  if (!Number.isNaN(end) && now > end) return { label: "已结束", tone: "bad" };
  return { label: "进行中", tone: "ok" };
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

const renderExamCardHtml = (ex, isAdmin) => {
  const st = getExamStatus(ex);
  const locked = ex.hasAccessCode ?? Boolean(ex.accessCode);
  const targetLabels = Array.isArray(ex.targetOrgLabels) && ex.targetOrgLabels.length
    ? ex.targetOrgLabels
    : (Array.isArray(ex.targetGroups) ? ex.targetGroups : []);
  const canManage = Boolean(ex.canManage ?? isAdmin);
  return `
    <div class="bank-card" data-eid="${escapeHtml(ex.id)}">
      <div>
        <div class="row-gap" style="justify-content:space-between;align-items:flex-start;flex-wrap:nowrap;">
          <h3 style="margin:0;display:flex;align-items:center;gap:6px;min-width:0;">${locked ? `<span style="display:inline-flex;color:var(--warn);" title="密码考试">${iconSvg("lock", 14)}</span>` : ""}<span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(ex.title)}</span></h3>
          <span class="qs-tag qs-tag--${st.tone}">${st.label}</span>
        </div>
        <p class="muted-text" style="margin:8px 0;font-size:0.8125rem;">来源：${escapeHtml(ex.bankName)} · ${ex.questionCount} 题 / ${ex.durationMinutes} 分钟 · 满分 ${ex.totalScore || 100}（及格 ${ex.passScore}）· 已交卷 <span class="js-sub-cnt">${ex.submissionCount}</span> 人</p>
        <div class="row-gap" style="gap:5px;">
          ${ex.disableCopy ? '<span class="qs-tag qs-tag--warn">禁复制</span>' : ""}
          <span class="qs-tag">限切屏 ${ex.maxTabSwitches} 次</span>
          ${ex.maxAttempts > 0 ? `<span class="qs-tag qs-tag--warn">限考 ${ex.maxAttempts} 次</span>` : ""}
          ${ex.startTime || ex.endTime ? '<span class="qs-tag">限时窗口</span>' : ""}
          ${targetLabels.length ? `<span class="qs-tag qs-tag--ok">限范围：${escapeHtml(targetLabels.join(" / "))}</span>` : ""}
        </div>
      </div>
      <div class="row-gap" style="justify-content:space-between;padding-top:8px;border-top:1px solid var(--line);">
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-act="enter">${iconSvg("play", 13)}<span>进入考场</span></button>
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
    const res = await apiRequest("/api/exams");
    if (signal.aborted) return;
    exams = res.exams || [];
  } catch (err) {
    if (signal.aborted) return;
    showToast(err.message, "bad");
  }

  const headHtml = `
    <div>
      <h2 class="qs-pane-title">${iconSvg("clock", 16)}<span>在线考试中心</span><span class="qs-tag">${exams.length} 场</span></h2>
      <div class="muted-text" style="font-size:0.7813rem;margin-top:2px;">服务端会话续考 · 定向班级与限考管控 · 按题批量阅卷与得分率分析</div>
    </div>
    <div class="row-gap" style="gap:6px;">
      <button type="button" id="ex-my-subs-btn" class="qs-btn qs-btn--secondary qs-btn--sm">${iconSvg("list", 14)}<span>我的成绩单</span></button>
      <button type="button" id="ex-create-btn" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>${canCreate ? "发起新考试" : "管理员发考"}</span></button>
    </div>
  `;
  const emptyHtml = renderEmptyStateHtml({
    icon: "clock",
    title: "暂无在线考试",
    desc: "管理员可发起在线考试，支持按题型配分、定向学院/专业/年级/班级、限时窗口、防切屏与按题批量阅卷。",
    actionHtml: canCreate ? '<button type="button" id="ex-empty-create" class="qs-btn qs-btn--primary qs-btn--sm">+ 发起新考试</button>' : ""
  });

  container.innerHTML = `
    ${renderPaneHtml({
      headHtml,
      bodyHtml: exams.length ? `<div class="cards-grid">${exams.map((ex) => renderExamCardHtml(ex, isAdmin)).join("")}</div>` : emptyHtml
    })}
    <div id="ex-modal" class="modal-backdrop" hidden></div>
  `;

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
    if (act === "edit" && ex) return openEditExamModal(modal, { exam: ex, onUpdated: () => renderExamsView(container, ctx) });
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
          onUpdated: (nextCnt) => {
            if (typeof nextCnt === "number") {
              ex.submissionCount = nextCnt;
              const cntEl = container.querySelector(`.bank-card[data-eid="${CSS.escape(eid)}"] .js-sub-cnt`);
              if (cntEl) cntEl.textContent = String(nextCnt);
            }
          }
        });
      } catch (err) { showToast(err.message, "bad"); }
    }
  };

  bindActionMenus(container, { signal, onSelect: ({ value, itemEl }) => { if (itemEl?.dataset.eid) runExamAction(value, itemEl.dataset.eid); } });

  container.addEventListener("click", (e) => {
    if (e.target.closest("#ex-empty-create") || e.target.closest("#ex-create-btn")) {
      if (!canCreate) return onRequireLogin();
      if (!banks.length) return showToast("请先创建题库", "bad");
      return openCreateExamModal(modal, { banks, activeBankId, onCreated: () => renderExamsView(container, ctx) });
    }
    if (e.target.closest("#ex-my-subs-btn")) {
      if (!isLoggedIn) { showToast("请先登录账号后再查看个人成绩单", "bad"); return onRequireUserLogin(); }
      return openMySubmissionsModal(modal).catch((err) => showToast(err.message, "bad"));
    }
    const actBtn = e.target.closest("button[data-act]");
    if (actBtn) {
      const eid = actBtn.closest(".bank-card")?.dataset.eid;
      if (eid) runExamAction(actBtn.dataset.act, eid);
    }
  }, { signal });
};
