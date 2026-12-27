/**
 * 全站单源头逐页专属骨架屏与平滑衔接控制器（Skeleton & Transition）。
 *
 * 定位与职责：
 * - 为全站 17 个路由提供贴合各自真实栅格与视觉密度的专属骨架 HTML，消除白屏与 CLS 布局跳动；
 * - 提供 `mountWithSkeletonTransition`：
 *   - 极速返回（默认 < 60ms，如命中 SWR 缓存）时不强行闪现骨架；
 *   - 真实异步加载期间展示专属骨架，就绪后平滑淡出骨架、轻柔淡入真实内容（160~200ms），并在动效结束后清理 class；
 *   - 完整尊重 `prefers-reduced-motion: reduce` 与路由竞态中断校验。
 */

import { prefersReducedMotion } from "./motion.js";

const sk = (w, h, extra = "") =>
  `<span class="qs-sk${extra ? ` ${extra}` : ""}" style="width:${w};height:${h};" aria-hidden="true"></span>`;

const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join("");

const renderBanksSkeleton = ({ viewMode = "list" } = {}) => `
  <div class="qs-sk-col" style="flex:1;min-height:0;gap:12px;">
    <div class="qs-sk-banks-duo">
      <section class="qs-sk-pane">
        <div class="qs-sk-pane-head">
          <div class="qs-sk-row" style="flex:1;">${sk("220px", "32px")}${sk("112px", "32px", "qs-sk--pill")}</div>
          <div class="qs-sk-row qs-sk-hide-sm">${sk("74px", "30px")}${sk("74px", "30px")}</div>
        </div>
        <div class="qs-sk-pane-body">
          <div class="qs-sk-row qs-sk-row--wrap">${repeat(5, (i) => sk(`${62 + (i % 3) * 18}px`, "28px", "qs-sk--pill"))}</div>
          ${viewMode === "grid" ? `
            <div class="qs-sk-banks-grid">
              ${repeat(6, () => `
                <div class="qs-sk-bank-card">
                  <div class="qs-sk-row qs-sk-row--between">${sk("36px", "36px")}${sk("52px", "20px", "qs-sk--pill")}</div>
                  ${sk("76%", "17px")}${sk("54%", "13px")}${sk("100%", "6px", "qs-sk--pill")}
                </div>
              `)}
            </div>
          ` : `
            <div class="qs-sk-col" style="gap:8px;">
              ${repeat(6, (i) => `
                <div class="qs-sk-list-row">
                  <div class="qs-sk-row" style="flex:1;">${sk("32px", "32px")}<div class="qs-sk-col" style="flex:1;gap:5px;">${sk(`${46 + (i % 3) * 12}%`, "15px")}${sk("34%", "12px")}</div></div>
                  ${sk("88px", "6px", "qs-sk--pill qs-sk-hide-sm")}${sk("68px", "26px", "qs-sk--pill")}
                </div>
              `)}
            </div>
          `}
        </div>
      </section>
      <aside class="qs-sk-pane qs-sk-hide-md">
        <div class="qs-sk-pane-head">${sk("120px", "18px")}${sk("56px", "22px", "qs-sk--pill")}</div>
        <div class="qs-sk-pane-body">
          <div class="qs-sk-col" style="gap:8px;">${sk("74%", "20px")}${sk("48%", "13px")}${sk("100%", "8px", "qs-sk--pill")}</div>
          <div class="qs-sk-row">${sk("50%", "36px")}${sk("50%", "36px")}</div>
          <div class="qs-sk-col" style="gap:8px;">
            ${repeat(4, () => `<div class="qs-sk-list-row" style="padding:10px 12px;">${sk("24px", "24px")}${sk("62%", "14px")}</div>`)}
          </div>
        </div>
      </aside>
    </div>
  </div>
`;

