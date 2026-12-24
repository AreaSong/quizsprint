import { apiRequest, escapeHtml, getCloudUser, showToast } from "../../api.js";
import { reportClientExport } from "../../api-ext.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { mountViewScope } from "../../core/view-host.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { downloadLegalPdf } from "./legal-pdf.js";

const LEGAL_DOCS = [
  { id: "terms", label: "用户服务协议", updated: "2026-12-25", effective: "2026-12-25", version: "v2026.12" },
  { id: "privacy", label: "隐私政策", updated: "2026-12-25", effective: "2026-12-25", version: "v2026.12" },
  { id: "legal", label: "法律声明与免责", updated: "2026-12-25", effective: "2026-12-25", version: "v2026.12" }
];

const legalCache = new Map();

/** 保留法务文档原始 h1/h2/h3 语义层级（避免被题干专用 renderRichMarkdown 统一降级为 h4 导致目录与字阶失效） */
const renderLegalMarkdown = (md = "") => {
  const chunks = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    chunks.push(renderRichMarkdown(buf.join("\n")));
    buf = [];
  };
  for (const line of String(md || "").split(/\r?\n/)) {
    const m = line.trim().match(/^(#{1,3})\s+(.+)$/);
    if (m) {
      flush();
      const lvl = m[1].length;
      chunks.push(`<h${lvl}>${escapeHtml(m[2].trim())}</h${lvl}>`);
    } else {
      buf.push(line);
    }
  }
  flush();
  return chunks.join("");
};

const fetchLegalDoc = async (docId, signal) => {
  if (legalCache.has(docId)) return legalCache.get(docId);
  const res = await apiRequest(`/api/site/legal/${encodeURIComponent(docId)}`, { signal, silent: true });
  const data = {
    doc: docId,
    brand: String(res?.brand || "QuizSprint"),
    markdown: String(res?.markdown || "")
  };
  legalCache.set(docId, data);
  return data;
};

/** 触发带斜向平铺水印与完整元信息抬头的 A4 PDF 文件直接下载 */
const triggerLegalPdfDownload = ({ meta, brand, markdown }) => {
  const user = getCloudUser();
  const exporter = user ? `${user.nickname || user.username}（${user.username}）` : "访客";
  const exportTime = formatShanghaiDateTime(new Date());
  const sourceUrl = `${window.location.origin}/#legal?tab=${encodeURIComponent(meta.id)}`;
  try {
    downloadLegalPdf({ meta, brand, markdown, exporter, exportTime, sourceUrl });
    reportClientExport("export.legal_pdf", `${brand} ${meta.label}`, `下载法务合规 PDF · 版本 ${meta.updated}`);
    showToast(`已开始下载 ${brand}_${meta.label}_${meta.updated}.pdf`, "ok");
  } catch (err) {
    showToast(`PDF 生成失败：${err?.message || "请重试"}`, "bad");
  }
};

export const renderLegalView = async (container, ctx) => {
  const { signal } = mountViewScope("legal");
  const { routeParams = {}, siteInfo } = ctx;
  const reqTab = String(routeParams.tab || "terms").toLowerCase();
  let activeMeta = LEGAL_DOCS.find((d) => d.id === reqTab) || LEGAL_DOCS[0];
  const fallbackBrand = siteInfo?.siteConfig?.siteName || "QuizSprint";
  let currentDocData = null;
  let switchSeq = 0;

  try {
    currentDocData = await fetchLegalDoc(activeMeta.id, signal);
  } catch (err) {
    if (signal.aborted) return;
    currentDocData = { doc: activeMeta.id, brand: fallbackBrand, markdown: "", error: err?.message };
  }
  if (signal.aborted) return;

  // 静默预热其余两份协议，切换时 0ms 瞬切零等待
  LEGAL_DOCS.forEach((d) => {
    if (d.id !== activeMeta.id && !legalCache.has(d.id)) {
      fetchLegalDoc(d.id, signal).catch(() => {});
    }
  });

  const buildArticleHtml = (data) => (data?.markdown
    ? renderLegalMarkdown(data.markdown)
    : `<p class="muted-text">协议加载失败：${escapeHtml(data?.error || "请稍后重试")}</p>`);

  const brand = currentDocData?.brand || fallbackBrand;
  container.innerHTML = `
    <div class="legal-page">
      <header class="legal-topbar">
        <div id="legal-topbar-title" class="legal-topbar-title">${escapeHtml(brand)} ${escapeHtml(activeMeta.label)}</div>
        <div class="legal-topbar-meta">
          <span id="legal-updated">更新日期：${escapeHtml(activeMeta.updated)}</span>
          <span id="legal-effective">生效日期：${escapeHtml(activeMeta.effective)}</span>
          <button type="button" id="legal-download-pdf" class="legal-dl-btn" title="直接下载带防伪水印与完整信息的 A4 PDF 文档">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
            <span>下载 PDF</span>
          </button>
        </div>
      </header>
      <div class="legal-layout">
        <aside class="legal-sidebar" aria-label="合规协议目录">
          <nav class="legal-nav-list">
            ${LEGAL_DOCS.map((d) => `
              <button type="button" class="legal-nav-item ${d.id === activeMeta.id ? "is-active" : ""}" data-legal-nav="${d.id}">
                ${escapeHtml(d.label)}
              </button>
            `).join("")}
          </nav>
          <div id="legal-toc" class="legal-toc" hidden></div>
        </aside>
        <article id="legal-article-scroll" class="legal-article">
          <div id="legal-article-body" class="legal-doc md-body">${buildArticleHtml(currentDocData)}</div>
        </article>
      </div>
    </div>
  `;

  const syncActiveToc = () => {
    const scrollEl = container.querySelector("#legal-article-scroll");
    const headings = [...container.querySelectorAll("#legal-article-body h2[id]")];
    if (!scrollEl || !headings.length) return;
    const top = scrollEl.scrollTop + 48;
    let activeId = headings[0].id;
    for (const h of headings) {
      if (h.offsetTop <= top) activeId = h.id;
      else break;
    }
    container.querySelectorAll("[data-scroll-sec]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.scrollSec === activeId);
    });
  };

  const syncToc = () => {
    const bodyEl = container.querySelector("#legal-article-body");
    const tocEl = container.querySelector("#legal-toc");
    const headings = [...(bodyEl?.querySelectorAll("h2") || [])];
    if (!tocEl) return;
    if (!headings.length) { tocEl.hidden = true; tocEl.innerHTML = ""; return; }
    headings.forEach((h, idx) => { h.id = `legal-sec-${idx + 1}`; });
    tocEl.hidden = false;
    tocEl.innerHTML = `
      <div class="legal-toc-title">本页章节</div>
      ${headings.map((h, idx) => `
        <button type="button" class="legal-toc-item ${idx === 0 ? "is-active" : ""}" data-scroll-sec="legal-sec-${idx + 1}" title="${escapeHtml(h.textContent || "")}">${escapeHtml(h.textContent || "")}</button>
      `).join("")}
    `;
    syncActiveToc();
  };
  syncToc();
  container.querySelector("#legal-article-scroll")?.addEventListener("scroll", syncActiveToc, { signal, passive: true });

  const switchLegalDocInPlace = async (nextId) => {
    const nextMeta = LEGAL_DOCS.find((d) => d.id === nextId);
    if (!nextMeta || nextMeta.id === activeMeta.id) return;
    activeMeta = nextMeta;
    const seq = ++switchSeq;

    container.querySelectorAll("[data-legal-nav]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.legalNav === activeMeta.id);
    });
    const nextHash = `#legal?tab=${encodeURIComponent(activeMeta.id)}`;
    if (window.location.hash !== nextHash) history.replaceState(null, "", nextHash);

    let data = null;
    try {
      data = await fetchLegalDoc(activeMeta.id, signal);
    } catch (err) {
      if (signal.aborted || seq !== switchSeq) return;
      data = { doc: activeMeta.id, brand: fallbackBrand, markdown: "", error: err?.message };
    }
    if (signal.aborted || seq !== switchSeq) return;

    currentDocData = data;
    const b = data?.brand || fallbackBrand;
    const titleEl = container.querySelector("#legal-topbar-title");
    const updEl = container.querySelector("#legal-updated");
    const effEl = container.querySelector("#legal-effective");
    const bodyEl = container.querySelector("#legal-article-body");
    const scrollEl = container.querySelector("#legal-article-scroll");
    if (titleEl) titleEl.textContent = `${b} ${activeMeta.label}`;
    if (updEl) updEl.textContent = `更新日期：${activeMeta.updated}`;
    if (effEl) effEl.textContent = `生效日期：${activeMeta.effective}`;
    if (bodyEl) bodyEl.innerHTML = buildArticleHtml(data);
    if (scrollEl) scrollEl.scrollTop = 0;
    syncToc();
  };

  container.addEventListener("click", (e) => {
    const navBtn = e.target.closest("[data-legal-nav]");
    if (navBtn) {
      void switchLegalDocInPlace(navBtn.dataset.legalNav);
      return;
    }
    const tocBtn = e.target.closest("[data-scroll-sec]");
    if (tocBtn) {
      const target = container.querySelector(`#${tocBtn.dataset.scrollSec}`);
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (e.target.closest("#legal-download-pdf") && currentDocData?.markdown) {
      triggerLegalPdfDownload({
        meta: activeMeta,
        brand: currentDocData.brand || fallbackBrand,
        markdown: currentDocData.markdown
      });
    }
  }, { signal });
};
