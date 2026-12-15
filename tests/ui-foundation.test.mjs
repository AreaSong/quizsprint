import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  copyTriggerInlineStyle,
  ensureTriggerMounted,
  escapeAttr,
  hideNativeControl,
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

  // CheckChip
  const chip = renderCheckChipHtml({ id: "cc1", label: "仅看主观题", checked: true, size: "sm", title: "过滤客观题" });
  assert.match(chip, /class="qs-check-chip qs-check-chip--sm" data-qs-tip="过滤客观题"/);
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
      @media (max-width: 720px) {
        input { padding: 8px; }
      }
      input:not([type="checkbox"]) { padding: 6px; }
      /* 合法规则不应误报 */
      .search-wrap input { padding: 4px; }
      :where(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), select) { padding: 6px; }
      button, input, select { touch-action: manipulation; }
    `);
    fs.writeFileSync(path.join(tmp, "public/index.html"), `
      <link rel="stylesheet" href="/css/main.css">
      <link rel="stylesheet" href="/css/ui-controls.css">
      <link rel="stylesheet" href="/css/ui-tokens.css">
      <link rel="stylesheet" href="/css/ui-kit.css">
      <link rel="stylesheet" href="/css/ui-surfaces.css">
      <link rel="stylesheet" href="/css/ui-popovers.css">
      <link rel="stylesheet" href="/css/mobile.css">
    `);
    const errs = checkUiConventions(tmp, [badCss]);
    assert.ok(errs.some((e) => e.includes("[CSS_ACCENT_COLOR]")));
    assert.ok(errs.some((e) => e.includes("[CSS_DUPLICATE_CHECKBOX]")));
    assert.ok(errs.some((e) => e.includes("[CSS_BARE_INPUT]")));
    assert.ok(errs.some((e) => e.includes("[UI_CSS_LOAD_ORDER]")));
    // 裸 input 与仅排除 checkbox 漏排 radio/range 的两处均被命中，合法规则零误报
    assert.equal(errs.filter((e) => e.includes("[CSS_BARE_INPUT]")).length, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
