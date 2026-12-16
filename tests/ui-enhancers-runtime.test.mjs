/**
 * 前端核心 UI 增强器与交互组件运行时 DOM 回归测试：
 * 补齐 dialog.js（[data-modal-close] 全局托管委托）、search-suggest.js、form-validation.js、
 * datalist-enhance.js、tooltip.js、org-picker.js（级联筛选）、surfaces.js 与 markdown.js 的真实交互单测。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { initDatalistEnhance } from "../public/js/ui/datalist-enhance.js";
import { bindModalBackdropClose, initGlobalModalDismiss } from "../public/js/ui/dialog.js";
import { initGlobalFormValidation } from "../public/js/ui/form-validation.js";
import { prettifyMath, renderInlineMarkdown } from "../public/js/ui/markdown.js";
import { mountCascadeOrgFilter } from "../public/js/ui/org-picker.js";
import { attachSearchSuggest } from "../public/js/ui/search-suggest.js";
import { scrollActiveTabsIntoView } from "../public/js/ui/surfaces.js";
import { initGlobalTooltips } from "../public/js/ui/tooltip.js";

const createMiniClassList = (initial = "") => {
  const set = new Set(String(initial).split(/\s+/).filter(Boolean));
  return {
    add: (...cls) => cls.forEach((c) => { if (c) set.add(c); }),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      const next = force === undefined ? !set.has(c) : Boolean(force);
      if (next) set.add(c);
      else set.delete(c);
      return next;
    },
    toString: () => [...set].join(" "),
    [Symbol.iterator]: () => set[Symbol.iterator]()
  };
};

const createBus = () => {
  const map = new Map();
  return {
    addEventListener(type, fn, opts) {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
      opts?.signal?.addEventListener("abort", () => map.get(type)?.delete(fn), { once: true });
    },
    removeEventListener(type, fn) { map.get(type)?.delete(fn); },
    dispatch(type, evt = {}) {
      const e = {
        type,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this._stopped = true; },
        stopImmediatePropagation() { this._immStopped = true; },
        ...evt
      };
      for (const fn of [...(map.get(type) || [])]) fn(e);
      return e;
    }
  };
};

const createDomNode = (tag = "DIV") => {
  const bus = createBus();
  const attrs = new Map();
  const children = [];
  const node = {
    tagName: tag.toUpperCase(),
    id: "",
    type: "",
    value: "",
    hidden: false,
    disabled: false,
    readOnly: false,
    open: false,
    scrollLeft: 0,
    scrollHeight: 160,
    offsetWidth: 260,
    offsetHeight: 36,
    selectionStart: 0,
    dataset: {},
    style: {},
    parentNode: null,
    get parentElement() { return this.parentNode; },
    nextElementSibling: null,
    isConnected: true,
    classList: createMiniClassList(),
    get className() { return this.classList.toString(); },
    set className(v) { this.classList = createMiniClassList(v); },
    _text: "",
    get textContent() {
      if (children.length) return children.map((c) => c.textContent ?? c._text ?? "").join("");
      return this._text;
    },
    set textContent(v) {
      this._text = String(v ?? "");
      children.length = 0;
    },
    _innerHTML: "",
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) { this._innerHTML = String(v ?? ""); },
    setAttribute(k, v) {
      const val = String(v);
      attrs.set(k, val);
      if (k === "id") this.id = val;
      if (k === "type") this.type = val;
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = val;
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) {
      if (child.parentNode && child.parentNode._children) {
        const idx = child.parentNode._children.indexOf(child);
        if (idx >= 0) child.parentNode._children.splice(idx, 1);
      }
      children.push(child);
      child.parentNode = node;
      child.isConnected = true;
      return child;
    },
    insertBefore(newNode, refNode) {
      const idx = children.indexOf(refNode);
      if (idx >= 0) children.splice(idx, 0, newNode);
      else children.push(newNode);
      newNode.parentNode = node;
      newNode.isConnected = true;
      return newNode;
    },
    remove() {
      this.isConnected = false;
      this._removed = true;
      if (this.parentNode?._children) {
        const idx = this.parentNode._children.indexOf(this);
        if (idx >= 0) this.parentNode._children.splice(idx, 1);
      }
    },
    contains(other) {
      if (!other) return false;
      if (other === node) return true;
      return children.some((c) => c === other || c.contains?.(other));
    },
    matches(sel) {
      return sel.split(",").map((s) => s.trim()).some((part) => {
        if (part === "*") return true;
        if (part === ":focus-visible") return Boolean(this._focusVisible);
        if (part === ":disabled") return Boolean(this.disabled);
        const tagAttr = part.match(/^([a-zA-Z0-9_-]+)\[([^\]=]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
        if (tagAttr) {
          const [, tg, k, v] = tagAttr;
          if (this.tagName.toLowerCase() !== tg.toLowerCase()) return false;
          return v !== undefined ? this.getAttribute(k) === v : this.hasAttribute(k);
        }
        if (part.startsWith(".")) return this.classList.contains(part.slice(1));
        if (part.startsWith("[") && part.endsWith("]")) {
          const inner = part.slice(1, -1);
          if (inner === "data-qs-tip") return Boolean(this.dataset?.qsTip);
          if (inner.includes("=")) {
            const [k, raw] = inner.split("=");
            return this.getAttribute(k.trim()) === raw.replace(/^["']|["']$/g, "");
          }
          return this.hasAttribute(inner);
        }
        return this.tagName.toLowerCase() === part.toLowerCase();
      });
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const ch of (n._children || [])) {
          if (ch.matches?.(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    getBoundingClientRect: () => ({ top: 120, bottom: 156, left: 100, right: 320, width: 220, height: 36 }),
    focus() { this._focused = true; globalThis.document.activeElement = this; },
    setSelectionRange(start) { this.selectionStart = start; },
    scrollIntoView() { this._scrolled = true; },
    cloneNode() {
      const cp = createDomNode(this.tagName);
      cp._text = this.textContent;
      return cp;
    },
    addEventListener: bus.addEventListener,
    removeEventListener: bus.removeEventListener,
    dispatchEvent(evt) {
      const type = evt?.type || String(evt);
      this._dispatched.push(type);
      return bus.dispatch(type, evt);
    },
    dispatch: bus.dispatch,
    _children: children,
    _dispatched: []
  };
  return node;
};

const withRuntimeEnv = async (fn) => {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    Element: globalThis.Element,
    Node: globalThis.Node,
    HTMLInputElement: globalThis.HTMLInputElement,
    MutationObserver: globalThis.MutationObserver,
    Event: globalThis.Event,
    CustomEvent: globalThis.CustomEvent,
    requestAnimationFrame: globalThis.requestAnimationFrame
  };
  const docBus = createBus();
  const winBus = createBus();
  const observers = [];
  const byId = new Map();

  class FakeNode {}
  class FakeElement extends FakeNode {}
  class FakeInput extends FakeElement {}

  const wrapNode = (tag) => {
    const n = createDomNode(tag);
    Object.setPrototypeOf(n, tag.toUpperCase() === "INPUT" ? FakeInput.prototype : FakeElement.prototype);
    return n;
  };
  const body = wrapNode("BODY");

  globalThis.Node = FakeNode;
  globalThis.Element = FakeElement;
  globalThis.HTMLInputElement = FakeInput;
  globalThis.Event = class FakeEvent { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } };
  globalThis.CustomEvent = class FakeCustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
  globalThis.MutationObserver = class FakeMO {
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe() {}
    disconnect() {}
    trigger(muts) { this.cb(muts); }
  };
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: () => ({ matches: true }),
    addEventListener: winBus.addEventListener,
    removeEventListener: winBus.removeEventListener,
    dispatchEvent: (e) => winBus.dispatch(e.type, e)
  };
  globalThis.document = {
    body,
    activeElement: null,
    createElement: (tag) => wrapNode(tag),
    createTextNode: (t) => ({ _text: String(t ?? ""), textContent: String(t ?? "") }),
    getElementById: (id) => byId.get(id) || body.querySelectorAll("*").find((n) => n.id === id) || null,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener: docBus.addEventListener,
    removeEventListener: docBus.removeEventListener,
    dispatchEvent: (e) => docBus.dispatch(e.type, e)
  };

  try {
    return await fn({ body, docBus, winBus, observers, wrapNode, byId });
  } finally {
    Object.assign(globalThis, saved);
  }
};

test("dialog.js: 托管遮罩内 [data-modal-close] 按钮走全局委托统一关闭且防递归", async () => {
  await withRuntimeEnv(async ({ body, docBus, wrapNode }) => {
    initGlobalModalDismiss();
    const backdrop = wrapNode("DIV");
    backdrop.className = "modal-backdrop";
    const closeBtn = wrapNode("BUTTON");
    closeBtn.setAttribute("data-modal-close", "");
    backdrop.appendChild(closeBtn);
    body.appendChild(backdrop);

    let closedCount = 0;
    bindModalBackdropClose(backdrop, () => {
      closedCount += 1;
      backdrop.hidden = true;
    }, { reusable: true });

    docBus.dispatch("click", { target: closeBtn });
    assert.equal(closedCount, 1);
    assert.equal(backdrop.hidden, true);

    // 锁定关闭态时不触发关闭
    backdrop.hidden = false;
    backdrop.dataset.lockDismiss = "1";
    docBus.dispatch("click", { target: closeBtn });
    assert.equal(closedCount, 1);
  });
});

test("search-suggest.js: attachSearchSuggest 包装输入框、异步联想、幽灵补全与清空完整闭环", async () => {
  await withRuntimeEnv(async ({ body, wrapNode }) => {
    const host = wrapNode("DIV");
    const input = wrapNode("INPUT");
    input.value = "";
    host.appendChild(input);
    body.appendChild(host);

    let selected = null;
    let cleared = 0;
    const ac = new AbortController();
    const ctrl = attachSearchSuggest(input, {
      getItems: async (q) => [
        { value: "alice", label: "Alice", sub: "计算机学院", completeText: "alice-admin" },
        { value: "bob", label: "Bob", sub: "软件工程" }
      ].filter((x) => !q || x.value.includes(q.toLowerCase())),
      onSelect: (it) => { selected = it; },
      onClear: () => { cleared += 1; },
      signal: ac.signal
    });
    assert.ok(ctrl);
    assert.equal(attachSearchSuggest(input, { getItems: () => [] }), ctrl, "重复挂载应幂等返回同一控制器");
    assert.equal(input.classList.contains("qs-sbox-input"), true);

    input.focus();
    await ctrl.open();
    const pop = body._children.find((n) => n.classList.contains("qs-sbox-pop"));
    assert.ok(pop && pop.classList.contains("is-open"));
    assert.match(pop.innerHTML, /Alice/);

    // 键盘 ArrowDown 切换到第二项 + Enter 选中
    input.dispatch("keydown", { key: "ArrowDown" });
    input.dispatch("keydown", { key: "Enter" });
    assert.equal(selected?.value, "bob");
    assert.equal(input.value, "bob");
    assert.equal(pop.classList.contains("is-open"), false);

    // 清空按钮触发 onClear 并置空输入框
    const clearBtn = host.querySelector(".qs-sbox-clear");
    assert.ok(clearBtn && clearBtn.hidden === false);
    clearBtn.dispatch("click");
    assert.equal(input.value, "");
    assert.equal(cleared, 1);

    // signal abort 自动移除弹出层并清理控制器
    ac.abort();
    assert.equal(pop._removed, true);
    assert.equal(input._qsSuggestCtrl, undefined);
  });
});

test("form-validation.js: initGlobalFormValidation 拦截 invalid、展开祖先 details 并转发聚焦至自研触发器", async () => {
  await withRuntimeEnv(async ({ body, docBus, wrapNode }) => {
    const details = wrapNode("DETAILS");
    details.open = false;
    const sel = wrapNode("SELECT");
    sel.className = "qs-native-select";
    sel.setAttribute("aria-label", "目标题库");
    sel.validity = { valueMissing: true };
    const trig = wrapNode("BUTTON");
    trig.className = "qs-select-trigger";
    sel.nextElementSibling = trig;
    details.appendChild(sel);
    details.appendChild(trig);
    body.appendChild(details);

    initGlobalFormValidation();
    const evt = docBus.dispatch("invalid", { target: sel });
    assert.equal(evt.defaultPrevented, true, "必须阻止浏览器原生校验气泡");
    assert.equal(details.open, true, "应自动展开折叠祖先 details");
    assert.equal(trig._focused, true, "应转发聚焦至可见自研触发按钮");
    assert.equal(trig.classList.contains("is-invalid"), true);
    assert.equal(sel.classList.contains("is-invalid"), true);

    // 控件变更后立即清除 .is-invalid 红框
    sel.dispatch("change");
    assert.equal(trig.classList.contains("is-invalid"), false);
  });
});

test("datalist-enhance.js: initDatalistEnhance 迁移 list 属性、展开候选并支持点击选定派发事件", async () => {
  await withRuntimeEnv(async ({ body, wrapNode, byId }) => {
    const dl = wrapNode("DATALIST");
    dl.id = "dl-city";
    const opt1 = wrapNode("OPTION"); opt1.value = "计算机科学";
    const opt2 = wrapNode("OPTION"); opt2.value = "软件工程";
    dl.appendChild(opt1);
    dl.appendChild(opt2);
    byId.set("dl-city", dl);
    body.appendChild(dl);

    const inp = wrapNode("INPUT");
    inp.setAttribute("list", "dl-city");
    body.appendChild(inp);

    initDatalistEnhance();
    assert.equal(inp.dataset.qsList, "dl-city");
    assert.equal(inp.hasAttribute("list"), false, "必须移除原生 list 避免系统灰白下拉");
    assert.equal(inp.getAttribute("aria-autocomplete"), "list");

    inp.focus();
    inp.dispatch("focus");
    const menu = body._children.find((n) => n.classList.contains("qs-dl-menu"));
    assert.ok(menu, "聚焦后应渲染主题联想菜单");
    const optBtns = menu.querySelectorAll(".qs-dl-opt");
    assert.equal(optBtns.length, 2);

    optBtns[1].dispatch("click");
    assert.equal(inp.value, "软件工程");
    assert.ok(inp._dispatched.includes("input") && inp._dispatched.includes("change"));
  });
});

test("tooltip.js: initGlobalTooltips 剥离原生 title、悬停渲染快捷键键帽并响应动态属性变化", async () => {
  await withRuntimeEnv(async ({ body, docBus, observers, wrapNode }) => {
    const btn = wrapNode("BUTTON");
    btn.setAttribute("title", "收藏本题 (F)");
    body.appendChild(btn);

    initGlobalTooltips();
    assert.equal(btn.getAttribute("title"), null);
    assert.equal(btn.dataset.qsTip, "收藏本题 (F)");
    assert.equal(btn.getAttribute("aria-label"), "收藏本题");

    docBus.dispatch("pointerover", { target: btn, pointerType: "mouse", clientX: 120, clientY: 130 });
    const tip = body._children.find((n) => n.id === "qs-tooltip");
    assert.ok(tip && tip.hidden === false);
    assert.equal(tip.classList.contains("is-visible"), true);
    assert.equal(tip.textContent, "收藏本题F");

    // 动态更新 title 经 MutationObserver 即时同步
    btn.setAttribute("title", "已收藏 (F)");
    observers[observers.length - 1]?.trigger([{ type: "attributes", target: btn, attributeName: "title" }]);
    assert.equal(btn.dataset.qsTip, "已收藏 (F)");
    assert.equal(btn.getAttribute("aria-label"), "已收藏");

    docBus.dispatch("pointerdown", { target: body });
    assert.equal(tip.hidden, true);
  });
});

test("org-picker / surfaces / markdown: 级联筛选、激活页签居中滚入与行内数学公式渲染", async () => {
  await withRuntimeEnv(async ({ wrapNode }) => {
    // 1. mountCascadeOrgFilter
    const units = [
      { id: "c1", name: "信息学院", type: "college", parentId: "", collegeId: "c1" },
      { id: "m1", name: "计科专业", type: "major", parentId: "c1", collegeId: "c1", majorId: "m1" },
      { id: "g1", name: "2024级", type: "grade", parentId: "m1", collegeId: "c1", majorId: "m1", gradeId: "g1" },
      { id: "cl1", name: "计科1班", type: "class", parentId: "g1", collegeId: "c1", majorId: "m1", gradeId: "g1", classId: "cl1" }
    ];
    const host = wrapNode("DIV");
    const picker = mountCascadeOrgFilter(host, units, { value: "cl1", includeUnassigned: true });
    assert.equal(picker.getValue(), "cl1");
    assert.match(host.innerHTML, /信息学院/);
    assert.match(host.innerHTML, /计科1班/);
    picker.setValue("__NONE__");
    assert.equal(picker.getValue(), "__NONE__");
    picker.setValue("m1");
    assert.equal(picker.getValue(), "m1");

    // 2. scrollActiveTabsIntoView
    const tabWrap = {
      scrollWidth: 600,
      clientWidth: 200,
      scrollLeft: 0,
      querySelector: () => ({ offsetLeft: 320, offsetWidth: 80 })
    };
    const fakeRoot = { querySelectorAll: (sel) => (sel === ".qs-tabs" ? [tabWrap] : []) };
    scrollActiveTabsIntoView(fakeRoot);
    assert.equal(tabWrap.scrollLeft, 260, "激活页签应居中滚入横向视口");

    // 3. markdown.js: prettifyMath 与 renderInlineMarkdown
    assert.match(prettifyMath("\\frac{a}{b} + \\alpha^2 \\leq \\infty"), /md-frac.*α<sup>2<\/sup> ≤ ∞/);
    const inline = renderInlineMarkdown("计算 $x_1 + x_2$ 与 `code` 与 **重点** <script>alert(1)</script>");
    assert.match(inline, /<span class="md-math-inline">x<sub>1<\/sub> \+ x<sub>2<\/sub><\/span>/);
    assert.match(inline, /<code>code<\/code>/);
    assert.match(inline, /<strong>重点<\/strong>/);
    assert.ok(!inline.includes("<script>"), "必须先转义防 XSS");
  });
});
