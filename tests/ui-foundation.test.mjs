import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  bindNativeProxyEvents,
  copyTriggerInlineStyle,
  createControlObserver,
  createTriggerCleanup,
  ensureTriggerMounted,
  escapeAttr,
  hideNativeControl,
  isTargetInOwnLabels,
  patchPrototypeProperty,
  syncTriggerCommon
} from "../public/js/ui/control-enhancer.js";
import {
  buildHtmlAttrs,
  renderBtnHtml,
  renderCheckboxHtml,
  renderCheckChipHtml,
  renderDisclosureHtml,
  renderIconBtnHtml,
  renderRadioGroupHtml,
  renderSwitchHtml
} from "../public/js/ui/controls.js";
import { bindFloatingDismiss, computeFloatingPos, getViewportRect } from "../public/js/ui/floating.js";
import { filterDatalistOptions } from "../public/js/ui/datalist-enhance.js";
import { buildCalendarCells, clampDateTimeToBounds, formatDateDisplay, isMomentOutOfRange, parseDateValue } from "../public/js/ui/date-picker-utils.js";
import { buildOrgHierarchy, buildOrgSelectOptions, buildOrgSelectOptionsHtml, collectSubtreeOrgIds } from "../public/js/ui/org-picker.js";
import { renderEmptyStateHtml, renderSegmentedHtml, renderStatStripHtml } from "../public/js/ui/primitives.js";
import { buildQrMatrix, renderQrCodeSvg } from "../public/js/ui/qrcode-svg.js";
import { highlightMatch, scoreAndFilterItems } from "../public/js/ui/search-suggest.js";
import { notifyPopoverOpen, onOtherPopoverOpen, renderPaneHtml, renderTabsHtml } from "../public/js/ui/surfaces.js";
import { renderTickerHtml } from "../public/js/ui/ticker.js";
import { parseTooltipParts, readTooltipText } from "../public/js/ui/tooltip.js";
import * as uiIndex from "../public/js/ui/index.js";
import { bindModalBackdropClose, createModalBackdrop } from "../public/js/ui/dialog.js";
import { checkUiConventions } from "../scripts/repo-ui-checks.mjs";

test("floating.js: getViewportRect 优先取 visualViewport 并正确兜底 innerWidth/innerHeight", () => {
  assert.deepEqual(
    getViewportRect({ innerWidth: 1200, innerHeight: 800, visualViewport: { width: 390, height: 420 } }),
    { width: 390, height: 420 }
  );
  assert.deepEqual(getViewportRect({ innerWidth: 1024, innerHeight: 768 }), { width: 1024, height: 768 });
});

test("floating.js: computeFloatingPos 支持四方向定位、三对齐、防溢出钳制、自动翻转与禁用翻转", () => {
  const win = { innerWidth: 800, innerHeight: 600 };

  // 1. 默认 bottom + start，空间充足
  const p1 = computeFloatingPos({ top: 100, bottom: 132, left: 60, right: 180, width: 120, height: 32 }, { width: 200, height: 180 }, { win });
  assert.equal(p1.placement, "bottom");
  assert.equal(p1.flipped, false);
  assert.equal(p1.top, 138);
  assert.equal(p1.left, 60);
  assert.equal(p1.transformOrigin, "top left");

  // 2. 下方不足自动翻至上方，且右对齐防右溢出
  const p2 = computeFloatingPos({ top: 500, bottom: 532, left: 700, right: 780 }, { width: 200, height: 160 }, { align: "end", gap: 6, pad: 10, maxHeight: 280, minHeight: 96, win });
  assert.equal(p2.placement, "top");
  assert.equal(p2.flipped, true);
  assert.equal(p2.top, 500 - 6 - 160);
  assert.equal(p2.left, 580);
  assert.equal(p2.transformOrigin, "bottom right");

  // 3. flip: false 强制不翻转并钳制在视口安全区内
  const p3 = computeFloatingPos({ top: 500, bottom: 532, left: 60, right: 160 }, { width: 180, height: 160 }, { flip: false, pad: 10, win });
  assert.equal(p3.placement, "bottom");
  assert.equal(p3.flipped, false);
  assert.equal(p3.top, 600 - 10 - 160);

  // 4. flipRequireFit: 对侧也不足时不强行翻转
  const p4 = computeFloatingPos({ top: 40, bottom: 72, left: 200, width: 40 }, { width: 100, height: 120 }, { placement: "bottom", align: "center", gap: 8, pad: 10, flipRequireFit: true, win: { innerWidth: 400, innerHeight: 160 } });
  assert.equal(p4.placement, "bottom");

  // 5. 左右方向（right -> left 翻转）
  const p5 = computeFloatingPos({ top: 200, bottom: 232, left: 720, right: 780, width: 60, height: 32 }, { width: 160, height: 100 }, { placement: "right", align: "center", gap: 8, pad: 10, win });
  assert.equal(p5.placement, "left");
  assert.equal(p5.flipped, true);
  assert.equal(p5.left, 720 - 8 - 160);
  assert.equal(p5.transformOrigin, "center right");

  // 6. 无 DOM 环境下 bindFloatingDismiss 安全降级
  const handle = bindFloatingDismiss({ isOpen: () => true, onClose: () => {} });
  assert.equal(typeof handle.dispose, "function");
  handle.dispose();
});

