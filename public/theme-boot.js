/* 首屏无闪屏主题与 0ms 壳层/骨架预同步引导脚本（外链加载，确保主页面可开启严格 script-src 'self' CSP） */
(() => {
  try {
    const s = JSON.parse(localStorage.getItem("as_qb_v2_settings") || "null");
    const hint = JSON.parse(localStorage.getItem("as_qb_v2_shell_hint") || "null");
    const validT = { light: 1, bay: 1, leaf: 1, coral: 1, emerald: 1, plum: 1, brick: 1, citrus: 1, peacock: 1, mist: 1, paper: 1, sage: 1, midnight: 1, "deep-emerald": 1, dark: 1, chalkboard: 1, terminal: 1, gilded: 1 };
    const validA = { theme: 1, indigo: 1, cyan: 1, emerald: 1, amber: 1, rose: 1, violet: 1, crimson: 1, slate: 1, custom: 1 };
    const darkT = { dark: 1, midnight: 1, "deep-emerald": 1, chalkboard: 1, terminal: 1, gilded: 1 };
    const validR = { home: 1, banks: 1, practice: 1, exams: 1, search: 1, learning: 1, stats: 1, ranking: 1, account: 1, about: 1, docs: 1, legal: 1, todo: 1, messages: 1, manage: 1, import: 1, users: 1, security: 1, system: 1 };
    const adminR = { manage: 1, import: 1, users: 1, security: 1, system: 1 };
    const learnR = { learning: 1, stats: 1, ranking: 1 };
    const prefT = s && s.theme;
    const t = prefT === "auto"
      ? (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : (validT[prefT] ? prefT : (s && s.eyeCare ? "paper" : "light"));
    const a = s && validA[s.accent] ? s.accent : "theme";
    const amb = s && s.ambient === "flat" ? "flat" : "soft";
    const fs = s && (s.fontScale === "compact" || s.fontScale === "large") ? s.fontScale : "normal";
    const den = s && (s.density === "compact" || s.density === "relaxed") ? s.density : "normal";
    const sch = darkT[t] ? "dark" : "light";
    const root = document.documentElement;
    root.dataset.theme = t;
    root.dataset.colorScheme = sch;
    root.dataset.accent = a;
    root.dataset.ambient = amb;
    root.dataset.fontScale = fs;
    root.dataset.density = den;
    if (s && s.reducedMotion) root.dataset.reducedMotion = "1";
    root.style.colorScheme = sch;

    if (a === "custom" && s && s.customCss) {
      const cc = s.customCss;
      [
        ["--accent", cc.accent], ["--accent-2", cc.accent2], ["--accent-hover", cc.accentHover],
        ["--accent-soft", cc.accentSoft], ["--accent-fg", cc.accentFg], ["--accent-ink", "#ffffff"],
        ["--qs-logo-start", cc.logoStart], ["--qs-logo-end", cc.logoEnd], ["--qs-logo-foreground", "#ffffff"]
      ].forEach(([k, v]) => { if (v) root.style.setProperty(k, v); });
    }

    // 停服维护态由服务端在 <html> 直出 data-qs-maint="1"，首帧 0ms 跳过业务路由壳层与骨架屏防闪烁
    if (root.dataset.qsMaint === "1") return;

    // 0ms 首帧路由与壳层状态预同步（消灭顶栏错位高亮、沉浸态顶栏闪现与管理子栏跳动）
    const rawHash = String(location.hash || "").replace(/^#/, "");
    const isExamRoom = rawHash.startsWith("exam=");
    const isPracticeExam = /[?&]mode=exam(?:&|$)/.test(rawHash);
    const routePart = isExamRoom ? "exams" : rawHash.split("?")[0];
    const loggedIn = Boolean(hint && hint.loggedIn);
    const bootRoute = validR[routePart] ? routePart : "home";
    const bootImm = bootRoute === "practice" && Boolean(s && s.immersive) && loggedIn && !isPracticeExam;
    const bootAsideCollapsed = bootRoute === "practice" && Boolean(s && s.asideCollapsed);
    root.dataset.bootRoute = bootRoute;
    if (learnR[bootRoute]) root.dataset.bootLearning = "1";
    if (bootImm) root.dataset.bootImmersive = "1";
    if (isExamRoom && loggedIn) root.dataset.bootFocus = "1";
    if (loggedIn) root.dataset.bootLoggedIn = "1";
    if (hint && hint.canAccessAdmin) {
      const tier = hint.isAdmin ? "super" : "scoped";
      root.dataset.bootCanAdmin = tier;
      if (adminR[bootRoute]) root.dataset.bootAdmin = tier;
    }

    // 0ms 零白屏：在 HTML 解析出 #app-main 瞬间（早于 app.js 模块依赖下载）即注入贴合路由布局的轻量专属骨架
    const b = (w, h, cls) => `<span class="qs-sk${cls ? ` ${cls}` : ""}" style="width:${w};height:${h};" aria-hidden="true"></span>`;
    const rep = (n, fn) => { let out = ""; for (let i = 0; i < n; i += 1) out += fn(i); return out; };
    const buildBootSkeleton = () => {
      if (bootRoute === "banks") {
        const isGrid = localStorage.getItem("qs_banks_view_mode") === "grid";
        const body = isGrid
          ? `<div class="qs-sk-banks-grid">${rep(6, () => `<div class="qs-sk-bank-card"><div class="qs-sk-row qs-sk-row--between">${b("36px", "36px")}${b("52px", "20px", "qs-sk--pill")}</div>${b("76%", "17px")}${b("54%", "13px")}${b("100%", "6px", "qs-sk--pill")}</div>`)}</div>`
          : `<div class="qs-sk-col" style="gap:8px;">${rep(6, (i) => `<div class="qs-sk-list-row"><div class="qs-sk-row" style="flex:1;">${b("32px", "32px")}<div class="qs-sk-col" style="flex:1;gap:5px;">${b(`${44 + (i % 3) * 14}%`, "15px")}${b("32%", "12px")}</div></div>${b("88px", "6px", "qs-sk--pill qs-sk-hide-sm")}${b("68px", "26px", "qs-sk--pill")}</div>`)}</div>`;
        return `<div class="qs-sk-col" style="flex:1;min-height:0;gap:12px;"><div class="qs-sk-banks-duo"><section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row" style="flex:1;">${b("220px", "32px")}${b("112px", "32px", "qs-sk--pill")}</div><div class="qs-sk-row qs-sk-hide-sm">${b("74px", "30px")}${b("74px", "30px")}</div></div><div class="qs-sk-pane-body"><div class="qs-sk-row qs-sk-row--wrap">${rep(5, (i) => b(`${62 + (i % 3) * 18}px`, "28px", "qs-sk--pill"))}</div>${body}</div></section><aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${b("120px", "18px")}${b("56px", "22px", "qs-sk--pill")}</div><div class="qs-sk-pane-body"><div class="qs-sk-col" style="gap:8px;">${b("74%", "20px")}${b("48%", "13px")}${b("100%", "8px", "qs-sk--pill")}</div><div class="qs-sk-row">${b("50%", "36px")}${b("50%", "36px")}</div><div class="qs-sk-col" style="gap:8px;">${rep(4, () => `<div class="qs-sk-list-row" style="padding:10px 12px;">${b("24px", "24px")}${b("62%", "14px")}</div>`)}</div></div></aside></div></div>`;
      }
      if (bootRoute === "practice") {
        const qbox = `<section class="qs-sk-qbox" style="flex:1;"><div class="qs-sk-qbox-inner"><div class="qs-sk-row qs-sk-row--between">${b("76px", "22px", "qs-sk--pill")}<div class="qs-sk-row">${b("58px", "26px")}${b("58px", "26px")}</div></div><div class="qs-sk-col" style="gap:9px;">${b("92%", "20px")}${b("72%", "20px")}</div><div class="qs-sk-col" style="gap:10px;">${rep(4, (i) => `<div class="qs-sk-opt-item">${b("24px", "24px", "qs-sk--circle")}${b(`${70 - i * 6}%`, "15px")}</div>`)}</div><div class="qs-sk-row qs-sk-row--between" style="margin-top:auto;padding-top:12px;">${b("92px", "34px")}${b("88px", "22px", "qs-sk--pill")}${b("92px", "34px")}</div></div></section>`;
        const bar = `<div class="qs-sk-practice-bar"><div class="qs-sk-row">${b("120px", "28px")}${b("86px", "28px", "qs-sk--pill qs-sk-hide-sm")}</div><div class="qs-sk-row">${b("148px", "8px", "qs-sk--pill")}${b("46px", "14px")}</div><div class="qs-sk-row qs-sk-hide-sm" style="justify-content:flex-end;">${b("72px", "28px")}${b("72px", "28px")}</div></div>`;
        if (bootImm || bootAsideCollapsed) return `<div class="qs-sk-practice${bootImm ? " qs-sk-practice--imm" : ""}">${bar}${qbox}</div>`;
        return `<div class="qs-sk-practice">${bar}<div class="qs-sk-practice-layout">${qbox}<aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${b("100%", "30px")}</div><div class="qs-sk-pane-body"><div class="qs-sk-sheet-grid">${rep(24, () => b("100%", "34px"))}</div></div></aside></div></div>`;
      }
      if (bootRoute === "exams") {
        if (isExamRoom) {
          return `<div class="qs-sk-exam-room"><section class="qs-sk-qbox"><div class="qs-sk-qbox-inner"><div class="qs-sk-row qs-sk-row--between">${b("92px", "24px", "qs-sk--pill")}${b("76px", "22px")}</div><div class="qs-sk-col" style="gap:9px;">${b("90%", "20px")}${b("66%", "20px")}</div><div class="qs-sk-col" style="gap:10px;">${rep(4, (i) => `<div class="qs-sk-opt-item">${b("24px", "24px", "qs-sk--circle")}${b(`${70 - i * 6}%`, "15px")}</div>`)}</div></div></section><aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${b("96px", "18px")}${b("72px", "26px", "qs-sk--pill")}</div><div class="qs-sk-pane-body">${b("100%", "44px")}<div class="qs-sk-sheet-grid qs-sk-sheet-grid--5">${rep(20, () => b("100%", "32px"))}</div></div></aside></div>`;
        }
        const isExGrid = localStorage.getItem("qs_exams_view_mode") === "grid";
        const exBody = isExGrid
          ? `<div class="qs-sk-cards-grid">${rep(6, () => `<div class="qs-sk-card qs-sk-col" style="gap:10px;"><div class="qs-sk-row qs-sk-row--between">${b("66px", "22px", "qs-sk--pill")}${b("58px", "16px")}</div>${b("78%", "18px")}<div class="qs-sk-row">${b("64px", "13px")}${b("64px", "13px")}${b("72px", "13px")}</div><div class="qs-sk-row qs-sk-row--between" style="padding-top:6px;">${b("42%", "13px")}${b("84px", "30px")}</div></div>`)}</div>`
          : `<div class="qs-sk-col" style="gap:10px;">${rep(5, (i) => `<div class="qs-sk-list-row"><div class="qs-sk-row" style="flex:1;">${b("64px", "22px", "qs-sk--pill")}<div class="qs-sk-col" style="flex:1;gap:5px;">${b(`${52 + (i % 3) * 12}%`, "16px")}${b("38%", "12px")}</div></div>${b("86px", "30px")}</div>`)}</div>`;
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row">${b("120px", "20px")}${b("160px", "30px", "qs-sk--pill")}</div><div class="qs-sk-row qs-sk-hide-sm">${b("92px", "30px")}${b("92px", "30px")}</div></div><div class="qs-sk-pane-body">${exBody}</div></section>`;
      }
      if (bootRoute === "docs" || bootRoute === "legal") {
        return `<div class="qs-sk-docs"><aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${b("100%", "32px")}</div><div class="qs-sk-pane-body" style="gap:9px;">${rep(7, (i) => b(`${68 + (i % 3) * 10}%`, "24px"))}</div></aside><section class="qs-sk-pane"><div class="qs-sk-pane-head">${b("180px", "14px")}${b("90px", "24px", "qs-sk--pill")}</div><div class="qs-sk-pane-body" style="gap:12px;">${b("52%", "28px")}${b("78%", "15px")}${b("94%", "14px")}${b("100%", "150px")}${b("88%", "14px")}</div></section><aside class="qs-sk-pane qs-sk-docs-toc qs-sk-hide-md"><div class="qs-sk-pane-head">${b("72px", "14px")}</div><div class="qs-sk-pane-body" style="gap:9px;">${rep(6, (i) => b(`${78 - i * 6}%`, "14px"))}</div></aside></div>`;
      }
      if (bootRoute === "stats") {
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row">${b("86px", "30px")}${b("86px", "30px")}${b("86px", "30px")}</div></div><div class="qs-sk-pane-body"><div class="qs-sk-kpi-4">${rep(4, () => `<div class="qs-sk-card qs-sk-col" style="gap:8px;">${b("56%", "13px")}${b("44%", "28px")}${b("70%", "12px")}</div>`)}</div><div class="qs-sk-bento"><div class="qs-sk-card qs-sk-col">${b("128px", "17px")}<div class="qs-sk-chart-bars">${rep(12, (i) => b("100%", `${34 + ((i * 23) % 62)}%`))}</div></div><div class="qs-sk-card qs-sk-col">${b("110px", "17px")}${rep(5, (i) => b(`${88 - i * 11}%`, "14px"))}</div></div></div></section>`;
      }
      if (bootRoute === "ranking") {
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row">${b("86px", "30px")}${b("86px", "30px")}${b("86px", "30px")}</div><div class="qs-sk-row qs-sk-hide-sm">${b("120px", "30px", "qs-sk--pill")}${b("130px", "30px")}</div></div><div class="qs-sk-pane-body" style="gap:10px;"><div class="qs-sk-card qs-sk-row qs-sk-row--between" style="padding:12px 14px;"><div class="qs-sk-row">${b("36px", "36px", "qs-sk--circle")}${b("140px", "16px")}</div><div class="qs-sk-row">${b("70px", "22px", "qs-sk--pill")}${b("70px", "22px", "qs-sk--pill")}</div></div>${rep(7, (i) => `<div class="qs-sk-list-row"><div class="qs-sk-row" style="flex:1;">${b("26px", "26px", "qs-sk--circle")}${b("30px", "30px", "qs-sk--circle")}${b(`${38 + (i % 4) * 10}%`, "15px")}</div>${b("100px", "14px", "qs-sk-hide-sm")}${b("64px", "22px", "qs-sk--pill")}</div>`)}</div></section>`;
      }
      if (bootRoute === "learning") {
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row">${rep(5, () => b("72px", "28px"))}</div>${b("96px", "28px", "qs-sk-hide-sm")}</div><div class="qs-sk-pane-body" style="gap:10px;"><div class="qs-sk-row qs-sk-row--wrap">${b("210px", "32px")}${b("140px", "32px")}${b("110px", "32px", "qs-sk-hide-sm")}</div>${rep(6, (i) => `<div class="qs-sk-list-row"><div class="qs-sk-row" style="flex:1;">${b("54px", "22px", "qs-sk--pill")}${b(`${62 + (i % 3) * 10}%`, "16px")}</div>${b("72px", "22px", "qs-sk--pill qs-sk-hide-sm")}</div>`)}</div></section>`;
      }
      if (bootRoute === "account") {
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row">${b("84px", "30px")}${b("84px", "30px")}${b("84px", "30px")}</div>${b("112px", "14px", "qs-sk-hide-sm")}</div><div class="qs-sk-pane-body"><div class="qs-sk-account-wrap"><div class="qs-sk-card qs-sk-row qs-sk-row--between"><div class="qs-sk-row" style="gap:14px;">${b("56px", "56px", "qs-sk--circle")}<div class="qs-sk-col" style="gap:7px;">${b("136px", "19px")}${b("180px", "13px")}</div></div><div class="qs-sk-row qs-sk-hide-sm">${b("78px", "30px")}${b("78px", "30px")}</div></div><div class="qs-sk-card qs-sk-col" style="gap:14px;">${b("132px", "15px")}${rep(5, () => `<div class="qs-sk-row qs-sk-row--between"><div class="qs-sk-col" style="flex:1;gap:5px;">${b("34%", "14px")}${b("60%", "12px")}</div>${b("64px", "28px", "qs-sk--pill")}</div>`)}</div></div></div></section>`;
      }
      if (bootRoute === "home") {
        return `<div class="home-view-scroll"><section class="home-banner"><div class="home-banner-inner"><div class="home-banner-copy">${b("360px", "42px")}${b("420px", "18px")}${b("520px", "46px")}<div class="qs-sk-row qs-sk-row--wrap" style="gap:8px;margin-top:2px;">${b("40px", "20px")}${rep(5, (i) => b(`${48 + (i % 3) * 14}px`, "24px", "qs-sk--pill"))}</div><div class="qs-sk-row" style="gap:14px;margin-top:6px;">${b("104px", "36px")}${b("240px", "16px")}</div></div><div class="qs-sk-card qs-sk-col" style="gap:12px;padding:20px 22px;border-radius:14px;"><div class="qs-sk-row qs-sk-row--between"><div class="qs-sk-row" style="gap:8px;">${b("78px", "22px", "qs-sk--pill")}${b("68px", "14px")}</div>${b("64px", "14px")}</div>${b("76%", "18px")}<div class="qs-sk-col" style="gap:9px;margin-top:2px;">${rep(4, (i) => `<div class="qs-sk-opt-item" style="padding:10px 12px;">${b("20px", "20px")}${b(`${44 + (i % 3) * 12}%`, "14px")}</div>`)}</div>${b("54%", "14px")}</div></div></section><div class="home-below-wrap"><div class="home-sec-head">${b("72px", "18px")}${b("76px", "14px")}</div><div class="home-trend-grid">${rep(4, () => `<div class="home-course-card" style="pointer-events:none;min-height:132px;"><div class="qs-sk-row" style="gap:8px;">${b("22px", "22px")}${b("68px", "14px")}</div>${b("72%", "18px")}${b("86%", "13px")}<div class="qs-sk-row qs-sk-row--between" style="margin-top:auto;padding-top:8px;">${b("76px", "12px")}${b("68px", "13px")}</div></div>`)}</div></div></div>`;
      }
      if (bootRoute === "dashboard") {
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row">${b("112px", "22px")}${b("140px", "14px")}</div><div class="qs-sk-row">${b("88px", "28px")}${b("88px", "28px")}</div></div><div class="qs-sk-pane-body" style="gap:14px;"><div class="qs-sk-kpi-4">${rep(4, () => `<div class="qs-sk-card qs-sk-col" style="gap:8px;">${b("52%", "13px")}${b("42%", "28px")}${b("68%", "12px")}</div>`)}</div><div class="qs-sk-bento"><div class="qs-sk-card qs-sk-col" style="gap:10px;"><div class="qs-sk-row qs-sk-row--between">${b("120px", "16px")}${b("64px", "20px", "qs-sk--pill")}</div>${rep(4, () => `<div class="qs-sk-list-row" style="padding:10px 12px;">${b("20px", "20px", "qs-sk--circle")}${b("64%", "14px")}${b("56px", "22px", "qs-sk--pill")}</div>`)}</div><div class="qs-sk-card qs-sk-col" style="gap:10px;"><div class="qs-sk-row qs-sk-row--between">${b("128px", "16px")}${b("88px", "22px", "qs-sk--pill")}</div><div class="qs-sk-chart-bars">${rep(7, (i) => b("100%", `${36 + ((i * 19) % 58)}%`))}</div></div></div></div></section>`;
      }
      if (bootRoute === "recovery") {
        return `<div class="qs-sk-col" style="max-width:680px;width:100%;margin:28px auto;padding:0 12px;gap:14px;"><div class="qs-sk-card qs-sk-col" style="gap:14px;padding:24px;"><div class="qs-sk-col" style="gap:8px;align-items:center;">${b("180px", "26px")}${b("64%", "14px")}</div><div class="qs-sk-row" style="justify-content:center;gap:8px;">${rep(3, () => b("120px", "32px", "qs-sk--pill"))}</div><div class="qs-sk-col" style="gap:10px;margin-top:6px;">${b("100%", "40px")}${b("100%", "40px")}${b("100%", "42px")}</div></div></div>`;
      }
      if (bootRoute === "about") {
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-body" style="gap:16px;"><div class="qs-sk-card qs-sk-col" style="gap:10px;padding:24px;">${b("36%", "28px")}${b("68%", "15px")}${b("48%", "15px")}</div><div class="qs-sk-cards-grid">${rep(3, () => `<div class="qs-sk-card qs-sk-col" style="gap:8px;">${b("34px", "34px")}${b("58%", "17px")}${b("88%", "13px")}${b("72%", "13px")}</div>`)}</div></div></section>`;
      }
      if (bootRoute === "import" || bootRoute === "system") {
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row">${b("110px", "28px")}${b("90px", "28px")}${b("90px", "28px", "qs-sk-hide-sm")}</div>${b("100px", "30px")}</div><div class="qs-sk-pane-body"><div class="qs-sk-split-2"><div class="qs-sk-card qs-sk-col">${b("38%", "16px")}${b("100%", "260px")}</div><div class="qs-sk-card qs-sk-col">${b("44%", "16px")}${rep(4, () => b("100%", "54px"))}</div></div></div></section>`;
      }
      if (bootRoute === "users" || bootRoute === "security") {
        const tCnt = bootRoute === "security" ? 5 : 3;
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row">${rep(tCnt, () => b("82px", "28px"))}</div><div class="qs-sk-row qs-sk-hide-sm">${b("180px", "30px")}${b("86px", "30px")}</div></div><div class="qs-sk-pane-body" style="gap:4px;"><div class="qs-sk-row qs-sk-row--wrap" style="margin-bottom:8px;">${b("210px", "32px")}${b("120px", "32px")}${b("110px", "32px", "qs-sk-hide-sm")}</div>${rep(7, () => `<div class="qs-sk-table-row"><div class="qs-sk-row">${b("28px", "28px", "qs-sk--circle")}${b("70%", "14px")}</div>${b("68%", "14px")}${b("54%", "20px", "qs-sk--pill qs-sk-hide-sm")}<div class="qs-sk-row qs-sk-hide-sm" style="justify-content:flex-end;">${b("52px", "26px")}${b("52px", "26px")}</div></div>`)}</div><div class="qs-sk-pane-foot">${b("110px", "14px")}<div class="qs-sk-row">${b("62px", "28px")}${b("62px", "28px")}</div></div></section>`;
      }
      if (bootRoute === "todo") {
        return `<div class="qs-sk-todo"><aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${b("110px", "18px")}</div><div class="qs-sk-pane-body" style="gap:9px;">${rep(6, (i) => b(`${70 + (i % 3) * 10}%`, "28px"))}</div></aside><section class="qs-sk-pane"><div class="qs-sk-pane-head">${b("150px", "20px")}<div class="qs-sk-row">${b("92px", "28px")}${b("92px", "28px", "qs-sk-hide-sm")}</div></div><div class="qs-sk-pane-body" style="gap:10px;">${b("100%", "40px")}${rep(6, (i) => `<div class="qs-sk-list-row"><div class="qs-sk-row" style="flex:1;">${b("18px", "18px")}${b(`${56 + (i % 3) * 12}%`, "15px")}</div>${b("64px", "20px", "qs-sk--pill")}</div>`)}</div></section></div>`;
      }
      if (bootRoute === "messages") {
        return `<div class="qs-sk-messages"><section class="qs-sk-pane"><div class="qs-sk-pane-head">${b("92px", "18px")}${b("68px", "26px")}</div><div class="qs-sk-pane-body" style="gap:8px;">${rep(6, () => `<div class="qs-sk-row">${b("32px", "32px", "qs-sk--circle")}<div class="qs-sk-col" style="flex:1;gap:5px;">${b("62%", "13px")}${b("84%", "11px")}</div></div>`)}</div></section><section class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${b("136px", "18px")}${b("76px", "26px")}</div><div class="qs-sk-pane-body" style="gap:12px;">${rep(4, (i) => b(`${54 + (i % 2) * 22}%`, "48px"))}</div></section></div>`;
      }
      return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row" style="flex:1;">${b("240px", "34px")}${b("110px", "34px", "qs-sk-hide-sm")}${b("100px", "34px", "qs-sk-hide-md")}</div>${b("82px", "32px")}</div><div class="qs-sk-pane-body" style="gap:10px;">${rep(bootRoute === "manage" ? 7 : 6, (i) => `<div class="qs-sk-list-row"><div class="qs-sk-row" style="flex:1;">${b("54px", "22px", "qs-sk--pill")}${b(`${64 + (i % 3) * 10}%`, "16px")}</div>${b("72px", "22px", "qs-sk--pill qs-sk-hide-sm")}</div>`)}</div><div class="qs-sk-pane-foot">${b("120px", "14px")}<div class="qs-sk-row">${b("64px", "28px")}${b("64px", "28px")}</div></div></section>`;
    };

    const tryMountBootDom = () => {
      if (isExamRoom && loggedIn) {
        const ft = document.getElementById("focus-title");
        if (ft) ft.textContent = "在线考场";
      }
      const main = document.getElementById("app-main");
      if (!main) return false;
      if (bootRoute === "practice") main.classList.add("practice-full");
      if (!main.children.length) {
        main.innerHTML = `<div class="qs-sk-stage" data-qs-skeleton="${bootRoute}" data-qs-boot-sk="1" role="status" aria-busy="true" aria-label="正在加载页面内容">${buildBootSkeleton()}</div>`;
      }
      return true;
    };

    if (!tryMountBootDom() && typeof MutationObserver === "function") {
      const obs = new MutationObserver(() => { if (tryMountBootDom()) obs.disconnect(); });
      obs.observe(root, { childList: true, subtree: true });
      document.addEventListener("DOMContentLoaded", () => { tryMountBootDom(); obs.disconnect(); }, { once: true });
    }
  } catch { /* ignore */ }
})();
