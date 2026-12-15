import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime, isoToShanghaiWall, shanghaiWallToIso } from "../../core/shanghai-time.js";
import {
  ACTION_ROUTE_OPTIONS,
  ANNOUNCEMENT_PRIORITIES,
  AUDIENCE_LABELS,
  openAnnouncementPopupModal
} from "../../features/shell/announcement-center.js";
import { renderCheckChipHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";

const PRIO_KEYS = ["urgent", "important", "warn", "info"];
const AUD_KEYS = ["all", "logged_in", "orgs", "admin"];

const getAnnLifecycle = (item) => {
  if (item.enabled === false) return { label: "已暂停", cls: "" };
  const now = Date.now();
  if (item.startsAt && Date.parse(item.startsAt) > now) return { label: "待生效", cls: "qs-tag--warn" };
  if (item.expiresAt && Date.parse(item.expiresAt) < now) return { label: "已过期", cls: "" };
  return { label: "生效中", cls: "qs-tag--ok" };
};

const renderAnnRowHtml = (item) => {
  const pm = ANNOUNCEMENT_PRIORITIES[item.priority] || ANNOUNCEMENT_PRIORITIES.info;
  const st = getAnnLifecycle(item);
  const expText = item.expiresAt ? `止 ${formatShanghaiDateTime(item.expiresAt).slice(5, 16)}` : "";
  const startText = item.startsAt ? `起 ${formatShanghaiDateTime(item.startsAt).slice(5, 16)}` : "";
  const timeRange = [startText, expText].filter(Boolean).join(" · ");
  return `
    <div class="sys-ann-row ${item.enabled === false ? "is-paused" : ""}" data-ann-id="${escapeHtml(item.id)}">
      <div class="sys-ann-row-main">
        <div class="row-gap" style="gap:5px;flex-wrap:wrap;">
          <span class="qs-tag ${pm.pillCls}">${escapeHtml(pm.label)}</span>
          <span class="qs-tag ${st.cls}">${st.label}</span>
          <strong style="font-size:0.82rem;">${escapeHtml(item.title)}</strong>
        </div>
        <div class="row-gap muted-text" style="gap:6px;flex-wrap:wrap;font-size:0.72rem;margin-top:3px;">
          <span>${escapeHtml(AUDIENCE_LABELS[item.audience] || "全站可见")}${item.audience === "orgs" && item.targetOrgIds?.length ? ` (${item.targetOrgIds.length})` : ""}</span>
          ${item.popup ? "<span>· 首次弹窗</span>" : ""}
          ${item.pinned || item.priority === "urgent" ? "<span>· 常驻不可关</span>" : ""}
          ${item.actionRoute ? `<span>· 跳转 ${escapeHtml(item.actionRoute)}</span>` : ""}
          ${timeRange ? `<span>· ${escapeHtml(timeRange)}</span>` : ""}
        </div>
      </div>
      <div class="row-gap" style="gap:3px;flex:none;">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ann-preview">预览</button>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ann-toggle">${item.enabled === false ? "启用" : "暂停"}</button>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-ann-edit">编辑</button>
        <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-ann-del">删除</button>
      </div>
    </div>
  `;
};

/** 后台「站点基础设置」内的紧凑通告管理区块 */
export const buildAnnouncementsSectionHtml = (announcements = [], legacyText = "") => {
  const list = Array.isArray(announcements) ? announcements : [];
  const activeCount = list.filter((x) => getAnnLifecycle(x).label === "生效中").length;
  return `
    <div class="exam-notice-editor" id="sys-ann-section">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
        <div class="row-gap" style="gap:6px;">
          <span style="font-size:0.8125rem;font-weight:600;">站点通告与优先级管理</span>
          <span class="qs-tag ${activeCount ? "qs-tag--ok" : ""}">${activeCount ? `${activeCount} 条生效` : `${list.length} 条`}</span>
        </div>
        <button type="button" id="site-add-ann-btn" class="qs-btn qs-btn--secondary qs-btn--sm">+ 发布通告</button>
      </div>
      <div class="sys-ann-list">
        ${list.length
          ? list.map(renderAnnRowHtml).join("")
          : `<div class="muted-text" style="font-size:0.75rem;padding:4px 0;">${legacyText ? `当前存在旧版单行公告「${escapeHtml(legacyText)}」，点击右上角「+ 发布通告」即可升级为多级优先级通告。` : "暂无站点通告，点击「+ 发布通告」可发布网站重构说明、考前提醒或紧急通知（支持 4 级优先级、定向组织、定时生效与首次强弹窗）。"}</div>`}
      </div>
    </div>
  `;
};

const openAnnouncementEditorModal = async (existing, { onSubmit }) => {
  const isEdit = Boolean(existing?.id);
  const init = {
    id: existing?.id || "",
    title: existing?.title || "",
    content: existing?.content || "",
    priority: existing?.priority || "important",
    audience: existing?.audience || "all",
    targetOrgIds: Array.isArray(existing?.targetOrgIds) ? existing.targetOrgIds : [],
    popup: existing ? Boolean(existing.popup) : true,
    pinned: existing ? Boolean(existing.pinned) : false,
    enabled: existing ? existing.enabled !== false : true,
    startsAt: existing?.startsAt || "",
    expiresAt: existing?.expiresAt || "",
    actionLabel: existing?.actionLabel || "",
    actionRoute: existing?.actionRoute || "",
    notifyVersion: existing?.notifyVersion || 1
  };

  let orgUnits = [];
  try {
    const res = await apiRequest("/api/admin/orgs", { fresh: false });
    orgUnits = Array.isArray(res.units) ? res.units : [];
  } catch { orgUnits = []; }

  const selectedOrgs = new Set(init.targetOrgIds.map(String));
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:620px;">
      <div class="modal-head">
        <h3 style="margin:0;">${isEdit ? "编辑站点通告" : "发布站点通告"}</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-m-close>关闭</button>
      </div>
      <form id="ann-edit-form" class="modal-body stack-form" style="gap:10px;max-height:74vh;overflow-y:auto;">
        <div id="ann-live-bar" class="announcement-bar sys-ann-live-prev ${ANNOUNCEMENT_PRIORITIES[init.priority].barCls}">
          <span class="ann-bar-main">
            <span id="ann-live-pill" class="ann-bar-pill">${ANNOUNCEMENT_PRIORITIES[init.priority].label}</span>
            <span id="ann-live-title" class="ann-bar-txt">${escapeHtml(init.title || "这里实时预览顶部通告栏展示效果")}</span>
          </span>
        </div>

        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div>
            <div style="font-size:0.78rem;font-weight:600;margin-bottom:4px;">通告优先级</div>
            <div class="qs-seg sys-fpol-seg" role="group" aria-label="通告优先级">
              ${PRIO_KEYS.map((k) => `<button type="button" class="qs-seg-btn js-ae-prio ${init.priority === k ? "is-active" : ""}" data-prio="${k}">${ANNOUNCEMENT_PRIORITIES[k].label}</button>`).join("")}
            </div>
          </div>
          <div>
            <div style="font-size:0.78rem;font-weight:600;margin-bottom:4px;">可见受众</div>
            <div class="qs-seg sys-fpol-seg" role="group" aria-label="可见受众">
              ${AUD_KEYS.map((k) => `<button type="button" class="qs-seg-btn js-ae-aud ${init.audience === k ? "is-active" : ""}" data-aud="${k}">${AUDIENCE_LABELS[k].replace("可见", "").replace("学员", "")}</button>`).join("")}
            </div>
          </div>
        </div>
        <div id="ann-prio-hint" class="muted-text" style="font-size:0.73rem;margin-top:-4px;">${ANNOUNCEMENT_PRIORITIES[init.priority].hint}</div>

        <div id="ann-org-box" class="sys-org-checks" ${init.audience === "orgs" ? "" : "hidden"}>
          <div style="font-size:0.76rem;font-weight:600;margin-bottom:6px;">选择目标组织节点（自动向下包含子专业/班级）：</div>
          <div class="sys-org-check-grid">
            ${orgUnits.length
              ? orgUnits.map((u) => renderCheckChipHtml({
                value: u.id,
                inputClass: "js-ae-org",
                checked: selectedOrgs.has(String(u.id)),
                label: (u.pathNames || []).join(" / ") || u.name,
                size: "sm",
                className: "sec-check-chip"
              })).join("")
              : '<span class="muted-text" style="font-size:0.75rem;">尚未创建组织架构节点，请先在「组织与学员 → 组织架构」添加。</span>'}
          </div>
        </div>

        <label><span>通告标题（展示在顶栏与弹窗顶部，最多 80 字）</span>
          <input id="ae-title" value="${escapeHtml(init.title)}" maxlength="80" required placeholder="例如：QuizSprint 全站界面重构上线，欢迎体验！">
        </label>
        <label><span>通告详情正文（可选，支持换行与 Markdown 列表/加粗，点击顶栏可展开阅读）</span>
          <textarea id="ae-content" rows="4" maxlength="2000" placeholder="例如：\n- 全站升级 18 套双色主题与 360° 色轮\n- 重构刷题与在线考试工作台\n- 如有建议欢迎点击右下角「问题诊断」反馈">${escapeHtml(init.content)}</textarea>
        </label>

        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1;min-width:170px;"><span>定时生效时间（可选，东八区）</span><input id="ae-starts" type="datetime-local" value="${escapeHtml(isoToShanghaiWall(init.startsAt))}"></label>
          <label style="flex:1;min-width:170px;"><span>自动过期时间（可选，东八区）</span><input id="ae-expires" type="datetime-local" value="${escapeHtml(isoToShanghaiWall(init.expiresAt))}"></label>
        </div>

        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1;min-width:170px;"><span>行动按钮跳转目标（可选）</span>
            <select id="ae-route">
              ${ACTION_ROUTE_OPTIONS.map((o) => `<option value="${escapeHtml(o.value)}" ${init.actionRoute === o.value ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
            </select>
          </label>
          <label style="flex:1;min-width:170px;"><span>行动按钮文案（留空默认「立即查看」）</span>
            <input id="ae-act-label" value="${escapeHtml(init.actionLabel)}" maxlength="24" placeholder="如：查看在线考试">
          </label>
        </div>

        <div class="sec-check-row">
          ${renderCheckChipHtml({ id: "ae-popup", label: "首次进入自动弹出居中提醒", checked: Boolean(init.popup), className: "sec-check-chip" })}
          ${renderCheckChipHtml({ id: "ae-pinned", label: "顶栏常驻不可关闭", checked: Boolean(init.pinned || init.priority === "urgent"), disabled: init.priority === "urgent", className: "sec-check-chip" })}
          ${isEdit ? renderCheckChipHtml({ id: "ae-bump", label: "更新后重新向已读学员弹窗提醒", className: "sec-check-chip" }) : ""}
        </div>
      </form>
      <div class="modal-foot" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <button type="button" id="ae-preview-btn" class="qs-btn qs-btn--ghost qs-btn--sm">预览弹窗效果</button>
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-m-close>取消</button>
          <button type="submit" form="ann-edit-form" class="qs-btn qs-btn--primary qs-btn--sm">${isEdit ? "保存修改" : "发布通告"}</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  const ac = new AbortController();
  const close = () => { ac.abort(); backdrop.remove(); };
  backdrop._closeModal = close;

  let curPrio = init.priority;
  let curAud = init.audience;
  const collectDraft = () => ({
    id: init.id,
    title: backdrop.querySelector("#ae-title").value.trim(),
    content: backdrop.querySelector("#ae-content").value.trim(),
    priority: curPrio,
    audience: curAud,
    targetOrgIds: curAud === "orgs" ? [...backdrop.querySelectorAll(".js-ae-org:checked")].map((c) => c.value) : [],
    popup: Boolean(backdrop.querySelector("#ae-popup").checked),
    pinned: curPrio === "urgent" ? true : Boolean(backdrop.querySelector("#ae-pinned").checked),
    enabled: init.enabled,
    startsAt: shanghaiWallToIso(backdrop.querySelector("#ae-starts").value),
    expiresAt: shanghaiWallToIso(backdrop.querySelector("#ae-expires").value),
    actionRoute: backdrop.querySelector("#ae-route").value,
    actionLabel: backdrop.querySelector("#ae-act-label").value.trim(),
    notifyVersion: init.notifyVersion,
    bumpNotifyVersion: Boolean(backdrop.querySelector("#ae-bump")?.checked)
  });

  const syncPreview = () => {
    const pm = ANNOUNCEMENT_PRIORITIES[curPrio] || ANNOUNCEMENT_PRIORITIES.info;
    const bar = backdrop.querySelector("#ann-live-bar");
    bar.className = `announcement-bar sys-ann-live-prev ${pm.barCls}`;
    backdrop.querySelector("#ann-live-pill").textContent = pm.label;
    backdrop.querySelector("#ann-live-title").textContent = backdrop.querySelector("#ae-title").value.trim() || "这里实时预览顶部通告栏展示效果";
    backdrop.querySelector("#ann-prio-hint").textContent = pm.hint;
    const pinEl = backdrop.querySelector("#ae-pinned");
    if (curPrio === "urgent") { pinEl.checked = true; pinEl.disabled = true; }
    else pinEl.disabled = false;
    pinEl.closest(".qs-check-chip")?.classList.toggle("is-disabled", curPrio === "urgent");
  };

  backdrop.querySelectorAll(".js-ae-prio").forEach((b) => b.addEventListener("click", () => {
    curPrio = b.dataset.prio;
    backdrop.querySelectorAll(".js-ae-prio").forEach((x) => x.classList.toggle("is-active", x === b));
    if (curPrio === "urgent" || curPrio === "important") backdrop.querySelector("#ae-popup").checked = true;
    syncPreview();
  }, { signal: ac.signal }));

  backdrop.querySelectorAll(".js-ae-aud").forEach((b) => b.addEventListener("click", () => {
    curAud = b.dataset.aud;
    backdrop.querySelectorAll(".js-ae-aud").forEach((x) => x.classList.toggle("is-active", x === b));
    backdrop.querySelector("#ann-org-box").hidden = curAud !== "orgs";
  }, { signal: ac.signal }));

  backdrop.querySelector("#ae-title")?.addEventListener("input", syncPreview, { signal: ac.signal });
  backdrop.querySelector("#ae-preview-btn")?.addEventListener("click", () => {
    const d = collectDraft();
    openAnnouncementPopupModal({ ...d, title: d.title || "未命名通告预览" }, { isPreview: true });
  }, { signal: ac.signal });

  window.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); }, { signal: ac.signal });
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); }, { signal: ac.signal });
  backdrop.querySelectorAll("[data-m-close]").forEach((b) => b.addEventListener("click", close, { signal: ac.signal }));

  backdrop.querySelector("#ann-edit-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const draft = collectDraft();
    if (!draft.title) return showToast("请填写通告标题", "bad");
    if (draft.audience === "orgs" && !draft.targetOrgIds.length) return showToast("请至少选择一个目标组织节点", "bad");
    if (draft.startsAt && draft.expiresAt && Date.parse(draft.expiresAt) <= Date.parse(draft.startsAt)) {
      return showToast("自动过期时间必须晚于定时生效时间", "bad");
    }
    const ok = await onSubmit?.(draft);
    if (ok !== false) close();
  }, { signal: ac.signal });
};

export const bindAnnouncementsSection = (container, { announcements = [], onSaveList, signal } = {}) => {
  const sec = container.querySelector("#sys-ann-section");
  if (!sec) return;
  const list = Array.isArray(announcements) ? announcements : [];

  sec.querySelector("#site-add-ann-btn")?.addEventListener("click", () => {
    if (list.length >= 30) return showToast("最多同时维护 30 条站点通告", "bad");
    openAnnouncementEditorModal(null, {
      onSubmit: (draft) => onSaveList?.([draft, ...list], "站点通告已发布并实时生效")
    });
  }, { signal });

  sec.addEventListener("click", async (e) => {
    const row = e.target.closest(".sys-ann-row");
    if (!row) return;
    const item = list.find((x) => x.id === row.dataset.annId);
    if (!item) return;
    if (e.target.closest(".js-ann-preview")) {
      openAnnouncementPopupModal(item, { isPreview: true });
      return;
    }
    if (e.target.closest(".js-ann-toggle")) {
      const next = list.map((x) => (x.id === item.id ? { ...x, enabled: x.enabled === false } : x));
      await onSaveList?.(next, item.enabled === false ? "通告已重新启用" : "通告已暂停展示");
      return;
    }
    if (e.target.closest(".js-ann-edit")) {
      openAnnouncementEditorModal(item, {
        onSubmit: (draft) => onSaveList?.(list.map((x) => (x.id === item.id ? draft : x)), "站点通告已更新")
      });
      return;
    }
    if (e.target.closest(".js-ann-del")) {
      const ok = await openConfirmDialog({
        title: "删除站点通告",
        message: `确定删除通告「${item.title}」吗？`,
        confirmText: "确认删除",
        danger: true
      });
      if (ok && !signal?.aborted) {
        await onSaveList?.(list.filter((x) => x.id !== item.id), "站点通告已删除");
      }
    }
  }, { signal });
};
