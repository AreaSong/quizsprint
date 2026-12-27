import { escapeHtml } from "../../api.js";
import { shanghaiDayOfWeek, shanghaiToday } from "../../core/shanghai-time.js";
import { FALLBACK_APP_VERSION, parseVersionStage, renderVersionStageBadgeHtml } from "../../core/version-stage.js";
import { renderSwitchHtml } from "../../ui/controls.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { formatUpdateDateTime } from "./update-notice.js";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const CAT_META = [
  { kind: "feat", label: "新增" },
  { kind: "opt", label: "优化" },
  { kind: "sec", label: "安全" },
  { kind: "fix", label: "修复" }
];
const CAT_MAP = Object.fromEntries(CAT_META.map((c) => [c.kind, c]));

const classifyItem = (group, title) => {
  const g = String(group || "");
  const t = String(title || "").trim();
  if (/^(修复|校正|解决)/.test(t)) return CAT_MAP.fix;
  if (/安全|加固|防护/.test(g) || /安全|加固|防护|水印|防作弊|防泄密|多端互斥|防探测|首次改密|灾备|限流|公网信息/.test(t)) return CAT_MAP.sec;
  if (/修复/.test(t) && !/^(焕新|重构|升级|优化|新增|上线)/.test(t)) return CAT_MAP.fix;
  if (/新增|初始|里程碑/.test(g) || /^(新增|上线|补全|完成|核心能力|原生标准|独立)/.test(t)) return CAT_MAP.feat;
  return CAT_MAP.opt;
};

export const parseChangelogVersions = (rawText, adminMarkers = []) => {
  const adminSet = new Set((Array.isArray(adminMarkers) ? adminMarkers : []).map((s) => String(s || "").trim()));
  const lines = String(rawText || "").trim().split(/\r?\n/);
  const versions = [];
  let curVer = null;
  let curGroup = "";
  let lastItem = null;
  let seq = 0;

  for (const line of lines) {
    if (line.startsWith("## ")) {
      const raw = line.slice(3).trim();
      const [verPart = raw, datePart = ""] = raw.split(/\s+-\s+/);
      curVer = { id: verPart.replace(/^\[|\]$/g, "").trim(), raw, date: datePart.slice(0, 10), items: [] };
      versions.push(curVer);
      curGroup = "";
      lastItem = null;
    } else if (line.startsWith("### ") && curVer) {
      curGroup = line.slice(4).trim();
      lastItem = null;
    } else if (line.startsWith("  - ") && lastItem) {
      lastItem.details.push(line.slice(4).trim());
    } else if (line.startsWith("- ")) {
      if (!curVer) { curVer = { id: "最新", raw: "最新更新", date: "", items: [] }; versions.push(curVer); }
      const body = line.slice(2).trim();
      const timeMatch = body.match(/\[(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)\]/);
      const time = timeMatch ? timeMatch[1].replace("T", " ") : "";
      const cleanBody = timeMatch
        ? body.replace(timeMatch[0], "").replace(/\s{2,}/g, " ").replace(/^\*\*\s+/, "**").replace(/\s+\*\*/g, "**").trim()
        : body;
      const boldMatch = cleanBody.match(/^\*\*([^*]+)\*\*\s*(?:[：:]\s*(.*))?$/);
      const rawTitle = boldMatch ? boldMatch[1].trim() : cleanBody;
      const firstDetail = boldMatch ? (boldMatch[2] || "").trim() : "";
      const cat = classifyItem(curGroup, rawTitle);
      const cleanTitle = rawTitle.replace(/`/g, "");
      lastItem = {
        seq: seq++,
        versionId: curVer.id,
        group: curGroup || "更新内容",
        catKind: cat.kind,
        catLabel: cat.label,
        adminOnly: adminSet.has(cleanTitle),
        title: cleanTitle,
        time,
        day: time ? time.slice(0, 10) : "",
        hm: time.length >= 16 ? time.slice(11, 16) : "",
        details: firstDetail ? [firstDetail] : []
      };
      curVer.items.push(lastItem);
    }
  }

  for (const ver of versions) {
    // 同一版本内按时间戳严格降序，无时间戳条目保持原顺序收拢至末尾，彻底消除日期倒挂
    ver.items.sort((a, b) => {
      if (a.time && b.time) return b.time.localeCompare(a.time) || a.seq - b.seq;
      if (a.time) return -1;
      if (b.time) return 1;
      return a.seq - b.seq;
    });
  }
  return versions;
};

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const highlightHtml = (safeHtml, q) => {
  const term = String(q || "").trim();
  if (!term) return safeHtml;
  const re = new RegExp(`(${escapeRegExp(escapeHtml(term))})`, "gi");
  return safeHtml.split(/(<[^>]+>)/g).map((seg) => (seg.startsWith("<") ? seg : seg.replace(re, '<mark class="cl-mark">$1</mark>'))).join("");
};

export const formatInlineMd = (raw, q = "") => {
  const html = escapeHtml(raw)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => (
      /^https?:\/\//i.test(url)
        ? `<a class="cl-inline-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
        : `<code class="cl-inline-code">${label}</code>`
    ))
    .replace(/`([^`]+)`/g, '<code class="cl-inline-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong class="cl-sub-strong">$1</strong>');
  return highlightHtml(html, q);
};

const formatDayHeading = (ymd) => {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "版本概要与变更";
  const today = shanghaiToday();
  const diff = Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${ymd}T12:00:00Z`)) / 86400000);
  const [y, m, d] = ymd.split("-");
  const md = y === today.slice(0, 4) ? `${Number(m)}月${Number(d)}日` : `${y}年${Number(m)}月${Number(d)}日`;
  const wk = WEEKDAYS[shanghaiDayOfWeek(ymd)] || "";
  if (diff === 0) return `今天 · ${md} ${wk}`;
  if (diff === 1) return `昨天 · ${md} ${wk}`;
  if (diff === 2) return `前天 · ${md} ${wk}`;
  return `${md} · ${wk}`;
};

