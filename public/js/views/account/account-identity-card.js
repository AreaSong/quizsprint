/**
 * 个人中心 → 资料与偏好：账号 ID 一键复制、学号/工号绑定、万能邀请码接入与定向管理邀请确认卡片。
 */
import { apiRequest, clearApiCache, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { openConfirmDialog, openFormDialog } from "../../ui/index.js";

const STATUS_TAG = {
  pending: ['<span class="qs-tag qs-tag--warn">待审批</span>'],
  approved: ['<span class="qs-tag qs-tag--ok">已通过</span>'],
  rejected: ['<span class="qs-tag qs-tag--bad">已驳回</span>'],
  cancelled: ['<span class="qs-tag">已撤回</span>']
};

export const renderIdentitySectionHtml = (user, ctx = {}) => {
  const stuNo = String(user?.studentNo || "").trim();
  const canEditStu = Boolean(!stuNo || ctx.isAdmin);
  return `
    <div class="acct-section" id="acct-identity-section">
      <span class="acct-group-lbl">${iconSvg("user", 14)}<span>身份与邀请码</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>加入班级 / 课程</strong>
          <span class="muted-text">凭邀请码加入班级、单独选修课程，或申请组织管理权限。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-redeem-invite" class="qs-btn qs-btn--secondary qs-btn--sm">输入邀请码</button>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>学号 / 工号</strong>
            ${stuNo ? `<code>${escapeHtml(stuNo)}</code>` : '<span class="qs-tag">未绑定</span>'}
          </div>
          <span class="muted-text">${stuNo ? (ctx.isAdmin ? "用于校内成绩核验与花名册匹配（管理员可直接修正）。" : "已绑定并锁定，用于校内考试成绩核验与花名册匹配。") : "选填；仅在需要参与校内成绩核验或花名册匹配时填写。"}</span>
        </div>
        <div class="acct-row-ctrl">
          ${canEditStu ? `<button type="button" id="acct-bind-stuno" class="qs-btn qs-btn--secondary qs-btn--sm">${stuNo ? "修改" : "绑定"}</button>` : '<span class="qs-tag qs-tag--ok">已锁定</span>'}
        </div>
      </div>
      <div id="acct-perm-slot"></div>
    </div>
    <div class="acct-section" id="acct-org-section">
      <span class="acct-group-lbl">${iconSvg("book", 14)}<span>班级与课程归属</span></span>
      <div id="acct-courses-slot"><div class="muted-text" style="padding:14px 18px;font-size:0.8rem;">正在读取班级与课程归属...</div></div>
    </div>
  `;
};

const renderPermissionItemsHtml = ({ incomingInvites = [], myApplications = [] }) => {
  const parts = [];
  if (incomingInvites.length) {
    parts.push(`
      <div class="auth-bind-list" style="margin-top:10px;">
        ${incomingInvites.map((item) => `
          <div class="auth-bind-item">
            <div class="auth-bind-main">
              <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                <span class="qs-tag qs-tag--warn">待你确认 · 管理权限邀请</span>
                <strong>${escapeHtml(item.orgPath || item.orgName || item.orgId)}</strong>
              </div>
              <span class="muted-text">邀请人：${escapeHtml(item.requester?.nickname || item.requester?.username || "管理员")}${item.note ? ` · 留言：${escapeHtml(item.note)}` : ""} · ${escapeHtml((formatShanghaiDateTime(item.createdAt) || "").slice(0, 16))}</span>
            </div>
            <div class="row-gap" style="gap:6px;">
              <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-perm-accept" data-id="${escapeHtml(item.id)}" data-org="${escapeHtml(item.orgPath || item.orgName)}">同意接受</button>
              <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-perm-reject" data-id="${escapeHtml(item.id)}" data-org="${escapeHtml(item.orgPath || item.orgName)}">拒绝</button>
            </div>
          </div>
        `).join("")}
      </div>
    `);
  }
  if (myApplications.length) {
    parts.push(`
      <div class="auth-bind-list" style="margin-top:10px;">
        ${myApplications.slice(0, 5).map((item) => `
          <div class="auth-bind-item">
            <div class="auth-bind-main">
              <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
                ${(STATUS_TAG[item.status] || STATUS_TAG.pending)[0]}
                <strong>${escapeHtml(item.grantRole === "org_manager" ? "申请组织管理权限" : "申请加入班级")} · ${escapeHtml(item.orgPath || item.orgName || item.orgId)}</strong>
              </div>
              <span class="muted-text">提交于 ${escapeHtml((formatShanghaiDateTime(item.createdAt) || "").slice(0, 16))}${item.reviewNote ? ` · 审批说明：${escapeHtml(item.reviewNote)}` : ""}</span>
            </div>
          </div>
        `).join("")}
      </div>
    `);
  }
  return parts.join("");
};

const renderCoursesSummaryHtml = ({ org = null, inheritedCourses = [], directCourses = [] }, ctx = {}) => `
  <div class="auth-bind-list">
    ${org ? `
      <div class="auth-bind-item">
        <div class="auth-bind-main">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>当前所在组织 / 班级</strong>
            <span class="qs-tag qs-tag--ok">${escapeHtml(org.pathLabel || org.name)}</span>
          </div>
          <span class="muted-text">${inheritedCourses.length ? `已自动继承 ${inheritedCourses.length} 门班级课程：${inheritedCourses.map((c) => escapeHtml(c.name)).join("、")}` : "当前班级未绑定专属课程包（全站公共课程正常可见）"}</span>
        </div>
        <button type="button" id="acct-leave-org" class="qs-btn qs-btn--danger-ghost qs-btn--sm">退出班级</button>
      </div>
    ` : `
      <div class="auth-bind-item">
        <div class="auth-bind-main">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>当前所在组织 / 班级</strong>
            <span class="qs-tag">${ctx.isAdmin ? "全站超级管理员" : "暂未加入班级"}</span>
          </div>
          <span class="muted-text">${ctx.isAdmin ? "拥有全站课程、考务、组织架构与系统运维管理权限。" : "凭班级邀请码加入后可自动继承班级专属课程包并参与班级考场。"}</span>
        </div>
        ${ctx.isAdmin ? '<button type="button" id="acct-go-admin" class="qs-btn qs-btn--ghost qs-btn--sm">前往后台 →</button>' : '<button type="button" id="acct-join-org-shortcut" class="qs-btn qs-btn--secondary qs-btn--sm">加入班级</button>'}
      </div>
    `}
    ${directCourses.length ? `
      <div class="auth-bind-item">
        <div class="auth-bind-main">
          <strong>已自选加入 ${directCourses.length} 门课程</strong>
          <span class="muted-text">课程进度查看、继续刷题与退课已统一收归至「我的学习 → 我的课程」。</span>
        </div>
        <button type="button" id="acct-go-my-courses" class="qs-btn qs-btn--ghost qs-btn--sm">去我的学习管理 →</button>
      </div>
    ` : `
      <div class="auth-bind-item">
        <div class="auth-bind-main">
          <strong>自选课程</strong>
          <span class="muted-text">尚未自选公开课程，可前往题库广场按学院与专业自由加入。</span>
        </div>
        <button type="button" id="acct-go-banks" class="qs-btn qs-btn--ghost qs-btn--sm">逛题库广场 →</button>
      </div>
    `}
  </div>
`;

export const bindIdentitySection = (container, user, ctx, signal) => {
  const permSlot = container.querySelector("#acct-perm-slot");
  const coursesSlot = container.querySelector("#acct-courses-slot");

  const reloadCourses = async () => {
    if (!coursesSlot) return;
    try {
      const res = await apiRequest("/api/user/courses", { fresh: true });
      if (signal.aborted) return;
      coursesSlot.innerHTML = renderCoursesSummaryHtml(res, ctx);
      coursesSlot.querySelector("#acct-go-admin")?.addEventListener("click", () => ctx.onNavigate?.("manage", {}), { signal });
      coursesSlot.querySelector("#acct-join-org-shortcut")?.addEventListener("click", () => container.querySelector("#acct-redeem-invite")?.click(), { signal });
      coursesSlot.querySelector("#acct-leave-org")?.addEventListener("click", async () => {
        const ok = await openConfirmDialog({
          title: "退出当前班级",
          message: "退出后将收回通过该班级继承的全部专属课程入口，但你的历史刷题进度、错题、笔记与个人独立选修课程将完整保留。确定退出吗？",
          confirmText: "确认退出班级",
          danger: true
        });
        if (!ok || signal.aborted) return;
        try {
          await apiRequest("/api/user/org/leave", { method: "POST", body: "{}" });
          clearApiCache();
          showToast("已退出班级，历史刷题记录已完整保留", "ok");
          await ctx.onAuthChanged?.();
          await reloadCourses();
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });
      coursesSlot.querySelector("#acct-go-my-courses")?.addEventListener("click", () => {
        ctx.onNavigate?.("learning", { tab: "courses" });
      }, { signal });
      coursesSlot.querySelector("#acct-go-banks")?.addEventListener("click", () => {
        ctx.onNavigate?.("banks", {});
      }, { signal });
    } catch { /* ignore */ }
  };

  const reloadPerms = async () => {
    if (!permSlot) return;
    try {
      const res = await apiRequest("/api/user/permission-requests", { fresh: true });
      if (signal.aborted) return;
      permSlot.innerHTML = renderPermissionItemsHtml(res);
      permSlot.querySelectorAll(".js-perm-accept").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const ok = await openConfirmDialog({
            title: "确认接受组织管理权限",
            message: `确定同意担任「${btn.dataset.org}」的组织管理员吗？同意后立即生效。`,
            confirmText: "同意并生效"
          });
          if (!ok || signal.aborted) return;
          try {
            await apiRequest(`/api/user/permission-requests/${encodeURIComponent(btn.dataset.id)}/respond`, {
              method: "POST", body: JSON.stringify({ accept: true })
            });
            clearApiCache();
            showToast("已同意管理邀请，权限已生效", "ok");
            await ctx.onAuthChanged?.();
            await reloadPerms();
          } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
        }, { signal });
      });
      permSlot.querySelectorAll(".js-perm-reject").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const ok = await openConfirmDialog({
            title: "拒绝管理权限邀请",
            message: `确定拒绝担任「${btn.dataset.org}」的组织管理员吗？`,
            confirmText: "确认拒绝",
            danger: true
          });
          if (!ok || signal.aborted) return;
          try {
            await apiRequest(`/api/user/permission-requests/${encodeURIComponent(btn.dataset.id)}/respond`, {
              method: "POST", body: JSON.stringify({ accept: false })
            });
            showToast("已拒绝该管理邀请", "ok");
            await reloadPerms();
          } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
        }, { signal });
      });
    } catch { /* ignore */ }
  };

  container.querySelector("#acct-bind-stuno")?.addEventListener("click", async () => {
    const form = await openFormDialog({
      title: user.studentNo ? "修改学号 / 工号" : "绑定学号 / 工号",
      description: user.studentNo ? "管理员可覆盖修正学号/工号（留空则清除）：" : "请输入你的真实学号或工号（3-32 位字母/数字，绑定后将锁定以防误改）：",
      fields: [{ name: "studentNo", label: "学号 / 工号", value: user.studentNo || "", placeholder: "如 20240101", required: !ctx.isAdmin }],
      submitText: "确认保存"
    });
    if (!form || signal.aborted) return;
    try {
      await apiRequest("/api/user/student-no", { method: "POST", body: JSON.stringify({ studentNo: form.studentNo }) });
      clearApiCache();
      showToast("学号/工号已保存", "ok");
      await ctx.onAuthChanged?.();
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });

  container.querySelector("#acct-redeem-invite")?.addEventListener("click", async () => {
    const form = await openFormDialog({
      title: "使用万能邀请码",
      description: "输入班级或管理权限邀请码：普通入班码即时生效（跨班/管理权限码将提交管理员审批）。",
      fields: [
        { name: "code", label: "邀请码", placeholder: "输入管理员提供的邀请码", required: true },
        { name: "note", label: "申请备注（可选，申请管理权限时建议注明姓名与身份）", placeholder: "如：王老师 · 计算机学院" }
      ],
      submitText: "提交验证"
    });
    if (!form?.code || signal.aborted) return;
    try {
      const res = await apiRequest("/api/user/invites/redeem", {
        method: "POST",
        body: JSON.stringify({ code: form.code.trim(), note: form.note?.trim() || "" })
      });
      clearApiCache();
      showToast(res.msg || "邀请码已提交", "ok");
      await ctx.onAuthChanged?.();
      await Promise.all([reloadPerms(), reloadCourses()]);
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });

  return Promise.all([reloadPerms(), reloadCourses()]);
};