const renderQboxSk = (pillW = "76px", footBtnW = "92px", hasMidPill = true, flex1 = false) => `
  <section class="qs-sk-qbox"${flex1 ? ' style="flex:1;"' : ""}>
    <div class="qs-sk-qbox-inner">
      <div class="qs-sk-row qs-sk-row--between">${sk(pillW, "22px", "qs-sk--pill")}<div class="qs-sk-row">${sk("58px", "26px")}${sk("58px", "26px")}</div></div>
      <div class="qs-sk-col" style="gap:9px;">${sk("92%", "20px")}${sk("70%", "20px")}</div>
      <div class="qs-sk-col" style="gap:10px;">
        ${repeat(4, (i) => `<div class="qs-sk-opt-item">${sk("24px", "24px", "qs-sk--circle")}${sk(`${70 - i * 6}%`, "15px")}</div>`)}
      </div>
      <div class="qs-sk-row qs-sk-row--between" style="margin-top:auto;padding-top:12px;">${sk(footBtnW, "34px")}${hasMidPill ? sk("88px", "22px", "qs-sk--pill") : ""}${sk(footBtnW, "34px")}</div>
    </div>
  </section>
`;

const renderPracticeSkeleton = ({ immersive = false, asideCollapsed = false } = {}) => `
  <div class="qs-sk-practice${immersive ? " qs-sk-practice--imm" : ""}">
    <div class="qs-sk-practice-bar">
      <div class="qs-sk-row">${sk("120px", "28px")}${sk("86px", "28px", "qs-sk--pill qs-sk-hide-sm")}</div>
      <div class="qs-sk-row">${sk("148px", "8px", "qs-sk--pill")}${sk("46px", "14px")}</div>
      <div class="qs-sk-row qs-sk-hide-sm" style="justify-content:flex-end;">${sk("72px", "28px")}${sk("72px", "28px")}</div>
    </div>
    ${immersive || asideCollapsed ? renderQboxSk("78px", "96px", true, true) : `
      <div class="qs-sk-practice-layout">
        ${renderQboxSk("76px", "92px", true, false)}
        <aside class="qs-sk-pane qs-sk-hide-md">
          <div class="qs-sk-pane-head">${sk("100%", "30px")}</div>
          <div class="qs-sk-pane-body">
            <div class="qs-sk-row qs-sk-row--between">${sk("88px", "14px")}${sk("64px", "14px")}</div>
            <div class="qs-sk-sheet-grid">${repeat(24, () => sk("100%", "34px"))}</div>
          </div>
        </aside>
      </div>
    `}
  </div>
`;

const renderExamsSkeleton = ({ examId = "", viewMode = "list" } = {}) => examId ? `
  <div class="qs-sk-exam-room">
    ${renderQboxSk("92px", "88px", false, false)}
    <aside class="qs-sk-pane qs-sk-hide-md">
      <div class="qs-sk-pane-head">${sk("96px", "18px")}${sk("72px", "26px", "qs-sk--pill")}</div>
      <div class="qs-sk-pane-body">
        ${sk("100%", "44px")}
        <div class="qs-sk-sheet-grid qs-sk-sheet-grid--5">${repeat(20, () => sk("100%", "32px"))}</div>
        <div style="margin-top:auto;">${sk("100%", "38px")}</div>
      </div>
    </aside>
  </div>
` : `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-head">
      <div class="qs-sk-row">${sk("120px", "20px")}${sk("160px", "30px", "qs-sk--pill")}</div>
      <div class="qs-sk-row qs-sk-hide-sm">${sk("92px", "30px")}${sk("92px", "30px")}</div>
    </div>
    <div class="qs-sk-pane-body">
      ${viewMode === "grid" ? `
        <div class="qs-sk-cards-grid">${repeat(6, () => `<div class="qs-sk-card qs-sk-col" style="gap:10px;"><div class="qs-sk-row qs-sk-row--between">${sk("66px", "22px", "qs-sk--pill")}${sk("58px", "16px")}</div>${sk("78%", "18px")}<div class="qs-sk-row">${sk("64px", "13px")}${sk("64px", "13px")}${sk("72px", "13px")}</div><div class="qs-sk-row qs-sk-row--between" style="padding-top:6px;">${sk("42%", "13px")}${sk("84px", "30px")}</div></div>`)}</div>
      ` : `
        <div class="qs-sk-col" style="gap:10px;">${repeat(5, (i) => `<div class="qs-sk-list-row"><div class="qs-sk-row" style="flex:1;">${sk("64px", "22px", "qs-sk--pill")}<div class="qs-sk-col" style="flex:1;gap:5px;">${sk(`${52 + (i % 3) * 12}%`, "16px")}${sk("38%", "12px")}</div></div>${sk("86px", "30px")}</div>`)}</div>
      `}
    </div>
  </section>
`;