const groupByDay = (items) => {
  const groups = [];
  for (const it of items) {
    const key = it.day || "";
    const last = groups[groups.length - 1];
    if (!last || last.day !== key) groups.push({ day: key, items: [it] });
    else last.items.push(it);
  }
  return groups;
};

export const matchesChangelogQuery = (it, ql) => `${it.title} ${it.group} ${it.catLabel} ${it.time} ${it.details.join(" ")}`.toLowerCase().includes(ql);

const renderTimelineItemHtml = (it, { isOpen, isFirst, isSearching, q }) => {
  const hasDetails = it.details.length > 0;
  const dotCls = `cl-tl-dot is-${it.catKind}`;
  const titleHtml = highlightHtml(escapeHtml(it.title), q);
  const metaHtml = `
    <span class="cl-tl-meta">
      ${isSearching ? `<span class="qs-tag">v${escapeHtml(it.versionId)}</span>` : ""}
      ${it.adminOnly ? '<span class="cl-cat-pill is-admin" title="仅管理员可见，普通学员与访客自动隐藏">仅管理</span>' : ""}
      <span class="cl-cat-pill is-${it.catKind}">${it.catLabel}</span>
      ${it.hm ? `<span class="cl-tl-hm" title="${escapeHtml(it.time)}">${escapeHtml(it.hm)}</span>` : ""}
      ${it.details.length >= 2 ? `<span class="cl-tl-cnt">${it.details.length} 项</span>` : ""}
    </span>
  `;

  if (!hasDetails) {
    return `
      <div class="cl-tl-item cl-tl-static ${isFirst ? "is-latest" : ""}">
        <div class="cl-tl-sum">
          <span class="${dotCls}" aria-hidden="true"></span>
          <span class="cl-tl-main"><span class="cl-tl-title">${titleHtml}</span>${metaHtml}</span>
        </div>
      </div>
    `;
  }

  return `
    <details class="cl-tl-item ${isFirst ? "is-latest" : ""}" ${isOpen ? "open" : ""}>
      <summary class="cl-tl-sum">
        <span class="${dotCls}" aria-hidden="true"></span>
        <span class="cl-tl-main"><span class="cl-tl-title">${titleHtml}</span>${metaHtml}</span>
        <span class="cl-acc-chev">${iconSvg("chevronRight", 14)}</span>
      </summary>
      <div class="cl-tl-body">
        <ul class="cl-tl-ul">${it.details.map((d) => `<li>${formatInlineMd(d, q)}</li>`).join("")}</ul>
      </div>
    </details>
  `;
};

