import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { isoToShanghaiWall, shanghaiWallToIso } from "../../core/shanghai-time.js";
import { formatMaintenanceElapsed, formatMaintenanceEta } from "../../features/shell/service-status-overlay.js";
import { renderDisclosureHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

const MODE_HINTS = {
  normal: "所有学员与访客按站点常规权限正常使用，业务接口完全开放。",
  readonly: "学员可正常浏览题库与搜题，但所有提交、改密、交卷与写操作将返回 503 只读保护提示；超管不受限制。",
  maintenance: "非超管访问站点将直接展示专属「升级维护页」并自动探测恢复，全部业务与油猴接口返回 503；仅超管可正常操作与登录。"
};

const PRESETS = [
  { key: "upgrade", label: "版本升级维护", title: "系统正在升级新版本", message: "正在更新平台功能与修复问题，您的账号与学习进度已安全保存，预计数分钟后自动恢复。" },
  { key: "data", label: "题库数据维护", title: "题库数据整理维护中", message: "管理员正在批量校对与同步题库数据，为确保进度一致暂时暂停访问，请稍候。" },
  { key: "exam", label: "考前环境检修", title: "考前环境检修中", message: "正在进行正式考试前的系统环境检查与备份，检修完成后将自动恢复开放。" }
];

const NGINX_SNIPPET = `# 在反代 server {} 中加入以下 4 行，Node 重启或停机时自动展示自包含维护页
error_page 502 503 504 /maintenance.html;
location = /maintenance.html {
  root /path/to/QuizSprint/public;
  internal;
}`;

const CADDY_SNIPPET = `# 在站点 Caddyfile 块中加入 handle_errors，Node 重启时自动展示维护页
handle_errors {
  @unavailable expression {err.status_code} in [502, 503, 504]
  handle @unavailable {
    root * /path/to/QuizSprint/public
    rewrite * /maintenance.html
    file_server
  }
}`;

export const resolveServiceMode = (mt = null) => {
  if (mt?.enabled) return "maintenance";
  if (mt?.readonly) return "readonly";
  return "normal";
};

const toDatetimeInputVal = (eta = "") => {
  const s = String(eta || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s)) return s.replace(/\s+/, "T").slice(0, 16);
  const wall = isoToShanghaiWall(s);
  return wall || "";
};

const copySnippet = async (text, label) => {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`已复制 ${label} 兜底配置`, "ok");
  } catch {
    showToast("复制失败，请手动选中复制", "bad");
  }
};

