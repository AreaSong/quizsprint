import { escapeHtml, getCloudUser, getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { storageGetJson, storageSetJson } from "../../core/storage.js";
import { bindModalBackdropClose } from "../../ui/dialog.js";
import { formatShanghaiDateTime, shanghaiToday } from "../../core/shanghai-time.js";

const playSoundLazy = (kind) => { void import("./easter-audio.js").then((m) => m.playEggSound(kind)).catch(() => {}); };
const playFxLazy = (fnName, opts) => { void import("./easter-fx.js").then((m) => m[fnName]?.(opts)).catch(() => {}); };

const EGG_STORE_KEY = "as_qb_v2_eggs";
const SKIN_UNLOCK_THRESHOLD = 5;
export const COLLECTOR_EGG_ID = "egg_collector";

export const EGG_DEFINITIONS = [
  { id: "streak_10", icon: "🔥", name: "手感发烫", desc: "练习模式连续答对 10 题", hint: "一口气连对 10 题试试看" },
  { id: "streak_25", icon: "👑", name: "遇见真大神", desc: "练习模式连续答对 25 题", hint: "把连对纪录推到 25 题" },
  { id: "streak_50", icon: "🏆", name: "题库收割机", desc: "练习模式连续答对 50 题", hint: "连对 50 题，让题库怀疑人生" },
  { id: "perfect_exam", icon: "💯", name: "满贯通关", desc: "模拟考 ≥ 5 题且 100% 全对", hint: "在一场不少于 5 题的模拟考里拿下全对" },
  { id: "wrong_5", icon: "🌧️", name: "温柔警报", desc: "练习模式连续答错 5 题", hint: "连续踩坑 5 次时会收到温柔提醒" },
  { id: "wrong_10", icon: "🛡️", name: "逆风不屈", desc: "练习模式连续答错 10 题", hint: "就算连错 10 题也有专属护盾加油" },
  { id: "comeback", icon: "⚡", name: "绝地反杀", desc: "连错 ≥ 5 题后立刻答对下一题", hint: "经历连错低谷后亲手止损翻盘" },
  { id: "wrong_cleared", icon: "🧹", name: "功德圆满", desc: "清空某题库的全部错题本", hint: "把任意题库里的最后一道错题拿下" },
  { id: "score_60", icon: "🎯", name: "60 分万岁", desc: "模拟考恰好考出 60~62 分", hint: "多一分浪费，少一分受罪的神奇分数" },
  { id: "logo_tap", icon: "🌀", name: "好奇宝宝", desc: "短时间连点左上角 Logo 7 次", hint: "试着快速戳一戳左上角的图标" },
  { id: "search_cipher", icon: "🔑", name: "接头暗号", desc: "在搜题中心输入隐藏暗号", hint: "去搜题框试试「不挂科」「42」或「抽签」" },
  { id: "konami_skin", icon: "🕹️", name: "经典秘籍", desc: "键盘输入 ↑↑↓↓←→←→BA 解锁隐藏皮肤", hint: "键盘敲出游戏史最著名的十键秘籍" },
  { id: "night_owl", icon: "🌙", name: "深夜陪伴", desc: "凌晨 0 点至 5 点仍在学习触发暖心关怀", hint: "凌晨零点到五点来刷题看看" },
  { id: "muyu_108", icon: "🪵", name: "虔诚祈福", desc: "电子木鱼累计敲满 108 下功德圆满", hint: "去把电子木鱼敲满 108 下吧" },
  { id: "egg_collector", icon: "💎", name: "传奇收藏家", desc: "集齐其余全部 14 枚彩蛋达成全图鉴", hint: "集齐前面全部 14 枚彩蛋即可唤醒" }
];

const BASE_EGG_IDS = EGG_DEFINITIONS.map((d) => d.id).filter((id) => id !== COLLECTOR_EGG_ID);

const DAILY_FORTUNES = [
  { rank: "上上签", yi: "攻克多选题、顺手清空错题本", ji: "临交卷改掉第一直觉", tip: "今天手感在线，趁热刷一组最划算。" },
  { rank: "上吉签", yi: "背题遮罩翻卡、整理易混概念", ji: "跳过题干里的「不正确」三个字", tip: "慢审题两秒，正确率直接起飞。" },
  { rank: "中吉签", yi: "随机抽题检验薄弱点、用 AI 问懂错因", ji: "三长一短选最长", tip: "搞懂一道卡壳题，胜过盲刷十道熟题。" },
  { rank: "稳过签", yi: "来一场 20 题模拟考找节奏", ji: "熬夜透支还不喝水", tip: "稳扎稳打，考场见真章。" },
  { rank: "灵光签", yi: "回头重刷昨天标了模糊的题", ji: "眼高手低只看不选", tip: "今天记忆曲线很给力，复盘事半功倍。" },
  { rank: "翻盘签", yi: "直面最不想碰的那章重点题", ji: "一连错几道就心态爆炸", tip: "现在踩的坑，都是在帮正式考试排雷。" }
];

const migrateEggUnlockTimesToShanghai = (unlocked) => {
  const next = { ...unlocked };
  for (const [k, v] of Object.entries(next)) {
    const text = String(v || "").trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(text)) {
      const converted = formatShanghaiDateTime(`${text.replace(" ", "T")}:00Z`).slice(0, 16);
      if (converted) next[k] = converted;
    }
  }
  return next;
};

