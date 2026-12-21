import { BANK_CATEGORIES, escapeHtml } from "../../api.js";
import { mountViewScope } from "../../core/view-host.js";
import { createModalBackdrop } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { prefersReducedMotion } from "../../ui/motion.js";
import { renderQrCodeSvg } from "../../ui/qrcode-svg.js";

const HOME_FEATURES = [
  { icon: "book", title: "多模式刷题与背题", desc: "支持顺序、随机、章节专项与背题模式，覆盖单选、多选、填空、简答与交互实验等 10 种题型。" },
  { icon: "rotate", title: "间隔重复与错题巩固", desc: "自动收录错题并按艾宾浩斯节奏推送到期复习，收藏夹与做题笔记云端同步不丢失。" },
  { icon: "sparkles", title: "AI 助教与智能解析", desc: "接入自有 OpenAI 兼容接口，随时追问解题思路、一键补全解析，密钥仅存本地浏览器。" },
  { icon: "clock", title: "模拟自测与防作弊考场", desc: "支持按题库随时抽卷限时自测，也支持正式在线考场与成绩复盘，一套平台全覆盖。" }
];

const startConstellationBg = (canvas, signal) => {
  if (!canvas || typeof canvas.getContext !== "function") return () => {};
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const reduced = prefersReducedMotion();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let width = 0;
  let height = 0;
  let rafId = 0;

  const nodes = Array.from({ length: 46 }, (_, i) => ({
    x: ((i * 73) % 100) / 100,
    y: ((i * 41 + 17) % 100) / 100,
    vx: (((i % 7) - 3) * 0.00018) || 0.00012,
    vy: ((((i + 2) % 5) - 2) * 0.00016) || -0.00011,
    r: 1.3 + (i % 3) * 0.7
  }));

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(240, Math.floor(rect.width));
    height = Math.max(200, Math.floor(rect.height));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const drawFrame = () => {
    if (signal.aborted) return;
    const cs = getComputedStyle(document.documentElement);
    const ink = cs.getPropertyValue("--ink").trim() || "#1e293b";
    const accent = cs.getPropertyValue("--accent").trim() || "#2b5ce6";
    ctx.clearRect(0, 0, width, height);

    for (let i = 0; i < nodes.length; i += 1) {
      const a = nodes[i];
      if (!reduced) {
        a.x += a.vx;
        a.y += a.vy;
        if (a.x < 0.04 || a.x > 0.96) a.vx *= -1;
        if (a.y < 0.06 || a.y > 0.94) a.vy *= -1;
      }
      const ax = a.x * width;
      const ay = a.y * height;
      for (let j = i + 1; j < nodes.length; j += 1) {
        const b = nodes[j];
        const dx = ax - b.x * width;
        const dy = ay - b.y * height;
        const dist = Math.hypot(dx, dy);
        if (dist < 118) {
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(b.x * width, b.y * height);
          ctx.strokeStyle = ink;
          ctx.globalAlpha = (1 - dist / 118) * 0.14;
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
      }
      ctx.beginPath();
      ctx.arc(ax, ay, a.r, 0, Math.PI * 2);
      ctx.fillStyle = i % 5 === 0 ? accent : ink;
      ctx.globalAlpha = i % 5 === 0 ? 0.55 : 0.28;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (!reduced) rafId = requestAnimationFrame(drawFrame);
  };

  resize();
  drawFrame();
  window.addEventListener("resize", resize, { signal, passive: true });
  return () => { if (rafId) cancelAnimationFrame(rafId); };
};

const openQrZoomModal = (siteUrl, brandName) => {
  const { backdrop } = createModalBackdrop();
  const largeSvg = renderQrCodeSvg(siteUrl, { size: 220, margin: 4 });
  backdrop.innerHTML = `
    <div class="modal-card modal-shell home-qr-modal">
      <div class="modal-head">
        <h3>手机扫码访问 ${escapeHtml(brandName)}</h3>
        <button type="button" class="btn ghost tiny" data-modal-close>关闭</button>
      </div>
      <div class="modal-body home-qr-modal-body">
        <div class="home-qr-zoom-box">${largeSvg}</div>
        <p class="muted-text">使用手机浏览器或微信扫一扫，随时随地继续刷题与复习。</p>
        <code class="home-qr-url">${escapeHtml(siteUrl)}</code>
      </div>
    </div>
  `;
};

export const renderHomeView = (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("home");
  const { banks = [], subjects = [], isLoggedIn, siteInfo, onNavigate, onRequireUserLogin, onSelectBank } = ctx;

  const brandName = siteInfo?.siteConfig?.siteName || "QuizSprint";
  const siteUrl = `${window.location.origin}/`;
  const publicBanks = banks.filter((b) => !b.locked);
  const featuredBanks = (publicBanks.length ? publicBanks : banks).slice(0, 6);
  const totalQuestions = banks.reduce((sum, b) => sum + Number(b.questionCount || 0), 0);
  const subjectMap = new Map(subjects.map((s) => [s.id, s.name]));
  const qrSvg = renderQrCodeSvg(siteUrl, { size: 112, margin: 3 });

  const featuredHtml = featuredBanks.length
    ? `
      <section class="home-section">
        <div class="home-section-head">
          <div>
            <h2>精选公开题库</h2>
            <p class="muted-text">挑一套题库直接体验，无需复杂配置。</p>
          </div>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-home-go="banks">查看全部题库 →</button>
        </div>
        <div class="home-bank-grid">
          ${featuredBanks.map((b) => {
            const subName = subjectMap.get(b.subjectId) || BANK_CATEGORIES[b.category] || "综合题库";
            return `
              <button type="button" class="home-bank-card" data-home-bank="${escapeHtml(b.id)}">
                <div class="home-bank-card-top">
                  <span class="qs-tag">${escapeHtml(subName)}</span>
                  <span class="home-bank-count">${Number(b.questionCount || 0)} 题</span>
                </div>
                <strong class="home-bank-title">${escapeHtml(b.name || "未命名题库")}</strong>
                <p class="home-bank-desc">${escapeHtml(b.description || "支持顺序刷题、随机练习与背题巩固")}</p>
                <span class="home-bank-cta">进入题库 →</span>
              </button>
            `;
          }).join("")}
        </div>
      </section>
    `
    : "";

  container.innerHTML = `
    <div class="home-page">
      <section class="home-hero">
        <canvas class="home-hero-canvas" id="home-hero-canvas" aria-hidden="true"></canvas>
        <div class="home-hero-grid">
          <div class="home-hero-copy">
            <div class="home-eyebrow">
              <span class="home-eyebrow-dot" aria-hidden="true"></span>
              <span>轻量自托管 · 在线刷题与复习平台</span>
            </div>
            <h1 class="home-title">每一套题，<br>都值得高效掌握。</h1>
            <p class="home-lead">
              ${escapeHtml(brandName)} 支持多格式文档导题、顺序/随机/背题练习、艾宾浩斯错题复习与 AI 解析，打开浏览器就能专注刷题。
            </p>
            <div class="home-cta-row">
              <button type="button" id="home-primary-cta" class="qs-btn qs-btn--primary">
                ${isLoggedIn ? "进入题库工作台 →" : "浏览公开题库 →"}
              </button>
              <button type="button" id="home-secondary-cta" class="qs-btn qs-btn--secondary">
                ${isLoggedIn ? "前往复习本" : "登录 / 注册"}
              </button>
            </div>
            <div class="home-quick-links">
              <button type="button" class="home-text-link" data-home-go="banks">探索题库广场 →</button>
              <button type="button" class="home-text-link" data-home-go="search">想找某道题？搜索试题 →</button>
              <button type="button" class="home-text-link" data-home-go="docs">阅读使用文档 →</button>
            </div>
          </div>

          <div class="home-hero-side">
            <div class="home-qr-card">
              <button type="button" id="home-qr-trigger" class="home-qr-box" title="点击放大二维码" aria-label="点击放大手机访问二维码">
                ${qrSvg}
              </button>
              <div class="home-qr-copy">
                <strong>手机扫一扫，随时刷题</strong>
                <p class="muted-text">无需下载安装，手机浏览器或微信扫码即可同步练习与复习，点击二维码可放大。</p>
                <div class="home-metrics">
                  <div class="home-metric"><strong>${banks.length}</strong><span>在线题库</span></div>
                  <div class="home-metric"><strong>${totalQuestions}</strong><span>精选试题</span></div>
                  <div class="home-metric"><strong>10</strong><span>支持题型</span></div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="home-hero-bar">
          <div class="home-bar-pillars">
            <span><strong>多格式导题</strong><em>Word / Excel / PDF / 文本</em></span>
            <span><strong>智能复习</strong><em>错题本与间隔重复</em></span>
            <span><strong>多端同步</strong><em>桌面与手机无缝衔接</em></span>
          </div>
          <form id="home-search-form" class="home-search-form" role="search">
            <span class="home-search-ico" aria-hidden="true">${iconSvg("search", 15)}</span>
            <input id="home-search-input" class="home-search-input" type="search" placeholder="搜索试题、知识点或题库…" aria-label="搜索试题或题库" autocomplete="off">
            <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">搜索</button>
            <button type="button" id="home-random-btn" class="qs-btn qs-btn--secondary qs-btn--sm" title="随机挑一套公开题库立即体验">随手刷一题</button>
          </form>
        </div>
      </section>

      ${featuredHtml}

      <section class="home-section">
        <div class="home-section-head">
          <div>
            <h2>专注刷题本身，去掉多余干扰</h2>
            <p class="muted-text">从日常刷题、错题回炉到考前模拟，一套工具顺畅闭环。</p>
          </div>
        </div>
        <div class="home-feature-grid">
          ${HOME_FEATURES.map((f) => `
            <article class="home-feature-card">
              <div class="home-feature-ico" aria-hidden="true">${iconSvg(f.icon, 18)}</div>
              <h3>${escapeHtml(f.title)}</h3>
              <p class="muted-text">${escapeHtml(f.desc)}</p>
            </article>
          `).join("")}
        </div>
      </section>
    </div>
  `;

  onCleanup(startConstellationBg(container.querySelector("#home-hero-canvas"), signal));

  container.querySelector("#home-primary-cta")?.addEventListener("click", () => onNavigate("banks"), { signal });
  container.querySelector("#home-secondary-cta")?.addEventListener("click", () => {
    if (isLoggedIn) onNavigate("learning");
    else onRequireUserLogin?.();
  }, { signal });
  container.querySelector("#home-qr-trigger")?.addEventListener("click", () => openQrZoomModal(siteUrl, brandName), { signal });
  container.querySelectorAll("[data-home-go]").forEach((btn) => {
    btn.addEventListener("click", () => onNavigate(btn.dataset.homeGo), { signal });
  });
  container.querySelectorAll("[data-home-bank]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const bankId = btn.dataset.homeBank;
      if (bankId) onSelectBank?.(bankId);
      onNavigate("banks");
    }, { signal });
  });
  container.querySelector("#home-search-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const kw = container.querySelector("#home-search-input")?.value?.trim() || "";
    onNavigate("search", kw ? { query: kw } : {});
  }, { signal });
  container.querySelector("#home-random-btn")?.addEventListener("click", () => {
    const pool = publicBanks.filter((b) => Number(b.questionCount || 0) > 0);
    if (!pool.length) return onNavigate("banks");
    const pick = pool[Math.floor(Math.random() * pool.length)];
    onSelectBank?.(pick.id);
    if (isLoggedIn) onNavigate("practice", { bankId: pick.id, mode: "random" });
    else onNavigate("banks");
  }, { signal });
};