export const renderTimelineStageHtml = (versions, state) => {
  const q = String(state.q || "").trim();
  const ql = q.toLowerCase();
  const isSearching = Boolean(ql);
  const activeVer = versions.find((v) => v.id === (isSearching ? state.searchVerId : state.activeVerId)) || versions[0];
  const allMatches = isSearching ? versions.flatMap((v) => v.items.filter((it) => matchesChangelogQuery(it, ql))) : [];
  const baseItems = isSearching
    ? (state.searchVerId ? allMatches.filter((it) => it.versionId === state.searchVerId) : allMatches)
    : (activeVer?.items || []);
  const catCounts = { feat: 0, opt: 0, sec: 0, fix: 0 };
  for (const it of baseItems) catCounts[it.catKind] = (catCounts[it.catKind] || 0) + 1;
  const activeCat = state.cat && state.cat !== "all" && catCounts[state.cat] > 0 ? state.cat : "all";
  const items = activeCat === "all" ? baseItems : baseItems.filter((it) => it.catKind === activeCat);
  const collapsibleCount = items.filter((it) => it.details.length > 0).length;

  const headingHtml = isSearching
    ? `
      <strong>${state.searchVerId ? `v${escapeHtml(state.searchVerId)} 中搜索「${escapeHtml(q)}」` : `全版本搜索「${escapeHtml(q)}」`}</strong>
      <span class="qs-tag">${baseItems.length} 条命中</span>
      ${state.searchVerId ? `<button type="button" id="cl-search-all-vers" class="qs-btn qs-btn--ghost qs-btn--sm">查看全部版本 (${allMatches.length})</button>` : ""}
    `
    : `
      <strong>v${escapeHtml(activeVer?.id || "")}</strong>
      ${renderVersionStageBadgeHtml(activeVer?.id || "", { full: true })}
      ${activeVer?.date ? `<span class="muted-text" style="font-size:0.78rem;">发布于 ${escapeHtml(activeVer.date)}</span>` : ""}
      <span class="qs-tag">${baseItems.length} 项更新</span>
    `;

  const catBarHtml = baseItems.length
    ? `
      <div class="cl-cat-bar" role="group" aria-label="按变更类型筛选与图例">
        <button type="button" class="cl-cat-chip js-cl-cat ${activeCat === "all" ? "is-active" : ""}" data-cat="all">
          <span>全部</span><span class="cl-cat-num">${baseItems.length}</span>
        </button>
        ${CAT_META.filter((c) => catCounts[c.kind] > 0).map((c) => `
          <button type="button" class="cl-cat-chip js-cl-cat is-${c.kind} ${activeCat === c.kind ? "is-active" : ""}" data-cat="${c.kind}">
            <span class="cl-cat-dot" aria-hidden="true"></span><span>${c.label}</span><span class="cl-cat-num">${catCounts[c.kind]}</span>
          </button>
        `).join("")}
      </div>
    `
    : "";

  if (!items.length) {
    return `
      <div class="cl-stage-head"><div class="row-gap" style="gap:8px;flex-wrap:wrap;">${headingHtml}</div></div>
      ${catBarHtml}
      <div class="cl-empty muted-text">${isSearching ? "没有匹配关键词的更新记录，按 Esc 或点右侧 × 可清空搜索。" : "该版本暂无更新记录。"}</div>
    `;
  }

  let idx = 0;
  const timelineHtml = groupByDay(items).map((dg) => `
    <div class="cl-day-sec">
      <div class="cl-day-label">${escapeHtml(formatDayHeading(dg.day))}</div>
      <div class="cl-tl-track">
        ${dg.items.map((it) => {
          const isFirst = idx === 0;
          const isOpen = state.expandAll || isSearching || isFirst;
          idx += 1;
          return renderTimelineItemHtml(it, { isOpen, isFirst, isSearching, q });
        }).join("")}
      </div>
    </div>
  `).join("");

  return `
    <div class="cl-stage-head">
      <div class="row-gap" style="gap:8px;flex-wrap:wrap;">${headingHtml}</div>
      ${collapsibleCount > 0 ? `<button type="button" id="cl-expand-all" class="qs-btn qs-btn--ghost qs-btn--sm">${state.expandAll || isSearching ? "全部收起" : "全部展开"}</button>` : ""}
    </div>
    ${catBarHtml}
    <div class="cl-scroll-body cl-timeline-wrap">${timelineHtml}</div>
  `;
};

