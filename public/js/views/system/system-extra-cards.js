import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { animateOutAndHide, openConfirmDialog, renderDisclosureHtml, renderSegmentedHtml, renderSwitchHtml, showAnimated } from "../../ui/index.js";
import { FEATURE_POLICY_ITEMS, formatFeaturePolicyVal } from "../users/org-policy-modal.js";
import { bindAnnouncementsSection, buildAnnouncementsSectionHtml } from "./system-announcement-modal.js";

const FEATURE_PRESETS = {
  daily: {
    label: "日常共学",
    values: { allowUserAi: true, allowUser2fa: false, progressTransferMode: "self_signed", allowUserBankReset: true, allowUserHideLeaderboard: true }
  },
  exam: {
    label: "考前严管",
    values: { allowUserAi: false, allowUser2fa: false, progressTransferMode: "export_only", allowUserBankReset: false, allowUserHideLeaderboard: false }
  }
};

const COMPACT_SEG_LABELS = {
  allowUserAi: ["允许", "禁用"],
  allowUser2fa: ["允许绑定", "关闭入口"],
  allowUserBankReset: ["允许", "禁止"],
  allowUserHideLeaderboard: ["允许", "强制实名"],
  progressTransferMode: { self_signed: "可导可回", export_only: "仅导出", off: "禁用" }
};

const renderOrgOverridesHtml = (orgOverrides = {}, orgNames = {}) => {
  const entries = Object.entries(orgOverrides || {}).filter(([, v]) => v && Object.keys(v).length > 0);
  if (!entries.length) return "";
  const itemMap = new Map(FEATURE_POLICY_ITEMS.map((i) => [i.key, i]));
  const rows = entries.map(([orgId, ov]) => {
    const tags = Object.entries(ov).map(([k, v]) => {
      const meta = itemMap.get(k);
      if (!meta) return "";
      return `<span class="qs-tag">${escapeHtml(meta.title.replace(/（.*?）|\(.*?\)/g, ""))}：${escapeHtml(formatFeaturePolicyVal(meta, v))}</span>`;
    }).join("");
    return `<div class="sys-ov-row"><strong>${escapeHtml(orgNames[orgId] || orgId)}</strong><div class="row-gap" style="gap:4px;flex-wrap:wrap;">${tags}</div></div>`;
  }).join("");
  return renderDisclosureHtml({
    className: "sys-ov-details",
    summary: `查看 ${entries.length} 个已配独立覆写的组织明细`,
    bodyClass: "sys-ov-list",
    bodyHtml: rows
  });
};