/** 渲染「服务可用性控制（对外访问总闸）」卡片 */
export const buildServiceControlCardHtml = (mt = null) => {
  const mode = resolveServiceMode(mt);
  const tagCls = mode === "maintenance" ? "qs-tag--bad" : (mode === "readonly" ? "qs-tag--warn" : "qs-tag--ok");
  const tagText = mode === "maintenance" ? "停服维护中（仅超管）" : (mode === "readonly" ? "只读保护中" : "服务正常运行");
  const titleVal = mt?.title || "系统正在升级维护";
  const msgVal = mt?.message || "系统正在维护升级，请稍后再试";
  const etaInput = toDatetimeInputVal(mt?.eta || "");
  const elapsed = mode !== "normal" ? formatMaintenanceElapsed(mt?.startedAt) : "";

  return `
    <section class="panel sys-card sys-svc-card" id="sys-service-card">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div>
          <h3 style="margin:0;font-size:0.95rem;">服务可用性控制（对外访问总闸）</h3>
          <span class="muted-text" style="font-size:0.76rem;">一键切换全站对外开放状态、维护页公告与预计恢复时间，与安全中心实时同步</span>
        </div>
        <div class="row-gap" style="gap:6px;flex:none;flex-wrap:wrap;">
          ${elapsed ? `<span class="qs-tag">${escapeHtml(elapsed)}</span>` : ""}
          <span id="sys-svc-tag" class="qs-tag ${tagCls}">${tagText}</span>
        </div>
      </div>

      <div class="sys-svc-top">
        ${renderSegmentedHtml({
          id: "sys-svc-seg",
          dataAttr: "svcmode",
          ariaLabel: "服务运行模式",
          activeValue: mode,
          items: [
            { value: "normal", label: "正常运行" },
            { value: "readonly", label: "只读保护" },
            { value: "maintenance", label: "停服维护" }
          ]
        })}
        <span id="sys-svc-hint" class="muted-text sys-svc-hint">${escapeHtml(MODE_HINTS[mode])}</span>
      </div>

      <form id="sys-svc-form" class="stack-form" style="gap:10px;">
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <span class="muted-text" style="font-size:0.75rem;">快捷场景预设：</span>
          ${PRESETS.map((p) => `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-svc-preset" data-preset="${p.key}">${escapeHtml(p.label)}</button>`).join("")}
        </div>
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1.1;min-width:180px;">
            <span>维护页主标题</span>
            <input id="sys-svc-title" value="${escapeHtml(titleVal)}" maxlength="60" placeholder="例如：系统正在升级维护">
          </label>
          <label style="flex:0.9;min-width:180px;">
            <span>预计恢复时间（可选，北京时间）</span>
            <input id="sys-svc-eta" type="datetime-local" value="${escapeHtml(etaInput)}">
          </label>
        </div>
        <label>
          <span>对外展示的维护说明</span>
          <input id="sys-svc-msg" value="${escapeHtml(msgVal)}" maxlength="200" placeholder="例如：正在更新版本并备份数据，恢复后页面将自动刷新进入">
        </label>
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <button type="button" id="sys-svc-preview" class="qs-btn qs-btn--ghost qs-btn--sm">${iconSvg("eye", 14)}<span>预览维护页</span></button>
          <div class="row-gap" style="gap:6px;">
            <button type="submit" id="sys-svc-save" class="qs-btn qs-btn--primary qs-btn--sm">保存并立即生效</button>
          </div>
        </div>
      </form>

      ${renderDisclosureHtml({
        className: "sys-svc-proxy",
        summaryHtml: "<span>反代 502 / 503 静态兜底配置（进程停机或重启期间自动展示 maintenance.html）</span>",
        bodyHtml: `
          <div class="sys-svc-snippets">
            <div class="sys-svc-snip-box">
              <div class="row-gap" style="justify-content:space-between;margin-bottom:4px;">
                <strong style="font-size:0.76rem;">Nginx / 宝塔 / 1Panel 配置</strong>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-svc-copy" data-kind="nginx">复制 Nginx</button>
              </div>
              <pre class="api-ex-pre" style="margin:0;">${escapeHtml(NGINX_SNIPPET)}</pre>
            </div>
            <div class="sys-svc-snip-box">
              <div class="row-gap" style="justify-content:space-between;margin-bottom:4px;">
                <strong style="font-size:0.76rem;">Caddy 配置</strong>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-svc-copy" data-kind="caddy">复制 Caddy</button>
              </div>
              <pre class="api-ex-pre" style="margin:0;">${escapeHtml(CADDY_SNIPPET)}</pre>
            </div>
          </div>
        `
      })}
    </section>
  `;
};

/** 绑定「服务可用性控制」卡片交互与一键提交 */
export const bindServiceControlCard = (container, { maintenance, onUpdated, signal } = {}) => {
  const card = container.querySelector("#sys-service-card");
  if (!card) return;
  let draftMode = resolveServiceMode(maintenance);
  const segBtns = [...card.querySelectorAll("button[data-svcmode]")];
  const hintEl = card.querySelector("#sys-svc-hint");
  const titleEl = card.querySelector("#sys-svc-title");
  const msgEl = card.querySelector("#sys-svc-msg");
  const etaEl = card.querySelector("#sys-svc-eta");
  const saveBtn = card.querySelector("#sys-svc-save");

  const syncSegUi = () => {
    segBtns.forEach((b) => {
      const active = b.dataset.svcmode === draftMode;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
    if (hintEl) hintEl.textContent = MODE_HINTS[draftMode] || "";
    if (saveBtn) {
      const curMode = resolveServiceMode(maintenance);
      const changed = draftMode !== curMode;
      const modeLbl = draftMode === "maintenance" ? "停服维护" : (draftMode === "readonly" ? "只读保护" : "正常运行");
      saveBtn.textContent = changed ? `切换为${modeLbl}并生效` : "保存并立即生效";
      saveBtn.className = `qs-btn ${draftMode === "maintenance" && changed ? "qs-btn--danger" : "qs-btn--primary"} qs-btn--sm`;
    }
  };

  segBtns.forEach((b) => b.addEventListener("click", () => {
    draftMode = b.dataset.svcmode || "normal";
    syncSegUi();
  }, { signal }));

  card.querySelectorAll(".js-svc-preset").forEach((b) => b.addEventListener("click", () => {
    const p = PRESETS.find((x) => x.key === b.dataset.preset);
    if (!p) return;
    if (titleEl) titleEl.value = p.title;
    if (msgEl) msgEl.value = p.message;
    if (draftMode === "normal") { draftMode = "maintenance"; syncSegUi(); }
  }, { signal }));

  card.querySelector("#sys-svc-preview")?.addEventListener("click", () => {
    const rawEta = etaEl?.value?.trim() || "";
    const qs = new URLSearchParams({
      preview: "1",
      title: titleEl?.value?.trim() || "系统正在升级维护",
      msg: msgEl?.value?.trim() || "系统正在维护升级，请稍后再试",
      ...(rawEta ? { eta: formatMaintenanceEta(shanghaiWallToIso(rawEta) || rawEta) } : {})
    });
    window.open(`/maintenance.html?${qs.toString()}`, "_blank", "noopener");
  }, { signal });

  card.querySelectorAll(".js-svc-copy").forEach((b) => b.addEventListener("click", () => {
    const isNginx = b.dataset.kind === "nginx";
    void copySnippet(isNginx ? NGINX_SNIPPET : CADDY_SNIPPET, isNginx ? "Nginx" : "Caddy");
  }, { signal }));

  card.querySelector("#sys-svc-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const curMode = resolveServiceMode(maintenance);
    if (draftMode === "maintenance" && curMode !== "maintenance") {
      const ok = await openConfirmDialog({
        title: "确认开启全站停服维护",
        message: "开启后，所有普通学员与访客将立即看到「系统升级维护中」落地页，业务接口返回 503；仅超级管理员可正常访问和随时恢复。确定继续吗？",
        confirmText: "立即进入停服维护",
        danger: true
      });
      if (!ok || signal?.aborted) return;
    }
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "应用中..."; }
    try {
      const rawEta = etaEl?.value?.trim() || "";
      const eta = rawEta ? (formatMaintenanceEta(shanghaiWallToIso(rawEta) || rawEta)) : "";
      const res = await apiRequest("/api/admin/service-mode", {
        method: "PUT",
        body: JSON.stringify({
          mode: draftMode,
          title: titleEl?.value?.trim() || "系统正在升级维护",
          message: msgEl?.value?.trim() || "系统正在维护升级，请稍后再试",
          eta
        }),
        signal
      });
      if (signal?.aborted) return;
      showToast(res.msg || "服务运行状态已更新", "ok");
      window.dispatchEvent(new Event("qs-site-info-refresh"));
      onUpdated?.(res.maintenance);
    } catch (err) {
      if (!signal?.aborted) showToast(err.message, "bad");
    } finally {
      if (saveBtn && !signal?.aborted) { saveBtn.disabled = false; saveBtn.textContent = "保存并立即生效"; }
    }
  }, { signal });
};
