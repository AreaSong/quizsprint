import assert from "node:assert/strict";
import test from "node:test";
import { createPracticeKeydown } from "../public/js/views/practice/practice-notes.js";
import { bindImmersiveEscape } from "../public/js/views/practice/practice-toolbar.js";
import { positionMenuToViewport } from "../public/js/ui/menu.js";
import { computeTooltipPos, parseTooltipParts, readTooltipText, stripOneTitle } from "../public/js/ui/tooltip.js";
import { buildCalendarCells, clampDateTimeToBounds, formatDateDisplay, formatDateValue, parseDateValue } from "../public/js/ui/date-picker.js";
import { filterDatalistOptions } from "../public/js/ui/datalist-enhance.js";
import { formatValidityMessage, readFieldLabel, resolveVisibleFocusTarget } from "../public/js/ui/form-validation.js";
import { notifyPopoverOpen, onOtherPopoverOpen } from "../public/js/ui/surfaces.js";

const makeKeyEvent = (key) => {
  let prevented = false;
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: "DIV", isContentEditable: false },
    preventDefault() { prevented = true; },
    get prevented() { return prevented; }
  };
};

test("刷题快捷键：6~9 选项题未作答优先命中选项字母不误触发收藏/AI，常规 4 选题及揭晓后正常触发", () => {
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  globalThis.document = { body: { contains: () => true }, querySelector: () => null };
  globalThis.location = { hash: "#practice" };
  try {
    const clickedOptions = [];
    const shortcuts = [];
    const makeContainer = (optCount) => ({
      isConnected: true,
      querySelector: () => null,
      querySelectorAll: (sel) => sel === ".option-item"
        ? Array.from({ length: optCount }, (_, i) => ({ click: () => clickedOptions.push(i) }))
        : []
    });

    // 1. 9 选项题未作答：按 F 选第 6 项(idx=5)，按 I 选第 9 项(idx=8)
    let showAnswerNow = false;
    let opts = Array.from({ length: 9 }, (_, i) => `Opt ${i}`);
    const handler9 = createPracticeKeydown({
      container: makeContainer(9),
      getContext: () => ({ opts, showAnswerNow, isSubj: false, isMulti: false, reciteMask: false }),
      onPrev: () => {},
      onNext: () => {},
      onShortcut: (act) => { shortcuts.push(act); return true; }
    });
    handler9(makeKeyEvent("f"));
    handler9(makeKeyEvent("i"));
    assert.deepEqual(clickedOptions, [5, 8]);
    assert.deepEqual(shortcuts, []);

    // 2. 揭晓答案后：按 F / I 触发收藏与 AI
    showAnswerNow = true;
    handler9(makeKeyEvent("f"));
    handler9(makeKeyEvent("i"));
    assert.deepEqual(shortcuts, ["fav", "ai"]);

    // 3. 常规 4 选项题未作答：F/I 超出选项范围，正常触发收藏与 AI
    clickedOptions.length = 0;
    shortcuts.length = 0;
    showAnswerNow = false;
    opts = ["A", "B", "C", "D"];
    const handler4 = createPracticeKeydown({
      container: makeContainer(4),
      getContext: () => ({ opts, showAnswerNow, isSubj: false, isMulti: false, reciteMask: false }),
      onPrev: () => {},
      onNext: () => {},
      onShortcut: (act) => { shortcuts.push(act); return true; }
    });
    handler4(makeKeyEvent("f"));
    handler4(makeKeyEvent("i"));
    assert.deepEqual(clickedOptions, []);
    assert.deepEqual(shortcuts, ["fav", "ai"]);
  } finally {
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }
});

