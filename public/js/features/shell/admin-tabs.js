/**
 * 管理后台 IDE 式轻量路由级多标签工作台栏（34px 单行、拖动排序、固定标签、右键菜单、滚轮横滑）。
 */
import { escapeHtml } from "../../api.js";
import { storageGet, storageSet } from "../../core/storage.js";
import { bindFloatingDismiss, computeFloatingPos } from "../../ui/floating.js";

const STORAGE_KEY = "qs_admin_wb_tabs";
const MAX_TABS = 10;

const TAB_LABELS = {
  "dashboard": "管理总览",
  "manage:catalog": "课程与目录",
  "manage": "试题管理",
  "import": "批量导题",
  "exams:admin": "考试管理",
  "ranking:admin": "榜单管理",
  "users:accounts": "账号管理",
  "users:orgs": "组织架构",
  "users:invites": "邀请码与门禁",
  "system:feedback": "反馈与工单",
  "security:sessions": "在线会话",
  "security:logs": "登录轨迹",
  "security:policy": "防护与 IP 策略",
  "security:auth": "登录方式",
  "security:audit": "审计日志",
  "system:service": "运行与性能监控",
  "system:ops": "更新与灾备",
  "system:site": "站点与默认策略",
  "system:api": "API 集成",
  "todo": "项目规划"
};

export const resolveAdminTabDescriptor = (route, params = {}) => {
  const tab = String(params?.tab || "");
  if (route === "dashboard") return { key: "dashboard", label: TAB_LABELS.dashboard, route: "dashboard", params: {}, pinned: true, locked: true };
  if (route === "manage" && tab === "catalog") return { key: "manage:catalog", label: TAB_LABELS["manage:catalog"], route: "manage", params: { tab: "catalog" } };
  if (route === "manage") return { key: "manage", label: TAB_LABELS.manage, route: "manage", params: {} };
  if (route === "import") return { key: "import", label: TAB_LABELS.import, route: "import", params: {} };
  if (route === "exams" && params?.admin === "1") return { key: "exams:admin", label: TAB_LABELS["exams:admin"], route: "exams", params: { admin: "1" } };
  if (route === "ranking" && params?.admin === "1") return { key: "ranking:admin", label: TAB_LABELS["ranking:admin"], route: "ranking", params: { admin: "1" } };
  if (route === "users") {
    const t = ["accounts", "orgs", "invites"].includes(tab) ? tab : "accounts";
    return { key: `users:${t}`, label: TAB_LABELS[`users:${t}`], route: "users", params: t === "accounts" ? {} : { tab: t } };
  }
  if (route === "security") {
    const t = ["sessions", "logs", "policy", "auth", "audit"].includes(tab) ? tab : "sessions";
    return { key: `security:${t}`, label: TAB_LABELS[`security:${t}`], route: "security", params: t === "sessions" ? {} : { tab: t } };
  }
  if (route === "system") {
    const t = tab === "docs" ? "feedback" : (["service", "ops", "site", "feedback", "api"].includes(tab) ? tab : "service");
    return { key: `system:${t}`, label: TAB_LABELS[`system:${t}`], route: "system", params: t === "service" ? {} : { tab: t } };
  }
  if (route === "todo") return { key: "todo", label: TAB_LABELS.todo, route: "todo", params: {} };
  return null;
};

let tabs = [];
let activeKey = "";
let navFn = null;
let initialized = false;
let dragKey = "";
let ctxMenuEl = null;
let ctxDismissCleanup = null;

const closeContextMenu = () => {
  ctxDismissCleanup?.();
  ctxDismissCleanup = null;
  ctxMenuEl?.remove();
  ctxMenuEl = null;
};