const renderListHubSkeleton = (rows = 6) => `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-head">
      <div class="qs-sk-row" style="flex:1;">${sk("240px", "34px")}${sk("110px", "34px", "qs-sk-hide-sm")}${sk("100px", "34px", "qs-sk-hide-md")}</div>
      ${sk("82px", "32px")}
    </div>
    <div class="qs-sk-pane-body" style="gap:10px;">
      ${repeat(rows, (i) => `
        <div class="qs-sk-list-row">
          <div class="qs-sk-row" style="flex:1;">${sk("54px", "22px", "qs-sk--pill")}${sk(`${64 + (i % 3) * 10}%`, "16px")}</div>
          ${sk("72px", "22px", "qs-sk--pill qs-sk-hide-sm")}
        </div>
      `)}
    </div>
    <div class="qs-sk-pane-foot">${sk("120px", "14px")}<div class="qs-sk-row">${sk("64px", "28px")}${sk("64px", "28px")}</div></div>
  </section>
`;

const renderStatsSkeleton = () => `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-head">
      <div class="qs-sk-row">${sk("86px", "30px")}${sk("86px", "30px")}${sk("86px", "30px")}</div>
      ${sk("110px", "30px", "qs-sk-hide-sm")}
    </div>
    <div class="qs-sk-pane-body">
      <div class="qs-sk-kpi-4">
        ${repeat(4, () => `<div class="qs-sk-card qs-sk-col" style="gap:8px;">${sk("56%", "13px")}${sk("44%", "28px")}${sk("70%", "12px")}</div>`)}
      </div>
      <div class="qs-sk-bento">
        <div class="qs-sk-card qs-sk-col">
          <div class="qs-sk-row qs-sk-row--between">${sk("128px", "17px")}${sk("108px", "26px", "qs-sk--pill")}</div>
          <div class="qs-sk-chart-bars">${repeat(12, (i) => sk("100%", `${34 + ((i * 23) % 62)}%`))}</div>
        </div>
        <div class="qs-sk-card qs-sk-col">
          ${sk("110px", "17px")}
          ${repeat(5, (i) => `<div class="qs-sk-col" style="gap:6px;"><div class="qs-sk-row qs-sk-row--between">${sk("72px", "13px")}${sk("40px", "13px")}</div>${sk(`${88 - i * 11}%`, "8px", "qs-sk--pill")}</div>`)}
        </div>
      </div>
    </div>
  </section>
`;

const renderRankingSkeleton = () => `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-head">
      <div class="qs-sk-row">${sk("86px", "30px")}${sk("86px", "30px")}${sk("86px", "30px")}</div>
      <div class="qs-sk-row qs-sk-hide-sm">${sk("120px", "30px", "qs-sk--pill")}${sk("130px", "30px")}</div>
    </div>
    <div class="qs-sk-pane-body" style="gap:10px;">
      <div class="qs-sk-card qs-sk-row qs-sk-row--between" style="padding:12px 14px;">
        <div class="qs-sk-row">${sk("36px", "36px", "qs-sk--circle")}${sk("140px", "16px")}</div>
        <div class="qs-sk-row">${sk("70px", "22px", "qs-sk--pill")}${sk("70px", "22px", "qs-sk--pill")}</div>
      </div>
      ${repeat(7, (i) => `
        <div class="qs-sk-list-row">
          <div class="qs-sk-row" style="flex:1;">${sk("26px", "26px", "qs-sk--circle")}${sk("30px", "30px", "qs-sk--circle")}${sk(`${38 + (i % 4) * 10}%`, "15px")}</div>
          ${sk("100px", "14px", "qs-sk-hide-sm")}
          ${sk("64px", "22px", "qs-sk--pill")}
        </div>
      `)}
    </div>
  </section>
`;

