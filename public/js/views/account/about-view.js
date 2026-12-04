import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { openDiagnosticsModal } from "../../features/shell/diagnostics.js";
import { iconSvg } from "../../ui/icons.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openChangelogModal } from "../../features/shell/site-shell.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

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
    title: "共学笔记与题库沉淀",
    desc: "按学期与科目井然有序地沉淀大家的题库、错题与个人笔记，支持跨库搜索、笔记复用与讲义导出，让每一次整理都惠及彼此。"
  },
  {
    icon: "sparkles",
    title: "全题型刷题与艾宾浩斯复习",
    desc: "覆盖单选、多选、不定项、判断、填空、简答、实操、排序配对与交互实验题，配合间隔复习与错题清零机制，高效巩固薄弱点。"
  },
  {
    icon: "clock",
    title: "组卷自测与在线考场",
    desc: "支持个人模拟考与班级正式考场，提供定时交卷、断点续考、自动阅卷与考后错题复盘，考前自测心里更有底。"
  },
  {
    icon: "layers",
    title: "隐私优先与护眼个性体验",
    desc: "AI 助教密钥仅保存在你的浏览器本地不上传服务器；内置多套护眼底色与 360° 环形主题色轮，Logo 与全站界面随心联动。"
  }
];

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

const buildFeedbackCardHtml = (user, isAdmin, guestBlocked) => {
  const identityLabel = user
    ? `${user.nickname || user.username}（${user.username}）`
    : (isAdmin ? "管理员" : "未登录访客");
  const kindSegHtml = renderSegmentedHtml({
    items: FEEDBACK_KINDS,
    activeValue: FEEDBACK_KINDS[0].value,
    dataAttr: "fb-kind",
    ariaLabel: "反馈类型"
  });
  return `
    <section class="about-section" id="about-feedback-section">
      <div class="about-section-head">
        <div>
          <h3>联系管理员 / 反馈与建议</h3>
          <span class="muted-text" style="font-size:0.7813rem;">留言直达后台收件箱；如遇报错可附带诊断日志一键上报</span>
        </div>
        <button type="button" id="about-open-diag-btn" class="qs-btn qs-btn--secondary qs-btn--sm">问题诊断上报</button>
      </div>
      ${guestBlocked ? `
        <div class="qs-subpanel row-gap" style="justify-content:space-between;">
          <span class="muted-text" style="font-size:0.8125rem;">当前站点仅限登录用户发送站内反馈，登录后即可向管理员留言。</span>
          <button type="button" id="about-fb-login" class="qs-btn qs-btn--primary qs-btn--sm">去登录</button>
        </div>
      ` : `
        <form id="about-fb-form" class="stack-form">
          <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
            ${kindSegHtml}
            <span class="qs-tag">发送身份：${escapeHtml(identityLabel)}</span>
          </div>
          ${(!user && !isAdmin) ? `
            <label><span>你的称呼（可选，方便管理员认识你）</span>
              <input id="about-fb-guest" maxlength="32" placeholder="例如：软件 2301 小明">
            </label>
          ` : ""}
          <label><span>留言内容（最多 2000 字）</span>
            <textarea id="about-fb-content" rows="5" maxlength="2000" required placeholder="欢迎反馈错题纠错、想新增的科目题库、功能建议或任何使用问题..."></textarea>
          </label>
          <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;">
            <span id="about-fb-status" class="muted-text" style="font-size:0.78rem;">管理员可在「系统与维护」查看并回复</span>
            <button type="submit" id="about-fb-submit" class="qs-btn qs-btn--primary qs-btn--sm">发送给管理员</button>
          </div>
        </form>
        ${user ? '<div id="about-my-fb-box" class="stack-form" style="margin-top:8px;padding-top:10px;border-top:1px dashed var(--line);"></div>' : ""}
      `}
    </section>
  `;
};

const FB_STATUS_MAP = { unread: { label: "待查看", tone: "warn" }, read: { label: "已查阅", tone: "" }, resolved: { label: "已处理", tone: "ok" } };
const FB_KIND_LABEL = Object.fromEntries(FEEDBACK_KINDS.map((k) => [k.value, k.label]));

