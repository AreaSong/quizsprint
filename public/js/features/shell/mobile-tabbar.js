/* 移动端悬浮液态玻璃胶囊底栏：支持点击弹性切换与按住左右拖动切换 Tab */

const DRAG_THRESHOLD_PX = 6;
const EDGE_RUBBER_FACTOR = 0.22;

const clampWithRubber = (value, min, max) => {
  if (value < min) return min + (value - min) * EDGE_RUBBER_FACTOR;
  if (value > max) return max + (value - max) * EDGE_RUBBER_FACTOR;
  return value;
};

const getTabMetrics = (nav, buttons) => {
  const navRect = nav.getBoundingClientRect();
  if (!navRect.width || !buttons.length) return null;
  const slots = buttons.map((btn) => {
    const r = btn.getBoundingClientRect();
    return { btn, left: r.left - navRect.left, width: r.width, center: r.left - navRect.left + r.width / 2 };
  });
  return { navRect, slots };
};

const findClosestIndex = (slots, centerX) => {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < slots.length; i += 1) {
    const dist = Math.abs(slots[i].center - centerX);
    if (dist < bestDist) { bestDist = dist; best = i; }
  }
  return best;
};

const setPillFrame = (pill, x, width) => {
  pill.style.setProperty("--pill-x", `${x.toFixed(2)}px`);
  pill.style.width = `${width.toFixed(2)}px`;
};

const setDragTargetClass = (buttons, targetIndex) => {
  buttons.forEach((btn, idx) => btn.classList.toggle("is-drag-target", idx === targetIndex));
};

const createDragSession = (e, nav, buttons) => {
  const metrics = getTabMetrics(nav, buttons);
  if (!metrics) return null;
  const activeIdx = buttons.findIndex((btn) => btn.classList.contains("active"));
  const pointerRelX = e.clientX - metrics.navRect.left;
  const startIdx = findClosestIndex(metrics.slots, pointerRelX);
  const baseIdx = activeIdx >= 0 ? activeIdx : startIdx;
  const baseSlot = metrics.slots[baseIdx];
  const grabbedActive = activeIdx >= 0 && startIdx === activeIdx;
  return {
    pointerId: e.pointerId,
    startX: e.clientX,
    dragging: false,
    slots: metrics.slots,
    navLeft: metrics.navRect.left,
    minX: metrics.slots[0].left,
    maxX: metrics.slots[metrics.slots.length - 1].left,
    pillWidth: baseSlot.width,
    grabOffset: grabbedActive ? pointerRelX - baseSlot.left : baseSlot.width / 2,
    hoverIndex: baseIdx,
  };
};

const updateDragSession = (e, dragState, nav, pill, buttons) => {
  if (!dragState.dragging) {
    if (Math.abs(e.clientX - dragState.startX) < DRAG_THRESHOLD_PX) return;
    dragState.dragging = true;
    nav.classList.add("is-dragging");
    nav.dataset.hasActive = "true";
    try { nav.setPointerCapture(e.pointerId); } catch {}
  }
  const rawLeft = e.clientX - dragState.navLeft - dragState.grabOffset;
  const nextLeft = clampWithRubber(rawLeft, dragState.minX, dragState.maxX);
  const nextHover = findClosestIndex(dragState.slots, nextLeft + dragState.pillWidth / 2);
  dragState.hoverIndex = nextHover;
  setPillFrame(pill, nextLeft, dragState.pillWidth);
  setDragTargetClass(buttons, nextHover);
};

export const initMobileTabbar = ({ onSelectRoute } = {}) => {
  const nav = document.getElementById("mobile-tabbar");
  const pill = nav?.querySelector(".m-tab-pill");
  const buttons = nav ? Array.from(nav.querySelectorAll(".m-tab-btn[data-route]")) : [];
  if (!nav || !pill || !buttons.length) return () => {};

  let dragState = null;
  let suppressClickUntil = 0;

  const syncPillToActive = ({ instant = false } = {}) => {
    if (dragState?.dragging) return;
    const metrics = getTabMetrics(nav, buttons);
    const activeIdx = buttons.findIndex((btn) => btn.classList.contains("active"));
    if (!metrics || activeIdx < 0) { nav.dataset.hasActive = "false"; return; }
    const slot = metrics.slots[activeIdx];
    nav.dataset.hasActive = "true";
    if (instant) nav.dataset.ready = "false";
    setPillFrame(pill, slot.left, slot.width);
    if (instant) requestAnimationFrame(() => { nav.dataset.ready = "true"; });
  };

  const endDrag = (commit) => {
    if (!dragState) return;
    const { dragging, hoverIndex, pointerId, slots } = dragState;
    dragState = null;
    if (nav.hasPointerCapture?.(pointerId)) { try { nav.releasePointerCapture(pointerId); } catch {} }
    nav.classList.remove("is-dragging");
    setDragTargetClass(buttons, -1);
    if (!dragging) return;
    suppressClickUntil = performance.now() + 360;
    const targetSlot = slots[hoverIndex];
    if (commit && targetSlot) {
      nav.dataset.hasActive = "true";
      setPillFrame(pill, targetSlot.left, targetSlot.width);
      const targetRoute = targetSlot.btn.dataset.route;
      if (targetRoute && !targetSlot.btn.classList.contains("active") && typeof onSelectRoute === "function") {
        onSelectRoute(targetRoute);
        return;
      }
    }
    syncPillToActive();
  };

  const onRouteChanged = () => requestAnimationFrame(() => syncPillToActive());
  const onResize = () => syncPillToActive({ instant: true });
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(onResize) : null;
  ro?.observe(nav);

  nav.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    dragState = createDragSession(e, nav, buttons);
  });
  nav.addEventListener("pointermove", (e) => {
    if (dragState && e.pointerId === dragState.pointerId) updateDragSession(e, dragState, nav, pill, buttons);
  });
  nav.addEventListener("pointerup", (e) => { if (dragState?.pointerId === e.pointerId) endDrag(true); });
  nav.addEventListener("pointercancel", (e) => { if (dragState?.pointerId === e.pointerId) endDrag(false); });
  nav.addEventListener("lostpointercapture", () => { if (dragState?.dragging) endDrag(true); });
  nav.addEventListener("click", (e) => {
    if (performance.now() < suppressClickUntil) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener("qs:route-changed", onRouteChanged);
  window.addEventListener("resize", onResize);

  syncPillToActive({ instant: true });
  return () => { ro?.disconnect(); window.removeEventListener("qs:route-changed", onRouteChanged); window.removeEventListener("resize", onResize); };
};