test("floating.js: bindFloatingDismiss 完整覆盖外部点击、内部放行、捕获 Esc、内外滚动、resize 覆写、互斥与 signal 卸载", () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origNode = globalThis.Node;
  class FakeNode {
    constructor(name = "") { this.name = name; this.children = []; }
    append(child) { this.children.push(child); return child; }
    contains(target) { return target === this || this.children.some((c) => c.contains?.(target)); }
  }
  const makeBus = () => {
    const map = new Map();
    return {
      addEventListener(type, fn, opts) {
        const sig = typeof opts === "object" ? opts?.signal : null;
        if (sig?.aborted) return;
        const list = map.get(type) || [];
        const entry = { fn, capture: Boolean(typeof opts === "boolean" ? opts : opts?.capture) };
        list.push(entry);
        map.set(type, list);
        sig?.addEventListener?.("abort", () => {
          const cur = map.get(type) || [];
          map.set(type, cur.filter((x) => x !== entry));
        }, { once: true });
      },
      emit(type, ev = {}) {
        for (const { fn } of [...(map.get(type) || [])]) fn(ev);
      },
      count(type) { return (map.get(type) || []).length; }
    };
  };
  const docBus = makeBus();
  const winBus = makeBus();
  const vvBus = makeBus();
  winBus.visualViewport = vvBus;
  globalThis.Node = FakeNode;
  globalThis.document = docBus;
  globalThis.window = winBus;
  try {
    const pop = new FakeNode("pop");
    const popChild = pop.append(new FakeNode("pop-child"));
    const anchor = new FakeNode("anchor");
    const extraInside = new FakeNode("label");
    const outside = new FakeNode("outside");
    let open = true;
    const closed = [];
    const resized = [];
    const ac = new AbortController();

    bindFloatingDismiss({
      isOpen: () => open,
      getPopover: () => pop,
      getAnchor: () => anchor,
      isInside: (t) => t === extraInside,
      isSamePopover: (owner) => owner === pop,
      onClose: (reason) => closed.push(reason),
      onResize: () => resized.push("resize"),
      signal: ac.signal
    });

    // 点击内部 / 锚点 / isInside 放行；点击外部关闭
    docBus.emit("pointerdown", { target: popChild });
    docBus.emit("pointerdown", { target: anchor });
    docBus.emit("pointerdown", { target: extraInside });
    assert.deepEqual(closed, []);
    docBus.emit("pointerdown", { target: outside });
    assert.deepEqual(closed, ["outside"]);

    // 浮层内部滚动放行，外部滚动关闭
    winBus.emit("scroll", { target: popChild });
    assert.deepEqual(closed, ["outside"]);
    winBus.emit("scroll", { target: outside });
    assert.deepEqual(closed, ["outside", "scroll"]);

    // onResize 覆写生效，不触发关闭
    vvBus.emit("resize", {});
    assert.deepEqual(resized, ["resize"]);
    assert.deepEqual(closed, ["outside", "scroll"]);

    // Escape 拦截冒泡与同级传播
    let stopped = false;
    let prevented = false;
    docBus.emit("keydown", {
      key: "Escape",
      preventDefault: () => { prevented = true; },
      stopPropagation: () => {},
      stopImmediatePropagation: () => { stopped = true; }
    });
    assert.equal(prevented, true);
    assert.equal(stopped, true);
    assert.equal(closed.at(-1), "escape");

    // qs:popover-open 互斥：同源放行、浮层内嵌套子浮层放行、其他浮层触发关闭
    docBus.emit("qs:popover-open", { detail: { ownerEl: pop, anchorEl: anchor } });
    docBus.emit("qs:popover-open", { detail: { ownerEl: new FakeNode("child-pop"), anchorEl: popChild } });
    assert.equal(closed.length, 3);
    docBus.emit("qs:popover-open", { detail: { ownerEl: new FakeNode("other-pop"), anchorEl: outside } });
    assert.equal(closed.at(-1), "popover");

    // signal abort 自动释放所有监听
    ac.abort();
    assert.equal(docBus.count("pointerdown"), 0);
    assert.equal(docBus.count("keydown"), 0);
    assert.equal(winBus.count("scroll"), 0);
    open = false;
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.Node = origNode;
  }
});

