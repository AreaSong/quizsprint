import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime, formatShanghaiIso, shanghaiWallToIso } from "../../core/shanghai-time.js";
import { attachSearchSuggest, buildOrgSelectOptionsHtml, fetchOrgsTree, iconSvg, openConfirmDialog, openFormDialog, renderIconBtnHtml, renderSegmentedHtml } from "../../ui/index.js";
import { mountInviteApprovalsCard } from "./invite-approvals-card.js";
import { buildInviteSuggestItems } from "./security-search-helpers.js";

const isInviteActive = (inv) => Boolean(inv.enabled && !inv.expired && !inv.exhausted);

const buildUsageCellHtml = (inv) => {
  const used = Number(inv.usedCount || 0);
  const max = Number(inv.maxUses || 0);
  if (max <= 0) return `<span>${used} / 不限</span>`;
  const pct = Math.min(100, Math.round((used / max) * 100));
  const tone = pct >= 100 ? "is-bad" : (pct >= 80 ? "is-warn" : "");
  return `
    <div class="inv-usage">
      <div class="inv-usage-txt"><span>${used} / ${max}</span><span class="muted-text">${pct}%</span></div>
      <div class="inv-usage-bar"><span class="inv-usage-fill ${tone}" style="width:${pct}%"></span></div>
    </div>
  `;
};

