/**
 * 全站单源头微动效与进退场原语单元测试（motion.js / dialog.js / tokens 契约）。
 * 覆盖方向感知 transform-origin 与位移向量、退场竞态取消、安全超时兜底、
 * prefers-reduced-motion 同步降级以及单次微动效即时打断。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sanitizeUserPreferences } from "../lib/stores/user-eggs.mjs";
import { extractSyncablePrefs } from "../public/js/features/shell/user-sync.js";
import { bindModalBackdropClose } from "../public/js/ui/dialog.js";
import * as uiIndex from "../public/js/ui/index.js";
import { bindImmersiveEscape, popPracticeActionIcon } from "../public/js/views/practice/practice-toolbar.js";
import {
  animateOutAndHide,
  animateOutAndRemove,
  applyFloatingMotion,
  cancelPendingMotion,
  prefersReducedMotion,
  resolveFloatingMotionVars,
  resolveTabSlideMetrics,
  showAnimated,
  triggerOneShotAnimation
} from "../public/js/ui/motion.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const createMockElement = () => {
  const classes = new Set();
  const listeners = new Map();
  const props = new Map();
  const el = {
    hidden: false,
    removed: false,
    offsetWidth: 120,
    dataset: {},
    style: {
      transformOrigin: "",
      setProperty(k, v) { props.set(k, String(v)); },
      getPropertyValue(k) { return props.get(k) || ""; },
      removeProperty(k) { props.delete(k); }
    },
    classList: {
      add: (...list) => list.forEach((c) => { if (c) classes.add(c); }),
      remove: (...list) => list.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c)
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, evt = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(evt);
    },
    remove() {
      el.removed = true;
    },
    _props: props,
    _listeners: listeners
  };
  return el;
};

const normalWin = { matchMedia: () => ({ matches: false }) };
const reducedWin = { matchMedia: () => ({ matches: true }) };

test("motion.js: resolveFloatingMotionVars 精确映射四方向与三对齐的 transform-origin 和位移动效向量", () => {
  assert.deepEqual(resolveFloatingMotionVars("bottom", "start"), {
    placement: "bottom",
    transformOrigin: "top left",
    offsetX: "0px",
    offsetY: "-4px"
  });
  assert.deepEqual(resolveFloatingMotionVars("bottom", "end", 6), {
    placement: "bottom",
    transformOrigin: "top right",
    offsetX: "0px",
    offsetY: "-6px"
  });
  assert.deepEqual(resolveFloatingMotionVars("top", "center", 5), {
    placement: "top",
    transformOrigin: "bottom center",
    offsetX: "0px",
    offsetY: "5px"
  });
  assert.deepEqual(resolveFloatingMotionVars("left", "start", 4), {
    placement: "left",
    transformOrigin: "top right",
    offsetX: "4px",
    offsetY: "0px"
  });
  assert.deepEqual(resolveFloatingMotionVars("right", "end", 4), {
    placement: "right",
    transformOrigin: "bottom left",
    offsetX: "-4px",
    offsetY: "0px"
  });
  // 非法方向安全回退 bottom
  assert.equal(resolveFloatingMotionVars("diagonal", "center").placement, "bottom");
});

test("motion.js: applyFloatingMotion 同步写入 transformOrigin、data-placement 与 --qs-pop-x/y", () => {
  const el = createMockElement();
  const vars = applyFloatingMotion(el, { placement: "top", transformOrigin: "bottom right" }, { align: "end", distance: 5 });
  assert.equal(vars.transformOrigin, "bottom right");
  assert.equal(el.style.transformOrigin, "bottom right");
  assert.equal(el.style.getPropertyValue("--qs-pop-x"), "0px");
  assert.equal(el.style.getPropertyValue("--qs-pop-y"), "5px");
  assert.equal(el.dataset.placement, "top");
});

test("motion.js: prefers-reduced-motion 下 animateOutAndHide / animateOutAndRemove 同步降级完成", () => {
  assert.equal(prefersReducedMotion(reducedWin), true);
  assert.equal(prefersReducedMotion(normalWin), false);

  // 根级 data-reduced-motion="1"（「精简动效」开关）同样触发同步降级
  const origDoc = globalThis.document;
  globalThis.document = { documentElement: { dataset: { reducedMotion: "1" } } };
  try {
    assert.equal(prefersReducedMotion(normalWin), true);
    const elReduced = createMockElement();
    assert.equal(animateOutAndHide(elReduced, { win: normalWin }), false);
    assert.equal(elReduced.hidden, true);
  } finally {
    globalThis.document = origDoc;
  }

  // 云端偏好提取与归一化完整保留 reducedMotion 布尔值
  assert.equal(extractSyncablePrefs({ reducedMotion: true }).reducedMotion, true);
  assert.equal(extractSyncablePrefs({ reducedMotion: false }).reducedMotion, false);
  assert.equal(sanitizeUserPreferences({ reducedMotion: true }).reducedMotion, true);
  assert.equal(sanitizeUserPreferences({ reducedMotion: false }).reducedMotion, false);

  const elHide = createMockElement();
  let hideDone = 0;
  const asyncHide = animateOutAndHide(elHide, { win: reducedWin, onDone: () => { hideDone += 1; } });
  assert.equal(asyncHide, false);
  assert.equal(elHide.hidden, true);
  assert.equal(elHide.classList.contains("is-leaving"), false);
  assert.equal(hideDone, 1);

  const elRm = createMockElement();
  let rmDone = 0;
  const asyncRm = animateOutAndRemove(elRm, { win: reducedWin, onDone: () => { rmDone += 1; } });
  assert.equal(asyncRm, false);
  assert.equal(elRm.removed, true);
  assert.equal(rmDone, 1);
});

test("motion.js: animateOutAndHide 在 animationend 结束退场，忽略冒泡子元素事件，并支持安全超时兜底", async () => {
  const el = createMockElement();
  let doneCount = 0;
  const started = animateOutAndHide(el, { leavingClass: "modal-closing", timeoutMs: 80, win: normalWin, onDone: () => { doneCount += 1; } });
  assert.equal(started, true);
  assert.equal(el.hidden, false);
  assert.equal(el.classList.contains("modal-closing"), true);

  // 子节点冒泡事件不得提前触发完成
  el.dispatch("animationend", { target: createMockElement() });
  assert.equal(el.hidden, false);
  assert.equal(doneCount, 0);

  // 自身事件完成并解绑
  el.dispatch("animationend", { target: el });
  assert.equal(el.hidden, true);
  assert.equal(el.classList.contains("modal-closing"), false);
  assert.equal(doneCount, 1);

  // 退场期间重复调用 animateOutAndHide 不得吞掉前一次 onDone，也不得重置退场流
  const dupEl = createMockElement();
  const calls = [];
  assert.equal(animateOutAndHide(dupEl, { timeoutMs: 80, win: normalWin, onDone: () => calls.push("first") }), true);
  assert.equal(animateOutAndHide(dupEl, { timeoutMs: 80, win: normalWin, onDone: () => calls.push("second") }), true);
  dupEl.dispatch("animationend", { target: dupEl });
  assert.equal(dupEl.hidden, true);
  assert.deepEqual(calls, ["first", "second"]);

  // 安全超时兜底（未派发 animationend/transitionend 时也能可靠收尾）
  const fallbackEl = createMockElement();
  let fbDone = 0;
  animateOutAndRemove(fallbackEl, { timeoutMs: 25, win: normalWin, onDone: () => { fbDone += 1; } });
  assert.equal(fallbackEl.removed, false);
  await new Promise((r) => setTimeout(r, 95));
  assert.equal(fallbackEl.removed, true);
  assert.equal(fallbackEl.classList.contains("is-leaving"), false);
  assert.equal(fbDone, 1);
});

test("motion.js: 连续快速开关时 showAnimated / cancelPendingMotion 立即取消旧退场，防止误隐藏新打开节点", async () => {
  const el = createMockElement();
  let staleDone = 0;
  animateOutAndHide(el, { timeoutMs: 30, win: normalWin, onDone: () => { staleDone += 1; } });
  assert.equal(el.classList.contains("is-leaving"), true);

  // 退场未结束前再次打开
  showAnimated(el);
  assert.equal(el.hidden, false);
  assert.equal(el.classList.contains("is-leaving"), false);

  // 等待超过旧退场超时兜底，节点仍应保持打开且旧 onDone 绝不被调用
  await new Promise((r) => setTimeout(r, 95));
  assert.equal(el.hidden, false);
  assert.equal(staleDone, 0);

  // 显式 cancelPendingMotion 也应阻止后续 remove
  const rmEl = createMockElement();
  animateOutAndRemove(rmEl, { timeoutMs: 25, win: normalWin });
  cancelPendingMotion(rmEl);
  await new Promise((r) => setTimeout(r, 85));
  assert.equal(rmEl.removed, false);

  // 同类名 hide 退场中升级为 remove，必须可靠执行移除而非被误去重吞掉
  const upgradeEl = createMockElement();
  animateOutAndHide(upgradeEl, { timeoutMs: 80, win: normalWin });
  animateOutAndRemove(upgradeEl, { timeoutMs: 80, win: normalWin });
  upgradeEl.dispatch("animationend", { target: upgradeEl });
  assert.equal(upgradeEl.removed, true);
});

test("motion.js: triggerOneShotAnimation 支持高频连按即时打断旧方向类并在结束后清理", () => {
  const el = createMockElement();
  const clearClasses = ["is-q-enter-next", "is-q-enter-prev"];

  assert.equal(triggerOneShotAnimation(el, "is-q-enter-next", { clearClasses, timeoutMs: 140, win: normalWin }), true);
  assert.equal(el.classList.contains("is-q-enter-next"), true);

  // 连按反方向切题：旧类立刻被清理，新类立即生效不排队
  assert.equal(triggerOneShotAnimation(el, "is-q-enter-prev", { clearClasses, timeoutMs: 140, win: normalWin }), true);
  assert.equal(el.classList.contains("is-q-enter-next"), false);
  assert.equal(el.classList.contains("is-q-enter-prev"), true);

  el.dispatch("animationend", { target: el });
  assert.equal(el.classList.contains("is-q-enter-prev"), false);

  // prefers-reduced-motion 降级不施加动效类
  assert.equal(triggerOneShotAnimation(el, "is-q-enter-next", { clearClasses, win: reducedWin }), false);
  assert.equal(el.classList.contains("is-q-enter-next"), false);
});

test("dialog.js + ui/index.js: bindModalBackdropClose 自动走退场动效且重绑立即取消旧退场", () => {
  const origWin = globalThis.window;
  globalThis.window = normalWin;
  try {
    const modal = createMockElement();
    let closedCount = 0;
    const close1 = bindModalBackdropClose(modal, () => { closedCount += 1; modal.hidden = true; });
    close1();
    assert.equal(modal.classList.contains("modal-closing"), true);
    assert.equal(modal.hidden, false);

    // 退场期间复用同一静态遮罩重开，应立即取消旧退场避免误清空
    bindModalBackdropClose(modal, () => { modal.hidden = true; });
    assert.equal(modal.classList.contains("modal-closing"), false);
    assert.equal(closedCount, 0);

    // reusable: true 退场期间重复调用 close 应幂等忽略，防止 [data-modal-close] 冒泡二次重入
    const reuseModal = createMockElement();
    let reuseClosed = 0;
    const closeReuse = bindModalBackdropClose(reuseModal, () => { reuseClosed += 1; reuseModal.hidden = true; }, { reusable: true });
    closeReuse();
    closeReuse();
    assert.equal(reuseModal.classList.contains("modal-closing"), true);
    reuseModal.dispatch("animationend", { target: reuseModal });
    assert.equal(reuseModal.hidden, true);
    assert.equal(reuseClosed, 1);
  } finally {
    globalThis.window = origWin;
  }

  for (const fn of ["animateOutAndHide", "animateOutAndRemove", "applyFloatingMotion", "cancelPendingMotion", "prefersReducedMotion", "resolveFloatingMotionVars", "resolveTabSlideMetrics", "showAnimated", "triggerOneShotAnimation", "openStaticModal", "closeStaticModal"]) {
    assert.equal(typeof uiIndex[fn], "function", `ui/index.js 应聚合导出 ${fn}`);
  }
});

test("motion.js: resolveTabSlideMetrics 精确计算条内滑移坐标、宽度缩放与微小位移防抖", () => {
  assert.deepEqual(resolveTabSlideMetrics(12, 80, 112, 100), {
    x: 112,
    width: 100,
    dx: -100,
    scaleX: 0.8
  });
  // 同位置微小差异不触发抖动滑移
  assert.equal(resolveTabSlideMetrics(20, 80, 21, 81), null);
  // 极端宽度比应被安全钳制在 [0.35, 2.8]
  assert.equal(resolveTabSlideMetrics(0, 400, 100, 50).scaleX, 2.8);
  assert.equal(resolveTabSlideMetrics(0, 20, 100, 200).scaleX, 0.35);
  // 非法或 0 宽度返回 null
  assert.equal(resolveTabSlideMetrics(0, 0, 50, 80), null);
});

test("单源头动效令牌与无障碍降级 CSS 静态契约完整", () => {
  const tokensCss = fs.readFileSync(path.join(ROOT, "public/css/ui-tokens.css"), "utf8");
  const motionCss = fs.readFileSync(path.join(ROOT, "public/css/motion.css"), "utf8");
  const skeletonCss = fs.readFileSync(path.join(ROOT, "public/css/ui-skeleton.css"), "utf8");
  const kitCss = fs.readFileSync(path.join(ROOT, "public/css/ui-kit.css"), "utf8");
  const practiceExtraCss = fs.readFileSync(path.join(ROOT, "public/css/practice-extra.css"), "utf8");
  const practiceViewJs = fs.readFileSync(path.join(ROOT, "public/js/views/practice/practice-view.js"), "utf8");
  const examSubsJs = fs.readFileSync(path.join(ROOT, "public/js/views/exams/exam-submissions-modal.js"), "utf8");
  for (const token of ["--qs-dur-instant:", "--qs-dur-fast:", "--qs-dur-base:", "--qs-dur-slow:", "--ease-smooth:", "--ease-out-expo:", "--ease-soft:", "--ease-spring:"]) {
    assert.ok(tokensCss.includes(token), `ui-tokens.css 应定义动效令牌 ${token}`);
  }
  for (const kf of ["@keyframes qsPopIn", "@keyframes qsPopOut", "@keyframes qsTabGlide", "@keyframes qsSideSlideIn", "@keyframes qsSideSlideOut", "@keyframes qEnterNext", "@keyframes qEnterPrev", "@keyframes qsSpringPop", "@media (prefers-reduced-motion: reduce)", 'html[data-reduced-motion="1"]', ".sub-picker-pop", ".search-hist-pop", ".qtp-filter-pop", ".org-gctx-menu", ".docs-drawer-backdrop", ".er-fs-lock", ".qtp-composer", ".search-ai-card", ".sys-exam-picker", ".import-source-bar", ".import-result-bar", ".announcement-bar.is-leaving", ".qti-host.is-panel-enter", ".learn-top-tabs", ".banks-cat-tabs", ".stats-micro-tabs", ".view-seg", "#sp-pane-policy"]) {
    assert.ok(motionCss.includes(kf), `motion.css 应包含 ${kf}`);
  }
  assert.ok(skeletonCss.includes('html[data-reduced-motion="1"]'), "ui-skeleton.css 应联动精简动效开关关闭扫光");
  assert.ok(kitCss.includes('html[data-reduced-motion="1"]'), "ui-kit.css 应联动精简动效开关暂停公告跑马灯");
  assert.equal(practiceExtraCss.includes("transition: all"), false, "practice-extra.css 不得使用 transition: all");
  assert.equal(practiceExtraCss.includes("transition: height"), false, "practice-extra.css 分隔条不得对 height 做布局过渡，应改用 GPU transform");
  assert.equal(practiceViewJs.includes("computeBodyKey(q, rec, showAnswerNow, isJustAns)"), false, "computeBodyKey 不得拼接一次性 isJust 导致作答后交互重建 DOM");
  assert.ok(examSubsJs.includes("mountModalCard("), "exam-submissions-modal.js 应原地复用 .modal-card 避免筛选重播弹窗入场动画");
});

test("practice-toolbar.js: bindImmersiveEscape 遵守弹窗栈顶顺序不误关底层答题卡，popPracticeActionIcon 直接驱动 SVG 弹簧", async () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origRaf = globalThis.requestAnimationFrame;
  const docListeners = new Map();
  const sheetModal = createMockElement({ hidden: false });
  const topConfirm = createMockElement({ hidden: false });
  const svgIcon = createMockElement({ hidden: false });
  const favBtn = createMockElement({ hidden: false });
  favBtn.querySelector = (sel) => (sel === "svg" ? svgIcon : null);
  const container = {
    querySelector: (sel) => {
      if (sel === "#sheet-modal") return sheetModal;
      if (sel === ".js-fav-btn") return favBtn;
      return null;
    }
  };
  let modalsList = [sheetModal, topConfirm];
  globalThis.window = normalWin;
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
  globalThis.document = {
    documentElement: { dataset: {} },
    fullscreenElement: null,
    getElementById: () => null,
    querySelectorAll: (sel) => (sel === ".modal-backdrop" ? modalsList : []),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => docListeners.get(type)?.delete(fn)
  };
  const ac = new AbortController();
  let exited = 0;
  try {
    bindImmersiveEscape({ container, signal: ac.signal, getImmersive: () => true, onExit: () => { exited += 1; } });
    const fireEsc = () => {
      const ev = { key: "Escape", prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
      for (const fn of [...(docListeners.get("keydown") || [])]) fn(ev);
      return ev;
    };
    // 1. 顶层叠有确认弹窗时，Esc 不得穿透误关底层 #sheet-modal 或退出沉浸态
    const ev1 = fireEsc();
    assert.equal(ev1.stopped, false);
    assert.equal(sheetModal.classList.contains("modal-closing"), false);
    assert.equal(exited, 0);

    // 2. 顶层确认为 #sheet-modal 本身时，Esc 关闭 #sheet-modal 并阻断传播
    modalsList = [sheetModal];
    const ev2 = fireEsc();
    assert.equal(ev2.prevented, true);
    assert.equal(ev2.stopped, true);
    assert.equal(sheetModal.classList.contains("modal-closing"), true);
    assert.equal(exited, 0);

    // 3. popPracticeActionIcon 应直接作用于内部 SVG，animationend 触发即清理类名
    popPracticeActionIcon(container, ".js-fav-btn");
    assert.equal(svgIcon.classList.contains("is-spring-pop"), true);
    assert.equal(favBtn.classList.contains("is-spring-pop"), false);
    svgIcon.dispatch("animationend", { target: svgIcon });
    assert.equal(svgIcon.classList.contains("is-spring-pop"), false);
  } finally {
    ac.abort();
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.requestAnimationFrame = origRaf;
  }
});