const renderLearningSkeleton = () => `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-head">
      <div class="qs-sk-row">${repeat(5, () => sk("72px", "28px"))}</div>
      ${sk("96px", "28px", "qs-sk-hide-sm")}
    </div>
    <div class="qs-sk-pane-body" style="gap:10px;">
      <div class="qs-sk-row qs-sk-row--wrap">${sk("210px", "32px")}${sk("140px", "32px")}${sk("110px", "32px", "qs-sk-hide-sm")}</div>
      ${repeat(6, (i) => `
        <div class="qs-sk-list-row">
          <div class="qs-sk-row" style="flex:1;">${sk("54px", "22px", "qs-sk--pill")}${sk(`${62 + (i % 3) * 10}%`, "16px")}</div>
          ${sk("72px", "22px", "qs-sk--pill qs-sk-hide-sm")}
        </div>
      `)}
    </div>
  </section>
`;

const renderAccountSkeleton = () => `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-head">
      <div class="qs-sk-row">${sk("84px", "30px")}${sk("84px", "30px")}${sk("84px", "30px")}</div>
      ${sk("112px", "14px", "qs-sk-hide-sm")}
    </div>
    <div class="qs-sk-pane-body">
      <div class="qs-sk-account-wrap">
        <div class="qs-sk-card qs-sk-row qs-sk-row--between">
          <div class="qs-sk-row" style="gap:14px;">
            ${sk("56px", "56px", "qs-sk--circle")}
            <div class="qs-sk-col" style="gap:7px;">${sk("136px", "19px")}${sk("180px", "13px")}</div>
          </div>
          <div class="qs-sk-row qs-sk-hide-sm">${sk("78px", "30px")}${sk("78px", "30px")}</div>
        </div>
        <div class="qs-sk-card qs-sk-col" style="gap:14px;">
          ${sk("132px", "15px")}
          ${repeat(5, () => `<div class="qs-sk-row qs-sk-row--between"><div class="qs-sk-col" style="flex:1;gap:5px;">${sk("34%", "14px")}${sk("60%", "12px")}</div>${sk("64px", "28px", "qs-sk--pill")}</div>`)}
        </div>
      </div>
    </div>
  </section>
`;

const renderDocsSkeleton = () => `
  <div class="qs-sk-docs">
    <aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${sk("100%", "32px")}</div><div class="qs-sk-pane-body" style="gap:9px;">${sk("56%", "13px")}${repeat(7, (i) => sk(`${68 + (i % 3) * 10}%`, "24px"))}</div></aside>
    <section class="qs-sk-pane"><div class="qs-sk-pane-head">${sk("180px", "14px")}${sk("90px", "24px", "qs-sk--pill")}</div><div class="qs-sk-pane-body" style="gap:12px;">${sk("52%", "28px")}${sk("78%", "15px")}${sk("94%", "14px")}${sk("88%", "14px")}${sk("100%", "150px")}${sk("90%", "14px")}${sk("68%", "14px")}</div></section>
    <aside class="qs-sk-pane qs-sk-docs-toc qs-sk-hide-md"><div class="qs-sk-pane-head">${sk("72px", "14px")}</div><div class="qs-sk-pane-body" style="gap:9px;">${repeat(6, (i) => sk(`${78 - i * 6}%`, "14px"))}</div></aside>
  </div>
`;

