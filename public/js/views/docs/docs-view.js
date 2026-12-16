import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { parseHashLocation } from "../../core/router-helper.js";
import { VALID_ROUTES } from "../../core/route-registry.js";
import { mountViewScope } from "../../core/view-host.js";
import { renderDisclosureHtml } from "../../ui/controls.js";
import { openImageLightbox } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { animateOutAndHide, showAnimated, triggerOneShotAnimation } from "../../ui/motion.js";
import { renderDocsArticleSkeletonHtml } from "../../ui/skeleton.js";
import { highlightDocsTerm, renderDocsMarkdown, searchDocsIndex } from "./docs-markdown.js";

const ROLE_BADGE_MAP = Object.freeze({
  public: { label: "", cls: "" },
  scoped_admin: { label: "分级与超管", cls: "qs-tag--warn" },
  super_admin: { label: "仅超管", cls: "qs-tag--bad" }
});

const TIER_LABEL = Object.freeze({
  super_admin: { label: "全量文档（含超管）", cls: "qs-tag--ok" },
  scoped_admin: { label: "含分级管理文档", cls: "qs-tag--warn" },
  public: { label: "公开文档", cls: "" }
});

const buildTreeHtml = (sections = []) => sections.map((sec) => renderDisclosureHtml({
  className: "docs-nav-group",
  summaryClass: "docs-nav-group-head",
  bodyClass: "docs-nav-list",
  open: true,
  summaryHtml: `
    <span class="docs-nav-group-title">${escapeHtml(sec.title)}</span>
    ${sec.badge ? `<span class="docs-sec-badge">${escapeHtml(sec.badge)}</span>` : ""}
    <span class="docs-nav-chev">${iconSvg("chevronRight", 13)}</span>
  `,
  bodyHtml: (sec.pages || []).map((p) => `
    <button type="button" class="docs-nav-item js-doc-nav" data-slug="${escapeHtml(p.slug)}">
      <span class="docs-nav-txt">${escapeHtml(p.title)}</span>
      ${p.role === "super_admin" ? '<span class="docs-role-dot is-super" title="仅超级管理员可见"></span>' : (p.role === "scoped_admin" ? '<span class="docs-role-dot is-scoped" title="分级与超级管理员可见"></span>' : "")}
    </button>
  `).join("")
})).join("");

const buildTocHtml = (toc = []) => {
  if (!toc.length) return '<div class="muted-text" style="font-size:0.75rem;">本页无二级大纲</div>';
  return toc.map((h) => `
    <button type="button" class="docs-toc-item ${h.level === 3 ? "is-sub" : ""}" data-toc-id="${escapeHtml(h.id)}">
      ${escapeHtml(h.text)}
    </button>
  `).join("");
};

const buildArticleHtml = (page, html) => {
  const rb = ROLE_BADGE_MAP[page.role] || ROLE_BADGE_MAP.public;
  return `
    <div class="docs-article-wrap">
      <div class="docs-breadcrumb-bar">
        <div class="docs-breadcrumb">
          <span>${escapeHtml(page.sectionTitle)}</span>
          <span class="docs-bc-sep">/</span>
          <strong>${escapeHtml(page.title)}</strong>
          ${rb.label ? `<span class="qs-tag ${rb.cls}">${rb.label}</span>` : ""}
        </div>
        <div class="docs-meta-actions">
          <span class="muted-text docs-read-meta">约 ${page.readMinutes || 1} 分钟 · ${page.wordCount || 0} 字</span>
          <button type="button" id="docs-copy-link" class="qs-btn qs-btn--ghost qs-btn--sm">复制链接</button>
        </div>
      </div>
      <article class="docs-prose" id="docs-prose">${html}</article>
      <nav class="docs-pager" aria-label="上下篇文档导航">
        ${page.prev
          ? `<button type="button" class="docs-pager-card js-doc-nav" data-slug="${escapeHtml(page.prev.slug)}"><span class="docs-pager-dir">← 上一篇</span><strong>${escapeHtml(page.prev.title)}</strong><span class="docs-pager-sec">${escapeHtml(page.prev.sectionTitle)}</span></button>`
          : '<div></div>'}
        ${page.next
          ? `<button type="button" class="docs-pager-card is-next js-doc-nav" data-slug="${escapeHtml(page.next.slug)}"><span class="docs-pager-dir">下一篇 →</span><strong>${escapeHtml(page.next.title)}</strong><span class="docs-pager-sec">${escapeHtml(page.next.sectionTitle)}</span></button>`
          : '<div></div>'}
      </nav>
    </div>
  `;
};

