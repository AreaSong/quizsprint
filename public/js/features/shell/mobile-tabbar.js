/* 移动端 iOS 26 Liquid Glass 悬浮毛玻璃胶囊底栏：按住浮起液态透镜 + 速度果冻形变 + 凸透镜连续放大 */

const DRAG_THRESHOLD_PX = 5;
const HOLD_LENS_MS = 110;
const EDGE_RUBBER_FACTOR = 0.24;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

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

const setPillDeform = (pill, sx = 1, sy = 1, tilt = 0) => {
  pill.style.setProperty("--pill-sx", sx.toFixed(3));
  pill.style.setProperty("--pill-sy", sy.toFixed(3));
  pill.style.setProperty("--pill-tilt", `${tilt.toFixed(2)}px`);
};

const applyLensProximity = (slots, lensCenterX, targetIndex) => {
  const radius = (slots[0]?.width || 68) * 1.05;
  for (let i = 0; i < slots.length; i += 1) {
    const delta = slots[i].center - lensCenterX;
    const norm = clamp(1 - Math.abs(delta) / radius, 0, 1);
    const prox = norm * norm * (3 - 2 * norm);
    const shift = clamp(-delta / radius, -1, 1) * prox * 3.5;
    slots[i].btn.style.setProperty("--lens-prox", prox.toFixed(3));
    slots[i].btn.style.setProperty("--lens-shift", `${shift.toFixed(2)}px`);
    slots[i].btn.classList.toggle("is-drag-target", i === targetIndex);
  }
};

const clearLensProximity = (buttons) => {
  buttons.forEach((btn) => {
    btn.classList.remove("is-drag-target");
    btn.style.removeProperty("--lens-prox");
    btn.style.removeProperty("--lens-shift");
  });
};

const createDragSession = (clientX, nav, buttons, touchId = null) => {
  const metrics = getTabMetrics(nav, buttons);
  if (!metrics) return null;
  const activeIdx = buttons.findIndex((btn) => btn.classList.contains("active"));
  const pointerRelX = clientX - metrics.navRect.left;
  const startIdx = findClosestIndex(metrics.slots, pointerRelX);
  const baseIdx = activeIdx >= 0 ? activeIdx : startIdx;
  const baseSlot = metrics.slots[baseIdx];
  const grabbedActive = activeIdx >= 0 && startIdx === activeIdx;
  return {
    touchId,
    startX: clientX,
    lastX: clientX,
    lastTime: performance.now(),
    smoothVx: 0,
    dragging: false,
    holdTimer: 0,
    slots: metrics.slots,
    navLeft: metrics.navRect.left,
    minX: metrics.slots[0].left,
    maxX: metrics.slots[metrics.slots.length - 1].left,
    pillWidth: baseSlot.width,
    grabOffset: grabbedActive ? pointerRelX - baseSlot.left : baseSlot.width / 2,
    hoverIndex: startIdx,
    currentLeft: grabbedActive ? baseSlot.left : metrics.slots[startIdx].left,
  };
};

const activateLensMode = (dragState, nav, pill) => {
  if (dragState.dragging) return;
  dragState.dragging = true;
  nav.classList.add("is-dragging");
  nav.dataset.hasActive = "true";
  setPillFrame(pill, dragState.currentLeft, dragState.pillWidth);
  applyLensProximity(dragState.slots, dragState.currentLeft + dragState.pillWidth / 2, dragState.hoverIndex);
};

const updateDragSession = (clientX, dragState, nav, pill) => {
  if (!dragState.dragging) {
    if (Math.abs(clientX - dragState.startX) < DRAG_THRESHOLD_PX) return false;
    clearTimeout(dragState.holdTimer);
    activateLensMode(dragState, nav, pill);
  }
  const now = performance.now();
  const dt = Math.max(8, now - dragState.lastTime);
  const instVx = (clientX - dragState.lastX) / dt;
  dragState.smoothVx = dragState.smoothVx * 0.65 + instVx * 0.35;
  dragState.lastX = clientX;
  dragState.lastTime = now;

  const rawLeft = clientX - dragState.navLeft - dragState.grabOffset;
  const nextLeft = clampWithRubber(rawLeft, dragState.minX, dragState.maxX);
  const lensCenterX = nextLeft + dragState.pillWidth / 2;
  const nextHover = findClosestIndex(dragState.slots, lensCenterX);
  dragState.currentLeft = nextLeft;
  dragState.hoverIndex = nextHover;

  const speed = clamp(Math.abs(dragState.smoothVx), 0, 1.8);
  const sx = 1 + speed * 0.095;
  const sy = 1 - speed * 0.048;
  const tilt = clamp(dragState.smoothVx * 6, -7, 7);
  setPillFrame(pill, nextLeft, dragState.pillWidth);
  setPillDeform(pill, sx, sy, tilt);
  applyLensProximity(dragState.slots, lensCenterX, nextHover);
  return true;
};

