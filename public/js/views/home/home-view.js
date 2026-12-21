import {
  escapeHtml,
  getBankPracticeState
} from "../../api.js";
import { sessionSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { buildCourseItems } from "../banks/banks-square-actions.js";

const PENDING_LOCATE_KEY = "qs_banks_pending_locate";
const COVER_THEMES = ["cover-blue", "cover-violet", "cover-teal", "cover-amber"];

const SAMPLE_QUESTIONS = [
  {
    tag: "计算机网络",
    title: "TCP 建立连接时需要经过几次握手？",
    options: ["两次握手", "三次握手", "四次握手", "不需要握手"],
    answer: 1,
    tip: "三次握手用于双方确认彼此的收发能力都正常，断开连接才是四次挥手。"
  },
  {
    tag: "操作系统",
    title: "下列哪项不属于产生死锁的四个必要条件？",
    options: ["互斥条件", "请求与保持", "可剥夺条件", "循环等待"],
    answer: 2,
    tip: "死锁需要「不可剥夺」条件；如果资源允许被强行剥夺，就不会死锁。"
  },
  {
    tag: "数据结构",
    title: "二分查找（折半查找）的平均时间复杂度是多少？",
    options: ["O(1)", "O(log n)", "O(n)", "O(n log n)"],
    answer: 1,
    tip: "每次比较都会把查找范围缩小一半，所以时间复杂度是 O(log n)。"
  }
];

const findResumeBank = (banks, activeBankId) => {
  const direct = banks.find((b) => b.id === activeBankId && !b.locked);
  if (direct) return direct;
  for (const b of banks) {
    if (b.locked) continue;
    const st = getBankPracticeState(b.id);
    if (Object.keys(st?.records || {}).length > 0) return b;
  }
  return null;
};

const pickTrendingCourses = (allCourses = [], limit = 4) => {
  const real = allCourses.filter((c) => !c.isFallback);
  const byCol = new Map();
  for (const c of real) {
    const key = c.collegeName || "公共与通识";
    if (!byCol.has(key)) byCol.set(key, []);
    byCol.get(key).push(c);
  }
  for (const list of byCol.values()) {
    list.sort((a, b) => b.banks.reduce((s, x) => s + Number(x.questionCount || 0), 0) - a.banks.reduce((s, x) => s + Number(x.questionCount || 0), 0));
  }
  const picked = [];
  for (const list of byCol.values()) {
    if (list[0]) picked.push(list[0]);
    if (picked.length >= limit) break;
  }
  return picked;
};

const renderTryCardHtml = (qIdx, pickedIdx) => {
  const q = SAMPLE_QUESTIONS[qIdx % SAMPLE_QUESTIONS.length];
  const letters = ["A", "B", "C", "D"];
  const answered = pickedIdx !== null;
  const isRight = answered && pickedIdx === q.answer;
  return `
    <div class="home-try-head">
      <div class="home-try-head-left">
        <span class="home-try-badge">随手试一题</span>
        <span class="home-try-sub">${escapeHtml(q.tag)}</span>
      </div>
      <button type="button" id="home-try-next" class="home-try-next">换一题</button>
    </div>
    <p class="home-try-q">${escapeHtml(q.title)}</p>
    <div class="home-try-opts">
      ${q.options.map((opt, i) => {
        let cls = "";
        let mark = "";
        if (answered && i === q.answer) { cls = "is-right"; mark = "✓"; }
        else if (answered && i === pickedIdx) { cls = "is-wrong"; mark = "✕"; }
        return `
          <button type="button" class="home-try-opt ${cls}" data-try-opt="${i}">
            <span class="home-try-k">${letters[i]}</span>
            <span class="home-try-txt">${escapeHtml(opt)}</span>
            <span class="home-try-mark ${cls === "is-wrong" ? "is-bad" : ""}" aria-hidden="true">${mark}</span>
          </button>
        `;
      }).join("")}
    </div>
    <div class="home-try-tip ${answered ? (isRight ? "is-right" : "is-wrong") : "is-idle"}">
      ${answered
        ? `<strong>${isRight ? "答对了！" : "再看看："}</strong><span>${escapeHtml(q.tip)}</span>`
        : "<span>点一个选项试试，立刻看对错和解析</span>"}
    </div>
  `;
};

export const renderHomeView = (container, ctx) => {
  const { signal } = mountViewScope("home");
  const {
    banks = [],
    subjects = [],
    activeBankId = "",
    isLoggedIn,
    onNavigate,
    onRequireUserLogin,
    onSelectBank
  } = ctx;

  const allCourses = buildCourseItems(subjects, banks);
  const totalQuestions = banks.reduce((sum, b) => sum + Number(b.questionCount || 0), 0);
  const resumeBank = isLoggedIn ? findResumeBank(banks, activeBankId) : null;
  const trending = pickTrendingCourses(allCourses, 4);
  let tryIdx = 0;
  let tryPicked = null;

  const trendingHtml = trending.map((c, idx) => {
    const totalQ = c.banks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
    const orgLabel = c.majorName || c.collegeName || "公共与通识";
    const cKey = c.collegeName ? (c.collegeId || c.collegeName) : "__public__";
    const collegeKey = `college:${cKey}`;
    const nodeKey = c.majorName ? `major:${cKey}::${c.majorId || c.majorName}` : collegeKey;
    const desc = String(c.description || "").trim() || "顺序刷题、背重点、错题自动收录";
    return `
      <button type="button" class="home-trend-card" data-home-course="${escapeHtml(c.id)}" data-home-node="${escapeHtml(nodeKey)}" data-home-college="${escapeHtml(collegeKey)}">
        <div class="home-trend-cover ${COVER_THEMES[idx % COVER_THEMES.length]}">
          <div class="home-trend-cover-top">
            <span class="home-trend-pill">${escapeHtml(orgLabel)}</span>
            <span class="home-trend-code">${escapeHtml(c.code || "")}</span>
          </div>
          <strong class="home-trend-cover-title">${escapeHtml(c.name)}</strong>
          <span class="home-trend-cover-meta">${c.banks.length} 套题库 · ${totalQ} 题</span>
        </div>
        <div class="home-trend-body">
          <p class="home-trend-desc">${escapeHtml(desc)}</p>
          <span class="home-trend-cta">进去看看 →</span>
        </div>
      </button>
    `;
  }).join("");

  container.innerHTML = `
    <div class="home-view-scroll">
      <section class="home-banner">
        <div class="home-banner-bg" aria-hidden="true"></div>
        <div class="home-banner-inner">
          <div class="home-banner-copy">
            <div class="home-eyebrow">
              <span class="home-eyebrow-dot" aria-hidden="true"></span>
              <span>在线刷题 · 背重点 · 错题复习</span>
            </div>
            <h1 class="home-banner-title">
              高效刷题，<span class="home-title-accent">考前更稳</span>
            </h1>
            <p class="home-banner-lead">
              覆盖专业课、考研 408、四六级与职业资格。按课程整门加入，做过的错题和笔记自动同步，考前复习更有条理。
            </p>
            <div class="home-banner-cta">
              <button type="button" class="qs-btn qs-btn--primary home-cta-primary" data-home-route="banks">浏览题库广场 →</button>
              ${isLoggedIn
                ? `<button type="button" id="home-secondary-btn" class="qs-btn qs-btn--secondary home-cta-sub">${resumeBank ? "继续上次刷题" : "进入我的学习"}</button>`
                : `<button type="button" id="home-secondary-btn" class="qs-btn qs-btn--secondary home-cta-sub">登录保存进度</button>`}
            </div>
            <div class="home-hero-metrics" aria-label="题库规模">
              <div class="home-metric-item">
                <strong>${allCourses.length}</strong>
                <span>门在线课程</span>
              </div>
              <span class="home-metric-div" aria-hidden="true"></span>
              <div class="home-metric-item">
                <strong>${banks.length}</strong>
                <span>套专项题库</span>
              </div>
              <span class="home-metric-div" aria-hidden="true"></span>
              <div class="home-metric-item">
                <strong>${totalQuestions}</strong>
                <span>道精选试题</span>
              </div>
            </div>
          </div>

          <div id="home-try-card" class="home-try-card">
            ${renderTryCardHtml(tryIdx, tryPicked)}
          </div>
        </div>
      </section>

      <div class="home-below-wrap">
        <section class="home-trend-section">
          <div class="home-sec-head">
            <div class="home-trend-title-wrap">
              <span class="home-trend-dot" aria-hidden="true"></span>
              <h2>热门课程</h2>
            </div>
            <button type="button" class="home-more-btn" data-home-route="banks">看全部 ${allCourses.length} 门课 →</button>
          </div>
          <div class="home-trend-grid">${trendingHtml}</div>
        </section>
      </div>
    </div>
  `;

  const refreshTryCard = () => {
    const el = container.querySelector("#home-try-card");
    if (el) el.innerHTML = renderTryCardHtml(tryIdx, tryPicked);
  };

  container.addEventListener("click", (e) => {
    const optBtn = e.target.closest("[data-try-opt]");
    if (optBtn) {
      tryPicked = Number(optBtn.dataset.tryOpt);
      refreshTryCard();
      return;
    }
    if (e.target.closest("#home-try-next")) {
      tryIdx = (tryIdx + 1) % SAMPLE_QUESTIONS.length;
      tryPicked = null;
      refreshTryCard();
      return;
    }

    const routeEl = e.target.closest("[data-home-route]");
    if (routeEl) return onNavigate(routeEl.dataset.homeRoute);

    if (e.target.closest("#home-secondary-btn")) {
      if (!isLoggedIn) return onRequireUserLogin?.();
      if (resumeBank) {
        onSelectBank?.(resumeBank.id);
        return onNavigate("practice", {
          bankId: resumeBank.id,
          mode: (resumeBank.category || "theory") === "notes" ? "recite" : "order"
        });
      }
      return onNavigate("learning");
    }

    const courseCard = e.target.closest("[data-home-course]");
    if (courseCard) {
      sessionSet(PENDING_LOCATE_KEY, JSON.stringify({
        collegeKey: courseCard.dataset.homeCollege,
        nodeKey: courseCard.dataset.homeNode,
        courseId: courseCard.dataset.homeCourse
      }));
      onNavigate("banks");
    }
  }, { signal });
};
