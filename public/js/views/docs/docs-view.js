import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { reportClientExport } from "../../api-ext.js";
import { parseHashLocation } from "../../core/router-helper.js";
import { VALID_ROUTES } from "../../core/route-registry.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { openImageLightbox } from "../../ui/dialog.js";
import { animateOutAndHide, showAnimated, triggerOneShotAnimation } from "../../ui/motion.js";
import { renderDocsArticleSkeletonHtml } from "../../ui/skeleton.js";
import { buildDocsArticleHtml, buildDocsShellHtml, buildDocsTocHtml, formatDocsMarkdownForCopy, formatDocsVoteSummary, highlightDocsTerm, renderDocsMarkdown, searchDocsIndex } from "./docs-markdown.js";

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

  container.innerHTML = buildDocsShellHtml(tree);

  const shell = container.querySelector("#docs-shell");
  const clamp = (n, min, max) => Math.max(min, Math.min(max, Math.round(n)));
  const applyWidths = (l, r) => {
    shell?.style.setProperty("--docs-left-w", `${clamp(l, 236, 400)}px`);
    shell?.style.setProperty("--docs-right-w", `${clamp(r, 180, 340)}px`);
  };
  let leftW = clamp(Number(storageGet("qs_docs_left_w", "264")) || 264, 236, 400);
  let rightW = clamp(Number(storageGet("qs_docs_right_w", "216")) || 216, 180, 340);
  applyWidths(leftW, rightW);
  const bindResizer = (el, side) => {
    if (!el) return;
    el.addEventListener("dblclick", () => {
      if (side === "left") { leftW = 264; storageSet("qs_docs_left_w", "264"); }
      else { rightW = 216; storageSet("qs_docs_right_w", "216"); }
      applyWidths(leftW, rightW);
    }, { signal });
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = side === "left" ? leftW : rightW;
      el.classList.add("is-dragging");
      document.body.style.userSelect = "none";
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        if (side === "left") leftW = clamp(startW + dx, 236, 400);
        else rightW = clamp(startW - dx, 180, 340);
        applyWidths(leftW, rightW);
      };
      const onUp = () => {
        el.classList.remove("is-dragging");
        document.body.style.userSelect = "";
        storageSet(side === "left" ? "qs_docs_left_w" : "qs_docs_right_w", String(side === "left" ? leftW : rightW));
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove, { signal });
      window.addEventListener("pointerup", onUp, { signal });
    }, { signal });
  };
  bindResizer(container.querySelector("#docs-resizer-left"), "left");
  bindResizer(container.querySelector("#docs-resizer-right"), "right");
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

  const readLocalVotes = () => { try { return JSON.parse(storageGet("qs_docs_votes", "{}") || "{}"); } catch { return {}; } };
  const saveLocalVote = (slug, vote) => { const m = readLocalVotes(); m[slug] = vote; storageSet("qs_docs_votes", JSON.stringify(m)); };

  const pageCache = new Map();
  if (preloadedPage && preloadedSlug) pageCache.set(preloadedSlug, preloadedPage);
  let activeSlug = "";
  let loadSeq = 0;
  let searchTimer = null;
  let composing = false;
  let rafId = 0;
  let currentTocIds = [];
  let searchIdx = -1;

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
    const sideScroll = container.querySelector(".docs-sidebar-scroll");
    navBtns.forEach((btn, idx) => {
      const isAct = btn.dataset.slug === slug;
      btn.classList.toggle("is-active", isAct);
      if (isAct) {
        const group = btn.closest("details.docs-nav-group");
        if (group) group.open = true;
        if (idx === 0 && sideScroll) sideScroll.scrollTop = 0;
        else btn.scrollIntoView({ block: "nearest" });
      }
    });
  };

  const syncTocActive = () => {
    rafId = 0;
    if (!scrollEl) return;
    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    const pct = maxScroll > 0 ? Math.min(100, Math.round((scrollEl.scrollTop / maxScroll) * 100)) : 0;
    const bar = container.querySelector("#docs-read-bar");
    if (bar) bar.style.width = `${pct}%`;
    const topBtn = container.querySelector("#docs-back-top");
    if (topBtn) topBtn.hidden = scrollEl.scrollTop < 320;
    if (!currentTocIds.length || !tocEl) return;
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
    scrollEl.innerHTML = buildDocsArticleHtml(page, html, readLocalVotes()[targetSlug] || "");
    triggerOneShotAnimation(scrollEl.firstElementChild, "qs-subpanel-in", { timeoutMs: 160 });
    scrollEl.scrollTop = 0;
    if (mobileTitleEl) mobileTitleEl.textContent = page.title;
    tocEl.innerHTML = buildDocsTocHtml(toc);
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
    searchIdx = hits.length ? 0 : -1;
    treeEl.hidden = true;
    searchResEl.hidden = false;
    searchResEl.innerHTML = hits.length
      ? `
        <div class="docs-search-meta">命中 ${hits.length} 篇 · ↑↓ 选择，回车打开</div>
        ${hits.map((h, i) => `
          <button type="button" class="docs-hit-item js-doc-nav ${i === 0 ? "is-selected" : ""}" data-slug="${escapeHtml(h.slug)}">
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
    if (e.target.closest("#docs-print-btn")) {
      const cur = pageCache.get(activeSlug);
      reportClientExport("export.docs_print", cur?.title || activeSlug, `打印/导出使用文档 (${activeSlug})`);
      window.print();
      return;
    }
    if (e.target.closest("#docs-copy-md")) {
      const cur = pageCache.get(activeSlug);
      if (cur?.content) {
        const theme = document.documentElement.dataset.colorScheme === "dark" ? "dark" : "light";
        const md = formatDocsMarkdownForCopy(cur.content, location.origin, theme);
        navigator.clipboard?.writeText(md)
          .then(() => showToast("已复制标准 Markdown（含图片链接）", "ok"))
          .catch(() => showToast("复制失败，请检查剪贴板权限", "bad"));
      }
      return;
    }
    const copyShotBtn = e.target.closest(".js-docs-copy-shot");
    if (copyShotBtn) {
      e.stopPropagation();
      const id = copyShotBtn.dataset.shotId || "";
      const isDark = document.documentElement.dataset.colorScheme === "dark";
      const imgUrl = `${location.origin}/api/docs/asset/${isDark ? "dark" : "light"}/${encodeURIComponent(id)}.webp`;
      navigator.clipboard?.writeText(imgUrl)
        .then(() => showToast(`已复制图片链接（${isDark ? "深色" : "浅色"}主题）`, "ok"))
        .catch(() => showToast("复制失败", "bad"));
      return;
    }
    const anchorBtn = e.target.closest(".js-docs-anchor");
    if (anchorBtn) {
      const secId = anchorBtn.dataset.anchorId || "";
      const shareUrl = `${location.origin}${location.pathname}#docs?doc=${encodeURIComponent(activeSlug)}&sec=${encodeURIComponent(secId)}`;
      navigator.clipboard?.writeText(shareUrl)
        .then(() => showToast("已复制该章节直达链接", "ok"))
        .catch(() => showToast("复制失败", "bad"));
      return;
    }
    if (e.target.closest("#docs-back-top")) { scrollEl.scrollTo({ top: 0, behavior: "smooth" }); return; }
    const voteBtn = e.target.closest(".js-doc-vote");
    if (voteBtn) {
      const box = container.querySelector("#docs-helpful");
      if (!box) return;
      const vote = voteBtn.dataset.vote === "up" ? "up" : "down";
      const prevVote = readLocalVotes()[activeSlug] || "";
      apiRequest("/api/docs/vote", { method: "POST", body: JSON.stringify({ slug: activeSlug, vote, prevVote }) }).then((res) => {
        saveLocalVote(activeSlug, vote);
        const cur = pageCache.get(activeSlug);
        if (cur && res?.stats) cur.voteStats = res.stats;
        const statEl = box.querySelector(".docs-vote-stat");
        if (statEl && res?.stats) statEl.outerHTML = formatDocsVoteSummary(res.stats);
      }).catch((err) => { showToast(err?.message || "评价同步失败", "bad"); });
      if (vote === "up") {
        const cur = pageCache.get(activeSlug);
        box.innerHTML = `<div class="docs-helpful-meta"><span style="font-size:0.8rem;color:var(--ok);">感谢反馈，已记录你的「有帮助」评价！</span>${formatDocsVoteSummary(cur?.voteStats)}</div>`;
      } else {
        box.innerHTML = `<form id="docs-fb-mini" class="row-gap" style="width:100%;gap:8px;"><input id="docs-fb-txt" type="text" maxlength="300" placeholder="已记入统计；告诉我们哪里没写清楚或需要补充（直达管理员收件箱）…" style="flex:1;min-width:160px;height:30px;font-size:0.8rem;" required><button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">提交建议</button></form>`;
        box.querySelector("#docs-fb-txt")?.focus();
        box.querySelector("#docs-fb-mini")?.addEventListener("submit", async (ev) => {
          ev.preventDefault();
          const txt = box.querySelector("#docs-fb-txt")?.value.trim();
          if (!txt) return;
          try {
            await apiRequest("/api/feedback", { method: "POST", body: JSON.stringify({ kind: "docs", content: `[文档反馈 ${activeSlug}] ${txt}`, route: `#docs?doc=${activeSlug}` }) });
            box.innerHTML = '<span style="font-size:0.8rem;color:var(--ok);">已送达管理员收件箱，感谢帮助我们改进文档！</span>';
          } catch (err) { showToast(err.message || "提交失败", "bad"); }
        }, { signal });
      }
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
      return;
    }
    if (searchResEl.hidden) return;
    const items = [...searchResEl.querySelectorAll(".docs-hit-item")];
    if (!items.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      searchIdx = (searchIdx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items.forEach((el, i) => el.classList.toggle("is-selected", i === searchIdx));
      items[searchIdx]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && searchIdx >= 0 && items[searchIdx]) {
      e.preventDefault();
      const target = items[searchIdx].dataset.slug;
      if (target) loadPage(target, { pushHash: true });
      searchInput.blur();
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
  if (ctx.routeParams?.sec && !signal.aborted) {
    scrollEl.querySelector(`#${CSS.escape(ctx.routeParams.sec)}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
};