const loadMyFeedbackList = async (container, signal) => {
  const box = container.querySelector("#about-my-fb-box");
  if (!box) return;
  try {
    const res = await apiRequest("/api/user/feedback?limit=20", { fresh: true, silent: true });
    if (signal?.aborted) return;
    const items = res.items || [];
    if (!items.length) { box.innerHTML = '<div class="muted-text" style="font-size:0.8rem;">暂无本人历史反馈记录。</div>'; return; }
    box.innerHTML = `<strong style="font-size:0.85rem;">我的历史反馈与回复（${items.length}）</strong>` + items.map((it) => {
      const st = FB_STATUS_MAP[it.status] || { label: it.status, tone: "" };
      const kLbl = FB_KIND_LABEL[it.kind] || (it.kind === "diagnostics" ? "问题诊断" : "留言");
      return `
        <div class="qs-subpanel">
          <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;margin-bottom:4px;">
            <div class="row-gap"><span class="qs-tag">${escapeHtml(kLbl)}</span><span class="qs-tag ${st.tone ? `qs-tag--${st.tone}` : ""}">${st.label}</span></div>
            <span class="muted-text" style="font-size:0.75rem;">${escapeHtml(formatShanghaiDateTime(it.createdAt) || it.createdAt)}</span>
          </div>
          <div style="font-size:0.84rem;white-space:pre-wrap;word-break:break-word;">${escapeHtml(it.content)}</div>
          ${it.adminReply ? `<div style="margin-top:8px;padding:8px 10px;border-left:3px solid var(--ok);background:var(--surface);border-radius:6px;font-size:0.82rem;"><strong>管理员回复：</strong><div style="white-space:pre-wrap;margin-top:2px;">${escapeHtml(it.adminReply)}</div>${it.repliedAt ? `<div class="muted-text" style="font-size:0.72rem;margin-top:2px;">${escapeHtml(formatShanghaiDateTime(it.repliedAt))}</div>` : ""}</div>` : ""}
        </div>
      `;
    }).join("");
  } catch { box.innerHTML = ""; }
};