const buildShellHtml = (tree) => {
  const tier = TIER_LABEL[tree.roleTier] || TIER_LABEL.public;
  const totalDocs = (tree.sections || []).reduce((sum, s) => sum + (s.pages?.length || 0), 0);
  return `
    <section class="docs-shell" id="docs-shell">
      <div class="docs-mobile-bar">
        <button type="button" id="docs-drawer-btn" class="qs-btn qs-btn--ghost qs-btn--sm">☰ 文档目录</button>
        <span id="docs-mobile-title" class="docs-mobile-title">使用文档</span>
      </div>
      <div class="docs-drawer-backdrop" id="docs-backdrop" hidden></div>
      <aside class="docs-sidebar" id="docs-sidebar" aria-label="文档目录导航">
        <div class="docs-sidebar-head">
          <div class="row-gap" style="gap:6px;min-width:0;">
            <strong>使用文档</strong>
            <span class="qs-tag ${tier.cls}">${tier.label}</span>
          </div>
          <button type="button" id="docs-drawer-close" class="qs-btn qs-btn--ghost qs-btn--sm docs-mobile-only">关闭</button>
        </div>
        <div class="docs-search-box">
          <input id="docs-search" type="text" autocomplete="off" placeholder="搜索文档内容… (⌘K)">
          <button type="button" id="docs-search-clear" class="docs-search-clear" title="清空搜索" aria-label="清空搜索" hidden>×</button>
        </div>
        <div class="docs-sidebar-scroll">
          <nav id="docs-tree" class="docs-tree">${buildTreeHtml(tree.sections)}</nav>
          <div id="docs-search-res" class="docs-search-res" hidden></div>
        </div>
        <div class="docs-sidebar-foot">共 ${totalDocs} 篇文档 · 按角色权限隔离</div>
      </aside>
      <main class="docs-main" id="docs-main">
        <div class="docs-article-scroll" id="docs-article-scroll">
          ${renderDocsArticleSkeletonHtml()}
        </div>
      </main>
      <aside class="docs-toc-rail" aria-label="本页大纲">
        <div class="docs-toc-head">本页大纲</div>
        <nav class="docs-toc-list" id="docs-toc-list"></nav>
      </aside>
    </section>
  `;
};

