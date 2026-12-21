import { apiRequest, escapeHtml, getCloudUser, LETTERS, TYPE_LABELS } from "../../api.js";
import { buildHashForRoute } from "../../core/router-helper.js";
import { shanghaiToday } from "../../core/shanghai-time.js";

export const LEARNING_TAB_TITLES = { courses: "我的课程", review: "今日待复习", wrong: "错题本", favorite: "收藏夹", tags: "标签题本", notes: "个人笔记" };

/** 导出当前筛选的错题/收藏/笔记为 Markdown 讲义 */
export const downloadLearningMarkdown = (tab, items) => {
  const label = LEARNING_TAB_TITLES[tab] || "学习记录";
  const lines = [`# QuizSprint ${label}（共 ${items.length} 条）\n`];
  items.forEach((it, idx) => {
    lines.push(`## ${idx + 1}. [${TYPE_LABELS[it.type] || "其他"}] ${it.title}`);
    lines.push(`- 题库：${it.bankName}${it.chapter ? ` · ${it.chapter}` : ""}`);
    if (it.locked) lines.push("- 详情：该题库当前未解锁，完整选项与答案请在验证访问密码后查看。");
    else {
      if (Array.isArray(it.options) && it.options.length && !["3", "9"].includes(String(it.type))) {
        it.options.forEach((o, i) => lines.push(`  - ${LETTERS[i] || i + 1}. ${o}`));
      }
      if (Array.isArray(it.answers) && it.answers.length) lines.push(`- 参考答案：${it.answers.join(" | ")}`);
      if (it.analysis) lines.push(`- 解析：${it.analysis}`);
    }
    if (it.note) lines.push(`- 我的笔记：${it.note}`);
    lines.push("");
  });
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `QuizSprint-${label}-${shanghaiToday()}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/** 转为打印/重做卷格式 */
export const toPrintableLearningQuestions = (items) => items.map((it) => ({
  id: it.questionId, type: it.type, title: it.title,
  options: it.locked ? [] : (it.options || []),
  answers: it.locked ? ["（加密题库，未包含答案）"] : (it.answers || []),
  analysis: [it.locked ? "" : it.analysis, it.note ? `【个人笔记】${it.note}` : ""].filter(Boolean).join("\n"),
  images: it.locked ? [] : (it.images || []),
  answerImages: it.locked ? [] : (it.answerImages || [])
}));

const TOP_GROUPS = [
  [
    { id: "courses", label: "我的课程", attr: 'data-learning-tab="courses"' },
    { id: "myExams", label: "我的考试", attr: 'data-route="exams"' }
  ],
  [
    { id: "review", label: "今日待复习", attr: 'data-learning-tab="review"', countKey: "review" },
    { id: "wrong", label: "错题本", attr: 'data-learning-tab="wrong"', countKey: "wrong" },
    { id: "favorite", label: "收藏夹", attr: 'data-learning-tab="favorite"', countKey: "favorite" },
    { id: "tags", label: "标签题本", attr: 'data-learning-tab="tags"', countKey: "tagged" },
    { id: "notes", label: "我的笔记", attr: 'data-learning-tab="notes"', countKey: "notes" }
  ],
  [
    { id: "overview", label: "学情总览", attr: 'data-stats-tab="overview"', extraClass: "stats-tab-btn" },
    { id: "banks", label: "掌握分析", attr: 'data-stats-tab="banks"', extraClass: "stats-tab-btn" },
    { id: "exams", label: "考试走势", attr: 'data-stats-tab="exams"', extraClass: "stats-tab-btn" },
    { id: "ranking", label: "排行榜", attr: 'data-route="ranking"' }
  ]
];

let cachedCounts = { userId: "", ts: 0, counts: null };

export const setLearningCountsCache = (userId, counts) => {
  if (!userId || !counts) return;
  cachedCounts = {
    userId: String(userId),
    ts: Date.now(),
    counts: {
      review: Number(counts.review || 0),
      wrong: Number(counts.wrong || 0),
      favorite: Number(counts.favorite || 0),
      tagged: Number(counts.tagged || 0),
      notes: Number(counts.notes || 0)
    }
  };
};

export const getLearningCountsCache = (userId) => {
  if (!userId || cachedCounts.userId !== String(userId)) return null;
  return cachedCounts.counts;
};

/** 渲染「学习中心」统一单行下划线主导航条（3｜3｜1 结构：个人学情 / 我的题单 / 全班榜单） */
export const renderLearningHubBarHtml = (activeKey = "overview", counts = null) => {
  const normalizedKey = activeKey === "types" ? "banks" : activeKey;
  const user = getCloudUser();
  const effectiveCounts = counts || getLearningCountsCache(user?.id);
  const groupsHtml = TOP_GROUPS.map((group) =>
    group.map((item) => {
      const cnt = item.countKey && effectiveCounts && typeof effectiveCounts[item.countKey] === "number"
        ? effectiveCounts[item.countKey]
        : null;
      const isAct = normalizedKey === item.id;
      return `
        <button type="button" class="learn-top-tab ${item.extraClass || ""} ${isAct ? "is-active active" : ""}" ${item.attr} ${isAct ? 'aria-current="page"' : ""}>
          <span>${item.label}</span>
          ${item.countKey ? `<span class="learn-top-cnt" data-rail-cnt="${item.countKey}">${cnt !== null && cnt > 0 ? cnt : ""}</span>` : ""}
        </button>
      `;
    }).join("")
  ).join('<span class="learn-top-sep" aria-hidden="true"></span>');

  return `<nav class="learn-top-tabs" aria-label="学习中心导航">${groupsHtml}</nav>`;
};

/** 构建学习中心统一顶栏（左侧 8 项单行下划线主导航 + 右侧当前页操作区） */
export const renderLearningTopHeadHtml = ({ activeKey = "overview", counts = null, rightHtml = "", navSlotId = "learn-hub-slot" } = {}) => `
  <div id="${navSlotId}" class="learn-top-nav-slot">${renderLearningHubBarHtml(activeKey, counts)}</div>
  ${rightHtml ? `<div class="learn-top-right">${rightHtml}</div>` : ""}
`;

/** 同步当前子页签到 URL Hash（不触发 hashchange 重载，刷新或分享链接可精准留在当前子页） */
export const syncLearningUrlTab = (route, tab) => {
  try {
    const nextHash = buildHashForRoute(route, tab ? { tab } : {});
    if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
  } catch { /* 忽略不支持 history.replaceState 的受限环境 */ }
};

/** 渲染「我的学习」跨题库标签筛选胶囊栏 */
export const renderLearningTagBarHtml = (tagSummary = [], activeTag = "") => {
  if (!Array.isArray(tagSummary) || !tagSummary.length) return "";
  const allBtn = `<button type="button" class="qs-btn qs-btn--sm ${!activeTag ? "qs-btn--soft" : "qs-btn--ghost"} js-learn-tag-filter" data-tag="">全部标签</button>`;
  const tagBtns = tagSummary.map((t) => `
    <button type="button" class="qs-btn qs-btn--sm ${activeTag === t.tag ? "qs-btn--soft" : "qs-btn--ghost"} js-learn-tag-filter" data-tag="${escapeHtml(t.tag)}">
      <span>#${escapeHtml(t.tag)}</span><span class="muted-text" style="font-size:0.72rem;">${t.count}</span>
    </button>
  `).join("");
  return `<div class="row-gap" style="padding:6px 14px 8px;gap:5px;flex-wrap:wrap;border-bottom:1px solid var(--line);">${allBtn}${tagBtns}</div>`;
};

/** 原地同步单题标签修改到内存 learningData（同步更新各列表、taggedItems 与 tagSummary） */
export const syncTagsIntoLearningData = (data, item, nextTags = []) => {
  if (!data || !item) return;
  const match = (x) => x.bankId === item.bankId && x.questionId === item.questionId;
  for (const listKey of ["wrongItems", "favoriteItems", "noteItems", "reviewItems"]) {
    if (Array.isArray(data[listKey])) data[listKey] = data[listKey].map((x) => (match(x) ? { ...x, tags: nextTags } : x));
  }
  const curTagged = Array.isArray(data.taggedItems) ? data.taggedItems : [];
  if (nextTags.length) {
    const exists = curTagged.some(match);
    data.taggedItems = exists ? curTagged.map((x) => (match(x) ? { ...x, tags: nextTags } : x)) : [{ ...item, tags: nextTags }, ...curTagged];
  } else {
    data.taggedItems = curTagged.filter((x) => !match(x));
  }
  const counts = new Map();
  for (const it of data.taggedItems) for (const t of (it.tags || [])) counts.set(t, (counts.get(t) || 0) + 1);
  data.tagSummary = [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-Hans-CN"));
  data.counts = { ...(data.counts || {}), tagged: data.taggedItems.length };
};

/** 静默预热并同步「错题本 / 收藏夹 / 我的笔记」计数（仅 >0 时轻显示数字，全站 8 项保持一致不跳动） */
export const hydrateLearningRailCounts = async (container, signal) => {
  const user = getCloudUser();
  if (!user) return;
  if (cachedCounts.userId === String(user.id) && cachedCounts.counts && Date.now() - cachedCounts.ts < 30000) return;
  try {
    const res = await apiRequest("/api/user/learning-items", { silent: true });
    if (signal?.aborted || !res?.counts) return;
    setLearningCountsCache(user.id, res.counts);
    ["review", "wrong", "favorite", "notes"].forEach((k) => {
      const el = container.querySelector(`[data-rail-cnt="${k}"]`);
      const v = Number(res.counts[k] || 0);
      if (el) el.textContent = v > 0 ? String(v) : "";
    });
  } catch { /* 静默忽略计数预热失败 */ }
};