export const renderAboutView = (container, ctx) => {
  const { signal } = mountViewScope("about");
  const info = ctx.siteInfo || {};
  const cfg = info.siteConfig || {};
  const name = cfg.siteName || "QuizSprint";
  const sub = cfg.subtitle || "Question Bank";
  const version = info.version || "1.4.0";
  const introText = String(cfg.aboutIntro || "").trim() || DEFAULT_ABOUT_INTRO;
  const user = getCloudUser();
  const guestBlocked = cfg.allowGuestBrowse === false && !user && !ctx.isAdmin;

  container.innerHTML = `
    <div class="view-scroll" style="padding-right:4px;">
      <div class="about-shell qs-split qs-split--balanced">
        <div class="about-left-col">
          <section class="about-hero">
            <div class="about-hero-top">
              <div class="about-logo-badge">${buildAboutLogoSvg()}</div>
              <div class="about-hero-meta">
                <h1 class="about-hero-title">
                  <span>${escapeHtml(name)}</span>
                  <span class="qs-tag qs-tag--accent">v${escapeHtml(version)}</span>
                  <span class="qs-tag">由 AreaSong 设计与维护</span>
                </h1>
                <div class="about-hero-sub">${escapeHtml(sub)} · MIT License · 共学题库与笔记平台</div>
              </div>
            </div>
            <p class="about-hero-intro">${escapeHtml(introText)}</p>
            <div class="about-hero-actions">
              <button type="button" class="qs-btn qs-btn--primary qs-btn--sm" data-route="banks">返回题库中心</button>
              <button type="button" id="about-open-log" class="qs-btn qs-btn--secondary qs-btn--sm">查看更新日志</button>
              <button type="button" id="about-open-theme" class="qs-btn qs-btn--ghost qs-btn--sm">外观与环形色轮</button>
              ${ctx.isAdmin ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-route="system">后台编辑简介</button>' : ""}
            </div>
          </section>

          <section class="about-pillars" aria-label="平台特点">
            ${PILLARS.map((p) => `
              <article class="about-pillar">
                <div class="about-pillar-head">
                  <span class="about-pillar-icon" aria-hidden="true">${iconSvg(p.icon, 15)}</span>
                  <span>${escapeHtml(p.title)}</span>
                </div>
                <p>${escapeHtml(p.desc)}</p>
              </article>
            `).join("")}
          </section>

          <section class="about-section" id="about-disclaimer">
            <div class="about-section-head">
              <h3>免责声明与使用规范</h3>
              <span class="qs-tag">学习交流 · 严禁商用与作弊</span>
            </div>
            <div class="about-disclaimer-grid">
              <div class="about-disclaimer-item">
                <strong>1. 使用定位</strong>
                本平台（${escapeHtml(name)}）及配套脚本仅供创作者本人学习、技术研究与同学间日常笔记整理、复习交流使用。
              </div>
              <div class="about-disclaimer-item">
                <strong>2. 严禁用途</strong>
                严禁将本项目用于任何商业盈利、付费售卖或公开盗版传播，严禁用于任何正式考试作弊或违反法律法规与校纪校规的行为。
              </div>
              <div class="about-disclaimer-item">
                <strong>3. 内容免责</strong>
                系统本身不内置也不提供任何第三方受版权保护的真题或商业题库；所有试题与笔记均由部署者/使用者自行整理导入与维护，相关合规责任由使用者自行承担。
              </div>
              <div class="about-disclaimer-item">
                <strong>4. 隐私与自托管</strong>
                AI 大模型 API Key 仅保存于当前浏览器本地（<code>localStorage</code>），服务端不会保存或透传个人密钥；自托管部署者请妥善保管服务器凭据与数据备份。
              </div>
            </div>
          </section>
        </div>

        <aside class="about-right-col">
          ${buildFeedbackCardHtml(user, ctx.isAdmin, guestBlocked)}
        </aside>
      </div>
    </div>
  `;

  container.querySelector("#about-open-log")?.addEventListener("click", () => openChangelogModal(info, ctx.isAdmin), { signal });
  container.querySelector("#about-open-theme")?.addEventListener("click", (e) => {
    e.stopPropagation();
    document.getElementById("appearance-btn")?.click();
  }, { signal });
  container.querySelector("#about-open-diag-btn")?.addEventListener("click", () => openDiagnosticsModal(), { signal });
  container.querySelector("#about-fb-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.(), { signal });

  let selectedKind = FEEDBACK_KINDS[0].value;
  container.querySelectorAll("[data-fb-kind]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedKind = btn.dataset.fbKind;
      container.querySelectorAll("[data-fb-kind]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
    }, { signal });
  });

  container.querySelector("#about-fb-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const contentEl = container.querySelector("#about-fb-content");
    const guestEl = container.querySelector("#about-fb-guest");
    const submitBtn = container.querySelector("#about-fb-submit");
    const statusEl = container.querySelector("#about-fb-status");
    const content = contentEl?.value.trim() || "";
    if (!content) return showToast("请先填写留言内容", "bad");
    submitBtn.disabled = true;
    try {
      await apiRequest("/api/feedback", {
        method: "POST",
        body: JSON.stringify({
          kind: selectedKind,
          content,
          guestName: guestEl?.value.trim() || "",
          route: "#about"
        })
      });
      if (signal.aborted) return;
      if (contentEl) contentEl.value = "";
      if (statusEl) statusEl.textContent = "已成功送达管理员收件箱，感谢你的反馈！";
      showToast("留言已发送给管理员", "ok");
      if (user) loadMyFeedbackList(container, signal);
    } catch (err) {
      if (!signal.aborted) showToast(err.message, "bad");
    } finally {
      submitBtn.disabled = false;
    }
  }, { signal });
  if (user) loadMyFeedbackList(container, signal);
};