const emptyEggStore = () => ({
  ownerUserId: "",
  unlocked: {},
  tzVersion: 1,
  skinsUnlocked: false,
  muyuCount: 0,
  lastNightNotice: ""
});

export const readEggStore = () => {
  const raw = storageGetJson(EGG_STORE_KEY, null);
  if (raw && typeof raw === "object") {
    let unlocked = raw.unlocked && typeof raw.unlocked === "object" ? raw.unlocked : {};
    let tzVersion = Number(raw.tzVersion || 0);
    if (tzVersion < 1 && Object.keys(unlocked).length) {
      unlocked = migrateEggUnlockTimesToShanghai(unlocked);
      tzVersion = 1;
      writeEggStore({ ...raw, unlocked, tzVersion });
    }
    return {
      ownerUserId: String(raw.ownerUserId || ""),
      unlocked,
      tzVersion: Math.max(1, tzVersion),
      skinsUnlocked: Boolean(raw.skinsUnlocked),
      muyuCount: Math.max(0, Number(raw.muyuCount || 0)),
      lastNightNotice: String(raw.lastNightNotice || "")
    };
  }
  return emptyEggStore();
};

const writeEggStore = (data) => {
  storageSetJson(EGG_STORE_KEY, data);
};

const emitEggsChanged = () => {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("qs-eggs-changed"));
  }
};

/** 计算当前收藏家段位信息 */
export const getCollectorRank = (snap) => {
  const n = snap.unlockedCount;
  const total = snap.totalCount;
  if (snap.legendSkinUnlocked || n >= total) {
    return { tier: "legend", icon: "💎", label: "传奇收藏家", nextHint: "已达成全图鉴最高荣誉！" };
  }
  if (n >= 10) {
    return { tier: "senior", icon: "🏅", label: "资深收藏家", nextHint: `再收集 ${total - 1 - n} 枚普通彩蛋即可唤醒「传奇收藏家」` };
  }
  if (n >= 5) {
    return { tier: "hunter", icon: "🔍", label: "彩蛋猎人", nextHint: `再收集 ${10 - n} 枚晋升「资深收藏家」（可挂上榜勋章）` };
  }
  if (n >= 1) {
    return { tier: "explorer", icon: "🌱", label: "彩蛋探索者", nextHint: `再收集 ${SKIN_UNLOCK_THRESHOLD - n} 枚解锁隐藏皮肤并晋升「彩蛋猎人」` };
  }
  return { tier: "none", icon: "🧭", label: "尚未启程", nextHint: "刷题、模拟考或探索页面即可发现隐藏彩蛋" };
};

export const getEggSnapshot = () => {
  const store = readEggStore();
  const count = EGG_DEFINITIONS.filter((d) => Boolean(store.unlocked[d.id])).length;
  const legendSkinUnlocked = Boolean(store.unlocked[COLLECTOR_EGG_ID]);
  const snap = {
    ...store,
    unlockedCount: count,
    totalCount: EGG_DEFINITIONS.length,
    skinsUnlocked: store.skinsUnlocked || Boolean(store.unlocked.konami_skin) || count >= SKIN_UNLOCK_THRESHOLD,
    legendSkinUnlocked
  };
  return { ...snap, collector: getCollectorRank(snap) };
};