const renderAdminTableSkeleton = (tabs = 3) => `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-head"><div class="qs-sk-row">${repeat(tabs, () => sk("82px", "28px"))}</div><div class="qs-sk-row qs-sk-hide-sm">${sk("180px", "30px")}${sk("86px", "30px")}</div></div>
    <div class="qs-sk-pane-body" style="gap:4px;">
      <div class="qs-sk-row qs-sk-row--wrap" style="margin-bottom:8px;">${sk("210px", "32px")}${sk("120px", "32px")}${sk("110px", "32px", "qs-sk-hide-sm")}</div>
      ${repeat(7, () => `<div class="qs-sk-table-row"><div class="qs-sk-row">${sk("28px", "28px", "qs-sk--circle")}${sk("70%", "14px")}</div>${sk("68%", "14px")}${sk("54%", "20px", "qs-sk--pill qs-sk-hide-sm")}<div class="qs-sk-row qs-sk-hide-sm" style="justify-content:flex-end;">${sk("52px", "26px")}${sk("52px", "26px")}</div></div>`)}
    </div>
    <div class="qs-sk-pane-foot">${sk("110px", "14px")}<div class="qs-sk-row">${sk("62px", "28px")}${sk("62px", "28px")}</div></div>
  </section>
`;

const renderSplitWorkbenchSkeleton = () => `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-head"><div class="qs-sk-row">${sk("110px", "28px")}${sk("90px", "28px")}${sk("90px", "28px", "qs-sk-hide-sm")}</div>${sk("100px", "30px")}</div>
    <div class="qs-sk-pane-body"><div class="qs-sk-split-2"><div class="qs-sk-card qs-sk-col">${sk("38%", "16px")}${sk("100%", "260px")}</div><div class="qs-sk-card qs-sk-col">${sk("44%", "16px")}${repeat(4, () => sk("100%", "54px"))}</div></div></div>
  </section>
`;

const renderTodoSkeleton = () => `
  <div class="qs-sk-todo">
    <aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${sk("110px", "18px")}</div><div class="qs-sk-pane-body" style="gap:9px;">${repeat(6, (i) => sk(`${70 + (i % 3) * 10}%`, "28px"))}</div></aside>
    <section class="qs-sk-pane"><div class="qs-sk-pane-head">${sk("150px", "20px")}<div class="qs-sk-row">${sk("92px", "28px")}${sk("92px", "28px", "qs-sk-hide-sm")}</div></div><div class="qs-sk-pane-body" style="gap:10px;">${sk("100%", "40px")}${repeat(6, (i) => `<div class="qs-sk-list-row"><div class="qs-sk-row" style="flex:1;">${sk("18px", "18px")}${sk(`${56 + (i % 3) * 12}%`, "15px")}</div>${sk("64px", "20px", "qs-sk--pill")}</div>`)}</div></section>
  </div>
`;

const renderMessagesSkeleton = () => `
  <div class="qs-sk-messages">
    <section class="qs-sk-pane">
      <div class="qs-sk-pane-head">${sk("92px", "18px")}${sk("68px", "26px")}</div>
      <div class="qs-sk-pane-body" style="gap:8px;">${repeat(6, () => `<div class="qs-sk-row">${sk("32px", "32px", "qs-sk--circle")}<div class="qs-sk-col" style="flex:1;gap:5px;">${sk("62%", "13px")}${sk("84%", "11px")}</div></div>`)}</div>
    </section>
    <section class="qs-sk-pane qs-sk-hide-md">
      <div class="qs-sk-pane-head">${sk("136px", "18px")}${sk("76px", "26px")}</div>
      <div class="qs-sk-pane-body" style="gap:12px;">${repeat(4, (i) => sk(`${54 + (i % 2) * 22}%`, "48px"))}</div>
    </section>
  </div>
`;

const renderAboutSkeleton = () => `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-body" style="gap:16px;">
      <div class="qs-sk-card qs-sk-col" style="gap:10px;padding:24px;">${sk("36%", "28px")}${sk("68%", "15px")}${sk("48%", "15px")}</div>
      <div class="qs-sk-cards-grid">${repeat(3, () => `<div class="qs-sk-card qs-sk-col" style="gap:8px;">${sk("34px", "34px")}${sk("58%", "17px")}${sk("88%", "13px")}${sk("72%", "13px")}</div>`)}</div>
    </div>
  </section>
`;

