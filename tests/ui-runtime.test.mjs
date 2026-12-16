/**
 * 前端单源头 UI 运行时行为回归测试：
 * 覆盖 icons.js、native-controls.js、dialog.js（确认/表单弹窗/灯箱安全白名单/栈顶 Esc 与防拖选误关）、
 * hover-card.js 以及全仓弹窗统一托管与裸控件防退化契约。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { bindModalBackdropClose, initGlobalModalDismiss, openConfirmDialog, openFormDialog, openImageLightbox } from "../public/js/ui/dialog.js";
import { resolveVisibleFocusTarget } from "../public/js/ui/form-validation.js";
import { attachHoverCard } from "../public/js/ui/hover-card.js";
import { iconSvg } from "../public/js/ui/icons.js";
import { bindActionMenus, renderActionMenuHtml } from "../public/js/ui/menu.js";
import { initNativeControlEnhancers } from "../public/js/ui/native-controls.js";
import { mountOrgTreeMultiPicker } from "../public/js/ui/org-picker.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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
    toString: () => [...set].join(" ")
  };
};

const createFakeEl = (tag = "DIV") => {
  const listeners = new Map();
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id: "",
    hidden: false,
    dataset: {},
    style: {},
    innerHTML: "",
    value: "",
    checked: false,
    offsetWidth: 260,
    offsetHeight: 140,
    isConnected: true,
    classList: createMiniClassList(),
    get className() { return this.classList.toString(); },
    set className(v) { this.classList = createMiniClassList(v); },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    appendChild(child) { children.push(child); child.parentNode = el; child.isConnected = true; return child; },
    remove() { el.isConnected = false; el._removed = true; },
    focus() { el._focused = true; },
    contains(other) { return other === el || children.includes(other); },
    getBoundingClientRect: () => ({ top: 100, bottom: 132, left: 120, right: 220, width: 100, height: 32 }),
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      opts?.signal?.addEventListener("abort", () => listeners.get(type)?.delete(fn), { once: true });
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type, evt = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(evt);
    },
    _children: children
  };
  return el;
};

const withFakeDom = async (fn) => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origEl = globalThis.Element;
  const docListeners = new Map();
  const winListeners = new Map();
  const bodyChildren = [];

  const bindMap = (map) => ({
    addEventListener(type, cb, opts) {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(cb);
      opts?.signal?.addEventListener("abort", () => map.get(type)?.delete(cb), { once: true });
    },
    removeEventListener(type, cb) { map.get(type)?.delete(cb); },
    dispatch(type, evt = {}) {
      for (const cb of [...(map.get(type) || [])]) cb(evt);
    }
  });

  const docBus = bindMap(docListeners);
  const winBus = bindMap(winListeners);

  globalThis.Element = class FakeElement {};
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: () => ({ matches: true }),
    addEventListener: winBus.addEventListener,
    removeEventListener: winBus.removeEventListener
  };
  globalThis.document = {
    body: {
      children: bodyChildren,
      appendChild(node) {
        bodyChildren.push(node);
        node.isConnected = true;
        return node;
      }
    },
    createElement: (tag) => createFakeEl(tag),
    querySelectorAll: (sel) => (sel === ".modal-backdrop" ? bodyChildren.filter((n) => n.isConnected && n.classList.contains("modal-backdrop")) : []),
    addEventListener: docBus.addEventListener,
    removeEventListener: docBus.removeEventListener
  };

  try {
    return await fn({ bodyChildren, docBus, winBus });
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.Element = origEl;
  }
};

test("icons.js: iconSvg 正确渲染已知图标、尺寸覆写与未知图标安全回退", () => {
  const svg = iconSvg("search", 18);
  assert.match(svg, /^<svg width="18" height="18"/);
  assert.match(svg, /aria-hidden="true"/);
  assert.match(svg, /<circle cx="11" cy="11" r="8"\/>/);
  assert.equal(iconSvg("non-existent-icon"), "");
});

test("native-controls.js: 无 DOM 环境下 initNativeControlEnhancers 多次调用保持幂等安全", () => {
  assert.doesNotThrow(() => {
    initNativeControlEnhancers();
    initNativeControlEnhancers();
  });
});

test("dialog.js: openImageLightbox 严格校验图片 URL 安全协议白名单，拦截危险脚本协议", async () => {
  await withFakeDom(({ bodyChildren }) => {
    openImageLightbox("");
    openImageLightbox("javascript:alert(1)", "xss");
    openImageLightbox("data:text/html;base64,PHNjcmlwdD4=", "xss");
    assert.equal(bodyChildren.length, 0, "非法协议不得挂载灯箱");

    const origCreate = globalThis.document.createElement;
    globalThis.document.createElement = (tag) => {
      const el = origCreate(tag);
      const img = createFakeEl("img");
      const zoomBtn = createFakeEl("button");
      const closeBtn = createFakeEl("button");
      el.querySelector = (sel) => ({ img, ".js-lb-zoom": zoomBtn, ".js-lb-close": closeBtn }[sel] || null);
      el._parts = { img, zoomBtn, closeBtn };
      return el;
    };

    openImageLightbox("/uploads/sample.png", "示意图");
    assert.equal(bodyChildren.length, 1);
    const lb = bodyChildren[0];
    assert.match(lb.innerHTML, /\/uploads\/sample\.png/);
    lb._parts.zoomBtn.dispatch("click");
    assert.equal(lb._parts.img.classList.contains("is-actual"), true);
    assert.equal(lb._parts.zoomBtn.textContent, "适应屏幕");
    lb._parts.closeBtn.dispatch("click");
    assert.equal(lb._removed, true);

    // 放行内置文档中心深浅双主题配图接口并支持 signal 中止自动关闭
    const docAc = new AbortController();
    openImageLightbox("/api/docs/asset/dark/demo.webp", "文档截图", { signal: docAc.signal });
    assert.equal(bodyChildren.length, 2);
    const docLb = bodyChildren[1];
    docAc.abort();
    assert.equal(docLb._removed, true);
  });
});

test("dialog.js: openConfirmDialog 支持确认、取消与 threeState 三态返回", async () => {
  await withFakeDom(async ({ bodyChildren }) => {
    const origCreate = globalThis.document.createElement;
    globalThis.document.createElement = (tag) => {
      const el = origCreate(tag);
      const dismissBtn = createFakeEl("button");
      const noBtn = createFakeEl("button");
      const yesBtn = createFakeEl("button");
      el.querySelector = (sel) => ({
        ".js-dlg-dismiss": dismissBtn,
        ".js-dlg-no": noBtn,
        ".js-dlg-yes": yesBtn
      }[sel] || null);
      el._parts = { dismissBtn, noBtn, yesBtn };
      return el;
    };

    const p1 = openConfirmDialog({ title: "删除", danger: true });
    const d1 = bodyChildren[bodyChildren.length - 1];
    assert.equal(d1._parts.yesBtn._focused, true);
    d1._parts.yesBtn.dispatch("click");
    assert.equal(await p1, true);

    const p2 = openConfirmDialog({ title: "三态", threeState: true });
    const d2 = bodyChildren[bodyChildren.length - 1];
    d2._closeModal();
    assert.equal(await p2, null);

    const p3 = openConfirmDialog({ title: "三态取消", threeState: true });
    const d3 = bodyChildren[bodyChildren.length - 1];
    d3._parts.noBtn.dispatch("click");
    assert.equal(await p3, false);

    // 传入 signal 在视图切换时自动取消并关闭弹窗
    const sigAc = new AbortController();
    const p4 = openConfirmDialog({ title: "切路由关闭", threeState: true, signal: sigAc.signal });
    const d4 = bodyChildren[bodyChildren.length - 1];
    sigAc.abort();
    assert.equal(await p4, null);
    assert.equal(d4._removed, true);
  });
});

test("dialog.js: openFormDialog 收集 text/number/checkbox/checkboxes/select 字段值并支持取消", async () => {
  await withFakeDom(async ({ bodyChildren }) => {
    const origCreate = globalThis.document.createElement;
    globalThis.document.createElement = (tag) => {
      const el = origCreate(tag);
      const cancelBtn = createFakeEl("button");
      const formEl = createFakeEl("form");
      const titleEl = Object.assign(createFakeEl("input"), { value: "期末测试" });
      const minsEl = Object.assign(createFakeEl("input"), { value: "45" });
      const pubEl = Object.assign(createFakeEl("input"), { checked: true });
      const roleEl = Object.assign(createFakeEl("select"), { value: "class" });
      const tagA = Object.assign(createFakeEl("input"), { value: "math", checked: true });
      const tagB = Object.assign(createFakeEl("input"), { value: "os", checked: true });
      el.querySelector = (sel) => ({
        ".js-dlg-form": formEl,
        "#dlg_f_title": titleEl,
        "#dlg_f_mins": minsEl,
        "#dlg_f_pub": pubEl,
        "#dlg_f_scope": roleEl,
        "input, select, textarea": titleEl
      }[sel] || null);
      el.querySelectorAll = (sel) => (sel === ".js-dlg-cancel" ? [cancelBtn] : (sel === 'input[name="tags"]:checked' ? [tagA, tagB] : []));
      el._parts = { cancelBtn, formEl };
      return el;
    };

    const pOk = openFormDialog({
      title: "新建",
      fields: [
        { name: "title", label: "标题", type: "text" },
        { name: "mins", label: "时长", type: "number" },
        { name: "pub", label: "公开", type: "checkbox" },
        { name: "scope", label: "范围", type: "select", options: [{ value: "class", label: "班级" }] },
        { name: "tags", label: "标签", type: "checkboxes", options: [{ value: "math", label: "数学" }, { value: "os", label: "OS" }] }
      ]
    });
    const dOk = bodyChildren[bodyChildren.length - 1];
    dOk._parts.formEl.dispatch("submit", { preventDefault() {} });
    assert.deepEqual(await pOk, { title: "期末测试", mins: 45, pub: true, scope: "class", tags: ["math", "os"] });

    const pCancel = openFormDialog({ title: "取消测试", fields: [{ name: "title", label: "标题" }] });
    const dCancel = bodyChildren[bodyChildren.length - 1];
    dCancel._parts.cancelBtn.dispatch("click");
    assert.equal(await pCancel, null);
  });
});

test("hover-card.js: 悬停延迟展示、忽略触屏、支持 focusin 与 signal 卸载清理", async () => {
  await withFakeDom(async ({ bodyChildren }) => {
    const container = createFakeEl("div");
    const target = createFakeEl("button");
    target.closest = (sel) => (sel === ".js-tip-cell" ? target : null);
    const ac = new AbortController();

    const ctrl = attachHoverCard(container, {
      selector: ".js-tip-cell",
      renderHtml: (el) => (el._empty ? "" : "<strong>详细内容</strong>"),
      delayMs: 10,
      className: "biz-card",
      signal: ac.signal
    });
    assert.ok(ctrl);
    const card = bodyChildren[bodyChildren.length - 1];
    assert.equal(card.classList.contains("qs-hover-card"), true);
    assert.equal(card.classList.contains("biz-card"), true);

    // 触屏悬停不应触发
    container.dispatch("pointerover", { pointerType: "touch", target });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(card.classList.contains("is-visible"), false);

    // 鼠标悬停延迟展示
    container.dispatch("pointerover", { pointerType: "mouse", target });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(card.classList.contains("is-visible"), true);
    assert.equal(card.innerHTML, "<strong>详细内容</strong>");

    // 移出隐藏
    container.dispatch("pointerout", { target, relatedTarget: null });
    assert.equal(card.classList.contains("is-visible"), false);

    // 视图卸载清理 DOM
    ac.abort();
    assert.equal(card._removed, true);
  });
});

test("dialog.js: initGlobalModalDismiss 支持栈顶 Escape、锁定拦截、防拖选误关，且 bindModalBackdropClose 主动关闭自动解绑 signal", async () => {
  await withFakeDom(({ bodyChildren, docBus }) => {
    const mkBackdrop = () => {
      const el = createFakeEl("div");
      Object.setPrototypeOf(el, globalThis.Element.prototype);
      el.className = "modal-backdrop";
      el.closest = () => null;
      el.querySelector = () => null;
      return el;
    };
    initGlobalModalDismiss();

    const m1 = mkBackdrop();
    const m2 = mkBackdrop();
    let closed1 = 0;
    let closed2 = 0;
    const ac = new AbortController();
    let removeCalls = 0;
    const origRemove = ac.signal.removeEventListener.bind(ac.signal);
    ac.signal.removeEventListener = (...args) => { removeCalls += 1; return origRemove(...args); };

    const close1 = bindModalBackdropClose(m1, () => { closed1 += 1; m1.remove(); }, { signal: ac.signal });
    bindModalBackdropClose(m2, () => { closed2 += 1; m2.remove(); });
    globalThis.document.body.appendChild(m1);
    globalThis.document.body.appendChild(m2);

    // 1. 栈顶 Escape 仅关闭 m2，不影响 m1
    docBus.dispatch("keydown", { key: "Escape", isComposing: false, preventDefault() {}, stopImmediatePropagation() {} });
    assert.equal(closed2, 1);
    assert.equal(closed1, 0);

    // 2. 在卡片内部 mousedown 后移至遮罩 click，不得误关 m1
    const innerCard = createFakeEl("div");
    Object.setPrototypeOf(innerCard, globalThis.Element.prototype);
    docBus.dispatch("mousedown", { target: innerCard });
    docBus.dispatch("click", { target: m1 });
    assert.equal(closed1, 0);

    // 3. data-lock-dismiss="1" 锁定态阻止遮罩点击关闭
    m1.dataset.lockDismiss = "1";
    docBus.dispatch("mousedown", { target: m1 });
    docBus.dispatch("click", { target: m1 });
    assert.equal(closed1, 0);
    delete m1.dataset.lockDismiss;

    // 4. 主动调用 close1 立即关闭并从外部 signal 解绑监听，防重复开关累积
    close1();
    assert.equal(closed1, 1);
    assert.equal(removeCalls, 1);

    // 5. reusable: true 遮罩处于打开态（hidden: false）遇到视图卸载 signal.abort() 时自动收尾
    const m3 = mkBackdrop();
    m3.hidden = false;
    let closed3 = 0;
    const reuseAc = new AbortController();
    bindModalBackdropClose(m3, () => { closed3 += 1; m3.hidden = true; }, { signal: reuseAc.signal, reusable: true });
    reuseAc.abort();
    assert.equal(closed3, 1);
    assert.equal(m3._closeModal, undefined);
  });
});

test("menu.js / form-validation.js / org-picker.js 运行时交互与防重监听回归", async () => {
  // 1. renderActionMenuHtml 与 bindActionMenus 开关/选中/signal 清理
  const menuHtml = renderActionMenuHtml({
    menuId: "row-ops",
    icon: "more",
    iconOnly: true,
    items: [
      { type: "group", label: "常用" },
      { value: "edit", label: "编辑" },
      { type: "sep" },
      { value: "del", label: "删除", danger: true }
    ]
  });
  assert.match(menuHtml, /title="更多操作"/);
  assert.match(menuHtml, /qs-menu-sep/);
  assert.match(menuHtml, /qs-menu-group-label/);

  await withFakeDom(({ docBus }) => {
    globalThis.document.dispatchEvent = (ev) => docBus.dispatch(ev.type, ev);
    const root = createFakeEl("div");
    const wrap = createFakeEl("div");
    wrap.className = "qs-menu-wrap";
    wrap.dataset.qsMenuId = "row-ops";
    const trig = createFakeEl("button");
    trig.className = "js-qs-menu-trigger";
    const pop = createFakeEl("div");
    pop.className = "qs-menu-pop";
    pop.hidden = true;
    const item = createFakeEl("button");
    item.dataset.qsMenuValue = "edit";
    wrap.querySelector = (sel) => (sel === ".qs-menu-pop" ? pop : (sel === ".js-qs-menu-trigger" ? trig : null));
    root.querySelectorAll = (sel) => (sel === ".qs-menu-wrap" ? [wrap] : []);
    root.querySelector = (sel) => (sel === ".qs-menu-pop:not([hidden])" && !pop.hidden ? pop : null);
    root.contains = () => true;
    trig.closest = (sel) => (sel === ".js-qs-menu-trigger" ? trig : (sel === ".qs-menu-wrap" ? wrap : null));
    item.closest = (sel) => (sel === "[data-qs-menu-value]" ? item : (sel === ".qs-menu-wrap" ? wrap : null));

    const picked = [];
    const menuAc = new AbortController();
    bindActionMenus(root, { signal: menuAc.signal, onSelect: (p) => picked.push(p.value) });
    root.dispatch("click", { target: trig, stopPropagation() {} });
    assert.equal(pop.hidden, false);
    assert.equal(trig.getAttribute("aria-expanded"), "true");
    root.dispatch("click", { target: item, stopPropagation() {} });
    assert.deepEqual(picked, ["edit"]);
    assert.equal(pop.hidden, true);
    menuAc.abort();
  });

  // 2. form-validation.js: resolveVisibleFocusTarget 转发隐藏原生 select/date 到触发按钮
  const fakeTrig = { classList: createMiniClassList("qs-select-trigger") };
  const fakeHiddenSel = { classList: createMiniClassList("qs-native-select"), nextElementSibling: fakeTrig };
  const fakePlainInp = { classList: createMiniClassList("input"), nextElementSibling: null };
  assert.equal(resolveVisibleFocusTarget(fakeHiddenSel), fakeTrig);
  assert.equal(resolveVisibleFocusTarget(fakePlainInp), fakePlainInp);

  // 3. org-picker.js: mountOrgTreeMultiPicker 重复挂载同一容器自动中止旧监听，避免重复触发
  const host = createFakeEl("div");
  const units = [{ id: "u1", name: "计科院", type: "college", parentId: "" }];
  const p1 = mountOrgTreeMultiPicker(host, units, { selectedIds: [] });
  const p2 = mountOrgTreeMultiPicker(host, units, { selectedIds: [] });
  const chk = { value: "u1", checked: true, closest: (s) => (s === ".js-org-pick" ? chk : null) };
  host.dispatch("change", { target: chk });
  assert.deepEqual(p1.getSelectedIds(), [], "旧挂载器监听应已中止");
  assert.deepEqual(p2.getSelectedIds(), ["u1"], "最新挂载器应正确记录勾选");
});

test("全仓业务弹窗与灯箱收口回归：全部动态与持久弹窗均托管至 dialog.js 且无重复手写 Escape 或裸遮罩点击", () => {
  const managedModals = [
    "public/js/features/ai/ai-drawer.js",
    "public/js/features/easter/easter-catalog.js",
    "public/js/features/shell/announcement-center.js",
    "public/js/features/shell/changelog-modal.js",
    "public/js/features/shell/diagnostics.js",
    "public/js/features/shell/site-shell.js",
    "public/js/features/shell/update-notice.js",
    "public/js/labs/se-lab-modal.js",
    "public/js/views/account/about-view.js",
    "public/js/views/account/account-data.js",
    "public/js/views/banks/banks-view.js",
    "public/js/views/exams/exam-modals.js",
    "public/js/views/exams/exam-room-view.js",
    "public/js/views/exams/exam-submissions-modal.js",
    "public/js/views/exams/watermark-scanner-modal.js",
    "public/js/views/manage/import-view.js",
    "public/js/views/manage/manage-quality-modal.js",
    "public/js/views/manage/question-editor-modal.js",
    "public/js/views/practice/practice-view.js",
    "public/js/views/system/system-announcement-modal.js",
    "public/js/views/system/system-feedback-card.js",
    "public/js/views/todo/todo-remote-modal.js",
    "public/js/views/users/api-key-logs-modal.js",
    "public/js/views/users/device-hardware-modal.js",
    "public/js/views/users/device-profile-batch-modal.js",
    "public/js/views/users/device-profile-modal.js",
    "public/js/views/users/device-profile-report-modal.js",
    "public/js/views/users/org-modals.js",
    "public/js/views/users/org-panel.js",
    "public/js/views/users/org-policy-modal.js",
    "public/js/views/users/scoped-keys-modal.js",
    "public/js/views/users/security-posture-bar.js",
    "public/js/views/users/security-relation-modal.js",
    "public/js/views/users/session-group-modal.js",
    "public/js/views/users/telemetry-monitor-panel.js",
    "public/js/views/users/user-history-modal.js",
    "public/js/views/users/users-batch-modal.js",
    "public/js/views/users/users-view.js"
  ];
  for (const rel of managedModals) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(src, /\b(?:createModalBackdrop|bindModalBackdropClose)\b/, `${rel} 应接入 dialog.js 统一遮罩托管`);
    assert.doesNotMatch(src, /(?:window|document)\.addEventListener\(\s*["']keydown["'][^)]*Escape/, `${rel} 不应重复手写全局 Escape 关闭监听`);
    assert.doesNotMatch(src, /\._closeModal\s*=/, `${rel} 不应绕过 dialog.js 直接赋值 _closeModal`);
    assert.doesNotMatch(src, /e\.target\s*===\s*(?:backdrop|modal|drawerEl|aiChatModal|sheetModal)\b/, `${rel} 不应手写无 mousedown 校验的裸遮罩 click 关闭`);
  }
  const docsViewSrc = fs.readFileSync(path.join(ROOT, "public/js/views/docs/docs-view.js"), "utf8");
  assert.match(docsViewSrc, /\bopenImageLightbox\b/, "docs-view.js 应复用 dialog.js 单源头图片灯箱");
  assert.doesNotMatch(docsViewSrc, /docs-lightbox/, "docs-view.js 不应保留自建灯箱");
  const pertSrc = fs.readFileSync(path.join(ROOT, "public/js/labs/pert-lab.js"), "utf8");
  assert.match(pertSrc, /ev\.key === "Escape"[\s\S]*?stopImmediatePropagation\(\)/, "pert-lab.js 浮窗 Esc 应阻断冒泡防误关外层实验弹窗");
});
