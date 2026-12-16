/* 首屏无闪屏主题与 0ms 壳层/骨架预同步引导脚本（外链加载，确保主页面可开启严格 script-src 'self' CSP） */
(() => {
  try {
    const s = JSON.parse(localStorage.getItem("as_qb_v2_settings") || "null");
    const hint = JSON.parse(localStorage.getItem("as_qb_v2_shell_hint") || "null");
    const validT = { light: 1, bay: 1, leaf: 1, coral: 1, emerald: 1, plum: 1, brick: 1, citrus: 1, peacock: 1, mist: 1, paper: 1, sage: 1, midnight: 1, "deep-emerald": 1, dark: 1, chalkboard: 1, terminal: 1, gilded: 1 };
    const validA = { theme: 1, indigo: 1, cyan: 1, emerald: 1, amber: 1, rose: 1, violet: 1, crimson: 1, slate: 1, custom: 1 };
    const darkT = { dark: 1, midnight: 1, "deep-emerald": 1, chalkboard: 1, terminal: 1, gilded: 1 };
    const validR = { banks: 1, practice: 1, exams: 1, search: 1, learning: 1, stats: 1, ranking: 1, account: 1, about: 1, docs: 1, todo: 1, messages: 1, manage: 1, import: 1, users: 1, security: 1, system: 1 };
    const adminR = { manage: 1, import: 1, users: 1, security: 1, system: 1 };
    const learnR = { learning: 1, stats: 1, ranking: 1 };
    const prefT = s && s.theme;
    const t = prefT === "auto"
      ? (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "midnight" : "bay")
      : (validT[prefT] ? prefT : (s && s.eyeCare ? "paper" : "bay"));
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
    root.style.colorScheme = sch;

    // 0ms 首帧路由与壳层状态预同步（消灭顶栏错位高亮、沉浸态顶栏闪现与管理子栏跳动）
    const rawHash = String(location.hash || "").replace(/^#/, "");
    const isExamRoom = rawHash.startsWith("exam=");
    const isPracticeExam = /[?&]mode=exam(?:&|$)/.test(rawHash);
    const routePart = isExamRoom ? "exams" : rawHash.split("?")[0];
    const bootRoute = validR[routePart] ? routePart : "banks";
    const loggedIn = Boolean(hint && hint.loggedIn);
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

    if (a === "custom" && s && s.customCss) {
      const cc = s.customCss;
      [
        ["--accent", cc.accent], ["--accent-2", cc.accent2], ["--accent-hover", cc.accentHover],
        ["--accent-soft", cc.accentSoft], ["--accent-fg", cc.accentFg], ["--accent-ink", "#ffffff"],
        ["--qs-logo-start", cc.logoStart], ["--qs-logo-end", cc.logoEnd], ["--qs-logo-foreground", "#ffffff"]
      ].forEach(([k, v]) => { if (v) root.style.setProperty(k, v); });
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
      if (bootRoute === "exams" && isExamRoom) {
        return `<div class="qs-sk-exam-room"><section class="qs-sk-qbox"><div class="qs-sk-qbox-inner"><div class="qs-sk-row qs-sk-row--between">${b("92px", "24px", "qs-sk--pill")}${b("76px", "22px")}</div><div class="qs-sk-col" style="gap:9px;">${b("90%", "20px")}${b("66%", "20px")}</div><div class="qs-sk-col" style="gap:10px;">${rep(4, (i) => `<div class="qs-sk-opt-item">${b("24px", "24px", "qs-sk--circle")}${b(`${70 - i * 6}%`, "15px")}</div>`)}</div></div></section><aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${b("96px", "18px")}${b("72px", "26px", "qs-sk--pill")}</div><div class="qs-sk-pane-body">${b("100%", "44px")}<div class="qs-sk-sheet-grid qs-sk-sheet-grid--5">${rep(20, () => b("100%", "32px"))}</div></div></aside></div>`;
      }
      if (bootRoute === "docs") {
        return `<div class="qs-sk-docs"><aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${b("100%", "32px")}</div><div class="qs-sk-pane-body" style="gap:9px;">${rep(7, (i) => b(`${68 + (i % 3) * 10}%`, "24px"))}</div></aside><section class="qs-sk-pane"><div class="qs-sk-pane-head">${b("180px", "14px")}${b("90px", "24px", "qs-sk--pill")}</div><div class="qs-sk-pane-body" style="gap:12px;">${b("52%", "28px")}${b("78%", "15px")}${b("94%", "14px")}${b("100%", "150px")}${b("88%", "14px")}</div></section><aside class="qs-sk-pane qs-sk-docs-toc qs-sk-hide-md"><div class="qs-sk-pane-head">${b("72px", "14px")}</div><div class="qs-sk-pane-body" style="gap:9px;">${rep(6, (i) => b(`${78 - i * 6}%`, "14px"))}</div></aside></div>`;
      }
      if (bootRoute === "stats") {
        return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row">${b("86px", "30px")}${b("86px", "30px")}${b("86px", "30px")}</div></div><div class="qs-sk-pane-body"><div class="qs-sk-kpi-4">${rep(4, () => `<div class="qs-sk-card qs-sk-col" style="gap:8px;">${b("56%", "13px")}${b("44%", "28px")}${b("70%", "12px")}</div>`)}</div><div class="qs-sk-bento"><div class="qs-sk-card qs-sk-col">${b("128px", "17px")}<div class="qs-sk-chart-bars">${rep(12, (i) => b("100%", `${34 + ((i * 23) % 62)}%`))}</div></div><div class="qs-sk-card qs-sk-col">${b("110px", "17px")}${rep(5, (i) => b(`${88 - i * 11}%`, "14px"))}</div></div></div></section>`;
      }
      if (bootRoute === "todo" || bootRoute === "messages") {
        const cls = bootRoute === "todo" ? "qs-sk-todo" : "qs-sk-messages";
        return `<div class="${cls}"><aside class="qs-sk-pane qs-sk-hide-md"><div class="qs-sk-pane-head">${b("110px", "18px")}</div><div class="qs-sk-pane-body" style="gap:9px;">${rep(6, (i) => b(`${68 + (i % 3) * 10}%`, "28px"))}</div></aside><section class="qs-sk-pane"><div class="qs-sk-pane-head">${b("148px", "20px")}${b("86px", "28px")}</div><div class="qs-sk-pane-body" style="gap:10px;">${rep(6, (i) => `<div class="qs-sk-list-row">${b(`${56 + (i % 3) * 12}%`, "15px")}${b("64px", "20px", "qs-sk--pill")}</div>`)}</div></section></div>`;
      }
      return `<section class="qs-sk-pane"><div class="qs-sk-pane-head"><div class="qs-sk-row" style="flex:1;">${b("180px", "30px")}${b("100px", "30px", "qs-sk-hide-sm")}</div>${b("84px", "30px")}</div><div class="qs-sk-pane-body" style="gap:10px;">${rep(6, (i) => `<div class="qs-sk-list-row"><div class="qs-sk-row" style="flex:1;">${b("54px", "22px", "qs-sk--pill")}${b(`${62 + (i % 3) * 10}%`, "15px")}</div>${b("72px", "22px", "qs-sk--pill qs-sk-hide-sm")}</div>`)}</div></section>`;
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