const loadSaved = () => {
  try {
    const raw = JSON.parse(storageGet(STORAGE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((t) => t && t.key && TAB_LABELS[t.key]).map((t) => ({
      ...t,
      label: TAB_LABELS[t.key],
      locked: t.key === "dashboard",
      pinned: t.key === "dashboard" || Boolean(t.pinned)
    }));
  } catch { return []; }
};

const sortPinnedFirst = () => {
  const locked = tabs.filter((t) => t.locked);
  const pinned = tabs.filter((t) => !t.locked && t.pinned);
  const normal = tabs.filter((t) => !t.locked && !t.pinned);
  tabs = [...locked, ...pinned, ...normal];
};

const saveTabs = () => {
  storageSet(STORAGE_KEY, JSON.stringify(tabs.map(({ key, route, params, pinned }) => ({ key, route, params, ...(pinned ? { pinned: true } : {}) }))));
};

const ensurePinnedDashboard = (isAdmin) => {
  if (!isAdmin) {
    tabs = tabs.filter((t) => t.key !== "dashboard");
    return;
  }
  if (!tabs.some((t) => t.key === "dashboard")) tabs.unshift(resolveAdminTabDescriptor("dashboard"));
  sortPinnedFirst();
};

const renderBar = () => {
  const host = document.getElementById("admin-workbench-tabs");
  if (!host) return;
  if (!tabs.length) { host.hidden = true; host.innerHTML = ""; return; }
  const closableCount = tabs.filter((t) => !t.pinned).length;
  host.innerHTML = `
    <div class="admin-wb-scroll">
      ${tabs.map((t) => `
        <div class="admin-wb-tab ${t.key === activeKey ? "is-active" : ""} ${t.pinned && !t.locked ? "is-pinned" : ""}" data-wb-key="${escapeHtml(t.key)}" draggable="${t.locked ? "false" : "true"}" role="tab" aria-selected="${t.key === activeKey ? "true" : "false"}">
          <button type="button" class="admin-wb-tab-btn" data-wb-open="${escapeHtml(t.key)}">${t.pinned && !t.locked ? '<span class="admin-wb-pin-dot" title="已固定标签" aria-hidden="true"></span>' : ""}${escapeHtml(t.label)}</button>
          ${t.pinned ? "" : `<button type="button" class="admin-wb-close" data-wb-close="${escapeHtml(t.key)}" title="关闭标签" aria-label="关闭${escapeHtml(t.label)}">×</button>`}
        </div>
      `).join("")}
    </div>
    ${closableCount > 1 ? '<button type="button" class="admin-wb-clear" id="admin-wb-close-others" title="仅保留当前页与已固定标签">关闭其他</button>' : ""}
  `;
  host.hidden = false;
  host.querySelector(".admin-wb-tab.is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
};

const closeTabByKey = (key) => {
  const idx = tabs.findIndex((t) => t.key === key);
  if (idx === -1 || tabs[idx].pinned) return;
  const wasActive = key === activeKey;
  tabs.splice(idx, 1);
  saveTabs();
  if (wasActive && tabs.length) {
    const fallback = tabs[Math.max(0, idx - 1)] || tabs[0];
    activeKey = fallback.key;
    renderBar();
    window.dispatchEvent(new CustomEvent("qs:admin-tab-nav"));
    navFn?.(fallback.route, fallback.params);
  } else {
    renderBar();
  }
};

const openTabContextMenu = (tabEl, key) => {
  closeContextMenu();
  const idx = tabs.findIndex((t) => t.key === key);
  if (idx === -1) return;
  const tab = tabs[idx];
  const hasRightClosable = tabs.slice(idx + 1).some((t) => !t.pinned);
  const hasOtherClosable = tabs.some((t) => !t.pinned && t.key !== key);

  const menu = document.createElement("div");
  menu.className = "qs-menu admin-wb-ctx-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = `
    ${tab.locked ? "" : `<button type="button" class="qs-menu-item" data-ctx="pin">${tab.pinned ? "取消固定" : "固定标签"}</button>`}
    ${tab.pinned ? "" : '<button type="button" class="qs-menu-item" data-ctx="close">关闭当前</button>'}
    <button type="button" class="qs-menu-item" data-ctx="close-right" ${hasRightClosable ? "" : "disabled"}>关闭右侧</button>
    <button type="button" class="qs-menu-item" data-ctx="close-others" ${hasOtherClosable ? "" : "disabled"}>关闭其他</button>
  `;
  document.body.appendChild(menu);
  const pos = computeFloatingPos(tabEl.getBoundingClientRect(), menu.getBoundingClientRect(), { placement: "bottom-start", gap: 4 });
  menu.style.left = `${pos.left}px`;
  menu.style.top = `${pos.top}px`;
  ctxMenuEl = menu;
  ctxDismissCleanup = bindFloatingDismiss({ popover: menu, trigger: tabEl, onClose: closeContextMenu });

  menu.addEventListener("click", (e) => {
    const act = e.target.closest("[data-ctx]")?.dataset.ctx;
    if (!act) return;
    closeContextMenu();
    if (act === "pin") {
      tab.pinned = !tab.pinned;
      sortPinnedFirst();
      saveTabs();
      renderBar();
    } else if (act === "close") {
      closeTabByKey(key);
    } else if (act === "close-right") {
      const curIdx = tabs.findIndex((t) => t.key === key);
      tabs = tabs.filter((t, i) => i <= curIdx || t.pinned);
      saveTabs();
      if (!tabs.some((t) => t.key === activeKey)) { activeKey = key; window.dispatchEvent(new CustomEvent("qs:admin-tab-nav")); navFn?.(tab.route, tab.params); }
      renderBar();
    } else if (act === "close-others") {
      tabs = tabs.filter((t) => t.pinned || t.key === key);
      saveTabs();
      if (!tabs.some((t) => t.key === activeKey)) { activeKey = key; window.dispatchEvent(new CustomEvent("qs:admin-tab-nav")); navFn?.(tab.route, tab.params); }
      renderBar();
    }
  });
};

export const initAdminWorkbenchTabs = ({ onNavigate }) => {
  navFn = onNavigate;
  if (initialized) return;
  initialized = true;
  tabs = loadSaved();
  const host = document.getElementById("admin-workbench-tabs");
  if (!host) return;

  host.addEventListener("click", (e) => {
    const closeBtn = e.target.closest("[data-wb-close]");
    if (closeBtn) { e.stopPropagation(); closeTabByKey(closeBtn.dataset.wbClose); return; }
    if (e.target.closest("#admin-wb-close-others")) {
      tabs = tabs.filter((t) => t.pinned || t.key === activeKey);
      saveTabs();
      renderBar();
      return;
    }
    const openBtn = e.target.closest("[data-wb-open]");
    if (openBtn) {
      const target = tabs.find((t) => t.key === openBtn.dataset.wbOpen);
      if (target && target.key !== activeKey) {
        window.dispatchEvent(new CustomEvent("qs:admin-tab-nav"));
        navFn?.(target.route, target.params);
      }
    }
  });
  host.addEventListener("auxclick", (e) => {
    if (e.button !== 1) return;
    const tabEl = e.target.closest("[data-wb-key]");
    if (tabEl) { e.preventDefault(); closeTabByKey(tabEl.dataset.wbKey); }
  });
  host.addEventListener("contextmenu", (e) => {
    const tabEl = e.target.closest("[data-wb-key]");
    if (!tabEl) return;
    e.preventDefault();
    openTabContextMenu(tabEl, tabEl.dataset.wbKey);
  });
  host.addEventListener("wheel", (e) => {
    const sc = host.querySelector(".admin-wb-scroll");
    if (sc && sc.scrollWidth > sc.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      sc.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
  host.addEventListener("dragstart", (e) => {
    const tabEl = e.target.closest("[data-wb-key]");
    if (!tabEl || tabEl.getAttribute("draggable") !== "true") return;
    dragKey = tabEl.dataset.wbKey || "";
    tabEl.classList.add("is-dragging");
    e.dataTransfer?.setData("text/plain", dragKey);
  });
  host.addEventListener("dragover", (e) => {
    const targetEl = e.target.closest("[data-wb-key]");
    if (!dragKey || !targetEl || targetEl.dataset.wbKey === dragKey || targetEl.getAttribute("draggable") !== "true") return;
    e.preventDefault();
  });
  host.addEventListener("drop", (e) => {
    const targetEl = e.target.closest("[data-wb-key]");
    if (!dragKey || !targetEl) return;
    e.preventDefault();
    const toKey = targetEl.dataset.wbKey;
    const fromIdx = tabs.findIndex((t) => t.key === dragKey);
    const toIdx = tabs.findIndex((t) => t.key === toKey);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx || tabs[toIdx].locked) return;
    const [moved] = tabs.splice(fromIdx, 1);
    moved.pinned = Boolean(tabs[toIdx]?.pinned && !tabs[toIdx]?.locked);
    tabs.splice(toIdx, 0, moved);
    sortPinnedFirst();
    saveTabs();
    renderBar();
  });
  host.addEventListener("dragend", () => {
    dragKey = "";
    host.querySelectorAll(".is-dragging").forEach((el) => el.classList.remove("is-dragging"));
  });
};

export const syncAdminWorkbenchTabs = ({ inAdminShell, isAdmin, route, params = {} }) => {
  const host = document.getElementById("admin-workbench-tabs");
  if (!host) return;
  closeContextMenu();
  if (!inAdminShell) { host.hidden = true; return; }
  ensurePinnedDashboard(isAdmin);
  const desc = resolveAdminTabDescriptor(route, params);
  if (desc) {
    const existing = tabs.find((t) => t.key === desc.key);
    if (!existing) {
      tabs.push(desc);
      sortPinnedFirst();
      while (tabs.length > MAX_TABS) {
        const dropIdx = tabs.findIndex((t) => !t.pinned && t.key !== desc.key);
        if (dropIdx === -1) break;
        tabs.splice(dropIdx, 1);
      }
    }
    activeKey = desc.key;
    saveTabs();
  }
  renderBar();
};
