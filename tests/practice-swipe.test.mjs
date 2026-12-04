import assert from "node:assert/strict";
import test from "node:test";

globalThis.document = globalThis.document || { createElement: () => ({}) };
globalThis.window = globalThis.window || { addEventListener: () => {} };

const { bindSwipeNav } = await import("../public/js/views/practice/practice-notes.js");

const makeElement = ({ tag = "DIV", classes = [], scrollWidth = 300, clientWidth = 300, overflowX = "", parent = null } = {}) => {
  const listeners = new Map();
  const el = {
    tagName: tag,
    classList: { contains: (c) => classes.includes(c) },
    style: { overflowX, transition: "", transform: "" },
    scrollWidth,
    clientWidth,
    parentElement: parent,
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
      opts?.signal?.addEventListener("abort", () => {
        const arr = listeners.get(type) || [];
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }, { once: true });
    },
    emit(type, ev) {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    closest(selector) {
      const parts = selector.split(",").map((s) => s.trim());
      let cur = el;
      while (cur) {
        const hit = parts.some((sel) => {
          if (sel.startsWith(".")) return cur.classList.contains(sel.slice(1));
          if (sel === '[draggable="true"]') return Boolean(cur.draggable);
          return cur.tagName.toLowerCase() === sel.toLowerCase();
        });
        if (hit) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
  };
  return el;
};

const runSwipe = (root, target, points) => {
  const [start, ...moves] = points;
  const end = moves.at(-1) || start;
  root.emit("touchstart", { target, touches: [{ clientX: start.x, clientY: start.y }] });
  for (const p of moves) {
    const touches = p.touches || [{ clientX: p.x, clientY: p.y }];
    root.emit("touchmove", { target, touches });
  }
  root.emit("touchend", { target, changedTouches: [{ clientX: end.x, clientY: end.y }] });
};

test("bindSwipeNav 正常横向滑屏可切换上/下一题", () => {
  const root = makeElement();
  const textNode = makeElement({ tag: "P", parent: root });
  let prev = 0; let next = 0;
  const ac = new AbortController();
  bindSwipeNav(root, () => { prev += 1; }, () => { next += 1; }, ac.signal);

  runSwipe(root, textNode, [{ x: 240, y: 200 }, { x: 210, y: 202 }, { x: 140, y: 205 }]);
  assert.equal(next, 1);
  assert.equal(prev, 0);

  runSwipe(root, textNode, [{ x: 100, y: 200 }, { x: 135, y: 203 }, { x: 210, y: 206 }]);
  assert.equal(prev, 1);

  ac.abort();
  runSwipe(root, textNode, [{ x: 240, y: 200 }, { x: 210, y: 202 }, { x: 140, y: 205 }]);
  assert.equal(next, 1);
});

test("bindSwipeNav 在长图、图片容器与横向滚动区域滑动时不触发切题", () => {
  const root = makeElement();
  const imgWrap = makeElement({ tag: "DIV", classes: ["md-img-wrap"], parent: root });
  const img = makeElement({ tag: "IMG", classes: ["q-img"], parent: imgWrap });
  const wideBox = makeElement({ tag: "DIV", scrollWidth: 900, clientWidth: 320, overflowX: "auto", parent: root });
  const wideChild = makeElement({ tag: "SPAN", parent: wideBox });
  let prev = 0; let next = 0;
  bindSwipeNav(root, () => { prev += 1; }, () => { next += 1; });

  runSwipe(root, img, [{ x: 240, y: 200 }, { x: 200, y: 202 }, { x: 120, y: 204 }]);
  runSwipe(root, imgWrap, [{ x: 100, y: 200 }, { x: 140, y: 202 }, { x: 220, y: 204 }]);
  runSwipe(root, wideChild, [{ x: 240, y: 200 }, { x: 180, y: 202 }, { x: 110, y: 204 }]);
  assert.equal(prev, 0);
  assert.equal(next, 0);
});

test("bindSwipeNav 竖向滚动后斜漂、双指缩放或页面已放大时不触发切题", () => {
  const root = makeElement();
  const textNode = makeElement({ tag: "P", parent: root });
  let prev = 0; let next = 0;
  bindSwipeNav(root, () => { prev += 1; }, () => { next += 1; });

  // 先竖向滑动锁定 Y 轴，再横向偏移
  runSwipe(root, textNode, [{ x: 200, y: 120 }, { x: 196, y: 150 }, { x: 110, y: 165 }]);
  // 双指缩放中途抬起一指
  runSwipe(root, textNode, [
    { x: 220, y: 200 },
    { touches: [{ clientX: 200, clientY: 200 }, { clientX: 260, clientY: 200 }] },
    { x: 120, y: 202 }
  ]);
  // 浏览器视口处于放大状态
  globalThis.window.visualViewport = { scale: 1.5 };
  try {
    runSwipe(root, textNode, [{ x: 240, y: 200 }, { x: 200, y: 202 }, { x: 120, y: 204 }]);
  } finally {
    delete globalThis.window.visualViewport;
  }
  assert.equal(prev, 0);
  assert.equal(next, 0);
});
