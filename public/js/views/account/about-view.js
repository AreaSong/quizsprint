import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { FALLBACK_APP_VERSION, renderVersionStageBadgeHtml } from "../../core/version-stage.js";
import { mountViewScope } from "../../core/view-host.js";
import { openDiagnosticsModal } from "../../features/shell/diagnostics.js";
import { openChangelogModal } from "../../features/shell/site-shell.js";
import { bindModalBackdropClose, enhanceModalBackdrop, openStaticModal } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { renderPaneHtml } from "../../ui/surfaces.js";
import { fetchPublicWishlist, mountAboutWishlistPage } from "./about-roadmap.js";

const DEFAULT_ABOUT_INTRO =
  "建立这个网站的初心很简单：把大家平时整理的笔记、题库与复习心得收集到一起，打破资料零散难找的壁垒，让每一位同学都能随时刷题、查漏补缺——一起用、一起学习、一起进步。";

const FEEDBACK_KINDS = [
  { value: "suggestion", label: "建议反馈" },
  { value: "content", label: "题库纠错" },
  { value: "bug", label: "问题求助" },
  { value: "feedback", label: "其他留言" }
];

const PILLARS = [
  {
    icon: "book",
    title: "共学题库与多词秒搜",
    desc: "按学期与科目沉淀题库、错题与个人笔记，支持空格多词组合检索、整题粘贴即搜与讲义打印。",
    tags: ["多词联合检索", "整题提纯", "讲义打印"],
    actionLabel: "进入题库",
    route: "banks"
  },
  {
    icon: "sparkles",
    title: "10 类题型沉浸刷题",
    desc: "覆盖单选、多选、不定项、判断、填空、简答、实操、排序、配对与交互实验题，右侧集成答题卡、笔记与 AI 助教。",
    tags: ["全题型支持", "沉浸专注", "AI 助教"],
    actionLabel: "开始刷题",
    route: "practice"
  },
  {
    icon: "clock",
    title: "严肃考场与防作弊守护",
    desc: "支持个人模拟考与班级正式考场，内置全屏防切屏、单设备互斥接管、隐形溯源保护、断点续考与自动/人工阅卷。",
    tags: ["全屏防切屏", "单端互斥", "隐形溯源"],
    actionLabel: "进入考场",
    route: "exams"
  },
  {
    icon: "chart",
    title: "多维学情与复习资产",
    desc: "提供 180 天热力图、四场景有效学时分布、按章节与题型掌握分析，以及错题本、收藏夹、个人笔记与班级排行。",
    tags: ["180 天热力图", "章节掌握", "错题与笔记"],
    actionLabel: "查看学情",
    route: "stats"
  },
  {
    icon: "layers",
    title: "18 套双色主题与 360° 调色",
    desc: "内置 18 套浅/深双色护眼预设与环形主题色轮，支持紧凑/标准/大字三档字号与布局密度，Logo 与全站界面实时联动。",
    tags: ["18 套双色", "环形色轮", "字号密度"],
    actionLabel: "立即调色",
    action: "theme"
  },
  {
    icon: "lock",
    title: "隐私优先与账号安全守护",
    desc: "个人 AI 密钥仅存本机浏览器不上传；支持通行密钥免密、离线扫码 2FA、在线设备管控、防篡改签名备份与导出审计留痕。",
    tags: ["通行密钥 / 2FA", "防篡改签名", "导出留痕"],
    actionLabel: "安全设置",
    route: "account",
    routeParams: { tab: "security" }
  }
];

const FB_STATUS_MAP = { unread: { label: "待查看", tone: "warn" }, read: { label: "已查阅", tone: "" }, resolved: { label: "已处理", tone: "ok" } };
const FB_KIND_LABEL = Object.fromEntries(FEEDBACK_KINDS.map((k) => [k.value, k.label]));
const fmtShortTime = (ts) => (formatShanghaiDateTime(ts) || String(ts || "")).slice(0, 16) || "-";

