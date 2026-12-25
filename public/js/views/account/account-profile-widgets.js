import { apiRequest, escapeHtml, getCloudUser, getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { applyAppearance } from "../../features/appearance/appearance.js";
import { findThemeMeta, LEGEND_THEME_OPTIONS, SECRET_THEME_OPTIONS } from "../../features/appearance/theme-presets.js";
import { bindMuyuInteraction, EGG_DEFINITIONS, getEggSnapshot, getTodayFortune, openEasterCatalogModal } from "../../features/easter/easter-catalog.js";
import { syncStatAchievements } from "../../features/easter/easter-eggs.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/index.js";

const EGG_MODES = [["full", "完整"], ["visual", "静默"], ["off", "关闭"]];
const BADGE_FILTERS = [{ value: "all", label: "全部" }, { value: "unlocked", label: "已解锁" }, { value: "locked", label: "未解锁" }];
const AVATAR_FRAMES = [
  { id: "", label: "默认无框", req: 0, tip: "简洁默认头像" },
  { id: "star", label: "星耀蓝环", req: 5, tip: "解锁 5 枚成就" },
  { id: "jade", label: "翡翠流光", req: 10, tip: "解锁 10 枚成就" },
  { id: "gilded", label: "鎏金传奇", req: 20, tip: "集齐全部 20 枚" }
];
const MILESTONES = [
  { req: 1, icon: "🌱", tier: "探索者", reward: "解锁运势签与电子木鱼" },
  { req: 5, icon: "🔍", tier: "彩蛋猎人", reward: "2 套隐藏皮肤 + 星耀蓝头像框" },
  { req: 10, icon: "🏅", tier: "资深收藏家", reward: "专属称号佩戴 + 翡翠流光框" },
  { req: 20, icon: "💎", tier: "传奇收藏家", reward: "鎏金典藏皮肤 + 鎏金传奇框" }
];

const renderBadgeItemsHtml = (unlocked, filter = "all") => {
  const list = EGG_DEFINITIONS.filter((def) => {
    const has = Boolean(unlocked[def.id]);
    if (filter === "unlocked") return has;
    if (filter === "locked") return !has;
    return true;
  });
  if (!list.length) {
    return `<div class="muted-text" style="grid-column:1/-1;text-align:center;padding:18px 0;font-size:0.82rem;">${filter === "locked" ? "恭喜！全部成就徽章已集齐 🎉" : "暂无已解锁徽章，去刷题或试试下方互动彩蛋吧！"}</div>`;
  }
  return list.map((def) => {
    const ts = unlocked[def.id];
    const tip = ts ? `${def.name}：${def.desc}（解锁于 ${ts}）` : `${def.name}（未解锁）：${def.hint}`;
    return `
      <button type="button" class="acct-badge-item ${ts ? "is-unlocked" : "is-locked"} js-acct-badge" title="${escapeHtml(tip)}">
        <span class="acct-badge-ico">${def.icon}</span>
        <span class="acct-badge-meta">
          <strong class="acct-badge-name">${escapeHtml(def.name)}</strong>
          <span class="acct-badge-desc">${escapeHtml(ts ? def.desc : def.hint)}</span>
          <span class="acct-badge-date ${ts ? "is-ok" : ""}">${ts ? `✓ ${escapeHtml(ts.slice(0, 10))}` : "未解锁"}</span>
        </span>
      </button>
    `;
  }).join("");
};

/** 独立子页「成就与彩蛋」（#account?tab=achievements） */
export const renderAchievementsTabHtml = (user = {}) => {
  const s = getGlobalSettings();
  const snap = getEggSnapshot();
  const unlocked = snap.unlocked || {};
  const cnt = snap.unlockedCount;
  const pct = snap.totalCount ? Math.round((cnt / snap.totalCount) * 100) : 0;
  const eggMode = EGG_MODES.some(([k]) => k === s.eggMode) ? s.eggMode : "full";
  const fortune = getTodayFortune();
  const curFrame = String(user?.preferences?.avatarFrame || "");
  const curTitle = String(user?.preferences?.equippedTitle || "");
  const canTitle = cnt >= 10;
  const unlockedDefs = EGG_DEFINITIONS.filter((d) => Boolean(unlocked[d.id]));
  const secretSkins = [
    ...SECRET_THEME_OPTIONS.map((t) => ({ ...t, canUse: Boolean(snap.skinsUnlocked), reqText: "解锁任意 5 枚彩蛋或输入秘籍即可开启" })),
    ...LEGEND_THEME_OPTIONS.map((t) => ({ ...t, canUse: Boolean(snap.legendSkinUnlocked), reqText: `集齐全部 ${snap.totalCount} 枚成就徽章达成全图鉴解锁` }))
  ];
  return `
    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("trophy", 14)}<span>收藏家段位与里程碑奖励</span></span>
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
          <span class="muted-text" style="font-size:0.74rem;" title="完整：音效+动效｜静默：仅提示无音效｜关闭：不弹动效与音效（仍自动记录成就解锁）">彩蛋氛围：</span>
          ${renderSegmentedHtml({ items: EGG_MODES.map(([k, lbl]) => ({ value: k, label: lbl })), activeValue: eggMode, dataAttr: "egg-mode", ariaLabel: "彩蛋氛围模式" })}
          <button type="button" id="acct-open-badge-wall" class="qs-btn qs-btn--secondary qs-btn--sm">全量图鉴 →</button>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
            <span class="egg-rank-pill is-${escapeHtml(snap.collector.tier)}">${escapeHtml(snap.collector.icon)} ${escapeHtml(snap.collector.label)}</span>
            <strong id="acct-ach-progress">已解锁 ${cnt} / ${snap.totalCount} 枚（${pct}%）</strong>
          </div>
          <div class="acct-ach-bar"><span id="acct-ach-bar-fill" style="width:${pct}%"></span></div>
        </div>
      </div>
      <div class="acct-mile-grid">
        ${MILESTONES.map((m) => {
          const ok = cnt >= m.req || (m.req === 20 && Boolean(snap.legendSkinUnlocked));
          return `
            <div class="acct-mile-card ${ok ? "is-ok" : ""}">
              <div class="row-gap" style="justify-content:space-between;gap:6px;">
                <strong style="font-size:0.8rem;">${m.icon} ${m.tier}（${m.req} 枚）</strong>
                <span class="qs-tag ${ok ? "qs-tag--ok" : ""}">${ok ? "已达成" : `差 ${m.req - cnt} 枚`}</span>
              </div>
              <span class="muted-text" style="font-size:0.73rem;">${m.reward}</span>
            </div>
          `;
        }).join("")}
      </div>
    </div>

    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("user", 14)}<span>我的个性化装扮（头像框与专属称号）</span></span>
        <span class="muted-text" style="font-size:0.75rem;">佩戴后实时展示在顶栏头像、个人名片与对外预览中</span>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>头像光环框</strong>
          <span class="muted-text">随成就数量逐级解锁，点击即可切换佩戴。</span>
        </div>
        <div class="acct-frame-row">
          ${AVATAR_FRAMES.map((f) => {
            const ok = cnt >= f.req || (f.id === "gilded" && Boolean(snap.legendSkinUnlocked));
            const on = curFrame === f.id;
            return `<button type="button" class="qs-btn ${on ? "qs-btn--primary" : "qs-btn--secondary"} qs-btn--sm js-acct-frame" data-frame="${f.id}" ${ok ? "" : "disabled"} title="${escapeHtml(f.tip)}">${f.label}${ok ? "" : ` (${f.req}枚)`}</button>`;
          }).join("")}
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;">
            <strong>专属成就称号佩戴</strong>
            <span class="qs-tag ${canTitle ? "qs-tag--ok" : ""}">${canTitle ? "已解锁" : "解锁 10 枚成就开启"}</span>
          </div>
          <span class="muted-text">从自己已解锁的成就中任选一枚作为个人称号展示在昵称旁。</span>
        </div>
        <div class="acct-row-ctrl">
          <select id="acct-title-sel" style="height:32px;font-size:0.82rem;min-width:170px;" ${canTitle ? "" : "disabled"}>
            <option value="">不佩戴称号</option>
            ${unlockedDefs.map((d) => `<option value="${escapeHtml(d.id)}" ${curTitle === d.id ? "selected" : ""}>${d.icon} ${escapeHtml(d.name)}</option>`).join("")}
          </select>
        </div>
      </div>
    </div>

    <div class="acct-section">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("sparkles", 14)}<span>今日刷题运势签</span></span>
        <span class="qs-tag qs-tag--ok">${escapeHtml(fortune.rank)} · ${escapeHtml(fortune.dateStr)}</span>
      </div>
      <div class="acct-toy-body">
        <div class="egg-fortune-grid">
          <div><span class="egg-ft-tag is-yi">宜</span> ${escapeHtml(fortune.yi)}</div>
          <div><span class="egg-ft-tag is-ji">忌</span> ${escapeHtml(fortune.ji)}</div>
        </div>
        <div class="muted-text" style="font-size:0.78rem;margin-top:6px;">${escapeHtml(fortune.tip)}</div>
      </div>
    </div>

    <div class="acct-section" id="acct-inline-muyu">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("star", 14)}<span>考前电子木鱼</span></span>
        <span class="qs-tag qs-tag--ok">功德 <span class="js-muyu-count">${snap.muyuCount}</span></span>
      </div>
      <div class="acct-toy-body acct-muyu-inline">
        <div class="egg-muyu-stage" style="justify-content:flex-start;">
          <button type="button" class="egg-muyu-btn js-muyu-tap" aria-label="敲击电子木鱼">
            <span class="egg-muyu-emoji" aria-hidden="true">🪵</span>
            <span>敲一下 · 功德 +1</span>
          </button>
          <span class="egg-muyu-float-wrap" aria-hidden="true"></span>
        </div>
        <span class="muted-text" style="font-size:0.74rem;">累计敲满 108 下自动解锁「虔诚祈福」徽章</span>
      </div>
    </div>

    <div class="acct-section acct-span-full" id="acct-badges-section">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("star", 14)}<span>平台成就徽章墙（共 ${snap.totalCount} 枚）</span></span>
        ${renderSegmentedHtml({ items: BADGE_FILTERS, activeValue: "all", dataAttr: "badge-filter", ariaLabel: "成就筛选" })}
      </div>
      <div class="acct-badge-grid" id="acct-badge-grid">${renderBadgeItemsHtml(unlocked, "all")}</div>
    </div>

    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("sparkles", 14)}<span>成就限定皮肤（3 套）</span></span>
        <span class="muted-text" style="font-size:0.75rem;">已解锁的限定皮肤可直接点击一键换肤</span>
      </div>
      <div class="acct-secret-grid">
        ${secretSkins.map((t) => {
          const active = s.theme === t.id;
          return `
            <button type="button" class="acct-theme-card ${active ? "is-active" : ""} ${t.canUse ? "" : "is-locked"}" data-secret-theme="${t.id}" ${t.canUse ? "" : "disabled"}>
              <span class="acct-swatch-btn ${active ? "is-active" : ""}" style="background:linear-gradient(135deg,${t.left} 50%,${t.right} 50%);"></span>
              <span class="acct-badge-meta">
                <span class="row-gap" style="gap:6px;">
                  <strong class="acct-badge-name">${escapeHtml(t.label)}</strong>
                  <span class="qs-tag ${t.canUse ? (active ? "qs-tag--ok" : "") : ""}">${active ? "使用中" : (t.canUse ? "已解锁" : "未解锁")}</span>
                </span>
                <span class="acct-badge-desc">${escapeHtml(t.canUse ? t.desc : t.reqText)}</span>
              </span>
            </button>
          `;
        }).join("")}
      </div>
    </div>
  `;
};

export const bindAchievementsTab = (container, ctx, signal) => {
  let curFilter = "all";
  const rerenderGrid = () => {
    const snap = getEggSnapshot();
    const grid = container.querySelector("#acct-badge-grid");
    if (grid) {
      grid.innerHTML = renderBadgeItemsHtml(snap.unlocked || {}, curFilter);
      grid.querySelectorAll(".js-acct-badge").forEach((b) => b.addEventListener("click", openEasterCatalogModal, { signal }));
    }
    const pct = snap.totalCount ? Math.round((snap.unlockedCount / snap.totalCount) * 100) : 0;
    const prog = container.querySelector("#acct-ach-progress");
    if (prog) prog.textContent = `已解锁 ${snap.unlockedCount} / ${snap.totalCount} 枚（${pct}%）`;
    const bar = container.querySelector("#acct-ach-bar-fill");
    if (bar) bar.style.width = `${pct}%`;
  };

  bindMuyuInteraction(container.querySelector("#acct-inline-muyu"));
  container.querySelector("#acct-open-badge-wall")?.addEventListener("click", openEasterCatalogModal, { signal });
  container.querySelectorAll(".js-acct-badge").forEach((b) => b.addEventListener("click", openEasterCatalogModal, { signal }));
  container.querySelectorAll("[data-badge-filter]").forEach((btn) => btn.addEventListener("click", () => {
    curFilter = btn.dataset.badgeFilter || "all";
    container.querySelectorAll("[data-badge-filter]").forEach((b) => b.classList.toggle("is-active", b === btn));
    rerenderGrid();
  }, { signal }));
  container.querySelectorAll("[data-egg-mode]").forEach((btn) => btn.addEventListener("click", () => {
    const mode = btn.dataset.eggMode || "full";
    container.querySelectorAll("[data-egg-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
    saveGlobalSettings({ ...getGlobalSettings(), eggMode: mode });
    showToast(`彩蛋氛围模式已切换为「${btn.textContent}」`, "ok");
  }, { signal }));
  container.querySelectorAll(".js-acct-frame").forEach((btn) => btn.addEventListener("click", async () => {
    const avatarFrame = btn.dataset.frame || "";
    try {
      await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ preferences: { avatarFrame } }) });
      if (signal.aborted) return;
      const cur = getCloudUser();
      if (cur) cur.preferences = { ...(cur.preferences || {}), avatarFrame };
      container.querySelectorAll(".js-acct-frame").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("qs-btn--primary", on);
        b.classList.toggle("qs-btn--secondary", !on);
      });
      document.querySelectorAll(".app-topbar .avatar-circle, .acct-side-avatar").forEach((av) => {
        av.classList.remove("avatar-frame--star", "avatar-frame--jade", "avatar-frame--gilded");
        if (avatarFrame) av.classList.add(`avatar-frame--${avatarFrame}`);
      });
      showToast(avatarFrame ? `已佩戴「${btn.textContent}」头像框` : "已恢复默认头像框", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message || "保存失败", "bad"); }
  }, { signal }));
  container.querySelector("#acct-title-sel")?.addEventListener("change", async (e) => {
    const equippedTitle = e.target.value || "";
    try {
      await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ preferences: { equippedTitle } }) });
      if (signal.aborted) return;
      const cur = getCloudUser();
      if (cur) cur.preferences = { ...(cur.preferences || {}), equippedTitle };
      showToast(equippedTitle ? "专属成就称号已佩戴" : "已取消称号佩戴", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message || "保存失败", "bad"); }
  }, { signal });
  container.querySelectorAll("[data-secret-theme]").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.secretTheme || "";
    if (!id || btn.disabled) return;
    saveGlobalSettings({ ...getGlobalSettings(), theme: id, eyeCare: false });
    applyAppearance(false);
    container.querySelectorAll("[data-secret-theme]").forEach((b) => {
      const on = b === btn;
      b.classList.toggle("is-active", on);
      b.querySelector(".acct-swatch-btn")?.classList.toggle("is-active", on);
      const tag = b.querySelector(".qs-tag");
      if (tag && !b.disabled) { tag.textContent = on ? "使用中" : "已解锁"; tag.className = `qs-tag ${on ? "qs-tag--ok" : ""}`; }
    });
    showToast(`已切换限定皮肤「${findThemeMeta(id).label}」`, "ok");
  }, { signal }));
  window.addEventListener("qs-eggs-changed", rerenderGrid, { signal });

  apiRequest("/api/stats/detail", { signal }).then((res) => {
    if (signal.aborted || !res) return;
    const streakDays = Number(res?.timeSummary?.bestStreakDays || res?.timeSummary?.currentStreakDays || 0);
    const notesCount = (res?.bankMastery || []).reduce((s, b) => s + Number(b.notesCount || 0), 0);
    syncStatAchievements({ streakDays, notesCount });
  }).catch(() => {});
};
