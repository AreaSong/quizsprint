import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { expandAncestorDetails, formatValidityMessage, readFieldLabel } from "../public/js/ui/form-validation.js";
import { positionMenuToViewport } from "../public/js/ui/menu.js";
import { computeTooltipPos, findDisabledTipAtPoint, stripOneTitle } from "../public/js/ui/tooltip.js";

const read = (rel) => fs.readFileSync(path.resolve(rel), "utf8");

test("stripOneTitle 动态更新 title 时同步刷新自动回填的 aria-label，不覆盖手工 aria-label", () => {
  const makeBtn = ({ attrs = {}, text = "⋮" } = {}) => {
    const map = new Map(Object.entries(attrs));
    const el = {
      tagName: "BUTTON",
      dataset: {},
      textContent: text,
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: (k) => map.delete(k),
      matches: () => true,
      closest: () => null,
      cloneNode: () => ({ textContent: text, querySelectorAll: () => [] })
    };
    return el;
  };

  // 自动回填的纯符号按钮，后续动态改 title 时应同步更新 aria-label
  const autoBtn = makeBtn({ attrs: { title: "显示明文 (V)" }, text: "⋮" });
  stripOneTitle(autoBtn);
  assert.equal(autoBtn.getAttribute("aria-label"), "显示明文");
  assert.equal(autoBtn.dataset.qsAutoAria, "1");
  autoBtn.setAttribute("title", "隐藏明文 (V)");
  stripOneTitle(autoBtn);
  assert.equal(autoBtn.getAttribute("aria-label"), "隐藏明文");
  assert.equal(autoBtn.dataset.qsTip, "隐藏明文 (V)");

  // 显式手工声明 aria-label 的按钮不受动态 title 覆写
  const manualBtn = makeBtn({ attrs: { title: "切换明文", "aria-label": "固定语义标签" }, text: "○" });
  stripOneTitle(manualBtn);
  assert.equal(manualBtn.getAttribute("aria-label"), "固定语义标签");
  assert.equal(manualBtn.dataset.qsAutoAria, undefined);
});

test("readFieldLabel 剥离 label 内 .muted-text 长说明后精确提取主字段名", () => {
  const makeLabel = (mainText, hintText) => ({
    cloneNode: () => {
      let removedHint = false;
      const hintNode = { remove: () => { removedHint = true; } };
      return {
        querySelectorAll: (sel) => (sel.includes(".muted-text") ? [hintNode] : []),
        get textContent() { return removedHint ? mainText : `${mainText} ${hintText}`; }
      };
    }
  });
  const lbl = makeLabel("答案", "多选题答案请用竖线分隔，例如 A|B|C，支持完整富文本与公式渲染说明文字超过二十四字");
  const fakeEl = {
    getAttribute: (k) => (k === "placeholder" ? "输入标准答案..." : null),
    closest: (sel) => (sel === "label" ? lbl : null)
  };
  assert.equal(readFieldLabel(fakeEl), "答案");
});