const buildAboutLogoSvg = () => `
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" class="quizsprint-logo-about" role="img" aria-label="QuizSprint Logo">
    <defs>
      <linearGradient id="qs-about-logo-bg" x1="0%" y1="65%" x2="100%" y2="25%">
        <stop offset="0%" stop-color="#2b5ce6" style="stop-color:var(--qs-logo-start,#2b5ce6)"/>
        <stop offset="100%" stop-color="#6366f1" style="stop-color:var(--qs-logo-end,#6366f1)"/>
      </linearGradient>
      <radialGradient id="qs-about-logo-hl" cx="0%" cy="100%" r="76%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity=".18"/>
        <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="qs-about-logo-spd" x1="0%" y1="50%" x2="100%" y2="50%">
        <stop offset="0%" stop-color="#ffffff" style="stop-color:var(--qs-logo-foreground,#ffffff)" stop-opacity=".10"/>
        <stop offset="80%" stop-color="#ffffff" style="stop-color:var(--qs-logo-foreground,#ffffff)" stop-opacity="1"/>
      </linearGradient>
    </defs>
    <rect width="256" height="256" rx="71" fill="url(#qs-about-logo-bg)"/>
    <rect width="256" height="256" rx="71" fill="url(#qs-about-logo-hl)"/>
    <path fill="#ffffff" style="fill:var(--qs-logo-foreground,#ffffff)" d="M202 124 C204 80 169 43.5 124.5 43.5 C80.5 43.5 44.5 79.5 44.5 124 C44.5 148.5 55.8 169.5 75 184 C76 185 77.2 184.8 79 184.3 L126 169.5 Q128 168.7 129.3 170.5 L151.7 199 Q156 203.8 160.4 198.6 L234 115.2 L159.8 158.7 Q158.1 160 156.5 158.1 L144.7 144.5 Q141.1 139.9 136 142.8 L98.6 162.8 Q97.4 163.4 96 162.5 C82.3 153.8 74.5 139.5 74.5 123 C74.5 94.9 96.9 73 124.5 73 C152.3 73 173 94.8 173 122 C173 130.7 171 137.9 167 144 Z"/>
    <path fill="url(#qs-about-logo-spd)" d="M49 201.4 Q47 202.1 47.1 203.5 Q47.3 205.2 51.5 204.7 L117.5 197.6 Q120.2 197.4 122 194.8 L125.1 190.5 Q129 184.3 122 185.3 Z"/>
    <path fill="url(#qs-about-logo-spd)" d="M68 214.9 Q65 215.8 66.4 218 Q67.1 219.1 70.5 218.6 L104.9 215.2 Q107.4 214.9 109.2 212.4 L111.9 208.5 Q114.1 204.5 109 205.7 Z"/>
  </svg>
`;

const loadMyFeedbackList = async (modalEl, signal) => {
  const box = modalEl.querySelector("#about-my-fb-box");
  if (!box) return;
  try {
    const res = await apiRequest("/api/user/feedback?limit=20", { fresh: true, silent: true });
    if (signal.aborted) return;
    const items = res.items || [];
    if (!items.length) {
      box.innerHTML = '<div class="about-fb-hist-title">我的历史反馈</div><div class="muted-text" style="font-size:0.8rem;line-height:1.6;">暂无历史反馈记录，发送后可在此随时查看处理状态与管理员回复。</div>';
      return;
    }
    box.innerHTML = `
      <div class="about-fb-hist-title">我的历史反馈与回复 (${items.length})</div>
      <div class="about-fb-list">
        ${items.map((it) => {
          const st = FB_STATUS_MAP[it.status] || { label: it.status, tone: "" };
          const kLbl = FB_KIND_LABEL[it.kind] || (it.kind === "diagnostics" ? "问题诊断" : "留言");
          return `
            <div class="about-fb-item">
              <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;margin-bottom:4px;">
                <div class="row-gap" style="gap:5px;"><span class="qs-tag">${escapeHtml(kLbl)}</span><span class="qs-tag ${st.tone ? `qs-tag--${st.tone}` : ""}">${escapeHtml(st.label)}</span></div>
                <span class="muted-text" style="font-size:0.74rem;">${escapeHtml(fmtShortTime(it.createdAt))}</span>
              </div>
              <div style="font-size:0.82rem;white-space:pre-wrap;word-break:break-word;line-height:1.52;">${escapeHtml(it.content)}</div>
              ${it.adminReply ? `<div class="about-fb-reply"><strong>管理员回复：</strong><div style="white-space:pre-wrap;margin-top:2px;">${escapeHtml(it.adminReply)}</div>${it.repliedAt ? `<div class="muted-text" style="font-size:0.72rem;margin-top:2px;">${escapeHtml(fmtShortTime(it.repliedAt))}</div>` : ""}</div>` : ""}
            </div>
          `;
        }).join("")}
      </div>
    `;
  } catch {
    box.innerHTML = "";
  }
};