export const renderContentStageHtml = (updates = [], isAdmin = false) => `
  <div class="cl-stage-head">
    <div class="row-gap" style="gap:8px;">
      <strong>题库与内容动态</strong>
      <span class="qs-tag qs-tag--ok">${updates.length} 条记录</span>
    </div>
  </div>
  ${isAdmin ? `
    <form id="cl-cu-form" class="cl-cu-form">
      <select id="cl-cu-cat" class="manage-select-sm" style="height:30px;width:82px;font-size:0.78rem;">
        ${["导题", "题库", "题目", "考试", "公告", "更新"].map((c) => `<option value="${c}">${c}</option>`).join("")}
      </select>
      <input id="cl-cu-title" placeholder="记录新增题目、新题库或内容补充说明…" aria-label="更新动态内容" required maxlength="120" style="flex:1;min-width:160px;height:30px;padding:0 10px;font-size:0.8rem;">
      <button type="submit" class="qs-btn qs-btn--primary qs-btn--sm">发布动态</button>
    </form>
  ` : ""}
  <div class="cl-scroll-body">
    ${updates.length
      ? updates.map((u) => `
          <div class="cl-cu-row">
            <span class="qs-tag qs-tag--ok">${escapeHtml(u.category || "题目")}</span>
            <span class="cl-tl-hm">${escapeHtml(formatUpdateDateTime(u))}</span>
            <span class="cl-cu-txt">${escapeHtml(u.title || "")}${u.detail ? `<span class="muted-text"> · ${escapeHtml(u.detail)}</span>` : ""}</span>
            ${isAdmin ? `<button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-del-cu" data-cu-id="${escapeHtml(u.id)}" title="删除" aria-label="删除此条动态">×</button>` : ""}
          </div>
        `).join("")
      : '<div class="cl-empty muted-text">暂无题库与内容动态。新建题库、批量导题、录入试题与发布考试时会自动记录在这里。</div>'}
  </div>
`;

const renderRailVersionItemHtml = (v, isLatest) => `
  <button type="button" class="cl-rail-item js-cl-ver" data-ver="${escapeHtml(v.id)}">
    <span class="cl-rail-ver">
      <span class="cl-rail-ver-name">${isLatest ? '<span class="cl-rail-live-dot" title="当前最新版本" aria-hidden="true"></span>' : ""}<strong>v${escapeHtml(v.id)}</strong></span>
      ${renderVersionStageBadgeHtml(v.id)}
    </span>
    <span class="cl-rail-sub">
      <span>${v.date ? escapeHtml(v.date.slice(5)) : ""} · ${v.items.length} 项</span>
      <span class="cl-rail-hit js-ver-hit" hidden></span>
    </span>
  </button>
`;