const renderInviteRowsHtml = (invites, totalAll) => {
  if (!invites.length) {
    return `
      <tr class="inv-empty-row"><td colspan="6" style="padding:28px 16px;">
        <div class="inv-empty">
          <span class="inv-empty-ico">${iconSvg("key", 18)}</span>
          <strong>${totalAll ? "没有匹配的邀请码" : "暂无班级注册邀请码"}</strong>
          <span class="muted-text" style="font-size:0.78rem;">${totalAll ? "可调整上方筛选或关键词查看全部邀请码" : "在上方填写或留空随机生成邀请码，即可发群让学员扫码/填码自动进班"}</span>
        </div>
      </td></tr>
    `;
  }
  return invites.map((inv) => {
    const statusBadge = !inv.enabled
      ? '<span class="qs-tag qs-tag--bad">已停用</span>'
      : inv.expired
        ? '<span class="qs-tag qs-tag--warn">已过期</span>'
        : inv.exhausted
          ? '<span class="qs-tag qs-tag--warn">已用完</span>'
          : '<span class="qs-tag qs-tag--ok">生效中</span>';
    return `
      <tr class="${isInviteActive(inv) ? "" : "inv-row-muted"}">
        <td data-label="邀请码">
          <div class="row-gap" style="gap:5px;">
            <code>${escapeHtml(inv.code)}</code>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-inv-copy" data-code="${escapeHtml(inv.code)}" style="padding:0 6px;height:24px;">复制码</button>
          </div>
        </td>
        <td data-label="自动绑定组织/班级">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            ${inv.orgPath || inv.groupName ? `<span class="qs-tag">${escapeHtml(inv.orgPath || inv.groupName)}</span>` : '<span class="muted-text">不绑班</span>'}
            ${inv.subjectIds?.length ? `<span class="qs-tag qs-tag--ok" title="附带 ${inv.subjectIds.length} 门独立选修课程">课程 ×${inv.subjectIds.length}</span>` : ""}
            ${inv.grantRole === "org_manager" ? '<span class="qs-tag qs-tag--warn" title="填写此码将提交管理权限审批单，须管理员批准后生效">管理权限·需审批</span>' : (inv.requireApproval ? '<span class="qs-tag">需审批</span>' : "")}
          </div>
        </td>
        <td data-label="已用 / 上限">${buildUsageCellHtml(inv)}</td>
        <td data-label="状态与有效期">
          ${statusBadge}
          <div class="dev-meta-line">${inv.expiresAt ? `截止 ${escapeHtml(formatShanghaiDateTime(inv.expiresAt))}` : "长期有效"}</div>
        </td>
        <td data-label="备注" class="muted-text">${escapeHtml(inv.note || "-")}</td>
        <td data-label="操作">
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-inv-share" data-id="${escapeHtml(inv.id)}" title="复制含网址、班级、邀请码与有效期的发群文案">发群文案</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-inv-toggle" data-id="${escapeHtml(inv.id)}" data-next="${inv.enabled ? "0" : "1"}">${inv.enabled ? "停用" : "启用"}</button>
            <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-inv-del" data-id="${escapeHtml(inv.id)}">删除</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
};

const buildRegNoticeHtml = (savedMode) => {
  if (savedMode === "closed") {
    return `
      <div class="inv-gate-notice is-warn">
        <span>当前公网注册已关闭（仅管理员开号），下方班级邀请码暂不对访客生效。</span>
        <button type="button" id="reg-quick-invite" class="qs-btn qs-btn--secondary qs-btn--sm">切为凭邀请码注册</button>
      </div>
    `;
  }
  if (savedMode === "open") {
    return `<div class="inv-gate-notice">当前为「开放注册」，访客无需邀请码即可自主注册；如需强制凭码自动入班，请切换并保存为「凭邀请码」。</div>`;
  }
  return "";
};

const buildRegGateCardHtml = (regPolicy) => {
  const mode = regPolicy?.mode || "open";
  return `
    <div class="sec-bar-card" style="margin-bottom:10px;">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div>
          <strong>公网注册门禁</strong>
          <span class="muted-text" style="font-size:0.75rem;margin-left:8px;">控制访客是否可自主注册学员账号（与下方班级多邀请码协同生效）</span>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;gap:6px;">
          ${renderSegmentedHtml({
            items: [{ value: "open", label: "开放注册" }, { value: "invite", label: "凭邀请码" }, { value: "closed", label: "仅管理员开号" }],
            activeValue: mode, dataAttr: "mode", btnClass: "js-reg-mode", ariaLabel: "公网注册策略"
          })}
          <span id="reg-invite-wrap" class="row-gap" style="gap:4px;" ${mode === "invite" ? "" : "hidden"}>
            <input id="reg-invite-code" value="${escapeHtml(regPolicy?.inviteCode || "")}" placeholder="通用主码（可选）" title="留空则仅凭下方班级邀请码注册" style="width:146px;height:30px;padding:0 8px;font-size:0.8125rem;">
            ${renderIconBtnHtml({ id: "reg-copy-invite", icon: "copy", iconSize: 13, title: "复制通用主码" })}
            <button type="button" id="reg-gen-invite" class="qs-btn qs-btn--ghost qs-btn--sm">随机</button>
          </span>
          <button type="button" id="reg-save-btn" class="qs-btn qs-btn--secondary qs-btn--sm">已生效</button>
        </div>
      </div>
      <div id="reg-gate-notice">${buildRegNoticeHtml(mode)}</div>
    </div>
  `;
};

const buildShareText = (inv) => {
  const origin = `${location.origin}${location.pathname}`;
  const orgText = inv.orgPath || inv.groupName;
  const lines = [
    `【${document.getElementById("site-brand-name")?.textContent?.trim() || "QuizSprint"} 注册邀请】`,
    `访问地址：${origin}`,
    `注册邀请码：${inv.code}`,
    ...(orgText ? [`自动加入组织：${orgText}`] : []),
    ...(inv.expiresAt ? [`有效期至：${formatShanghaiDateTime(inv.expiresAt)}`] : []),
    `请点击右上角「账号登录 → 注册学员账号」并填写邀请码完成注册。`
  ];
  return lines.join("\n");
};

/** 挂载管理后台「注册门禁与多邀请码」面板（含门禁联动提示、快捷有效期、发群话术、用量条与筛选） */
export const mountSecurityInvitesPanel = async (host, { isSuperAdmin = false, regPolicy = null, preloadedUnits = null, onRegPolicyChanged, signal } = {}) => {
  if (!host) return;
  const [orgRes, fetchedReg, subRes] = await Promise.all([
    Array.isArray(preloadedUnits)
      ? Promise.resolve({ units: preloadedUnits, isSuperAdmin })
      : fetchOrgsTree({ admin: true, fresh: true }),
    (isSuperAdmin && !regPolicy) ? apiRequest("/api/admin/registration", { signal }).catch(() => null) : Promise.resolve(null),
    apiRequest("/api/subjects", { fresh: true, signal }).catch(() => ({ subjects: [] }))
  ]);
  if (signal?.aborted) return;
  const orgUnits = orgRes.units || [];
  const allSubjects = subRes?.subjects || [];
  let pickedSubjectIds = [];
  const isSuper = Boolean(isSuperAdmin || orgRes.isSuperAdmin);
  let curRegPolicy = regPolicy || (fetchedReg ? { mode: fetchedReg.mode || "open", inviteCode: fetchedReg.inviteCode || "" } : { mode: "open", inviteCode: "" });
  let selectedMode = curRegPolicy.mode || "open";
  let allInvites = [];
  let filterStatus = "all"; // all | active | inactive

  host.innerHTML = `
    ${isSuper ? buildRegGateCardHtml(curRegPolicy) : ""}
    <div id="inv-approvals-slot"></div>
    <div class="ll-toolbar">
      <div id="inv-stats" class="row-gap" style="gap:5px;flex-wrap:wrap;"></div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <input id="inv-kw" type="search" placeholder="筛选邀请码 / 绑定班级 / 备注…" style="min-width:210px;height:30px;font-size:0.8125rem;">
        <button type="button" id="inv-refresh" class="qs-btn qs-btn--ghost qs-btn--sm">刷新</button>
        <button type="button" id="inv-toggle-create" class="qs-btn qs-btn--primary qs-btn--sm" aria-expanded="false">${iconSvg("plus", 14)}<span>新建邀请码</span></button>
      </div>
    </div>
    <form id="inv-create-form" class="sec-bar-card stack-form" style="margin-bottom:10px;gap:8px;" novalidate hidden>
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
        <div>
          <strong>新建万能邀请码</strong>
          <span class="muted-text" style="font-size:0.75rem;margin-left:8px;">支持新老账号入班或申请组织管理权限（管理权限强制走管理员审批生效）</span>
        </div>
        <div class="row-gap" style="gap:6px;">
          <button type="button" id="inv-close-create" class="qs-btn qs-btn--ghost qs-btn--sm">收起</button>
          <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">${iconSvg("plus", 14)}<span>生成邀请码</span></button>
        </div>
      </div>
      <div class="row-gap" style="flex-wrap:wrap;align-items:flex-end;">
        <label style="flex:1;min-width:128px;"><span>邀请码（留空随机）</span><input id="inv-code" placeholder="如：CS2026"></label>
        <label style="flex:1.4;min-width:176px;"><span>自动绑定组织 / 班级${isSuper ? "（可选）" : "（必选）"}</span>
          <select id="inv-org">${buildOrgSelectOptionsHtml(orgUnits, "", { emptyLabel: isSuper ? "不绑组织/班级" : "", onlyManageable: !isSuper })}</select>
        </label>
        <label style="flex:1.1;min-width:168px;"><span>用途与审批规则</span>
          <select id="inv-purpose">
            <option value="member_auto">普通入班/选课（无班免审）</option>
            <option value="member_approve">普通入班（强制需审批）</option>
            <option value="org_manager">申请管理权限（强制需审批）</option>
          </select>
        </label>
        <div style="display:flex;flex-direction:column;gap:4px;">
          <span style="font-size:0.78rem;color:var(--muted);">附加/纯课程包（可选）</span>
          <button type="button" id="inv-pick-courses" class="qs-btn qs-btn--secondary" style="height:36px;padding:0 12px;font-size:0.8125rem;">选择课程 (0)</button>
        </div>
        <label style="flex:0.65;min-width:104px;"><span>次数上限（0不限）</span><input id="inv-max" type="number" min="0" value="50"></label>
        <div style="flex:1.4;min-width:228px;display:flex;flex-direction:column;gap:4px;">
          <div class="row-gap" style="justify-content:space-between;gap:6px;flex-wrap:nowrap;">
            <span style="font-size:0.78rem;color:var(--muted);white-space:nowrap;">过期时间</span>
            <span class="inv-exp-presets" style="white-space:nowrap;">
              <button type="button" class="inv-preset-btn" data-hours="0">长期</button>
              <button type="button" class="inv-preset-btn" data-hours="24">24时</button>
              <button type="button" class="inv-preset-btn" data-hours="168">7天</button>
              <button type="button" class="inv-preset-btn" data-hours="720">30天</button>
            </span>
          </div>
          <input id="inv-exp" type="datetime-local" aria-label="过期时间（东八区）">
        </div>
        <label style="flex:1;min-width:128px;"><span>备注（可选）</span><input id="inv-note" placeholder="如：秋季班新生"></label>
      </div>
    </form>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table" style="margin-top:0;">
        <thead><tr><th>邀请码</th><th>自动绑定组织/班级</th><th>已用 / 上限</th><th>状态与有效期</th><th>备注</th><th>操作</th></tr></thead>
        <tbody id="inv-tbody"><tr><td colspan="6" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  const regInviteWrap = host.querySelector("#reg-invite-wrap");
  const regInviteInput = host.querySelector("#reg-invite-code");
  const regSaveBtn = host.querySelector("#reg-save-btn");
  const regNoticeEl = host.querySelector("#reg-gate-notice");
  const statsEl = host.querySelector("#inv-stats");
  const kwInput = host.querySelector("#inv-kw");
  const tbody = host.querySelector("#inv-tbody");

  const syncRegSaveBtn = () => {
    if (!regSaveBtn) return;
    const dirty = selectedMode !== (curRegPolicy.mode || "open")
      || (selectedMode === "invite" && (regInviteInput?.value.trim() || "") !== (curRegPolicy.inviteCode || ""));
    regSaveBtn.className = `qs-btn ${dirty ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm`;
    regSaveBtn.textContent = dirty ? "保存门禁 *" : "已生效";
  };

  const saveRegPolicy = async (modeToSave, codeToSave) => {
    try {
      const res = await apiRequest("/api/admin/registration", {
        method: "PUT",
        body: JSON.stringify({ mode: modeToSave, inviteCode: codeToSave }),
        signal
      });
      if (signal?.aborted) return false;
      curRegPolicy = { mode: res.mode, inviteCode: res.inviteCode || "" };
      selectedMode = curRegPolicy.mode;
      host.querySelectorAll(".js-reg-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === selectedMode));
      if (regInviteWrap) regInviteWrap.hidden = selectedMode !== "invite";
      if (regNoticeEl) regNoticeEl.innerHTML = buildRegNoticeHtml(curRegPolicy.mode);
      syncRegSaveBtn();
      onRegPolicyChanged?.(curRegPolicy);
      showToast("注册门禁设置已保存", "ok");
      return true;
    } catch (err) {
      if (!signal?.aborted) showToast(err.message, "bad");
      return false;
    }
  };

  if (isSuper) {
    host.querySelectorAll(".js-reg-mode").forEach((btn) => btn.addEventListener("click", () => {
      selectedMode = btn.dataset.mode || "open";
      host.querySelectorAll(".js-reg-mode").forEach((b) => b.classList.toggle("is-active", b === btn));
      if (regInviteWrap) regInviteWrap.hidden = selectedMode !== "invite";
      syncRegSaveBtn();
    }, { signal }));
    regInviteInput?.addEventListener("input", syncRegSaveBtn, { signal });
    host.querySelector("#reg-copy-invite")?.addEventListener("click", () => {
      const code = regInviteInput.value.trim();
      if (!code) return showToast("请先输入或生成通用主码", "bad");
      navigator.clipboard?.writeText(code).then(() => showToast("已复制通用主码", "ok")).catch(() => {});
    }, { signal });
    host.querySelector("#reg-gen-invite")?.addEventListener("click", () => {
      regInviteInput.value = Math.random().toString(36).slice(2, 10).toUpperCase();
      syncRegSaveBtn();
    }, { signal });
    regSaveBtn?.addEventListener("click", () => saveRegPolicy(selectedMode, regInviteInput?.value.trim() || ""), { signal });
    regNoticeEl?.addEventListener("click", async (e) => {
      if (!e.target.closest("#reg-quick-invite")) return;
      selectedMode = "invite";
      host.querySelectorAll(".js-reg-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === "invite"));
      if (regInviteWrap) regInviteWrap.hidden = false;
      const hasActive = allInvites.some(isInviteActive);
      if (hasActive || regInviteInput?.value.trim()) {
        await saveRegPolicy("invite", regInviteInput?.value.trim() || "");
      } else {
        syncRegSaveBtn();
        regInviteInput?.focus();
        showToast("请先在下方生成一个班级邀请码，或填写通用主码后点保存", "");
      }
    }, { signal });
  }

  host.querySelectorAll(".inv-preset-btn").forEach((btn) => btn.addEventListener("click", () => {
    const hrs = Number(btn.dataset.hours || 0);
    const expInput = host.querySelector("#inv-exp");
    if (!expInput) return;
    expInput.value = hrs > 0 ? formatShanghaiIso(new Date(Date.now() + hrs * 3600 * 1000)).slice(0, 16) : "";
  }, { signal }));

  const renderList = () => {
    const q = kwInput.value.trim().toLowerCase();
    const activeCnt = allInvites.filter(isInviteActive).length;
    const inactiveCnt = allInvites.length - activeCnt;
    statsEl.innerHTML = `
      <button type="button" class="ll-stat-btn ${filterStatus === "all" ? "is-active" : ""}" data-sf="all">全部 ${allInvites.length}</button>
      <button type="button" class="ll-stat-btn is-ok ${filterStatus === "active" ? "is-active" : ""}" data-sf="active">生效中 ${activeCnt}</button>
      <button type="button" class="ll-stat-btn ${inactiveCnt ? "is-warn" : ""} ${filterStatus === "inactive" ? "is-active" : ""}" data-sf="inactive">已停用/失效 ${inactiveCnt}</button>
    `;
    const visible = allInvites.filter((inv) => {
      if (filterStatus === "active" && !isInviteActive(inv)) return false;
      if (filterStatus === "inactive" && isInviteActive(inv)) return false;
      if (!q) return true;
      return `${inv.code} ${inv.orgPath || ""} ${inv.groupName || ""} ${inv.note || ""}`.toLowerCase().includes(q);
    });
    tbody.innerHTML = renderInviteRowsHtml(visible, allInvites.length);
  };

  const reload = async () => {
    try {
      const res = await apiRequest("/api/admin/invites", { fresh: true, signal });
      if (signal?.aborted) return;
      allInvites = res.invites || [];
      renderList();
    } catch (err) {
      if (!signal?.aborted) showToast(err.message, "bad");
    }
  };

  statsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-sf]");
    if (!btn) return;
    filterStatus = btn.dataset.sf;
    renderList();
  }, { signal });
  attachSearchSuggest(kwInput, {
    getItems: () => buildInviteSuggestItems(allInvites),
    onSelect: renderList,
    onClear: renderList,
    emptyTitle: "邀请码与绑定班级",
    defaultHint: "回车筛选",
    signal
  });
  let invKwTimer = null;
  signal?.addEventListener("abort", () => clearTimeout(invKwTimer), { once: true });
  kwInput.addEventListener("input", () => {
    clearTimeout(invKwTimer);
    invKwTimer = setTimeout(() => { if (!signal?.aborted) renderList(); }, 120);
  }, { signal });
  kwInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && kwInput.value) { e.preventDefault(); clearTimeout(invKwTimer); kwInput.value = ""; renderList(); }
  }, { signal });
  host.querySelector("#inv-refresh").addEventListener("click", reload, { signal });

  host.querySelector("#inv-pick-courses")?.addEventListener("click", async () => {
    if (!allSubjects.length) return showToast("当前暂无可选课程，请先在题库管理创建课程/科目", "bad");
    const form = await openFormDialog({
      title: "为邀请码指定课程包（支持纯课程邀请码）",
      description: "勾选后，用户填入该邀请码将自动获得所选课程；若不选组织/班级，即为「仅接入课程、不入班」的纯课程邀请码。",
      fields: [{
        name: "subjectIds",
        label: "选择课程",
        type: "checkboxes",
        value: pickedSubjectIds,
        options: allSubjects.map((s) => ({ value: s.id, label: s.name }))
      }],
      submitText: "确定"
    });
    if (!form || signal?.aborted) return;
    pickedSubjectIds = Array.isArray(form.subjectIds) ? form.subjectIds : [];
    const btn = host.querySelector("#inv-pick-courses");
    if (btn) btn.textContent = `选择课程 (${pickedSubjectIds.length})`;
  }, { signal });

  const createFormEl = host.querySelector("#inv-create-form");
  const toggleCreateBtn = host.querySelector("#inv-toggle-create");
  const setCreateOpen = (open) => {
    if (!createFormEl) return;
    createFormEl.hidden = !open;
    toggleCreateBtn?.setAttribute("aria-expanded", open ? "true" : "false");
  };
  toggleCreateBtn?.addEventListener("click", () => setCreateOpen(createFormEl?.hidden), { signal });
  host.querySelector("#inv-close-create")?.addEventListener("click", () => setCreateOpen(false), { signal });

  createFormEl?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const purpose = host.querySelector("#inv-purpose")?.value || "member_auto";
      const res = await apiRequest("/api/admin/invites", {
        method: "POST",
        body: JSON.stringify({
          code: host.querySelector("#inv-code").value.trim(),
          orgId: host.querySelector("#inv-org")?.value || "",
          grantRole: purpose === "org_manager" ? "org_manager" : "member",
          requireApproval: purpose !== "member_auto",
          subjectIds: pickedSubjectIds,
          maxUses: Number(host.querySelector("#inv-max").value || 0),
          expiresAt: shanghaiWallToIso(host.querySelector("#inv-exp").value),
          note: host.querySelector("#inv-note").value.trim()
        }),
        signal
      });
      if (signal?.aborted) return;
      showToast(`已创建邀请码 ${res.invite?.code || ""}`, "ok");
      host.querySelector("#inv-code").value = "";
      host.querySelector("#inv-note").value = "";
      pickedSubjectIds = [];
      const pickBtn = host.querySelector("#inv-pick-courses");
      if (pickBtn) pickBtn.textContent = "选择课程 (0)";
      await reload();
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  tbody.addEventListener("click", async (e) => {
    const copyBtn = e.target.closest(".js-inv-copy");
    if (copyBtn) {
      try { await navigator.clipboard.writeText(copyBtn.dataset.code); showToast("已复制邀请码", "ok"); }
      catch { showToast(copyBtn.dataset.code); }
      return;
    }
    const shareBtn = e.target.closest(".js-inv-share");
    if (shareBtn) {
      const inv = allInvites.find((x) => x.id === shareBtn.dataset.id);
      if (!inv) return;
      try { await navigator.clipboard.writeText(buildShareText(inv)); showToast("已复制发群邀请文案，可直接粘贴到班级群", "ok"); }
      catch { showToast("复制失败，请手动复制邀请码", "bad"); }
      return;
    }
    const togBtn = e.target.closest(".js-inv-toggle");
    if (togBtn) {
      try {
        await apiRequest(`/api/admin/invites/${encodeURIComponent(togBtn.dataset.id)}`, {
          method: "PUT", body: JSON.stringify({ enabled: togBtn.dataset.next === "1" }), signal
        });
        if (!signal?.aborted) { showToast("邀请码状态已更新", "ok"); await reload(); }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
      return;
    }
    const delBtn = e.target.closest(".js-inv-del");
    if (delBtn) {
      const ok = await openConfirmDialog({ title: "删除邀请码", message: "确定删除该邀请码吗？已注册账号不受影响。", confirmText: "删除", danger: true });
      if (!ok || signal?.aborted) return;
      try {
        await apiRequest(`/api/admin/invites/${encodeURIComponent(delBtn.dataset.id)}`, { method: "DELETE", signal });
        if (!signal?.aborted) { showToast("已删除邀请码", "ok"); await reload(); }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
    }
  }, { signal });

  await Promise.all([
    reload(),
    mountInviteApprovalsCard(host.querySelector("#inv-approvals-slot"), { orgUnits, signal })
  ]);
};
