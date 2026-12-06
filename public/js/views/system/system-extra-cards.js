import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { FEATURE_POLICY_ITEMS } from "../users/org-policy-modal.js";

/** 构建「全站默认学员功能权限策略」可视化配置卡片（复用 org-policy-modal 定义） */
export const buildFeaturePolicyCardHtml = (policy = {}, orgOverrides = {}) => {
  const overrideOrgCount = Object.keys(orgOverrides || {}).filter((k) => Object.keys(orgOverrides[k] || {}).length > 0).length;
  return `
    <section class="panel sys-card full-span" id="sys-fpol-card">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div>
          <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
            <h3 style="margin:0;font-size:0.95rem;">全站默认学员功能权限策略</h3>
            <span class="qs-tag ${overrideOrgCount ? "qs-tag--warn" : ""}">${overrideOrgCount ? `${overrideOrgCount} 个组织已配独立覆写` : "全站统一生效"}</span>
          </div>
          <span class="muted-text" style="font-size:0.78rem;">作为未单独配置覆写的院系/班级默认基线；可在「组织与学员 → 组织架构」按节点差异化覆写并向下继承</span>
        </div>
        <div class="row-gap" style="gap:6px;">
          <button type="button" id="sys-fpol-go-orgs" class="qs-btn qs-btn--ghost qs-btn--sm">前往组织架构覆写 →</button>
          <button type="button" id="sys-fpol-save" class="qs-btn qs-btn--secondary qs-btn--sm">策略已同步</button>
        </div>
      </div>
      <div id="sys-fpol-list" class="org-pol-list">
        ${FEATURE_POLICY_ITEMS.map((item) => {
          const val = policy[item.key];
          const ctrlHtml = item.type === "bool"
            ? `<select class="org-pol-select js-sys-fpol" data-key="${escapeHtml(item.key)}">
                <option value="true" ${val !== false ? "selected" : ""}>${escapeHtml(item.trueLabel)}</option>
                <option value="false" ${val === false ? "selected" : ""}>${escapeHtml(item.falseLabel)}</option>
              </select>`
            : `<select class="org-pol-select js-sys-fpol" data-key="${escapeHtml(item.key)}">
                ${item.options.map((o) => `<option value="${escapeHtml(o.value)}" ${val === o.value ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
              </select>`;
          return `
            <div class="org-pol-row">
              <div class="org-pol-meta">
                <strong>${escapeHtml(item.title)}</strong>
                <div class="muted-text" style="font-size:0.75rem;">${escapeHtml(item.desc)}</div>
              </div>
              ${ctrlHtml}
            </div>
          `;
        }).join("")}
      </div>
    </section>
  `;
};

export const bindFeaturePolicyCard = (container, { onSaved, onGoOrgs, signal } = {}) => {
  const card = container.querySelector("#sys-fpol-card");
  if (!card) return;
  const saveBtn = card.querySelector("#sys-fpol-save");
  const collect = () => {
    const out = {};
    for (const item of FEATURE_POLICY_ITEMS) {
      const sel = card.querySelector(`.js-sys-fpol[data-key="${item.key}"]`);
      if (!sel) continue;
      out[item.key] = item.type === "bool" ? sel.value === "true" : sel.value;
    }
    return out;
  };
  let snapshot = JSON.stringify(collect());
  const syncDirty = () => {
    const dirty = JSON.stringify(collect()) !== snapshot;
    saveBtn.className = `qs-btn ${dirty ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm`;
    saveBtn.textContent = dirty ? "保存默认策略 *" : "策略已同步";
  };
  card.querySelectorAll(".js-sys-fpol").forEach((s) => s.addEventListener("change", syncDirty, { signal }));
  card.querySelector("#sys-fpol-go-orgs")?.addEventListener("click", () => onGoOrgs?.(), { signal });
  saveBtn?.addEventListener("click", async () => {
    const payload = collect();
    try {
      const res = await apiRequest("/api/admin/feature-policy", { method: "PUT", body: JSON.stringify(payload), signal });
      if (signal?.aborted) return;
      snapshot = JSON.stringify(collect());
      syncDirty();
      window.dispatchEvent(new CustomEvent("qs-site-info-refresh"));
      showToast("全站默认学员功能策略已保存生效", "ok");
      await onSaved?.(res.policy || payload);
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });
};

const buildExamNoticeRowHtml = (item = {}) => `
  <div class="exam-notice-edit-row">
    <input class="js-en-title" value="${escapeHtml(item.title || "")}" placeholder="考试名称/科目（如：期末考）" maxlength="60">
    <input class="js-en-time" value="${escapeHtml(item.timeText || "")}" placeholder="考试时间（如：2026-12-20 14:00）" maxlength="60">
    <input class="js-en-dur" value="${escapeHtml(item.duration || "")}" placeholder="时长（如：90 分钟）" maxlength="40">
    <input class="js-en-note" value="${escapeHtml(item.note || "")}" placeholder="考场/备注（可选）" maxlength="160">
    <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-del-exam-notice" title="移除">×</button>
  </div>
`;

const EN_EMPTY_HINT = '<div class="muted-text js-en-empty" style="font-size:0.75rem;">暂无考试安排，点击右侧「+ 添加考试信息」即可在题库首页顶部展示倒计时</div>';

export const buildSiteConfigCardHtml = (cfg = {}) => {
  const notices = Array.isArray(cfg.examNotices) ? cfg.examNotices : [];
  return `
    <section class="panel sys-card full-span">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div>
          <h3 style="margin:0;font-size:0.95rem;">站点基础设置与公告</h3>
          <span class="muted-text" style="font-size:0.78rem;">品牌标题、顶部公告栏、首页考试日程、访客访问门禁与关于页简介</span>
        </div>
        <span class="qs-tag ${cfg.allowGuestBrowse === false ? "qs-tag--warn" : "qs-tag--ok"}">${cfg.allowGuestBrowse === false ? "仅登录可见" : "允许访客浏览"}</span>
      </div>
      <form id="sys-site-form" class="stack-form">
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1;min-width:180px;"><span>站点名称</span><input id="site-cfg-name" value="${escapeHtml(cfg.siteName || "QuizSprint")}" required maxlength="40"></label>
          <label style="flex:1;min-width:180px;"><span>副标题</span><input id="site-cfg-sub" value="${escapeHtml(cfg.subtitle ?? "Question Bank")}" maxlength="60"></label>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1.4;min-width:220px;"><span>顶部通知公告栏（留空则隐藏）</span><input id="site-cfg-ann" value="${escapeHtml(cfg.announcement || "")}" placeholder="如：期末模拟考将于本周五 20:00 开放" maxlength="300"></label>
          <label style="flex:1;min-width:180px;"><span>页脚自定义备注（留空保持默认）</span><input id="site-cfg-footer" value="${escapeHtml(cfg.footerNote || "")}" placeholder="如：计科学院内部共学题库" maxlength="120"></label>
        </div>
        <label><span>关于我们页自定义简介（留空则展示默认介绍）</span><textarea id="site-cfg-about" rows="2" maxlength="1200" placeholder="例如：把笔记、题库与经验收集起来，让大家一起用、一起学习、一起进步...">${escapeHtml(cfg.aboutIntro || "")}</textarea></label>
        <div class="exam-notice-editor">
          <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
            <span style="font-size:0.8125rem;font-weight:600;">考试时间与通知信息（展示在题库首页顶部）</span>
            <button type="button" id="site-add-exam-notice" class="qs-btn qs-btn--ghost qs-btn--sm">+ 添加考试信息</button>
          </div>
          <div id="site-exam-notices-list" class="stack-form" style="gap:6px;">
            ${notices.length ? notices.map(buildExamNoticeRowHtml).join("") : EN_EMPTY_HINT}
          </div>
        </div>
        <div class="sec-check-row">
          <label class="sec-check-chip"><input id="site-cfg-guest" type="checkbox" ${cfg.allowGuestBrowse !== false ? "checked" : ""}><span>允许未登录访客浏览公开题库与搜题</span></label>
          <label class="sec-check-chip"><input id="site-cfg-clear-stats" type="checkbox" ${cfg.allowUserClearStats ? "checked" : ""}><span>允许学员在「学习中心」自行清空学情统计与学习时长</span></label>
        </div>
        <div class="row-gap" style="justify-content:flex-end;">
          <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">保存站点设置</button>
        </div>
      </form>
    </section>
  `;
};

export const bindSiteConfigCard = (container, onUpdated, { signal } = {}) => {
  const listEl = container.querySelector("#site-exam-notices-list");
  container.querySelector("#site-add-exam-notice")?.addEventListener("click", () => {
    if (!listEl) return;
    if (listEl.querySelectorAll(".exam-notice-edit-row").length >= 20) return showToast("最多添加 20 条考试安排", "bad");
    listEl.querySelector(".js-en-empty")?.remove();
    listEl.insertAdjacentHTML("beforeend", buildExamNoticeRowHtml({}));
    listEl.lastElementChild?.querySelector(".js-en-title")?.focus();
  }, { signal });
  listEl?.addEventListener("click", (e) => {
    const delBtn = e.target.closest(".js-del-exam-notice");
    if (!delBtn) return;
    delBtn.closest(".exam-notice-edit-row")?.remove();
    if (!listEl.querySelector(".exam-notice-edit-row")) listEl.innerHTML = EN_EMPTY_HINT;
  }, { signal });
  container.querySelector("#sys-site-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const examNotices = [...(listEl?.querySelectorAll(".exam-notice-edit-row") || [])].map((row) => ({
      title: row.querySelector(".js-en-title").value.trim(),
      timeText: row.querySelector(".js-en-time").value.trim(),
      duration: row.querySelector(".js-en-dur").value.trim(),
      note: row.querySelector(".js-en-note").value.trim()
    })).filter((item) => item.title || item.timeText);
    try {
      const res = await apiRequest("/api/admin/site", {
        method: "PUT",
        body: JSON.stringify({
          siteName: container.querySelector("#site-cfg-name").value.trim(),
          subtitle: container.querySelector("#site-cfg-sub").value.trim(),
          announcement: container.querySelector("#site-cfg-ann").value.trim(),
          footerNote: container.querySelector("#site-cfg-footer")?.value.trim() || "",
          aboutIntro: container.querySelector("#site-cfg-about")?.value.trim() || "",
          allowGuestBrowse: container.querySelector("#site-cfg-guest").checked,
          allowUserClearStats: Boolean(container.querySelector("#site-cfg-clear-stats")?.checked),
          examNotices
        }),
        signal
      });
      if (!signal?.aborted) { showToast("站点设置已保存并实时生效", "ok"); await onUpdated?.(res.siteConfig); }
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });
};

const buildServerErrorRowsHtml = (errors = []) => errors.map((e) => `
  <div class="sys-err-item">
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
      <div class="row-gap" style="gap:6px;">
        <code>${escapeHtml(e.requestId)}</code>
        <span class="qs-tag qs-tag--bad">${e.status || 500}</span>
        <code>${escapeHtml(e.method)} ${escapeHtml(e.pathname)}</code>
      </div>
      <span class="muted-text" style="font-size:0.75rem;">${escapeHtml(formatShanghaiDateTime(e.time) || e.time)}</span>
    </div>
    <div style="margin-top:4px;font-size:0.8125rem;color:var(--bad);">${escapeHtml(e.message)}</div>
    ${e.stack ? `<pre class="sys-err-stack">${escapeHtml(e.stack)}</pre>` : ""}
  </div>
`).join("") || '<div class="muted-text" style="font-size:0.8rem;padding:8px 2px;">当前内存缓冲暂无服务端异常记录（遇到用户导出的 <code>req_xxx</code> 编号可在此快速核查堆栈）。</div>';

export const buildServerErrorsCardHtml = (errors = [], q = "") => `
  <section class="panel sys-card full-span">
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <div>
        <div class="row-gap" style="gap:8px;">
          <h3 style="margin:0;font-size:0.95rem;">服务端异常排查（按错误编号检索）</h3>
          <span id="serr-count" class="qs-tag ${errors.length ? "qs-tag--bad" : "qs-tag--ok"}">${errors.length} 条</span>
        </div>
        <span class="muted-text" style="font-size:0.78rem;">输入用户问题诊断包中的 <code>req_xxx</code> 编号定位脱敏堆栈（内存保留最近 100 条）</span>
      </div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <input id="serr-q" type="search" value="${escapeHtml(q)}" placeholder="输入 req_xxx 或接口路径…" style="width:200px;height:32px;padding:0 10px;font-size:0.8125rem;">
        <button type="button" id="serr-search-btn" class="qs-btn qs-btn--secondary qs-btn--sm">检索</button>
        <button type="button" id="serr-clear-btn" class="qs-btn qs-btn--danger-ghost qs-btn--sm">清空</button>
      </div>
    </div>
    <div id="serr-list" class="stack-form" style="gap:8px;max-height:280px;overflow-y:auto;">${buildServerErrorRowsHtml(errors)}</div>
  </section>
`;

export const bindServerErrorsCard = (container, { onQuery, onClear, signal } = {}) => {
  const run = async () => {
    const q = container.querySelector("#serr-q")?.value.trim() || "";
    const list = await onQuery?.(q);
    if (Array.isArray(list) && !signal?.aborted) {
      const wrap = container.querySelector("#serr-list");
      const cnt = container.querySelector("#serr-count");
      if (wrap) wrap.innerHTML = buildServerErrorRowsHtml(list);
      if (cnt) { cnt.textContent = `${list.length} 条`; cnt.className = `qs-tag ${list.length ? "qs-tag--bad" : "qs-tag--ok"}`; }
    }
  };
  container.querySelector("#serr-search-btn")?.addEventListener("click", run, { signal });
  const qEl = container.querySelector("#serr-q");
  qEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); run(); }
    else if (e.key === "Escape" && qEl.value) { e.preventDefault(); qEl.value = ""; run(); }
  }, { signal });
  container.querySelector("#serr-clear-btn")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "清空服务端异常缓冲", message: "确定清空当前内存中的服务端异常记录吗？", confirmText: "确认清空", danger: true });
    if (ok && !signal?.aborted) await onClear?.();
  }, { signal });
};