test("control-enhancer.js: 样式/无障碍镜像、js-* 隔离、重挂载自愈、title 迁移与原型属性劫持", async () => {
  assert.equal(escapeAttr('a"b&<c>'), "a&quot;b&amp;&lt;c&gt;");

  const makeMockEl = ({ classes = [], attrs = {}, style = {}, disabled = false, hidden = false, required = false } = {}) => {
    const attrMap = new Map(Object.entries(attrs));
    const clsSet = new Set(classes);
    let afterArg = null;
    return {
      style: { ...style },
      dataset: {},
      disabled,
      hidden,
      required,
      tabIndex: 0,
      isConnected: true,
      previousElementSibling: null,
      className: "",
      classList: {
        add: (...xs) => xs.forEach((x) => clsSet.add(x)),
        contains: (x) => clsSet.has(x),
        [Symbol.iterator]: () => clsSet.values()
      },
      getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
      setAttribute: (k, v) => attrMap.set(k, String(v)),
      removeAttribute: (k) => attrMap.delete(k),
      after: (node) => { afterArg = node; node.previousElementSibling = sourceRef; node.isConnected = true; },
      _getAfterArg: () => afterArg
    };
  };

  let sourceRef = null;
  const source = makeMockEl({
    classes: ["qs-native-select", "js-org-lvl", "my-compact"],
    attrs: { title: "选择班级" },
    style: { width: "160px", padding: "4px 8px", display: "none", position: "absolute" },
    required: true
  });
  sourceRef = source;
  const trigger = makeMockEl({ classes: ["is-invalid"] });

  hideNativeControl(source, "qs-native-select");
  assert.equal(source.tabIndex, -1);
  assert.equal(source.getAttribute("aria-hidden"), "true");

  copyTriggerInlineStyle(source, trigger);
  assert.equal(trigger.style.width, "160px");
  assert.equal(trigger.style.padding, "4px 8px");
  assert.equal(trigger.style.display, undefined);
  assert.equal(trigger.style.position, undefined);

  const state = syncTriggerCommon(source, trigger, {
    baseClass: "qs-select-trigger",
    nativeClass: "qs-native-select",
    extraClasses: ["is-open"],
    fallbackAriaLabel: "全部班级"
  });
  assert.equal(state.hidden, true);
  assert.equal(trigger.className, "qs-select-trigger my-compact is-open is-invalid");
  assert.equal(trigger.getAttribute("aria-label"), "全部班级");
  assert.equal(trigger.getAttribute("aria-required"), "true");
  assert.equal(source.getAttribute("title"), null);
  assert.equal(source.dataset.qsTip, "选择班级");
  assert.equal(trigger.dataset.qsTip, "选择班级");

  trigger.isConnected = false;
  ensureTriggerMounted(source, trigger);
  assert.equal(source._getAfterArg(), trigger);

  // 原型属性劫持
  class FakeControl {
    constructor() { this._val = ""; }
    get value() { return this._val; }
    set value(v) { this._val = String(v); }
  }
  const synced = [];
  const origSetter = patchPrototypeProperty(FakeControl.prototype, "value", (inst) => synced.push(inst.value));
  assert.equal(typeof origSetter, "function");
  const inst = new FakeControl();
  inst.value = "2026-12-16";
  await Promise.resolve();
  assert.deepEqual(synced, ["2026-12-16"]);

  // isTargetInOwnLabels / bindNativeProxyEvents / createTriggerCleanup
  const origNode = globalThis.Node;
  const origEl = globalThis.Element;
  class FakeNode {
    constructor(kids = []) { this.kids = kids; }
    contains(t) { return t === this || this.kids.some((k) => k.contains?.(t)); }
  }
  class FakeEl extends FakeNode {
    constructor({ connected = true, matched = false, sub = [] } = {}) {
      super();
      this.isConnected = connected;
      this.removed = false;
      this._matched = matched;
      this._sub = sub;
      this._ev = new Map();
      this.focused = 0;
    }
    matches() { return this._matched; }
    querySelectorAll() { return this._sub; }
    remove() { this.removed = true; }
    focus() { this.focused += 1; }
    addEventListener(type, fn) { this._ev.set(type, fn); }
    fire(type, e = { preventDefault() {}, stopPropagation() {} }) { this._ev.get(type)?.(e); }
  }
  globalThis.Node = FakeNode;
  globalThis.Element = FakeEl;
  try {
    const lblText = new FakeNode();
    const ownLabel = new FakeNode([lblText]);
    assert.equal(isTargetInOwnLabels({ labels: [ownLabel] }, lblText), true);
    assert.equal(isTargetInOwnLabels({ labels: [ownLabel] }, new FakeNode()), false);

    const srcEl = new FakeEl();
    srcEl.disabled = false;
    srcEl.readOnly = false;
    const trigEl = new FakeEl();
    trigEl.hidden = false;
    trigEl.disabled = false;
    const events = [];
    bindNativeProxyEvents(srcEl, trigEl, {
      onSync: () => events.push("sync"),
      onOpen: () => events.push("open"),
      canOpen: (s, t) => !s.disabled && !s.readOnly && !t.hidden
    });
    srcEl.fire("click");
    assert.deepEqual(events, ["sync", "open"]);
    assert.equal(trigEl.focused, 1);
    srcEl.readOnly = true;
    srcEl.fire("click");
    assert.deepEqual(events, ["sync", "open", "sync"]);
    srcEl.fire("focus");
    assert.equal(trigEl.focused, 2);
    srcEl.fire("change");
    assert.equal(events.at(-1), "sync");

    const map = new WeakMap();
    const deadSrc = new FakeEl({ connected: false, matched: true });
    const deadTrig = new FakeEl();
    const liveSrc = new FakeEl({ connected: true, matched: true });
    const liveTrig = new FakeEl();
    map.set(deadSrc, deadTrig);
    map.set(liveSrc, liveTrig);
    const cleanup = createTriggerCleanup(map, "select.qs-native-select");
    cleanup(new FakeEl({ sub: [deadSrc, liveSrc] }));
    assert.equal(deadTrig.removed, true);
    assert.equal(liveTrig.removed, false);
  } finally {
    globalThis.Node = origNode;
    globalThis.Element = origEl;
  }
});