/** 构建「全站默认学员功能权限策略」可视化配置卡片（右侧 45% 列 + 预设 + 一键分段胶囊） */
export const buildFeaturePolicyCardHtml = (policy = {}, orgOverrides = {}, orgNames = {}) => {
  const overrideOrgCount = Object.keys(orgOverrides || {}).filter((k) => Object.keys(orgOverrides[k] || {}).length > 0).length;
  return `
    <section class="panel sys-card" id="sys-fpol-card">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <h3 style="margin:0;font-size:0.95rem;">全站默认学员功能权限策略</h3>
          <span class="qs-tag ${overrideOrgCount ? "qs-tag--warn" : "qs-tag--ok"}">${overrideOrgCount ? `${overrideOrgCount} 个组织已覆写` : "全站统一生效"}</span>
        </div>
        <button type="button" id="sys-fpol-go-orgs" class="qs-btn qs-btn--ghost qs-btn--sm">组织架构覆写 →</button>
      </div>
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-top:-4px;">
        <span class="muted-text" style="font-size:0.75rem;">未单独覆写的院系/班级默认基线，按组织树向下继承</span>
        <div class="row-gap" style="gap:4px;flex:none;">
          <span class="muted-text" style="font-size:0.72rem;">预设：</span>
          <button type="button" class="import-filter-pill js-fpol-preset" data-preset="daily">日常共学</button>
          <button type="button" class="import-filter-pill is-warn js-fpol-preset" data-preset="exam">考前严管</button>
        </div>
      </div>
      <div id="sys-fpol-list" class="sys-fpol-list">
        ${FEATURE_POLICY_ITEMS.map((item) => {
          const val = policy[item.key];
          const desc = String(item.desc || "").replace(/该组织学员/g, "学员");
          let segHtml = "";
          if (item.type === "bool") {
            const [onLbl, offLbl] = COMPACT_SEG_LABELS[item.key] || [item.trueLabel, item.falseLabel];
            const isOn = val !== false;
            segHtml = renderSegmentedHtml({
              items: [
                { value: "true", label: onLbl, btnClass: isOn ? "is-on" : "", attrs: { "data-key": item.key } },
                { value: "false", label: offLbl, btnClass: !isOn ? "is-off" : "", attrs: { "data-key": item.key } }
              ],
              activeValue: String(isOn), dataAttr: "val", className: "sys-fpol-seg", btnClass: "js-fpol-seg", ariaLabel: item.title
            });
          } else {
            const shortMap = COMPACT_SEG_LABELS[item.key] || {};
            segHtml = renderSegmentedHtml({
              items: item.options.map((o) => {
                const active = val === o.value;
                return { value: o.value, label: shortMap[o.value] || o.label, title: o.label, btnClass: active ? (o.value === "off" ? "is-off" : "is-on") : "", attrs: { "data-key": item.key } };
              }),
              activeValue: val, dataAttr: "val", className: "sys-fpol-seg", btnClass: "js-fpol-seg", ariaLabel: item.title
            });
          }
          return `
            <div class="sys-fpol-row">
              <div class="sys-fpol-meta">
                <strong>${escapeHtml(item.title)}</strong>
                <div class="muted-text" style="font-size:0.74rem;line-height:1.45;">${escapeHtml(desc)}</div>
              </div>
              ${segHtml}
            </div>
          `;
        }).join("")}
      </div>
      ${renderOrgOverridesHtml(orgOverrides, orgNames)}
      <div class="row-gap" style="justify-content:flex-end;gap:6px;padding-top:2px;">
        <button type="button" id="sys-fpol-reset" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>撤销改动</button>
        <button type="button" id="sys-fpol-save" class="qs-btn qs-btn--secondary qs-btn--sm">策略已同步</button>
      </div>
    </section>
  `;
};

