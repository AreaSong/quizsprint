import { escapeHtml, getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { playEggSound } from "./easter-audio.js";
import {
  bindMuyuInteraction,
  COLLECTOR_EGG_ID,
  getEggSnapshot,
  getNightNoticeDate,
  getTodayFortune,
  markNightNoticeDate,
  openEasterCatalogModal,
  setCollectorReadyHook,
  setSkinsUnlockedHook,
  unlockEgg
} from "./easter-catalog.js";
import { playConfetti, playGentleRain, playSparkBurst, pulseQuestionCard, showEggBanner } from "./easter-fx.js";
import { shanghaiNowParts } from "../../core/shanghai-time.js";
import { DARK_THEMES } from "../appearance/theme-presets.js";

const KONAMI_SEQ = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];

let rightStreak = 0;
let wrongStreak = 0;
let kbdAnswerCount = 0;
let initialized = false;
let onApplyThemeHook = null;

const pickRandom = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** 正式防作弊在线考场期间绝对静默，避免任何动效或快捷键彩蛋干扰考试 */
export const isOfficialExamActive = () => {
  if (typeof document === "undefined") return true;
  if (document.body?.classList?.contains("focus-mode")) return true;
  if (document.querySelector?.(".exam-room-shell")) return true;
  return /^#exams\/.+/.test(globalThis.location?.hash || "");
};

export const isEggsEnabled = () => {
  if (isOfficialExamActive()) return false;
  return (getGlobalSettings().eggMode || "full") !== "off";
};

export const resetPracticeEggStreak = () => {
  rightStreak = 0;
  wrongStreak = 0;
};

const syncMilestoneUnlock = (streak) => {
  if (streak === 10) unlockEgg("streak_10", { silent: true });
  else if (streak === 25) unlockEgg("streak_25", { silent: true });
  else if (streak >= 50) unlockEgg("streak_50", { silent: true });
};

/** 键盘快捷键作答计数（累计 10 次解锁「键盘流派」） */
export const notifyPracticeKeyAnswer = () => {
  if (isOfficialExamActive()) return;
  kbdAnswerCount += 1;
  if (kbdAnswerCount >= 10) unlockEgg("kbd_master", { silent: !isEggsEnabled() });
};

/** 依据云端学情同步长期成长成就（七日连胜 / 笔记达人） */
export const syncStatAchievements = ({ streakDays = 0, notesCount = 0 } = {}) => {
  if (isOfficialExamActive()) return;
  const silent = !isEggsEnabled();
  if (Number(streakDays) >= 7) unlockEgg("streak_days_7", { silent });
  if (Number(notesCount) >= 10) unlockEgg("notes_10", { silent });
};