const renderHomeSkeleton = () => `
  <div class="home-view-scroll">
    <section class="home-banner">
      <div class="home-banner-inner">
        <div class="home-banner-copy">
          ${sk("360px", "42px")}
          ${sk("420px", "18px")}
          ${sk("520px", "46px")}
          <div class="qs-sk-row qs-sk-row--wrap" style="gap:8px;margin-top:2px;">${sk("40px", "20px")}${repeat(5, (i) => sk(`${48 + (i % 3) * 14}px`, "24px", "qs-sk--pill"))}</div>
          <div class="qs-sk-row" style="gap:14px;margin-top:6px;">${sk("104px", "36px")}${sk("240px", "16px")}</div>
        </div>
        <div class="qs-sk-card qs-sk-col" style="gap:12px;padding:20px 22px;border-radius:14px;">
          <div class="qs-sk-row qs-sk-row--between"><div class="qs-sk-row" style="gap:8px;">${sk("78px", "22px", "qs-sk--pill")}${sk("68px", "14px")}</div>${sk("64px", "14px")}</div>
          ${sk("76%", "18px")}
          <div class="qs-sk-col" style="gap:9px;margin-top:2px;">${repeat(4, (i) => `<div class="qs-sk-opt-item" style="padding:10px 12px;">${sk("20px", "20px")}${sk(`${44 + (i % 3) * 12}%`, "14px")}</div>`)}</div>
          ${sk("54%", "14px")}
        </div>
      </div>
    </section>
    <div class="home-below-wrap">
      <div class="home-sec-head">${sk("72px", "18px")}${sk("76px", "14px")}</div>
      <div class="home-trend-grid">${repeat(4, () => `<div class="home-course-card" style="pointer-events:none;min-height:132px;"><div class="qs-sk-row" style="gap:8px;">${sk("22px", "22px")}${sk("68px", "14px")}</div>${sk("72%", "18px")}${sk("86%", "13px")}<div class="qs-sk-row qs-sk-row--between" style="margin-top:auto;padding-top:8px;">${sk("76px", "12px")}${sk("68px", "13px")}</div></div>`)}</div>
    </div>
  </div>
`;

const renderDashboardSkeleton = () => `
  <section class="qs-sk-pane">
    <div class="qs-sk-pane-head"><div class="qs-sk-row">${sk("112px", "22px")}${sk("140px", "14px")}</div><div class="qs-sk-row">${sk("88px", "28px")}${sk("88px", "28px")}</div></div>
    <div class="qs-sk-pane-body" style="gap:14px;">
      <div class="qs-sk-kpi-4">${repeat(4, () => `<div class="qs-sk-card qs-sk-col" style="gap:8px;">${sk("52%", "13px")}${sk("42%", "28px")}${sk("68%", "12px")}</div>`)}</div>
      <div class="qs-sk-bento">
        <div class="qs-sk-card qs-sk-col" style="gap:10px;"><div class="qs-sk-row qs-sk-row--between">${sk("120px", "16px")}${sk("64px", "20px", "qs-sk--pill")}</div>${repeat(4, () => `<div class="qs-sk-list-row" style="padding:10px 12px;">${sk("20px", "20px", "qs-sk--circle")}${sk("64%", "14px")}${sk("56px", "22px", "qs-sk--pill")}</div>`)}</div>
        <div class="qs-sk-card qs-sk-col" style="gap:10px;"><div class="qs-sk-row qs-sk-row--between">${sk("128px", "16px")}${sk("88px", "22px", "qs-sk--pill")}</div><div class="qs-sk-chart-bars">${repeat(7, (i) => sk("100%", `${36 + ((i * 19) % 58)}%`))}</div></div>
      </div>
    </div>
  </section>
`;