export const bindFeaturePolicyCard = (container, { onSaved, onGoOrgs, signal } = {}) => {
  const card = container.querySelector("#sys-fpol-card");
  if (!card) return;
  const saveBtn = card.querySelector("#sys-fpol-save");
  const resetBtn = card.querySelector("#sys-fpol-reset");

  const readCurrent = () => {
    const out = {};
    for (const item of FEATURE_POLICY_ITEMS) {
      const active = card.querySelector(`.js-fpol-seg.is-active[data-key="${item.key}"]`);
      const raw = active?.dataset.val;
      if (raw === undefined) continue;
      out[item.key] = item.type === "bool" ? raw === "true" : raw;
    }
    return out;
  };
  let savedObj = readCurrent();
  let snapshot = JSON.stringify(savedObj);

  const applyButtons = (vals) => {
    for (const item of FEATURE_POLICY_ITEMS) {
      const target = String(vals[item.key]);
      card.querySelectorAll(`.js-fpol-seg[data-key="${item.key}"]`).forEach((b) => {
        const hit = b.dataset.val === target;
        b.classList.toggle("is-active", hit);
        b.classList.toggle("is-on", hit && target !== "false" && target !== "off");
        b.classList.toggle("is-off", hit && (target === "false" || target === "off"));
      });
    }
  };
  const syncDirty = () => {
    const dirty = JSON.stringify(readCurrent()) !== snapshot;
    saveBtn.className = `qs-btn ${dirty ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm`;
    saveBtn.textContent = dirty ? "保存默认策略 *" : "策略已同步";
    if (resetBtn) resetBtn.hidden = !dirty;
  };

  card.querySelectorAll(".js-fpol-seg").forEach((btn) => btn.addEventListener("click", () => {
    const key = btn.dataset.key;
    const val = btn.dataset.val;
    card.querySelectorAll(`.js-fpol-seg[data-key="${key}"]`).forEach((b) => {
      const hit = b === btn;
      b.classList.toggle("is-active", hit);
      b.classList.toggle("is-on", hit && val !== "false" && val !== "off");
      b.classList.toggle("is-off", hit && (val === "false" || val === "off"));
    });
    syncDirty();
  }, { signal }));

  resetBtn?.addEventListener("click", () => {
    applyButtons(savedObj);
    syncDirty();
  }, { signal });
  card.querySelectorAll(".js-fpol-preset").forEach((btn) => btn.addEventListener("click", () => {
    const preset = FEATURE_PRESETS[btn.dataset.preset];
    if (!preset) return;
    applyButtons(preset.values);
    syncDirty();
    showToast(`已填入「${preset.label}」预设，点击「保存默认策略」生效`, "ok");
  }, { signal }));
  card.querySelector("#sys-fpol-go-orgs")?.addEventListener("click", () => onGoOrgs?.(), { signal });
  saveBtn?.addEventListener("click", async () => {
    const payload = readCurrent();
    try {
      const res = await apiRequest("/api/admin/feature-policy", { method: "PUT", body: JSON.stringify(payload), signal });
      if (signal?.aborted) return;
      savedObj = readCurrent();
      snapshot = JSON.stringify(savedObj);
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
    <div class="row-gap" style="gap:2px;flex:none;flex-wrap:nowrap;">
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-en-up" title="上移" aria-label="上移考试安排">↑</button>
      <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-en-down" title="下移" aria-label="下移考试安排">↓</button>
      <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-del-exam-notice" title="移除" aria-label="移除考试安排">×</button>
    </div>
  </div>
`;

const EN_EMPTY_HINT = '<div class="muted-text js-en-empty" style="font-size:0.75rem;">暂无考试安排，点击右侧「+ 添加」或「从在线考试导入」即可在题库首页顶部展示</div>';

export const buildSiteAccessPolicyCardHtml = (cfg = {}) => `
  <section class="panel sys-card" id="sys-site-access-card">
    <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <div>
        <h3 style="margin:0;font-size:0.95rem;">站点访问与拓展权限</h3>
        <span class="muted-text" style="font-size:0.76rem;">访客门禁、学情自助清空、个人 PAT 密钥与同学站内私信开关</span>
      </div>
      <span id="site-cfg-guest-tag" class="qs-tag ${cfg.allowGuestBrowse === false ? "qs-tag--warn" : "qs-tag--ok"}">${cfg.allowGuestBrowse === false ? "仅登录可见" : "允许访客浏览"}</span>
    </div>
    <form id="sys-site-access-form" class="stack-form" style="gap:8px;">
      ${renderSwitchHtml({ id: "site-cfg-guest", label: "允许未登录访客浏览公开题库与搜题", checked: cfg.allowGuestBrowse !== false, variant: "row", size: "sm" })}
      ${renderSwitchHtml({ id: "site-cfg-clear-stats", label: "允许学员自行清空学情统计与学习时长", checked: Boolean(cfg.allowUserClearStats), variant: "row", size: "sm" })}
      ${renderSwitchHtml({ id: "site-cfg-user-pat", label: "允许普通学员创建个人 API 密钥（PAT）", desc: "仅限本人学习资产同步，禁止考场与刷学时", checked: Boolean(cfg.allowUserApiKeys), variant: "row", size: "sm" })}
      ${renderSwitchHtml({ id: "site-cfg-student-dm", label: "允许同学使用站内私信", desc: "正式考场作答期间自动静默防作弊", checked: cfg.allowStudentDm !== false, variant: "row", size: "sm" })}
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;padding:4px 2px 0;">
        <label class="row-gap" style="gap:8px;font-size:0.8rem;">
          <span class="muted-text">同学私信范围</span>
          <select id="site-cfg-dm-scope" style="width:190px;">
            <option value="org" ${(cfg.studentDmScope || "org") === "org" ? "selected" : ""}>仅限同班 / 同组织成员</option>
            <option value="all" ${cfg.studentDmScope === "all" ? "selected" : ""}>全站同学均可互聊</option>
          </select>
        </label>
        <div class="row-gap" style="gap:6px;">
          <button type="button" id="site-acc-reset" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>撤销改动</button>
          <button type="submit" id="site-acc-save" class="qs-btn qs-btn--secondary qs-btn--sm">权限已同步</button>
        </div>
      </div>
    </form>
  </section>
`;

export const buildSiteConfigCardHtml = (cfg = {}, maintenance = null) => {
  const notices = Array.isArray(cfg.examNotices) ? cfg.examNotices : [];
  const anns = Array.isArray(cfg.announcements) ? cfg.announcements : [];
  const hasAnn = Boolean(anns.some((a) => a.enabled !== false) || String(cfg.announcement || "").trim());
  const maintLabel = maintenance?.enabled ? "维护模式开启中 ↗" : (maintenance?.readonly ? "全站只读中 ↗" : "");
  return `
    <div class="sys-col-stack">
      <section class="panel sys-card" id="sys-ann-card">
        ${maintLabel ? `<div class="row-gap" style="justify-content:flex-end;"><button type="button" id="site-cfg-maint-btn" class="qs-tag qs-tag--bad" style="cursor:pointer;border:0;" title="点击前往服务维护调整维护模式">${maintLabel}</button></div>` : ""}
        ${buildAnnouncementsSectionHtml(anns, cfg.announcement)}
      </section>
      <section class="panel sys-card" id="sys-site-card">
        <div>
          <h3 style="margin:0;font-size:0.95rem;">品牌信息与首页考试日程</h3>
          <span class="muted-text" style="font-size:0.76rem;">站点名称、副标题、页脚备注、关于我们简介与首页考试倒计时日程</span>
        </div>
        <form id="sys-site-form" class="stack-form">
          <div class="row-gap" style="flex-wrap:wrap;">
            <label style="flex:1;min-width:140px;"><span>站点名称</span><input id="site-cfg-name" value="${escapeHtml(cfg.siteName || "QuizSprint")}" required maxlength="40"></label>
            <label style="flex:1;min-width:140px;"><span>副标题</span><input id="site-cfg-sub" value="${escapeHtml(cfg.subtitle ?? "Question Bank")}" maxlength="60"></label>
            <label style="flex:1.2;min-width:160px;"><span>页脚自定义备注（留空默认）</span><input id="site-cfg-footer" value="${escapeHtml(cfg.footerNote || "")}" placeholder="如：计科学院内部共学题库" maxlength="120"></label>
          </div>
          <label><span>关于我们页自定义简介（留空则展示默认介绍）</span><textarea id="site-cfg-about" rows="2" maxlength="1200" placeholder="例如：把笔记、题库与经验收集起来，让大家一起用、一起学习、一起进步...">${escapeHtml(cfg.aboutIntro || "")}</textarea></label>
          <div class="exam-notice-editor">
            <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
              <span style="font-size:0.8125rem;font-weight:600;">考试时间与通知信息（展示在题库首页顶部）</span>
              <div class="row-gap" style="gap:4px;">
                <button type="button" id="site-import-exams" class="qs-btn qs-btn--ghost qs-btn--sm">从在线考试导入</button>
                <button type="button" id="site-add-exam-notice" class="qs-btn qs-btn--ghost qs-btn--sm">+ 添加考试信息</button>
              </div>
            </div>
            <div id="site-exam-picker" class="sys-exam-picker" hidden></div>
            <div id="site-exam-notices-list" class="stack-form" style="gap:6px;">
              ${notices.length ? notices.map(buildExamNoticeRowHtml).join("") : EN_EMPTY_HINT}
            </div>
          </div>
          <div class="row-gap" style="justify-content:flex-end;gap:6px;">
            <button type="button" id="site-cfg-reset" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>撤销改动</button>
            <button type="submit" id="site-cfg-save" class="qs-btn qs-btn--secondary qs-btn--sm">设置已同步</button>
          </div>
        </form>
      </section>
    </div>
  `;
};

export const bindSiteConfigCard = (container, onUpdated, { announcements = [], onGoSecurity, signal } = {}) => {
  const form = container.querySelector("#sys-site-form");
  if (!form) return;
  const listEl = form.querySelector("#site-exam-notices-list");
  const pickerEl = form.querySelector("#site-exam-picker");
  const saveBtn = form.querySelector("#site-cfg-save");
  const resetBtn = form.querySelector("#site-cfg-reset");
  const guestTag = container.querySelector("#site-cfg-guest-tag");

  container.querySelector("#site-cfg-maint-btn")?.addEventListener("click", () => onGoSecurity?.(), { signal });
  bindAnnouncementsSection(container, {
    announcements,
    signal,
    onSaveList: async (nextList, msg) => {
      try {
        const res = await apiRequest("/api/admin/site", { method: "PUT", body: JSON.stringify({ announcements: nextList }), signal });
        if (!signal?.aborted) {
          window.dispatchEvent(new CustomEvent("qs-site-info-refresh"));
          showToast(msg || "站点通告已更新", "ok");
          await onUpdated?.(res.siteConfig);
        }
        return true;
      } catch (err) {
        if (!signal?.aborted) showToast(err.message, "bad");
        return false;
      }
    }
  });

  const readState = () => ({
    siteName: form.querySelector("#site-cfg-name").value.trim(),
    subtitle: form.querySelector("#site-cfg-sub").value.trim(),
    footerNote: form.querySelector("#site-cfg-footer")?.value.trim() || "",
    aboutIntro: form.querySelector("#site-cfg-about")?.value.trim() || "",
    examNotices: [...(listEl?.querySelectorAll(".exam-notice-edit-row") || [])].map((row) => ({
      title: row.querySelector(".js-en-title").value.trim(),
      timeText: row.querySelector(".js-en-time").value.trim(),
      duration: row.querySelector(".js-en-dur").value.trim(),
      note: row.querySelector(".js-en-note").value.trim()
    }))
  });
  let initialObj = readState();
  let initialSnap = JSON.stringify(initialObj);

  const syncDirty = () => {
    const dirty = JSON.stringify(readState()) !== initialSnap;
    if (saveBtn) {
      saveBtn.className = `qs-btn ${dirty ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm`;
      saveBtn.textContent = dirty ? "保存站点设置 *" : "设置已同步";
    }
    if (resetBtn) resetBtn.hidden = !dirty;
  };

  form.querySelector("#site-import-exams")?.addEventListener("click", async () => {
    if (!pickerEl) return;
    if (!pickerEl.hidden && !pickerEl.classList.contains("is-leaving")) { animateOutAndHide(pickerEl, { timeoutMs: 120 }); return; }
    showAnimated(pickerEl);
    pickerEl.innerHTML = '<div class="muted-text" style="font-size:0.75rem;">正在加载在线考试列表...</div>';
    try {
      const res = await apiRequest("/api/exams", { fresh: true, signal });
      if (signal?.aborted) return;
      const exams = (res.exams || []).slice(0, 15);
      if (!exams.length) {
        pickerEl.innerHTML = '<div class="muted-text" style="font-size:0.75rem;">暂无可导入的在线考试</div>';
        return;
      }
      const existingTitles = new Set(readState().examNotices.map((x) => x.title));
      pickerEl.innerHTML = `
        <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
          <span class="muted-text" style="font-size:0.74rem;">选择要加入首页公告日程的在线考试：</span>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-picker-close">关闭</button>
        </div>
        <div class="stack-form" style="gap:4px;">
          ${exams.map((ex, i) => {
            const st = ex.startTime ? formatShanghaiDateTime(ex.startTime).slice(0, 16) : "随时开考";
            const dur = `${Number(ex.durationMinutes || 30)} 分钟`;
            const dup = existingTitles.has(ex.title);
            return `<div class="sys-pick-row">
              <span class="sys-pick-title" title="${escapeHtml(ex.title)}">${escapeHtml(ex.title)}</span>
              <span class="muted-text" style="font-size:0.72rem;white-space:nowrap;">${escapeHtml(st)} · ${escapeHtml(dur)}</span>
              <button type="button" class="qs-btn ${dup ? "qs-btn--ghost" : "qs-btn--secondary"} qs-btn--sm js-pick-exam" data-idx="${i}">${dup ? "再次导入" : "+ 导入"}</button>
            </div>`;
          }).join("")}
        </div>
      `;
      pickerEl.querySelector(".js-picker-close")?.addEventListener("click", () => { animateOutAndHide(pickerEl, { timeoutMs: 120 }); }, { signal });
      pickerEl.querySelectorAll(".js-pick-exam").forEach((b) => b.addEventListener("click", () => {
        const ex = exams[Number(b.dataset.idx)];
        if (!ex || !listEl) return;
        if (listEl.querySelectorAll(".exam-notice-edit-row").length >= 20) return showToast("最多添加 20 条考试安排", "bad");
        listEl.querySelector(".js-en-empty")?.remove();
        listEl.insertAdjacentHTML("beforeend", buildExamNoticeRowHtml({
          title: ex.title || "",
          timeText: ex.startTime ? formatShanghaiDateTime(ex.startTime).slice(0, 16) : "",
          duration: `${Number(ex.durationMinutes || 30)} 分钟`,
          note: ex.bankName ? `题库：${ex.bankName}` : ""
        }));
        b.textContent = "已导入";
        b.disabled = true;
        syncDirty();
      }, { signal }));
    } catch (err) {
      if (!signal?.aborted) pickerEl.innerHTML = `<div class="muted-text" style="font-size:0.75rem;color:var(--bad);">${escapeHtml(err.message)}</div>`;
    }
  }, { signal });

  form.addEventListener("input", syncDirty, { signal });
  form.addEventListener("change", syncDirty, { signal });

  resetBtn?.addEventListener("click", () => {
    form.querySelector("#site-cfg-name").value = initialObj.siteName;
    form.querySelector("#site-cfg-sub").value = initialObj.subtitle;
    if (form.querySelector("#site-cfg-footer")) form.querySelector("#site-cfg-footer").value = initialObj.footerNote;
    if (form.querySelector("#site-cfg-about")) form.querySelector("#site-cfg-about").value = initialObj.aboutIntro;
    if (listEl) {
      listEl.innerHTML = initialObj.examNotices.length ? initialObj.examNotices.map(buildExamNoticeRowHtml).join("") : EN_EMPTY_HINT;
    }
    syncDirty();
  }, { signal });

  form.querySelector("#site-add-exam-notice")?.addEventListener("click", () => {
    if (!listEl) return;
    if (listEl.querySelectorAll(".exam-notice-edit-row").length >= 20) return showToast("最多添加 20 条考试安排", "bad");
    listEl.querySelector(".js-en-empty")?.remove();
    listEl.insertAdjacentHTML("beforeend", buildExamNoticeRowHtml({}));
    listEl.lastElementChild?.querySelector(".js-en-title")?.focus();
    syncDirty();
  }, { signal });

  listEl?.addEventListener("click", (e) => {
    const row = e.target.closest(".exam-notice-edit-row");
    if (!row) return;
    if (e.target.closest(".js-en-up") && row.previousElementSibling) {
      listEl.insertBefore(row, row.previousElementSibling);
      syncDirty();
      return;
    }
    if (e.target.closest(".js-en-down") && row.nextElementSibling) {
      listEl.insertBefore(row.nextElementSibling, row);
      syncDirty();
      return;
    }
    if (e.target.closest(".js-del-exam-notice")) {
      row.remove();
      if (!listEl.querySelector(".exam-notice-edit-row")) listEl.innerHTML = EN_EMPTY_HINT;
      syncDirty();
    }
  }, { signal });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const cur = readState();
    const payload = { ...cur, examNotices: cur.examNotices.filter((item) => item.title || item.timeText) };
    try {
      const res = await apiRequest("/api/admin/site", { method: "PUT", body: JSON.stringify(payload), signal });
      if (!signal?.aborted) {
        initialObj = readState();
        initialSnap = JSON.stringify(initialObj);
        syncDirty();
        window.dispatchEvent(new CustomEvent("qs-site-info-refresh"));
        showToast("站点设置已保存并实时生效", "ok");
        await onUpdated?.(res.siteConfig);
      }
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  const accForm = container.querySelector("#sys-site-access-form");
  if (accForm) {
    const accSave = accForm.querySelector("#site-acc-save");
    const accReset = accForm.querySelector("#site-acc-reset");
    const readAcc = () => ({
      allowGuestBrowse: Boolean(accForm.querySelector("#site-cfg-guest")?.checked),
      allowUserClearStats: Boolean(accForm.querySelector("#site-cfg-clear-stats")?.checked),
      allowUserApiKeys: Boolean(accForm.querySelector("#site-cfg-user-pat")?.checked),
      allowStudentDm: Boolean(accForm.querySelector("#site-cfg-student-dm")?.checked),
      studentDmScope: accForm.querySelector("#site-cfg-dm-scope")?.value === "all" ? "all" : "org"
    });
    let initAcc = readAcc();
    let initAccSnap = JSON.stringify(initAcc);
    const syncAcc = () => {
      const cur = readAcc();
      const dirty = JSON.stringify(cur) !== initAccSnap;
      if (accSave) { accSave.className = `qs-btn ${dirty ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm`; accSave.textContent = dirty ? "保存访问权限 *" : "权限已同步"; }
      if (accReset) accReset.hidden = !dirty;
      if (guestTag) { guestTag.className = `qs-tag ${cur.allowGuestBrowse ? "qs-tag--ok" : "qs-tag--warn"}`; guestTag.textContent = cur.allowGuestBrowse ? "允许访客浏览" : "仅登录可见"; }
    };
    accForm.addEventListener("change", syncAcc, { signal });
    accReset?.addEventListener("click", () => {
      accForm.querySelector("#site-cfg-guest").checked = initAcc.allowGuestBrowse;
      accForm.querySelector("#site-cfg-clear-stats").checked = initAcc.allowUserClearStats;
      accForm.querySelector("#site-cfg-user-pat").checked = initAcc.allowUserApiKeys;
      accForm.querySelector("#site-cfg-student-dm").checked = initAcc.allowStudentDm;
      accForm.querySelector("#site-cfg-dm-scope").value = initAcc.studentDmScope;
      syncAcc();
    }, { signal });
    accForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const res = await apiRequest("/api/admin/site", { method: "PUT", body: JSON.stringify(readAcc()), signal });
        if (!signal?.aborted) {
          initAcc = readAcc(); initAccSnap = JSON.stringify(initAcc); syncAcc();
          window.dispatchEvent(new CustomEvent("qs-site-info-refresh"));
          showToast("站点访问与拓展权限已保存生效", "ok");
          await onUpdated?.(res.siteConfig);
        }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
    }, { signal });
  }
};