const openFeedbackModal = (modalEl, { user, isAdmin, guestBlocked, ctx, viewSignal }) => {
  if (!modalEl) return;
  const mc = new AbortController();
  const sig = mc.signal;
  viewSignal.addEventListener("abort", () => mc.abort(), { once: true });

  const identityLabel = user
    ? `${user.nickname || user.username}（${user.username}）`
    : (isAdmin ? "管理员" : "未登录访客");
  const kindSegHtml = renderSegmentedHtml({
    items: FEEDBACK_KINDS,
    activeValue: FEEDBACK_KINDS[0].value,
    dataAttr: "fb-kind",
    ariaLabel: "反馈类型"
  });

  modalEl.innerHTML = `
    <div class="modal-card modal-shell about-fb-modal-card ${user ? "has-history" : ""}" data-modal-maximizable="0">
      <div class="modal-head">
        <div>
          <h3>联系管理员与反馈</h3>
          <div class="muted-text" style="font-size:0.76rem;margin-top:2px;">错题纠错、题库需求或使用建议；如遇报错可附带脱敏诊断日志</div>
        </div>
        <div class="modal-head-actions">
          <button type="button" id="about-open-diag-btn" class="qs-btn qs-btn--secondary qs-btn--sm">问题诊断上报</button>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-fb" data-modal-close>关闭</button>
        </div>
      </div>
      <div class="modal-body">
      ${guestBlocked ? `
        <div class="qs-subpanel row-gap" style="justify-content:space-between;margin-top:14px;">
          <span class="muted-text" style="font-size:0.8125rem;">当前站点仅限登录用户发送站内反馈，登录后即可向管理员留言。</span>
          <button type="button" id="about-fb-login" class="qs-btn qs-btn--primary qs-btn--sm">去登录</button>
        </div>
      ` : `
        <div class="about-fb-grid ${user ? "" : "is-single"}" style="margin-top:14px;">
          <form id="about-fb-form" class="stack-form">
            <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
              ${kindSegHtml}
              <span class="qs-tag">${escapeHtml(identityLabel)}</span>
            </div>
            ${(!user && !isAdmin) ? `
              <label><span>你的称呼（可选，方便管理员认识你）</span>
                <input id="about-fb-guest" maxlength="32" placeholder="例如：软件 2301 小明">
              </label>
            ` : ""}
            <div class="about-fb-field">
              <div class="about-fb-label-row">
                <label for="about-fb-content">留言内容</label>
                <span id="about-fb-count" class="muted-text">0 / 2000</span>
              </div>
              <textarea id="about-fb-content" rows="6" maxlength="2000" required placeholder="欢迎反馈错题纠错、想新增的科目题库、功能建议或任何使用问题（Ctrl / Cmd + Enter 快捷发送）..."></textarea>
            </div>
            <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
              <span id="about-fb-status" class="muted-text" style="font-size:0.75rem;">留言将送达站点管理员${user ? "，回复会同步显示在右侧" : ""}</span>
              <button type="submit" id="about-fb-submit" class="qs-btn qs-btn--primary qs-btn--sm">发送给管理员</button>
            </div>
          </form>
          ${user ? '<div id="about-my-fb-box" class="about-fb-history"><div class="muted-text" style="font-size:0.8rem;">正在加载历史反馈...</div></div>' : ""}
        </div>
      `}
      </div>
    </div>
  `;
  enhanceModalBackdrop(modalEl);
  openStaticModal(modalEl);

  const close = bindModalBackdropClose(modalEl, () => { mc.abort(); modalEl.hidden = true; modalEl.innerHTML = ""; }, { signal: viewSignal });
  modalEl.querySelectorAll(".js-close-fb").forEach((b) => b.addEventListener("click", close, { signal: sig }));

  modalEl.querySelector("#about-open-diag-btn")?.addEventListener("click", () => { close(); openDiagnosticsModal(); }, { signal: sig });
  modalEl.querySelector("#about-fb-login")?.addEventListener("click", () => { close(); ctx.onRequireUserLogin?.(); }, { signal: sig });

  let selectedKind = FEEDBACK_KINDS[0].value;
  modalEl.querySelectorAll("[data-fb-kind]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedKind = btn.dataset.fbKind;
      modalEl.querySelectorAll("[data-fb-kind]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
    }, { signal: sig });
  });

  const formEl = modalEl.querySelector("#about-fb-form");
  const contentEl = modalEl.querySelector("#about-fb-content");
  const countEl = modalEl.querySelector("#about-fb-count");
  const syncCount = () => { if (countEl && contentEl) countEl.textContent = `${contentEl.value.length} / 2000`; };
  contentEl?.focus();
  contentEl?.addEventListener("input", syncCount, { signal: sig });
  contentEl?.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); formEl?.requestSubmit(); }
  }, { signal: sig });

  formEl?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const guestEl = modalEl.querySelector("#about-fb-guest");
    const submitBtn = modalEl.querySelector("#about-fb-submit");
    const statusEl = modalEl.querySelector("#about-fb-status");
    const content = contentEl?.value.trim() || "";
    if (!content) return showToast("请先填写留言内容", "bad");
    submitBtn.disabled = true;
    try {
      await apiRequest("/api/feedback", {
        method: "POST",
        body: JSON.stringify({ kind: selectedKind, content, guestName: guestEl?.value.trim() || "", route: "#about" })
      });
      if (sig.aborted) return;
      if (contentEl) { contentEl.value = ""; syncCount(); }
      if (statusEl) statusEl.textContent = "已成功送达管理员收件箱，感谢你的反馈！";
      showToast("留言已发送给管理员", "ok");
      if (user) loadMyFeedbackList(modalEl, sig);
    } catch (err) {
      if (!sig.aborted) showToast(err.message, "bad");
    } finally {
      submitBtn.disabled = false;
    }
  }, { signal: sig });

  if (user) loadMyFeedbackList(modalEl, sig);
};

