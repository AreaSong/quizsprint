/** 全站单源头 60ms 极速悬浮详情卡引擎（替代原生慢速 title 框，自动上下左右防裁切） */

export const attachHoverCard = (container, {
  selector,
  renderHtml,
  width = 296,
  delayMs = 60,
  signal
} = {}) => {
  if (!container || !selector || typeof renderHtml !== "function") return null;
  const card = document.createElement("div");
  card.setAttribute("role", "tooltip");
  card.style.cssText = `
    position:fixed;left:0;top:0;z-index:1350;width:${width}px;max-width:calc(100vw - 24px);padding:11px 13px;pointer-events:none;
    background:var(--surface);border:1px solid var(--line-strong,var(--line));border-radius:12px;
    box-shadow:0 14px 36px rgba(0,0,0,0.34);opacity:0;transform:translateY(4px);
    transition:opacity 110ms ease,transform 110ms ease;visibility:hidden;
  `;
  document.body.appendChild(card);

  let showTimer = null;
  let activeEl = null;

  const hide = () => {
    if (showTimer) { clearTimeout(showTimer); showTimer = null; }
    activeEl = null;
    card.style.opacity = "0";
    card.style.transform = "translateY(4px)";
    card.style.visibility = "hidden";
  };

  const positionCard = (el) => {
    const r = el.getBoundingClientRect();
    const vw = window.visualViewport?.width || window.innerWidth;
    const vh = window.visualViewport?.height || window.innerHeight;
    const cw = card.offsetWidth || Math.min(width, vw - 24);
    const ch = card.offsetHeight || 168;
    const left = Math.max(12, Math.min(vw - cw - 12, r.left + r.width / 2 - cw / 2));
    const showAbove = r.bottom + ch + 14 > vh && r.top > ch + 14;
    const top = showAbove ? Math.max(10, r.top - ch - 8) : Math.min(vh - ch - 10, r.bottom + 8);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  };

  const triggerShow = (el) => {
    if (!el || el === activeEl) return;
    if (showTimer) clearTimeout(showTimer);
    showTimer = setTimeout(() => {
      const html = renderHtml(el);
      if (!html) return;
      activeEl = el;
      card.innerHTML = html;
      card.style.visibility = "visible";
      positionCard(el);
      card.style.opacity = "1";
      card.style.transform = "translateY(0)";
    }, delayMs);
  };

  container.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const el = e.target.closest(selector);
    if (el) triggerShow(el);
  }, { signal });

  container.addEventListener("pointerout", (e) => {
    if (!activeEl && !showTimer) return;
    const fromEl = e.target.closest(selector);
    if (!fromEl) return;
    if (e.relatedTarget && fromEl.contains(e.relatedTarget)) return;
    hide();
  }, { signal });

  container.addEventListener("focusin", (e) => {
    const el = e.target.closest(selector);
    if (el) triggerShow(el);
  }, { signal });

  container.addEventListener("focusout", hide, { signal });
  container.addEventListener("click", hide, { signal });
  container.closest(".admin-table-wrap")?.addEventListener("scroll", hide, { passive: true, signal });
  window.addEventListener("scroll", hide, { passive: true, capture: true, signal });
  window.addEventListener("resize", hide, { passive: true, signal });
  window.addEventListener("hashchange", hide, { signal });
  window.addEventListener("blur", hide, { signal });
  document.addEventListener("qs:popover-open", hide, { signal });
  signal?.addEventListener("abort", () => { hide(); card.remove(); }, { once: true });

  return { hide };
};
