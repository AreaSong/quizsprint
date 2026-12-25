import { escapeHtml, getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { EGG_DEFINITIONS, getEggSnapshot, openEasterCatalogModal } from "../../features/easter/easter-catalog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/index.js";

const EGG_MODES = [["full", "完整"], ["visual", "静默"], ["off", "关闭"]];

/** 独立子页「成就与彩蛋」（#account?tab=achievements） */
export const renderAchievementsTabHtml = () => {
  const s = getGlobalSettings();
  const snap = getEggSnapshot();
  const unlocked = snap.unlocked || {};
  const pct = snap.totalCount ? Math.round((snap.unlockedCount / snap.totalCount) * 100) : 0;
  const eggMode = EGG_MODES.some(([k]) => k === s.eggMode) ? s.eggMode : "full";
  return `
    <div class="acct-section acct-span-full">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("trophy", 14)}<span>收藏家段位与彩蛋氛围</span></span>
        <button type="button" id="acct-open-badge-wall" class="qs-btn qs-btn--secondary qs-btn--sm">打开全量图鉴 →</button>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
            <span class="egg-rank-pill is-${escapeHtml(snap.collector.tier)}">${escapeHtml(snap.collector.icon)} ${escapeHtml(snap.collector.label)}</span>
            <strong>已解锁 ${snap.unlockedCount} / ${snap.totalCount} 枚（${pct}%）</strong>
            ${snap.skinsUnlocked ? '<span class="qs-tag qs-tag--ok">已解锁隐藏皮肤</span>' : '<span class="qs-tag">解锁 5 枚可开启隐藏皮肤</span>'}
          </div>
          <div class="acct-ach-bar"><span style="width:${pct}%"></span></div>
        </div>
        <div class="acct-row-ctrl">
          ${renderSegmentedHtml({
            items: EGG_MODES.map(([k, lbl]) => ({ value: k, label: lbl })),
            activeValue: eggMode, dataAttr: "egg-mode", ariaLabel: "彩蛋氛围模式"
          })}
        </div>
      </div>
    </div>

    <div class="acct-section acct-span-full" id="acct-badges-section">
      <div class="acct-sec-head">
        <span class="acct-group-lbl">${iconSvg("star", 14)}<span>平台成就徽章墙（共 ${snap.totalCount} 枚）</span></span>
        <span class="muted-text" style="font-size:0.75rem;">点击任意徽章查看详细解锁记录与线索</span>
      </div>
      <div class="acct-badge-grid">
        ${EGG_DEFINITIONS.map((def) => {
          const ts = unlocked[def.id];
          const tip = ts ? `${def.name}：${def.desc}（解锁于 ${ts}）` : `${def.name}（未解锁）：${def.hint}`;
          return `
            <button type="button" class="acct-badge-item ${ts ? "is-unlocked" : "is-locked"} js-acct-badge" title="${escapeHtml(tip)}">
              <span class="acct-badge-ico">${def.icon}</span>
              <span class="acct-badge-meta">
                <strong class="acct-badge-name">${escapeHtml(def.name)}</strong>
                <span class="acct-badge-desc">${escapeHtml(ts ? `已解锁 · ${ts.slice(0, 10)}` : def.hint)}</span>
              </span>
            </button>
          `;
        }).join("")}
      </div>
    </div>
  `;
};

export const bindAchievementsTab = (container, signal) => {
  container.querySelector("#acct-open-badge-wall")?.addEventListener("click", openEasterCatalogModal, { signal });
  container.querySelectorAll(".js-acct-badge").forEach((b) => b.addEventListener("click", openEasterCatalogModal, { signal }));
  container.querySelectorAll("[data-egg-mode]").forEach((btn) => btn.addEventListener("click", () => {
    const mode = btn.dataset.eggMode || "full";
    container.querySelectorAll("[data-egg-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
    saveGlobalSettings({ ...getGlobalSettings(), eggMode: mode });
    showToast(`彩蛋氛围模式已切换为「${btn.textContent}」`, "ok");
  }, { signal }));
};