export const hasUnlockedHiddenSkins = () => getEggSnapshot().skinsUnlocked;
export const hasUnlockedLegendSkin = () => getEggSnapshot().legendSkinUnlocked;
export const getNightNoticeDate = () => readEggStore().lastNightNotice;

export const markNightNoticeDate = (dateStr) => {
  const store = readEggStore();
  store.lastNightNotice = String(dateStr || "");
  writeEggStore(store);
  emitEggsChanged();
};

export const incrementMuyuCount = () => {
  const store = readEggStore();
  store.muyuCount = Math.max(0, Number(store.muyuCount || 0)) + 1;
  writeEggStore(store);
  emitEggsChanged();
  return store.muyuCount;
};

/** 写入后端合并后的权威彩蛋快照到本地 */
export const applyServerEggsSnapshot = (serverEggs, ownerUserId = "") => {
  if (!serverEggs || typeof serverEggs !== "object") return;
  const prev = readEggStore();
  const nextUnlocked = serverEggs.unlocked && typeof serverEggs.unlocked === "object" ? serverEggs.unlocked : {};
  const next = {
    ownerUserId: String(ownerUserId || prev.ownerUserId || ""),
    unlocked: nextUnlocked,
    tzVersion: 1,
    skinsUnlocked: Boolean(serverEggs.skinsUnlocked),
    muyuCount: Math.max(0, Number(serverEggs.muyuCount || 0)),
    lastNightNotice: String(serverEggs.lastNightNotice || "")
  };
  writeEggStore(next);
  if (next.skinsUnlocked || nextUnlocked[COLLECTOR_EGG_ID]) skinsUnlockedHook?.();
};

/** 账号退出登录时清理归属于云端账号的本地彩蛋缓存，防共用电脑串号 */
export const clearCloudEggsOnLogout = () => {
  const cur = readEggStore();
  if (cur.ownerUserId) writeEggStore(emptyEggStore());
};

let skinsUnlockedHook = null;
let collectorReadyHook = null;
export const setSkinsUnlockedHook = (fn) => { skinsUnlockedHook = fn; };
export const setCollectorReadyHook = (fn) => { collectorReadyHook = fn; };

/** 记录解锁一枚彩蛋；返回是否首次解锁以及是否刚刚解锁隐藏皮肤 */
export const unlockEgg = (id, { silent = false } = {}) => {
  const def = EGG_DEFINITIONS.find((d) => d.id === id);
  if (!def) return { isNew: false, newlyUnlockedSkins: false };
  const store = readEggStore();
  const prevSkins = store.skinsUnlocked || Object.keys(store.unlocked).length >= SKIN_UNLOCK_THRESHOLD;
  const isNew = !store.unlocked[id];
  if (isNew) {
    store.unlocked[id] = formatShanghaiDateTime(new Date()).slice(0, 16);
  }
  const nextCount = EGG_DEFINITIONS.filter((d) => Boolean(store.unlocked[d.id])).length;
  if (id === "konami_skin" || nextCount >= SKIN_UNLOCK_THRESHOLD) store.skinsUnlocked = true;
  writeEggStore(store);

  const newlyUnlockedSkins = !prevSkins && store.skinsUnlocked;
  if (newlyUnlockedSkins || id === COLLECTOR_EGG_ID) skinsUnlockedHook?.();
  if (isNew) emitEggsChanged();
  if (isNew && !silent) {
    const extra = newlyUnlockedSkins ? " · 已解锁 2 套隐藏皮肤！" : "";
    showToast(`${def.icon} 解锁彩蛋「${def.name}」(${nextCount}/${EGG_DEFINITIONS.length})${extra}`, "ok");
  }
  if (id !== COLLECTOR_EGG_ID && !store.unlocked[COLLECTOR_EGG_ID] && BASE_EGG_IDS.every((k) => Boolean(store.unlocked[k]))) {
    collectorReadyHook?.();
  }
  return { isNew, newlyUnlockedSkins, count: nextCount, total: EGG_DEFINITIONS.length };
};

/** 计算今日固定运势签（按东八区北京时间日期稳定一致，次日自动换签） */
export const getTodayFortune = () => {
  const key = shanghaiToday();
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return { dateStr: key, ...DAILY_FORTUNES[hash % DAILY_FORTUNES.length] };
};