test("全仓原生控件复查收口契约：日期样式同步、datalist 阻断穿透、隐藏模式禁用、焦点环与窄屏搜索包装适配", () => {
  const enhancerSrc = read("public/js/ui/control-enhancer.js");
  assert.match(enhancerSrc, /TRIGGER_STYLE_KEYS\s*=\s*\[[\s\S]*?"padding"[\s\S]*?"alignSelf"/);
  assert.match(read("public/js/ui/date-picker.js"), /syncTriggerCommon\(/);

  const dlSrc = read("public/js/ui/datalist-enhance.js");
  assert.match(dlSrc, /e\.key === "Enter" && activeState\.idx >= 0[\s\S]*?e\.stopImmediatePropagation\(\)/);

  const examModalSrc = read("public/js/views/exams/exam-modals.js");
  assert.match(examModalSrc, /aria-label="\$\{label\}抽题数量"/);
  assert.match(examModalSrc, /aria-label="\$\{label\}每题分值"/);
  assert.match(examModalSrc, /syncPickModeDisabled/);

  const pracExamSrc = read("public/js/views/practice/practice-exam.js");
  assert.match(pracExamSrc, /aria-label="\$\{label\}抽题数量"/);
  assert.match(pracExamSrc, /aria-label="\$\{label\}每题分值"/);
  assert.match(pracExamSrc, /syncModeInputs/);

  const qEdSrc = read("public/js/views/manage/question-editor-modal.js");
  assert.match(qEdSrc, /id="ed-answers"[^>]*aria-label="参考答案"/);
  assert.match(qEdSrc, /#ed-form button\[type="submit"\]/);

  assert.match(read("public/js/views/users/security-invites-panel.js"), /id="inv-exp"[^>]*aria-label="过期时间（东八区）"/);
  assert.match(read("public/js/views/todo/todo-table.js"), /renderCheckboxHtml\(\{[^}]*js-qtt-chk[^}]*ariaLabel:\s*`选择 #\$\{it\.num\}`/);
  assert.match(read("public/js/views/users/users-helpers.js"), /renderCheckboxHtml\(\{[^}]*js-usr-chk[^}]*ariaLabel:\s*`选择用户 /);

  const uiCtrlCss = read("public/css/ui-controls.css");
  assert.match(uiCtrlCss, /\.qs-toggle-input:checked \+ \.qs-toggle-track/);
  assert.doesNotMatch(uiCtrlCss, /\.switch-row input\[type="checkbox"\]:not\(\.qs-toggle-input\)/, "历史裸开关兼容规则应已彻底收口移除");
  const statsCss = read("public/css/stats.css");
  assert.match(statsCss, /\.stats-bank-mini\.is-clickable:focus-visible/);
  assert.match(statsCss, /\.mastery-info:focus-visible,\s*\.rk-th-btn:focus-visible/);

  const mobViewsCss = read("public/css/mobile-views.css");
  assert.match(mobViewsCss, /\.qs-sbox:has\(#usr-kw\)/);
  assert.match(mobViewsCss, /\.ll-toolbar \.qs-sbox:has\(#ses-kw\)/);
  assert.match(mobViewsCss, /\.sys-fb-toolbar \.qs-sbox:has\(#fb-filter-q\)/);
});

test("expandAncestorDetails 自动展开包裹失效控件的各级折叠 details", () => {
  const outer = { tagName: "DETAILS", open: false, parentElement: null };
  const inner = { tagName: "DETAILS", open: false, parentElement: outer };
  const wrap = { tagName: "DIV", parentElement: inner };
  const field = { tagName: "INPUT", parentElement: wrap };
  expandAncestorDetails(field);
  assert.equal(inner.open, true);
  assert.equal(outer.open, true);
});

test("全仓原生控件终极巡检契约：软键盘 resize 保活重定位、空选项语义、悬浮卡捕获滚动与低权重复选框", () => {
  const floatSrc = read("public/js/ui/floating.js");
  assert.match(floatSrc, /visualViewport\?\.height \|\| win\?\.innerHeight/);
  assert.match(floatSrc, /visualViewport\?\.addEventListener\("resize"/);
  assert.match(floatSrc, /addEventListener\("scroll",[\s\S]*?capture:\s*true/);
  assert.match(floatSrc, /onOtherPopoverOpen\(/);

  const dpSrc = read("public/js/ui/date-picker.js");
  assert.match(dpSrc, /pop\.contains\(document\.activeElement\)/);
  assert.match(dpSrc, /bindFloatingDismiss\(/);
  assert.match(dpSrc, /computeFloatingPos\(/);

  const dlSrc = read("public/js/ui/datalist-enhance.js");
  assert.match(dlSrc, /document\.activeElement === activeState\.inp/);
  assert.match(dlSrc, /bindFloatingDismiss\(/);
  assert.match(dlSrc, /computeFloatingPos\(/);

  const nsSrc = read("public/js/ui/nice-select.js");
  assert.match(nsSrc, /sel\.selectedIndex >= 0 \? sel\.options\[sel\.selectedIndex\] : null/);
  assert.match(nsSrc, /if \(activeState\?\.sel === ownerSel\) closeMenu\(\)/);

  const hcSrc = read("public/js/ui/hover-card.js");
  assert.match(hcSrc, /e\.pointerType === "touch"/);
  assert.match(hcSrc, /bindFloatingDismiss\(/);
  assert.match(hcSrc, /popoverMutex:\s*true/);

  const ctrlCss = read("public/css/ui-controls.css");
  assert.match(ctrlCss, /:where\(input\[type="checkbox"\]:not\(\.qs-toggle-input\):checked\)::after/);
  // 跨引擎供应商伪元素必须独立分块，严禁与 ::-webkit-search-* 混写在同一不可宽容选择器列表中
  assert.doesNotMatch(ctrlCss, /::-webkit-search-[^\{]*::-ms-/);
  assert.match(ctrlCss, /input::-ms-clear\s*\{\s*display:\s*none;\s*\}/);
  assert.match(ctrlCss, /input\[readonly\]::-ms-reveal,\s*#apikey-value::-ms-reveal\s*\{\s*display:\s*none;\s*\}/);
  assert.match(ctrlCss, /input\[readonly\]:-webkit-autofill:focus/);
});

test("stripOneTitle 清空 title 时同步移除自动回填的 aria-label，不误删手工 aria-label", () => {
  const makeBtn = (attrs = {}) => {
    const map = new Map(Object.entries(attrs));
    return {
      tagName: "BUTTON",
      dataset: {},
      textContent: "×",
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: (k) => map.delete(k),
      matches: () => true,
      closest: () => null,
      cloneNode: () => ({ textContent: "×", querySelectorAll: () => [] })
    };
  };

  const autoBtn = makeBtn({ title: "清空筛选" });
  stripOneTitle(autoBtn);
  assert.equal(autoBtn.getAttribute("aria-label"), "清空筛选");
  autoBtn.setAttribute("title", "");
  stripOneTitle(autoBtn);
  assert.equal(autoBtn.dataset.qsTip, undefined);
  assert.equal(autoBtn.getAttribute("aria-label"), null);
  assert.equal(autoBtn.dataset.qsAutoAria, undefined);

  const manualBtn = makeBtn({ title: "临时提示", "aria-label": "固定标签" });
  stripOneTitle(manualBtn);
  manualBtn.setAttribute("title", "");
  stripOneTitle(manualBtn);
  assert.equal(manualBtn.dataset.qsTip, undefined);
  assert.equal(manualBtn.getAttribute("aria-label"), "固定标签");
});

test("formatValidityMessage 对 datetime-local 范围越界格式化为友好空格时间", () => {
  const el = {
    type: "datetime-local",
    min: "2026-12-15T09:00",
    max: "2026-12-20T18:30",
    validity: { rangeUnderflow: true },
    getAttribute: (k) => (k === "aria-label" ? "开考时间" : null)
  };
  assert.equal(formatValidityMessage(el), "「开考时间」不能小于 2026-12-15 09:00");
  el.validity = { rangeOverflow: true };
  assert.equal(formatValidityMessage(el), "「开考时间」不能大于 2026-12-20 18:30");
});

test("全站浮层定位兼容 visualViewport，且 Spotlight 语义色与实验题无障碍收口到位", () => {
  const pos = computeTooltipPos(
    { top: 360, bottom: 390, left: 320, width: 40 },
    { width: 120, height: 32 },
    { innerWidth: 400, innerHeight: 800, visualViewport: { width: 390, height: 420 } }
  );
  assert.equal(pos.placeTop, true);
  assert.ok(pos.left + 120 <= 380);

  const pop = {
    style: {},
    classList: { contains: () => false },
    scrollHeight: 180,
    getBoundingClientRect: () => ({ width: 180, height: 180 })
  };
  const trig = { getBoundingClientRect: () => ({ top: 340, bottom: 372, left: 260, right: 340 }) };
  positionMenuToViewport(pop, trig, { innerWidth: 400, innerHeight: 800, visualViewport: { width: 390, height: 410 } });
  assert.ok(Number.parseInt(pop.style.left, 10) + 180 <= 380);
  assert.ok(Number.parseInt(pop.style.top, 10) < 340);

  const sboxCss = read("public/css/search-suggest.css");
  assert.doesNotMatch(sboxCss, /#34d399|#fbbf24|#f87171/i);
  assert.match(sboxCss, /\.qs-sbox-pill\.is-warn[\s\S]*?color:\s*var\(--warn\)/);

  const sboxJs = read("public/js/ui/search-suggest.js");
  assert.match(sboxJs, /computeFloatingPos\(/);
  assert.match(sboxJs, /bindFloatingDismiss\(/);

  assert.match(read("public/js/ui/nice-select.js"), /computeFloatingPos\(/);
  assert.match(read("public/js/ui/hover-card.js"), /computeFloatingPos\(/);
  assert.match(read("public/js/ui/datalist-enhance.js"), /e\.key === "Tab"[\s\S]*?closeMenu\(\)/);
  assert.match(read("public/js/ui/dialog.js"), /f\.required \? " required" : ""/);
  assert.match(read("public/js/ui/dialog.js"), /f\.step != null/);
  assert.match(read("public/js/labs/dfd-decision-labs.js"), /data-dec-cond="\$\{ci\}:\$\{ri\}"[^>]*title=/);
  assert.match(read("public/js/labs/pert-lab.js"), /renderCheckboxHtml\(\{[^}]*ariaLabel:\s*`标记活动 \$\{e\.id\} 为关键路径`[^}]*"data-q-crit":\s*e\.id/);
  assert.match(read("public/css/ui-controls.css"), /\.acct-goal-input input:-webkit-autofill/);
  assert.match(read("public/css/mobile.css"), /\.pert-mini-in\s*\{\s*min-width:\s*56px;\s*\}/);
});

test("findDisabledTipAtPoint 精准命中禁用控件坐标并忽略富浮层与零尺寸节点", () => {
  const mkNode = ({ tip = "", rect = { left: 10, right: 90, top: 20, bottom: 50, width: 80, height: 30 }, inRich = false } = {}) => ({
    dataset: tip ? { qsTip: tip } : {},
    getBoundingClientRect: () => rect,
    closest: () => (inRich ? {} : null)
  });
  const richDis = mkNode({ tip: "不应命中富浮层内按钮", inRich: true });
  const hiddenDis = mkNode({ tip: "隐藏禁用按钮", rect: { left: 10, right: 90, top: 20, bottom: 50, width: 0, height: 0 } });
  const realDis = mkNode({ tip: "不能踢出当前登录的自己" });
  const container = { querySelectorAll: () => [richDis, hiddenDis, realDis] };

  assert.equal(findDisabledTipAtPoint(container, 50, 35), realDis);
  assert.equal(findDisabledTipAtPoint(container, 5, 35), null);
  assert.equal(findDisabledTipAtPoint(container, 50, 60), null);
});

test("全仓原生控件深度收口契约：节点重挂载恢复、日历钳制回读、全禁用回车拦截、触屏联想防误选与焦点环", () => {
  const enhancerSrc = read("public/js/ui/control-enhancer.js");
  assert.match(enhancerSrc, /!trigger\.isConnected \|\| trigger\.previousElementSibling !== source/);
  assert.match(enhancerSrc, /trigger\.setAttribute\("aria-required", "true"\)/);

  const dpSrc = read("public/js/ui/date-picker.js");
  assert.match(dpSrc, /const committed = commitInputValue\(/);
  assert.match(dpSrc, /state\.draft = parseDateValue\(committed, isDt\)/);
  assert.match(dpSrc, /ensureTriggerMounted\(/);
  assert.match(dpSrc, /syncTriggerCommon\(/);

  const nsSrc = read("public/js/ui/nice-select.js");
  assert.match(nsSrc, /ensureTriggerMounted\(/);
  assert.match(nsSrc, /if \(!items\.length\)\s*\{\s*if \(e\.key === "Enter" \|\| e\.key === " "\)/);
  assert.match(nsSrc, /syncTriggerCommon\(/);

  const dlSrc = read("public/js/ui/datalist-enhance.js");
  assert.match(dlSrc, /btn\.addEventListener\("click", \(e\) => \{\s*e\.preventDefault\(\);\s*pickOption\(inp, val\);/);
  assert.match(dlSrc, /attributeFilter:\s*\[[^\]]*"readonly"[^\]]*"hidden"/);

  const tipSrc = read("public/js/ui/tooltip.js");
  assert.match(tipSrc, /findDisabledTipAtPoint/);
  assert.match(tipSrc, /:scope > :disabled\[data-qs-tip\]/);
  assert.match(tipSrc, /visibility === "hidden"/);
  assert.match(tipSrc, /◧/);

  assert.match(read("public/css/mobile-views.css"), /#imp-bank \+ \.qs-select-trigger/);
  assert.match(read("public/css/stats.css"), /\.learn-top-tab:focus-visible\s*\{[^}]*box-shadow:/);
  assert.match(read("public/css/device-profiles.css"), /button\.dp-badge-btn:focus-visible\s*\{\s*box-shadow:/);
});

test("stripOneTitle 剥离独立复选框/单选框原生 title 时自动回填 aria-label", () => {
  const attrs = new Map([["title", "全选当前页"]]);
  const chk = {
    tagName: "INPUT",
    type: "checkbox",
    dataset: {},
    textContent: "",
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    matches: (sel) => sel.includes('input[type="checkbox"]'),
    closest: () => null,
    cloneNode: () => ({ textContent: "", querySelectorAll: () => [] })
  };
  stripOneTitle(chk);
  assert.equal(chk.dataset.qsTip, "全选当前页");
  assert.equal(chk.getAttribute("aria-label"), "全选当前页");
  assert.equal(chk.dataset.qsAutoAria, "1");
});

test("formatValidityMessage 将 time/month/week/file 必填缺失统一格式化为「请选择」", () => {
  for (const type of ["time", "month", "week", "file"]) {
    const el = {
      tagName: "INPUT",
      type,
      validity: { valueMissing: true },
      getAttribute: (k) => (k === "aria-label" ? "测试项" : null)
    };
    assert.equal(formatValidityMessage(el), "请选择「测试项」");
  }
});

test("全仓原生控件二次深度收口契约：隐藏原生节点无障碍去重、pointerdown 外部收起、触屏联想防失焦与色轮焦点环", () => {
  const enhancerSrc = read("public/js/ui/control-enhancer.js");
  const floatSrc = read("public/js/ui/floating.js");
  assert.match(enhancerSrc, /source\.setAttribute\("aria-hidden", "true"\)/);
  assert.match(floatSrc, /document\.addEventListener\("pointerdown"/);

  const nsSrc = read("public/js/ui/nice-select.js");
  assert.match(nsSrc, /hideNativeControl\(/);
  assert.match(nsSrc, /activeState\?\.sel === ownerSel && m\.target !== ownerSel/);
  assert.match(nsSrc, /bindFloatingDismiss\(/);

  const dpSrc = read("public/js/ui/date-picker.js");
  assert.match(dpSrc, /hideNativeControl\(/);
  assert.match(dpSrc, /aria-pressed=/);
  assert.match(dpSrc, /aria-current="date"/);
  assert.match(dpSrc, /m\.attributeName === "min" \|\| m\.attributeName === "max"/);
  assert.match(dpSrc, /bindFloatingDismiss\(/);

  const dlSrc = read("public/js/ui/datalist-enhance.js");
  assert.match(dlSrc, /menuPointerActive/);
  assert.match(dlSrc, /bindFloatingDismiss\(/);

  assert.match(read("public/css/ui-controls.css"), /\.qs-toggle:has\(\.is-invalid\) \.qs-toggle-track/);
  assert.match(read("public/css/appearance-drawer.css"), /\.accent-wheel-ring:focus-visible\s*\{[^}]*box-shadow:/);
  assert.match(read("public/js/views/account/account-prefs.js"), /renderSwitchHtml\(\{\s*id:\s*"acct-goal-enabled"[^}]*title:/);
  assert.match(read("public/js/views/account/account-prefs.js"), /id="acct-goal-q"[^>]*aria-label=/);
  assert.match(read("public/js/views/manage/manage-helpers.js"), /renderCheckboxHtml\(\{[^}]*row-chk manage-chk[^}]*ariaLabel:\s*"选中此题"/);
  assert.match(read("public/js/views/todo/todo-inspector.js"), /renderCheckboxHtml\(\{[^}]*js-qti-sub-chk[^}]*ariaLabel:/);
  assert.match(read("public/js/views/users/users-helpers.js"), /renderCheckboxHtml\(\{[^}]*id:\s*"usr-check-all"[^}]*title:\s*"全选当前页"/);
});