test("刷题 Esc 分层关闭：非沉浸模式下可正常关闭笔记/答题卡/AI 弹窗且不误触发退出沉浸", () => {
  const prevDoc = globalThis.document;
  const listeners = [];
  globalThis.document = {
    activeElement: { tagName: "BODY" },
    getElementById: () => null,
    querySelector: () => null,
    addEventListener: (type, fn, opts) => {
      if (type === "keydown") listeners.push(fn);
      opts?.signal?.addEventListener?.("abort", () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      });
    }
  };
  try {
    const notesM = { hidden: false };
    const sheetM = { hidden: false };
    const aiM = { hidden: false };
    const container = {
      querySelector: (sel) => ({ "#notes-modal": notesM, "#sheet-modal": sheetM, "#ai-chat-modal": aiM }[sel] || null)
    };
    let immersive = false;
    let exited = 0;
    let flushed = 0;
    let aiClosed = 0;
    const ac = new AbortController();
    bindImmersiveEscape({
      container,
      signal: ac.signal,
      getImmersive: () => immersive,
      onExit: () => { exited += 1; },
      onFlushNotes: () => { flushed += 1; },
      onCloseAi: () => { aiClosed += 1; aiM.hidden = true; }
    });

    const fireEsc = () => listeners.forEach((fn) => fn(makeKeyEvent("Escape")));
    fireEsc();
    assert.equal(notesM.hidden, true);
    assert.equal(flushed, 1);
    assert.equal(exited, 0);

    fireEsc();
    assert.equal(sheetM.hidden, true);
    assert.equal(exited, 0);

    fireEsc();
    assert.equal(aiM.hidden, true);
    assert.equal(aiClosed, 1);
    assert.equal(exited, 0);

    // 非沉浸模式下全部弹窗关闭后再按 Esc 不触发 onExit
    fireEsc();
    assert.equal(exited, 0);

    // 浏览器全屏态下按 Esc 仅交给浏览器退出全屏，绝不连锁退出沉浸模式
    immersive = true;
    globalThis.document.fullscreenElement = {};
    fireEsc();
    assert.equal(exited, 0);

    // 非全屏沉浸态下无弹窗时按 Esc 触发退出沉浸
    globalThis.document.fullscreenElement = null;
    fireEsc();
    assert.equal(exited, 1);
    ac.abort();
  } finally {
    globalThis.document = prevDoc;
  }
});

test("positionMenuToViewport 使用 fixed 视口定位并按可用空间自适应翻转与收紧高度", () => {
  const makePop = (width, height, rightAligned = true) => ({
    style: {},
    scrollHeight: height,
    classList: { contains: (c) => rightAligned && c === "qs-menu-pop--right" },
    getBoundingClientRect: () => ({ width, height })
  });
  // 场景 1：列表底部行触发，下方不足时向上完整展开且不超出顶部视口
  const popBottom = makePop(196, 320, true);
  const trigBottom = { getBoundingClientRect: () => ({ left: 820, right: 850, top: 680, bottom: 710 }) };
  positionMenuToViewport(popBottom, trigBottom, { innerWidth: 1280, innerHeight: 740 });
  assert.equal(popBottom.style.position, "fixed");
  assert.equal(popBottom.style.left, "654px");
  assert.equal(popBottom.style.top, "350px");
  assert.equal(popBottom.style.maxHeight, "400px");

  // 场景 2：极矮视口中向上翻转自动收紧 maxHeight，首项保持在视口安全边距内不被截断
  const popTight = makePop(196, 360, true);
  const trigTight = { getBoundingClientRect: () => ({ left: 20, right: 50, top: 260, bottom: 290 }) };
  positionMenuToViewport(popTight, trigTight, { innerWidth: 400, innerHeight: 360 });
  assert.equal(popTight.style.position, "fixed");
  assert.equal(popTight.style.top, "10px");
  assert.equal(popTight.style.left, "10px");
  assert.equal(popTight.style.maxHeight, "244px");
});

