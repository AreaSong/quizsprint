import {
  escapeHtml,
  getBankPracticeState
} from "../../api.js";
import { sessionSet } from "../../core/storage.js";
import { mountViewScope } from "../../core/view-host.js";
import { iconSvg } from "../../ui/icons.js";
import { buildCourseItems } from "../banks/banks-square-actions.js";

const PENDING_LOCATE_KEY = "qs_banks_pending_locate";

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

const buildLocatePayload = (c) => {
  const cKey = c.collegeName ? (c.collegeId || c.collegeName) : "__public__";
  const collegeKey = `college:${cKey}`;
  const nodeKey = c.majorName ? `major:${cKey}::${c.majorId || c.majorName}` : collegeKey;
  return { collegeKey, nodeKey, courseId: c.id };
};

const matchCourseByQuery = (courses, raw) => {
  const q = String(raw || "").trim().toLowerCase();
  if (!q) return null;
  const exactCode = courses.find((c) => String(c.code || "").toLowerCase() === q);
  if (exactCode) return exactCode;
  return courses.find((c) => String(c.name || "").toLowerCase().includes(q) || String(c.code || "").toLowerCase().includes(q)) || null;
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

  const COURSE_ICONS = ["book", "layers", "note", "sliders"];
  const hotTagsHtml = trending.map((c) => {
    const loc = buildLocatePayload(c);
    const shortName = String(c.name || "").replace(/[（(][^）)]*[）)]/g, "").trim().slice(0, 8) || c.name;
    return `<button type="button" class="home-hot-link" data-home-course="${escapeHtml(loc.courseId)}" data-home-node="${escapeHtml(loc.nodeKey)}" data-home-college="${escapeHtml(loc.collegeKey)}">${escapeHtml(shortName)}</button>`;
  }).join("");

  const trendingHtml = trending.map((c, idx) => {
    const totalQ = c.banks.reduce((s, b) => s + Number(b.questionCount || 0), 0);
    const orgLabel = c.majorName || c.collegeName || "公共与通识";
    const loc = buildLocatePayload(c);
    const desc = String(c.description || "").trim() || "顺序刷题、背重点、错题自动收录";
    const ico = COURSE_ICONS[idx % COURSE_ICONS.length];
    return `
      <button type="button" class="home-course-card" data-home-course="${escapeHtml(loc.courseId)}" data-home-node="${escapeHtml(loc.nodeKey)}" data-home-college="${escapeHtml(loc.collegeKey)}">
        <div class="home-course-head">
          <span class="home-course-ico" aria-hidden="true">${iconSvg(ico, 16)}</span>
          <div class="home-course-head-meta">
            <span class="home-course-org">${escapeHtml(orgLabel)}</span>
            <span class="home-course-code">${escapeHtml(c.code || "")}</span>
          </div>
        </div>
        <strong class="home-course-title">${escapeHtml(c.name)}</strong>
        <p class="home-course-desc">${escapeHtml(desc)}</p>
        <div class="home-course-foot">
          <span class="home-course-meta">${c.banks.length} 套题库 · ${totalQ} 题</span>
          <span class="home-course-go">开始练习 →</span>
        </div>
      </button>
    `;
  }).join("");

  container.innerHTML = `
    <div class="home-view-scroll">
      <section class="home-banner">
        <div class="home-banner-inner">
          <div class="home-banner-copy">
            <h1 class="home-banner-title">找课程、搜原题，打开就刷</h1>
            <p class="home-banner-lead">
              已整理 ${allCourses.length} 门课程、${totalQuestions} 道试题，支持按课程整门加入、错题复习与背重点。
            </p>
            <form id="home-search-form" class="home-search-box" novalidate>
              <span class="home-search-ico" aria-hidden="true">${iconSvg("search", 16)}</span>
              <input id="home-search-input" class="home-search-input" type="search" placeholder="输入课程名、编号（如 CS-SE-001）或题目关键词..." autocomplete="off" />
              <button type="submit" class="qs-btn qs-btn--primary home-search-btn">搜索</button>
            </form>
            <div class="home-hot-row">
              <span class="home-hot-label">常搜：</span>
              ${hotTagsHtml}
            </div>
            <div class="home-banner-cta">
              <button type="button" class="qs-btn qs-btn--secondary home-cta-btn" data-home-route="banks">浏览全部题库</button>
              ${isLoggedIn
                ? `<button type="button" id="home-secondary-btn" class="qs-btn qs-btn--ghost home-cta-btn">${resumeBank ? "继续上次刷题 →" : "进入我的学习 →"}</button>`
                : `<button type="button" id="home-secondary-btn" class="qs-btn qs-btn--ghost home-cta-btn">登录保存进度 →</button>`}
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
            <h2>热门课程</h2>
            <button type="button" class="home-more-btn" data-home-route="banks">全部 ${allCourses.length} 门课 →</button>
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

  const openCourseInSquare = (loc) => {
    sessionSet(PENDING_LOCATE_KEY, JSON.stringify(loc));
    onNavigate("banks");
  };

  const searchForm = container.querySelector("#home-search-form");
  const searchInput = container.querySelector("#home-search-input");
  const runHomeSearch = () => {
    const q = String(searchInput?.value || "").trim();
    if (!q) return onNavigate("banks");
    const hit = matchCourseByQuery(allCourses, q);
    if (hit) return openCourseInSquare(buildLocatePayload(hit));
    onNavigate("search", { query: q });
  };
  searchForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    runHomeSearch();
  }, { signal });
  searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      runHomeSearch();
    }
  }, { signal });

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

    const courseEl = e.target.closest("[data-home-course]");
    if (courseEl) {
      openCourseInSquare({
        collegeKey: courseEl.dataset.homeCollege,
        nodeKey: courseEl.dataset.homeNode,
        courseId: courseEl.dataset.homeCourse
      });
    }
  }, { signal });
};