/** 练习作答彩蛋分发（即使 eggMode=off 也静默记录成就解锁，仅关闭音效与横幅动效；正式考场绝对静默） */
export const notifyPracticeAnswer = ({ correct, prevWrongCount = 0, nextWrongCount = 0 } = {}) => {
  if (isOfficialExamActive()) return;
  const fx = isEggsEnabled();
  const { hour, minute } = shanghaiNowParts();
  if (hour < 5) unlockEgg("night_owl", { silent: true });
  else if (hour >= 5 && (hour < 7 || (hour === 7 && minute <= 30))) unlockEgg("early_bird", { silent: !fx });

  if (correct) {
    const prevWrong = wrongStreak;
    wrongStreak = 0;
    rightStreak += 1;

    if (prevWrongCount > 0 && nextWrongCount === 0) {
      if (prevWrong >= 5) unlockEgg("comeback", { silent: true });
      syncMilestoneUnlock(rightStreak);
      if (fx) {
        playEggSound("stamp");
        playConfetti({ intensity: "gold" });
        pulseQuestionCard("gold");
        showEggBanner({
          badge: "功德圆满",
          title: "错题本彻底清零啦！",
          subtitle: "这波查漏补缺太干净了，考试稳稳的",
          tone: "ok",
          stamp: "已清零"
        });
      }
      unlockEgg("wrong_cleared", { silent: true });
      return;
    }

    if (prevWrong >= 5) {
      if (fx) {
        playEggSound("comeback");
        playSparkBurst({ palette: "ice", count: 32 });
        pulseQuestionCard("ice");
        showEggBanner({
          badge: "绝地反杀",
          title: pickRandom([
            "漂亮！终于止损成功，开始反杀啦 ⚡",
            "呼——这题拿下！坏运气到此为止 ✨"
          ]),
          subtitle: `刚刚连错 ${prevWrong} 题都没把你打倒，稳住继续！`,
          tone: "violet"
        });
      }
      unlockEgg("comeback", { silent: !fx });
      return;
    }

    if (rightStreak === 10) {
      if (fx) {
        playEggSound("combo10");
        playConfetti({ intensity: "normal" });
        pulseQuestionCard("gold");
        showEggBanner({
          badge: "🔥 10 连对",
          title: pickRandom([
            "哇塞，一口气 10 连对！今天这手感有点东西",
            "连对 10 题啦！脑子今天是开了倍速吗？"
          ]),
          subtitle: "保持这个节奏，顺手把这一章拿下",
          tone: "gold"
        });
      }
      unlockEgg("streak_10", { silent: !fx });
    } else if (rightStreak === 25) {
      if (fx) {
        playEggSound("combo25");
        playConfetti({ intensity: "gold" });
        pulseQuestionCard("gold");
        showEggBanner({
          badge: "👑 25 连斩",
          title: pickRandom([
            "哇塞，25 连对？！遇见真大神了",
            "25 连对达成！请大神慢点刷，题库快跟不上了"
          ]),
          subtitle: "这准确率直接可以去当助教了",
          tone: "gold",
          stamp: "大神认证"
        });
      }
      unlockEgg("streak_25", { silent: !fx });
    } else if (rightStreak >= 50 && rightStreak % 25 === 0) {
      if (fx) {
        playEggSound("grand");
        playConfetti({ intensity: "grand" });
        pulseQuestionCard("gold");
        showEggBanner({
          badge: `🏆 ${rightStreak} 连对`,
          title: `哇塞！！${rightStreak} 连对，题库已经开始瑟瑟发抖了`,
          subtitle: "请收下全站的膝盖，这波直接封神",
          tone: "gold",
          stamp: "封神"
        });
      }
      unlockEgg("streak_50", { silent: !fx });
    }
    return;
  }

  rightStreak = 0;
  wrongStreak += 1;

  if (wrongStreak === 5) {
    if (fx) {
      playEggSound("wrong5");
      playGentleRain(32);
      pulseQuestionCard("rain");
      showEggBanner({
        badge: "🌧️ 温柔警报",
        title: pickRandom([
          "哇塞哇塞，连错 5 题啦，要好好复习啊～",
          "连踩 5 个坑啦！先慢两秒，把题干再扫一遍"
        ]),
        subtitle: "别慌，现在错掉的每一道，都是在给考场排雷",
        tone: "rain"
      });
    }
    unlockEgg("wrong_5", { silent: !fx });
  } else if (wrongStreak === 10 || (wrongStreak > 10 && wrongStreak % 5 === 0)) {
    if (fx) {
      playEggSound("wrong10");
      playGentleRain(42);
      pulseQuestionCard("shield");
      showEggBanner({
        badge: "🛡️ 逆风护盾",
        title: `哇塞哇塞，已经连错 ${wrongStreak} 题了，真的要好好复习呀！`,
        subtitle: "建议先喝口水，或切去「背题模式」扫一遍重点，下一题咱直接翻盘",
        tone: "shield",
        stamp: "稳住心态"
      });
    }
    unlockEgg("wrong_10", { silent: !fx });
  }
};

/** 个人模拟考交卷彩蛋（满贯全对 / 60 分万岁） */
export const notifyMockExamResult = ({ score = 0, totalScore = 100, passScore = 60, correctCount = 0, totalCount = 0 } = {}) => {
  if (isOfficialExamActive() || totalCount <= 0) return;
  const fx = isEggsEnabled();
  if (totalCount >= 5 && correctCount === totalCount) {
    if (fx) {
      playEggSound("grand");
      playConfetti({ intensity: "grand" });
      showEggBanner({
        badge: "💯 满贯全对",
        title: pickRandom([
          "哇塞，居然全对！！遇见真大神了！",
          "全对通关！！这卷子对你来说是不是太简单了？"
        ]),
        subtitle: `本次模拟考 ${correctCount}/${totalCount} 题全部命中，得分 ${score}/${totalScore}`,
        tone: "gold",
        stamp: "大神",
        duration: 5200
      });
    }
    unlockEgg("perfect_exam", { silent: !fx });
    return;
  }
  const pct = totalScore > 0 ? (score / totalScore) * 100 : 0;
  if (score >= passScore && pct >= 60 && pct <= 62.5 && totalCount >= 5) {
    if (fx) {
      playEggSound("stamp");
      playSparkBurst({ palette: "gold", count: 26 });
      showEggBanner({
        badge: "🎯 精准控分",
        title: "哇塞，60 分万岁！多一分浪费，少一分受罪",
        subtitle: `精准擦线过关（${score}/${totalScore}），控分大师就是你`,
        tone: "violet",
        stamp: "万岁",
        duration: 4800
      });
    }
    unlockEgg("score_60", { silent: !fx });
  }
};