test("tooltip 组件可正确拆解末尾快捷键并计算视口防溢出位置", () => {
  assert.deepEqual(parseTooltipParts("收藏 (F)"), { text: "收藏", kbd: "F" });
  assert.deepEqual(parseTooltipParts("开启或关闭背题模式 (R)"), { text: "开启或关闭背题模式", kbd: "R" });
  assert.deepEqual(parseTooltipParts("复制本题分享链接"), { text: "复制本题分享链接", kbd: "" });

  // 右上角边缘按钮：向下居中对齐且左移避免超出视口右边界
  const rightPos = computeTooltipPos(
    { left: 1245, right: 1275, top: 10, bottom: 40, width: 30, height: 30 },
    { width: 96, height: 28 },
    { innerWidth: 1280, innerHeight: 720 }
  );
  assert.equal(rightPos.placeTop, false);
  assert.equal(rightPos.top, 48);
  assert.equal(rightPos.left, 1174);

  // 底部按钮：下方不足自动翻转至按钮上方
  const bottomPos = computeTooltipPos(
    { left: 600, right: 640, top: 684, bottom: 714, width: 40, height: 30 },
    { width: 100, height: 28 },
    { innerWidth: 1280, innerHeight: 720 }
  );
  assert.equal(bottomPos.placeTop, true);
  assert.equal(bottomPos.top, 648);
});

test("readTooltipText 按 title > data-qs-tip > aria-label > 带图标按钮文案四级兜底并自动去重原生 title", () => {
  const makeEl = ({ attrs = {}, dataset = {}, hasSvg = false, text = "", badgeTexts = [] } = {}) => {
    const map = new Map(Object.entries(attrs));
    return {
      dataset,
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      removeAttribute: (k) => map.delete(k),
      querySelector: (sel) => (sel === "svg" && hasSvg ? {} : null),
      cloneNode: () => {
        let cur = text;
        return {
          querySelectorAll: () => badgeTexts.map((b) => ({ remove: () => { cur = cur.replace(b, ""); } })),
          get textContent() { return cur; }
        };
      }
    };
  };

  // 1. 原生 title 自动迁移到 data-qs-tip 并移除原生属性（避免系统灰框），动态更新 title 时覆盖旧缓存
  const btn = makeEl({ attrs: { title: "收藏 (F)", "aria-label": "收藏本题" }, dataset: {} });
  assert.equal(readTooltipText(btn), "收藏 (F)");
  assert.equal(btn.getAttribute("title"), null);
  assert.equal(btn.dataset.qsTip, "收藏 (F)");
  assert.equal(readTooltipText(btn), "收藏 (F)");

  // 2. 无 title / data-qs-tip 时降级读取 aria-label
  const ariaBtn = makeEl({ attrs: { "aria-label": "删除截图" }, dataset: {} });
  assert.equal(readTooltipText(ariaBtn), "删除截图");

  // 3. 仅有 <svg> 的图标按钮自动提取紧凑文案并剥离角标数字；纯符号无文案返回空
  const svgBtn = makeEl({ hasSvg: true, text: "答题卡 12/50", badgeTexts: ["12/50"] });
  assert.equal(readTooltipText(svgBtn), "答题卡");
  const symBtn = makeEl({ hasSvg: true, text: "×" });
  assert.equal(readTooltipText(symBtn), "");
});

test("date-picker 解析/格式化/东八区月历网格与 datalist 联想过滤均准确无误", () => {
  // 日期与日期时间往返解析及非法日期拦截
  assert.deepEqual(parseDateValue("2026-12-15", false), { year: 2026, month: 12, day: 15, hour: 0, minute: 0 });
  assert.deepEqual(parseDateValue("2026-12-15T16:30", true), { year: 2026, month: 12, day: 15, hour: 16, minute: 30 });
  assert.equal(parseDateValue("2026-02-29", false), null);
  assert.ok(parseDateValue("2024-02-29", false));
  assert.equal(formatDateValue({ year: 2026, month: 5, day: 8, hour: 9, minute: 5 }, true), "2026-05-08T09:05");
  assert.equal(formatDateDisplay("2026-05-08T09:05", true), "2026-05-08 09:05");
  assert.equal(formatDateDisplay("2026-05-08", false), "2026-05-08");

  // 2026-12-01 为周二，周一首列应有 1 格上月占位（11-30），总计 42 格
  const cells = buildCalendarCells(2026, 12);
  assert.equal(cells.length, 42);
  assert.equal(cells[0].ymd, "2026-11-30");
  assert.equal(cells[0].out, true);
  assert.equal(cells[1].ymd, "2026-12-01");
  assert.equal(cells[1].out, false);
  assert.equal(cells[31].ymd, "2026-12-31");

  // datalist 联想：去重、忽略完全相等项、前缀命中优先于子串命中
  const filtered = filterDatalistOptions(["核心主线", "主线任务", "主线", "运维主线", "核心主线"], "主线");
  assert.deepEqual(filtered, ["主线任务", "核心主线", "运维主线"]);
  assert.deepEqual(filterDatalistOptions(["A", "B", "A"], ""), ["A", "B"]);
});