const renderMiniMuyuHtml = (count) => `
  <div class="egg-toy-card" id="egg-modal-muyu">
    <div class="egg-toy-head">
      <div>
        <strong>考前电子木鱼</strong>
        <span class="muted-text" style="font-size:0.75rem;margin-left:6px;">敲满 108 下解锁「虔诚祈福」</span>
      </div>
      <span class="badge ok">功德 <span class="js-muyu-count">${count}</span></span>
    </div>
    <div class="egg-muyu-stage">
      <button type="button" class="egg-muyu-btn js-muyu-tap" aria-label="敲击电子木鱼">
        <span class="egg-muyu-emoji" aria-hidden="true">🪵</span>
        <span>敲一下 · 期末必过</span>
      </button>
      <span class="egg-muyu-float-wrap" aria-hidden="true"></span>
    </div>
  </div>
`;

const renderMiniFortuneHtml = (f) => `
  <div class="egg-toy-card">
    <div class="egg-toy-head">
      <strong>今日刷题运势签</strong>
      <span class="badge project">${escapeHtml(f.rank)} · ${escapeHtml(f.dateStr)}</span>
    </div>
    <div class="egg-fortune-grid">
      <div><span class="egg-ft-tag is-yi">宜</span> ${escapeHtml(f.yi)}</div>
      <div><span class="egg-ft-tag is-ji">忌</span> ${escapeHtml(f.ji)}</div>
    </div>
    <p class="muted-text" style="margin:6px 0 0;font-size:0.78rem;">${escapeHtml(f.tip)}</p>
  </div>
`;

export const bindMuyuInteraction = (rootEl) => {
  const btn = rootEl?.querySelector(".js-muyu-tap");
  const countEl = rootEl?.querySelector(".js-muyu-count");
  const floatWrap = rootEl?.querySelector(".egg-muyu-float-wrap");
  if (!btn) return;
  const phrases = ["功德 +1", "逢考必过 +1", "蒙题全对 +1", "不挂科 +1", "稳住稳住 +1"];
  btn.addEventListener("click", () => {
    const next = incrementMuyuCount();
    if (countEl) countEl.textContent = String(next);
    playSoundLazy("muyu");
    btn.classList.remove("is-hit");
    void btn.offsetWidth;
    btn.classList.add("is-hit");
    if (floatWrap) {
      const tip = document.createElement("span");
      tip.className = "egg-muyu-float";
      tip.textContent = next % 10 === 0 ? `✨ 功德 +${next}！` : phrases[next % phrases.length];
      floatWrap.appendChild(tip);
      setTimeout(() => tip.remove(), 820);
    }
    if (next >= 108) unlockEgg("muyu_108");
    if (next === 20 || next === 108) {
      const rect = btn.getBoundingClientRect();
      playFxLazy("playSparkBurst", { x: rect.left + rect.width / 2, y: rect.top, palette: "gold", count: 24 });
      showToast(next === 108 ? "敲满 108 下啦！功德圆满，祝你门门高分过 ✨" : "连敲 20 下，考前心态稳稳拿捏 ✨", "ok");
    }
  });
};