const buildSearchCipherHtml = (kind, snap) => {
  if (kind === "muyu") {
    return `
      <div class="egg-search-card is-gold">
        <div class="egg-search-head">
          <div><strong>🪵 考前电子木鱼 · 暗号已接头</strong><span class="muted-text" style="font-size:0.75rem;margin-left:8px;">敲一敲，焦虑少一点，手气稳一点</span></div>
          <span class="badge ok">功德 <span class="js-muyu-count">${snap.muyuCount}</span></span>
        </div>
        <div class="egg-muyu-stage" style="justify-content:flex-start;">
          <button type="button" class="egg-muyu-btn js-muyu-tap"><span class="egg-muyu-emoji">🪵</span><span>敲一下 · 期末必过</span></button>
          <span class="egg-muyu-float-wrap" aria-hidden="true"></span>
        </div>
      </div>
    `;
  }
  if (kind === "fortune") {
    const f = getTodayFortune();
    return `
      <div class="egg-search-card is-violet">
        <div class="egg-search-head">
          <strong>🎋 今日刷题运势签</strong>
          <span class="badge project">${escapeHtml(f.rank)} · ${escapeHtml(f.dateStr)}</span>
        </div>
        <div class="egg-fortune-grid" style="margin-top:6px;">
          <div><span class="egg-ft-tag is-yi">宜</span> ${escapeHtml(f.yi)}</div>
          <div><span class="egg-ft-tag is-ji">忌</span> ${escapeHtml(f.ji)}</div>
        </div>
        <p class="muted-text" style="margin:6px 0 0;font-size:0.78rem;">${escapeHtml(f.tip)}</p>
      </div>
    `;
  }
  if (kind === "42") {
    return `
      <div class="egg-search-card is-blue">
        <div class="egg-search-head"><strong>🌌 终极答案已命中</strong><span class="badge">The Answer = 42</span></div>
        <p class="muted-text" style="margin:6px 0 0;font-size:0.8125rem;">生命、宇宙以及期末考试的终极答案都是 <strong>42</strong>——不过真上考场还是老老实实审题别硬蒙啦。</p>
      </div>
    `;
  }
  return `
    <div class="egg-search-card is-gold">
      <div class="egg-search-head">
        <strong>✨ 你发现了 QuizSprint 秘密基地</strong>
        <button type="button" class="btn primary tiny js-open-egg-cat">打开彩蛋图鉴 (${snap.unlockedCount}/${snap.totalCount})</button>
      </div>
      <p class="muted-text" style="margin:6px 0 0;font-size:0.8125rem;">愿你刷过的每一道题，都在考场上稳稳变成送分题。</p>
    </div>
  `;
};

/** 在搜题结果顶部渲染暗号彩蛋卡（不影响正常搜题；主动输入暗号时即使关闭氛围也可解锁） */
export const renderSearchEasterCard = (slotEl, rawQuery) => {
  if (!slotEl) return;
  if (isOfficialExamActive()) { slotEl.hidden = true; slotEl.innerHTML = ""; return; }
  const q = String(rawQuery || "").trim().toLowerCase();
  let kind = "";
  if (["不挂科", "求过", "上岸", "木鱼", "电子木鱼"].includes(q)) kind = "muyu";
  else if (["抽签", "运势", "摸鱼", "今天运气"].includes(q)) kind = "fortune";
  else if (q === "42") kind = "42";
  else if (["areasong", "quizsprint", "彩蛋"].includes(q)) kind = "brand";

  if (!kind) { slotEl.hidden = true; slotEl.innerHTML = ""; return; }
  const fx = isEggsEnabled();
  const res = unlockEgg("search_cipher", { silent: !fx });
  if (res.isNew && fx) playEggSound("unlock");
  slotEl.hidden = false;
  slotEl.innerHTML = buildSearchCipherHtml(kind, getEggSnapshot());
  if (kind === "muyu") bindMuyuInteraction(slotEl);
  slotEl.querySelector(".js-open-egg-cat")?.addEventListener("click", openEasterCatalogModal);
};