/** 内置三栏交互式使用文档中心（#docs） */
export const renderDocsView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("docs");
  const requestedSlug = String(ctx.routeParams?.doc || "").trim();

  // 若 URL 已指定章节，则并行拉取目录树与正文，避免串行两段等待和“正在加载文档…”闪现
  let tree;
  let preloadedPage = null;
  let preloadedSlug = "";
  try {
    if (requestedSlug) {
      const [treeRes, pageRes] = await Promise.all([
        apiRequest("/api/docs/tree", { signal }),
        apiRequest(`/api/docs/page?slug=${encodeURIComponent(requestedSlug)}`, { signal }).catch(() => null)
      ]);
      tree = treeRes;
      if (pageRes?.page) { preloadedPage = pageRes.page; preloadedSlug = requestedSlug; }
    } else {
      tree = await apiRequest("/api/docs/tree?withDefault=1", { signal });
      if (tree?.defaultPage?.slug) {
        preloadedPage = tree.defaultPage;
        preloadedSlug = tree.defaultPage.slug;
      } else if (!signal.aborted && tree?.defaultSlug) {
        const pageRes = await apiRequest(`/api/docs/page?slug=${encodeURIComponent(tree.defaultSlug)}`, { signal }).catch(() => null);
        if (pageRes?.page) { preloadedPage = pageRes.page; preloadedSlug = tree.defaultSlug; }
      }
    }
  } catch (err) {
    if (signal.aborted) return;
    container.innerHTML = `<div class="qs-pane"><div class="qs-pane-body"><div class="empty-state"><strong>文档目录加载失败</strong><p class="muted-text" style="margin:0;">${escapeHtml(err?.message || "请稍后重试")}</p></div></div></div>`;
    return;
  }
  if (signal.aborted) return;

  container.innerHTML = buildShellHtml(tree);

  const shell = container.querySelector("#docs-shell");
  const sidebar = container.querySelector("#docs-sidebar");
  const backdrop = container.querySelector("#docs-backdrop");
  const mobileTitleEl = container.querySelector("#docs-mobile-title");
  const searchInput = container.querySelector("#docs-search");
  const searchClearBtn = container.querySelector("#docs-search-clear");
  const treeEl = container.querySelector("#docs-tree");
  const searchResEl = container.querySelector("#docs-search-res");
  const scrollEl = container.querySelector("#docs-article-scroll");
  const tocEl = container.querySelector("#docs-toc-list");
  const navBtns = [...treeEl.querySelectorAll(".js-doc-nav")];

  const pageCache = new Map();
  if (preloadedPage && preloadedSlug) pageCache.set(preloadedSlug, preloadedPage);
  let activeSlug = "";
  let loadSeq = 0;
  let searchTimer = null;
  let composing = false;
  let rafId = 0;
  let currentTocIds = [];

  const openShotLightbox = (shotEl) => {
    const id = shotEl?.dataset?.shotId;
    if (!id) return;
    const cap = shotEl.dataset.shotCap || "";
    const ready = shotEl.querySelector(".docs-shot-frame")?.dataset.shotReady;
    const isDark = ready === "dark" || (ready !== "light" && document.documentElement.dataset.colorScheme === "dark");
    const src = `/api/docs/asset/${isDark ? "dark" : "light"}/${encodeURIComponent(id)}.webp`;
    openImageLightbox(src, `${cap ? `${cap}（` : ""}${isDark ? "深色主题" : "浅色主题"}${cap ? "）" : ""}`, { signal });
  };

  onCleanup(() => {
    clearTimeout(searchTimer);
    if (rafId) cancelAnimationFrame(rafId);
  });

  const setDrawerOpen = (open) => {
    const isOpen = Boolean(open);
    sidebar?.classList.toggle("is-open", isOpen);
    if (!backdrop) return;
    if (isOpen) showAnimated(backdrop);
    else animateOutAndHide(backdrop, { timeoutMs: 150 });
  };

  const syncActiveNav = (slug) => {
    navBtns.forEach((btn) => {
      const isAct = btn.dataset.slug === slug;
      btn.classList.toggle("is-active", isAct);
      if (isAct) {
        const group = btn.closest("details.docs-nav-group");
        if (group) group.open = true;
      }
    });
  };

  const syncTocActive = () => {
    rafId = 0;
    if (!currentTocIds.length || !scrollEl || !tocEl) return;
    const topEdge = scrollEl.getBoundingClientRect().top + 88;
    let activeId = currentTocIds[0];
    for (const id of currentTocIds) {
      const el = scrollEl.querySelector(`#${CSS.escape(id)}`);
      if (el && el.getBoundingClientRect().top <= topEdge) activeId = id;
    }
    tocEl.querySelectorAll(".docs-toc-item").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tocId === activeId);
    });
  };

  const loadPage = async (slug, { pushHash = true } = {}) => {
    const targetSlug = slug || tree.defaultSlug;
    if (!targetSlug) {
      scrollEl.innerHTML = '<div class="docs-loading muted-text">暂无可查阅文档。</div>';
      return;
    }
    if (activeSlug === targetSlug && pageCache.has(targetSlug)) {
      setDrawerOpen(false);
      return;
    }
    const seq = ++loadSeq;
    activeSlug = targetSlug;
    syncActiveNav(targetSlug);
    setDrawerOpen(false);

    if (pushHash) {
      const nextHash = `#docs?doc=${encodeURIComponent(targetSlug)}`;
      if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
    }

    let page = pageCache.get(targetSlug);
    if (!page) {
      const artSkTimer = setTimeout(() => {
        if (!signal.aborted && seq === loadSeq) scrollEl.innerHTML = renderDocsArticleSkeletonHtml();
      }, 60);
      try {
        const res = await apiRequest(`/api/docs/page?slug=${encodeURIComponent(targetSlug)}`, { signal });
        clearTimeout(artSkTimer);
        if (signal.aborted || seq !== loadSeq) return;
        page = res.page;
        pageCache.set(targetSlug, page);
      } catch (err) {
        clearTimeout(artSkTimer);
        if (signal.aborted || seq !== loadSeq) return;
        const is403 = err?.status === 403;
        scrollEl.innerHTML = `
          <div class="docs-article-wrap">
            <div class="docs-error-card">
              <strong>${is403 ? "无权查阅该文档" : "文档加载失败"}</strong>
              <p class="muted-text" style="margin:6px 0 12px;">${escapeHtml(err?.message || "未找到对应章节或权限不足")}</p>
              ${tree.defaultSlug && targetSlug !== tree.defaultSlug ? `<button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-doc-nav" data-slug="${escapeHtml(tree.defaultSlug)}">返回文档首页</button>` : ""}
            </div>
          </div>
        `;
        tocEl.innerHTML = "";
        currentTocIds = [];
        return;
      }
    }

    const { html, toc } = renderDocsMarkdown(page.content);
    scrollEl.innerHTML = buildArticleHtml(page, html);
    triggerOneShotAnimation(scrollEl.firstElementChild, "qs-subpanel-in", { timeoutMs: 160 });
    scrollEl.scrollTop = 0;
    if (mobileTitleEl) mobileTitleEl.textContent = page.title;
    tocEl.innerHTML = buildTocHtml(toc);
    currentTocIds = toc.map((t) => t.id);
    syncTocActive();
  };

  const renderSearch = (raw) => {
    const q = String(raw || "").trim();
    if (searchClearBtn) searchClearBtn.hidden = !q;
    if (!q) {
      treeEl.hidden = false;
      searchResEl.hidden = true;
      searchResEl.innerHTML = "";
      return;
    }
    const hits = searchDocsIndex(tree.searchIndex || [], q);
    treeEl.hidden = true;
    searchResEl.hidden = false;
    searchResEl.innerHTML = hits.length
      ? `
        <div class="docs-search-meta">命中 ${hits.length} 篇文档</div>
        ${hits.map((h) => `
          <button type="button" class="docs-hit-item js-doc-nav" data-slug="${escapeHtml(h.slug)}">
            <span class="docs-hit-sec">${escapeHtml(h.sectionTitle)}</span>
            <strong class="docs-hit-title">${highlightDocsTerm(h.title, q)}</strong>
            ${h.snippet ? `<span class="docs-hit-snip">${highlightDocsTerm(h.snippet, q)}</span>` : ""}
          </button>
        `).join("")}
      `
      : '<div class="docs-search-empty muted-text">没有匹配的文档内容，试试更短的关键词。</div>';
  };

  shell.addEventListener("load", (e) => {
    const img = e.target;
    if (!img.matches?.(".docs-shot-img")) return;
    const frame = img.parentElement;
    const theme = img.classList.contains("is-dark") ? "dark" : "light";
    const ready = frame.dataset.shotReady;
    frame.dataset.shotReady = ready && ready !== theme ? "both" : theme;
  }, { capture: true, signal });

  shell.addEventListener("click", (e) => {
    const navBtn = e.target.closest(".js-doc-nav, .js-doc-link");
    if (navBtn) {
      e.preventDefault();
      const target = navBtn.dataset.slug || navBtn.dataset.docSlug;
      if (target) loadPage(target, { pushHash: true });
      return;
    }
    const jumpBtn = e.target.closest(".js-app-jump");
    if (jumpBtn) {
      e.preventDefault();
      const { route, params } = parseHashLocation(jumpBtn.dataset.appHash || "", VALID_ROUTES);
      ctx.onNavigate?.(route, params);
      return;
    }
    const tocBtn = e.target.closest(".docs-toc-item");
    if (tocBtn) {
      const targetEl = scrollEl.querySelector(`#${CSS.escape(tocBtn.dataset.tocId || "")}`);
      targetEl?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (e.target.closest("#docs-copy-link")) {
      const shareUrl = `${location.origin}${location.pathname}#docs?doc=${encodeURIComponent(activeSlug)}`;
      navigator.clipboard?.writeText(shareUrl)
        .then(() => showToast("已复制当前文档直达链接", "ok"))
        .catch(() => showToast("复制失败，请手动复制地址栏链接", "bad"));
      return;
    }
    const shotEl = e.target.closest(".js-docs-shot");
    if (shotEl) openShotLightbox(shotEl);
  }, { signal });

  shell.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const shotEl = e.target.closest(".js-docs-shot");
    if (shotEl) { e.preventDefault(); openShotLightbox(shotEl); }
  }, { signal });

  container.querySelector("#docs-drawer-btn")?.addEventListener("click", () => setDrawerOpen(true), { signal });
  container.querySelector("#docs-drawer-close")?.addEventListener("click", () => setDrawerOpen(false), { signal });
  backdrop?.addEventListener("click", () => setDrawerOpen(false), { signal });

  scrollEl.addEventListener("scroll", () => {
    if (!rafId) rafId = requestAnimationFrame(syncTocActive);
  }, { signal, passive: true });

  searchInput?.addEventListener("compositionstart", () => { composing = true; }, { signal });
  searchInput?.addEventListener("compositionend", () => { composing = false; clearTimeout(searchTimer); renderSearch(searchInput.value); }, { signal });
  searchInput?.addEventListener("input", () => {
    if (composing) return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderSearch(searchInput.value), 120);
  }, { signal });
  searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && searchInput.value) {
      e.preventDefault();
      e.stopPropagation();
      searchInput.value = "";
      renderSearch("");
    }
  }, { signal });
  searchClearBtn?.addEventListener("click", () => {
    searchInput.value = "";
    renderSearch("");
    searchInput.focus();
  }, { signal });

  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (window.innerWidth <= 860) setDrawerOpen(true);
      searchInput?.focus();
      searchInput?.select();
    } else if (e.key === "Escape") {
      if (document.querySelector(".modal-backdrop:not([hidden]):not(.modal-closing)")) return;
      if (sidebar?.classList.contains("is-open")) setDrawerOpen(false);
    }
  }, { signal });

  const initialSlug = ctx.routeParams?.doc || tree.defaultSlug;
  await loadPage(initialSlug, { pushHash: Boolean(ctx.routeParams?.doc) });
};