export const renderAboutView = (container, ctx) => {
  const { signal } = mountViewScope("about");
  const info = ctx.siteInfo || {};
  const cfg = info.siteConfig || {};
  const name = cfg.siteName || "QuizSprint";
  const sub = cfg.subtitle || "Question Bank";
  const version = info.version || FALLBACK_APP_VERSION;
  const introText = String(cfg.aboutIntro || "").trim() || DEFAULT_ABOUT_INTRO;
  const user = getCloudUser();
  const guestBlocked = cfg.allowGuestBrowse === false && !user && !ctx.isAdmin;
  if (String(ctx.routeParams?.tab || "") === "wishlist") {
    const headHtml = `
      <div class="row-gap" style="gap:10px;">
        <button type="button" id="about-wl-back" class="qs-btn qs-btn--ghost qs-btn--sm">← 返回关于我们</button>
        <h2 class="learn-pane-title" style="margin:0;">功能心愿单</h2>
        <span class="muted-text" style="font-size:0.78rem;">登录同学可点 ▲ 助力优先开发</span>
      </div>
      <div class="row-gap" style="gap:6px;">
        <button type="button" id="about-open-fb" class="qs-btn qs-btn--primary qs-btn--sm">提新想法</button>
      </div>
    `;
    container.innerHTML = `
      ${renderPaneHtml({ headClass: "learn-pane-head", headHtml, bodyHtml: '<div id="about-wishlist-slot"></div>', bodyClass: "about-page-body" })}
      <div id="about-fb-modal" class="modal-backdrop" hidden></div>
    `;
    container.querySelector("#about-wl-back")?.addEventListener("click", () => ctx.onNavigate?.("about", {}), { signal });
    container.querySelector("#about-open-fb")?.addEventListener("click", () => {
      openFeedbackModal(container.querySelector("#about-fb-modal"), { user, isAdmin: Boolean(ctx.isAdmin), guestBlocked, ctx, viewSignal: signal });
    }, { signal });
    mountAboutWishlistPage({
      slotEl: container.querySelector("#about-wishlist-slot"),
      isLoggedIn: Boolean(user),
      onRequireLogin: () => ctx.onRequireUserLogin?.(),
      signal
    });
    return;
  }
  const banks = Array.isArray(ctx.banks) ? ctx.banks : [];
  const subjects = Array.isArray(ctx.subjects) ? ctx.subjects : [];
  const totalQuestions = banks.reduce((sum, b) => sum + Number(b.questionCount || 0), 0);
  const showMetrics = !guestBlocked && (banks.length > 0 || subjects.length > 0);

  const heroStats = showMetrics
    ? [
        [String(subjects.length), "已建科目"],
        [String(banks.length), "沉淀题库"],
        [String(totalQuestions), "累计试题"],
        ["10 / 18", "题型 / 主题"]
      ]
    : [
        ["10 类", "全题型覆盖"],
        ["18 套", "双色主题"],
        ["离线", "2FA 扫码"],
        ["本地", "AI 密钥存储"]
      ];

  const pageBodyHtml = `
    <div class="about-canvas">
      <section class="about-hero-banner">
        <div class="about-logo-badge">${buildAboutLogoSvg()}</div>
        <div class="about-hero-main">
          <h1 class="about-hero-title">
            <span>${escapeHtml(name)}</span>
            <span class="qs-tag qs-tag--accent">v${escapeHtml(version)}</span>
            ${renderVersionStageBadgeHtml(version, { full: true })}
            <span class="qs-tag">由 AreaSong 设计与维护</span>
          </h1>
          <div class="about-hero-sub">${escapeHtml(sub)} · 保留所有权利（All Rights Reserved） · 仅限内部学习交流</div>
          <p class="about-hero-intro">${escapeHtml(introText)}</p>
          <div class="about-hero-actions">
            <button type="button" id="about-open-fb" class="qs-btn qs-btn--primary qs-btn--sm">联系与反馈</button>
            <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" data-route="docs">使用文档</button>
            <button type="button" id="about-open-log" class="qs-btn qs-btn--ghost qs-btn--sm">查看更新日志</button>
            <button type="button" id="about-open-wishlist" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>功能心愿单</button>
          </div>
        </div>
        <div class="about-hero-stats" aria-label="平台概况">
          ${heroStats.map(([val, lbl]) => `<div class="about-stat-cell"><strong>${escapeHtml(val)}</strong><span>${escapeHtml(lbl)}</span></div>`).join("")}
        </div>
      </section>

      <section class="about-sec">
        <div class="about-pillars" aria-label="平台特点">
          ${PILLARS.map((p, idx) => `
            <article class="about-pillar js-about-pillar" tabindex="0" role="button" data-pillar-idx="${idx}" aria-label="${escapeHtml(p.title)}：${escapeHtml(p.actionLabel)}">
              <div class="about-pillar-head">
                <span class="about-pillar-icon" aria-hidden="true">${iconSvg(p.icon, 15)}</span>
                <span>${escapeHtml(p.title)}</span>
              </div>
              <p>${escapeHtml(p.desc)}</p>
              <div class="about-pillar-foot">
                <div class="about-pillar-tags">
                  ${p.tags.map((t) => `<span class="about-pillar-chip">${escapeHtml(t)}</span>`).join("")}
                </div>
                <span class="about-pillar-go" aria-hidden="true">${escapeHtml(p.actionLabel)} →</span>
              </div>
            </article>
          `).join("")}
        </div>
      </section>

      <section class="about-disclaimer-box" id="about-disclaimer" aria-label="版权声明与使用规范">
        <div class="about-disclaimer-head">
          <div class="row-gap" style="gap:7px;">
            <span class="about-disclaimer-ico" aria-hidden="true">${iconSvg("shield", 14)}</span>
            <strong style="font-size:0.8125rem;color:var(--ink);">版权声明与使用规范</strong>
            <span class="muted-text" style="font-size:0.74rem;">All Rights Reserved · 禁止分发与商用</span>
          </div>
          <div class="row-gap" style="gap:4px;flex-wrap:wrap;">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-about-legal" data-ltab="terms">用户服务协议</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-about-legal" data-ltab="privacy">隐私政策</button>
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-about-legal" data-ltab="legal">法律声明与免责</button>
          </div>
        </div>
        <div class="about-disclaimer-strip">
          <div class="about-disclaimer-cell">
            <strong>01 · 使用定位</strong>
            本平台（${escapeHtml(name)}）及配套脚本仅供创作者本人及经授权的内部同学用于日常笔记整理、刷题与复习交流。
          </div>
          <div class="about-disclaimer-cell">
            <strong>02 · 版权与非分发声明</strong>
            本软件保留所有权利（All Rights Reserved）。未经书面许可，严禁复制、二次分发、商业盈利或用于正式考试作弊。
          </div>
          <div class="about-disclaimer-cell">
            <strong>03 · 内容免责</strong>
            系统本身不内置也不提供任何第三方受版权保护的真题或商业题库；所有试题与笔记均由维护者自行整理，合规责任自负。
          </div>
          <div class="about-disclaimer-cell">
            <strong>04 · 隐私与本地优先</strong>
            个人 AI 密钥仅存本机浏览器不上传；全站导出执行毫秒级审计留痕，学习进度备份附带防篡改签名且仅限本账号恢复。
          </div>
        </div>
      </section>
    </div>
  `;

  container.innerHTML = `
    ${renderPaneHtml({ bodyHtml: pageBodyHtml, bodyClass: "about-page-body" })}
    <div id="about-fb-modal" class="modal-backdrop" hidden></div>
  `;

  const modalEl = container.querySelector("#about-fb-modal");
  const wlBtn = container.querySelector("#about-open-wishlist");
  wlBtn?.addEventListener("click", () => ctx.onNavigate?.("about", { tab: "wishlist" }), { signal });
  fetchPublicWishlist(signal).then(({ enabled, items }) => {
    if (signal.aborted || !wlBtn || !enabled || !items.length) return;
    wlBtn.hidden = false;
    wlBtn.textContent = `功能心愿单 (${items.length})`;
  }).catch(() => {});
  container.querySelector("#about-open-log")?.addEventListener("click", () => openChangelogModal(info, ctx.isAdmin), { signal });
  container.querySelectorAll(".js-about-legal").forEach((b) => b.addEventListener("click", () => ctx.onNavigate?.("legal", { tab: b.dataset.ltab || "terms" }), { signal }));
  container.querySelector("#about-open-fb")?.addEventListener("click", () => {
    openFeedbackModal(modalEl, { user, isAdmin: Boolean(ctx.isAdmin), guestBlocked, ctx, viewSignal: signal });
  }, { signal });

  container.querySelectorAll(".js-about-pillar").forEach((card) => {
    card.addEventListener("pointermove", (e) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${Math.round(e.clientX - rect.left)}px`);
      card.style.setProperty("--my", `${Math.round(e.clientY - rect.top)}px`);
    }, { signal });
    const trigger = (e) => {
      const p = PILLARS[Number(card.dataset.pillarIdx)];
      if (!p) return;
      if (p.action === "theme") {
        e.stopPropagation();
        ctx.onToggleTheme?.();
        return;
      }
      if (p.route) ctx.onNavigate?.(p.route, p.routeParams || {});
    };
    card.addEventListener("click", trigger, { signal });
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); trigger(e); }
    }, { signal });
  });
};
