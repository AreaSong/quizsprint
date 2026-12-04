import { apiRequest, escapeHtml, printQuestionsDocument, showToast } from "../api.js";
import { openConfirmDialog } from "../dialog.js";
import { iconSvg } from "../icons.js";
import { openCreateExamModal, openEditExamModal, openMySubmissionsModal, openSubmissionsModal } from "./exam-modals.js";
import { cleanupActiveExamRoom, renderExamRoom } from "./exam-room-view.js";

const getExamStatus = (ex) => {
  const now = Date.now();
  const start = ex.startTime ? Date.parse(ex.startTime) : NaN;
  const end = ex.endTime ? Date.parse(ex.endTime) : NaN;
  if (!Number.isNaN(start) && now < start) return { label: "未开始", cls: "warn" };
  if (!Number.isNaN(end) && now > end) return { label: "已结束", cls: "bad" };
  return { label: "进行中", cls: "ok" };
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
        <div class="row-gap" style="justify-content:space-between;align-items:flex-start;">
          <h3 style="margin:0;display:flex;align-items:center;gap:6px;">${locked ? `<span style="display:inline-flex;color:var(--warn);" title="密码考试">${iconSvg("lock", 14)}</span>` : ""}${escapeHtml(ex.title)}</h3>
          <span class="badge ${st.cls}">${st.label}</span>
        </div>
        <p class="muted-text" style="margin:8px 0;">来源：${escapeHtml(ex.bankName)} · ${ex.questionCount} 题 / ${ex.durationMinutes} 分钟 · 满分 ${ex.totalScore || 100}（及格 ${ex.passScore}）· 已交卷 <span class="js-sub-cnt">${ex.submissionCount}</span> 人</p>
        <div class="row-gap">
          ${ex.disableCopy ? '<span class="badge warn">禁复制</span>' : ""}
          <span class="badge">限切屏 ${ex.maxTabSwitches} 次</span>
          ${ex.maxAttempts > 0 ? `<span class="badge warn">限考 ${ex.maxAttempts} 次</span>` : ""}
          ${ex.startTime || ex.endTime ? '<span class="badge">限时窗口</span>' : ""}
          ${targetLabels.length ? `<span class="badge ok">限范围：${escapeHtml(targetLabels.join(" / "))}</span>` : ""}
        </div>
      </div>
      <div class="row-gap">
        <button class="btn primary tiny" data-act="enter">进入考场</button>
        <button class="btn ghost tiny" data-act="copy">复制链接</button>
        ${canManage ? `
          <button class="btn ghost tiny" data-act="edit">编辑</button>
          <button class="btn ghost tiny" data-act="dup">复制</button>
          <button class="btn ghost tiny" data-act="print">打印试卷</button>
          <button class="btn ghost tiny" data-act="subs">成绩单/阅卷</button>
          <button class="btn danger tiny" data-act="del">删除</button>
        ` : ""}
      </div>
    </div>
  `;
};

const renderEmptyExamsHtml = (canCreate) => `
  <div class="empty-state">
    <div class="empty-state-icon">${iconSvg("clock", 22)}</div>
    <strong style="font-size:0.9375rem;">暂无在线考试</strong>
    <p class="muted-text" style="margin:0;">管理员可发起在线考试，支持按题型配分、定向学院/专业/年级/班级、限时窗口、防切屏与按题批量阅卷。</p>
    ${canCreate ? '<button type="button" id="ex-empty-create" class="btn primary tiny" style="margin-top:4px;">+ 发起新考试</button>' : ""}
  </div>
`;

export const renderExamsView = async (container, ctx) => {
  cleanupActiveExamRoom();
  const { banks, activeBankId, isAdmin, isOrgManager, isLoggedIn, routeParams = {}, onRequireLogin, onRequireUserLogin } = ctx;
  const canCreate = Boolean(isAdmin || isOrgManager);

  if (routeParams.examId) {
    if (!isLoggedIn) {
      container.innerHTML = `
        <div class="panel" style="max-width:500px;margin:28px auto;text-align:center;">
          <h2 style="margin-top:0;">请先登录账号</h2>
          <p class="muted-text">参加在线考试需要登录后记录成绩与防作弊状态。</p>
          <button id="ex-go-login" class="btn primary">立即登录</button>
        </div>
      `;
      container.querySelector("#ex-go-login")?.addEventListener("click", onRequireUserLogin);
      return;
    }
    return renderExamRoom(container, routeParams.examId, "", ctx);
  }
  ctx.setFocusMode?.(false);

  let exams = [];
  try {
    const res = await apiRequest("/api/exams");
    exams = res.exams || [];
  } catch (err) {
    showToast(err.message, "bad");
  }

  container.innerHTML = `
    <div class="panel view-frame">
      <div class="view-head">
        <div class="row-gap" style="justify-content:space-between;">
          <div>
            <h2 style="margin:0;">在线考试中心</h2>
            <span class="muted-text">服务端会话续考 · 按题型或固定组卷 · 定向班级与限考管控 · 按题阅卷与得分率分析</span>
          </div>
          <div class="row-gap">
            <button id="ex-my-subs-btn" class="btn ghost">${iconSvg("list", 15)}<span>我的成绩单</span></button>
            <button id="ex-create-btn" class="btn primary">${canCreate ? "+ 发起新考试" : "管理员发考"}</button>
          </div>
        </div>
      </div>
      <div class="view-scroll" style="margin-top:14px;">
        ${exams.length ? `<div class="cards-grid">${exams.map((ex) => renderExamCardHtml(ex, isAdmin)).join("")}</div>` : renderEmptyExamsHtml(canCreate)}
      </div>
    </div>
    <div id="ex-modal" class="modal-backdrop" hidden></div>
  `;

  const modal = container.querySelector("#ex-modal");
  container.querySelector("#ex-empty-create")?.addEventListener("click", () => container.querySelector("#ex-create-btn")?.click());

  if (routeParams.openMySubs && isLoggedIn) {
    openMySubmissionsModal(modal).catch((err) => showToast(err.message, "bad"));
  }

  container.querySelector("#ex-my-subs-btn").addEventListener("click", async () => {
    if (!isLoggedIn) {
      showToast("请先登录账号后再查看个人成绩单", "bad");
      return onRequireUserLogin();
    }
    try { await openMySubmissionsModal(modal); } catch (err) { showToast(err.message, "bad"); }
  });

  container.querySelector("#ex-create-btn").addEventListener("click", () => {
    if (!canCreate) return onRequireLogin();
    if (!banks.length) return showToast("请先创建题库", "bad");
    openCreateExamModal(modal, { banks, activeBankId, onCreated: () => renderExamsView(container, ctx) });
  });

  container.querySelectorAll(".bank-card").forEach((card) => {
    const eid = card.dataset.eid;
    const ex = exams.find((x) => x.id === eid);
    card.addEventListener("click", async (e) => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const act = btn.dataset.act;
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
        try {
          await apiRequest(`/api/exams/${encodeURIComponent(eid)}`, { method: "DELETE" });
          showToast("已删除", "ok");
          renderExamsView(container, ctx);
        } catch (err) { showToast(err.message, "bad"); }
        return;
      }
      if (act === "edit" && ex) return openEditExamModal(modal, { exam: ex, onUpdated: () => renderExamsView(container, ctx) });
      if (act === "dup" && ex) {
        if (!(await openConfirmDialog({ title: "复制考试", message: `确定复制「${ex.title}」生成一场新考试吗？（含相同试题与规则，不含历史成绩）`, confirmText: "确认复制" }))) return;
        try {
          await apiRequest(`/api/exams/${encodeURIComponent(eid)}/duplicate`, { method: "POST" });
          showToast("已复制新考试场次", "ok");
          renderExamsView(container, ctx);
        } catch (err) { showToast(err.message, "bad"); }
        return;
      }
      if (act === "subs") {
        try {
          await openSubmissionsModal(modal, {
            exam: ex,
            onUpdated: (nextCnt) => {
              if (typeof nextCnt === "number") {
                ex.submissionCount = nextCnt;
                const cntEl = card.querySelector(".js-sub-cnt");
                if (cntEl) cntEl.textContent = String(nextCnt);
              }
            }
          });
        } catch (err) { showToast(err.message, "bad"); }
      }
    });
  });
};