const renderRecoverySkeleton = () => `
  <div class="qs-sk-col" style="max-width:680px;width:100%;margin:28px auto;padding:0 12px;gap:14px;">
    <div class="qs-sk-card qs-sk-col" style="gap:14px;padding:24px;">
      <div class="qs-sk-col" style="gap:8px;align-items:center;">${sk("180px", "26px")}${sk("64%", "14px")}</div>
      <div class="qs-sk-row" style="justify-content:center;gap:8px;">${repeat(3, () => sk("120px", "32px", "qs-sk--pill"))}</div>
      <div class="qs-sk-col" style="gap:10px;margin-top:6px;">${sk("100%", "40px")}${sk("100%", "40px")}${sk("100%", "42px")}</div>
    </div>
  </div>
`;

export const SKELETON_ROUTES = Object.freeze([
  "home", "banks", "practice", "exams", "search", "learning", "stats", "ranking",
  "account", "recovery", "about", "docs", "todo", "messages", "dashboard", "manage", "import", "users", "security", "system"
]);

/** 根据路由与上下文参数生成贴合真实页面布局结构的专属骨架 HTML */
export const renderRouteSkeletonHtml = (route = "banks", params = {}) => {
  const key = String(route || "banks");
  let inner;
  switch (key) {
    case "home": inner = renderHomeSkeleton(); break;
    case "dashboard": inner = renderDashboardSkeleton(); break;
    case "recovery": inner = renderRecoverySkeleton(); break;
    case "banks": inner = renderBanksSkeleton({ viewMode: params.viewMode || "list" }); break;
    case "practice": inner = renderPracticeSkeleton({ immersive: Boolean(params.immersive), asideCollapsed: Boolean(params.asideCollapsed) }); break;
    case "exams": inner = renderExamsSkeleton({ examId: params.examId || "", viewMode: params.viewMode || "list" }); break;
    case "search": inner = renderListHubSkeleton(6); break;
    case "learning": inner = renderLearningSkeleton(); break;
    case "stats": inner = renderStatsSkeleton(); break;
    case "ranking": inner = renderRankingSkeleton(); break;
    case "account": inner = renderAccountSkeleton(); break;
    case "legal":
    case "docs": inner = renderDocsSkeleton(); break;
    case "manage": inner = renderListHubSkeleton(7); break;
    case "import":
    case "system": inner = renderSplitWorkbenchSkeleton(); break;
    case "users": inner = renderAdminTableSkeleton(3); break;
    case "security": inner = renderAdminTableSkeleton(5); break;
    case "todo": inner = renderTodoSkeleton(); break;
    case "messages": inner = renderMessagesSkeleton(); break;
    case "about": inner = renderAboutSkeleton(); break;
    default: inner = renderBanksSkeleton(); break;
  }
  return `<div class="qs-sk-stage" data-qs-skeleton="${key}" role="status" aria-busy="true" aria-label="正在加载页面内容">${inner}</div>`;
};

/** 生成文档正文切换时的局部文章骨架（避免出现生硬的纯文本“正在加载文档…”） */
export const renderDocsArticleSkeletonHtml = () => `
  <div class="qs-sk-docs-article" role="status" aria-busy="true" aria-label="正在加载文档章节">
    ${sk("54%", "28px")}
    ${sk("78%", "15px")}
    ${sk("94%", "14px")}
    ${sk("88%", "14px")}
    ${sk("100%", "150px")}
    ${sk("90%", "14px")}
    ${sk("68%", "14px")}
  </div>
`;

/** 立即在目标容器挂载指定路由专属骨架（用于冷启动 0ms 零白屏） */
export const mountRouteSkeleton = (container, route, params = {}) => {
  if (!container) return null;
  container.innerHTML = renderRouteSkeletonHtml(route, params);
  return container.firstElementChild;
};