/** 打开隐藏「彩蛋图鉴」弹窗（复用全局 #site-modal） */
export const openEasterCatalogModal = () => {
  const modal = document.getElementById("site-modal");
  if (!modal) return;
  delete modal.dataset.lockDismiss;
  const snap = getEggSnapshot();
  const fortune = getTodayFortune();
  const pct = Math.round((snap.unlockedCount / snap.totalCount) * 100);
  const rank = snap.collector;
  const cloudUser = getCloudUser();
  const skinNote = snap.legendSkinUnlocked
    ? "已集齐全部彩蛋并解锁全套隐藏皮肤（含「鎏金典藏」）"
    : (snap.skinsUnlocked ? "已解锁「黑板粉笔」「终端极客」，集齐全部再解锁「鎏金典藏」" : `集齐 ${SKIN_UNLOCK_THRESHOLD} 枚或输入秘籍可解锁隐藏皮肤`);
  modal.hidden = false;
  modal.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:700px;">
      <div class="modal-head">
        <div class="row-gap" style="gap:8px;flex-wrap:wrap;">
          <h3 style="margin:0;">彩蛋图鉴</h3>
          <span class="badge ok">${snap.unlockedCount} / ${snap.totalCount}</span>
          <span class="egg-rank-pill is-${escapeHtml(rank.tier)}">${escapeHtml(rank.icon)} ${escapeHtml(rank.label)}</span>
          <span class="badge">${cloudUser ? "☁ 云端已同步" : "本地暂存 · 登录后云同步"}</span>
        </div>
        <div class="row-gap" style="gap:6px;">
          ${snap.legendSkinUnlocked ? '<button type="button" id="egg-cat-replay" class="btn ghost tiny">✨ 重温庆典</button>' : ""}
          <button type="button" id="egg-cat-close" class="btn ghost tiny" data-modal-close>关闭</button>
        </div>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:12px;">
        <div class="egg-cat-summary">
          <div class="row-gap" style="justify-content:space-between;font-size:0.8125rem;flex-wrap:wrap;gap:6px;">
            <span><strong>${escapeHtml(rank.icon)} ${escapeHtml(rank.label)}</strong> · ${escapeHtml(skinNote)}</span>
            <span class="muted-text">${pct}%</span>
          </div>
          <div class="dev-meta-line" style="margin-top:4px;">${escapeHtml(rank.nextHint)}</div>
          <div class="progress-bar" style="margin-top:6px;"><span style="width:${pct}%"></span></div>
        </div>
        <div class="egg-mode-row">
          <span style="font-size:0.7813rem;font-weight:600;color:var(--ink);">彩蛋反馈模式</span>
          <div class="seg-row cols-3">
            ${[["full", "动效+音效"], ["visual", "仅动效"], ["off", "关闭"]].map(([k, lbl]) => `
              <button type="button" class="theme-seg-btn js-egg-mode-btn ${(getGlobalSettings().eggMode || "full") === k ? "active" : ""}" data-egg-mode="${k}">${lbl}</button>
            `).join("")}
          </div>
        </div>
        <div class="egg-cat-grid">
          ${EGG_DEFINITIONS.map((def) => {
            const unlockedAt = snap.unlocked[def.id];
            const isLegend = def.id === COLLECTOR_EGG_ID;
            const lockedSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" x2="12.01" y1="17" y2="17"/></svg>`;
            return `
              <div class="egg-cat-item ${unlockedAt ? "is-unlocked" : "is-locked"} ${isLegend ? "is-legend" : ""}">
                <div class="egg-cat-icon ${unlockedAt ? "" : "is-locked-icon"}">${unlockedAt ? def.icon : (isLegend ? "💠" : lockedSvg)}</div>
                <div class="egg-cat-info">
                  <div class="egg-cat-name">${unlockedAt ? escapeHtml(def.name) : (isLegend ? "终极隐藏成就" : "未发现彩蛋")}</div>
                  <div class="egg-cat-desc">${escapeHtml(unlockedAt ? def.desc : def.hint)}</div>
                  ${unlockedAt ? `<div class="egg-cat-time">点亮于 ${escapeHtml(unlockedAt)}</div>` : ""}
                </div>
              </div>
            `;
          }).join("")}
        </div>
        <div class="egg-toys-row">
          ${renderMiniFortuneHtml(fortune)}
          ${renderMiniMuyuHtml(snap.muyuCount)}
        </div>
      </div>
    </div>
  `;
  const closeModal = bindModalBackdropClose(modal, () => { modal.hidden = true; });
  modal.querySelector("#egg-cat-close")?.addEventListener("click", closeModal);
  modal.querySelector("#egg-cat-replay")?.addEventListener("click", () => {
    playSoundLazy("grand");
    playFxLazy("playConfetti", { intensity: "grand" });
  });
  modal.querySelectorAll(".js-egg-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const s = getGlobalSettings();
      s.eggMode = btn.dataset.eggMode;
      saveGlobalSettings(s);
      modal.querySelectorAll(".js-egg-mode-btn").forEach((b) => b.classList.toggle("active", b === btn));
      showToast(s.eggMode === "off" ? "已关闭彩蛋反馈" : (s.eggMode === "visual" ? "彩蛋已切换为静音动效" : "彩蛋动效与轻音效已开启"));
    });
  });
  bindMuyuInteraction(modal.querySelector("#egg-modal-muyu"));
};
