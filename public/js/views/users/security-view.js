import { buildHashForRoute } from "../../core/router-helper.js";
import { mountViewScope } from "../../core/view-host.js";
import { iconSvg } from "../../ui/icons.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { renderPaneHtml, renderTabsHtml } from "../../ui/surfaces.js";
import { openWatermarkRevealDialog } from "../exams/watermark-scanner-modal.js";
import { mountAuditLogsPanel } from "./audit-logs-panel.js";
import { mountLoginLogsPanel } from "./login-logs-panel.js";
import { mountSecurityAuthMethodsPanel } from "./security-auth-methods-panel.js";
import { mountSecurityCenterPanel } from "./security-center-panel.js";
import { mountSecurityPostureBar } from "./security-posture-bar.js";
import { mountSecuritySessionsPanel } from "./security-sessions-panel.js";
import { mountTelemetryMonitorPanel } from "./telemetry-monitor-panel.js";

const SECURITY_TABS = [
  { value: "sessions", label: "在线会话" },
  { value: "logs", label: "登录轨迹" },
  { value: "policy", label: "IP 与策略" },
  { value: "auth", label: "登录方式" },
  { value: "audit", label: "审计日志" },
  { value: "telemetry", label: "前端与性能监控" }
];

const VALID_TABS = SECURITY_TABS.map((t) => t.value);

const buildSecuritySubbarActionsHtml = () => `
  <button id="sec-sub-wm-scan" type="button" class="qs-btn qs-btn--secondary qs-btn--sm" title="扫描考场或管理后台截图中的隐形数字暗水印">
    ${iconSvg("eye", 14)}<span>暗水印扫描</span>
  </button>
`;

/** 独立「安全中心（#security）」视图：统一收纳在线会话、登录轨迹、IP 与风控策略、操作审计日志 */
export const renderSecurityView = async (container, ctx) => {
  const { signal, onCleanup } = mountViewScope("security");
  const { isAdmin, onRequireLogin, onNavigate, adminSubbarActions, routeParams } = ctx;

  if (!isAdmin) {
    container.innerHTML = renderPaneHtml({
      bodyHtml: renderEmptyStateHtml({
        icon: "lock",
        title: "需要超级管理员权限",
        desc: "在线会话管控、登录轨迹溯源、IP 防护策略与审计日志仅对超级管理员开放。",
        actionHtml: '<button id="sec-go-admin" class="qs-btn qs-btn--primary qs-btn--sm">管理员账号登录</button>'
      })
    });
    container.querySelector("#sec-go-admin")?.addEventListener("click", onRequireLogin, { signal });
    return;
  }

  let activeTab = VALID_TABS.includes(routeParams?.tab) ? routeParams.tab : "sessions";
  const hasSubbarSlot = Boolean(adminSubbarActions);

  const headHtml = `
    <div class="users-head-row sec-head-with-posture">
      ${renderTabsHtml({ items: SECURITY_TABS, activeValue: activeTab, dataAttr: "tab", btnClass: "js-sec-tab", ariaLabel: "安全中心子模块切换" })}
      <div class="sec-head-right">
        <div id="sec-posture-slot" class="sec-posture-inline"></div>
        ${hasSubbarSlot ? "" : `<div class="row-gap" style="gap:6px;flex:none;">${buildSecuritySubbarActionsHtml()}</div>`}
      </div>
    </div>
  `;

  const bodyHtml = SECURITY_TABS.map((t) => (
    `<div id="sec-tab-${t.value}" class="users-tab-pane" ${activeTab === t.value ? "" : "hidden"}></div>`
  )).join("");

  const stage = document.createElement("div");
  stage.innerHTML = renderPaneHtml({
    className: "users-main-pane",
    headClass: "users-pane-head",
    headHtml,
    bodyClass: "users-pane-body",
    bodyHtml
  });
  const paneRoot = stage.firstElementChild;

  if (hasSubbarSlot) {
    adminSubbarActions.innerHTML = buildSecuritySubbarActionsHtml();
    onCleanup(() => { adminSubbarActions.innerHTML = ""; });
  }
  const actionHost = hasSubbarSlot ? adminSubbarActions : paneRoot;
  actionHost.querySelector("#sec-sub-wm-scan")?.addEventListener("click", () => openWatermarkRevealDialog(), { signal });

  const tabPanes = {
    sessions: paneRoot.querySelector("#sec-tab-sessions"),
    logs: paneRoot.querySelector("#sec-tab-logs"),
    policy: paneRoot.querySelector("#sec-tab-policy"),
    auth: paneRoot.querySelector("#sec-tab-auth"),
    audit: paneRoot.querySelector("#sec-tab-audit"),
    telemetry: paneRoot.querySelector("#sec-tab-telemetry")
  };

  let tabAc = null;
  onCleanup(() => { tabAc?.abort(); tabAc = null; });

  const tabMount = {
    sessions: (el, tabSignal) => mountSecuritySessionsPanel(el, { signal: tabSignal }),
    logs: (el, tabSignal, preset) => mountLoginLogsPanel(el, { signal: tabSignal, preset }),
    policy: (el, tabSignal, preset) => mountSecurityCenterPanel(el, { signal: tabSignal, onNavigate, preset }),
    auth: (el, tabSignal) => mountSecurityAuthMethodsPanel(el, { signal: tabSignal }),
    audit: (el, tabSignal) => mountAuditLogsPanel(el, { signal: tabSignal }),
    telemetry: (el, tabSignal) => mountTelemetryMonitorPanel(el, { signal: tabSignal })
  };

  const switchTab = (next, updateHash = true, preset = "") => {
    if (!VALID_TABS.includes(next)) return Promise.resolve();
    tabAc?.abort();
    tabAc = new AbortController();
    const tabSignal = tabAc.signal;
    activeTab = next;
    paneRoot.querySelectorAll(".js-sec-tab").forEach((b) => {
      const on = b.dataset.tab === next;
      b.classList.toggle("is-active", on);
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    Object.entries(tabPanes).forEach(([k, el]) => { if (el) el.hidden = k !== next; });
    if (updateHash) {
      const h = buildHashForRoute("security", next === "sessions" ? {} : { tab: next });
      if (location.hash !== h) history.replaceState(null, "", h);
    }
    return Promise.resolve(tabMount[next]?.(tabPanes[next], tabSignal, preset));
  };

  paneRoot.querySelectorAll(".js-sec-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab), { signal });
  });

  // 离屏完成首屏态势条与默认页签数据挂载后再一次性替换容器，完整保留安全中心专属骨架屏
  const postureCtrl = mountSecurityPostureBar(paneRoot.querySelector("#sec-posture-slot"), {
    signal,
    onSwitchTab: (t, preset = "") => switchTab(t, true, preset),
    onNavigate,
    onRefreshCurrent: () => switchTab(activeTab, false)
  });
  await Promise.all([
    Promise.resolve(postureCtrl?.ready).catch(() => {}),
    switchTab(activeTab, false).catch(() => {})
  ]);
  if (signal.aborted) return;
  container.replaceChildren(paneRoot);
};
