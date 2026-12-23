import { showToast } from "../api.js";

/** 解析查询式 Hash 深链接（兼容 #exam=xxx 与 #practice?bank=b1&mode=wrong&q=q1） */
export const parseHashLocation = (hashStr, validRoutes, fallbackRoute = "banks") => {
  const raw = String(hashStr || "").replace(/^#/, "");
  if (raw.startsWith("exam=")) {
    return { route: "exams", params: { examId: decodeURIComponent(raw.slice(5).split("&")[0]) } };
  }
  const [routePart, queryPart = ""] = raw.split("?");
  const route = validRoutes.has(routePart) ? routePart : fallbackRoute;
  const params = {};
  if (queryPart) {
    const sp = new URLSearchParams(queryPart);
    if (sp.get("bank")) params.bankId = sp.get("bank");
    if (sp.get("mode")) params.mode = sp.get("mode");
    if (sp.get("q")) {
      if (route === "search") params.query = sp.get("q");
      else params.targetQid = sp.get("q");
    }
    if (sp.get("chapter")) params.chapterFilter = sp.get("chapter");
    if (sp.get("type")) params.typeFilter = sp.get("type");
    if (sp.get("tag")) params.tagFilter = sp.get("tag");
    if (sp.get("tab")) params.tab = sp.get("tab");
    if (sp.get("doc")) params.doc = sp.get("doc");
    if (sp.get("admin")) params.admin = sp.get("admin");
  }
  return { route, params };
};

/** 将路由与可分享参数序列化为稳定 Hash */
export const buildHashForRoute = (route, params = {}) => {
  if (route === "exams" && params.examId) return `#exam=${encodeURIComponent(params.examId)}`;
  const sp = new URLSearchParams();
  if (route === "practice") {
    if (params.bankId) sp.set("bank", params.bankId);
    if (params.mode && params.mode !== "all" && params.mode !== "crossMix") sp.set("mode", params.mode);
    if (params.targetQid) sp.set("q", params.targetQid);
    if (params.chapterFilter) sp.set("chapter", params.chapterFilter);
    if (params.typeFilter) sp.set("type", params.typeFilter);
    if (params.tagFilter) sp.set("tag", params.tagFilter);
  } else if (route === "search" && params.query) {
    sp.set("q", params.query);
  } else if (["learning", "stats", "ranking", "account", "legal", "manage", "users", "security", "system"].includes(route) && params.tab) {
    sp.set("tab", params.tab);
  } else if (route === "exams" && params.admin) {
    sp.set("admin", params.admin);
  } else if (route === "docs" && params.doc) {
    sp.set("doc", params.doc);
  }
  const qs = sp.toString();
  return qs ? `#${route}?${qs}` : `#${route}`;
};

/** 注册全局代码块复制委托与 PWA Service Worker 离线支持 */
export const initGlobalHelpers = () => {
  document.addEventListener("click", (e) => {
    const copyBtn = e.target.closest(".js-copy-code");
    if (!copyBtn) return;
    const code = copyBtn.closest(".md-code-block")?.querySelector("pre code")?.textContent || "";
    if (!code) return;
    navigator.clipboard?.writeText(code)
      .then(() => showToast("代码已复制", "ok"))
      .catch(() => showToast("复制失败，请手动选中复制", "bad"));
  });

  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
};