test("controls.js: 声明式控件原语支持安全转义、默认配置与多变体覆写，图标按钮强校验提示", () => {
  assert.equal(buildHtmlAttrs({ "data-id": '1"2', disabled: true, hidden: false, "bad key": "x" }), ' data-id="1&quot;2" disabled');
  assert.equal(buildHtmlAttrs('data-k="v"'), ' data-k="v"');

  // Switch: inline 用 <span> 防止嵌套 <label> 且带 role="switch"，row 支持 desc，chip 支持紧凑胶囊
  const swInline = renderSwitchHtml({ id: "sw1", checked: true, title: "自动同步" });
  assert.match(swInline, /^<span class="qs-toggle" data-qs-tip="自动同步">/);
  assert.match(swInline, /role="switch"/);
  assert.match(swInline, /aria-label="自动同步"/);
  const swRow = renderSwitchHtml({ id: "sw2", label: "背题模式", desc: "直出参考答案", size: "sm", disabled: true, className: 'x"y' });
  assert.match(swRow, /class="switch-row qs-switch-row qs-switch-row--sm is-disabled x&quot;y"/);
  assert.match(swRow, /class="qs-switch-desc">直出参考答案</);
  const swChip = renderSwitchHtml({ id: "sw3", label: "自动轮询", variant: "chip" });
  assert.match(swChip, /class="qs-switch-chip"/);

  // Checkbox: 标签态与 bare 独立态
  const chkBare = renderCheckboxHtml({ bare: true, inputClass: "js-row-chk", size: "sm", title: "全选当前页" });
  assert.match(chkBare, /^<input type="checkbox"/);
  assert.match(chkBare, /class="qs-chk--sm js-row-chk"/);
  assert.match(chkBare, /aria-label="全选当前页"/);
  const chkLbl = renderCheckboxHtml({ id: "c1", label: "<script>x</script>", desc: "辅助说明" });
  assert.match(chkLbl, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(chkLbl, /qs-check-desc/);

  // CheckChip（含 wrapAttrs 外层覆写与安全转义）
  const chip = renderCheckChipHtml({ id: "cc1", label: "仅看主观题", checked: true, size: "sm", title: "过滤客观题", wrapAttrs: { style: "align-self:flex-start;", "data-k": 'a"b' } });
  assert.match(chip, /class="qs-check-chip qs-check-chip--sm" data-qs-tip="过滤客观题" style="align-self:flex-start;" data-k="a&quot;b"/);
  assert.match(chip, /id="cc1"/);
  assert.match(chip, /checked/);

  // RadioGroup
  const rg = renderRadioGroupHtml({
    name: "pick",
    variant: "seg",
    value: "manual",
    ariaLabel: "组卷方式",
    items: [
      { value: "byType", label: "按题型" },
      { value: "manual", label: "手动挑题" }
    ]
  });
  assert.match(rg, /class="qs-radio-group qs-radio-group--seg" role="radiogroup" aria-label="组卷方式"/);
  assert.match(rg, /value="manual" checked/);

  // Btn & IconBtn
  const btn = renderBtnHtml({ id: "b1", label: "保存", icon: "check", variant: "primary", size: "sm", attrs: { "data-act": "save" } });
  assert.match(btn, /class="qs-btn qs-btn--primary qs-btn--sm"/);
  assert.match(btn, /data-act="save"/);
  const iconOnlyViaBtn = renderBtnHtml({ icon: "copy", title: "复制 (C)" });
  assert.match(iconOnlyViaBtn, /aria-label="复制"/);

  assert.throws(() => renderIconBtnHtml({ icon: "copy" }), TypeError);
  const ibtn = renderIconBtnHtml({ icon: "copy", title: "复制答案 (C)", className: "js-copy" });
  assert.match(ibtn, /class="qs-btn qs-btn--ghost qs-btn--sm qs-btn--icon js-copy"/);
  assert.match(ibtn, /data-qs-tip="复制答案 \(C\)"/);
  assert.match(ibtn, /aria-label="复制答案"/);
  // 非快捷键括号缩写（如 TOTP）不被误剥离
  const totpBtn = renderIconBtnHtml({ icon: "key", title: "配置 2FA (TOTP)" });
  assert.match(totpBtn, /aria-label="配置 2FA \(TOTP\)"/);

  // Disclosure
  const disc = renderDisclosureHtml({ summary: "高级选项", bodyHtml: "<p>内容</p>", open: true });
  assert.match(disc, /<details class="qs-disclosure" open>/);
  assert.match(disc, /<summary class="qs-disclosure-sum"><span>高级选项<\/span><\/summary>/);
});

test("repo-ui-checks.mjs: 精准拦截 accent-color、重复复选外观、裸 input 规则与样式顺序错乱且零误报", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qs-ui-check-"));
  try {
    fs.mkdirSync(path.join(tmp, "public/css"), { recursive: true });
    const badCss = path.join(tmp, "public/css/bad.css");
    fs.writeFileSync(badCss, `
      .foo { accent-color: var(--accent); }
      .my-chk input[type="checkbox"] { appearance: none; width: 16px; }
      .dup-sum::-webkit-details-marker { display: none; }
      @media (max-width: 720px) {
        input { padding: 8px; }
      }
      input:not([type="checkbox"]) { padding: 6px; }
      .search-wrap input { padding: 4px; }
      /* 合法规则不应误报 */
      .search-wrap input[type="search"] { padding: 4px; }
      :where(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), select) { padding: 6px; }
      button, input, select { touch-action: manipulation; }
    `);
    const orphanUiCss = path.join(tmp, "public/css/ui-orphan.css");
    fs.writeFileSync(orphanUiCss, `.qs-orphan { color: var(--ink); }`);
    fs.writeFileSync(path.join(tmp, "public/index.html"), `
      <link rel="stylesheet" href="/css/main.css">
      <link rel="stylesheet" href="/css/ui-controls.css">
      <link rel="stylesheet" href="/css/ui-tokens.css">
      <link rel="stylesheet" href="/css/ui-kit.css">
      <link rel="stylesheet" href="/css/ui-surfaces.css">
      <link rel="stylesheet" href="/css/ui-popovers.css">
      <link rel="stylesheet" href="/css/search-suggest.css">
      <link rel="stylesheet" href="/css/themes.css">
      <link rel="stylesheet" href="/css/mobile.css">
      <link rel="stylesheet" href="/css/mobile-views.css">
    `);
    fs.mkdirSync(path.join(tmp, "public/js"), { recursive: true });
    const badJs = path.join(tmp, "public/js/bad-btn.js");
    fs.writeFileSync(badJs, `
      export const a = () => '<button type="button" class="qs-btn qs-btn--icon">×</button>';
      export const a2 = () => '<button type="button" class="qs-btn qs-btn--icon" data-title="误放行">×</button>';
      export const a3 = () => '<button type="button" class="qs-btn qs-btn--icon" title="">×</button>';
      export const b = (on) => \`<button type="button" class="qs-btn qs-btn--icon \${on ? "is-on" : ""}" aria-label="a > b" title="关闭">×</button>\`;
      export const c = () => '<button type="button" class="qs-btn qs-btn--icon" data-qs-tip="刷新">↻</button>';
      export const d = () => '<button type="button" class="qs-btn qs-btn--icon-text">带文字</button>';
    `);
    const errs = checkUiConventions(tmp, [badCss, orphanUiCss], [badJs]);
    assert.ok(errs.some((e) => e.includes("[CSS_ACCENT_COLOR]")));
    assert.ok(errs.some((e) => e.includes("[CSS_DUPLICATE_CHECKBOX]")));
    assert.ok(errs.some((e) => e.includes("[CSS_DUPLICATE_DETAILS_MARKER]")));
    assert.ok(errs.some((e) => e.includes("[CSS_BARE_INPUT]")));
    assert.ok(errs.some((e) => e.includes("[UI_CSS_LOAD_ORDER]") && e.includes("before")));
    assert.ok(errs.some((e) => e.includes("[UI_CSS_LOAD_ORDER]") && e.includes("ui-orphan.css")));
    // 缺提示、仅有 data-title、空 title="" 三处均命中；合法含 `>` 属性、data-qs-tip 与 qs-btn--icon-text 零误报
    assert.equal(errs.filter((e) => e.includes("[UI_ICON_BTN_TITLE]")).length, 3);
    // 裸 input、仅排除 checkbox 漏排 radio/range、以及带容器前缀的裸 input 三处均被命中，合法规则零误报
    assert.equal(errs.filter((e) => e.includes("[CSS_BARE_INPUT]")).length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("surfaces / primitives / ticker / org-picker / search-suggest 纯函数输出与排序高亮正确", () => {
  const pane = renderPaneHtml({ id: "p1", headHtml: "<b>头</b>", bodyHtml: "体", footHtml: "尾" });
  assert.match(pane, /<section id="p1" class="qs-pane">/);
  assert.match(pane, /qs-pane-head/);
  assert.match(pane, /qs-pane-foot/);

  const tabs = renderTabsHtml({ items: [{ value: "a", label: "总览", count: 3 }, { value: "b", label: "明细" }], activeValue: "a", btnClass: "js-t" });
  assert.match(tabs, /aria-selected="true" data-tab="a"/);
  assert.match(tabs, /qs-tab-cnt">3</);

  const seg = renderSegmentedHtml({ items: [{ value: "1", label: "全部" }, { value: "2", label: "错题" }], activeValue: "2", scrollable: true });
  assert.match(seg, /class="qs-seg qs-seg--scroll"/);
  assert.match(seg, /is-active" role="tab" aria-selected="true"/);

  const strip = renderStatStripHtml([{ value: 12, label: "已答", tone: "ok" }]);
  assert.match(strip, /qs-stat-item is-ok/);
  assert.equal(renderStatStripHtml([]), "");

  const empty = renderEmptyStateHtml({ title: "暂无<题>", desc: "换个筛选试试" });
  assert.match(empty, /暂无&lt;题&gt;/);

  const tkSingle = renderTickerHtml({ leadText: "公告", items: [{ title: "单条静止" }] });
  assert.match(tkSingle, /qs-ticker is-static/);
  const tkMulti = renderTickerHtml({ leadText: "公告", items: [{ title: "A" }, { title: "B" }] });
  assert.match(tkMulti, /aria-hidden="true"/);

  const units = [
    { id: "c1", name: "计算机学院", type: "college", parentId: "", pathLabel: "计算机学院" },
    { id: "m1", name: "软件工程", type: "major", parentId: "c1", pathLabel: "计算机学院 / 软件工程" },
    { id: "k1", name: "软工1班", type: "class", parentId: "m1", pathLabel: "计算机学院 / 软件工程 / 软工1班", inScope: false }
  ];
  const { ordered } = buildOrgHierarchy(units);
  assert.deepEqual(ordered.map((u) => [u.id, u.depth]), [["c1", 0], ["m1", 1], ["k1", 2]]);
  assert.deepEqual([...collectSubtreeOrgIds(units, "c1")], ["c1", "m1", "k1"]);
  assert.equal(buildOrgSelectOptions(units, { onlyManageable: true, emptyLabel: "" }).length, 2);

  assert.equal(highlightMatch("Hello <World>", ["world"]), 'Hello &lt;<mark class="qs-sbox-hl">World</mark>&gt;');
  const ranked = scoreAndFilterItems([
    { value: "x-admin-log", label: "包含匹配" },
    { value: "admin-user", label: "前缀匹配" },
    { value: "admin", label: "精确匹配" }
  ], "admin", 3);
  assert.deepEqual(ranked.map((r) => r.value), ["admin", "admin-user", "x-admin-log"]);
});

test("date-picker-utils.js: 东八区日期解析、边界钳制、此刻越界判定与 42 格月历稳定输出", () => {
  assert.deepEqual(parseDateValue("2026-12-16T09:05", true), { year: 2026, month: 12, day: 16, hour: 9, minute: 5 });
  assert.equal(parseDateValue("2026-02-30", false), null);
  assert.equal(formatDateDisplay("2026-12-16T09:05", true), "2026-12-16 09:05");
  assert.equal(clampDateTimeToBounds("2026-12-16T08:00", "2026-12-16T09:30", "2026-12-16T18:00"), "2026-12-16T09:30");
  assert.equal(isMomentOutOfRange({ min: "2026-12-17", max: "" }, { date: "2026-12-16", hm: "10:00" }, false), true);
  assert.equal(isMomentOutOfRange({ min: "2026-12-16T09:00", max: "2026-12-16T12:00" }, { date: "2026-12-16", hm: "10:00" }, true), false);
  const cells = buildCalendarCells(2026, 12);
  assert.equal(cells.length, 42);
  assert.equal(cells.filter((c) => !c.out).length, 31);
});

test("ui/index.js 聚合导出完整性与 dialog.js bindModalBackdropClose 幂等/signal 清理", () => {
  for (const fn of [
    "renderSwitchHtml", "renderCheckboxHtml", "renderCheckChipHtml", "renderRadioGroupHtml",
    "renderBtnHtml", "renderIconBtnHtml", "renderDisclosureHtml",
    "computeFloatingPos", "bindFloatingDismiss", "attachHoverCard", "attachSearchSuggest",
    "renderPaneHtml", "renderTabsHtml", "renderSegmentedHtml", "renderStatStripHtml",
    "renderEmptyStateHtml", "renderActionMenuHtml", "bindActionMenus",
    "openConfirmDialog", "openFormDialog", "openImageLightbox", "createModalBackdrop", "bindModalBackdropClose",
    "initNativeControlEnhancers", "renderRichMarkdown", "renderInlineMarkdown", "stripInlineImages",
    "renderQrCodeSvg", "buildQrMatrix", "filterDatalistOptions", "parseDateValue", "formatValidityMessage"
  ]) {
    assert.equal(typeof uiIndex[fn], "function", `ui/index.js 缺少导出 ${fn}`);
  }

  const fakeBackdrop = {};
  const ac = new AbortController();
  let count = 0;
  const close = bindModalBackdropClose(fakeBackdrop, () => { count += 1; }, { signal: ac.signal });
  assert.equal(fakeBackdrop._closeModal, close);
  ac.abort();
  assert.equal(count, 1);
  assert.equal(fakeBackdrop._closeModal, undefined);
  // 重复调用保持幂等
  close();
  assert.equal(count, 1);

  // reusable: true 支持静态持久遮罩多次开合，仅在 signal 中止且遮罩未隐藏时触发收尾并解绑 _closeModal
  const reusableBackdrop = { hidden: false };
  const reuseAc = new AbortController();
  let reuseCount = 0;
  const closeReusable = bindModalBackdropClose(reusableBackdrop, () => { reuseCount += 1; reusableBackdrop.hidden = true; }, { signal: reuseAc.signal, reusable: true });
  closeReusable();
  reusableBackdrop.hidden = false;
  closeReusable();
  assert.equal(reuseCount, 2);
  assert.equal(reusableBackdrop._closeModal, closeReusable);
  // 遮罩已隐藏时，signal 中止仅解绑 _closeModal 不误触发 onClose
  reuseAc.abort();
  assert.equal(reuseCount, 2);
  assert.equal(reusableBackdrop._closeModal, undefined);

  // 已 aborted 的 signal 调用 createModalBackdrop 不应向 body 挂载僵尸遮罩
  const origDoc = globalThis.document;
  const appended = [];
  globalThis.document = {
    createElement: () => ({ className: "", innerHTML: "", remove() {} }),
    body: { appendChild: (el) => appended.push(el) }
  };
  try {
    const deadAc = new AbortController();
    deadAc.abort();
    let closedCount = 0;
    createModalBackdrop({ signal: deadAc.signal, onClose: () => { closedCount += 1; } });
    assert.equal(appended.length, 0);
    assert.equal(closedCount, 1);
  } finally {
    globalThis.document = origDoc;
  }
});

test("repo-ui-checks.mjs: 精准拦截复合选择器裸 input 与重复 range 伪元素且不误报合法排除规则", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qs-ui-guard-"));
  try {
    const cssDir = path.join(tmp, "public/css");
    fs.mkdirSync(cssDir, { recursive: true });
    const badCss = path.join(cssDir, "biz-bad.css");
    const goodCss = path.join(cssDir, "biz-good.css");
    const tokensCss = path.join(cssDir, "ui-tokens.css");
    fs.writeFileSync(badCss, [
      ".box input { height: 32px; }",
      ".slider::-webkit-slider-thumb { width: 14px; }",
      ".rogue-pop { z-index: 950; }"
    ].join("\n"));
    fs.writeFileSync(goodCss, [
      '.box input:not([type="checkbox"]):not([type="radio"]):not([type="range"]) { height: 32px; }',
      '.box input[type="search"] { height: 32px; }',
      ".local-layer { z-index: 20; }",
      ".token-layer { z-index: var(--qs-z-lock, 980); }"
    ].join("\n"));
    fs.writeFileSync(tokensCss, ":root { --qs-z-watermark: 9990; } .tok-demo { z-index: 9990; }\n");

    const jsDir = path.join(tmp, "public/js/views/demo");
    const uiDir = path.join(tmp, "public/js/ui");
    fs.mkdirSync(jsDir, { recursive: true });
    fs.mkdirSync(uiDir, { recursive: true });
    const badJs = path.join(jsDir, "bad-view.js");
    const badModalJs = path.join(jsDir, "bad-modal.js");
    const goodJs = path.join(jsDir, "good-view.js");
    const controlsJs = path.join(uiDir, "controls.js");
    const dialogJs = path.join(uiDir, "dialog.js");
    fs.writeFileSync(badJs, 'export const a = () => `<input id="x" type="checkbox">`;\nexport const b = () => `<input type=\'radio\' name="r">`;\nexport const c = (m) => { m._closeModal = () => {}; };\n');
    fs.writeFileSync(badModalJs, 'export const openRogue = () => { const d = document.createElement("div"); d.className = "modal-backdrop"; document.body.appendChild(d); };\n');
    fs.writeFileSync(goodJs, '// 注释示例 <input type="checkbox"> m._closeModal = fn\nexport const cmp = (m, fn) => m._closeModal === fn;\nexport const sel = \'input[type="checkbox"]\';\nexport const ok = () => `<input type="text">`;\nexport const okDrawer = (bindModalBackdropClose) => { const d = document.createElement("div"); d.className = "modal-backdrop"; bindModalBackdropClose(d, () => {}); };\n');
    fs.writeFileSync(controlsJs, 'export const singleSource = () => `<input type="checkbox">`;\n');
    fs.writeFileSync(dialogJs, 'export const bind = (m, fn) => { m._closeModal = fn; };\n');

    const errs = checkUiConventions(tmp, [badCss, goodCss, tokensCss], [badJs, badModalJs, goodJs, controlsJs, dialogJs]);
    assert.ok(errs.some((e) => e.includes("[CSS_BARE_INPUT]") && e.includes("biz-bad.css")), "应拦截带容器前缀的裸 input");
    assert.ok(errs.some((e) => e.includes("[CSS_DUPLICATE_RANGE]") && e.includes("biz-bad.css")), "应拦截重复 range 滑块伪元素");
    assert.ok(errs.some((e) => e.includes("[CSS_Z_TOKEN_HIGH]") && e.includes("biz-bad.css")), "应拦截业务 CSS 硬编码高 z-index 魔数");
    assert.ok(!errs.some((e) => e.includes("biz-good.css")), "已排除非文本控件、低层级 z-index 与 var(--qs-z-*) 规则不应误报");
    assert.ok(!errs.some((e) => e.includes("public/css/ui-tokens.css")), "单源头 ui-tokens.css 应正常豁免");
    assert.equal(errs.filter((e) => e.includes("[UI_RAW_CHECKBOX_RADIO]") && e.includes("bad-view.js")).length, 2, "应拦截业务模块手写 checkbox/radio");
    assert.equal(errs.filter((e) => e.includes("[UI_RAW_MODAL_CLOSE]") && e.includes("bad-view.js")).length, 1, "应拦截 dialog.js 之外直接赋值 _closeModal");
    assert.equal(errs.filter((e) => e.includes("[UI_UNMANAGED_MODAL]") && e.includes("bad-modal.js")).length, 1, "应拦截未接入 dialog.js 的动态 modal-backdrop 创建");
    assert.ok(!errs.some((e) => e.includes("good-view.js")), "注释、选择器、普通文本框与合法托管抽屉不应误报");
    assert.ok(!errs.some((e) => e.includes("public/js/ui/controls.js")), "单源头 controls.js 应正常豁免");
    assert.ok(!errs.some((e) => e.includes("public/js/ui/dialog.js")), "单源头 dialog.js 应正常豁免");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("control-enhancer / datalist / tooltip / surfaces / floating / qrcode-svg 补全边界单测", async () => {
  // 1. filterDatalistOptions: 去重、前缀优先、排除精确匹配与截断
  assert.deepEqual(
    filterDatalistOptions(["  Java ", "JavaScript", "Java", "TypeScript", "MyJava", ""], "java", 3),
    ["JavaScript", "MyJava"]
  );
  assert.deepEqual(filterDatalistOptions(["A", "B", "C"], "", 2), ["A", "B"]);

  // 2. parseTooltipParts 与 readTooltipText 优先级
  assert.deepEqual(parseTooltipParts("收藏本题 (F)"), { text: "收藏本题", kbd: "F" });
  assert.deepEqual(parseTooltipParts("两步验证 (TOTP)"), { text: "两步验证 (TOTP)", kbd: "" });
  const fakeTipBtn = {
    dataset: { qsTip: "缓存提示" },
    _attrs: new Map([["title", "原生标题"], ["aria-label", "无障碍"]]),
    getAttribute(k) { return this._attrs.get(k) ?? null; },
    removeAttribute(k) { this._attrs.delete(k); }
  };
  assert.equal(readTooltipText(fakeTipBtn), "原生标题");
  assert.equal(fakeTipBtn.getAttribute("title"), null);
  assert.equal(fakeTipBtn.dataset.qsTip, "原生标题");

  // 3. buildOrgSelectOptionsHtml
  const orgOptsHtml = buildOrgSelectOptionsHtml([{ id: "c1", name: "计算机<学院>", type: "college", parentId: "" }], "c1");
  assert.match(orgOptsHtml, /value="c1" selected/);
  assert.match(orgOptsHtml, /计算机&lt;学院&gt;/);

  // 4. qrcode-svg.js
  const mat = buildQrMatrix("otpauth://totp/QuizSprint:demo?secret=JBSWY3DPEHPK3PXP");
  assert.ok(mat.length >= 21 && mat.length === mat[0].length);
  const svg = renderQrCodeSvg("https://example.com", { size: 160, margin: 2 });
  assert.match(svg, /^<svg[^>]*width="160" height="160"/);
  assert.throws(() => buildQrMatrix("x".repeat(400)), /过长/);

  // 5. createControlObserver + surfaces(notifyPopoverOpen/onOtherPopoverOpen) + floating(hashchange/blur/onScroll/dispose)
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origEl = globalThis.Element;
  const origNode = globalThis.Node;
  const origMO = globalThis.MutationObserver;
  const origForm = globalThis.HTMLFormElement;
  const origCE = globalThis.CustomEvent;
  try {
    class FakeNode {
      constructor(kids = []) { this.kids = kids; }
      contains(t) { return t === this || this.kids.some((k) => k.contains?.(t)); }
    }
    class FakeEl extends FakeNode {
      constructor(kids = [], matchFlag = false) { super(kids); this._matchFlag = matchFlag; }
      querySelectorAll() { return this.kids; }
    }
    class FakeForm extends FakeEl {}
    const docEv = new Map();
    const winEv = new Map();
    const attach = (map) => ({
      addEventListener(type, fn, opts) {
        const sig = typeof opts === "object" ? opts?.signal : null;
        if (sig?.aborted) return;
        const arr = map.get(type) || [];
        arr.push(fn);
        map.set(type, arr);
        sig?.addEventListener?.("abort", () => map.set(type, (map.get(type) || []).filter((x) => x !== fn)), { once: true });
      },
      removeEventListener(type, fn) { map.set(type, (map.get(type) || []).filter((x) => x !== fn)); },
      dispatchEvent(ev) { for (const fn of [...(map.get(ev.type) || [])]) fn(ev); }
    });
    const docBus = attach(docEv);
    const winBus = attach(winEv);
    let moCb = null;
    let disconnected = false;
    globalThis.Node = FakeNode;
    globalThis.Element = FakeEl;
    globalThis.HTMLFormElement = FakeForm;
    globalThis.CustomEvent = class FakeCustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
    globalThis.MutationObserver = class FakeMO {
      constructor(cb) { moCb = cb; }
      observe() {}
      disconnect() { disconnected = true; }
    };
    globalThis.document = docBus;
    globalThis.window = winBus;

    const enhanced = [];
    const cleaned = [];
    const resetSynced = [];
    const initialEl = new FakeEl([], true);
    const addedEl = new FakeEl([], true);
    const removedEl = new FakeEl([], true);
    const rootEl = new FakeEl([initialEl]);
    let afterBatches = 0;

    const obs = createControlObserver({
      root: rootEl,
      selector: "select",
      match: (n) => Boolean(n._matchFlag),
      enhance: (el) => enhanced.push(el),
      cleanup: (el) => cleaned.push(el),
      onAfterBatch: () => { afterBatches += 1; },
      nativeSelector: "select.qs-native-select",
      onFormReset: (el) => resetSynced.push(el)
    });
    assert.deepEqual(enhanced, [initialEl]);
    moCb([{ type: "childList", addedNodes: [addedEl], removedNodes: [removedEl] }]);
    assert.deepEqual(enhanced, [initialEl, addedEl]);
    assert.deepEqual(cleaned, [removedEl]);
    assert.equal(afterBatches, 1);

    const form = new FakeForm([initialEl]);
    docBus.dispatchEvent({ type: "reset", target: form });
    await Promise.resolve();
    assert.deepEqual(resetSynced, [initialEl]);
    obs.disconnect();
    assert.equal(disconnected, true);
    assert.equal((docEv.get("reset") || []).length, 0);

    // onOtherPopoverOpen: 嵌套子浮层放行，兄弟浮层关闭
    const nestedChild = new FakeNode();
    const popOwner = new FakeNode([nestedChild]);
    const otherPop = new FakeNode();
    let mutexClosed = 0;
    const popAc = new AbortController();
    onOtherPopoverOpen(() => popOwner, () => { mutexClosed += 1; }, popAc.signal);
    notifyPopoverOpen(popOwner, popOwner);
    notifyPopoverOpen(otherPop, nestedChild);
    assert.equal(mutexClosed, 0);
    notifyPopoverOpen(otherPop, otherPop);
    assert.equal(mutexClosed, 1);
    popAc.abort();

    // bindFloatingDismiss: hashchange / blur / onScroll / dispose
    const reasons = [];
    let scrollHits = 0;
    const handle = bindFloatingDismiss({
      isOpen: () => true,
      getPopover: () => popOwner,
      onClose: (r) => reasons.push(r),
      onScroll: () => { scrollHits += 1; },
      blur: true
    });
    winBus.dispatchEvent({ type: "scroll", target: otherPop });
    winBus.dispatchEvent({ type: "hashchange" });
    winBus.dispatchEvent({ type: "blur" });
    assert.equal(scrollHits, 1);
    assert.deepEqual(reasons, ["hashchange", "blur"]);
    handle.dispose();
    winBus.dispatchEvent({ type: "hashchange" });
    assert.deepEqual(reasons, ["hashchange", "blur"]);

    // renderSegmentedHtml 新增 id / btnClass / wrapAttrs / item.btnClass / item.attrs 覆写测试
    const extSeg = renderSegmentedHtml({
      id: "seg-main",
      items: [
        { value: "a", label: "选项A", id: "opt-a", btnClass: "is-on", attrs: { "data-key": "k1" } },
        { value: "b", label: "选项B", btnClass: "is-off" }
      ],
      activeValue: "a",
      dataAttr: "mode",
      btnClass: "js-seg-item",
      wrapAttrs: { "data-group": "g1" }
    });
    assert.match(extSeg, /id="seg-main"/);
    assert.match(extSeg, /data-group="g1"/);
    assert.match(extSeg, /id="opt-a" class="qs-seg-btn js-seg-item is-on is-active"/);
    assert.match(extSeg, /data-key="k1"/);
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.Element = origEl;
    globalThis.Node = origNode;
    globalThis.MutationObserver = origMO;
    globalThis.HTMLFormElement = origForm;
    globalThis.CustomEvent = origCE;
  }
});