test("form-validation 能提取可读字段名、输出中文校验提示并定位到自研可见触发按钮", () => {
  const makeField = ({ tagName = "INPUT", type = "text", ariaLabel = "", placeholder = "", labelText = "", min, max, minLength, validity = {}, classes = [], nextEl = null } = {}) => ({
    tagName,
    type,
    min,
    max,
    minLength,
    validity,
    classList: { contains: (c) => classes.includes(c) },
    nextElementSibling: nextEl,
    getAttribute: (k) => (k === "aria-label" ? ariaLabel : (k === "placeholder" ? placeholder : null)),
    closest: (sel) => (sel === "label" && labelText ? {
      cloneNode: () => ({ querySelectorAll: () => [], textContent: labelText })
    } : null)
  });

  // 1. 必填输入框 / 下拉框 / 网址 / 数值下界
  assert.equal(readFieldLabel(makeField({ labelText: "考试名称（必填）" })), "考试名称");
  assert.equal(formatValidityMessage(makeField({ labelText: "用户名", validity: { valueMissing: true } })), "请填写「用户名」");
  assert.equal(formatValidityMessage(makeField({ tagName: "SELECT", labelText: "选择题库", validity: { valueMissing: true } })), "请选择「选择题库」");
  assert.equal(formatValidityMessage(makeField({ type: "url", labelText: "远程节点地址", validity: { typeMismatch: true } })), "「远程节点地址」请输入有效网址（以 http:// 或 https:// 开头）");
  assert.equal(formatValidityMessage(makeField({ type: "number", labelText: "及格分", min: "1", validity: { rangeUnderflow: true } })), "「及格分」不能小于 1");
  assert.equal(formatValidityMessage(makeField({ type: "password", placeholder: "输入密码", minLength: 4, validity: { tooShort: true } })), "「输入密码」至少需要 4 个字符");

  // 2. 隐藏原生 select / date 控件的焦点应转发至相邻自研触发按钮
  const triggerBtn = { classList: { contains: (c) => c === "qs-date-trigger" } };
  const hiddenDate = makeField({ type: "datetime-local", classes: ["qs-native-date"], nextEl: triggerBtn });
  assert.equal(resolveVisibleFocusTarget(hiddenDate), triggerBtn);

  const plainInput = makeField({ type: "text" });
  assert.equal(resolveVisibleFocusTarget(plainInput), plainInput);

  // 3. stepMismatch 输出具体步长，且支持 label[for="id"] 读取中文标签
  assert.equal(
    formatValidityMessage({ tagName: "INPUT", type: "number", step: "0.5", validity: { stepMismatch: true }, getAttribute: () => null, closest: () => null }),
    "该项需按 0.5 的步长填写"
  );
  const prevDoc = globalThis.document;
  globalThis.document = {
    querySelector: (sel) => (sel === 'label[for="f-score"]' ? { cloneNode: () => ({ querySelectorAll: () => [], textContent: "每题分值：" }) } : null)
  };
  try {
    assert.equal(readFieldLabel({ id: "f-score", getAttribute: () => null, closest: () => null }), "每题分值");
  } finally {
    globalThis.document = prevDoc;
  }
});