export const renderChangelogRailHtml = (versions, totalItems, updatesCount) => {
  const releaseVersions = versions.filter((v) => parseVersionStage(v.id).stage !== "alpha");
  const alphaVersions = versions.filter((v) => parseVersionStage(v.id).stage === "alpha");
  const latestId = versions[0]?.id || "";
  return `
    ${releaseVersions.length ? `<div class="cl-rail-group">公测与发布版本</div>${releaseVersions.map((v) => renderRailVersionItemHtml(v, v.id === latestId)).join("")}` : ""}
    ${alphaVersions.length ? `${releaseVersions.length ? '<div class="cl-rail-sep"></div>' : ""}
      <details class="cl-rail-archive" id="cl-rail-archive"${releaseVersions.length ? "" : " open"}>
        <summary class="cl-rail-archive-sum">
          <span>内测历史归档</span>
          <span class="cl-rail-archive-cnt">${alphaVersions.length}</span>
        </summary>
        <div class="cl-rail-archive-list">${alphaVersions.map((v) => renderRailVersionItemHtml(v, v.id === latestId)).join("")}</div>
      </details>` : ""}
    <div class="cl-rail-sep"></div>
    <div class="cl-rail-group">站内动态</div>
    <button type="button" class="cl-rail-item js-cl-content">
      <span class="cl-rail-ver"><strong>题库与内容动态</strong><span class="qs-tag js-cu-cnt ${updatesCount ? "qs-tag--ok" : ""}">${updatesCount}</span></span>
      <span class="cl-rail-sub"><span>新题库、导题与考试</span></span>
    </button>
    <div class="cl-rail-foot">共 ${versions.length} 个版本 · ${totalItems} 项记录</div>
  `;
};

export const buildChangelogShellHtml = (info, versions, totalItems, updatesCount, autoPopup, { audience = "admin", hasAudienceToggle = false } = {}) => {
  const curVer = info?.version || FALLBACK_APP_VERSION;
  const audienceSegHtml = hasAudienceToggle
    ? renderSegmentedHtml({
      ariaLabel: "切换更新日志视角",
      activeValue: audience,
      btnClass: "js-cl-aud",
      dataAttr: "aud",
      items: [
        { value: "admin", label: "管理详版" },
        { value: "public", label: "用户版" }
      ]
    })
    : "";
  return `
  <div class="modal-card modal-shell cl-wide-modal">
    <div class="modal-head cl-modal-head">
      <div class="row-gap" style="gap:8px;flex:none;">
        <h3 style="margin:0;">版本与更新日志</h3>
        <span class="qs-tag qs-tag--ok">v${escapeHtml(curVer)}</span>
        ${renderVersionStageBadgeHtml(curVer, { full: true })}
        ${audienceSegHtml}
      </div>
      <div class="row-gap cl-modal-head-right" style="gap:8px;flex:1;justify-content:flex-end;min-width:0;">
        <div class="cl-search-wrap">
          <span class="cl-search-icon" aria-hidden="true">${iconSvg("search", 14)}</span>
          <input id="cl-search-q" type="text" autocomplete="off" placeholder="实时搜索全版本更新关键词…">
          <button type="button" id="cl-search-clear" class="cl-search-clear" title="清空搜索 (Esc)" aria-label="清空搜索" hidden>×</button>
        </div>
        <button type="button" id="cl-close" class="qs-modal-close" data-modal-close title="关闭 (Esc)" aria-label="关闭版本与更新日志">${iconSvg("x", 16)}</button>
      </div>
    </div>
    <div class="cl-split-body">
      <aside class="cl-rail" id="cl-rail" aria-label="版本与更新目录">
        ${renderChangelogRailHtml(versions, totalItems, updatesCount)}
      </aside>
      <main class="cl-stage" id="cl-stage"></main>
    </div>
    <div class="modal-foot" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <label class="row-gap" style="gap:8px;cursor:pointer;font-size:0.8rem;color:var(--muted);">
        ${renderSwitchHtml({ id: "cl-auto-pop", checked: Boolean(autoPopup), variant: "inline" })}
        <span>有新更新时自动弹出提示</span>
      </label>
      <span class="muted-text cl-foot-kbd" style="font-size:0.74rem;"><kbd class="qs-kbd">↑</kbd><kbd class="qs-kbd">↓</kbd><span>切换版本</span><span>·</span><span>点击条目展开</span><span>·</span><kbd class="qs-kbd">Esc</kbd><span>关闭</span></span>
    </div>
  </div>
`;
};
