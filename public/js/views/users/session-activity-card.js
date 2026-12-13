import { escapeHtml } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

export const SCENE_NAMES = {
  practice: "刷题",
  recite: "背题",
  exam: "考试",
  search: "搜题",
  manage: "管理",
  browse: "浏览"
};

export const formatRelativeSeen = (iso) => {
  const ts = Date.parse(String(iso || ""));
  if (!Number.isFinite(ts)) return { label: "未知", tone: "is-idle" };
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 90) return { label: "刚刚活跃", tone: "is-live" };
  if (diffSec < 600) return { label: `${Math.floor(diffSec / 60)} 分钟前`, tone: "is-live" };
  if (diffSec < 3600) return { label: `${Math.floor(diffSec / 60)} 分钟前`, tone: "is-warm" };
  if (diffSec < 86400) return { label: `${Math.floor(diffSec / 3600)} 小时前`, tone: "is-idle" };
  return { label: `${Math.floor(diffSec / 86400)} 天前`, tone: "is-idle" };
};

export const formatDurationShort = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (s < 60) return `${s}秒`;
  if (s < 3600) return `${Math.floor(s / 60)}分`;
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m ? `${h}时${m}分` : `${h}小时`;
  }
  return `${Math.floor(s / 86400)}天`;
};

const formatDurationDetailed = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (s < 86400) return { main: formatDurationShort(s), sub: "" };
  const d = Math.floor(s / 86400);
  const totalH = Math.floor(s / 3600);
  const remH = Math.floor((s % 86400) / 3600);
  const remM = Math.floor((s % 3600) / 60);
  return {
    main: `${d}天 ${remH}时${remM ? `${remM}分` : ""}`,
    sub: `共 ${totalH}小时${remM ? `${remM}分` : ""}`
  };
};