test("stripOneTitle 剥离原生 title 时自动为纯图标/符号按钮回填 aria-label 并支持置空清理缓存", () => {
  const makeNode = ({ tagName = "BUTTON", attrs = {}, text = "", interactive = true } = {}) => {
    const map = new Map(Object.entries(attrs));
    return {
      tagName,
      dataset: {},
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: (k) => map.delete(k),
      matches: () => interactive,
      closest: () => null,
      cloneNode: () => ({ querySelectorAll: () => [], textContent: text })
    };
  };

  // 1. 纯符号按钮（含全角符号/箭头/星标）剥离 title 后自动回填去除快捷键的 aria-label
  const closeBtn = makeNode({ attrs: { title: "清空搜索 (Esc)" }, text: "×" });
  stripOneTitle(closeBtn);
  assert.equal(closeBtn.getAttribute("title"), null);
  assert.equal(closeBtn.dataset.qsTip, "清空搜索 (Esc)");
  assert.equal(closeBtn.getAttribute("aria-label"), "清空搜索");

  const starBtn = makeNode({ attrs: { title: "今日焦点" }, text: "★" });
  stripOneTitle(starBtn);
  assert.equal(starBtn.getAttribute("aria-label"), "今日焦点");

  // 2. 已有可读文字（即使超过 24 字符）或表单输入框不覆盖 aria-label；动态将 title 置空时同步清理旧缓存
  const longBtn = makeNode({ attrs: { title: "点击查看完整说明" }, text: "这是一段超过二十四个字符的按钮可见正文内容用于验证不被误判" });
  stripOneTitle(longBtn);
  assert.equal(longBtn.getAttribute("aria-label"), null);
  assert.equal(longBtn.dataset.qsTip, "点击查看完整说明");

  const inputEl = makeNode({ tagName: "INPUT", attrs: { title: "留空则仅凭班级邀请码注册" }, text: "", interactive: false });
  stripOneTitle(inputEl);
  assert.equal(inputEl.getAttribute("aria-label"), null);
  assert.equal(inputEl.dataset.qsTip, "留空则仅凭班级邀请码注册");

  const textBtn = makeNode({ attrs: { title: "立即保存 (Ctrl+S)" }, text: "保存" });
  stripOneTitle(textBtn);
  assert.equal(textBtn.getAttribute("aria-label"), null);
  assert.equal(textBtn.dataset.qsTip, "立即保存 (Ctrl+S)");
  textBtn.setAttribute("title", "");
  stripOneTitle(textBtn);
  assert.equal(textBtn.dataset.qsTip, undefined);
});