const bindLogoTapEgg = () => {
  const logo = document.getElementById("go-home");
  if (!logo) return;
  let taps = 0;
  let resetTimer = 0;
  logo.addEventListener("click", () => {
    if (isOfficialExamActive()) return;
    taps += 1;
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { taps = 0; }, 1700);
    if (taps < 7) return;
    taps = 0;
    const fx = isEggsEnabled();
    const icon = logo.querySelector(".brand-icon");
    if (icon && fx) {
      icon.classList.remove("egg-spin");
      void icon.offsetWidth;
      icon.classList.add("egg-spin");
      setTimeout(() => icon.classList.remove("egg-spin"), 720);
    }
    if (fx) {
      const rect = logo.getBoundingClientRect();
      playEggSound("unlock");
      playSparkBurst({ x: rect.left + 20, y: rect.top + 20, palette: "gold", count: 28 });
    }
    unlockEgg("logo_tap", { silent: true });
    openEasterCatalogModal();
  });
};

const bindKonamiEgg = () => {
  let cursor = 0;
  window.addEventListener("keydown", (e) => {
    if (isOfficialExamActive()) return;
    const tag = e.target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
    const expected = KONAMI_SEQ[cursor];
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === expected) {
      cursor += 1;
      if (cursor === KONAMI_SEQ.length) {
        cursor = 0;
        const fx = isEggsEnabled();
        unlockEgg("konami_skin", { silent: !fx });
        if (fx) {
          playEggSound("grand");
          playConfetti({ intensity: "grand" });
          showEggBanner({
            badge: "🕹️ 经典秘籍生效",
            title: "上上下下左右左右 B A！隐藏皮肤已解锁",
            subtitle: "现在点右上角「外观」，就能换上「黑板粉笔」或「终端极客」底色啦",
            tone: "violet",
            stamp: "已解锁",
            actionLabel: "看看图鉴",
            onAction: openEasterCatalogModal,
            duration: 5600
          });
        }
      }
    } else {
      cursor = key === KONAMI_SEQ[0] ? 1 : 0;
    }
  });
};

const triggerCollectorCelebration = () => {
  setTimeout(() => {
    const res = unlockEgg(COLLECTOR_EGG_ID, { silent: true });
    if (!res.isNew || !isEggsEnabled()) return;
    playEggSound("grand");
    playConfetti({ intensity: "grand" });
    showEggBanner({
      badge: "💎 传奇收藏家",
      title: "全图鉴 15 枚彩蛋集齐啦！",
      subtitle: "限定皮肤「鎏金典藏」已解锁，点击图鉴可随时重温庆典",
      tone: "gold",
      stamp: "全图鉴达成",
      actionLabel: "打开图鉴",
      onAction: openEasterCatalogModal,
      duration: 6400
    });
  }, 760);
};

const maybeShowLateNightCare = () => {
  setTimeout(() => {
    if (!isEggsEnabled()) return;
    const { hour, hm, date: today } = shanghaiNowParts();
    if (hour >= 5) return;
    if (getNightNoticeDate() === today) return;
    markNightNoticeDate(today);
    unlockEgg("night_owl", { silent: true });
    const curTheme = getGlobalSettings().theme || "bay";
    const needDarkHint = !DARK_THEMES.has(curTheme);
    showEggBanner({
      badge: "🌙 深夜陪伴",
      title: `都 ${hm} 啦还在卷？`,
      subtitle: "记得喝口水、保护眼睛，早点睡记忆效果反而更好哦",
      tone: "rain",
      actionLabel: needDarkHint ? "切换深海护眼" : "",
      onAction: needDarkHint ? () => {
        const s = getGlobalSettings();
        s.theme = "midnight";
        s.accent = "theme";
        saveGlobalSettings(s);
        onApplyThemeHook?.();
        showToast("已切换到「深海靛蓝」深色主题", "ok");
      } : null,
      duration: 6000
    });
  }, 2400);
};

const printConsoleGreeting = () => {
  try {
    console.log(
      "%c QuizSprint %c 哇塞，跑来控制台看代码啦？这里可没有考试答案哦 👀 ",
      "background:#2b5ce6;color:#fff;font-weight:700;padding:3px 8px;border-radius:4px 0 0 4px;",
      "background:#0f172a;color:#e2e8f0;padding:3px 8px;border-radius:0 4px 4px 0;"
    );
  } catch { /* ignore */ }
};

/** 全局初始化彩蛋系统（幂等，仅执行一次） */
export const initEasterEggs = ({ onSkinsUnlocked, onApplyTheme } = {}) => {
  if (onSkinsUnlocked) setSkinsUnlockedHook(onSkinsUnlocked);
  setCollectorReadyHook(triggerCollectorCelebration);
  if (onApplyTheme) onApplyThemeHook = onApplyTheme;
  if (initialized) return;
  initialized = true;
  printConsoleGreeting();
  bindLogoTapEgg();
  bindKonamiEgg();
  maybeShowLateNightCare();
};

export { openEasterCatalogModal };
