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
import {
  animateOutAndHide,
  animateOutAndRemove,
  applyFloatingMotion,
  cancelPendingMotion,
  prefersReducedMotion,
  resolveFloatingMotionVars,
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

  for (const fn of ["animateOutAndHide", "animateOutAndRemove", "applyFloatingMotion", "cancelPendingMotion", "prefersReducedMotion", "resolveFloatingMotionVars", "showAnimated", "triggerOneShotAnimation", "openStaticModal", "closeStaticModal"]) {
    assert.equal(typeof uiIndex[fn], "function", `ui/index.js 应聚合导出 ${fn}`);
  }
});

test("单源头动效令牌与无障碍降级 CSS 静态契约完整", () => {
  const tokensCss = fs.readFileSync(path.join(ROOT, "public/css/ui-tokens.css"), "utf8");
  const motionCss = fs.readFileSync(path.join(ROOT, "public/css/motion.css"), "utf8");
  const skeletonCss = fs.readFileSync(path.join(ROOT, "public/css/ui-skeleton.css"), "utf8");
  const kitCss = fs.readFileSync(path.join(ROOT, "public/css/ui-kit.css"), "utf8");
  for (const token of ["--qs-dur-instant:", "--qs-dur-fast:", "--qs-dur-base:", "--qs-dur-slow:", "--ease-smooth:", "--ease-out-expo:", "--ease-soft:", "--ease-spring:"]) {
    assert.ok(tokensCss.includes(token), `ui-tokens.css 应定义动效令牌 ${token}`);
  }
  for (const kf of ["@keyframes qsPopIn", "@keyframes qsPopOut", "@keyframes qsTabGlide", "@keyframes qEnterNext", "@keyframes qEnterPrev", "@keyframes qsSpringPop", "@media (prefers-reduced-motion: reduce)", 'html[data-reduced-motion="1"]', ".sub-picker-pop", ".search-hist-pop", ".qtp-filter-pop", ".org-gctx-menu", ".docs-drawer-backdrop"]) {
    assert.ok(motionCss.includes(kf), `motion.css 应包含 ${kf}`);
  }
  assert.ok(skeletonCss.includes('html[data-reduced-motion="1"]'), "ui-skeleton.css 应联动精简动效开关关闭扫光");
  assert.ok(kitCss.includes('html[data-reduced-motion="1"]'), "ui-kit.css 应联动精简动效开关暂停公告跑马灯");
});