const findTouchById = (touchList, id) => {
  for (let i = 0; i < touchList.length; i += 1) {
    if (touchList[i].identifier === id) return touchList[i];
  }
  return null;
};

export const initMobileTabbar = ({ onSelectRoute } = {}) => {
  const nav = document.getElementById("mobile-tabbar");
  const pill = nav?.querySelector(".m-tab-pill");
  const buttons = nav ? Array.from(nav.querySelectorAll(".m-tab-btn[data-route]")) : [];
  if (!nav || !pill || !buttons.length) return () => {};

  let dragState = null;
  let suppressClickUntil = 0;
  let lastTouchEndAt = 0;

  const syncPillToActive = ({ instant = false } = {}) => {
    if (dragState?.dragging) return;
    const metrics = getTabMetrics(nav, buttons);
    const activeIdx = buttons.findIndex((btn) => btn.classList.contains("active"));
    if (!metrics || activeIdx < 0) { nav.dataset.hasActive = "false"; return; }
    const slot = metrics.slots[activeIdx];
    nav.dataset.hasActive = "true";
    if (instant) nav.dataset.ready = "false";
    setPillDeform(pill, 1, 1, 0);
    setPillFrame(pill, slot.left, slot.width);
    if (instant) requestAnimationFrame(() => { nav.dataset.ready = "true"; });
  };

  const startSession = (clientX, touchId) => {
    dragState = createDragSession(clientX, nav, buttons, touchId);
    if (!dragState) return;
    const session = dragState;
    session.holdTimer = window.setTimeout(() => {
      if (dragState === session) activateLensMode(session, nav, pill);
    }, HOLD_LENS_MS);
  };

  const endDrag = (commit) => {
    if (!dragState) return;
    clearTimeout(dragState.holdTimer);
    const { dragging, hoverIndex, slots } = dragState;
    dragState = null;
    nav.classList.remove("is-dragging");
    setPillDeform(pill, 1, 1, 0);
    clearLensProximity(buttons);
    if (!dragging) return;
    suppressClickUntil = performance.now() + 400;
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

  const onTouchStart = (e) => { if (e.changedTouches[0]) startSession(e.changedTouches[0].clientX, e.changedTouches[0].identifier); };
  const onTouchMove = (e) => {
    if (!dragState || dragState.touchId === null) return;
    const t = findTouchById(e.touches, dragState.touchId);
    if (t && updateDragSession(t.clientX, dragState, nav, pill) && e.cancelable) e.preventDefault();
  };
  const onTouchEnd = (e) => {
    if (!dragState || dragState.touchId === null || !findTouchById(e.changedTouches, dragState.touchId)) return;
    lastTouchEndAt = performance.now();
    endDrag(e.type === "touchend");
  };
  const onMouseDown = (e) => { if (e.button === 0 && performance.now() - lastTouchEndAt >= 500) startSession(e.clientX, null); };
  const onMouseMove = (e) => { if (dragState && dragState.touchId === null) updateDragSession(e.clientX, dragState, nav, pill); };
  const onMouseUp = () => { if (dragState && dragState.touchId === null) endDrag(true); };

  const onRouteChanged = () => requestAnimationFrame(() => syncPillToActive());
  const onResize = () => syncPillToActive({ instant: true });
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(onResize) : null;
  ro?.observe(nav);

  nav.addEventListener("touchstart", onTouchStart, { passive: true });
  window.addEventListener("touchmove", onTouchMove, { passive: false });
  window.addEventListener("touchend", onTouchEnd, { passive: true });
  window.addEventListener("touchcancel", onTouchEnd, { passive: true });
  nav.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
  nav.addEventListener("click", (e) => {
    if (performance.now() < suppressClickUntil) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener("qs:route-changed", onRouteChanged);
  window.addEventListener("resize", onResize);

  syncPillToActive({ instant: true });
  return () => {
    ro?.disconnect();
    window.removeEventListener("touchmove", onTouchMove);
    window.removeEventListener("touchend", onTouchEnd);
    window.removeEventListener("touchcancel", onTouchEnd);
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    window.removeEventListener("qs:route-changed", onRouteChanged);
    window.removeEventListener("resize", onResize);
  };
};