const computeMetrics = (session, latestSeenOverride = "") => {
  const createdAt = session?.createdAt || "";
  const lastSeenAt = latestSeenOverride || session?.lastSeenAt || createdAt;
  const rel = formatRelativeSeen(lastSeenAt || createdAt);
  const aliveSec = Number.isFinite(Number(session?.aliveSeconds))
    ? Number(session.aliveSeconds)
    : Math.max(0, Math.floor((Date.now() - Date.parse(createdAt || "")) / 1000) || 0);
  const activeSec = Math.max(0, Number(session?.activeSeconds || 0));
  const ratio = aliveSec > 0 ? Math.min(100, Math.round((activeSec / aliveSec) * 100)) : 0;
  const sceneLabel = session?.lastActivityLabel || SCENE_NAMES[session?.lastActivity] || "";
  const stats = session?.activityStats && typeof session.activityStats === "object" ? session.activityStats : {};
  const breakdown = Object.entries(stats)
    .filter(([, v]) => Number(v) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  return {
    createdAt,
    lastSeenAt,
    fullLogin: formatShanghaiDateTime(createdAt) || "-",
    fullSeen: formatShanghaiDateTime(lastSeenAt) || "-",
    rel,
    aliveSec,
    activeSec,
    ratio,
    sceneLabel,
    breakdown
  };
};

/** 渲染表格「活跃状态」单元格（移除原生延迟 title，改由极速悬浮详情卡承载） */
export const renderSeenCellHtml = (session, latestSeenOverride = "", tipKey = "") => {
  const m = computeMetrics(session, latestSeenOverride);
  const key = tipKey || session?.id || "";
  const topBreakdown = m.breakdown.slice(0, 2).map(([k, v]) => `${SCENE_NAMES[k] || k} ${formatDurationShort(v)}`).join(" · ");
  return `
    <div class="js-ses-seen-cell" data-tip-key="${escapeHtml(key)}" tabindex="0" style="cursor:default;outline:none;">
      <div class="ses-seen-live">
        <span class="ses-dot ${m.rel.tone}" aria-hidden="true"></span>
        <strong>${escapeHtml(m.rel.label)}</strong>
        ${m.sceneLabel ? `<span class="qs-tag" style="font-size:0.68rem;padding:1px 6px;">${escapeHtml(m.sceneLabel)}</span>` : ""}
      </div>
      <div class="dev-meta-line">存活 ${escapeHtml(formatDurationShort(m.aliveSec))}${m.activeSec > 0 ? ` · 活跃 ${escapeHtml(formatDurationShort(m.activeSec))} (${m.ratio}%)` : ""}</div>
      ${topBreakdown ? `<div class="dev-meta-line" style="color:var(--ink-2);">${escapeHtml(topBreakdown)}</div>` : `<div class="dev-meta-line">登录：${escapeHtml(m.fullLogin)}</div>`}
    </div>
  `;
};

const renderCardInnerHtml = (session, latestSeenOverride = "") => {
  const m = computeMetrics(session, latestSeenOverride);
  const aliveDet = formatDurationDetailed(m.aliveSec);
  const activeDet = formatDurationDetailed(m.activeSec);
  const pillsHtml = m.breakdown.length
    ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:8px;">
        ${m.breakdown.slice(0, 5).map(([k, v]) => `
          <span style="font-size:0.72rem;padding:2px 7px;border-radius:999px;background:var(--surface-2);border:1px solid var(--line);color:var(--ink-2);font-variant-numeric:tabular-nums;">
            ${escapeHtml(SCENE_NAMES[k] || k)} <strong style="color:var(--ink);">${escapeHtml(formatDurationShort(v))}</strong>
          </span>
        `).join("")}
      </div>`
    : "";
  return `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--line);">
      <div class="ses-seen-live">
        <span class="ses-dot ${m.rel.tone}" aria-hidden="true"></span>
        <strong style="font-size:0.84rem;">${escapeHtml(m.rel.label)}</strong>
      </div>
      ${m.sceneLabel ? `<span class="qs-tag qs-tag--ok" style="font-size:0.68rem;">${escapeHtml(m.sceneLabel)}</span>` : '<span class="muted-text" style="font-size:0.7rem;">在线会话</span>'}
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:9px;">
      <div style="padding:8px 10px;border-radius:8px;background:var(--surface-2);border:1px solid var(--line);">
        <div class="muted-text" style="font-size:0.7rem;margin-bottom:2px;">会话存活</div>
        <div style="font-size:0.85rem;font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums;">${escapeHtml(aliveDet.main)}</div>
        ${aliveDet.sub ? `<div class="muted-text" style="font-size:0.69rem;margin-top:2px;font-variant-numeric:tabular-nums;">${escapeHtml(aliveDet.sub)}</div>` : ""}
      </div>
      <div style="padding:8px 10px;border-radius:8px;background:var(--surface-2);border:1px solid var(--line);">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.7rem;margin-bottom:2px;">
          <span class="muted-text">有效活跃</span>
          <strong style="color:var(--accent);font-variant-numeric:tabular-nums;">${m.ratio}%</strong>
        </div>
        <div style="font-size:0.85rem;font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums;">${escapeHtml(activeDet.main)}</div>
        <div style="height:4px;border-radius:99px;background:var(--line);margin-top:5px;overflow:hidden;">
          <div style="height:100%;width:${m.ratio}%;background:var(--accent);border-radius:99px;"></div>
        </div>
      </div>
    </div>
    ${pillsHtml}
    <div style="margin-top:9px;padding-top:8px;border-top:1px dashed var(--line);display:flex;flex-direction:column;gap:3px;font-size:0.73rem;font-variant-numeric:tabular-nums;">
      <div style="display:flex;justify-content:space-between;gap:12px;"><span class="muted-text">登录时间</span><span style="color:var(--ink-2);">${escapeHtml(m.fullLogin)}</span></div>
      <div style="display:flex;justify-content:space-between;gap:12px;"><span class="muted-text">最近活跃</span><span style="color:var(--ink-2);">${escapeHtml(m.fullSeen)}</span></div>
    </div>
  `;
};

/** 挂载 60ms 极速悬浮活跃度详情卡（替代原生慢速黑框 title，支持自动上下防裁切） */
export const attachSessionActivityTooltip = (tbody, resolveSessionByKey, { signal } = {}) => {
  if (!tbody) return;
  const card = document.createElement("div");
  card.setAttribute("role", "tooltip");
  card.style.cssText = `
    position:fixed;left:0;top:0;z-index:1350;width:296px;padding:11px 13px;pointer-events:none;
    background:var(--surface);border:1px solid var(--line-strong,var(--line));border-radius:12px;
    box-shadow:0 14px 36px rgba(0,0,0,0.34);opacity:0;transform:translateY(4px);
    transition:opacity 110ms ease,transform 110ms ease;visibility:hidden;
  `;
  document.body.appendChild(card);

  let showTimer = null;
  let activeCell = null;

  const hide = () => {
    if (showTimer) { clearTimeout(showTimer); showTimer = null; }
    activeCell = null;
    card.style.opacity = "0";
    card.style.transform = "translateY(4px)";
    card.style.visibility = "hidden";
  };

  const positionCard = (cell) => {
    const r = cell.getBoundingClientRect();
    const cw = 296;
    const ch = card.offsetHeight || 168;
    const left = Math.max(12, Math.min(window.innerWidth - cw - 12, r.left + r.width / 2 - cw / 2));
    const showAbove = r.bottom + ch + 14 > window.innerHeight && r.top > ch + 14;
    const top = showAbove ? Math.max(10, r.top - ch - 8) : Math.min(window.innerHeight - ch - 10, r.bottom + 8);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  };

  const triggerShow = (cell) => {
    if (!cell || cell === activeCell) return;
    if (showTimer) clearTimeout(showTimer);
    showTimer = setTimeout(() => {
      const resolved = resolveSessionByKey(cell.dataset.tipKey || "");
      if (!resolved?.session) return;
      activeCell = cell;
      card.innerHTML = renderCardInnerHtml(resolved.session, resolved.latestSeenAt);
      card.style.visibility = "visible";
      positionCard(cell);
      card.style.opacity = "1";
      card.style.transform = "translateY(0)";
    }, 60);
  };

  tbody.addEventListener("pointerover", (e) => {
    const cell = e.target.closest(".js-ses-seen-cell");
    if (cell) triggerShow(cell);
  }, { signal });

  tbody.addEventListener("pointerout", (e) => {
    if (!activeCell && !showTimer) return;
    const fromCell = e.target.closest(".js-ses-seen-cell");
    if (!fromCell) return;
    if (e.relatedTarget && fromCell.contains(e.relatedTarget)) return;
    hide();
  }, { signal });

  tbody.addEventListener("focusin", (e) => {
    const cell = e.target.closest(".js-ses-seen-cell");
    if (cell) triggerShow(cell);
  }, { signal });

  tbody.addEventListener("focusout", hide, { signal });
  tbody.closest(".admin-table-wrap")?.addEventListener("scroll", hide, { passive: true, signal });
  window.addEventListener("scroll", hide, { passive: true, signal });
  signal?.addEventListener("abort", () => { hide(); card.remove(); }, { once: true });
};