/** 为刚挂载的真实视图节点施加温和入场淡入（动画结束后自动清理类，避免持久合成层副作用） */
export const applyContentReveal = (container) => {
  if (!container || prefersReducedMotion()) return;
  const targets = Array.from(container.children).filter(
    (el) => el instanceof HTMLElement && !el.hidden && !el.classList.contains("modal-backdrop") && !el.classList.contains("qs-sk-stage")
  );
  for (const el of targets) {
    el.classList.remove("qs-reveal-in");
    void el.offsetWidth;
    el.classList.add("qs-reveal-in");
    const clear = () => el.classList.remove("qs-reveal-in");
    el.addEventListener("animationend", clear, { once: true });
    setTimeout(clear, 260);
  }
};

/**
 * 骨架屏 → 真实内容零延迟交叉淡出衔接：
 * - 将已被视图替换脱离的旧骨架以 `pointer-events: none` 浮层平滑淡出（140ms），同时让真实内容在下方轻柔淡入（200ms）；
 * - 零交互阻塞、零空白回落，并完整尊重 `prefers-reduced-motion: reduce`。
 */
export const crossFadeOutSkeleton = (container, prevStage) => {
  if (!container) return;
  if (prefersReducedMotion()) return;
  applyContentReveal(container);
  if (!prevStage || !(prevStage instanceof HTMLElement) || prevStage.isConnected) return;
  const cs = typeof getComputedStyle === "function" ? getComputedStyle(container) : null;
  if (cs) {
    prevStage.style.top = cs.paddingTop;
    prevStage.style.right = cs.paddingRight;
    prevStage.style.bottom = cs.paddingBottom;
    prevStage.style.left = cs.paddingLeft;
  }
  prevStage.classList.add("is-leaving-overlay");
  prevStage.setAttribute("aria-hidden", "true");
  container.appendChild(prevStage);
  void prevStage.offsetWidth;
  prevStage.classList.add("is-leaving");
  const removeStage = (e) => {
    if (e && e.target !== prevStage) return;
    if (prevStage.parentNode === container) prevStage.remove();
  };
  prevStage.addEventListener("transitionend", removeStage);
  setTimeout(() => {
    prevStage.removeEventListener("transitionend", removeStage);
    if (prevStage.parentNode === container) prevStage.remove();
  }, 190);
};

/**
 * 骨架屏 → 真实内容平滑衔接统一封装：
 * - `delayMs`（默认 60ms）内完成且当前无骨架时不强行闪现骨架；
 * - 若已展示骨架，在任务结束后温和淡出骨架、随后渲染真实内容并施加轻量入场淡入。
 */
export const mountWithSkeletonTransition = async ({
  container,
  route,
  params = {},
  load,
  render,
  isStale = () => false,
  delayMs = 60,
  minShowMs = 110,
  immediate = false
}) => {
  const existingSk = container?.querySelector?.(":scope > .qs-sk-stage:not(.is-leaving-overlay)");
  let skeletonShownAt = existingSk ? Date.now() : 0;
  let shown = Boolean(existingSk);
  let timer = null;

  const showNow = () => {
    if (shown || isStale() || !container) return;
    shown = true;
    skeletonShownAt = Date.now();
    mountRouteSkeleton(container, route, params);
  };

  if (immediate && !shown) showNow();
  else if (!shown && delayMs >= 0) timer = setTimeout(showNow, delayMs);

  let data;
  try {
    data = await load();
  } finally {
    if (timer) { clearTimeout(timer); timer = null; }
  }
  if (isStale()) return { skipped: true, showedSkeleton: shown };

  if (shown && !prefersReducedMotion()) {
    const elapsed = Date.now() - skeletonShownAt;
    if (elapsed < minShowMs) {
      await new Promise((r) => setTimeout(r, minShowMs - elapsed));
      if (isStale()) return { skipped: true, showedSkeleton: shown };
    }
    const stage = container?.querySelector?.(":scope > .qs-sk-stage");
    if (stage) {
      stage.classList.add("is-leaving");
      await new Promise((r) => setTimeout(r, 120));
      if (isStale()) return { skipped: true, showedSkeleton: shown };
    }
  }

  await render(data);
  if (!isStale() && shown) applyContentReveal(container);
  return { skipped: false, showedSkeleton: shown, data };
};
