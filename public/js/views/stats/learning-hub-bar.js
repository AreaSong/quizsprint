import { apiRequest, escapeHtml, getCloudUser, LETTERS, TYPE_LABELS } from "../../api.js";
import { reportClientExport } from "../../api-ext.js";
import { describeLabSpec } from "../../labs/lab-grader.js";
import { buildHashForRoute } from "../../core/router-helper.js";
import { shanghaiToday } from "../../core/shanghai-time.js";
import { iconSvg } from "../../ui/icons.js";
import { renderPaneHtml } from "../../ui/surfaces.js";

export const LEARNING_TAB_TITLES = { courses: "我的课程", review: "今日待复习", wrong: "错题本", favorite: "收藏夹", tags: "标签题本", notes: "个人笔记" };

/** 导出当前筛选的错题/收藏/笔记为 Markdown 讲义 */
const stripOptLetter = (opt, letter) => String(opt ?? "").trim().replace(new RegExp(`^${letter}\\s*[.、．:：)）]\\s*`, "i"), "");

const pushMdField = (lines, label, raw) => {
  const txt = String(raw || "").trim();
  if (!txt) return;
  if (/[\r\n]|```/.test(txt)) {
    lines.push("", `**${label}：**`, "", txt, "");
  } else {
    lines.push(`- ${label}：${txt}`);
  }
};

export const downloadLearningMarkdown = (tab, items) => {
  const label = LEARNING_TAB_TITLES[tab] || "学习记录";
  const lines = [`# QuizSprint ${label}（共 ${items.length} 条）\n`];
  items.forEach((it, idx) => {
    lines.push(`## ${idx + 1}. [${TYPE_LABELS[it.type] || "其他"}] ${it.title}`);
    lines.push(`- 题库：${it.bankName}${it.chapter ? ` · ${it.chapter}` : ""}`);
    if (it.locked) lines.push("- 详情：该题库当前未解锁，完整选项与答案请在验证访问密码后查看。");
    else {
      if (Array.isArray(it.options) && it.options.length && !["3", "9"].includes(String(it.type))) {
        it.options.forEach((o, i) => {
          const letter = LETTERS[i] || String(i + 1);
          lines.push(`  - ${letter}. ${stripOptLetter(o, letter)}`);
        });
      }
      if (String(it.type) === "9") {
        lines.push(`- 交互实验说明：${describeLabSpec(it)}`);
      } else if (Array.isArray(it.answers) && it.answers.length) {
        pushMdField(lines, "参考答案", it.answers.join(" | "));
      }
      if (it.analysis) pushMdField(lines, "解析", it.analysis);
    }
    if (it.note) pushMdField(lines, "我的笔记", it.note);
    lines.push("");
  });
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `QuizSprint-${label}-${shanghaiToday()}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  reportClientExport("export.study_md", label, `导出 Markdown 讲义 · 共 ${items.length} 条`);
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

const SIDEBAR_GROUPS = [
  {
    title: "学习",
    items: [
      { id: "courses", label: "我的课程", icon: "book", attr: 'data-learning-tab="courses"' },
      { id: "myExams", label: "我的考试", icon: "clock", attr: 'data-route="exams"' }
    ]
  },
  {
    title: "我的题本",
    items: [
      { id: "review", label: "今日待复习", icon: "rotate", attr: 'data-learning-tab="review"', countKey: "review" },
      { id: "wrong", label: "错题本", icon: "alert", attr: 'data-learning-tab="wrong"', countKey: "wrong" },
      { id: "favorite", label: "收藏夹", icon: "star", attr: 'data-learning-tab="favorite"', countKey: "favorite" },
      { id: "tags", label: "标签题本", icon: "tag", attr: 'data-learning-tab="tags"', countKey: "tagged" },
      { id: "notes", label: "我的笔记", icon: "note", attr: 'data-learning-tab="notes"', countKey: "notes" }
    ]
  },
  {
    title: "学情与榜单",
    items: [
      { id: "overview", label: "学情总览", icon: "chart", attr: 'data-stats-tab="overview"', extraClass: "stats-tab-btn" },
      { id: "banks", label: "掌握分析", icon: "layers", attr: 'data-stats-tab="banks"', extraClass: "stats-tab-btn" },
      { id: "exams", label: "考试走势", icon: "sliders", attr: 'data-stats-tab="exams"', extraClass: "stats-tab-btn" },
      { id: "ranking", label: "排行榜", icon: "trophy", attr: 'data-route="ranking"' }
    ]
  }
];

const PAGE_TITLES = {
  courses: "我的课程",
  myExams: "我的考试",
  review: "今日待复习",
  wrong: "错题本",
  favorite: "收藏夹",
  tags: "标签题本",
  notes: "我的笔记",
  overview: "学情总览",
  banks: "掌握分析",
  exams: "考试走势",
  ranking: "排行榜"
};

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

/** 渲染「我的学习」统一左侧 204px 三组直达导航（与个人中心、管理后台共享同一工作台规范） */
export const renderLearningSidebarHtml = (activeKey = "courses", counts = null) => {
  const normalizedKey = activeKey === "types" ? "banks" : activeKey;
  const user = getCloudUser();
  const effectiveCounts = counts || getLearningCountsCache(user?.id);
  return SIDEBAR_GROUPS.map((group) => `
    <div class="learn-side-group">
      <div class="learn-side-group-lbl">${group.title}</div>
      <nav class="learn-side-nav" aria-label="${group.title}">
        ${group.items.map((item) => {
          const isAct = normalizedKey === item.id;
          const cnt = item.countKey && effectiveCounts && typeof effectiveCounts[item.countKey] === "number"
            ? effectiveCounts[item.countKey]
            : null;
          return `
            <button type="button" class="learn-side-btn ${item.extraClass || ""} ${isAct ? "is-active" : ""}" ${item.attr} ${isAct ? 'aria-current="page"' : ""}>
              <span class="learn-side-ico" aria-hidden="true">${iconSvg(item.icon, 15)}</span>
              <span class="learn-side-lbl">${item.label}</span>
              ${item.countKey ? `<span class="learn-side-badge" data-rail-cnt="${item.countKey}">${cnt !== null && cnt > 0 ? cnt : ""}</span>` : ""}
            </button>
          `;
        }).join("")}
      </nav>
    </div>
  `).join("");
};

/** 渲染右侧内容区顶栏左侧：单层简洁标题（不再叠二级 Tab） */
export const renderLearningHubBarHtml = (activeKey = "overview") => {
  const normalizedKey = activeKey === "types" ? "banks" : activeKey;
  const subId = normalizedKey === "courses"
    ? "learn-courses-summary"
    : (normalizedKey === "myExams"
      ? "learn-exams-summary"
      : (normalizedKey === "banks"
        ? "learn-mastery-summary"
        : (normalizedKey === "ranking"
          ? "learn-ranking-summary"
          : (["review", "wrong", "favorite", "tags", "notes"].includes(normalizedKey) ? "learn-pane-summary" : ""))));
  return `
    <div class="learn-pane-heading">
      <h2 class="learn-pane-title">${PAGE_TITLES[normalizedKey] || "我的学习"}</h2>
      ${subId ? `<span id="${subId}" class="learn-pane-sub"></span>` : ""}
    </div>
  `;
};

/** 构建学习中心右侧主面板顶栏 */
export const renderLearningTopHeadHtml = ({ activeKey = "overview", counts = null, rightHtml = "", navSlotId = "learn-hub-slot" } = {}) => `
  <div id="${navSlotId}" class="learn-top-nav-slot">${renderLearningHubBarHtml(activeKey, counts)}</div>
  ${rightHtml ? `<div class="learn-top-right">${rightHtml}</div>` : ""}
`;

/** 统一包装「左侧 5 项一级导航 + 右侧主面板」学习工作台骨架 */
export const renderLearningWorkspaceHtml = ({
  activeKey = "courses", counts = null, paneClass = "", headHtml = "",
  bodyClass = "", bodyHtml = "", footId = "", footHtml = "", extraHtml = ""
} = {}) => `
  <div class="view-frame learn-ws-frame">
    <aside id="learn-sidebar-slot" class="learn-sidebar" aria-label="我的学习导航">${renderLearningSidebarHtml(activeKey, counts)}</aside>
    <div class="learn-ws-main">
      ${renderPaneHtml({
        className: paneClass,
        headClass: "learn-pane-head",
        headHtml,
        bodyClass,
        bodyHtml,
        footId,
        footHtml
      })}
    </div>
  </div>
  ${extraHtml}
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
    ["review", "wrong", "favorite", "tagged", "notes"].forEach((k) => {
      container.querySelectorAll(`[data-rail-cnt="${k}"]`).forEach((el) => {
        const v = Number(res.counts[k] || 0);
        el.textContent = v > 0 ? String(v) : "";
      });
    });
  } catch { /* 静默忽略计数预热失败 */ }
};