test("全仓原生控件收口回归：零 SVG 原生 title、日历无原生 title 属性、关键单源头样式与交互契约完备", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const read = (rel) => fs.readFileSync(path.resolve(rel), "utf8");

  // 1. 学习中心趋势图与考试走势图禁止残留浏览器原生 SVG <title> 灰框
  assert.equal(/<title>/.test(read("public/js/views/stats/stats-charts.js")), false);
  assert.equal(/<title>/.test(read("public/js/views/stats/stats-tabs.js")), false);

  // 2. 日历导航按钮直出 data-qs-tip，且 nice-select / date-picker 均经底座兼容 label 点击防闪弹与 form.reset 同步
  const enhancerSrc = read("public/js/ui/control-enhancer.js");
  const floatSrc = read("public/js/ui/floating.js");
  assert.match(enhancerSrc, /isTargetInOwnLabels/);
  assert.match(enhancerSrc, /addEventListener\("reset"/);
  assert.match(enhancerSrc, /!c\.startsWith\("js-"\)/);
  assert.match(floatSrc, /document\.addEventListener\("keydown"[\s\S]*?capture:\s*true/);

  const dpSrc = read("public/js/ui/date-picker.js");
  assert.equal(/class="qs-date-nav"[^>]*\btitle=/.test(dpSrc), false);
  assert.match(dpSrc, /isTargetInOwnLabels/);
  assert.match(dpSrc, /onFormReset:\s*syncTrigger/);

  const nsSrc = read("public/js/ui/nice-select.js");
  assert.match(nsSrc, /isTargetInOwnLabels/);
  assert.match(nsSrc, /HTMLOptionElement\.prototype,\s*"selected"/);
  assert.match(nsSrc, /onFormReset:\s*syncTrigger/);

  // 3. datalist 联想菜单支持滚动条防失焦、Enter 阻断冒泡与动态 datalist 变更刷新
  const dlSrc = read("public/js/ui/datalist-enhance.js");
  assert.match(dlSrc, /_qsDlBound/);
  assert.match(dlSrc, /closest\("datalist"\)/);

  // 4. 样式单源头对齐：radio 绝对居中、todo-inspector 日期按钮 30px 等高、移动端联想搜索框幽灵层 16px 对齐
  const ctrlCss = read("public/css/ui-controls.css");
  const popCss = read("public/css/ui-popovers.css");
  assert.match(ctrlCss, /:where\(input\[type="radio"\]\):checked::after[\s\S]*?position:\s*absolute/);
  assert.match(read("public/css/todo-workspace.css"), /\.qti-field\s+\.qs-date-trigger/);
  assert.match(read("public/css/mobile.css"), /\.qs-sbox\s+\.qs-sbox-ghost/);

  // 5. 浮层协同防崩溃、焦点同步、只读日期与焦点双环消除、Tooltip 去冗余、datalist Esc 捕获与 ArrowDown 重开
  assert.match(read("public/js/ui/surfaces.js"), /typeof owner\.contains === "function"/);
  assert.equal(/onOtherPopoverOpen\("todo-filter"/.test(read("public/js/views/todo/todo-view.js")), false);
  assert.match(nsSrc, /document\.activeElement === sel/);
  assert.match(dpSrc, /document\.activeElement === inp/);
  assert.match(dpSrc, /inp\.disabled \|\| inp\.readOnly/);
  assert.match(dlSrc, /bindFloatingDismiss\(/);
  assert.match(dlSrc, /aria-autocomplete/);
  assert.match(read("public/js/ui/tooltip.js"), /\.qs-select-trigger,\s*\.qs-date-trigger/);
  assert.equal(/clearBtn\.title\s*=/.test(read("public/js/ui/search-suggest.js")), false);
  assert.match(popCss, /\.qs-select-trigger:focus-visible\s*\{\s*outline:\s*none;/);
  assert.match(popCss, /\.qs-date-trigger:focus-visible\s*\{\s*outline:\s*none;/);
  assert.match(ctrlCss, /input:-webkit-autofill:active/);
  assert.match(read("public/css/mobile.css"), /\.qs-date-spin\s*\{[^}]*font-size:\s*16px/);
  assert.match(read("public/css/admin.css"), /\.import-opt-ind\.is-radio\.is-on::after[\s\S]*?var\(--accent-ink/);

  // 6. Safari 搜索框原生外观清零、Firefox 滑块尺寸统一、autofill 聚焦环与 .qs-sbox 校验联动、矮视口弹层防遮挡与 js-* 钩子隔离
  assert.match(ctrlCss, /:where\(input\[type="search"\]\)\s*\{[^}]*appearance:\s*none/);
  assert.match(ctrlCss, /::-moz-range-thumb\s*\{[^}]*box-sizing:\s*border-box/);
  assert.match(ctrlCss, /input:-webkit-autofill:focus[\s\S]*?var\(--accent-soft\)/);
  assert.match(ctrlCss, /\.qs-sbox:has\(\.is-invalid\)/);
  assert.match(popCss, /\.qs-date-pop\s*\{[^}]*max-height:\s*calc\(100dvh - 20px\)/);
  assert.match(read("public/css/main.css"), /:where\(input\[readonly\]:not\(\[type="checkbox"\]\)/);
  assert.match(nsSrc, /child\.tagName === "OPTGROUP"[\s\S]*?if \(child\.hidden\) return;/);
  assert.match(nsSrc, /menu\.style\.maxHeight = `\$\{pos\.maxHeight\}px`/);
  assert.match(dlSrc, /menu\.style\.maxHeight = `\$\{pos\.maxHeight\}px`/);
  assert.match(read("public/js/ui/hover-card.js"), /qs-hover-card/);
  assert.match(popCss, /\.qs-hover-card[\s\S]*?max-width:\s*calc\(100vw - 24px\)/);
  assert.match(read("public/js/views/exams/exam-room-inputs.js"), /select\.er-match-sel/);
  assert.match(read("public/js/ui/org-picker.js"), /select\.js-org-lvl/);

  // 7. 深度巡检收口：深色搜索框 autofill 遮罩、包装框校验红框、日历失焦不丢时分、nice-select input 事件与文本变更监听、menu 弹层层级与位示图无障碍提示
  assert.match(ctrlCss, /input\.qs-sbox-input:-webkit-autofill[\s\S]*?box-shadow:\s*0 0 0 1000px var\(--surface\) inset !important/);
  assert.match(ctrlCss, /\.search-input-wrap input:-webkit-autofill/);
  assert.match(ctrlCss, /\.search-input-wrap:has\(\.is-invalid\)/);
  assert.match(ctrlCss, /\.acct-goal-input:has\(\.is-invalid\)/);
  assert.match(read("public/css/todo-workspace.css"), /\.qti-field input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\):not\(\[type="file"\]\)/);
  assert.match(dpSrc, /timeDirty/);
  assert.match(dpSrc, /flushTime/);
  assert.match(nsSrc, /new Event\("input"/);
  assert.match(nsSrc, /characterData:\s*true/);
  assert.match(dlSrc, /showAllOnExact:\s*Boolean\(activeState\.showAllOnExact\)/);
  assert.match(read("public/js/ui/tooltip.js"), /label\.btn/);
  assert.match(read("public/js/ui/menu.js"), /pop\.style\.zIndex = "var\(--qs-z-menu-fixed, 1315\)"/);
  assert.match(read("public/js/labs/os-mem-lab.js"), /data-qs-tip=.*aria-label=/);
});

test("clampDateTimeToBounds 严格按东八区 wall-clock 字符串约束 date 与 datetime-local 边界", () => {
  assert.equal(clampDateTimeToBounds("2026-05-01T08:15", "2026-05-01T09:30", "2026-05-01T18:00"), "2026-05-01T09:30");
  assert.equal(clampDateTimeToBounds("2026-05-01T19:45", "2026-05-01T09:30", "2026-05-01T18:00"), "2026-05-01T18:00");
  assert.equal(clampDateTimeToBounds("2026-05-01T12:00", "2026-05-01T09:30", "2026-05-01T18:00"), "2026-05-01T12:00");
  assert.equal(clampDateTimeToBounds("2026-04-30T23:59", "2026-05-01", "2026-05-10"), "2026-05-01T00:00");
  assert.equal(clampDateTimeToBounds("2026-05-11T00:01", "2026-05-01", "2026-05-10"), "2026-05-10T23:59");
  assert.equal(clampDateTimeToBounds("2026-04-20", "2026-05-01", "2026-05-10"), "2026-05-01");
  assert.equal(clampDateTimeToBounds("2026-05-20", "2026-05-01", "2026-05-10"), "2026-05-10");
  assert.equal(clampDateTimeToBounds("", "2026-05-01", "2026-05-10"), "");
});

test("onOtherPopoverOpen 兼容非 Element 句柄防报错，且对自身内部锚点不误关", () => {
  const prevDoc = globalThis.document;
  const prevCustomEvent = globalThis.CustomEvent;
  const listeners = [];
  globalThis.CustomEvent = class MockCustomEvent {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
  };
  globalThis.document = {
    addEventListener: (type, fn) => { if (type === "qs:popover-open") listeners.push(fn); },
    dispatchEvent: (ev) => { listeners.forEach((fn) => fn(ev)); }
  };
  try {
    let closedStr = 0;
    let closedHost = 0;
    const innerAnchor = { id: "inner-btn" };
    const hostEl = { contains: (node) => node === innerAnchor };

    onOtherPopoverOpen("legacy-string-owner", () => { closedStr += 1; });
    onOtherPopoverOpen(() => hostEl, () => { closedHost += 1; });

    // 1. 内部锚点打开子浮层（如弹层内展开下拉框）：非 Element 句柄不应抛 TypeError，hostEl 不应被误关
    notifyPopoverOpen({ id: "sub-menu" }, innerAnchor);
    assert.equal(closedStr, 1);
    assert.equal(closedHost, 0);

    // 2. 外部锚点打开浮层：hostEl 正常关闭
    notifyPopoverOpen({ id: "other-menu" }, { id: "outside-btn" });
    assert.equal(closedHost, 1);
  } finally {
    globalThis.document = prevDoc;
    globalThis.CustomEvent = prevCustomEvent;
  }
});
