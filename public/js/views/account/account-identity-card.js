/**
 * 个人中心 → 资料与偏好：账号 ID 一键复制、学号/工号绑定、万能邀请码接入与定向管理邀请确认卡片。
 */
import { apiRequest, clearApiCache, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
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
      <span class="acct-group-lbl">身份标识与组织接入</span>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>账号唯一 ID</strong>
            <code>${escapeHtml(user.id || "-")}</code>
          </div>
          <span class="muted-text">全站永久唯一身份主键，遇到账号排障、换绑或权限核对时可直接复制发给管理员。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-copy-uid" class="qs-btn qs-btn--ghost qs-btn--sm" data-uid="${escapeHtml(user.id || "")}">复制 ID</button>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>学号 / 工号</strong>
            ${stuNo ? `<code>${escapeHtml(stuNo)}</code><span class="qs-tag qs-tag--ok">已绑定</span>` : '<span class="qs-tag">未绑定</span>'}
          </div>
          <span class="muted-text">${stuNo ? "已与本账号锁定绑定，用于班级花名册核验与成绩对齐；如需修正请联系管理员。" : "自助注册或第三方登录账号可在此补填学校学号/工号（绑定后自动锁定防误改）。"}</span>
        </div>
        <div class="acct-row-ctrl">
          ${canEditStu ? `<button type="button" id="acct-bind-stuno" class="qs-btn qs-btn--secondary qs-btn--sm">${stuNo ? "修改" : "绑定学号"}</button>` : ""}
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>使用邀请码加入班级 / 课程 / 申请管理权限</strong>
          <span class="muted-text">输入万能邀请码即可自助入班或单独加入指定课程；管理权限码与跨班申请需管理员审批生效。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-redeem-invite" class="qs-btn qs-btn--secondary qs-btn--sm">输入邀请码</button>
        </div>
      </div>
      <div id="acct-courses-slot"></div>
      <div id="acct-perm-slot"></div>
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

const renderCoursesSummaryHtml = ({ org = null, inheritedCourses = [], directCourses = [] }) => {
  if (!org && !inheritedCourses.length && !directCourses.length) return "";
  return `
    <div class="auth-bind-list" style="margin-top:10px;">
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
      ` : ""}
      ${directCourses.map((c) => `
        <div class="auth-bind-item">
          <div class="auth-bind-main">
            <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
              <strong>${escapeHtml(c.name)}</strong>
              <span class="qs-tag">独立选修课程</span>
              ${c.alsoInherited ? '<span class="qs-tag qs-tag--ok">同时由班级继承</span>' : ""}
            </div>
            <span class="muted-text">退出课程仅收回入口，历史刷题进度、错题与笔记将完整保留。</span>
          </div>
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-leave-course" data-sid="${escapeHtml(c.id)}" data-name="${escapeHtml(c.name)}">退出课程</button>
        </div>
      `).join("")}
    </div>
  `;
};

export const bindIdentitySection = (container, user, ctx, signal) => {
  const permSlot = container.querySelector("#acct-perm-slot");
  const coursesSlot = container.querySelector("#acct-courses-slot");

  const reloadCourses = async () => {
    if (!coursesSlot) return;
    try {
      const res = await apiRequest("/api/user/courses", { fresh: true });
      if (signal.aborted) return;
      coursesSlot.innerHTML = renderCoursesSummaryHtml(res);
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
      coursesSlot.querySelectorAll(".js-leave-course").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const ok = await openConfirmDialog({
            title: `退出课程「${btn.dataset.name}」`,
            message: "退出后将不再显示该独立选修课程，但已完成的刷题记录、错题与笔记将完整保留。确定退出吗？",
            confirmText: "确认退出课程",
            danger: true
          });
          if (!ok || signal.aborted) return;
          try {
            await apiRequest(`/api/user/courses/${encodeURIComponent(btn.dataset.sid)}`, { method: "DELETE" });
            clearApiCache();
            showToast(`已退出课程「${btn.dataset.name}」`, "ok");
            await ctx.onAuthChanged?.();
            await reloadCourses();
          } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
        }, { signal });
      });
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

  container.querySelector("#acct-copy-uid")?.addEventListener("click", (e) => {
    const uid = e.currentTarget.dataset.uid || "";
    navigator.clipboard?.writeText(uid)
      .then(() => showToast("账号 ID 已复制", "ok"))
      .catch(() => showToast("复制失败，请手动选中复制", "bad"));
  }, { signal });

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
